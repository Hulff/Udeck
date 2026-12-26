use std::fs;
use std::io::Write;
use std::path::Path;
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

pub const MAX_COOKIES_BYTES: usize = 512 * 1024;
pub const MAX_RAW_COOKIES_READ_BYTES: usize = 16 * 1024 * 1024;
pub const COOKIE_TEST_VIDEO_URL: &str = "https://www.youtube.com/watch?v=jNQXAC9IVRw";
pub const COOKIE_TEST_TIMEOUT_SECS: u64 = 60;
pub const ALLOWED_COOKIE_BROWSERS: &[&str] = &["chrome", "firefox", "edge", "brave", "chromium"];

fn current_epoch_sec() -> u64 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn parse_netscape_expiry(raw: &str) -> Option<u64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(v) = trimmed.parse::<u64>() {
        return Some(v);
    }
    if let Ok(f) = trimmed.parse::<f64>() {
        if f.is_finite() && f >= 0.0 {
            return Some(f.trunc() as u64);
        }
    }
    None
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CookiesSessionCheckStatus {
    Working,
    Rejected,
    YtdlpError,
    Untestable,
}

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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_auth_cookies: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_check_status: Option<CookiesSessionCheckStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_check_message: Option<String>,
}

/// Returns `true` when the Netscape `cookies.txt` content includes both `LOGIN_INFO`
/// and either `SAPISID` or `__Secure-3PAPISID` with non-empty, non-expired values on YouTube/Google domains.
pub fn has_youtube_auth_cookies(content: &str) -> bool {
    has_youtube_auth_cookies_at(content, current_epoch_sec())
}

pub fn has_youtube_auth_cookies_at(content: &str, now_epoch_sec: u64) -> bool {
    let mut has_login_info = false;
    let mut has_sapisid = false;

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
        if cols.len() != 7 || !is_youtube_or_google_domain(cols[0]) {
            continue;
        }
        let Some(expiry) = parse_netscape_expiry(cols[4]) else {
            continue;
        };
        if expiry > 0 && expiry <= now_epoch_sec {
            continue;
        }
        let name = cols[5].trim();
        let value = cols[6].trim();
        if value.is_empty() {
            continue;
        }
        if name == "LOGIN_INFO" {
            has_login_info = true;
        } else if name == "SAPISID" || name == "__Secure-3PAPISID" {
            has_sapisid = true;
        }
    }

    has_login_info && has_sapisid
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
    read_cookies_status_at(path, current_epoch_sec())
}

pub fn read_cookies_status_at(path: &Path, now_epoch_sec: u64) -> YtdlpCookiesStatus {
    let Ok(meta) = fs::metadata(path) else {
        return YtdlpCookiesStatus {
            configured: false,
            entry_count: 0,
            updated_at_ms: None,
            cancelled: None,
            has_auth_cookies: None,
            session_check_status: None,
            session_check_message: None,
        };
    };
    if !meta.is_file() || meta.len() == 0 {
        return YtdlpCookiesStatus {
            configured: false,
            entry_count: 0,
            updated_at_ms: None,
            cancelled: None,
            has_auth_cookies: None,
            session_check_status: None,
            session_check_message: None,
        };
    }

    let content = fs::read_to_string(path).ok();
    let entry_count = content
        .as_deref()
        .and_then(|c| validate_netscape_cookies(c).ok())
        .unwrap_or(0);
    let has_auth_cookies = if entry_count > 0 {
        content
            .as_deref()
            .map(|c| has_youtube_auth_cookies_at(c, now_epoch_sec))
    } else {
        None
    };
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
        has_auth_cookies,
        session_check_status: None,
        session_check_message: None,
    }
}

