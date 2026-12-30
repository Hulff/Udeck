use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::{CoreError, CoreResult};

pub const SPECTRUM_FPS: u32 = 30;
pub const SPECTRUM_BANDS: usize = 24;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TrackSpectrum {
    pub track_id: String,
    pub fps: u32,
    pub bands: usize,
    pub frames: Vec<Vec<u8>>,
}

pub fn extract_or_load_spectrum(
    _track_id: &str,
    _audio_path: &Path,
    _cache_dir: &Path,
) -> CoreResult<TrackSpectrum> {
    Err(CoreError::Unsupported(
        "spectrum analyzer not implemented yet".to_string(),
    ))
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
    fn spectrum_extracts_30fps_24_bands_dominant_frequency_and_caches() {
        let dir = tempdir().expect("tempdir");
        let wav_path = dir.path().join("sine_1khz.wav");
        let cache_dir = dir.path().join("cache");
        write_synthetic_sine_wav(&wav_path, 44100, 1.0, 1000.0);

        let spectrum = extract_or_load_spectrum("track-sine-1k", &wav_path, &cache_dir)
            .expect("extract spectrum from valid wav");

        assert_eq!(spectrum.track_id, "track-sine-1k");
        assert_eq!(spectrum.fps, 30);
        assert_eq!(spectrum.bands, 24);
        assert!(
            (25..=35).contains(&spectrum.frames.len()),
            "expected ~30 frames for 1s audio at 30fps, got {}",
            spectrum.frames.len()
        );
        for frame in &spectrum.frames {
            assert_eq!(frame.len(), 24);
        }

        // Compare 1000 Hz sine against a 200 Hz sine: 1000 Hz should peak in a higher band than 200 Hz.
        let wav_low = dir.path().join("sine_200hz.wav");
        write_synthetic_sine_wav(&wav_low, 44100, 1.0, 200.0);
        let spectrum_low = extract_or_load_spectrum("track-sine-200", &wav_low, &cache_dir)
            .expect("extract spectrum from 200hz wav");

        let mid_frame_1k = &spectrum.frames[spectrum.frames.len() / 2];
        let mid_frame_200 = &spectrum_low.frames[spectrum_low.frames.len() / 2];

        let peak_band_1k = mid_frame_1k
            .iter()
            .enumerate()
            .max_by_key(|&(_, v)| v)
            .map(|(idx, _)| idx)
            .unwrap();
        let peak_band_200 = mid_frame_200
            .iter()
            .enumerate()
            .max_by_key(|&(_, v)| v)
            .map(|(idx, _)| idx)
            .unwrap();

        assert!(
            mid_frame_1k[peak_band_1k] > 100,
            "expected strong dominant band energy, got {}",
            mid_frame_1k[peak_band_1k]
        );
        assert!(
            peak_band_1k > peak_band_200,
            "expected 1kHz peak band ({peak_band_1k}) > 200Hz peak band ({peak_band_200})"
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
}
