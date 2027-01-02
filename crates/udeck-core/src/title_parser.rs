use regex::{Captures, Regex};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::LazyLock;

use crate::rules::normalize_text;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum VersionKind {
    Remaster,
    Live,
    Arrangement,
    Remix,
    Speed,
    Explicit,
    Media,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedVersion {
    pub raw: String,
    pub kind: VersionKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedTrackTitle {
    pub raw: String,
    /// Nome puro da música (ideal para busca no MusicBrainz, capas e detecção de duplicados).
    pub core_title: String,
    /// Nome pronto para exibição (preserva versões musicais como Ao Vivo, Acoustic, Remix).
    pub display_title: String,
    pub detected_artist: Option<String>,
    /// Sugestão de artista no padrão `A - B` / `A // B` quando `known_artist` não foi informado.
    pub suggested_artist: Option<String>,
    /// Sugestão de título no padrão `A - B` / `A // B` quando `known_artist` não foi informado.
    pub suggested_title: Option<String>,
    pub featured_artists: Vec<String>,
    pub producers: Vec<String>,
    pub versions: Vec<ExtractedVersion>,
    pub noise_removed: Vec<String>,
    pub track_number: Option<u32>,
    pub disc_number: Option<u32>,
}

#[derive(Debug, Clone, Default)]
pub struct ParseTitleOptions<'a> {
    /// Tag de artista já conhecida (ajuda a remover duplicação no início ou fim, ex.: "Bittersweet ║ Polyphia").
    pub known_artist: Option<&'a str>,
    /// Quais versões manter no `display_title` (`None` = Live, Arrangement, Remix, Speed).
    pub keep_versions_in_display: Option<Vec<VersionKind>>,
}

const DEFAULT_KEEP_IN_DISPLAY: &[VersionKind] = &[
    VersionKind::Live,
    VersionKind::Arrangement,
    VersionKind::Remix,
    VersionKind::Speed,
];

// ================= REGEXES COMPILADAS UMA ÚNICA VEZ =================

static FILE_EXT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\.(mp3|m4a|flac|wav|opus|ogg|aac|wma|alac|aiff|webm|mp4)$").unwrap()
});

static DISC_TRACK_PREFIX_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)^(?:(?:cd|disc|disco)\s*(\d{1,2})\s*[-–—._\s]+)?(?:#?(\d{1,3})\s*(?:[-–—.\)\]]|\.\s+)|(\d{1,2})-(\d{1,3})\s*[-–—.\s]+|[a-d](\d{1,2})\.\s+)",
    )
    .unwrap()
});

/// Separadores de canal/plataforma estilo pipe (`//` é tratado como separador artista/título).
static PIPE_SPLIT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\s*(?:\|\|?|║|｜)\s*").unwrap());

static BRACKET_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\(([^()]+)\)|\[([^\[\]]+)\]|\{([^{}]+)\}|【([^【】]+)】").unwrap());

static TRAILING_DASH_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(.*?)\s+[-–—]\s+([^-–—]+)$").unwrap());

static TRAILING_DOUBLE_SLASH_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(.*?)\s*//\s*(.+)$").unwrap());

static INLINE_CREDIT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\s+(?:(feat(?:uring)?\.?|ft\.?|part(?:icipa[cç][aã]o)?\.?|w/)|(prod(?:uced)?\.?(?:\s+by)?))\s+(.+)$",
    )
    .unwrap()
});

static ARTIST_TITLE_SPLIT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(.+?)(?:\s*//\s*|\s+[-–—]\s+)(.+)$").unwrap());

static ARTIST_SPLIT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\s*(?:,|\s&\s|\se\s|\band\b|\bx\b|\s/\s)\s*").unwrap());

static FEAT_INNER_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)^(?:feat(?:uring)?\.?|ft\.?|part(?:icipa[cç][aã]o(?:\s+especial)?)?\.?|with|w/|c/)\s+(.+)$",
    )
    .unwrap()
});

static PROD_INNER_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)^(?:prod(?:uced)?\.?(?:\s+by)?|beat(?:\s+(?:by|do|da))?|dir(?:igido)?\.?(?:\s+por)?)\s+(.+)$",
    )
    .unwrap()
});

static WHITESPACE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").unwrap());
static TRAILING_PUNCT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?:\s*//\s*|\s*[-–—|:]+\s*)$").unwrap());

