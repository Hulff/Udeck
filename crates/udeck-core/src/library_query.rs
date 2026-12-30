use std::collections::{BTreeMap, HashSet};

use chrono::{DateTime, Local, NaiveDate, TimeZone, Utc};
use serde::{Deserialize, Serialize};

use crate::db::TrackRecord;
use crate::error::{CoreError, CoreResult};
use crate::security::fold_text;

const ALLOWED_FORMATS: &[&str] = &["m4a", "opus", "mp3", "flac", "ogg"];
const ALLOWED_STATUSES: &[&str] = &["all", "present", "duplicates", "missing", "incomplete_tags"];
const ALLOWED_SORTS: &[&str] = &["recent", "title", "artist", "album", "duration", "size"];
const ALLOWED_ORDERS: &[&str] = &["asc", "desc"];

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryQueryParams {
    pub q: Option<String>,
    pub artists: Option<Vec<String>>,
    pub albums: Option<Vec<String>>,
    pub genres: Option<Vec<String>>,
    pub labels: Option<Vec<String>>,
    pub formats: Option<Vec<String>>,
    pub status: Option<String>,
    pub added_from: Option<String>,
    pub added_to: Option<String>,
    pub duration_min: Option<i64>,
    pub duration_max: Option<i64>,
    pub year_min: Option<i64>,
    pub year_max: Option<i64>,
    pub sort: Option<String>,
    pub order: Option<String>,
    pub limit: Option<usize>,
    pub cursor: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FacetCount {
    pub value: String,
    pub count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusFacets {
    pub all: usize,
    pub present: usize,
    pub duplicates: usize,
    pub missing: usize,
    pub incomplete_tags: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryFacets {
    pub artists: Vec<FacetCount>,
    pub albums: Vec<FacetCount>,
    pub genres: Vec<FacetCount>,
    pub labels: Vec<FacetCount>,
    pub formats: Vec<FacetCount>,
    pub statuses: StatusFacets,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryQueryResult {
    pub items: Vec<TrackRecord>,
    pub total: usize,
    pub total_count: usize,
    pub next_cursor: Option<String>,
    pub facets: LibraryFacets,
}

pub fn normalize_track_format(track: &TrackRecord) -> Option<&'static str> {
    let codec = track.codec.trim().to_ascii_lowercase();
    let path = track.path.to_ascii_lowercase();
    if codec == "m4a" || codec == "aac" || path.ends_with(".m4a") {
        Some("m4a")
    } else if codec == "opus" || path.ends_with(".opus") {
        Some("opus")
    } else if codec == "mp3" || path.ends_with(".mp3") {
        Some("mp3")
    } else if codec == "flac" || path.ends_with(".flac") {
        Some("flac")
    } else if codec == "ogg" || codec == "vorbis" || path.ends_with(".ogg") || path.ends_with(".oga") {
        Some("ogg")
    } else {
        None
    }
}

pub fn track_has_complete_tags(track: &TrackRecord) -> bool {
    let title = track.title.trim();
    let artist = track.artist.trim();
    let album = track.album.trim();
    if title.is_empty() || artist.is_empty() || album.is_empty() {
        return false;
    }
    fold_text(artist) != "artista desconhecido"
}

pub fn parse_timestamp_param(raw: Option<&str>, end_of_day: bool) -> CoreResult<Option<i64>> {
    let Some(raw_str) = raw else {
        return Ok(None);
    };
    let text = raw_str.trim();
    if text.is_empty() {
        return Ok(None);
    }
    if text.chars().all(|c| c.is_ascii_digit()) {
        let val: i64 = text
            .parse()
            .map_err(|_| CoreError::Validation("Data inválida. Use o formato AAAA-MM-DD.".into()))?;
        return Ok(Some(if val > 1_000_000_000_000 {
            val / 1000
        } else {
            val
        }));
    }
    if let Ok(date) = NaiveDate::parse_from_str(text, "%Y-%m-%d") {
        let naive_dt = if end_of_day {
            date.and_hms_opt(23, 59, 59)
        } else {
            date.and_hms_opt(0, 0, 0)
        }
        .ok_or_else(|| CoreError::Validation("Data inválida. Use o formato AAAA-MM-DD.".into()))?;
        let local_dt = Local
            .from_local_datetime(&naive_dt)
            .single()
            .unwrap_or_else(|| DateTime::<Utc>::from_naive_utc_and_offset(naive_dt, Utc).into());
        return Ok(Some(local_dt.timestamp()));
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(text) {
        return Ok(Some(dt.timestamp()));
    }
    Err(CoreError::Validation(
        "Data inválida. Use o formato AAAA-MM-DD.".into(),
    ))
}

pub fn query_library_tracks(
    all_tracks: &[TrackRecord],
    params: &LibraryQueryParams,
    duplicate_track_ids: &HashSet<String>,
) -> CoreResult<LibraryQueryResult> {
    query_library_tracks_inner(all_tracks, params, duplicate_track_ids, false)
}

/// Returns all track IDs matching `params` in query sort order, ignoring `limit`/`cursor`
/// and skipping facet aggregation.
pub fn query_library_track_ids(
    all_tracks: &[TrackRecord],
    params: &LibraryQueryParams,
    duplicate_track_ids: &HashSet<String>,
) -> CoreResult<Vec<String>> {
    let res = query_library_tracks_inner(all_tracks, params, duplicate_track_ids, true)?;
    Ok(res.items.into_iter().map(|t| t.id).collect())
}

fn query_library_tracks_inner(
    all_tracks: &[TrackRecord],
    params: &LibraryQueryParams,
    duplicate_track_ids: &HashSet<String>,
    full_ids_only: bool,
) -> CoreResult<LibraryQueryResult> {
    let clean_q = params.q.as_deref().unwrap_or("").trim();
    if clean_q.chars().count() > 200 {
        return Err(CoreError::Validation(
            "Termo de busca muito longo (máximo 200 caracteres).".into(),
        ));
    }
    let folded_q = fold_text(clean_q);

    let artist_set: HashSet<&str> = params
        .artists
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .map(String::as_str)
        .filter(|s| !s.is_empty())
        .collect();
    let album_set: HashSet<&str> = params
        .albums
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .map(String::as_str)
        .filter(|s| !s.is_empty())
        .collect();

    let genre_set: HashSet<String> = params
        .genres
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .map(|s| fold_text(s))
        .filter(|s| !s.is_empty())
        .collect();
    let label_set: HashSet<String> = params
        .labels
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .map(|s| fold_text(s))
        .filter(|s| !s.is_empty())
        .collect();

    let mut format_set = HashSet::new();
    for fmt in params.formats.as_deref().unwrap_or(&[]) {
        let low = fmt.trim().to_ascii_lowercase();
        if !ALLOWED_FORMATS.contains(&low.as_str()) {
            return Err(CoreError::Validation(format!(
                "Formato inválido: {fmt}. Use m4a, opus, mp3, flac ou ogg."
            )));
        }
        format_set.insert(low);
    }

    let status_val = params
        .status
        .as_deref()
        .unwrap_or("all")
        .trim()
        .to_ascii_lowercase();
    if !ALLOWED_STATUSES.contains(&status_val.as_str()) {
        return Err(CoreError::Validation("Estado inválido.".into()));
    }

    let from_ts = parse_timestamp_param(params.added_from.as_deref(), false)?;
    let to_ts = parse_timestamp_param(params.added_to.as_deref(), true)?;
    if let (Some(f), Some(t)) = (from_ts, to_ts) {
        if f > t {
            return Err(CoreError::Validation(
                "A data inicial não pode ser maior que a data final.".into(),
            ));
        }
    }

    if params.duration_min.is_some_and(|d| d < 0) {
        return Err(CoreError::Validation(
            "A duração mínima não pode ser negativa.".into(),
        ));
    }
    if params.duration_max.is_some_and(|d| d < 0) {
        return Err(CoreError::Validation(
            "A duração máxima não pode ser negativa.".into(),
        ));
    }
    if let (Some(min_d), Some(max_d)) = (params.duration_min, params.duration_max) {
        if min_d > max_d {
            return Err(CoreError::Validation(
                "A duração mínima não pode ser maior que a duração máxima.".into(),
            ));
        }
    }

    let sort_val = params
        .sort
        .as_deref()
        .unwrap_or("recent")
        .trim()
        .to_ascii_lowercase();
    if !ALLOWED_SORTS.contains(&sort_val.as_str()) {
        return Err(CoreError::Validation("Critério de ordenação inválido.".into()));
    }

    let default_order = if sort_val == "recent" { "desc" } else { "asc" };
    let order_val = params
        .order
        .as_deref()
        .unwrap_or(default_order)
        .trim()
        .to_ascii_lowercase();
    if !ALLOWED_ORDERS.contains(&order_val.as_str()) {
        return Err(CoreError::Validation(
            "Direção de ordenação inválida. Use asc ou desc.".into(),
        ));
    }

    let limit_val = params.limit.unwrap_or(100);
    if !(1..=500).contains(&limit_val) {
        return Err(CoreError::Validation(
            "O limite deve estar entre 1 e 500.".into(),
        ));
    }

    let offset: usize = match params.cursor.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(c) => c
            .parse::<usize>()
            .map_err(|_| CoreError::Validation("Cursor de paginação inválido.".into()))?,
        None => 0,
    };

    let matches_non_status = |track: &TrackRecord, skip: Option<&str>| -> bool {
        if skip != Some("q") && !folded_q.is_empty() {
            let hay = fold_text(&format!("{} {} {}", track.title, track.artist, track.album));
            if !hay.contains(&folded_q) {
                return false;
            }
        }
        if skip != Some("artists")
            && !artist_set.is_empty()
            && !artist_set.contains(track.artist.trim())
        {
            return false;
        }
        if skip != Some("albums")
            && !album_set.is_empty()
            && !album_set.contains(track.album.as_str())
        {
            return false;
        }
        if skip != Some("genres") && !genre_set.is_empty() {
            let tg = fold_text(&track.genre);
            if tg.is_empty() || !genre_set.contains(&tg) {
                return false;
            }
        }
        if skip != Some("labels") && !label_set.is_empty() {
            let has_label = track.labels.iter().any(|l| label_set.contains(&fold_text(l)));
            if !has_label {
                return false;
            }
        }
        if let Some(y_min) = params.year_min {
            match track.year {
                Some(y) if y >= y_min => {}
                _ => return false,
            }
        }
        if let Some(y_max) = params.year_max {
            match track.year {
                Some(y) if y <= y_max => {}
                _ => return false,
            }
        }
        if skip != Some("formats") && !format_set.is_empty() {
            match normalize_track_format(track) {
                Some(fmt) if format_set.contains(fmt) => {}
                _ => return false,
            }
        }
        if let Some(f) = from_ts {
            if track.created_at < f {
                return false;
            }
        }
        if let Some(t) = to_ts {
            if track.created_at > t {
                return false;
            }
        }
        if let Some(min_d) = params.duration_min {
            if track.duration_sec < min_d {
                return false;
            }
        }
        if let Some(max_d) = params.duration_max {
            if track.duration_sec > max_d {
                return false;
            }
        }
        true
    };

    let matches_status = |track: &TrackRecord, target: &str| -> bool {
        match target {
            "all" | "present" => track.status != "missing",
            "missing" => track.status == "missing",
            "duplicates" => track.status != "missing" && duplicate_track_ids.contains(&track.id),
            "incomplete_tags" => track.status != "missing" && !track_has_complete_tags(track),
            _ => false,
        }
    };

    let mut filtered: Vec<TrackRecord> = all_tracks
        .iter()
        .filter(|t| matches_status(t, &status_val) && matches_non_status(t, None))
        .cloned()
        .collect();

    let descending = order_val == "desc";
    filtered.sort_by(|a, b| {
        let cmp = match sort_val.as_str() {
            "recent" => a.created_at.cmp(&b.created_at),
            "title" => fold_text(&a.title).cmp(&fold_text(&b.title)),
            "artist" => fold_text(&a.artist).cmp(&fold_text(&b.artist)),
            "album" => fold_text(&a.album).cmp(&fold_text(&b.album)),
            "duration" => a.duration_sec.cmp(&b.duration_sec),
            "size" => a.file_size_bytes.cmp(&b.file_size_bytes),
            _ => std::cmp::Ordering::Equal,
        };
        let ordered = if descending { cmp.reverse() } else { cmp };
        ordered.then_with(|| a.id.cmp(&b.id))
    });

    let total_count = all_tracks.iter().filter(|t| t.status != "missing").count();
    let total = filtered.len();
    let items = if full_ids_only {
        filtered
    } else if offset < total {
        let end = (offset + limit_val).min(total);
        filtered[offset..end].to_vec()
    } else {
        Vec::new()
    };
    let end = if full_ids_only { total } else { (offset + limit_val).min(total) };
    let next_cursor = if !full_ids_only && end < total {
        Some(end.to_string())
    } else {
        None
    };

    if full_ids_only {
        return Ok(LibraryQueryResult {
            items,
            total,
            total_count,
            next_cursor: None,
            facets: LibraryFacets {
                artists: Vec::new(),
                albums: Vec::new(),
                genres: Vec::new(),
                labels: Vec::new(),
                formats: Vec::new(),
                statuses: StatusFacets {
                    all: 0,
                    present: 0,
                    duplicates: 0,
                    missing: 0,
                    incomplete_tags: 0,
                },
            },
        });
    }

    let mut artist_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut album_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut genre_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut label_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut format_counts: BTreeMap<String, usize> = BTreeMap::new();

    for t in all_tracks {
        if matches_status(t, &status_val) && matches_non_status(t, Some("artists")) {
            let a = t.artist.trim();
            if !a.is_empty() {
                *artist_counts.entry(a.to_string()).or_default() += 1;
            }
        }
        if matches_status(t, &status_val) && matches_non_status(t, Some("albums")) {
            let al = t.album.trim();
            if !al.is_empty() {
                *album_counts.entry(al.to_string()).or_default() += 1;
            }
        }
        if matches_status(t, &status_val) && matches_non_status(t, Some("genres")) {
            let g = t.genre.trim();
            if !g.is_empty() {
                *genre_counts.entry(g.to_string()).or_default() += 1;
            }
        }
        if matches_status(t, &status_val) && matches_non_status(t, Some("labels")) {
            for lbl in &t.labels {
                let l = lbl.trim();
                if !l.is_empty() {
                    *label_counts.entry(l.to_string()).or_default() += 1;
                }
            }
        }
        if matches_status(t, &status_val) && matches_non_status(t, Some("formats")) {
            if let Some(fmt) = normalize_track_format(t) {
                *format_counts.entry(fmt.to_string()).or_default() += 1;
            }
        }
    }

    let to_facet_vec = |map: BTreeMap<String, usize>| -> Vec<FacetCount> {
        let mut v: Vec<FacetCount> = map
            .into_iter()
            .map(|(value, count)| FacetCount { value, count })
            .collect();
        v.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.value.cmp(&b.value)));
        v
    };

    let status_base: Vec<&TrackRecord> = all_tracks
        .iter()
        .filter(|t| matches_non_status(t, None))
        .collect();
    let statuses = StatusFacets {
        all: status_base.iter().filter(|t| t.status != "missing").count(),
        present: status_base.iter().filter(|t| t.status != "missing").count(),
        duplicates: status_base
            .iter()
            .filter(|t| t.status != "missing" && duplicate_track_ids.contains(&t.id))
            .count(),
        missing: status_base.iter().filter(|t| t.status == "missing").count(),
        incomplete_tags: status_base
            .iter()
            .filter(|t| t.status != "missing" && !track_has_complete_tags(t))
            .count(),
    };

    Ok(LibraryQueryResult {
        items,
        total,
        total_count,
        next_cursor,
        facets: LibraryFacets {
            artists: to_facet_vec(artist_counts),
            albums: to_facet_vec(album_counts),
            genres: to_facet_vec(genre_counts),
            labels: to_facet_vec(label_counts),
            formats: to_facet_vec(format_counts),
            statuses,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_track(id: &str, title: &str, artist: &str, codec: &str, created_at: i64) -> TrackRecord {
        TrackRecord {
            id: id.into(),
            path: format!("/music/{artist} - {title}.{codec}"),
            title: title.into(),
            artist: artist.into(),
            album: if id == "3" { "".into() } else { "Album X".into() },
            album_artist: "".into(),
            track_number: None,
            disc_number: None,
            year: None,
            genre: "".into(),
            labels: vec![],
            duration_sec: 180,
            bitrate_kbps: 256,
            codec: codec.into(),
            file_size_bytes: 5_000_000,
            has_cover: false,
            fingerprint: None,
            is_live: false,
            status: "present".into(),
            created_at,
        }
    }

    #[test]
    fn filters_sorts_and_paginates_library_tracks() {
        let tracks = vec![
            sample_track("1", "Jóga", "Björk", "m4a", 100),
            sample_track("2", "ABC", "Polyphia", "opus", 200),
            sample_track("3", "Untitled", "Polyphia", "mp3", 300),
        ];

        let mut dups = HashSet::new();
        dups.insert("1".into());

        let res = query_library_tracks(
            &tracks,
            &LibraryQueryParams {
                artists: Some(vec!["Polyphia".into()]),
                limit: Some(1),
                ..Default::default()
            },
            &dups,
        )
        .expect("query succeeds");

        assert_eq!(res.total, 2);
        assert_eq!(res.items.len(), 1);
        assert_eq!(res.items[0].id, "3");
        assert_eq!(res.next_cursor.as_deref(), Some("1"));
        assert_eq!(res.facets.statuses.incomplete_tags, 1);

        let err = query_library_tracks(
            &tracks,
            &LibraryQueryParams {
                formats: Some(vec!["wma".into()]),
                ..Default::default()
            },
            &dups,
        )
        .unwrap_err();
        assert!(err.to_string().contains("Formato inválido"));
    }

    #[test]
    fn query_library_track_ids_returns_all_sorted_ids() {
        let tracks = vec![
            sample_track("1", "Playing God", "Polyphia", "m4a", 100),
            sample_track("2", "Dreams", "Fleetwood Mac", "opus", 200),
            sample_track("3", "Ego Death", "Polyphia", "mp3", 300),
        ];
        let ids = query_library_track_ids(
            &tracks,
            &LibraryQueryParams {
                artists: Some(vec!["Polyphia".into()]),
                limit: Some(1),
                cursor: Some("1".into()),
                sort: Some("title".into()),
                order: Some("asc".into()),
                ..Default::default()
            },
            &HashSet::new(),
        )
        .expect("ids query succeeds");
        assert_eq!(ids, vec!["3".to_string(), "1".to_string()]);
    }

    #[test]
    fn allows_flac_and_ogg_format_filters() {
        let tracks = vec![
            sample_track("1", "Song Flac", "Artist", "flac", 100),
            sample_track("2", "Song Ogg", "Artist", "ogg", 200),
            sample_track("3", "Song M4a", "Artist", "m4a", 300),
        ];

        let flac_res = query_library_tracks(
            &tracks,
            &LibraryQueryParams {
                formats: Some(vec!["flac".into()]),
                ..Default::default()
            },
            &HashSet::new(),
        )
        .expect("flac filter should succeed");
        assert_eq!(flac_res.total, 1);
        assert_eq!(flac_res.items[0].id, "1");

        let ogg_res = query_library_tracks(
            &tracks,
            &LibraryQueryParams {
                formats: Some(vec!["ogg".into()]),
                ..Default::default()
            },
            &HashSet::new(),
        )
        .expect("ogg filter should succeed");
        assert_eq!(ogg_res.total, 1);
        assert_eq!(ogg_res.items[0].id, "2");
    }

    #[test]
    fn multi_artist_or_filter_combines_with_query_and_returns_total_library_count() {
        let mut missing_track = sample_track("5", "Ghost", "Matuê", "m4a", 500);
        missing_track.status = "missing".into();

        let tracks = vec![
            sample_track("1", "Love Song", "oShaman", "m4a", 100),
            sample_track("2", "Night Ride", "oShaman", "opus", 200),
            sample_track("3", "Love Flow", "WIU", "mp3", 300),
            sample_track("4", "Vampiro", "Matuê", "m4a", 400),
            missing_track,
        ];

        // Multi-artist OR without q: returns all tracks from oShaman and WIU (3 of 4 present)
        let or_res = query_library_tracks(
            &tracks,
            &LibraryQueryParams {
                artists: Some(vec!["oShaman".into(), "WIU".into()]),
                ..Default::default()
            },
            &HashSet::new(),
        )
        .expect("multi-artist OR query succeeds");
        assert_eq!(or_res.total, 3);
        assert_eq!(or_res.total_count, 4);

        // Multi-artist OR combined with q="love": returns only matching tracks (2 of 4 present)
        let combined_res = query_library_tracks(
            &tracks,
            &LibraryQueryParams {
                artists: Some(vec!["oShaman".into(), "WIU".into()]),
                q: Some("love".into()),
                ..Default::default()
            },
            &HashSet::new(),
        )
        .expect("combined artist + q query succeeds");
        assert_eq!(combined_res.total, 2);
        assert_eq!(combined_res.total_count, 4);
    }
}
