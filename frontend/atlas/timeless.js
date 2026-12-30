/* ==================== 永恒珠宝离线实时搜索与星图预览（PoE2 1.0.1 TinyMT32） ==================== */
const TIMELESS_STATE = {
  loaded: false,
  loading: false,
  data: null,
  compiledPools: {},
  socketById: {},
  jewelType: 7,        // 7 = Undying Hate, 6 = Heroic Tragedy
  mode: "search",      // "search" | "inspect" | "global"
  subView: "filter",   // "filter" | "results"
  socketId: 38615,     // Default: Holy Protector (highest Tribute & Notable count)
  conqueror: "",
  override1: "",
  override2: "",
  filterKw: "",
  selected: {},        // { legionId: minCount (0 = optional/any, >=1 = required min) }
  minTotal: 2,
  excludedNodes: {},   // { socketId: Set<nodeId> }
  selectedSmalls: {},  // { socketId: Set<smallId> } (optional interactive Tribute simulation)
  results: [],
  page: 0,
  searchMs: 0,
  totalMatched: 0,
  activeSeed: 17814,
  activeSocketId: 38615,
  activeEquiv: [17814],
  inspectSeedInput: "17814",
  tradeServer: "",
  league: "",
  buyoutOnly: true,
  hoverNode: null,
  canvasNodes: [],
  pickerOpen: false,
  pickerDots: [],
  pickerHoverId: null,
  pickerView: null,
  fullGraph: null,
  fullGraphPromise: null,
  _pickerKeyHandler: null,
  _pickerResizeObs: null,
  _pickerResizeRaf: 0,
  _miniResizeObs: null,
  _miniResizeRaf: 0,
  _lastMiniSk: null,
  _lastMiniEval: null,
  _winResizeBound: false,
  searching: false,
  searchJobId: 0,
  searchDone: 0,
  searchTotal: 0,
  searchFound: 0,
  _workerPool: null,
  _workerUrl: null,
  _workerDisabled: false,
};

// ---------------- Bit-exact 32-bit TinyMT32 (PoE2 1.0.1 / PoB2 PR #3194) ----------------
const TL_MAT1 = 0x8F7011EE >>> 0;
const TL_MAT2 = 0xFC78FF1F >>> 0;
const TL_TMAT = 0x3793FDFF >>> 0;
const TL_U32 = 4294967296;
const TL_LIMIT_101 = TL_U32 - (TL_U32 % 101);
const _tlSt = new Uint32Array(4);
const _tlKeys = new Uint32Array(5);

function tlMix(x, mult) {
  return Math.imul((x ^ (x >>> 27)) >>> 0, mult) >>> 0;
}

function tlTinymtInit(klen) {
  _tlSt[0] = 0;
  _tlSt[1] = TL_MAT1;
  _tlSt[2] = TL_MAT2;
  _tlSt[3] = TL_TMAT;

  let r = tlMix((_tlSt[0] ^ _tlSt[1] ^ _tlSt[3]) >>> 0, 1664525);
  _tlSt[1] = (_tlSt[1] + r) >>> 0;
  r = (r + klen) >>> 0;
  _tlSt[2] = (_tlSt[2] + r) >>> 0;
  _tlSt[0] = r;

  let i = 1;
  for (let j = 0; j < 7; j++) {
    const i1 = (i + 1) & 3;
    const i2 = (i + 2) & 3;
    const i3 = (i + 3) & 3;
    r = tlMix((_tlSt[i] ^ _tlSt[i1] ^ _tlSt[i3]) >>> 0, 1664525);
    _tlSt[i1] = (_tlSt[i1] + r) >>> 0;
    const kv = j < klen ? _tlKeys[j] : 0;
    r = (r + kv + i) >>> 0;
    _tlSt[i2] = (_tlSt[i2] + r) >>> 0;
    _tlSt[i] = r;
    i = i1;
  }
  for (let j = 0; j < 4; j++) {
    const i1 = (i + 1) & 3;
    const i2 = (i + 2) & 3;
    const i3 = (i + 3) & 3;
    r = tlMix((_tlSt[i] + _tlSt[i1] + _tlSt[i3]) >>> 0, 1566083941);
    _tlSt[i1] = (_tlSt[i1] ^ r) >>> 0;
    r = (r - i) >>> 0;
    _tlSt[i2] = (_tlSt[i2] ^ r) >>> 0;
    _tlSt[i] = r;
    i = i1;
  }

  let s0 = _tlSt[0], s1 = _tlSt[1], s2 = _tlSt[2], s3 = _tlSt[3];
  for (let j = 0; j < 8; j++) {
    const a = (s3 ^ ((s3 << 1) >>> 0)) >>> 0;
    let b = ((s0 & 0x7FFFFFFF) ^ s1 ^ s2) >>> 0;
    b = (b ^ (b >>> 1) ^ a) >>> 0;
    const odd = (b & 1) ? 0xFFFFFFFF : 0;
    s0 = s1;
    s1 = (s2 ^ (TL_MAT1 & odd)) >>> 0;
    s2 = (a ^ ((b << 10) >>> 0) ^ (TL_MAT2 & odd)) >>> 0;
    s3 = b;
  }
  _tlSt[0] = s0; _tlSt[1] = s1; _tlSt[2] = s2; _tlSt[3] = s3;
}

function tlTinymtNext() {
  let s0 = _tlSt[0], s1 = _tlSt[1], s2 = _tlSt[2], s3 = _tlSt[3];
  const a = (s3 ^ ((s3 << 1) >>> 0)) >>> 0;
  let b = ((s0 & 0x7FFFFFFF) ^ s1 ^ s2) >>> 0;
  b = (b ^ (b >>> 1) ^ a) >>> 0;
  const odd = (b & 1) ? 0xFFFFFFFF : 0;
  s0 = s1;
  s1 = (s2 ^ (TL_MAT1 & odd)) >>> 0;
  s2 = (a ^ ((b << 10) >>> 0) ^ (TL_MAT2 & odd)) >>> 0;
  s3 = b;
  _tlSt[0] = s0; _tlSt[1] = s1; _tlSt[2] = s2; _tlSt[3] = s3;
  const t = (s0 + (s2 >>> 8)) >>> 0;
  return (s3 ^ t ^ ((t & 1) ? TL_TMAT : 0)) >>> 0;
}

function tlComputeBreakU16(seed, version, slot) {
  _tlKeys[0] = seed >>> 0;
  _tlKeys[1] = version >>> 0;
  _tlKeys[2] = 1;
  _tlKeys[3] = slot >>> 0;
  _tlKeys[4] = 0;
  tlTinymtInit(5);
  const out = tlTinymtNext();
  return ((out & 0xFFFF) ^ 0x8000) >>> 0;
}

function tlRollNotableIdx(nodeId, brkU16, pool) {
  let s0 = 0, s1 = TL_MAT1, s2 = TL_MAT2, s3 = TL_TMAT;
  let r = tlMix((s0 ^ s1 ^ s3) >>> 0, 1664525);
  s1 = (s1 + r) >>> 0; r = (r + 3) >>> 0; s2 = (s2 + r) >>> 0; s0 = r;
  r = tlMix((s1 ^ s2 ^ s0) >>> 0, 1664525); s2 = (s2 + r) >>> 0; r = (r + (nodeId >>> 0) + 1) >>> 0; s3 = (s3 + r) >>> 0; s1 = r;
  r = tlMix((s2 ^ s3 ^ s1) >>> 0, 1664525); s3 = (s3 + r) >>> 0; r = (r + (brkU16 >>> 0) + 2) >>> 0; s0 = (s0 + r) >>> 0; s2 = r;
  r = tlMix((s3 ^ s0 ^ s2) >>> 0, 1664525); s0 = (s0 + r) >>> 0; r = (r + 12348) >>> 0; s1 = (s1 + r) >>> 0; s3 = r;
  r = tlMix((s0 ^ s1 ^ s3) >>> 0, 1664525); s1 = (s1 + r) >>> 0; s2 = (s2 + r) >>> 0; s0 = r;
  r = tlMix((s1 ^ s2 ^ s0) >>> 0, 1664525); s2 = (s2 + r) >>> 0; r = (r + 1) >>> 0; s3 = (s3 + r) >>> 0; s1 = r;
  r = tlMix((s2 ^ s3 ^ s1) >>> 0, 1664525); s3 = (s3 + r) >>> 0; r = (r + 2) >>> 0; s0 = (s0 + r) >>> 0; s2 = r;
  r = tlMix((s3 ^ s0 ^ s2) >>> 0, 1664525); s0 = (s0 + r) >>> 0; r = (r + 3) >>> 0; s1 = (s1 + r) >>> 0; s3 = r;
  r = tlMix((s0 + s1 + s3) >>> 0, 1566083941); s1 = (s1 ^ r) >>> 0; s2 = (s2 ^ r) >>> 0; s0 = r;
  r = tlMix((s1 + s2 + s0) >>> 0, 1566083941); s2 = (s2 ^ r) >>> 0; r = (r - 1) >>> 0; s3 = (s3 ^ r) >>> 0; s1 = r;
  r = tlMix((s2 + s3 + s1) >>> 0, 1566083941); s3 = (s3 ^ r) >>> 0; r = (r - 2) >>> 0; s0 = (s0 ^ r) >>> 0; s2 = r;
  r = tlMix((s3 + s0 + s2) >>> 0, 1566083941); s0 = (s0 ^ r) >>> 0; r = (r - 3) >>> 0; s1 = (s1 ^ r) >>> 0; s3 = r;

  let a, b, odd, t, u;
  for (let j = 0; j < 8; j++) {
    a = (s3 ^ (s3 << 1)) >>> 0;
    b = ((s0 & 0x7FFFFFFF) ^ s1 ^ s2) >>> 0;
    b = (b ^ (b >>> 1) ^ a) >>> 0;
    odd = -(b & 1);
    s0 = s1; s1 = (s2 ^ (TL_MAT1 & odd)) >>> 0; s2 = (a ^ (b << 10) ^ (TL_MAT2 & odd)) >>> 0; s3 = b;
  }
  do {
    a = (s3 ^ (s3 << 1)) >>> 0;
    b = ((s0 & 0x7FFFFFFF) ^ s1 ^ s2) >>> 0;
    b = (b ^ (b >>> 1) ^ a) >>> 0;
    odd = -(b & 1);
    s0 = s1; s1 = (s2 ^ (TL_MAT1 & odd)) >>> 0; s2 = (a ^ (b << 10) ^ (TL_MAT2 & odd)) >>> 0; s3 = b;
    t = (s0 + (s2 >>> 8)) >>> 0;
    u = (s3 ^ t ^ (TL_TMAT & -(t & 1))) >>> 0;
  } while (u >= TL_LIMIT_101);

  let pick = 0;
  const len = pool.len;
  const ws = pool.weights;
  const totals = pool.totals;
  const limits = pool.limits;
  for (let i = 0; i < len; i++) {
    const tot = totals[i];
    if (tot <= 1) {
      if (ws[i] > 0) pick = i;
      continue;
    }
    const lim = limits[i];
    do {
      a = (s3 ^ (s3 << 1)) >>> 0;
      b = ((s0 & 0x7FFFFFFF) ^ s1 ^ s2) >>> 0;
      b = (b ^ (b >>> 1) ^ a) >>> 0;
      odd = -(b & 1);
      s0 = s1; s1 = (s2 ^ (TL_MAT1 & odd)) >>> 0; s2 = (a ^ (b << 10) ^ (TL_MAT2 & odd)) >>> 0; s3 = b;
      t = (s0 + (s2 >>> 8)) >>> 0;
      u = (s3 ^ t ^ (TL_TMAT & -(t & 1))) >>> 0;
    } while (u >= lim);
    if ((u % tot) < ws[i]) pick = i;
  }
  return pick;
}

function tlPlaceOverrides(socketId, brkU16, firstId, secondId) {
  const data = TIMELESS_STATE.data;
  if (!data || !firstId) return [null, null];
  const sock = data.overrideSockets?.[String(socketId)];
  const h1 = data.overrideTargets?.[firstId];
  if (!sock || h1 === undefined) return [null, null];
  const cands = sock.candidates || [];
  const n = cands.length;
  if (!n) return [null, null];

  const acc1 = (h1 + sock.accBase) % TL_U32;
  const key3 = (cands[0] & 1) === 1 ? cands[n - 1] : socketId;
  _tlKeys[0] = acc1 >>> 0;
  _tlKeys[1] = brkU16 >>> 0;
  _tlKeys[2] = key3 >>> 0;
  tlTinymtInit(3);

  let idx0 = 0;
  if (n > 1) {
    const lim = TL_U32 - (TL_U32 % n);
    let u = tlTinymtNext();
    while (u >= lim) u = tlTinymtNext();
    idx0 = u % n;
  }
  const h2 = secondId ? data.overrideTargets?.[secondId] : undefined;
  if (h2 !== undefined && n > 1) {
    const step = n === 2 ? 1 : (((h2 + acc1) % TL_U32) % (n - 2) + 1);
    return [cands[idx0], cands[(idx0 + step) % n]];
  }
  return [cands[idx0], null];
}

