//! Bit-exact TinyMT32 PRNG and PoE2 1.0.1 Timeless Jewel rolling primitives
//! (compatible with PoB2 PR #3194).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::{LIMIT_101, MAT1, MAT2, TMAT, UINT32_RANGE};

/// Precompiled weighted pool for O(1)-per-entry integer-indexed rolling.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompiledPool {
    pub ids: Vec<String>,
    pub weights: Vec<u32>,
    pub totals: Vec<u32>,
    pub limits: Vec<u64>,
    pub id_to_index: BTreeMap<String, usize>,
}

impl CompiledPool {
    /// Compile a slice of `(id, weight)` entries into precomputed rejection-sampling limits.
    pub fn from_entries(entries: &[(String, u32)]) -> Self {
        let len = entries.len();
        let mut ids = Vec::with_capacity(len);
        let mut weights = Vec::with_capacity(len);
        let mut totals = Vec::with_capacity(len);
        let mut limits = Vec::with_capacity(len);
        let mut id_to_index = BTreeMap::new();
        let mut total: u64 = 0;

        for (idx, (id, w)) in entries.iter().enumerate() {
            id_to_index.insert(id.clone(), idx);
            ids.push(id.clone());
            weights.push(*w);
            total = total.wrapping_add(*w as u64);
            totals.push(total as u32);
            let lim = if total <= 1 {
                UINT32_RANGE
            } else {
                UINT32_RANGE - (UINT32_RANGE % total)
            };
            limits.push(lim);
        }

        Self {
            ids,
            weights,
            totals,
            limits,
            id_to_index,
        }
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.ids.len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.ids.is_empty()
    }
}

/// Bit-exact TinyMT32 generator matching PoE2's jewel seed algorithm.
#[derive(Debug, Clone, Copy)]
pub struct TinyMt32 {
    s0: u32,
    s1: u32,
    s2: u32,
    s3: u32,
}

#[inline]
fn mix(x: u32, mult: u32) -> u32 {
    (x ^ (x >> 27)).wrapping_mul(mult)
}

impl TinyMt32 {
    /// Initialize TinyMT32 state from an integer key slice.
    #[inline]
    pub fn init(keys: &[u32]) -> Self {
        let mut st = [0u32, MAT1, MAT2, TMAT];
        let klen = keys.len() as u32;

        let mut r = mix(st[0] ^ st[1] ^ st[3], 1_664_525);
        st[1] = st[1].wrapping_add(r);
        r = r.wrapping_add(klen);
        st[2] = st[2].wrapping_add(r);
        st[0] = r;

        let mut i: usize = 1;
        for j in 0..7usize {
            let i1 = (i + 1) & 3;
            let i2 = (i + 2) & 3;
            let i3 = (i + 3) & 3;
            r = mix(st[i] ^ st[i1] ^ st[i3], 1_664_525);
            st[i1] = st[i1].wrapping_add(r);
            let kv = if j < keys.len() { keys[j] } else { 0 };
            r = r.wrapping_add(kv).wrapping_add(i as u32);
            st[i2] = st[i2].wrapping_add(r);
            st[i] = r;
            i = i1;
        }

        for _ in 0..4usize {
            let i1 = (i + 1) & 3;
            let i2 = (i + 2) & 3;
            let i3 = (i + 3) & 3;
            let sum = st[i].wrapping_add(st[i1]).wrapping_add(st[i3]);
            r = mix(sum, 1_566_083_941);
            st[i1] ^= r;
            r = r.wrapping_sub(i as u32);
            st[i2] ^= r;
            st[i] = r;
            i = i1;
        }

        let mut rng = Self {
            s0: st[0],
            s1: st[1],
            s2: st[2],
            s3: st[3],
        };
        for _ in 0..8usize {
            rng.next_state();
        }
        rng
    }

    #[inline]
    fn next_state(&mut self) {
        let a = self.s3 ^ (self.s3 << 1);
        let mut b = (self.s0 & 0x7FFF_FFFF) ^ self.s1 ^ self.s2;
        b ^= (b >> 1) ^ a;
        let odd = if (b & 1) != 0 { 0xFFFF_FFFFu32 } else { 0u32 };
        self.s0 = self.s1;
        self.s1 = self.s2 ^ (MAT1 & odd);
        self.s2 = a ^ (b << 10) ^ (MAT2 & odd);
        self.s3 = b;
    }

