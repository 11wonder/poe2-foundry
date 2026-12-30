//! High-throughput integer-indexed Timeless Jewel seed sweeper.
//!
//! Uses `rayon` when the `parallel` feature is enabled, with a zero-dependency
//! sequential fallback for `wasm32-unknown-unknown`.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};

#[cfg(feature = "parallel")]
use std::sync::atomic::AtomicU32;

#[cfg(feature = "parallel")]
use rayon::prelude::*;

use serde::{Deserialize, Serialize};

use crate::{CoreError, Result};

use super::inspect::TimelessMeta;
use super::tinymt32::{CompiledPool, compute_break_u16, place_overrides, roll_notable_idx};

/// Request payload for `sweep_seeds`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SweepRequest {
    #[serde(alias = "jewelType")]
    pub jewel_type: u32,
    #[serde(alias = "socketId")]
    pub socket_id: u32,
    #[serde(default)]
    pub conqueror: String,
    #[serde(default)]
    pub override1: String,
    #[serde(default)]
    pub override2: String,
    #[serde(alias = "seedStart", default)]
    pub seed_start: Option<u32>,
    #[serde(alias = "seedEnd", default)]
    pub seed_end: Option<u32>,
    #[serde(alias = "targetIds", default)]
    pub target_ids: Vec<String>,
    #[serde(alias = "minTotal", default = "default_min_total")]
    pub min_total: u32,
    #[serde(alias = "perIdMin", default)]
    pub per_id_min: BTreeMap<String, u32>,
    #[serde(alias = "maxResults", default = "default_max_results")]
    pub max_results: usize,
}

fn default_min_total() -> u32 {
    1
}