// ---------------- UI Texts (CN / TW / EN) ----------------
function tlText() {
  if (ACTIVE_LANG === "us") {
    return {
      modeSearch: "Search by Stats",
      modeInspect: "Inspect Seed",
      modeGlobal: "All Sockets",
      socketLabel: "Jewel Socket (60 total)",
      conqLabel: "Conqueror / Keystone",
      anyConq: "Any Conqueror",
      ov1Label: "Desecrated #1 (Optional)",
      ov2Label: "Desecrated #2 (Optional)",
      noneOpt: "None",
      filterTitle: "Target Notables",
      resultsTitle: "Matching Seeds",
      backFilter: "← Edit Filter",
      kwPh: "Filter notable name or stat (e.g. Crit, Fast Rot, Tribute, ES)…",
      presetsLabel: "Quick Presets:",
      selectedNone: "Click notable cards below to select up to 6 targets",
      minTotalLabel: "Min total hits",
      anyCount: "Any",
      runSearch: "Search Seeds",
      runGlobal: "Scan All 60 Sockets",
      clearSel: "Clear",
      seedInputLabel: "Seed Number",
      applySeed: "Inspect",
      randomSeed: "Random",
      previewTitle: "Socket Radius Preview",
      pickSocketBtn: "Map Picker",
      pickerTitle: "Click Any Jewel Socket on the Passive Tree (60 Sockets)",
      pickerFoot: "Cyan = current · Gold = high-yield (≥14 notables) · Blue = jewel socket · Scroll to zoom, drag to pan",
      pickerReset: "Reset View",
      locateTree: "Locate in Tree ↗",
      allNotables: "All",
      clearNotables: "None",
      maxTribute: "Max Base Tribute",
      simTribute: "Selected Tribute",
      hitsUnit: "hits",
      equivSeeds: "equivalent seeds",
      copySeed: "Copy",
      copied: "Copied!",
      tradeCurrent: "Trade Seed",
      tradeEquiv: "Trade Group",
      buyoutOnly: "Instant Buyout",
      noResults: "No matching seeds found. Try lowering minimum counts or switching sockets.",
      hintSelect: "Select at least 1 target notable card or click a quick preset.",
      hintCanvas: "Hover node to compare · Click notable to include/exclude · Click small node to toggle Tribute",
      origPrefix: "Original:",
      overrideBadge: "Desecrated Override",
      keystoneBadge: "Conquered Keystone",
      notableBadge: "Conquered Notable",
      excludedBadge: "Excluded from search",
      searchingMsg: "Scanning in background",
      cancelSearch: "Cancel",
      socketsUnit: "sockets",
      matchedSoFar: "matched",
    };
  }
  const isTw = ACTIVE_LANG === "tw";
  return {
    modeSearch: isTw ? "按詞條搜種子" : "按词条搜种子",
    modeInspect: isTw ? "反查指定種子" : "反查指定种子",
    modeGlobal: isTw ? "全樹跨插槽尋優" : "全树跨插槽寻优",
    socketLabel: isTw ? "珠寶插槽（全樹 60 個，按大點/貢品排序）" : "珠宝插槽（全树 60 个，按大点/贡品排序）",
    conqLabel: isTw ? "首領 / 替換基石" : "首领 / 替换基石",
    anyConq: isTw ? "任意首領" : "任意首领",
    ov1Label: isTw ? "褻瀆覆寫 #1（選填）" : "亵渎覆写 #1（选填）",
    ov2Label: isTw ? "褻瀆覆寫 #2（選填）" : "亵渎覆写 #2（选填）",
    noneOpt: isTw ? "無" : "无",
    filterTitle: isTw ? "選擇目標核心大點（最多 6 項）" : "选择目标核心大点（最多 6 项）",
    resultsTitle: isTw ? "符合條件的種子" : "符合条件的种子",
    backFilter: isTw ? "← 修改篩選" : "← 修改筛选",
    kwPh: isTw ? "篩選大點名或詞條（如：暴擊、腐爛、貢品、護盾、冷卻…）" : "筛选大点名或词条（如：暴击、急速腐朽、贡品、护盾、冷却…）",
    presetsLabel: isTw ? "快捷預設：" : "快捷预设：",
    selectedNone: isTw ? "點擊下方詞條卡片加入篩選（或直接點上方快捷預設）" : "点击下方词条卡片加入筛选（或直接点上方快捷预设）",
    minTotalLabel: isTw ? "至少命中" : "至少命中",
    anyCount: isTw ? "任意" : "任意",
    runSearch: isTw ? "搜索全量種子" : "搜索全量种子",
    runGlobal: isTw ? "掃描全樹 60 插槽" : "扫描全树 60 插槽",
    clearSel: isTw ? "清空" : "清空",
    seedInputLabel: isTw ? "輸入種子編號" : "输入种子编号",
    applySeed: isTw ? "查詢" : "查询",
    randomSeed: isTw ? "隨機" : "随机",
    previewTitle: isTw ? "插槽範圍星圖預覽" : "插槽范围星图预览",
    pickSocketBtn: isTw ? "全樹選槽位" : "全树选槽位",
    pickerTitle: isTw ? "在天賦樹上直接點擊要查看的珠寶插槽（全樹 60 個）" : "在天赋树上直接点击要查看的珠宝插槽（全树 60 个）",
    pickerFoot: isTw ? "青色=當前 · 金色=高產槽位(≥14大點) · 藍色=珠寶槽 · 滾輪縮放 / 拖拽平移" : "青色=当前 · 金色=高产槽位(≥14大点) · 蓝色=珠宝槽 · 滚轮缩放 / 拖拽平移",
    pickerReset: isTw ? "重置視圖" : "重置视图",
    locateTree: isTw ? "定位到天賦樹 ↗" : "定位到天赋树 ↗",
    allNotables: isTw ? "全選大點" : "全选大点",
    clearNotables: isTw ? "清空" : "清空",
    maxTribute: isTw ? "基礎貢品上限" : "基础贡品上限",
    simTribute: isTw ? "已選小點貢品" : "已选小点贡品",
    hitsUnit: isTw ? "命中" : "命中",
    equivSeeds: isTw ? "個等效種子" : "个等效种子",
    copySeed: isTw ? "複製" : "复制",
    copied: isTw ? "已複製" : "已复制",
    tradeCurrent: isTw ? "市集搜此種子" : "市集搜此种子",
    tradeEquiv: isTw ? "市集搜等效組" : "市集搜等效组",
    buyoutOnly: isTw ? "一口價" : "一口价",
    noResults: isTw ? "沒有找到符合條件的種子，建議調低最低命中數或切換插槽。" : "没有找到符合条件的种子，建议调低最低命中数或切换插槽。",
    hintSelect: isTw ? "請至少選擇 1 個目標大點，或點擊快捷預設。" : "请至少选择 1 个目标大点，或点击快捷预设。",
    hintCanvas: isTw ? "懸停節點對比新舊詞條 · 點擊大點可排除/納入搜尋 · 點擊小點可模擬貢品" : "悬停节点对比新旧词条 · 点击大点可排除/纳入搜索 · 点击小点可模拟贡品",
    origPrefix: isTw ? "原效果：" : "原效果：",
    overrideBadge: isTw ? "褻瀆覆寫大點" : "亵渎覆写大点",
    keystoneBadge: isTw ? "征服基石" : "征服基石",
    notableBadge: isTw ? "征服核心大點" : "征服核心大点",
    excludedBadge: isTw ? "已從搜尋排除" : "已从搜索排除",
    searchingMsg: isTw ? "背景多核掃描中" : "后台多核扫描中",
    cancelSearch: isTw ? "取消" : "取消",
    socketsUnit: isTw ? "插槽" : "插槽",
    matchedSoFar: isTw ? "已命中" : "已命中",
  };
}

// ---------------- Data Loading & Compilation ----------------
async function ensureTimelessLoaded() {
  const root = document.getElementById("view-timeless");
  if (!root) return;
  if (TIMELESS_STATE.loaded && TIMELESS_STATE.data) {
    renderTimelessPanel();
    return;
  }
  if (TIMELESS_STATE.loading) return;
  TIMELESS_STATE.loading = true;
  root.innerHTML = `<div class="tl-empty">${ACTIVE_LANG === "us" ? "Loading Timeless Jewel engine…" : zhLabel("正在加载永恒珠宝引擎与全树插槽数据…", "正在載入永恆珠寶引擎與全樹插槽資料…")}</div>`;
  try {
    const data = await getCatalogJson("/api/timeless/meta");
    TIMELESS_STATE.data = data;
    TIMELESS_STATE.compiledPools = {};
    for (const [ver, entries] of Object.entries(data.pools || {})) {
      const ids = [];
      const weights = new Int32Array(entries.length);
      const totals = new Int32Array(entries.length);
      const limits = new Float64Array(entries.length);
      let sum = 0;
      entries.forEach((e, idx) => {
        ids.push(e.id);
        weights[idx] = e.w;
        sum += e.w;
        totals[idx] = sum;
        limits[idx] = sum <= 1 ? TL_U32 : (TL_U32 - (TL_U32 % sum));
      });
      TIMELESS_STATE.compiledPools[Number(ver)] = { ids, weights, totals, limits, len: entries.length };
    }
    TIMELESS_STATE.socketById = {};
    for (const sk of (data.sockets || [])) {
      TIMELESS_STATE.socketById[sk.id] = sk;
    }
    if (!TIMELESS_STATE.socketById[TIMELESS_STATE.socketId] && data.sockets?.length) {
      TIMELESS_STATE.socketId = data.sockets[0].id;
    }
    TIMELESS_STATE.activeSocketId = TIMELESS_STATE.socketId;
    tlInitTradePrefs(data);
    TIMELESS_STATE.loaded = true;
    renderTimelessPanel();
  } catch (err) {
    root.innerHTML = `<div class="tl-empty" style="color:#f07b7b">Failed to load Timeless Jewel data: ${escHtml(err?.message || String(err))}</div>`;
  } finally {
    TIMELESS_STATE.loading = false;
  }
}

function tlCurrentJewel() {
  return (TIMELESS_STATE.data?.jewelTypes || []).find(j => j.id === TIMELESS_STATE.jewelType) || { id: 7, seedMin: 79, seedMax: 30977 };
}

function tlExcludedSet(socketId) {
  if (!TIMELESS_STATE.excludedNodes[socketId]) TIMELESS_STATE.excludedNodes[socketId] = new Set();
  return TIMELESS_STATE.excludedNodes[socketId];
}

function tlSmallSet(socketId) {
  if (!TIMELESS_STATE.selectedSmalls[socketId]) TIMELESS_STATE.selectedSmalls[socketId] = new Set();
  return TIMELESS_STATE.selectedSmalls[socketId];
}

function tlEvalSocketSeed(socketId, seed, jewelType) {
  const sk = TIMELESS_STATE.socketById[socketId];
  const pool = TIMELESS_STATE.compiledPools[jewelType];
  if (!sk || !pool) return null;
  const brk = tlComputeBreakU16(seed, jewelType, sk.slot);
  const ovMap = new Map();
  if (jewelType === 7 && TIMELESS_STATE.override1) {
    const [n1, n2] = tlPlaceOverrides(socketId, brk, TIMELESS_STATE.override1, TIMELESS_STATE.override2 || null);
    if (n1 !== null) ovMap.set(n1, TIMELESS_STATE.override1);
    if (n2 !== null && TIMELESS_STATE.override2) ovMap.set(n2, TIMELESS_STATE.override2);
  }
  const map = new Map();
  const counts = {};
  for (const nid of sk.notables) {
    const lid = ovMap.get(nid) || pool.ids[tlRollNotableIdx(nid, brk, pool)];
    map.set(nid, { legionId: lid, isOverride: ovMap.has(nid) });
    counts[lid] = (counts[lid] || 0) + 1;
  }
  return { brk, map, counts, ovMap };
}

