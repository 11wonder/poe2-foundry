# P2F (PoE2 Foundry) 工程交接文档

## 1. 任务目标与验收标准
- **项目定位**：面向《流放之路 2》（PoE2）的本地优先（Local-First）领域 Agent Harness 与全量离线图鉴工作台，项目名 **PoE2 Foundry（简称 P2F）**，仓库 `https://github.com/11wonder/poe2-foundry`。
- **核心模块与服务**：
  - **本地 Web 服务**：`web_ui.py` 监听 `http://127.0.0.1:8765`，提供静态图鉴、Agent 对话 API、参数热调与在线更新接口。
  - **三栏工作台前端**：`web_ui.html`（左：多对话历史 + 设置中心；中：AI Agent 对话 + 进度/中断；右：9 大离线图鉴 + 交互式天赋星图）。
  - **Agent 工具与协作引擎**：`agent_demo.py`（内存全量数据库 + 确定性工具集 + 单 Agent 循环）与 `multi_agent.py`（4 领域专家并发查库 + 主控汇总）。
  - **在线更新器**：`updater.py` + `VERSION`（GitHub Releases 检测、下载覆盖与热重启）。
- **当前版本与验收状态**：当前已发布 `v0.1.1`，本地服务运行正常（`version: 0.1.1`，含 18,137 词缀、447 暗金、958 技能、760 机制词典、5,040 天赋节点、874 涂油、1,764 底材、337 瓦尔腐化附魔、55 常规工艺）。

## 2. 已完成改动与验证状态
- `agent_demo.py`：加载全量离线 JSONL/JSON，提供 `search_mods` / `search_uniques` / `search_bases` / `search_vaal_enchants` / `search_crafting` / `search_skills` / `get_skill_detail` / `rank_skills_by_level` / `search_keywords` / `search_passives` / `shortest_passive_path` / `get_ascendancy` / `search_anoints` / `search_mechanism` / `calc_mod_probability`，并实现 `runtime_settings.json` 运行时热读取；**已验证**。
- `multi_agent.py`：实现 `mechanism` / `gear` / `skill` / `passive` 四专家并发查库与主控汇总，解除模型品牌限制（`fast_model` 留空复用主模型）；**已验证**。
- `web_ui.py` & `web_ui.html`：完成 Obsidian Foundry 暗黑铸铁视觉重构（`DESIGN.md`）、4 格可滑动图鉴导航、9 大图鉴标签（暗金/词缀/底材/工艺/技能/天赋树/升华/涂油/逻辑）、底材图标与瓦尔腐化折叠面板、底材超链接联动、Harness 三标签页设置中心、一键在线更新 UI；**已验证**。
- `updater.py` & `VERSION`：实现 GitHub `releases/latest` 检查、国内镜像（`ghfast.top`）下载兜底、保护用户个人文件、macOS/Windows 热重启；`/api/update_check` **已验证**（`apply_update` 端到端实装待下一版本发版实测）。
- `scrape_poe2db_*.py`（12 个爬虫脚本）：分别抓取词缀、暗金、暗金详情、宝石、宝石详情、关键词、天赋树、升华、涂油、底材（`scrape_poe2db_bases.py`）、瓦尔附魔（`scrape_poe2db_vaal_enchants.py`）、常规工艺（`scrape_poe2db_crafting.py`）至 `output/`；**均已跑通并验证**。
- `start.command` & `start.bat`：macOS / Windows 双击一键启动并自动打开浏览器（`--no-browser` 可禁用）；**已创建**。
- `README.md`、`CHANGELOG.md`、`DESIGN.md`、`LICENSE`、`.gitignore`、`.env.example`、`assets/`：开源文档、P2F 浮雕图标、README 横幅及 16:9 / 4:3 视频封面（`assets/cover-16x9.png`、`assets/cover-4x3.png`）均已完成；已推送 `v0.1.0` 与 `v0.1.1` Release。
- `dist/PoE2-Foundry-v0.1.1-all-in-one.zip`：已从 `v0.1.1` Release 下载至本地供网盘分发（已被 `.gitignore` 忽略）。