static NOISE_PATTERNS: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    [
        // Vídeo / Clipe / Áudio / Visualizer
        r"(?i)^(?:official\s+)?(?:music\s+|lyric\s+|lyrics\s+|audio\s+|performance\s+|vertical\s+|original\s+|unofficial\s+)?(?:video|v[ií]deo|clipe|videoclipe|webclipe|audio|[aá]udio|visuali[sz]er|visual|mv|m/v|pv)(?:\s+(?:oficial|official|hd|hq|4k|8k|clipe|clean))*$",
        r"(?i)^(?:clipe|videoclipe|v[ií]deoclipe|v[ií]deo|webclipe|[aá]udio|som|m[uú]sica)\s+(?:oficial|clipe|novo|nova|completo|completa)(?:\s+(?:oficial|hd|hq|4k|8k|clean))*$",
        // Letra / Legenda / Tradução
        r"(?i)^(?:official\s+)?(?:lyrics?|letra|com\s+letra|legendado|tradu[cç][aã]o(?:\s+pt[\s-]?br)?|subtitled|cc)(?:\s*[-–—/&+]\s*(?:lyrics?|letra|legendado|tradu[cç][aã]o|pt[\s-]?br))*$",
        // Qualidade / Codec / Rip
        r"(?i)^(?:hd|hq|uhd|4k|8k|1080p|720p|60fps|320\s*kbps|256\s*kbps|flac|mp3|m4a|wav|lossless|hi[\s-]?res|24[\s-]?bit|16[\s-]?bit|web[\s-]?dl|vinyl\s+rip|cd\s+rip|alta\s+qualidade|stereo|mono|dolby\s+atmos|spatial\s+audio)(?:\s+(?:hd|hq|4k|audio|[aá]udio|rip|remaster))?$",
        // Promo / Canal / Bônus / Lançamento
        r"(?i)^(?:free\s+download|out\s+now|exclusive|exclusivo|premiere|new\s+song|m[uú]sica\s+nova|full\s+(?:song|audio|track|version)|bonus\s+track|faixa\s+b[oô]nus|lan[cç]amento(?:\s+\d{4})?|topic|vevo|ncs\s+release|unofficial\s+clean|clean\s+upload|gr6\s+explode|kondzilla|30praum|mainstreet|pineapple|canal\s+oficial)$",
        // Menções e hashtags soltas
        r"^(?:@\S+|#\S+)$",
    ]
    .into_iter()
    .map(|p| Regex::new(p).unwrap())
    .collect()
});

/// Padrões ancorados no segmento inteiro (`^...$`) para evitar falsos positivos em títulos como
/// "Live and Let Die" ou ocorrências isoladas de "Ed".
static STRICT_VERSION_PATTERNS: LazyLock<Vec<(VersionKind, Regex)>> = LazyLock::new(|| {
    [
        (
            VersionKind::Remaster,
            r"(?i)^(?:\d{4}\s+)?(?:remaster(?:ed|izado|izada)?|anniversary(?:\s+edition)?|deluxe(?:\s+edition)?|super\s+deluxe|expanded(?:\s+edition)?|special\s+edition|edi[cç][aã]o\s+(?:especial|deluxe)|digital\s+remaster)(?:\s+\d{4})?$",
        ),
        (
            VersionKind::Live,
            r"(?i)^(?:live(?:\s+(?:at|in|from|on|session)\s+\S.*|\s+version|\s+session)?|ao\s+vivo(?:\s+(?:em|no|na)\s+\S.*)?|unplugged|mtv\s+unplugged(?:\s+\S.*)?|tiny\s+desk(?:\s+concert)?|colors\s+show|bbc\s+session|dvd\s+.+\sao\s+vivo|sess[aã]o\s+ao\s+vivo)$",
        ),
        (
            VersionKind::Speed,
            r"(?i)^(?:slowed(?:\s*(?:\+|&|and|e)\s*reverb)?|sped\s+up|speed\s+up|nightcore|8d\s+audio|lo[\s-]?fi(?:\s+(?:mix|version))?|acelerad[ao]|desacelerad[ao])$",
        ),
        (
            VersionKind::Remix,
            r"(?i)^(?:(?:[\w\s.&'+-]+\s+)?(?:remix|rmx|club\s+mix|dub\s+mix|vip(?:\s+mix)?|re[\s-]?edit|mashup|bootleg|megamix)|extended(?:\s+(?:mix|version))?|vers[aã]o\s+estendida|radio\s+edit|original\s+mix|cover|flip|mtg|rah\s+mix)$",
        ),
        (
            VersionKind::Arrangement,
            r"(?i)^(?:acoustic(?:\s+version)?|ac[uú]stic[ao]|instrumental|karaoke|a\s?capp?ella|piano\s+version|vers[aã]o\s+piano|voz\s+e\s+viol[aã]o|orchestral(?:\s+version)?|stripped|demo|alternate\s+take|rough\s+mix|take\s+\d+)$",
        ),
        (
            VersionKind::Explicit,
            r"(?i)^(?:explicit|expl[ií]cito|clean(?:\s+version)?|vers[aã]o\s+limpa|sem\s+palavr[aã]o|censored|uncensored|radio\s+version|album\s+version|single\s+version|edit)$",
        ),
        (
            VersionKind::Media,
            r#"(?i)^(?:from\s+["“']?.+|from\s+the\s+(?:motion\s+picture|film|movie|series|album).*|ost|original\s+soundtrack|trilha\s+sonora(?:\s+d[eo]\s+.+)?|tema\s+de\s+.+|tv\s+size|(?:opening|ending)\s*\d*|(?:op|ed)\s*\d+)$"#,
        ),
    ]
    .into_iter()
    .map(|(k, p)| (k, Regex::new(p).unwrap()))
    .collect()
});