// ---------------- Multi-Core Web Worker Pool + Lazy Socket Cache ----------------
const TL_WORKER_SOURCE = `
"use strict";
const MAT1 = 0x8F7011EE >>> 0;
const MAT2 = 0xFC78FF1F >>> 0;
const TMAT = 0x3793FDFF >>> 0;
const U32 = 4294967296;
const LIMIT_101 = U32 - (U32 % 101);
const tableCache = new Map();

function mix(x, mult) {
  return Math.imul((x ^ (x >>> 27)) >>> 0, mult) >>> 0;
}

function computeBreakU16(seed, version, slot) {
  let s0 = 0, s1 = MAT1, s2 = MAT2, s3 = TMAT;
  let r = mix((s0 ^ s1 ^ s3) >>> 0, 1664525);
  s1 = (s1 + r) >>> 0; r = (r + 5) >>> 0; s2 = (s2 + r) >>> 0; s0 = r;
  r = mix((s1 ^ s2 ^ s0) >>> 0, 1664525); s2 = (s2 + r) >>> 0; r = (r + (seed >>> 0) + 1) >>> 0; s3 = (s3 + r) >>> 0; s1 = r;
  r = mix((s2 ^ s3 ^ s1) >>> 0, 1664525); s3 = (s3 + r) >>> 0; r = (r + (version >>> 0) + 2) >>> 0; s0 = (s0 + r) >>> 0; s2 = r;
  r = mix((s3 ^ s0 ^ s2) >>> 0, 1664525); s0 = (s0 + r) >>> 0; r = (r + 4) >>> 0; s1 = (s1 + r) >>> 0; s3 = r;
  r = mix((s0 ^ s1 ^ s3) >>> 0, 1664525); s1 = (s1 + r) >>> 0; r = (r + (slot >>> 0)) >>> 0; s2 = (s2 + r) >>> 0; s0 = r;
  r = mix((s1 ^ s2 ^ s0) >>> 0, 1664525); s2 = (s2 + r) >>> 0; r = (r + 1) >>> 0; s3 = (s3 + r) >>> 0; s1 = r;
  r = mix((s2 ^ s3 ^ s1) >>> 0, 1664525); s3 = (s3 + r) >>> 0; r = (r + 2) >>> 0; s0 = (s0 + r) >>> 0; s2 = r;
  r = mix((s3 ^ s0 ^ s2) >>> 0, 1664525); s0 = (s0 + r) >>> 0; r = (r + 3) >>> 0; s1 = (s1 + r) >>> 0; s3 = r;
  r = mix((s0 + s1 + s3) >>> 0, 1566083941); s1 = (s1 ^ r) >>> 0; s2 = (s2 ^ r) >>> 0; s0 = r;
  r = mix((s1 + s2 + s0) >>> 0, 1566083941); s2 = (s2 ^ r) >>> 0; r = (r - 1) >>> 0; s3 = (s3 ^ r) >>> 0; s1 = r;
  r = mix((s2 + s3 + s1) >>> 0, 1566083941); s3 = (s3 ^ r) >>> 0; r = (r - 2) >>> 0; s0 = (s0 ^ r) >>> 0; s2 = r;
  r = mix((s3 + s0 + s2) >>> 0, 1566083941); s0 = (s0 ^ r) >>> 0; r = (r - 3) >>> 0; s1 = (s1 ^ r) >>> 0; s3 = r;
  let a, b, odd, t, u;
  for (let j = 0; j < 8; j++) {
    a = (s3 ^ (s3 << 1)) >>> 0;
    b = ((s0 & 0x7FFFFFFF) ^ s1 ^ s2) >>> 0;
    b = (b ^ (b >>> 1) ^ a) >>> 0;
    odd = -(b & 1);
    s0 = s1; s1 = (s2 ^ (MAT1 & odd)) >>> 0; s2 = (a ^ (b << 10) ^ (MAT2 & odd)) >>> 0; s3 = b;
  }
  a = (s3 ^ (s3 << 1)) >>> 0;
  b = ((s0 & 0x7FFFFFFF) ^ s1 ^ s2) >>> 0;
  b = (b ^ (b >>> 1) ^ a) >>> 0;
  odd = -(b & 1);
  s0 = s1; s1 = (s2 ^ (MAT1 & odd)) >>> 0; s2 = (a ^ (b << 10) ^ (MAT2 & odd)) >>> 0; s3 = b;
  t = (s0 + (s2 >>> 8)) >>> 0;
  u = (s3 ^ t ^ (TMAT & -(t & 1))) >>> 0;
  return ((u & 0xFFFF) ^ 0x8000) >>> 0;
}

function rollNotableIdx(nodeId, brkU16, ws, totals, limits, len) {
  let s0 = 0, s1 = MAT1, s2 = MAT2, s3 = TMAT;
  let r = mix((s0 ^ s1 ^ s3) >>> 0, 1664525);
  s1 = (s1 + r) >>> 0; r = (r + 3) >>> 0; s2 = (s2 + r) >>> 0; s0 = r;
  r = mix((s1 ^ s2 ^ s0) >>> 0, 1664525); s2 = (s2 + r) >>> 0; r = (r + (nodeId >>> 0) + 1) >>> 0; s3 = (s3 + r) >>> 0; s1 = r;
  r = mix((s2 ^ s3 ^ s1) >>> 0, 1664525); s3 = (s3 + r) >>> 0; r = (r + (brkU16 >>> 0) + 2) >>> 0; s0 = (s0 + r) >>> 0; s2 = r;
  r = mix((s3 ^ s0 ^ s2) >>> 0, 1664525); s0 = (s0 + r) >>> 0; r = (r + 12348) >>> 0; s1 = (s1 + r) >>> 0; s3 = r;
  r = mix((s0 ^ s1 ^ s3) >>> 0, 1664525); s1 = (s1 + r) >>> 0; s2 = (s2 + r) >>> 0; s0 = r;
  r = mix((s1 ^ s2 ^ s0) >>> 0, 1664525); s2 = (s2 + r) >>> 0; r = (r + 1) >>> 0; s3 = (s3 + r) >>> 0; s1 = r;
  r = mix((s2 ^ s3 ^ s1) >>> 0, 1664525); s3 = (s3 + r) >>> 0; r = (r + 2) >>> 0; s0 = (s0 + r) >>> 0; s2 = r;
  r = mix((s3 ^ s0 ^ s2) >>> 0, 1664525); s0 = (s0 + r) >>> 0; r = (r + 3) >>> 0; s1 = (s1 + r) >>> 0; s3 = r;
  r = mix((s0 + s1 + s3) >>> 0, 1566083941); s1 = (s1 ^ r) >>> 0; s2 = (s2 ^ r) >>> 0; s0 = r;
  r = mix((s1 + s2 + s0) >>> 0, 1566083941); s2 = (s2 ^ r) >>> 0; r = (r - 1) >>> 0; s3 = (s3 ^ r) >>> 0; s1 = r;
  r = mix((s2 + s3 + s1) >>> 0, 1566083941); s3 = (s3 ^ r) >>> 0; r = (r - 2) >>> 0; s0 = (s0 ^ r) >>> 0; s2 = r;
  r = mix((s3 + s0 + s2) >>> 0, 1566083941); s0 = (s0 ^ r) >>> 0; r = (r - 3) >>> 0; s1 = (s1 ^ r) >>> 0; s3 = r;
  let a, b, odd, t, u;
  for (let j = 0; j < 8; j++) {
    a = (s3 ^ (s3 << 1)) >>> 0;
    b = ((s0 & 0x7FFFFFFF) ^ s1 ^ s2) >>> 0;
    b = (b ^ (b >>> 1) ^ a) >>> 0;
    odd = -(b & 1);
    s0 = s1; s1 = (s2 ^ (MAT1 & odd)) >>> 0; s2 = (a ^ (b << 10) ^ (MAT2 & odd)) >>> 0; s3 = b;
  }
  do {
    a = (s3 ^ (s3 << 1)) >>> 0;
    b = ((s0 & 0x7FFFFFFF) ^ s1 ^ s2) >>> 0;
    b = (b ^ (b >>> 1) ^ a) >>> 0;
    odd = -(b & 1);
    s0 = s1; s1 = (s2 ^ (MAT1 & odd)) >>> 0; s2 = (a ^ (b << 10) ^ (MAT2 & odd)) >>> 0; s3 = b;
    t = (s0 + (s2 >>> 8)) >>> 0;
    u = (s3 ^ t ^ (TMAT & -(t & 1))) >>> 0;
  } while (u >= LIMIT_101);
  let pick = 0;
  for (let i = 0; i < len; i++) {
    const tot = totals[i];
    if (tot <= 1) { if (ws[i] > 0) pick = i; continue; }
    const lim = limits[i];
    do {
      a = (s3 ^ (s3 << 1)) >>> 0;
      b = ((s0 & 0x7FFFFFFF) ^ s1 ^ s2) >>> 0;
      b = (b ^ (b >>> 1) ^ a) >>> 0;
      odd = -(b & 1);
      s0 = s1; s1 = (s2 ^ (MAT1 & odd)) >>> 0; s2 = (a ^ (b << 10) ^ (MAT2 & odd)) >>> 0; s3 = b;
      t = (s0 + (s2 >>> 8)) >>> 0;
      u = (s3 ^ t ^ (TMAT & -(t & 1))) >>> 0;
    } while (u >= lim);
    if ((u % tot) < ws[i]) pick = i;
  }
  return pick;
}

function getOrBuildSocketTable(jtype, socketId, slot, notables, seedMin, seedMax, pool) {
  const key = jtype + ":" + socketId;
  let table = tableCache.get(key);
  if (table) return table;
  const nLen = notables.length;
  const seedCount = seedMax - seedMin + 1;
  table = new Uint8Array(seedCount * nLen);
  const brkSeen = new Int32Array(65536).fill(-1);
  const ws = pool.weights, totals = pool.totals, limits = pool.limits, pLen = pool.len;
  for (let sIdx = 0; sIdx < seedCount; sIdx++) {
    const brk = computeBreakU16(seedMin + sIdx, jtype, slot);
    const dstOff = sIdx * nLen;
    const prevOff = brkSeen[brk];
    if (prevOff >= 0) {
      for (let j = 0; j < nLen; j++) table[dstOff + j] = table[prevOff + j];
    } else {
      brkSeen[brk] = dstOff;
      for (let j = 0; j < nLen; j++) {
        table[dstOff + j] = rollNotableIdx(notables[j], brk, ws, totals, limits, pLen);
      }
    }
  }
  tableCache.set(key, table);
  return table;
}

self.onmessage = function(ev) {
  const msg = ev.data;
  const { jobId, socketId, slot, notables, activeIndices, maxBaseTribute, jtype, seedMin, seedMax, pool, targetIdxs, targetMins, isTargetMask, targetPos, minTotal, isGlobal } = msg;
  const table = getOrBuildSocketTable(jtype, socketId, slot, notables, seedMin, seedMax, pool);
  const nLen = notables.length;
  const aLen = activeIndices.length;
  const seedCount = seedMax - seedMin + 1;
  const kLen = targetIdxs.length;
  const hitBuf = new Uint8Array(kLen);
  const groups = new Map();
  let totalMatched = 0;

  for (let sIdx = 0; sIdx < seedCount; sIdx++) {
    const base = sIdx * nLen;
    hitBuf.fill(0);
    let totalHits = 0;
    let sig = isGlobal ? (socketId + "|") : "";
    for (let m = 0; m < aLen; m++) {
      const pi = table[base + activeIndices[m]];
      if (isTargetMask[pi]) {
        hitBuf[targetPos[pi]]++;
        totalHits++;
        if (!isGlobal) sig += m + ":" + pi + ",";
      }
      if (totalHits + (aLen - 1 - m) < minTotal) break;
    }
    if (totalHits < minTotal) continue;
    let ok = true;
    let requiredSum = 0;
    let distinct = 0;
    for (let k = 0; k < kLen; k++) {
      if (hitBuf[k] < targetMins[k]) { ok = false; break; }
      if (hitBuf[k] > 0) distinct++;
      if (targetMins[k] > 0) requiredSum += hitBuf[k];
    }
    if (!ok) continue;

    totalMatched++;
    const seed = seedMin + sIdx;
    if (isGlobal) {
      for (let k = 0; k < kLen; k++) sig += (k ? "," : "") + hitBuf[k];
    }
    let grp = groups.get(sig);
    if (!grp) {
      const counts = {};
      for (let k = 0; k < kLen; k++) {
        if (hitBuf[k] > 0) counts[pool.ids[targetIdxs[k]]] = hitBuf[k];
      }
      grp = {
        seed,
        socketId,
        totalHits,
        distinct,
        requiredSum,
        maxBaseTribute,
        counts,
        equivSeeds: [seed],
      };
      groups.set(sig, grp);
    } else if (grp.equivSeeds.length < 60) {
      grp.equivSeeds.push(seed);
    }
  }

  self.postMessage({
    jobId,
    socketId,
    totalMatched,
    groups: Array.from(groups.values()),
  });
};
`;

function tlGetWorkerPool() {
  if (TIMELESS_STATE._workerDisabled || typeof Worker === "undefined" || typeof Blob === "undefined") {
    return null;
  }
  if (TIMELESS_STATE._workerPool) return TIMELESS_STATE._workerPool;
  try {
    const count = Math.min(6, Math.max(2, (navigator.hardwareConcurrency || 4) - 1));
    const blob = new Blob([TL_WORKER_SOURCE], { type: "application/javascript" });
    const url = URL.createObjectURL(blob);
    const workers = [];
    for (let i = 0; i < count; i++) {
      workers.push(new Worker(url));
    }
    TIMELESS_STATE._workerUrl = url;
    TIMELESS_STATE._workerPool = workers;
    return workers;
  } catch (err) {
    console.warn("Timeless Web Worker unavailable, falling back to async chunks:", err);
    TIMELESS_STATE._workerDisabled = true;
    return null;
  }
}

function tlCancelSearch() {
  TIMELESS_STATE.searchJobId++;
  TIMELESS_STATE.searching = false;
  TIMELESS_STATE.searchDone = 0;
  TIMELESS_STATE.searchTotal = 0;
  TIMELESS_STATE.searchFound = 0;
  renderTimelessLeft();
}

function tlUpdateSearchProgressUi() {
  const bar = document.getElementById("tl-search-progress");
  if (!bar) {
    renderTimelessLeft();
    return;
  }
  const t = tlText();
  const done = TIMELESS_STATE.searchDone;
  const total = Math.max(1, TIMELESS_STATE.searchTotal);
  const pct = Math.min(100, Math.round((done / total) * 100));
  const fill = bar.querySelector(".tl-prog-fill");
  const txt = bar.querySelector(".tl-prog-text");
  if (fill) fill.style.width = `${pct}%`;
  if (txt) {
    txt.textContent = `${t.searchingMsg}… ${done}/${total} ${t.socketsUnit} (${pct}%) · ${t.matchedSoFar} ${TIMELESS_STATE.searchFound.toLocaleString()}`;
  }
}

// ---------------- Fast Non-Blocking Client-Side Full-Seed Search ----------------
function tlRunSearch() {
  const data = TIMELESS_STATE.data;
  if (!data) return;
  const selEntries = Object.entries(TIMELESS_STATE.selected);
  const t = tlText();
  if (!selEntries.length) {
    if (typeof showToast === "function") showToast(t.hintSelect);
    return;
  }

  const jobId = ++TIMELESS_STATE.searchJobId;
  const jtype = TIMELESS_STATE.jewelType;
  const jinfo = tlCurrentJewel();
  const pool = TIMELESS_STATE.compiledPools[jtype];
  const poolIdxById = {};
  pool.ids.forEach((id, i) => { poolIdxById[id] = i; });

  const targetIdxs = [];
  const targetMins = [];
  const isTargetMask = new Uint8Array(pool.len);
  const targetPos = new Int8Array(pool.len).fill(-1);
  selEntries.forEach(([lid, minC], k) => {
    const pi = poolIdxById[lid];
    if (pi !== undefined) {
      targetIdxs.push(pi);
      targetMins.push(Number(minC) || 0);
      isTargetMask[pi] = 1;
      targetPos[pi] = k;
    }
  });
  const minTotal = Math.max(1, Number(TIMELESS_STATE.minTotal) || 1);
  const isGlobal = TIMELESS_STATE.mode === "global";
  const t0 = performance.now();

  const socketsToScan = isGlobal
    ? (data.sockets || []).filter(s => s.notables.length >= minTotal)
    : [TIMELESS_STATE.socketById[TIMELESS_STATE.socketId]].filter(Boolean);

  const tasks = [];
  const allSockets = data.sockets || [];
  const socketIndexMap = new Map();
  allSockets.forEach((s, idx) => socketIndexMap.set(s.id, idx));

  for (const sk of socketsToScan) {
    const excluded = isGlobal ? null : tlExcludedSet(sk.id);
    const activeIndices = [];
    for (let j = 0; j < sk.notables.length; j++) {
      if (!excluded || !excluded.has(sk.notables[j])) activeIndices.push(j);
    }
    if (activeIndices.length < minTotal) continue;
    tasks.push({
      sk,
      homeIdx: socketIndexMap.get(sk.id) ?? tasks.length,
      activeIndices,
    });
  }

  const finishSearch = (allGroups, totalMatched) => {
    if (jobId !== TIMELESS_STATE.searchJobId) return;
    allGroups.sort((a, b) =>
      (b.totalHits - a.totalHits) ||
      (b.requiredSum - a.requiredSum) ||
      (b.distinct - a.distinct) ||
      (b.maxBaseTribute - a.maxBaseTribute) ||
      (b.equivSeeds.length - a.equivSeeds.length) ||
      (a.seed - b.seed)
    );
    TIMELESS_STATE.searching = false;
    TIMELESS_STATE.results = allGroups.slice(0, 300);
    TIMELESS_STATE.totalMatched = totalMatched;
    TIMELESS_STATE.searchMs = Math.max(1, Math.round(performance.now() - t0));
    TIMELESS_STATE.page = 0;
    TIMELESS_STATE.subView = "results";

    if (TIMELESS_STATE.results.length) {
      const top = TIMELESS_STATE.results[0];
      TIMELESS_STATE.activeSeed = top.seed;
      TIMELESS_STATE.activeSocketId = top.socketId;
      TIMELESS_STATE.activeEquiv = top.equivSeeds;
      TIMELESS_STATE.inspectSeedInput = String(top.seed);
    }
    renderTimelessPanel();
  };

  if (!tasks.length) {
    finishSearch([], 0);
    return;
  }

  TIMELESS_STATE.searching = true;
  TIMELESS_STATE.searchDone = 0;
  TIMELESS_STATE.searchTotal = tasks.length;
  TIMELESS_STATE.searchFound = 0;
  renderTimelessLeft();

  const workers = tlGetWorkerPool();
  if (workers && workers.length) {
    // Partition tasks by deterministic socket home worker so every socket stays cached on its home worker
    const queues = workers.map(() => []);
    for (const task of tasks) {
      queues[task.homeIdx % workers.length].push(task);
    }
    const allGroups = [];
    let totalMatched = 0;
    let remaining = tasks.length;

    const dispatchNext = (wIdx) => {
      if (jobId !== TIMELESS_STATE.searchJobId) return;
      const task = queues[wIdx].shift();
      if (!task) return;
      const worker = workers[wIdx];
      worker.onmessage = (ev) => {
        const res = ev.data;
        if (!res || res.jobId !== jobId || jobId !== TIMELESS_STATE.searchJobId) return;
        totalMatched += res.totalMatched || 0;
        if (res.groups && res.groups.length) {
          for (let i = 0; i < res.groups.length; i++) allGroups.push(res.groups[i]);
        }
        TIMELESS_STATE.searchDone++;
        TIMELESS_STATE.searchFound = totalMatched;
        remaining--;
        if (remaining <= 0) {
          finishSearch(allGroups, totalMatched);
        } else {
          tlUpdateSearchProgressUi();
          dispatchNext(wIdx);
        }
      };
      worker.onerror = () => {
        if (jobId !== TIMELESS_STATE.searchJobId) return;
        TIMELESS_STATE._workerDisabled = true;
        tlRunSearchAsyncFallback(jobId, tasks, jtype, jinfo, pool, targetIdxs, targetMins, isTargetMask, targetPos, minTotal, isGlobal, finishSearch);
      };
      worker.postMessage({
        jobId,
        socketId: task.sk.id,
        slot: task.sk.slot,
        notables: task.sk.notables,
        activeIndices: task.activeIndices,
        maxBaseTribute: task.sk.maxBaseTribute,
        jtype,
        seedMin: jinfo.seedMin,
        seedMax: jinfo.seedMax,
        pool,
        targetIdxs,
        targetMins,
        isTargetMask,
        targetPos,
        minTotal,
        isGlobal,
      });
    };

    for (let wIdx = 0; wIdx < workers.length; wIdx++) {
      dispatchNext(wIdx);
    }
    return;
  }

  tlRunSearchAsyncFallback(jobId, tasks, jtype, jinfo, pool, targetIdxs, targetMins, isTargetMask, targetPos, minTotal, isGlobal, finishSearch);
}

