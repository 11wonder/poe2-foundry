/* ---------- 状态查询 & 武器套天赋 ---------- */
const TREE_WS_KEYS = ["set1", "set2", "set3"];
const TREE_WS_META = {
  main: { label: "共用主干", labelEn: "Shared Trunk", short: "主干", shortEn: "Main", color: "#e5b968", line: "#b8873f", preview: "#fb923c" },
  set1: { label: "一号武器", labelEn: "Weapon Set I", short: "武器 I", shortEn: "Set I", color: "#ff5c57", line: "#ff5c57", preview: "#ff7a76" },
  set2: { label: "二号武器", labelEn: "Weapon Set II", short: "武器 II", shortEn: "Set II", color: "#2ee59d", line: "#2ee59d", preview: "#4cf0ae" },
  set3: { label: "三号武器", labelEn: "Weapon Set III", short: "武器 III", shortEn: "Set III", color: "#56CCF2", line: "#56CCF2", preview: "#7edaf7" },
};
function treeWsLabel(key) {
  const m = TREE_WS_META[key] || TREE_WS_META.main;
  return ACTIVE_LANG === "us" ? m.labelEn : m.label;
}
function treeWsShort(key) {
  const m = TREE_WS_META[key] || TREE_WS_META.main;
  return ACTIVE_LANG === "us" ? m.shortEn : m.short;
}
function treeIsMasterAtArms() {
  return /master at arms|万兵之主|萬兵之主|武器大师|武器大師/i.test(TREE.ascKey || "");
}
function treeSupportsSet3() {
  return treeIsMasterAtArms() || TREE.set3.size > 0;
}
function treeWsSet(key) {
  if (key === "set1") return TREE.set1;
  if (key === "set2") return TREE.set2;
  if (key === "set3") return TREE.set3;
  return TREE.alloc;
}
function treeNodeWsList(id) {
  const out = [];
  if (TREE.set1.has(id)) out.push("set1");
  if (TREE.set2.has(id)) out.push("set2");
  if (TREE.set3.has(id)) out.push("set3");
  return out;
}
function treeSharedSpent() {
  return Math.max(0, TREE.alloc.size - (TREE.startId && TREE.alloc.has(TREE.startId) ? 1 : 0));
}
function treeSpent(pool) {
  if (pool === "asc") {
    return Math.max(0, TREE.ascAlloc.size - (TREE.ascStartId && TREE.ascAlloc.has(TREE.ascStartId) ? 1 : 0));
  }
  if (pool === "set1" || pool === "set2" || pool === "set3") return treeWsSet(pool).size;
  if (pool === "shared") return treeSharedSpent();
  return treeSharedSpent() + Math.max(TREE.set1.size, TREE.set2.size, TREE.set3.size);
}
function treeRemaining(pool) {
  if (pool === "asc") return TREE.points.asc - treeSpent("asc");
  if (pool === "set1" || pool === "set2" || pool === "set3") {
    return TREE.points.total - (treeSharedSpent() + treeWsSet(pool).size);
  }
  return TREE.points.total - treeSpent("main");
}
function treeAllocSet(pool) {
  if (pool === "asc") return TREE.ascAlloc;
  if (pool === "set1" || pool === "set2" || pool === "set3") return treeWsSet(pool);
  return TREE.alloc;
}
function treeModeBaseSet(pool) {
  if (pool === "asc") return TREE.ascAlloc;
  if (TREE.wsMode === "main") return TREE.alloc;
  const combined = new Set(TREE.alloc);
  for (const id of treeWsSet(TREE.wsMode)) combined.add(id);
  return combined;
}
function treeSamePool(n, pool) {
  if (!n) return false;
  return pool === "asc" ? !!TREE.ascKey && n.asc === TREE.ascKey : !n.asc;
}
function treeVisible(n) { return !n.asc || n.asc === TREE.ascKey; }
function treeIsAllocated(id) {
  return TREE.alloc.has(id) || TREE.ascAlloc.has(id) || TREE.set1.has(id) || TREE.set2.has(id) || TREE.set3.has(id);
}
function treeIsActiveAllocated(id) {
  if (TREE.alloc.has(id) || TREE.ascAlloc.has(id)) return true;
  if (TREE.wsMode === "main") return TREE.set1.has(id) || TREE.set2.has(id) || TREE.set3.has(id);
  return treeWsSet(TREE.wsMode).has(id);
}
function treeNodePool(n) { return n && n.asc ? "asc" : "main"; }

