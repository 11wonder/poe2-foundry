# Multi-stage production Dockerfile for PoE2 Foundry stateless server (`p2f-server`).
#
# Stage 1: Build React SPA (`apps/web/dist`) using Node 22 + pnpm
# Stage 2: Compile static-SQLite Rust binary (`p2f-server`) using Rust 1.96
# Stage 3: Minimal non-root Debian runtime compatible with `--read-only` rootfs

FROM node:22-alpine AS web-builder
WORKDIR /src
RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/ ./packages/
COPY apps/web/ ./apps/web/

RUN pnpm install --frozen-lockfile && pnpm --filter @p2f/web build

FROM rust:1.96-bookworm AS rust-builder
WORKDIR /src

COPY Cargo.toml Cargo.lock ./
COPY crates/ ./crates/
COPY apps/cli/ ./apps/cli/
COPY apps/server/ ./apps/server/

RUN cargo build --release --locked -p p2f-server

FROM debian:bookworm-slim AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 10001 p2f \
    && useradd --system --uid 10001 --gid p2f --home-dir /nonexistent --shell /usr/sbin/nologin p2f

COPY --from=rust-builder /src/target/release/p2f-server /usr/local/bin/p2f-server
COPY --from=web-builder /src/apps/web/dist /app/web

ENV P2F_HOST=0.0.0.0 \
    P2F_PORT=8765 \
    P2F_PACK_DIR=/data/packs/1.0.1 \
    P2F_WEB_DIR=/app/web \
    RUST_LOG=info,tower_http=info

VOLUME ["/data/packs"]
EXPOSE 8765

USER 10001:10001

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD ["/usr/local/bin/p2f-server", "--help"]

ENTRYPOINT ["/usr/local/bin/p2f-server"]
