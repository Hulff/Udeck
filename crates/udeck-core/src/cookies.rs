use std::fs;
use std::io::Write;
use std::path::Path;
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

pub const MAX_COOKIES_BYTES: usize = 512 * 1024;
pub const MAX_RAW_COOKIES_READ_BYTES: usize = 16 * 1024 * 1024;
pub const ALLOWED_COOKIE_BROWSERS: &[&str] = &["chrome", "firefox", "edge", "brave", "chromium"];

pub fn normalize_cookie_browser(browser: &str) -> Result<&'static str, String> {
    let normalized = browser.trim().to_ascii_lowercase();
    ALLOWED_COOKIE_BROWSERS
        .iter()
        .copied()
        .find(|&allowed| allowed == normalized)
        .ok_or_else(|| {
            format!(
                "Navegador não suportado: '{}'. Use um dos navegadores suportados: {}.",
                browser.trim(),
                ALLOWED_COOKIE_BROWSERS.join(", ")
            )
        })
}

/// Serializes `(domain, cookie_header)` pairs (such as Android `CookieManager.getCookie` strings)
/// into a 7-column Netscape `cookies.txt` payload with a 30-day expiry and validates the result.
pub fn serialize_cookie_pairs_to_netscape(
    pairs: &[(&str, &str)],
    now_epoch_sec: u64,
) -> Result<String, String> {
    let expiry = now_epoch_sec.saturating_add(30 * 24 * 60 * 60);
    let mut out = String::from("# Netscape HTTP Cookie File\n");

    for &(raw_domain, cookie_header) in pairs {
        let domain = raw_domain.trim();
        if domain.is_empty() || cookie_header.trim().is_empty() {
            continue;
        }
        let netscape_domain = if domain.starts_with('.') {
            domain.to_string()
        } else {
            format!(".{domain}")
        };

        for part in cookie_header.split(';') {
            let trimmed = part.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Some((raw_name, raw_value)) = trimmed.split_once('=') else {
                continue;
            };
            let name = raw_name.trim();
            let value = raw_value.trim();
            if name.is_empty() {
                continue;
            }
            out.push_str(&format!(
                "{netscape_domain}\tTRUE\t/\tTRUE\t{expiry}\t{name}\t{value}\n"
            ));
        }
    }

    validate_netscape_cookies(&out)?;
    Ok(out)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct YtdlpCookiesStatus {
    pub configured: bool,
    pub entry_count: usize,
    pub updated_at_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cancelled: Option<bool>,
}

fn is_youtube_or_google_domain(domain: &str) -> bool {
    let d = domain.trim().trim_start_matches('.').to_ascii_lowercase();
    d == "youtube.com"
        || d.ends_with(".youtube.com")
        || d == "youtu.be"
        || d.ends_with(".youtu.be")
        || d == "google.com"
        || d.ends_with(".google.com")
}

/// Validates a Netscape `cookies.txt` payload and returns the number of valid cookie entries.
pub fn validate_netscape_cookies(content: &str) -> Result<usize, String> {
    if content.trim().is_empty() {
        return Err("O arquivo de cookies está vazio.".to_string());
    }
    if content.len() > MAX_COOKIES_BYTES {
        return Err(
            "O arquivo de cookies excede o limite de 512 KB. Exporte apenas os cookies do YouTube."
                .to_string(),
        );
    }

    let mut entry_count = 0usize;
    let mut has_youtube_domain = false;

    for raw_line in content.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let effective = if let Some(rest) = trimmed.strip_prefix("#HttpOnly_") {
            rest
        } else if trimmed.starts_with('#') {
            continue;
        } else {
            trimmed
        };

        let cols: Vec<&str> = effective.split('\t').collect();
        if cols.len() != 7 || cols[0].trim().is_empty() || cols[5].trim().is_empty() {
            continue;
        }
        entry_count += 1;
        if is_youtube_or_google_domain(cols[0]) {
            has_youtube_domain = true;
        }
    }

    if entry_count == 0 {
        return Err(
            "Formato inválido: selecione ou cole um arquivo cookies.txt no formato Netscape (7 colunas separadas por Tab)."
                .to_string(),
        );
    }
    if !has_youtube_domain {
        return Err(
            "Nenhum cookie do YouTube encontrado no arquivo. Exporte os cookies enquanto estiver conectado em youtube.com."
                .to_string(),
        );
    }

    Ok(entry_count)
}

