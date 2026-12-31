use serde_json::json;
use udeck_core::adapters::desktop_ytdlp::{
    merge_and_prioritize_topic_candidates, parse_ytdlp_search_entry,
};
use udeck_core::albums::match_track_sources;
use udeck_core::cover_search::{
    parse_youtube_topic_search_html, CoverCandidate, CoverSource,
};
use udeck_core::ports::{is_topic_channel, is_topic_track, SearchCandidate};

#[test]
fn topic_detection_matches_topic_tema_channels_and_provided_description() {
    assert!(is_topic_channel("Arctic Monkeys - Topic"));
    assert!(is_topic_channel("Chico Buarque - Tema"));
    assert!(is_topic_channel("  Daft Punk - topic  "));
    assert!(!is_topic_channel("Arctic Monkeys Official"));

    assert!(is_topic_track(
        "Some Random Channel",
        Some("Provided to YouTube by Universal Music Group\n\nTrack · Artist")
    ));
    assert!(is_topic_track("Artist - Tema", None));
    assert!(!is_topic_track("ArtistVEVO", Some("Official music video")));
}

#[test]
fn ytdlp_entry_parser_sets_is_topic_from_channel_or_description() {
    let topic_entry = json!({
        "webpage_url": "https://www.youtube.com/watch?v=topic123",
        "title": "Do I Wanna Know?",
        "artist": "Arctic Monkeys",
        "channel": "Arctic Monkeys - Topic",
        "description": "Provided to YouTube by Domino Recording Co",
        "duration": 272.0
    });
    let parsed_topic = parse_ytdlp_search_entry(&topic_entry, "cand-topic".into())
        .expect("should parse topic entry");
    assert!(parsed_topic.is_topic);
    assert_eq!(parsed_topic.duration_sec, Some(272));

    let normal_entry = json!({
        "webpage_url": "https://www.youtube.com/watch?v=vid456",
        "title": "Do I Wanna Know? (Official Video)",
        "uploader": "Official Arctic Monkeys",
        "description": "Official music video",
        "duration": 265.0
    });
    let parsed_normal = parse_ytdlp_search_entry(&normal_entry, "cand-normal".into())
        .expect("should parse normal entry");
    assert!(!parsed_normal.is_topic);
}

#[test]
fn topic_candidate_is_always_included_and_prioritized_only_when_artist_title_duration_match() {
    let normal_1 = SearchCandidate {
        candidate_id: "v1".into(),
        title: "Do I Wanna Know? (Official Video)".into(),
        artist: "Arctic Monkeys".into(),
        duration_sec: Some(272),
        is_topic: false,
    };
    let normal_2 = SearchCandidate {
        candidate_id: "v2".into(),
        title: "Do I Wanna Know? (Live)".into(),
        artist: "Arctic Monkeys".into(),
        duration_sec: Some(285),
        is_topic: false,
    };
    let normal_3 = SearchCandidate {
        candidate_id: "v3".into(),
        title: "Do I Wanna Know? (Lyrics)".into(),
        artist: "Lyrics Channel".into(),
        duration_sec: Some(272),
        is_topic: false,
    };
    let matching_topic = SearchCandidate {
        candidate_id: "t1".into(),
        title: "Do I Wanna Know?".into(),
        artist: "Arctic Monkeys - Topic".into(),
        duration_sec: Some(272),
        is_topic: true,
    };

    // Matching artist, title, and duration -> included AND prioritized first.
    let merged_match = merge_and_prioritize_topic_candidates(
        "Arctic Monkeys Do I Wanna Know?",
        vec![normal_1.clone(), normal_2.clone(), normal_3.clone()],
        vec![matching_topic.clone()],
    );
    assert_eq!(merged_match.len(), 4);
    assert_eq!(merged_match[0].candidate_id, "t1");
    assert!(merged_match[0].is_topic);

    // Mismatched duration (e.g. 420s vs 272s) -> still included among options, NOT prioritized first.
    let mismatched_duration_topic = SearchCandidate {
        candidate_id: "t2".into(),
        title: "Do I Wanna Know?".into(),
        artist: "Arctic Monkeys - Topic".into(),
        duration_sec: Some(420),
        is_topic: true,
    };
    let merged_mismatch = merge_and_prioritize_topic_candidates(
        "Arctic Monkeys Do I Wanna Know?",
        vec![normal_1.clone(), normal_2.clone(), normal_3.clone()],
        vec![mismatched_duration_topic],
    );
    assert_eq!(merged_mismatch.len(), 4);
    assert_eq!(merged_mismatch[0].candidate_id, "v1");
    assert!(merged_mismatch.iter().any(|c| c.candidate_id == "t2" && c.is_topic));

    // Without any Topic candidate -> works identically to before.
    let without_topic = merge_and_prioritize_topic_candidates(
        "Arctic Monkeys Do I Wanna Know?",
        vec![normal_1.clone(), normal_2.clone(), normal_3.clone()],
        vec![],
    );
    assert_eq!(without_topic, vec![normal_1, normal_2, normal_3]);
}

#[test]
fn album_matcher_prioritizes_topic_only_when_metadata_and_duration_match() {
    let video = SearchCandidate {
        candidate_id: "vid".into(),
        title: "R U Mine?".into(),
        artist: "Arctic Monkeys".into(),
        duration_sec: Some(201),
        is_topic: false,
    };
    let bad_topic = SearchCandidate {
        candidate_id: "topic-bad".into(),
        title: "R U Mine? (Extended Mix)".into(),
        artist: "Other Artist - Tema".into(),
        duration_sec: Some(320),
        is_topic: true,
    };
    let res = match_track_sources("R U Mine?", "Arctic Monkeys", Some(201), &[bad_topic, video], false);
    assert_eq!(res.chosen.unwrap().candidate.candidate_id, "vid");
}

#[test]
fn cover_search_parses_youtube_topic_and_marks_square_crop() {
    let html = r#"
    <html><head><script>var ytInitialData = {"contents":{"twoColumnSearchResultsRenderer":{"primaryContents":{"sectionListRenderer":{"contents":[{"itemSectionRenderer":{"contents":[{"videoRenderer":{"videoId":"abcTOPIC123","title":{"runs":[{"text":"Bluesman"}]},"ownerText":{"runs":[{"text":"Baco Exu do Blues - Topic"}]},"detailedMetadataSnippets":[{"snippetText":{"runs":[{"text":"Provided to YouTube by Altafonte"}]}}]}},{"videoRenderer":{"videoId":"nonTopic999","title":{"runs":[{"text":"Bluesman Clipe Oficial"}]},"ownerText":{"runs":[{"text":"Baco Exu do Blues Oficial"}]}}}]}}]}}}}};</script></head></html>
    "#;

    let cands: Vec<CoverCandidate> =
        parse_youtube_topic_search_html(html, "Baco Exu do Blues", "Bluesman")
            .expect("parse youtube topic html");
    assert_eq!(cands.len(), 1);
    let cand = &cands[0];
    assert_eq!(cand.source, CoverSource::YoutubeTopic);
    assert!(cand.is_topic);
    assert!(cand.needs_square_crop);
    assert!(cand.full_url.contains("abcTOPIC123"));
    assert_eq!(cand.width, 1280);
    assert_eq!(cand.height, 720);
}
