# PoE2 Foundry Architecture & Operations Guide

## 1. Monorepo Layout & Boundaries

PoE2 Foundry uses a Rust Cargo workspace paired with a pnpm TypeScript workspace and a standalone Python data-compilation pipeline.

| Path | Kind | Responsibility |
|---|---|---|
| `crates/p2f-core` | Rust crate | Pure computation core: catalogs, mods, passive tree BFS/planning, Timeless Jewel TinyMT32 engine, PoB2 XML/code codec & editor, poe.ninja import, diagnosis precheck, read-only SQLite DataPack loader. **No network, disk writes, or mutable globals** (enforced by `crates/p2f-parity/tests/pure_core_guard.rs`). |
| `crates/p2f-ai` | Rust crate | Stateless AI orchestration: 28 tools, 4-specialist router/synthesizer, OpenAI Chat/Responses & Anthropic Messages protocols, Vision OCR parser, outbound SSRF guard. |
| `crates/p2f-adapters` | Rust crate | Side-effecting outer ring: data-dir resolution, SSRF-hardened HTTP fetchers, OS Credential Manager (`keyring`) & Argon2id/AES-256-GCM vault, desktop-only SIWC OAuth2+PKCE, `.p2f.zip` backup codec, legacy migration, Ed25519 signed DataPack manager. |
| `crates/p2f-timeless-wasm` | Rust/WASM crate | Thin `wasm-bindgen` wrapper over `p2f-core::timeless` (`default-features = false`) for browser Web Workers (`wasm32-unknown-unknown`). |
| `crates/p2f-parity` | Rust test crate | Differential parity harness verifying `p2f-core` against golden fixtures in `tools/parity/goldens/` plus the `pure_core_guard` boundary test. |
| `apps/cli` (`p2f`) | Rust binary | Offline CLI and JSON-RPC 2.0 MCP stdio server (pretty JSON on `stdout`, logs on `stderr`). See [`apps/cli/SKILL.md`](../apps/cli/SKILL.md). |
| `apps/server` (`p2f-server`) | Rust binary | Stateless Axum HTTP/SSE server serving `/api/v1/*`, optional `/pack-assets/*`, and optional SPA static hosting. |
| `apps/web` (`@p2f/web`) | React + Vite | Shared web frontend (dark Cast-Iron Forge theme, no `Inter`, no `#000000`, no emojis, no Google Fonts). |
| `apps/desktop` | Tauri 2 (Windows) | Windows desktop shell (per-user NSIS `.exe` and portable `.zip`). Excluded from the root Cargo workspace (`Cargo.toml` `exclude = ["apps/desktop/src-tauri"]`). |
| `packages/p2f-types` | TS package | Shared TypeScript contracts. |
| `packages/p2f-backup-ts` | TS package | Browser-side `.p2f.zip` backup codec, WebCrypto PBKDF2/AES-256-GCM secrets envelope, conversation compression, legacy import helpers. |
| `packages/ui-canvas` | TS package | Canvas renderers for the passive tree and Timeless Jewel overlays. |
| `pipeline/` | Python 3.9+ | Stdlib-only scrapers (`pipeline/scrapers/`) and `compile_datapack.py`, compiling raw `output/` data into `core.sqlite`, `lang-{zh,en,tw}.sqlite` (FTS5 trigram + CJK `INSTR`), and `media-manifest.json`. |
| `tools/parity/` | Python harness | Golden exporter (`export_goldens.py`) and parity runner (`run_parity.py`) for upstream synchronization checks. |

### Architectural Boundary Rule

`p2f-core` is strictly pure. Every CI run executes `crates/p2f-parity/tests/pure_core_guard.rs`, which scans non-test production code in `crates/p2f-core/src/**/*.rs` and fails if any forbidden pattern appears (`reqwest`, `TcpStream`, `UdpSocket`, `fs::write`, `File::create`, `OpenOptions`, `static mut`).

## 2. Three-Mode Storage Contract

Directory resolution precedence in `crates/p2f-adapters/src/paths.rs`:
1. Explicit `--data-dir <dir>` CLI flag
2. `P2F_DATA_DIR` environment variable
3. Runtime mode default (below)

