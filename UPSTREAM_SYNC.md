# Upstream Sync Ledger

Tracks dual-track synchronization from `11wonder/poe2-foundry` (`upstream/main`) into the Rust + Tauri + React refactor branch (`refactor/rust-tauri`).

## Baseline Metadata

- **last_synced_sha**: `15b26f7` (`v0.4.0`)
- **data_version**: `1.0.1`
- **license**: GPL-3.0 (see `LICENSE` and `NOTICE`)

## Git Remotes & Branch Topology

| Remote | URL | Role |
|---|---|---|
| `origin` | `http://192.168.10.26:3080/graydove/poe2-foundry.git` | Existing Gitea deployment repo (untouched) |
| `upstream` | `https://github.com/11wonder/poe2-foundry.git` | Read-only upstream Python repo |
| `fork` | `https://github.com/graydovee/poe2-foundry.git` | GitHub fork hosting `refactor/rust-tauri` |

| Branch | Tracking | Policy |
|---|---|---|
| `upstream-main` | `upstream/main` | Strict `--ff-only` mirror of upstream; zero refactor commits |
| `refactor/rust-tauri` | (fork target) | Clean-break Rust + Tauri + React rewrite; never `git merge upstream-main` |

## Recurring Sync SOP

1. Mirror upstream:
   ```powershell
   git fetch upstream
   git checkout upstream-main
   git merge --ff-only upstream/main
   git push fork upstream-main:main
   ```
2. Inspect delta since `last_synced_sha`:
   ```powershell
   git log --stat <last_synced_sha>..upstream-main
   ```
3. Port by category:
   - **Scrapers & Data** (`scrape_*.py`, `data_health.py`, `output/`): copy updated scrapers into `pipeline/scrapers/`, sync `output/`, rebuild pack via `python pipeline/compile_datapack.py --verify`.
   - **Domain & AI Logic** (`agent_demo.py`, `build_diagnosis.py`, `pob_*.py`, `timeless_jewel.py`, `multi_agent.py`, `tests/`): export golden fixtures from a temp `upstream-main` worktree via `python tools/parity/export_goldens.py --upstream <worktree>`, run `cargo test -p p2f-parity`, port behavioral diffs to `crates/p2f-core` / `crates/p2f-ai`.
   - **Frontend UX & i18n** (`frontend/`, `web_ui.html`, `assets/`): port UI changes, design tokens, and locale strings into `apps/web/`.
4. Record the synced SHA below and merge via `sync/upstream-<tag>`.

## Explicit Skip List (Replaced by Native Rust / Tauri / Axum)

- `web_ui.py` (replaced by `apps/server` Axum + `apps/desktop` Tauri IPC)
- `updater.py` (replaced by Tauri signed updater + Ed25519 DataPack updater)
- `shortcut.py` (replaced by Windows NSIS installer / portable ZIP)
- `p2f_runtime.py` (replaced by `p2f-adapters::paths` + `tauri-plugin-single-instance`)
- `start.bat`, `start.command` (replaced by native Windows desktop executable)

## Sync History

| Date | Upstream SHA / Tag | Status | Notes |
|---|---|---|---|
| 2026-12-30 | `15b26f7` (`v0.4.0`) | baseline | Initial `refactor/rust-tauri` cut; 21 scrapers + `data_health.py` moved to `pipeline/scrapers/` |
