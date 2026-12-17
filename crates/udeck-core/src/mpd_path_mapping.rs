use crate::error::{CoreError, CoreResult};

fn normalize_slashes(raw: &str) -> String {
    raw.replace('\\', "/")
}

fn split_posix_segments(raw: &str) -> Vec<&str> {
    raw.split('/')
        .filter(|s| !s.is_empty() && *s != ".")
        .collect()
}

fn is_windows_drive_prefix(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

pub fn validate_library_inside_mpd(library_root: &str, mpd_music_dir: &str) -> CoreResult<Vec<String>> {
    let lib_norm = normalize_slashes(library_root.trim());
    let mpd_norm = normalize_slashes(mpd_music_dir.trim());
    let lib_segs = split_posix_segments(&lib_norm);
    let mpd_segs = split_posix_segments(&mpd_norm);

    if mpd_segs.len() > lib_segs.len() || lib_segs[..mpd_segs.len()] != mpd_segs[..] {
        return Err(CoreError::Validation(
            "Biblioteca fora do music_directory do MPD: as faixas do Udeck não serão tocadas pelo MPD externo.".into(),
        ));
    }

    Ok(lib_segs[mpd_segs.len()..]
        .iter()
        .map(|s| (*s).to_string())
        .collect())
}

pub fn map_library_path_to_mpd_uri(
    library_root: &str,
    mpd_music_dir: &str,
    library_rel_path: &str,
) -> CoreResult<String> {
    let trimmed_rel = library_rel_path.trim();
    if trimmed_rel.is_empty() {
        return Err(CoreError::Validation(
            "Caminho relativo da faixa está vazio.".into(),
        ));
    }

    let rel_norm = normalize_slashes(trimmed_rel);
    if rel_norm.starts_with('/') || is_windows_drive_prefix(&rel_norm) {
        return Err(CoreError::Validation(
            "Caminho relativo da faixa não pode ser absoluto.".into(),
        ));
    }

    let rel_segs: Vec<&str> = rel_norm.split('/').filter(|s| !s.is_empty()).collect();
    if rel_segs.iter().any(|s| *s == "..") {
        return Err(CoreError::Validation(
            "Caminho relativo não pode conter segmentos '..'.".into(),
        ));
    }

    let mut uri_parts = validate_library_inside_mpd(library_root, mpd_music_dir)?;
    for seg in rel_segs {
        if seg != "." {
            uri_parts.push(seg.to_string());
        }
    }
    Ok(uri_parts.join("/"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;
    use std::fs;
    use std::path::PathBuf;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct ValidCase {
        name: String,
        library_root_posix: String,
        mpd_music_dir_posix: String,
        library_rel_path: String,
        expected_uri: String,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct InvalidCase {
        name: String,
        library_root_posix: String,
        mpd_music_dir_posix: String,
        library_rel_path: String,
        expected_error: String,
    }

    #[derive(Deserialize)]
    struct Fixture {
        valid: Vec<ValidCase>,
        invalid: Vec<InvalidCase>,
    }

    #[test]
    fn parity_with_mpd_path_mapping_fixture() {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../packages/contracts/fixtures/mpd_path_mapping.json");
        let raw = fs::read_to_string(path).expect("read mpd fixture");
        let fixture: Fixture = serde_json::from_str(&raw).expect("parse mpd fixture");

        for c in fixture.valid {
            let actual = map_library_path_to_mpd_uri(
                &c.library_root_posix,
                &c.mpd_music_dir_posix,
                &c.library_rel_path,
            )
            .unwrap_or_else(|e| panic!("valid case '{}' failed: {e}", c.name));
            assert_eq!(actual, c.expected_uri, "case={}", c.name);
        }

        for c in fixture.invalid {
            let err = map_library_path_to_mpd_uri(
                &c.library_root_posix,
                &c.mpd_music_dir_posix,
                &c.library_rel_path,
            )
            .expect_err(&format!("invalid case '{}' unexpectedly passed", c.name));
            let msg = err.to_string().to_lowercase();
            assert!(
                msg.contains(&c.expected_error.to_lowercase()),
                "case={}: expected '{}' in '{}'",
                c.name,
                c.expected_error,
                msg
            );
        }
    }
}
