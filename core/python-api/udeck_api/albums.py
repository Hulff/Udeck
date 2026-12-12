"""MusicBrainz WS v2 metadata resolver with 1 req/s rate limiting, backoff, and SQLite caching."""
from __future__ import annotations

import logging
import re
import threading
import time
from typing import Any, Callable, Literal
from urllib.parse import parse_qs, urlparse

import httpx
from rapidfuzz import fuzz

from .db import Database
from .intent import parse_album_and_artist
from .rules import normalize_name_for_comparison, normalize_text

logger = logging.getLogger("udeck_api.albums")

MUSICBRAINZ_BASE_URL = "https://musicbrainz.org/ws/2"
DEFAULT_TIMEOUT_SEC = 10.0
MAX_RETRIES = 3
MIN_REQUEST_INTERVAL_SEC = 1.0

_LUCENE_SPECIAL_RE = re.compile(r'([+\-&|!(){}\[\]^"~*?:\\/])')
_LUCENE_OPERATOR_RE = re.compile(r"\b(AND|OR|NOT)\b")
_YEAR_RE = re.compile(r"^(\d{4})")
_HIDDEN_SECONDARY_TYPES = {"Live", "Compilation", "Remix", "DJ-mix", "Mixtape/Street"}
_OTHER_TYPE_QUERY_MARKERS = (
    "live",
    "ao vivo",
    "remix",
    "compilation",
    "coletanea",
    "greatest hits",
    "best of",
    "mixtape",
    "dj mix",
)
_TRAILING_ARTIST_STOPWORDS = {
    "the",
    "of",
    "and",
    "in",
    "on",
    "at",
    "to",
    "a",
    "an",
    "for",
    "de",
    "da",
    "do",
    "dos",
    "das",
    "pt",
    "vol",
    "part",
    "ii",
    "iii",
    "iv",
}
_PRIMARY_TYPE_RANK = {"Album": 3, "EP": 2, "Single": 1}
_NON_STANDARD_MARKERS = (
    "deluxe",
    "expanded",
    "special",
    "bonus",
    "remaster",
    "anniversary",
    "limited",
    "japanese",
    "collector",
)
_BONUS_MARKERS = ("bonus", "hidden track")
_EXTRA_MARKERS = (
    "extra",
    "commentary",
    "interview",
    "demo",
    "instrumental",
    "outtake",
    "rehearsal",
)
_SKIP_SECONDARY_TYPES = {"Compilation", "Remix", "DJ-mix", "Mixtape/Street"}
_WEAK_PENALTY_MARKERS = ("live", "ao vivo", "cover", "visualizer", "karaoke", "remix", "sped up", "slowed")


def _date_precision(date_str: str | None) -> str:
    val = (date_str or "").strip()
    if re.match(r"^\d{4}-\d{2}-\d{2}$", val):
        return "day"
    if re.match(r"^\d{4}-\d{2}$", val):
        return "month"
    if re.match(r"^\d{4}$", val):
        return "year"
    return "unknown"


def _is_future_date(date_str: str | None, today_str: str) -> bool:
    val = (date_str or "").strip()
    if not val:
        return False
    prec = _date_precision(val)
    if prec == "day":
        return val > today_str
    if prec == "month":
        return val > today_str[:7]
    if prec == "year":
        return val > today_str[:4]
    return False