function tlRunSearchAsyncFallback(jobId, tasks, jtype, jinfo, pool, targetIdxs, targetMins, isTargetMask, targetPos, minTotal, isGlobal, finishSearch) {
  const kLen = targetIdxs.length;
  const hitBuf = new Uint8Array(kLen);
  const allGroups = [];
  let totalMatched = 0;
  let taskIdx = 0;

  const step = () => {
    if (jobId !== TIMELESS_STATE.searchJobId) return;
    const task = tasks[taskIdx++];
    if (!task) {
      finishSearch(allGroups, totalMatched);
      return;
    }
    const sk = task.sk;
    const activeNotables = task.activeIndices.map(j => sk.notables[j]);
    const aLen = activeNotables.length;
    const slot = sk.slot;
    const sMin = jinfo.seedMin;
    const sMax = jinfo.seedMax;
    const groups = new Map();

    for (let seed = sMin; seed <= sMax; seed++) {
      const brk = tlComputeBreakU16(seed, jtype, slot);
      hitBuf.fill(0);
      let totalHits = 0;
      let sig = isGlobal ? `${sk.id}|` : "";
      for (let m = 0; m < aLen; m++) {
        const pi = tlRollNotableIdx(activeNotables[m], brk, pool);
        if (isTargetMask[pi]) {
          hitBuf[targetPos[pi]]++;
          totalHits++;
          if (!isGlobal) sig += `${m}:${pi},`;
        }
        if (totalHits + (aLen - 1 - m) < minTotal) break;
      }
      if (totalHits < minTotal) continue;
      let ok = true, requiredSum = 0, distinct = 0;
      for (let k = 0; k < kLen; k++) {
        if (hitBuf[k] < targetMins[k]) { ok = false; break; }
        if (hitBuf[k] > 0) distinct++;
        if (targetMins[k] > 0) requiredSum += hitBuf[k];
      }
      if (!ok) continue;
      totalMatched++;
      if (isGlobal) sig += Array.from(hitBuf).join(",");
      let grp = groups.get(sig);
      if (!grp) {
        const counts = {};
        for (let k = 0; k < kLen; k++) {
          if (hitBuf[k] > 0) counts[pool.ids[targetIdxs[k]]] = hitBuf[k];
        }
        grp = { seed, socketId: sk.id, totalHits, distinct, requiredSum, maxBaseTribute: sk.maxBaseTribute, counts, equivSeeds: [seed] };
        groups.set(sig, grp);
      } else if (grp.equivSeeds.length < 60) {
        grp.equivSeeds.push(seed);
      }
    }
    for (const grp of groups.values()) allGroups.push(grp);
    TIMELESS_STATE.searchDone = taskIdx;
    TIMELESS_STATE.searchFound = totalMatched;
    tlUpdateSearchProgressUi();
    setTimeout(step, 0);
  };
  setTimeout(step, 0);
}

// ---------------- UI Interactions ----------------
function tlSetJewelType(ver) {
  if (TIMELESS_STATE.jewelType === ver) return;
  TIMELESS_STATE.searchJobId++;
  TIMELESS_STATE.searching = false;
  TIMELESS_STATE.jewelType = ver;
  TIMELESS_STATE.conqueror = "";
  TIMELESS_STATE.override1 = "";
  TIMELESS_STATE.override2 = "";
  TIMELESS_STATE.selected = {};
  TIMELESS_STATE.results = [];
  TIMELESS_STATE.subView = "filter";
  const jinfo = tlCurrentJewel();
  if (TIMELESS_STATE.activeSeed < jinfo.seedMin || TIMELESS_STATE.activeSeed > jinfo.seedMax) {
    TIMELESS_STATE.activeSeed = ver === 6 ? 4050 : 17814;
    TIMELESS_STATE.inspectSeedInput = String(TIMELESS_STATE.activeSeed);
  }
  renderTimelessPanel();
}

function tlSetMode(mode) {
  TIMELESS_STATE.searchJobId++;
  TIMELESS_STATE.searching = false;
  TIMELESS_STATE.mode = mode;
  if (mode === "inspect") {
    TIMELESS_STATE.activeSocketId = TIMELESS_STATE.socketId;
    TIMELESS_STATE.activeEquiv = [TIMELESS_STATE.activeSeed];
  } else if (mode === "search" || mode === "global") {
    TIMELESS_STATE.subView = "filter";
  }
  renderTimelessPanel();
}

function tlSelectSocket(sid) {
  const nextId = Number(sid);
  if (!TIMELESS_STATE.socketById[nextId]) return;
  TIMELESS_STATE.socketId = nextId;
  TIMELESS_STATE.activeSocketId = nextId;
  TIMELESS_STATE.pickerOpen = false;
  if (TIMELESS_STATE.mode === "search" && TIMELESS_STATE.subView === "results" && Object.keys(TIMELESS_STATE.selected).length) {
    tlRunSearch();
    return;
  }
  renderTimelessPanel();
}

function tlStepSocket(delta) {
  const list = TIMELESS_STATE.data?.sockets || [];
  if (!list.length) return;
  const idx = list.findIndex(s => s.id === TIMELESS_STATE.activeSocketId);
  const next = list[(idx + delta + list.length) % list.length];
  if (next) tlSelectSocket(next.id);
}

function tlPrepareFullGraph(raw) {
  if (!raw || !raw.nodes) return null;
  const nodes = raw.nodes;
  const groupCenters = raw.group_centers || raw.groupCenters || {};
  const mainNodes = [];
  const mainNodeSet = new Set();
  const keystones = [];
  const classStartSet = new Set(Object.values(raw.class_starts || raw.classStarts || {}).map(String));
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [id, n] of Object.entries(nodes)) {
    if (!n || n.asc) continue;
    if (typeof n.x !== "number" || typeof n.y !== "number") continue;
    mainNodes.push(n);
    mainNodeSet.add(String(id));
    if (n.kb || n.ks || n.t === "关键天赋" || n.t === "關鍵天賦" || n.t === "Keystone") {
      keystones.push(n);
    }
    if (n.x < minX) minX = n.x;
    if (n.x > maxX) maxX = n.x;
    if (n.y < minY) minY = n.y;
    if (n.y > maxY) maxY = n.y;
  }
  const mainEdges = [];
  for (const pair of raw.edges || []) {
    const a = String(pair[0]), b = String(pair[1]);
    if (mainNodeSet.has(a) && mainNodeSet.has(b)) {
      mainEdges.push([nodes[a], nodes[b]]);
    }
  }
  return {
    lang: ACTIVE_LANG,
    nodes,
    groupCenters,
    mainNodes,
    mainEdges,
    keystones,
    classStartSet,
    bounds: { minX, maxX, minY, maxY },
  };
}

async function tlEnsureFullGraph() {
  if (TIMELESS_STATE.fullGraph && TIMELESS_STATE.fullGraph.lang === ACTIVE_LANG) {
    return TIMELESS_STATE.fullGraph;
  }
  if (typeof TREE !== "undefined" && TREE.loaded && TREE.nodes && Object.keys(TREE.nodes).length) {
    TIMELESS_STATE.fullGraph = tlPrepareFullGraph({
      nodes: TREE.nodes,
      edges: TREE.edges || [],
      group_centers: TREE.groupCenters || {},
      class_starts: TREE.classStarts || {},
    });
    return TIMELESS_STATE.fullGraph;
  }
  if (typeof BD_CARDS !== "undefined" && BD_CARDS.graph && BD_CARDS.graph.nodes) {
    TIMELESS_STATE.fullGraph = tlPrepareFullGraph(BD_CARDS.graph);
    return TIMELESS_STATE.fullGraph;
  }
  if (TIMELESS_STATE.fullGraphPromise) return TIMELESS_STATE.fullGraphPromise;
  TIMELESS_STATE.fullGraphPromise = getCatalogJson("/api/passive_graph")
    .then((graph) => {
      TIMELESS_STATE.fullGraph = tlPrepareFullGraph(graph);
      return TIMELESS_STATE.fullGraph;
    })
    .catch((err) => {
      console.warn("timeless fullGraph load failed:", err);
      return null;
    })
    .finally(() => {
      TIMELESS_STATE.fullGraphPromise = null;
    });
  return TIMELESS_STATE.fullGraphPromise;
}

function tlOpenSocketPicker() {
  TIMELESS_STATE.pickerOpen = true;
  TIMELESS_STATE.pickerHoverId = null;
  TIMELESS_STATE.pickerView = null;
  renderTimelessSocketPicker();
}

function tlCloseSocketPicker() {
  TIMELESS_STATE.pickerOpen = false;
  TIMELESS_STATE.pickerHoverId = null;
  if (TIMELESS_STATE._pickerKeyHandler) {
    window.removeEventListener("keydown", TIMELESS_STATE._pickerKeyHandler);
    TIMELESS_STATE._pickerKeyHandler = null;
  }
  if (TIMELESS_STATE._pickerResizeObs) {
    TIMELESS_STATE._pickerResizeObs.disconnect();
    TIMELESS_STATE._pickerResizeObs = null;
  }
  if (TIMELESS_STATE._pickerResizeRaf) {
    cancelAnimationFrame(TIMELESS_STATE._pickerResizeRaf);
    TIMELESS_STATE._pickerResizeRaf = 0;
  }
  const el = document.getElementById("tl-picker-overlay");
  if (el) el.remove();
}

function tlResetPickerView() {
  TIMELESS_STATE.pickerView = null;
  drawTimelessSocketPicker();
}