fn default_max_results() -> usize {
    200
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SweepHit {
    pub seed: u32,
    #[serde(rename = "breakU16")]
    pub break_u16: u16,
    #[serde(rename = "totalMatched")]
    pub total_matched: u32,
    pub counts: BTreeMap<String, u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SweepResult {
    #[serde(rename = "jewelType")]
    pub jewel_type: u32,
    #[serde(rename = "socketId")]
    pub socket_id: u32,
    pub scanned: u32,
    pub cancelled: bool,
    #[serde(rename = "matchedTotal")]
    pub matched_total: usize,
    pub hits: Vec<SweepHit>,
}

struct SweepCompiled<'a> {
    jewel_type: u32,
    slot: u32,
    socket_id: u32,
    notables: Vec<u32>,
    pool: &'a CompiledPool,
    /// Pool index -> is counted toward `total_matched`.
    is_target: Vec<bool>,
    /// `(pool_idx, required_min)` for pool targets.
    pool_mins: Vec<(usize, u32)>,
    /// Non-pool targets (e.g. Desecrated Override IDs) tracked separately.
    override1_target: bool,
    override2_target: bool,
    override1_min: u32,
    override2_min: u32,
    min_total: u32,
    has_ov1: bool,
    has_ov2: bool,
}

impl<'a> SweepCompiled<'a> {
    fn eval_seed(
        &self,
        seed: u32,
        meta: &TimelessMeta,
        ov1: Option<&str>,
        ov2: Option<&str>,
        pool_counts: &mut [u32],
    ) -> Option<SweepHit> {
        let brk = compute_break_u16(seed, self.jewel_type, self.slot);

        let (ov_n1, ov_n2) = if self.jewel_type == 7 && self.has_ov1 {
            place_overrides(
                self.socket_id,
                brk,
                &meta.override_sockets,
                &meta.override_targets,
                ov1,
                ov2,
            )
        } else {
            (None, None)
        };

        for c in pool_counts.iter_mut() {
            *c = 0;
        }
        let mut ov1_cnt = 0u32;
        let mut ov2_cnt = 0u32;
        let mut total_matched = 0u32;

        for &nid in &self.notables {
            if let Some(id1) = ov_n1 {
                if nid == id1 {
                    ov1_cnt += 1;
                    if self.override1_target {
                        total_matched += 1;
                    }
                    continue;
                }
            }
            if let Some(id2) = ov_n2 {
                if self.has_ov2 && nid == id2 {
                    ov2_cnt += 1;
                    if self.override2_target {
                        total_matched += 1;
                    }
                    continue;
                }
            }
            let idx = roll_notable_idx(nid, brk, self.pool);
            pool_counts[idx] += 1;
            if self.is_target[idx] {
                total_matched += 1;
            }
        }

        if total_matched < self.min_total {
            return None;
        }
        for &(idx, req_min) in &self.pool_mins {
            if pool_counts[idx] < req_min {
                return None;
            }
        }
        if ov1_cnt < self.override1_min || ov2_cnt < self.override2_min {
            return None;
        }

        let mut counts = BTreeMap::new();
        if ov1_cnt > 0 {
            if let Some(id) = ov1 {
                counts.insert(id.to_string(), ov1_cnt);
            }
        }
        if ov2_cnt > 0 {
            if let Some(id) = ov2 {
                counts.insert(id.to_string(), ov2_cnt);
            }
        }
        for (idx, &cnt) in pool_counts.iter().enumerate() {
            if cnt > 0 {
                counts.insert(self.pool.ids[idx].clone(), cnt);
            }
        }

        Some(SweepHit {
            seed,
            break_u16: brk,
            total_matched,
            counts,
        })
    }
}

/// Sweep a range of Timeless Jewel seeds against target notable counts.
pub fn sweep_seeds(
    meta: &TimelessMeta,
    req: &SweepRequest,
    cancel: Option<&AtomicBool>,
    progress: Option<&(dyn Fn(u32, u32) + Sync)>,
) -> Result<SweepResult> {
    let pool = meta
        .compile_pool(req.jewel_type)
        .ok_or_else(|| CoreError::NotFound(format!("Missing pool for jewel type {}", req.jewel_type)))?;
    sweep_seeds_with_pool(meta, &pool, req, cancel, progress)
}

/// Sweep a range of Timeless Jewel seeds using a precompiled `CompiledPool`.
pub fn sweep_seeds_with_pool(
    meta: &TimelessMeta,
    pool: &CompiledPool,
    req: &SweepRequest,
    cancel: Option<&AtomicBool>,
    progress: Option<&(dyn Fn(u32, u32) + Sync)>,
) -> Result<SweepResult> {
    let jinfo = meta
        .jewel_type(req.jewel_type)
        .ok_or_else(|| CoreError::InvalidInput(format!("Unsupported jewel type: {}", req.jewel_type)))?;
    let sock = meta
        .socket(req.socket_id)
        .ok_or_else(|| CoreError::InvalidInput(format!("Unknown jewel socket: {}", req.socket_id)))?;

    let start = req.seed_start.unwrap_or(jinfo.seed_min).max(jinfo.seed_min);
    let end = req.seed_end.unwrap_or(jinfo.seed_max).min(jinfo.seed_max);
    if start > end {
        return Ok(SweepResult {
            jewel_type: req.jewel_type,
            socket_id: req.socket_id,
            scanned: 0,
            cancelled: false,
            matched_total: 0,
            hits: Vec::new(),
        });
    }

    let ov1 = if !req.override1.is_empty() {
        Some(req.override1.as_str())
    } else {
        None
    };
    let ov2 = if !req.override2.is_empty() {
        Some(req.override2.as_str())
    } else {
        None
    };

    let mut is_target = vec![false; pool.len()];
    let mut override1_target = false;
    let mut override2_target = false;
    for tid in &req.target_ids {
        if let Some(&idx) = pool.id_to_index.get(tid) {
            is_target[idx] = true;
        } else if ov1 == Some(tid.as_str()) {
            override1_target = true;
        } else if ov2 == Some(tid.as_str()) {
            override2_target = true;
        }
    }

    let mut pool_mins = Vec::new();
    let mut override1_min = 0u32;
    let mut override2_min = 0u32;
    for (tid, &min_c) in &req.per_id_min {
        if min_c == 0 {
            continue;
        }
        if let Some(&idx) = pool.id_to_index.get(tid) {
            pool_mins.push((idx, min_c));
        } else if ov1 == Some(tid.as_str()) {
            override1_min = override1_min.max(min_c);
        } else if ov2 == Some(tid.as_str()) {
            override2_min = override2_min.max(min_c);
        }
    }

    let compiled = SweepCompiled {
        jewel_type: req.jewel_type,
        slot: sock.slot,
        socket_id: req.socket_id,
        notables: sock.notables.clone(),
        pool,
        is_target,
        pool_mins,
        override1_target,
        override2_target,
        override1_min,
        override2_min,
        min_total: req.min_total,
        has_ov1: ov1.is_some(),
        has_ov2: ov2.is_some(),
    };

    let total_seeds = end - start + 1;
    let cancelled: bool;
    let mut hits: Vec<SweepHit>;
    let scanned: u32;

    #[cfg(feature = "parallel")]
    {
        const CHUNK: u32 = 512;
        let done_counter = AtomicU32::new(0);
        let cancel_flag = AtomicBool::new(false);
        let chunk_starts: Vec<u32> = (start..=end).step_by(CHUNK as usize).collect();

        let partial: Vec<(u32, Vec<SweepHit>)> = chunk_starts
            .par_iter()
            .map(|&cs| {
                if cancel.is_some_and(|c| c.load(Ordering::Relaxed))
                    || cancel_flag.load(Ordering::Relaxed)
                {
                    cancel_flag.store(true, Ordering::Relaxed);
                    return (0u32, Vec::new());
                }
                let ce = cs.saturating_add(CHUNK - 1).min(end);
                let mut local_hits = Vec::new();
                let mut pool_counts = vec![0u32; compiled.pool.len()];
                let mut count = 0u32;
                for seed in cs..=ce {
                    if let Some(hit) = compiled.eval_seed(seed, meta, ov1, ov2, &mut pool_counts) {
                        local_hits.push(hit);
                    }
                    count += 1;
                }
                let done = done_counter.fetch_add(count, Ordering::Relaxed) + count;
                if let Some(cb) = progress {
                    cb(done, total_seeds);
                }
                (count, local_hits)
            })
            .collect();

        let mut total_scanned = 0u32;
        hits = Vec::new();
        for (cnt, mut lh) in partial {
            total_scanned += cnt;
            hits.append(&mut lh);
        }
        scanned = total_scanned;
        cancelled = cancel_flag.load(Ordering::Relaxed)
            || cancel.is_some_and(|c| c.load(Ordering::Relaxed));
    }

    #[cfg(not(feature = "parallel"))]
    {
        let mut pool_counts = vec![0u32; compiled.pool.len()];
        hits = Vec::new();
        let mut count = 0u32;
        let mut was_cancelled = false;
        for seed in start..=end {
            if (count & 0xFF) == 0 && cancel.is_some_and(|c| c.load(Ordering::Relaxed)) {
                was_cancelled = true;
                break;
            }
            if let Some(hit) = compiled.eval_seed(seed, meta, ov1, ov2, &mut pool_counts) {
                hits.push(hit);
            }
            count += 1;
            if (count & 0x1FF) == 0 {
                if let Some(cb) = progress {
                    cb(count, total_seeds);
                }
            }
        }
        if !was_cancelled {
            if let Some(cb) = progress {
                cb(count, total_seeds);
            }
        }
        cancelled = was_cancelled;
        scanned = count;
    }

    hits.sort_by(|a, b| {
        b.total_matched
            .cmp(&a.total_matched)
            .then_with(|| a.seed.cmp(&b.seed))
    });
    let matched_total = hits.len();
    if req.max_results > 0 && hits.len() > req.max_results {
        hits.truncate(req.max_results);
    }

    Ok(SweepResult {
        jewel_type: req.jewel_type,
        socket_id: req.socket_id,
        scanned,
        cancelled,
        matched_total,
        hits,
    })
}