    /// Advance the state and return the next tempered 32-bit unsigned output.
    #[inline]
    pub fn next_u32(&mut self) -> u32 {
        self.next_state();
        let t = self.s0.wrapping_add(self.s2 >> 8);
        self.s3 ^ t ^ if (t & 1) != 0 { TMAT } else { 0 }
    }
}

/// Compute the 16-bit break value for `(seed, jewel_type, slot)`.
#[inline]
pub fn compute_break_u16(seed: u32, jewel_type: u32, slot: u32) -> u16 {
    let mut rng = TinyMt32::init(&[seed, jewel_type, 1, slot, 0]);
    let out = rng.next_u32();
    ((out & 0xFFFF) as u16) ^ 0x8000
}

/// Roll the integer pool index of the notable replacement for `(node_id, brk_u16)`.
#[inline]
pub fn roll_notable_idx(node_id: u32, brk_u16: u16, pool: &CompiledPool) -> usize {
    let mut rng = TinyMt32::init(&[node_id, brk_u16 as u32, 12345]);

    loop {
        let u = rng.next_u32() as u64;
        if u < LIMIT_101 {
            break;
        }
    }

    let mut pick = 0usize;
    let len = pool.totals.len();
    for i in 0..len {
        let tot = pool.totals[i] as u64;
        let w = pool.weights[i] as u64;
        if tot <= 1 {
            if w > 0 {
                pick = i;
            }
        } else {
            let lim = pool.limits[i];
            let u = loop {
                let val = rng.next_u32() as u64;
                if val < lim {
                    break val;
                }
            };
            if (u % tot) < w {
                pick = i;
            }
        }
    }
    pick
}

/// Roll the notable ID string for `(node_id, brk_u16)` from a compiled pool.
pub fn roll_notable_id<'a>(node_id: u32, brk_u16: u16, pool: &'a CompiledPool) -> Option<&'a str> {
    if pool.is_empty() {
        return None;
    }
    let idx = roll_notable_idx(node_id, brk_u16, pool);
    pool.ids.get(idx).map(|s| s.as_str())
}

/// Override socket placement metadata for Undying Hate (`jewel_type == 7`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OverrideSocket {
    #[serde(rename = "accBase")]
    pub acc_base: u64,
    pub candidates: Vec<u32>,
}

/// Determine the 1 or 2 notable node IDs replaced by Desecrated Override notables.
pub fn place_overrides(
    socket_id: u32,
    brk_u16: u16,
    override_sockets: &BTreeMap<String, OverrideSocket>,
    override_targets: &BTreeMap<String, u64>,
    first_id: Option<&str>,
    second_id: Option<&str>,
) -> (Option<u32>, Option<u32>) {
    let key = socket_id.to_string();
    let Some(sock) = override_sockets.get(&key) else {
        return (None, None);
    };
    let Some(h1) = first_id.and_then(|id| override_targets.get(id).copied()) else {
        return (None, None);
    };
    let cands = &sock.candidates;
    let n = cands.len();
    if n == 0 {
        return (None, None);
    }

    let acc1 = h1.wrapping_add(sock.acc_base) % UINT32_RANGE;
    let key3 = if (cands[0] & 1) == 1 {
        cands[n - 1]
    } else {
        socket_id
    };
    let mut rng = TinyMt32::init(&[acc1 as u32, brk_u16 as u32, key3]);

    let mut idx0 = 0usize;
    if n > 1 {
        let n_u64 = n as u64;
        let lim = UINT32_RANGE - (UINT32_RANGE % n_u64);
        loop {
            let u = rng.next_u32() as u64;
            if u < lim {
                idx0 = (u % n_u64) as usize;
                break;
            }
        }
    }

    let h2 = second_id.and_then(|id| override_targets.get(id).copied());
    if let Some(h2_val) = h2 {
        if n > 1 {
            let step = if n == 2 {
                1usize
            } else {
                (((h2_val.wrapping_add(acc1)) % UINT32_RANGE) % ((n - 2) as u64) + 1) as usize
            };
            return (Some(cands[idx0]), Some(cands[(idx0 + step) % n]));
        }
    }
    (Some(cands[idx0]), None)
}
