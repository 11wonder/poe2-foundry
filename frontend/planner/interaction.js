/* ---------- 交互 ---------- */
let treeEventsBound = false;
function initTreeEvents() {
  if (treeEventsBound) return;
  treeEventsBound = true;
  const cv = treeEl("tree-canvas");
  const box = treeEl("tree-canvas-box");
  if (!cv || !box) return;

  if (window.ResizeObserver) {
    new ResizeObserver(() => { if (TREE.loaded) { resizeTreeCanvas(); requestTreeRender(); } }).observe(box);
  } else {
    window.addEventListener("resize", () => { if (TREE.loaded) { resizeTreeCanvas(); requestTreeRender(); } });
  }

  cv.addEventListener("wheel", e => {
    e.preventDefault();
    if (TREE.jewelPopId) closeTreeJewelPop();
    const rect = cv.getBoundingClientRect();
    const factor = e.deltaY < 0 ? 1.16 : 0.86;
    zoomTree(factor, e.clientX - rect.left, e.clientY - rect.top);
  }, { passive: false });

  cv.addEventListener("mousedown", e => {
    if (e.button !== 0) return;
    TREE.drag = true;
    TREE.dragMoved = false;
    TREE.lastX = e.clientX;
    TREE.lastY = e.clientY;
  });

  window.addEventListener("mousemove", e => {
    if (!TREE.drag) return;
    const dx = e.clientX - TREE.lastX;
    const dy = e.clientY - TREE.lastY;
    if (Math.abs(dx) + Math.abs(dy) > 3) {
      TREE.dragMoved = true;
      if (TREE.jewelPopId) closeTreeJewelPop();
    }
    TREE.ox += dx;
    TREE.oy += dy;
    TREE.lastX = e.clientX;
    TREE.lastY = e.clientY;
    requestTreeRender();
  });

  window.addEventListener("mouseup", () => { TREE.drag = false; });

  cv.addEventListener("mousemove", e => {
    if (TREE.drag) { treeHideTip(); return; }
    const rect = cv.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const hit = treeHitTest(mx, my);
    const nextId = hit ? hit.id : null;
    if (nextId !== TREE.hoverId) {
      TREE.hoverId = nextId;
      if (hit) {
        treeRecomputePreview(hit.id);
        if (TREE.jewelPopId !== hit.id) treeShowTip(hit, mx, my);
        else treeHideTip();
      } else {
        TREE.previewNodes = new Set();
        TREE.previewEdges = new Set();
        treeHideTip();
      }
      requestTreeRender();
    } else if (hit) {
      treeMoveTip(mx, my);
    }
  });

  cv.addEventListener("mouseleave", () => {
    TREE.hoverId = null;
    TREE.previewNodes = new Set();
    TREE.previewEdges = new Set();
    treeHideTip();
    requestTreeRender();
  });

  cv.addEventListener("click", e => {
    if (TREE.dragMoved) { TREE.dragMoved = false; return; }
    const rect = cv.getBoundingClientRect();
    const hit = treeHitTest(e.clientX - rect.left, e.clientY - rect.top);
    if (!hit) { closeTreeJewelPop(); TREE.selectedId = null; renderTreeSide(); requestTreeRender(); return; }
    treeClickNode(hit.id);
  });

  cv.addEventListener("contextmenu", e => {
    const rect = cv.getBoundingClientRect();
    const hit = treeHitTest(e.clientX - rect.left, e.clientY - rect.top);
    if (!hit || !treeIsAllocated(hit.id) || !treeIsAttrNode(hit)) return;
    e.preventDefault();
    const order = ["str", "dex", "int"];
    const cur = TREE.attrChoices[hit.id] || "";
    const next = order[(order.indexOf(cur) + 1) % order.length];
    setTreeAttrChoice(hit.id, next);
  });

  document.addEventListener("keydown", e => {
    if (onTreeWeaponSetHotkey(e)) return;
    if (e.key !== "Escape") return;
    const view = document.getElementById("view-tree");
    if (!view || !view.classList.contains("active")) return;
    if (TREE.jewelPopId) { closeTreeJewelPop(); return; }
    if (view.classList.contains("tree-zoomed")) { toggleTreeFullscreen(); return; }
    const input = treeEl("tree-search-input");
    if (input && input.value) { input.value = ""; onTreeSearchInput(); }
  });
}

const TREE_WS_HOTKEYS = { q: "main", w: "set1", e: "set2", r: "set3" };

function treeHotkeyTypingTarget(el) {
  if (!el || el === document.body) return false;
  const tag = (el.tagName || "").toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" || el.isContentEditable;
}

function treeCanvasHotkeysActive() {
  const view = document.getElementById("view-tree");
  const box = treeEl("tree-canvas-box");
  return !!(view && view.classList.contains("active") && box && box.matches(":hover"));
}

