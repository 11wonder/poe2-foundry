# p2f CLI — Agent Usage Guide

Single static binary for offline PoE2 database queries, deterministic calculators, passive tree BFS/editing, Timeless Jewel sweeps, PoB2 inspection/editing/diagnosis, backups, legacy migration, and MCP stdio serving.

## Output & Input Conventions

- All subcommands (except `mcp`) emit **pretty JSON** to `stdout`; logs go strictly to `stderr`.
- Errors exit non-zero and emit `{"error":"..."}`.
- Use `--out <file>` to write JSON output to a file instead of `stdout`.
- Arguments accepting `json|@file|-` or `code|@file|-`:
  - `@path/to/file` reads UTF-8 content from disk (BOM stripped).
  - `-` reads UTF-8 content from `stdin`.
  - Otherwise passed literally.

## Global Flags

| Flag | Env | Default | Purpose |
|---|---|---|---|
| `--data-dir <dir>` | `P2F_DATA_DIR` | `~/.p2f` | User store (`user.db`), vaults, active pack pointer |
| `--pack-dir <dir>` | `P2F_PACK_DIR` | `<data_dir>/packs/<active>` or `./dist/packs/1.0.1` | Compiled DataPack directory |
| `--lang <zh\|en\|tw>` | — | `zh` | Catalog, tree, diagnosis, and MCP language |
| `--server <url>` | `P2F_SERVER` | — | Remote `p2f-server` base URL for `query` |
| `--token <tok>` | `P2F_API_TOKEN` | — | Bearer token sent in `Authorization` header |
| `--out <file>` | — | stdout | Write JSON output to file |

## Subcommands

- **Catalog query** (local DataPack or `--server` `POST /api/v1/search/{kind}` / `GET /api/v1/config`):
  `p2f query <kind> [--q <text>] [--limit <n>] [--cat <filter>]`
  Kinds: `metadata`, `mods`, `uniques`, `bases`, `skills`, `vaal_enchants`, `monster_mods`, `anoints`, `ascendancies`, `bosses`, `crafting`, `constants`, `keywords`, `socketables`, `atlas_tree`, `monster_stats`, `spectres`, `catalysts`, `quest_rewards`, `waystones`.
- **Calculators**:
  - `p2f calc prob --args <json|@file|->`
  - `p2f calc mechanism --q <stat> [--goal <text>] [--scope all|skills|equipment]`
  - `p2f calc rank-skills [--q <tag>] [--level 20] [--metric attack_multiplier|spell_damage|mana] [--top-n 20]`
- **Passive Tree**:
  - `p2f tree path --targets <csv> [--class <name|id>]`
  - `p2f tree edit --in <@file|-> --op <json|@file>`
- **Timeless Jewels**:
  - `p2f timeless inspect --jewel <id|slug> --seed <n> --socket <nid> [--conqueror <k>]`
  - `p2f timeless sweep --req <json|@file|->`
  - `p2f timeless trade-url --req <json|@file|->`
- **PoB2 & Imports**:
  - `p2f pob inspect <code|xml|@file|->`
  - `p2f pob edit --in <code|@file|-> --op <json|@file>`
  - `p2f pob diagnose <code|xml|@file|->`
  - `p2f pob import <code|xml|ninja.json|pobb.in|wegame|@file|->`
- **DataPack & Backups**:
  - `p2f pack status` | `p2f pack verify [--dir <path>] [--pubkey-hex <hex>]`
  - `p2f backup export --out <zip> [--include-secrets] [--passphrase-env <VAR>]`
  - `p2f backup import <zip> [--dry-run] [--conflict skip|overwrite|keep_both|merge_union]`
  - `p2f import-legacy --userdata <dir> [--browser <json>] --out <zip>`
- **MCP Server (stdio, JSON-RPC 2.0)**:
  - `p2f mcp [--lang zh|en|tw]`
  - Exposes all 28 `p2f-ai` tools with accurate `annotations.readOnlyHint` (`edit_planner_tree` is `false`; all other 27 are `true`).
  - Exposes `p2f://stats` (JSON) and `p2f://custom-logic` (Markdown, user override or DataPack `default_custom_logic`).
  - `stdout` emits only JSON-RPC frames; logs go strictly to `stderr`.
