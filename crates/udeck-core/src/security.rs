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
    let resolved_root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let joined = if target.is_absolute() {
        target.to_path_buf()
    } else {
        resolved_root.join(target)
    };
    let candidate = joined.canonicalize().unwrap_or(joined);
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
}
