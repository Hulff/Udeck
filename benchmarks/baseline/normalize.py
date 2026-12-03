import re
import unicodedata

def normalize_text(text: str) -> str:
    if not text:
        return ""
    # Normalize to NFKD to decompose accented characters
    nfkd = unicodedata.normalize('NFKD', text)
    # Strip combining diacritical marks (accents)
    without_accents = "".join([c for c in nfkd if not unicodedata.combining(c)])
    # Lowercase
    lower = without_accents.lower()
    # Strip punctuation except spaces and alphanumeric characters
    # Keep letters, numbers, and spaces
    cleaned = "".join([c for c in lower if c.isalnum() or c.isspace()])
    # Collapse whitespace
    collapsed = " ".join(cleaned.split())
    return collapsed

# YouTube noise tags pattern list
NOISE_PATTERNS = [
    r"official\s+music\s+video",
    r"official\s+video",
    r"video\s+oficial",
    r"clipe\s+oficial",
    r"official\s+audio",
    r"audio\s+oficial",
    r"lyric\s+video",
    r"lyrics",
    r"letra",
    r"legendado",
    r"hd",
    r"4k",
    r"1080p",
    r"hq",
    r"remastered",
    r"topic"
]

def clean_title_noise(text: str, strip_live: bool = False) -> str:
    if not text:
        return ""
    
    # We remove surrounding brackets/parentheses and the noise inside them or standalone
    # Let's build a regex that matches brackets/parens with noise, or noise words surrounded by separators (- or |) or boundaries.
    
    current = text
    
    # First, optional brackets/parentheses cleaning for noise tags
    patterns = list(NOISE_PATTERNS)
    if strip_live:
        patterns.extend([
            r"live", r"ao\s+vivo", r"concert", r"acoustic\s+session", r"unplugged", r"acustico"
        ])
        
    for pat in patterns:
        # match in brackets/parens e.g. [OFFICIAL VIDEO] or (Audio Oficial)
        current = re.sub(r'[\(\[\{\<]\s*' + pat + r'\s*[\)\]\}\>]', ' ', current, flags=re.IGNORECASE)
        # match standalone with separators e.g. - Official Video - or | HD |
        current = re.sub(r'(?:^|\s+)[\|\-\–\—]\s*' + pat + r'\s*(?:[\|\-\–\—]|\s*$)', ' ', current, flags=re.IGNORECASE)
        # match standalone at word boundaries if separated or at ends
        current = re.sub(r'\b' + pat + r'\b', ' ', current, flags=re.IGNORECASE)
        
    # Clean up multiple dashes, pipes, and whitespace
    current = re.sub(r'\s+[\|\-\–\—]\s*$', '', current)
    current = re.sub(r'^\s*[\|\-\–\—]\s+', '', current)
    current = " ".join(current.split())
    # Clean trailing/leading loose punctuation separators
    current = re.sub(r'^[\s\|\-\–\—]+|[\s\|\-\–\—]+$', '', current)
    return current

def detect_is_live(title: str, tags_text: str = "", duration_sec: int | None = None, reference_duration_sec: int | None = None) -> bool:
    live_keywords = [
        "live", "ao vivo", "concert", "acoustic session", "unplugged", "acustico"
    ]
    
    combined = f"{title} {tags_text}"
    norm_combined = normalize_text(combined)
    
    # Check word boundaries for live keywords
    for kw in live_keywords:
        norm_kw = normalize_text(kw)
        # Check using word boundaries in normalized text
        if re.search(r'\b' + re.escape(norm_kw) + r'\b', norm_combined):
            return True
            
    # Check duration difference
    if duration_sec is not None and reference_duration_sec is not None:
        if abs(duration_sec - reference_duration_sec) > 15:
            return True
            
    return False
