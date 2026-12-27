/* ==================== 天赋规划器：加点 / 点数 / 搜索 / 图集渲染 ==================== */
const TREE = {
  loaded: false,
  loading: false,
  nodes: {},
  list: [],
  edges: [],
  adj: new Map(),
  classStarts: {},
  classGroups: [],
  ascStarts: {},
  points: { total: 123, asc: 8 },
  groupCenters: {},
  // viewport: screen = world * scale + offset
  scale: 0.02,
  ox: 0,
  oy: 0,
  drag: false,
  dragMoved: false,
  lastX: 0,
  lastY: 0,
  hoverId: null,
  selectedId: null,
  classKey: "",
  startId: "",
  ascKey: "",
  ascStartId: "",
  alloc: new Set(),
  ascAlloc: new Set(),
  wsMode: "main",
  set1: new Set(),
  set2: new Set(),
  set3: new Set(),
  attrChoices: {},
  jewelRadii: {},
  jewelPopId: null,
  plansOpen: false,
  plansKey: "p2f.tree.plans.v1",
  plans: [],
  activePlanId: "",
  planName: "",
  cardPickerOpen: false,
  cardPickerList: null,
  canAlloc: new Set(),
  searchQ: "",
  searchHits: new Set(),
  searchList: [],
  previewNodes: new Set(),
  previewEdges: new Set(),
  previewCost: 0,
  previewOk: true,
  anointId: "",
  aiNodes: new Set(),
  aiEdges: new Set(),
  aiLegs: [],
  aiCost: 0,
  aiStart: "",
  atlas: null,
  imgIcons: null,
  imgFrames: null,
  iconsReady: false,
  sideOpen: true,
  raf: 0,
  buildKey: "p2f.tree.build.v1",
  spriteZoom: 0.05,
  labelZoom: 0.16,
};

function treeEl(id) { return document.getElementById(id); }
function treeEdgeKey(a, b) { return a < b ? a + "|" + b : b + "|" + a; }

/* ---------- 数据加载 ---------- */
async function ensureTreeLoaded() {
  if (TREE.loaded) { resizeTreeCanvas(); requestTreeRender(); return; }
  if (TREE.loading) return;
  const language=LANG_SWITCH_SEQ;
  TREE.loading = true;
  const bar = treeEl("tree-status-bar");
  if (bar) bar.innerHTML = `<span>正在加载天赋图集与 5,000+ 节点…</span>`;
  try {
    const [graph, atlas] = await Promise.all([
      getCatalogJson("/api/passive_graph"),
      fetch("/api/passive_atlas").then(r => r.json()).catch(() => null),
    ]);
    if (language!==LANG_SWITCH_SEQ) return;
    TREE.nodes = graph.nodes || {};
    TREE.list = Object.values(TREE.nodes);
    TREE.edges = graph.edges || [];
    TREE.classStarts = graph.class_starts || {};
    TREE.classGroups = (graph.class_groups || []).filter(g => g.start && TREE.nodes[g.start]);
    TREE.classOptions = (graph.class_options || []).filter(o => o.start && TREE.nodes[o.start]);
    TREE.baseNodes = {};
    for (const opt of TREE.classOptions) {
      for (const nid of Object.keys(opt.overrides || {})) {
        const bn = TREE.nodes[nid];
        if (bn && !TREE.baseNodes[nid]) {
          TREE.baseNodes[nid] = { n: bn.n, s: bn.s, i: bn.i, nb: bn.nb, t: bn.t };
        }
      }
    }
    TREE.ascStarts = graph.ascendancy_starts || {};
    TREE.points = {
      total: (graph.points && graph.points.total) || 123,
      asc: (graph.points && graph.points.ascendancy) || 8,
    };
    TREE.groupCenters = graph.group_centers || {};
    TREE.adj = new Map();
    for (const n of TREE.list) TREE.adj.set(n.id, []);
    for (const pair of TREE.edges) {
      const a = pair[0], b = pair[1];
      if (TREE.adj.has(a) && TREE.adj.has(b)) { TREE.adj.get(a).push(b); TREE.adj.get(b).push(a); }
    }
    if (atlas) loadTreeAtlas(atlas);
    TREE.loaded = true;
    TREE.loading = false;
    const boxEl = treeEl("tree-canvas-box");
    TREE.sideOpen = !!(boxEl && boxEl.clientWidth >= 720);
    TREE.plansOpen = !!(boxEl && boxEl.clientWidth >= 1020);
    loadSavedTreePlans();
    buildTreeClassSelect();
    initTreeEvents();
    resizeTreeCanvas();
    if (!restoreTreeBuild()) {
      if (TREE.classOptions.length) {
        const preferred = TREE.classOptions.find(o => o.key === "Sorceress" || o.name.includes("魔巫") || o.name.includes("女术者")) || TREE.classOptions[0];
        if (preferred) setTreeClass(preferred.key, false);
      } else {
        const preferred = TREE.classGroups.find(g => g.names.some(n => n.includes("魔巫"))) || TREE.classGroups[0];
        if (preferred) setTreeClass(preferred.start, false);
      }
    }
    resetTreeView();
    renderTreePlansDrawer();
    renderTreeHud();
    renderTreeSide();
    updateTreeStatusBar();
    requestTreeRender();
    syncPlannerTreeToServer(treeBuildData());
  } catch (err) {
    if (language!==LANG_SWITCH_SEQ) return;
    TREE.loading = false;
    if (bar) bar.innerHTML = `<span style="color:var(--danger)">天赋树加载失败：${escHtml(err && err.message ? err.message : String(err))}</span>`;
  }
}

