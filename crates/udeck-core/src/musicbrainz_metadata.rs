use crate::db::TrackRecord;
use crate::rules::normalize_name_for_comparison;

pub fn is_clear_download_match(status: &str, review_reason: Option<&str>) -> bool {
    status == "completed" && review_reason.is_none()
}

pub fn find_existing_track_match<'a>(
    tracks: &'a [TrackRecord],
    artist: &str,
    title: &str,
    expected_duration_sec: Option<i64>,
) -> Option<&'a TrackRecord> {
    let target_artist = normalize_name_for_comparison(artist);
    let target_title = normalize_name_for_comparison(title);
    if target_title.is_empty() {
        return None;
    }

    tracks.iter().find(|t| {
        if t.status == "missing" {
            return false;
        }
        let title_ok = normalize_name_for_comparison(&t.title) == target_title;
        let artist_ok =
            target_artist.is_empty() || normalize_name_for_comparison(&t.artist) == target_artist;
        let dur_ok = match expected_duration_sec {
            Some(exp) if exp > 0 && t.duration_sec > 0 => (t.duration_sec - exp).abs() <= 5,
            _ => true,
        };
        title_ok && artist_ok && dur_ok
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_existing_track_ignoring_case_and_accents() {
        let tracks = vec![TrackRecord {
            id: "1".into(),
            path: "/m/joga.m4a".into(),
            title: "Jóga".into(),
            artist: "Björk".into(),
            album: "Homogenic".into(),
            album_artist: "".into(),
            track_number: None,
            disc_number: None,
            year: None,
            genre: "".into(),
            labels: vec![],
            duration_sec: 300,
            bitrate_kbps: 256,
            codec: "m4a".into(),
            file_size_bytes: 1000,
            has_cover: true,
            fingerprint: None,
            is_live: false,
            status: "present".into(),
            created_at: 1,
        }];

        assert!(find_existing_track_match(&tracks, "bjork", "joga", Some(302)).is_some());
        assert!(find_existing_track_match(&tracks, "bjork", "joga", Some(330)).is_none());
    }
}
