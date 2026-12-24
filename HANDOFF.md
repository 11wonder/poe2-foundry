# P2F 交接

## 开发基线

- **版本** `v0.2.8`（游戏数据 `1.0.0c`）。支持中英文离线库、12 职业天赋规划、截图校对、暗金多级浮窗和 27 个升华图鉴。版本变化见 `CHANGELOG.md`。
- **模块**：`agent_demo.py`/`multi_agent.py`（内存查库、黑话归一化、上下文裁剪、4专家）；`mcp_server.py`（本地 stdio MCP Server）；`web_ui.py`/`web_ui.html`（`:8765`、天赋规划器、技能筛选、自定义服务商、更新弹窗）；`shortcut.py`（桌面图标）；`updater.py`（热更新）；`data_health.py`、`tests/`。
- **规范**：Python 3.9+ 零三方依赖；前端禁 Emoji/`#000000`/`Inter`；严禁联想 PoE1。
- **候选项** SSE 流式、`SKILL.md` 加载、工具缓存瘦身、PoB2 导入。
- **自检记录** v0.2.8 本地测试 237 项通过。数据自检 0 错误、1 警告。23 个不可达节点均标记为 `is_blighted` 且无邻居，当前中文天赋面板按名称匹配到其中 3 个的涂油配方。需核实其余节点的游戏规则和数据来源，再决定是否调整检查。
- **验证**：`python3 data_health.py --quiet` · `python3 -m unittest discover -s tests -t .` · `python3 -u web_ui.py --no-browser`
