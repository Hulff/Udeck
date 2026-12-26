use std::sync::OnceLock;

use regex::Regex;

use super::clarification::enforce_clarification_guard;
use super::{IntentKind, IntentProposal, IntentSlots, TrackSlot};
use crate::albums::strip_video_suffixes;
use crate::rules::normalize_text;

fn filler_prefix_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)^(?:baixa|baixar|download|busca|buscar|procura|procurar|quero|toca|tocar|pega|pegar)\s+(?:a\s+musica\s+|as\s+musicas\s+|a\s+faixa\s+|o\s+som\s+)?",
        )
        .expect("valid filler prefix regex")
    })
}

fn album_marker_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)\b(?:album|álbum|disco|cd|ep)\b").expect("valid album marker regex")
    })
}

fn album_with_song_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)^(?:o\s+)?(?:album|álbum|disco)\s+(?:d[eo]\s+|by\s+)?(?P<artist>.+?)\s+(?:com\s+(?:a\s+musica\s+|a\s+música\s+)?|that\s+has\s+|with\s+)(?P<track>.+)$",
        )
        .expect("valid album with song regex")
    })
}

fn song_only_album_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^(?:que\s+tem\s+(?:a\s+musica\s+|a\s+música\s+)?|com\s+(?:a\s+musica\s+|a\s+música\s+))(?P<track>.+)$")
            .expect("valid song only album regex")
    })
}

fn latest_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)\b(?:ultimas|últimas|ultimos|últimos|ultimo|último|latest|recentes|mais\s+novas)\b(?:\s+(?P<count>\d{1,2}))?(?:\s+(?P<kind>musicas|músicas|faixas|tracks|songs|albuns|álbuns|album|álbum|releases?))?(?:\s+(?:d[eoa]s?|by|from|of)\s+(?P<artist>.+))?$",
        )
        .expect("valid latest regex")
    })
}

fn ints_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\b\d{1,2}\b").expect("valid int regex"))
}

fn range_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)\b(\d{1,2})\s*(?:a|ate|até|-|to)\s*(\d{1,2})\b")
            .expect("valid range regex")
    })
}

fn extract_ints(text: &str) -> Vec<usize> {
    ints_re()
        .find_iter(text)
        .filter_map(|m| m.as_str().parse::<usize>().ok())
        .filter(|&n| (1..=99).contains(&n))
        .collect()
}

fn match_edit_selection(text: &str) -> Option<IntentProposal> {
    let norm = normalize_text(text);
    let is_exclude = norm.starts_with("tira")
        || norm.starts_with("remove")
        || norm.starts_with("exclui")
        || norm.starts_with("sem ")
        || norm.contains("menos ");
    let is_include = norm.starts_with("so ")
        || norm.starts_with("apenas ")
        || norm.starts_with("only ")
        || norm.starts_with("pega ")
        || norm.starts_with("inclui ");

    if let Some(caps) = range_re().captures(&norm) {
        let start = caps.get(1)?.as_str().parse::<usize>().ok()?;
        let end = caps.get(2)?.as_str().parse::<usize>().ok()?;
        if is_exclude || is_include || norm.contains("faixas") || norm.contains("tracks") {
            let mut slots = IntentSlots::default();
            if is_exclude {
                slots.exclude = Some((start.min(end)..=start.max(end)).collect());
            } else {
                slots.range = Some((start.min(end), start.max(end)));
            }
            return Some(IntentProposal {
                intent: IntentKind::EditSelection,
                slots,
                clarification: String::new(),
                clarification_options: Vec::new(),
                source: "rules".into(),
            });
        }
    }

    let nums = extract_ints(&norm);
    if !nums.is_empty() && (is_exclude || is_include) {
        let mut slots = IntentSlots::default();
        if is_exclude {
            slots.exclude = Some(nums);
        } else {
            slots.include = Some(nums);
        }
        return Some(IntentProposal {
            intent: IntentKind::EditSelection,
            slots,
            clarification: String::new(),
            clarification_options: Vec::new(),
            source: "rules".into(),
        });
    }
    None
}

