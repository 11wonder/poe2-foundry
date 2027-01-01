<p align="center">
  <img src="assets/poe2-foundry-readme-banner.jpg" alt="PoE2 Foundry (P2F) Banner" width="100%" />
</p>

<p align="center">
  <strong>English</strong> &nbsp;|&nbsp; <a href="README_ZH.md">简体中文</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Python-3.9%2B-C29B61?style=flat-square&logo=python&logoColor=ECEEF2&labelColor=16181C" alt="Python 3.9+" height="22" />&nbsp;
  <img src="https://img.shields.io/badge/Dependencies-Zero%20Third--Party-5AB3AC?style=flat-square&labelColor=16181C" alt="Zero Dependencies" height="22" />&nbsp;
  <img src="https://img.shields.io/badge/Architecture-Domain%20Agent%20Harness-C29B61?style=flat-square&labelColor=16181C" alt="Domain Agent Harness" height="22" />&nbsp;
  <img src="https://img.shields.io/badge/Data-poe2db.tw%20EN%20%2B%20CN%20%2B%20TW-8B92A0?style=flat-square&labelColor=16181C" alt="poe2db.tw EN + CN + TW" height="22" />&nbsp;
  <img src="https://img.shields.io/badge/MCP-Stdio%20Server-5AB3AC?style=flat-square&labelColor=16181C" alt="MCP Stdio Server" height="22" />&nbsp;
  <img src="https://img.shields.io/badge/License-GPL--3.0-78B886?style=flat-square&labelColor=16181C" alt="GNU GPL v3.0 License" height="22" />
</p>

<p align="center">
  <strong>P2F (PoE2 Foundry)</strong> is a <strong>Local-First Domain Agent Harness &amp; Full Offline Atlas Workbench</strong> for <em>Path of Exile 2</em>.<br/>
  Zero third-party dependencies — powered purely by Python's standard library. Combines complete item modifiers, uniques, 1–40 skill level tables, an interactive passive tree planner, deterministic BFS pathfinding, crafting odds, and multi-specialist AI reasoning with instant <strong>EN / 简 / 繁</strong> global switching.
</p>

---

## v0.4.1 · Official CN/TW/EN Localization Parity, Timeless AI/MCP Tools & 40% Smaller Release ZIP

