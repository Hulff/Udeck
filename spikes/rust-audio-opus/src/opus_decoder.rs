use std::ffi::c_int;
use std::fs::File;
use std::path::Path;
use std::time::Duration;

use symphonia::core::codecs::CODEC_TYPE_OPUS;
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::{FormatOptions, SeekMode, SeekTo};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use symphonia::core::units::Time;

#[repr(C)]
struct OpusDecoderOpaque {
    _private: [u8; 0],
}

extern "C" {
    fn opus_decoder_create(fs: i32, channels: c_int, error: *mut c_int) -> *mut OpusDecoderOpaque;
    fn opus_decode_float(
        st: *mut OpusDecoderOpaque,
        data: *const u8,
        len: i32,
        pcm: *mut f32,
        frame_size: c_int,
        decode_fec: c_int,
    ) -> c_int;
    fn opus_decoder_destroy(st: *mut OpusDecoderOpaque);
}

struct SafeOpusDecoder {
    raw: *mut OpusDecoderOpaque,
    channels: usize,
}

impl SafeOpusDecoder {
    fn new(sample_rate: i32, channels: usize) -> Result<Self, String> {
        let mut err: c_int = 0;
        let raw = unsafe { opus_decoder_create(sample_rate, channels as c_int, &mut err) };
        if raw.is_null() || err != 0 {
            return Err(format!("opus_decoder_create failed with code {err}"));
        }
        Ok(Self { raw, channels })
    }

    fn decode_packet(&mut self, packet: &[u8]) -> Result<Vec<f32>, String> {
        // Max Opus frame size at 48kHz is 120ms = 5760 samples per channel
        const MAX_FRAME_SAMPLES: usize = 5760;
        let mut pcm = vec![0.0f32; MAX_FRAME_SAMPLES * self.channels];
        let decoded = unsafe {
            opus_decode_float(
                self.raw,
                packet.as_ptr(),
                packet.len() as i32,
                pcm.as_mut_ptr(),
                MAX_FRAME_SAMPLES as c_int,
                0,
            )
        };
        if decoded < 0 {
            return Err(format!("opus_decode_float failed with code {decoded}"));
        }
        pcm.truncate(decoded as usize * self.channels);
        Ok(pcm)
    }
}

impl Drop for SafeOpusDecoder {
    fn drop(&mut self) {
        if !self.raw.is_null() {
            unsafe { opus_decoder_destroy(self.raw) };
        }
    }
}

#[derive(Debug, Clone)]
pub struct DecodedSummary {
    pub sample_rate: u32,
    pub channels: usize,
    pub total_samples: usize,
    pub seek_succeeded: bool,
    pub samples_after_seek: usize,
}

pub fn decode_opus_and_seek(path: &Path, seek_to: Duration) -> Result<DecodedSummary, String> {
    let file = File::open(path).map_err(|e| format!("open opus file: {e}"))?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());

    let mut hint = Hint::new();
    hint.with_extension("opus");

    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|e| format!("probe opus: {e}"))?;

    let mut format = probed.format;
    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec == CODEC_TYPE_OPUS)
        .ok_or_else(|| "no opus track found in container".to_string())?;

    let track_id = track.id;
    let channels = track
        .codec_params
        .channels
        .map(|c| c.count())
        .unwrap_or(2);
    let sample_rate = track.codec_params.sample_rate.unwrap_or(48_000);

    let mut decoder = SafeOpusDecoder::new(48_000, channels)?;
    let mut total_samples = 0usize;

    loop {
        match format.next_packet() {
            Ok(packet) => {
                if packet.track_id() != track_id {
                    continue;
                }
                let samples = decoder.decode_packet(packet.buf())?;
                total_samples += samples.len();
            }
            Err(SymphoniaError::IoError(err))
                if err.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break;
            }
            Err(SymphoniaError::ResetRequired) => continue,
            Err(err) => return Err(format!("read opus packet: {err}")),
        }
    }

    let seek_res = format.seek(
        SeekMode::Accurate,
        SeekTo::Time {
            time: Time::from(seek_to),
            track_id: Some(track_id),
        },
    );
    let seek_succeeded = seek_res.is_ok();
    let mut samples_after_seek = 0usize;
    if seek_succeeded {
        let mut decoder_after = SafeOpusDecoder::new(48_000, channels)?;
        while let Ok(packet) = format.next_packet() {
            if packet.track_id() == track_id {
                samples_after_seek += decoder_after.decode_packet(packet.buf())?.len();
            }
        }
    }

    Ok(DecodedSummary {
        sample_rate,
        channels,
        total_samples,
        seek_succeeded,
        samples_after_seek,
    })
}
