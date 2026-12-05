"""Deterministic mode + rule-based intent interpreter for tracks, albums, latest releases, and selection edits."""
from __future__ import annotations

import re
from typing import Literal

from pydantic import BaseModel, Field

from .rules import normalize_text


class IntentSlots(BaseModel):
    """Unified nullable slots shared by deterministic rules and optional local LLM."""

    track: str | None = None
    album: str | None = None
    artist: str | None = None
    count: int | None = None
    kind: Literal["tracks", "release"] | None = None
    include: list[int] | None = None
    exclude: list[int] | None = None
    range: tuple[int, int] | None = None


class IntentProposal(BaseModel):
    """Structured interpretation returned by the classifier (user validates before any download)."""

    intent: Literal["search_track", "download_album", "download_latest", "edit_selection", "other"]
    slots: IntentSlots
    source: Literal["mode", "rules", "llm", "default"]
    mode: Literal["track", "album", "latest"] | None = None
    inferred_slots: list[str] = Field(default_factory=list)
    needs_choice: list[str] = Field(default_factory=list)
    fallback_notice: str | None = None


_FILLER_PREFIX_RE = re.compile(
    r"^(?:i\s+want\s+to\s+download|please\s+download|quero\s+baixar|quero\s+ouvir|me\s+baixa|me\s+mostra|baixa|baixar|baixe|download|buscar|busca|procurar|procura|tocar|por\s+favor|pfv)(?:\s+|$)",
    re.IGNORECASE,
)
_ALBUM_PREFIX_RE = re.compile(
    r"^(?:todas?\s+(?:as\s+)?(?:m[uú]sicas|faixas)\s+(?:do|da|de)\s+)?(?:o\s+|a\s+)?(?:[aá]lbum|album|disco|ep|single)\s+",
    re.IGNORECASE,
)
_ALBUM_SPLIT_RE = re.compile(
    r"^(.+)\s+(?:da\s+banda|do\s+artista|dos|das|de|da|do|by|[-–—])\s+(.+)$",
    re.IGNORECASE,
)

# Selection edit rules (pt-BR + English)
_EXCLUDE_RE = re.compile(
    r"^(?:tira|remove|remover|exclui|excluir|sem)\s+(?:as?\s+|os?\s+|faixas?\s+|m[uú]sicas?\s+)?(.+)$",
    re.IGNORECASE,
)
_INCLUDE_RE = re.compile(
    r"^(?:inclui|incluir|adiciona|adicionar|coloca|bota|com)\s+(?:as?\s+|os?\s+|faixas?\s+)?(.+)$",
    re.IGNORECASE,
)
_RANGE_FIRST_RE = re.compile(
    r"^(?:s[oó]\s+(?:as?\s+)?|apenas\s+(?:as?\s+)?|only\s+(?:the\s+)?)?(?:(\d+)\s+primeiras?|primeiras?\s+(\d+)|first\s+(\d+)|faixas?\s+(\d+)\s*(?:a|at[eé]|-)\s*(\d+))$",
    re.IGNORECASE,
)

# Album + Latest rules (pt-BR + English)
_ALBUM_RULE_RE = re.compile(
    r"^(?:(?:quero\s+baixar|baixa|baixar|baixe|download)\s+)?(?:todas?\s+(?:as\s+)?m[uú]sicas\s+do\s+|todas?\s+(?:as\s+)?faixas\s+do\s+)?(?:o\s+)?(?:[aá]lbum|disco|album)\s+(.+?)(?:\s+(?:da\s+banda|do\s+artista|dos|das|de|da|do|by|[-–—])\s+(.+))?$",
    re.IGNORECASE,
)
_LATEST_N_RE = re.compile(
    r"^(?:(?:quero\s+baixar|baixa|baixar|baixe|download)\s+)?(?:as?\s+)?(?:[uú]ltimas?|latest|last)\s+(\d+)\s+(?:m[uú]sicas?|faixas?|tracks?|songs?)\s+(?:de|da|do|dos|das|by)\s+(.+)$",
    re.IGNORECASE,
)
_LATEST_SINGLE_RE = re.compile(
    r"^(?:(?:quero\s+baixar|baixa|baixar|baixe|download)\s+)?(?:a\s+|o\s+)?(?:[uú]ltim[ao]|latest|newest)\s+(?:m[uú]sica|faixa|lan[cç]amento|track|song|release)\s+(?:de|da|do|dos|das|by)\s+(.+)$",
    re.IGNORECASE,
)
_NEW_RELEASES_RE = re.compile(
    r"^(?:(?:quero\s+baixar|baixa|baixar|baixe|download)\s+)?(?:as?\s+|os?\s+)?(?:novas?|novidades|lan[cç]amentos?|new\s+(?:songs?|tracks?|releases?))\s+(?:de|da|do|dos|das|by)\s+(.+)$",
    re.IGNORECASE,
)


