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
  if (n.asc) return TREE.ascAlloc.has(n.id) ? (isEn ? "Ascendancy" : zhLabel("已点·升华", "已點·昇華")) : "";
  if (TREE.alloc.has(n.id)) return n.id === TREE.startId ? (isEn ? "Class Start" : zhLabel("职业起点", "職業起點")) : treeWsLabel("main");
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
  let stats = n.choices ? ascEffects({stats:n.s,choices:n.choices},false) : (n.s && n.s.length) ? n.s.map(s => "• " + escHtml(s)).join("<br/>") : `<span style='color:var(--dim)'>${isEn ? "(No stats)" : zhLabel("（无词条）", "（無詞條）")}</span>`;
  let extra = "";
  if (n.f && n.f.length) extra += `<div style="margin-top:5px;color:var(--dim);font-style:italic">${escHtml(n.f[0])}</div>`;
  if (n.a) extra += `<div style="margin-top:5px;color:var(--gem-teal)"><strong>${isEn ? "Anoint: " : zhLabel("涂油：", "塗油：")}</strong>${escHtml(n.a)}</div>`;
  let hint;
  if (n.sp) hint = n.a ? (isEn ? "Anoint-only: click to toggle anoint (0 pts)" : zhLabel("涂油专属：点击标记/取消涂油（不占天赋点）", "塗油專屬：點選標記/取消塗油（不佔天賦點）")) : (isEn ? "Special node: cannot be allocated directly" : zhLabel("特殊机制节点：不能用天赋点直接点亮", "特殊機制節點：不能用天賦點直接點亮"));
  else if (n.id === TREE.startId || n.id === TREE.ascStartId) hint = isEn ? "Class start (free)" : zhLabel("职业起点（免费）", "職業起點（免費）");
  else if (pool === "asc") {
    if (!treeVisible(n)) hint = isEn ? "Select matching Ascendancy first" : zhLabel("先选择对应升华职业", "先選擇對應昇華職業");
    else if (inAsc) hint = isEn ? "Allocated · Click to refund (prunes children)" : zhLabel("已加点 · 点击退回（会移除其后的节点）", "已加點 · 點選退回（會移除其後的節點）");
    else if (TREE.previewOk && cost) hint = isEn ? `Click to allocate Ascendancy: +${cost} pts` : (ACTIVE_LANG === "tw" ? `點選加升華點：+${cost} 點` : `点击加升华点：+${cost} 点`);
    else hint = isEn ? "Not connected to Ascendancy start" : zhLabel("与当前升华加点不连通", "與當前昇華加點不連通");
  } else if (treeKind(n) === "jewel" || (treeKind(n) === "keystone" && !n.asc && !n.sp)) {
    const jst = treeJewelRadiusStats(n.id);
    if (jst) {
      const szMeta = TREE_JEWEL_RADII[(TREE.jewelRadii[n.id] && TREE.jewelRadii[n.id].size) || "medium"];
      extra += `<div style="margin-top:5px;color:#8ce06c">${isEn
        ? `Active Radius (${szMeta.en}): ${jst.notables} Notables · ${jst.smalls} Small (${jst.allocIn} allocated)`
        : (ACTIVE_LANG === "tw" ? `已啟用範圍（${szMeta.zh}）：核心 ${jst.notables} · 小點 ${jst.smalls}（已點 ${jst.allocIn}）` : `已激活范围（${szMeta.zh}）：核心 ${jst.notables} · 小点 ${jst.smalls}（已点 ${jst.allocIn}）`)}</div>`;
    }
    hint = treeKind(n) === "jewel"
      ? (isEn ? "Click for Jewel Radius / Controlled Metamorphosis popup" : zhLabel("点击弹出珠宝范围 / 受控蜕变模拟与加点", "點選彈出珠寶範圍 / 受控蛻變模擬與加點"))
      : (isEn ? "Click for From Nothing (700 remote) / allocate popup" : zhLabel("点击弹出「从无到有」隔空加点 / 分配节点", "點選彈出「從無到有」隔空加點 / 分配節點"));
  } else if (wsMode === "main") {
    if (inShared) hint = isEn ? "Allocated in Main · Click to refund (prunes branches)" : zhLabel("共用主干已加点 · 点击退回（会连带移除依赖分支）", "共用主幹已加點 · 點選退回（會連帶移除依賴分支）");
    else if (treeIsRemoteAllocatable(n.id)) hint = isEn ? "Click to remote-allocate (Ring / From Nothing): +1 pt" : zhLabel("点击隔空加点（受控蜕变 / 从无到有）：+1 点", "點選隔空加點（受控蛻變 / 從無到有）：+1 點");
    else if (TREE.previewOk && cost) hint = isEn ? `Click to allocate in Main: +${cost} pts` : (ACTIVE_LANG === "tw" ? `點選加入共用主幹：+${cost} 點` : `点击加入共用主干：+${cost} 点`);
    else if (!TREE.previewOk) hint = isEn ? "Not connected to Main trunk" : zhLabel("与当前主干不连通", "與當前主幹不連通");
    else hint = isEn ? "Click to allocate in Main" : zhLabel("点击加入共用主干", "點選加入共用主幹");
  } else {
    if (inShared) hint = isEn ? "Shared Trunk node · Switch to Main to refund" : zhLabel("共用主干节点 · 切回「主干」模式可退点", "共用主幹節點 · 切回「主幹」模式可退點");
    else if (inCurWs) hint = isEn ? `Allocated in ${wsLabel} · Click to refund branch` : (ACTIVE_LANG === "tw" ? `${wsLabel}已加點 · 點選退回該分支` : `${wsLabel}已加点 · 点击退回该分支`);
    else if (treeIsRemoteAllocatable(n.id)) hint = isEn ? `Click to remote-allocate in ${wsLabel}: +1 pt` : (ACTIVE_LANG === "tw" ? `點選隔空加入${wsLabel}（受控蛻變 / 從無到有）：+1 點` : `点击隔空加入${wsLabel}（受控蜕变 / 从无到有）：+1 点`);
    else if (TREE.previewOk && cost) hint = isEn ? `Click to allocate in ${wsLabel}: +${cost} pts` : (ACTIVE_LANG === "tw" ? `點選加入${wsLabel}：+${cost} 點` : `点击加入${wsLabel}：+${cost} 点`);
    else if (!TREE.previewOk) hint = isEn ? `Not connected to Main / ${wsLabel}` : (ACTIVE_LANG === "tw" ? `與主幹 / ${wsLabel}不連通` : `与主干 / ${wsLabel}不连通`);
    else hint = isEn ? `Click to allocate in ${wsLabel}` : (ACTIVE_LANG === "tw" ? `點選加入${wsLabel}` : `点击加入${wsLabel}`);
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
      const blob = ascWords({id:n.id,name:n.n,alias:n.alias,stats:[n.t,n.asc,...(n.s||[])],choices:n.choices});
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
