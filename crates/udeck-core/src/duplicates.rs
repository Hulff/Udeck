use std::cmp::Ordering;
use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::error::{CoreError, CoreResult};

fn codec_tier(codec: &str) -> CoreResult<u8> {
    match codec {
        "flac" | "alac" | "wav" => Ok(0),
        "opus" | "m4a" | "aac" | "ogg" => Ok(1),
        "mp3" => Ok(2),
        _ => Err(CoreError::Validation(format!(
            "Unsupported duplicate codec: {codec}"
        ))),
    }
}

fn codec_order(codec: &str) -> u8 {
    match codec {
        "flac" | "opus" | "mp3" => 0,
        "alac" | "m4a" => 1,
        "wav" | "aac" => 2,
        "ogg" => 3,
        _ => 9,
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct VerdictCopyInput {
    #[serde(default)]
    pub index: usize,
    pub codec: String,
    #[serde(default, alias = "bitrate_kbps")]
    pub kbps: f64,
    #[serde(default, alias = "source_bitrate_kbps")]
    pub src_kbps: Option<f64>,
    #[serde(default, alias = "is_live")]
    pub live: bool,
    #[serde(default, alias = "has_complete_tags")]
    pub tags: bool,
    #[serde(default, alias = "has_cover")]
    pub cover: bool,
    pub mb: Option<f64>,
    pub file_size_bytes: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VerdictAction {
    #[serde(rename = "type")]
    pub action_type: String,
    pub target_index: usize,
    pub artist: String,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DuplicateVerdict {
    pub keep_index: usize,
    pub confidence: f64,
    pub reason: String,
    pub actions: Vec<VerdictAction>,
}

#[derive(Debug, Clone)]
struct RankKey {
    live: bool,
    tier: u8,
    transcoded: bool,
    neg_eff_kbps: f64,
    missing_tags: bool,
    missing_cover: bool,
    neg_mb: f64,
    order: u8,
    index: usize,
}

impl RankKey {
    fn from_copy(c: &VerdictCopyInput) -> CoreResult<Self> {
        let codec = c.codec.trim().to_ascii_lowercase();
        let tier = codec_tier(&codec)?;
        let transcoded = c.src_kbps.is_some_and(|src| src < c.kbps);
        let eff_kbps = if transcoded {
            c.kbps.min(c.src_kbps.unwrap_or(c.kbps))
        } else {
            c.kbps
        };
        let mb = c
            .mb
            .unwrap_or_else(|| c.file_size_bytes.unwrap_or(0) as f64 / 1_000_000.0);
        Ok(Self {
            live: c.live,
            tier,
            transcoded,
            neg_eff_kbps: -eff_kbps,
            missing_tags: !c.tags,
            missing_cover: !c.cover,
            neg_mb: -mb,
            order: codec_order(&codec),
            index: c.index,
        })
    }
}

impl PartialEq for RankKey {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other) == Ordering::Equal
    }
}
impl Eq for RankKey {}
impl PartialOrd for RankKey {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for RankKey {
    fn cmp(&self, other: &Self) -> Ordering {
        self.live
            .cmp(&other.live)
            .then_with(|| self.tier.cmp(&other.tier))
            .then_with(|| self.transcoded.cmp(&other.transcoded))
            .then_with(|| {
                self.neg_eff_kbps
                    .partial_cmp(&other.neg_eff_kbps)
                    .unwrap_or(Ordering::Equal)
            })
            .then_with(|| self.missing_tags.cmp(&other.missing_tags))
            .then_with(|| self.missing_cover.cmp(&other.missing_cover))
            .then_with(|| {
                self.neg_mb
                    .partial_cmp(&other.neg_mb)
                    .unwrap_or(Ordering::Equal)
            })
            .then_with(|| self.order.cmp(&other.order))
            .then_with(|| self.index.cmp(&other.index))
    }
}

pub fn duplicate_verdict(copies: &[VerdictCopyInput]) -> CoreResult<Option<DuplicateVerdict>> {
    if copies.is_empty() {
        return Ok(None);
    }
    let mut ranked = Vec::with_capacity(copies.len());
    for c in copies {
        ranked.push((RankKey::from_copy(c)?, c.index));
    }
    ranked.sort_by(|a, b| a.0.cmp(&b.0));

    let winner_rank = &ranked[0].0;
    let winner_index = ranked[0].1;

    let live_states: HashSet<bool> = copies.iter().map(|c| c.live).collect();
    if live_states.len() > 1 {
        return Ok(Some(DuplicateVerdict {
            keep_index: winner_index,
            confidence: 0.7,
            reason: "Mixed live and studio copies; no action.".into(),
            actions: Vec::new(),
        }));
    }

    let (confidence, reason) = if ranked.iter().any(|(r, _)| r.tier != winner_rank.tier) {
        (
            0.96,
            if winner_rank.tier == 0 {
                "Lossless beats lossy copies."
            } else {
                "Better codec tier wins."
            },
        )
    } else if ranked
        .iter()
        .any(|(r, _)| r.transcoded != winner_rank.transcoded)
    {
        (0.96, "Native source beats transcoded copies.")
    } else if ranked
        .iter()
        .any(|(r, _)| (r.neg_eff_kbps - winner_rank.neg_eff_kbps).abs() > f64::EPSILON)
    {
        (0.9, "Higher bitrate wins.")
    } else {
        (0.8, "Tags and cover break the tie.")
    };

    let actions = copies
        .iter()
        .filter(|c| c.index != winner_index)
        .take(3)
        .map(|c| VerdictAction {
            action_type: "move_to_trash".into(),
            target_index: c.index,
            artist: String::new(),
            title: String::new(),
        })
        .collect();

    Ok(Some(DuplicateVerdict {
        keep_index: winner_index,
        confidence,
        reason: reason.into(),
        actions,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mixed_live_returns_no_actions() {
        let copies = vec![
            VerdictCopyInput {
                index: 0,
                codec: "m4a".into(),
                kbps: 256.0,
                src_kbps: None,
                live: false,
                tags: true,
                cover: true,
                mb: Some(6.0),
                file_size_bytes: None,
            },
            VerdictCopyInput {
                index: 1,
                codec: "flac".into(),
                kbps: 900.0,
                src_kbps: None,
                live: true,
                tags: true,
                cover: true,
                mb: Some(25.0),
                file_size_bytes: None,
            },
        ];
        let v = duplicate_verdict(&copies).expect("ok").expect("some");
        assert_eq!(v.keep_index, 0);
        assert!(v.actions.is_empty());
    }

    #[test]
    fn f08_ogg_vs_flac_prefers_flac() {
        let copies = vec![
            VerdictCopyInput {
                index: 0,
                codec: "ogg".into(),
                kbps: 192.0,
                src_kbps: None,
                live: false,
                tags: true,
                cover: true,
                mb: Some(5.0),
                file_size_bytes: None,
            },
            VerdictCopyInput {
                index: 1,
                codec: "flac".into(),
                kbps: 900.0,
                src_kbps: None,
                live: false,
                tags: true,
                cover: true,
                mb: Some(25.0),
                file_size_bytes: None,
            },
        ];
        let v = duplicate_verdict(&copies).expect("ogg must be supported").expect("some");
        assert_eq!(v.keep_index, 1);
        assert_eq!(v.actions.len(), 1);
        assert_eq!(v.actions[0].target_index, 0);
    }
}