function onTreeWeaponSetHotkey(e) {
  if (e.repeat || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return false;
  const mode = TREE_WS_HOTKEYS[(e.key || "").toLowerCase()];
  if (!mode || !treeCanvasHotkeysActive() || treeHotkeyTypingTarget(e.target)) return false;
  if (mode === "set3" && !treeSupportsSet3()) {
    e.preventDefault();
    return true;
  }
  e.preventDefault();
  setTreeWsMode(mode);
  return true;
}

function treeHitTest(mx, my) {
  let best = null;
  let bestD = Infinity;
  for (const n of TREE.list) {
    if (!treeVisible(n)) continue;
    const sx = n.x * TREE.scale + TREE.ox;
    const sy = n.y * TREE.scale + TREE.oy;
    const dx = sx - mx, dy = sy - my;
    if (Math.abs(dx) > 20 || Math.abs(dy) > 20) continue;
    const d = Math.hypot(dx, dy);
    const hitR = Math.max(7, treeFrameRadius(n) * TREE.scale);
    if (d <= hitR && d < bestD) { bestD = d; best = n; }
  }
  return best;
}

/* ---------- 悬浮提示 ---------- */
function treeNodeRoleBadge(n) {
  const isEn = ACTIVE_LANG === "us";
  if (n.asc) return TREE.ascAlloc.has(n.id) ? (isEn ? "Ascendancy" : "已点·升华") : "";
  if (TREE.alloc.has(n.id)) return n.id === TREE.startId ? (isEn ? "Class Start" : "职业起点") : treeWsLabel("main");
  const ws = treeNodeWsList(n.id);
  if (ws.length) return ws.map(k => treeWsLabel(k)).join(" / ");
  return "";
}

function treeTipHtml(n) {
  const isEn = ACTIVE_LANG === "us";
  const pool = treeNodePool(n);
  const wsMode = TREE.wsMode;
  const wsLabel = treeWsLabel(wsMode);
  const inShared = TREE.alloc.has(n.id);
  const inAsc = TREE.ascAlloc.has(n.id);
  const inCurWs = wsMode !== "main" && treeWsSet(wsMode).has(n.id);
  const roleBadge = treeNodeRoleBadge(n);
  const cost = TREE.previewCost > 0 ? TREE.previewCost : 0;
  let stats = n.choices ? ascEffects({stats:n.s,choices:n.choices},false) : (n.s && n.s.length) ? n.s.map(s => "• " + escHtml(s)).join("<br/>") : `<span style='color:var(--dim)'>${isEn ? "(No stats)" : "（无词条）"}</span>`;
  let extra = "";
  if (n.f && n.f.length) extra += `<div style="margin-top:5px;color:var(--dim);font-style:italic">${escHtml(n.f[0])}</div>`;
  if (n.a) extra += `<div style="margin-top:5px;color:var(--gem-teal)"><strong>${isEn ? "Anoint: " : "涂油："}</strong>${escHtml(n.a)}</div>`;
  let hint;
  if (n.sp) hint = n.a ? (isEn ? "Anoint-only: click to toggle anoint (0 pts)" : "涂油专属：点击标记/取消涂油（不占天赋点）") : (isEn ? "Special node: cannot be allocated directly" : "特殊机制节点：不能用天赋点直接点亮");
  else if (n.id === TREE.startId || n.id === TREE.ascStartId) hint = isEn ? "Class start (free)" : "职业起点（免费）";
  else if (pool === "asc") {
    if (!treeVisible(n)) hint = isEn ? "Select matching Ascendancy first" : "先选择对应升华职业";
    else if (inAsc) hint = isEn ? "Allocated · Click to refund (prunes children)" : "已加点 · 点击退回（会移除其后的节点）";
    else if (TREE.previewOk && cost) hint = isEn ? `Click to allocate Ascendancy: +${cost} pts` : `点击加升华点：+${cost} 点`;
    else hint = isEn ? "Not connected to Ascendancy start" : "与当前升华加点不连通";
  } else if (treeKind(n) === "jewel" || (treeKind(n) === "keystone" && !n.asc && !n.sp)) {
    const jst = treeJewelRadiusStats(n.id);
    if (jst) {
      const szMeta = TREE_JEWEL_RADII[(TREE.jewelRadii[n.id] && TREE.jewelRadii[n.id].size) || "medium"];
      extra += `<div style="margin-top:5px;color:#8ce06c">${isEn
        ? `Active Radius (${szMeta.en}): ${jst.notables} Notables · ${jst.smalls} Small (${jst.allocIn} allocated)`
        : `已激活范围（${szMeta.zh}）：核心 ${jst.notables} · 小点 ${jst.smalls}（已点 ${jst.allocIn}）`}</div>`;
    }
    hint = treeKind(n) === "jewel"
      ? (isEn ? "Click for Jewel Radius / Controlled Metamorphosis popup" : "点击弹出珠宝范围 / 受控蜕变模拟与加点")
      : (isEn ? "Click for From Nothing (700 remote) / allocate popup" : "点击弹出「从无到有」隔空加点 / 分配节点");
  } else if (wsMode === "main") {
    if (inShared) hint = isEn ? "Allocated in Main · Click to refund (prunes branches)" : "共用主干已加点 · 点击退回（会连带移除依赖分支）";
    else if (treeIsRemoteAllocatable(n.id)) hint = isEn ? "Click to remote-allocate (Ring / From Nothing): +1 pt" : "点击隔空加点（受控蜕变 / 从无到有）：+1 点";
    else if (TREE.previewOk && cost) hint = isEn ? `Click to allocate in Main: +${cost} pts` : `点击加入共用主干：+${cost} 点`;
    else if (!TREE.previewOk) hint = isEn ? "Not connected to Main trunk" : "与当前主干不连通";
    else hint = isEn ? "Click to allocate in Main" : "点击加入共用主干";
  } else {
    if (inShared) hint = isEn ? "Shared Trunk node · Switch to Main to refund" : "共用主干节点 · 切回「主干」模式可退点";
    else if (inCurWs) hint = isEn ? `Allocated in ${wsLabel} · Click to refund branch` : `${wsLabel}已加点 · 点击退回该分支`;
    else if (treeIsRemoteAllocatable(n.id)) hint = isEn ? `Click to remote-allocate in ${wsLabel}: +1 pt` : `点击隔空加入${wsLabel}（受控蜕变 / 从无到有）：+1 点`;
    else if (TREE.previewOk && cost) hint = isEn ? `Click to allocate in ${wsLabel}: +${cost} pts` : `点击加入${wsLabel}：+${cost} 点`;
    else if (!TREE.previewOk) hint = isEn ? `Not connected to Main / ${wsLabel}` : `与主干 / ${wsLabel}不连通`;
    else hint = isEn ? `Click to allocate in ${wsLabel}` : `点击加入${wsLabel}`;
  }
  return `<div class="tree-tip-hdr">${escHtml(n.n || n.id)} <span>${escHtml(n.t)}${n.asc ? " · " + escHtml(n.asc) : ""}${roleBadge ? " · " + escHtml(roleBadge) : ""}</span></div>` +
    `<div class="tree-tip-body">${stats}${extra}<div class="tree-tip-hint">${escHtml(hint)}</div></div>`;
}

function treeHideTip() {
  const tip = treeEl("tree-tip");
  if (tip) tip.style.display = "none";
}

function treeShowTip(n, mx, my) {
  const tip = treeEl("tree-tip");
  if (!tip) return;
  tip.innerHTML = treeTipHtml(n);
  tip.style.display = "block";
  treeMoveTip(mx, my);
}

function treeMoveTip(mx, my) {
  const tip = treeEl("tree-tip");
  const box = treeEl("tree-canvas-box");
  if (!tip || !box || tip.style.display === "none") return;
  const pad = 14;
  const w = tip.offsetWidth || 260;
  const h = tip.offsetHeight || 120;
  let x = mx + pad;
  let y = my + pad;
  if (x + w > box.clientWidth - 8) x = Math.max(8, mx - w - pad);
  if (y + h > box.clientHeight - 8) y = Math.max(8, box.clientHeight - h - 8);
  tip.style.left = x + "px";
  tip.style.top = y + "px";
}

function treeToast(msg, warn) {
  const el = treeEl("tree-toast");
  if (!el) return;
  el.textContent = msg;
  el.className = "tree-toast show" + (warn ? " is-warn" : "");
  clearTimeout(treeToast._timer);
  treeToast._timer = setTimeout(() => { el.className = "tree-toast" + (warn ? " is-warn" : ""); }, 2600);
}

/* ---------- 搜索 ---------- */
function onTreeSearchInput() {
  const input = treeEl("tree-search-input");
  const q = (input && input.value ? input.value : "").trim().toLowerCase();
  TREE.searchQ = q;
  TREE.searchHits = new Set();
  TREE.searchList = [];
  if (q) {
    const kws = q.split(/\s+/).filter(Boolean);
    for (const n of TREE.list) {
      if (!treeVisible(n)) continue;
      const blob = ascWords({name:n.n,alias:n.alias,stats:[n.t,n.asc,...(n.s||[])],choices:n.choices});
      if (kws.every(k => blob.includes(k))) {
        TREE.searchHits.add(n.id);
        TREE.searchList.push(n.id);
      }
    }
  }
  renderTreeSide();
  requestTreeRender();
}

function onTreeSearchKey(e) {
  if (e.key !== "Enter") return;
  if (TREE.searchList.length) treeFocusNode(TREE.searchList[0]);
}

function searchTreeNodes(focus) {
  onTreeSearchInput();
  if (focus && TREE.searchList.length) treeFocusNode(TREE.searchList[0]);
}

function treeFocusNode(id) {
  const n = TREE.nodes[id];
  if (!n) return;
  TREE.selectedId = id;
  treeCenterOn(n.x, n.y, Math.max(TREE.scale, 0.2));
  treeRecomputePreview(id);
  renderTreeSide();
  requestTreeRender();
}
