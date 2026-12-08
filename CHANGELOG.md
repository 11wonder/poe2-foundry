# Changelog

本文档记录 **P2F（PoE2 Foundry）** 的每次功能迭代与数据更新。

## [v0.1.1] - 2026-12-08

### Added
- **内置自动检测更新 & 一键原地热更新（`updater.py` + `VERSION`）**：
  - 打开网页自动后台查询 GitHub 最新 Release，发现新版时左下角亮起一键更新徽标；支持在「设置中心 → 数据与在线更新」查看新版说明并一键下载覆盖更新（含国内加速镜像兜底），更新完毕自动热重启并刷新网页。
  - 更新时默认严格保护用户的 `.env`、`output/runtime_settings.json`、`output/uniques/unique_tags.json` 与 `output/custom_logic.md` 不被覆盖。
- **全量装备底材库（1,764 件 / 33 部位 / 584 张本地图标）**：
  - 新增爬虫 [scrape_poe2db_bases.py](scrape_poe2db_bases.py)、Agent 工具 `search_bases` 与右侧「底材」图鉴页，支持按基础物理 DPS、护甲、闪避、能量护盾、**符文结界（ward）**、**精魂（spirit）**、暴击率、攻速、格挡排序筛选。
  - AI 回复中提及的底材名自动渲染为古铜金可点击超链接，并生成「联动底材」快捷栏一键定位查看。
- **全部位瓦尔宝珠腐化附魔库（337 条 / 31 部位）**：
  - 新增提取脚本 [scrape_poe2db_vaal_enchants.py](scrape_poe2db_vaal_enchants.py)、Agent 工具 `search_vaal_enchants` 与「底材」页可折叠「瓦尔腐化附魔池」面板，明确写入「同部位底子无论普通/魔法/稀有/暗金品质均共用对应瓦尔腐化池」规则。
- **常规工艺物品库（55 件 / 含 27 种做装预兆与 55 枚本地图标）**：
  - 新增爬虫 [scrape_poe2db_crafting.py](scrape_poe2db_crafting.py)、Agent 工具 `search_crafting` 与右侧「工艺」图鉴页，覆盖提升稀有度、强化/移除词缀、亵渎骨头及全套做装预兆。
- **视频宣传封面素材**：新增 16:9（`assets/cover-16x9.png`）与 4:3（`assets/cover-4x3.png`）超清宣传封面。

### Changed
- **图鉴导航栏精简重构**：右侧图鉴顶栏改为固定展示 4 个分类的可滑动导航槽，支持左右箭头、鼠标滚轮/触控板横向滑动，且 AI 联动跳转时自动将目标分类滑入视野。
- **设置中心扩展**：新增 `limit_bases`（底材检索上限）可调参数，并将「本地数据概览」升级为「数据与在线更新」。

## [v0.1.0] - 2026-12-07

首次公开发布 **P2F（PoE2 Foundry）** —— 零第三方依赖的《流放之路 2》本地优先领域 Agent Harness 与全量离线图鉴工作台。

### 核心功能
- **全量离线数据库（poe2db.tw 中文数据）**
  - `18,137` 条装备词缀（覆盖 46 个装备部位，含前缀/后缀/腐化/渎灵/增幅器、物等、权重与标签）
  - `447` 件暗金装备（含 447 张高清图、游戏内完整悬浮卡片、Cultivated 变异词缀池与自定义标签系统）
  - `958` 颗技能/辅助/精魂/装备自带宝石（含 958 枚图标、`1–40` 级数值表、T1–T5 推荐辅助与 Supported By 反向关联）
  - `5,040` 节点 / `6,069` 条边的交互式天赋星图（支持滚轮缩放、拖拽、搜索定位与 6 职业起点 BFS 最短路算点）
  - `23` 个升华职业（`409` 个升华节点及前置依赖链）、`27` 种液化情感与 `874` 条涂油配方（标注 17 个涂油专属核心）、`760` 条官方机制词典
- **双模式 AI Agent Harness（模型无关）**
  - 支持 **经典单 Agent** 与 **多专家深度构筑**（机制 / 技能连线 / 装备做装 / 天赋树 4 专家并发查库 + 主控汇总）
  - 内置确定性 Python 工具链（`search_mechanism` 全库机制联查、`rank_skills_by_level`、`shortest_passive_path`、`calc_mod_probability`）与首步强制查库防幻觉机制
  - 适配任意 OpenAI-Compatible 模型，支持独立 Fast Model 加速查库，解除推理模型小 `max_tokens` 截断限制
- **三栏联动工作台（Obsidian Foundry 暗黑铸铁视觉）**
  - 左栏多对话管理（新建/重命名/删除）+ Harness 三标签页设置中心（14 项检索上限与步数实时热调，持久化至 `output/runtime_settings.json`）
  - 中栏 AI 对话、实时耗时计时器、可折叠查库轨迹、一键中断与简洁/详细模式切换
  - 右栏 7 大图鉴模块与动态底层逻辑编辑器（`output/custom_logic.md`），AI 回复中的暗金、技能与天赋路径自动锚定并联动跳转
- **一键封装启动**
  - 提供 macOS（`start.command`）与 Windows（`start.bat`）双击启动脚本，启动后自动调用默认浏览器打开 `http://127.0.0.1:8765`
  - 配套品牌资产：P2F 浮雕金属图标（接入浏览器 Favicon 与侧边栏徽标）与 GitHub README 宽幅横幅
