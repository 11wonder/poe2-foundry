//! Differential parity harness utilities shared across `p2f-parity` integration tests.

use std::io::Read;
use std::path::PathBuf;

use base64::engine::general_purpose::URL_SAFE;
use base64::Engine as _;
use flate2::read::GzDecoder;
use serde_json::Value;

pub use p2f_core;
pub use p2f_core::datapack::DataPack;

/// Repository root (`D:\Projects\poe2-third\poe2-foundry`).
pub fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("crates dir")
        .parent()
        .expect("repo root")
        .to_path_buf()
}

/// Path to compiled DataPack `dist/packs/1.0.1`.
pub fn pack_dir() -> PathBuf {
    repo_root().join("dist").join("packs").join("1.0.1")
}

/// Open the compiled read-only `1.0.1` DataPack.
pub fn open_pack() -> DataPack {
    DataPack::open(pack_dir()).expect("open compiled datapack 1.0.1")
}

/// Load a golden fixture JSON file from `tools/parity/goldens/<name>`.
pub fn load_golden(name: &str) -> Value {
    let path = repo_root().join("tools").join("parity").join("goldens").join(name);
    let raw = std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("read golden {}: {e}", path.display()));
    serde_json::from_str(&raw)
        .unwrap_or_else(|e| panic!("parse golden {}: {e}", path.display()))
}

/// Split an INTL/TW Trade 2 gzip URL into `(url_prefix, gunzipped_json_payload)`.
///
/// Python's `gzip.compress` embeds a wall-clock mtime header, so comparing the
/// prefix and gunzipped JSON payload verifies byte-exact query semantics.
pub fn decode_gzip_trade_url(url: &str) -> (String, String) {
    let (prefix, b64) = url.rsplit_once('/').expect("gzip trade url must contain '/'");
    let compressed = URL_SAFE
        .decode(b64)
        .expect("gzip trade url suffix must be valid url-safe base64");
    let mut decoder = GzDecoder::new(&compressed[..]);
    let mut out = String::new();
    decoder
        .read_to_string(&mut out)
        .expect("gzip trade url payload must decompress cleanly");
    (prefix.to_string(), out)
}