/// Filters a Netscape `cookies.txt` payload to keep only YouTube/Google domains,
/// enforces size limits, and validates non-expired YouTube login cookies
/// (`LOGIN_INFO` + `SAPISID` or `__Secure-3PAPISID`), returning exact failure reasons.
pub fn prepare_youtube_cookies_at(content: &str, now_epoch_sec: u64) -> Result<String, String> {
    if content.trim().is_empty() {
        return Err("O arquivo de cookies está vazio.".to_string());
    }
    if content.len() > MAX_RAW_COOKIES_READ_BYTES {
        return Err(
            "Arquivo grande demais: o arquivo excede o limite de 16 MB. Exporte apenas os cookies do YouTube."
                .to_string(),
        );
    }

    let mut total_valid_entries = 0usize;
    let mut kept_lines: Vec<String> = Vec::new();
    let mut seen_login_info = false;
    let mut valid_login_info = false;
    let mut seen_sapisid = false;
    let mut valid_sapisid = false;
    let mut any_non_expired_yt = false;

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
        let Some(expiry) = parse_netscape_expiry(cols[4]) else {
            continue;
        };
        total_valid_entries += 1;

        if is_youtube_or_google_domain(cols[0]) {
            kept_lines.push(trimmed.to_string());
            let expired = expiry > 0 && expiry <= now_epoch_sec;
            if !expired {
                any_non_expired_yt = true;
            }
            let name = cols[5].trim();
            let value = cols[6].trim();
            if !value.is_empty() {
                if name == "LOGIN_INFO" {
                    seen_login_info = true;
                    if !expired {
                        valid_login_info = true;
                    }
                } else if name == "SAPISID" || name == "__Secure-3PAPISID" {
                    seen_sapisid = true;
                    if !expired {
                        valid_sapisid = true;
                    }
                }
            }
        }
    }

    if total_valid_entries == 0 {
        return Err(
            "Formato inválido: o conteúdo não está no formato Netscape (cookies.txt com 7 colunas separadas por Tab)."
                .to_string(),
        );
    }
    if kept_lines.is_empty() {
        return Err(
            "Sem cookies do YouTube: nenhum cookie de youtube.com ou google.com foi encontrado."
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
            "Arquivo grande demais: os cookies do YouTube excedem o limite de 512 KB. Exporte apenas os cookies do YouTube."
                .to_string(),
        );
    }

    if valid_login_info && valid_sapisid {
        return Ok(filtered);
    }

    if (seen_login_info && seen_sapisid) || !any_non_expired_yt {
        return Err(
            "Cookies expirados: a sessão de login do YouTube já expirou. Faça login novamente e importe cookies atualizados."
                .to_string(),
        );
    }

    Err(
        "Sem login do YouTube: os cookies não contêm LOGIN_INFO e SAPISID (ou __Secure-3PAPISID) válidos. Faça login no YouTube antes de importar."
            .to_string(),
    )
}

pub fn filter_youtube_cookies(content: &str) -> Result<String, String> {
    prepare_youtube_cookies_at(content, current_epoch_sec())
}

pub fn import_and_save_cookies(path: &Path, content: &str) -> Result<YtdlpCookiesStatus, String> {
    import_and_save_cookies_at(path, content, current_epoch_sec())
}

pub fn import_and_save_cookies_at(
    path: &Path,
    content: &str,
    now_epoch_sec: u64,
) -> Result<YtdlpCookiesStatus, String> {
    let filtered = prepare_youtube_cookies_at(content, now_epoch_sec)?;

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

    Ok(read_cookies_status_at(path, now_epoch_sec))
}

pub fn save_cookies_file(path: &Path, content: &str) -> Result<YtdlpCookiesStatus, String> {
    import_and_save_cookies(path, content)
}

