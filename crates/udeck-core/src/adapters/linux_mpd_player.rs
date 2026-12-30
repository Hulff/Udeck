use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpStream, UnixStream};

use crate::db::Database;
use crate::error::{CoreError, CoreResult};
use crate::mpd_path_mapping::{map_library_path_to_mpd_uri, validate_library_inside_mpd};
use crate::ports::{Player, PlayerOptions, PlayerState, QueueItem};

#[derive(Debug, Clone)]
pub enum MpdEndpoint {
    Unix(PathBuf),
    Tcp { host: String, port: u16 },
}

pub struct LinuxMpdPlayer {
    endpoint: MpdEndpoint,
    library_root: PathBuf,
    mpd_music_dir: PathBuf,
    db: Arc<Database>,
    known_track_ids: Mutex<HashMap<String, String>>,
}

impl LinuxMpdPlayer {
    pub fn new(
        endpoint: MpdEndpoint,
        library_root: PathBuf,
        mpd_music_dir: PathBuf,
        db: Arc<Database>,
    ) -> Self {
        Self {
            endpoint,
            library_root,
            mpd_music_dir,
            db,
            known_track_ids: Mutex::new(HashMap::new()),
        }
    }

    pub fn validate_library_boundary(&self) -> CoreResult<()> {
        validate_library_inside_mpd(
            &self.library_root.to_string_lossy(),
            &self.mpd_music_dir.to_string_lossy(),
        )?;
        Ok(())
    }

    fn quote_arg(arg: &str) -> CoreResult<String> {
        if arg.contains(['\n', '\r', '\0']) {
            return Err(CoreError::Validation(
                "Argumento MPD contém caractere de controle proibido (\\r, \\n ou \\0).".into(),
            ));
        }
        let escaped = arg.replace('\\', "\\\\").replace('"', "\\\"");
        Ok(format!("\"{escaped}\""))
    }

    async fn send_commands(&self, commands: &[String]) -> CoreResult<Vec<(String, String)>> {
        let payload = if commands.len() == 1 {
            format!("{}\nclose\n", commands[0])
        } else {
            format!("command_list_begin\n{}\ncommand_list_end\nclose\n", commands.join("\n"))
        };

        let raw_lines = match &self.endpoint {
            MpdEndpoint::Unix(path) => {
                let mut stream = UnixStream::connect(path)
                    .await
                    .map_err(|e| CoreError::Playback(format!("MPD Unix connect failed: {e}")))?;
                Self::exchange(&mut stream, &payload).await?
            }
            MpdEndpoint::Tcp { host, port } => {
                let addr = format!("{host}:{port}");
                let mut stream = TcpStream::connect(&addr)
                    .await
                    .map_err(|e| CoreError::Playback(format!("MPD TCP connect failed: {e}")))?;
                Self::exchange(&mut stream, &payload).await?
            }
        };

        let mut pairs = Vec::new();
        for line in raw_lines {
            if line == "OK" || line.starts_with("OK MPD") {
                continue;
            }
            if let Some(err) = line.strip_prefix("ACK ") {
                return Err(CoreError::Playback(format!("MPD error: {err}")));
            }
            if let Some((k, v)) = line.split_once(": ") {
                pairs.push((k.to_string(), v.to_string()));
            }
        }
        Ok(pairs)
    }

    async fn exchange<S>(stream: &mut S, payload: &str) -> CoreResult<Vec<String>>
    where
        S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
    {
        let (reader_half, mut writer_half) = tokio::io::split(stream);
        let mut reader = BufReader::new(reader_half);
        let mut greeting = String::new();
        reader
            .read_line(&mut greeting)
            .await
            .map_err(|e| CoreError::Playback(format!("MPD greeting failed: {e}")))?;
        if !greeting.starts_with("OK MPD") {
            return Err(CoreError::Playback(format!("Unexpected MPD greeting: {greeting}")));
        }

        writer_half
            .write_all(payload.as_bytes())
            .await
            .map_err(|e| CoreError::Playback(format!("MPD write failed: {e}")))?;
        writer_half
            .flush()
            .await
            .map_err(|e| CoreError::Playback(format!("MPD flush failed: {e}")))?;

        let mut lines = Vec::new();
        loop {
            let mut line = String::new();
            let n = reader
                .read_line(&mut line)
                .await
                .map_err(|e| CoreError::Playback(format!("MPD read failed: {e}")))?;
            if n == 0 {
                break;
            }
            let trimmed = line.trim_end_matches(['\r', '\n']).to_string();
            let is_done = trimmed == "OK" || trimmed.starts_with("ACK ");
            lines.push(trimmed);
            if is_done {
                break;
            }
        }
        Ok(lines)
    }

