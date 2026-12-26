use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;

use regex::Regex;
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

use crate::error::{CoreError, CoreResult};

fn feat_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)\b(?:featuring|ft|feat)\.?\b\.?").expect("valid feat regex")
    })
}

/// Fold case, strip combining diacritics, and collapse whitespace for matching.
pub fn fold_text(value: &str) -> String {
    let stripped: String = value
        .nfkd()
        .filter(|ch| !is_combining_mark(*ch))
        .collect();
    stripped
        .to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Normalize metadata strings: collapse whitespace and unify featuring markers to `feat.`.
pub fn normalize_metadata_field(value: &str) -> String {
    let collapsed = value.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        return collapsed;
    }
    let replaced = feat_regex().replace_all(&collapsed, "feat.");
    replaced.split_whitespace().collect::<Vec<_>>().join(" ")
}

const WINDOWS_RESERVED_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// Default per-component ceiling chosen to leave headroom below Windows `MAX_PATH` (260).
pub const WINDOWS_SAFE_COMPONENT_MAX_LEN: usize = 180;

/// Default total path ceiling aligned with legacy Windows `MAX_PATH` resilience.
pub const WINDOWS_SAFE_PATH_MAX_LEN: usize = 240;

/// Normalize a Windows verbatim (`\\?\` or `\\?\UNC\`) path prefix returned by `canonicalize`.
///
/// Leaves non-verbatim paths untouched on every platform.
pub fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    let raw = path.to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = raw.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    path.to_path_buf()
}

/// Returns true if the stem (before the first `.`, case-insensitive) is a reserved Windows device name.
pub fn is_windows_reserved_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name).trim_end_matches(' ');
    WINDOWS_RESERVED_NAMES
        .iter()
        .any(|reserved| stem.eq_ignore_ascii_case(reserved))
}

fn truncate_utf8_chars(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    s.chars().take(max_chars).collect()
}

/// Sanitize a single filename/directory component for Windows portability and `MAX_PATH` resilience.
///
/// - Replaces Windows-invalid characters (`< > : " / \ | ? *` and ASCII control chars) with `_`.
/// - Trims trailing spaces and dots.
/// - Prefixes reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1..9`, `LPT1..9`) with `_`.
/// - Truncates to `max_chars` while preserving the file extension when possible.
pub fn sanitize_windows_component(component: &str, max_chars: usize) -> String {
    let mut cleaned: String = component
        .chars()
        .map(|ch| {
            if matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || ch.is_control()
            {
                '_'
            } else {
                ch
            }
        })
        .collect();

    cleaned = cleaned.trim_end_matches([' ', '.']).to_string();
    if cleaned.is_empty() {
        return "_".to_string();
    }

    if is_windows_reserved_name(&cleaned) {
        cleaned.insert(0, '_');
    }

    let limit = max_chars.max(1);
    if cleaned.chars().count() > limit {
        cleaned = match cleaned.rfind('.') {
            Some(dot_idx) if dot_idx > 0 => {
                let (stem, ext) = cleaned.split_at(dot_idx);
                let ext_chars = ext.chars().count();
                if ext_chars < limit {
                    let allowed_stem = limit - ext_chars;
                    let truncated_stem = truncate_utf8_chars(stem, allowed_stem)
                        .trim_end_matches([' ', '.'])
                        .to_string();
                    format!("{truncated_stem}{ext}")
                } else {
                    truncate_utf8_chars(&cleaned, limit)
                }
            }
            _ => truncate_utf8_chars(&cleaned, limit),
        };
        cleaned = cleaned.trim_end_matches([' ', '.']).to_string();
        if cleaned.is_empty() {
            return "_".to_string();
        }
    }

    cleaned
}

/// Sanitize a relative or file path's final component so the resulting path stays within `max_total_chars`.
pub fn clamp_windows_path(path: &Path, max_total_chars: usize) -> PathBuf {
    let total = path.to_string_lossy().chars().count();
    if total <= max_total_chars {
        return path.to_path_buf();
    }
    let Some(file_name) = path.file_name().and_then(|n| n.to_str()) else {
        return path.to_path_buf();
    };
    let parent = path.parent().unwrap_or_else(|| Path::new(""));
    let parent_chars = parent.to_string_lossy().chars().count();
    let separator_overhead = usize::from(!parent.as_os_str().is_empty());
    let budget = max_total_chars
        .saturating_sub(parent_chars + separator_overhead)
        .max(1);
    let safe_name = sanitize_windows_component(file_name, budget);
    parent.join(safe_name)
}

