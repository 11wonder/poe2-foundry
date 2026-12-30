//! Input expansion (`@file` / `-`), DataDir/DataPack resolution, and JSON output helpers.

use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::str::FromStr;

use p2f_adapters::paths::{resolve_data_dir, AppMode, ResolvedDataDir};
use p2f_adapters::{ActivePackPointer, ACTIVE_POINTER_FILE};
use p2f_core::model::Lang;
use serde_json::Value;

/// Expand a CLI argument that may be:
/// - `"-"` to read UTF-8 text from stdin
/// - `"@<path>"` to read UTF-8 text from a file
/// - otherwise the literal argument value.
pub fn read_arg_input(raw: &str) -> Result<String, String> {
    let text = if raw == "-" {
        let mut buf = String::new();
        io::stdin()
            .read_to_string(&mut buf)
            .map_err(|e| format!("failed to read stdin: {e}"))?;
        buf
    } else if let Some(path_str) = raw.strip_prefix('@') {
        if path_str.is_empty() {
            return Err("empty file path after '@' prefix".to_string());
        }
        fs::read_to_string(path_str)
            .map_err(|e| format!("failed to read input file '{path_str}': {e}"))?
    } else {
        raw.to_string()
    };
    Ok(text.strip_prefix('\u{feff}').unwrap_or(&text).to_string())
}

/// Read and parse a JSON argument using [`read_arg_input`].
pub fn read_json_arg(raw: &str) -> Result<Value, String> {
    let text = read_arg_input(raw)?;
    serde_json::from_str(text.trim())
        .map_err(|e| format!("invalid JSON argument: {e}"))
}

/// Parse `--lang` (`zh|en|tw`).
pub fn parse_lang(raw: &str) -> Result<Lang, String> {
    Lang::from_str(raw)
}

/// Resolve CLI data directory (`--data-dir` > `P2F_DATA_DIR` > `~/.p2f`).
pub fn resolve_cli_data_dir(override_dir: Option<&Path>) -> Result<ResolvedDataDir, String> {
    resolve_data_dir(AppMode::Cli, override_dir).map_err(|e| e.to_string())
}

/// Resolve the active compiled DataPack directory:
/// 1. Explicit `--pack-dir` / `P2F_PACK_DIR`
/// 2. `<data_dir>/packs/active.json` -> `<data_dir>/packs/<pointer.path>`
/// 3. `./dist/packs/1.0.1` if present in the current working directory.
pub fn resolve_pack_dir(data_dir: &Path, pack_override: Option<&Path>) -> Result<PathBuf, String> {
    if let Some(dir) = pack_override {
        if !dir.as_os_str().is_empty() {
            if !dir.is_dir() {
                return Err(format!(
                    "specified DataPack directory does not exist: '{}'",
                    dir.display()
                ));
            }
            return Ok(dir.to_path_buf());
        }
    }

    let pointer_path = data_dir.join("packs").join(ACTIVE_POINTER_FILE);
    if pointer_path.is_file() {
        let raw = fs::read(&pointer_path)
            .map_err(|e| format!("failed to read '{}': {e}", pointer_path.display()))?;
        let ptr: ActivePackPointer = serde_json::from_slice(&raw)
            .map_err(|e| format!("corrupt active pack pointer '{}': {e}", pointer_path.display()))?;
        let candidate = data_dir.join("packs").join(&ptr.path);
        if candidate.is_dir() {
            return Ok(candidate);
        }
    }

    let cwd_fallback = PathBuf::from("dist").join("packs").join("1.0.1");
    if cwd_fallback.join("core.sqlite").is_file() {
        return Ok(cwd_fallback);
    }

    Err(format!(
        "no DataPack found (checked --pack-dir/P2F_PACK_DIR, '{}', and '{}')",
        pointer_path.display(),
        cwd_fallback.display()
    ))
}

/// Emit a JSON value cleanly to `--out <file>` or stdout.
pub fn emit_json(value: &Value, out_path: Option<&Path>) -> Result<(), String> {
    let encoded = serde_json::to_string_pretty(value)
        .map_err(|e| format!("failed to serialize JSON output: {e}"))?;
    if let Some(path) = out_path {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).map_err(|e| {
                    format!(
                        "failed to create output directory '{}': {e}",
                        parent.display()
                    )
                })?;
            }
        }
        fs::write(path, format!("{encoded}\n"))
            .map_err(|e| format!("failed to write output file '{}': {e}", path.display()))?;
    } else {
        let mut stdout = io::stdout().lock();
        stdout
            .write_all(encoded.as_bytes())
            .and_then(|_| stdout.write_all(b"\n"))
            .and_then(|_| stdout.flush())
            .map_err(|e| format!("failed to write stdout: {e}"))?;
    }
    Ok(())
}

/// Split a comma- or whitespace-separated string into non-empty trimmed tokens.
pub fn split_keywords(raw: &str) -> Vec<String> {
    raw.split(|c: char| c == ',' || c == '，' || c.is_whitespace())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect()
}
