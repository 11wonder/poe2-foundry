//! Optional Bearer token authentication middleware for `/api/v1/*`.
//!
//! When `P2F_API_TOKEN` is unset, all requests pass through.
//! When set, every `/api/v1/*` endpoint except `/api/v1/health` requires
//! `Authorization: Bearer <token>` compared in constant time.

use axum::extract::{Request, State};
use axum::http::header::AUTHORIZATION;
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

use crate::error::AppError;
use crate::state::AppState;

/// Constant-time byte slice comparison (does not short-circuit on mismatch).
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    let mut diff = a.len() ^ b.len();
    let max_len = a.len().max(b.len());
    for i in 0..max_len {
        let ba = a.get(i).copied().unwrap_or(0);
        let bb = b.get(i).copied().unwrap_or(0);
        diff |= (ba ^ bb) as usize;
    }
    diff == 0
}

pub async fn require_api_token(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response {
    let Some(expected) = state.api_token.as_deref() else {
        return next.run(req).await;
    };

    let path = req.uri().path();
    // Only guard API routes; keep /api/v1/health public for liveness/readiness probes.
    if !path.starts_with("/api/v1/") || path == "/api/v1/health" {
        return next.run(req).await;
    }

    let provided = req
        .headers()
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|raw| raw.strip_prefix("Bearer "))
        .map(str::trim);

    match provided {
        Some(token) if constant_time_eq(token.as_bytes(), expected.as_bytes()) => {
            next.run(req).await
        }
        _ => AppError::Unauthorized("missing or invalid bearer token".to_string()).into_response(),
    }
}
