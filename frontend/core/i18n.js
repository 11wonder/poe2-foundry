const LS_GLOBAL_LANG = "poe2_lang";
let ACTIVE_LANG = "cn";
let SLUG_MAP = { uniques: {}, skills: {}, bases: {}, passives: {}, ascendancies: {} };
let CROSS_UNIQUE_NAME_TO_SLUG = {};
let CROSS_SKILL_NAME_TO_SLUG = {};

const UI_I18N = {
  cn: {
    previewHold: "按住 Alt 查看", previewHeld: "点击浮窗固定 · 松开收起", previewPinned: "拖动标题栏 · Esc 关闭", previewClose: "关闭预览", previewError: "技能加载失败，请重新悬停",
    singleMode: "经典单 Agent", multiMode: "多专家深度构筑",
    concise: "简洁", detailed: "详细", clear: "清空",
    newConv: "新建对话", defaultConvTitle: "新对话", settingsBtn: "设置中心",
    send: "发送", inputPh: "输入问题，或粘贴、拖入图片",
    tabs: { uniques: "传奇", mods: "词缀", bases: "底材", craft: "工艺", skills: "技能", tree: "天赋树", asc: "升华", timeless: "永恒", anoint: "涂油", monsters: "其他", logic: "逻辑" },
    mSubMods: "怪物词条 (612)", mSubBosses: "终局 Boss 掉落 (24)", mSubSock: "增幅器图鉴",
    mmKwLabel: "关键词（词条名 / 效果，支持空格多词）", mmKwPh: "如：额外投射物、护甲、光环、速度、免疫、暴击…", mmTypeLabel: "词条类型", mmLoading: "加载怪物词条中…",
    thMmType: "类型", thMmName: "名称", thMmText: "怪物词条效果", mmMetaFmt: (f, tot) => `显示 ${f} / ${tot} 条怪物词缀`,
    mbKwLabel: "关键词（Boss 名 / 掉落暗金或血统辅助名）", mbKwPh: "如：灰烬仲裁官、阿兹里、抗衡黑暗、无生之辱、薛斯…", mbCatLabel: "玩法分类", mbLoading: "加载终局 Boss 掉落表中…",
    thMbName: "终局 Boss", thMbCat: "玩法", thMbDrops: "专属掉落（点击暗金名可直达图鉴）", mbMetaFmt: (f, tot) => `显示 ${f} / ${tot} 位终局 Boss`,
    msKwLabel: "关键词（符文 / 灵魂核心 / 雕像名或效果）", msKwPh: "如：巨熊雕像、灵魂核心、效果区域、精魂、物理伤害…", msFilterLabel: "筛选", msAllOpt: "全部增幅器", msBondedOpt: "仅看含命定（Bonded）词缀", msLoading: "加载增幅器图鉴中…",
    thMsName: "增幅器名称", thMsEff: "各部位效果 / 命定（Bonded）词缀", msMetaFmt: (f, tot) => `显示 ${f} / ${tot} 种增幅器`, bondedPrefix: "命定", secQualityLabel: "古灵进阶奇术额外品质：", dropSourceLabel: "血统辅助掉落出处：",
    mSubAtlas: "异界天赋", mSubSpectres: "灵体 / 野兽", mSubMstats: "怪物面板 (1-100)", mSubCat: "催化剂 (26)", mSubQuests: "剧情永久奖励", mSubWaystones: "引路石 / 终局地图", mSubConstants: "游戏常数",
    maKwLabel: "关键词（异界天赋名 / 玩法 / 词条）", maKwPh: "如：裂隙、驱灵、迷雾、稀有度、引路石、Boss…", maTypeLabel: "节点类型", maLoading: "加载异界天赋树中…", thMaStats: "异界天赋效果", maMetaFmt: (f, tot) => `显示 ${f} / ${tot} 个异界天赋节点`,
    mspKwLabel: "关键词（怪物名 / 区域 / 技能 / 精魂）", mspKwPh: "如：瓦尔军卫、狂热者、乌扎尔、50、Grenade…", mspOnlySp: "仅看可束缚灵体", mspOnlyTame: "仅看可驯服野兽", mspCatLabel: "类别", mspMaxSpLabel: "灵体精魂 ≤", mspMaxSpPh: "如 50", mspSortLabel: "排序", mspSortSpAsc: "精魂升序", mspSortSpDesc: "精魂降序", mspSortDmgDesc: "伤害%降序", mspSortLifeDesc: "生命%降序", mspSortNameAsc: "名称", mspRowTip: "点击任意行展开变体精魂、区域与怪物技能详情", mspLoading: "加载灵体/野兽库中…", thMspCat: "类别", thMspDmg: "伤害%", thMspLife: "生命%", thMspSp: "灵体精魂", thMspTame: "驯服保留", thMspRes: "抗性(火/冰/电/混)", thMspArea: "出现区域", mspMetaFmt: (f, tot, spCnt) => `显示 ${f} / ${tot} 种怪物（其中 ${spCnt} 种可束缚灵体）`, mspDetAtk: "基础攻速", mspDetAreas: "全部出现区域", mspDetSkills: "怪物技能", mspDetVariants: "多变体明细", mspDetVarId: "变体 ID", mspDetLink: "编年史详情",
    mstKwLabel: "等级筛选（单个等级如 82，或区间如 80-84）", mstKwPh: "如：82 或 80-84（留空看 1-100 级）", mstLoading: "加载怪物基础面板中…", thMstDmg: "伤害", thMstEva: "闪避", thMstAcc: "命中", thMstLife: "生命", thMstArm: "护甲", thMstMinLife: "召唤物生命", thMstMinDmg: "召唤物伤害", mstMetaFmt: (f, tot) => `显示 ${f} / ${tot} 级怪物基础面板`,
    mcKwLabel: "关键词（催化剂名 / 强化词缀标签）", mcKwPh: "如：生命、魔力、火焰、攻击、速度、属性…", mcLoading: "加载催化剂中…", thMcTag: "强化词缀标签", mcMetaFmt: (f, tot) => `显示 ${f} / ${tot} 种催化剂`,
    mqKwLabel: "关键词（奖励效果 / 任务名 / 地点）", mqKwPh: "如：冰霜抗性、精魂、生命上限、咒符、专精之书…", mqCatLabel: "分类", mqLoading: "加载剧情任务奖励中…", thMqCat: "分类 / 章节", thMqRewards: "奖励效果 / 物品", thMqLoc: "获取位置 / 说明", mqMetaFmt: (f, tot) => `显示 ${f} / ${tot} 条剧情奖励`,
    mwKwLabel: "关键词（引路石词缀 / 抗性惩罚 / 配方 / 阶数）", mwKwPh: "如：抗性惩罚、稀有度、深渊、经验、圣物宝库…", mwSecLabel: "板块", mwLoading: "加载引路石数据中…", thMwSec: "板块", thMwMeta: "类型 / 等级", mwMetaFmt: (f, tot) => `显示 ${f} / ${tot} 条引路石记录`,
    mgcKwLabel: "关键词（常数代码 / 分组 / 数值）", mgcKwPh: "如：resist、crit、energy_shield、Level 90、技能等级 20…", mgcCatLabel: "分类", mgcLoading: "加载游戏常数中…", thMgcCat: "分类", thMgcGroup: "分组", thMgcCode: "常数项 / 等级", thMgcVal: "数值", mgcMetaFmt: (f, tot) => `显示 ${f} / ${tot} 条游戏常数`,
    welcomeTitle: "装备图鉴与构筑推演工作台",
    welcomeDesc: "左侧管理多组构筑对话，中间向 AI 发起精确查库与机制推演；回复中提及的传奇、技能宝石与天赋路线将自动联动右侧图鉴与交互式天赋规划器。",
    examples: [
      "哪些装备能通过堆叠生命值获得输出？",
      "什么技能40级时候的伤害倍率最高？",
      "从魔巫起点同时点出异能魔力和心灵升华需要多少天赋点？",
      "有什么办法尽可能的获得多的狂怒球并且不消耗狂怒球",
    ],
    atlasTitle: "PoE2 图鉴",
    allOpt: "全部", searchBtn: "搜索",
    uKwLabel: "关键词（装备名/底子/词缀）", uKwPh: "搜索装备名称、底材或词缀",
    uTabLabel: "大类", uClsLabel: "子分类", uTagLabel: "自定义标签", uCultLabel: "仅 Cultivated",
    uMetaFmt: (n, tr) => `共 ${n} 件传奇` + (tr ? "（显示前 60 件，点击卡片看详情）" : "（点击卡片看游戏内详情与悬停技能）"),
    snavApi: "模型与 API", snavLimits: "检索与 Agent 上限", snavStats: "数据与在线更新",
    queryBtn: "查询", filterBtn: "筛选",
    modsKwLabel: "关键词（空格分隔）", modsKwPh: "如：暴击率 提高",
    modsCatLabel: "部位", modsSrcLabel: "来源", modsTypeLabel: "前后缀", modsMinLabel: "数值 ≥",
    affixPrefix: "前缀", affixSuffix: "后缀", affixCorrupted: "被腐化", affixAugment: "增幅器", affixBonded: "绑定词缀",
    modsMetaInit: "输入关键词筛选词缀。",
    modsMetaFmt: (r, g) => `命中 ${r} 条，聚合后 ${g} 条`,
    thSource: "来源", thType: "类型", thModName: "词缀名", thIlvl: "物等", thEffect: "词条效果", thWeight: "权重", thItems: "可出装备",
    basesKwLabel: "关键词（底材名 / 基底词缀 / 自带技能）", basesKwPh: "如：投射物、裂隙戒指、混沌箭、符文结界…",
    basesCatLabel: "具体部位", basesSortLabel: "排序方式", basesImpOnly: "仅看带固有词缀 / 自带技能",
    sortReqDesc: "需求等级 ↓", sortReqAsc: "需求等级 ↑", sortDps: "基础物理 DPS ↓", sortArmour: "护甲 ↓",
    sortEvasion: "闪避值 ↓", sortEs: "能量护盾 ↓", sortWard: "符文结界 ↓", sortCrit: "暴击率 ↓",
    sortAps: "攻速 ↓", sortBlock: "格挡几率 ↓", sortSpirit: "精魂 ↓",
    vaalToggle: "瓦尔腐化附魔池 ▾", vaalTitle: "瓦尔宝珠被腐化附魔", vaalSub: "普通/魔法/稀有/暗金共用", collapseBtn: "收起 ▴",
    thBaseName: "底材名", thSlot: "部位", thLevel: "等级", thBaseProps: "基础面板属性", thImplicit: "固有词缀 / 自带技能",
    basesMetaFmt: (n, tr) => `共命中 ${n} 件底材` + (tr ? "（显示前 120 件，可进一步筛选）" : ""),
    physDpsLabel: "物理 DPS",
    craftKwLabel: "关键词（工艺名 / 预兆 / 效果）", craftKwPh: "如：崇高、预兆、左旋、同质化、剥离、亵渎…",
    craftCatLabel: "工艺分类", craftLoading: "加载常规工艺物品中…",
    thCraftItem: "工艺物品", thCategory: "分类", thRestrict: "适用限制", thOfficialDesc: "官方效果与说明",
    craftMetaFmt: (f, tot) => `共 ${f} / ${tot} 件常规工艺物品`,
    skillsKwLabel: "技能/辅助宝石关键词（空格分隔）", skillsKwPh: "如：电球、混沌箭、暴击、投射物 连锁…",
    skillsCatLabel: "宝石大类", skillsColLabel: "颜色属性",
    tagbarTitle: "关键词标签", tagbarNone: "未选择标签 · 可多选，同时命中才算数", resetFilterBtn: "重置筛选",
    skillsMetaInit: "点击任意技能/宝石卡片进入详情页（含 1—40 级数值表与 Supported By）。",
    treeSearchPh: "搜天赋名 / 词条（如 火之化身、异能魔力、暴击）", treeResetBtn: "重置视角", treeFocusBtn: "回到起点", treeFsBtn: "全屏", treeClearBtn: "清空天赋", treeChatBtn: "导入对话",
    legendAllocated: "已加点", legendPath: "路径预览", legendSearch: "搜索命中", legendAnoint: "涂油专属", legendAvail: "可加点",
    legendHint: "滚轮缩放 · 拖拽平移 · 点击加点/退点",
    ascKwLabel: "搜索升华职业 / 基础职业 / 升华天赋词条", ascKwPh: "如：风暴编织者、泰坦、大法师、暴击、精魂…",
    backAscBtn: "← 返回升华列表", ascDetailHint: "按升华起点 BFS 深度与前置依赖排列",
    ascMetaFmt: (f, tot) => `共匹配 ${f} / ${tot} 个升华职业（点击卡片查看完整升华节点与前置链）`,
    anKwLabel: "搜索核心天赋名 / 词条效果", anKwPh: "如：暴击伤害、魔力上限、移动速度…",
    anEmoLabel: "按液化情感材料筛选（空格分隔）", anEmoPh: "如：愤怒 内疚 或 孤立",
    anOnlyLabel: "仅涂油专属(17)", anEmosBtn: "27种情感", anLoading: "正在加载液化情感涂油配方…",
    thNotable: "核心天赋", thRecipe: "3 瓶液化情感配方", thPassiveEffect: "天赋效果",
    logicHint: "注入 AI System Prompt，保存后下一轮对话生效（userdata/custom_logic.md）", saveShortcutBtn: "保存 (⌘S)",
    resetDefaultsBtn: "恢复默认参数", saveCloseBtn: "保存参数并关闭",
    providersTitle: "服务商（每个服务商各自独立保存 API Key，切换不会串用）",
    mainModelLabel: "主模型 Model（下拉选择或下方自定义）", fetchModelsBtn: "↻ 拉取接口可用模型",
    mainModelPh: "deepseek-v4-pro（也可手动输入任意模型名）",
    fastModelLabel: "快速模型 Fast Model（选填，多专家查库提速用，留空则全部用主模型）",
    fastModelPh: "留空复用主模型（如 deepseek-flash / gpt-4o-mini / qwen-turbo）",
    visionSettingsTitle: "图片识别设置（可选）", visionModelLabel: "图片解析模型（选填；留空复用主模型）", visionModelPh: "例如 gpt-4o-mini / gpt-4.1-mini", visionBaseUrlLabel: "独立视觉 Base URL（选填；主模型不支持看图时可单独指定）", visionBaseUrlPh: "留空复用主服务商地址（如 https://api.openai.com/v1）", visionApiKeyLabel: "独立视觉 API Key（选填；留空复用主 API Key）", visionApiKeyPh: "填写了独立 Base URL 时请填对应 Key", visionProtocolLabel: "视觉协议（留空独立地址时复用主服务商；OAuth 固定走 Responses）", visionReviewOptIn: "发送前检查图片识别结果", visionImageBtn: "图片", visionImageBtnTitle: "选择、粘贴或拖入图片，最多 3 张", visionConfirmBtn: "确认并继续", visionBackBtn: "返回修改", visionRestoreBtn: "恢复", visionReidentifyBtn: "重新识别", visionAffixHead: ["词缀原文","分区","右侧原标签","颜色"], visionAffixEmpty: "没有逐条装备词缀记录。下方可编辑完整识别文字。", visionLocalCandLabel: "本地词缀候选：", visionParsedSummary: "查看图片识别结果", visionDefaultQuestion: "请结合 PoE2 分析所附图片。", visionPreview: "预览图片识别结果（不会发送给构筑专家）", visionPreviewBtn: "识别并预览", visionBusy: "视觉模型正在识别图片…", visionReviewTitle: "检查识别结果", visionReviewHint: "可对照原图逐张校对识别文字或词缀；确认后只把文字发送给 PoE2 Agent。", visionUseText: "确认文字并分析", visionTextOnly: "仅发送文字（跳过图片识别）", visionCancel: "取消并恢复图片", visionError: "图片识别失败", visionSaved: "图片已识别，原图不会重复发送给各个专家。", visionNoText: "请先填写要分析的问题。", visionUnknown: "视觉功能会额外调用所选模型一次；结果需核对。",
    ctxGroupTitle: "模型上下文与输出（本地预算，改完点底部「保存参数并关闭」立即生效）",
    ctxWindowLabel: "上下文窗口 context_window（tokens）", maxOutLabel: "单次最大输出 max_output_tokens（0 = 交给服务商）",
    reqTimeoutLabel: "请求超时 request_timeout_sec（秒）",
    limitsAgentTitle: "Agent 运行参数（保存到本地 userdata/runtime_settings.json）",
    tempLabel: "采样温度 Temperature（0 最稳定）", reqToolFirstLabel: "首步强制查库（防幻觉）",
    singleMaxStepsLabel: "单 Agent 最大轮次 (single_max_steps)", expertMaxStepsLabel: "多专家单人最大轮次 (expert_max_steps)",
    limitsStepNote: "「工具调用轮次超过上限」就是这两项里较小的那个数到了；调大可救回复杂查询。",
    limitsToolsTitle: "各数据库工具返回条数上限（调大防漏检，调小省 token）",
    limUniquesLabel: "暗金检索上限 (search_uniques)", limModsLabel: "词缀检索上限 (search_mods)",
    limBasesLabel: "底材检索上限 (search_bases)", limSkillsLabel: "技能检索上限 (search_skills)",
    limRankLabel: "技能等级排行前 N 名 (rank_skills)", limPassivesLabel: "天赋树搜索上限 (search_passives)",
    limAnointsLabel: "涂油配方上限 (search_anoints)", limKeywordsLabel: "机制词典上限 (search_keywords)",
    limitsMechTitle: "确定性机制检索上限 (search_mechanism)",
    limMechUniquesLabel: "机制检索 · 暗金上限", limMechModsLabel: "机制检索 · 词缀上限", limMechSkillsLabel: "机制检索 · 技能上限",
    statsUpdateTitle: "版本与一键在线更新（GitHub Releases）", curVerLabel: "当前版本：",
    checkUpdBtn: "检查更新", applyUpdBtn: "一键更新并重启",
    preserveFilesLabel: "更新时保护我的个人文件（.env / 运行参数 / 暗金标签 / custom_logic.md）",
    shortcutTitle: "桌面快捷启动", shortcutDesc: "自动识别 macOS / Windows / Linux，在桌面生成带 P2F 图标的启动快捷方式，双击即可打开工作台。",
    createShortcutBtn: "在桌面创建启动图标", statsDbTitle: "已加载本地数据库",
    statsBottomNote: "所有检索参数保存在 userdata/runtime_settings.json，修改后点击底部「保存参数」立即对下一轮对话生效。",
    docTitle: "P2F · PoE2 Foundry — 装备图鉴 & AI Agent",
    treeHudPassives: (s, tot, rem) => `天赋 <strong>${s}</strong> / ${tot} · 剩 ${rem}`,
    treeHudAsc: (s, tot) => `升华 <strong>${s}</strong> / ${tot}`,
    treePanelBtn: "规划面板", treeStatusHint: "点击节点加点，再点一次退点 · 青色虚线为涂油专属（详情里可标记）· 滚轮缩放",
    skillsMetaFmt: (m, tot) => `共命中 ${m} / ${tot} 个宝石/技能 ｜ 全部显示（点击卡片进入完整详情页）`,
    anMetaFmt: (m, tot) => `共命中 ${m} / ${tot} 条涂油配方` + (m > 100 ? "（显示前 100 条，请输入关键词缩小范围）" : ""),
    anOnlyBadge: "★ 仅涂油专属", nodesUnit: "节点",
    backUniquesBtn: "← 返回暗金列表", uniqueHoverHint: "鼠标悬停在带下划线的技能/机制词上可查看详情",
    corruptedBadge: "已汙染", customTagsHint: "手动自定义标签（同步给 AI 检索）", poe2dbOrigLink: "编年史原页 ↗", poe2dbLink: "编年史 ↗",
    backSkillsBtn: "← 返回技能列表", skillDetailHint: "包含完整等级数值表、推荐辅助与 Supported By",
    tagsLabel: "标签：", qualityLabel: "品质额外效果：", recSupTitle: "推荐辅助宝石", levelTableTitle: (n) => `等级数值表（共 ${n} 级）`,
    supByTitle: (n) => `可连辅助宝石（${n}）`, supGemTitle: (n) => `可辅助技能（${n}）`, filterGemPh: "筛选宝石名称…",
    ascLabel: "升华：", classLabel: "角色：", ascNodesLabel: "升华节点：", ascHoverHint: "鼠标移到节点查看天赋效果", closeEscBtn: "关闭 (Esc)",
    plannerTitle: "构筑规划", passivesLabel: "天赋点", ascPointsLabel: "升华点", noAscLabel: "未选择升华",
    allocCompLabel: "已加点构成", noAllocYet: "还没加点", activeBonusesLabel: "已激活加成",
    bonusesSummaryEmpty: "点天赋后，这里会实时汇总所有已加点提供的属性与词条。",
    nodeDetailLabel: "节点详情", nodeDetailEmpty: "把鼠标移到节点看词条；点击节点加点，再点一次退点。",
    exportBuildBtn: "导出构筑", importBuildBtn: "导入构筑", copyLinkBtn: "复制链接", clearAllocBtn: "清空加点",
    customInputOpt: "自定义输入…",
    skCatSkill: "技能宝石", skCatSup: "辅助宝石", skCatSpirit: "精神/增益宝石",
    skColStr: "力量(红)", skColDex: "敏捷(绿)", skColInt: "智慧(蓝)",
    peAddTitle: "添加自定义服务商", peNameLabel: "名称（显示在服务商按钮上）", peNamePh: "例如 我的中转站 / Ollama 本地",
    peDefModelLabel: "默认模型（选填，留空取列表首个）", peKeyLabel: "API Key（选填，只绑定这个服务商）",
    peModelsLabel: "模型列表（选填，逗号分隔）", peSaveUseBtn: "保存并使用", peTestBtn: "测试连接 / 拉模型", cancelBtn: "取消",
    manualUrlBtn: "手动 URL", addCustomProvBtn: "＋ 自定义服务商",
    vaadinToggleClose: "收起瓦尔腐化池 ▴", vaalTitlePrefix: "瓦尔宝珠腐化附魔", vaalEmpty: "该部位暂无瓦尔腐化附魔记录。",
    addTagPh: "+ 输入标签回车", addTagBtn: "+ 添加",
    logicLoadedFmt: (n) => `已加载（${n} 字）`, upToDateFmt: (v) => `已是最新（线上 v${v}）`,
    ascStartNode: "起点节点", ascDepthLabel: "深度", ascDirectStart: "直连升华起点", ascPrereqLabel: "前置：",
    statLinesFmt: (st) =>
      `装备词缀：<strong style="color:var(--gold)">${st.total_records.toLocaleString()}</strong> 条（${st.category_count} 分类）<br/>` +
      `装备底材：<strong style="color:var(--gold)">${(st.base_count || 0).toLocaleString()}</strong> 件（${(st.base_categories || []).length} 部位）｜ 瓦尔腐化附魔：<strong style="color:var(--gold)">${st.vaal_enchant_count || 0}</strong> 条 ｜ 常规工艺：<strong style="color:var(--gold)">${st.crafting_count || 0}</strong> 件<br/>` +
      `传奇暗金：<strong style="color:var(--gold)">${st.unique_count}</strong> 件 ｜ 独立技能库：<strong style="color:var(--gold)">${st.skill_count}</strong> 条 ｜ 天赋树节点：<strong style="color:var(--gold)">${(st.passive_count || 0).toLocaleString()}</strong> 个`,
  },
  us: {
    previewHold: "Hold Alt to inspect", previewHeld: "Click to pin · Release to dismiss", previewPinned: "Drag header · Esc to close", previewClose: "Close preview", previewError: "Could not load skill. Hover again to retry.",
    singleMode: "Single Agent", multiMode: "Multi-Expert",
    concise: "Concise", detailed: "Detailed", clear: "Clear",
    newConv: "New Chat", defaultConvTitle: "New Chat", settingsBtn: "Settings",
    send: "Send", inputPh: "Ask, paste or drop an image",
    tabs: { uniques: "Uniques", mods: "Mods", bases: "Bases", craft: "Crafting", skills: "Skills", tree: "Passive Tree", asc: "Ascendancy", timeless: "Timeless", anoint: "Anoints", monsters: "Other", logic: "Logic" },
    mSubMods: "Monster Mods (612)", mSubBosses: "Pinnacle Boss Drops (24)", mSubSock: "Socketables Atlas",
    mmKwLabel: "Keywords (name / effect, space-separated)", mmKwPh: "e.g. Projectiles, Armour, Aura, Speed, Area…", mmTypeLabel: "Mod Type", mmLoading: "Loading monster mods…",
    thMmType: "Type", thMmName: "Name", thMmText: "Monster Modifier Effect", mmMetaFmt: (f, tot) => `Showing ${f} / ${tot} monster mods`,
    mbKwLabel: "Keywords (Boss / Unique or Lineage Support drop)", mbKwPh: "e.g. Arbiter, Atziri, Against the Darkness, Xesht…", mbCatLabel: "Content", mbLoading: "Loading Pinnacle Boss drops…",
    thMbName: "Pinnacle Boss", thMbCat: "Content", thMbDrops: "Exclusive Drops (click item to view)", mbMetaFmt: (f, tot) => `Showing ${f} / ${tot} Pinnacle Bosses`,
    msKwLabel: "Keywords (Rune / Soul Core / Idol or effect)", msKwPh: "e.g. Bear Idol, Soul Core, Area of Effect, Spirit…", msFilterLabel: "Filter", msAllOpt: "All Socketables", msBondedOpt: "Bonded effects only", msLoading: "Loading socketables…",
    thMsName: "Socketable", thMsEff: "Slot Effects / Bonded Modifiers", msMetaFmt: (f, tot) => `Showing ${f} / ${tot} socketables`, bondedPrefix: "Bonded", secQualityLabel: "Gemling Advanced Thaumaturgy Quality: ", dropSourceLabel: "Lineage Support Drop Source: ",
    mSubAtlas: "Atlas Tree", mSubSpectres: "Spectres / Beasts", mSubMstats: "Monster Stats (1-100)", mSubCat: "Catalysts (26)", mSubQuests: "Quest Rewards", mSubWaystones: "Waystones", mSubConstants: "Game Constants",
    maKwLabel: "Keywords (Atlas passive name / mechanic / stat)", maKwPh: "e.g. Breach, Ritual, Delirium, Rarity, Waystone, Boss…", maTypeLabel: "Node Type", maLoading: "Loading Atlas Passive Tree…", thMaStats: "Atlas Passive Effects", maMetaFmt: (f, tot) => `Showing ${f} / ${tot} Atlas passives`,
    mspKwLabel: "Keywords (name / area / skill / spirit)", mspKwPh: "e.g. Vaal Guard, Zealot, Utzaal, 50, Grenade…", mspOnlySp: "Bind Spectre only", mspOnlyTame: "Tame Beast only", mspCatLabel: "Category", mspMaxSpLabel: "Spirit ≤", mspMaxSpPh: "e.g. 50", mspSortLabel: "Sort", mspSortSpAsc: "Spirit Asc", mspSortSpDesc: "Spirit Desc", mspSortDmgDesc: "Dmg% Desc", mspSortLifeDesc: "Life% Desc", mspSortNameAsc: "Name", mspRowTip: "Click any row to inspect variant Spirit costs, areas & skills", mspLoading: "Loading Spectres / Beasts…", thMspCat: "Type", thMspDmg: "Dmg%", thMspLife: "Life%", thMspSp: "Spectre Spirit", thMspTame: "Tame Spirit", thMspRes: "Res (F/C/L/Ch)", thMspArea: "Spawn Areas", mspMetaFmt: (f, tot, spCnt) => `Showing ${f} / ${tot} monsters (${spCnt} Bind Spectre eligible)`, mspDetAtk: "Attack Time", mspDetAreas: "Spawn Areas", mspDetSkills: "Monster Skills", mspDetVariants: "Variant Breakdown", mspDetVarId: "Variant ID", mspDetLink: "poe2db Page",
    mstKwLabel: "Level filter (single e.g. 82, or range e.g. 80-84)", mstKwPh: "e.g. 82 or 80-84 (blank = all 1-100)", mstLoading: "Loading Monster Stats…", thMstDmg: "Damage", thMstEva: "Evasion", thMstAcc: "Accuracy", thMstLife: "Life", thMstArm: "Armour", thMstMinLife: "Minion Life", thMstMinDmg: "Minion Dmg", mstMetaFmt: (f, tot) => `Showing ${f} / ${tot} monster levels`,
    mcKwLabel: "Keywords (Catalyst name / enhanced modifier tag)", mcKwPh: "e.g. Life, Mana, Fire, Attack, Speed, Attribute…", mcLoading: "Loading Catalysts…", thMcTag: "Enhanced Tag", mcMetaFmt: (f, tot) => `Showing ${f} / ${tot} catalysts`,
    mqKwLabel: "Keywords (bonus / quest name / location)", mqKwPh: "e.g. Cold Resistance, Spirit, Maximum Life, Charm, Book…", mqCatLabel: "Category", mqLoading: "Loading Quest Rewards…", thMqCat: "Category / Act", thMqRewards: "Reward / Bonus", thMqLoc: "Location / Notes", mqMetaFmt: (f, tot) => `Showing ${f} / ${tot} quest rewards`,
    mwKwLabel: "Keywords (Waystone mod / resist penalty / recipe)", mwKwPh: "e.g. Resistance Penalty, Rarity, Abyss, Experience…", mwSecLabel: "Section", mwLoading: "Loading Waystones…", thMwSec: "Section", thMwMeta: "Type / Level", mwMetaFmt: (f, tot) => `Showing ${f} / ${tot} waystone entries`,
    mgcKwLabel: "Keywords (constant code / group / value)", mgcKwPh: "e.g. resist, crit, energy_shield, Level 90, Skill Level 20…", mgcCatLabel: "Category", mgcLoading: "Loading Game Constants…", thMgcCat: "Category", thMgcGroup: "Group", thMgcCode: "Constant / Level", thMgcVal: "Value", mgcMetaFmt: (f, tot) => `Showing ${f} / ${tot} constants`,
    welcomeTitle: "PoE2 Compendium & Build Workbench",
    welcomeDesc: "Manage build chats on the left, query the local PoE2 database in the center, and jump directly to linked uniques, skill gems, and passive paths on the right.",
    examples: [
      "Which unique items grant damage scaling from Maximum Life?",
      "Which skills have the highest damage effectiveness at level 40?",
      "How many passive points to reach Eldritch Battery and Mind Over Matter from Witch start?",
      "How can I generate as many Frenzy Charges as possible without consuming them?",
    ],
    atlasTitle: "PoE2 Compendium",
    allOpt: "All", searchBtn: "Search",
    uKwLabel: "Keywords (Name / Base / Mod)", uKwPh: "Search item, base or modifier",
    uTabLabel: "Category", uClsLabel: "Item Class", uTagLabel: "Custom Tag", uCultLabel: "Cultivated Only",
    uMetaFmt: (n, tr) => `Showing ${n} uniques` + (tr ? " (top 60 shown; click card for details)" : " (click card for details)"),
    snavApi: "Models & API", snavLimits: "Search & Agent Limits", snavStats: "Data & Updates",
    queryBtn: "Search", filterBtn: "Filter",
    modsKwLabel: "Keywords (space-separated)", modsKwPh: "e.g. Critical Strike Chance",
    modsCatLabel: "Slot / Category", modsSrcLabel: "Source", modsTypeLabel: "Affix Type", modsMinLabel: "Min Value ≥",
    affixPrefix: "Prefix", affixSuffix: "Suffix", affixCorrupted: "Corrupted", affixAugment: "Augment", affixBonded: "Bonded",
    modsMetaInit: "Enter keywords to filter modifiers.",
    modsMetaFmt: (r, g) => `Matched ${r} rows (${g} grouped)`,
    thSource: "Source", thType: "Type", thModName: "Mod Name", thIlvl: "iLvl", thEffect: "Modifier Effect", thWeight: "Weight", thItems: "Item Classes",
    basesKwLabel: "Keywords (Base Name / Implicit / Skill)", basesKwPh: "e.g. Projectile, Breach Ring, Ward…",
    basesCatLabel: "Item Class", basesSortLabel: "Sort By", basesImpOnly: "With Implicit / Granted Skill Only",
    sortReqDesc: "Req Level ↓", sortReqAsc: "Req Level ↑", sortDps: "Base Phys DPS ↓", sortArmour: "Armour ↓",
    sortEvasion: "Evasion ↓", sortEs: "Energy Shield ↓", sortWard: "Ward ↓", sortCrit: "Crit Chance ↓",
    sortAps: "Attack Speed ↓", sortBlock: "Block Chance ↓", sortSpirit: "Spirit ↓",
    vaalToggle: "Vaal Corrupted Enchants ▾", vaalTitle: "Vaal Orb Corrupted Enchants", vaalSub: "Normal / Magic / Rare / Unique", collapseBtn: "Collapse ▴",
    thBaseName: "Base Name", thSlot: "Slot", thLevel: "Lvl", thBaseProps: "Base Properties", thImplicit: "Implicit / Granted Skill",
    basesMetaFmt: (n, tr) => `Matched ${n} base items` + (tr ? " (showing top 120; narrow filters for more)" : ""),
    physDpsLabel: "Phys DPS",
    craftKwLabel: "Keywords (Name / Omen / Effect)", craftKwPh: "e.g. Exalted, Omen, Desecrate…",
    craftCatLabel: "Category", craftLoading: "Loading crafting items…",
    thCraftItem: "Crafting Item", thCategory: "Category", thRestrict: "Restrictions", thOfficialDesc: "Official Description",
    craftMetaFmt: (f, tot) => `Showing ${f} / ${tot} crafting items`,
    skillsKwLabel: "Skill / Support Keywords (space-separated)", skillsKwPh: "e.g. Spark, Projectile, Chain…",
    skillsCatLabel: "Gem Category", skillsColLabel: "Attribute",
    tagbarTitle: "Tag Filters", tagbarNone: "No tags selected · Multi-select uses AND", resetFilterBtn: "Reset Filters",
    skillsMetaInit: "Click any skill/gem card for full 1–40 level scaling and Supported By.",
    treeSearchPh: "Search passive name / stat (e.g. Avatar of Fire, Crit)", treeResetBtn: "Reset View", treeFocusBtn: "Class Start", treeFsBtn: "Fullscreen", treeClearBtn: "Clear Tree", treeChatBtn: "Add to Chat",
    legendAllocated: "Allocated", legendPath: "Path Preview", legendSearch: "Search Hit", legendAnoint: "Anoint Only", legendAvail: "Available",
    legendHint: "Scroll to zoom · Drag to pan · Click to allocate/refund",
    ascKwLabel: "Search Ascendancy / Base Class / Notable", ascKwPh: "e.g. Stormweaver, Titan, Archmage…",
    backAscBtn: "← Back to Ascendancies", ascDetailHint: "Ordered by BFS depth & prerequisites from Ascendancy start",
    ascMetaFmt: (f, tot) => `Matched ${f} / ${tot} ascendancies (click card for full tree & prerequisites)`,
    anKwLabel: "Search Notable / Passive Effect", anKwPh: "e.g. Critical Damage, Maximum Mana, Movement Speed…",
    anEmoLabel: "Filter by Liquid Emotions (space-separated)", anEmoPh: "e.g. Ire Guilt or Isolation",
    anOnlyLabel: "Anoint-Only (17)", anEmosBtn: "27 Emotions", anLoading: "Loading Liquid Emotion anoint recipes…",
    thNotable: "Notable", thRecipe: "3-Emotion Recipe", thPassiveEffect: "Passive Effect",
    logicHint: "Injected into AI System Prompt on next turn after saving (userdata/custom_logic.md)", saveShortcutBtn: "Save (⌘S)",
    resetDefaultsBtn: "Reset Defaults", saveCloseBtn: "Save & Close",
    providersTitle: "Providers (each provider stores its own API Key independently)",
    mainModelLabel: "Primary Model (select or type custom name)", fetchModelsBtn: "↻ Fetch Models",
    mainModelPh: "e.g. gpt-5.4 / deepseek-v4-pro (custom name supported)",
    fastModelLabel: "Fast Model (optional, speeds up multi-expert search; blank = use primary)",
    fastModelPh: "Leave blank to reuse primary model",
    visionSettingsTitle: "Image recognition settings (optional)", visionModelLabel: "Vision parser model (optional; blank uses the primary model)", visionModelPh: "e.g. gpt-4o-mini / gpt-4.1-mini", visionBaseUrlLabel: "Dedicated Vision Base URL (optional; for text-only primary providers)", visionBaseUrlPh: "Leave blank to reuse primary endpoint (e.g. https://api.openai.com/v1)", visionApiKeyLabel: "Dedicated Vision API Key (optional; blank reuses primary key)", visionApiKeyPh: "Required when using a custom Vision Base URL", visionProtocolLabel: "Vision protocol (reuses primary provider if URL is blank; OAuth uses Responses)", visionReviewOptIn: "Review recognized text before sending", visionImageBtn: "Image", visionImageBtnTitle: "Attach, paste or drop up to 3 images", visionConfirmBtn: "Confirm and continue", visionBackBtn: "Back", visionRestoreBtn: "Restore", visionReidentifyBtn: "Re-identify", visionAffixHead: ["Affix text","Section","Right label","Color"], visionAffixEmpty: "No structured equipment affixes detected. Edit the recognized text below.", visionLocalCandLabel: "Local mod candidates: ", visionParsedSummary: "View recognized image text", visionDefaultQuestion: "Analyze the attached PoE2 screenshots.", visionPreview: "Preview image analysis (not sent to the build specialists)", visionPreviewBtn: "Analyze and preview", visionBusy: "Vision model is analyzing the image…", visionReviewTitle: "Check image text", visionReviewHint: "Edit the recognized gear, gems or stats. Confirming sends text only to the PoE2 agents.", visionUseText: "Confirm text and analyze", visionTextOnly: "Send typed text only", visionCancel: "Cancel and restore images", visionError: "Image analysis failed", visionSaved: "Image parsed once; originals are not resent to each specialist.", visionNoText: "Enter a question to analyze.", visionUnknown: "Image analysis makes one additional call to the selected model; review its output.",
    ctxGroupTitle: "Context & Output Budget (saved locally, takes effect immediately)",
    ctxWindowLabel: "Context Window (tokens)", maxOutLabel: "Max Output Tokens (0 = provider default)",
    reqTimeoutLabel: "Request Timeout (seconds)",
    limitsAgentTitle: "Agent Runtime Settings (saved to userdata/runtime_settings.json)",
    tempLabel: "Temperature (0 = most deterministic)", reqToolFirstLabel: "Require Tool Call on First Step",
    singleMaxStepsLabel: "Single Agent Max Steps (single_max_steps)", expertMaxStepsLabel: "Expert Max Steps (expert_max_steps)",
    limitsStepNote: "Tool-step limit is governed by the steps above; increase for complex multi-step queries.",
    limitsToolsTitle: "Database Tool Result Limits",
    limUniquesLabel: "Uniques Limit (search_uniques)", limModsLabel: "Modifiers Limit (search_mods)",
    limBasesLabel: "Bases Limit (search_bases)", limSkillsLabel: "Skills Limit (search_skills)",
    limRankLabel: "Rank Skills Top N (rank_skills)", limPassivesLabel: "Passives Limit (search_passives)",
    limAnointsLabel: "Anoints Limit (search_anoints)", limKeywordsLabel: "Keywords Limit (search_keywords)",
    limitsMechTitle: "Deterministic Mechanism Search Limits (search_mechanism)",
    limMechUniquesLabel: "Mechanism · Uniques", limMechModsLabel: "Mechanism · Modifiers", limMechSkillsLabel: "Mechanism · Skills",
    statsUpdateTitle: "Version & One-Click Update (GitHub Releases)", curVerLabel: "Current Version: ",
    checkUpdBtn: "Check for Updates", applyUpdBtn: "Update & Restart",
    preserveFilesLabel: "Preserve personal files (.env / runtime settings / unique tags / custom_logic.md)",
    shortcutTitle: "Desktop Launcher Shortcut", shortcutDesc: "Create a desktop shortcut with the P2F icon for macOS / Windows / Linux.",
    createShortcutBtn: "Create Desktop Shortcut", statsDbTitle: "Loaded Local Database",
    statsBottomNote: "All parameters are saved in userdata/runtime_settings.json and take effect on the next turn.",
    docTitle: "P2F · PoE2 Foundry — Compendium & AI Agent",
    treeHudPassives: (s, tot, rem) => `Passives <strong>${s}</strong> / ${tot} · ${rem} left`,
    treeHudAsc: (s, tot) => `Ascendancy <strong>${s}</strong> / ${tot}`,
    treePanelBtn: "Planner", treeStatusHint: "Click to allocate/refund · Cyan dashed = Anoint-only · Scroll to zoom",
    skillsMetaFmt: (m, tot) => `Matched ${m} / ${tot} skills/gems (click card for 1–40 scaling)`,
    anMetaFmt: (m, tot) => `Matched ${m} / ${tot} anoint recipes` + (m > 100 ? " (top 100 shown)" : ""),
    anOnlyBadge: "★ Anoint-Only", nodesUnit: "nodes",
    backUniquesBtn: "← Back to Uniques", uniqueHoverHint: "Hover underlined skills/keywords for details",
    corruptedBadge: "Corrupted", customTagsHint: "Custom Tags (synced to AI search)", poe2dbOrigLink: "poe2db ↗", poe2dbLink: "poe2db ↗",
    backSkillsBtn: "← Back to Skills", skillDetailHint: "Full level 1–40 scaling, Recommended Supports & Supported By",
    tagsLabel: "Tags: ", qualityLabel: "Quality: ", recSupTitle: "Recommended Support Gems", levelTableTitle: (n) => `Level Scaling (${n} levels)`,
    supByTitle: (n) => `Supported By (${n})`, supGemTitle: (n) => `Supported Skills (${n})`, filterGemPh: "Filter gem name…",
    ascLabel: "Ascendancy: ", classLabel: "Class: ", ascNodesLabel: "Nodes: ", ascHoverHint: "Hover nodes to view stats", closeEscBtn: "Close (Esc)",
    plannerTitle: "Build Planner", passivesLabel: "Passives", ascPointsLabel: "Ascendancy", noAscLabel: "No Ascendancy",
    allocCompLabel: "Allocated Breakdown", noAllocYet: "No nodes allocated", activeBonusesLabel: "Active Bonuses",
    bonusesSummaryEmpty: "Allocate passives to see combined stats and modifiers in real time.",
    nodeDetailLabel: "Node Details", nodeDetailEmpty: "Hover a node to inspect stats; click to allocate/refund.",
    exportBuildBtn: "Export", importBuildBtn: "Import", copyLinkBtn: "Copy Link", clearAllocBtn: "Clear",
    customInputOpt: "Custom input…",
    skCatSkill: "Skill Gem", skCatSup: "Support Gem", skCatSpirit: "Spirit / Buff Gem",
    skColStr: "Strength (Red)", skColDex: "Dexterity (Green)", skColInt: "Intelligence (Blue)",
    peAddTitle: "Add Custom Provider", peNameLabel: "Name (shown on provider button)", peNamePh: "e.g. My Proxy / Local Ollama",
    peDefModelLabel: "Default Model (optional)", peKeyLabel: "API Key (optional, bound to this provider)",
    peModelsLabel: "Model List (optional, comma-separated)", peSaveUseBtn: "Save & Use", peTestBtn: "Test / Fetch Models", cancelBtn: "Cancel",
    manualUrlBtn: "Manual URL", addCustomProvBtn: "+ Custom Provider",
    vaadinToggleClose: "Collapse Vaal Enchants ▴", vaalTitlePrefix: "Vaal Corrupted Enchants", vaalEmpty: "No Vaal corrupted enchants for this slot.",
    addTagPh: "+ Add tag & Enter", addTagBtn: "+ Add",
    logicLoadedFmt: (n) => `Loaded (${n} chars)`, upToDateFmt: (v) => `Up to date (latest v${v})`,
    ascStartNode: "Start Node", ascDepthLabel: "Depth", ascDirectStart: "Direct from Ascendancy Start", ascPrereqLabel: "Prereq: ",
    statLinesFmt: (st) =>
      `Modifiers: <strong style="color:var(--gold)">${st.total_records.toLocaleString()}</strong> (${st.category_count} categories)<br/>` +
      `Base Items: <strong style="color:var(--gold)">${(st.base_count || 0).toLocaleString()}</strong> ｜ Vaal Enchants: <strong style="color:var(--gold)">${st.vaal_enchant_count || 0}</strong> ｜ Crafting: <strong style="color:var(--gold)">${st.crafting_count || 0}</strong><br/>` +
      `Uniques: <strong style="color:var(--gold)">${st.unique_count}</strong> ｜ Skills: <strong style="color:var(--gold)">${st.skill_count}</strong> ｜ Passives: <strong style="color:var(--gold)">${(st.passive_count || 0).toLocaleString()}</strong>`,
  },
  tw: {
    previewHold: "按住 Alt 查看", previewHeld: "點擊浮窗固定 · 放開收起", previewPinned: "拖曳標題列 · Esc 關閉", previewClose: "關閉預覽", previewError: "技能載入失敗，請重新懸停",
    singleMode: "經典單 Agent", multiMode: "多專家深度構築",
    concise: "精簡", detailed: "詳細", clear: "清空",
    newConv: "新建對話", defaultConvTitle: "新對話", settingsBtn: "設定中心",
    send: "發送", inputPh: "輸入問題，或貼上、拖入圖片",
    tabs: { uniques: "傳奇", mods: "詞綴", bases: "底材", craft: "工藝", skills: "技能", tree: "天賦樹", asc: "昇華", timeless: "永恆", anoint: "塗油", monsters: "其他", logic: "邏輯" },
    mSubMods: "怪物詞條 (612)", mSubBosses: "終局 Boss 掉落 (24)", mSubSock: "增幅器圖鑑",
    mmKwLabel: "關鍵詞（詞條名 / 效果）", mmKwPh: "如：額外投射物、護甲、光環、速度…", mmTypeLabel: "詞條類型", mmLoading: "載入怪物詞條中…",
    thMmType: "類型", thMmName: "名稱", thMmText: "怪物詞條效果", mmMetaFmt: (f, tot) => `顯示 ${f} / ${tot} 條怪物詞綴`,
    mbKwLabel: "關鍵詞（Boss 名 / 掉落傳奇）", mbKwPh: "如：灰燼仲裁官、阿茲里、抗衡黑暗…", mbCatLabel: "玩法分類", mbLoading: "載入終局 Boss 掉落中…",
    thMbName: "終局 Boss", thMbCat: "玩法", thMbDrops: "專屬掉落（點擊可直達圖鑑）", mbMetaFmt: (f, tot) => `顯示 ${f} / ${tot} 位終局 Boss`,
    msKwLabel: "關鍵詞（符文 / 靈魂核心 / 雕像）", msKwPh: "如：巨熊雕像、靈魂核心、效果區域…", msFilterLabel: "篩選", msAllOpt: "全部增幅器", msBondedOpt: "僅看含命定詞綴", msLoading: "載入增幅器圖鑑中…",
    thMsName: "增幅器名稱", thMsEff: "各部位效果 / 命定詞綴", msMetaFmt: (f, tot) => `顯示 ${f} / ${tot} 種增幅器`, bondedPrefix: "命定", secQualityLabel: "古靈進階奇術額外品質：", dropSourceLabel: "血統輔助掉落出處：",
    mSubAtlas: "異界天賦", mSubSpectres: "靈體 / 野獸", mSubMstats: "怪物面板 (1-100)", mSubCat: "催化劑 (26)", mSubQuests: "劇情永久獎勵", mSubWaystones: "換界石 / 終局地圖", mSubConstants: "遊戲常數",
    maKwLabel: "關鍵詞（異界天賦名 / 詞條）", maKwPh: "如：裂隙、驅靈、迷霧、稀有度…", maTypeLabel: "節點類型", maLoading: "載入異界天賦樹中…", thMaStats: "異界天賦效果", maMetaFmt: (f, tot) => `顯示 ${f} / ${tot} 個異界天賦`,
    mspKwLabel: "關鍵詞（怪物名 / 區域 / 技能 / 精魂）", mspKwPh: "如：瓦爾軍衛、狂熱者、50…", mspOnlySp: "僅看可束縛靈體", mspOnlyTame: "僅看可馴服野獸", mspCatLabel: "類別", mspMaxSpLabel: "靈體精魂 ≤", mspMaxSpPh: "如 50", mspSortLabel: "排序", mspSortSpAsc: "精魂升序", mspSortSpDesc: "精魂降序", mspSortDmgDesc: "傷害%降序", mspSortLifeDesc: "生命%降序", mspSortNameAsc: "名稱", mspRowTip: "點擊任意行展開變體精魂、區域與怪物技能詳情", mspLoading: "載入靈體庫中…", thMspCat: "類別", thMspDmg: "傷害%", thMspLife: "生命%", thMspSp: "靈體精魂", thMspTame: "馴服保留", thMspRes: "抗性(火/冰/電/混)", thMspArea: "出現區域", mspMetaFmt: (f, tot, spCnt) => `顯示 ${f} / ${tot} 種怪物（${spCnt} 種可束縛靈體）`, mspDetAtk: "基礎攻速", mspDetAreas: "出現區域", mspDetSkills: "怪物技能", mspDetVariants: "多變體明細", mspDetVarId: "變體 ID", mspDetLink: "編年史詳情",
    mstKwLabel: "等級篩選（如 82 或 80-84）", mstKwPh: "如：82 或 80-84", mstLoading: "載入怪物面板中…", thMstDmg: "傷害", thMstEva: "閃避", thMstAcc: "命中", thMstLife: "生命", thMstArm: "護甲", thMstMinLife: "召喚物生命", thMstMinDmg: "召喚物傷害", mstMetaFmt: (f, tot) => `顯示 ${f} / ${tot} 級怪物面板`,
    mcKwLabel: "關鍵詞（催化劑 / 標籤）", mcKwPh: "如：生命、魔力、火焰、速度…", mcLoading: "載入催化劑中…", thMcTag: "強化詞綴標籤", mcMetaFmt: (f, tot) => `顯示 ${f} / ${tot} 種催化劑`,
    mqKwLabel: "關鍵詞（獎勵效果 / 任務名 / 地點）", mqKwPh: "如：冰霜抗性、精魂、生命上限、咒符…", mqCatLabel: "分類", mqLoading: "載入劇情任務獎勵中…", thMqCat: "分類 / 章節", thMqRewards: "獎勵效果 / 物品", thMqLoc: "取得位置 / 說明", mqMetaFmt: (f, tot) => `顯示 ${f} / ${tot} 條劇情獎勵`,
    mwKwLabel: "關鍵詞（換界石詞綴 / 抗性懲罰 / 配方）", mwKwPh: "如：抗性懲罰、稀有度、深淵、經驗…", mwSecLabel: "板塊", mwLoading: "載入換界石資料中…", thMwSec: "板塊", thMwMeta: "類型 / 等級", mwMetaFmt: (f, tot) => `顯示 ${f} / ${tot} 條引路石紀錄`,
    mgcKwLabel: "關鍵詞（常數代碼 / 分組 / 數值）", mgcKwPh: "如：resist、crit、energy_shield、Level 90…", mgcCatLabel: "分類", mgcLoading: "載入遊戲常數中…", thMgcCat: "分類", thMgcGroup: "分組", thMgcCode: "常數項 / 等級", thMgcVal: "數值", mgcMetaFmt: (f, tot) => `顯示 ${f} / ${tot} 條遊戲常數`,
    welcomeTitle: "裝備圖鑑與構築推演工作台",
    welcomeDesc: "左側管理多組構築對話，中間向 AI 發起精確查庫與機制推演；回覆中提及的傳奇、技能寶石與天賦路線將自動聯動右側圖鑑與互動式天賦規劃器。",
    examples: [
      "哪些裝備能透過堆疊生命值獲得輸出？",
      "什麼技能40級時候的傷害倍率最高？",
      "從女巫起點同時點出異能魔力和心靈昇華需要多少天賦點？",
      "有什麼辦法盡可能獲得更多狂怒球並且不消耗狂怒球",
    ],
    atlasTitle: "PoE2 圖鑑",
    allOpt: "全部", searchBtn: "搜尋",
    uKwLabel: "關鍵字（裝備名/底材/詞綴）", uKwPh: "搜尋裝備名稱、底材或詞綴",
    uTabLabel: "大類", uClsLabel: "子分類", uTagLabel: "自訂標籤", uCultLabel: "僅 Cultivated",
    uMetaFmt: (n, tr) => `共 ${n} 件傳奇` + (tr ? "（顯示前 60 件，點擊卡片看詳情）" : "（點擊卡片看遊戲內詳情與懸停技能）"),
    snavApi: "模型與 API", snavLimits: "檢索與 Agent 上限", snavStats: "資料與線上更新",
    queryBtn: "查詢", filterBtn: "篩選",
    modsKwLabel: "關鍵字（空格分隔）", modsKwPh: "如：暴擊率 提高",
    modsCatLabel: "部位", modsSrcLabel: "來源", modsTypeLabel: "前後綴", modsMinLabel: "數值 ≥",
    affixPrefix: "前綴", affixSuffix: "後綴", affixCorrupted: "已汙染", affixAugment: "增幅器", affixBonded: "命定詞綴",
    modsMetaInit: "輸入關鍵字篩選詞綴。",
    modsMetaFmt: (r, g) => `命中 ${r} 條，聚合後 ${g} 條`,
    thSource: "來源", thType: "類型", thModName: "詞綴名", thIlvl: "物等", thEffect: "詞條效果", thWeight: "權重", thItems: "可出裝備",
    basesKwLabel: "關鍵字（底材名 / 基底詞綴 / 自帶技能）", basesKwPh: "如：投射物、裂隙戒指、符文結界…",
    basesCatLabel: "具體部位", basesSortLabel: "排序方式", basesImpOnly: "僅看帶固有詞綴 / 自帶技能",
    sortReqDesc: "需求等級 ↓", sortReqAsc: "需求等級 ↑", sortDps: "基礎物理 DPS ↓", sortArmour: "護甲 ↓",
    sortEvasion: "閃避值 ↓", sortEs: "能量護盾 ↓", sortWard: "符文結界 ↓", sortCrit: "暴擊率 ↓",
    sortAps: "攻速 ↓", sortBlock: "格擋機率 ↓", sortSpirit: "精魂 ↓",
    vaalToggle: "瓦爾腐化附魔池 ▾", vaalTitle: "瓦爾寶珠腐化附魔", vaalSub: "普通/魔法/稀有/傳奇共用", collapseBtn: "收起 ▴",
    thBaseName: "底材名", thSlot: "部位", thLevel: "等級", thBaseProps: "基礎面板屬性", thImplicit: "固有詞綴 / 自帶技能",
    basesMetaFmt: (n, tr) => `共命中 ${n} 件底材` + (tr ? "（顯示前 120 件，可進一步篩選）" : ""),
    physDpsLabel: "物理 DPS",
    craftKwLabel: "關鍵字（工藝名 / 預兆 / 效果）", craftKwPh: "如：崇高、預兆、褻瀆…",
    craftCatLabel: "工藝分類", craftLoading: "載入常規工藝物品中…",
    thCraftItem: "工藝物品", thCategory: "分類", thRestrict: "適用限制", thOfficialDesc: "官方效果與說明",
    craftMetaFmt: (f, tot) => `共 ${f} / ${tot} 件常規工藝物品`,
    skillsKwLabel: "技能/輔助寶石關鍵字（空格分隔）", skillsKwPh: "如：電球、暴擊、投射物 連鎖…",
    skillsCatLabel: "寶石大類", skillsColLabel: "顏色屬性",
    tagbarTitle: "關鍵字標籤", tagbarNone: "未選擇標籤 · 可多選，同時命中才算數", resetFilterBtn: "重置篩選",
    skillsMetaInit: "點擊任意技能/寶石卡片進入詳情頁（含 1—40 級數值表與 Supported By）。",
    treeSearchPh: "搜天賦名 / 詞條（如 火之化身、異能魔力、暴擊）", treeResetBtn: "重置視角", treeFocusBtn: "回到起點", treeFsBtn: "全螢幕", treeClearBtn: "清空天賦", treeChatBtn: "匯入對話",
    legendAllocated: "已加點", legendPath: "路徑預覽", legendSearch: "搜尋命中", legendAnoint: "塗油專屬", legendAvail: "可加點",
    legendHint: "滾輪縮放 · 拖曳平移 · 點擊加點/退點",
    ascKwLabel: "搜尋昇華職業 / 基礎職業 / 昇華天賦詞條", ascKwPh: "如：風暴編織者、泰坦、大法師…",
    backAscBtn: "← 返回昇華列表", ascDetailHint: "按昇華起點 BFS 深度與前置依賴排列",
    ascMetaFmt: (f, tot) => `共匹配 ${f} / ${tot} 個昇華職業（點擊卡片查看完整天賦與前置鏈）`,
    anKwLabel: "搜尋核心天賦名 / 詞條效果", anKwPh: "如：暴擊傷害、魔力上限、移動速度…",
    anEmoLabel: "按液態情感材料篩選（空格分隔）", anEmoPh: "如：憤怒 內疚 或 孤立",
    anOnlyLabel: "僅塗油專屬(17)", anEmosBtn: "27種情感", anLoading: "正在載入液態情感塗油配方…",
    thNotable: "核心天賦", thRecipe: "3 瓶液態情感配方", thPassiveEffect: "天賦效果",
    logicHint: "注入 AI System Prompt，儲存後下一輪對話生效（userdata/custom_logic.md）", saveShortcutBtn: "儲存 (⌘S)",
    resetDefaultsBtn: "恢復預設參數", saveCloseBtn: "儲存參數並關閉",
    providersTitle: "服務商（每個服務商各自獨立儲存 API Key，切換不會串用）",
    mainModelLabel: "主模型 Model（下拉選擇或下方自訂）", fetchModelsBtn: "↻ 拉取介面可用模型",
    mainModelPh: "deepseek-v4-pro（也可手動輸入任意模型名）",
    fastModelLabel: "快速模型 Fast Model（選填，多專家查庫提速用，留空則全部用主模型）",
    fastModelPh: "留空複用主模型",
    visionSettingsTitle: "圖片辨識設定（選填）", visionModelLabel: "圖片解析模型（選填；留空沿用主模型）", visionModelPh: "例如 gpt-4o-mini / gpt-4.1-mini", visionBaseUrlLabel: "獨立視覺 Base URL（選填；主模型不支援看圖時可單獨指定）", visionBaseUrlPh: "留空沿用主服務商網址（如 https://api.openai.com/v1）", visionApiKeyLabel: "獨立視覺 API Key（選填；留空沿用主 API Key）", visionApiKeyPh: "填寫獨立 Base URL 時請填對應 Key", visionProtocolLabel: "視覺協定（留空獨立網址時沿用主服務商；OAuth 固定走 Responses）", visionReviewOptIn: "傳送前檢查圖片辨識結果", visionImageBtn: "圖片", visionImageBtnTitle: "選擇、貼上或拖入圖片，最多 3 張", visionConfirmBtn: "確認並繼續", visionBackBtn: "返回修改", visionRestoreBtn: "恢復", visionReidentifyBtn: "重新辨識", visionAffixHead: ["詞綴原文","分區","右側原標籤","顏色"], visionAffixEmpty: "沒有逐條裝備詞綴紀錄。下方可編輯完整辨識文字。", visionLocalCandLabel: "本地詞綴候選：", visionParsedSummary: "檢視圖片辨識結果", visionDefaultQuestion: "請結合 PoE2 分析所附圖片。", visionPreview: "預覽圖片辨識結果（不會傳給構築專家）", visionPreviewBtn: "辨識並預覽", visionBusy: "視覺模型正在辨識圖片…", visionReviewTitle: "檢查辨識結果", visionReviewHint: "可對照原圖逐張校對辨識文字或詞綴；確認後只傳送文字給 PoE2 Agent。", visionUseText: "確認文字並分析", visionTextOnly: "僅傳送文字（略過圖片辨識）", visionCancel: "取消並恢復圖片", visionError: "圖片辨識失敗", visionSaved: "圖片已辨識，原圖不會重複傳給各位專家。", visionNoText: "請先輸入問題。", visionUnknown: "圖片辨識會額外呼叫一次所選模型；請檢查結果。",
    ctxGroupTitle: "模型上下文與輸出（本地預算，改完點底部「儲存參數並關閉」立即生效）",
    ctxWindowLabel: "上下文視窗 context_window（tokens）", maxOutLabel: "單次最大輸出 max_output_tokens（0 = 交給服務商）",
    reqTimeoutLabel: "請求逾時 request_timeout_sec（秒）",
    limitsAgentTitle: "Agent 運行參數（儲存至本地 userdata/runtime_settings.json）",
    tempLabel: "取樣溫度 Temperature（0 最穩定）", reqToolFirstLabel: "首步強制查庫（防幻覺）",
    singleMaxStepsLabel: "單 Agent 最大輪次 (single_max_steps)", expertMaxStepsLabel: "多專家單人最大輪次 (expert_max_steps)",
    limitsStepNote: "「工具呼叫輪次超過上限」由上述兩項控制；調大可支援更複雜查詢。",
    limitsToolsTitle: "各資料庫工具回傳筆數上限",
    limUniquesLabel: "傳奇檢索上限 (search_uniques)", limModsLabel: "詞綴檢索上限 (search_mods)",
    limBasesLabel: "底材檢索上限 (search_bases)", limSkillsLabel: "技能檢索上限 (search_skills)",
    limRankLabel: "技能等級排行前 N 名 (rank_skills)", limPassivesLabel: "天賦樹搜尋上限 (search_passives)",
    limAnointsLabel: "塗油配方上限 (search_anoints)", limKeywordsLabel: "機制詞典上限 (search_keywords)",
    limitsMechTitle: "確定性機制檢索上限 (search_mechanism)",
    limMechUniquesLabel: "機制檢索 · 傳奇上限", limMechModsLabel: "機制檢索 · 詞綴上限", limMechSkillsLabel: "機制檢索 · 技能上限",
    statsUpdateTitle: "版本與一鍵線上更新（GitHub Releases）", curVerLabel: "目前版本：",
    checkUpdBtn: "檢查更新", applyUpdBtn: "一鍵更新並重啟",
    preserveFilesLabel: "更新時保護我的個人檔案（.env / 運行參數 / 傳奇標籤 / custom_logic.md）",
    shortcutTitle: "桌面快捷啟動", shortcutDesc: "自動識別 macOS / Windows / Linux，在桌面產生帶 P2F 圖示的啟動捷徑。",
    createShortcutBtn: "在桌面建立啟動圖示", statsDbTitle: "已載入本地資料庫",
    statsBottomNote: "所有參數儲存在 userdata/runtime_settings.json，修改後立即生效。",
    docTitle: "P2F · PoE2 Foundry — 裝備圖鑑 & AI Agent",
    treeHudPassives: (s, tot, rem) => `天賦 <strong>${s}</strong> / ${tot} · 剩 ${rem}`,
    treeHudAsc: (s, tot) => `昇華 <strong>${s}</strong> / ${tot}`,
    treePanelBtn: "規劃面板", treeStatusHint: "點擊節點加點，再點一次退點 · 青色虛線為塗油專屬 · 滾輪縮放",
    skillsMetaFmt: (m, tot) => `共命中 ${m} / ${tot} 個寶石/技能 ｜ 全部顯示（點擊卡片查看詳情）`,
    anMetaFmt: (m, tot) => `共命中 ${m} / ${tot} 條塗油配方` + (m > 100 ? "（顯示前 100 條）" : ""),
    anOnlyBadge: "★ 僅塗油專屬", nodesUnit: "節點",
    backUniquesBtn: "← 返回傳奇列表", uniqueHoverHint: "滑鼠懸停在帶底線的技能/機制詞上可查看詳情",
    corruptedBadge: "已汙染", customTagsHint: "手動自訂標籤（同步給 AI 檢索）", poe2dbOrigLink: "編年史原頁 ↗", poe2dbLink: "編年史 ↗",
    backSkillsBtn: "← 返回技能列表", skillDetailHint: "包含完整等級數值表、推薦輔助與 Supported By",
    tagsLabel: "標籤：", qualityLabel: "品質額外效果：", recSupTitle: "推薦輔助寶石", levelTableTitle: (n) => `等級數值表（共 ${n} 級）`,
    supByTitle: (n) => `可連輔助寶石（${n}）`, supGemTitle: (n) => `可輔助技能（${n}）`, filterGemPh: "篩選寶石名稱…",
    ascLabel: "昇華：", classLabel: "角色：", ascNodesLabel: "昇華節點：", ascHoverHint: "滑鼠移到節點查看天賦效果", closeEscBtn: "關閉 (Esc)",
    plannerTitle: "構築規劃", passivesLabel: "天賦點", ascPointsLabel: "昇華點", noAscLabel: "未選擇昇華",
    allocCompLabel: "已加點構成", noAllocYet: "還沒加點", activeBonusesLabel: "已啟用加成",
    bonusesSummaryEmpty: "點天賦後，這裡會即時彙總所有已加點提供的屬性與詞條。",
    nodeDetailLabel: "節點詳情", nodeDetailEmpty: "把滑鼠移到節點看詞條；點擊節點加點，再點一次退點。",
    exportBuildBtn: "匯出構築", importBuildBtn: "匯入構築", copyLinkBtn: "複製連結", clearAllocBtn: "清空加點",
    customInputOpt: "自訂輸入…",
    skCatSkill: "技能寶石", skCatSup: "輔助寶石", skCatSpirit: "精魂/增益寶石",
    skColStr: "力量(紅)", skColDex: "敏捷(綠)", skColInt: "智慧(藍)",
    peAddTitle: "新增自訂服務商", peNameLabel: "名稱（顯示在服務商按鈕上）", peNamePh: "例如 我的中轉站 / Ollama 本地",
    peDefModelLabel: "預設模型（選填）", peKeyLabel: "API Key（選填，僅綁定此服務商）",
    peModelsLabel: "模型列表（選填，逗號分隔）", peSaveUseBtn: "儲存並使用", peTestBtn: "測試連線 / 拉模型", cancelBtn: "取消",
    manualUrlBtn: "手動 URL", addCustomProvBtn: "＋ 自訂服務商",
    vaadinToggleClose: "收起瓦爾腐化池 ▴", vaalTitlePrefix: "瓦爾寶珠腐化附魔", vaalEmpty: "該部位暫無瓦爾腐化附魔紀錄。",
    addTagPh: "+ 輸入標籤Enter", addTagBtn: "+ 新增",
    logicLoadedFmt: (n) => `已載入（${n} 字）`, upToDateFmt: (v) => `已是最新（線上 v${v}）`,
    ascStartNode: "起點節點", ascDepthLabel: "深度", ascDirectStart: "直連昇華起點", ascPrereqLabel: "前置：",
    statLinesFmt: (st) =>
      `裝備詞綴：<strong style="color:var(--gold)">${st.total_records.toLocaleString()}</strong> 條（${st.category_count} 分類）<br/>` +
      `裝備底材：<strong style="color:var(--gold)">${(st.base_count || 0).toLocaleString()}</strong> 件 ｜ 瓦爾腐化附魔：<strong style="color:var(--gold)">${st.vaal_enchant_count || 0}</strong> 條 ｜ 常規工藝：<strong style="color:var(--gold)">${st.crafting_count || 0}</strong> 件<br/>` +
      `傳奇裝備：<strong style="color:var(--gold)">${st.unique_count}</strong> 件 ｜ 獨立技能庫：<strong style="color:var(--gold)">${st.skill_count}</strong> 條 ｜ 天賦樹節點：<strong style="color:var(--gold)">${(st.passive_count || 0).toLocaleString()}</strong> 個`,
  },
  kr: {
    previewHold: "Alt 길게 눌러 보기", previewHeld: "클릭하여 고정 · 키를 놓으면 닫기", previewPinned: "제목 표시줄 드래그 · Esc 닫기", previewClose: "미리보기 닫기", previewError: "스킬을 불러오지 못했습니다. 다시 시도하세요.",
    singleMode: "단일 에이전트", multiMode: "다중 전문가",
    concise: "간결", detailed: "상세", clear: "비우기",
    newConv: "새 대화", defaultConvTitle: "새 대화", settingsBtn: "설정",
    send: "전송", inputPh: "PoE2 질문을 입력하세요… (Enter 전송, Shift+Enter 줄바꿈)",
    tabs: { uniques: "고유", mods: "모드", bases: "베이스", craft: "제작", skills: "스킬", tree: "패시브 트리", asc: "전직", timeless: "영원", anoint: "성유", monsters: "기타", logic: "로직" },
    mSubMods: "몬스터 모드 (612)", mSubBosses: "최종 보스 드롭 (24)", mSubSock: "소켓 아이템 도감",
    mmKwLabel: "키워드 (이름 / 효과)", mmKwPh: "예: 투사체, 방어도, 오라, 속도…", mmTypeLabel: "유형", mmLoading: "몬스터 모드 로딩 중…",
    thMmType: "유형", thMmName: "이름", thMmText: "몬스터 모드 효과", mmMetaFmt: (f, tot) => `${f} / ${tot}개 몬스터 모드 표시`,
    mbKwLabel: "키워드 (보스 / 드롭 고유)", mbKwPh: "예: 중재자, 아지리, 세슈트…", mbCatLabel: "콘텐츠", mbLoading: "보스 드롭 로딩 중…",
    thMbName: "최종 보스", thMbCat: "콘텐츠", thMbDrops: "전용 드롭", mbMetaFmt: (f, tot) => `${f} / ${tot}명 보스 표시`,
    msKwLabel: "키워드 (룬 / 영혼 핵 / 우상)", msKwPh: "예: 우상, 영혼 핵, 효과 범위…", msFilterLabel: "필터", msAllOpt: "전체 소켓 아이템", msBondedOpt: "결속(Bonded) 효과만", msLoading: "소켓 도감 로딩 중…",
    thMsName: "이름", thMsEff: "부위별 효과 / 결속 모드", msMetaFmt: (f, tot) => `${f} / ${tot}개 소켓 아이템 표시`, bondedPrefix: "결속", secQualityLabel: "젬링 고급 마법 추가 퀄리티: ", dropSourceLabel: "혈통 보조 드롭 출처: ",
    mSubAtlas: "아틀라스 트리", mSubSpectres: "망령 / 야수", mSubMstats: "몬스터 스탯 (1-100)", mSubCat: "기폭제 (26)", mSubQuests: "퀘스트 영구 보상", mSubWaystones: "길잡이석", mSubConstants: "게임 상수",
    maKwLabel: "키워드 (아틀라스 패시브)", maKwPh: "예: 균열, 의식, 환영, 희귀도…", maTypeLabel: "노드 유형", maLoading: "아틀라스 트리 로딩 중…", thMaStats: "아틀라스 효과", maMetaFmt: (f, tot) => `${f} / ${tot}개 표시`,
    mspKwLabel: "키워드 (몬스터 / 지역 / 스킬 / 정신력)", mspKwPh: "예: Vaal Guard, 50, Grenade…", mspOnlySp: "망령만 보기", mspOnlyTame: "야수 길들이기만", mspCatLabel: "유형", mspMaxSpLabel: "정신력 ≤", mspMaxSpPh: "예: 50", mspSortLabel: "정렬", mspSortSpAsc: "정신력 오름차순", mspSortSpDesc: "정신력 내림차순", mspSortDmgDesc: "피해% 내림차순", mspSortLifeDesc: "생명력% 내림차순", mspSortNameAsc: "이름순", mspRowTip: "행을 클릭하면 변형별 정신력·지역·스킬 상세를 볼 수 있습니다", mspLoading: "망령/야수 로딩 중…", thMspCat: "유형", thMspDmg: "피해%", thMspLife: "생명력%", thMspSp: "망령 정신력", thMspTame: "길들이기", thMspRes: "저항(화/냉/번/카)", thMspArea: "출현 지역", mspMetaFmt: (f, tot, spCnt) => `${f} / ${tot}종 표시 (망령 ${spCnt}종)`, mspDetAtk: "공격 시간", mspDetAreas: "출현 지역", mspDetSkills: "몬스터 스킬", mspDetVariants: "변형 상세", mspDetVarId: "변형 ID", mspDetLink: "poe2db 보기",
    mstKwLabel: "레벨 필터 (예: 82 또는 80-84)", mstKwPh: "예: 82 또는 80-84", mstLoading: "몬스터 스탯 로딩 중…", thMstDmg: "피해", thMstEva: "회피", thMstAcc: "정확도", thMstLife: "생명력", thMstArm: "방어도", thMstMinLife: "소환수 생명력", thMstMinDmg: "소환수 피해", mstMetaFmt: (f, tot) => `${f} / ${tot}레벨 표시`,
    mcKwLabel: "키워드 (기폭제 / 태그)", mcKwPh: "예: 생명력, 마나, 화염, 속도…", mcLoading: "기폭제 로딩 중…", thMcTag: "강화 태그", mcMetaFmt: (f, tot) => `${f} / ${tot}종 표시`,
    mqKwLabel: "키워드 (보상 / 퀘스트명 / 위치)", mqKwPh: "예: 저항, 정신력, 생명력, 부적…", mqCatLabel: "분류", mqLoading: "퀘스트 보상 로딩 중…", thMqCat: "분류 / 액트", thMqRewards: "보상 효과", thMqLoc: "위치 / 설명", mqMetaFmt: (f, tot) => `${f} / ${tot}개 표시`,
    mwKwLabel: "키워드 (길잡이석 모드 / 저항 패널티)", mwKwPh: "예: 저항, 희귀도, 경험치…", mwSecLabel: "구분", mwLoading: "길잡이석 로딩 중…", thMwSec: "구분", thMwMeta: "유형 / 레벨", mwMetaFmt: (f, tot) => `${f} / ${tot}개 표시`,
    mgcKwLabel: "키워드 (상수 코드 / 그룹 / 값)", mgcKwPh: "예: resist, crit, Level 90…", mgcCatLabel: "분류", mgcLoading: "게임 상수 로딩 중…", thMgcCat: "분류", thMgcGroup: "그룹", thMgcCode: "상수 / 레벨", thMgcVal: "값", mgcMetaFmt: (f, tot) => `${f} / ${tot}개 표시`,
    welcomeTitle: "PoE2 도감 및 빌드 워크벤치",
    welcomeDesc: "왼쪽에서 빌드 대화를 관리하고, 가운데에서 로컬 PoE2 DB를 조회하며, 답변에 언급된 고유 아이템·스킬 젬·패시브 경로를 오른쪽 도감과 바로 연동합니다.",
    examples: [
      "최대 생명력 비례 피해 증가 효과를 주는 고유 아이템은 무엇인가요?",
      "40레벨 기준 피해 효율이 가장 높은 스킬은 무엇인가요?",
      "위치 시작점에서 엘드리치 배터리와 물질 초월을 동시에 찍으려면 포인트가 몇 개 필요한가요?",
      "격분 충전을 소모하지 않고 최대한 많이 획득하는 방법이 있나요?",
    ],
    atlasTitle: "PoE2 도감",
    allOpt: "전체", searchBtn: "검색",
    uKwLabel: "키워드 (이름 / 베이스 / 모드)", uKwPh: "예: 겨울의 추위 또는 냉기 피해",
    uTabLabel: "분류", uClsLabel: "아이템 유형", uTagLabel: "사용자 태그", uCultLabel: "Cultivated만",
    uMetaFmt: (n, tr) => `총 ${n}개 고유 아이템` + (tr ? " (상위 60개 표시, 카드 클릭 시 상세 보기)" : " (카드 클릭 시 상세 보기)"),
    snavApi: "모델 및 API", snavLimits: "검색 및 에이전트 제한", snavStats: "데이터 및 업데이트",
    queryBtn: "조회", filterBtn: "필터",
    modsKwLabel: "키워드 (공백으로 구분)", modsKwPh: "예: 치명타 확률",
    modsCatLabel: "부위", modsSrcLabel: "출처", modsTypeLabel: "접두/접미", modsMinLabel: "수치 ≥",
    affixPrefix: "접두어", affixSuffix: "접미어", affixCorrupted: "타락", affixAugment: "증강", affixBonded: "결속",
    modsMetaInit: "모드를 필터링할 키워드를 입력하세요.",
    modsMetaFmt: (r, g) => `${r}개 행 일치 (${g}개 그룹)`,
    thSource: "출처", thType: "유형", thModName: "모드명", thIlvl: "레벨", thEffect: "효과", thWeight: "가중치", thItems: "적용 부위",
    basesKwLabel: "키워드 (베이스명 / 고정 옵션 / 스킬)", basesKwPh: "예: 투사체, 균열 반지, 수호…",
    basesCatLabel: "세부 부위", basesSortLabel: "정렬 기준", basesImpOnly: "고정 옵션 / 부여 스킬만 보기",
    sortReqDesc: "요구 레벨 ↓", sortReqAsc: "요구 레벨 ↑", sortDps: "기본 물리 DPS ↓", sortArmour: "방어도 ↓",
    sortEvasion: "회피 ↓", sortEs: "에너지 보호막 ↓", sortWard: "수호 ↓", sortCrit: "치명타 확률 ↓",
    sortAps: "공격 속도 ↓", sortBlock: "막기 확률 ↓", sortSpirit: "정신력 ↓",
    vaalToggle: "바알 타락 인챈트 ▾", vaalTitle: "바알 오브 타락 인챈트", vaalSub: "일반/마법/희귀/고유 공용", collapseBtn: "접기 ▴",
    thBaseName: "베이스명", thSlot: "부위", thLevel: "레벨", thBaseProps: "기본 능력치", thImplicit: "고정 옵션 / 부여 스킬",
    basesMetaFmt: (n, tr) => `총 ${n}개 베이스 일치` + (tr ? " (상위 120개 표시)" : ""),
    physDpsLabel: "물리 DPS",
    craftKwLabel: "키워드 (제작 아이템 / 징조 / 효과)", craftKwPh: "예: 엑잘티드, 징조, 신성모독…",
    craftCatLabel: "분류", craftLoading: "제작 아이템 불러오는 중…",
    thCraftItem: "제작 아이템", thCategory: "분류", thRestrict: "제한 사항", thOfficialDesc: "공식 효과 및 설명",
    craftMetaFmt: (f, tot) => `총 ${f} / ${tot}개 제작 아이템`,
    skillsKwLabel: "스킬/보조 젬 키워드 (공백 구분)", skillsKwPh: "예: 스파크, 투사체, 연쇄…",
    skillsCatLabel: "젬 분류", skillsColLabel: "속성",
    tagbarTitle: "태그 필터", tagbarNone: "선택된 태그 없음 · 다중 선택 AND", resetFilterBtn: "필터 초기화",
    skillsMetaInit: "스킬/젬 카드를 클릭하면 1–40레벨 수치표와 보조 젬 정보를 볼 수 있습니다.",
    treeSearchPh: "패시브 이름 / 옵션 검색 (예: 불의 화신, 치명타)", treeResetBtn: "시점 초기화", treeFocusBtn: "시작점 이동", treeFsBtn: "전체 화면", treeClearBtn: "트리 초기화", treeChatBtn: "채팅 첨부",
    legendAllocated: "적용됨", legendPath: "경로 미리보기", legendSearch: "검색 일치", legendAnoint: "성유 전용", legendAvail: "선택 가능",
    legendHint: "스크롤 확대/축소 · 드래그 이동 · 클릭 적용/해제",
    ascKwLabel: "전직 / 기본 직업 / 전직 패시브 검색", ascKwPh: "예: 스톰위버, 타이탄, 대마법사…",
    backAscBtn: "← 전직 목록으로", ascDetailHint: "전직 시작점 기준 BFS 깊이 및 선행 노드 순 정렬",
    ascMetaFmt: (f, tot) => `${f} / ${tot}개 전직 클래스 일치 (카드 클릭 시 상세 보기)`,
    anKwLabel: "주요 패시브 / 효과 검색", anKwPh: "예: 치명타 피해, 최대 마나, 이동 속도…",
    anEmoLabel: "액체 감정 재료 필터 (공백 구분)", anEmoPh: "예: 분노 죄책감 또는 고립",
    anOnlyLabel: "성유 전용만 (17)", anEmosBtn: "감정 27종", anLoading: "성유 레시피 불러오는 중…",
    thNotable: "주요 패시브", thRecipe: "액체 감정 3개 조합", thPassiveEffect: "패시브 효과",
    logicHint: "저장 시 다음 대화부터 AI System Prompt에 반영됩니다 (userdata/custom_logic.md)", saveShortcutBtn: "저장 (⌘S)",
    resetDefaultsBtn: "기본값 복원", saveCloseBtn: "저장 후 닫기",
    providersTitle: "공급자 (각 공급자별로 API Key가 독립 저장됩니다)",
    mainModelLabel: "기본 모델 Model (선택 또는 직접 입력)", fetchModelsBtn: "↻ 모델 목록 불러오기",
    mainModelPh: "예: gpt-5.4 / deepseek-v4-pro (직접 입력 가능)",
    fastModelLabel: "빠른 모델 Fast Model (선택, 다중 전문가 가속용)",
    fastModelPh: "비워두면 기본 모델 사용",
    visionSettingsTitle: "이미지 인식 설정 (선택)", visionModelLabel: "이미지 분석 모델 (선택, 비우면 기본 모델 사용)", visionModelPh: "예: gpt-4o-mini / gpt-4.1-mini", visionBaseUrlLabel: "전용 비전 Base URL (선택, 기본 모델이 이미지를 지원하지 않을 때)", visionBaseUrlPh: "비워두면 기본 공급자 주소 사용 (예: https://api.openai.com/v1)", visionApiKeyLabel: "전용 비전 API Key (선택, 비우면 기본 API Key 사용)", visionApiKeyPh: "전용 Base URL을 입력한 경우 해당 Key 입력", visionProtocolLabel: "비전 프로토콜 (URL이 비어 있으면 기본 공급자 사용, OAuth는 Responses 고정)", visionReviewOptIn: "전송 전 이미지 인식 결과 확인", visionImageBtn: "이미지", visionImageBtnTitle: "이미지 첨부, 붙여넣기 또는 드래그 (최대 3장)", visionConfirmBtn: "확인 후 계속", visionBackBtn: "돌아가기", visionRestoreBtn: "복원", visionReidentifyBtn: "다시 인식", visionAffixHead: ["옵션 원문","구분","오른쪽 라벨","색상"], visionAffixEmpty: "감지된 장비 옵션이 없습니다. 아래에서 인식된 텍스트를 편집하세요.", visionLocalCandLabel: "로컬 옵션 후보: ", visionParsedSummary: "이미지 인식 결과 보기", visionDefaultQuestion: "첨부된 PoE2 스크린샷을 분석해 주세요.", visionPreview: "이미지 분석 미리보기 (전문가에게는 전송되지 않음)", visionPreviewBtn: "분석 및 미리보기", visionBusy: "비전 모델이 이미지를 분석하는 중…", visionReviewTitle: "인식 결과 확인", visionReviewHint: "인식된 아이템/젬/스탯 텍스트를 수정할 수 있습니다. 확인 후 텍스트만 PoE2 전문가에게 전달합니다.", visionUseText: "확인 후 분석", visionTextOnly: "텍스트만 전송", visionCancel: "취소 및 이미지 복원", visionError: "이미지 분석 실패", visionSaved: "이미지는 한 번만 분석하며 전문가마다 원본을 다시 보내지 않습니다.", visionNoText: "분석할 질문을 먼저 입력하세요.", visionUnknown: "선택한 모델을 한 번 더 호출합니다. 결과를 확인하세요.",
    ctxGroupTitle: "컨텍스트 및 출력 예산 (로컬 설정, 저장 시 즉시 적용)",
    ctxWindowLabel: "컨텍스트 윈도우 (tokens)", maxOutLabel: "최대 출력 토큰 (0 = 공급자 기본값)",
    reqTimeoutLabel: "요청 시간 제한 (초)",
    limitsAgentTitle: "에이전트 실행 설정 (userdata/runtime_settings.json에 저장)",
    tempLabel: "Temperature (0 = 가장 일관됨)", reqToolFirstLabel: "첫 단계 도구 호출 강제",
    singleMaxStepsLabel: "단일 에이전트 최대 단계 (single_max_steps)", expertMaxStepsLabel: "전문가 최대 단계 (expert_max_steps)",
    limitsStepNote: "도구 호출 횟수 제한은 위 두 설정을 따릅니다.",
    limitsToolsTitle: "데이터베이스 도구 반환 개수 제한",
    limUniquesLabel: "고유 아이템 상한 (search_uniques)", limModsLabel: "모드 상한 (search_mods)",
    limBasesLabel: "베이스 상한 (search_bases)", limSkillsLabel: "스킬 상한 (search_skills)",
    limRankLabel: "스킬 순위 상위 N (rank_skills)", limPassivesLabel: "패시브 검색 상한 (search_passives)",
    limAnointsLabel: "성유 레시피 상한 (search_anoints)", limKeywordsLabel: "키워드 상한 (search_keywords)",
    limitsMechTitle: "메커니즘 검색 상한 (search_mechanism)",
    limMechUniquesLabel: "메커니즘 · 고유 아이템", limMechModsLabel: "메커니즘 · 모드", limMechSkillsLabel: "메커니즘 · 스킬",
    statsUpdateTitle: "버전 및 원클릭 업데이트 (GitHub Releases)", curVerLabel: "현재 버전: ",
    checkUpdBtn: "업데이트 확인", applyUpdBtn: "업데이트 및 재시작",
    preserveFilesLabel: "업데이트 시 개인 파일 보호 (.env / 설정 / 태그 / custom_logic.md)",
    shortcutTitle: "바탕화면 바로가기", shortcutDesc: "macOS / Windows / Linux 바탕화면에 P2F 아이콘 바로가기를 생성합니다.",
    createShortcutBtn: "바탕화면 바로가기 생성", statsDbTitle: "로드된 로컬 데이터베이스",
    statsBottomNote: "모든 설정은 userdata/runtime_settings.json에 저장되며 다음 대화부터 즉시 적용됩니다.",
    docTitle: "P2F · PoE2 Foundry — 도감 & AI 에이전트",
    treeHudPassives: (s, tot, rem) => `패시브 <strong>${s}</strong> / ${tot} · 남은 포인트 ${rem}`,
    treeHudAsc: (s, tot) => `전직 <strong>${s}</strong> / ${tot}`,
    treePanelBtn: "플래너", treeStatusHint: "클릭하여 적용/해제 · 청록 점선 = 성유 전용 · 스크롤 확대/축소",
    skillsMetaFmt: (m, tot) => `${m} / ${tot}개 스킬/젬 일치 (카드 클릭 시 상세 보기)`,
    anMetaFmt: (m, tot) => `${m} / ${tot}개 성유 레시피 일치` + (m > 100 ? " (상위 100개 표시)" : ""),
    anOnlyBadge: "★ 성유 전용", nodesUnit: "노드",
    backUniquesBtn: "← 고유 목록으로", uniqueHoverHint: "밑줄 친 스킬/키워드에 마우스를 올리면 상세 정보를 볼 수 있습니다",
    corruptedBadge: "타락함", customTagsHint: "사용자 태그 (AI 검색에 동기화)", poe2dbOrigLink: "poe2db ↗", poe2dbLink: "poe2db ↗",
    backSkillsBtn: "← 스킬 목록으로", skillDetailHint: "1–40레벨 수치표, 추천 보조 젬 및 Supported By 포함",
    tagsLabel: "태그: ", qualityLabel: "퀄리티: ", recSupTitle: "추천 보조 젬", levelTableTitle: (n) => `레벨 수치표 (${n}레벨)`,
    supByTitle: (n) => `연결 가능 보조 젬 (${n})`, supGemTitle: (n) => `보조 가능 스킬 (${n})`, filterGemPh: "젬 이름 필터…",
    ascLabel: "전직: ", classLabel: "클래스: ", ascNodesLabel: "노드: ", ascHoverHint: "노드에 마우스를 올려 효과 보기", closeEscBtn: "닫기 (Esc)",
    plannerTitle: "빌드 플래너", passivesLabel: "패시브 포인트", ascPointsLabel: "전직 포인트", noAscLabel: "전직 미선택",
    allocCompLabel: "적용 노드 구성", noAllocYet: "적용된 노드 없음", activeBonusesLabel: "활성화된 보너스",
    bonusesSummaryEmpty: "패시브를 선택하면 누적 스탯이 실시간으로 합산됩니다.",
    nodeDetailLabel: "노드 상세", nodeDetailEmpty: "노드에 마우스를 올려 효과를 확인하세요.",
    exportBuildBtn: "내보내기", importBuildBtn: "가져오기", copyLinkBtn: "링크 복사", clearAllocBtn: "초기화",
    customInputOpt: "직접 입력…",
    skCatSkill: "스킬 젬", skCatSup: "보조 젬", skCatSpirit: "정신력/버프 젬",
    skColStr: "힘 (빨강)", skColDex: "민첩 (초록)", skColInt: "지능 (파랑)",
    peAddTitle: "사용자 공급자 추가", peNameLabel: "이름 (버튼에 표시)", peNamePh: "예: 로컬 Ollama",
    peDefModelLabel: "기본 모델 (선택)", peKeyLabel: "API Key (선택, 이 공급자 전용)",
    peModelsLabel: "모델 목록 (선택, 쉼표 구분)", peSaveUseBtn: "저장 및 사용", peTestBtn: "연결 테스트", cancelBtn: "취소",
    manualUrlBtn: "직접 URL", addCustomProvBtn: "+ 공급자 추가",
    vaadinToggleClose: "바알 인챈트 접기 ▴", vaalTitlePrefix: "바알 오브 타락 인챈트", vaalEmpty: "해당 부위의 바알 인챈트 기록이 없습니다.",
    addTagPh: "+ 태그 입력 후 Enter", addTagBtn: "+ 추가",
    logicLoadedFmt: (n) => `로드됨 (${n}자)`, upToDateFmt: (v) => `최신 버전 (v${v})`,
    ascStartNode: "시작 노드", ascDepthLabel: "깊이", ascDirectStart: "전직 시작점 직결", ascPrereqLabel: "선행: ",
    statLinesFmt: (st) =>
      `모드: <strong style="color:var(--gold)">${st.total_records.toLocaleString()}</strong>개 (${st.category_count}개 분류)<br/>` +
      `베이스: <strong style="color:var(--gold)">${(st.base_count || 0).toLocaleString()}</strong>개 ｜ 바알 인챈트: <strong style="color:var(--gold)">${st.vaal_enchant_count || 0}</strong>개 ｜ 제작: <strong style="color:var(--gold)">${st.crafting_count || 0}</strong>개<br/>` +
      `고유 아이템: <strong style="color:var(--gold)">${st.unique_count}</strong>개 ｜ 스킬: <strong style="color:var(--gold)">${st.skill_count}</strong>개 ｜ 패시브: <strong style="color:var(--gold)">${(st.passive_count || 0).toLocaleString()}</strong>개`,
  },
};