// ================= HELPERS =================

fn clean_spaces(input: &str) -> String {
    let no_zw: String = input
        .chars()
        .filter(|&c| !matches!(c, '\u{200B}'..='\u{200D}' | '\u{FEFF}'))
        .map(|c| if c == '_' { ' ' } else { c })
        .collect();
    WHITESPACE_RE.replace_all(no_zw.trim(), " ").into_owned()
}

/// Normalização Unicode-aware para comparação (preserva alfabetos não latinos como CJK/cirílico,
/// remove acentos combinantes e pontuação e reduz para minúsculas).
pub fn normalize_compare(s: &str) -> String {
    normalize_text(s)
}

/// Chave compacta (sem espaços) usada para comparação robusta de nomes de artistas.
pub fn normalize_artist_key(s: &str) -> String {
    normalize_compare(s)
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect()
}

fn strip_topic_suffix(artist: &str) -> &str {
    let trimmed = artist.trim();
    trimmed
        .strip_suffix(" - Topic")
        .or_else(|| trimmed.strip_suffix(" - topic"))
        .unwrap_or(trimmed)
        .trim()
}

fn contains_whole_words(haystack_norm: &str, needle_norm: &str) -> bool {
    let hay_words: Vec<&str> = haystack_norm.split_whitespace().collect();
    let needle_words: Vec<&str> = needle_norm.split_whitespace().collect();
    if needle_words.is_empty() || needle_words.len() > hay_words.len() {
        return false;
    }
    hay_words
        .windows(needle_words.len())
        .any(|window| window == needle_words.as_slice())
}

/// Verifica se um segmento de texto corresponde ao artista conhecido usando comparação
/// exata, distância Damerau-Levenshtein <= 1 (para nomes com 5+ caracteres) ou palavras inteiras.
pub fn artist_segment_matches(segment: &str, known_artist: &str) -> bool {
    let trimmed_artist = known_artist.trim();
    if trimmed_artist.is_empty() {
        return false;
    }
    let base_artist = strip_topic_suffix(trimmed_artist);
    let mut candidates = vec![base_artist];
    if base_artist != trimmed_artist {
        candidates.push(trimmed_artist);
    }

    let seg_norm = normalize_compare(segment);
    let seg_key = normalize_artist_key(segment);
    if seg_key.is_empty() {
        return false;
    }

    candidates.into_iter().any(|candidate| {
        let cand_norm = normalize_compare(candidate);
        let cand_key = normalize_artist_key(candidate);
        let cand_len = cand_key.chars().count();
        if cand_len == 0 {
            return false;
        }
        seg_key == cand_key
            || (cand_len >= 5 && strsim::damerau_levenshtein(&seg_key, &cand_key) <= 1)
            || contains_whole_words(&seg_norm, &cand_norm)
    })
}

