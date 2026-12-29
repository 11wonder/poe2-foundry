/* ---------- 构筑导入导出 ---------- */
function treeBuildData() {
  const opt = (TREE.classOptions || []).find(o => o.key === TREE.classOptionKey);
  const group = TREE.classGroups.find(g => g.start === TREE.startId);
  return {
    app: "poe2-foundry",
    kind: "passive-build",
    version: 1,
    name: TREE.planName || "",
    class: opt ? (opt.name || opt.key) : (group ? group.names.join(" / ") : ""),
    class_key: TREE.classOptionKey || "",
    class_start: TREE.startId,
    ascendancy: TREE.ascKey,
    ascendancy_start: TREE.ascStartId,
    passives: [...TREE.alloc].filter(id => id !== TREE.startId),
    ascendancy_passives: [...TREE.ascAlloc].filter(id => id !== TREE.ascStartId),
    weapon_set_1: [...TREE.set1],
    weapon_set_2: [...TREE.set2],
    weapon_set_3: [...TREE.set3],
    attr_choices: { ...(TREE.attrChoices || {}) },
    jewel_radii: JSON.parse(JSON.stringify(TREE.jewelRadii || {})),
    anoint: TREE.anointId || "",
  };
}

let _treeSyncTimer = null;
let treeWrites = Promise.resolve();
function syncPlannerTreeToServer(payload) {
  clearTimeout(_treeSyncTimer);
  const body = JSON.stringify(payload || treeBuildData());
  _treeSyncTimer = setTimeout(() => {
    treeWrites = treeWrites.then(()=>fetch("/api/tree/state", {
      method:"POST", headers:{"Content-Type":"application/json"}, body
    })).catch(()=>{});
  },450);
}

function storedPlannerTree() {
  return localStorage.getItem(TREE.buildKey) || localStorage.getItem("p2f_passive_build_v1");
}

function saveTreeBuild() {
  BD_CARDS.treeEpoch++;
  const data = treeBuildData();
  try { localStorage.setItem(TREE.buildKey, JSON.stringify(data)); } catch (e) { /* 忽略隐私模式写入失败 */ }
  syncPlannerTreeToServer(data);
}
// Sync any previously saved localStorage planner tree once at page startup so `get_planner_tree` works even before opening the Passive Tree tab
try {
  const _initRawTree = storedPlannerTree();
  if (_initRawTree) {
    const _initObj = JSON.parse(_initRawTree);
    if (_initObj && typeof _initObj === "object") syncPlannerTreeToServer(_initObj);
  }
} catch (_) {}