function setTreeWsMode(mode) {
  const isEn = ACTIVE_LANG === "us";
  if (mode === "set3" && !treeSupportsSet3()) {
    treeToast(isEn ? "Weapon Set III is exclusive to Master at Arms" : zhLabel("三号武器天赋为「武器大师（万兵之主）」升华专属", "三號武器天賦為「武器大師（萬兵之主）」昇華專屬"), true);
    return;
  }
  if (!TREE_WS_META[mode]) mode = "main";
  TREE.wsMode = mode;
  TREE.previewNodes = new Set();
  TREE.previewEdges = new Set();
  TREE.previewCost = 0;
  treeRecomputeCanAlloc();
  renderTreeHud();
  renderTreeSide();
  updateTreeStatusBar();
  requestTreeRender();
}

function clearCurrentWsSet() {
  if (TREE.wsMode === "main") return;
  const set = treeWsSet(TREE.wsMode);
  if (!set.size) return;
  const lbl = treeWsLabel(TREE.wsMode);
  set.clear();
  treeOnBuildChanged();
  treeToast(ACTIVE_LANG === "us" ? `Cleared ${lbl} passives` : (ACTIVE_LANG === "tw" ? `已清空${lbl}天賦` : `已清空${lbl}天赋`));
}

/* 可穿行：职业起点/升华起点只作起点，不当路径中间点 */
function treeCanEnter(n, pool) {
  if (!n) return false;
  if (n.t === "职业起点" || n.t === "升华起点") return false;
  if (pool === "main") return !n.asc;
  return !!TREE.ascKey && n.asc === TREE.ascKey;
}

/* ---------- 路径与加点（支持受控蜕变环形 / 从无到有 隔空加点） ---------- */
function treeIsRemoteAllocatable(id) {
  const n = TREE.nodes[id];
  if (!n || n.asc || n.sp || n.t === "职业起点" || n.t === "升华起点") return false;
  for (const [cid, jcfg] of Object.entries(TREE.jewelRadii || {})) {
    if (!jcfg || !jcfg.enabled || cid === id) continue;
    const spec = TREE_JEWEL_RADII[jcfg.size];
    if (!spec || !spec.remote) continue;
    const cn = TREE.nodes[cid];
    if (!cn) continue;
    const d = Math.hypot(n.x - cn.x, n.y - cn.y);
    if (d >= (spec.inner || 0) && d <= spec.r) return true;
  }
  return false;
}

function treeConnectedMainSet(baseSet) {
  const start = TREE.startId;
  const reach = new Set();
  if (!start || !baseSet.has(start)) return reach;
  reach.add(start);
  const stack = [start];
  while (stack.length) {
    const cur = stack.pop();
    for (const nb of TREE.adj.get(cur) || []) {
      if (!baseSet.has(nb) || reach.has(nb)) continue;
      if (!treeSamePool(TREE.nodes[nb], "main")) continue;
      reach.add(nb);
      stack.push(nb);
    }
  }
  return reach;
}

function treeFindPath(pool, targetId) {
  const set = treeModeBaseSet(pool);
  if (set.has(targetId)) return [targetId];
  const target = TREE.nodes[targetId];
  if (!target || !treeCanEnter(target, pool)) return null;
  if (pool === "main" && treeIsRemoteAllocatable(targetId)) {
    return [targetId];
  }
  const seeds = pool === "main" ? treeConnectedMainSet(set) : set;
  const prev = new Map();
  const queue = [];
  for (const id of seeds) {
    if (!treeSamePool(TREE.nodes[id], pool)) continue;
    prev.set(id, null);
    queue.push(id);
  }
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head];
    for (const nb of TREE.adj.get(cur) || []) {
      if (prev.has(nb)) continue;
      const node = TREE.nodes[nb];
      if (!node || !treeCanEnter(node, pool)) continue;
      prev.set(nb, cur);
      if (nb === targetId) {
        const path = [];
        let step = nb;
        while (step !== null && step !== undefined) { path.push(step); step = prev.get(step); }
        return path.reverse();
      }
      queue.push(nb);
    }
  }
  return null;
}

