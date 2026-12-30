//! Zero-dependency Server-Sent Events (SSE) streaming body with automatic
//! `CancelToken` cancellation when the client disconnects and Axum drops the body.

use std::convert::Infallible;
use std::pin::Pin;
use std::task::{Context, Poll};

use axum::body::{Body, Bytes, HttpBody};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::Response;
use p2f_ai::CancelToken;
use tokio::sync::mpsc;

/// Guard that cancels the associated AI run when dropped (e.g. client disconnect).
struct CancelOnDrop {
    token: CancelToken,
    on_drop: Option<Box<dyn FnOnce() + Send>>,
}

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.token.cancel();
        if let Some(cb) = self.on_drop.take() {
            cb();
        }
    }
}

/// Streaming `HttpBody` backed by a bounded `tokio::sync::mpsc::Receiver<Bytes>`.
pub struct SseMpscBody {
    rx: mpsc::Receiver<Bytes>,
    _cancel: CancelOnDrop,
}

impl HttpBody for SseMpscBody {
    type Data = Bytes;
    type Error = Infallible;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<http_body::Frame<Self::Data>, Self::Error>>> {
        match self.rx.poll_recv(cx) {
            Poll::Ready(Some(chunk)) => Poll::Ready(Some(Ok(http_body::Frame::data(chunk)))),
            Poll::Ready(None) => Poll::Ready(None),
            Poll::Pending => Poll::Pending,
        }
    }
}

/// Encode a JSON payload as a single SSE frame.
pub fn encode_sse_frame(event_name: Option<&str>, data: &serde_json::Value) -> Bytes {
    let payload = serde_json::to_string(data).unwrap_or_else(|_| "{}".to_string());
    let mut out = String::with_capacity(payload.len() + 32);
    if let Some(name) = event_name {
        out.push_str("event: ");
        out.push_str(name);
        out.push('\n');
    }
    for line in payload.split('\n') {
        out.push_str("data: ");
        out.push_str(line);
        out.push('\n');
    }
    out.push('\n');
    Bytes::from(out)
}

/// Encode the terminal `[DONE]` marker frame.
pub fn encode_sse_done() -> Bytes {
    Bytes::from_static(b"data: [DONE]\n\n")
}

/// Build an SSE `Response` that cancels `cancel_token` automatically when dropped.
pub fn sse_response(
    rx: mpsc::Receiver<Bytes>,
    cancel_token: CancelToken,
    on_drop: impl FnOnce() + Send + 'static,
) -> Response {
    let body = Body::new(SseMpscBody {
        rx,
        _cancel: CancelOnDrop {
            token: cancel_token,
            on_drop: Some(Box::new(on_drop)),
        },
    });
    let mut resp = Response::new(body);
    *resp.status_mut() = StatusCode::OK;
    let headers = resp.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/event-stream; charset=utf-8"),
    );
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-cache, no-transform"),
    );
    headers.insert(header::CONNECTION, HeaderValue::from_static("keep-alive"));
    headers.insert("x-accel-buffering", HeaderValue::from_static("no"));
    resp
}
