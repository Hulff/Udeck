import statistics
from .normalize import detect_is_live, normalize_text

CODEC_FAMILY = {
    "flac": 3,
    "alac": 3,
    "wav": 3,
    "opus": 2,
    "m4a": 2,
    "aac": 2,
    "mp3": 1,
}

CODEC_PREFERENCE = {
    "flac": 7,
    "alac": 6,
    "wav": 5,
    "opus": 4,
    "m4a": 3,
    "aac": 2,
    "mp3": 1,
}

LOSSLESS_CODECS = {"flac", "alac", "wav"}

def evaluate_group_rules(group: dict) -> dict:
    has_chromaprint = group.get("has_chromaprint", False)
    copies = group.get("copies", [])
    
    if not copies:
        return {
            "is_live": [],
            "confidence_tier": "possible",
            "rule_winner_index": 0,
            "suggested_trash_indices": [],
            "reason": "Empty copies group"
        }
        
    # 1. Compute initial is_live per copy based on markers
    marker_is_live = []
    durations = []
    for copy in copies:
        title = copy.get("title", "")
        tags = copy.get("tags_text", "")
        dur = copy.get("duration_sec")
        
        # Check marker-based live detection first (without duration diff yet)
        live_mk = detect_is_live(title, tags_text=tags, duration_sec=None, reference_duration_sec=None)
        marker_is_live.append(live_mk)
        if dur is not None:
            durations.append(dur)
            
    # Determine reference studio duration
    # Median duration of non-marker-live copies, or overall median if all marked live
    non_live_durations = [copy.get("duration_sec") for i, copy in enumerate(copies) if not marker_is_live[i] and copy.get("duration_sec") is not None]
    
    ref_duration = None
    if non_live_durations:
        ref_duration = statistics.median(non_live_durations)
    elif durations:
        ref_duration = statistics.median(durations)
        
    # 2. Re-evaluate is_live with reference duration
    is_live = []
    for i, copy in enumerate(copies):
        title = copy.get("title", "")
        tags = copy.get("tags_text", "")
        dur = copy.get("duration_sec")
        live_res = detect_is_live(title, tags_text=tags, duration_sec=dur, reference_duration_sec=ref_duration)
        is_live.append(live_res)
        
    # 3. Confidence tier
    any_live = any(is_live)
    all_live = all(is_live)
    mixed_live = any_live and not all_live
    
    if mixed_live:
        confidence_tier = "possible"
    elif not has_chromaprint:
        confidence_tier = "possible"
    else:
        # Check fingerprint match and duration spread <= 2s
        all_fp = all(c.get("fingerprint_match", False) for c in copies)
        valid_durs = [c.get("duration_sec") for c in copies if c.get("duration_sec") is not None]
        duration_spread = (max(valid_durs) - min(valid_durs)) if valid_durs else 0
        
        if all_fp and duration_spread <= 2:
            confidence_tier = "high"
        else:
            confidence_tier = "possible"
            
    # 4. Rank copies for rule_winner_index
    # Ranking criteria:
    # 1. lossless_flag (1 if lossless else 0)
    # 2. not_transcoded (0 if source_bitrate_kbps < bitrate_kbps else 1)
    # 3. codec_rank
    # 4. effective_bitrate (source_bitrate_kbps if transcoded else bitrate_kbps)
    # 5. tag_score ((2 if has_complete_tags else 0) + (1 if has_cover else 0))
    # 6. file_size_bytes
    
    scored_copies = []
    for idx, copy in enumerate(copies):
        codec = copy.get("codec", "").lower()
        lossless_flag = 1 if codec in LOSSLESS_CODECS else 0
        codec_family = CODEC_FAMILY.get(codec, 0)
        codec_pref = CODEC_PREFERENCE.get(codec, 0)
        not_live_flag = 0 if is_live[idx] else 1

        bitrate = copy.get("bitrate_kbps", 0) or 0
        src_bitrate = copy.get("source_bitrate_kbps")

        is_transcoded = src_bitrate is not None and src_bitrate < bitrate
        not_transcoded = 0 if is_transcoded else 1
        eff_bitrate = src_bitrate if is_transcoded else bitrate

        complete_tags = 1 if copy.get("has_complete_tags", False) else 0
        has_cover = 1 if copy.get("has_cover", False) else 0
        tag_score = (2 * complete_tags) + has_cover
        file_size = copy.get("file_size_bytes", 0) or 0

        sort_key = (
            not_live_flag,
            lossless_flag,
            not_transcoded,
            codec_family,
            eff_bitrate,
            tag_score,
            file_size,
            codec_pref,
        )
        scored_copies.append((sort_key, idx, copy))

    # Sort descending by sort_key
    scored_copies.sort(key=lambda x: x[0], reverse=True)
    winner_idx = scored_copies[0][2].get("index", scored_copies[0][1]) if scored_copies else 0

    # 5. Suggested trash indices
    if mixed_live:
        trash_indices = []
        reason = "Mixed studio and live tracks; no auto-trash across live boundary."
    else:
        trash_indices = [c["index"] for c in copies if c.get("index") != winner_idx]
        if confidence_tier == "high":
            reason = "High confidence duplicate group; winner selected based on quality and metadata."
        else:
            reason = "Possible duplicate group; candidates ranked for user review without auto-delete."
        
    return {
        "is_live": is_live,
        "confidence_tier": confidence_tier,
        "rule_winner_index": winner_idx,
        "suggested_trash_indices": trash_indices,
        "reason": reason
    }
