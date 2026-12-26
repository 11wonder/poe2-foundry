# P2F 交接

## 已确认的产品方向

- P2F（`11wonder/poe2-foundry`，MIT）的目标是成为全球最好用的 PoE2 AI 游戏助手。坚持完全开源、免费使用，通过实用性和社区贡献积累影响力。用户选择的外部模型服务可能单独计费。
- `main` 维护本地优先的助手和离线图鉴。`gh-pages` 上的 poe2bd.top 是作者独立发布个人 BD 的网站。作者使用 P2F 辅助生成攻略 HTML，网站发布单独处理。不要把站点专属内容或发布流程绑定到助手。
- 目前没有已确认的重大产品问题。下方候选项来自旧交接记录，尚未确定下一版排期。

## 换电脑继续开发

从 GitHub 的 `main` 分支取得开发代码。

```sh
git clone --branch main https://github.com/11wonder/poe2-foundry.git
cd poe2-foundry
python3 -m unittest discover -s tests
python3 -u web_ui.py
```

Windows 可将 `python3` 换成 `python`，或双击 `start.bat`。已有干净仓库可在 `main` 上运行 `git pull --ff-only origin main`。首次启动默认使用 8765，以终端打印的实际地址为准。开发目录后续用 Git 同步。

### 个人资料迁移提示

- 个人资料不会随 Git 同步。需要迁移时，关闭服务后通过私密渠道另行备份 `output/local_builds.json`、`output/planner_tree_state.json`、`output/runtime_settings.json`。如改过暗金标签和自定义逻辑，请对照新仓库合并。新电脑重新配置密钥和登录，聊天记录保存在原浏览器。不要复制 `.p2f/`、缓存或登录令牌。

## 开发基线

- **版本** `v0.3.1`（游戏数据 `1.0.1`）。支持中英文离线库、825 种灵体/野兽精魂图鉴、12 职业天赋规划、本地 BD 卡片（含武器大师三套主副手与骑士侍从）、截图校对、暗金多级浮窗、27 个升华图鉴与同目录单实例/更新回滚。版本变化见 `CHANGELOG.md`。
- **模块**：`agent_demo.py`/`multi_agent.py`（内存查库、黑话归一化、上下文裁剪、4专家）；`mcp_server.py`（本地 stdio MCP Server）；`web_ui.py`/`web_ui.html`（`:8765`、天赋规划器、技能筛选、自定义服务商、更新弹窗）；`p2f_runtime.py`（单实例与更新恢复）；`shortcut.py`（桌面图标）；`updater.py`（热更新）；`scrape_poe2db_spectres.py`；`data_health.py`、`tests/`。
- **规范**：Python 3.9+ 零三方依赖；前端禁 Emoji/`#000000`/`Inter`；严禁联想 PoE1。
- **候选项** SSE 流式、`SKILL.md` 加载、工具缓存瘦身、PoB2 导入增强。
- **最近自检记录** v0.3.1 本地测试 267 项通过，中英文数据自检均 0 error / 0 warn。
- **验证**：`python3 data_health.py --quiet` · `python3 -m unittest discover -s tests -t .` · `python3 -u web_ui.py --no-browser`