function renderTimelessSocketPicker() {
  const old = document.getElementById("tl-picker-overlay");
  if (old) old.remove();
  if (TIMELESS_STATE._pickerKeyHandler) {
    window.removeEventListener("keydown", TIMELESS_STATE._pickerKeyHandler);
    TIMELESS_STATE._pickerKeyHandler = null;
  }
  const data = TIMELESS_STATE.data;
  if (!TIMELESS_STATE.pickerOpen || !data) return;
  const t = tlText();
  const overlay = document.createElement("div");
  overlay.id = "tl-picker-overlay";
  overlay.className = "tl-picker-overlay";
  overlay.onclick = (e) => { if (e.target === overlay) tlCloseSocketPicker(); };
  overlay.innerHTML = `
    <div class="tl-picker-modal" role="dialog" aria-modal="true">
      <div class="tl-picker-head">
        <span class="tl-col-title">${escHtml(t.pickerTitle)}</span>
        <div style="display:flex;align-items:center;gap:6px">
          <button type="button" class="tl-ghost-btn" onclick="tlResetPickerView()">${escHtml(t.pickerReset)}</button>
          <button type="button" class="tl-ghost-btn" onclick="tlCloseSocketPicker()">✕</button>
        </div>
      </div>
      <div class="tl-picker-body" id="tl-picker-body">
        <canvas id="tl-picker-canvas"></canvas>
        <div class="tl-picker-tip" id="tl-picker-tip"></div>
      </div>
      <div class="tl-picker-foot">
        <span class="tl-picker-legend">
          <span class="tl-leg-dot cyan"></span><span>${ACTIVE_LANG === "us" ? "Current" : zhLabel("当前", "當前")}</span>
          <span class="tl-leg-dot gold"></span><span>${ACTIVE_LANG === "us" ? "High-Yield (≥14 / ≥180T)" : zhLabel("高产槽位 (≥14大点/高贡品)", "高產槽位 (≥14大點/高貢品)")}</span>
          <span class="tl-leg-dot blue"></span><span>${ACTIVE_LANG === "us" ? "Jewel Socket" : zhLabel("其他珠宝槽", "其他珠寶槽")}</span>
        </span>
        <span>${ACTIVE_LANG === "us" ? "Scroll to zoom · Drag to pan · Esc to close" : zhLabel("滚轮缩放 · 拖拽平移 · Esc 关闭", "滾輪縮放 · 拖拽平移 · Esc 關閉")}</span>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  TIMELESS_STATE._pickerKeyHandler = (ev) => {
    if (ev.key === "Escape" && TIMELESS_STATE.pickerOpen) {
      ev.preventDefault();
      tlCloseSocketPicker();
    }
  };
  window.addEventListener("keydown", TIMELESS_STATE._pickerKeyHandler);

  bindTimelessSocketPickerEvents();
  if (TIMELESS_STATE._pickerResizeObs) {
    TIMELESS_STATE._pickerResizeObs.disconnect();
    TIMELESS_STATE._pickerResizeObs = null;
  }
  const pickerBody = document.getElementById("tl-picker-body");
  if (pickerBody && typeof ResizeObserver !== "undefined") {
    TIMELESS_STATE._pickerResizeObs = new ResizeObserver(() => {
      if (TIMELESS_STATE._pickerResizeRaf) cancelAnimationFrame(TIMELESS_STATE._pickerResizeRaf);
      TIMELESS_STATE._pickerResizeRaf = requestAnimationFrame(() => {
        TIMELESS_STATE._pickerResizeRaf = 0;
        if (TIMELESS_STATE.pickerOpen) drawTimelessSocketPicker();
      });
    });
    TIMELESS_STATE._pickerResizeObs.observe(pickerBody);
  }
  tlBindWindowResize();
  drawTimelessSocketPicker();
  if (!TIMELESS_STATE.fullGraph || TIMELESS_STATE.fullGraph.lang !== ACTIVE_LANG) {
    tlEnsureFullGraph().then((fg) => {
      if (fg && TIMELESS_STATE.pickerOpen) {
        TIMELESS_STATE.pickerView = null;
        drawTimelessSocketPicker();
      }
    });
  }
}

function tlBindWindowResize() {
  if (TIMELESS_STATE._winResizeBound) return;
  TIMELESS_STATE._winResizeBound = true;
  window.addEventListener("resize", () => {
    if (TIMELESS_STATE.pickerOpen) {
      if (TIMELESS_STATE._pickerResizeRaf) cancelAnimationFrame(TIMELESS_STATE._pickerResizeRaf);
      TIMELESS_STATE._pickerResizeRaf = requestAnimationFrame(() => {
        TIMELESS_STATE._pickerResizeRaf = 0;
        if (TIMELESS_STATE.pickerOpen) drawTimelessSocketPicker();
      });
    }
    if (TIMELESS_STATE._lastMiniSk && document.getElementById("tl-canvas")) {
      if (TIMELESS_STATE._miniResizeRaf) cancelAnimationFrame(TIMELESS_STATE._miniResizeRaf);
      TIMELESS_STATE._miniResizeRaf = requestAnimationFrame(() => {
        TIMELESS_STATE._miniResizeRaf = 0;
        if (TIMELESS_STATE._lastMiniSk) {
          drawTimelessMiniTree(TIMELESS_STATE._lastMiniSk, TIMELESS_STATE._lastMiniEval);
        }
      });
    }
  });
}

function tlGetPickerView(w, h) {
  const fg = TIMELESS_STATE.fullGraph;
  const sockets = TIMELESS_STATE.data?.sockets || [];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  if (fg && fg.bounds && isFinite(fg.bounds.minX)) {
    ({ minX, maxX, minY, maxY } = fg.bounds);
  } else {
    for (const s of sockets) {
      if (s.x < minX) minX = s.x;
      if (s.x > maxX) maxX = s.x;
      if (s.y < minY) minY = s.y;
      if (s.y > maxY) maxY = s.y;
    }
  }
  const pad = Math.min(44, Math.max(24, Math.min(w, h) * 0.08));
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const baseScale = Math.max(1e-6, Math.min((w - pad * 2) / spanX, (h - pad * 2) / spanY));
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;
  if (!TIMELESS_STATE.pickerView) {
    TIMELESS_STATE.pickerView = {
      scale: baseScale,
      baseScale,
      tx: w / 2 - midX * baseScale,
      ty: h / 2 - midY * baseScale,
      midX,
      midY,
      spanX,
      spanY,
      lastW: w,
      lastH: h,
      userMoved: false,
      dragging: false,
      moved: false,
      lx: 0,
      ly: 0,
    };
  } else {
    const pv = TIMELESS_STATE.pickerView;
    const sizeChanged = pv.lastW !== w || pv.lastH !== h;
    pv.baseScale = baseScale;
    pv.midX = midX;
    pv.midY = midY;
    pv.spanX = spanX;
    pv.spanY = spanY;
    if (sizeChanged) {
      if (!pv.userMoved) {
        pv.scale = baseScale;
        pv.tx = w / 2 - midX * baseScale;
        pv.ty = h / 2 - midY * baseScale;
      } else {
        pv.tx += (w - pv.lastW) / 2;
        pv.ty += (h - pv.lastH) / 2;
      }
      pv.lastW = w;
      pv.lastH = h;
    }
  }
  return TIMELESS_STATE.pickerView;
}

function tlAddPickerArcOrLine(path, a, b, groupCenters, pv) {
  const x1 = a.x * pv.scale + pv.tx;
  const y1 = a.y * pv.scale + pv.ty;
  const x2 = b.x * pv.scale + pv.tx;
  const y2 = b.y * pv.scale + pv.ty;
  if (a.g && a.g === b.g && a.o === b.o && a.o > 0) {
    const c = groupCenters[a.g];
    if (c) {
      const cx = c[0] * pv.scale + pv.tx;
      const cy = c[1] * pv.scale + pv.ty;
      const r = Math.hypot(x1 - cx, y1 - cy);
      if (r > 1.8) {
        const a1 = Math.atan2(y1 - cy, x1 - cx);
        const a2 = Math.atan2(y2 - cy, x2 - cx);
        let delta = a2 - a1;
        while (delta > Math.PI) delta -= Math.PI * 2;
        while (delta < -Math.PI) delta += Math.PI * 2;
        path.moveTo(x1, y1);
        path.arc(cx, cy, r, a1, a1 + delta, delta < 0);
        return;
      }
    }
  }
  path.moveTo(x1, y1);
  path.lineTo(x2, y2);
}

function drawTimelessSocketPicker() {
  const canvas = document.getElementById("tl-picker-canvas");
  const body = document.getElementById("tl-picker-body");
  const sockets = TIMELESS_STATE.data?.sockets || [];
  if (!canvas || !body || !sockets.length) return;

  const rect = canvas.getBoundingClientRect();
  const w = rect.width;
  const h = rect.height;
  if (w < 2 || h < 2) return;
  const dpr = window.devicePixelRatio || 1;
  const bw = Math.max(1, Math.round(w * dpr));
  const bh = Math.max(1, Math.round(h * dpr));
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(bw / w, 0, 0, bh / h, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const pv = tlGetPickerView(w, h);
  const toScr = (x, y) => [x * pv.scale + pv.tx, y * pv.scale + pv.ty];
  const fg = TIMELESS_STATE.fullGraph;
  const socketIdSet = new Set(sockets.map(s => String(s.id)));

  // 1. Subtle directional zone labels placed cleanly outside the outer sockets
  ctx.save();
  const [treeCx, treeCy] = toScr(pv.midX, pv.midY);
  const outerRx = pv.spanX * 0.565 * pv.scale;
  const outerRy = pv.spanY * 0.565 * pv.scale;
  const labels = ACTIVE_LANG === "us"
    ? [[0, -1, "12h Int"], [0.92, -0.52, "2h Int/Dex"], [0.92, 0.52, "4h Dex"], [0, 1, "6h Str/Dex"], [-0.92, 0.52, "8h Str"], [-0.92, -0.52, "10h Str/Int"]]
    : (ACTIVE_LANG === "tw"
      ? [[0, -1, "12點 智慧"], [0.92, -0.52, "2點 智敏"], [0.92, 0.52, "4點 敏捷"], [0, 1, "6點 力敏"], [-0.92, 0.52, "8點 力量"], [-0.92, -0.52, "10點 力智"]]
      : [[0, -1, "12点 智慧"], [0.92, -0.52, "2点 智敏"], [0.92, 0.52, "4点 敏捷"], [0, 1, "6点 力敏"], [-0.92, 0.52, "8点 力量"], [-0.92, -0.52, "10点 力智"]]);
  ctx.fillStyle = "rgba(228, 189, 129, 0.52)";
  ctx.font = "11px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const [dx, dy, txt] of labels) {
    const lx = Math.max(38, Math.min(w - 38, treeCx + dx * outerRx));
    const ly = Math.max(14, Math.min(h - 14, treeCy + dy * outerRy));
    ctx.fillText(txt, lx, ly);
  }
  ctx.restore();

  // 2. Full passive tree faded backdrop (subtle edges + faded small/notable/keystone nodes)
  if (fg) {
    ctx.save();
    const edgePath = new Path2D();
    for (const [na, nb] of fg.mainEdges) {
      tlAddPickerArcOrLine(edgePath, na, nb, fg.groupCenters, pv);
    }
    ctx.strokeStyle = "rgba(155, 168, 194, 0.13)";
    ctx.lineWidth = Math.max(0.65, Math.min(1.35, 22 * pv.scale));
    ctx.stroke(edgePath);

    const smallPath = new Path2D();
    const notablePath = new Path2D();
    const keystonePath = new Path2D();
    const rSmall = Math.max(0.95, Math.min(2.6, 36 * pv.scale));
    const rNotable = Math.max(1.7, Math.min(4.2, 64 * pv.scale));
    const rKeystone = Math.max(2.7, Math.min(6.0, 96 * pv.scale));

    for (const n of fg.mainNodes) {
      const nid = String(n.id);
      if (socketIdSet.has(nid)) continue;
      const [nx, ny] = toScr(n.x, n.y);
      if (nx < -12 || nx > w + 12 || ny < -12 || ny > h + 12) continue;
      const isKs = !!(n.kb || n.ks || n.t === "关键天赋" || n.t === "關鍵天賦" || n.t === "Keystone");
      const isNb = !!(n.nb || n.t === "核心天赋" || n.t === "核心天賦" || n.t === "Notable");
      if (isKs) {
        keystonePath.moveTo(nx + rKeystone, ny);
        keystonePath.arc(nx, ny, rKeystone, 0, Math.PI * 2);
      } else if (isNb) {
        notablePath.moveTo(nx + rNotable, ny);
        notablePath.arc(nx, ny, rNotable, 0, Math.PI * 2);
      } else {
        smallPath.moveTo(nx + rSmall, ny);
        smallPath.arc(nx, ny, rSmall, 0, Math.PI * 2);
      }
    }

    ctx.fillStyle = "rgba(148, 160, 184, 0.21)";
    ctx.fill(smallPath);

    ctx.fillStyle = "rgba(174, 154, 122, 0.22)";
    ctx.fill(notablePath);
    ctx.strokeStyle = "rgba(212, 184, 134, 0.22)";
    ctx.lineWidth = 0.75;
    ctx.stroke(notablePath);

    ctx.fillStyle = "rgba(186, 148, 96, 0.25)";
    ctx.fill(keystonePath);
    ctx.strokeStyle = "rgba(228, 189, 129, 0.36)";
    ctx.lineWidth = 1.0;
    ctx.stroke(keystonePath);
    ctx.restore();
  } else {
    // Brief fallback while /api/passive_graph is still fetching
    ctx.save();
    ctx.fillStyle = "rgba(160, 159, 167, 0.16)";
    for (const nd of Object.values(TIMELESS_STATE.data.nodes || {})) {
      const [nx, ny] = toScr(nd.x, nd.y);
      ctx.fillRect(nx - 1, ny - 1, 2, 2);
    }
    ctx.restore();
  }

  // 3. Radius preview (1200 Very Large) for current socket and hovered socket
  const radiusPx = 1200 * pv.scale;
  const activeSk = TIMELESS_STATE.socketById[TIMELESS_STATE.activeSocketId];
  const hoverSk = TIMELESS_STATE.pickerHoverId ? TIMELESS_STATE.socketById[TIMELESS_STATE.pickerHoverId] : null;
  const drawRadiusRing = (skObj, fillColor, strokeColor, dashed) => {
    if (!skObj) return;
    const [rx, ry] = toScr(skObj.x, skObj.y);
    ctx.save();
    ctx.beginPath();
    ctx.arc(rx, ry, radiusPx, 0, Math.PI * 2);
    ctx.fillStyle = fillColor;
    ctx.fill();
    if (dashed) ctx.setLineDash([4, 4]);
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 1.25;
    ctx.stroke();
    ctx.restore();

    // Softly illuminate the notables covered by this socket
    const nodesMap = TIMELESS_STATE.data?.nodes || {};
    ctx.save();
    ctx.fillStyle = strokeColor;
    for (const nid of skObj.notables || []) {
      const nd = nodesMap[String(nid)];
      if (!nd) continue;
      const [nx, ny] = toScr(nd.x, nd.y);
      ctx.beginPath();
      ctx.arc(nx, ny, Math.max(2.3, Math.min(4.8, 72 * pv.scale)), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  };
  drawRadiusRing(activeSk, "rgba(123, 227, 219, 0.05)", "rgba(123, 227, 219, 0.34)", true);
  if (hoverSk && hoverSk.id !== activeSk?.id) {
    drawRadiusRing(hoverSk, "rgba(237, 204, 150, 0.07)", "rgba(237, 204, 150, 0.62)", false);
  }

  // 4. Prominently highlight ALL 60 jewel sockets on top of the faded passive tree
  const fitFactor = Math.max(0.78, Math.min(1, Math.min(w, h) / 560));
  const zoomBoost = Math.max(1, Math.min(1.45, Math.sqrt(pv.scale / pv.baseScale))) * fitFactor;
  const dots = [];
  // Draw regular sockets first, then high-yield, then active/hovered so important ones sit on top
  const ordered = [...sockets].sort((a, b) => {
    const score = (s) => (s.id === TIMELESS_STATE.pickerHoverId ? 3 : (s.id === TIMELESS_STATE.activeSocketId ? 2 : ((s.notables.length >= 14 || s.maxBaseTribute >= 180) ? 1 : 0)));
    return score(a) - score(b);
  });

  for (const s of ordered) {
    const [sx, sy] = toScr(s.x, s.y);
    const isAct = s.id === TIMELESS_STATE.activeSocketId;
    const isHov = s.id === TIMELESS_STATE.pickerHoverId;
    const isHigh = s.notables.length >= 14 || s.maxBaseTribute >= 180;
    const baseR = isAct ? 10 : (isHigh ? 8.4 : 7.0);
    const r = (baseR + (isHov ? 1.5 : 0)) * zoomBoost;

    if (sx < -24 || sx > w + 24 || sy < -24 || sy > h + 24) {
      dots.push({ s, x: sx, y: sy, r: r + 5 });
      continue;
    }

    // Dark isolation halo so faint tree lines never obscure the socket marker
    ctx.beginPath();
    ctx.arc(sx, sy, r + 2.4, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(10, 11, 15, 0.88)";
    ctx.fill();

    // Outer glow for EVERY jewel socket
    ctx.beginPath();
    ctx.arc(sx, sy, r + (isAct || isHov ? 6.5 : 4.2), 0, Math.PI * 2);
    ctx.fillStyle = isAct
      ? "rgba(123, 227, 219, 0.28)"
      : (isHov
        ? "rgba(248, 220, 160, 0.32)"
        : (isHigh ? "rgba(228, 189, 129, 0.22)" : "rgba(130, 192, 255, 0.17)"));
    ctx.fill();

    // Socket body + crisp border
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fillStyle = isAct ? "#17645e" : (isHigh ? "#4f3a1c" : "#1d2c44");
    ctx.fill();
    ctx.strokeStyle = isAct
      ? "#7be3db"
      : (isHov ? "#fff1cf" : (isHigh ? "#f2d298" : "#89c4ff"));
    ctx.lineWidth = isAct || isHov ? 2.4 : (isHigh ? 2.0 : 1.7);
    ctx.stroke();

    // Notable count inside every jewel socket
    ctx.fillStyle = isAct ? "#ffffff" : (isHigh ? "#ffe8be" : "#dceeff");
    ctx.font = `bold ${Math.round((isAct ? 9.5 : 8.5) * zoomBoost)}px sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(s.notables.length), sx, sy + 0.5);

    dots.push({ s, x: sx, y: sy, r: Math.max(11, r + 4) });
  }
  TIMELESS_STATE.pickerDots = dots;
}

function bindTimelessSocketPickerEvents() {
  const canvas = document.getElementById("tl-picker-canvas");
  const tip = document.getElementById("tl-picker-tip");
  if (!canvas || !tip) return;

  const hitDot = (ev) => {
    const rct = canvas.getBoundingClientRect();
    const mx = ev.clientX - rct.left;
    const my = ev.clientY - rct.top;
    let best = null, bestD = Infinity;
    for (const d of TIMELESS_STATE.pickerDots || []) {
      const dist = Math.hypot(mx - d.x, my - d.y);
      if (dist <= d.r && dist < bestD) { best = d; bestD = dist; }
    }
    return { best, mx, my, w: rct.width, h: rct.height };
  };

  const hitKeystone = (mx, my) => {
    const fg = TIMELESS_STATE.fullGraph;
    const pv = TIMELESS_STATE.pickerView;
    if (!fg || !pv) return null;
    let best = null, bestD = 12;
    for (const ks of fg.keystones || []) {
      const kx = ks.x * pv.scale + pv.tx;
      const ky = ks.y * pv.scale + pv.ty;
      const d = Math.hypot(mx - kx, my - ky);
      if (d < bestD) { best = ks; bestD = d; }
    }
    return best;
  };

  canvas.onwheel = (ev) => {
    ev.preventDefault();
    const pv = TIMELESS_STATE.pickerView;
    if (!pv) return;
    const rct = canvas.getBoundingClientRect();
    const mx = ev.clientX - rct.left;
    const my = ev.clientY - rct.top;
    const factor = ev.deltaY < 0 ? 1.18 : 1 / 1.18;
    const ns = Math.max(pv.baseScale * 0.85, Math.min(pv.baseScale * 4.5, pv.scale * factor));
    const ratio = ns / pv.scale;
    pv.tx = mx - (mx - pv.tx) * ratio;
    pv.ty = my - (my - pv.ty) * ratio;
    pv.scale = ns;
    pv.userMoved = true;
    drawTimelessSocketPicker();
  };

  canvas.onmousedown = (ev) => {
    const pv = TIMELESS_STATE.pickerView;
    if (!pv) return;
    pv.dragging = true;
    pv.moved = false;
    pv.lx = ev.clientX;
    pv.ly = ev.clientY;
    canvas.style.cursor = "grabbing";
  };

  const stopDrag = () => {
    if (TIMELESS_STATE.pickerView) TIMELESS_STATE.pickerView.dragging = false;
    if (canvas) canvas.style.cursor = "grab";
  };
  canvas.onmouseup = stopDrag;
  canvas.ondblclick = () => tlResetPickerView();

  canvas.onmousemove = (ev) => {
    const pv = TIMELESS_STATE.pickerView;
    if (pv && pv.dragging) {
      const dx = ev.clientX - pv.lx;
      const dy = ev.clientY - pv.ly;
      if (Math.hypot(dx, dy) > 4) pv.moved = true;
      pv.tx += dx;
      pv.ty += dy;
      pv.userMoved = true;
      pv.lx = ev.clientX;
      pv.ly = ev.clientY;
      tip.style.display = "none";
      drawTimelessSocketPicker();
      return;
    }

    const { best, mx, my, w: cw, h: ch } = hitDot(ev);
    const nextHoverId = best ? best.s.id : null;
    if (TIMELESS_STATE.pickerHoverId !== nextHoverId) {
      TIMELESS_STATE.pickerHoverId = nextHoverId;
      drawTimelessSocketPicker();
    }

    if (best) {
      canvas.style.cursor = "pointer";
      const s = best.s;
      tip.innerHTML = `<strong style="color:var(--gold-strong)">${escHtml(s.nearest)}</strong> · ${s.clock}${ACTIVE_LANG === "us" ? "h" : "点"} · ${escHtml(s.zone)}<br/><span style="color:#8ee7df">${s.notables.length} ${ACTIVE_LANG === "us" ? "Notables" : zhLabel("核心大点", "核心大點")}</span> · ${ACTIVE_LANG === "us" ? "Max Tribute" : zhLabel("贡品上限", "貢品上限")} ${s.maxBaseTribute}`;
      tip.style.display = "block";
      const tx = mx + 14 + tip.offsetWidth > cw ? Math.max(6, mx - tip.offsetWidth - 12) : mx + 14;
      const ty = my + 12 + tip.offsetHeight > ch ? Math.max(6, ch - tip.offsetHeight - 8) : my + 12;
      tip.style.left = tx + "px";
      tip.style.top = ty + "px";
      return;
    }

    const ks = hitKeystone(mx, my);
    if (ks && ks.n) {
      canvas.style.cursor = "grab";
      tip.innerHTML = `<span style="color:rgba(228,189,129,0.9)">${escHtml(ks.n)}</span> <span style="color:var(--muted)">· ${ACTIVE_LANG === "us" ? "Keystone" : zhLabel("基石", "基石")}</span>`;
      tip.style.display = "block";
      const tx = mx + 14 + tip.offsetWidth > cw ? Math.max(6, mx - tip.offsetWidth - 12) : mx + 14;
      const ty = my + 12 + tip.offsetHeight > ch ? Math.max(6, ch - tip.offsetHeight - 8) : my + 12;
      tip.style.left = tx + "px";
      tip.style.top = ty + "px";
      return;
    }

    tip.style.display = "none";
    canvas.style.cursor = "grab";
  };

  canvas.onmouseleave = () => {
    if (TIMELESS_STATE.pickerView) TIMELESS_STATE.pickerView.dragging = false;
    tip.style.display = "none";
    if (TIMELESS_STATE.pickerHoverId !== null) {
      TIMELESS_STATE.pickerHoverId = null;
      drawTimelessSocketPicker();
    }
  };

  canvas.onclick = (ev) => {
    if (TIMELESS_STATE.pickerView && TIMELESS_STATE.pickerView.moved) {
      TIMELESS_STATE.pickerView.moved = false;
      return;
    }
    const { best } = hitDot(ev);
    if (best) {
      tlCloseSocketPicker();
      tlSelectSocket(best.s.id);
    }
  };
}

