# P2F 交接

## 已确认的产品方向

- P2F（`11wonder/poe2-foundry`，MIT）的目标是成为全球最好用的 PoE2 AI 游戏助手。坚持完全开源、免费使用，通过实用性和社区贡献积累影响力。用户选择的外部模型服务可能单独计费。
- `main` 维护本地优先的助手和离线图鉴。`gh-pages` 上的 poe2bd.top 是作者独立发布个人 BD 的网站。作者使用 P2F 辅助生成攻略 HTML，网站发布单独处理。不要把站点专属内容或发布流程绑定到助手。
- 目前没有已确认的重大产品问题。下方候选项来自旧交接记录，尚未确定下一版排期。

## 换电脑继续开发

从 GitHub 的 `main` 分支取得开发代码。已发布的 v0.3.0 整合包不含下面的修复，当前开发版仍使用相同版本号。

```sh
git clone --branch main https://github.com/11wonder/poe2-foundry.git
cd poe2-foundry
python3 -m unittest discover -s tests
python3 -u web_ui.py
```

Windows 可将 `python3` 换成 `python`，或双击 `start.bat`。已有干净仓库可在 `main` 上运行 `git pull --ff-only origin main`。首次启动默认使用 8765，以终端打印的实际地址为准。开发目录后续用 Git 同步。

### 未发布改动

- 装备人偶支持武器大师第三套主副手，修复升华头像匹配。旧快照若已丢失装备，需要用原始数据重新导入。
- 骑士侍从区分主动技能和辅助宝石，支持独立装备组和手动补录。来源缺少装备时不会把角色本人的装备当成侍从装备。
- `p2f_runtime.py` 负责同目录单实例和更新恢复，打包时必须包含。更新器校验官方整合包摘要、预检双语数据、备份变动文件并在原端口确认启动。下次发布前需在 Windows 真机验证，尤其是带空格的安装路径、重复启动和失败回滚。旧版第一次更新仍由旧更新器执行。
- 个人资料不会随 Git 同步。需要迁移时，关闭服务后通过私密渠道另行备份 `output/local_builds.json`、`output/planner_tree_state.json`、`output/runtime_settings.json`。如改过暗金标签和自定义逻辑，请对照新仓库合并。新电脑重新配置密钥和登录，聊天记录保存在原浏览器。不要复制 `.p2f/`、缓存或登录令牌。

## 开发基线

- **版本** `v0.3.0`（游戏数据 `1.0.1`）。支持中英文离线库、12 职业天赋规划、截图校对、暗金多级浮窗和 27 个升华图鉴。版本变化见 `CHANGELOG.md`。
- **模块**：`agent_demo.py`/`multi_agent.py`（内存查库、黑话归一化、上下文裁剪、4专家）；`mcp_server.py`（本地 stdio MCP Server）；`web_ui.py`/`web_ui.html`（`:8765`、天赋规划器、技能筛选、自定义服务商、更新弹窗）；`shortcut.py`（桌面图标）；`updater.py`（热更新）；`data_health.py`、`tests/`。
- **规范**：Python 3.9+ 零三方依赖；前端禁 Emoji/`#000000`/`Inter`；严禁联想 PoE1。
- **候选项** SSE 流式、`SKILL.md` 加载、工具缓存瘦身、PoB2 导入增强。
- **历史自检记录** v0.2.8 本地测试 237 项通过。数据自检 0 错误、1 警告。23 个不可达节点均标记为 `is_blighted` 且无邻居，当前中文天赋面板按名称匹配到其中 3 个的涂油配方。需核实其余节点的游戏规则和数据来源，再决定是否调整检查。
- **验证**：`python3 data_health.py --quiet` · `python3 -m unittest discover -s tests -t .` · `python3 -u web_ui.py --no-browser`
