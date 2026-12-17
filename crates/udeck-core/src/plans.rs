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

        let payload = consume_confirmed_plan(&db, &card.plan_id, "trash", Some(1200))
            .expect("consume plan");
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
}
