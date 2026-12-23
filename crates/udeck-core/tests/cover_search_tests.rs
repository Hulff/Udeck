use udeck_core::cover_search::{
    normalize_cover_query, parse_caa_release_json, parse_deezer_search_json,
    parse_itunes_search_json, score_cover_match, CoverSource, BATCH_AUTO_APPLY_THRESHOLD,
};

#[test]
fn normalize_cover_query_strips_track_numbers_remaster_video_and_feat() {
    assert_eq!(
        normalize_cover_query("01. Baco Exu do Blues - Bluesman (Official Video)"),
        "Baco Exu do Blues - Bluesman"
    );
    assert_eq!(
        normalize_cover_query("Under Pressure (2017 Remaster)"),
        "Under Pressure"
    );
    assert_eq!(
        normalize_cover_query("Sampa (feat. Chico Buarque) [Deluxe]"),
        "Sampa"
    );
}

#[test]
fn score_cover_match_ranks_exact_high_and_rejects_unrelated_below_65() {
    let exact = score_cover_match("Baco Exu do Blues", "Bluesman", "Baco Exu do Blues", "BLUESMAN");
    assert!(exact >= 90, "expected >= 90, got {exact}");

    let unrelated = score_cover_match("Baco Exu do Blues", "Bluesman", "Queen", "A Night at the Opera");
    assert!(
        unrelated < BATCH_AUTO_APPLY_THRESHOLD,
        "expected < {BATCH_AUTO_APPLY_THRESHOLD}, got {unrelated}"
    );
}

#[test]
fn parse_itunes_search_json_rewrites_artwork_to_600_and_scores() {
    let raw = r#"{
      "results": [
        {
          "collectionName": "Bluesman",
          "artistName": "Baco Exu do Blues",
          "artworkUrl100": "https://is1-ssl.mzstatic.com/image/thumb/Music124/v4/100x100bb.jpg"
        }
      ]
    }"#;
    let cands = parse_itunes_search_json(raw, "Baco Exu do Blues", "Bluesman").expect("parse itunes");
    assert_eq!(cands.len(), 1);
    assert_eq!(cands[0].source, CoverSource::Itunes);
    assert_eq!(cands[0].width, 600);
    assert!(cands[0].full_url.ends_with("600x600bb.jpg"));
    assert!(cands[0].score >= 90);
}

#[test]
fn parse_deezer_search_json_extracts_big_and_xl_urls() {
    let raw = r#"{
      "data": [
        {
          "title": "Bluesman",
          "cover_medium": "https://cdn-images.dzcdn.net/images/cover/250x250.jpg",
          "cover_big": "https://cdn-images.dzcdn.net/images/cover/500x500.jpg",
          "cover_xl": "https://cdn-images.dzcdn.net/images/cover/1000x1000.jpg",
          "artist": { "name": "Baco Exu do Blues" }
        }
      ]
    }"#;
    let cands = parse_deezer_search_json(raw, "Baco Exu do Blues", "Bluesman").expect("parse deezer");
    assert_eq!(cands.len(), 1);
    assert_eq!(cands[0].source, CoverSource::Deezer);
    assert_eq!(cands[0].full_url, "https://cdn-images.dzcdn.net/images/cover/1000x1000.jpg");
    assert_eq!(cands[0].width, 1000);
}

#[test]
fn parse_caa_release_json_extracts_front_500() {
    let raw = r#"{
      "images": [
        {
          "front": true,
          "image": "https://coverartarchive.org/release/r1/full.jpg",
          "thumbnails": {
            "500": "https://coverartarchive.org/release/r1/front-500.jpg",
            "large": "https://coverartarchive.org/release/r1/front-500.jpg"
          }
        }
      ]
    }"#;
    let cands = parse_caa_release_json(raw, "Baco Exu do Blues", "Bluesman").expect("parse caa");
    assert_eq!(cands.len(), 1);
    assert_eq!(cands[0].source, CoverSource::CoverArtArchive);
    assert_eq!(cands[0].full_url, "https://coverartarchive.org/release/r1/front-500.jpg");
    assert_eq!(cands[0].width, 500);
}