function applyTreeBuild(data) {
  BD_CARDS.treeEpoch++;
  if (!data || typeof data !== "object") return false;
  if (!Array.isArray(data.passives) && (Array.isArray(data.n) || data.c)) {
    data = normalizeImportedTreeObj(data);
    if (!data) return false;
  }
  let opt = data.class_key ? (TREE.classOptions || []).find(o => String(o.key || "").toLowerCase() === String(data.class_key).toLowerCase()) : null;
  if (!opt && data.class) {
    const cl = String(data.class).toLowerCase();
    opt = (TREE.classOptions || []).find(o => o.name === data.class || String(o.key || "").toLowerCase() === cl);
  }
  let startId = (opt && opt.start) || data.class_start;
  if (!startId || !TREE.nodes[startId]) {
    const byName = TREE.classGroups.find(g => (g.names || []).includes(data.class));
    startId = byName ? byName.start : "";
  }
  if (!startId || !TREE.nodes[startId]) return false;
  if (!opt) opt = (TREE.classOptions || []).find(o => o.start === startId) || null;
  const group = TREE.classGroups.find(g => g.start === startId);
  if (!opt && !group) return false;
  TREE.startId = startId;
  TREE.classOptionKey = opt ? opt.key : "";
  TREE.classKey = opt ? (opt.name || opt.key) : (group.names[0] || "");
  if (opt) applyTreeClassOverrides(opt.key);
  const ws1Raw = new Set((data.weapon_set_1 || []).map(String));
  const ws2Raw = new Set((data.weapon_set_2 || []).map(String));
  const ws3Raw = new Set((data.weapon_set_3 || []).map(String));
  TREE.alloc = new Set([startId]);
  for (const id of data.passives || []) {
    const sid = String(id);
    const n = TREE.nodes[sid];
    if (n && !n.asc && !ws1Raw.has(sid) && !ws2Raw.has(sid) && !ws3Raw.has(sid)) {
      TREE.alloc.add(sid);
    }
  }
  TREE.set1 = new Set([...ws1Raw].filter(id => TREE.nodes[id] && !TREE.nodes[id].asc && !TREE.alloc.has(id)));
  TREE.set2 = new Set([...ws2Raw].filter(id => TREE.nodes[id] && !TREE.nodes[id].asc && !TREE.alloc.has(id)));
  TREE.set3 = new Set([...ws3Raw].filter(id => TREE.nodes[id] && !TREE.nodes[id].asc && !TREE.alloc.has(id)));
  TREE.attrChoices = {};
  if (data.attr_choices && typeof data.attr_choices === "object") {
    for (const [k, v] of Object.entries(data.attr_choices)) {
      if (TREE_ATTR_META[v] && TREE.nodes[k]) TREE.attrChoices[String(k)] = v;
    }
  }
  TREE.jewelRadii = {};
  if (data.jewel_radii && typeof data.jewel_radii === "object") {
    for (const [k, v] of Object.entries(data.jewel_radii)) {
      if (v && v.enabled && TREE.nodes[k]) {
        TREE.jewelRadii[String(k)] = {
          size: TREE_JEWEL_RADII[v.size] ? v.size : "medium",
          color: typeof v.color === "string" ? v.color : "#8ce06c",
          enabled: true,
        };
      }
    }
  }
  if (data.name) TREE.planName = String(data.name);
  TREE.wsMode = "main";
  TREE.ascKey = "";
  TREE.ascStartId = "";
  TREE.ascAlloc = new Set();
  TREE.anointId = data.anoint && TREE.nodes[data.anoint] ? data.anoint : "";
  buildTreeAscSelect();
  const sel = treeEl("tree-class-sel");
  if (sel) sel.value = opt ? opt.key : startId;
  const ascName = data.ascendancy || "";
  if (ascName) {
    const ascList = (opt && opt.ascendancies) || (group && group.ascendancies) || [];
    const item = ascList.find(a => a.name === ascName && a.start && TREE.nodes[a.start])
      || ascList.find(a => a.id === ascName && a.start && TREE.nodes[a.start])
      || ascList.find(a => a.name && (a.name.includes(ascName) || ascName.includes(a.name)) && a.start && TREE.nodes[a.start]);
    if (item) {
      TREE.ascKey = item.name;
      TREE.ascStartId = item.start;
      TREE.ascAlloc = new Set([item.start]);
      for (const id of data.ascendancy_passives || []) {
        const sid = String(id);
        const n = TREE.nodes[sid];
        if (n && n.asc === TREE.ascKey) TREE.ascAlloc.add(sid);
      }
    }
  }
  const classSel = treeEl("tree-class-sel");
  if (classSel) classSel.value = opt ? opt.key : startId;
  const ascSel = treeEl("tree-asc-sel");
  if (ascSel) ascSel.value = TREE.ascKey;
  treePruneOrphans("main");
  treePruneOrphans("asc");
  treeOnBuildChanged();
  return true;
}

function restoreTreeBuild() {
  const hash = location.hash || "";
  if (hash.indexOf("#POE2_10_") === 0 || hash.indexOf("#build=") === 0) {
    const parsed = decodeAnyTreeCode(hash);
    if (parsed && applyTreeBuild(parsed)) return true;
  }
  try {
    const raw = storedPlannerTree();
    if (raw && applyTreeBuild(JSON.parse(raw))) return true;
  } catch (e) { /* 忽略损坏缓存 */ }
  return false;
}