pub fn read_cookies_status(path: &Path) -> YtdlpCookiesStatus {
    let Ok(meta) = fs::metadata(path) else {
        return YtdlpCookiesStatus {
            configured: false,
            entry_count: 0,
            updated_at_ms: None,
            cancelled: None,
        };
    };
    if !meta.is_file() || meta.len() == 0 {
        return YtdlpCookiesStatus {
            configured: false,
            entry_count: 0,
            updated_at_ms: None,
            cancelled: None,
        };
    }

    let entry_count = fs::read_to_string(path)
        .ok()
        .and_then(|content| validate_netscape_cookies(&content).ok())
        .unwrap_or(0);
    let updated_at_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64);

    YtdlpCookiesStatus {
        configured: entry_count > 0,
        entry_count,
        updated_at_ms,
        cancelled: None,
    }
}

/// Filters a Netscape `cookies.txt` payload to keep only YouTube/Google domains
/// before enforcing `MAX_COOKIES_BYTES` (512 KB), preventing third-party cookie
/// leakage and false size rejections on full-browser exports.
pub fn filter_youtube_cookies(content: &str) -> Result<String, String> {
    if content.trim().is_empty() {
        return Err("O arquivo de cookies está vazio.".to_string());
    }

    let mut total_valid_entries = 0usize;
    let mut kept_lines: Vec<String> = Vec::new();

    for raw_line in content.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let effective = if let Some(rest) = trimmed.strip_prefix("#HttpOnly_") {
            rest
        } else if trimmed.starts_with('#') {
            continue;
        } else {
            trimmed
        };

        let cols: Vec<&str> = effective.split('\t').collect();
        if cols.len() != 7 || cols[0].trim().is_empty() || cols[5].trim().is_empty() {
            continue;
        }
        total_valid_entries += 1;
        if is_youtube_or_google_domain(cols[0]) {
            kept_lines.push(trimmed.to_string());
        }
    }

    if total_valid_entries == 0 {
        return Err(
            "Formato inválido: selecione ou cole um arquivo cookies.txt no formato Netscape (7 colunas separadas por Tab)."
                .to_string(),
        );
    }
    if kept_lines.is_empty() {
        return Err(
            "Nenhum cookie do YouTube encontrado no arquivo. Exporte os cookies enquanto estiver conectado em youtube.com."
                .to_string(),
        );
    }

    let mut filtered = String::from("# Netscape HTTP Cookie File\n");
    for line in &kept_lines {
        filtered.push_str(line);
        filtered.push('\n');
    }

    if filtered.len() > MAX_COOKIES_BYTES {
        return Err(
            "O arquivo de cookies excede o limite de 512 KB. Exporte apenas os cookies do YouTube."
                .to_string(),
        );
    }

    Ok(filtered)
}

pub fn save_cookies_file(path: &Path, content: &str) -> Result<YtdlpCookiesStatus, String> {
    let filtered = filter_youtube_cookies(content)?;

    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Falha ao preparar pasta de cookies: {e}"))?;
    }

    let tmp_path = path.with_extension("txt.tmp");
    let _ = fs::remove_file(&tmp_path);

    let mut opts = fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }

    let mut file = opts
        .open(&tmp_path)
        .map_err(|e| format!("Falha ao criar arquivo temporário de cookies: {e}"))?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = file.set_permissions(fs::Permissions::from_mode(0o600));
    }

    if let Err(e) = file.write_all(filtered.as_bytes()) {
        drop(file);
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Falha ao gravar arquivo temporário de cookies: {e}"));
    }
    if let Err(e) = file.sync_all() {
        drop(file);
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Falha ao sincronizar arquivo temporário de cookies: {e}"));
    }
    drop(file);

    if let Err(e) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Falha ao salvar cookies: {e}"));
    }

    Ok(read_cookies_status(path))
}

