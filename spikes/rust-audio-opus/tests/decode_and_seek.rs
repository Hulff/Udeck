use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;

use rust_audio_opus::{decode_any_and_seek, probe_mpris_controls};

fn generate_test_audio(ext: &str, codec: &str) -> PathBuf {
    let path = std::env::temp_dir().join(format!("udeck_spike_440hz.{ext}"));
    let status = Command::new("ffmpeg")
        .args([
            "-y",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=2",
            "-c:a",
            codec,
            path.to_str().expect("valid utf-8 temp path"),
        ])
        .status()
        .expect("ffmpeg should run to generate spike fixture");
    assert!(status.success(), "ffmpeg failed generating {ext}");
    path
}

#[test]
fn decodes_and_seeks_opus_via_symphonia_and_libopus() {
    let path = generate_test_audio("opus", "libopus");
    let summary = decode_any_and_seek(&path, Duration::from_secs(1))
        .expect("opus decode and seek should succeed");
    assert!(summary.total_samples > 48_000, "expected >1s of PCM samples");
    assert!(summary.seek_succeeded, "expected opus seek to succeed");
    assert!(
        summary.samples_after_seek > 0 && summary.samples_after_seek < summary.total_samples,
        "expected fewer samples after 1s seek: total={}, after={}",
        summary.total_samples,
        summary.samples_after_seek
    );
    let _ = std::fs::remove_file(path);
}

#[test]
fn decodes_and_seeks_m4a_via_symphonia() {
    let path = generate_test_audio("m4a", "aac");
    let summary = decode_any_and_seek(&path, Duration::from_secs(1))
        .expect("m4a decode and seek should succeed");
    assert!(summary.total_samples > 44_100, "expected >1s of PCM samples");
    assert!(summary.seek_succeeded, "expected m4a seek to succeed");
    assert!(
        summary.samples_after_seek > 0 && summary.samples_after_seek < summary.total_samples,
        "expected fewer samples after 1s seek: total={}, after={}",
        summary.total_samples,
        summary.samples_after_seek
    );
    let _ = std::fs::remove_file(path);
}

#[test]
fn constructs_souvlaki_mpris_controls() {
    probe_mpris_controls().expect("souvlaki probe");
}
