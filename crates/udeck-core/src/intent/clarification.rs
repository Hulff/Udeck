use super::{ClarificationOption, IntentKind, IntentProposal};

/// CLAR-FIX-01: Never expose a clarification card with fewer than 2 options.
pub fn enforce_clarification_guard(proposal: &mut IntentProposal) {
    if !proposal.clarification.trim().is_empty() && proposal.clarification_options.len() < 2 {
        proposal.clarification.clear();
        proposal.clarification_options.clear();
    }
}

/// If `download_latest` lacks an explicit `kind` ("tracks" vs "albums"), attach a 2-option clarification.
pub fn resolve_latest_kind_clarification(
    mut proposal: IntentProposal,
    explicit_mode: Option<&str>,
) -> IntentProposal {
    if proposal.intent != IntentKind::DownloadLatest {
        return proposal;
    }

    if matches!(explicit_mode, Some("track" | "tracks")) {
        proposal.slots.kind = Some("tracks".to_string());
        proposal.clarification.clear();
        proposal.clarification_options.clear();
        return proposal;
    }
    if matches!(explicit_mode, Some("album" | "albums" | "release")) {
        proposal.slots.kind = Some("albums".to_string());
        proposal.clarification.clear();
        proposal.clarification_options.clear();
        return proposal;
    }

    if proposal.slots.kind.is_none() {
        let artist = proposal.slots.artist.clone().unwrap_or_default();
        let count = proposal.slots.count.unwrap_or(5);
        let mut tracks_slots = proposal.slots.clone();
        tracks_slots.kind = Some("tracks".to_string());
        tracks_slots.count = Some(count);

        let mut albums_slots = proposal.slots.clone();
        albums_slots.kind = Some("albums".to_string());
        albums_slots.count = Some(count);

        proposal.clarification = if artist.is_empty() {
            "Você quer as últimas músicas ou o último álbum?".to_string()
        } else {
            format!("Você quer as últimas músicas ou os últimos álbuns de {artist}?")
        };
        proposal.clarification_options = vec![
            ClarificationOption {
                id: "latest_tracks".to_string(),
                label: "Músicas".to_string(),
                intent: IntentKind::DownloadLatest,
                slots: tracks_slots,
            },
            ClarificationOption {
                id: "latest_albums".to_string(),
                label: "Álbum".to_string(),
                intent: IntentKind::DownloadLatest,
                slots: albums_slots,
            },
        ];
    }

    enforce_clarification_guard(&mut proposal);
    proposal
}