/// Remove o nome do artista duplicado no início ou no fim do título quando separado por
/// `-`, `–`, `—`, `|`, `:` ou `//` (unificando a regra em `udeck-core`).
pub fn strip_duplicated_artist(title: &str, artist: &str) -> String {
    const SEPARATORS: &[&str] = &["//", "—", "–", "-", "|", ":"];

    let trimmed_title = title.trim();
    if trimmed_title.is_empty() {
        return String::new();
    }
    if strip_topic_suffix(artist).is_empty() {
        return trimmed_title.to_string();
    }

    for (idx, _) in trimmed_title.char_indices() {
        for sep in SEPARATORS {
            if trimmed_title[idx..].starts_with(sep) {
                let prefix = trimmed_title[..idx].trim();
                let rest = trimmed_title[idx + sep.len()..].trim();
                if !rest.is_empty() && artist_segment_matches(prefix, artist) {
                    return rest.to_string();
                }
            }
        }
    }

    for (idx, _) in trimmed_title.char_indices().rev() {
        for sep in SEPARATORS {
            if trimmed_title[idx..].starts_with(sep) {
                let prefix = trimmed_title[..idx].trim();
                let suffix = trimmed_title[idx + sep.len()..].trim();
                if !prefix.is_empty() && artist_segment_matches(suffix, artist) {
                    return prefix.to_string();
                }
            }
        }
    }

    trimmed_title.to_string()
}

fn find_case_insensitive_ascii_span(haystack: &str, needle: &str) -> Option<(usize, usize)> {
    let needle_trimmed = needle.trim();
    if needle_trimmed.is_empty() {
        return None;
    }
    let lower_hay = haystack.to_lowercase();
    let lower_needle = needle_trimmed.to_lowercase();
    let byte_idx = lower_hay.find(&lower_needle)?;
    if !haystack.is_char_boundary(byte_idx)
        || !haystack.is_char_boundary(byte_idx + lower_needle.len())
    {
        return None;
    }
    let before_ok = byte_idx == 0
        || !haystack[..byte_idx]
            .chars()
            .next_back()
            .is_some_and(char::is_alphanumeric);
    let end_idx = byte_idx + lower_needle.len();
    let after_ok = end_idx == haystack.len()
        || !haystack[end_idx..]
            .chars()
            .next()
            .is_some_and(char::is_alphanumeric);
    if before_ok && after_ok {
        Some((byte_idx, end_idx))
    } else {
        None
    }
}

fn split_artists(raw: &str, known_artist: Option<&str>) -> Vec<String> {
    const SENTINEL: &str = "\u{E000}KNOWN_ARTIST\u{E000}";
    let mut masked_raw = raw.to_string();
    let mut preserved_slice: Option<String> = None;

    if let Some(known) = known_artist.map(strip_topic_suffix).filter(|s| !s.is_empty()) {
        if let Some((start, end)) = find_case_insensitive_ascii_span(&masked_raw, known) {
            preserved_slice = Some(masked_raw[start..end].to_string());
            masked_raw.replace_range(start..end, SENTINEL);
        }
    }

    ARTIST_SPLIT_RE
        .split(&masked_raw)
        .map(|s| {
            let trimmed = s
                .trim()
                .trim_matches(|c| matches!(c, '"' | '“' | '”' | '\''));
            if let Some(ref original) = preserved_slice {
                trimmed.replace(SENTINEL, original)
            } else {
                trimmed.to_string()
            }
        })
        .filter(|s| !s.is_empty())
        .collect()
}

fn dedup_preserve_order(items: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut result = Vec::with_capacity(items.len());
    for item in items {
        let key = normalize_compare(&item);
        if !key.is_empty() && seen.insert(key) {
            result.push(item);
        }
    }
    result
}

fn is_pure_noise(seg: &str) -> bool {
    let s = seg.trim();
    s.is_empty() || NOISE_PATTERNS.iter().any(|re| re.is_match(s))
}

fn detect_version(seg: &str) -> Option<VersionKind> {
    let s = seg.trim();
    STRICT_VERSION_PATTERNS
        .iter()
        .find(|(_, re)| re.is_match(s))
        .map(|(kind, _)| *kind)
}

struct ParseAcc<'a> {
    known_artist_raw: Option<&'a str>,
    detected_artist: Option<String>,
    featured_artists: Vec<String>,
    producers: Vec<String>,
    versions: Vec<ExtractedVersion>,
    noise_removed: Vec<String>,
}

impl<'a> ParseAcc<'a> {
    /// Retorna `true` se o segmento inteiro foi classificado/consumido e deve ser removido do título principal.
    fn classify_segment(&mut self, text: &str) -> bool {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return true;
        }

        // 1. Participação (feat., ft., part.) — antes do match de artista conhecido para não engolir `(feat. Artist)`
        if let Some(caps) = FEAT_INNER_RE.captures(trimmed) {
            self.featured_artists
                .extend(split_artists(&caps[1], self.known_artist_raw));
            return true;
        }

