"""Deterministic mode + rule-based intent interpreter for tracks, albums, latest releases, and selection edits."""
from __future__ import annotations

from collections.abc import Sequence
import re
from typing import Any, Literal

from pydantic import BaseModel, Field, model_validator
from rapidfuzz import fuzz

from .rules import normalize_text


class IntentSlots(BaseModel):
    """Unified nullable slots shared by deterministic rules and optional local LLM."""

    track: str | None = None
    tracks: list[str] | None = None
    album: str | None = None
    artist: str | None = None
    count: int | None = None
    kind: Literal["tracks", "release", "albums"] | None = None
    include: list[int] | None = None
    exclude: list[int] | None = None
    range: tuple[int, int] | None = None


class ClarificationOption(BaseModel):
    """Disambiguation option proposed when a user query may mean one song or multiple."""

    id: str
    label: str
    intent: Literal["search_track", "download_tracks", "download_album", "download_latest"]
    query: str | None = None
    tracks: list[str] | None = None
    artist: str | None = None
    album: str | None = None
    kind: Literal["tracks", "release", "albums"] | None = None
    count: int | None = None


class IntentProposal(BaseModel):
    """Structured interpretation returned by the classifier (user validates before any download)."""

    intent: Literal[
        "search_track",
        "download_tracks",
        "download_album",
        "download_latest",
        "edit_selection",
        "other",
    ]
    slots: IntentSlots
    source: Literal["mode", "rules", "llm", "default"]
    mode: Literal["track", "album", "latest"] | None = None
    inferred_slots: list[str] = Field(default_factory=list)
    needs_choice: list[str] = Field(default_factory=list)
    clarification: str | None = None
    clarification_options: list[ClarificationOption] = Field(default_factory=list)
    clarification_type: Literal["latest_kind"] | None = None
    fallback_notice: str | None = None
    fallback_source: Literal["youtube_top3"] | None = None
    fallback_candidates: list[dict[str, Any]] | None = None
    catalog_artist_match: str | None = None
    reasoning: str | None = None
    reasoning_duration_ms: int | None = None

    @model_validator(mode="after")
    def validate_latest_kind_clarification(self) -> "IntentProposal":
        if self.clarification_type != "latest_kind":
            return self
        expected = [("latest_tracks", "Músicas", "tracks"), ("latest_albums", "Álbum", "albums")]
        if (
            self.intent != "download_latest"
            or self.slots.kind is not None
            or len(self.clarification_options) != 2
            or not self.clarification
        ):
            raise ValueError("latest_kind clarification requires an ambiguous download_latest proposal and exactly two options")
        for option, (option_id, label, kind) in zip(self.clarification_options, expected, strict=True):
            if (
                option.id != option_id
                or option.label != label
                or option.intent != "download_latest"
                or option.kind != kind
                or option.artist != self.slots.artist
                or option.count != self.slots.count
                or option.query is not None
                or option.tracks is not None
                or option.album is not None
            ):
                raise ValueError("latest_kind clarification options must be the exact tracks/albums choices with matching artist/count")
        return self


def explain_intent(proposal: IntentProposal, language: str) -> list[str]:
    """Return one short deterministic narrative based on resolved intent data."""
    english = language.strip().lower().split("-")[0] == "en"
    slots = proposal.slots
    intent_labels = {
        "search_track": ("Você pediu para buscar uma música", "You asked me to find a track"),
        "download_tracks": ("Você pediu para baixar músicas", "You asked me to download tracks"),
        "download_album": ("Você pediu para baixar um álbum", "You asked me to download an album"),
        "download_latest": ("Você pediu para buscar lançamentos recentes", "You asked me to find recent releases"),
        "edit_selection": ("Você pediu para editar a seleção", "You asked me to edit the selection"),
        "other": ("Não identifiquei um tipo de pedido específico", "I could not identify a specific request type"),
    }
    joiner = " e " if not english else " and "
    sentences = [intent_labels[proposal.intent][1 if english else 0] + "."]

    if slots.track and not slots.artist:
        if proposal.catalog_artist_match:
            sentences.append(
                (f'Você escreveu “{slots.track}” sem informar artista; o catálogo também encontrou o artista “{proposal.catalog_artist_match}”. Quer ver os lançamentos dele ou buscar pelo título como escrito?'
                 if not english else
                 f'You entered “{slots.track}” without an artist; the catalog also found the artist “{proposal.catalog_artist_match}”. Would you like its releases or a search for the title as written?')
            )
        else:
            sentences.append(
                (f'Não encontrei um artista separado, então vou buscar só pelo título “{slots.track}”.'
                 if not english else
                 f'I did not find a separate artist, so I will search by the title “{slots.track}” only.')
            )
    else:
        understood = []
        if slots.artist:
            understood.append(f'{"artista" if not english else "artist"} “{slots.artist}”')
        if slots.track:
            understood.append(f'{"música" if not english else "track"} “{slots.track}”')
        if slots.album:
            understood.append(f'{"álbum" if not english else "album"} “{slots.album}”')
        if understood:
            sentences.append(("Entendi " if not english else "I understood ") + joiner.join(understood) + ".")

    details = []
    if slots.count is not None:
        details.append(f'{"quantidade" if not english else "quantity"} {slots.count}')
    if slots.kind is not None:
        kind_labels = {
            "tracks": "músicas" if not english else "tracks",
            "release": "lançamento" if not english else "release",
            "albums": "álbuns" if not english else "albums",
        }
        details.append(f'{"do tipo" if not english else "of type"} {kind_labels[slots.kind]}')
    elif proposal.intent == "download_latest" and not proposal.clarification:
        sentences.append("Ainda preciso saber se você quer músicas ou álbuns." if not english else "I still need to know whether you want tracks or albums.")
    if slots.include:
        details.append(f'{"incluindo as faixas" if not english else "including tracks"} {", ".join(map(str, slots.include))}')
    if slots.exclude:
        details.append(f'{"excluindo as faixas" if not english else "excluding tracks"} {", ".join(map(str, slots.exclude))}')
    if slots.range:
        start, end = slots.range
        details.append(f'{"da faixa" if not english else "from track"} {start} {"à" if not english else "to"} {end}')
    if slots.tracks:
        track_names = ", ".join(f'“{track}”' for track in slots.tracks if track.strip())
        if track_names:
            details.append(f'{"as faixas" if not english else "the tracks"} {track_names}')
    if details:
        sentences.append(("Você especificou " if not english else "You specified ") + joiner.join(details) + ".")
    if proposal.clarification and not proposal.catalog_artist_match:
        question = proposal.clarification.strip()
        if english:
            if proposal.intent == "download_latest" and slots.kind is None:
                question = "Do you want the latest tracks or the latest albums?"
            elif proposal.catalog_artist_match:
                question = f'The catalog also found the similar artist “{proposal.catalog_artist_match}”. Would you like to see releases or search the title as written?'
        sentences.append(("A pergunta é: " if not english else "The question is: ") + question)
    return [" ".join(sentences[:5])]


