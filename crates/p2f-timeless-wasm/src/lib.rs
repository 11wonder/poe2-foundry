//! WASM bindings for the bit-exact PoE2 Timeless Jewel engine (`p2f-core::timeless`).

use wasm_bindgen::prelude::*;

/// Placeholder health check confirming the WASM module loaded.
#[wasm_bindgen]
pub fn p2f_timeless_wasm_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}
