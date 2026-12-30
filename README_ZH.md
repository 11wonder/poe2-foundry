<p align="center">
  <img src="assets/poe2-foundry-readme-banner.jpg" alt="PoE2 Foundry (P2F) Banner" width="100%" />
</p>

<p align="center">
  <a href="README.md">English</a> &nbsp;|&nbsp; <strong>简体中文</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Python-3.9%2B-C29B61?style=flat-square&logo=python&logoColor=ECEEF2&labelColor=16181C" alt="Python 3.9+" height="22" />&nbsp;
  <img src="https://img.shields.io/badge/Dependencies-Zero%20Third--Party-5AB3AC?style=flat-square&labelColor=16181C" alt="Zero Dependencies" height="22" />&nbsp;
  <img src="https://img.shields.io/badge/Architecture-Domain%20Agent%20Harness-C29B61?style=flat-square&labelColor=16181C" alt="Domain Agent Harness" height="22" />&nbsp;
  <img src="https://img.shields.io/badge/Data-poe2db.tw%20简%20%2B%20繁%20%2B%20EN-8B92A0?style=flat-square&labelColor=16181C" alt="poe2db.tw 简 + 繁 + EN" height="22" />&nbsp;
  <img src="https://img.shields.io/badge/License-GPL--3.0-78B886?style=flat-square&labelColor=16181C" alt="GNU GPL v3.0 License" height="22" />
</p>

<p align="center">
  <strong>P2F（PoE2 Foundry）</strong> 是一个面向《流放之路 2》的 <strong>本地优先（Local-First）领域 Agent Harness 与全量离线图鉴工作台</strong>。<br/>
  零第三方依赖，纯 Python 标准库驱动；将全量装备词缀、暗金、技能等级表、天赋树图算法与多专家 AI 协作融为一体。
</p>

---

## v0.4.0 · 永恒珠宝实时引擎、全树选槽星图、国服市集与多项交互修复

