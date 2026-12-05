"""SQLite persistence layer (WAL mode) for tracks, jobs, activity log, and plans."""
from __future__ import annotations

import json
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any


class Database:
    """Thread-safe SQLite repository for Udeck local state."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(str(db_path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        with self._lock:
            self._conn.execute("PRAGMA journal_mode=WAL;")
            self._conn.execute("PRAGMA foreign_keys=ON;")
            self._init_schema()

    def _init_schema(self) -> None:
        self._conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS tracks (
                id TEXT PRIMARY KEY,
                path TEXT NOT NULL UNIQUE,
                title TEXT NOT NULL,
                artist TEXT NOT NULL,
                album TEXT NOT NULL DEFAULT '',
                duration_sec INTEGER NOT NULL DEFAULT 0,
                bitrate_kbps INTEGER NOT NULL DEFAULT 0,
                codec TEXT NOT NULL DEFAULT '',
                file_size_bytes INTEGER NOT NULL DEFAULT 0,
                has_cover INTEGER NOT NULL DEFAULT 0,
                fingerprint TEXT,
                is_live INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'present',
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS download_jobs (
                job_id TEXT PRIMARY KEY,
                query TEXT NOT NULL,
                source_url TEXT NOT NULL,
                format TEXT NOT NULL,
                status TEXT NOT NULL,
                progress_pct REAL NOT NULL DEFAULT 0,
                output_path TEXT NOT NULL DEFAULT '',
                error_message TEXT,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS activity_log (
                id TEXT PRIMARY KEY,
                action TEXT NOT NULL,
                targets_json TEXT NOT NULL,
                before_state_json TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                expires_at INTEGER NOT NULL,
                undone INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS plan_confirmations (
                plan_id TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                expires_at INTEGER NOT NULL,
                consumed INTEGER NOT NULL DEFAULT 0
            );
            """
        )
        cols = {row["name"] for row in self._conn.execute("PRAGMA table_info(tracks)").fetchall()}
        if "status" not in cols:
            self._conn.execute("ALTER TABLE tracks ADD COLUMN status TEXT NOT NULL DEFAULT 'present'")
        self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    # --- Tracks ---
    def upsert_track(self, track: dict[str, Any]) -> str:
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO tracks (
                    id, path, title, artist, album, duration_sec, bitrate_kbps,
                    codec, file_size_bytes, has_cover, fingerprint, is_live, status, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(path) DO UPDATE SET
                    title=excluded.title,
                    artist=excluded.artist,
                    album=excluded.album,
                    duration_sec=excluded.duration_sec,
                    bitrate_kbps=excluded.bitrate_kbps,
                    codec=excluded.codec,
                    file_size_bytes=excluded.file_size_bytes,
                    has_cover=excluded.has_cover,
                    fingerprint=COALESCE(excluded.fingerprint, tracks.fingerprint),
                    is_live=excluded.is_live,
                    status='present'
                """,
                (
                    track["id"],
                    track["path"],
                    track["title"],
                    track["artist"],
                    track.get("album", ""),
                    int(track.get("duration_sec", 0)),
                    int(track.get("bitrate_kbps", 0)),
                    track.get("codec", ""),
                    int(track.get("file_size_bytes", 0)),
                    1 if track.get("has_cover") else 0,
                    track.get("fingerprint"),
                    1 if track.get("is_live") else 0,
                    track.get("status", "present"),
                    int(track.get("created_at") or time.time()),
                ),
            )
            row = self._conn.execute("SELECT id FROM tracks WHERE path = ?", (track["path"],)).fetchone()
            self._conn.commit()
            return str(row["id"]) if row else str(track["id"])

    def _row_to_track(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "path": row["path"],
            "title": row["title"],
            "artist": row["artist"],
            "album": row["album"],
            "duration_sec": row["duration_sec"],
            "bitrate_kbps": row["bitrate_kbps"],
            "codec": row["codec"],
            "file_size_bytes": row["file_size_bytes"],
            "has_cover": bool(row["has_cover"]),
            "fingerprint": row["fingerprint"],
            "is_live": bool(row["is_live"]),
            "status": row["status"] or "present",
            "created_at": row["created_at"],
        }

    def list_tracks(self, query: str = "", include_missing: bool = True) -> list[dict[str, Any]]:
        with self._lock:
            where_parts: list[str] = []
            params: list[Any] = []
            if not include_missing:
                where_parts.append("status != 'missing'")
            if query.strip():
                like = f"%{query.strip()}%"
                where_parts.append("(title LIKE ? OR artist LIKE ? OR album LIKE ?)")
                params.extend([like, like, like])
            where_sql = f"WHERE {' AND '.join(where_parts)}" if where_parts else ""
            rows = self._conn.execute(
                f"SELECT * FROM tracks {where_sql} ORDER BY created_at DESC",
                params,
            ).fetchall()
        return [self._row_to_track(r) for r in rows]

    def mark_track_status(self, track_id: str, status: str) -> None:
        with self._lock:
            self._conn.execute("UPDATE tracks SET status = ? WHERE id = ?", (status, track_id))
            self._conn.commit()

    def get_track(self, track_id: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute("SELECT * FROM tracks WHERE id = ?", (track_id,)).fetchone()
        return self._row_to_track(row) if row else None

    def get_track_by_path(self, path: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute("SELECT * FROM tracks WHERE path = ?", (path,)).fetchone()
        return self._row_to_track(row) if row else None

    def delete_track(self, track_id: str) -> None:
        with self._lock:
            self._conn.execute("DELETE FROM tracks WHERE id = ?", (track_id,))
            self._conn.commit()

    def update_track_metadata(self, track_id: str, **fields: Any) -> None:
        if not fields:
            return
        cols = ", ".join(f"{k} = ?" for k in fields)
        vals = list(fields.values()) + [track_id]
        with self._lock:
            self._conn.execute(f"UPDATE tracks SET {cols} WHERE id = ?", vals)
            self._conn.commit()

    # --- Download Jobs ---
    def save_job(self, job: dict[str, Any]) -> None:
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO download_jobs (
                    job_id, query, source_url, format, status, progress_pct, output_path, error_message, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(job_id) DO UPDATE SET
                    status=excluded.status,
                    progress_pct=excluded.progress_pct,
                    output_path=excluded.output_path,
                    error_message=excluded.error_message
                """,
                (
                    job["job_id"],
                    job["query"],
                    job["source_url"],
                    job.get("format", "m4a"),
                    job["status"],
                    float(job.get("progress_pct", 0.0)),
                    job.get("output_path", ""),
                    job.get("error_message"),
                    int(job.get("created_at") or time.time()),
                ),
            )
            self._conn.commit()

    def get_job(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute("SELECT * FROM download_jobs WHERE job_id = ?", (job_id,)).fetchone()
        return dict(row) if row else None

    def list_jobs(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute("SELECT * FROM download_jobs ORDER BY created_at DESC").fetchall()
        return [dict(r) for r in rows]

    def delete_job(self, job_id: str) -> bool:
        with self._lock:
            cur = self._conn.execute(
                "DELETE FROM download_jobs WHERE job_id = ? AND status IN ('done', 'error', 'failed', 'canceled')",
                (job_id,),
            )
            self._conn.commit()
            return cur.rowcount > 0

    def clear_finished_jobs(self) -> int:
        with self._lock:
            cur = self._conn.execute(
                "DELETE FROM download_jobs WHERE status IN ('done', 'error', 'failed', 'canceled')"
            )
            self._conn.commit()
            return cur.rowcount

    # --- Activity Log ---
    def insert_activity(self, entry: dict[str, Any]) -> None:
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO activity_log (id, action, targets_json, before_state_json, created_at, expires_at, undone)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    entry["id"],
                    entry["action"],
                    json.dumps(entry["targets"], ensure_ascii=False),
                    json.dumps(entry["before_state"], ensure_ascii=False),
                    int(entry["created_at"]),
                    int(entry["expires_at"]),
                    1 if entry.get("undone") else 0,
                ),
            )
            self._conn.commit()

    def _row_to_activity(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "action": row["action"],
            "targets": json.loads(row["targets_json"]),
            "before_state": json.loads(row["before_state_json"]),
            "created_at": row["created_at"],
            "expires_at": row["expires_at"],
            "undone": bool(row["undone"]),
        }

    def list_activity(self, limit: int = 100) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM activity_log ORDER BY created_at DESC LIMIT ?", (limit,)
            ).fetchall()
        return [self._row_to_activity(r) for r in rows]

    def get_activity(self, activity_id: str | None = None) -> dict[str, Any] | None:
        with self._lock:
            if activity_id:
                row = self._conn.execute("SELECT * FROM activity_log WHERE id = ?", (activity_id,)).fetchone()
            else:
                row = self._conn.execute(
                    "SELECT * FROM activity_log WHERE undone = 0 ORDER BY created_at DESC LIMIT 1"
                ).fetchone()
        return self._row_to_activity(row) if row else None

    def mark_activity_undone(self, activity_id: str) -> None:
        with self._lock:
            self._conn.execute("UPDATE activity_log SET undone = 1 WHERE id = ?", (activity_id,))
            self._conn.commit()

    def list_expired_trash_entries(self, now: int) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM activity_log WHERE expires_at <= ? AND undone = 0",
                (now,),
            ).fetchall()
        return [self._row_to_activity(r) for r in rows]

    def delete_activity(self, activity_id: str) -> None:
        with self._lock:
            self._conn.execute("DELETE FROM activity_log WHERE id = ?", (activity_id,))
            self._conn.commit()

    # --- Plans ---
    def insert_plan(self, plan_id: str, kind: str, payload_json: str, created_at: int, expires_at: int) -> None:
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO plan_confirmations (plan_id, kind, payload_json, created_at, expires_at, consumed)
                VALUES (?, ?, ?, ?, ?, 0)
                """,
                (plan_id, kind, payload_json, created_at, expires_at),
            )
            self._conn.commit()

    def consume_plan(self, plan_id: str, expected_kind: str, now: int) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute(
                """
                SELECT * FROM plan_confirmations
                WHERE plan_id = ? AND kind = ? AND consumed = 0 AND expires_at >= ?
                """,
                (plan_id, expected_kind, now),
            ).fetchone()
            if row is None:
                return None
            self._conn.execute("UPDATE plan_confirmations SET consumed = 1 WHERE plan_id = ?", (plan_id,))
            self._conn.commit()
            return dict(row)