| Mode | Default Storage Location | Details |
|---|---|---|
| **Web** (`@p2f/web`) | Browser `localStorage` | Implemented in `apps/web/src/platform/localStorageAdapter.ts` with version-agnostic sharded keys (`p2f.meta`, `p2f.prefs`, `p2f.providers`, `p2f.secrets`, `p2f.unique_tags`, `p2f.logic.*`, `p2f.convs.index`/`p2f.conv.*`, `p2f.builds.index`/`p2f.build.*`, `p2f.trees.index`/`p2f.tree.*`). Keeps the 2 most recent conversations uncompressed (`DEFAULT_HOT_CONVERSATIONS = 2`) and auto-compresses older conversations via `@p2f/backup-ts`. Uses a conservative `5 MiB` quota ceiling with an `80%` high-watermark warning and an export prompt on `QuotaExceededError`. |
| **Desktop** (Windows only) | `<install_dir>\data\` (portable `.zip` & per-user NSIS `.exe`) | `AppMode::Desktop` runs a real write probe against `<exe_dir>\data\`. If the executable directory is read-only, it falls back automatically to `%LOCALAPPDATA%\PoE2Foundry\data\` and records `fallback_reason`. |
| **CLI** (`p2f`) | `~/.p2f/` (`%USERPROFILE%\.p2f` on Windows) | `AppMode::Cli` stores `user.db`, vaults, and active DataPack pointer under `~/.p2f/`. Override via `--data-dir` / `P2F_DATA_DIR` and `--pack-dir` / `P2F_PACK_DIR`. |

**Stateless Server (`p2f-server`)**: Holds no user state on disk. Opens the compiled DataPack read-only from `P2F_PACK_DIR` (default `dist/packs/1.0.1` or `/data/packs/1.0.1`), optionally serves immutable artwork at `/pack-assets/*` (`P2F_MEDIA_DIR`), and optionally hosts `apps/web/dist` with SPA fallback (`P2F_WEB_DIR`). Hard request body limit is `20 MiB`.

## 3. Security Model

### SSRF Protection & DNS Blocklist

Both `crates/p2f-adapters/src/ssrf.rs` and `crates/p2f-ai/src/ssrf.rs` enforce outbound SSRF controls on every HTTP client:
- `https_only` enabled by default; URL userinfo (`user:pass@host`) rejected.
- HTTP redirects disabled (`Policy::none()`) and system proxies bypassed (`no_proxy()`) so every hop passes the custom DNS resolver.
- Both URL literals and **post-DNS resolved IP addresses** are checked immediately before TCP connect, blocking:
  - Loopback (`127.0.0.0/8`, `::1`, `localhost`, `*.localhost`, `*.local`) unless explicitly enabled in tests
  - RFC1918 private ranges (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`)
  - Link-local & cloud metadata (`169.254.0.0/16`, `fe80::/10`, `metadata.google.internal`, `metadata.goog`, `metadata`, `instance-data`)
  - CGNAT (`100.64.0.0/10`), IPv6 ULA (`fc00::/7`), unspecified, multicast, broadcast, benchmarking (`198.18.0.0/15`), and reserved ranges (`240.0.0.0/4`)
- Server deployments may further restrict outbound LLM requests with `ALLOWED_LLM_HOSTS` (comma-separated exact host allowlist, intersected with any caller policy).

### BYOK vs. Operator-Keyed Server Mode

- **BYOK (default)**: Client requests supply LLM credentials per call. `p2f-server` validates the target URL synchronously before opening any SSE stream and never logs or persists caller API keys.
- **Operator-keyed fallback**: Optional `OPENAI_API_KEY`, `OPENAI_BASE_URL`, and `OPENAI_MODEL` environment variables apply only when a request omits BYOK credentials. Keys and `P2F_API_TOKEN` are redacted in `Debug` output.
- **API authentication**: When `P2F_API_TOKEN` is set, all `/api/v1/*` routes except `/api/v1/health` require `Authorization: Bearer <token>`, verified in constant time (`apps/server/src/auth.rs`).

### Zero-Knowledge Encrypted `.p2f.zip` Backups

Shared contract between `@p2f/backup-ts` and `crates/p2f-adapters/src/backup.rs`:
- Archive format: `poe2-foundry-bundle` v1 (`manifest.json`, `settings.json`, `providers.json`, `unique_tags.json`, `custom_logic/`, `trees/`, `builds/`, `conversations/`).
- Optional `secrets.enc.json` (`p2f-secrets-envelope` v1): encrypted client-side using **PBKDF2-HMAC-SHA256 (`600,000` iterations)** + **AES-256-GCM**. The server never sees the passphrase or plaintext secrets.
- Extraction hardening: `100 MiB` uncompressed ceiling, `10,000` entry cap, path-traversal checks, and Windows reserved-name (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`) rejection.
- OAuth exclusion: `isOAuthSecretKey` / `is_oauth_secret_key` strictly strips `oauth:*`, `oauth_*`, `chatgpt_oauth`, `refresh_token`, `access_token`, and `id_token` keys on both export and import.

### Local Secrets & Desktop-Only OAuth Loopback

- Local credentials use the OS Credential Manager (`keyring`), scoped by a SHA-256 hash of the canonical data directory path (`poe2-foundry:<hash16>`), or the portable Argon2id (`64 MiB`, `t=3`, `p=1`) + AES-256-GCM vault (`<data_dir>/vault.enc`). Portable mode stores an independent 32-byte random key in `<data_dir>/.vault.key` (decoupled from the directory path or drive letter, with `P2F_VAULT_PASSPHRASE` env override); legacy vaults keyed by `canonical_scope_hash(data_dir)` are migrated in place on first unlock.
- Sign in with ChatGPT (SIWC) OAuth2 + PKCE (`S256`) runs **strictly on Desktop** via an ephemeral loopback HTTP listener on `/auth/callback`. Tokens are stored exclusively inside `SecretsStore` under `oauth:chatgpt_siwc`; plaintext `chatgpt_oauth.json` is never written.

### Signed DataPacks

`crates/p2f-adapters/src/packs.rs` verifies updates independently of app binaries:
- Format: `poe2-foundry-datapack` v1 wrapped in `manifest.signed.json` (`manifest_json` + Ed25519 `signature_hex`).
- Checks Ed25519 signature, rejects symlinks and duplicate/traversal paths, verifies SHA-256 and exact byte size of every file (`core.sqlite`, `lang-*.sqlite`, `media-manifest.json`), then stages, swaps into `installed/`, and updates `active.json` atomically.
- Published independently by `.github/workflows/datapack-publish.yml` using `zstd -19` archives; signing is skipped gracefully in forks when `P2F_DATAPACK_SIGNING_KEY` is unset.

## 4. Dual-Track Upstream Sync SOP

Full ledger and history live in [`UPSTREAM_SYNC.md`](../UPSTREAM_SYNC.md).

| Remote / Branch | URL / Tracking | Policy |
|---|---|---|
| `upstream` | `https://github.com/11wonder/poe2-foundry.git` | Read-only upstream Python repository |
| `fork` | `https://github.com/<your-user>/poe2-foundry.git` | GitHub fork hosting the refactor branch |
| `upstream-main` | tracks `upstream/main` | Strict `--ff-only` mirror; zero refactor commits |
| `rust-tauri` / `refactor/rust-tauri` | dedicated refactor branch | Clean-break Rust + Tauri + React codebase; **never** `git merge upstream-main` |

Routine sync workflow:
1. Mirror upstream: `git fetch upstream; git checkout upstream-main; git merge --ff-only upstream/main; git push fork upstream-main:main`.
2. Review changes since `last_synced_sha` (`15b26f7` / `v0.4.0`): `git log --stat <last_synced_sha>..upstream-main`.
3. Port by layer:
   - **Data & scrapers**: sync `pipeline/scrapers/` and `output/`, then run `python pipeline/compile_datapack.py --verify`.
   - **Domain & AI**: export golden fixtures from an `upstream-main` worktree via `python tools/parity/export_goldens.py --upstream <worktree>`, verify with `python tools/parity/run_parity.py` (`cargo test -p p2f-parity`), and port diffs to `crates/p2f-core` / `crates/p2f-ai`.
   - **Frontend UX & i18n**: port design tokens, UX changes, and locale strings into `apps/web/`.
4. Skip replaced Python runtime modules (`web_ui.py`, `updater.py`, `shortcut.py`, `p2f_runtime.py`, `start.bat`, `start.command`).
5. Record the new synced SHA in `UPSTREAM_SYNC.md`.

## 5. CI/CD Workflows

| Workflow | Trigger | Outputs |
|---|---|---|
| `.github/workflows/ci.yml` | PR & push to `rust-tauri`, `refactor/rust-tauri`, `main` | DataPack compile/verify, `cargo test --workspace` (incl. `p2f-parity`, `pure_core_guard`), `wasm32-unknown-unknown` check, pnpm `typecheck`/`test`/`@p2f/web build`, Design/Emoji ban scan, Windows `desktop-check`. |
| `.github/workflows/release-windows.yml` | `workflow_dispatch` (manual) | Windows-only per-user NSIS `.exe`, portable `.zip`, `p2f-windows-x86_64.exe`, `SHA256SUMS.txt`, `LICENSE`, `NOTICE`. |
| `.github/workflows/release-server-docker.yml` | `workflow_dispatch` (manual) | Multi-arch (`linux/amd64`, `linux/arm64`) `p2f-server` image published to GHCR. |
| `.github/workflows/datapack-publish.yml` | `workflow_dispatch` (manual) | `zstd -19` SQLite archives, `media-manifest.json`, `manifest.json`, optional Ed25519 `manifest.signed.json`, `SHA256SUMS.txt` (zero binary rebuild). |

## 6. GPL-3.0 Compliance & Dependency Licenses

- **Project license**: Source code from `v0.4.0` onward is licensed under **GNU GPL v3.0 or later** (`GPL-3.0-or-later`; see [`LICENSE`](../LICENSE)).
- **Prior MIT notice**: Contributions from `v0.1.0`–`v0.3.4` remain documented under the MIT License in [`NOTICE`](../NOTICE).
- **Third-party algorithm reference**: The offline TinyMT32 Timeless Jewel engine is algorithmically compatible with Path of Building (PoE2) (MIT License; see [`NOTICE`](../NOTICE)).
- **Game data & artwork**: GPL-3.0 applies solely to source code and tooling scripts; Path of Exile 2 text, numeric data, icons, fonts, and artwork belong to Grinding Gear Games and are included for personal theorycrafting and educational use only.
- **GPL-3.0 §6(d) binary distribution**: Every Windows release attaches `LICENSE` and `NOTICE` alongside installers/archives and links directly to the corresponding tagged source tree.

### Rust Workspace Dependencies (`Cargo.toml`)

| Category | Crates | License |
|---|---|---|
| DataPack & SQLite | `rusqlite` (`bundled`, `modern_sqlite`) | MIT + Public Domain (SQLite) |
| Serialization & errors | `serde`, `serde_json`, `thiserror`, `ts-rs` | MIT / Apache-2.0 |
| Arithmetic & codecs | `rust_decimal`, `quick-xml`, `flate2`, `base64`, `zstd`, `zip` | MIT / Apache-2.0 |
| Text & Unicode | `regex`, `aho-corasick`, `unicode-normalization` | MIT / Apache-2.0 / Unlicense |
| Parallelism & WASM | `rayon`, `wasm-bindgen` | MIT / Apache-2.0 |
| Async / HTTP / CLI | `tokio`, `axum`, `tower-http`, `reqwest` (`rustls-tls`), `clap` | MIT / Apache-2.0 |
| Crypto & credentials | `ed25519-dalek`, `sha2`, `hex`, `argon2`, `aes-gcm`, `pbkdf2`, `hmac`, `keyring` | BSD-3-Clause / MIT / Apache-2.0 |
| Observability | `tracing`, `tracing-subscriber` | MIT |

### JavaScript / TypeScript Dependencies (`apps/web`, `packages/*`)

| Package | Version (installed) | License |
|---|---|---|
| `react`, `react-dom` | `19.3.1` | MIT |
| `zustand` | `5.1.1` | MIT |
| `@tanstack/react-virtual` | `3.15.5` | MIT |
| `@floating-ui/react` | `0.27.20` | MIT |
| `fflate` | `0.8.4` | MIT |
| `@fontsource/outfit`, `@fontsource/jetbrains-mono` | `5.3.1` | OFL-1.1 |
| `vite` | `6.4.6` | MIT |
| `vitest` | `3.2.7` | MIT |
| `typescript` | `5.9.3` | Apache-2.0 |