_FILLER_PREFIX_RE = re.compile(
    r"^(?:i\s+want\s+to\s+download|please\s+download|quero\s+baixar|quero\s+ouvir|me\s+baixa|me\s+mostra|baixa|baixar|baixe|download|buscar|busca|procurar|procura|tocar|por\s+favor|pfv)(?:\s+|$)",
    re.IGNORECASE,
)
_ALBUM_PREFIX_RE = re.compile(
    r"^(?:todas?\s+(?:as\s+)?(?:m[uú]sicas|faixas)\s+(?:do|da|de)\s+)?(?:o\s+|a\s+)?(?:[aá]lbum|album|disco|ep|single)\s+",
    re.IGNORECASE,
)
_LIST_FILLER_PREFIX_RE = re.compile(
    r"^(?:(?:todas?\s+)?(?:as\s+)?(?:m[uú]sicas|faixas)|essas\s+(?:m[uú]sicas|faixas)|(?:the\s+|these\s+)?(?:songs|tracks))(?:\s*:\s*|\s+)",
    re.IGNORECASE,
)
_ALBUM_SPLIT_RE = re.compile(
    r"^(.+)\s+(?:da\s+banda|do\s+artista|dos|das|de|da|do|by|[-–—])\s+(.+)$",
    re.IGNORECASE,
)

