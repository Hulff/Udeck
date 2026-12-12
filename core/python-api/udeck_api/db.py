"""SQLite persistence layer (WAL mode) for tracks, jobs, activity log, and plans."""
from __future__ import annotations

import json
import sqlite3
import threading
import time
import unicodedata
import uuid
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

_UNSET = object()


def _fold_text(value: str) -> str:
    """Fold case and strip combining accents for metadata matching."""
    nfkd = unicodedata.normalize("NFKD", value)
    stripped = "".join(c for c in nfkd if not unicodedata.combining(c))
    return " ".join(stripped.casefold().split())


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

            CREATE TABLE IF NOT EXISTS album_cache (
                cache_key TEXT PRIMARY KEY,
                payload_json TEXT NOT NULL,
                fetched_at INTEGER NOT NULL,
                expires_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS intent_diagnostics (
                id TEXT PRIMARY KEY,
                raw_text TEXT NOT NULL,
                mode TEXT,
                parsed_intent TEXT NOT NULL,
                source TEXT NOT NULL,
                corrected_slots_json TEXT,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS app_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS chat_threads (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                messages_json TEXT NOT NULL,
                archived INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS chat_events (
                id TEXT PRIMARY KEY,
                chat_id TEXT NOT NULL,
                ts TEXT NOT NULL,
                type TEXT NOT NULL,
                actor TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                ref_message_id TEXT,
                ref_job_id TEXT,
                created_at INTEGER NOT NULL
            );
            """
        )
        track_cols = {row["name"] for row in self._conn.execute("PRAGMA table_info(tracks)").fetchall()}
        for col_name, col_def in (
            ("status", "TEXT NOT NULL DEFAULT 'present'"),
            ("album_artist", "TEXT NOT NULL DEFAULT ''"),
            ("track_number", "INTEGER"),
            ("disc_number", "INTEGER"),
            ("year", "INTEGER"),
            ("genre", "TEXT NOT NULL DEFAULT ''"),
            ("labels_json", "TEXT NOT NULL DEFAULT '[]'"),
        ):
            if col_name not in track_cols:
                self._conn.execute(f"ALTER TABLE tracks ADD COLUMN {col_name} {col_def}")

        job_cols = {row["name"] for row in self._conn.execute("PRAGMA table_info(download_jobs)").fetchall()}
        for col_name, col_def in (
            ("album_batch_id", "TEXT"),
            ("album_title", "TEXT"),
            ("album_artist", "TEXT"),
            ("track_number", "INTEGER"),
            ("disc_number", "INTEGER"),
            ("year", "INTEGER"),
            ("needs_review_candidates_json", "TEXT"),
            ("review_reason", "TEXT"),
            ("review_message", "TEXT"),
            ("existing_track_id", "TEXT"),
            ("track_id", "TEXT"),
            ("replace_track_id", "TEXT"),
            ("chat_id", "TEXT"),
            ("attempt", "INTEGER NOT NULL DEFAULT 1"),
            ("musicbrainz_release_group_id", "TEXT"),
            ("musicbrainz_release_id", "TEXT"),
            ("musicbrainz_recording_id", "TEXT"),
            ("musicbrainz_duration_ms", "INTEGER"),
            ("musicbrainz_duration_sec", "INTEGER"),
            ("musicbrainz_duration_match", "INTEGER"),
        ):
            if col_name not in job_cols:
                self._conn.execute(f"ALTER TABLE download_jobs ADD COLUMN {col_name} {col_def}")
        self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    # --- Tracks ---
    def upsert_track(self, track: dict[str, Any]) -> str:
        raw_labels = track.get("labels")
        if raw_labels is None and "labels_json" in track:
            labels_json = str(track["labels_json"] or "[]")
        else:
            clean_labels = [
                str(lbl).strip()
                for lbl in (raw_labels or [])
                if isinstance(lbl, str) and lbl.strip()
            ]
            labels_json = json.dumps(clean_labels, ensure_ascii=False)
        album_artist = (
            track.get("album_artist")
            if "album_artist" in track
            else track.get("albumArtist", "")
        )
        track_number = (
            track.get("track_number")
            if "track_number" in track
            else track.get("trackNumber")
        )
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO tracks (
                    id, path, title, artist, album, album_artist, track_number, disc_number, year,
                    genre, labels_json, duration_sec, bitrate_kbps, codec, file_size_bytes,
                    has_cover, fingerprint, is_live, status, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(path) DO UPDATE SET
                    title=excluded.title,
                    artist=excluded.artist,
                    album=excluded.album,
                    album_artist=COALESCE(NULLIF(excluded.album_artist, ''), tracks.album_artist),
                    track_number=COALESCE(excluded.track_number, tracks.track_number),
                    disc_number=COALESCE(excluded.disc_number, tracks.disc_number),
                    year=COALESCE(excluded.year, tracks.year),
                    genre=COALESCE(NULLIF(excluded.genre, ''), tracks.genre),
                    labels_json=CASE WHEN excluded.labels_json != '[]' THEN excluded.labels_json ELSE tracks.labels_json END,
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
                    album_artist or "",
                    track_number,
                    track.get("disc_number"),
                    track.get("year"),
                    track.get("genre", "") or "",
                    labels_json,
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
        album_artist = str(row["album_artist"] or "")
        track_number = row["track_number"]
        genre = str(row["genre"] or "")
        try:
            raw_labels = json.loads(row["labels_json"] or "[]")
            labels = (
                [str(lbl) for lbl in raw_labels if isinstance(lbl, str) and lbl.strip()]
                if isinstance(raw_labels, list)
                else []
            )
        except (TypeError, ValueError):
            labels = []
        title = row["title"]
        artist = row["artist"]
        album = row["album"]
        year = row["year"]
        tags_complete = bool(
            str(title or "").strip()
            and str(artist or "").strip()
            and str(album or "").strip()
            and year is not None
        )
        return {
            "id": row["id"],
            "path": row["path"],
            "title": title,
            "artist": artist,
            "album": album,
            "album_artist": album_artist,
            "albumArtist": album_artist,
            "track_number": track_number,
            "trackNumber": track_number,
            "disc_number": row["disc_number"],
            "year": year,
            "genre": genre,
            "labels": labels,
            "tagsComplete": tags_complete,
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

    def update_track_metadata(
        self,
        track_id: str,
        *,
        title: Any = _UNSET,
        artist: Any = _UNSET,
        album: Any = _UNSET,
        album_artist: Any = _UNSET,
        track_number: Any = _UNSET,
        disc_number: Any = _UNSET,
        year: Any = _UNSET,
        genre: Any = _UNSET,
        labels: Any = _UNSET,
        **fields: Any,
    ) -> None:
        updates: dict[str, Any] = {}
        if title is not _UNSET:
            updates["title"] = "" if title is None else str(title)
        if artist is not _UNSET:
            updates["artist"] = "" if artist is None else str(artist)
        if album is not _UNSET:
            updates["album"] = "" if album is None else str(album)
        if album_artist is not _UNSET:
            updates["album_artist"] = "" if album_artist is None else str(album_artist)
        if track_number is not _UNSET:
            updates["track_number"] = track_number
        if disc_number is not _UNSET:
            updates["disc_number"] = disc_number
        if year is not _UNSET:
            updates["year"] = year
        if genre is not _UNSET:
            updates["genre"] = "" if genre is None else str(genre)
        if labels is not _UNSET:
            clean_labels = [
                str(lbl).strip()
                for lbl in (labels or [])
                if isinstance(lbl, str) and lbl.strip()
            ]
            updates["labels_json"] = json.dumps(clean_labels, ensure_ascii=False)

        for key, value in fields.items():
            if value is _UNSET:
                continue
            if key == "albumArtist":
                updates["album_artist"] = "" if value is None else str(value)
            elif key == "trackNumber":
                updates["track_number"] = value
            else:
                updates[key] = value

        if not updates:
            return
        cols = ", ".join(f"{k} = ?" for k in updates)
        vals = list(updates.values()) + [track_id]
        with self._lock:
            self._conn.execute(f"UPDATE tracks SET {cols} WHERE id = ?", vals)
            self._conn.commit()

    def list_labels(self) -> list[str]:
        """Return sorted unique labels across present tracks."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT labels_json FROM tracks WHERE status != 'missing'"
            ).fetchall()
        seen: dict[str, str] = {}
        for row in rows:
            try:
                parsed = json.loads(row["labels_json"] or "[]")
            except (TypeError, ValueError):
                continue
            if not isinstance(parsed, list):
                continue
            for raw in parsed:
                if not isinstance(raw, str):
                    continue
                clean = " ".join(raw.split())
                if not clean:
                    continue
                key = clean.casefold()
                if key not in seen:
                    seen[key] = clean
        return sorted(seen.values(), key=lambda s: (s.casefold(), s))

    def suggest_metadata(self, field: str, query: str = "", limit: int = 12) -> list[str]:
        """Suggest distinct metadata values ranked by prefix/substring match, frequency, and name."""
        norm_field = (field or "").strip().lower()
        if norm_field not in {"artist", "album", "genre", "label", "year"}:
            raise ValueError(f"Unsupported suggest field: {field}")
        if limit <= 0:
            return []

        with self._lock:
            rows = self._conn.execute(
                "SELECT artist, album, genre, labels_json, year FROM tracks WHERE status != 'missing'"
            ).fetchall()

        counts: Counter[str] = Counter()
        for row in rows:
            if norm_field == "label":
                try:
                    parsed = json.loads(row["labels_json"] or "[]")
                except (TypeError, ValueError):
                    parsed = []
                if isinstance(parsed, list):
                    for raw in parsed:
                        if isinstance(raw, str):
                            val = " ".join(raw.split())
                            if val:
                                counts[val] += 1
            elif norm_field == "year":
                if row["year"] is not None:
                    counts[str(row["year"])] += 1
            else:
                raw = row[norm_field]
                if isinstance(raw, str):
                    val = " ".join(raw.split())
                    if val:
                        counts[val] += 1

        norm_q = _fold_text(query)
        if not norm_q:
            ranked = sorted(counts.items(), key=lambda item: (-item[1], item[0].casefold(), item[0]))
            return [val for val, _ in ranked[:limit]]

        matched: list[tuple[int, int, str, str]] = []
        for val, count in counts.items():
            folded = _fold_text(val)
            if norm_q not in folded:
                continue
            rank = 0 if folded.startswith(norm_q) else 1
            matched.append((rank, -count, val.casefold(), val))
        matched.sort()
        return [item[3] for item in matched[:limit]]

    # --- Download Jobs ---
    def save_job(self, job: dict[str, Any]) -> None:
        candidates = job.get("needs_review_candidates")
        candidates_json = json.dumps(candidates, ensure_ascii=False) if candidates is not None else None
        review_reason = job.get("review_reason") if "review_reason" in job else job.get("reviewReason")
        review_message = job.get("review_message") if "review_message" in job else job.get("reviewMessage")
        existing_track_id = job.get("existing_track_id") if "existing_track_id" in job else job.get("existingTrackId")
        track_id = job.get("track_id") if "track_id" in job else job.get("trackId")
        replace_track_id = job.get("replace_track_id") if "replace_track_id" in job else job.get("replaceTrackId")
        chat_id = job.get("chat_id") if "chat_id" in job else job.get("chatId")
        attempt = int(job.get("attempt") or 1)
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO download_jobs (
                    job_id, query, source_url, format, status, progress_pct, output_path, error_message,
                    album_batch_id, album_title, album_artist, track_number, disc_number, year,
                    needs_review_candidates_json, review_reason, review_message, existing_track_id,
                    track_id, replace_track_id, chat_id, attempt, created_at,
                    musicbrainz_release_group_id, musicbrainz_release_id, musicbrainz_recording_id,
                    musicbrainz_duration_ms, musicbrainz_duration_sec, musicbrainz_duration_match
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(job_id) DO UPDATE SET
                    query=excluded.query,
                    source_url=excluded.source_url,
                    status=excluded.status,
                    progress_pct=excluded.progress_pct,
                    output_path=excluded.output_path,
                    error_message=excluded.error_message,
                    needs_review_candidates_json=excluded.needs_review_candidates_json,
                    review_reason=excluded.review_reason,
                    review_message=excluded.review_message,
                    existing_track_id=excluded.existing_track_id,
                    track_id=excluded.track_id,
                    replace_track_id=COALESCE(excluded.replace_track_id, download_jobs.replace_track_id),
                    chat_id=COALESCE(excluded.chat_id, download_jobs.chat_id),
                    attempt=excluded.attempt,
                    musicbrainz_release_group_id=COALESCE(excluded.musicbrainz_release_group_id, download_jobs.musicbrainz_release_group_id),
                    musicbrainz_release_id=COALESCE(excluded.musicbrainz_release_id, download_jobs.musicbrainz_release_id),
                    musicbrainz_recording_id=COALESCE(excluded.musicbrainz_recording_id, download_jobs.musicbrainz_recording_id),
                    musicbrainz_duration_ms=COALESCE(excluded.musicbrainz_duration_ms, download_jobs.musicbrainz_duration_ms),
                    musicbrainz_duration_sec=COALESCE(excluded.musicbrainz_duration_sec, download_jobs.musicbrainz_duration_sec),
                    musicbrainz_duration_match=COALESCE(excluded.musicbrainz_duration_match, download_jobs.musicbrainz_duration_match)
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
                    job.get("album_batch_id"),
                    job.get("album_title"),
                    job.get("album_artist"),
                    job.get("track_number"),
                    job.get("disc_number"),
                    job.get("year"),
                    candidates_json,
                    review_reason,
                    review_message,
                    existing_track_id,
                    track_id,
                    replace_track_id,
                    chat_id,
                    attempt,
                    int(job.get("created_at") or time.time()),
                    job.get("musicbrainz_release_group_id"),
                    job.get("musicbrainz_release_id"),
                    job.get("musicbrainz_recording_id"),
                    job.get("musicbrainz_duration_ms"),
                    job.get("musicbrainz_duration_sec"),
                    None
                    if job.get("musicbrainz_duration_match") is None
                    else int(bool(job.get("musicbrainz_duration_match"))),
                ),
            )
            self._conn.commit()

    def _row_to_job(self, row: sqlite3.Row) -> dict[str, Any]:
        d = dict(row)
        raw_cands = d.pop("needs_review_candidates_json", None)
        d["needs_review_candidates"] = json.loads(raw_cands) if raw_cands else None
        if d.get("musicbrainz_duration_match") is not None:
            d["musicbrainz_duration_match"] = bool(d["musicbrainz_duration_match"])
        if d.get("attempt") is None:
            d["attempt"] = 1
        return d

    def get_job(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute("SELECT * FROM download_jobs WHERE job_id = ?", (job_id,)).fetchone()
        return self._row_to_job(row) if row else None

    def list_jobs(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute("SELECT * FROM download_jobs ORDER BY created_at DESC").fetchall()
        return [self._row_to_job(r) for r in rows]

    def list_batch_jobs(self, batch_id: str) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM download_jobs WHERE album_batch_id = ? ORDER BY disc_number ASC, track_number ASC, created_at ASC",
                (batch_id,),
            ).fetchall()
        return [self._row_to_job(r) for r in rows]

    def delete_job(self, job_id: str) -> bool:
        with self._lock:
            cur = self._conn.execute(
                "DELETE FROM download_jobs WHERE job_id = ? AND status IN ('done', 'error', 'failed', 'canceled', 'needs_review', 'skipped')",
                (job_id,),
            )
            self._conn.commit()
            return cur.rowcount > 0

    def clear_finished_jobs(self) -> int:
        with self._lock:
            cur = self._conn.execute(
                "DELETE FROM download_jobs WHERE status IN ('done', 'error', 'failed', 'canceled', 'needs_review', 'skipped')"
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
                "SELECT * FROM activity_log ORDER BY created_at DESC, rowid DESC LIMIT ?", (limit,)
            ).fetchall()
        return [self._row_to_activity(r) for r in rows]

    def get_activity(self, activity_id: str | None = None) -> dict[str, Any] | None:
        with self._lock:
            if activity_id:
                row = self._conn.execute("SELECT * FROM activity_log WHERE id = ?", (activity_id,)).fetchone()
            else:
                row = self._conn.execute(
                    "SELECT * FROM activity_log WHERE undone = 0 ORDER BY created_at DESC, rowid DESC LIMIT 1"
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

    def clear_activity(self) -> int:
        with self._lock:
            cur = self._conn.execute("DELETE FROM activity_log")
            self._conn.commit()
            return int(cur.rowcount or 0)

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

    # --- Album Cache ---
    def get_album_cache(self, cache_key: str, now: int | None = None) -> dict[str, Any] | None:
        ts = int(now if now is not None else time.time())
        with self._lock:
            row = self._conn.execute(
                "SELECT payload_json, expires_at FROM album_cache WHERE cache_key = ?",
                (cache_key,),
            ).fetchone()
            if row is None or int(row["expires_at"]) <= ts:
                return None
            return json.loads(row["payload_json"])

    def set_album_cache(
        self,
        cache_key: str,
        payload: dict[str, Any],
        ttl_sec: int,
        now: int | None = None,
    ) -> None:
        ts = int(now if now is not None else time.time())
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO album_cache (cache_key, payload_json, fetched_at, expires_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(cache_key) DO UPDATE SET
                    payload_json=excluded.payload_json,
                    fetched_at=excluded.fetched_at,
                    expires_at=excluded.expires_at
                """,
                (cache_key, json.dumps(payload, ensure_ascii=False), ts, ts + ttl_sec),
            )
            self._conn.commit()

    def delete_album_cache(self, cache_key: str) -> None:
        with self._lock:
            self._conn.execute("DELETE FROM album_cache WHERE cache_key = ?", (cache_key,))
            self._conn.commit()

    # --- Intent Diagnostics ---
    def insert_intent_diagnostic(
        self,
        raw_text: str,
        mode: str | None,
        parsed_intent: str,
        source: str,
        corrected_slots: dict[str, Any] | None = None,
        now: int | None = None,
    ) -> str:
        diag_id = uuid.uuid4().hex[:12]
        ts = int(now if now is not None else time.time())
        corr_json = json.dumps(corrected_slots, ensure_ascii=False) if corrected_slots is not None else None
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO intent_diagnostics (
                    id, raw_text, mode, parsed_intent, source, corrected_slots_json, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (diag_id, raw_text, mode, parsed_intent, source, corr_json, ts),
            )
            self._conn.commit()
        return diag_id

    def update_intent_diagnostic_correction(self, diag_id: str, corrected_slots: dict[str, Any]) -> bool:
        corr_json = json.dumps(corrected_slots, ensure_ascii=False)
        with self._lock:
            cur = self._conn.execute(
                "UPDATE intent_diagnostics SET corrected_slots_json = ? WHERE id = ?",
                (corr_json, diag_id),
            )
            self._conn.commit()
            return cur.rowcount > 0

    def list_intent_diagnostics(self, limit: int = 500) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM intent_diagnostics ORDER BY created_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
        results: list[dict[str, Any]] = []
        for r in rows:
            d = dict(r)
            raw_corr = d.pop("corrected_slots_json", None)
            d["corrected_slots"] = json.loads(raw_corr) if raw_corr else None
            results.append(d)
        return results

    def get_setting(self, key: str, default: str | None = None) -> str | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT value FROM app_settings WHERE key = ?",
                (key,),
            ).fetchone()
        return str(row["value"]) if row else default

    def set_setting(self, key: str, value: str, now: int | None = None) -> None:
        ts = int(now if now is not None else time.time())
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO app_settings (key, value, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET
                    value = excluded.value,
                    updated_at = excluded.updated_at
                """,
                (key, value, ts),
            )
            self._conn.commit()

    @staticmethod
    def _sanitize_chat_messages(
        messages: list[dict[str, Any]],
        max_messages: int = 200,
        retention_days: int = 30,
        now: int | None = None,
    ) -> list[dict[str, Any]]:
        ts_now = int(now if now is not None else time.time())
        cutoff = ts_now - max(1, retention_days) * 86_400
        allowed_keys = {
            "id",
            "role",
            "text",
            "mode",
            "timestamp",
            "requestId",
            "userMessageId",
            "normalizedQuery",
            "command",
            "status",
            "collapsed",
            "summary",
            "outcome",
            "emptyQueryPrompt",
            "unsupportedModeMessage",
            "planKind",
            "planTitle",
            "canReopen",
        }
        kept: list[dict[str, Any]] = []
        for msg in messages:
            if not isinstance(msg, dict):
                continue
            raw_ts = msg.get("timestamp")
            if isinstance(raw_ts, (int, float)):
                ts_sec = float(raw_ts) / 1000.0 if raw_ts > 1e12 else float(raw_ts)
                if ts_sec < cutoff:
                    continue
            elif isinstance(raw_ts, str) and raw_ts:
                try:
                    parsed = datetime.fromisoformat(raw_ts.replace("Z", "+00:00"))
                    if parsed.tzinfo is None:
                        parsed = parsed.replace(tzinfo=timezone.utc)
                    if parsed.timestamp() < cutoff:
                        continue
                except ValueError:
                    pass
            clean_msg = {k: msg[k] for k in allowed_keys if k in msg}
            summary = msg.get("actionSummary")
            if isinstance(summary, dict):
                chip_keys = {"artist", "track", "tracks", "album", "kind", "count", "exclude"}
                step_keys = {"intent", "catalog", "library", "plan"}
                chips: list[dict[str, str]] = []
                steps: list[dict[str, str]] = []
                raw_chips = summary.get("chips")
                if isinstance(raw_chips, list):
                    for chip in raw_chips[:10]:
                        if not isinstance(chip, dict) or chip.get("key") not in chip_keys:
                            continue
                        label, value = chip.get("label"), chip.get("value")
                        if isinstance(label, str) and isinstance(value, str):
                            chips.append({"key": chip["key"], "label": label[:80], "value": value[:500]})
                raw_steps = summary.get("steps")
                if isinstance(raw_steps, list):
                    for step in raw_steps[:4]:
                        if not isinstance(step, dict) or step.get("key") not in step_keys:
                            continue
                        label, detail = step.get("label"), step.get("detail")
                        if isinstance(label, str):
                            clean_step = {"key": step["key"], "label": label[:120]}
                            if isinstance(detail, str):
                                clean_step["detail"] = detail[:160]
                            step_duration = step.get("durationMs")
                            if isinstance(step_duration, int) and not isinstance(step_duration, bool) and step_duration >= 0:
                                clean_step["durationMs"] = step_duration
                            steps.append(clean_step)
                clean_summary: dict[str, Any] = {"chips": chips, "steps": steps}
                explanation_event = summary.get("explanationEvent")
                if isinstance(explanation_event, dict) and explanation_event.get("type") == "intent_explained":
                    payload = explanation_event.get("payload")
                    if isinstance(payload, dict) and payload.get("source") in {"rules", "local_model"}:
                        raw_sentences = payload.get("sentences")
                        if isinstance(raw_sentences, list):
                            sentences = [item[:500] for item in raw_sentences[:20] if isinstance(item, str) and item.strip()]
                            if sentences:
                                clean_summary["explanationEvent"] = {
                                    "type": "intent_explained",
                                    "payload": {"source": payload["source"], "sentences": sentences},
                                }
                duration_ms = summary.get("durationMs")
                if isinstance(duration_ms, int) and not isinstance(duration_ms, bool) and duration_ms >= 0:
                    clean_summary["durationMs"] = duration_ms
                clean_msg["actionSummary"] = clean_summary
            kept.append(clean_msg)
        if max_messages > 0 and len(kept) > max_messages:
            kept = kept[-max_messages:]
        return kept

    @staticmethod
    def _row_to_thread(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": str(row["id"]),
            "title": str(row["title"]),
            "messages": json.loads(row["messages_json"] or "[]"),
            "archived": bool(row["archived"]),
            "created_at": int(row["created_at"]),
            "updated_at": int(row["updated_at"]),
        }

    def get_active_thread(self) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM chat_threads WHERE archived = 0 ORDER BY updated_at DESC LIMIT 1"
            ).fetchone()
            return self._row_to_thread(row) if row else None

    def list_archived_threads(self, limit: int = 50) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM chat_threads WHERE archived = 1 ORDER BY updated_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
            return [self._row_to_thread(row) for row in rows]

    def save_active_thread(
        self,
        thread_id: str,
        title: str,
        messages: list[dict[str, Any]],
        max_messages: int = 200,
        retention_days: int = 30,
        now: int | None = None,
    ) -> dict[str, Any]:
        ts = int(now if now is not None else time.time())
        clean_messages = self._sanitize_chat_messages(
            messages,
            max_messages=max_messages,
            retention_days=retention_days,
            now=ts,
        )
        encoded = json.dumps(clean_messages, ensure_ascii=False)
        clean_title = (title or "Conversa").strip()[:120] or "Conversa"
        with self._lock:
            self._conn.execute("DELETE FROM chat_threads WHERE archived = 0 AND id != ?", (thread_id,))
            existing = self._conn.execute("SELECT created_at FROM chat_threads WHERE id = ?", (thread_id,)).fetchone()
            created_at = int(existing["created_at"]) if existing else ts
            self._conn.execute(
                """
                INSERT INTO chat_threads (id, title, messages_json, archived, created_at, updated_at)
                VALUES (?, ?, ?, 0, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    title = excluded.title,
                    messages_json = excluded.messages_json,
                    archived = 0,
                    updated_at = excluded.updated_at
                """,
                (thread_id, clean_title, encoded, created_at, ts),
            )
            self._conn.commit()
            row = self._conn.execute("SELECT * FROM chat_threads WHERE id = ?", (thread_id,)).fetchone()
            return self._row_to_thread(row)

    def archive_active_thread(self, now: int | None = None) -> dict[str, Any] | None:
        ts = int(now if now is not None else time.time())
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM chat_threads WHERE archived = 0 ORDER BY updated_at DESC LIMIT 1"
            ).fetchone()
            if row is None:
                return None
            msgs = json.loads(row["messages_json"] or "[]")
            if not msgs:
                self._conn.execute("DELETE FROM chat_threads WHERE id = ?", (row["id"],))
                self._conn.commit()
                return None
            self._conn.execute(
                "UPDATE chat_threads SET archived = 1, updated_at = ? WHERE id = ?",
                (ts, row["id"]),
            )
            self._conn.commit()
            updated = self._conn.execute("SELECT * FROM chat_threads WHERE id = ?", (row["id"],)).fetchone()
            return self._row_to_thread(updated) if updated else None

    def clear_active_thread(self) -> None:
        with self._lock:
            self._conn.execute("DELETE FROM chat_threads WHERE archived = 0")
            self._conn.commit()

    # --- Chat Events ---
    def insert_chat_event(
        self,
        chat_id: str,
        event_type: str,
        payload: dict[str, Any],
        *,
        actor: str = "engine",
        ref_message_id: str | None = None,
        ref_job_id: str | None = None,
        now: int | None = None,
    ) -> dict[str, Any]:
        ts_int = int(now if now is not None else time.time())
        ts_iso = datetime.fromtimestamp(ts_int, tz=timezone.utc).isoformat().replace("+00:00", "Z")
        event_id = f"ev_{uuid.uuid4().hex[:12]}"
        payload_json = json.dumps(payload, ensure_ascii=False)
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO chat_events (
                    id, chat_id, ts, type, actor, payload_json, ref_message_id, ref_job_id, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (event_id, chat_id, ts_iso, event_type, actor, payload_json, ref_message_id, ref_job_id, ts_int),
            )
            self._conn.commit()
        return {
            "id": event_id,
            "chatId": chat_id,
            "ts": ts_iso,
            "type": event_type,
            "actor": actor,
            "payload": payload,
            **({"refMessageId": ref_message_id} if ref_message_id else {}),
            **({"refJobId": ref_job_id} if ref_job_id else {}),
        }

    def list_chat_events(self, chat_id: str, limit: int = 200) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM chat_events WHERE chat_id = ? ORDER BY created_at ASC, rowid ASC LIMIT ?",
                (chat_id, limit),
            ).fetchall()
        events: list[dict[str, Any]] = []
        for row in rows:
            ev: dict[str, Any] = {
                "id": str(row["id"]),
                "chatId": str(row["chat_id"]),
                "ts": str(row["ts"]),
                "type": str(row["type"]),
                "actor": str(row["actor"]),
                "payload": json.loads(row["payload_json"] or "{}"),
            }
            if row["ref_message_id"]:
                ev["refMessageId"] = str(row["ref_message_id"])
            if row["ref_job_id"]:
                ev["refJobId"] = str(row["ref_job_id"])
            events.append(ev)
        return events