        // 2. Produtor (prod., beat by, dir.)
        if let Some(caps) = PROD_INNER_RE.captures(trimmed) {
            self.producers
                .extend(split_artists(&caps[1], self.known_artist_raw));
            return true;
        }

        // 3. Artista conhecido duplicado no segmento (ex.: "Bittersweet ║ Polyphia")
        if let Some(known) = self.known_artist_raw {
            if artist_segment_matches(trimmed, known) {
                if self.detected_artist.is_none() {
                    self.detected_artist = Some(trimmed.to_string());
                }
                self.noise_removed.push(trimmed.to_string());
                return true;
            }
        }

        // 4. Lixo puro de plataforma/vídeo/qualidade
        if is_pure_noise(trimmed) {
            self.noise_removed.push(trimmed.to_string());
            return true;
        }

        // 5. Versão legítima / ETI (somente se o segmento inteiro for uma versão reconhecida)
        if let Some(kind) = detect_version(trimmed) {
            self.versions.push(ExtractedVersion {
                raw: trimmed.to_string(),
                kind,
            });
            return true;
        }

        false
    }

    fn strip_classified_brackets(&mut self, input: &str) -> String {
        let replaced = BRACKET_RE.replace_all(input, |caps: &Captures| {
            let inner = caps
                .get(1)
                .or_else(|| caps.get(2))
                .or_else(|| caps.get(3))
                .or_else(|| caps.get(4))
                .map(|m| m.as_str())
                .unwrap_or("");

            if self.classify_segment(inner) {
                String::new()
            } else {
                caps[0].to_string()
            }
        });
        WHITESPACE_RE.replace_all(replaced.trim(), " ").into_owned()
    }
}

// ================= FUNÇÃO PRINCIPAL =================