[下载完整包](https://github.com/11wonder/poe2-foundry/releases/download/v0.4.0/PoE2-Foundry-v0.4.0-all-in-one.zip) · [查看更新日志](https://github.com/11wonder/poe2-foundry/releases/tag/v0.4.0) · 游戏数据 1.0.1

已有用户可在 **设置中心 → 数据与在线更新 → 检查更新** 中选择 **一键更新并重启**。首次安装请解压完整包，确保已安装 Python 3.9+，再运行 `start.bat`（Windows）或 `start.command`（macOS）。

- **全新「永恒珠宝」独立实时查找与星图预览板块（图鉴第 5 常驻主导航）**：零第三方依赖、双端位精确 TinyMT32 实时引擎（`timeless_jewel.py` + `frontend/atlas/timeless.js`，仅 76 KB 离线元数据、无需 37 MB 查表文件），完整覆盖 **不朽之恨（79–30,977）** 与 **英雄的悲歌（100–8,000）**、全树 **60 个珠宝插槽**、101 个简/繁/英三语征服节点、35 套快捷预设、双亵渎覆写落点紫光预览与小点贡品交互模拟。
- **多核 Web Worker 极速后台扫描 + 全树 60 槽位淡化星图选点**：全树跨插槽寻优迁入多核后台 Worker 池并按槽缓存，首次扫全树 60 槽 × 30,899 种子仅需 ~1.7 秒、二次及后续搜索 **~60ms 瞬出**，全程带实时进度条与取消按钮、界面零卡顿；「全树选槽位」弹窗以淡化全量主天赋树（含真实轨道弧线）为底盘，重点标注全部 60 个珠宝槽并支持滚轮缩放、拖拽平移与悬停 `1200` 极大范围预览。
- **国服 / 国际服 / 台服三服市集直搜**：底部市集栏一键切换 **国服（`poe.game.qq.com/trade2`）**、**国际服（`pathofexile.com/trade2`）** 与 **台服（`pathofexile.tw/trade2`）**，自动匹配对应区服赛季、官译珠宝名与一口价过滤，支持单种子及 4 颗等效种子合并直达，自动记忆区服与赛季偏好。
- **BD 诊断、聊天与推理模型体验修复**：
  - 本地 BD 推送给 AI 分析时，自动展开 **苍白王谕（Pale Sovereign's Demand）** 的 3 条亲和词缀、对应装备 `[标签]` 与全阶段数值（同时兼容 PoB2 英文与 WeGame 中文导入）；
  - 修复 AI 思考/轮询期间聊天框强行下弹导致无法翻看历史记录的问题，新增悬浮「↓ 回到底部」快捷按钮；
  - 全局补齐暗色 `color-scheme: dark` 与深色 `<select>` 下拉样式、修复两个永恒星图画布随窗口/分栏缩放变形的问题及 `<= 960px` 窄屏全屏黑屏冲突；
  - 增强 OpenAI 新一代推理模型兼容性：遇到 Chat Completions 的 `reasoning_effort` / `/v1/responses` 冲突或 `temperature` / `max_completion_tokens` 报错时自动切换 `/v1/responses` 或重试参数。
- **开源协议更新（GPL-3.0）**：自 `v0.4.0` 起项目源码切换为 **GNU GPL v3.0** 协议（此前 `v0.3.4` 及以前版本的 MIT 贡献声明与 GGG 游戏素材版权声明完整保留于 [NOTICE](NOTICE)）。

### 已有功能

- **完整繁體中文支持与原版暗金卡片（v0.3.4 基线）**：顶部一键切换简/繁/英三语离线库（`output/tw/`）、三语原版风格结构化传奇卡片（Fontin 字体与经典贴图）、MCP `--lang tw` 支持及聊天传图防重修复。

- **SQLite 卡片库与编辑预览（v0.3.3 基线）**：改用 SQLite（`userdata/p2f.db`）取消 50 张上限并按需加载摘要；恢复宝石选择与技能组编辑（PR #17 by @signseven），手动与 AI 改树/改卡均先预览再确认并支持一键撤销；完整识别三套武器自带技能并修复苍白王谕、法师之血及药剂/咒符贴图。

- **装备详情增强与文件导入（PR #14、#16）**：升级中英双语 poe.ninja 风格装备 Tooltip，展示词缀 T 阶、Roll 进度条、复合词缀、可固定工艺来源双层浮窗、装备授予技能精确等级详情及 PoB2 原始三围需求；支持粘贴或通过「导入文件」导入 `.build` / `.xml` / `.txt`，缺失面板诚实显示 `—` 并展示未映射 ID 提示。
- **BD 卡片原位编辑与 PoB2 导出（PR #15、#16）**：直接在卡片内调整角色等级、从离线图鉴换装与改词缀数值（换下装备保留在「备用物品」可一键穿回）、调整宝石等级/品质/开关、将天赋规划写回卡片，同时保留武器套 III 与骑士侍从装备；支持 20 步撤销/重做/恢复原稿（统一落盘 `userdata/p2f.db`，带文件锁与 409 并发校验）以及一键复制 PoB2 码或导出 XML。
- **完整双语灵体精魂库与安全更新（v0.3.1 基线）**：收录 825 种怪物（787 种可束缚灵体精确精魂消耗 + 270 种驯服野兽）、四抗、区域与变体技能；内置 `p2f_runtime.py` 同目录单实例复用与更新中断回滚。

**数据提示** 卡片保存在本机。链接导入需要访问对应网站。将卡片或天赋方案发送到聊天，或允许 AI 读取当前天赋时，相关构筑数据会发送给你配置的模型服务。

### 试用案例 · 94 级仪式行者

![94 级仪式行者的装备、武器套和角色面板](assets/screenshots/ritualist-cn.jpg)

1. 打开 [PoB2 示例导出码](examples/ritualist-94.txt)，复制整行。整合包内也有同名文件。
2. 打开「本地 BD 卡片」，粘贴导出码并导入。切换武器套，查看装备、技能和天赋。
3. 把卡片添加到聊天，试着问「这套仪式行者哪些抗性还没到上限？请按优先级列出三项调整，并标明依据。」

这份示例来自作者的实战角色。面板数值取自导出快照，缺失的数值不代表零。示例不会自动写入你的卡片库。

**编辑与导出卡片**：导入 PoB2 导出码或 pobb.in 链接，打开装备栏位后可直接调品质和可编辑的词缀数值、从图鉴换装或卸下。编辑界面不显示物品内部格式。也可修改角色等级、宝石等级、品质和启用状态。点击「导入天赋树」调整加点后，回卡片点「应用天赋规划」，确认规划器是否移除了未连通的点。仅支持同职业、同升华、同树版本的写回，不支持涂油和珠宝半径编辑。修改后请导出 XML 或复制导出码，在 PoB2 内重算面板。

保存直接更新这张卡片。换下的装备仍在构筑和导出文件里，可从兼容槽位的「备用物品」穿回。修改后导出再导入仍提示待计算，不把缺失面板显示为 0。

保留 PoB2 原档的卡片可打开「技能组」，从本地图鉴换主动或辅助宝石、增删辅助或技能组、设置主组。只修改当前技能套，生成的技能组和骑士侍从连线保持只读。图鉴仅列出标识已核实的宝石，不判断连线在游戏内是否生效。

完整原档（含笔记）、当前稿和最多 20 步撤销记录保存在 `userdata/p2f.db`。请勿公开此文件，删除卡片或更换安装目录前请备份。「恢复原稿」可回到导入版本，重复导入相同原码不会覆盖修改。缺少原档的旧卡需重新导入原码；仅有摘要的来源保持只读。PR #13 试验版的浏览器编辑稿不会自动迁移，请先从旧版导出 PoB2 码。

![武器大师升华图鉴与红刃战团天赋](assets/screenshots/ascendancy-cn.jpg)

## 界面预览

<table>
  <tr>
    <td width="50%" align="center">
      <img src="assets/screenshots/demo-multi-expert-unique.jpg" alt="多专家深度构筑与技能暗金联动" width="100%" /><br/>
      <sub><b>多专家并发构筑 + 图鉴实时联动</b>：4 位领域专家并发查库汇总，回复自动提取暗金/技能标签并锚定右侧详情卡</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/screenshots/demo-passive-planner.jpg" alt="交互式天赋规划器" width="100%" /><br/>
      <sub><b>交互式天赋规划器</b>：5,400+ 节点点击加点/退点，123 天赋点 + 8 升华点，右侧实时汇总已激活的属性与词条，支持涂油标记</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="assets/screenshots/demo-skill-detail.png" alt="技能 1-40 级数值与推荐辅助" width="100%" /><br/>
      <sub><b>全量技能库 & 1–40 级数值表</b>：覆盖 1,122 颗技能/辅助宝石，内置推荐辅助（T1–T5）与 Supported By 反向关联</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/screenshots/demo-settings-center.png" alt="Harness 参数设置中心" width="100%" /><br/>
      <sub><b>Harness 参数设置中心</b>：18 项返回上限、最大步数、上下文窗口、温度与首步强制查库均可在 UI 内实时热调</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="assets/screenshots/settings-custom-provider.jpg" alt="自定义服务商与任意模型配置" width="100%" /><br/>
      <sub><b>自定义服务商 & 任意模型</b>：一键接入第三方中转站 / Ollama / Kimi 等 OpenAI 兼容接口，支持测试连接自动拉取模型列表，API Key 按服务商独立隔离</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/screenshots/settings-update-shortcut.png" alt="在线自动更新与桌面快捷启动" width="100%" /><br/>
      <sub><b>在线热更新 & 桌面快捷方式</b>：自动检测新版并保留个人配置；一键在 macOS / Windows / Linux 桌面生成带 P2F 图标的启动快捷方式</sub>
    </td>
  </tr>
</table>

---

## 核心特性

- **为什么不做普通 RAG，而是做 Agent Harness？**
  - PoE2 构筑涉及严格的**全库召回**（不能漏掉《献祭之心》《盾墙》等关键机制件）、**精确数值排序**（40 级技能倍率排行）、**图论最短路**（BFS 天赋算点）与**权重概率计算**。
  - P2F 将全量结构化 JSONL 驻留内存，把模型不擅长的检索、排序、算点与概率全部接管为 **26 个确定性 Python 工具**（同时内置零依赖本地 MCP Server），并通过 `require_tool_first`（首步强制查库）从根源压制幻觉。
- **截图识图 + 可选逐图校对（支持独立视觉模型/服务商）**
  - 聊天框支持选图、粘贴或拖拽最多 3 张 PoE2 游戏截图（装备卡片、人物属性面板、技能栏、天赋树），先走一次专用视觉解析，支持可选的逐图文字/词缀校对与本地词缀候选匹配，再把干净的文字证据交给多专家查库分析；
  - 兼容 OpenAI Chat Completions、OpenAI Responses（含 ChatGPT OAuth）与 Anthropic Messages (Claude)，并支持在折叠设置里单独配置视觉 Base URL 与 API Key（主模型用 DeepSeek 也能顺畅看图）。
- **双模式 AI 协作引擎（模型无关）**
  - **经典单 Agent**：单轮快速精确查库、机制答疑、算点与词缀权重计算。
  - **多专家深度构筑**：4 位专家（`机制专家` / `技能与连线专家` / `装备与做装专家` / `天赋树专家`）并发查库，最后由主控汇总为完整 BD 方案；支持配置任意 OpenAI 兼容接口（DeepSeek / 通义千问 / 硅基流动 / OpenAI / 中转站 / 本地 Ollama 等），支持「＋ 自定义服务商」与**手动输入任意模型名**，也可选填独立 Fast Model 加速子专家查库。
- **内置自动检测更新 & 弹窗通告 & 一键原地热更新（无需 Git，下载压缩包也能持续升级）**
  - 每次打开网页后台自动对比 GitHub 最新 Release；发现新版时**自动弹出更新通告窗**展示版本对比与完整更新日志，提供 **「立即更新」** 与 **「稍后更新」**（左下角同步保留 `发现新版 vX.Y.Z · 一键更新` 入口）。
  - 点击 **「立即更新」** 或 **「一键更新并重启」** 后，纯 Python 自动下载最新整合包（直连失败自动切换国内加速镜像兜底），安全覆盖代码与最新赛季离线图鉴后自动热重启并刷新网页。
  - **严格保护个人数据**：对话历史与 API Key 保存在浏览器本地，同时默认绝不覆盖用户的 `.env`、`userdata/runtime_settings.json`、`userdata/unique_tags.json` 与 `userdata/custom_logic.md`（官方新版逻辑另存为 `custom_logic.latest.md` 供对照）。
- **一键生成桌面快捷启动图标（无需每次找脚本或敲命令）**
  - 在 **设置中心 → 数据与在线更新** 点击 **「在桌面创建启动图标」**（或运行 `python3 shortcut.py`），自动识别 macOS / Windows / Linux 在桌面生成带 P2F 图标的快捷启动入口；之后直接双击桌面图标即可启动并打开工作台（若服务已在运行则直接拉起浏览器）。
- **三栏联动工作台（Obsidian Foundry 暗黑铸铁视觉）**
  - **左栏**：多会话持久化管理（支持自定义重命名、切换与删除）+ Harness 三标签页设置中心（含 18 项返回上限/步数/上下文窗口热调与在线更新面板）。
  - **中栏**：AI 对话、实时耗时计时器、可折叠工具调用轨迹、一键中断请求、简洁/详细模式切换。
  - **右栏**：9 大图鉴模块采用 **4 格可滑动精简导航槽**（暗金 / 词缀 / 底材 / 工艺 / 技能 / 天赋树 / 升华 / 涂油 / 逻辑）；AI 回复中提及的**暗金、技能、底材与天赋路线**自动高亮为可点击超链接并一键联动跳转。
  - **技能页全量铺开 + 关键词标签筛选（参考 poe2db 技能页）**：1,122 颗技能/宝石一次全量渲染（按帧分批追加，不再截前 80 个）；顶部提供标签云，标签取自宝石自身词条（`效果区域 / 持续时间 / 火焰 / 投射物 / 召唤生物 …`，并清洗掉 `类别:` 前缀与 `等级:` 噪声），多选为 **AND** 语义（同时命中才算数），标签旁显示全库出现次数，常按次数降序先露 40 个、其余可展开；与关键词、宝石大类、颜色属性三组筛选叠加生效，支持一键「重置筛选」，切标签/输关键词即时出结果。
  - **天赋规划器（参考 poe2db 的 passive-skill-tree）**：点击节点自动 BFS 补路径加点、再点退点并连带移除后续节点；天赋点 123 / 升华点 8 分开计数；节点用 poe2db 图集（本地 `skills.webp` + `frame.webp`）按 Art 路径裁切绘制，连线按轨道画弧；右侧常驻「已激活加成」面板，把已加点（含涂油）的属性与词条按同类合并实时汇总；支持职业与升华切换、搜索过滤、悬浮词条、构筑 JSON 导入导出与 `#build=` 分享链接、涂油专属节点标记；AI 算出的路线可「一键加点」。
- **可热更新的领域逻辑与参数**
  - 在「逻辑」标签页直接编辑 `userdata/custom_logic.md`（机制优先级、避坑规则），保存后下一轮对话立即注入 System Prompt。
  - 在「设置中心」直接调节 18 项运行时参数（持久化至 `userdata/runtime_settings.json`），无需重启服务。其中「模型与 API」页新增 **上下文窗口（context_window）/ 单次最大输出（max_output_tokens）/ 请求超时（request_timeout_sec）**（截图：`assets/screenshots/settings-model-context.png`）：窗口决定每轮带多少历史与工具结果，超了就从最早的对话开始裁（并在 System Prompt 里注明已省略），而不是把超长请求硬塞给服务商换一个 400。

---

## 系统架构

```mermaid
flowchart LR
    U[三栏工作台 Web UI] --> M{协作模式}
    M -->|经典单 Agent| S[单 Agent 工具循环]
    M -->|多专家深度构筑| E[4 专家并发查库]
    E --> SYN[主控汇总器]

    S --> T[确定性 Python 工具层]
    E --> T

    subgraph T[确定性工具与护栏]
      direction TB
      T1[search_mechanism 全库机制联查]
      T2[search_uniques / mods / bases / vaal / crafting]
      T3[rank_skills_by_level 1-40级排行]
      T4[shortest_passive_path BFS 最短路]
      T5[calc_mod_probability 权重概率]
    end

    T --> DB[(本地全量离线库 JSONL/JSON)]
    S --> LINK[自动提取暗金/技能/底材/天赋锚点]
    SYN --> LINK
    LINK --> U
```

---

## 内置离线知识库总览

当前源码的中英文离线库已同步[编年史 1.0.1](https://poe2db.tw/us/Version_1.0.1)，存储于 `output/`。天赋树按节点编号对齐英文和繁中数据，沿用简中术语表。

| 数据模块 | 记录规模 | 核心内容 |
| :--- | :--- | :--- |
| **装备词缀库** | `24,233` 条（81 个全量分类） | 前缀/后缀/腐化/渎灵/鲜血印记/增幅器、物等、权重、标签、覆盖全装备/珠宝/遗物/石板/引路石 |
| **全量装备底材库** | `1,852` 件（35 部位 / `651` 图标） | 基础物理 DPS、护甲/闪避/护盾/符文结界/精魂/暴击/攻速/格挡排序与固有词缀 |
| **瓦尔宝珠腐化附魔** | `346` 条（34 个装备与珠宝部位） | 同部位普通/魔法/稀有/暗金通用瓦尔腐化池，底材页一键折叠速查 |
| **常规工艺物品库** | `55` 件（含 `55` 枚本地图标） | 提升稀有度通货、强化/移除词缀通货、亵渎骨头与 `27` 种核心做装预兆 |
| **暗金装备库** | `516` 件（含高清图） | 列表与聊天多级悬浮预览、Cultivated 变异词缀池、苍白王谕亲和词缀池、自定义标签 |
| **技能与辅助库** | `1,122` 颗（含本地图标） | 主动/辅助/精魂/装备自带技能、`1–40` 级数值表、推荐辅助、Supported By、古灵异品质与血统辅助掉落出处 |
| **天赋星图** | `5,459` 可见节点 / `6,630` 条边 | 全 12 独立职业与职业专属出门天赋覆盖、真实 `(x, y)` 坐标、加点规划器与 BFS 算点 |
| **升华职业库** | `27` 个升华 / `497` 条节点记录 | 立绘天赋树、前置链、47 个可选效果与武器大师战团切换。深渊巫妖仅在图鉴中展示独立分支 |
| **液化情感与涂油** | `27` 种情感 / `960` 条配方 | 完整 3 瓶组合配方，标注涂油专属核心天赋 |
| **官方机制词典** | `905` 条机制词条 | 装备/技能卡片内悬停即查官方机制定义（含亲和词缀） |
| **终局百科** | `24` 位 Boss / `612` 怪物词缀 / `100` 级怪物面板 / `270` 灵体 / `274` 异界天赋 / `26` 催化剂 | 终局 Boss 专属掉落表、灵体/驯服野兽精魂消耗、异界天赋树 1.0、饰品催化剂 |
| **剧情永久奖励 / 引路石 / 游戏常数** | `80` 剧情奖励 / `162` 引路石 / `534` 游戏常数 | 各章永久抗性/精魂/生命/咒符/天赋点奖励、引路石词缀与区域抗性惩罚、核心公式常数与 1–100 升级经验表 |

---

## 快速启动

> 📖 第一次使用？先看 **[图文教程 TUTORIAL.md](TUTORIAL.md)**（也可直接打开自包含网页版 `TUTORIAL.html`）：安装、接入模型、九大图鉴、天赋算点全流程，均配界面截图。

### 1. 环境要求
- **Python 3.9+**（零第三方依赖，不需要 `pip install` 任何包）

### 2. 克隆并一键启动
```bash
git clone https://github.com/11wonder/poe2-foundry.git
cd poe2-foundry

# 方式 A（推荐）：直接双击启动脚本，自动弹出浏览器访问 http://127.0.0.1:8765
#   - macOS：双击 start.command
#   - Windows：双击 start.bat

# 方式 B：命令行启动（加 --no-browser 可禁止自动弹窗）
python3 web_ui.py

# 方式 C：在桌面生成 P2F 启动图标（也可在网页「设置中心 → 数据与在线更新」一键生成）
python3 shortcut.py
```

> 默认端口 `8765`；若被别的程序占用，会自动顺延到下一个空闲端口（最多尝试 20 个），并在终端打印实际访问地址。也可显式指定：`PORT=9000 python3 web_ui.py`。

> 可选：复制 `.env.example` 为 `.env` 填入 API Key；也可以启动后直接在页面左下角 **设置中心** 配置 `Base URL`、`Model` 与 `API Key`（仅保存于本地浏览器）。
>
> **自定义模型 & 多服务商隔离**：主模型和 Fast Model 均支持**直接手动输入任意模型名**（或点击「拉取接口可用模型」自动获取）。DeepSeek / 通义千问 / 硅基流动 / OpenAI 各自独立保存自己的 Key，切换服务商会自动切换对应的 Key；如需接入第三方中转站、Kimi、Ollama 等其他服务，点 **＋ 自定义服务商** 填写名称、Base URL、默认模型与 Key 并测试连接即可。

> **提示**：如果你使用带深度思考的推理模型（如 `deepseek-v4-pro` / `deepseek-reasoner`），P2F 已默认解除小 `max_tokens` 截断限制，并通过提示词控制简洁/详细输出，避免推理链占满额度导致空回复。

---

## 运行测试

测试同样零第三方依赖（只用标准库 `unittest`；装了 pytest 也能直接跑）：

```bash
# 标准库（任意 Python 3.9+ 可用）
python3 -m unittest discover -s tests -t .

# 或使用 pytest
python3 -m pytest tests -q
```

测试锁定的是**数据结构不变量**（键是否齐全、天赋图引用是否可解析、主树是否连通、图标是否落地）与**确定性工具的行为**（检索、排序、BFS 算点、权重概率），不锁死会随赛季变动的具体数值——因此重新抓取数据后不会误报，而真正坏掉的数据会立刻报出来。

---

## 贡献指南

欢迎通过 Fork + Pull Request 参与共建：

- **按功能切分分支**：开发新功能或修复建议单独开分支，保持 `main` 随时可运行。
- **提交前跑通测试**：`python3 -m unittest discover -s tests -t .`（零第三方依赖）。
- **离线数据校验**：若通过 `scrape_poe2db_*.py` 刷新了 `output/` 数据，请运行 `python3 data_health.py` 完成结构自检。

---

## 数据抓取与版本更新

当《流放之路 2》发布新赛季或数值补丁时，可按需重新运行对应的零依赖爬虫脚本刷新本地离线库：

```bash
python3 scrape_poe2db_mods.py          # 刷新 81 类装备词缀（24,233）
python3 scrape_poe2db_bases.py         # 刷新 35 类装备底材（1,852）
python3 scrape_poe2db_vaal_enchants.py # 刷新 34 部位瓦尔宝珠腐化附魔（346）
python3 scrape_poe2db_crafting.py      # 刷新 55 件常规工艺与做装预兆
python3 scrape_poe2db_uniques.py       # 刷新暗金列表与图片
python3 scrape_poe2db_details.py       # 刷新暗金游戏内完整详情卡
python3 scrape_poe2db_gems.py          # 刷新全量技能/辅助宝石与图标
python3 scrape_poe2db_gem_details.py   # 刷新 1-40 级数值表与推荐辅助
python3 scrape_poe2db_keywords.py      # 刷新官方机制词典
python3 scrape_poe2db_tree.py          # 刷新天赋树节点、坐标、边图、分组轨道与图标图集
python3 scrape_poe2db_ascendancies.py  # 刷新 27 个升华职业与节点依赖
python3 scrape_poe2db_emotions.py      # 刷新液化情感与涂油配方
```

### 天赋树（新赛季 / 1.0 上线）

天赋树数据版本**不写死**：脚本会先打开 poe2db 的天赋树页面，从它的画布脚本里读出当前 `poe2version`，再按这个版本抓数据与图集。所以 1.0 上线后通常只要重跑：

```bash
python3 scrape_poe2db_tree.py            # 自动探测版本 → 抓取对应版本树与图集（1.0 使用 data_us.json 和 data_tw.json） → 重建图与索引
python3 scrape_poe2db_tree.py --force    # 本地有旧缓存但想强制重下（比如官方热修）
python3 scrape_poe2db_tree.py --version 1.0 --force   # 探测失败/想指定版本时
```

重跑后会自动刷新 `poe2_passive_graph.json`、`poe2_passives.jsonl`、`poe2_passive_atlas.json` 与 `assets/`；重启 `web_ui.py` 即可生效（图只构建一次并缓存在内存里）。

**哪些是数据驱动、哪些可能要动一行代码**：

- 点数（123/8）、职业与升华列表、升华起点、节点坐标/轨道/图标、涂油配方——全部来自数据，不用改代码。
- 节点样式按「节点类型 + isNotable/isKeystone/isJewelSocket/isBlighted」映射，在 `frontend/planner/render.js` 的 `treeKind()` 里；如果 1.0 新增了全新节点类型（比如新的特殊机制节点），它会先按小天赋样式显示，补一行映射即可。
- 图集文件名（`skills.webp` / `frame.webp`）如果官方改名，改脚本顶部的 `ASSETS` 常量。

### 抓完自检

刷新数据后跑一遍结构自检，避免把半截数据带进仓库：

```bash
python3 data_health.py            # 人类可读报告；有 error 时退出码 1
python3 data_health.py --quiet    # 只输出结论（适合塞进脚本/CI）
python3 data_health.py --json     # 机器可读
python3 data_health.py --no-assets  # 跳过图片落地检查（只想查 JSON 时更快）
```

它校验的是**结构与引用完整性**：词缀字段是否齐全、天赋图邻居是否可解析、主树是否连通、机制别名索引是否自洽、涂油是否标准 3 瓶、引用的图标是否真的落在磁盘上。规模异常、少量孤点这类「数据源本身就不完美」的情况只报 warn，不会把自检判死。

退出码：`0` 无 error ｜ `1` 有 error ｜ `2` 数据文件读不出来。

---

## 目录结构

```text
poe2-foundry/
├── web_ui.py                 # 本地 HTTP 服务、静态资源与 API 路由
├── frontend/                 # 前端功能模块和样式，加载顺序见 __init__.py
├── game_data.py              # 双语图鉴索引、对象匹配和图标
├── build_model.py            # 各导入来源共享的 BD 与技能组模型
├── web_ui.html               # 三栏工作台前端（Obsidian Foundry 视觉体系）
├── agent_demo.py             # 本地知识库加载、确定性工具集与单 Agent 循环
├── multi_agent.py            # 4 专家并发协作引擎与主控汇总器
├── timeless_jewel.py         # 零依赖永恒珠宝 TinyMT32 推演引擎与三服市集链接生成
├── data_health.py            # 离线库结构自检（抓完数据跑一遍）
├── updater.py                # 零依赖 GitHub Releases 自动检测与一键热更新模块
├── VERSION                   # 本地当前版本号标识（供自动检测更新对比）
├── DESIGN.md                 # Obsidian Foundry 前端设计系统规范
├── CHANGELOG.md              # 版本更新日志
├── scrape_poe2db_*.py        # 面向 poe2db.tw/cn 的离线数据抓取脚本集
├── tests/                    # 回归测试（零依赖 unittest，pytest 兼容）
├── assets/                   # 品牌横幅、P2F 浮雕图标与界面截图
└── output/                   # 结构化本地离线数据库、自定义逻辑与运行时参数
```

---

## 更新日志与开源协议

- 完整版本变更记录请参阅 [CHANGELOG.md](CHANGELOG.md)。
- 自 `v0.4.0` 起，本项目源码采用 [GNU General Public License v3.0 (GPL-3.0)](LICENSE) 开源（历史 `v0.3.4` 及以前版本的 MIT 贡献声明与第三方说明见 [NOTICE](NOTICE)）。
- **数据声明**：GPL-3.0 协议仅适用于本项目源码与工具脚本；所有《流放之路 2》游戏文本、数值与美术资源版权归 **Grinding Gear Games** 所有，离线中文数据整理自 **[poe2db.tw](https://poe2db.tw/cn/)**，本项目仅用于个人学习与构筑研究，请勿用于商业用途。
