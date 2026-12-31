use std::f32::consts::PI;
use std::fs::{self, File};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

use crate::error::{CoreError, CoreResult};

pub const SPECTRUM_FPS: u32 = 30;
pub const LOGO_BANDS: usize = 5;
pub const WAVEFORM_PEAKS_COUNT: usize = 128;
const FFT_SIZE: usize = 2048;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TrackSpectrum {
    pub track_id: String,
    pub fps: u32,
    pub bands: usize,
    pub frames: Vec<Vec<u8>>,
    #[serde(default)]
    pub waveform_peaks: Vec<u8>,
}

/// Sanitize a track ID into a safe single filename component.
fn safe_cache_path(cache_dir: &Path, track_id: &str) -> PathBuf {
    let sanitized: String = track_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let stem = if sanitized.is_empty() || sanitized == "." || sanitized == ".." {
        "track".to_string()
    } else {
        sanitized
    };
    cache_dir.join(format!("{stem}.json"))
}

/// Pure-Rust in-place radix-2 Cooley-Tukey FFT on `(re, im)` pairs.
/// `buf.len()` must be a power of two.
pub fn fft_radix2(buf: &mut [(f32, f32)]) {
    let n = buf.len();
    if n <= 1 || !n.is_power_of_two() {
        return;
    }

    // Bit-reversal permutation
    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            buf.swap(i, j);
        }
    }

    // Iterative butterfly stages
    let mut len = 2usize;
    while len <= n {
        let half = len / 2;
        let angle = -2.0 * PI / (len as f32);
        let (w_step_sin, w_step_cos) = angle.sin_cos();

        for start in (0..n).step_by(len) {
            let mut w_re = 1.0f32;
            let mut w_im = 0.0f32;
            for k in 0..half {
                let even = buf[start + k];
                let odd = buf[start + k + half];
                let t_re = w_re * odd.0 - w_im * odd.1;
                let t_im = w_re * odd.1 + w_im * odd.0;

                buf[start + k] = (even.0 + t_re, even.1 + t_im);
                buf[start + k + half] = (even.0 - t_re, even.1 - t_im);

                let next_re = w_re * w_step_cos - w_im * w_step_sin;
                let next_im = w_re * w_step_sin + w_im * w_step_cos;
                w_re = next_re;
                w_im = next_im;
            }
        }
        len <<= 1;
    }
}

/// Decode an audio file into mono `f32` samples and its sample rate using `symphonia`.
fn decode_mono_samples_symphonia(audio_path: &Path) -> CoreResult<(u32, Vec<f32>)> {
    let file = File::open(audio_path)?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());

    let mut hint = Hint::new();
    if let Some(ext) = audio_path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }

    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|e| CoreError::Unsupported(format!("Failed to probe audio format: {e}")))?;

    let mut format = probed.format;
    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != CODEC_TYPE_NULL && t.codec_params.sample_rate.is_some())
        .or_else(|| {
            format
                .tracks()
                .iter()
                .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        })
        .ok_or_else(|| CoreError::Unsupported("No supported audio track found".to_string()))?;

    let track_id = track.id;
    let mut sample_rate = track.codec_params.sample_rate;

    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| CoreError::Unsupported(format!("Failed to create audio decoder: {e}")))?;

    let mut mono_samples = Vec::new();
    let mut sample_buf: Option<SampleBuffer<f32>> = None;

    loop {
        let packet = match format.next_packet() {
            Ok(packet) => packet,
            Err(SymphoniaError::IoError(ref e))
                if e.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break;
            }
            Err(SymphoniaError::ResetRequired) => {
                decoder.reset();
                continue;
            }
            Err(e) => {
                if mono_samples.is_empty() {
                    return Err(CoreError::Unsupported(format!(
                        "Failed to read audio packet: {e}"
                    )));
                }
                break;
            }
        };

        if packet.track_id() != track_id {
            continue;
        }

        let decoded = match decoder.decode(&packet) {
            Ok(decoded) => decoded,
            Err(SymphoniaError::DecodeError(_)) => continue,
            Err(SymphoniaError::IoError(ref e))
                if e.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break;
            }
            Err(e) => {
                if mono_samples.is_empty() {
                    return Err(CoreError::Unsupported(format!("Audio decode error: {e}")));
                }
                break;
            }
        };

        let spec = *decoded.spec();
        if sample_rate.is_none() && spec.rate > 0 {
            sample_rate = Some(spec.rate);
        }
        let channels = spec.channels.count().max(1);
        let capacity = decoded.capacity() as u64;

        let buf = sample_buf.get_or_insert_with(|| SampleBuffer::<f32>::new(capacity, spec));
        if buf.capacity() < decoded.capacity() {
            *buf = SampleBuffer::<f32>::new(capacity, spec);
        }
        buf.copy_interleaved_ref(decoded);

        let interleaved = buf.samples();
        if channels == 1 {
            mono_samples.extend_from_slice(interleaved);
        } else {
            let inv_ch = 1.0 / channels as f32;
            for frame in interleaved.chunks_exact(channels) {
                let sum: f32 = frame.iter().copied().sum();
                mono_samples.push(sum * inv_ch);
            }
        }
    }

    if mono_samples.is_empty() {
        return Err(CoreError::Unsupported(
            "Decoded audio stream produced no samples".to_string(),
        ));
    }

    let rate = sample_rate
        .filter(|&r| r > 0)
        .ok_or_else(|| CoreError::Unsupported("Missing sample rate in audio stream".to_string()))?;

    Ok((rate, mono_samples))
}