pub fn parse_track_title(raw_input: &str, options: ParseTitleOptions<'_>) -> ParsedTrackTitle {
    let keep_kinds: HashSet<VersionKind> = options
        .keep_versions_in_display
        .unwrap_or_else(|| DEFAULT_KEEP_IN_DISPLAY.to_vec())
        .into_iter()
        .collect();

    let known_artist_raw = options
        .known_artist
        .map(str::trim)
        .filter(|s| !normalize_artist_key(s).is_empty());

    let mut acc = ParseAcc {
        known_artist_raw,
        detected_artist: None,
        featured_artists: Vec::new(),
        producers: Vec::new(),
        versions: Vec::new(),
        noise_removed: Vec::new(),
    };

    let mut track_number: Option<u32> = None;
    let mut disc_number: Option<u32> = None;
    let mut suggested_artist: Option<String> = None;
    let mut suggested_title: Option<String> = None;

    // 1. Limpeza inicial e extensão de arquivo
    let mut work = clean_spaces(raw_input);
    if let Some(m) = FILE_EXT_RE.find(&work) {
        acc.noise_removed.push(m.as_str().to_string());
        work = work[..m.start()].trim().to_string();
    }

    // 2. Prefixo de disco/faixa (somente com delimitador explícito)
    if let Some(caps) = DISC_TRACK_PREFIX_RE.captures(&work) {
        let full = caps.get(0).unwrap();
        let rest = work[full.end()..].trim();
        if !rest.is_empty() {
            if let Some(d) = caps.get(1).and_then(|m| m.as_str().parse().ok()) {
                disc_number = Some(d);
            }
            if let Some(t) = caps.get(2).and_then(|m| m.as_str().parse().ok()) {
                track_number = Some(t);
            }
            if let (Some(d), Some(t)) = (
                caps.get(3).and_then(|m| m.as_str().parse().ok()),
                caps.get(4).and_then(|m| m.as_str().parse().ok()),
            ) {
                disc_number = Some(d);
                track_number = Some(t);
            }
            if let Some(t) = caps.get(5).and_then(|m| m.as_str().parse().ok()) {
                track_number = Some(t);
            }
            acc.noise_removed.push(full.as_str().trim().to_string());
            work = rest.to_string();
        }
    }

    // 3. Blocos separados por pipe (`|`, `||`, `║`, `｜`) — `//` NÃO entra aqui
    let pipe_parts: Vec<&str> = PIPE_SPLIT_RE.split(&work).collect();
    if pipe_parts.len() > 1 {
        let mut kept = vec![pipe_parts[0].to_string()];
        for part in &pipe_parts[1..] {
            let cleaned = acc.strip_classified_brackets(part);
            if !cleaned.is_empty() && !acc.classify_segment(&cleaned) {
                kept.push(cleaned);
            }
        }
        work = kept.join(" ").trim().to_string();
    }

    // 4. Classificação de todos os blocos (...), [...], {...}, 【...】
    work = acc.strip_classified_brackets(&work);

    // 5. Sufixos após hífen/travessão ou `//` no final (ex.: "- 2017 Remaster", "- Ao Vivo", "// Official Audio")
    loop {
        let next = TRAILING_DASH_RE
            .captures(&work)
            .or_else(|| TRAILING_DOUBLE_SLASH_RE.captures(&work))
            .and_then(|caps| {
                let head = caps[1].trim();
                let tail = caps[2].trim();
                if !head.is_empty() && acc.classify_segment(tail) {
                    Some(head.to_string())
                } else {
                    None
                }
            });
        match next {
            Some(new_head) => work = new_head,
            None => break,
        }
    }

    // 6. Participação / produção inline sem parênteses (ex.: "M4 feat. Matuê")
    if let Some(caps) = INLINE_CREDIT_RE.captures(&work) {
        let m = caps.get(0).unwrap();
        let head = work[..m.start()].trim();
        if !head.is_empty() {
            let credit_val = caps[3].trim();
            if caps.get(1).is_some() {
                acc.featured_artists
                    .extend(split_artists(credit_val, acc.known_artist_raw));
            } else if caps.get(2).is_some() {
                acc.producers
                    .extend(split_artists(credit_val, acc.known_artist_raw));
            }
            work = head.to_string();
        }
    }

    // 7. Separação "Artista - Música" ou "Artista // Música"
    // Sem `known_artist`: apenas sugestão (`suggested_artist` / `suggested_title`), nunca aplicada ao título.
    if let Some(caps) = ARTIST_TITLE_SPLIT_RE.captures(&work) {
        let left = caps[1].trim();
        let right = caps[2].trim();

        if let Some(known) = acc.known_artist_raw {
            if artist_segment_matches(left, known) && !right.is_empty() {
                acc.detected_artist = Some(left.to_string());
                work = right.to_string();
            } else if artist_segment_matches(right, known) && !left.is_empty() {
                acc.detected_artist = Some(right.to_string());
                work = left.to_string();
            }
        } else if left.chars().count() <= 48 && right.chars().count() >= 2 {
            suggested_artist = Some(left.to_string());
            suggested_title = Some(right.to_string());
        }
    }

    // 8. Limpeza final de aspas externas e pontuação residual
    let trimmed_quotes = work
        .trim_matches(|c| matches!(c, '"' | '“' | '”' | '\'' | '‘' | '’'))
        .trim();
    let without_trailing = TRAILING_PUNCT_RE.replace(trimmed_quotes, "");
    let core_title = WHITESPACE_RE
        .replace_all(without_trailing.trim(), " ")
        .into_owned();

    // 9. Montagem do `display_title` (mantém versões musicalmente relevantes)
    let display_versions: Vec<String> = acc
        .versions
        .iter()
        .filter(|v| keep_kinds.contains(&v.kind))
        .map(|v| format!("({})", v.raw))
        .collect();

    let display_title = if display_versions.is_empty() {
        core_title.clone()
    } else {
        format!("{} {}", core_title, display_versions.join(" "))
    };

    ParsedTrackTitle {
        raw: raw_input.to_string(),
        core_title,
        display_title,
        detected_artist: acc.detected_artist,
        suggested_artist,
        suggested_title,
        featured_artists: dedup_preserve_order(acc.featured_artists),
        producers: dedup_preserve_order(acc.producers),
        versions: acc.versions,
        noise_removed: acc.noise_removed,
        track_number,
        disc_number,
    }
}