## 3. 关键架构决策与已排除方案
- **确定性内存检索 + Function Calling（排除向量 RAG）**：PoE2 构筑需要全库无遗漏召回、40 级数值精确排序、图论 BFS 最短路和权重概率，向量 RAG 召回不全且无法算术排序。
- **保留纯本地端口 + 内置一键更新（暂排除桌面客户端打包）**：`start.bat`/`start.command` + `updater.py` 既能零打包负担高频迭代，又让普通玩家无需装 Git 即可升级；PyInstaller/Electron 每次更新需重打双端安装包且易被系统拦截。
- **模式仅保留「经典单 Agent」与「多专家深度构筑」（已排除智能路由 `auto`）**：按用户要求移除自动路由选项，避免路由误判导致少查库或困惑。
- **不限定 Fast Model 品牌（已排除硬编码 DeepSeek Flash/Pro）**：子专家默认复用用户主模型，可选填任意轻量模型，兼容 DeepSeek / 通义千问 / 硅基流动 / OpenAI。
- **禁用小额 `max_tokens` 限制（已排除通过 `max_tokens` 控字数）**：推理模型（如 `deepseek-v4-pro`）将 `reasoning_content` 计入 `max_tokens`，设小会截断正文导致空回复；统一改用 Prompt 控制精简度。

## 4. 未完成 TODO（按优先级排序）
1. **[P1] 接入确定性同义词/黑话归一化（`SYNONYM_MAP`）**：在检索入口将玩家黑话与台服词自动展开（如 `扑杀/撲殺 → 终结`、`mom → 心灵升华`、`eb → 异能魔力`、`es → 能量护盾`、`爆伤 → 暴击伤害`），零额外轮次防漏检；涉及 `agent_demo.py`。
2. **[P1] SSE 流式输出（Streaming）**：将 `/api/chat` 与前端 `sendChat()` 从全阻塞 + `/api/chat_progress` 轮询升级为 SSE 实时推送进度与逐字输出；涉及 `web_ui.py`、`agent_demo.py`、`multi_agent.py`、`web_ui.html`。
3. **[P2] 工具返回文本瘦身与请求级缓存**：将喂给 LLM 的长 JSON 列表压缩为紧凑单行/Markdown 表格，并在单轮内缓存重复工具调用；涉及 `agent_demo.py`、`multi_agent.py`。
4. **[P2] 清理/归档工作区未提交文档**：当前工作区存在未提交的 `.gitignore`（新增 `dist/`）、`README.md`、`output/runtime_settings.json` 及未跟踪文件 `TUTORIAL.md`、`P2F使用说明.html`、`assets/screenshots/tutorial/`，待确认是否纳入下个版本提交；涉及根目录及 `assets/`。

## 5. 环境与约束
- **运行环境**：macOS / Python 3.9+（**严格零第三方依赖**，仅使用 Python 标准库）。
- **分支与远端**：当前分支 `main`（HEAD `1868420`，tag `v0.1.1`），远端 `origin` 为 `git@github.com:11wonder/poe2-foundry.git`（已配本机 SSH 公钥）。
- **启动与验证命令**：
  - 启动服务（不弹窗）：`cd /Users/diosama/Downloads/poe2agent && python3 -u web_ui.py --no-browser`
  - 核验接口与数据量：`curl -s http://127.0.0.1:8765/api/config`
- **禁止修改/泄露的文件**：`.env`（绝不提交真实 API Key）、`cache/`（爬虫缓存不入仓）、`output/runtime_settings.json` / `output/uniques/unique_tags.json` / `output/custom_logic.md`（在线更新保护文件）。
- **代码规范**：Python 文件顶部必须保留 `from __future__ import annotations` 以兼容 Python 3.9；前端遵循 `DESIGN.md`（禁止 Emoji、禁止纯黑 `#000000`、禁止 `Inter` 字体、禁止紫蓝霓虹）。

## 6. 已知坑与易错点
- **Python 3.9 语法兼容**：直接写 `X | Y` 类型注解若缺少 `from __future__ import annotations` 会在运行期报错。
- **天赋树虚拟根节点**：原始数据在 `(0,0)` 存在连接六职业起点的虚拟 `"root"` 节点，图构建与 BFS 必须过滤该节点及跨职业起点。
- **暗金词条高亮嵌套替换**：前端高亮关键词/技能时必须用单次正则长词优先匹配，不可对已替换的 HTML 再次替换（否则破坏标签结构）。
- **机制检索（`search_mechanism`）**：需保留“自身面板属性缩放高加权 + 敌人破甲类噪声降权”，否则《盾墙》《重盾冲锋》等会被挤出上限。
- **`edit_file` 与 DOM 模板**：编辑 `web_ui.html` 大段 JS 时注意 `Target` 唯一性，避免把底材/工艺渲染代码误替换到升华渲染函数内。
