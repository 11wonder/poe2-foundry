# P2F 交接

- **项目**：PoE2 本地优先 Agent 与离线图鉴工作台（`11wonder/poe2-foundry`，MIT）。已发 `v0.2.4`（全板块中英双语编年史精准核对同步、剔除已删除辅助宝石、补全 27 个英文工艺预兆、`updater.py` 检查更新防限流三级兜底；延续全局 `中 / EN` 实时切换、Sign in with ChatGPT OAuth 与 Windows `pythonw` 修复）。
- **模块**：`agent_demo.py`/`multi_agent.py`（内存查库、黑话归一化、上下文裁剪、4专家）；`mcp_server.py`（本地 stdio MCP Server）；`web_ui.py`/`web_ui.html`（`:8765`、天赋规划器、技能筛选、自定义服务商、更新弹窗）；`shortcut.py`（桌面图标）；`updater.py`（热更新）；`data_health.py`、`tests/`。
- **规范**：Python 3.9+ 零三方依赖；前端禁 Emoji/`#000000`/`Inter`；严禁联想 PoE1。
- **TODO**：`[P1]` SSE 流式；`[P1]` `SKILL.md` 加载；`[P2]` 工具缓存瘦身、PoB2 导入。
- **验证**：`python3 data_health.py --quiet` · `python3 -m unittest discover -s tests -t .` · `python3 -u web_ui.py --no-browser`