function loadTreeAtlas(atlas) {
  TREE.atlas = atlas;
  const images = atlas.images || {};
  TREE.imgIcons = new Image();
  TREE.imgFrames = new Image();
  let pending = 2;
  const done = () => { if (--pending <= 0) { TREE.iconsReady = true; requestTreeRender(); } };
  const track = (img, src) => {
    img.onload = done;
    img.onerror = done;
    img.src = src;
    if (img.complete && (img.naturalWidth || img.width)) done();
  };
  track(TREE.imgIcons, images.icons || "");
  track(TREE.imgFrames, images.frames || "");
}

function applyTreeClassOverrides(classKey) {
  // 先恢复所有可覆盖节点为默认基础节点
  for (const [nid, base] of Object.entries(TREE.baseNodes || {})) {
    const node = TREE.nodes[nid];
    if (!node) continue;
    node.n = base.n;
    node.s = base.s;
    node.i = base.i;
    node.t = base.t;
    if (base.nb) node.nb = base.nb; else delete node.nb;
  }
  const opt = (TREE.classOptions || []).find(o => o.key === classKey);
  if (!opt || !opt.overrides) return;
  for (const [nid, ov] of Object.entries(opt.overrides)) {
    const node = TREE.nodes[nid];
    if (!node) continue;
    if (ov.n !== undefined) node.n = ov.n;
    if (ov.s !== undefined) node.s = ov.s;
    if (ov.i !== undefined && ov.i >= 0) node.i = ov.i;
    if (ov.t !== undefined) node.t = ov.t;
    if (ov.nb) node.nb = 1; else delete node.nb;
  }
}

function buildTreeClassSelect() {
  const sel = treeEl("tree-class-sel");
  if (!sel) return;
  if (TREE.classOptions && TREE.classOptions.length) {
    sel.innerHTML = TREE.classOptions.map(o =>
      `<option value="${escAttr(o.key)}">${escHtml(o.name || o.key)}</option>`
    ).join("");
    return;
  }
  sel.innerHTML = TREE.classGroups.map(g => {
    const label = g.names.filter(Boolean).join(" / ") || ("起点 " + g.start);
    return `<option value="${escAttr(g.start)}">${escHtml(label)}</option>`;
  }).join("");
}

