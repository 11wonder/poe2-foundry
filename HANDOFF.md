# P2F 交接

- **项目**：PoE2 本地优先 Agent 与离线图鉴工作台（`11wonder/poe2-foundry`，MIT）。已发 `v0.2.6`（新增终局 Boss / 怪物词缀 / 1–100 级怪物属性 / 灵体 / 异界天赋 / 催化剂 / 镶嵌物 7 大中英文离线库、AI & MCP 工具与 Web 图鉴面板；延续全 12 职业天赋树覆盖与全局 `中 / EN` 切换）。
- **模块**：`agent_demo.py`/`multi_agent.py`（内存查库、黑话归一化、上下文裁剪、4专家）；`mcp_server.py`（本地 stdio MCP Server）；`web_ui.py`/`web_ui.html`（`:8765`、天赋规划器、技能筛选、自定义服务商、更新弹窗）；`shortcut.py`（桌面图标）；`updater.py`（热更新）；`data_health.py`、`tests/`。
- **规范**：Python 3.9+ 零三方依赖；前端禁 Emoji/`#000000`/`Inter`；严禁联想 PoE1。
- **TODO**：`[P1]` SSE 流式；`[P1]` `SKILL.md` 加载；`[P2]` 工具缓存瘦身、PoB2 导入。
- **验证**：`python3 data_health.py --quiet` · `python3 -m unittest discover -s tests -t .` · `python3 -u web_ui.py --no-browser`
