import re
from .normalize import clean_title_noise, normalize_text

def parse_query_rules(text: str) -> dict:
    if not text:
        return {"artist": "", "title": ""}
        
    cleaned = clean_title_noise(text)
    
    # Check for feat / ft
    # Clean up patterns like Artist - Title feat. Guest
    # Let's check common separators: '-', '–', '—', ':', ' by '
    
    # 1. Check ' by ' pattern (e.g. "Song Title by Artist")
    by_match = re.search(r'^(.*?)\s+by\s+(.+)$', cleaned, flags=re.IGNORECASE)
    if by_match:
        title_part = by_match.group(1).strip()
        artist_part = by_match.group(2).strip()
        return {"artist": artist_part, "title": title_part}
        
    # 2. Check separators: '-', '–', '—', ':'
    # We split by first occurrence of separator
    for sep in [' - ', ' – ', ' — ', ': ']:
        if sep in cleaned:
            parts = cleaned.split(sep, 1)
            left = parts[0].strip()
            right = parts[1].strip()
            # Usually Artist - Title, but sometimes Title - Artist.
            # Standard heuristic: if right looks like a title or left looks like artist.
            # In YouTube, "Artist - Title" is 95% standard. Let's assign left=artist, right=title.
            return {"artist": left, "title": right}
            
    # Single dash without spaces or other variations
    for sep in ['-', '–', '—']:
        if sep in cleaned:
            parts = cleaned.split(sep, 1)
            left = parts[0].strip()
            right = parts[1].strip()
            if left and right:
                return {"artist": left, "title": right}
                
    # No separator found
    return {"artist": "", "title": cleaned}
