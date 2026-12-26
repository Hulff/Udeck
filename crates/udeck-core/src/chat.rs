use std::sync::OnceLock;

use chrono::Utc;
use regex::Regex;

use crate::db::{
    ChatEventRecord, ChatStateSnapshot, ChatThreadRecord, Database,
};
use crate::error::CoreResult;

fn yt_url_strip_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)https?://(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)/[^\s]+")
            .expect("valid yt url strip regex")
    })
}

pub fn sanitize_chat_text(text: &str) -> String {
    yt_url_strip_re()
        .replace_all(text, "[link]")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn derive_chat_title(first_message: &str) -> String {
    let clean = sanitize_chat_text(first_message);
    if clean.is_empty() {
        return "Nova conversa".to_string();
    }
    let chars: Vec<char> = clean.chars().collect();
    if chars.len() <= 48 {
        clean
    } else {
        let mut s: String = chars.into_iter().take(45).collect();
        s.push_str("...");
        s
    }
}

pub fn save_thread_and_event(
    db: &Database,
    thread_id: &str,
    first_message: &str,
    messages_json: &str,
    event: &ChatEventRecord,
) -> CoreResult<ChatThreadRecord> {
    let now = Utc::now().timestamp();
    let title = derive_chat_title(first_message);
    let rec = db.save_active_thread(thread_id, &title, messages_json, now)?;
    db.insert_chat_event(event)?;
    Ok(rec)
}

pub fn get_chat_state(db: &Database) -> CoreResult<ChatStateSnapshot> {
    db.load_chat_state()
}

pub fn save_chat_state(db: &Database, snapshot: &ChatStateSnapshot) -> CoreResult<usize> {
    db.save_chat_state(snapshot)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn derives_chat_title_and_persists_thread_and_events() {
        assert_eq!(derive_chat_title("  "), "Nova conversa");
        assert_eq!(
            sanitize_chat_text("ouve https://www.youtube.com/watch?v=Mtd24QIBJ5Y aqui"),
            "ouve [link] aqui"
        );

        let db = Database::open_in_memory().expect("db");
        let ev = ChatEventRecord {
            id: "ev1".into(),
            chat_id: "c1".into(),
            ts: "2026-12-16T22:00:00Z".into(),
            event_type: "user_message".into(),
            actor: "user".into(),
            payload_json: r#"{"text":"polyphia abc"}"#.into(),
            ref_message_id: None,
            ref_job_id: None,
            created_at: 1000,
        };
        let thread = save_thread_and_event(&db, "c1", "polyphia abc", "[]", &ev).expect("save");
        assert_eq!(thread.title, "polyphia abc");
        assert_eq!(db.list_chat_events("c1", 10).unwrap().len(), 1);
        assert!(db.archive_active_thread(1100).unwrap().is_some());
        assert_eq!(db.list_archived_threads(10).unwrap().len(), 1);
    }
}