def _strip_fillers(text: str, strip_album_prefix: bool = False) -> str:
    cleaned = text.strip()
    while True:
        updated = _FILLER_PREFIX_RE.sub("", cleaned).strip()
        if strip_album_prefix:
            updated = _ALBUM_PREFIX_RE.sub("", updated).strip()
        if updated == cleaned:
            break
        cleaned = updated
    return cleaned


def parse_album_and_artist(raw: str) -> tuple[str, str | None]:
    """Strip album/action prefixes and split 'X do/da/de/by/- Y' into (album, artist)."""
    cleaned = _strip_fillers(raw, strip_album_prefix=True).strip("\"' ")
    match = _ALBUM_SPLIT_RE.match(cleaned)
    if match:
        album_part = _strip_fillers(match.group(1), strip_album_prefix=True).strip("\"' ")
        artist_part = match.group(2).strip("\"' ")
        if album_part and artist_part:
            return album_part, artist_part
    return cleaned, None


_parse_album_and_artist = parse_album_and_artist


def _extract_ints(text: str) -> list[int]:
    return [int(n) for n in re.findall(r"\d+", text) if int(n) > 0]


def _match_edit_selection(text: str) -> IntentProposal | None:
    stripped = text.strip()
    m_range = _RANGE_FIRST_RE.match(stripped)
    if m_range:
        g1, g2, g3, g4, g5 = m_range.groups()
        if g4 and g5:
            start, end = int(g4), int(g5)
            if start > end:
                start, end = end, start
            return IntentProposal(
                intent="edit_selection",
                slots=IntentSlots(range=(start, end)),
                source="rules",
            )
        count = int(g1 or g2 or g3)
        return IntentProposal(
            intent="edit_selection",
            slots=IntentSlots(range=(1, count)),
            source="rules",
        )

    m_excl = _EXCLUDE_RE.match(stripped)
    if m_excl:
        nums = _extract_ints(m_excl.group(1))
        if nums:
            return IntentProposal(
                intent="edit_selection",
                slots=IntentSlots(exclude=nums),
                source="rules",
            )

    m_incl = _INCLUDE_RE.match(stripped)
    if m_incl:
        tail = m_incl.group(1)
        nums = _extract_ints(tail)
        if nums:
            return IntentProposal(
                intent="edit_selection",
                slots=IntentSlots(include=nums),
                source="rules",
            )
    return None


_EDIT_PLAN_TOKENS = {
    "menos",
    "tirando",
    "exceto",
    "except",
    "sem",
    "pula",
    "skip",
    "metade",
    "ultima",
    "ultimas",
    "primeira",
    "primeiras",
    "todas",
    "so",
    "apenas",
    "only",
}
_COMPLEX_INTENT_TOKENS = {
    "disco",
    "cd",
    "ep",
    "album",
    "inteiro",
    "completo",
    "todas",
    "tudo",
    "faixas",
    "recem",
    "recente",
    "recent",
    "novo",
    "nova",
    "novas",
    "novos",
    "lancou",
    "lancamento",
    "lancamentos",
    "ultimo",
    "ultima",
    "ultimos",
    "ultimas",
    "latest",
    "newest",
    "dropped",
    "whole",
    "entire",
    "full",
    "discografia",
    "deluxe",
    "remaster",
    "exceto",
    "except",
    "menos",
    "tirando",
    "pula",
    "skip",
    "metade",
}
_CONVERSATIONAL_TRIGGERS = (
    "bota",
    "coloca",
    "pega",
    "manda",
    "queria",
    "gostaria",
    "pode",
    "consegue",
    "aquele",
    "aquela",
    "me traz",
    "me passa",
    "get me",
    "grab",
    "give me",
    "i want",
    "can you",
)