function treePruneOrphans(pool) {
  if (pool === "asc") {
    const set = TREE.ascAlloc;
    const start = TREE.ascStartId;
    if (!start || !TREE.nodes[start]) { set.clear(); return; }
    const reach = new Set([start]);
    const stack = [start];
    while (stack.length) {
      const cur = stack.pop();
      for (const nb of TREE.adj.get(cur) || []) {
        if (!set.has(nb) || reach.has(nb)) continue;
        if (!treeSamePool(TREE.nodes[nb], "asc")) continue;
        reach.add(nb);
        stack.push(nb);
      }
    }
    for (const id of [...set]) {
      if (id !== start && !reach.has(id)) set.delete(id);
    }
    return;
  }
  // 1. Prune shared trunk from class start (keeping remote-allocatable nodes inside active rings / From Nothing)
  const start = TREE.startId;
  if (!start || !TREE.nodes[start]) {
    TREE.alloc.clear(); TREE.set1.clear(); TREE.set2.clear(); TREE.set3.clear();
    return;
  }
  const reachMain = treeConnectedMainSet(TREE.alloc);
  for (const id of [...TREE.alloc]) {
    if (id !== start && !reachMain.has(id) && !treeIsRemoteAllocatable(id)) TREE.alloc.delete(id);
  }
  // 2. Prune each weapon set against (shared trunk ∪ wsSet), keeping remote-allocatable nodes
  for (const wsKey of TREE_WS_KEYS) {
    const wsSet = treeWsSet(wsKey);
    if (!wsSet.size) continue;
    for (const id of [...wsSet]) {
      if (TREE.alloc.has(id)) wsSet.delete(id);
    }
    const unionSet = new Set(TREE.alloc);
    for (const id of wsSet) unionSet.add(id);
    const reachWs = treeConnectedMainSet(unionSet);
    for (const id of [...wsSet]) {
      if (!reachWs.has(id) && !treeIsRemoteAllocatable(id)) wsSet.delete(id);
    }
  }
}

function treeRecomputeCanAlloc() {
  const result = new Set();
  for (const pool of ["main", "asc"]) {
    if (pool === "asc" && !TREE.ascKey) continue;
    const set = treeModeBaseSet(pool);
    const seeds = pool === "main" ? treeConnectedMainSet(set) : set;
    for (const id of seeds) {
      for (const nb of TREE.adj.get(id) || []) {
        if (set.has(nb)) continue;
        const n = TREE.nodes[nb];
        if (!n || !treeCanEnter(n, pool)) continue;
        result.add(nb);
      }
    }
  }
  // Also mark all remote-allocatable nodes (inside Controlled Metamorphosis ring / From Nothing) as allocatable
  const mainBase = treeModeBaseSet("main");
  if (Object.keys(TREE.jewelRadii || {}).length) {
    for (const n of TREE.list) {
      if (!mainBase.has(n.id) && treeIsRemoteAllocatable(n.id)) result.add(n.id);
    }
  }
  TREE.canAlloc = result;
}

