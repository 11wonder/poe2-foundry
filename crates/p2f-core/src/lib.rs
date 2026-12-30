//! Pure, stateless computation engine for PoE2 Foundry.
//!
//! No network I/O, no disk writes, and no mutable global singletons live here.
//! Default features enable `parallel` (`rayon`) and `datapack` (`rusqlite`);
//! disable default features when compiling for `wasm32-unknown-unknown`.

pub mod catalog;
pub mod datapack;
pub mod diagnosis;
pub mod format;
pub mod model;
pub mod mods;
pub mod ninja;
pub mod pob;
pub mod timeless;
pub mod tree;

/// Core error type returned by `p2f-core` operations.
#[derive(Debug, thiserror::Error)]
pub enum CoreError {
    #[error("invalid input: {0}")]
    InvalidInput(String),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("datapack error: {0}")]
    DataPack(String),
    #[error("codec error: {0}")]
    Codec(String),
}

pub type Result<T> = std::result::Result<T, CoreError>;