pub fn classify_session_test_result(
    exit_ok: bool,
    timed_out: bool,
    output: &str,
) -> (CookiesSessionCheckStatus, Option<String>) {
    if timed_out {
        return (
            CookiesSessionCheckStatus::Untestable,
            Some("Tempo limite de 60s excedido ao testar a sessão com o YouTube.".to_string()),
        );
    }
    if exit_ok {
        return (CookiesSessionCheckStatus::Working, None);
    }
    let lower = output.to_ascii_lowercase();
    let auth_rejected = [
        "please sign in",
        "sign in to confirm",
        "precondition check failed",
        "not a bot",
        "cookies are no longer valid",
        "login_required",
        "age-restricted",
        "confirm your age",
        "http error 401",
        "http error 403",
    ]
    .iter()
    .any(|p| lower.contains(p));

    let network_untestable = [
        "urlopen error",
        "name or service not known",
        "temporary failure in name resolution",
        "network is unreachable",
        "failed to resolve",
        "connection timed out",
        "connection reset",
        "no route to host",
        "socket.gaierror",
        "eof occurred in violation of protocol",
    ]
    .iter()
    .any(|p| lower.contains(p));

    let summary = output
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .map(|l| l.trim().chars().take(240).collect::<String>())
        .filter(|s| !s.is_empty());

    if auth_rejected {
        (
            CookiesSessionCheckStatus::Rejected,
            Some(summary.unwrap_or_else(|| "O YouTube recusou os cookies enviados.".to_string())),
        )
    } else if network_untestable {
        (
            CookiesSessionCheckStatus::Untestable,
            Some(summary.unwrap_or_else(|| "Não foi possível conectar ao YouTube para testar.".to_string())),
        )
    } else {
        (
            CookiesSessionCheckStatus::YtdlpError,
            Some(summary.unwrap_or_else(|| "Falha interna do yt-dlp ao testar a sessão.".to_string())),
        )
    }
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
        has_auth_cookies: None,
        session_check_status: None,
        session_check_message: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_NETSCAPE_COOKIES: &str = "\
# Netscape HTTP Cookie File
# https://curl.haxx.se/docs/http-cookies.html
# This file was generated by Get cookies.txt LOCALLY

.youtube.com\tTRUE\t/\tTRUE\t2500000000\tPREF\tf6=400
#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t2500000000\tLOGIN_INFO\tabc123xyz
.youtube.com\tTRUE\t/\tTRUE\t2500000000\tSAPISID\tsapisid_xyz
";

    #[test]
    fn validates_netscape_cookies_including_httponly_lines() {
        let count = validate_netscape_cookies(SAMPLE_NETSCAPE_COOKIES).unwrap();
        assert_eq!(count, 3);
    }

    #[test]
    fn rejects_empty_json_non_youtube_and_oversized_cookies() {
        assert!(validate_netscape_cookies("   \n ").is_err());
        assert!(validate_netscape_cookies(r#"[{"name":"SID","value":"1"}]"#).is_err());

        let non_youtube = ".example.com\tTRUE\t/\tTRUE\t2500000000\tsid\t123\n";
        assert!(validate_netscape_cookies(non_youtube).is_err());

        let oversized = format!(
            ".youtube.com\tTRUE\t/\tTRUE\t2500000000\tPREF\t{}\n",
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
        assert_eq!(saved.entry_count, 3);
        assert_eq!(saved.has_auth_cookies, Some(true));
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
.bank.example.com\tTRUE\t/\tTRUE\t2500000000\tSESSION\tsecret_bank
.github.com\tTRUE\t/\tTRUE\t2500000000\tuser_session\tsecret_gh
notyoutube.com\tTRUE\t/\tTRUE\t2500000000\tSID\tspoof
fakegoogle.com\tTRUE\t/\tTRUE\t2500000000\tSID\tspoof2
.youtube.com\tTRUE\t/\tTRUE\t2500000000\tPREF\tf6=400
#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t2500000000\tLOGIN_INFO\tabc123
m.youtube.com\tFALSE\t/\tTRUE\t2500000000\tVISITOR\tv1
.youtu.be\tTRUE\t/\tTRUE\t2500000000\tYB\t1
accounts.google.com\tTRUE\t/\tTRUE\t2500000000\tSAPISID\tsapisid_val
";
        let filtered = prepare_youtube_cookies_at(raw, 1_700_000_000).unwrap();
        assert!(!filtered.contains("bank.example.com"));
        assert!(!filtered.contains("github.com"));
        assert!(!filtered.contains("notyoutube.com"));
        assert!(!filtered.contains("fakegoogle.com"));
        assert!(filtered.contains(".youtube.com\tTRUE\t/\tTRUE\t2500000000\tPREF\tf6=400"));
        assert!(filtered.contains("#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t2500000000\tLOGIN_INFO\tabc123"));
        assert!(filtered.contains("m.youtube.com\tFALSE\t/\tTRUE\t2500000000\tVISITOR\tv1"));
        assert!(filtered.contains(".youtu.be\tTRUE\t/\tTRUE\t2500000000\tYB\t1"));
        assert!(filtered.contains("accounts.google.com\tTRUE\t/\tTRUE\t2500000000\tSAPISID\tsapisid_val"));
        assert_eq!(validate_netscape_cookies(&filtered).unwrap(), 5);
    }

    #[test]
    fn filter_allows_over_512kb_raw_when_youtube_subset_fits_and_rejects_oversized_youtube() {
        let big_third_party = format!(
            ".other-site.com\tTRUE\t/\tTRUE\t2500000000\tBIG\t{}\n",
            "x".repeat(MAX_COOKIES_BYTES + 1024)
        );
        let raw = format!(
            "{big_third_party}.youtube.com\tTRUE\t/\tTRUE\t2500000000\tLOGIN_INFO\tok\n.youtube.com\tTRUE\t/\tTRUE\t2500000000\tSAPISID\tok2\n"
        );
        let filtered = prepare_youtube_cookies_at(&raw, 1_700_000_000).unwrap();
        assert!(!filtered.contains("other-site.com"));
        assert_eq!(validate_netscape_cookies(&filtered).unwrap(), 2);

        let oversized_yt = format!(
            ".youtube.com\tTRUE\t/\tTRUE\t2500000000\tLOGIN_INFO\tok\n.youtube.com\tTRUE\t/\tTRUE\t2500000000\tSAPISID\tok2\n.youtube.com\tTRUE\t/\tTRUE\t2500000000\tPREF\t{}\n",
            "y".repeat(MAX_COOKIES_BYTES)
        );
        let err = prepare_youtube_cookies_at(&oversized_yt, 1_700_000_000).unwrap_err();
        assert!(err.contains("Arquivo grande demais"), "unexpected err: {err}");
    }

    #[test]
    fn save_cookies_file_writes_only_youtube_and_google_domains() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("yt-dlp/cookies.txt");
        let raw = "\
.bank.example.com\tTRUE\t/\tTRUE\t2500000000\tBANK\tsecret
.youtube.com\tTRUE\t/\tTRUE\t2500000000\tLOGIN_INFO\tok
.google.com\tTRUE\t/\tTRUE\t2500000000\tSAPISID\tsap
";
        let status = import_and_save_cookies_at(&path, raw, 1_700_000_000).unwrap();
        assert!(status.configured);
        assert_eq!(status.entry_count, 2);
        assert_eq!(status.has_auth_cookies, Some(true));
        let on_disk = fs::read_to_string(&path).unwrap();
        assert!(!on_disk.contains("bank.example.com"));
        assert!(on_disk.contains("LOGIN_INFO"));
        assert!(on_disk.contains("SAPISID"));
    }

    #[test]
    fn import_reports_exact_reasons_and_preserves_previous_cookies_on_failure() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("yt-dlp/cookies.txt");
        let now = 1_800_000_000u64;

        let valid = "\
# Netscape HTTP Cookie File
#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t2500000000\tLOGIN_INFO\tsecret_login
.youtube.com\tTRUE\t/\tTRUE\t2500000000\t__Secure-3PAPISID\tsapisid_val
";
        let initial = import_and_save_cookies_at(&path, valid, now).unwrap();
        assert!(initial.configured);
        let original_on_disk = fs::read_to_string(&path).unwrap();

        // 1. Not Netscape
        let err_format = import_and_save_cookies_at(&path, r#"{"cookies":[]}"#, now).unwrap_err();
        assert!(err_format.contains("Formato inválido"), "got: {err_format}");
        assert_eq!(fs::read_to_string(&path).unwrap(), original_on_disk);

        // 2. No YouTube cookies
        let err_no_yt = import_and_save_cookies_at(
            &path,
            ".example.com\tTRUE\t/\tTRUE\t2500000000\tSID\t123\n",
            now,
        )
        .unwrap_err();
        assert!(err_no_yt.contains("Sem cookies do YouTube"), "got: {err_no_yt}");
        assert_eq!(fs::read_to_string(&path).unwrap(), original_on_disk);

        // 3. No login (36 anonymous cookies)
        let mut anon_only = String::from("# Netscape HTTP Cookie File\n");
        for i in 0..36 {
            anon_only.push_str(&format!(
                ".youtube.com\tTRUE\t/\tTRUE\t2500000000\tPREF_{i}\tval_{i}\n"
            ));
        }
        let err_no_login = import_and_save_cookies_at(&path, &anon_only, now).unwrap_err();
        assert!(err_no_login.contains("Sem login do YouTube"), "got: {err_no_login}");
        assert_eq!(fs::read_to_string(&path).unwrap(), original_on_disk);

        // 4. Expired auth cookies
        let expired = "\
#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t1700000000\tLOGIN_INFO\tsecret_login
.youtube.com\tTRUE\t/\tTRUE\t1700000000\tSAPISID\tsapisid_val
";
        let err_expired = import_and_save_cookies_at(&path, expired, now).unwrap_err();
        assert!(err_expired.contains("Cookies expirados"), "got: {err_expired}");
        assert_eq!(fs::read_to_string(&path).unwrap(), original_on_disk);

        // 5. Session cookie (expiry == 0) is treated as valid non-expired
        let session_cookie = "\
#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t0\tLOGIN_INFO\tsecret_login
.youtube.com\tTRUE\t/\tTRUE\t0\tSAPISID\tsapisid_val
";
        let ok_session = prepare_youtube_cookies_at(session_cookie, now).unwrap();
        assert!(ok_session.contains("LOGIN_INFO"));
        assert!(has_youtube_auth_cookies_at(session_cookie, now));
    }

    #[test]
    fn classify_session_test_result_discriminates_working_rejected_and_untestable() {
        assert_eq!(
            classify_session_test_result(true, false, ""),
            (CookiesSessionCheckStatus::Working, None)
        );
        let (rejected, msg) = classify_session_test_result(
            false,
            false,
            "ERROR: [youtube] jNQXAC9IVRw: Sign in to confirm you're not a bot",
        );
        assert_eq!(rejected, CookiesSessionCheckStatus::Rejected);
        assert!(msg.unwrap().contains("Sign in"));

        let (timed_out, msg_to) = classify_session_test_result(false, true, "");
        assert_eq!(timed_out, CookiesSessionCheckStatus::Untestable);
        assert!(msg_to.unwrap().contains("Tempo limite"));

        let (net_err, msg_net) = classify_session_test_result(
            false,
            false,
            "ERROR: Unable to download webpage: <urlopen error [Errno -2] Name or service not known>",
        );
        assert_eq!(net_err, CookiesSessionCheckStatus::Untestable);
        assert!(msg_net.unwrap().contains("Unable to download"));

        let (ytdlp_err, msg_ytdlp) = classify_session_test_result(
            false,
            false,
            "WARNING: [youtube] n challenge solving failed\nERROR: [youtube] Requested format is not available",
        );
        assert_eq!(ytdlp_err, CookiesSessionCheckStatus::YtdlpError);
        assert!(msg_ytdlp.unwrap().contains("Requested format is not available"));
    }
}