def is_plausible_plain_track_search(text: str, has_active_plan: bool = False) -> bool:
    """Return True when text looks like a plain track query or empty input (skip optional LLM)."""
    norm = normalize_text(text)
    if not norm:
        return True
    words = norm.split()
    word_set = set(words)

    if has_active_plan and ((word_set & _EDIT_PLAN_TOKENS) or any(ch.isdigit() for ch in norm)):
        return False

    if word_set & _COMPLEX_INTENT_TOKENS:
        return False

    if len(words) >= 6 and any(phrase in norm for phrase in _CONVERSATIONAL_TRIGGERS):
        return False

    return True


def parse_intent(
    text: str,
    mode: Literal["track", "album", "latest"] | None = None,
    has_active_plan: bool = False,
) -> IntentProposal:
    """Classify user text via explicit mode -> deterministic rules -> default track search."""
    raw = text.strip()
    if not raw:
        return IntentProposal(intent="other", slots=IntentSlots(), source="default", mode=mode)

    # (a) Explicit mode chips under the message field
    if mode == "album":
        album, artist = parse_album_and_artist(raw)
        needs = [] if artist else ["artist"]
        return IntentProposal(
            intent="download_album",
            slots=IntentSlots(album=album or None, artist=artist),
            source="mode",
            mode=mode,
            needs_choice=needs,
        )

    if mode == "latest":
        cleaned = _strip_fillers(raw)
        nums = _extract_ints(cleaned)
        artist = re.sub(r"^\d+\s+", "", cleaned).strip()
        if nums and nums[0] > 1:
            return IntentProposal(
                intent="download_latest",
                slots=IntentSlots(artist=artist or cleaned, count=nums[0], kind="tracks"),
                source="mode",
                mode=mode,
            )
        return IntentProposal(
            intent="download_latest",
            slots=IntentSlots(artist=artist or cleaned, count=1, kind="release"),
            source="mode",
            mode=mode,
            inferred_slots=["kind"],
            needs_choice=["kind"],
        )

    if mode == "track":
        cleaned = _strip_fillers(raw)
        if not cleaned:
            return IntentProposal(
                intent="other",
                slots=IntentSlots(track=None),
                source="mode",
                mode=mode,
                needs_choice=["query"],
            )
        return IntentProposal(
            intent="search_track",
            slots=IntentSlots(track=cleaned),
            source="mode",
            mode=mode,
        )

    # (b) Deterministic rule table
    if has_active_plan:
        edit = _match_edit_selection(raw)
        if edit is not None:
            edit.mode = mode
            return edit

    m_album = _ALBUM_RULE_RE.match(raw)
    if m_album:
        album_part = (m_album.group(1) or "").strip("\"' ")
        artist_part = (m_album.group(2) or "").strip("\"' ") or None
        needs = [] if artist_part else ["artist"]
        return IntentProposal(
            intent="download_album",
            slots=IntentSlots(album=album_part or None, artist=artist_part),
            source="rules",
            mode=mode,
            needs_choice=needs,
        )

    m_latest_n = _LATEST_N_RE.match(raw)
    if m_latest_n:
        count = max(1, int(m_latest_n.group(1)))
        artist_part = m_latest_n.group(2).strip("\"' ")
        return IntentProposal(
            intent="download_latest",
            slots=IntentSlots(artist=artist_part, count=count, kind="tracks"),
            source="rules",
            mode=mode,
        )

    m_latest_single = _LATEST_SINGLE_RE.match(raw)
    if m_latest_single:
        artist_part = m_latest_single.group(1).strip("\"' ")
        return IntentProposal(
            intent="download_latest",
            slots=IntentSlots(artist=artist_part, count=1, kind="release"),
            source="rules",
            mode=mode,
            inferred_slots=["kind"],
            needs_choice=["kind"],
        )

    m_new = _NEW_RELEASES_RE.match(raw)
    if m_new:
        artist_part = m_new.group(1).strip("\"' ")
        return IntentProposal(
            intent="download_latest",
            slots=IntentSlots(artist=artist_part, count=5, kind="tracks"),
            source="rules",
            mode=mode,
            inferred_slots=["count", "kind"],
        )

    # (c) Default: plain track search with filler stripping
    cleaned = _strip_fillers(raw)
    if not cleaned:
        return IntentProposal(
            intent="other",
            slots=IntentSlots(track=None),
            source="default",
            mode=mode,
            needs_choice=["query"],
        )
    return IntentProposal(
        intent="search_track",
        slots=IntentSlots(track=cleaned),
        source="default",
        mode=mode,
    )
