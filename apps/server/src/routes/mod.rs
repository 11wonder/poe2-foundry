//! Axum route assembly for `p2f-server`.

pub mod ai;
pub mod build;
pub mod catalog;
pub mod compute;

use axum::extract::DefaultBodyLimit;
use axum::http::header::{CACHE_CONTROL, HeaderValue};
use axum::middleware::{self, Next};
use axum::response::Response;
use axum::routing::{get, post};
use axum::Router;
use tower_http::cors::CorsLayer;
use tower_http::services::{ServeDir, ServeFile};
use tower_http::trace::TraceLayer;

use crate::auth::require_api_token;
use crate::state::AppState;

async fn immutable_cache_header(req: axum::extract::Request, next: Next) -> Response {
    let mut resp = next.run(req).await;
    if resp.status().is_success() {
        resp.headers_mut().insert(
            CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=31536000, immutable"),
        );
    }
    resp
}

/// Hard request body cap (20 MiB: accommodates up to 3 base64 vision images or 10 MiB PoB XML).
const MAX_REQUEST_BODY_BYTES: usize = 20 * 1024 * 1024;

/// Assemble the complete stateless `/api/v1/*` + `/pack-assets/*` + SPA router.
pub fn build_router(state: AppState) -> Router {
    let api = Router::new()
        // Health & Config
        .route("/api/v1/health", get(catalog::health))
        .route("/api/v1/config", get(catalog::config))
        // Catalog, Search, Detail, Hover, Slug Map
        .route("/api/v1/catalog/{kind}", get(catalog::get_catalog))
        .route("/api/v1/search/{kind}", post(catalog::search_catalog))
        .route("/api/v1/unique/{slug}", get(catalog::get_unique))
        .route("/api/v1/skill/{slug}", get(catalog::get_skill))
        .route("/api/v1/hover/keywords", get(catalog::hover_keywords))
        .route("/api/v1/slug-map", get(catalog::slug_map))
        // Compute, Passive Tree & Timeless Jewel Engine
        .route("/api/v1/calc/mod-probability", post(compute::calc_probability))
        .route("/api/v1/search/mechanism", post(compute::mechanism))
        .route("/api/v1/skills/rank", post(compute::skills_rank))
        .route("/api/v1/passive/path", post(compute::passive_path))
        .route("/api/v1/passive/graph", get(compute::passive_graph))
        .route("/api/v1/passive/atlas", get(compute::passive_atlas))
        .route("/api/v1/planner/edit-preview", post(compute::planner_edit_preview))
        .route("/api/v1/timeless/meta", get(compute::timeless_meta))
        .route("/api/v1/timeless/inspect", post(compute::timeless_inspect))
        .route("/api/v1/timeless/sweep", post(compute::timeless_sweep))
        .route("/api/v1/timeless/trade-url", post(compute::timeless_trade_url))
        // Build Import, Decorate, Diagnose & Lossless PoB2 Editor
        .route("/api/v1/build/import", post(build::build_import))
        .route("/api/v1/build/parse-decorate", post(build::build_parse_decorate))
        .route("/api/v1/build/diagnose", post(build::build_diagnose))
        .route("/api/v1/pob/editor/inspect", post(build::pob_inspect))
        .route("/api/v1/pob/editor/preview", post(build::pob_preview))
        .route("/api/v1/pob/editor/edit", post(build::pob_edit))
        .route("/api/v1/pob/editor/export", post(build::pob_export))
        .route("/api/v1/pob/editor/apply-tree", post(build::pob_apply_tree))
        .route("/api/v1/pob/editor/gear", post(build::pob_gear))
        .route("/api/v1/pob/editor/gear-search", post(build::pob_gear_search))
        .route("/api/v1/pob/editor/gear-mods", post(build::pob_gear_mods))
        .route("/api/v1/pob/editor/gem-search", post(build::pob_gem_search))
        // AI Vision, Provider Models & SSE Chat Stream
        .route("/api/v1/vision/parse", post(ai::vision_parse))
        .route("/api/v1/providers/models", post(ai::providers_models))
        .route("/api/v1/chat/stream", post(ai::chat_stream))
        .route("/api/v1/chat/cancel", post(ai::chat_cancel))
        .layer(middleware::from_fn_with_state(state.clone(), require_api_token));

    let mut router = api;

    // Optional immutable media asset serving (traversal-safe via tower_http::services::ServeDir).
    if let Some(media_dir) = &state.media_dir {
        if media_dir.is_dir() {
            let assets = Router::new()
                .fallback_service(ServeDir::new(media_dir).precompressed_br().precompressed_gzip())
                .layer(middleware::from_fn(immutable_cache_header));
            router = router.nest("/pack-assets", assets);

            // Legacy path aliases so direct `/unique-images/*`, `/skill-icons/*`, etc. also resolve.
            // Note: do NOT mount `/assets` here because Vite serves its SPA JS/CSS bundles from `/assets/*`;
            // UI chrome and fonts are served canonically under `/pack-assets/ui/*` and `/pack-assets/font/*`.
            const LEGACY_MOUNTS: &[(&str, &str)] = &[
                ("/unique-images", "unique"),
                ("/skill-icons", "skill"),
                ("/base-images", "base"),
                ("/crafting-images", "crafting"),
                ("/emotion-images", "emotion"),
                ("/liquid-emotions", "emotion"),
                ("/ascendancy-images", "ascendancy"),
                ("/passive-assets", "passive"),
            ];
            for (mount, subdir) in LEGACY_MOUNTS {
                let target = media_dir.join(subdir);
                if target.is_dir() {
                    let alias = Router::new()
                        .fallback_service(
                            ServeDir::new(target).precompressed_br().precompressed_gzip(),
                        )
                        .layer(middleware::from_fn(immutable_cache_header));
                    router = router.nest(mount, alias);
                }
            }
        }
    }

    // Optional static SPA hosting (fallback to index.html for client-side routes).
    if let Some(web_dir) = &state.web_dir {
        let index = web_dir.join("index.html");
        if web_dir.is_dir() && index.is_file() {
            let spa = ServeDir::new(web_dir).not_found_service(ServeFile::new(index));
            router = router.fallback_service(spa);
        }
    }

    router
        .layer(DefaultBodyLimit::max(MAX_REQUEST_BODY_BYTES))
        .layer(CorsLayer::permissive())
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}
