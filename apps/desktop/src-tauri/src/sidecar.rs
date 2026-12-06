//! Pure-stdlib Python API sidecar supervisor.
//!
//! Kept free of `tauri` and external crate dependencies so unit tests can run
//! both via `cargo test` and directly via `rustc --test`.

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const READY_PREFIX: &str = "UDECK_READY ";
const STARTUP_TIMEOUT: Duration = Duration::from_secs(20);
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

static TOKEN_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ApiConnection {
    pub base_url: String,
    pub token: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SidecarLaunch {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub cwd: Option<PathBuf>,
}

pub struct SidecarGuard {
    child: Mutex<Option<Child>>,
    connection: ApiConnection,
}

impl SidecarGuard {
    pub fn spawn(base_dir: &Path) -> Result<Self, String> {
        let token = generate_ephemeral_token();
        let launch = resolve_sidecar_command_with_token(base_dir, cfg!(windows), &token);
        let mut cmd = Command::new(&launch.program);
        cmd.args(&launch.args)
            .env("UDECK_READY_LINE", "1")
            .env("UDECK_API_TOKEN", &token)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());
        if let Some(cwd) = &launch.cwd {
            cmd.current_dir(cwd);
        }

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|err| format!("Failed to spawn sidecar {:?}: {err}", launch.program))?;

        let stdout = match child.stdout.take() {
            Some(s) => s,
            None => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Sidecar stdout pipe was not available".to_string());
            }
        };

        let (tx, rx) = mpsc::channel::<Result<ApiConnection, String>>();
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line_result in reader.lines() {
                match line_result {
                    Ok(line) => {
                        if let Some(conn) = parse_ready_line(&line) {
                            let _ = tx.send(Ok(conn));
                            return;
                        }
                    }
                    Err(err) => {
                        let _ = tx.send(Err(format!("Failed reading sidecar stdout: {err}")));
                        return;
                    }
                }
            }
            let _ = tx.send(Err("Sidecar exited before emitting UDECK_READY".to_string()));
        });

        match rx.recv_timeout(STARTUP_TIMEOUT) {
            Ok(Ok(conn)) if conn.token == token => Ok(Self {
                child: Mutex::new(Some(child)),
                connection: conn,
            }),
            Ok(Ok(_)) => {
                let _ = child.kill();
                let _ = child.wait();
                Err("Sidecar reported an unexpected token".to_string())
            }
            Ok(Err(err)) => {
                let _ = child.kill();
                let _ = child.wait();
                Err(err)
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                Err("Timed out waiting for sidecar UDECK_READY handshake".to_string())
            }
        }
    }

    pub fn connection(&self) -> ApiConnection {
        self.connection.clone()
    }

    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

impl Drop for SidecarGuard {
    fn drop(&mut self) {
        self.shutdown();
    }
}

pub fn generate_ephemeral_token() -> String {
    let mut bytes = [0u8; 32];
    if !fill_os_random(&mut bytes) {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0x9E37_79B9_7F4A_7C15);
        let pid = u64::from(std::process::id());
        let seq = TOKEN_COUNTER.fetch_add(1, Ordering::Relaxed);
        let stack_addr = (&bytes as *const [u8; 32]) as usize as u64;
        let mut state = nanos ^ (pid.rotate_left(17)) ^ (seq.rotate_left(31)) ^ stack_addr;
        for chunk in bytes.chunks_exact_mut(8) {
            state = splitmix64(state);
            chunk.copy_from_slice(&state.to_le_bytes());
        }
    }
    hex_encode(&bytes)
}

#[cfg(unix)]
fn fill_os_random(buf: &mut [u8]) -> bool {
    use std::io::Read;
    if let Ok(mut file) = std::fs::File::open("/dev/urandom") {
        if file.read_exact(buf).is_ok() {
            return true;
        }
    }
    false
}

#[cfg(not(unix))]
fn fill_os_random(_buf: &mut [u8]) -> bool {
    false
}