    fn track_to_mpd_uri(&self, track_path: &str) -> CoreResult<String> {
        let abs = Path::new(track_path);
        let rel = abs.strip_prefix(&self.library_root).map_err(|_| {
            CoreError::Validation(
                "Biblioteca fora do music_directory do MPD: faixa fora da pasta configurada."
                    .into(),
            )
        })?;
        map_library_path_to_mpd_uri(
            &self.library_root.to_string_lossy(),
            &self.mpd_music_dir.to_string_lossy(),
            &rel.to_string_lossy(),
        )
    }

    fn parse_status(pairs: &[(String, String)], queue: &[QueueItem]) -> PlayerState {
        let map: HashMap<&str, &str> = pairs
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect();
        let status = match map.get("state").copied() {
            Some("play") => "playing",
            Some("pause") => "paused",
            _ => "stopped",
        }
        .to_string();
        let queue_position = map.get("song").and_then(|s| s.parse::<usize>().ok());
        let current_track_id = queue_position
            .and_then(|pos| queue.get(pos))
            .map(|item| item.track_id.clone());
        let elapsed_sec = map
            .get("elapsed")
            .and_then(|s| s.parse::<f64>().ok())
            .unwrap_or(0.0);
        let duration_sec = map
            .get("duration")
            .and_then(|s| s.parse::<f64>().ok());
        let volume = map
            .get("volume")
            .and_then(|s| s.parse::<i64>().ok())
            .map(|v| v.clamp(0, 100) as u8)
            .unwrap_or(78);

        PlayerState {
            status,
            current_track_id,
            queue_position,
            elapsed_sec,
            duration_sec,
            volume,
            options: PlayerOptions {
                random: map.get("random").copied() == Some("1"),
                repeat: map.get("repeat").copied() == Some("1"),
                single: map.get("single").copied() == Some("1"),
                consume: map.get("consume").copied() == Some("1"),
            },
            queue_version: 0,
            can_restore_order: false,
        }
    }
}

#[async_trait]
impl Player for LinuxMpdPlayer {
    async fn state(&self) -> CoreResult<PlayerState> {
        let q = self.queue().await?;
        let pairs = self.send_commands(&["status".into()]).await?;
        Ok(Self::parse_status(&pairs, &q))
    }

    async fn queue(&self) -> CoreResult<Vec<QueueItem>> {
        let pairs = self.send_commands(&["playlistinfo".into()]).await?;
        let mut items = Vec::new();
        let mut cur_file = String::new();
        let mut cur_title = String::new();
        let mut cur_artist = String::new();
        let mut cur_dur: Option<u32> = None;

        let flush = |file: &mut String,
                     title: &mut String,
                     artist: &mut String,
                     dur: &mut Option<u32>,
                     out: &mut Vec<QueueItem>| {
            if !file.is_empty() {
                let full_path = self.mpd_music_dir.join(&*file);
                let full_path_str = full_path.to_string_lossy().into_owned();
                let db_id = self
                    .db
                    .get_track_by_path(&full_path_str)
                    .ok()
                    .flatten()
                    .map(|t| t.id);
                let track_id = if let Some(id) = db_id {
                    if let Ok(mut cache) = self.known_track_ids.lock() {
                        cache.insert(full_path_str.clone(), id.clone());
                    }
                    id
                } else {
                    self.known_track_ids
                        .lock()
                        .ok()
                        .and_then(|c| c.get(&full_path_str).cloned())
                        .unwrap_or_else(|| file.clone())
                };
                out.push(QueueItem {
                    track_id,
                    path: full_path_str,
                    title: if title.is_empty() {
                        file.clone()
                    } else {
                        title.clone()
                    },
                    artist: artist.clone(),
                    duration_sec: *dur,
                });
                file.clear();
                title.clear();
                artist.clear();
                *dur = None;
            }
        };

        for (k, v) in pairs {
            match k.as_str() {
                "file" => {
                    flush(
                        &mut cur_file,
                        &mut cur_title,
                        &mut cur_artist,
                        &mut cur_dur,
                        &mut items,
                    );
                    cur_file = v;
                }
                "Title" => cur_title = v,
                "Artist" => cur_artist = v,
                "Time" => cur_dur = v.parse::<u32>().ok(),
                _ => {}
            }
        }
        flush(
            &mut cur_file,
            &mut cur_title,
            &mut cur_artist,
            &mut cur_dur,
            &mut items,
        );
        Ok(items)
    }

