//! Structured HTTP error mapping for `p2f-server`.

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::json;

use p2f_adapters::AdapterError;
use p2f_ai::AiError;
use p2f_core::CoreError;

#[derive(Debug)]
pub enum AppError {
    BadRequest(String),
    Unauthorized(String),
    Forbidden(String),
    NotFound(String),
    PayloadTooLarge(String),
    BadGateway(String),
    Internal(String),
}

impl AppError {
    pub fn status_code(&self) -> StatusCode {
        match self {
            Self::BadRequest(_) => StatusCode::BAD_REQUEST,
            Self::Unauthorized(_) => StatusCode::UNAUTHORIZED,
            Self::Forbidden(_) => StatusCode::FORBIDDEN,
            Self::NotFound(_) => StatusCode::NOT_FOUND,
            Self::PayloadTooLarge(_) => StatusCode::PAYLOAD_TOO_LARGE,
            Self::BadGateway(_) => StatusCode::BAD_GATEWAY,
            Self::Internal(_) => StatusCode::INTERNAL_SERVER_ERROR,
        }
    }

    pub fn message(&self) -> &str {
        match self {
            Self::BadRequest(m)
            | Self::Unauthorized(m)
            | Self::Forbidden(m)
            | Self::NotFound(m)
            | Self::PayloadTooLarge(m)
            | Self::BadGateway(m)
            | Self::Internal(m) => m,
        }
    }

    pub fn code(&self) -> &'static str {
        match self {
            Self::BadRequest(_) => "bad_request",
            Self::Unauthorized(_) => "unauthorized",
            Self::Forbidden(_) => "forbidden",
            Self::NotFound(_) => "not_found",
            Self::PayloadTooLarge(_) => "payload_too_large",
            Self::BadGateway(_) => "bad_gateway",
            Self::Internal(_) => "internal_error",
        }
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let status = self.status_code();
        if status.is_server_error() {
            tracing::error!(status = status.as_u16(), code = self.code(), error = %self.message());
        }
        let body = json!({
            "error": self.message(),
            "code": self.code(),
        });
        (status, Json(body)).into_response()
    }
}

impl From<CoreError> for AppError {
    fn from(err: CoreError) -> Self {
        match err {
            CoreError::InvalidInput(m) | CoreError::Codec(m) => Self::BadRequest(m),
            CoreError::NotFound(m) => Self::NotFound(m),
            CoreError::DataPack(m) => Self::Internal(m),
        }
    }
}

impl From<AiError> for AppError {
    fn from(err: AiError) -> Self {
        match err {
            AiError::InvalidInput(m) => Self::BadRequest(m),
            AiError::SsrfBlocked(m) => Self::Forbidden(m),
            AiError::Http { status, body } => {
                Self::BadGateway(format!("provider HTTP {status}: {body}"))
            }
            AiError::Network(m) | AiError::Protocol(m) => Self::BadGateway(m),
            AiError::Timeout(secs) => Self::BadGateway(format!("provider timeout after {secs}s")),
            AiError::Cancelled => Self::BadRequest("cancelled".to_string()),
            AiError::Core(c) => c.into(),
            AiError::Serde(e) => Self::BadRequest(format!("serialization error: {e}")),
        }
    }
}

impl From<AdapterError> for AppError {
    fn from(err: AdapterError) -> Self {
        match err {
            AdapterError::Ssrf(m) => Self::Forbidden(m),
            AdapterError::Validation(m) => Self::BadRequest(m),
            AdapterError::NotFound(m) => Self::NotFound(m),
            AdapterError::Core(c) => c.into(),
            other => Self::BadGateway(other.to_string()),
        }
    }
}

pub type AppResult<T> = std::result::Result<T, AppError>;
