//! Stateless Axum HTTP/SSE server library for PoE2 Foundry.
//!
//! Exports `build_router(state) -> Router` so integration tests and external
//! launchers can embed the server cleanly without touching disk or globals.

pub mod auth;
pub mod config;
pub mod error;
pub mod routes;
pub mod sse;
pub mod state;

pub use config::{OperatorLlmConfig, ServerConfig};
pub use routes::build_router;
pub use state::AppState;