function tlToggleTarget(lid) {
  if (TIMELESS_STATE.selected[lid] !== undefined) {
    delete TIMELESS_STATE.selected[lid];
  } else {
    if (Object.keys(TIMELESS_STATE.selected).length >= 6) return;
    TIMELESS_STATE.selected[lid] = 1;
  }
  renderTimelessLeft();
}

function tlStepTarget(lid, delta, ev) {
  if (ev) ev.stopPropagation();
  const cur = Number(TIMELESS_STATE.selected[lid] || 0);
  TIMELESS_STATE.selected[lid] = Math.max(0, Math.min(8, cur + delta));
  renderTimelessLeft();
}

function tlRemoveTarget(lid, ev) {
  if (ev) ev.stopPropagation();
  delete TIMELESS_STATE.selected[lid];
  renderTimelessLeft();
}

function tlApplyPreset(presetId) {
  const presets = TIMELESS_STATE.data?.presets?.[String(TIMELESS_STATE.jewelType)] || [];
  const p = presets.find(x => x.id === presetId);
  if (!p) return;
  TIMELESS_STATE.selected = {};
  p.ids.forEach((lid, idx) => {
    TIMELESS_STATE.selected[lid] = idx === 0 && p.ids.length === 1 ? p.minTotal : 0;
  });
  TIMELESS_STATE.minTotal = p.minTotal;
  tlRunSearch();
}

function tlPickResult(index) {
  const item = TIMELESS_STATE.results[index];
  if (!item) return;
  TIMELESS_STATE.activeSeed = item.seed;
  TIMELESS_STATE.activeSocketId = item.socketId;
  TIMELESS_STATE.activeEquiv = item.equivSeeds;
  TIMELESS_STATE.inspectSeedInput = String(item.seed);
  renderTimelessLeft();
  renderTimelessRight();
}

function tlPickEquivSeed(seed, socketId, ev) {
  if (ev) ev.stopPropagation();
  TIMELESS_STATE.activeSeed = Number(seed);
  TIMELESS_STATE.activeSocketId = Number(socketId);
  TIMELESS_STATE.inspectSeedInput = String(seed);
  renderTimelessRight();
}

function tlInspectApply() {
  const inp = document.getElementById("tl-seed-input");
  const jinfo = tlCurrentJewel();
  let v = Number(inp ? inp.value : TIMELESS_STATE.inspectSeedInput);
  if (!Number.isFinite(v)) v = jinfo.seedMin;
  v = Math.max(jinfo.seedMin, Math.min(jinfo.seedMax, Math.round(v)));
  TIMELESS_STATE.activeSeed = v;
  TIMELESS_STATE.activeSocketId = TIMELESS_STATE.socketId;
  TIMELESS_STATE.activeEquiv = [v];
  TIMELESS_STATE.inspectSeedInput = String(v);
  renderTimelessPanel();
}

function tlRandomSeed() {
  const jinfo = tlCurrentJewel();
  const v = jinfo.seedMin + Math.floor(Math.random() * (jinfo.seedMax - jinfo.seedMin + 1));
  TIMELESS_STATE.activeSeed = v;
  TIMELESS_STATE.activeSocketId = TIMELESS_STATE.socketId;
  TIMELESS_STATE.activeEquiv = [v];
  TIMELESS_STATE.inspectSeedInput = String(v);
  renderTimelessPanel();
}

function tlStepSeed(delta) {
  const jinfo = tlCurrentJewel();
  const v = Math.max(jinfo.seedMin, Math.min(jinfo.seedMax, TIMELESS_STATE.activeSeed + delta));
  TIMELESS_STATE.activeSeed = v;
  TIMELESS_STATE.activeSocketId = TIMELESS_STATE.socketId;
  TIMELESS_STATE.activeEquiv = [v];
  TIMELESS_STATE.inspectSeedInput = String(v);
  renderTimelessPanel();
}

function tlSetAllNotables(includeAll) {
  const sk = TIMELESS_STATE.socketById[TIMELESS_STATE.activeSocketId];
  if (!sk) return;
  const ex = tlExcludedSet(sk.id);
  ex.clear();
  if (!includeAll) {
    sk.notables.forEach(nid => ex.add(nid));
  }
  renderTimelessRight();
}

async function tlCopySeed(seed, ev) {
  if (ev) ev.stopPropagation();
  try {
    await navigator.clipboard.writeText(String(seed));
    if (typeof showToast === "function") showToast(`${tlText().copied}: ${seed}`);
  } catch (_) {}
}

function tlTradeServerInfo(srvKey) {
  const servers = TIMELESS_STATE.data?.tradeServers || [];
  return servers.find(s => s.key === srvKey) || servers[0] || {
    key: "intl",
    label: "Intl",
    defaultLeague: "Conquerors of Wraeclast",
    leagues: TIMELESS_STATE.data?.leagues || ["Conquerors of Wraeclast"],
  };
}

function tlInitTradePrefs(data) {
  const servers = data?.tradeServers || [];
  const validKeys = new Set(servers.map(s => s.key));
  let savedSrv = "";
  try { savedSrv = localStorage.getItem("p2f.timeless.tradeServer") || ""; } catch (_) {}
  const defaultSrv = ACTIVE_LANG === "us" ? "intl" : (ACTIVE_LANG === "tw" ? "tw" : "cn");
  const srvKey = validKeys.has(savedSrv) ? savedSrv : (validKeys.has(defaultSrv) ? defaultSrv : (servers[0]?.key || "intl"));
  TIMELESS_STATE.tradeServer = srvKey;
  const info = tlTradeServerInfo(srvKey);
  let savedLg = "";
  try { savedLg = localStorage.getItem(`p2f.timeless.tradeLeague.${srvKey}`) || ""; } catch (_) {}
  TIMELESS_STATE.league = info.leagues.includes(savedLg) ? savedLg : info.defaultLeague;
}

function tlSetTradeServer(srvKey) {
  const info = tlTradeServerInfo(srvKey);
  TIMELESS_STATE.tradeServer = info.key;
  let savedLg = "";
  try {
    localStorage.setItem("p2f.timeless.tradeServer", info.key);
    savedLg = localStorage.getItem(`p2f.timeless.tradeLeague.${info.key}`) || "";
  } catch (_) {}
  TIMELESS_STATE.league = info.leagues.includes(savedLg) ? savedLg : info.defaultLeague;
  renderTimelessRight();
}

function tlSetTradeLeague(lg) {
  TIMELESS_STATE.league = lg;
  try {
    localStorage.setItem(`p2f.timeless.tradeLeague.${TIMELESS_STATE.tradeServer}`, lg);
  } catch (_) {}
}

async function tlOpenTrade(useEquiv) {
  const seeds = useEquiv && TIMELESS_STATE.activeEquiv?.length
    ? TIMELESS_STATE.activeEquiv.slice(0, 4)
    : [TIMELESS_STATE.activeSeed];
  try {
    const resp = await fetch("/api/timeless/trade_url", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jewelType: TIMELESS_STATE.jewelType,
        seeds,
        conqueror: TIMELESS_STATE.conqueror,
        server: TIMELESS_STATE.tradeServer || "intl",
        league: TIMELESS_STATE.league,
        buyoutOnly: TIMELESS_STATE.buyoutOnly,
      }),
    });
    const payload = await resp.json();
    if (payload.url) {
      window.open(payload.url, "_blank", "noopener,noreferrer");
    }
  } catch (err) {
    console.error("trade_url error", err);
  }
}

function tlLocateInMainTree() {
  const sid = String(TIMELESS_STATE.activeSocketId);
  switchLeftTab("tree");
  const focus = () => {
    if (typeof TREE !== "undefined" && TREE.loaded && TREE.nodes?.[sid]) {
      const nd = TREE.nodes[sid];
      if (typeof centerTreeOn === "function") {
        centerTreeOn(nd.x, nd.y, 0.28);
      } else {
        TREE.camX = nd.x;
        TREE.camY = nd.y;
        TREE.scale = Math.max(TREE.scale || 0.2, 0.25);
        if (typeof requestTreeRender === "function") requestTreeRender();
      }
    }
  };
  if (typeof TREE !== "undefined" && TREE.loaded) setTimeout(focus, 60);
  else setTimeout(focus, 600);
}

// ---------------- Rendering ----------------
function renderTimelessPanel() {
  const root = document.getElementById("view-timeless");
  const data = TIMELESS_STATE.data;
  if (!root || !data) return;
  const t = tlText();
  const isUndying = TIMELESS_STATE.jewelType === 7;
  const conqs = data.conquerors?.[String(TIMELESS_STATE.jewelType)] || [];
  const overrides = data.overrides || [];

  root.innerHTML = `
    <div class="tl-shell">
      <div class="tl-topbar">
        <div class="tl-seg">
          ${data.jewelTypes.map(j => `
            <button type="button" class="tl-seg-btn ${j.id === TIMELESS_STATE.jewelType ? "active" : ""}" onclick="tlSetJewelType(${j.id})">
              ${escHtml(j.name)} <span style="opacity:.68;font-size:10.5px">${j.seedMin}–${j.seedMax}</span>
            </button>
          `).join("")}
        </div>
        <div class="tl-seg">
          <button type="button" class="tl-seg-btn ${TIMELESS_STATE.mode === "search" ? "active" : ""}" onclick="tlSetMode('search')">${escHtml(t.modeSearch)}</button>
          <button type="button" class="tl-seg-btn ${TIMELESS_STATE.mode === "global" ? "active" : ""}" onclick="tlSetMode('global')">${escHtml(t.modeGlobal)}</button>
          <button type="button" class="tl-seg-btn ${TIMELESS_STATE.mode === "inspect" ? "active" : ""}" onclick="tlSetMode('inspect')">${escHtml(t.modeInspect)}</button>
        </div>
      </div>

      <div class="tl-controls-row" style="grid-template-columns:${isUndying ? "minmax(180px,1.6fr) minmax(130px,1fr) minmax(115px,0.85fr) minmax(115px,0.85fr)" : "minmax(220px,1.6fr) minmax(160px,1fr)"}">
        <div class="tl-field">
          <label>${escHtml(t.socketLabel)}</label>
          <div style="display:flex;gap:5px;align-items:center">
            <select id="tl-socket-sel" style="flex:1" onchange="tlSelectSocket(this.value)">
              ${data.sockets.map(s => `<option value="${s.id}" ${s.id === TIMELESS_STATE.activeSocketId ? "selected" : ""}>${escHtml(s.label)}</option>`).join("")}
            </select>
            <button type="button" class="tl-primary-btn" style="height:32px;padding:0 10px" onclick="tlOpenSocketPicker()">${escHtml(t.pickSocketBtn)}</button>
          </div>
        </div>
        <div class="tl-field">
          <label>${escHtml(t.conqLabel)}</label>
          <select id="tl-conq-sel" onchange="TIMELESS_STATE.conqueror=this.value;renderTimelessRight()">
            <option value="">${escHtml(t.anyConq)}</option>
            ${conqs.map(c => `<option value="${escAttr(c.key)}" ${c.key === TIMELESS_STATE.conqueror ? "selected" : ""}>${escHtml(c.name)} · ${escHtml(c.keystoneName)}</option>`).join("")}
          </select>
        </div>
        ${isUndying ? `
          <div class="tl-field">
            <label>${escHtml(t.ov1Label)}</label>
            <select onchange="TIMELESS_STATE.override1=this.value;if(!this.value)TIMELESS_STATE.override2='';renderTimelessPanel()">
              <option value="">${escHtml(t.noneOpt)}</option>
              ${overrides.map(oid => {
                const p = data.passives[oid] || { name: oid };
                return `<option value="${escAttr(oid)}" ${oid === TIMELESS_STATE.override1 ? "selected" : ""}>${escHtml(p.name)}</option>`;
              }).join("")}
            </select>
          </div>
          <div class="tl-field">
            <label>${escHtml(t.ov2Label)}</label>
            <select ${TIMELESS_STATE.override1 ? "" : "disabled"} onchange="TIMELESS_STATE.override2=this.value;renderTimelessRight()">
              <option value="">${escHtml(t.noneOpt)}</option>
              ${overrides.filter(oid => oid !== TIMELESS_STATE.override1).map(oid => {
                const p = data.passives[oid] || { name: oid };
                return `<option value="${escAttr(oid)}" ${oid === TIMELESS_STATE.override2 ? "selected" : ""}>${escHtml(p.name)}</option>`;
              }).join("")}
            </select>
          </div>
        ` : ""}
      </div>

      <div class="tl-main">
        <div class="tl-col" id="tl-left-col"></div>
        <div class="tl-col" id="tl-right-col"></div>
      </div>
    </div>
  `;
  renderTimelessLeft();
  renderTimelessRight();
}