    async fn play(&self, track_ids: Vec<String>, start_index: usize) -> CoreResult<PlayerState> {
        self.validate_library_boundary()?;
        let mut cmds = vec!["clear".to_string()];
        for tid in &track_ids {
            if let Some(t) = self.db.get_track(tid)? {
                let uri = self.track_to_mpd_uri(&t.path)?;
                cmds.push(format!("add {}", Self::quote_arg(&uri)?));
            }
        }
        if !track_ids.is_empty() {
            cmds.push(format!("play {start_index}"));
        }
        self.send_commands(&cmds).await?;
        self.state().await
    }

    async fn enqueue(&self, track_ids: Vec<String>) -> CoreResult<PlayerState> {
        self.validate_library_boundary()?;
        let mut cmds = Vec::new();
        for tid in &track_ids {
            if let Some(t) = self.db.get_track(tid)? {
                let uri = self.track_to_mpd_uri(&t.path)?;
                cmds.push(format!("add {}", Self::quote_arg(&uri)?));
            }
        }
        if !cmds.is_empty() {
            self.send_commands(&cmds).await?;
        }
        self.state().await
    }

    async fn pause(&self) -> CoreResult<PlayerState> {
        self.send_commands(&["pause 1".into()]).await?;
        self.state().await
    }

    async fn resume(&self) -> CoreResult<PlayerState> {
        self.send_commands(&["pause 0".into()]).await?;
        self.state().await
    }

    async fn next(&self) -> CoreResult<PlayerState> {
        self.send_commands(&["next".into()]).await?;
        self.state().await
    }

    async fn prev(&self) -> CoreResult<PlayerState> {
        self.send_commands(&["previous".into()]).await?;
        self.state().await
    }

    async fn seek(&self, seconds: f64) -> CoreResult<PlayerState> {
        self.send_commands(&[format!("seekcur {:.3}", seconds.max(0.0))])
            .await?;
        self.state().await
    }

    async fn set_volume(&self, volume: u8) -> CoreResult<PlayerState> {
        self.send_commands(&[format!("setvol {}", volume.min(100))])
            .await?;
        self.state().await
    }

    async fn set_options(&self, options: PlayerOptions) -> CoreResult<PlayerState> {
        let cmds = vec![
            format!("random {}", u8::from(options.random)),
            format!("repeat {}", u8::from(options.repeat)),
            format!("single {}", u8::from(options.single)),
            format!("consume {}", u8::from(options.consume)),
        ];
        self.send_commands(&cmds).await?;
        self.state().await
    }

    async fn remove_track(&self, track_id: &str) -> CoreResult<PlayerState> {
        let q = self.queue().await?;
        let mut cmds = Vec::new();
        for (pos, item) in q.iter().enumerate().rev() {
            if item.track_id == track_id {
                cmds.push(format!("delete {pos}"));
            }
        }
        if !cmds.is_empty() {
            self.send_commands(&cmds).await?;
        }
        self.state().await
    }

    async fn clear_queue(&self) -> CoreResult<PlayerState> {
        self.send_commands(&["clear".into()]).await?;
        self.state().await
    }