// ================= TESTES UNITÁRIOS (`cargo test`) =================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn udeck_bittersweet_pipe_and_ext() {
        let p = parse_track_title(
            "Bittersweet ║ Polyphia (Official Audio).m4a",
            ParseTitleOptions {
                known_artist: Some("Polyphia"),
                ..Default::default()
            },
        );
        assert_eq!(p.core_title, "Bittersweet");
        assert_eq!(p.display_title, "Bittersweet");
        assert_eq!(p.detected_artist.as_deref(), Some("Polyphia"));
        assert!(p.noise_removed.iter().any(|n| n == ".m4a"));
        assert!(p.noise_removed.iter().any(|n| n == "Official Audio"));
    }

    #[test]
    fn preserves_legitimate_subtitles_and_remaster() {
        let p1 = parse_track_title("P.Y.T. (Pretty Young Thing)", ParseTitleOptions::default());
        assert_eq!(p1.core_title, "P.Y.T. (Pretty Young Thing)");

        let p2 = parse_track_title("O Chefe II (Se Eles Dizem)", ParseTitleOptions::default());
        assert_eq!(p2.core_title, "O Chefe II (Se Eles Dizem)");

        let p3 = parse_track_title(
            "(Don't Fear) The Reaper - 2001 Remastered",
            ParseTitleOptions::default(),
        );
        assert_eq!(p3.core_title, "(Don't Fear) The Reaper");
        assert_eq!(p3.versions.len(), 1);
        assert_eq!(p3.versions[0].kind, VersionKind::Remaster);
    }

    #[test]
    fn protects_numeric_titles() {
        let p1 = parse_track_title("505", ParseTitleOptions::default());
        assert_eq!(p1.core_title, "505");
        assert_eq!(p1.track_number, None);

        let p2 = parse_track_title("20 Ligações", ParseTitleOptions::default());
        assert_eq!(p2.core_title, "20 Ligações");
        assert_eq!(p2.track_number, None);
    }

    #[test]
    fn extracts_track_prefix_and_artist_when_known() {
        let p = parse_track_title(
            "01. Baco Exu do Blues - Bluesman",
            ParseTitleOptions {
                known_artist: Some("Baco Exu do Blues"),
                ..Default::default()
            },
        );
        assert_eq!(p.track_number, Some(1));
        assert_eq!(p.detected_artist.as_deref(), Some("Baco Exu do Blues"));
        assert_eq!(p.core_title, "Bluesman");
        assert_eq!(p.suggested_artist, None);
    }

    #[test]
    fn extracts_feat_and_strips_youtube_br_noise() {
        let p = parse_track_title(
            "Teto - M4 feat. Matuê | LYRICS - LEGENDADO",
            ParseTitleOptions {
                known_artist: Some("Teto"),
                ..Default::default()
            },
        );
        assert_eq!(p.detected_artist.as_deref(), Some("Teto"));
        assert_eq!(p.core_title, "M4");
        assert_eq!(p.featured_artists, vec!["Matuê"]);
        assert!(p.noise_removed.iter().any(|n| n.contains("LEGENDADO")));
    }

    #[test]
    fn keeps_live_version_in_display_only() {
        let p = parse_track_title(
            "Evidências (Ao Vivo) [Clipe Oficial HD]",
            ParseTitleOptions::default(),
        );
        assert_eq!(p.core_title, "Evidências");
        assert_eq!(p.display_title, "Evidências (Ao Vivo)");
        assert_eq!(p.versions[0].kind, VersionKind::Live);
    }

    #[test]
    fn extracts_producers_and_remaster() {
        let p = parse_track_title(
            "Under Pressure (2017 Remaster) (prod. Queen)",
            ParseTitleOptions::default(),
        );
        assert_eq!(p.core_title, "Under Pressure");
        assert_eq!(p.display_title, "Under Pressure");
        assert_eq!(p.producers, vec!["Queen"]);
        assert_eq!(p.versions[0].kind, VersionKind::Remaster);
    }

    // ---- Correções obrigatórias (Seção 4) ----

    #[test]
    fn fix1_requires_whole_segment_version_and_does_not_match_standalone_ed() {
        let p = parse_track_title(
            "Coldplay - Live and Let Die",
            ParseTitleOptions {
                known_artist: Some("Coldplay"),
                ..Default::default()
            },
        );
        assert_eq!(p.detected_artist.as_deref(), Some("Coldplay"));
        assert_eq!(p.core_title, "Live and Let Die");
        assert!(p.versions.is_empty());

        let ed = parse_track_title("Photograph (Ed Sheeran)", ParseTitleOptions::default());
        assert_eq!(ed.core_title, "Photograph (Ed Sheeran)");
        assert!(ed.versions.is_empty());

        let ed_only = parse_track_title("Song - Ed", ParseTitleOptions::default());
        assert_eq!(ed_only.core_title, "Song - Ed");
        assert!(ed_only.versions.is_empty());

        let valid_ed = parse_track_title("Track (ED 2)", ParseTitleOptions::default());
        assert_eq!(valid_ed.core_title, "Track");
        assert_eq!(valid_ed.versions[0].kind, VersionKind::Media);
    }

    #[test]
    fn fix2_treats_double_slash_as_artist_title_separator() {
        let p = parse_track_title(
            "trey songz // foreign",
            ParseTitleOptions {
                known_artist: Some("Trey Songz"),
                ..Default::default()
            },
        );
        assert_eq!(p.detected_artist.as_deref(), Some("trey songz"));
        assert_eq!(p.core_title, "foreign");

        let with_noise = parse_track_title(
            "trey songz // foreign [Official Audio]",
            ParseTitleOptions {
                known_artist: Some("Trey Songz"),
                ..Default::default()
            },
        );
        assert_eq!(with_noise.core_title, "foreign");
        assert_eq!(with_noise.detected_artist.as_deref(), Some("trey songz"));
    }

    #[test]
    fn fix3_handles_artist_typo_distance_and_whole_word_boundaries() {
        let fuzzy = parse_track_title(
            "Shaman - Mudar (Demon Slayer)",
            ParseTitleOptions {
                known_artist: Some("oShaman"),
                ..Default::default()
            },
        );
        assert_eq!(fuzzy.detected_artist.as_deref(), Some("Shaman"));
        assert_eq!(fuzzy.core_title, "Mudar (Demon Slayer)");

        // Não pode confundir substring parcial ("Red" vs "Alfred")
        let partial = parse_track_title(
            "Alfred - Scarlet",
            ParseTitleOptions {
                known_artist: Some("Red"),
                ..Default::default()
            },
        );
        assert_eq!(partial.detected_artist, None);
        assert_eq!(partial.core_title, "Alfred - Scarlet");

        // Deve aceitar artista multi-palavra inteiro junto de participação
        let multi = parse_track_title(
            "Arctic Monkeys & Miles Kane - Little Illusion Machine",
            ParseTitleOptions {
                known_artist: Some("Arctic Monkeys"),
                ..Default::default()
            },
        );
        assert_eq!(
            multi.detected_artist.as_deref(),
            Some("Arctic Monkeys & Miles Kane")
        );
        assert_eq!(multi.core_title, "Little Illusion Machine");
    }

    #[test]
    fn fix4_preserves_non_latin_scripts_in_normalize_compare() {
        assert_eq!(normalize_compare("神山羊"), "神山羊");
        let p = parse_track_title(
            "神山羊 - YELLOW (Official Video)",
            ParseTitleOptions {
                known_artist: Some("神山羊"),
                ..Default::default()
            },
        );
        assert_eq!(p.detected_artist.as_deref(), Some("神山羊"));
        assert_eq!(p.core_title, "YELLOW");
    }

    #[test]
    fn fix5_without_known_artist_returns_suggestion_only() {
        let p = parse_track_title(
            "01. Baco Exu do Blues - Bluesman",
            ParseTitleOptions::default(),
        );
        assert_eq!(p.track_number, Some(1));
        assert_eq!(p.core_title, "Baco Exu do Blues - Bluesman");
        assert_eq!(p.detected_artist, None);
        assert_eq!(p.suggested_artist.as_deref(), Some("Baco Exu do Blues"));
        assert_eq!(p.suggested_title.as_deref(), Some("Bluesman"));
    }

    #[test]
    fn fix6_preserves_known_artist_with_slash_or_ampersand_when_splitting() {
        let acdc = parse_track_title(
            "Back in Black (feat. AC/DC)",
            ParseTitleOptions {
                known_artist: Some("AC/DC"),
                ..Default::default()
            },
        );
        assert_eq!(acdc.featured_artists, vec!["AC/DC"]);

        let duo = parse_track_title(
            "Evidências (feat. Chitãozinho & Xororó, Daniel)",
            ParseTitleOptions {
                known_artist: Some("Chitãozinho & Xororó"),
                ..Default::default()
            },
        );
        assert_eq!(duo.featured_artists, vec!["Chitãozinho & Xororó", "Daniel"]);
    }

    #[test]
    fn serializes_to_camel_case_json() {
        let p = parse_track_title("02. Track [Official Video]", ParseTitleOptions::default());
        let json = serde_json::to_value(&p).expect("serialize");
        assert!(json.get("coreTitle").is_some());
        assert!(json.get("displayTitle").is_some());
        assert!(json.get("detectedArtist").is_some());
        assert!(json.get("suggestedArtist").is_some());
        assert!(json.get("featuredArtists").is_some());
        assert!(json.get("noiseRemoved").is_some());
        assert!(json.get("trackNumber").is_some());
        assert!(json.get("discNumber").is_some());
    }
}