# Protected single-song / artist phrases containing 'and' / 'e' / '&' / ',' that must not be split
_PROTECTED_PHRASE_PATTERNS = (
    r"bruce\s+springsteen\s+(?:and|&)\s+the\s+e\s+street\s+band",
    r"nick\s+cave\s+(?:and|&)\s+the\s+bad\s+seeds",
    r"tom\s+petty\s+(?:and|&)\s+the\s+heartbreakers",
    r"bob\s+marley\s+(?:and|&)\s+the\s+wailers",
    r"florence\s+(?:and|&|\+)\s+the\s+machine",
    r"huey\s+lewis\s+(?:and|&)\s+the\s+news",
    r"echo\s+(?:and|&)\s+the\s+bunnymen",
    r"zez[eé]\s+di\s+camargo\s+e\s+luciano",
    r"crosby,?\s+stills,?\s+nash\s+(?:and|&)\s+young",
    r"emerson,?\s+lake\s+(?:and|&)\s+palmer",
    r"blood,?\s+sweat\s+(?:and|&)\s+tears",
    r"peter,?\s+paul\s+(?:and|&)\s+mary",
    r"earth,?\s+wind\s+(?:and|&)\s+fire",
    r"crosby,?\s+stills\s+(?:and|&)\s+nash",
    r"angus\s+(?:and|&)\s+julia\s+stone",
    r"milion[aá]rio\s+e\s+jos[eé]\s+rico",
    r"chit[aã]ozinho\s+e\s+xoror[oó]",
    r"ike\s+(?:and|&)\s+tina\s+turner",
    r"simon\s+(?:and|&)\s+garfunkel",
    r"kool\s+(?:and|&)\s+the\s+gang",
    r"belle\s+(?:and|&)\s+sebastian",
    r"claudinho\s+e\s+buchecha",
    r"fernando\s+e\s+sorocaba",
    r"henrique\s+e\s+juliano",
    r"pride\s+(?:and|&)\s+prejudice",
    r"young\s+(?:and|&)\s+beautiful",
    r"smoke\s+(?:and|&)\s+mirrors",
    r"leandro\s+e\s+leonardo",
    r"maiara\s+e\s+mara[ií]sa",
    r"eduardo\s+e\s+m[oô]nica",
    r"mumford\s+(?:and|&)\s+sons",
    r"fast\s+(?:and|&)\s+furious",
    r"flesh\s+(?:and|&)\s+blood",
    r"rhythm\s+(?:and|&)\s+blues",
    r"salt\s+(?:and|&)\s+pepper",
    r"bread\s+(?:and|&)\s+butter",
    r"brooks\s+(?:and|&)\s+dunn",
    r"matheus\s+e\s+kauan",
    r"simone\s+e\s+simaria",
    r"bruno\s+e\s+marrone",
    r"jorge\s+e\s+mateus",
    r"tonico\s+e\s+tinoco",
    r"garota\s+de\s+ipanema",
    r"aquarela\s+do\s+brasil",
    r"chega\s+de\s+saudade",
    r"[aá]guas\s+de\s+mar[cç]o",
    r"faroeste\s+caboclo",
    r"tempo\s+e\s+espa[cç]o",
    r"alma\s+e\s+cora[cç][aã]o",
    r"guns\s+(?:and|&)\s+roses",
    r"rock\s+(?:and|&|'n')\s+roll",
    r"hall\s+(?:and|&)\s+oates",
    r"tegan\s+(?:and|&)\s+sara",
    r"sonny\s+(?:and|&)\s+cher",
    r"iron\s+(?:and|&)\s+wine",
    r"hide\s+(?:and|&)\s+seek",
    r"black\s+(?:and|&)\s+white",
    r"day\s+(?:and|&)\s+night",
    r"life\s+(?:and|&)\s+death",
    r"fire\s+(?:and|&)\s+ice",
    r"love\s+(?:and|&)\s+hate",
    r"back\s+(?:and|&)\s+forth",
    r"peace\s+(?:and|&)\s+love",
    r"heart\s+(?:and|&)\s+soul",
    r"body\s+(?:and|&)\s+soul",
    r"cat\s+(?:and|&)\s+mouse",
    r"here\s+(?:and|&)\s+there",
    r"now\s+(?:and|&)\s+then",
    r"sandy\s+e\s+j[uú]nior",
    r"victor\s+e\s+l[eé]o",
    r"romeu\s+e\s+julieta",
    r"pais\s+e\s+filhos",
    r"fogo\s+e\s+paix[aã]o",
    r"branco\s+e\s+preto",
    r"preto\s+e\s+branco",
    r"carne\s+e\s+osso",
    r"noite\s+e\s+dia",
    r"vida\s+e\s+morte",
    r"p[aã]o\s+e\s+circo",
    r"paz\s+e\s+amor",
    r"sol\s+e\s+chuva",
    r"c[eé]u\s+e\s+mar",
    r"amor\s+e\s+f[eé]",
    r"sam\s+(?:and|&)\s+dave",
    r"she\s+(?:and|&)\s+him",
    r"tom\s+(?:and|&)\s+jerry",
    r"up\s+(?:and|&)\s+down",
    r"you\s+(?:and|&)\s+i",
    r"me\s+(?:and|&)\s+you",
    r"to\s+(?:and|&)\s+fro",
    r"in\s+(?:and|&)\s+out",
    r"up\s+(?:and|&)\s+out",
)
_PROTECTED_PHRASE_RE = re.compile(
    r"\b(?:" + "|".join(_PROTECTED_PHRASE_PATTERNS) + r")\b",
    re.IGNORECASE,
)
_GENERIC_LIST_LABELS = {"musicas", "faixas", "tracks", "songs", "lista", "list"}
_SINGLE_SIDE_STOPWORDS = {
    "a",
    "o",
    "as",
    "os",
    "um",
    "uma",
    "uns",
    "umas",
    "e",
    "ou",
    "de",
    "da",
    "do",
    "das",
    "dos",
    "em",
    "na",
    "no",
    "nas",
    "nos",
    "com",
    "sem",
    "por",
    "para",
    "pra",
    "pro",
    "ao",
    "aos",
    "the",
    "an",
    "and",
    "or",
    "of",
    "in",
    "on",
    "at",
    "to",
    "for",
    "by",
    "with",
    "from",
    "me",
    "my",
    "i",
    "you",
    "eu",
    "tu",
    "vc",
    "ele",
    "ela",
    "se",
    "te",
    "it",
    "is",
    "be",
    "am",
    "are",
}
_NON_MULTI_TRACK_TOKENS = {
    "disco",
    "cd",
    "ep",
    "album",
    "inteiro",
    "completo",
    "discografia",
    "lancou",
    "lancamento",
    "lancamentos",
    "ultimo",
    "ultima",
    "ultimos",
    "ultimas",
    "latest",
    "newest",
    "whole",
    "entire",
    "exceto",
    "except",
    "menos",
    "tirando",
    "pulando",
    "pula",
    "skip",
    "metade",
}
_NUMERIC_ITEM_RE = re.compile(r"^(?:(?:a|o|as|os|the|faixa|track)\s+)?\d{1,2}$", re.IGNORECASE)
_CONJUNCTION_SPLIT_RE = re.compile(r"(\s+(?:and|e|&)\s+)", re.IGNORECASE)
_TRAILING_SHARED_ARTIST_RE = re.compile(
    r"^(.+?)\s+(?:do\s+artista|da\s+banda|dos|das|do|da|de|by)\s+(.+)$",
    re.IGNORECASE,
)
_LEADING_ARTIST_COLON_RE = re.compile(r"^([^:;\n,]{2,60}):(?!//)\s*(.+)$")
_DASH_SPLIT_RE = re.compile(r"^(.+?)\s+[-–—]\s+(.+)$")
_HAS_DASH_RE = re.compile(r"\s[-–—]\s")
_URL_RE = re.compile(r"https?://", re.IGNORECASE)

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
_LATEST_ALBUMS_RE = re.compile(
    r"^(?:(?:quero\s+(?:baixar|ver|ouvir)|me\s+mostra|mostra(?:r)?|baixa|baixar|baixe|download|buscar|busca|procurar|procura)\s+)?(?:os?\s+)?(?:[uú]ltimos|latest|last)\s+(?:(\d+)\s+)?(?:[aá]lbuns|albums|discos?|eps?)\s+(?:de|da|do|dos|das|by)\s+(.+)$",
    re.IGNORECASE,
)
_LATEST_MODE_ALBUMS_RE = re.compile(
    r"\b(?:[aá]lbum|[aá]lbuns|album|albuns|discos?|eps?)\b",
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
_LATEST_GENERIC_RE = re.compile(
    r"^(?:(?:quero\s+(?:baixar|ver|ouvir)|me\s+mostra|mostra(?:r)?|baixa|baixar|baixe|download|buscar|busca|procurar|procura)\s+)?(?:latest|newest|last|recent|most\s+recent|recentes?|[uú]ltimos?)\s+(?:(\d{1,2})\s+)?(?:releases?|launches?|lan[cç]amentos?|novidades)?\s*(?:de|da|do|dos|das|from|by)?\s*(.*)$",
    re.IGNORECASE,
)
_LATEST_TRACK_CUE_RE = re.compile(r"\b(?:m[uú]sicas?|faixas?|tracks?|songs?)\b", re.IGNORECASE)
_LATEST_ALBUM_CUE_RE = re.compile(r"\b(?:[aá]lbuns?|albums?|discos?|discs?|eps?)\b", re.IGNORECASE)
_LATEST_COUNT_RE = re.compile(
    r"\b(?:[uú]ltim[oa]s?|latest|newest|last|recent|recentes?|lan[cç]amentos?|releases?)\s+(\d{1,2})\b|\b(\d{1,2})\s+(?:[uú]ltim[oa]s?|latest|last|recentes?)\b",
    re.IGNORECASE,
)


def latest_kind_from_text(text: str) -> Literal["tracks", "albums"] | None:
    """Resolve latest kind only from an explicit songs/tracks or album word."""
    has_tracks = bool(_LATEST_TRACK_CUE_RE.search(text))
    has_albums = bool(_LATEST_ALBUM_CUE_RE.search(text))
    if has_tracks == has_albums:
        return None
    return "tracks" if has_tracks else "albums"


def _latest_count_from_text(text: str) -> int | None:
    match = _LATEST_COUNT_RE.search(text)
    if not match:
        match = _LATEST_ALBUMS_RE.match(text) or _LATEST_N_RE.match(text)
        value = match.group(1) if match else None
        if value is None:
            leading_count = re.match(r"^\s*(\d{1,2})\s+", text)
            value = leading_count.group(1) if leading_count else None
    else:
        value = match.group(1) or match.group(2)
    return max(1, int(value)) if value else None


def _latest_artist_from_text(text: str) -> str | None:
    for pattern in (_LATEST_ALBUMS_RE, _LATEST_N_RE, _LATEST_SINGLE_RE, _NEW_RELEASES_RE):
        match = pattern.match(text.strip())
        if match:
            value = match.group(match.lastindex or 1)
            if value and value.strip():
                return value.strip().strip("\\\"'")
    generic = _LATEST_GENERIC_RE.match(text.strip())
    if generic:
        return (generic.group(2) or "").strip().strip("\\\"'") or None
    return None


def strip_fillers(text: str, strip_album_prefix: bool = False) -> str:
    """Strip common command/filler prefixes from user text."""
    return _strip_fillers(text, strip_album_prefix=strip_album_prefix)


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


def _restore_placeholders(text: str, placeholders: dict[str, str]) -> str:
    out = text
    for token, original in placeholders.items():
        out = out.replace(token, original)
    return out


def _is_short_stopword_side(side: str, placeholders: dict[str, str]) -> bool:
    restored = _restore_placeholders(side, placeholders).strip(" \"'.,")
    if not restored:
        return True
    if _NUMERIC_ITEM_RE.match(restored):
        return True
    words = restored.split()
    if len(words) != 1:
        return False
    norm = normalize_text(words[0])
    return not norm or norm in _SINGLE_SIDE_STOPWORDS


def _split_conjunctions(segment: str, placeholders: dict[str, str]) -> list[str]:
    parts = _CONJUNCTION_SPLIT_RE.split(segment)
    if len(parts) == 1:
        return [segment]
    out: list[str] = []
    current = parts[0]
    idx = 1
    while idx < len(parts):
        delim = parts[idx]
        nxt = parts[idx + 1] if idx + 1 < len(parts) else ""
        if _is_short_stopword_side(current, placeholders) or _is_short_stopword_side(
            nxt, placeholders
        ):
            current = f"{current}{delim}{nxt}"
        else:
            out.append(current)
            current = nxt
        idx += 2
    out.append(current)
    return out


def _is_invalid_inferred_artist(candidate: str) -> bool:
    norm = normalize_text(candidate)
    if not norm:
        return True
    if _NUMERIC_ITEM_RE.match(candidate.strip()):
        return True
    words = norm.split()
    if not words:
        return True
    return all(w in _SINGLE_SIDE_STOPWORDS or w.isdigit() for w in words)


def _match_known_artist_prefix_or_suffix(
    restored_segments: list[str], known_artists: Sequence[str]
) -> tuple[list[str], str] | None:
    if len(restored_segments) < 2:
        return None
    norm_known: list[str] = []
    seen_known: set[str] = set()
    for artist in known_artists:
        if not isinstance(artist, str):
            continue
        na = normalize_text(artist)
        if len(na) >= 2 and na not in seen_known:
            seen_known.add(na)
            norm_known.append(na)
    if not norm_known:
        return None
    norm_known.sort(key=len, reverse=True)

    prefix_match: tuple[int, str, str] | None = None
    first = restored_segments[0]
    if not _HAS_DASH_RE.search(first):
        first_words = first.split()
        norm_first = normalize_text(first)
        for na in norm_known:
            if not norm_first.startswith(na + " "):
                continue
            for idx in range(1, len(first_words)):
                if normalize_text(" ".join(first_words[:idx])) == na:
                    cand_artist = " ".join(first_words[:idx]).strip(" \"'")
                    first_title = " ".join(first_words[idx:]).strip(" \"'")
                    if cand_artist and first_title:
                        prefix_match = (len(na), cand_artist, first_title)
                    break
            if prefix_match is not None:
                break

    suffix_match: tuple[int, str, str] | None = None
    last = restored_segments[-1]
    if not _HAS_DASH_RE.search(last):
        last_words = last.split()
        norm_last = normalize_text(last)
        for na in norm_known:
            if not norm_last.endswith(" " + na):
                continue
            for idx in range(1, len(last_words)):
                if normalize_text(" ".join(last_words[idx:])) == na:
                    cand_artist = " ".join(last_words[idx:]).strip(" \"'")
                    last_title = " ".join(last_words[:idx]).strip(" \"'")
                    if cand_artist and last_title:
                        suffix_match = (len(na), cand_artist, last_title)
                    break
            if suffix_match is not None:
                break

    if prefix_match is None and suffix_match is None:
        return None

    if prefix_match is not None and (
        suffix_match is None or prefix_match[0] >= suffix_match[0]
    ):
        _, shared_artist, first_title = prefix_match
        resolved = [f"{shared_artist} - {first_title}"]
        for seg in restored_segments[1:]:
            resolved.append(seg if _HAS_DASH_RE.search(seg) else f"{shared_artist} - {seg}")
        return resolved, shared_artist

    assert suffix_match is not None
    _, shared_artist, last_title = suffix_match
    resolved = [
        seg if _HAS_DASH_RE.search(seg) else f"{shared_artist} - {seg}"
        for seg in restored_segments[:-1]
    ]
    resolved.append(f"{shared_artist} - {last_title}")
    return resolved, shared_artist


def _infer_asymmetric_shared_artist(
    restored_segments: list[str],
) -> tuple[list[str], str] | None:
    if len(restored_segments) < 2:
        return None
    if any(_HAS_DASH_RE.search(seg) for seg in restored_segments):
        return None

    first_words = restored_segments[0].split()
    rest_lens = [len(seg.split()) for seg in restored_segments[1:]]
    if (
        rest_lens
        and all(1 <= ln <= 2 for ln in rest_lens)
        and (len(first_words) >= 3 or len(restored_segments) >= 3)
    ):
        k = max(rest_lens)
        prefix_len = len(first_words) - k
        if 1 <= prefix_len <= 4:
            shared_artist = " ".join(first_words[:prefix_len]).strip(" \"'")
            first_title = " ".join(first_words[prefix_len:]).strip(" \"'")
            if (
                shared_artist
                and first_title
                and not _is_invalid_inferred_artist(shared_artist)
            ):
                resolved = [f"{shared_artist} - {first_title}"]
                for seg in restored_segments[1:]:
                    resolved.append(f"{shared_artist} - {seg}")
                return resolved, shared_artist

    last_words = restored_segments[-1].split()
    earlier_lens = [len(seg.split()) for seg in restored_segments[:-1]]
    if (
        earlier_lens
        and all(1 <= ln <= 2 for ln in earlier_lens)
        and (len(last_words) >= 3 or len(restored_segments) >= 3)
    ):
        k = max(earlier_lens)
        suffix_len = len(last_words) - k
        if 1 <= suffix_len <= 4:
            shared_artist = " ".join(last_words[k:]).strip(" \"'")
            last_title = " ".join(last_words[:k]).strip(" \"'")
            if (
                shared_artist
                and last_title
                and not _is_invalid_inferred_artist(shared_artist)
            ):
                resolved = [f"{shared_artist} - {seg}" for seg in restored_segments[:-1]]
                resolved.append(f"{shared_artist} - {last_title}")
                return resolved, shared_artist

    return None


def _extract_multi_track_queries_with_meta(
    raw_text: str, known_artists: Sequence[str] | None = None
) -> tuple[list[str] | None, str | None, bool]:
    """Deterministically parse multi-track queries with shared-artist inference and false-split protection."""
    cleaned = _strip_fillers(raw_text)
    if not cleaned:
        return None, None, False
    while True:
        updated = _LIST_FILLER_PREFIX_RE.sub("", cleaned).strip()
        if updated == cleaned:
            break
        cleaned = updated
    if not cleaned:
        return None, None, False

    # Do not split URLs
    if _URL_RE.search(cleaned) and not re.search(r"[;\n,]", cleaned):
        return None, None, False

    # Do not hijack album / latest / selection-edit requests into multi-track
    if set(normalize_text(cleaned).split()) & _NON_MULTI_TRACK_TOKENS:
        return None, None, False

    # Pattern B1: leading shared artist via colon ("jbomb: near death and mark of the beast")
    leading_artist: str | None = None
    working = cleaned
    m_colon = _LEADING_ARTIST_COLON_RE.match(working)
    if m_colon:
        candidate_artist = m_colon.group(1).strip(" \"'")
        rest = m_colon.group(2).strip()
        if rest:
            if normalize_text(candidate_artist) in _GENERIC_LIST_LABELS:
                working = rest
            elif len(candidate_artist.split()) <= 5:
                leading_artist = candidate_artist
                working = rest

    # Mask protected single-song / artist phrases before splitting
    placeholders: dict[str, str] = {}

    def _mask(match: re.Match[str]) -> str:
        token = f"__UDECK_PROT_{len(placeholders)}__"
        placeholders[token] = match.group(0)
        return token

    masked = _PROTECTED_PHRASE_RE.sub(_mask, working)

    # First split on explicit punctuation/newline list separators
    coarse_parts = [p.strip() for p in re.split(r"[;\n,]+", masked) if p.strip()]
    if len(coarse_parts) > 1:
        coarse_parts = [
            re.sub(r"^(?:and|e|&)\s+", "", p, flags=re.IGNORECASE).strip()
            if idx > 0
            else p
            for idx, p in enumerate(coarse_parts)
        ]
        coarse_parts = [p for p in coarse_parts if p]

    # Then split each piece on conjunctions ('and', 'e', '&') unless false-split guarded
    segments: list[str] = []
    for piece in coarse_parts:
        for sub in _split_conjunctions(piece, placeholders):
            sub_clean = sub.strip(" \"'")
            if sub_clean:
                segments.append(sub_clean)

    if len(segments) < 2:
        return None, None, False

    # Propagate shared artist
    resolved: list[str] = []
    shared_artist_out: str | None = None
    artist_inferred = False

    if leading_artist:
        shared_artist_out = leading_artist
        for seg in segments:
            item = _restore_placeholders(seg, placeholders).strip(" \"'")
            if not item:
                continue
            if _HAS_DASH_RE.search(item):
                resolved.append(item)
            else:
                resolved.append(f"{leading_artist} - {item}")
    else:
        restored_segments = [
            _restore_placeholders(seg, placeholders).strip(" \"'")
            for seg in segments
        ]
        restored_segments = [seg for seg in restored_segments if seg]
        norm_known_set = (
            {normalize_text(a) for a in known_artists if isinstance(a, str) and len(normalize_text(a)) >= 2}
            if known_artists
            else set()
        )
        d1_candidate = (
            _match_known_artist_prefix_or_suffix(restored_segments, known_artists)
            if known_artists
            else None
        )

        # Pattern A: trailing shared artist ("X e Y do artista Z" / "X and Y by Z" / "Tempo Perdido e Pais e Filhos da Legião Urbana")
        trailing_match = _TRAILING_SHARED_ARTIST_RE.match(segments[-1])
        has_dash_earlier = any(
            _HAS_DASH_RE.search(_restore_placeholders(s, placeholders))
            for s in segments[:-1]
        )
        if trailing_match and not has_dash_earlier:
            last_song = _restore_placeholders(trailing_match.group(1), placeholders).strip(" \"'")
            shared_artist = _restore_placeholders(trailing_match.group(2), placeholders).strip(" \"'")
            if last_song and shared_artist:
                if d1_candidate is not None and normalize_text(shared_artist) not in norm_known_set:
                    resolved, shared_artist_out = d1_candidate
                    artist_inferred = False
                else:
                    shared_artist_out = shared_artist
                    for seg in segments[:-1]:
                        song = _restore_placeholders(seg, placeholders).strip(" \"'")
                        if song:
                            resolved.append(f"{shared_artist} - {song}")
                    resolved.append(f"{shared_artist} - {last_song}")

        # Pattern B2: leading shared artist with dash ("jbomb - near death, mark of the beast")
        if not resolved:
            first_restored = _restore_placeholders(segments[0], placeholders).strip(" \"'")
            lead_dash = _DASH_SPLIT_RE.match(first_restored)
            other_has_dash = any(
                _HAS_DASH_RE.search(_restore_placeholders(s, placeholders))
                for s in segments[1:]
            )
            if lead_dash and not other_has_dash:
                shared_artist = lead_dash.group(1).strip(" \"'")
                first_song = lead_dash.group(2).strip(" \"'")
                if shared_artist and first_song:
                    shared_artist_out = shared_artist
                    resolved.append(f"{shared_artist} - {first_song}")
                    for seg in segments[1:]:
                        song = _restore_placeholders(seg, placeholders).strip(" \"'")
                        if song:
                            resolved.append(f"{shared_artist} - {song}")

        # Pattern D1 & D2: shared-artist inference before independent track fallback
        if not resolved:
            if d1_candidate is not None:
                resolved, shared_artist_out = d1_candidate
                artist_inferred = False

            if not resolved:
                d2_match = _infer_asymmetric_shared_artist(restored_segments)
                if d2_match is not None:
                    resolved, shared_artist_out = d2_match
                    artist_inferred = True

        # Pattern C / independent track segments
        if not resolved:
            for seg in segments:
                item = _restore_placeholders(seg, placeholders).strip(" \"'")
                if item:
                    resolved.append(item)

    # Deduplicate preserving order
    deduped: list[str] = []
    seen: set[str] = set()
    for item in resolved:
        key = normalize_text(item)
        if key and key not in seen:
            seen.add(key)
            deduped.append(item)

    if len(deduped) < 2:
        return None, None, False
    return deduped, shared_artist_out, artist_inferred


def _extract_multi_track_queries(
    raw_text: str, known_artists: Sequence[str] | None = None
) -> list[str] | None:
    """Deterministically parse multi-track queries with shared-artist and false-split protection."""
    queries, _, _ = _extract_multi_track_queries_with_meta(
        raw_text, known_artists=known_artists
    )
    return queries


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
    known_artists: Sequence[str] | None = None,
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
        kind = latest_kind_from_text(raw)
        explicit_count = _latest_count_from_text(raw)
        if explicit_count is None:
            leading_count = re.match(r"^\s*(\d{1,2})\s+", raw)
            explicit_count = int(leading_count.group(1)) if leading_count else None
        count = explicit_count or 5
        artist = _latest_artist_from_text(raw)
        if artist is None:
            cleaned = _strip_fillers(raw)
            cleaned = re.sub(r"^\d{1,2}\s+", "", cleaned)
            artist = re.sub(
                r"^(?:(?:[uú]ltim[oa]s?|latest|newest|last|recent|recentes?)(?:\s+|$))?(?:(?:releases?|launches?|lan[cç]amentos?|novidades|m[uú]sicas?|faixas?|tracks?|songs?|[aá]lbuns?|albums?|discos?|eps?)(?:\s+|$))?(?:(?:de|da|do|dos|das|from|by)\s+)?",
                "",
                cleaned,
                flags=re.IGNORECASE,
            ).strip("\"' ") or None
            if artist:
                artist = re.sub(r"^\d{1,2}\s+", "", artist).strip() or None
        return IntentProposal(
            intent="download_latest",
            slots=IntentSlots(artist=artist, count=count, kind=kind),
            source="mode",
            mode=mode,
            inferred_slots=["count"] if explicit_count is None else [],
            needs_choice=[] if kind else ["kind"],
        )

    if mode == "track":
        multi_tracks, shared_artist, artist_inferred = _extract_multi_track_queries_with_meta(
            raw, known_artists=known_artists
        )
        if multi_tracks:
            return IntentProposal(
                intent="download_tracks",
                slots=IntentSlots(tracks=multi_tracks, artist=shared_artist),
                source="mode",
                mode=mode,
                inferred_slots=["artist"] if artist_inferred else [],
            )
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

    m_latest_albums = _LATEST_ALBUMS_RE.match(raw)
    if m_latest_albums:
        count = max(1, int(m_latest_albums.group(1))) if m_latest_albums.group(1) else 5
        artist_part = m_latest_albums.group(2).strip("\"' ")
        return IntentProposal(
            intent="download_latest",
            slots=IntentSlots(artist=artist_part, count=count, kind="albums"),
            source="rules",
            mode=mode,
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
        kind = latest_kind_from_text(raw)
        count = _latest_count_from_text(raw) or 5
        return IntentProposal(
            intent="download_latest",
            slots=IntentSlots(artist=artist_part, count=count, kind=kind),
            source="rules",
            mode=mode,
            inferred_slots=["count"] if _latest_count_from_text(raw) is None else [],
            needs_choice=[] if kind else ["kind"],
        )

    m_new = _NEW_RELEASES_RE.match(raw)
    if m_new:
        artist_part = m_new.group(1).strip("\"' ")
        return IntentProposal(
            intent="download_latest",
            slots=IntentSlots(artist=artist_part, count=5, kind=None),
            source="rules",
            mode=mode,
            inferred_slots=["count"],
            needs_choice=["kind"],
        )

    m_latest_generic = _LATEST_GENERIC_RE.match(raw)
    if m_latest_generic and m_latest_generic.group(2):
        count = int(m_latest_generic.group(1) or 5)
        return IntentProposal(
            intent="download_latest",
            slots=IntentSlots(
                artist=m_latest_generic.group(2).strip("\"' "),
                count=count,
                kind=latest_kind_from_text(raw),
            ),
            source="rules",
            mode=mode,
            inferred_slots=["count"] if m_latest_generic.group(1) is None else [],
            needs_choice=[] if latest_kind_from_text(raw) else ["kind"],
        )

    # (b.5) Deterministic multi-track list parsing (only after album/latest/edit rules fail to match)
    multi_tracks, shared_artist, artist_inferred = _extract_multi_track_queries_with_meta(
        raw, known_artists=known_artists
    )
    if multi_tracks:
        return IntentProposal(
            intent="download_tracks",
            slots=IntentSlots(tracks=multi_tracks, artist=shared_artist),
            source="rules",
            mode=mode,
            inferred_slots=["artist"] if artist_inferred else [],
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


def resolve_latest_kind_clarification(
    proposal: IntentProposal,
    text: str,
    *,
    mode: Literal["track", "album", "latest"] | None = None,
    artist_context: str | None = None,
) -> IntentProposal:
    """Apply deterministic latest-kind rules after merging any optional model result."""
    rules_proposal = parse_intent(text, mode=mode)
    if proposal.intent != "download_latest" and rules_proposal.intent != "download_latest":
        return proposal
    if proposal.intent != "download_latest":
        proposal = rules_proposal
    explicit_kind = latest_kind_from_text(text)
    if mode == "track":
        explicit_kind = "tracks"
    elif mode == "album":
        explicit_kind = "albums"

    artist = (
        rules_proposal.slots.artist
        or (artist_context.strip() if artist_context and artist_context.strip() else None)
        or proposal.slots.artist
    )
    # Preserve only a count stated by the user; models and inferred single-release
    # rules may supply 1, but the latest flow's default is five.
    count = _latest_count_from_text(text) or 5
    proposal.slots = proposal.slots.model_copy(
        update={"artist": artist, "count": count, "kind": explicit_kind}
    )

    if explicit_kind is not None:
        proposal.clarification = None
        proposal.clarification_options = []
        proposal.clarification_type = None
        proposal.needs_choice = [choice for choice in proposal.needs_choice if choice != "kind"]
        return IntentProposal.model_validate(proposal.model_dump())

    proposal.clarification = "Você quer as músicas mais recentes ou os álbuns mais recentes?"
    proposal.clarification_type = "latest_kind"
    proposal.clarification_options = [
        ClarificationOption(
            id="latest_tracks",
            label="Músicas",
            intent="download_latest",
            artist=artist,
            kind="tracks",
            count=count,
        ),
        ClarificationOption(
            id="latest_albums",
            label="Álbum",
            intent="download_latest",
            artist=artist,
            kind="albums",
            count=count,
        ),
    ]
    if "kind" not in proposal.needs_choice:
        proposal.needs_choice.append("kind")
    return IntentProposal.model_validate(proposal.model_dump())


_CLARIFIABLE_INTENTS = {"search_track", "download_tracks", "download_album", "download_latest"}
_HYBRID_SLOT_SIMILARITY_THRESHOLD = 0.65
_SINGLE_ENTITY_SEPARATORS = ("-", "–", "—", ":", ";", ",", "+", "\n")
_SINGLE_ENTITY_CONNECTOR_RE = re.compile(r"\s+(?:e|and)\s+", re.IGNORECASE)
_SINGLE_ENTITY_EXCLUDED_TOKENS = {
    "album",
    "albuns",
    "disco",
    "discos",
    "ep",
    "eps",
    "cd",
    "single",
    "singles",
    "discografia",
    "ultimo",
    "ultima",
    "ultimos",
    "ultimas",
    "latest",
    "newest",
    "last",
    "lancamento",
    "lancamentos",
    "lancou",
    "release",
    "releases",
    "novidade",
    "novidades",
    "novo",
    "nova",
    "novos",
    "novas",
    "recente",
    "recentes",
    "recent",
    "deluxe",
    "remaster",
    "remastered",
    "edition",
    "edicao",
    "anniversary",
    "expanded",
    "completo",
    "completa",
    "inteiro",
    "inteira",
    "whole",
    "entire",
    "full",
    "faixa",
    "faixas",
    "musica",
    "musicas",
    "track",
    "tracks",
    "song",
    "songs",
}


def is_single_entity_query(raw_text: str) -> bool:
    """Return True when cleaned query is 1-3 words with no separators, connectors, or album/latest keywords."""
    cleaned = _strip_fillers(raw_text).strip(" \"'")
    if not cleaned or _URL_RE.search(cleaned):
        return False
    if any(sep in cleaned for sep in _SINGLE_ENTITY_SEPARATORS):
        return False
    if _SINGLE_ENTITY_CONNECTOR_RE.search(cleaned):
        return False
    words = cleaned.split()
    if not (1 <= len(words) <= 3):
        return False
    if _NUMERIC_ITEM_RE.match(cleaned) or cleaned.isdigit():
        return False
    norm_tokens = set(normalize_text(cleaned).split())
    if not norm_tokens or (norm_tokens & _SINGLE_ENTITY_EXCLUDED_TOKENS):
        return False
    return True


def _extract_primary_slot_for_compare(proposal: IntentProposal, raw_text: str) -> str:
    if proposal.intent == "download_album":
        return normalize_text(proposal.slots.album or proposal.slots.track or "")
    if proposal.intent == "download_latest":
        return normalize_text(proposal.slots.artist or "")
    if proposal.intent == "download_tracks":
        artist_norm = normalize_text(proposal.slots.artist or "")
        parts: list[str] = []
        for item in proposal.slots.tracks or []:
            item_norm = normalize_text(item)
            if artist_norm and item_norm.startswith(f"{artist_norm} "):
                item_norm = item_norm[len(artist_norm) :].strip()
            if item_norm:
                parts.append(item_norm)
        return " ".join(parts)
    return normalize_text(proposal.slots.track or _strip_fillers(raw_text) or "")


def _proposal_to_clarification_option(
    opt_id: str,
    proposal: IntentProposal,
    raw_text: str,
) -> ClarificationOption | None:
    if proposal.intent == "search_track":
        base = (proposal.slots.track or _strip_fillers(raw_text) or raw_text).strip()
        if not base:
            return None
        artist = proposal.slots.artist
        query = (
            f"{artist} - {base}"
            if artist and normalize_text(artist) not in normalize_text(base)
            else base
        )
        return ClarificationOption(
            id=opt_id,
            label=f"Buscar música: {query}",
            intent="search_track",
            query=query,
            artist=artist,
        )

    if proposal.intent == "download_album":
        album = (proposal.slots.album or proposal.slots.track or "").strip()
        if not album:
            return None
        artist = proposal.slots.artist
        label = f"Baixar álbum: {album} — {artist}" if artist else f"Baixar álbum: {album}"
        return ClarificationOption(
            id=opt_id,
            label=label,
            intent="download_album",
            album=album,
            artist=artist,
        )

    if proposal.intent == "download_latest":
        artist = (proposal.slots.artist or "").strip()
        if not artist:
            return None
        kind = proposal.slots.kind
        count = proposal.slots.count
        if kind == "albums":
            label = (
                f"Últimos {count} álbuns de {artist}"
                if count
                else f"Últimos álbuns de {artist}"
            )
        elif kind == "tracks" and count:
            label = f"Últimas {count} músicas de {artist}"
        else:
            label = f"Ver lançamentos de {artist}"
        return ClarificationOption(
            id=opt_id,
            label=label,
            intent="download_latest",
            artist=artist,
            kind=kind,
            count=count,
        )

    if proposal.intent == "download_tracks":
        tracks = [t.strip() for t in (proposal.slots.tracks or []) if t and t.strip()]
        if len(tracks) < 2:
            return None
        preview = "; ".join(tracks[:3]) + ("..." if len(tracks) > 3 else "")
        return ClarificationOption(
            id=opt_id,
            label=f"Baixar {len(tracks)} faixas: {preview}",
            intent="download_tracks",
            tracks=tracks,
            artist=proposal.slots.artist,
        )

    return None


def build_hybrid_divergence_clarification(
    rules_proposal: IntentProposal,
    llm_proposal: IntentProposal,
    raw_text: str,
) -> IntentProposal | None:
    """Compare concrete rules and LLM proposals and return a 2-option clarification on divergence."""
    if (
        rules_proposal.intent not in _CLARIFIABLE_INTENTS
        or llm_proposal.intent not in _CLARIFIABLE_INTENTS
    ):
        return None
    if (
        len(rules_proposal.clarification_options) >= 2
        or len(llm_proposal.clarification_options) >= 2
    ):
        return None

    if rules_proposal.intent == llm_proposal.intent:
        slot_a = _extract_primary_slot_for_compare(rules_proposal, raw_text)
        slot_b = _extract_primary_slot_for_compare(llm_proposal, raw_text)
        if not slot_a and not slot_b:
            similarity = 1.0
        elif not slot_a or not slot_b:
            similarity = 0.0
        else:
            similarity = fuzz.token_sort_ratio(slot_a, slot_b) / 100.0
        if similarity >= _HYBRID_SLOT_SIMILARITY_THRESHOLD:
            return None

    opt_a = _proposal_to_clarification_option("rules_option", rules_proposal, raw_text)
    opt_b = _proposal_to_clarification_option("llm_option", llm_proposal, raw_text)
    if opt_a is None or opt_b is None:
        return None
    if normalize_text(opt_a.label) == normalize_text(opt_b.label):
        return None

    needs_choice = list(rules_proposal.needs_choice)
    if "clarification" not in needs_choice:
        needs_choice.append("clarification")

    return IntentProposal(
        intent=rules_proposal.intent,
        slots=rules_proposal.slots,
        source=rules_proposal.source,
        mode=rules_proposal.mode,
        inferred_slots=list(rules_proposal.inferred_slots),
        needs_choice=needs_choice,
        clarification="Encontrei duas interpretações possíveis. Qual você prefere?",
        clarification_options=[opt_a, opt_b],
        reasoning=llm_proposal.reasoning,
        reasoning_duration_ms=llm_proposal.reasoning_duration_ms,
    )