fn splitmix64(mut x: u64) -> u64 {
    x = x.wrapping_add(0x9E37_79B9_7F4A_7C15);
    let mut z = x;
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

pub fn resolve_sidecar_command(base_dir: &Path, is_windows: bool) -> SidecarLaunch {
    let token = generate_ephemeral_token();
    resolve_sidecar_command_with_token(base_dir, is_windows, &token)
}

pub fn resolve_sidecar_command_with_token(
    base_dir: &Path,
    is_windows: bool,
    token: &str,
) -> SidecarLaunch {
    let binary_name = if is_windows { "udeck-api.exe" } else { "udeck-api" };
    let bundled = base_dir.join(binary_name);
    if bundled.is_file() {
        return SidecarLaunch {
            program: bundled,
            args: vec![
                "--host".to_string(),
                "127.0.0.1".to_string(),
                "--port".to_string(),
                "0".to_string(),
                "--token".to_string(),
                token.to_string(),
            ],
            cwd: Some(base_dir.to_path_buf()),
        };
    }

    let mut fallback_api_dir: Option<PathBuf> = None;
    for ancestor in base_dir.ancestors() {
        let api_dir = ancestor.join("core").join("python-api");
        if api_dir.is_dir() && fallback_api_dir.is_none() {
            fallback_api_dir = Some(api_dir.clone());
        }
        let venv_python = if is_windows {
            api_dir.join(".venv").join("Scripts").join("python.exe")
        } else {
            api_dir.join(".venv").join("bin").join("python")
        };
        if venv_python.is_file() {
            return SidecarLaunch {
                program: venv_python,
                args: python_sidecar_args(token),
                cwd: Some(api_dir),
            };
        }
    }

    let fallback_python = if is_windows { "python" } else { "python3" };
    SidecarLaunch {
        program: PathBuf::from(fallback_python),
        args: python_sidecar_args(token),
        cwd: fallback_api_dir,
    }
}

fn python_sidecar_args(token: &str) -> Vec<String> {
    vec![
        "-m".to_string(),
        "udeck_api".to_string(),
        "--host".to_string(),
        "127.0.0.1".to_string(),
        "--port".to_string(),
        "0".to_string(),
        "--token".to_string(),
        token.to_string(),
    ]
}

pub fn parse_ready_line(line: &str) -> Option<ApiConnection> {
    let trimmed = line.trim();
    let json_str = trimmed.strip_prefix(READY_PREFIX)?.trim();
    let fields = parse_flat_json_object(json_str)?;

    let mut port: Option<u16> = None;
    let mut token: Option<String> = None;
    let mut host: Option<String> = None;

    for (key, value) in fields {
        match key.as_str() {
            "port" => match value {
                JsonValue::Number(n) if n > 0 && n <= u64::from(u16::MAX) => {
                    port = Some(n as u16);
                }
                _ => return None,
            },
            "token" => match value {
                JsonValue::String(s) if !s.trim().is_empty() => {
                    token = Some(s);
                }
                _ => return None,
            },
            "host" => match value {
                JsonValue::String(s) => {
                    host = Some(s);
                }
                _ => return None,
            },
            _ => {}
        }
    }

    if let Some(h) = host {
        if !matches!(h.as_str(), "127.0.0.1" | "localhost" | "::1") {
            return None;
        }
    }

    let port = port?;
    let token = token?;
    Some(ApiConnection {
        base_url: format!("http://127.0.0.1:{port}"),
        token,
    })
}

enum JsonValue {
    String(String),
    Number(u64),
    Other,
}

fn parse_flat_json_object(input: &str) -> Option<Vec<(String, JsonValue)>> {
    let bytes = input.as_bytes();
    let mut pos = skip_ws(bytes, 0);
    if bytes.get(pos) != Some(&b'{') {
        return None;
    }
    pos += 1;
    let mut fields = Vec::new();
    pos = skip_ws(bytes, pos);
    if bytes.get(pos) == Some(&b'}') {
        pos = skip_ws(bytes, pos + 1);
        return if pos == bytes.len() { Some(fields) } else { None };
    }

    loop {
        pos = skip_ws(bytes, pos);
        let (key, next_pos) = parse_json_string(input, pos)?;
        pos = skip_ws(bytes, next_pos);
        if bytes.get(pos) != Some(&b':') {
            return None;
        }
        pos = skip_ws(bytes, pos + 1);
        let (val, next_pos) = parse_json_value(input, pos)?;
        fields.push((key, val));
        pos = skip_ws(bytes, next_pos);
        match bytes.get(pos) {
            Some(&b',') => pos += 1,
            Some(&b'}') => {
                pos = skip_ws(bytes, pos + 1);
                return if pos == bytes.len() { Some(fields) } else { None };
            }
            _ => return None,
        }
    }
}

fn skip_ws(bytes: &[u8], mut pos: usize) -> usize {
    while pos < bytes.len() && bytes[pos].is_ascii_whitespace() {
        pos += 1;
    }
    pos
}

fn parse_json_string(input: &str, start: usize) -> Option<(String, usize)> {
    let bytes = input.as_bytes();
    if bytes.get(start) != Some(&b'"') {
        return None;
    }
    let mut out = String::new();
    let mut chars = input[start + 1..].char_indices();
    while let Some((idx, ch)) = chars.next() {
        match ch {
            '"' => return Some((out, start + 1 + idx + 1)),
            '\\' => {
                let (_, esc) = chars.next()?;
                match esc {
                    '"' | '\\' | '/' => out.push(esc),
                    'b' => out.push('\u{0008}'),
                    'f' => out.push('\u{000C}'),
                    'n' => out.push('\n'),
                    'r' => out.push('\r'),
                    't' => out.push('\t'),
                    'u' => {
                        let mut hex = String::with_capacity(4);
                        for _ in 0..4 {
                            hex.push(chars.next()?.1);
                        }
                        let code = u32::from_str_radix(&hex, 16).ok()?;
                        out.push(char::from_u32(code)?);
                    }
                    _ => return None,
                }
            }
            c if c.is_control() => return None,
            c => out.push(c),
        }
    }
    None
}

fn parse_json_value(input: &str, start: usize) -> Option<(JsonValue, usize)> {
    let bytes = input.as_bytes();
    match bytes.get(start)? {
        b'"' => {
            let (s, next) = parse_json_string(input, start)?;
            Some((JsonValue::String(s), next))
        }
        b'0'..=b'9' => {
            let mut end = start;
            while end < bytes.len() && bytes[end].is_ascii_digit() {
                end += 1;
            }
            if end < bytes.len() && matches!(bytes[end], b'.' | b'e' | b'E') {
                return None;
            }
            let num = input[start..end].parse::<u64>().ok()?;
            Some((JsonValue::Number(num), end))
        }
        b't' if input[start..].starts_with("true") => Some((JsonValue::Other, start + 4)),
        b'f' if input[start..].starts_with("false") => Some((JsonValue::Other, start + 5)),
        b'n' if input[start..].starts_with("null") => Some((JsonValue::Other, start + 4)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_test_dir(label: &str) -> PathBuf {
        let unique = format!(
            "udeck_sidecar_test_{}_{}_{}",
            label,
            std::process::id(),
            TOKEN_COUNTER.fetch_add(1, Ordering::Relaxed)
        );
        let dir = std::env::temp_dir().join(unique);
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp test dir");
        dir
    }

    #[test]
    fn parse_ready_line_accepts_valid_payload() {
        let parsed = parse_ready_line(r#"UDECK_READY {"port":43210,"token":"abc-123"}"#);
        assert_eq!(
            parsed,
            Some(ApiConnection {
                base_url: "http://127.0.0.1:43210".to_string(),
                token: "abc-123".to_string(),
            })
        );
    }

    #[test]
    fn parse_ready_line_accepts_loopback_host() {
        let parsed =
            parse_ready_line("  UDECK_READY {\"host\":\"127.0.0.1\",\"port\":8123,\"token\":\"tok\"}\r\n");
        assert_eq!(
            parsed,
            Some(ApiConnection {
                base_url: "http://127.0.0.1:8123".to_string(),
                token: "tok".to_string(),
            })
        );
    }

    #[test]
    fn parse_ready_line_rejects_invalid_lines() {
        assert_eq!(parse_ready_line(r#"{"port":43210,"token":"abc"}"#), None);
        assert_eq!(parse_ready_line(r#"UDECK_READY {"port":0,"token":"abc"}"#), None);
        assert_eq!(parse_ready_line(r#"UDECK_READY {"port":43210,"token":""}"#), None);
        assert_eq!(parse_ready_line(r#"UDECK_READY {"port":43210,"token":"   "}"#), None);
        assert_eq!(
            parse_ready_line(r#"UDECK_READY {"host":"0.0.0.0","port":43210,"token":"abc"}"#),
            None
        );
        assert_eq!(
            parse_ready_line(r#"UDECK_READY {"host":"192.168.1.10","port":43210,"token":"abc"}"#),
            None
        );
        assert_eq!(parse_ready_line("UDECK_READY not-json"), None);
        assert_eq!(parse_ready_line("INFO starting server"), None);
    }

    #[test]
    fn resolve_sidecar_command_prefers_bundled_binary() {
        let root = temp_test_dir("prod");
        let unix_bin = root.join("udeck-api");
        let win_bin = root.join("udeck-api.exe");
        fs::write(&unix_bin, b"").expect("write unix bin");
        fs::write(&win_bin, b"").expect("write win bin");

        let unix_launch = resolve_sidecar_command_with_token(&root, false, "tok-u");
        assert_eq!(unix_launch.program, unix_bin);
        assert_eq!(
            unix_launch.args,
            vec!["--host", "127.0.0.1", "--port", "0", "--token", "tok-u"]
        );

        let win_launch = resolve_sidecar_command_with_token(&root, true, "tok-w");
        assert_eq!(win_launch.program, win_bin);
        assert_eq!(
            win_launch.args,
            vec!["--host", "127.0.0.1", "--port", "0", "--token", "tok-w"]
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn resolve_sidecar_command_finds_venv_for_linux_and_windows() {
        let root = temp_test_dir("dev");
        let base_dir = root.join("apps/desktop/src-tauri/target/debug");
        let unix_py = root.join("core/python-api/.venv/bin/python");
        let win_py = root.join("core/python-api/.venv/Scripts/python.exe");
        fs::create_dir_all(&base_dir).expect("create target dir");
        fs::create_dir_all(unix_py.parent().unwrap()).expect("create unix venv");
        fs::create_dir_all(win_py.parent().unwrap()).expect("create win venv");
        fs::write(&unix_py, b"").expect("write unix py");
        fs::write(&win_py, b"").expect("write win py");

        let unix_launch = resolve_sidecar_command_with_token(&base_dir, false, "dev-tok");
        assert_eq!(unix_launch.program, unix_py);
        assert_eq!(unix_launch.cwd, Some(root.join("core/python-api")));
        assert_eq!(
            unix_launch.args,
            vec!["-m", "udeck_api", "--host", "127.0.0.1", "--port", "0", "--token", "dev-tok"]
        );

        let win_launch = resolve_sidecar_command_with_token(&base_dir, true, "dev-tok");
        assert_eq!(win_launch.program, win_py);
        assert_eq!(win_launch.cwd, Some(root.join("core/python-api")));
        assert_eq!(
            win_launch.args,
            vec!["-m", "udeck_api", "--host", "127.0.0.1", "--port", "0", "--token", "dev-tok"]
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn resolve_sidecar_command_falls_back_to_system_python() {
        let root = temp_test_dir("fallback");
        let unix_launch = resolve_sidecar_command(&root, false);
        assert_eq!(unix_launch.program, PathBuf::from("python3"));
        assert_eq!(unix_launch.args.get(0..2), Some(&["-m".to_string(), "udeck_api".to_string()][..]));

        let win_launch = resolve_sidecar_command(&root, true);
        assert_eq!(win_launch.program, PathBuf::from("python"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn generate_ephemeral_token_is_unique_and_non_empty() {
        let a = generate_ephemeral_token();
        let b = generate_ephemeral_token();
        assert_eq!(a.len(), 64);
        assert_eq!(b.len(), 64);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }
}