function renderTimelessLeft() {
  const col = document.getElementById("tl-left-col");
  const data = TIMELESS_STATE.data;
  if (!col || !data) return;
  const t = tlText();
  const jinfo = tlCurrentJewel();

  if (TIMELESS_STATE.mode === "inspect") {
    const evalRes = tlEvalSocketSeed(TIMELESS_STATE.activeSocketId, TIMELESS_STATE.activeSeed, TIMELESS_STATE.jewelType);
    const sk = TIMELESS_STATE.socketById[TIMELESS_STATE.activeSocketId];
    const countsSorted = Object.entries(evalRes?.counts || {}).sort((a, b) => b[1] - a[1]);
    col.innerHTML = `
      <div class="tl-col-head">
        <span class="tl-col-title">${escHtml(t.modeInspect)}</span>
        <div style="display:flex;gap:4px">
          <button type="button" class="tl-ghost-btn" onclick="tlStepSeed(-1)">-1</button>
          <button type="button" class="tl-ghost-btn" onclick="tlStepSeed(1)">+1</button>
          <button type="button" class="tl-ghost-btn" onclick="tlRandomSeed()">${escHtml(t.randomSeed)}</button>
        </div>
      </div>
      <div class="tl-col-body">
        <div style="display:flex;gap:6px;align-items:end">
          <div class="tl-field" style="flex:1">
            <label>${escHtml(t.seedInputLabel)} (${jinfo.seedMin}–${jinfo.seedMax})</label>
            <input id="tl-seed-input" type="number" min="${jinfo.seedMin}" max="${jinfo.seedMax}" value="${escAttr(TIMELESS_STATE.inspectSeedInput)}" onkeydown="if(event.key==='Enter')tlInspectApply()" />
          </div>
          <button type="button" class="tl-primary-btn" style="height:32px" onclick="tlInspectApply()">${escHtml(t.applySeed)}</button>
        </div>
        <div class="tl-hit-badges">
          ${countsSorted.map(([lid, cnt]) => {
            const p = data.passives[lid] || { name: lid };
            const isOv = lid.startsWith("AbyssJewelHistoricOverrideNotable");
            return `<span class="tl-badge ${isOv ? "purple" : (cnt >= 2 ? "gold" : "")}">${escHtml(p.name)} ×${cnt}</span>`;
          }).join("")}
        </div>
        <div style="display:flex;flex-direction:column;gap:5px;margin-top:4px">
          ${(sk?.notables || []).map(nid => {
            const orig = data.nodes[String(nid)] || { name: `#${nid}`, stats: [] };
            const item = evalRes?.map.get(nid);
            const p = data.passives[item?.legionId] || { name: item?.legionId || "", stats: [] };
            return `
              <div class="tl-pool-card ${item?.isOverride ? "selected" : ""}" style="cursor:default">
                <div class="tl-pool-name">
                  <span style="color:${item?.isOverride ? "#d8b4fe" : "var(--gold-strong)"}">${escHtml(p.name)}</span>
                  <span style="color:var(--muted);font-weight:400;font-size:11px">← ${escHtml(orig.name)}</span>
                </div>
                <div class="tl-pool-stat">${(p.stats || []).map(s => escHtml(s)).join("<br/>")}</div>
              </div>
            `;
          }).join("")}
        </div>
      </div>
    `;
    return;
  }

  if (TIMELESS_STATE.subView === "results") {
    const pageSize = 25;
    const totalPages = Math.max(1, Math.ceil(TIMELESS_STATE.results.length / pageSize));
    const page = Math.min(TIMELESS_STATE.page, totalPages - 1);
    const slice = TIMELESS_STATE.results.slice(page * pageSize, (page + 1) * pageSize);

    col.innerHTML = `
      <div class="tl-col-head">
        <div style="display:flex;align-items:center;gap:6px">
          <button type="button" class="tl-ghost-btn" onclick="TIMELESS_STATE.subView='filter';renderTimelessLeft()">${escHtml(t.backFilter)}</button>
          <span class="tl-col-title">${escHtml(t.resultsTitle)}</span>
        </div>
        <span style="font-size:11px;color:var(--muted)">${TIMELESS_STATE.searchMs}ms · ${TIMELESS_STATE.totalMatched.toLocaleString()} (${TIMELESS_STATE.results.length})</span>
      </div>
      <div class="tl-col-body">
        ${TIMELESS_STATE.searching ? `
          <div class="tl-search-progress" id="tl-search-progress">
            <div class="tl-prog-row">
              <span class="tl-prog-text">${escHtml(t.searchingMsg)}… ${TIMELESS_STATE.searchDone}/${Math.max(1, TIMELESS_STATE.searchTotal)} ${escHtml(t.socketsUnit)} (${Math.round((TIMELESS_STATE.searchDone / Math.max(1, TIMELESS_STATE.searchTotal)) * 100)}%) · ${escHtml(t.matchedSoFar)} ${TIMELESS_STATE.searchFound.toLocaleString()}</span>
              <button type="button" class="tl-ghost-btn" onclick="tlCancelSearch()">${escHtml(t.cancelSearch)}</button>
            </div>
            <div class="tl-prog-track"><div class="tl-prog-fill" style="width:${Math.round((TIMELESS_STATE.searchDone / Math.max(1, TIMELESS_STATE.searchTotal)) * 100)}%"></div></div>
          </div>
        ` : ""}
        ${slice.length === 0 ? `<div class="tl-empty">${escHtml(t.noResults)}</div>` : slice.map((item, localIdx) => {
          const idx = page * pageSize + localIdx;
          const isAct = item.seed === TIMELESS_STATE.activeSeed && item.socketId === TIMELESS_STATE.activeSocketId;
          const sk = TIMELESS_STATE.socketById[item.socketId];
          return `
            <div class="tl-result-card ${isAct ? "active" : ""}" onclick="tlPickResult(${idx})">
              <div class="tl-res-top">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                  <span class="tl-seed-num">#${item.seed}</span>
                  <span class="tl-badge gold">${item.totalHits} ${escHtml(t.hitsUnit)}</span>
                  ${TIMELESS_STATE.mode === "global" && sk ? `<span style="font-size:11px;color:var(--muted)">${escHtml(sk.nearest)} (${sk.clock}h · ≤${sk.maxBaseTribute}T)</span>` : ""}
                </div>
                <button type="button" class="tl-ghost-btn" onclick="tlCopySeed(${item.seed}, event)">${escHtml(t.copySeed)}</button>
              </div>
              <div class="tl-hit-badges">
                ${Object.entries(item.counts).map(([lid, cnt]) => {
                  const p = data.passives[lid] || { name: lid };
                  return `<span class="tl-badge">${escHtml(p.name)} ×${cnt}</span>`;
                }).join("")}
              </div>
              ${item.equivSeeds.length > 1 ? `
                <div class="tl-equiv-box">
                  <span>+${item.equivSeeds.length} ${escHtml(t.equivSeeds)}:</span>
                  ${item.equivSeeds.slice(0, 8).map(s => `<span class="tl-equiv-chip" onclick="tlPickEquivSeed(${s}, ${item.socketId}, event)">${s}</span>`).join("")}
                  ${item.equivSeeds.length > 8 ? `<span>…</span>` : ""}
                </div>
              ` : ""}
            </div>
          `;
        }).join("")}
        ${totalPages > 1 ? `
          <div style="display:flex;justify-content:center;align-items:center;gap:8px;padding-top:4px">
            <button type="button" class="tl-ghost-btn" ${page <= 0 ? "disabled" : ""} onclick="TIMELESS_STATE.page=${page - 1};renderTimelessLeft()">‹</button>
            <span style="font-size:11.5px;color:var(--muted)">${page + 1} / ${totalPages}</span>
            <button type="button" class="tl-ghost-btn" ${page >= totalPages - 1 ? "disabled" : ""} onclick="TIMELESS_STATE.page=${page + 1};renderTimelessLeft()">›</button>
          </div>
        ` : ""}
      </div>
    `;
    return;
  }

  // Filter selection view
  const presets = data.presets?.[String(TIMELESS_STATE.jewelType)] || [];
  const pool = data.pools?.[String(TIMELESS_STATE.jewelType)] || [];
  const kw = (TIMELESS_STATE.filterKw || "").trim().toLowerCase();
  const kws = kw ? kw.split(/\s+/).filter(Boolean) : [];
  const filteredPool = pool.filter(entry => {
    if (!kws.length) return true;
    const p = data.passives[entry.id] || {};
    const blob = `${p.name || ""} ${p.nameEn || ""} ${(p.stats || []).join(" ")}`.toLowerCase();
    return kws.every(k => blob.includes(k));
  });
  const selKeys = Object.keys(TIMELESS_STATE.selected);

  col.innerHTML = `
    <div class="tl-col-head">
      <span class="tl-col-title">${escHtml(t.filterTitle)} (${selKeys.length}/6)</span>
      <div style="display:flex;gap:5px">
        ${TIMELESS_STATE.results.length ? `<button type="button" class="tl-ghost-btn" onclick="TIMELESS_STATE.subView='results';renderTimelessLeft()">${escHtml(t.resultsTitle)} (${TIMELESS_STATE.results.length})</button>` : ""}
        ${selKeys.length ? `<button type="button" class="tl-ghost-btn" onclick="TIMELESS_STATE.selected={};renderTimelessLeft()">${escHtml(t.clearSel)}</button>` : ""}
      </div>
    </div>
    <div class="tl-col-body">
      <div class="tl-presets">
        <span style="font-size:11px;color:var(--muted);align-self:center">${escHtml(t.presetsLabel)}</span>
        ${presets.map(p => `<button type="button" class="tl-preset-chip" onclick="tlApplyPreset('${escAttr(p.id)}')">${escHtml(p.label)}</button>`).join("")}
      </div>

      <div class="tl-selected-bar">
        ${selKeys.length === 0 ? `<span style="color:var(--muted)">${escHtml(t.selectedNone)}</span>` : selKeys.map(lid => {
          const p = data.passives[lid] || { name: lid };
          const mc = Number(TIMELESS_STATE.selected[lid] || 0);
          return `
            <span class="tl-sel-pill">
              <span>${escHtml(p.name)}</span>
              <button type="button" class="tl-step-btn" onclick="tlStepTarget('${escAttr(lid)}', -1, event)">-</button>
              <span style="min-width:22px;text-align:center;font-weight:600">${mc === 0 ? escHtml(t.anyCount) : mc + "+"}</span>
              <button type="button" class="tl-step-btn" onclick="tlStepTarget('${escAttr(lid)}', 1, event)">+</button>
              <button type="button" class="tl-del-btn" onclick="tlRemoveTarget('${escAttr(lid)}', event)">×</button>
            </span>
          `;
        }).join("")}
      </div>

      <div class="tl-action-bar">
        <input id="tl-pool-kw" type="text" value="${escAttr(TIMELESS_STATE.filterKw)}" placeholder="${escAttr(t.kwPh)}" oninput="TIMELESS_STATE.filterKw=this.value;tlRenderPoolCardsOnly()" style="flex:1;min-width:140px;height:30px;background:var(--bg-deep);border:1px solid var(--border);border-radius:6px;color:var(--text);font-size:12px;padding:0 8px" />
        <label class="tl-min-total">
          <span>${escHtml(t.minTotalLabel)}</span>
          <input type="number" min="1" max="17" value="${TIMELESS_STATE.minTotal}" onchange="TIMELESS_STATE.minTotal=Math.max(1,Number(this.value)||1)" />
        </label>
        <button type="button" class="tl-primary-btn" ${selKeys.length && !TIMELESS_STATE.searching ? "" : "disabled"} onclick="tlRunSearch()">
          ${escHtml(TIMELESS_STATE.searching ? `${t.searchingMsg}…` : (TIMELESS_STATE.mode === "global" ? t.runGlobal : t.runSearch))}
        </button>
      </div>
      ${TIMELESS_STATE.searching ? `
        <div class="tl-search-progress" id="tl-search-progress">
          <div class="tl-prog-row">
            <span class="tl-prog-text">${escHtml(t.searchingMsg)}… ${TIMELESS_STATE.searchDone}/${Math.max(1, TIMELESS_STATE.searchTotal)} ${escHtml(t.socketsUnit)} (${Math.round((TIMELESS_STATE.searchDone / Math.max(1, TIMELESS_STATE.searchTotal)) * 100)}%) · ${escHtml(t.matchedSoFar)} ${TIMELESS_STATE.searchFound.toLocaleString()}</span>
            <button type="button" class="tl-ghost-btn" onclick="tlCancelSearch()">${escHtml(t.cancelSearch)}</button>
          </div>
          <div class="tl-prog-track"><div class="tl-prog-fill" style="width:${Math.round((TIMELESS_STATE.searchDone / Math.max(1, TIMELESS_STATE.searchTotal)) * 100)}%"></div></div>
        </div>
      ` : ""}

      <div class="tl-pool-grid" id="tl-pool-grid">
        ${tlPoolCardsHtml(filteredPool)}
      </div>
    </div>
  `;
}

function tlPoolCardsHtml(list) {
  const data = TIMELESS_STATE.data;
  return list.map(entry => {
    const p = data.passives[entry.id] || { name: entry.id, stats: [] };
    const isSel = TIMELESS_STATE.selected[entry.id] !== undefined;
    return `
      <div class="tl-pool-card ${isSel ? "selected" : ""}" onclick="tlToggleTarget('${escAttr(entry.id)}')">
        <div class="tl-pool-name">
          <span>${escHtml(p.name)}</span>
          <span style="font-size:10px;color:var(--muted);font-weight:400">${entry.w}</span>
        </div>
        <div class="tl-pool-stat">${(p.stats || []).map(s => escHtml(s)).join("<br/>")}</div>
      </div>
    `;
  }).join("");
}

function tlRenderPoolCardsOnly() {
  const grid = document.getElementById("tl-pool-grid");
  const data = TIMELESS_STATE.data;
  if (!grid || !data) return;
  const pool = data.pools?.[String(TIMELESS_STATE.jewelType)] || [];
  const kw = (TIMELESS_STATE.filterKw || "").trim().toLowerCase();
  const kws = kw ? kw.split(/\s+/).filter(Boolean) : [];
  const filteredPool = pool.filter(entry => {
    if (!kws.length) return true;
    const p = data.passives[entry.id] || {};
    const blob = `${p.name || ""} ${p.nameEn || ""} ${(p.stats || []).join(" ")}`.toLowerCase();
    return kws.every(k => blob.includes(k));
  });
  grid.innerHTML = tlPoolCardsHtml(filteredPool);
}

function renderTimelessRight() {
  const col = document.getElementById("tl-right-col");
  const data = TIMELESS_STATE.data;
  if (!col || !data) return;
  const t = tlText();
  const sk = TIMELESS_STATE.socketById[TIMELESS_STATE.activeSocketId];
  if (!sk) return;

  const evalRes = tlEvalSocketSeed(sk.id, TIMELESS_STATE.activeSeed, TIMELESS_STATE.jewelType);
  const excluded = tlExcludedSet(sk.id);
  const simSmalls = tlSmallSet(sk.id);
  let simTribute = 0;
  for (const sm of sk.smalls || []) {
    if (simSmalls.has(sm.id)) simTribute += sm.a ? 3 : 5;
  }
  const incCount = sk.notables.filter(nid => !excluded.has(nid)).length;
  const equivCount = TIMELESS_STATE.activeEquiv?.length || 1;

  col.innerHTML = `
    <div class="tl-col-head">
      <div style="display:flex;align-items:center;gap:5px;min-width:0">
        <button type="button" class="tl-ghost-btn" title="上一个槽位" onclick="tlStepSocket(-1)">‹</button>
        <button type="button" class="tl-ghost-btn" style="color:var(--gold-strong);border-color:var(--gold-border)" onclick="tlOpenSocketPicker()">${escHtml(sk.nearest)} ▾</button>
        <button type="button" class="tl-ghost-btn" title="下一个槽位" onclick="tlStepSocket(1)">›</button>
        <span class="tl-seed-num">#${TIMELESS_STATE.activeSeed}</span>
      </div>
      <div style="display:flex;gap:5px;align-items:center">
        <button type="button" class="tl-ghost-btn" onclick="tlSetAllNotables(true)">${escHtml(t.allNotables)} (${incCount}/${sk.notables.length})</button>
        <button type="button" class="tl-ghost-btn" onclick="tlLocateInMainTree()">${escHtml(t.locateTree)}</button>
      </div>
    </div>

    <div class="tl-canvas-wrap" id="tl-canvas-wrap">
      <canvas id="tl-canvas"></canvas>
      <div class="tl-canvas-hud">
        <span class="tl-hud-pill">
          ${TIMELESS_STATE.jewelType === 7
            ? `${escHtml(t.maxTribute)}: <strong style="color:var(--gold-strong)">${sk.maxBaseTribute}</strong>${simTribute > 0 ? ` · ${escHtml(t.simTribute)}: <strong style="color:#8ee7df">${simTribute}</strong>` : ""}`
            : `${sk.notables.length} ${ACTIVE_LANG === "us" ? "Notables" : zhLabel("核心大点", "核心大點")}`}
        </span>
      </div>
      <div class="tl-canvas-legend">
        <span class="tl-hud-pill" style="color:var(--muted);font-size:10.5px">${escHtml(t.hintCanvas)}</span>
      </div>
      <div class="tl-tooltip" id="tl-tooltip"></div>
    </div>

    <div class="tl-inspect-list">
      ${sk.notables.map(nid => {
        const orig = data.nodes[String(nid)] || { name: `#${nid}` };
        const info = evalRes?.map.get(nid);
        const p = data.passives[info?.legionId] || { name: info?.legionId || "" };
        const isHit = info && TIMELESS_STATE.selected[info.legionId] !== undefined;
        const isEx = excluded.has(nid);
        return `
          <div class="tl-inspect-row ${info?.isOverride ? "override" : (isHit ? "hit" : "")}" style="${isEx ? "opacity:0.45" : ""}">
            <span style="color:${info?.isOverride ? "#d8b4fe" : (isHit ? "#8ee7df" : "var(--gold-strong)")};font-weight:600">${escHtml(p.name)}</span>
            <span style="color:var(--muted)">← ${escHtml(orig.name)}</span>
          </div>
        `;
      }).join("")}
    </div>

    <div class="tl-trade-bar">
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
        <div class="tl-seg tl-seg-sm">
          ${(data.tradeServers || []).map(srv => `
            <button type="button" class="tl-seg-btn ${srv.key === TIMELESS_STATE.tradeServer ? "active" : ""}" onclick="tlSetTradeServer('${escAttr(srv.key)}')">${escHtml(srv.label)}</button>
          `).join("")}
        </div>
        <select onchange="tlSetTradeLeague(this.value)">
          ${(tlTradeServerInfo(TIMELESS_STATE.tradeServer).leagues || []).map(lg => `<option value="${escAttr(lg)}" ${lg === TIMELESS_STATE.league ? "selected" : ""}>${escHtml(lg)}</option>`).join("")}
        </select>
        <label style="display:inline-flex;align-items:center;gap:4px;font-size:11.5px;color:var(--muted);cursor:pointer">
          <input type="checkbox" ${TIMELESS_STATE.buyoutOnly ? "checked" : ""} onchange="TIMELESS_STATE.buyoutOnly=this.checked" style="width:auto;margin:0" />
          <span>${escHtml(t.buyoutOnly)}</span>
        </label>
      </div>
      <div style="display:flex;gap:6px">
        ${equivCount > 1 ? `<button type="button" class="tl-ghost-btn" onclick="tlOpenTrade(true)">${escHtml(t.tradeEquiv)} (${Math.min(4, equivCount)}) ↗</button>` : ""}
        <button type="button" class="tl-primary-btn" style="height:27px;padding:0 10px" onclick="tlOpenTrade(false)">${escHtml(t.tradeCurrent)} #${TIMELESS_STATE.activeSeed} ↗</button>
      </div>
    </div>
  `;

  TIMELESS_STATE._lastMiniSk = sk;
  TIMELESS_STATE._lastMiniEval = evalRes;
  drawTimelessMiniTree(sk, evalRes);
  bindTimelessCanvasEvents(sk, evalRes);

  if (TIMELESS_STATE._miniResizeObs) {
    TIMELESS_STATE._miniResizeObs.disconnect();
    TIMELESS_STATE._miniResizeObs = null;
  }
  const miniWrap = document.getElementById("tl-canvas-wrap");
  if (miniWrap && typeof ResizeObserver !== "undefined") {
    TIMELESS_STATE._miniResizeObs = new ResizeObserver(() => {
      if (TIMELESS_STATE._miniResizeRaf) cancelAnimationFrame(TIMELESS_STATE._miniResizeRaf);
      TIMELESS_STATE._miniResizeRaf = requestAnimationFrame(() => {
        TIMELESS_STATE._miniResizeRaf = 0;
        if (TIMELESS_STATE._lastMiniSk) {
          drawTimelessMiniTree(TIMELESS_STATE._lastMiniSk, TIMELESS_STATE._lastMiniEval);
        }
      });
    });
    TIMELESS_STATE._miniResizeObs.observe(miniWrap);
  }
  tlBindWindowResize();
}

// ---------------- Interactive Canvas Mini-Tree ----------------
function drawTimelessMiniTree(sk, evalRes) {
  const canvas = document.getElementById("tl-canvas");
  const wrap = document.getElementById("tl-canvas-wrap");
  const data = TIMELESS_STATE.data;
  if (!canvas || !wrap || !data || !sk) return;

  const rect = canvas.getBoundingClientRect();
  const w = rect.width;
  const h = rect.height;
  if (w < 2 || h < 2) return;
  const dpr = window.devicePixelRatio || 1;
  const bw = Math.max(1, Math.round(w * dpr));
  const bh = Math.max(1, Math.round(h * dpr));
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(bw / w, 0, 0, bh / h, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const radius = 1200;
  const pad = Math.min(28, Math.max(14, Math.min(w, h) * 0.08));
  const scale = Math.max(1e-6, Math.min((w - pad * 2) / (radius * 2.18), (h - pad * 2) / (radius * 2.18)));
  const cx = w / 2;
  const cy = h / 2;
  const toScreen = (x, y) => [cx + (x - sk.x) * scale, cy + (y - sk.y) * scale];

  // Outer Very Large radius ring
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius * scale, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(139, 92, 246, 0.055)";
  ctx.fill();
  ctx.strokeStyle = "rgba(167, 139, 250, 0.45)";
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.restore();

  // Build quick coordinate lookup for edges
  const coordMap = new Map();
  coordMap.set(sk.id, [sk.x, sk.y]);
  for (const nid of sk.notables) {
    const nd = data.nodes[String(nid)];
    if (nd) coordMap.set(nid, [nd.x, nd.y]);
  }
  for (const kid of sk.keystones || []) {
    const nd = data.nodes[String(kid)];
    if (nd) coordMap.set(kid, [nd.x, nd.y]);
  }
  for (const sm of sk.smalls || []) {
    coordMap.set(sm.id, [sm.x, sm.y]);
  }

  // Edges
  ctx.save();
  ctx.strokeStyle = "rgba(160, 159, 167, 0.25)";
  ctx.lineWidth = 1.1;
  for (const [a, b] of sk.edges || []) {
    const pa = coordMap.get(a);
    const pb = coordMap.get(b);
    if (!pa || !pb) continue;
    const [x1, y1] = toScreen(pa[0], pa[1]);
    const [x2, y2] = toScreen(pb[0], pb[1]);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }
  ctx.restore();

  const hitList = [];
  const excluded = tlExcludedSet(sk.id);
  const simSmalls = tlSmallSet(sk.id);
  const isUndying = TIMELESS_STATE.jewelType === 7;

  // Small nodes
  for (const sm of sk.smalls || []) {
    const [sx, sy] = toScreen(sm.x, sm.y);
    const picked = simSmalls.has(sm.id);
    const r = picked ? 6.5 : 4.2;
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fillStyle = picked ? "#e4bd81" : (sm.a ? "#3f4656" : "#2c313d");
    ctx.fill();
    ctx.strokeStyle = picked ? "#fff4d6" : "rgba(255,255,255,0.22)";
    ctx.lineWidth = 1;
    ctx.stroke();
    if (picked && isUndying) {
      ctx.fillStyle = "#101114";
      ctx.font = "bold 8px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(sm.a ? "+3" : "+5", sx, sy + 0.5);
    }
    hitList.push({ kind: "small", id: sm.id, x: sx, y: sy, r: 8, isAttr: !!sm.a });
  }

  // Notables
  for (const nid of sk.notables) {
    const nd = data.nodes[String(nid)];
    if (!nd) continue;
    const [nx, ny] = toScreen(nd.x, nd.y);
    const info = evalRes?.map.get(nid);
    const isHit = info && TIMELESS_STATE.selected[info.legionId] !== undefined;
    const isOv = !!info?.isOverride;
    const isEx = excluded.has(nid);
    const r = isOv || isHit ? 9.5 : 7.5;

    if (isOv || isHit) {
      ctx.beginPath();
      ctx.arc(nx, ny, r + 4.5, 0, Math.PI * 2);
      ctx.fillStyle = isOv ? "rgba(196, 138, 255, 0.25)" : "rgba(123, 227, 219, 0.24)";
      ctx.fill();
    }

    ctx.beginPath();
    ctx.arc(nx, ny, r, 0, Math.PI * 2);
    ctx.fillStyle = isEx ? "#1a1b20" : (isOv ? "#7e22ce" : (isHit ? "#1e6e68" : "#2d2820"));
    ctx.fill();
    ctx.strokeStyle = isEx ? "#555866" : (isOv ? "#e9d5ff" : (isHit ? "#7be3db" : "#c29b61"));
    ctx.lineWidth = isOv || isHit ? 2.2 : 1.5;
    ctx.stroke();

    if (isEx) {
      ctx.beginPath();
      ctx.moveTo(nx - 4, ny - 4);
      ctx.lineTo(nx + 4, ny + 4);
      ctx.strokeStyle = "#888";
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }

    hitList.push({
      kind: "notable",
      id: nid,
      x: nx,
      y: ny,
      r: r + 4,
      legionId: info?.legionId,
      isOverride: isOv,
      excluded: isEx,
    });
  }

  // Keystones
  const conqs = data.conquerors?.[String(TIMELESS_STATE.jewelType)] || [];
  const activeConq = conqs.find(c => c.key === TIMELESS_STATE.conqueror) || conqs[0];
  for (const kid of sk.keystones || []) {
    const nd = data.nodes[String(kid)];
    if (!nd) continue;
    const [kx, ky] = toScreen(nd.x, nd.y);
    const r = 11.5;
    ctx.beginPath();
    ctx.arc(kx, ky, r + 4, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(228, 189, 129, 0.2)";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(kx, ky, r, 0, Math.PI * 2);
    ctx.fillStyle = "#3c2a14";
    ctx.fill();
    ctx.strokeStyle = "#edcc96";
    ctx.lineWidth = 2.2;
    ctx.stroke();
    hitList.push({
      kind: "keystone",
      id: kid,
      x: kx,
      y: ky,
      r: r + 4,
      legionId: activeConq?.keystoneId,
    });
  }

  // Center jewel socket
  ctx.beginPath();
  ctx.arc(cx, cy, 11, 0, Math.PI * 2);
  ctx.fillStyle = "#2b1f3b";
  ctx.fill();
  ctx.strokeStyle = "#e4bd81";
  ctx.lineWidth = 2.4;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
  ctx.fillStyle = "#edcc96";
  ctx.fill();

  TIMELESS_STATE.canvasNodes = hitList;
}

function bindTimelessCanvasEvents(sk, evalRes) {
  const canvas = document.getElementById("tl-canvas");
  const tip = document.getElementById("tl-tooltip");
  const data = TIMELESS_STATE.data;
  if (!canvas || !tip || !data) return;

  const findHit = (ev) => {
    const rect = canvas.getBoundingClientRect();
    const mx = ev.clientX - rect.left;
    const my = ev.clientY - rect.top;
    let best = null;
    let bestD = Infinity;
    for (const item of TIMELESS_STATE.canvasNodes) {
      const d = Math.hypot(mx - item.x, my - item.y);
      if (d <= item.r && d < bestD) {
        best = item;
        bestD = d;
      }
    }
    return { best, mx, my, w: rect.width, h: rect.height };
  };

  canvas.onmousemove = (ev) => {
    const { best, mx, my, w, h } = findHit(ev);
    if (!best) {
      tip.style.display = "none";
      canvas.style.cursor = "crosshair";
      return;
    }
    canvas.style.cursor = "pointer";
    const t = tlText();
    if (best.kind === "small") {
      if (TIMELESS_STATE.jewelType !== 7) { tip.style.display = "none"; return; }
      const lid = best.isAttr ? "abyss_attribute_tribute" : "abyss_small_tribute";
      const p = data.passives[lid] || { name: "Tribute", stats: [best.isAttr ? "+3 Tribute" : "+5 Tribute"] };
      tip.innerHTML = `<div class="tl-tt-new-name">${escHtml(p.name)}</div><div class="tl-tt-new-stats">${(p.stats || []).map(escHtml).join("<br/>")}</div>`;
    } else {
      const orig = data.nodes[String(best.id)] || { name: `#${best.id}`, stats: [] };
      const p = data.passives[best.legionId] || { name: best.legionId || "", stats: [] };
      const badge = best.kind === "keystone" ? t.keystoneBadge : (best.isOverride ? t.overrideBadge : t.notableBadge);
      tip.innerHTML = `
        <div class="tl-tt-new-name">${escHtml(p.name)}</div>
        <div class="tl-tt-tag">${escHtml(badge)}${best.excluded ? ` · ${escHtml(t.excludedBadge)}` : ""}</div>
        <div class="tl-tt-new-stats">${(p.stats || []).map(escHtml).join("<br/>")}</div>
        <div class="tl-tt-orig">
          <div>${escHtml(t.origPrefix)} ${escHtml(orig.name)}</div>
          ${(orig.stats || []).map(s => `<div class="tl-tt-orig-stat">${escHtml(s)}</div>`).join("")}
        </div>
      `;
    }
    tip.style.display = "block";
    const tx = mx + 14 + tip.offsetWidth > w ? Math.max(6, mx - tip.offsetWidth - 12) : mx + 14;
    const ty = my + 12 + tip.offsetHeight > h ? Math.max(6, h - tip.offsetHeight - 8) : my + 12;
    tip.style.left = tx + "px";
    tip.style.top = ty + "px";
  };

  canvas.onmouseleave = () => { tip.style.display = "none"; };

  canvas.onclick = (ev) => {
    const { best } = findHit(ev);
    if (!best) return;
    if (best.kind === "notable") {
      const ex = tlExcludedSet(sk.id);
      if (ex.has(best.id)) ex.delete(best.id);
      else ex.add(best.id);
      renderTimelessRight();
    } else if (best.kind === "small" && TIMELESS_STATE.jewelType === 7) {
      const sm = tlSmallSet(sk.id);
      if (sm.has(best.id)) sm.delete(best.id);
      else sm.add(best.id);
      renderTimelessRight();
    }
  };
}
