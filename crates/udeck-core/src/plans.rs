use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use crate::db::{Database, PlanConfirmationRecord};
use crate::error::{CoreError, CoreResult};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlanCard {
    pub plan_id: String,
    pub kind: String,
    pub title: String,
    pub items: Vec<String>,
    pub expires_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AlbumSourcePlan {
    pub source: crate::ports::SearchCandidate,
    #[serde(default)]
    pub alternatives: Vec<crate::ports::SearchCandidate>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AlbumTrackSourcePlan {
    pub position: usize,
    pub title: String,
    pub artist: String,
    pub duration_sec: Option<u32>,
    pub selected: crate::ports::SearchCandidate,
    #[serde(default)]
    pub alternatives: Vec<crate::ports::SearchCandidate>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AlbumPlanPayload {
    pub release_group_id: Option<String>,
    pub release_id: Option<String>,
    pub album_title: String,
    pub album_artist: String,
    pub year: Option<i64>,
    pub audio_format: String,
    pub tracks: Vec<AlbumTrackSourcePlan>,
}

pub fn create_album_plan(
    db: &Database,
    payload: &AlbumPlanPayload,
    now_opt: Option<i64>,
) -> CoreResult<PlanCard> {
    create_plan(
        db,
        "album_download",
        &payload.album_title,
        payload.tracks.iter().map(|t| t.title.clone()).collect(),
        &serde_json::to_value(payload).map_err(|e| CoreError::Database(e.to_string()))?,
        30 * 60,
        now_opt,
    )
}

pub fn consume_album_plan(
    db: &Database,
    plan_id: &str,
    now_opt: Option<i64>,
) -> CoreResult<AlbumPlanPayload> {
    serde_json::from_value(consume_confirmed_plan(
        db,
        plan_id,
        "album_download",
        now_opt,
    )?)
    .map_err(|e| CoreError::Database(e.to_string()))
}

pub fn create_album_source_plan(
    db: &Database,
    title: &str,
    plan: &AlbumSourcePlan,
    now_opt: Option<i64>,
) -> CoreResult<PlanCard> {
    create_plan(
        db,
        "album_source",
        title,
        std::iter::once(plan.source.title.clone())
            .chain(plan.alternatives.iter().map(|c| c.title.clone()))
            .collect(),
        &serde_json::to_value(plan).map_err(|e| CoreError::Database(e.to_string()))?,
        30 * 60,
        now_opt,
    )
}

/// Consume the confirmation payload and return its stored source selection; no search is performed.
pub fn consume_album_source_plan(
    db: &Database,
    plan_id: &str,
    now_opt: Option<i64>,
) -> CoreResult<AlbumSourcePlan> {
    serde_json::from_value(consume_confirmed_plan(
        db,
        plan_id,
        "album_source",
        now_opt,
    )?)
    .map_err(|e| CoreError::Database(e.to_string()))
}

pub fn create_plan(
    db: &Database,
    kind: &str,
    title: &str,
    items: Vec<String>,
    payload: &Value,
    ttl_sec: i64,
    now_opt: Option<i64>,
) -> CoreResult<PlanCard> {
    let plan_id = Uuid::new_v4().simple().to_string();
    let now = now_opt.unwrap_or_else(|| Utc::now().timestamp());
    let expires_at = now + ttl_sec;
    let payload_json =
        serde_json::to_string(payload).map_err(|e| CoreError::Database(e.to_string()))?;

    db.insert_plan(&PlanConfirmationRecord {
        plan_id: plan_id.clone(),
        kind: kind.to_string(),
        payload_json,
        created_at: now,
        expires_at,
        consumed: false,
    })?;

    Ok(PlanCard {
        plan_id,
        kind: kind.to_string(),
        title: title.to_string(),
        items,
        expires_at,
    })
}

pub fn consume_confirmed_plan(
    db: &Database,
    plan_id: &str,
    expected_kind: &str,
    now_opt: Option<i64>,
) -> CoreResult<Value> {
    if plan_id.trim().is_empty() {
        return Err(CoreError::Validation("plan_id é obrigatório.".into()));
    }
    let now = now_opt.unwrap_or_else(|| Utc::now().timestamp());
    let Some(record) = db.consume_plan(plan_id, expected_kind, now)? else {
        return Err(CoreError::Validation(
            "Plano inválido, expirado ou já utilizado.".into(),
        ));
    };
    serde_json::from_str(&record.payload_json).map_err(|e| CoreError::Database(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_consumes_once_and_rejects_expired_plan() {
        let db = Database::open_in_memory().expect("db");
        let card = create_plan(
            &db,
            "trash",
            "Mover 1 faixa",
            vec!["Track A".into()],
            &serde_json::json!({ "ids": ["t1"] }),
            900,
            Some(1000),
        )
        .expect("create plan");

        let payload =
            consume_confirmed_plan(&db, &card.plan_id, "trash", Some(1200)).expect("consume plan");
        assert_eq!(payload["ids"][0], "t1");

        // Replay must fail
        assert!(consume_confirmed_plan(&db, &card.plan_id, "trash", Some(1200)).is_err());

        // Expired plan must fail
        let expired = create_plan(
            &db,
            "trash",
            "Expired",
            vec![],
            &serde_json::json!({}),
            10,
            Some(1000),
        )
        .expect("create expired");
        assert!(consume_confirmed_plan(&db, &expired.plan_id, "trash", Some(2000)).is_err());
    }

    #[test]
    fn album_source_plan_consumes_stored_selection_and_alternatives() {
        let db = Database::open_in_memory().expect("db");
        let source = crate::ports::SearchCandidate {
            candidate_id: "s1".into(),
            title: "Song official".into(),
            artist: "Artist".into(),
            duration_sec: Some(200),
            is_topic: false,
        };
        let plan = AlbumSourcePlan {
            source: source.clone(),
            alternatives: vec![crate::ports::SearchCandidate {
                candidate_id: "s2".into(),
                title: "Song Topic".into(),
                artist: "Artist".into(),
                duration_sec: Some(201),
                is_topic: true,
            }],
        };
        let card = create_album_source_plan(&db, "Choose source", &plan, Some(1000)).unwrap();
        assert_eq!(card.expires_at, 2800);
        assert_eq!(
            consume_album_source_plan(&db, &card.plan_id, Some(1200)).unwrap(),
            plan
        );
        assert!(consume_album_source_plan(&db, &card.plan_id, Some(1200)).is_err());
    }

    #[test]
    fn album_download_plan_persists_full_track_selection_until_confirmation() {
        let db = Database::open_in_memory().expect("db");
        let candidate = crate::ports::SearchCandidate {
            candidate_id: "yt-1".into(),
            title: "Track source".into(),
            artist: "Album Artist".into(),
            duration_sec: Some(210),
            is_topic: false,
        };
        let payload = AlbumPlanPayload {
            release_group_id: Some("rg-1".into()),
            release_id: Some("r-1".into()),
            album_title: "Album".into(),
            album_artist: "Album Artist".into(),
            year: Some(2024),
            audio_format: "mp3".into(),
            tracks: vec![AlbumTrackSourcePlan {
                position: 1,
                title: "Track".into(),
                artist: "Album Artist".into(),
                duration_sec: Some(210),
                selected: candidate,
                alternatives: vec![],
            }],
        };
        let card = create_album_plan(&db, &payload, Some(1000)).unwrap();
        assert_eq!(card.kind, "album_download");
        assert_eq!(
            consume_album_plan(&db, &card.plan_id, Some(1001)).unwrap(),
            payload
        );
        assert!(consume_album_plan(&db, &card.plan_id, Some(1001)).is_err());
    }
}