function exportTreeBuild() {
  const data = treeBuildData();
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `p2f-build-${(data.name || data.class || "build").replace(/[^\w\u4e00-\u9fa5]+/g, "_")}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  treeToast(ACTIVE_LANG === "us" ? "Exported build JSON" : zhLabel("构筑已导出为 JSON", "構築已匯出為 JSON"));
}

function importTreeBuild(input) {
  const file = input && input.files && input.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(reader.result);
      if (applyTreeBuild(data)) { focusTreeClass(); treeToast(ACTIVE_LANG === "us" ? "Build imported" : zhLabel("构筑已导入", "構築已匯入")); }
      else treeToast(ACTIVE_LANG === "us" ? "Invalid build file" : zhLabel("构筑文件格式不对，或职业起点无法识别", "構築檔案格式不對，或職業起點無法識別"), true);
    } catch (e) {
      treeToast(ACTIVE_LANG === "us" ? "Invalid JSON file" : zhLabel("构筑文件不是合法 JSON", "構築檔案不是合法 JSON"), true);
    }
  };
  reader.readAsText(file);
  input.value = "";
}

function treeB64Encode(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function treeB64Decode(text) {
  const normalized = text.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(normalized);
  const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function copyTreeBuildLink() {
  const isEn = ACTIVE_LANG === "us";
  const hash = "#" + encodePoe210Code();
  const url = location.origin + location.pathname + hash;
  history.replaceState(null, "", hash);
  const done = () => treeToast(isEn ? "Share link copied to clipboard" : zhLabel("构筑链接已复制到剪贴板", "構築連結已複製到剪貼簿"));
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url).then(done, () => treeToast(isEn ? "Link written to URL bar" : zhLabel("复制失败，链接已写进地址栏", "複製失敗，連結已寫進位址列"), true));
  } else {
    treeToast(isEn ? "Link written to URL bar" : zhLabel("链接已写进地址栏，手动复制即可", "連結已寫進位址列，手動複製即可"));
  }
}

/* ---------- 与 AI 算点联动 ---------- */
function clearTreePath() {
  TREE.aiNodes = new Set();
  TREE.aiEdges = new Set();
  TREE.aiLegs = [];
  TREE.aiCost = 0;
  TREE.aiStart = "";
  TREE.previewNodes = new Set();
  TREE.previewEdges = new Set();
  updateTreeStatusBar();
  requestTreeRender();
}

async function showPassivePathOnTree(res) {
  switchLeftTab("tree");
  await ensureTreeLoaded();
  const legs = (res && res.legs) || [];
  TREE.aiNodes = new Set();
  TREE.aiEdges = new Set();
  TREE.aiLegs = legs;
  TREE.aiCost = (res && res.total_points_required) || 0;
  TREE.aiStart = (res && res.start) || "";
  for (const leg of legs) {
    const path = leg.path || [];
    for (let i = 0; i < path.length; i++) {
      TREE.aiNodes.add(path[i].id);
      if (i > 0) TREE.aiEdges.add(treeEdgeKey(path[i - 1].id, path[i].id));
    }
  }
  const startName = TREE.aiStart;
  const group = TREE.classGroups.find(g =>
    (g.names || []).includes(startName) || (g.ascendancies || []).some(a => a.name === startName));
  if (group && group.start !== TREE.startId) setTreeClass(group.start, false);
  if (TREE.aiNodes.size) treeFocusNodes([...TREE.aiNodes]);
  updateTreeStatusBar();
  requestTreeRender();
  treeToast(`已高亮 AI 推荐路线：共 ${TREE.aiCost} 点`);
}

function applyTreeAiPath() {
  if (!TREE.aiLegs.length) return;
  let added = 0;
  let blocked = 0;
  for (const leg of TREE.aiLegs) {
    for (const step of leg.path || []) {
      const n = TREE.nodes[step.id];
      if (!n || n.asc || n.id === TREE.startId) continue;
      if (TREE.alloc.has(n.id)) continue;
      if (treeRemaining("main") <= 0) { blocked += 1; continue; }
      if (!treeCanEnter(n, "main")) continue;
      TREE.alloc.add(n.id);
      added += 1;
    }
  }
  treeOnBuildChanged();
  if (blocked) treeToast(`已加 ${added} 点；还有 ${blocked} 点因点数不足没加`, true);
  else treeToast(added ? `已按 AI 路线加 ${added} 点` : "这些节点已经都在加点里了");
}
