//! Canonical domain DTOs shared across CLI, Axum server, Tauri IPC, and TypeScript (`ts-rs`).

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Supported catalog and UI languages.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum Lang {
    Zh,
    En,
    Tw,
}

impl Lang {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Zh => "zh",
            Self::En => "en",
            Self::Tw => "tw",
        }
    }
}