class AlbumResolverError(Exception):
    """Domain error for MusicBrainz lookup failures with HTTP status and pt-BR message."""

    def __init__(self, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


class RateLimiter:
    """Thread-safe minimum-interval rate limiter."""

    def __init__(
        self,
        min_interval: float = MIN_REQUEST_INTERVAL_SEC,
        clock: Callable[[], float] = time.monotonic,
        sleeper: Callable[[float], None] = time.sleep,
    ) -> None:
        self._min_interval = min_interval
        self._clock = clock
        self._sleeper = sleeper
        self._lock = threading.Lock()
        self._last_call: float | None = None

    def wait(self) -> None:
        with self._lock:
            now = self._clock()
            if self._last_call is not None:
                elapsed = now - self._last_call
                if elapsed < self._min_interval:
                    self._sleeper(self._min_interval - elapsed)
            self._last_call = self._clock()


_SHARED_RATE_LIMITER = RateLimiter()


def _escape_lucene(text: str) -> str:
    escaped = _LUCENE_SPECIAL_RE.sub(r"\\\1", text.strip())
    return " ".join(escaped.split())


def _plain_lucene_query(text: str) -> str:
    cleaned = _LUCENE_SPECIAL_RE.sub(" ", text)
    cleaned = _LUCENE_OPERATOR_RE.sub(lambda m: m.group(1).lower(), cleaned)
    return " ".join(cleaned.split())


def _fuzzy_artist_lucene_query(text: str) -> str:
    """Build a Lucene fuzzy artist query for tokens >= 3 chars, falling back to an unquoted query."""
    plain = _plain_lucene_query(text)
    tokens = plain.split()
    fuzzy_tokens = [f"{_escape_lucene(tok)}~" for tok in tokens if len(tok) >= 3]
    if fuzzy_tokens:
        tokens = " ".join(fuzzy_tokens)
        return f'(artist:({tokens}) OR alias:({tokens}))'
    return plain or _escape_lucene(text)


def _artist_lucene_query(text: str) -> str:
    escaped = _escape_lucene(text)
    return f'(artist:"{escaped}" OR alias:"{escaped}")'


def _format_artist_candidate(art: dict[str, Any]) -> dict[str, Any]:
    life = art.get("life-span") or {}
    return {
        "id": str(art.get("id") or ""),
        "name": str(art.get("name") or ""),
        "country": str(art.get("country") or "") or None,
        "begin_year": _extract_year(life.get("begin")),
        "disambiguation": str(art.get("disambiguation") or "") or None,
        "score": int(art.get("score") or 0),
    }


def _query_requests_other_types(text: str) -> bool:
    norm = normalize_text(text)
    return any(marker in norm for marker in _OTHER_TYPE_QUERY_MARKERS)


def _title_similarity(query_title: str, candidate_title: str) -> float:
    q_norm = normalize_text(query_title)
    c_norm = normalize_text(candidate_title)
    if not q_norm or not c_norm:
        return 0.0
    if q_norm == c_norm:
        return 100.0
    score = max(
        fuzz.token_sort_ratio(q_norm, c_norm),
        fuzz.token_set_ratio(q_norm, c_norm) * 0.92,
        fuzz.ratio(q_norm, c_norm),
    )
    return round(float(score), 1)


def _recency_sort_key(date_str: str | None) -> str:
    val = (date_str or "").strip()
    prec = _date_precision(val)
    if prec == "day":
        return val
    if prec == "month":
        return f"{val}-00"
    if prec == "year":
        return f"{val}-00-00"
    return "0000-00-00"


def _format_candidate(
    rg: dict[str, Any],
    *,
    target_album: str,
    fallback_artist: str = "",
    artist_score: int = 0,
) -> dict[str, Any]:
    title = str(rg.get("title") or "")
    artist_name = _format_artist_credit(rg.get("artist-credit")) or fallback_artist
    first_release_date = str(rg.get("first-release-date") or "").strip() or None
    raw_score = int(rg.get("score") or artist_score or 0)
    return {
        "id": str(rg.get("id") or ""),
        "title": title,
        "artist": artist_name,
        "year": _extract_year(first_release_date),
        "first_release_date": first_release_date,
        "primary_type": str(rg.get("primary-type") or "Album"),
        "secondary_types": list(rg.get("secondary-types") or []),
        "score": raw_score,
        "title_similarity": _title_similarity(target_album, title),
        "_artist_score": int(artist_score or raw_score or 0),
        "_releases_count": len(rg.get("releases") or []),
    }


def _format_artist_credit(credits: list[dict[str, Any]] | None) -> str:
    parts: list[str] = []
    for credit in credits or []:
        name = credit.get("name") or (credit.get("artist") or {}).get("name") or ""
        joinphrase = credit.get("joinphrase") or ""
        if name:
            parts.append(f"{name}{joinphrase}")
    return "".join(parts).strip()


def _extract_year(date_str: str | None) -> int | None:
    if not date_str:
        return None
    match = _YEAR_RE.match(date_str.strip())
    return int(match.group(1)) if match else None


def _classify_edition(release: dict[str, Any]) -> tuple[str, bool, int]:
    """Return (edition_label, is_standard, preference_score) for a MusicBrainz release."""
    title = str(release.get("title") or "")
    disambiguation = str(release.get("disambiguation") or "")
    status = str(release.get("status") or "")
    date_str = str(release.get("date") or "")
    combined = f"{title} {disambiguation}".lower()

    is_standard = not any(marker in combined for marker in _NON_STANDARD_MARKERS)

    if "deluxe" in combined or "expanded" in combined:
        base_label = "Deluxe"
    elif "remaster" in combined:
        base_label = "Remaster"
    elif any(k in combined for k in ("special", "anniversary", "limited", "collector", "bonus", "japanese")):
        base_label = "Especial"
    elif "live" in combined or "ao vivo" in combined:
        base_label = "Ao vivo"
    else:
        base_label = "Padrão"

    year = _extract_year(date_str)
    if base_label != "Padrão" and disambiguation.strip():
        edition_label = disambiguation.strip()
    elif base_label != "Padrão" and year:
        edition_label = f"{base_label} · {year}"
    else:
        edition_label = base_label

    track_count = sum(int(m.get("track-count") or len(m.get("tracks") or [])) for m in (release.get("media") or []))
    if track_count == 0 and release.get("track-count"):
        track_count = int(release["track-count"])

    score = 0
    if status == "Official":
        score += 100
    if is_standard:
        score += 40
    if status not in ("Bootleg", "Pseudo-Release"):
        score += 10
    if date_str:
        score += 5
    score += min(track_count, 30) if is_standard else min(track_count, 10)
    return edition_label, is_standard, score


def _track_flags(title: str, disc_title: str) -> tuple[bool, bool]:
    combined = f"{title} {disc_title}".lower()
    is_bonus = any(marker in combined for marker in _BONUS_MARKERS)
    is_extra = is_bonus or any(marker in combined for marker in _EXTRA_MARKERS)
    return is_bonus, is_extra


def _extract_youtube_playlist_url(relations: list[dict[str, Any]] | None) -> str | None:
    """Extract a YouTube/YouTube Music playlist URL from MusicBrainz 'free streaming' url-rels."""
    if not relations:
        return None

    candidates: list[tuple[int, int, str]] = []
    for idx, rel in enumerate(relations):
        if not isinstance(rel, dict):
            continue
        rel_type = str(rel.get("type") or "").strip().lower()
        if rel_type not in ("free streaming", "stream for free", "stream for free:"):
            continue
        url_obj = rel.get("url")
        resource = str(url_obj.get("resource") or "").strip() if isinstance(url_obj, dict) else ""
        if not resource:
            continue
        parsed = urlparse(resource)
        if parsed.scheme.lower() not in ("https", "http"):
            continue
        host = (parsed.hostname or "").lower()
        if host not in ("www.youtube.com", "music.youtube.com", "youtube.com"):
            continue
        if parsed.path.rstrip("/") != "/playlist":
            continue
        list_ids = parse_qs(parsed.query).get("list") or []
        list_id = str(list_ids[0]).strip() if list_ids and str(list_ids[0]).strip() else ""
        if not list_id:
            continue
        canonical_url = f"https://{host}/playlist?list={list_id}"
        priority = 0 if list_id.startswith("OLAK5uy_") else 1
        candidates.append((priority, idx, canonical_url))

    if not candidates:
        return None
    candidates.sort(key=lambda item: (item[0], item[1]))
    return candidates[0][2]


class MusicBrainzClient:
    """Client for MusicBrainz WS v2 album search and tracklist resolution."""

    def __init__(
        self,
        db: Database,
        user_agent: str,
        cache_ttl_sec: int = 7 * 24 * 60 * 60,
        rate_limiter: RateLimiter | None = None,
        http_client: httpx.Client | None = None,
        sleeper: Callable[[float], None] = time.sleep,
        diagnostic_enabled: bool = False,
        album_fuzzy_threshold: float = 70.0,
        name_suggestion_threshold: float = 90.0,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.db = db
        self.user_agent = user_agent
        self.cache_ttl_sec = cache_ttl_sec
        self.rate_limiter = rate_limiter or _SHARED_RATE_LIMITER
        self._http_client = http_client
        self._sleeper = sleeper
        self.diagnostic_enabled = diagnostic_enabled
        self.album_fuzzy_threshold = album_fuzzy_threshold
        self.name_suggestion_threshold = name_suggestion_threshold
        self._clock = clock
        self._yt_playlist_cache: dict[tuple[str, str | None], tuple[float, str | None]] = {}
        self._yt_playlist_lock = threading.Lock()

    def _get_json(self, path: str, params: dict[str, Any]) -> dict[str, Any]:
        url = f"{MUSICBRAINZ_BASE_URL}{path}"
        req_params = {**params, "fmt": "json"}
        headers = {"User-Agent": self.user_agent, "Accept": "application/json"}

        for attempt in range(MAX_RETRIES):
            self.rate_limiter.wait()
            try:
                if self._http_client is not None:
                    resp = self._http_client.get(url, params=req_params, headers=headers, timeout=DEFAULT_TIMEOUT_SEC)
                else:
                    with httpx.Client(timeout=DEFAULT_TIMEOUT_SEC) as client:
                        resp = client.get(url, params=req_params, headers=headers)
            except (httpx.ConnectError, httpx.TimeoutException, httpx.NetworkError, httpx.RemoteProtocolError) as exc:
                if attempt < MAX_RETRIES - 1:
                    self._sleeper(0.5 * (2**attempt))
                    continue
                raise AlbumResolverError(
                    503,
                    "musicbrainz_offline",
                    "Sem conexão com o MusicBrainz. Verifique sua internet e tente de novo.",
                ) from exc

            if resp.status_code == 404:
                raise AlbumResolverError(404, "album_not_found", "Álbum não encontrado no MusicBrainz.")

            if resp.status_code in (429, 500, 502, 503, 504):
                if attempt < MAX_RETRIES - 1:
                    retry_after = resp.headers.get("Retry-After")
                    delay = 1.0 * (2**attempt)
                    if retry_after:
                        try:
                            delay = max(0.0, float(retry_after))
                        except ValueError:
                            pass
                    self._sleeper(delay)
                    continue
                raise AlbumResolverError(
                    503,
                    "musicbrainz_rate_limited",
                    "MusicBrainz está ocupado no momento. Aguarde alguns segundos e tente de novo.",
                )

            if resp.status_code >= 400:
                raise AlbumResolverError(
                    502,
                    "musicbrainz_error",
                    "Não foi possível consultar o MusicBrainz. Tente de novo.",
                )

            return resp.json()

        raise AlbumResolverError(
            502,
            "musicbrainz_error",
            "Não foi possível consultar o MusicBrainz. Tente de novo.",
        )

    def _merge_candidate(self, merged: dict[str, dict[str, Any]], candidate: dict[str, Any]) -> None:
        cid = candidate.get("id") or ""
        if not cid:
            return
        existing = merged.get(cid)
        if existing is None:
            merged[cid] = candidate
            return
        new_key = (candidate["title_similarity"], max(candidate["_artist_score"], candidate["score"]))
        old_key = (existing["title_similarity"], max(existing["_artist_score"], existing["score"]))
        if new_key > old_key:
            merged[cid] = candidate

    def _search_artist_release_groups(
        self,
        artist_name: str,
        album_query: str,
        threshold: float,
        refresh: bool,
        diag_queries: list[str],
        exact_artist_only: bool = False,
    ) -> list[dict[str, Any]]:
        diag_queries.append(f'/artist?query=artist:"{_escape_lucene(artist_name)}"')
        artist_res = self.search_artists(artist_name, limit=5, refresh=refresh)
        raw_artists = artist_res.get("artists") or []
        if not raw_artists:
            return []

        norm_target = normalize_text(artist_name)
        matched_artists: list[dict[str, Any]] = []
        for art in raw_artists:
            norm_name = normalize_text(str(art.get("name") or ""))
            ratio = fuzz.ratio(norm_target, norm_name) if norm_target and norm_name else 0.0
            if exact_artist_only:
                if norm_name == norm_target or ratio >= 92.0:
                    matched_artists.append(art)
            else:
                if norm_name == norm_target or int(art.get("score") or 0) >= 85 or ratio >= 85.0:
                    matched_artists.append(art)
        if not matched_artists and not exact_artist_only:
            matched_artists = [raw_artists[0]]

        results: list[dict[str, Any]] = []
        for art in matched_artists[:2]:
            aid = str(art.get("id") or "")
            if not aid:
                continue
            diag_queries.append(f"/release-group?artist={aid}&limit=100")
            rg_data = self._get_json("/release-group", {"artist": aid, "limit": 100})
            for rg in rg_data.get("release-groups") or []:
                cand = _format_candidate(
                    rg,
                    target_album=album_query,
                    fallback_artist=str(art.get("name") or ""),
                    artist_score=int(art.get("score") or 0),
                )
                if cand["title_similarity"] >= threshold:
                    results.append(cand)
        return results

    def find_album_for_track(self, track: str, artist: str | None = None) -> dict[str, str] | None:
        """Resolve a track-to-album reference from MusicBrainz recording credits."""
        track_query = track.strip()
        if not track_query:
            return None
        artist_query = (artist or "").strip()
        target_track = normalize_name_for_comparison(track_query)
        target_artist = normalize_name_for_comparison(artist_query) if artist_query else ""
        local_matches = [
            row
            for row in self.db.list_tracks(include_missing=False)
            if normalize_name_for_comparison(str(row.get("title") or "")) == target_track
            and (not target_artist or normalize_name_for_comparison(str(row.get("artist") or row.get("album_artist") or "")) == target_artist)
            and str(row.get("album") or "").strip()
        ]
        if len(local_matches) == 1:
            local = local_matches[0]
            return {"album": str(local["album"]), "artist": str(local.get("artist") or artist_query)}
        title_lucene = _escape_lucene(track_query)
        query = f'(recording:"{title_lucene}" OR alias:"{title_lucene}")'
        if artist_query:
            artist_lucene = _escape_lucene(artist_query)
            query += f' AND (artist:"{artist_lucene}" OR artistname:"{artist_lucene}" OR alias:"{artist_lucene}")'
        cache_key = (
            "recording_alias:v1:"
            f"{normalize_name_for_comparison(track_query)}|"
            f"{normalize_name_for_comparison(artist_query)}"
        )
        cached = self.db.get_album_cache(cache_key)
        if cached is not None:
            match = cached.get("match")
            return dict(match) if isinstance(match, dict) else None
        data = self._get_json(
            "/recording",
            {"query": query, "limit": 10, "inc": "artist-credits+releases"},
        )
        matches: list[tuple[float, dict[str, str]]] = []
        for recording in data.get("recordings") or []:
            title = str(recording.get("title") or "")
            catalog_score = float(recording.get("score") or 0)
            title_score = max(
                catalog_score,
                float(fuzz.ratio(normalize_name_for_comparison(title), target_track)),
            )
            credited_artist = _format_artist_credit(recording.get("artist-credit"))
            artist_score = float(fuzz.ratio(normalize_name_for_comparison(credited_artist), target_artist)) if target_artist else 100.0
            if target_artist and artist_score < 70 and catalog_score < self.name_suggestion_threshold:
                continue
            if title_score < self.name_suggestion_threshold:
                continue
            for release in recording.get("releases") or []:
                group = release.get("release-group") or {}
                album_title = str(group.get("title") or release.get("title") or "").strip()
                album_artist = _format_artist_credit(
                    group.get("artist-credit") or release.get("artist-credit") or recording.get("artist-credit")
                )
                if album_title:
                    matches.append((title_score, {"album": album_title, "artist": album_artist}))
        match = max(matches, key=lambda item: item[0])[1] if matches else None
        self.db.set_album_cache(cache_key, {"match": match}, self.cache_ttl_sec)
        return match

    def search_albums(
        self,
        album: str,
        artist: str | None = None,
        limit: int = 5,
        include_other_types: bool = False,
        refresh: bool = False,
        fuzzy_threshold: float | None = None,
    ) -> dict[str, Any]:
        raw_album = album.strip()
        artist_clean = (artist or "").strip()
        if not raw_album:
            raise AlbumResolverError(400, "invalid_query", "Informe o nome do álbum para buscar.")

        if artist_clean:
            album_clean, _ = parse_album_and_artist(raw_album)
            album_clean = album_clean or raw_album
        else:
            parsed_album, parsed_artist = parse_album_and_artist(raw_album)
            album_clean = parsed_album or raw_album
            artist_clean = parsed_artist or ""

        threshold = float(fuzzy_threshold if fuzzy_threshold is not None else self.album_fuzzy_threshold)
        show_other = include_other_types or _query_requests_other_types(f"{album_clean} {artist_clean}")
        cache_key = f"search:v2:{album_clean.lower()}|{artist_clean.lower()}|{limit}|{int(show_other)}|{round(threshold, 1)}"
        if not refresh:
            cached = self.db.get_album_cache(cache_key)
            if cached is not None:
                if self.diagnostic_enabled:
                    logger.info("musicbrainz album_search cache_hit=true candidates=%d", len(cached.get("candidates", [])))
                return {**cached, "cached": True}

        diag_queries: list[str] = []
        merged: dict[str, dict[str, Any]] = {}

        if artist_clean:
            artist_hits = self._search_artist_release_groups(
                artist_clean,
                album_clean,
                threshold,
                refresh,
                diag_queries,
                exact_artist_only=False,
            )
            for cand in artist_hits:
                self._merge_candidate(merged, cand)

            if not merged:
                query = f'releasegroup:"{_escape_lucene(album_clean)}" AND artist:"{_escape_lucene(artist_clean)}"'
                diag_queries.append(f"/release-group?query={query}")
                data = self._get_json("/release-group", {"query": query, "limit": max(limit * 4, 25)})
                for rg in data.get("release-groups") or []:
                    cand = _format_candidate(rg, target_album=album_clean, fallback_artist=artist_clean)
                    if cand["title_similarity"] >= threshold * 0.8:
                        self._merge_candidate(merged, cand)
        else:
            fielded_query = f'releasegroup:"{_escape_lucene(album_clean)}"'
            diag_queries.append(f"/release-group?query={fielded_query}")
            fielded_data = self._get_json("/release-group", {"query": fielded_query, "limit": max(limit * 5, 25)})
            for rg in fielded_data.get("release-groups") or []:
                self._merge_candidate(merged, _format_candidate(rg, target_album=album_clean))

            plain_query = _plain_lucene_query(album_clean)
            if plain_query:
                diag_queries.append(f"/release-group?query={plain_query}")
                plain_data = self._get_json("/release-group", {"query": plain_query, "limit": max(limit * 5, 25)})
                for rg in plain_data.get("release-groups") or []:
                    self._merge_candidate(merged, _format_candidate(rg, target_album=album_clean))

            best_sim = max((c["title_similarity"] for c in merged.values()), default=0.0)
            if best_sim < 90.0:
                words = album_clean.split()
                for suffix_len in (1, 2):
                    if len(words) <= suffix_len:
                        continue
                    cand_artist = " ".join(words[-suffix_len:])
                    cand_album = " ".join(words[:-suffix_len])
                    if any(w.lower() in _TRAILING_ARTIST_STOPWORDS for w in words[-suffix_len:]):
                        continue
                    trailing_hits = self._search_artist_release_groups(
                        cand_artist,
                        cand_album,
                        threshold,
                        refresh,
                        diag_queries,
                        exact_artist_only=True,
                    )
                    if trailing_hits:
                        for cand in trailing_hits:
                            self._merge_candidate(merged, cand)
                        break

        primary_pool: list[dict[str, Any]] = []
        other_pool: list[dict[str, Any]] = []
        for cand in merged.values():
            sec_types = set(cand.get("secondary_types") or [])
            if not show_other and (sec_types & _HIDDEN_SECONDARY_TYPES):
                other_pool.append(cand)
            else:
                primary_pool.append(cand)

        def _rank_key(c: dict[str, Any]) -> tuple[int, int, str, int, int]:
            return (
                round(c["title_similarity"]),
                max(c["_artist_score"], c["score"]),
                _recency_sort_key(c["first_release_date"]),
                _PRIMARY_TYPE_RANK.get(c["primary_type"], 0),
                c["_releases_count"],
            )

        primary_pool.sort(key=_rank_key, reverse=True)
        other_pool.sort(key=_rank_key, reverse=True)

        def _strip_internal(c: dict[str, Any]) -> dict[str, Any]:
            return {k: v for k, v in c.items() if not k.startswith("_")}

        candidates = [_strip_internal(c) for c in primary_pool[:limit]]
        other_candidates = [_strip_internal(c) for c in other_pool[:limit]]

        artists: list[str] = []
        seen_artists: set[str] = set()
        for c in candidates:
            artist_name = c["artist"]
            if artist_name and artist_name not in seen_artists:
                seen_artists.add(artist_name)
                artists.append(artist_name)

        can_auto_pick = len(candidates) == 1 and len(other_candidates) == 0

        if self.diagnostic_enabled:
            logger.info(
                "musicbrainz album_search cache_hit=false requests=%d merged=%d candidates=%d other=%d",
                len(diag_queries),
                len(merged),
                len(candidates),
                len(other_candidates),
            )

        result = {
            "query": {"album": album_clean, "artist": artist_clean or None},
            "candidates": candidates,
            "other_candidates": other_candidates,
            "artists": artists,
            "can_auto_pick": can_auto_pick,
            "cached": False,
        }
        if candidates or other_candidates:
            self.db.set_album_cache(cache_key, result, self.cache_ttl_sec)
        return result

    def search_artists(
        self,
        query: str,
        limit: int = 8,
        refresh: bool = False,
    ) -> dict[str, Any]:
        q_clean = query.strip()
        if not q_clean:
            raise AlbumResolverError(400, "invalid_query", "Informe o nome do artista para buscar.")

        cache_key = f"artist_search:v3:{normalize_name_for_comparison(q_clean)}|{limit}"
        if not refresh:
            cached = self.db.get_album_cache(cache_key)
            if cached is not None:
                return {**cached, "query": q_clean, "cached": True}

        data = self._get_json("/artist", {"query": _artist_lucene_query(q_clean), "limit": limit})
        artists = [_format_artist_candidate(art) for art in (data.get("artists") or [])]
        fuzzy_fallback = False
        if not artists:
            fuzzy_query = _fuzzy_artist_lucene_query(q_clean)
            fuzzy_limit = min(limit, 3)
            fuzzy_data = self._get_json("/artist", {"query": fuzzy_query, "limit": fuzzy_limit})
            artists = [_format_artist_candidate(art) for art in (fuzzy_data.get("artists") or [])][:fuzzy_limit]
            fuzzy_fallback = True
        result = {
            "query": q_clean,
            "artists": artists,
            "fuzzy_fallback": fuzzy_fallback,
            "cached": False,
        }
        self.db.set_album_cache(cache_key, result, self.cache_ttl_sec)
        return result

    def get_artist_latest(
        self,
        artist_id: str,
        count: int = 5,
        kind: Literal["release", "tracks", "albums"] = "release",
        include_live: bool = False,
        refresh: bool = False,
        today: str | None = None,
    ) -> dict[str, Any]:
        aid = artist_id.strip()
        if not aid:
            raise AlbumResolverError(400, "invalid_id", "Identificador de artista inválido.")

        today_str = today or time.strftime("%Y-%m-%d")
        cache_key = f"artist_latest:{aid}:{kind}:{count}:{int(include_live)}:{today_str}"
        if not refresh:
            cached = self.db.get_album_cache(cache_key)
            if cached is not None:
                return {**cached, "cached": True}

        artist_raw = self._get_json(f"/artist/{aid}", {})
        life = artist_raw.get("life-span") or {}
        artist_info = {
            "id": str(artist_raw.get("id") or aid),
            "name": str(artist_raw.get("name") or ""),
            "country": str(artist_raw.get("country") or "") or None,
            "begin_year": _extract_year(life.get("begin")),
            "disambiguation": str(artist_raw.get("disambiguation") or "") or None,
        }

        rg_data = self._get_json("/release-group", {"artist": aid, "limit": 100})
        raw_rgs = rg_data.get("release-groups") or []

        filtered_rgs: list[dict[str, Any]] = []
        for rg in raw_rgs:
            sec_types = set(rg.get("secondary-types") or [])
            if sec_types & _SKIP_SECONDARY_TYPES:
                continue
            if not include_live and "Live" in sec_types:
                continue
            date_str = str(rg.get("first-release-date") or "").strip()
            if _is_future_date(date_str, today_str):
                continue
            filtered_rgs.append(rg)

        if any(rg.get("first-release-date") for rg in filtered_rgs):
            filtered_rgs = [rg for rg in filtered_rgs if str(rg.get("first-release-date") or "").strip()]

        filtered_rgs.sort(key=lambda rg: str(rg.get("first-release-date") or ""), reverse=True)
        if not filtered_rgs:
            raise AlbumResolverError(404, "no_releases", "Nenhum lançamento recente encontrado no MusicBrainz.")

        collected_tracks: list[dict[str, Any]] = []
        releases_considered: list[dict[str, Any]] = []
        albums_list: list[dict[str, Any]] = []

        if kind == "albums":
            album_rgs = [
                rg
                for rg in filtered_rgs
                if str(rg.get("primary-type") or "") in ("Album", "EP")
            ]
            selected_rgs = (album_rgs or filtered_rgs)[:count]
            for rg in selected_rgs:
                rel_date = str(rg.get("first-release-date") or "").strip()
                prec = _date_precision(rel_date)
                rg_id = str(rg.get("id") or "")
                rg_title = str(rg.get("title") or "")
                cand_artist = _format_artist_credit(rg.get("artist-credit")) or artist_info["name"]
                first_rel_id = str(((rg.get("releases") or [{}])[0] or {}).get("id") or "")
                albums_list.append(
                    {
                        "id": rg_id,
                        "title": rg_title,
                        "artist": cand_artist,
                        "year": _extract_year(rel_date),
                        "first_release_date": rel_date or None,
                        "primary_type": str(rg.get("primary-type") or "Album"),
                        "secondary_types": list(rg.get("secondary-types") or []),
                        "score": 100,
                    }
                )
                releases_considered.append(
                    {
                        "release_group_id": rg_id,
                        "release_id": first_rel_id,
                        "title": rg_title,
                        "release_date": rel_date or None,
                        "date_precision": prec,
                        "year_only": prec == "year",
                    }
                )
        elif kind == "release":
            top_rg = filtered_rgs[0]
            rel_date = str(top_rg.get("first-release-date") or "").strip()
            prec = _date_precision(rel_date)
            resolved = self.get_album_tracks(str(top_rg["id"]), refresh=refresh)
            releases_considered.append(
                {
                    "release_group_id": resolved["release_group_id"],
                    "release_id": resolved["release_id"],
                    "title": resolved["title"],
                    "release_date": rel_date or None,
                    "date_precision": prec,
                    "year_only": prec == "year",
                }
            )
            for idx, tr in enumerate(resolved["tracks"], start=1):
                collected_tracks.append(
                    {
                        **tr,
                        "position": idx,
                        "album_title": resolved["title"],
                        "release_group_id": resolved["release_group_id"],
                        "release_id": resolved["release_id"],
                        "year": _extract_year(rel_date) or resolved.get("year"),
                        "release_date": rel_date or None,
                        "date_precision": prec,
                    }
                )
        else:
            seen_titles: set[str] = set()
            for rg in filtered_rgs[:5]:
                if len(collected_tracks) >= count:
                    break
                rel_date = str(rg.get("first-release-date") or "").strip()
                prec = _date_precision(rel_date)
                try:
                    resolved = self.get_album_tracks(str(rg["id"]), refresh=refresh)
                except AlbumResolverError:
                    continue
                releases_considered.append(
                    {
                        "release_group_id": resolved["release_group_id"],
                        "release_id": resolved["release_id"],
                        "title": resolved["title"],
                        "release_date": rel_date or None,
                        "date_precision": prec,
                        "year_only": prec == "year",
                    }
                )
                for tr in resolved["tracks"]:
                    if len(collected_tracks) >= count:
                        break
                    norm_t = normalize_text(tr["title"])
                    if norm_t in seen_titles:
                        continue
                    seen_titles.add(norm_t)
                    pos = len(collected_tracks) + 1
                    collected_tracks.append(
                        {
                            **tr,
                            "position": pos,
                            "album_title": resolved["title"],
                            "release_group_id": resolved["release_group_id"],
                            "release_id": resolved["release_id"],
                            "year": _extract_year(rel_date) or resolved.get("year"),
                            "release_date": rel_date or None,
                            "date_precision": prec,
                        }
                    )

        total_duration_ms = sum(t.get("duration_ms") or 0 for t in collected_tracks)
        top_title = releases_considered[0]["title"] if releases_considered else artist_info["name"]
        if kind == "albums":
            title_out = f"Últimos álbuns de {artist_info['name']}"
            count_out = len(albums_list)
        elif kind == "release":
            title_out = top_title
            count_out = len(collected_tracks)
        else:
            title_out = f"Últimas de {artist_info['name']}"
            count_out = len(collected_tracks)
        result: dict[str, Any] = {
            "artist": artist_info,
            "kind": kind,
            "count": count_out,
            "title": title_out,
            "releases_considered": releases_considered,
            "tracks": collected_tracks,
            "total_duration_ms": total_duration_ms,
            "catalog_note": "Lançamentos muito recentes podem ainda não estar catalogados no MusicBrainz.",
            "youtube_fallback_query": f"{artist_info['name']} official audio".strip(),
            "cached": False,
        }
        if kind == "albums":
            result["albums"] = albums_list
        self.db.set_album_cache(cache_key, result, self.cache_ttl_sec)
        return result

    def get_album_tracks(
        self,
        release_group_id: str,
        release_id: str | None = None,
        refresh: bool = False,
    ) -> dict[str, Any]:
        rg_id = release_group_id.strip()
        if not rg_id:
            raise AlbumResolverError(400, "invalid_id", "Identificador de álbum inválido.")

        rel_filter = (release_id or "").strip() or None
        cache_key = f"tracks:{rg_id}:{rel_filter or 'default'}"
        if not refresh:
            cached = self.db.get_album_cache(cache_key)
            if cached is not None:
                return {**cached, "cached": True}

        rg = self._get_json(f"/release-group/{rg_id}", {"inc": "releases+artist-credits"})
        releases = rg.get("releases") or []
        if not releases and not rel_filter:
            raise AlbumResolverError(404, "no_releases", "Nenhuma edição encontrada para este álbum.")

        scored_editions: list[tuple[int, dict[str, Any]]] = []
        for rel in releases:
            edition_label, is_standard, score = _classify_edition(rel)
            rel_date = str(rel.get("date") or "")
            scored_editions.append(
                (
                    score,
                    {
                        "release_id": str(rel.get("id") or ""),
                        "title": str(rel.get("title") or rg.get("title") or ""),
                        "status": str(rel.get("status") or ""),
                        "date": rel_date,
                        "year": _extract_year(rel_date),
                        "country": str(rel.get("country") or ""),
                        "disambiguation": str(rel.get("disambiguation") or ""),
                        "edition_label": edition_label,
                        "is_standard": is_standard,
                    },
                )
            )
        scored_editions.sort(key=lambda item: item[0], reverse=True)
        editions = [ed for _, ed in scored_editions]

        chosen_release_id = rel_filter or editions[0]["release_id"]
        rel_data = self._get_json(f"/release/{chosen_release_id}", {"inc": "recordings+artist-credits"})

        rg_artist = _format_artist_credit(rg.get("artist-credit")) or _format_artist_credit(rel_data.get("artist-credit"))
        tracks: list[dict[str, Any]] = []
        seq_pos = 0

        for m_idx, medium in enumerate(rel_data.get("media") or []):
            disc_num = int(medium.get("position") or (m_idx + 1))
            disc_title = str(medium.get("title") or "")
            for t_idx, item in enumerate(medium.get("tracks") or []):
                seq_pos += 1
                recording = item.get("recording") or {}
                title = str(item.get("title") or recording.get("title") or "")
                track_artist = (
                    _format_artist_credit(item.get("artist-credit"))
                    or _format_artist_credit(recording.get("artist-credit"))
                    or rg_artist
                )
                raw_len = item.get("length") or recording.get("length")
                duration_ms = int(raw_len) if raw_len is not None else None
                is_bonus, is_extra = _track_flags(title, disc_title)
                tracks.append(
                    {
                        "position": seq_pos,
                        "track_number": int(item.get("position") or (t_idx + 1)),
                        "disc": disc_num,
                        "title": title,
                        "artist": track_artist,
                        "duration_ms": duration_ms,
                        "recording_id": str(recording.get("id") or "") or None,
                        "is_bonus": is_bonus,
                        "is_extra": is_extra,
                    }
                )

        total_duration_ms = sum(t["duration_ms"] or 0 for t in tracks)
        result = {
            "release_group_id": rg_id,
            "release_id": chosen_release_id,
            "title": str(rg.get("title") or rel_data.get("title") or ""),
            "artist": rg_artist,
            "year": _extract_year(rg.get("first-release-date") or rel_data.get("date")),
            "primary_type": str(rg.get("primary-type") or "Album"),
            "secondary_types": list(rg.get("secondary-types") or []),
            "editions": editions,
            "tracks": tracks,
            "total_duration_ms": total_duration_ms,
            "cached": False,
        }
        self.db.set_album_cache(cache_key, result, self.cache_ttl_sec)
        return result

    def resolve_release_youtube_playlist(
        self,
        release_id: str,
        release_group_id: str | None = None,
    ) -> str | None:
        """Resolve an official YouTube/YouTube Music playlist URL from MusicBrainz url-rels strictly in memory."""
        rel_id = (release_id or "").strip()
        rg_id = (release_group_id or "").strip() or None
        if not rel_id and not rg_id:
            return None

        cache_key = (rel_id, rg_id)
        now = self._clock()
        with self._yt_playlist_lock:
            cached = self._yt_playlist_cache.get(cache_key)
            if cached is not None:
                expires_at, cached_url = cached
                if expires_at > now:
                    return cached_url
                self._yt_playlist_cache.pop(cache_key, None)

        playlist_url: str | None = None
        lookup_completed = True

        if rel_id:
            try:
                rel_data = self._get_json(f"/release/{rel_id}", {"inc": "url-rels"})
                playlist_url = _extract_youtube_playlist_url(rel_data.get("relations"))
            except AlbumResolverError as exc:
                if exc.status_code != 404:
                    return None

        if playlist_url is None and rg_id:
            try:
                rg_data = self._get_json(f"/release-group/{rg_id}", {"inc": "url-rels"})
                playlist_url = _extract_youtube_playlist_url(rg_data.get("relations"))
            except AlbumResolverError as exc:
                if exc.status_code != 404:
                    lookup_completed = False

        if lookup_completed and self.cache_ttl_sec > 0:
            ttl = max(0.0, float(self.cache_ttl_sec))
            with self._yt_playlist_lock:
                self._yt_playlist_cache[cache_key] = (self._clock() + ttl, playlist_url)

        return playlist_url


_VIDEO_BRACKET_RE = re.compile(r"[\(\[\{]([^\)\]\}]*)[\)\]\}]")
_VIDEO_INNER_EXACT = {
    "official",
    "official music video",
    "official video",
    "official audio",
    "official visualizer",
    "official lyric video",
    "official lyrics",
    "official mv",
    "music video",
    "video",
    "audio",
    "visualizer",
    "lyric video",
    "lyrics",
    "video oficial",
    "clipe oficial",
    "audio oficial",
    "letra oficial",
    "letra",
    "legendado",
    "hd",
    "4k",
    "hq",
    "1080p",
    "mv",
}
_VIDEO_TRAILING_RE = re.compile(
    r"(?:\s*[-–—|]\s*|\s+)(?:"
    r"official\s+(?:music\s+video|video|audio|visualizer|lyric\s+video|lyrics|mv)"
    r"|music\s+video|lyric\s+video|visualizer"
    r"|video\s+oficial|clipe\s+oficial|audio\s+oficial"
    r")\s*$",
    re.IGNORECASE,
)


def strip_video_suffixes(text: str) -> str:
    """Remove common YouTube video/audio bracketed and trailing markers while keeping core title."""
    if not text:
        return ""

    def _replace_bracket(match: re.Match[str]) -> str:
        inner_norm = normalize_text(match.group(1))
        if not inner_norm:
            return " "
        if inner_norm.startswith("official") or inner_norm in _VIDEO_INNER_EXACT:
            return " "
        return match.group(0)

    cleaned = _VIDEO_BRACKET_RE.sub(_replace_bracket, text)
    cleaned = _VIDEO_TRAILING_RE.sub("", cleaned)
    cleaned = re.sub(r"\s*[-–—]+\s*$", "", cleaned)
    return " ".join(cleaned.split())


def build_search_query_variants(artist: str, title: str) -> list[str]:
    """Build ordered YouTube search query variants from stripped title to original fallback."""
    clean_artist = strip_video_suffixes(artist).strip()
    clean_title = strip_video_suffixes(title).strip()
    raw_artist = artist.strip()
    raw_title = title.strip()

    variants: list[str] = []
    if clean_artist and clean_title:
        variants.append(f"{clean_artist} {clean_title}")
        variants.append(f"{clean_artist} {clean_title} audio")
        variants.append(f"{clean_title} {clean_artist}")
    elif clean_title or clean_artist:
        base = clean_title or clean_artist
        variants.append(base)
        variants.append(f"{base} audio")

    fallback = f"{raw_artist} {raw_title}".strip()
    if fallback:
        variants.append(fallback)

    deduped: list[str] = []
    seen: set[str] = set()
    for q in variants:
        collapsed = " ".join(q.split())
        key = collapsed.lower()
        if collapsed and key not in seen:
            seen.add(key)
            deduped.append(collapsed)
    return deduped


def _split_artist_title_text(raw_artist: str, raw_title: str, expected_artist_norm: str = "") -> tuple[str, str]:
    """Normalize an (artist, title) pair, stripping video suffixes and 'Artist - ' prefixes."""
    artist_clean = strip_video_suffixes(raw_artist).strip()
    title_clean = strip_video_suffixes(raw_title).strip()
    artist_norm = normalize_text(artist_clean)

    split_match = re.split(r"\s+[-–—]\s+", title_clean, maxsplit=1)
    if len(split_match) == 2:
        prefix, rest = split_match[0].strip(), split_match[1].strip()
        prefix_norm = normalize_text(prefix)
        if rest and prefix_norm:
            matches_own_artist = bool(artist_norm and (prefix_norm == artist_norm or fuzz.ratio(prefix_norm, artist_norm) >= 90.0))
            matches_expected = bool(
                expected_artist_norm
                and (prefix_norm == expected_artist_norm or fuzz.ratio(prefix_norm, expected_artist_norm) >= 90.0)
            )
            if not artist_norm or matches_own_artist or matches_expected:
                if not artist_norm:
                    artist_norm = prefix_norm
                title_clean = rest

    return artist_norm, normalize_text(title_clean)


def find_existing_library_track(
    library_tracks: list[dict[str, Any]] | None,
    artist: str,
    title: str,
) -> dict[str, Any] | None:
    """Return an existing non-missing library track matching (artist, title) after normalization."""
    if not library_tracks:
        return None

    target_artist_norm, target_title_norm = _split_artist_title_text(artist, title)
    if not target_title_norm:
        return None

    for track in library_tracks:
        if track.get("status") == "missing":
            continue
        tr_artist = str(track.get("artist") or track.get("album_artist") or "")
        tr_title = str(track.get("title") or "")
        eff_artist_norm, eff_title_norm = _split_artist_title_text(
            tr_artist,
            tr_title,
            expected_artist_norm=target_artist_norm,
        )
        if not eff_title_norm:
            continue

        title_matches = eff_title_norm == target_title_norm or (
            min(len(eff_title_norm), len(target_title_norm)) >= 4
            and fuzz.ratio(eff_title_norm, target_title_norm) >= 92.0
        )
        if not title_matches:
            continue

        if target_artist_norm and eff_artist_norm:
            artist_matches = (
                eff_artist_norm == target_artist_norm
                or fuzz.token_set_ratio(eff_artist_norm, target_artist_norm) >= 88.0
            )
            if not artist_matches:
                continue

        return track

    return None


def _score_youtube_candidates(
    candidates: list[dict[str, Any]],
    expected_norm: str,
    expected_title_lower: str,
    expected_sec: int | None,
    allow_live: bool,
) -> list[tuple[float, int | None, dict[str, Any]]]:
    scored: list[tuple[float, int | None, dict[str, Any]]] = []
    for cand in candidates:
        cand_title = str(cand.get("title") or "")
        cand_channel = str(cand.get("channel") or cand.get("artist") or "")
        cand_norm = normalize_text(f"{cand_channel} {cand_title}")
        score = float(fuzz.token_set_ratio(expected_norm, cand_norm)) if expected_norm and cand_norm else 0.0

        diff_sec: int | None = None
        cand_dur = cand.get("duration_sec")
        if expected_sec is not None and cand_dur is not None:
            diff_sec = abs(int(round(float(cand_dur))) - expected_sec)
            if diff_sec <= 5:
                score += 25.0
            elif diff_sec <= 15:
                score += 5.0
            elif diff_sec > 20:
                score -= 35.0

        chan_lower = cand_channel.lower()
        title_lower = cand_title.lower()
        if chan_lower.endswith("- topic") or "official audio" in title_lower:
            score += 15.0

        if not allow_live:
            for marker in _WEAK_PENALTY_MARKERS:
                if marker in title_lower and marker not in expected_title_lower:
                    score -= 30.0
                    break

        scored.append((score, diff_sec, cand))

    scored.sort(key=lambda item: item[0], reverse=True)
    return scored


def _evaluate_scored_candidates(
    scored: list[tuple[float, int | None, dict[str, Any]]],
    margin_gap: float,
) -> tuple[bool, str | None]:
    if not scored:
        return False, "no_confident_match"
    top_score, top_diff, _ = scored[0]
    duration_ok = top_diff is None or top_diff <= 15

    is_ambiguous = False
    if len(scored) >= 2 and top_score >= 70.0:
        second_score = scored[1][0]
        is_tied = abs(top_score - second_score) < 0.5
        within_margin = (top_score - second_score) < margin_gap and second_score >= 70.0
        is_ambiguous = is_tied or within_margin

    if top_score < 70.0:
        return False, "no_confident_match"
    if not duration_ok:
        return False, "duration_mismatch"
    if is_ambiguous:
        return False, "ambiguous"
    return True, None


def match_youtube_track(
    search_fn: Callable[[str], list[dict[str, Any]]],
    artist: str,
    title: str,
    duration_ms: int | None = None,
    allow_live: bool = False,
    library_tracks: list[dict[str, Any]] | None = None,
    excluded_ids: set[str] | None = None,
    margin_gap: float = 8.0,
    skip_library_check: bool = False,
    custom_query: str | None = None,
) -> dict[str, Any]:
    """Search YouTube for a track and score candidates by title, duration, margin, and channel."""
    if not skip_library_check and library_tracks:
        existing = find_existing_library_track(library_tracks, artist, title)
        if existing is not None:
            return {
                "matched": False,
                "candidate": None,
                "score": 0.0,
                "candidates": [],
                "review_reason": "already_in_library",
                "existing_track_id": str(existing.get("id") or "") or None,
            }

    clean_title = strip_video_suffixes(title).strip() or title.strip()
    clean_artist = strip_video_suffixes(artist).strip() or artist.strip()
    base_expected = f"{clean_artist} {clean_title}".strip() or (custom_query or "").strip()
    expected_norm = normalize_text(base_expected)
    expected_title_lower = clean_title.lower()
    expected_sec = round(duration_ms / 1000.0) if duration_ms else None
    excluded_set = excluded_ids or set()

    if custom_query and custom_query.strip():
        queries = [custom_query.strip()]
    else:
        queries = build_search_query_variants(artist, title)

    merged_by_key: dict[str, dict[str, Any]] = {}
    scored: list[tuple[float, int | None, dict[str, Any]]] = []
    matched = False
    review_reason: str | None = "no_confident_match"

    for q in queries:
        batch = search_fn(q) or []
        for cand in batch:
            cand_id = str(cand.get("id") or "").strip()
            cand_url = str(cand.get("url") or "").strip()
            if (cand_id and cand_id in excluded_set) or (cand_url and cand_url in excluded_set):
                continue
            dedupe_key = cand_id or cand_url or f"{cand.get('channel', '')}:{cand.get('title', '')}"
            if dedupe_key not in merged_by_key:
                merged_by_key[dedupe_key] = cand

        if not merged_by_key:
            continue

        scored = _score_youtube_candidates(
            list(merged_by_key.values()),
            expected_norm=expected_norm,
            expected_title_lower=expected_title_lower,
            expected_sec=expected_sec,
            allow_live=allow_live,
        )
        matched, review_reason = _evaluate_scored_candidates(scored, margin_gap=margin_gap)
        if matched:
            break

    if not scored:
        return {
            "matched": False,
            "candidate": None,
            "score": 0.0,
            "candidates": [],
            "review_reason": "no_confident_match",
            "existing_track_id": None,
        }

    top_score = scored[0][0]
    top_3 = [
        {**item[2], "similarity": round(max(0.0, min(1.0, item[0] / 100.0)), 2)}
        for item in scored[:3]
    ]
    return {
        "matched": matched,
        "candidate": top_3[0] if matched else None,
        "score": round(top_score, 1),
        "candidates": top_3,
        "review_reason": None if matched else review_reason,
        "existing_track_id": None,
    }


def apply_track_selection(
    tracks: list[dict[str, Any]],
    include: list[int] | None = None,
    exclude: list[int] | None = None,
    track_range: tuple[int, int] | None = None,
) -> list[dict[str, Any]]:
    """Apply default / include / range / exclude selection flags on resolved tracks."""
    include_set = set(include) if include else None
    exclude_set = set(exclude) if exclude else set()
    has_regular = any(not t.get("is_bonus") and not t.get("in_library") for t in tracks)

    updated: list[dict[str, Any]] = []
    for idx, tr in enumerate(tracks, start=1):
        pos = int(tr.get("position") or idx)
        in_lib = bool(tr.get("in_library"))
        is_bonus = bool(tr.get("is_bonus"))

        if include_set is not None:
            selected = pos in include_set
        elif track_range is not None:
            start, end = track_range
            selected = (start <= pos <= end) and not in_lib
        else:
            selected = not in_lib and (not is_bonus or not has_regular)

        if pos in exclude_set:
            selected = False

        updated.append({**tr, "selected": selected})
    return updated
