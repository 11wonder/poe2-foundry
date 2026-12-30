//! Windows-first data directory resolution with read-only fallback.

use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{AdapterError, Result};

/// Runtime mode controlling default data directory resolution.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AppMode {
    Desktop,
    Cli,
}

/// Provenance of the resolved data directory.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DataDirSource {
    CliFlag,
    EnvVar,
    ExeRelative,
    LocalAppDataFallback,
    HomeDefault,
}

/// Result of resolving the active PoE2 Foundry data directory.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolvedDataDir {
    pub path: PathBuf,
    pub source: DataDirSource,
    pub fallback_reason: Option<String>,
}

/// Resolve the data directory using process environment variables and executable path.
///
/// Precedence:
/// 1. `cli_override` (`--data-dir`)
/// 2. `P2F_DATA_DIR` environment variable
/// 3. Mode default:
///    - `AppMode::Desktop`: `<exe_dir>/data` with write-probe fallback to `%LOCALAPPDATA%\PoE2Foundry\data`
///    - `AppMode::Cli`: `~/.p2f`
pub fn resolve_data_dir(mode: AppMode, cli_override: Option<&Path>) -> Result<ResolvedDataDir> {
    let env_data_dir = std::env::var("P2F_DATA_DIR").ok();
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf));
    let local_app_data = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    let home_dir = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from);

    resolve_data_dir_with_env(
        mode,
        cli_override,
        env_data_dir.as_deref(),
        exe_dir.as_deref(),
        local_app_data.as_deref(),
        home_dir.as_deref(),
    )
}

/// Deterministic data-dir resolution using explicit environment inputs and real write probe.
pub fn resolve_data_dir_with_env(
    mode: AppMode,
    cli_override: Option<&Path>,
    env_data_dir: Option<&str>,
    exe_dir: Option<&Path>,
    local_app_data: Option<&Path>,
    home_dir: Option<&Path>,
) -> Result<ResolvedDataDir> {
    resolve_data_dir_with_probe(
        mode,
        cli_override,
        env_data_dir,
        exe_dir,
        local_app_data,
        home_dir,
        default_write_probe,
    )
}

/// Fully deterministic data-dir resolution with an injectable write probe.
pub fn resolve_data_dir_with_probe<F>(
    mode: AppMode,
    cli_override: Option<&Path>,
    env_data_dir: Option<&str>,
    exe_dir: Option<&Path>,
    local_app_data: Option<&Path>,
    home_dir: Option<&Path>,
    mut write_probe: F,
) -> Result<ResolvedDataDir>
where
    F: FnMut(&Path) -> std::io::Result<()>,
{
    if let Some(dir) = cli_override {
        if !dir.as_os_str().is_empty() {
            return Ok(ResolvedDataDir {
                path: dir.to_path_buf(),
                source: DataDirSource::CliFlag,
                fallback_reason: None,
            });
        }
    }

    if let Some(raw) = env_data_dir {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return Ok(ResolvedDataDir {
                path: PathBuf::from(trimmed),
                source: DataDirSource::EnvVar,
                fallback_reason: None,
            });
        }
    }

    match mode {
        AppMode::Desktop => {
            let fallback_candidate = local_app_data
                .filter(|p| !p.as_os_str().is_empty())
                .map(|p| p.join("PoE2Foundry").join("data"))
                .or_else(|| {
                    home_dir
                        .filter(|p| !p.as_os_str().is_empty())
                        .map(|p| p.join(".local").join("share").join("PoE2Foundry").join("data"))
                });

            if let Some(ed) = exe_dir.filter(|p| !p.as_os_str().is_empty()) {
                let portable = ed.join("data");
                match write_probe(&portable) {
                    Ok(()) => {
                        return Ok(ResolvedDataDir {
                            path: portable,
                            source: DataDirSource::ExeRelative,
                            fallback_reason: None,
                        });
                    }
                    Err(err) => {
                        if let Some(fb) = fallback_candidate {
                            return Ok(ResolvedDataDir {
                                path: fb,
                                source: DataDirSource::LocalAppDataFallback,
                                fallback_reason: Some(format!(
                                    "exe-relative data dir '{}' is not writable: {err}",
                                    portable.display()
                                )),
                            });
                        }
                        return Err(AdapterError::Io(err));
                    }
                }
            }

            if let Some(fb) = fallback_candidate {
                return Ok(ResolvedDataDir {
                    path: fb,
                    source: DataDirSource::LocalAppDataFallback,
                    fallback_reason: Some("executable directory unavailable".to_string()),
                });
            }

            Err(AdapterError::Validation(
                "unable to determine Desktop data directory (no exe_dir, LOCALAPPDATA, or HOME)"
                    .to_string(),
            ))
        }
        AppMode::Cli => {
            let home = home_dir
                .filter(|p| !p.as_os_str().is_empty())
                .ok_or_else(|| {
                    AdapterError::Validation(
                        "unable to determine CLI data directory (HOME/USERPROFILE unset)"
                            .to_string(),
                    )
                })?;
            Ok(ResolvedDataDir {
                path: home.join(".p2f"),
                source: DataDirSource::HomeDefault,
                fallback_reason: None,
            })
        }
    }
}

/// Probe whether `dir` is writable by creating, flushing, and deleting a temporary file.
pub fn default_write_probe(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let probe_name = format!(".p2f_write_probe_{}", crate::error::random_uuid_v4());
    let probe_path = dir.join(probe_name);
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe_path)?;
    let write_res = file.write_all(b"ok").and_then(|_| file.sync_all());
    drop(file);
    let _ = std::fs::remove_file(&probe_path);
    write_res
}