function zhLabel(simplified, traditional) {
  return ACTIVE_LANG === "tw" ? traditional : simplified;
}

function apiLanguage(lang = ACTIVE_LANG) {
  return lang === "us" ? "en" : lang === "tw" ? "tw" : "zh";
}

function applyUiI18n(lang) {
  const t = UI_I18N[lang] || UI_I18N.cn;
  syncAtlasFsBtn();
  document.documentElement.lang = { cn: "zh-CN", us: "en", tw: "zh-TW", kr: "ko" }[lang] || "zh-CN";
  const langSel = document.getElementById("lang-select");
  if (langSel) langSel.value = lang;
  document.getElementById("language-short").textContent = {cn:"简",tw:"繁",us:"EN"}[lang] || "简";
  document.getElementById("history-label").textContent = lang === "us" ? "Conversations" : zhLabel("对话记录","對話記錄");
  const btnCn = document.getElementById("lang-btn-cn");
  const btnUs = document.getElementById("lang-btn-us");
  document.getElementById("lang-btn-tw")?.classList.toggle("active", lang === "tw");
  if (btnCn) btnCn.classList.toggle("active", lang === "cn");
  if (btnUs) btnUs.classList.toggle("active", lang === "us");
  // 同步静态筛选下拉框的 value 到对应语言库值
  const isEn = (lang === "us");
  const twFilters = {
    "前缀":"前綴","后缀":"後綴","被腐化":"已汙染","增幅器":"增幅器","绑定词缀":"命定詞綴",
    "技能宝石":"技能寶石","辅助宝石":"輔助寶石","精神/增益宝石":"精魂/增益寶石",
    "力量(红)":"力量(紅)","敏捷(绿)":"敏捷(綠)","智慧(蓝)":"智慧(藍)"
  };
  const syncSelectVals = (id, pairs) => {
    const sel = document.getElementById(id);
    if (!sel) return;
    pairs.forEach(([idx, zhVal, enVal]) => {
      if (sel.options[idx]) sel.options[idx].value = isEn ? enVal : lang === "tw" ? twFilters[zhVal] : zhVal;
    });
  };
  syncSelectVals("s-type", [
    [1, "前缀", "Prefix"],
    [2, "后缀", "Suffix"],
    [3, "被腐化", "Corrupted"],
    [4, "增幅器", "Socketable"],
    [5, "绑定词缀", "Bonded"],
  ]);
  syncSelectVals("sk-cat", [
    [1, "技能宝石", "Skill Gem"],
    [2, "辅助宝石", "Support Gem"],
    [3, "精神/增益宝石", "Spirit/Buff Gem"],
  ]);
  syncSelectVals("sk-col", [
    [1, "力量(红)", "Strength (Red)"],
    [2, "敏捷(绿)", "Dexterity (Green)"],
    [3, "智慧(蓝)", "Intelligence (Blue)"],
  ]);
  const modeSel = document.getElementById("agent-mode");
  if (modeSel && modeSel.options.length >= 2) {
    modeSel.options[0].textContent = t.singleMode;
    modeSel.options[1].textContent = t.multiMode;
  }
  const clr = document.getElementById("clear-chat-btn");
  if (clr) clr.title = clr.textContent = t.clear;
  const sendBtn = document.getElementById("send-btn");
  if (sendBtn && !isBusy) sendBtn.textContent = t.send;
  if (elInput) {
    elInput.placeholder = t.inputPh;
    elInput.title = isEn ? 'Enter to send · Shift+Enter for newline' : zhLabel('Enter 发送 · Shift+Enter 换行', 'Enter 發送 · Shift+Enter 換行');
  }
  document.querySelector('.pane-chat .mobile-switch').textContent = isEn ? 'Atlas' : zhLabel('图鉴','圖鑑');
  document.querySelector('.pane-atlas .mobile-switch').textContent = isEn ? '← Chat' : zhLabel('← 对话','← 對話');
  document.getElementById('vision-protocol-label').textContent = t.visionProtocolLabel || (isEn ? 'Vision protocol' : zhLabel('视觉协议', '視覺協議'));
  const visionButton = document.getElementById('vision-preview-btn');
  if (visionButton) visionButton.textContent = t.visionPreviewBtn;
  const imageButton = document.getElementById('chat-image-btn');
  imageButton.textContent = t.visionImageBtn || (isEn ? 'Image' : zhLabel('图片', '圖片'));
  imageButton.title = t.visionImageBtnTitle || (isEn ? 'Attach, paste or drop up to 3 images' : zhLabel('选择、粘贴或拖入图片，最多 3 张', '選擇、貼上或拖入圖片，最多 3 張'));
  document.getElementById('stop-btn').lastChild.textContent = isEn ? 'Stop' : '停止';
  Object.entries(t.tabs).forEach(([k, label]) => {
    const el = document.getElementById("tab-" + k);
    if (el) el.textContent = label;
  });
  syncCategoryMenu();
  const wTitle = document.querySelector("#welcome h2");
  if (wTitle) wTitle.textContent = t.welcomeTitle;
  const wDesc = document.querySelector("#welcome p");
  if (wDesc) wDesc.textContent = t.welcomeDesc;
  const atlasLbl = document.querySelector("#pane-atlas header > span");
  if (atlasLbl) atlasLbl.textContent = t.atlasTitle;
  const newConvEl = document.getElementById("new-conv-btn-text");
  if (newConvEl) newConvEl.textContent = t.newConv;
  const setBtnEl = document.getElementById("settings-btn-text");
  if (setBtnEl) setBtnEl.textContent = t.settingsBtn;
  const convTitleEl = document.getElementById("active-conv-title");
  if (convTitleEl && ["新对话", "New Chat", "新對話", "새 대화"].includes(convTitleEl.textContent.trim())) {
    convTitleEl.textContent = t.defaultConvTitle;
  }
  document.querySelectorAll("#conv-list .conv-item-title, #conv-list .conv-title").forEach(el => {
    if (["新对话", "New Chat", "新對話", "새 대화"].includes(el.textContent.trim())) {
      el.textContent = t.defaultConvTitle;
    }
  });
  const exCards = document.querySelectorAll("#welcome .example-card");
  (t.examples || []).forEach((q, idx) => { if (exCards[idx]) exCards[idx].textContent = q; });
  const setText = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
  setText("u-kw-label", t.uKwLabel);
  setText("u-tab-label", t.uTabLabel);
  setText("u-cls-label", t.uClsLabel);
  setText("u-tag-label", t.uTagLabel);
  setText("u-search-btn", t.searchBtn);
  setText("u-cult-label", t.uCultLabel);
  const uKw = document.getElementById("u-kw");
  if (uKw) uKw.placeholder = t.uKwPh;
  ["u-tab", "u-cls", "u-tag", "s-cat", "s-src", "s-type", "b-group", "b-cat", "cr-cat", "sk-cat", "sk-col", "mm-type", "mb-cat", "ma-type"].forEach(id => {
    const sel = document.getElementById(id);
    if (sel && sel.options.length && sel.options[0].value === "") {
      sel.options[0].textContent = t.allOpt;
    }
  });
  setText("snav-api", t.snavApi);
  setText("snav-limits", t.snavLimits);
  setText("snav-stats", t.snavStats);
  document.querySelectorAll("[data-i18n]").forEach(el => {
    const k = el.getAttribute("data-i18n");
    if (k && typeof t[k] === "string") el.textContent = t[k];
  });
  document.querySelectorAll("[data-i18n-ph]").forEach(el => {
    const k = el.getAttribute("data-i18n-ph");
    if (k && typeof t[k] === "string") el.setAttribute("placeholder", t[k]);
  });
  document.title = t.docTitle || document.title;
  updateConciseBtn();
  const ctxNote = document.getElementById("ctx-window-note");
  if (ctxNote) {
    ctxNote.innerHTML = isEn
      ? `Context Window = <b>the actual token budget this model accepts</b> (e.g. DeepSeek 128K, proxies 64K–128K, Qwen-Plus 1M, o3-mini 200K). ` +
        `It does not change model capability — it only controls <b>how much chat history and tool output is kept per turn</b>: smaller is faster/cheaper (older turns get trimmed), while exceeding the provider's real limit returns HTTP 400.<br>` +
        `Note: <b>"Tool call step limit reached" is a local step cap, not an API error</b> — adjust it in ` +
        `<a href="javascript:void(0)" onclick="switchSettingsPane('limits')">Search &amp; Agent Limits</a> &rarr; Single Agent Max Steps.`
      : `上下文窗口 = <b>这个模型真实能吃下的 token 数</b>（deepseek 128K、常见中转 64K～128K、qwen-plus 1M、o3-mini 200K）。` +
        `它不改变模型能力，只决定<b>每轮带多少历史、单条工具结果最多留多长</b>：填小更快更省但长对话会被裁掉最早几轮（模型会收到「前文已省略」说明），填超服务商上限会直接 400。<br>` +
        `顺带说明：<b>「（工具调用轮次超过上限…）」是本地轮次上限，不是 API 报错</b>，改法在 ` +
        `<a href="javascript:void(0)" onclick="switchSettingsPane('limits')">检索与返回上限</a> → 单 Agent 最大轮次。`;
  }
  const oauthTitle = document.getElementById("oauth-title");
  if (oauthTitle) oauthTitle.textContent = isEn ? "Sign in with ChatGPT (Official OAuth)" : "Sign in with ChatGPT（官方 OAuth）";
  const oauthDesc = document.getElementById("oauth-desc");
  if (oauthDesc) {
    oauthDesc.innerHTML = isEn
      ? `Uses OpenAI's official OAuth Client ID + public Responses API (<code>store=false, stream=true</code>). Plus / Pro subscribers can use their existing subscription quota alongside API Key and MCP Server.`
      : zhLabel(`基于 OpenAI 官方动态注册 OAuth Client ID + 公开 Responses API（<code>store=false, stream=true</code>），Plus / Pro 订阅用户可直接使用现有订阅额度；与 API Key 及 MCP Server 方案完全并存。`, `基於 OpenAI 官方動態註冊 OAuth Client ID + 公開 Responses API（<code>store=false, stream=true</code>），Plus / Pro 訂閱使用者可直接使用現有訂閱額度；與 API Key 及 MCP Server 方案完全並存。`);
  }
  const oauthLogout = document.getElementById("oauth-logout-btn");
  if (oauthLogout) oauthLogout.textContent = isEn ? "Sign Out" : zhLabel("退出登录", "退出登入");
  if (typeof renderProviderChips === "function") renderProviderChips();
  if (typeof renderKeySlot === "function") renderKeySlot();
  if (typeof renderChatGptOAuthUI === "function") renderChatGptOAuthUI();
  const msEl = document.getElementById("models-status");
  if (msEl) msEl.textContent = "";
  const rsEl = document.getElementById("rs-status");
  if (rsEl) rsEl.textContent = "";
  const tabBd = document.getElementById("tab-bdcards");
  if (tabBd) {
    tabBd.textContent = isEn ? "Local BD Cards" : "本地 BD 卡片";
    tabBd.title = isEn ? "Manage and inspect locally imported BD cards" : zhLabel("管理与查看本地导入的 BD 角色卡片", "管理與檢視本地匯入的 BD 角色卡片");
  }
  if (typeof syncAtlasFsBtn === "function") syncAtlasFsBtn();
  const leg1 = document.getElementById("tree-legend-ws1-lbl");
  const leg2 = document.getElementById("tree-legend-ws2-lbl");
  const leg3 = document.getElementById("tree-legend-ws3-lbl");
  if (leg1) leg1.textContent = isEn ? "Set I" : "武器 I";
  if (leg2) leg2.textContent = isEn ? "Set II" : "武器 II";
  if (leg3) leg3.textContent = isEn ? "Set III" : "武器 III";
  if (typeof renderTreeHud === "function" && typeof TREE !== "undefined" && TREE.loaded) renderTreeHud();
  if (typeof renderTreeSide === "function" && typeof TREE !== "undefined" && TREE.loaded) renderTreeSide();
  if (typeof renderTreePlansDrawer === "function" && typeof TREE !== "undefined" && TREE.loaded) renderTreePlansDrawer();
  if (typeof renderTreeJewelPop === "function" && typeof TREE !== "undefined" && TREE.jewelPopId) renderTreeJewelPop();
  if (typeof updateTreeStatusBar === "function" && typeof TREE !== "undefined" && TREE.loaded) updateTreeStatusBar();
  if (typeof renderPendingChatBuilds === "function") renderPendingChatBuilds();
}