#[cfg(not(target_os = "android"))]
fn decode_mono_samples_ffmpeg(audio_path: &Path) -> CoreResult<(u32, Vec<f32>)> {
    const FFMPEG_SAMPLE_RATE: u32 = 22_050;
    let output = std::process::Command::new("ffmpeg")
        .args(["-v", "error", "-i"])
        .arg(audio_path)
        .args(["-vn", "-ac", "1", "-ar", "22050", "-f", "f32le", "pipe:1"])
        .output()
        .map_err(|e| CoreError::Unsupported(format!("ffmpeg fallback failed to start: {e}")))?;

    if !output.status.success() || output.stdout.len() < 4 {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(CoreError::Unsupported(format!(
            "ffmpeg fallback failed: {}",
            stderr.trim()
        )));
    }

    let sample_count = output.stdout.len() / 4;
    let mut samples = Vec::with_capacity(sample_count);
    for chunk in output.stdout.chunks_exact(4) {
        samples.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    if samples.is_empty() {
        return Err(CoreError::Unsupported(
            "ffmpeg fallback produced no samples".to_string(),
        ));
    }
    Ok((FFMPEG_SAMPLE_RATE, samples))
}

fn decode_mono_samples(audio_path: &Path) -> CoreResult<(u32, Vec<f32>)> {
    match decode_mono_samples_symphonia(audio_path) {
        Ok(res) => Ok(res),
        Err(symphonia_err) => {
            #[cfg(not(target_os = "android"))]
            {
                if let Ok(res) = decode_mono_samples_ffmpeg(audio_path) {
                    return Ok(res);
                }
            }
            Err(symphonia_err)
        }
    }
}

/// Compute `WAVEFORM_PEAKS_COUNT` (128) static amplitude peaks (`0..255`) across the entire track.
fn compute_waveform_peaks(samples: &[f32]) -> Vec<u8> {
    if samples.is_empty() {
        return vec![0; WAVEFORM_PEAKS_COUNT];
    }
    let mut raw = Vec::with_capacity(WAVEFORM_PEAKS_COUNT);
    let mut global_max = 0.0f32;

    for i in 0..WAVEFORM_PEAKS_COUNT {
        let start = (i * samples.len()) / WAVEFORM_PEAKS_COUNT;
        let end = (((i + 1) * samples.len()) / WAVEFORM_PEAKS_COUNT).max(start + 1).min(samples.len());
        let slice = &samples[start..end];
        let mut sum_sq = 0.0f32;
        let mut peak = 0.0f32;
        for &s in slice {
            let abs = s.abs();
            sum_sq += s * s;
            if abs > peak {
                peak = abs;
            }
        }
        let rms = (sum_sq / (slice.len() as f32)).sqrt();
        // Blend RMS and peak for a crisp, musical static waveform envelope
        let val = rms * 0.65 + peak * 0.35;
        if val > global_max {
            global_max = val;
        }
        raw.push(val);
    }

    let norm = if global_max > 1e-6 {
        255.0 / global_max
    } else {
        0.0
    };
    raw.into_iter()
        .map(|v| (v * norm).round().clamp(0.0, 255.0) as u8)
        .collect()
}

/// Compute 30fps x 5-band `u8` spectrum frames from mono PCM samples for reactive logo bars.
fn compute_spectrum_frames(sample_rate: u32, samples: &[f32]) -> Vec<Vec<u8>> {
    let hop = ((sample_rate as f32) / (SPECTRUM_FPS as f32))
        .round()
        .max(1.0) as usize;
    let nyquist = (sample_rate as f32) * 0.5;
    let f_min = 20.0f32.min(nyquist * 0.25).max(1.0);
    let f_max = nyquist.min(20_000.0).max(f_min * 2.0);
    let log_ratio = (f_max / f_min).ln();

    // Precompute Hann window
    let hann: Vec<f32> = (0..FFT_SIZE)
        .map(|i| 0.5 * (1.0 - (2.0 * PI * (i as f32) / ((FFT_SIZE - 1) as f32)).cos()))
        .collect();

    // Precompute bin ranges for each of the 5 logarithmic bands (bass -> treble)
    let bin_hz = (sample_rate as f32) / (FFT_SIZE as f32);
    let max_bin = FFT_SIZE / 2 - 1;
    let band_bins: Vec<(usize, usize)> = (0..LOGO_BANDS)
        .map(|b| {
            let low_hz = f_min * ((b as f32 / LOGO_BANDS as f32) * log_ratio).exp();
            let high_hz = f_min * (((b + 1) as f32 / LOGO_BANDS as f32) * log_ratio).exp();
            let low_bin = ((low_hz / bin_hz).floor() as usize).clamp(1, max_bin);
            let high_bin = ((high_hz / bin_hz).ceil() as usize).clamp(low_bin, max_bin);
            (low_bin, high_bin)
        })
        .collect();

    let mut raw_frames: Vec<[f32; LOGO_BANDS]> = Vec::new();
    let mut fft_buf = vec![(0.0f32, 0.0f32); FFT_SIZE];
    let mut global_peak = 0.0f32;

    let mut offset = 0usize;
    while offset < samples.len() {
        for (i, slot) in fft_buf.iter_mut().enumerate() {
            let s = samples.get(offset + i).copied().unwrap_or(0.0);
            *slot = (s * hann[i], 0.0);
        }

        fft_radix2(&mut fft_buf);

        let mut bands = [0.0f32; LOGO_BANDS];
        for (b, &(low_bin, high_bin)) in band_bins.iter().enumerate() {
            let mut peak = 0.0f32;
            for &(re, im) in &fft_buf[low_bin..=high_bin] {
                let mag = (re * re + im * im).sqrt() / (FFT_SIZE as f32 * 0.25);
                if mag > peak {
                    peak = mag;
                }
            }
            // Log compression so dynamic range maps cleanly to visual bars
            let compressed = (1.0 + peak * 12.0).ln();
            if compressed > global_peak {
                global_peak = compressed;
            }
            bands[b] = compressed;
        }
        raw_frames.push(bands);
        offset += hop;
    }

    let norm = if global_peak > 1e-6 {
        255.0 / global_peak
    } else {
        0.0
    };

    raw_frames
        .into_iter()
        .map(|bands| {
            bands
                .into_iter()
                .map(|v| (v * norm).round().clamp(0.0, 255.0) as u8)
                .collect()
        })
        .collect()
}

/// Load a cached 30fps x 5-band spectrum + 128-point static waveform from `<cache_dir>/<track_id>.json`
/// if present, valid, and containing non-zero data.
pub fn load_cached_spectrum(track_id: &str, cache_dir: &Path) -> Option<TrackSpectrum> {
    let cache_path = safe_cache_path(cache_dir, track_id);
    if !cache_path.is_file() {
        return None;
    }
    let raw = fs::read_to_string(&cache_path).ok()?;
    let cached = serde_json::from_str::<TrackSpectrum>(&raw).ok()?;
    if cached.fps == SPECTRUM_FPS
        && cached.bands == LOGO_BANDS
        && !cached.waveform_peaks.is_empty()
        && !cached.frames.is_empty()
        && cached.frames.iter().any(|f| f.iter().any(|&v| v > 0))
    {
        return Some(cached);
    }
    None
}

/// Load a cached audio profile from `<cache_dir>/<track_id>.json` or decode `audio_path`,
/// compute the 128-point static waveform peaks + 30fps x 5-band FFT frames, and cache it.
pub fn extract_or_load_spectrum(
    track_id: &str,
    audio_path: &Path,
    cache_dir: &Path,
) -> CoreResult<TrackSpectrum> {
    if let Some(cached) = load_cached_spectrum(track_id, cache_dir) {
        return Ok(cached);
    }
    let cache_path = safe_cache_path(cache_dir, track_id);

    let (sample_rate, mono_samples) = decode_mono_samples(audio_path)?;
    let waveform_peaks = compute_waveform_peaks(&mono_samples);
    let frames = compute_spectrum_frames(sample_rate, &mono_samples);

    let spectrum = TrackSpectrum {
        track_id: track_id.to_string(),
        fps: SPECTRUM_FPS,
        bands: LOGO_BANDS,
        frames,
        waveform_peaks,
    };

    fs::create_dir_all(cache_dir)?;
    let json = serde_json::to_string(&spectrum)
        .map_err(|e| CoreError::Validation(format!("Failed to serialize spectrum: {e}")))?;
    fs::write(&cache_path, json)?;

    Ok(spectrum)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::PI;
    use std::fs;
    use tempfile::tempdir;

    /// Build a minimal valid 16-bit mono PCM WAV file containing a pure sine wave.
    fn write_synthetic_sine_wav(path: &Path, sample_rate: u32, duration_sec: f32, freq_hz: f32) {
        let num_samples = (sample_rate as f32 * duration_sec).round() as usize;
        let data_bytes = (num_samples * 2) as u32;
        let riff_size = 36 + data_bytes;

        let mut buf = Vec::with_capacity(44 + data_bytes as usize);
        buf.extend_from_slice(b"RIFF");
        buf.extend_from_slice(&riff_size.to_le_bytes());
        buf.extend_from_slice(b"WAVE");
        buf.extend_from_slice(b"fmt ");
        buf.extend_from_slice(&16u32.to_le_bytes()); // PCM chunk size
        buf.extend_from_slice(&1u16.to_le_bytes()); // PCM format
        buf.extend_from_slice(&1u16.to_le_bytes()); // mono
        buf.extend_from_slice(&sample_rate.to_le_bytes());
        buf.extend_from_slice(&(sample_rate * 2).to_le_bytes()); // byte rate
        buf.extend_from_slice(&2u16.to_le_bytes()); // block align
        buf.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
        buf.extend_from_slice(b"data");
        buf.extend_from_slice(&data_bytes.to_le_bytes());

        for i in 0..num_samples {
            let t = i as f32 / sample_rate as f32;
            let sample = (2.0 * PI * freq_hz * t).sin();
            let pcm = (sample * 30000.0).clamp(-32767.0, 32767.0) as i16;
            buf.extend_from_slice(&pcm.to_le_bytes());
        }

        fs::write(path, buf).expect("write synthetic wav");
    }

    #[test]
    fn spectrum_extracts_30fps_5_bands_waveform_peaks_and_caches() {
        let dir = tempdir().expect("tempdir");
        let wav_path = dir.path().join("sine_1khz.wav");
        let cache_dir = dir.path().join("cache");
        write_synthetic_sine_wav(&wav_path, 44100, 1.0, 1000.0);

        let spectrum = extract_or_load_spectrum("track-sine-1k", &wav_path, &cache_dir)
            .expect("extract spectrum from valid wav");

        assert_eq!(spectrum.track_id, "track-sine-1k");
        assert_eq!(spectrum.fps, 30);
        assert_eq!(spectrum.bands, 5);
        assert_eq!(spectrum.waveform_peaks.len(), WAVEFORM_PEAKS_COUNT);
        assert!(spectrum.waveform_peaks.iter().any(|&v| v > 200));
        assert!(
            (25..=35).contains(&spectrum.frames.len()),
            "expected ~30 frames for 1s audio at 30fps, got {}",
            spectrum.frames.len()
        );
        for frame in &spectrum.frames {
            assert_eq!(frame.len(), 5);
        }

        // Compare 3000 Hz sine against a 120 Hz sine: 3000 Hz should peak in a higher logo band than 120 Hz.
        let wav_low = dir.path().join("sine_120hz.wav");
        write_synthetic_sine_wav(&wav_low, 44100, 1.0, 120.0);
        let spectrum_low = extract_or_load_spectrum("track-sine-120", &wav_low, &cache_dir)
            .expect("extract spectrum from 120hz wav");

        let mid_frame_3k = &spectrum.frames[spectrum.frames.len() / 2];
        let mid_frame_120 = &spectrum_low.frames[spectrum_low.frames.len() / 2];

        // Use a 3kHz wave for high band test
        let wav_high = dir.path().join("sine_3khz.wav");
        write_synthetic_sine_wav(&wav_high, 44100, 1.0, 3000.0);
        let spectrum_high = extract_or_load_spectrum("track-sine-3k", &wav_high, &cache_dir)
            .expect("extract spectrum from 3khz wav");
        let mid_frame_high = &spectrum_high.frames[spectrum_high.frames.len() / 2];

        let peak_band_3k = mid_frame_high
            .iter()
            .enumerate()
            .max_by_key(|&(_, v)| v)
            .map(|(idx, _)| idx)
            .unwrap();
        let peak_band_120 = mid_frame_120
            .iter()
            .enumerate()
            .max_by_key(|&(_, v)| v)
            .map(|(idx, _)| idx)
            .unwrap();

        assert!(
            mid_frame_3k.iter().copied().max().unwrap_or(0) > 100,
            "expected strong dominant band energy"
        );
        assert!(
            peak_band_3k > peak_band_120,
            "expected 3kHz peak band ({peak_band_3k}) > 120Hz peak band ({peak_band_120})"
        );

        // Cache file must exist and be used on second call even if source file is removed.
        let cache_file = cache_dir.join("track-sine-1k.json");
        assert!(cache_file.is_file(), "expected cache json at {:?}", cache_file);
        fs::remove_file(&wav_path).expect("remove source wav");

        let cached = extract_or_load_spectrum("track-sine-1k", &wav_path, &cache_dir)
            .expect("load spectrum from cache after source removed");
        assert_eq!(cached, spectrum);
    }

    #[test]
    fn spectrum_returns_graceful_error_on_corrupt_or_unsupported_files() {
        let dir = tempdir().expect("tempdir");
        let cache_dir = dir.path().join("cache");

        let corrupt_path = dir.path().join("corrupt.wav");
        fs::write(&corrupt_path, b"NOT_A_VALID_AUDIO_FILE_12345").expect("write corrupt");

        let err = extract_or_load_spectrum("track-corrupt", &corrupt_path, &cache_dir)
            .expect_err("corrupt file should return Err gracefully");
        assert!(!err.to_string().is_empty());

        let missing_path = dir.path().join("does_not_exist.mp3");
        let missing_err = extract_or_load_spectrum("track-missing", &missing_path, &cache_dir)
            .expect_err("missing file should return Err gracefully");
        assert!(!missing_err.to_string().is_empty());
    }

    #[test]
    fn load_cached_spectrum_ignores_all_zero_frames_and_returns_valid_cache() {
        let dir = tempdir().expect("tempdir");
        let cache_dir = dir.path().join("cache");
        fs::create_dir_all(&cache_dir).expect("mkdir");

        let zero_spec = TrackSpectrum {
            track_id: "track-zero".to_string(),
            fps: SPECTRUM_FPS,
            bands: LOGO_BANDS,
            frames: vec![vec![0; LOGO_BANDS]; 5],
            waveform_peaks: vec![0; WAVEFORM_PEAKS_COUNT],
        };
        fs::write(
            safe_cache_path(&cache_dir, "track-zero"),
            serde_json::to_string(&zero_spec).unwrap(),
        )
        .unwrap();
        assert!(
            load_cached_spectrum("track-zero", &cache_dir).is_none(),
            "all-zero spectrum cache must be ignored so it self-heals"
        );

        let mut non_zero_frame = vec![0; LOGO_BANDS];
        non_zero_frame[3] = 128;
        let valid_spec = TrackSpectrum {
            track_id: "track-valid".to_string(),
            fps: SPECTRUM_FPS,
            bands: LOGO_BANDS,
            frames: vec![non_zero_frame],
            waveform_peaks: vec![120; WAVEFORM_PEAKS_COUNT],
        };
        fs::write(
            safe_cache_path(&cache_dir, "track-valid"),
            serde_json::to_string(&valid_spec).unwrap(),
        )
        .unwrap();
        assert_eq!(
            load_cached_spectrum("track-valid", &cache_dir),
            Some(valid_spec)
        );
    }
}