function treeClickNode(id, forceAllocAction) {
  const n = TREE.nodes[id];
  if (!n) return;
  TREE.selectedId = id;
  const kind = treeKind(n);
  if (!forceAllocAction && (kind === "jewel" || (kind === "keystone" && !n.asc && !n.sp))) {
    openTreeJewelPop(id);
    renderTreeSide();
    requestTreeRender();
    return;
  }
  closeTreeJewelPop();
  // 涂油专属/特殊机制节点：没有连线，靠涂油而不是天赋点获得；点一下直接标记/取消涂油
  if (n.sp) {
    TREE.previewNodes = new Set();
    TREE.previewEdges = new Set();
    if (n.a) { toggleTreeAnoint(id); return; }
    treeToast("特殊机制节点：不能用天赋点直接点亮");
    renderTreeSide();
    requestTreeRender();
    return;
  }
  const pool = treeNodePool(n);
  if (pool === "asc") {
    if (!TREE.ascKey) { treeToast("先在左上角选一个升华职业，再点升华天赋", true); renderTreeSide(); return; }
    if (n.asc !== TREE.ascKey) { renderTreeSide(); return; }
  }
  if (id === TREE.startId || id === TREE.ascStartId) {
    treeToast("职业起点是免费节点，不能取消");
    renderTreeSide();
    requestTreeRender();
    return;
  }
  if (pool === "asc") {
    const set = TREE.ascAlloc;
    if (set.has(id)) {
      set.delete(id);
      treePruneOrphans("asc");
      treeOnBuildChanged();
      treeToast("已移除该升华节点（连带移除其后的节点）");
      return;
    }
    const path = treeFindPath("asc", id);
    if (!path) {
      treeToast("这个升华节点与当前加点不连通", true);
      renderTreeSide();
      requestTreeRender();
      return;
    }
    const newIds = path.filter(x => !set.has(x));
    const remaining = treeRemaining("asc");
    if (newIds.length > remaining) {
      treeToast(`升华点数不足：还需要 ${newIds.length} 点，当前只剩 ${remaining} 点`, true);
      TREE.previewNodes = new Set(newIds);
      TREE.previewEdges = new Set();
      for (let i = 1; i < path.length; i++) TREE.previewEdges.add(treeEdgeKey(path[i - 1], path[i]));
      TREE.previewCost = newIds.length;
      renderTreeSide();
      requestTreeRender();
      return;
    }
    newIds.forEach(x => set.add(x));
    TREE.previewNodes = new Set();
    TREE.previewEdges = new Set();
    treeOnBuildChanged();
    return;
  }

  // Main tree: handle Shared Trunk vs Weapon Set I / II / III
  const mode = TREE.wsMode;
  if (mode === "main") {
    if (TREE.alloc.has(id)) {
      TREE.alloc.delete(id);
      treePruneOrphans("main");
      treeOnBuildChanged();
      treeToast("已移除该主干节点（连带移除依赖它的后续节点）");
      return;
    }
    const path = treeFindPath("main", id);
    if (!path) {
      treeToast("这个节点与当前主干不连通", true);
      renderTreeSide();
      requestTreeRender();
      return;
    }
    const newIds = path.filter(x => !TREE.alloc.has(x));
    const newSet = new Set(newIds);
    const nextShared = treeSharedSpent() + newIds.length;
    const nextMaxWs = Math.max(
      [...TREE.set1].filter(x => !newSet.has(x)).length,
      [...TREE.set2].filter(x => !newSet.has(x)).length,
      [...TREE.set3].filter(x => !newSet.has(x)).length
    );
    const nextTotal = nextShared + nextMaxWs;
    if (nextTotal > TREE.points.total) {
      const need = nextTotal - treeSpent("main");
      treeToast(`点数不足：需要额外 ${need} 点，当前只剩 ${Math.max(0, treeRemaining("main"))} 点`, true);
      TREE.previewNodes = new Set(newIds);
      TREE.previewEdges = new Set();
      for (let i = 1; i < path.length; i++) TREE.previewEdges.add(treeEdgeKey(path[i - 1], path[i]));
      TREE.previewCost = newIds.length;
      renderTreeSide();
      requestTreeRender();
      return;
    }
    for (const x of newIds) {
      TREE.alloc.add(x);
      TREE.set1.delete(x);
      TREE.set2.delete(x);
      TREE.set3.delete(x);
    }
    TREE.previewNodes = new Set();
    TREE.previewEdges = new Set();
    treeOnBuildChanged();
    return;
  }

  // Weapon Set I / II / III mode
  const isEn = ACTIVE_LANG === "us";
  const wsSet = treeWsSet(mode);
  const wsLabel = treeWsLabel(mode);
  if (TREE.alloc.has(id)) {
    treeToast(isEn ? "This node is in Shared Trunk. Switch back to Main to refund." : zhLabel("该节点属于共用主干，请切回「主干」模式再退点", "該節點屬於共用主幹，請切回「主幹」模式再退點"), true);
    renderTreeSide();
    requestTreeRender();
    return;
  }
  if (wsSet.has(id)) {
    wsSet.delete(id);
    treePruneOrphans("main");
    treeOnBuildChanged();
    treeToast(isEn ? `Removed ${wsLabel} node (and dependent branch)` : (ACTIVE_LANG === "tw" ? `已移除該${wsLabel}節點（連帶移除其後分支）` : `已移除该${wsLabel}节点（连带移除其后分支）`));
    return;
  }
  const path = treeFindPath("main", id);
  if (!path) {
    treeToast(isEn ? `Not connected to Main / ${wsLabel}` : (ACTIVE_LANG === "tw" ? `這個節點與主幹 / ${wsLabel}不連通` : `这个节点与主干 / ${wsLabel}不连通`), true);
    renderTreeSide();
    requestTreeRender();
    return;
  }
  const newIds = path.filter(x => !TREE.alloc.has(x) && !wsSet.has(x));
  const remaining = treeRemaining(mode);
  if (newIds.length > remaining) {
    treeToast(isEn ? `Not enough points for ${wsLabel}: need ${newIds.length}, ${Math.max(0, remaining)} left` : (ACTIVE_LANG === "tw" ? `${wsLabel}點數不足：需要 ${newIds.length} 點，當前可用 ${Math.max(0, remaining)} 點` : `${wsLabel}点数不足：需要 ${newIds.length} 点，当前可用 ${Math.max(0, remaining)} 点`), true);
    TREE.previewNodes = new Set(newIds);
    TREE.previewEdges = new Set();
    for (let i = 1; i < path.length; i++) TREE.previewEdges.add(treeEdgeKey(path[i - 1], path[i]));
    TREE.previewCost = newIds.length;
    renderTreeSide();
    requestTreeRender();
    return;
  }
  newIds.forEach(x => wsSet.add(x));
  TREE.previewNodes = new Set();
  TREE.previewEdges = new Set();
  treeOnBuildChanged();
}