fn split_artist_track(query: &str) -> (Option<String>, String) {
    let cleaned = strip_video_suffixes(query);
    if let Some((left, right)) = cleaned.split_once(" - ") {
        let a = left.trim();
        let t = right.trim();
        if !a.is_empty() && !t.is_empty() {
            return (Some(a.to_string()), t.to_string());
        }
    }
    if let Some((left, right)) = cleaned.rsplit_once(" do ").or_else(|| cleaned.rsplit_once(" da "))
    {
        let t = left.trim();
        let a = right.trim();
        if !t.is_empty() && !a.is_empty() && t.split_whitespace().count() <= 6 {
            return (Some(a.to_string()), t.to_string());
        }
    }
    (None, cleaned)
}

fn split_album_artist(query: &str) -> (Option<String>, String) {
    let cleaned = strip_video_suffixes(query);
    if let Some((left, right)) = cleaned.rsplit_once(" by ") {
        let al = left.trim();
        let a = right.trim();
        if !al.is_empty() && !a.is_empty() {
            return (Some(a.to_string()), al.to_string());
        }
    }
    split_artist_track(&cleaned)
}

pub fn parse_intent(
    raw_text: &str,
    mode: Option<&str>,
    has_active_plan: bool,
) -> IntentProposal {
    let trimmed = raw_text.trim();
    if trimmed.is_empty() {
        return IntentProposal {
            intent: IntentKind::Other,
            slots: IntentSlots::default(),
            clarification: String::new(),
            clarification_options: Vec::new(),
            source: "rules".into(),
        };
    }

    if has_active_plan {
        if let Some(edit) = match_edit_selection(trimmed) {
            return edit;
        }
    }

    let stripped = filler_prefix_re().replace(trimmed, "").trim().to_string();

    if let Some(caps) = latest_re().captures(&stripped) {
        let count = caps
            .name("count")
            .and_then(|m| m.as_str().parse::<u32>().ok())
            .map(|c| c.clamp(1, 25));
        let kind_word = caps
            .name("kind")
            .map(|m| normalize_text(m.as_str()))
            .unwrap_or_default();
        let kind = if matches!(
            kind_word.as_str(),
            "musicas" | "faixas" | "tracks" | "songs"
        ) {
            Some("tracks".to_string())
        } else if matches!(kind_word.as_str(), "albuns" | "album" | "release" | "releases") {
            Some("albums".to_string())
        } else {
            None
        };
        let artist = caps
            .name("artist")
            .map(|m| m.as_str().trim().to_string())
            .filter(|s| !s.is_empty());

        let mut prop = IntentProposal {
            intent: IntentKind::DownloadLatest,
            slots: IntentSlots {
                artist,
                count,
                kind,
                ..Default::default()
            },
            clarification: String::new(),
            clarification_options: Vec::new(),
            source: "rules".into(),
        };
        enforce_clarification_guard(&mut prop);
        return prop;
    }

    if mode == Some("album") || album_marker_re().is_match(&stripped) {
        if let Some(caps) = album_with_song_re().captures(&stripped) {
            let artist = caps.name("artist").map(|m| m.as_str().trim().to_string());
            let track = caps.name("track").map(|m| m.as_str().trim().to_string());
            return IntentProposal {
                intent: IntentKind::DownloadAlbum,
                slots: IntentSlots {
                    artist,
                    track,
                    ..Default::default()
                },
                clarification: String::new(),
                clarification_options: Vec::new(),
                source: "rules".into(),
            };
        }
        if let Some(caps) = song_only_album_re().captures(&stripped) {
            let track = caps.name("track").map(|m| m.as_str().trim().to_string());
            return IntentProposal {
                intent: IntentKind::DownloadAlbum,
                slots: IntentSlots {
                    track,
                    ..Default::default()
                },
                clarification: String::new(),
                clarification_options: Vec::new(),
                source: "rules".into(),
            };
        }
        let clean_album = album_marker_re()
            .replace_all(&stripped, " ")
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        let (artist, album_title) = split_album_artist(&clean_album);
        return IntentProposal {
            intent: IntentKind::DownloadAlbum,
            slots: IntentSlots {
                album: if album_title.is_empty() {
                    None
                } else {
                    Some(album_title)
                },
                artist,
                ..Default::default()
            },
            clarification: String::new(),
            clarification_options: Vec::new(),
            source: "rules".into(),
        };
    }

    // Multi-track split on explicit separators (`,` / `;` / `\n`)
    let parts: Vec<&str> = stripped
        .split([',', ';', '\n'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if parts.len() >= 2 && parts.len() <= 9 {
        let tracks = parts
            .into_iter()
            .map(|p| {
                let (artist, title) = split_artist_track(p);
                TrackSlot { artist, title }
            })
            .collect();
        return IntentProposal {
            intent: IntentKind::SearchTracks,
            slots: IntentSlots {
                tracks: Some(tracks),
                ..Default::default()
            },
            clarification: String::new(),
            clarification_options: Vec::new(),
            source: "rules".into(),
        };
    }

    let (artist, title) = split_artist_track(&stripped);
    IntentProposal {
        intent: IntentKind::SearchTrack,
        slots: IntentSlots {
            track: Some(title),
            artist,
            ..Default::default()
        },
        clarification: String::new(),
        clarification_options: Vec::new(),
        source: "rules".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::intent::resolve_latest_kind_clarification;

    #[test]
    fn parses_album_by_song_without_cutting_english_do() {
        let p1 = parse_intent("album do artic monkeys com do i wanna know", None, false);
        assert_eq!(p1.intent, IntentKind::DownloadAlbum);
        assert_eq!(p1.slots.artist.as_deref(), Some("artic monkeys"));
        assert_eq!(p1.slots.track.as_deref(), Some("do i wanna know"));

        let p2 = parse_intent("que tem a musica do i wanna know", Some("album"), false);
        assert_eq!(p2.intent, IntentKind::DownloadAlbum);
        assert_eq!(p2.slots.track.as_deref(), Some("do i wanna know"));
    }

    #[test]
    fn parses_album_with_by_separator_and_keeps_unsplit_album_query() {
        let p_by = parse_intent("album AM by Arctic Monkeys", None, false);
        assert_eq!(p_by.intent, IntentKind::DownloadAlbum);
        assert_eq!(p_by.slots.album.as_deref(), Some("AM"));
        assert_eq!(p_by.slots.artist.as_deref(), Some("Arctic Monkeys"));

        let p_unsplit = parse_intent("album AM Arctic Monkeys", None, false);
        assert_eq!(p_unsplit.intent, IntentKind::DownloadAlbum);
        assert_eq!(p_unsplit.slots.album.as_deref(), Some("AM Arctic Monkeys"));
        assert_eq!(p_unsplit.slots.artist, None);
    }

    #[test]
    fn parses_active_plan_edit_and_latest_clarification_guard() {
        let edit = parse_intent("tira a 3", None, true);
        assert_eq!(edit.intent, IntentKind::EditSelection);
        assert_eq!(edit.slots.exclude, Some(vec![3]));

        let latest = parse_intent("ultimas de polyphia", None, false);
        let clarified = resolve_latest_kind_clarification(latest, None);
        assert_eq!(clarified.clarification_options.len(), 2);

        let mut broken = IntentProposal {
            intent: IntentKind::Other,
            slots: IntentSlots::default(),
            clarification: "Pergunta inválida".into(),
            clarification_options: vec![],
            source: "rules".into(),
        };
        enforce_clarification_guard(&mut broken);
        assert!(broken.clarification.is_empty());
    }
}