function buildTreeAscSelect() {
  const sel = treeEl("tree-asc-sel");
  if (!sel) return;
  const opt = (TREE.classOptions || []).find(o => o.key === TREE.classOptionKey);
  const group = TREE.classGroups.find(g => g.start === TREE.startId);
  const asc = (opt && opt.ascendancies) || (group && group.ascendancies) || [];
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  sel.innerHTML = `<option value="">${escHtml(t.noAscLabel)}</option>` + asc
    .filter(a => a.start && TREE.nodes[a.start])
    .map(a => `<option value="${escAttr(a.name)}">${escHtml(a.name)}</option>`)
    .join("");
  sel.value = TREE.ascKey || "";
}

function setTreeClass(classKeyOrStartId, notify) {
  const opt = (TREE.classOptions || []).find(o => o.key === classKeyOrStartId)
    || (TREE.classOptions || []).find(o => o.start === classKeyOrStartId);
  const startId = opt ? opt.start : classKeyOrStartId;
  const group = TREE.classGroups.find(g => g.start === startId);
  if (!opt && !group) return;
  const hadPoints = treeSpent("main") > 0 || treeSpent("asc") > 0;
  TREE.startId = startId;
  TREE.classOptionKey = opt ? opt.key : "";
  TREE.classKey = opt ? (opt.name || opt.key) : (group.names[0] || "");
  if (opt) applyTreeClassOverrides(opt.key);
  TREE.alloc = new Set([startId]);
  TREE.set1 = new Set();
  TREE.set2 = new Set();
  TREE.set3 = new Set();
  TREE.attrChoices = {};
  TREE.jewelRadii = {};
  TREE.wsMode = "main";
  TREE.ascKey = "";
  TREE.ascStartId = "";
  TREE.ascAlloc = new Set();
  TREE.anointId = "";
  TREE.selectedId = null;
  TREE.previewNodes = new Set();
  TREE.previewEdges = new Set();
  TREE.searchHits = new Set();
  TREE.searchList = [];
  TREE.searchQ = "";
  const input = treeEl("tree-search-input");
  if (input) input.value = "";
  buildTreeAscSelect();
  const sel = treeEl("tree-class-sel");
  if (sel) sel.value = opt ? opt.key : startId;
  if (notify && hadPoints) treeToast(ACTIVE_LANG === "en" ? "Class switched, passives reset" : "已切换职业，加点已重置");
  treeOnBuildChanged();
}

function onTreeClassChange() {
  const sel = treeEl("tree-class-sel");
  if (!sel) return;
  setTreeClass(sel.value, true);
  focusTreeClass();
}

function setTreeAsc(name, silent) {
  const opt = (TREE.classOptions || []).find(o => o.key === TREE.classOptionKey);
  const group = TREE.classGroups.find(g => g.start === TREE.startId);
  const list = (opt && opt.ascendancies) || (group && group.ascendancies) || [];
  const item = list.find(a => a.name === name && a.start && TREE.nodes[a.start]);
  TREE.ascKey = item ? item.name : "";
  TREE.ascStartId = item ? item.start : "";
  TREE.ascAlloc = new Set();
  if (TREE.ascStartId) TREE.ascAlloc.add(TREE.ascStartId);
  if (!treeIsMasterAtArms()) {
    if (!silent && TREE.set3.size) TREE.set3.clear();
    if (TREE.wsMode === "set3" && !treeSupportsSet3()) TREE.wsMode = "main";
  }
  const sel = treeEl("tree-asc-sel");
  if (sel) sel.value = TREE.ascKey;
  if (!silent) {
    treeOnBuildChanged();
    if (TREE.ascStartId) focusTreeAscendancy();
  }
}

function onTreeAscChange() {
  const sel = treeEl("tree-asc-sel");
  setTreeAsc(sel ? sel.value : "", false);
}
