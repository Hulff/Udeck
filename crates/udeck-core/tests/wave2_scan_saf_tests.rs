use std::fs;
use std::path::Path;
use std::process::Command;

use udeck_core::db::Database;
use udeck_core::scanner::reconcile_library;

fn generate_audio(path: &Path, codec: &str) {
    let status = Command::new("ffmpeg")
        .args([
            "-y",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=1",
            "-c:a",
            codec,
            path.to_str().expect("utf8 path"),
        ])
        .status()
        .expect("ffmpeg available");
    assert!(status.success(), "ffmpeg failed generating {:?}", path);
}

#[test]
fn f10_f20_reconcile_skips_corrupt_and_unreadable_and_ignores_symlinks() {
    let temp = tempfile::tempdir().expect("tempdir");
    let music_dir = temp.path().join("Music");
    let trash_dir = music_dir.join(".trash");
    let outside_dir = temp.path().join("Outside");
    fs::create_dir_all(&trash_dir).expect("create trash");
    fs::create_dir_all(&outside_dir).expect("create outside");

    let good_file = music_dir.join("good.m4a");
    generate_audio(&good_file, "aac");

    let corrupt_file = music_dir.join("corrupt.m4a");
    fs::write(&corrupt_file, b"not-a-valid-m4a-file-at-all").expect("write corrupt");

    #[cfg(unix)]
    let unreadable_file = {
        use std::os::unix::fs::PermissionsExt;
        let p = music_dir.join("unreadable.m4a");
        generate_audio(&p, "aac");
        fs::set_permissions(&p, fs::Permissions::from_mode(0o000)).expect("chmod 000");
        p
    };

    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let outside_audio = outside_dir.join("secret.m4a");
        generate_audio(&outside_audio, "aac");
        symlink(&outside_dir, music_dir.join("linked_outside")).expect("create symlink");
    }

    let db = Database::open_in_memory().expect("in-memory db");
    let result = reconcile_library(&db, &music_dir, &trash_dir);

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&unreadable_file, fs::Permissions::from_mode(0o644));
    }

    let stats = result.expect("reconcile_library must not abort on corrupt or unreadable files");
    let tracks = db.list_tracks("", true).expect("list tracks");
    assert_eq!(tracks.len(), 1, "only good.m4a should be indexed; got: {:?}", tracks);
    assert!(tracks[0].path.ends_with("good.m4a"));
    assert!(
        stats.scanned >= 1,
        "expected at least good.m4a to be scanned"
    );
    assert_eq!(stats.added, 1);
}