function rebuildCrossLangIndices() {
  CROSS_UNIQUE_NAME_TO_SLUG = {};
  Object.entries(SLUG_MAP.uniques || {}).forEach(([slug, names]) => {
    Object.values(names || {}).forEach(nm => {
      if (nm) CROSS_UNIQUE_NAME_TO_SLUG[nm] = slug;
    });
  });
  CROSS_SKILL_NAME_TO_SLUG = {};
  Object.entries(SLUG_MAP.skills || {}).forEach(([slug, names]) => {
    Object.values(names || {}).forEach(nm => {
      if (nm) CROSS_SKILL_NAME_TO_SLUG[nm] = slug;
    });
  });
}

let LANG_SWITCH_SEQ = 0;

async function switchGlobalLang(lang) {
  if (!["cn", "us", "tw", "kr"].includes(lang)) return;
  hideTooltip();
  closeAscOverlay();
  const seq = ++LANG_SWITCH_SEQ;
  const selectedId=BD_CARDS.targetId;
  BD_CARDS.select(null);
  BD_CARDS.targetId=selectedId;
  BD_CARDS.list=[];
  BD_CARDS.loaded=false;
  ACTIVE_LANG = lang;
  const url = new URL(location.href);
  if (url.searchParams.has("lang")) {
    url.searchParams.set("lang", lang);
    history.replaceState(history.state, "", url);
  }
  const sameView=BD_CARDS.ticket();
  try { localStorage.setItem(LS_GLOBAL_LANG, lang); } catch (_) {}
  fetch("/api/settings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lang: apiLanguage(lang) }),
  }).catch(() => {});
  applyUiI18n(lang);
  if (pendingChatBuilds.length) {
    getCatalogJson('/api/builds').then(data=>{
      if (seq===LANG_SWITCH_SEQ && sameView()) BD_CARDS.refreshReferences(data.items||[]);
    }).catch(()=>{});
  }

  // 清空语言相关的前端缓存与旧列表，避免切回语言时残留上一语种卡片
  SKILL_TAG_SEL.clear();
  HOVER_KEYWORDS = {};
  CRAFT_LIST = null;
  MONSTER_MODS_LIST = null;
  BOSSES_LIST = null;
  SOCKETABLES_LIST = null;
  ATLAS_LIST = null;
  SPECTRES_LIST = null;
  MSTATS_LIST = null;
  CATALYSTS_LIST = null;
  QUEST_REWARDS_LIST = null;
  WAYSTONES_LIST = null;
  CONSTANTS_LIST = null;
  if (typeof TREE !== "undefined") { TREE.loaded = false; TREE.loading = false; }
  if (typeof BD_CARDS !== "undefined") { BD_CARDS.graph = null; }
  if (typeof ASC_LIST !== "undefined") ASC_LIST = [];
  if (typeof ANOINT_DATA !== "undefined") ANOINT_DATA = { loaded: false, emotions: [], anoints: [] };
  if (typeof TIMELESS_STATE !== "undefined") { TIMELESS_STATE.loaded = false; TIMELESS_STATE.loading = false; TIMELESS_STATE.fullGraph = null; }
  if (typeof SKILL_FACETS !== "undefined") SKILL_FACETS = [];
  ["u-grid", "b-tbody", "s-tbody", "sk-grid", "asc-grid", "an-tbody", "cr-tbody", "mm-tbody", "mb-tbody", "ms-tbody", "ma-tbody", "msp-tbody", "mst-tbody", "mc-tbody", "mq-tbody", "mw-tbody", "mgc-tbody"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = "";
  });

  const [cfg, hoverData, smap] = await Promise.all([
    getCatalogJson("/api/config"),
    fetch(apiUrl("/api/hover_data?scope=keywords")).then(r => r.json()).catch(() => ({})),
    fetch("/api/slug_map").then(r => r.json()).catch(() => null),
  ]);
  if (seq !== LANG_SWITCH_SEQ) return;
  if (smap) { SLUG_MAP = smap; rebuildCrossLangIndices(); }
  HOVER_KEYWORDS = hoverData.keywords || {};
  applyConfigPayload(cfg);

  // 刷新当前激活的右侧图鉴面板
  const activeTab = document.querySelector(".nav-tab.active");
  const tid = activeTab ? activeTab.id.replace("tab-", "") : "uniques";
  if (tid === "uniques") {
    const slug = document.getElementById("uniques-detail-mode").style.display === "flex" && CURRENT_DETAIL_ITEM?.slug;
    runUniqueSearch();
    if (slug) openUniqueDetail(slug);
  }
  else if (tid === "mods") runModSearch();
  else if (tid === "bases") runBaseSearch();
  else if (tid === "craft") ensureCraftingLoaded();
  else if (tid === "skills") runSkillSearch();
  else if (tid === "tree" && typeof ensureTreeLoaded === "function") ensureTreeLoaded();
  else if (tid === "asc" && typeof ensureAscLoaded === "function") ensureAscLoaded();
  else if (tid === "timeless" && typeof ensureTimelessLoaded === "function") ensureTimelessLoaded();
  else if (tid === "anoint" && typeof ensureAnointsLoaded === "function") ensureAnointsLoaded();
  else if (tid === "monsters") switchMonsterSub(ACTIVE_MONSTER_SUB || "mods");
  else if (tid === "logic" && typeof loadCustomLogic === "function") loadCustomLogic();
  const bdView = document.getElementById("view-bdcards");
  if (bdView && bdView.classList.contains("active") && typeof ensureBdCardsLoaded === "function") {
    if (!sameView()) return;
    if (selectedId) openSavedBdCard(selectedId);
    else ensureBdCardsLoaded(true);
  }
}
