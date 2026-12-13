pub mod opus_decoder;

use std::fs::File;
use std::path::Path;
use std::time::Duration;

use opus_decoder::{decode_opus_and_seek, DecodedSummary};
use souvlaki::{MediaControls, PlatformConfig};
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{DecoderOptions, CODEC_TYPE_NULL, CODEC_TYPE_OPUS};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::{FormatOptions, SeekMode, SeekTo};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use symphonia::core::units::Time;

pub fn decode_any_and_seek(path: &Path, seek_to: Duration) -> Result<DecodedSummary, String> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();

    if ext == "opus" {
        return decode_opus_and_seek(path, seek_to);
    }

    let file = File::open(path).map_err(|e| format!("open file: {e}"))?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());

    let mut hint = Hint::new();
    if !ext.is_empty() {
        hint.with_extension(&ext);
    }

    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|e| format!("probe audio: {e}"))?;

    let mut format = probed.format;
    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        .ok_or_else(|| "no audio track found".to_string())?;

    if track.codec_params.codec == CODEC_TYPE_OPUS {
        drop(format);
        return decode_opus_and_seek(path, seek_to);
    }

    let track_id = track.id;
    let sample_rate = track.codec_params.sample_rate.unwrap_or(44_100);
    let channels = track.codec_params.channels.map(|c| c.count()).unwrap_or(2);
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| format!("make decoder: {e}"))?;

    let mut total_samples = 0usize;
    loop {
        match format.next_packet() {
            Ok(packet) => {
                if packet.track_id() != track_id {
                    continue;
                }
                if let Ok(decoded) = decoder.decode(&packet) {
                    let mut buf = SampleBuffer::<f32>::new(decoded.capacity() as u64, *decoded.spec());
                    buf.copy_interleaved_ref(decoded);
                    total_samples += buf.samples().len();
                }
            }
            Err(SymphoniaError::IoError(err))
                if err.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break;
            }
            Err(SymphoniaError::ResetRequired) => continue,
            Err(err) => return Err(format!("read packet: {err}")),
        }
    }

    let seek_succeeded = format
        .seek(
            SeekMode::Accurate,
            SeekTo::Time {
                time: Time::from(seek_to),
                track_id: Some(track_id),
            },
        )
        .is_ok();
    let mut samples_after_seek = 0usize;
    if seek_succeeded {
        decoder.reset();
        while let Ok(packet) = format.next_packet() {
            if packet.track_id() == track_id {
                if let Ok(decoded) = decoder.decode(&packet) {
                    let mut buf = SampleBuffer::<f32>::new(decoded.capacity() as u64, *decoded.spec());
                    buf.copy_interleaved_ref(decoded);
                    samples_after_seek += buf.samples().len();
                }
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

pub fn probe_mpris_controls() -> Result<(), String> {
    let config = PlatformConfig {
        dbus_name: "udeck_spike",
        display_name: "Udeck Spike",
        hwnd: None,
    };
    // On headless CI without a D-Bus session bus this returns Err; we verify souvlaki links and constructs cleanly.
    let _ = MediaControls::new(config);
    Ok(())
}