pub fn clear_cookies_file(path: &Path) -> Result<YtdlpCookiesStatus, String> {
    if path.exists() {
        fs::remove_file(path).map_err(|e| format!("Falha ao remover cookies: {e}"))?;
    }
    Ok(YtdlpCookiesStatus {
        configured: false,
        entry_count: 0,
        updated_at_ms: None,
        cancelled: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_NETSCAPE_COOKIES: &str = "\
# Netscape HTTP Cookie File
# https://curl.haxx.se/docs/http-cookies.html
# This file was generated by Get cookies.txt LOCALLY

.youtube.com\tTRUE\t/\tTRUE\t1799999999\tPREF\tf6=400
#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t1799999999\tLOGIN_INFO\tabc123xyz
";

    #[test]
    fn validates_netscape_cookies_including_httponly_lines() {
        let count = validate_netscape_cookies(SAMPLE_NETSCAPE_COOKIES).unwrap();
        assert_eq!(count, 2);
    }

    #[test]
    fn rejects_empty_json_non_youtube_and_oversized_cookies() {
        assert!(validate_netscape_cookies("   \n ").is_err());
        assert!(validate_netscape_cookies(r#"[{"name":"SID","value":"1"}]"#).is_err());

        let non_youtube = ".example.com\tTRUE\t/\tTRUE\t1799999999\tsid\t123\n";
        assert!(validate_netscape_cookies(non_youtube).is_err());

        let oversized = format!(
            ".youtube.com\tTRUE\t/\tTRUE\t1799999999\tPREF\t{}\n",
            "a".repeat(MAX_COOKIES_BYTES)
        );
        assert!(validate_netscape_cookies(&oversized).is_err());
    }

    #[test]
    fn save_read_and_clear_cookies_lifecycle() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("yt-dlp/cookies.txt");

        let initial = read_cookies_status(&path);
        assert!(!initial.configured);
        assert_eq!(initial.entry_count, 0);

        let saved = save_cookies_file(&path, SAMPLE_NETSCAPE_COOKIES).unwrap();
        assert!(saved.configured);
        assert_eq!(saved.entry_count, 2);
        assert!(saved.updated_at_ms.is_some());
        assert!(path.is_file());

        let cleared = clear_cookies_file(&path).unwrap();
        assert!(!cleared.configured);
        assert_eq!(cleared.entry_count, 0);
        assert!(!path.exists());
    }

    #[test]
    fn allowed_cookie_browsers_contains_expected_browsers() {
        for expected in ["chrome", "firefox", "edge", "brave", "chromium"] {
            assert!(
                ALLOWED_COOKIE_BROWSERS.contains(&expected),
                "missing {expected} in ALLOWED_COOKIE_BROWSERS"
            );
        }
    }

    #[test]
    fn serializes_webview_cookie_pairs_to_valid_netscape_cookies() {
        let now = 1_700_000_000u64;
        let pairs = [
            (".youtube.com", "PREF=f6=400; LOGIN_INFO=abc=def=="),
            ("google.com", "SID=xyz123; __Secure-3PAPISID=papisid_val"),
            (".youtube.com", ""),
        ];

        let netscape = serialize_cookie_pairs_to_netscape(&pairs, now).unwrap();
        let count = validate_netscape_cookies(&netscape).unwrap();
        assert_eq!(count, 4);

        let expected_exp = (now + 30 * 24 * 60 * 60).to_string();
        assert!(netscape.contains(&format!(
            ".youtube.com\tTRUE\t/\tTRUE\t{expected_exp}\tPREF\tf6=400"
        )));
        assert!(netscape.contains(&format!(
            ".youtube.com\tTRUE\t/\tTRUE\t{expected_exp}\tLOGIN_INFO\tabc=def=="
        )));
        assert!(netscape.contains(&format!(
            ".google.com\tTRUE\t/\tTRUE\t{expected_exp}\tSID\txyz123"
        )));
        assert!(netscape.contains(&format!(
            ".google.com\tTRUE\t/\tTRUE\t{expected_exp}\t__Secure-3PAPISID\tpapisid_val"
        )));
    }

    #[test]
    fn serialize_cookie_pairs_rejects_empty_or_non_youtube_pairs() {
        assert!(serialize_cookie_pairs_to_netscape(&[(".youtube.com", "   ")], 1_700_000_000).is_err());
        assert!(serialize_cookie_pairs_to_netscape(&[("example.com", "SID=123")], 1_700_000_000).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn save_cookies_file_creates_with_0600_mode_atomically() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("yt-dlp/cookies.txt");

        save_cookies_file(&path, SAMPLE_NETSCAPE_COOKIES).unwrap();
        let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "cookies file must have mode 0600, got {:o}", mode);
        assert!(!path.with_extension("txt.tmp").exists());
    }

    #[test]
    fn filter_youtube_cookies_strips_third_party_domains_and_preserves_httponly() {
        let raw = "\
# Netscape HTTP Cookie File
.bank.example.com\tTRUE\t/\tTRUE\t1799999999\tSESSION\tsecret_bank
.github.com\tTRUE\t/\tTRUE\t1799999999\tuser_session\tsecret_gh
notyoutube.com\tTRUE\t/\tTRUE\t1799999999\tSID\tspoof
fakegoogle.com\tTRUE\t/\tTRUE\t1799999999\tSID\tspoof2
.youtube.com\tTRUE\t/\tTRUE\t1799999999\tPREF\tf6=400
#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t1799999999\tLOGIN_INFO\tabc123
m.youtube.com\tFALSE\t/\tTRUE\t1799999999\tVISITOR\tv1
.youtu.be\tTRUE\t/\tTRUE\t1799999999\tYB\t1
accounts.google.com\tTRUE\t/\tTRUE\t1799999999\tLSID\tlsid_val
";
        let filtered = filter_youtube_cookies(raw).unwrap();
        assert!(!filtered.contains("bank.example.com"));
        assert!(!filtered.contains("github.com"));
        assert!(!filtered.contains("notyoutube.com"));
        assert!(!filtered.contains("fakegoogle.com"));
        assert!(filtered.contains(".youtube.com\tTRUE\t/\tTRUE\t1799999999\tPREF\tf6=400"));
        assert!(filtered.contains("#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t1799999999\tLOGIN_INFO\tabc123"));
        assert!(filtered.contains("m.youtube.com\tFALSE\t/\tTRUE\t1799999999\tVISITOR\tv1"));
        assert!(filtered.contains(".youtu.be\tTRUE\t/\tTRUE\t1799999999\tYB\t1"));
        assert!(filtered.contains("accounts.google.com\tTRUE\t/\tTRUE\t1799999999\tLSID\tlsid_val"));
        assert_eq!(validate_netscape_cookies(&filtered).unwrap(), 5);
    }

    #[test]
    fn filter_allows_over_512kb_raw_when_youtube_subset_fits_and_rejects_oversized_youtube() {
        let big_third_party = format!(
            ".other-site.com\tTRUE\t/\tTRUE\t1799999999\tBIG\t{}\n",
            "x".repeat(MAX_COOKIES_BYTES + 1024)
        );
        let raw = format!("{big_third_party}.youtube.com\tTRUE\t/\tTRUE\t1799999999\tLOGIN_INFO\tok\n");
        let filtered = filter_youtube_cookies(&raw).unwrap();
        assert!(!filtered.contains("other-site.com"));
        assert_eq!(validate_netscape_cookies(&filtered).unwrap(), 1);

        let oversized_yt = format!(
            ".youtube.com\tTRUE\t/\tTRUE\t1799999999\tPREF\t{}\n",
            "y".repeat(MAX_COOKIES_BYTES)
        );
        assert!(filter_youtube_cookies(&oversized_yt).is_err());
    }

    #[test]
    fn save_cookies_file_writes_only_youtube_and_google_domains() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("yt-dlp/cookies.txt");
        let raw = "\
.bank.example.com\tTRUE\t/\tTRUE\t1799999999\tBANK\tsecret
.youtube.com\tTRUE\t/\tTRUE\t1799999999\tLOGIN_INFO\tok
.google.com\tTRUE\t/\tTRUE\t1799999999\tSAPISID\tsap
";
        let status = save_cookies_file(&path, raw).unwrap();
        assert!(status.configured);
        assert_eq!(status.entry_count, 2);
        let on_disk = fs::read_to_string(&path).unwrap();
        assert!(!on_disk.contains("bank.example.com"));
        assert!(on_disk.contains("LOGIN_INFO"));
        assert!(on_disk.contains("SAPISID"));
    }
}
