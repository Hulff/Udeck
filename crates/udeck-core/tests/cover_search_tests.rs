use udeck_core::cover_search::{
    normalize_cover_query, parse_caa_release_json, parse_deezer_album_detail_json,
    parse_deezer_search_json, parse_deezer_track_search_json, parse_itunes_search_json,
    score_cover_match, CoverSource, BATCH_AUTO_APPLY_THRESHOLD,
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

#[test]
fn parse_itunes_and_deezer_track_extract_year_type_and_compilation_flag() {
    let itunes_raw = r#"{
      "results": [
        {
          "collectionName": "Hit's Winter!",
          "artistName": "Various Artists",
          "artworkUrl100": "https://is1-ssl.mzstatic.com/image/thumb/100x100bb.jpg",
          "releaseDate": "2018-06-01T00:00:00Z",
          "collectionType": "Compilation"
        },
        {
          "collectionName": "Blow Your Mind - Single",
          "artistName": "Dua Lipa",
          "artworkUrl100": "https://is1-ssl.mzstatic.com/image/thumb/single/100x100bb.jpg",
          "releaseDate": "2016-08-26T00:00:00Z"
        }
      ]
    }"#;
    let itunes = parse_itunes_search_json(itunes_raw, "Dua Lipa", "").expect("parse itunes");
    assert_eq!(itunes.len(), 2);
    assert!(itunes[0].is_compilation);
    assert_eq!(itunes[0].year, Some(2018));
    assert_eq!(itunes[0].release_type.as_deref(), Some("Compilation"));
    assert!(!itunes[1].is_compilation);
    assert_eq!(itunes[1].release_type.as_deref(), Some("Single"));
    assert_eq!(itunes[1].year, Some(2016));

    let deezer_track_raw = r#"{
      "data": [
        {
          "artist": { "name": "Dua Lipa" },
          "album": {
            "id": 42,
            "title": "Dua Lipa",
            "cover_big": "https://cdn-images.dzcdn.net/images/cover/500x500.jpg",
            "cover_xl": "https://cdn-images.dzcdn.net/images/cover/1000x1000.jpg"
          }
        }
      ]
    }"#;
    let dz_tracks = parse_deezer_track_search_json(deezer_track_raw, "Dua Lipa", "").expect("dz track");
    assert_eq!(dz_tracks.len(), 1);
    assert_eq!(dz_tracks[0].0, Some(42));
    assert_eq!(dz_tracks[0].1.release_type, None);

    let dz_detail_raw = r#"{
      "id": 42,
      "title": "Dua Lipa",
      "record_type": "album",
      "release_date": "2017-06-02",
      "artist": { "name": "Dua Lipa" }
    }"#;
    let detail = parse_deezer_album_detail_json(dz_detail_raw).expect("dz detail");
    assert_eq!(detail.0.as_deref(), Some("Album"));
    assert_eq!(detail.1, Some(2017));
    assert_eq!(detail.2.as_deref(), Some("Dua Lipa"));
    assert!(!detail.3);

    // Missing record_type must stay None (never fabricate a type)
    let dz_missing = parse_deezer_album_detail_json(r#"{"id": 43, "title": "X"}"#).expect("dz minimal");
    assert_eq!(dz_missing.0, None);
}