function treeRecomputePreview(id) {
  TREE.previewNodes = new Set();
  TREE.previewEdges = new Set();
  TREE.previewCost = 0;
  TREE.previewOk = true;
  const n = TREE.nodes[id];
  if (!n || !treeVisible(n)) return;
  const pool = treeNodePool(n);
  if (pool === "asc" && !TREE.ascKey) return;
  const baseSet = treeModeBaseSet(pool);
  if (baseSet.has(id)) return;
  const path = treeFindPath(pool, id);
  if (!path) { TREE.previewOk = false; return; }
  const fresh = path.filter(x => !baseSet.has(x));
  TREE.previewNodes = new Set(fresh);
  for (let i = 1; i < path.length; i++) TREE.previewEdges.add(treeEdgeKey(path[i - 1], path[i]));
  TREE.previewCost = fresh.length;
}

function clearTreeAlloc() {
  const isEn = ACTIVE_LANG === "us";
  const hasJewel = Object.keys(TREE.jewelRadii || {}).length > 0;
  if (treeSpent("main") + treeSpent("asc") === 0 && !TREE.anointId && !hasJewel) { treeToast(isEn ? "No passives allocated" : zhLabel("当前没有已加点的节点", "當前沒有已加點的節點")); return; }
  TREE.alloc = new Set(TREE.startId ? [TREE.startId] : []);
  TREE.set1 = new Set();
  TREE.set2 = new Set();
  TREE.set3 = new Set();
  TREE.attrChoices = {};
  TREE.jewelRadii = {};
  TREE.ascAlloc = new Set(TREE.ascStartId ? [TREE.ascStartId] : []);
  TREE.anointId = "";
  TREE.selectedId = null;
  closeTreeJewelPop();
  treeOnBuildChanged();
  treeToast(isEn ? "Cleared all passives & weapon sets" : zhLabel("已清空全部加点（含武器套天赋）", "已清空全部加點（含武器套天賦）"));
}

function treeOnBuildChanged() {
  treePruneOrphans("main");
  treePruneOrphans("asc");
  treeRecomputeCanAlloc();
  saveTreeBuild();
  renderTreeHud();
  renderTreeSide();
  if (typeof renderTreePlansDrawer === "function") renderTreePlansDrawer();
  updateTreeStatusBar();
  requestTreeRender();
}
