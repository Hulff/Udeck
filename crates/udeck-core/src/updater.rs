use std::cmp::Ordering;
use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::db::Database;
use crate::error::CoreResult;

pub const AUTO_CHECK_INTERVAL_SEC: i64 = 86_400;
const SETTING_INCLUDE_PRERELEASES: &str = "updater_include_prereleases";
const SETTING_LAST_CHECKED_AT: &str = "updater_last_checked_at";
const SETTING_CACHED_RELEASE_NOTES: &str = "updater_cached_release_notes_json";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdateChannel {
    Stable,
    Prerelease,
}

impl UpdateChannel {
    pub fn from_flag(include_prereleases: bool) -> Self {
        if include_prereleases {
            Self::Prerelease
        } else {
            Self::Stable
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Stable => "stable",
            Self::Prerelease => "prerelease",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSettings {
    pub include_prereleases: bool,
    pub last_checked_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseNoteEntry {
    pub version: String,
    pub date: Option<String>,
    pub notes: String,
    pub is_prerelease: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AndroidUpdateManifest {
    pub version: String,
    #[serde(alias = "pub_date")]
    pub pub_date: Option<String>,
    pub notes: String,
    pub url: String,
    pub sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AvailableUpdate {
    pub version: String,
    pub current_version: String,
    pub date: Option<String>,
    pub notes: String,
    pub is_prerelease: bool,
    pub install_mode: String,
    pub download_url: Option<String>,
    pub sha256: Option<String>,
    pub release_page_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub channel: String,
    pub update: Option<AvailableUpdate>,
    pub checked_at: i64,
    pub cached_releases: Vec<ReleaseNoteEntry>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GitHubAsset {
    pub name: String,
    pub browser_download_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GitHubRelease {
    pub tag_name: String,
    pub name: Option<String>,
    pub body: Option<String>,
    pub draft: bool,
    pub prerelease: bool,
    pub published_at: Option<String>,
    pub html_url: String,
    #[serde(default)]
    pub assets: Vec<GitHubAsset>,
}

pub fn normalize_version(raw: &str) -> String {
    raw.trim().trim_start_matches(['v', 'V']).to_string()
}

pub fn parse_semver_tuple(raw: &str) -> Option<(u64, u64, u64, Option<String>)> {
    let cleaned = normalize_version(raw);
    let (core, pre) = match cleaned.split_once('-') {
        Some((left, right)) if !right.trim().is_empty() => (left, Some(right.trim().to_string())),
        Some((left, _)) => (left, None),
        None => (cleaned.as_str(), None),
    };
    let core = core.split('+').next().unwrap_or(core);
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch, pre))
}

pub fn compare_versions(a: &str, b: &str) -> Option<Ordering> {
    let (ma, mia, pa, prea) = parse_semver_tuple(a)?;
    let (mb, mib, pb, preb) = parse_semver_tuple(b)?;
    let core_cmp = (ma, mia, pa).cmp(&(mb, mib, pb));
    if core_cmp != Ordering::Equal {
        return Some(core_cmp);
    }
    match (prea, preb) {
        (None, None) => Some(Ordering::Equal),
        (Some(_), None) => Some(Ordering::Less),
        (None, Some(_)) => Some(Ordering::Greater),
        (Some(pa_str), Some(pb_str)) => Some(pa_str.cmp(&pb_str)),
    }
}

pub fn is_newer_version(current: &str, candidate: &str) -> bool {
    matches!(compare_versions(candidate, current), Some(Ordering::Greater))
}

pub fn should_auto_check(last_checked_at: Option<i64>, now_unix: i64) -> bool {
    match last_checked_at {
        None => true,
        Some(prev) => now_unix.saturating_sub(prev) >= AUTO_CHECK_INTERVAL_SEC,
    }
}

pub fn select_github_release<'a>(
    releases: &'a [GitHubRelease],
    include_prereleases: bool,
) -> Option<&'a GitHubRelease> {
    let mut best: Option<&'a GitHubRelease> = None;
    for rel in releases {
        if rel.draft {
            continue;
        }
        if !include_prereleases && rel.prerelease {
            continue;
        }
        if parse_semver_tuple(&rel.tag_name).is_none() {
            continue;
        }
        best = match best {
            None => Some(rel),
            Some(cur) => {
                if matches!(
                    compare_versions(&rel.tag_name, &cur.tag_name),
                    Some(Ordering::Greater)
                ) {
                    Some(rel)
                } else {
                    Some(cur)
                }
            }
        };
    }
    best
}

pub fn resolve_desktop_install_mode(os: &str, is_appimage: bool) -> &'static str {
    if os.eq_ignore_ascii_case("windows") {
        return "tauri_updater";
    }
    if os.eq_ignore_ascii_case("linux") && is_appimage {
        return "tauri_updater";
    }
    "external_release"
}

pub fn find_release_asset_url(release: &GitHubRelease, asset_name: &str) -> Option<String> {
    release
        .assets
        .iter()
        .find(|asset| asset.name == asset_name)
        .map(|asset| asset.browser_download_url.clone())
}

pub fn verify_sha256_hex(bytes: &[u8], expected_hex: &str) -> bool {
    let expected = expected_hex.trim().to_ascii_lowercase();
    if expected.len() != 64 || !expected.bytes().all(|b| b.is_ascii_hexdigit()) {
        return false;
    }
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let actual = format!("{:x}", hasher.finalize());
    actual == expected
}

pub fn release_notes_from_github(releases: &[GitHubRelease]) -> Vec<ReleaseNoteEntry> {
    let mut items = Vec::new();
    for rel in releases {
        if rel.draft {
            continue;
        }
        let notes = rel.body.as_deref().unwrap_or("").trim().to_string();
        if notes.is_empty() {
            continue;
        }
        let version = normalize_version(&rel.tag_name);
        if version.is_empty() {
            continue;
        }
        let date = rel
            .published_at
            .as_deref()
            .and_then(|s| s.get(..10))
            .map(str::to_string);
        items.push(ReleaseNoteEntry {
            version,
            date,
            notes,
            is_prerelease: rel.prerelease,
        });
    }
    items
}

pub fn merge_cached_release_notes(
    existing: Vec<ReleaseNoteEntry>,
    incoming: Vec<ReleaseNoteEntry>,
) -> Vec<ReleaseNoteEntry> {
    let mut map: HashMap<String, ReleaseNoteEntry> = HashMap::new();
    for entry in existing {
        let key = normalize_version(&entry.version);
        if !key.is_empty() {
            map.insert(key, entry);
        }
    }
    for entry in incoming {
        let key = normalize_version(&entry.version);
        if !key.is_empty() {
            map.insert(key, entry);
        }
    }
    let mut merged: Vec<ReleaseNoteEntry> = map.into_values().collect();
    merged.sort_by(|a, b| {
        compare_versions(&b.version, &a.version).unwrap_or_else(|| b.version.cmp(&a.version))
    });
    merged.truncate(20);
    merged
}

pub fn load_update_settings(db: &Database) -> CoreResult<UpdateSettings> {
    let include_prereleases = db
        .get_setting(SETTING_INCLUDE_PRERELEASES)?
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false);
    let last_checked_at = db
        .get_setting(SETTING_LAST_CHECKED_AT)?
        .and_then(|v| v.trim().parse::<i64>().ok());
    Ok(UpdateSettings {
        include_prereleases,
        last_checked_at,
    })
}

pub fn save_include_prereleases(db: &Database, include_prereleases: bool) -> CoreResult<()> {
    db.set_setting(
        SETTING_INCLUDE_PRERELEASES,
        if include_prereleases { "1" } else { "0" },
    )
}

pub fn save_last_checked_at(db: &Database, checked_at: i64) -> CoreResult<()> {
    db.set_setting(SETTING_LAST_CHECKED_AT, &checked_at.to_string())
}

pub fn load_cached_release_notes(db: &Database) -> CoreResult<Vec<ReleaseNoteEntry>> {
    let Some(raw) = db.get_setting(SETTING_CACHED_RELEASE_NOTES)? else {
        return Ok(Vec::new());
    };
    Ok(serde_json::from_str(&raw).unwrap_or_default())
}

pub fn save_cached_release_notes(db: &Database, notes: &[ReleaseNoteEntry]) -> CoreResult<()> {
    let json = serde_json::to_string(notes).unwrap_or_else(|_| "[]".to_string());
    db.set_setting(SETTING_CACHED_RELEASE_NOTES, &json)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_release(tag: &str, prerelease: bool, draft: bool) -> GitHubRelease {
        GitHubRelease {
            tag_name: tag.to_string(),
            name: Some(format!("Udeck {tag}")),
            body: Some(format!("### Novidades\n- Release {tag}")),
            draft,
            prerelease,
            published_at: Some("2027-01-02T00:00:00Z".to_string()),
            html_url: format!("https://github.com/Hulff/Udeck/releases/tag/{tag}"),
            assets: vec![
                GitHubAsset {
                    name: "latest.json".to_string(),
                    browser_download_url: format!("https://example.com/{tag}/latest.json"),
                },
                GitHubAsset {
                    name: "latest-android.json".to_string(),
                    browser_download_url: format!("https://example.com/{tag}/latest-android.json"),
                },
            ],
        }
    }

    #[test]
    fn compares_semver_and_prereleases_accurately() {
        assert_eq!(parse_semver_tuple("v4.7.1"), Some((4, 7, 1, None)));
        assert_eq!(
            parse_semver_tuple("4.7.1-beta.1"),
            Some((4, 7, 1, Some("beta.1".to_string())))
        );
        assert!(is_newer_version("4.7.0", "4.7.1"));
        assert!(is_newer_version("4.7.0", "v4.8.0"));
        assert!(is_newer_version("4.7.1-rc.1", "4.7.1"));
        assert!(!is_newer_version("4.7.1", "4.7.0"));
        assert!(!is_newer_version("4.7.1", "4.7.1"));
    }

    #[test]
    fn enforces_24h_auto_check_throttle() {
        assert!(should_auto_check(None, 1_700_000_000));
        assert!(!should_auto_check(Some(1_700_000_000), 1_700_000_000 + 3600));
        assert!(should_auto_check(
            Some(1_700_000_000),
            1_700_000_000 + AUTO_CHECK_INTERVAL_SEC
        ));
    }

    #[test]
    fn selects_stable_or_prerelease_by_channel_and_ignores_drafts() {
        let releases = vec![
            make_release("v4.7.0", false, false),
            make_release("v4.7.1", true, false),
            make_release("v4.9.0", false, true),
        ];

        let stable = select_github_release(&releases, false).expect("stable");
        assert_eq!(stable.tag_name, "v4.7.0");

        let preview = select_github_release(&releases, true).expect("preview");
        assert_eq!(preview.tag_name, "v4.7.1");
        assert_eq!(
            find_release_asset_url(preview, "latest-android.json").as_deref(),
            Some("https://example.com/v4.7.1/latest-android.json")
        );
    }

    #[test]
    fn resolves_desktop_install_mode_for_windows_appimage_and_deb() {
        assert_eq!(resolve_desktop_install_mode("windows", false), "tauri_updater");
        assert_eq!(resolve_desktop_install_mode("linux", true), "tauri_updater");
        assert_eq!(resolve_desktop_install_mode("linux", false), "external_release");
    }

    #[test]
    fn verifies_sha256_hex_digest() {
        let payload = b"udeck-apk-bytes";
        let mut hasher = Sha256::new();
        hasher.update(payload);
        let hex = format!("{:x}", hasher.finalize());

        assert!(verify_sha256_hex(payload, &hex.to_uppercase()));
        assert!(!verify_sha256_hex(b"tampered", &hex));
        assert!(!verify_sha256_hex(payload, "not-a-sha"));
    }

    #[test]
    fn persists_settings_and_merges_cached_release_notes_in_sqlite() {
        let db = Database::open_in_memory().expect("db");
        let defaults = load_update_settings(&db).expect("load defaults");
        assert!(!defaults.include_prereleases);
        assert_eq!(defaults.last_checked_at, None);

        save_include_prereleases(&db, true).expect("save flag");
        save_last_checked_at(&db, 1_700_000_123).expect("save timestamp");
        let updated = load_update_settings(&db).expect("reload");
        assert!(updated.include_prereleases);
        assert_eq!(updated.last_checked_at, Some(1_700_000_123));

        let merged = merge_cached_release_notes(
            vec![ReleaseNoteEntry {
                version: "4.6.0".to_string(),
                date: Some("2026-12-31".to_string()),
                notes: "Antiga".to_string(),
                is_prerelease: false,
            }],
            vec![ReleaseNoteEntry {
                version: "4.7.0".to_string(),
                date: Some("2027-01-02".to_string()),
                notes: "Nova".to_string(),
                is_prerelease: true,
            }],
        );
        save_cached_release_notes(&db, &merged).expect("save notes");
        let reloaded = load_cached_release_notes(&db).expect("reload notes");
        assert_eq!(reloaded.len(), 2);
        assert_eq!(reloaded[0].version, "4.7.0");
        assert_eq!(reloaded[1].version, "4.6.0");
    }
}