[Download the all-in-one ZIP](https://github.com/11wonder/poe2-foundry/releases/download/v0.4.1/PoE2-Foundry-v0.4.1-all-in-one.zip) · [Release notes](https://github.com/11wonder/poe2-foundry/releases/tag/v0.4.1) · Game data 1.0.1

Already installed? Open **Settings → Data & Updates → Check for Updates** and select **Update & Restart**. For a fresh install, extract the ZIP and run `start.bat` on Windows or `start.command` on macOS with Python 3.9+ installed.

- **Full Official CN / TW / EN Localization Parity (713+ mismatches resolved)** Switched the Simplified Chinese passive tree (5,459 nodes + 223 class starting overrides), all 27 Ascendancies & choice variants, 960 Anoints, 49 Timeless socket landmarks, and the last 5 legacy-named Uniques onto authentic PoE2DB 1.0 CN translations (0/913 mismatch between CN anoints and passives). Rebuilt `output/tw/` directly from authentic TW tree data, completed English `node_type` mappings, upgraded `aliases.json` across all 6 catalogs for seamless CN/TW/EN cross-search, and aligned tri-lingual Ascendancy & Squire detection in BD cards.
- **Timeless Jewel AI & MCP Tools (30 deterministic tools total)** Added `inspect_timeless_seed` (single-seed breakdown, equivalent seeds, and Trade 2 URL) and `search_timeless_jewel` (single-socket or all-60-socket optimal seed search) across single-agent chat, multi-specialist routing, and the tri-lingual stdio MCP Server; added `check_timeless` integrity verification to `data_health.py`.
- **Chat Entity Boundary Guard & ~40% Smaller Release Archive** Prevents quoted Chinese proper nouns from being partially hyperlinked on inner substrings; added `build_release.py` and compact `ninja_passive_ids.json` (decoupling runtime `.build` import from 5.3 MB raw tree dumps), trimming the all-in-one release ZIP from **53.0 MB down to ~32.3 MB** with full `updater._stage` preflight verification.

### Previously available

- **Real-Time Timeless Jewel Workbench, Multi-Core Search & Multi-Region Trade (from v0.4.0)** Zero-dependency bit-exact TinyMT32 engine (`timeless_jewel.py` + `frontend/atlas/timeless.js`, 76 KB metadata) for **Undying Hate (79–30,977)** and **Heroic Tragedy (100–8,000)** across 60 sockets, interactive full-tree socket picker, Web Worker background search (~60ms cached), CN/Intl/TW Trade 2 links, Pale Sovereign's Demand affinity expansion, non-snapping chat history scroll, and OpenAI `/v1/responses` reasoning-model fallback; source code licensed under **GNU GPL v3.0** since `v0.4.0` (prior MIT contributions preserved in [NOTICE](NOTICE)).

- **Full Traditional Chinese (`tw`) & Game-Authentic Unique Cards (from v0.3.4)** Instant `EN / 简 / 繁` global switching backed by `output/tw/`, tri-lingual structured unique cards with Fontin typography and classic art, MCP `--lang tw`, and deduplicated chat image paste.

- **SQLite build library & edit previews (from v0.3.3)** Unlimited SQLite build storage (`userdata/p2f.db`) with on-demand summary loading, restored gem/skill group editing (PR #17 by @signseven), preview-before-apply for manual and AI planner/card edits with 1-click undo, preserved Weapon Set I–III granted skills, and fixed Mageblood/Pale Sovereign's Demand artwork and translations.

- **Enhanced Equipment Inspection & File Import (PR #14, #16)** Bilingual poe.ninja-style equipment tooltips with affix tiers, roll bars, hybrid modifiers, pinnable crafting-source popovers, exact-level item-granted skill details, and imported PoB2 attribute requirements. Import `.build`, `.xml`, and `.txt` files directly alongside paste, with honest missing-stat indicators (`—`) and unmapped ID warnings.
- **In-Place BD Card Editing & PoB2 Export (PR #15, #16)** Edit character level, swap gear from the offline atlas, adjust quality and modifier values, re-equip displaced items from **Spare items**, edit gem level/quality/enabled state, and apply Passive Tree Planner edits back to the card—while preserving Weapon Set III and Knight Squire gear. Includes 20-step undo/redo/restore persisted safely in `userdata/p2f.db` with file locking and 409 conflict checks, plus 1-click PoB2 code copy and XML export.
- **Full Bilingual Spectres & Tame Beasts Atlas (from v0.3.1)** 825 monsters (787 Bind Spectre with exact Spirit costs + 270 Tame Beasts), 4-element resistances, spawn areas, monster skills, and variant breakdowns, plus `p2f_runtime.py` single-instance reuse and safe update recovery.

**Data sharing** Cards are stored locally. Importing links contacts the source website. Sending cards or plans to chat or letting the AI read your current tree shares the relevant build data with your configured model provider.

### Try the level 94 Ritualist

![Level 94 Ritualist gear, weapon sets and character stats](assets/screenshots/ritualist-us.jpg)

1. Copy the entire line from the [sample PoB2 export](examples/ritualist-94.txt). The ZIP also includes this file.
2. Open **Local BD Cards**, paste the code and select **Import BD Card**. Switch weapon sets and inspect the gear, skills and passive tree.
3. Attach the card to chat and ask “Which resistances are below their caps? Rank three adjustments and explain which stats support each choice.”

![Ritualist passive tree with shared, weapon set and Ascendancy nodes](assets/screenshots/ritualist-tree-us.jpg)

This example comes from the author's own character. Stats reflect the exported snapshot. Missing values do not mean zero. The card only appears in your library after you import it.

**Edit and export a card.** Import a PoB2 code or pobb.in link. Open a slot to adjust quality and supported modifier values, choose compatible gear from the atlas, or unequip it. The item source format is not an editing interface. You can also change character level and gem level, quality or enabled state. To change passives, select **Load in Tree**, adjust your plan, then return to the card and review **Apply tree**. Check removed nodes: disconnected nodes may have been pruned. Tree write-back requires a matching class, ascendancy and tree version; anoints and radius edits are unsupported. Export XML or copy the PoB2 code to recalculate in PoB2.

Saving updates this card. Displaced items are retained in the build and its export; open a compatible slot to equip them again from **Spare items**. Exporting and reimporting an uncalculated build still shows missing stats, not zeros.

In a source-backed PoB2 card, **Skill groups** changes only the active skill set. Replace active or support gems from the local atlas, add or remove supports and groups, or choose the primary group. Generated groups and Knight Squire links are read-only. The atlas offers only gems with verified PoB2 identifiers; this is not an in-game link validity check.

The full source (including notes), current version and up to 20 undo steps are stored in `userdata/p2f.db`. Keep it private and back it up before deleting cards or changing installations. **Restore** returns to the original import; reimporting the same original code does not overwrite edits. Old cards without source need a fresh code import. Snapshot-only sources remain read-only. Experimental browser drafts from PR #13 are not migrated; export their PoB2 codes from the old version first.

![Master at Arms with the Redblade warband selected](assets/screenshots/ascendancy-us.jpg)

## Interface Preview (English Mode)

<table>
  <tr>
    <td width="50%" align="center">
      <img src="assets/screenshots/en-multi-expert-demo.jpg" alt="PoE2 Foundry Multi-Specialist Theorycrafting and Live Skill Linking" width="100%" /><br/>
      <sub><b>Multi-Specialist Synthesis + Live Atlas Linking</b>: 4 specialists query the local PoE2 DB in parallel (26 queries in 8.6s), auto-linking Uniques, Skills, Bases &amp; Passives directly to the right-hand detail card</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/screenshots/en-passive-planner.png" alt="Interactive PoE2 Passive Skill Tree Planner" width="100%" /><br/>
      <sub><b>Interactive Passive Tree Planner</b>: 5,400+ nodes with click-to-allocate BFS pathing, 123 passive + 8 ascendancy point counters, live stat aggregation, anoint markers, and JSON/#build sharing</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="assets/screenshots/en-skills-atlas.png" alt="PoE2 Skills & Supports Atlas with Tag Filtering" width="100%" /><br/>
      <sub><b>Full Skills &amp; Supports Atlas</b>: 1,170+ active/support/spirit gems rendered smoothly with multi-tag AND filtering, 1–40 Level Effect tables, Recommended Supports, and Supported By links</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/screenshots/en-settings-center.png" alt="Harness Settings Center, Custom Providers & ChatGPT OAuth" width="100%" /><br/>
      <sub><b>Harness Settings Center</b>: Configure OpenAI-compatible providers, custom proxies/Ollama, official Sign in with ChatGPT OAuth, context window budget, and 18 hot-tunable agent limits</sub>
    </td>
  </tr>
</table>

---

## Key Features

- **Deterministic Agent Harness — Not Generic RAG**
  - PoE2 theorycrafting demands **100% recall** (never missing a build-enabling unique or modifier), **exact numeric ranking** (Level 20/40 skill multipliers & spell base damage), **graph shortest paths** (BFS passive routing), and **exact crafting roll probabilities** (including mutually exclusive mod families and shared Desecrated + Otherworldly weight pools).
  - P2F loads the entire structured JSONL/JSON database in memory and exposes **26 deterministic Python tools** with `require_tool_first` guardrails — eliminating PoE1 cross-contamination and number hallucination at the root.
- **Screenshot Vision Recognition & Opt-in Per-Image Review**
  - Attach, paste, or drag-and-drop up to 3 PoE2 screenshots (gear tooltips, character stats, skill gems, passive tree) directly into the chat composer.
  - Runs a single dedicated vision pass (OpenAI Chat Completions, OpenAI Responses / ChatGPT OAuth, or Anthropic Messages) with optional per-image review & local mod candidate matching before forwarding clean text evidence to the build specialists. Supports an optional dedicated Vision Base URL & API Key for text-only primary models like DeepSeek.
- **Native Bilingual Support (Global `EN / 中` Switching)**
  - Click **`EN`** in the top bar (or open `http://127.0.0.1:8765/?lang=en`) to switch the entire UI, all 9 offline atlas panels, passive tree, AI system prompt, specialist prompts, custom reasoning guide (`userdata/custom_logic.en.md`), and MCP Server to English **without restarting**.
  - Chinese community slang normalization is automatically bypassed in English mode so standard PoE2 terms are never altered.
- **Model-Agnostic AI & Multi-Specialist Engine**
  - **Single Agent**: Fast, precise lookup, mechanic Q&A, passive pathing, and crafting odds.
  - **Multi-Specialist Deep Build**: 4 parallel specialists (`Mechanics`, `Skills & Supports`, `Gear & Crafting`, `Passive Tree`) query the local database concurrently and synthesize a conflict-free build plan.
  - Works with **any OpenAI-compatible API** (OpenAI, DeepSeek, Qwen, SiliconFlow, custom proxies, local Ollama) with per-provider isolated API keys, optional **Fast Model** for sub-specialists, plus **official Sign in with ChatGPT (OAuth)** for Plus/Pro subscribers.
- **Built-in Local MCP Server (Claude Code / Cursor / Codex CLI)**
  - Expose all 26 deterministic PoE2 offline database tools over standard MCP stdio (JSON-RPC 2.0) with zero dependencies — run `python3 mcp_server.py --lang en` (or set `P2F_LANG=en`) to plug P2F directly into your favorite coding/AI client.
- **Three-Pane Obsidian Foundry Workbench**
  - **Left Rail**: Multi-conversation history (rename/switch/delete) + Settings Center (Models & API, optional Vision Settings, Search & Agent Limits, Data & Updates).
  - **Center Pane**: AI chat with screenshot upload, live elapsed timer, collapsible tool-call & specialist traces, one-click stop, Concise/Detailed toggle, and auto-linked clickable chips with full hover tooltips for every mentioned Unique, Skill, Base, and Passive node.
  - **Right Atlas**: Full offline encyclopedia (`Uniques` with instant hover full-card tooltips / `Modifiers` / `Bases` / `Crafting` / `Skills` / `Passive Tree` / `Ascendancy` / `Anoints` / `Endgame: Monster Mods, Pinnacle Bosses, Socketables, Atlas Passives, Spectres, Monster Stats 1–100, Catalysts, Quest Permanent Rewards, Waystones, Game Constants` / `Logic`).
- **Zero-Git One-Click Updater & Desktop Shortcut**
  - Automatically checks GitHub Releases for updates and updates in-place while preserving `.env`, `runtime_settings.json`, `unique_tags.json`, `custom_logic.md`, and `custom_logic.en.md`.
  - One-click desktop launcher generator for macOS, Windows, and Linux (`python3 shortcut.py`).

---

## Architecture

```mermaid
flowchart LR
    U[Three-Pane Web UI] --> M{Mode}
    M -->|Single Agent| S[Single Agent Tool Loop]
    M -->|Multi-Specialist| E[4 Parallel Specialists]
    E --> SYN[Lead Architect Synthesizer]

    S --> T[Deterministic Python Tools]
    E --> T

    subgraph T[Deterministic Tools & Guardrails]
      direction TB
      T1[search_mechanism Cross-Database Stacking/Conversion]
      T2[search_uniques / mods / bases / vaal / crafting]
      T3[rank_skills_by_level Level 1-40 Ranking]
      T4[shortest_passive_path Undirected BFS Routing]
      T5[calc_mod_probability Exact Weight Probability]
    end

    T --> DB[(Offline Bilingual DB: output/ & output/en/)]
    S --> LINK[Auto-Link Uniques / Skills / Bases / Passives]
    SYN --> LINK
    LINK --> U
```

---

## Built-in Offline English Database (`output/en/`)

The source tree includes [PoE2DB 1.0.1](https://poe2db.tw/us/Version_1.0.1) data. English and Chinese records share local artwork and use the same passive node IDs.

| Module | Scale | Highlights |
| :--- | :--- | :--- |
| **Item Modifiers** | `24,233` rows (`81` categories) | Prefix/Suffix/Corrupted/Desecrated/Otherworldly/Essence/Socketable, iLvl, weight, mod family, tags |
| **Base Item Types** | `1,851` bases (`35` slots) | Sort by physical DPS, Armour, Evasion, ES, Ward, Crit, APS, Block, Spirit, plus implicits & granted skills |
| **Vaal Corrupted Enchants** | `346` enchants (`34` slots) | Shared Normal/Magic/Rare/Unique Vaal Orb corruption pools per slot |
| **Crafting Currencies** | `56` items & omens | Rarity upgrades, targeted affix manipulation, Desecration bones, and 27 Crafting Omens |
| **Unique Items** | `516` uniques + artwork | Nested previews on cards and chat links, Cultivated mod pools, and custom tags |
| **Skills & Supports** | `1,122` gems + icons | Active/Support/Spirit/Item skills, `1–40` Level Effect tables, Recommended Supports, Lineage Support drop sources |
| **Passive Skill Tree** | `5,629` nodes / `6,630` edges | All 12 individual classes with class-specific start overrides, true `(x, y)` coordinates, BFS shortest path |
| **Ascendancies** | `27` ascendancies / `497` node records | Illustrated trees, prerequisites, 47 choice effects and switchable Master at Arms warbands. The alternate Abyssal Lich tree is reference-only |
| **Liquid Emotions & Anoints** | `27` emotions / `960` recipes | Full 3-emotion recipes with anoint-only notable markers |
| **Official Keyword Glossary** | `898` keywords | Instant hover tooltips across item and skill cards |
| **Endgame Encyclopedia** | `24` bosses / `612` monster mods / `100` monster stat levels / `270` spectres / `274` atlas passives / `26` catalysts | Pinnacle boss drop tables, Bind Spectre / Tame Beast spirit costs, Atlas 1.0 tree, Catalysts |
| **Quest Rewards, Waystones & Constants** | `80` quest rewards / `162` waystones / `534` game constants | Permanent campaign bonuses (+Res/+Spirit/+Life/+Charms), Waystone mods & resist penalties, core Game Constants & 1–100 XP table |

---

## Quick Start

### 1. Requirements
- **Python 3.9+** (Zero third-party dependencies — no `pip install` needed)

### 2. Clone & Launch
```bash
git clone https://github.com/11wonder/poe2-foundry.git
cd poe2-foundry

# Option A (Recommended): Launch and open in English directly
python3 web_ui.py --no-browser
# Then open http://127.0.0.1:8765/?lang=en  (or click "EN" in the top bar)

# Option B: Double-click launcher
#   - macOS:   start.command
#   - Windows: start.bat

# Option C: Create a desktop shortcut icon
python3 shortcut.py
```

> Default port is `8765`. If busy, P2F automatically selects the next available port (up to 20 attempts) and prints the URL. You can also specify `PORT=9000 python3 web_ui.py`.

### 3. Configure AI Provider (Optional — Offline Atlas Works Without Any API Key)
- Click **Settings** (bottom-left) → **Models & API**:
  - Choose a preset provider (**OpenAI**, **DeepSeek**, **Qwen**, **SiliconFlow**), click **+ Add Provider** for any OpenAI-compatible proxy / **Ollama**, or use **Sign in with ChatGPT (Official OAuth)**.
  - Or copy `.env.example` to `.env` and set `API_KEY`, `BASE_URL`, and `MODEL`.

### 4. Use as an English MCP Server (Claude Code / Cursor / Codex CLI)
```bash
# Print ready-to-paste MCP client configuration
python3 mcp_server.py --print-config

# Run directly in English mode
python3 mcp_server.py --lang en
# Or via environment variable:
P2F_LANG=en python3 mcp_server.py
```

Example `mcp.json` for Claude Code / Cursor:
```json
{
  "mcpServers": {
    "poe2-foundry": {
      "command": "python3",
      "args": ["/absolute/path/to/poe2-foundry/mcp_server.py", "--lang", "en"]
    }
  }
}
```

---

## Refreshing Offline Data & Running Tests

### Refresh English Datasets (for New Leagues / Patches)
```bash
python3 scrape_poe2db_en.py                # Rebuild all English datasets into output/en/
python3 scrape_poe2db_en.py mods uniques   # Rebuild specific modules only
python3 scrape_poe2db_en.py --force        # Ignore local HTML cache and re-fetch
```

### Run Tests & Data Integrity Check
```bash
python3 -m unittest discover -s tests -t .
python3 data_health.py --quiet
```

---

## Project Structure

```text
poe2-foundry/
├── web_ui.py                 # Local HTTP server, bilingual DB pool & API routes
├── frontend/                 # UI feature scripts and styles, ordered in __init__.py
├── game_data.py              # Bilingual catalog indexes and icon resolution
├── build_model.py            # Shared build and skill-group models
├── web_ui.html               # Three-pane Obsidian Foundry UI with instant ZH / EN switching
├── agent_demo.py             # Bilingual ModDatabase, 16 deterministic tools & single-agent loop
├── multi_agent.py            # 4-specialist parallel collaboration engine & synthesizer
├── mcp_server.py             # Zero-dependency MCP stdio server (--lang en / zh)
├── chatgpt_oauth.py          # Official Sign in with ChatGPT OAuth & /v1/responses client
├── timeless_jewel.py         # Zero-dependency TinyMT32 Timeless Jewel engine & Trade 2 URL builder
├── scrape_poe2db_en.py       # Unified concurrent English scraper -> output/en/
├── scrape_poe2db_*.py        # Chinese dataset scrapers -> output/
├── data_health.py            # Offline database integrity checker
├── updater.py                # Zero-dependency GitHub Releases in-place updater
├── shortcut.py               # Cross-platform desktop shortcut generator
├── tests/                    # Zero-dependency regression test suite (unittest)
├── assets/                   # Banners, icons, and EN/CN UI screenshots
└── output/                   # Offline databases (output/ for ZH, output/en/ for EN)
```

---

## Changelog & License

- See [CHANGELOG.md](CHANGELOG.md) for release history.
- Starting from `v0.4.0`, source code is licensed under the [GNU General Public License v3.0](LICENSE) (see [NOTICE](NOTICE) for prior MIT contributions and third-party attributions).
- **Game Data Notice**: The GPL-3.0 license applies solely to this repository's source code and tooling scripts. All *Path of Exile 2* game text, stats, and artwork are the property of **Grinding Gear Games**. Offline data is structured from **[poe2db.tw](https://poe2db.tw/us/)** for personal theorycrafting and educational use only.