/// Guard against path traversal and resolve a relative or absolute target inside `root`.
pub fn ensure_within_root(root: &Path, target: &Path) -> CoreResult<PathBuf> {
    if target
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return Err(CoreError::Validation(format!(
            "Path traversal not allowed: {}",
            target.display()
        )));
    }
    let resolved_root = strip_verbatim_prefix(
        &root
            .canonicalize()
            .unwrap_or_else(|_| root.to_path_buf()),
    );
    let joined = if target.is_absolute() {
        strip_verbatim_prefix(target)
    } else {
        resolved_root.join(target)
    };
    let candidate = strip_verbatim_prefix(&joined.canonicalize().unwrap_or(joined));
    if !candidate.starts_with(&resolved_root) {
        return Err(CoreError::Validation(format!(
            "Path escapes root directory: {}",
            target.display()
        )));
    }
    Ok(candidate)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn normalizes_metadata_matching_library_fixture() {
        let cases = [
            ("  Queen   featuring   David Bowie  ", "Queen feat. David Bowie"),
            ("Polyphia (ft.   Steve Vai)", "Polyphia (feat. Steve Vai)"),
            ("  Under   Pressure   (FT   Bowie) ", "Under Pressure (feat. Bowie)"),
            ("Caetano   Veloso", "Caetano Veloso"),
        ];
        for (input, expected) in cases {
            assert_eq!(normalize_metadata_field(input), expected);
        }
    }

    #[test]
    fn folds_utf8_accents_and_allows_accented_paths() {
        assert_eq!(fold_text("  Björk  -  Jóga "), "bjork - joga");
        let root = std::env::temp_dir().join("udeck_sec_test_utf8");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create temp root");
        let inside = ensure_within_root(&root, Path::new("Música/Björk - Jóga.m4a"))
            .expect("accented relative path should pass");
        assert!(inside.ends_with("Música/Björk - Jóga.m4a"));
        let win_style = ensure_within_root(&root, Path::new("Álbuns\\João Gilberto - Café.opus"))
            .expect("spaced/accented subpath should pass");
        assert!(win_style.to_string_lossy().contains("Café.opus"));
        assert!(ensure_within_root(&root, Path::new("../etc/passwd")).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn strips_windows_verbatim_prefixes() {
        assert_eq!(
            strip_verbatim_prefix(Path::new(r"\\?\C:\Users\Udeck\Music")),
            PathBuf::from(r"C:\Users\Udeck\Music")
        );
        assert_eq!(
            strip_verbatim_prefix(Path::new(r"\\?\UNC\server\share\Music")),
            PathBuf::from(r"\\server\share\Music")
        );
        assert_eq!(
            strip_verbatim_prefix(Path::new("/home/user/Music")),
            PathBuf::from("/home/user/Music")
        );
    }

    #[test]
    fn sanitizes_windows_reserved_names_and_trailing_chars() {
        for name in ["CON", "prn", "Aux", "NUL", "COM1", "com9", "LPT1", "lpt9"] {
            assert!(is_windows_reserved_name(name), "{name} should be reserved");
            let sanitized = sanitize_windows_component(name, WINDOWS_SAFE_COMPONENT_MAX_LEN);
            assert!(sanitized.starts_with('_'), "{name} -> {sanitized}");
            assert!(!is_windows_reserved_name(&sanitized));
        }

        assert!(is_windows_reserved_name("CON.opus"));
        assert_eq!(
            sanitize_windows_component("CON.opus", WINDOWS_SAFE_COMPONENT_MAX_LEN),
            "_CON.opus"
        );
        assert!(!is_windows_reserved_name("COM0"));
        assert!(!is_windows_reserved_name("LPT0"));
        assert_eq!(
            sanitize_windows_component("track:name?.opus . ", WINDOWS_SAFE_COMPONENT_MAX_LEN),
            "track_name_.opus"
        );
        assert_eq!(
            sanitize_windows_component("   ...  ", WINDOWS_SAFE_COMPONENT_MAX_LEN),
            "_"
        );
    }

    #[test]
    fn clamps_long_components_and_paths_for_max_path_resilience() {
        let long_name = format!("{}.opus", "a".repeat(300));
        let sanitized = sanitize_windows_component(&long_name, 100);
        assert!(sanitized.chars().count() <= 100);
        assert!(sanitized.ends_with(".opus"));

        let deep_path = PathBuf::from("/music/artist/album").join(format!("{}.m4a", "é".repeat(280)));
        let clamped = clamp_windows_path(&deep_path, WINDOWS_SAFE_PATH_MAX_LEN);
        assert!(clamped.to_string_lossy().chars().count() <= WINDOWS_SAFE_PATH_MAX_LEN);
        assert!(clamped.to_string_lossy().ends_with(".m4a"));
    }
}
