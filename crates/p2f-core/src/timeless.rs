//! Bit-exact PoE2 Timeless Jewel engine (TinyMT32, Heroic Tragedy & Undying Hate, parallel sweep, Trade 2 URLs).

/// Exact 2^32 upper bound used for modulo rejection sampling (never truncate to `u32`).
pub const UINT32_RANGE: u64 = 1u64 << 32;
pub const LIMIT_101: u64 = UINT32_RANGE - (UINT32_RANGE % 101);
pub const MAT1: u32 = 0x8F70_11EE;
pub const MAT2: u32 = 0xFC78_FF1F;
pub const TMAT: u32 = 0x3793_FDFF;