    async fn notify_library_updated(&self) -> CoreResult<()> {
        self.send_commands(&["update".into()]).await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::adapters::FsStorage;
    use crate::db::TrackRecord;
    use crate::trash::move_tracks_to_trash;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn warns_outside_library_and_handles_trash_of_active_mpd_queue_track() {
        let root = std::env::temp_dir().join("udeck_mpd_player_test");
        let _ = std::fs::remove_dir_all(&root);
        let mpd_music = root.join("Music");
        let udeck_music = mpd_music.join("Udeck");
        let trash_dir = udeck_music.join(".trash");
        std::fs::create_dir_all(&udeck_music).unwrap();

        let track_file = udeck_music.join("Polyphia - ABC.opus");
        std::fs::write(&track_file, b"opus").unwrap();

        let db = Arc::new(Database::open_in_memory().unwrap());
        db.upsert_track(&TrackRecord {
            id: "t1".into(),
            path: track_file.to_string_lossy().into_owned(),
            title: "ABC".into(),
            artist: "Polyphia".into(),
            album: "RTYWD".into(),
            album_artist: "".into(),
            track_number: None,
            disc_number: None,
            year: None,
            genre: "".into(),
            labels: vec![],
            duration_sec: 152,
            bitrate_kbps: 160,
            codec: "opus".into(),
            file_size_bytes: 4,
            has_cover: false,
            fingerprint: None,
            is_live: false,
            status: "present".into(),
            created_at: 1,
        })
        .unwrap();

        // 1. Warn explicitly when music_dir is outside MPD library
        let outside = LinuxMpdPlayer::new(
            MpdEndpoint::Tcp {
                host: "127.0.0.1".into(),
                port: 6600,
            },
            root.join("OtherFolder"),
            mpd_music.clone(),
            db.clone(),
        );
        assert!(outside.validate_library_boundary().is_err());

        // 2. Mock MPD TCP server to test playlist -> trash -> remove_track + update + .mpdignore
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let commands_seen = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let seen_clone = Arc::clone(&commands_seen);

        tokio::spawn(async move {
            let mut has_item = true;
            while let Ok((mut sock, _)) = listener.accept().await {
                let seen = Arc::clone(&seen_clone);
                let _ = sock.write_all(b"OK MPD 0.23.0\n").await;
                let mut reader = BufReader::new(sock);
                let mut buf = String::new();
                while reader.read_line(&mut buf).await.unwrap_or(0) > 0 {
                    let cmd = buf.trim().to_string();
                    buf.clear();
                    if cmd == "command_list_begin" || cmd == "command_list_end" {
                        continue;
                    }
                    if cmd == "close" {
                        break;
                    }
                    seen.lock().unwrap().push(cmd.clone());
                    let s = reader.get_mut();
                    if cmd == "playlistinfo" {
                        if has_item {
                            let _ = s
                                .write_all(b"file: Udeck/Polyphia - ABC.opus\nTitle: ABC\nArtist: Polyphia\nTime: 152\nOK\n")
                                .await;
                        } else {
                            let _ = s.write_all(b"OK\n").await;
                        }
                    } else if cmd == "status" {
                        let _ = s.write_all(b"state: play\nsong: 0\nvolume: 80\nOK\n").await;
                    } else if cmd.starts_with("delete ") {
                        has_item = false;
                        let _ = s.write_all(b"OK\n").await;
                    } else {
                        let _ = s.write_all(b"OK\n").await;
                    }
                }
            }
        });

        let mpd = LinuxMpdPlayer::new(
            MpdEndpoint::Tcp {
                host: "127.0.0.1".into(),
                port,
            },
            udeck_music.clone(),
            mpd_music.clone(),
            db.clone(),
        );
        assert_eq!(mpd.queue().await.unwrap().len(), 1);

        // Trash the track while it is in the active MPD queue
        let storage = FsStorage;
        move_tracks_to_trash(&db, &storage, &["t1".into()], &trash_dir, 30, Some(1000))
            .await
            .unwrap();
        assert!(trash_dir.join(".mpdignore").is_file());

        mpd.remove_track("t1").await.unwrap();
        mpd.notify_library_updated().await.unwrap();

        let log = commands_seen.lock().unwrap().clone();
        assert!(log.iter().any(|c| c == "delete 0"), "expected delete 0, got {log:?}");
        assert!(log.iter().any(|c| c == "update"), "expected update, got {log:?}");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn quote_arg_rejects_control_characters() {
        for bad in ["track.mp3\"\nkill\n", "\r", "\0", "track\r.mp3", "track\0.mp3"] {
            let err = LinuxMpdPlayer::quote_arg(bad).expect_err(&format!(
                "expected Validation error for {bad:?}"
            ));
            assert!(
                matches!(err, CoreError::Validation(_)),
                "expected CoreError::Validation, got {err:?}"
            );
        }
        assert_eq!(
            LinuxMpdPlayer::quote_arg(r#"Udeck/a "b" \c.opus"#).unwrap(),
            r#""Udeck/a \"b\" \\c.opus""#
        );
    }
}
