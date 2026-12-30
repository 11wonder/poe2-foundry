/* ---------- 侧栏 / 方案抽屉 / 属性与珠宝模拟 ---------- */
const TREE_ATTR_META = {
  str: { zh: "力量", en: "Strength", shortZh: "力", shortEn: "S", color: "#f07167" },
  dex: { zh: "敏捷", en: "Dexterity", shortZh: "敏", shortEn: "D", color: "#57e396" },
  int: { zh: "智慧", en: "Intelligence", shortZh: "智", shortEn: "I", color: "#6eb5ff" },
};
const TREE_JEWEL_RADII = {
  // PoE2 1.0 Circular Jewels (Time-Lost / Against the Darkness)
  small:            { r: 700,  inner: 0,    zh: "小",    en: "Small",    sub: "700",       group: "circle", remote: false },
  medium:           { r: 805,  inner: 0,    zh: "中",    en: "Medium",   sub: "805",       group: "circle", remote: false },
  large:            { r: 910,  inner: 0,    zh: "大",    en: "Large",    sub: "910",       group: "circle", remote: false },
  veryLarge:        { r: 1050, inner: 0,    zh: "超大",  en: "V.Large",  sub: "1050",      group: "circle", remote: false },
  // PoE2 1.0 Controlled Metamorphosis (Annulus Rings — Remote Allocation!)
  ring_tiny:        { r: 665,  inner: 455,  zh: "极小环", en: "Tiny",    sub: "455-665",   group: "ring",   remote: true },
  ring_small:       { r: 770,  inner: 560,  zh: "小环",   en: "Small",   sub: "560-770",   group: "ring",   remote: true },
  ring_medium:      { r: 875,  inner: 665,  zh: "中环",   en: "Medium",  sub: "665-875",   group: "ring",   remote: true },
  ring_mediumLarge: { r: 980,  inner: 770,  zh: "中大环", en: "Med-L",   sub: "770-980",   group: "ring",   remote: true },
  ring_large:       { r: 1085, inner: 875,  zh: "大环",   en: "Large",   sub: "875-1085",  group: "ring",   remote: true },
  ring_veryLarge:   { r: 1190, inner: 980,  zh: "超大环", en: "V.Large", sub: "980-1190",  group: "ring",   remote: true },
  ring_massive:     { r: 1365, inner: 1155, zh: "巨环",   en: "Massive", sub: "1155-1365", group: "ring",   remote: true },
  ring_huge:        { r: 1470, inner: 1260, zh: "极巨环", en: "Huge",    sub: "1260-1470", group: "ring",   remote: true },
  // PoE2 1.0 From Nothing (Keystone Small Radius 700 — Remote Allocation!)
  fromNothing:      { r: 700,  inner: 0,    zh: "从无到有", en: "From Nothing", sub: "700", group: "keystone", remote: true, isFromNothing: true },
};
const TREE_JEWEL_CIRCLE_KEYS = ["small", "medium", "large", "veryLarge"];
const TREE_JEWEL_RING_KEYS = ["ring_tiny", "ring_small", "ring_medium", "ring_mediumLarge", "ring_large", "ring_veryLarge", "ring_massive", "ring_huge"];
const TREE_JEWEL_COLORS = ["#8ce06c", "#56CCF2", "#f472b6", "#a78bfa", "#f59e0b", "#34d399"];

function treeIsAttrNode(n) {
  if (!n || n.asc) return false;
  const blob = (n.n || "") + " " + (n.s || []).join(" ");
  return /^Attribute\b|\(能力\)|任何能力值\+5|\+5 to any Attribute/i.test(blob);
}

function setTreeAttrChoice(id, attrKey) {
  if (!TREE.nodes[id]) return;
  if (!TREE_ATTR_META[attrKey]) delete TREE.attrChoices[id];
  else TREE.attrChoices[id] = attrKey;
  TREE.selectedId = id;
  saveTreeBuild();
  renderTreeSide();
  requestTreeRender();
  const am = TREE_ATTR_META[attrKey];
  if (am) {
    treeToast(ACTIVE_LANG === "us" ? `Attribute node set to +5 ${am.en}` : (ACTIVE_LANG === "tw" ? `屬性節點已切換為 +5 ${am.zh}` : `属性节点已切换为 +5 ${am.zh}`));
  }
}

function treeNormalizeJewelSizeKey(raw) {
  if (!raw) return "medium";
  if (TREE_JEWEL_RADII[raw]) return raw;
  const map = {
    very_large: "veryLarge", verylarge: "veryLarge",
    ringTiny: "ring_tiny", ringSmall: "ring_small", ringMedium: "ring_medium",
    ringMediumLarge: "ring_mediumLarge", ringLarge: "ring_large", ringVeryLarge: "ring_veryLarge",
    ringMassive: "ring_massive", ringHuge: "ring_huge",
    from_nothing: "fromNothing", fromnothing: "fromNothing",
    tiny: "ring_tiny", mediumLarge: "ring_mediumLarge", massive: "ring_massive", huge: "ring_huge",
  };
  return map[raw] || map[String(raw).toLowerCase()] || "medium";
}

function toggleTreeJewelSize(id, sizeKey) {
  if (!TREE.nodes[id] || !TREE_JEWEL_RADII[sizeKey]) return;
  const cur = TREE.jewelRadii[id];
  if (cur && cur.enabled && cur.size === sizeKey) {
    // Clicking the active size again cancels/removes the jewel!
    delete TREE.jewelRadii[id];
  } else {
    const defaultCol = TREE_JEWEL_RADII[sizeKey].isFromNothing
      ? "#e5b968"
      : ((cur && cur.color) || TREE._pendingJewelColor || TREE_JEWEL_COLORS[0]);
    TREE.jewelRadii[id] = { size: sizeKey, color: defaultCol, enabled: true };
  }
  treeOnBuildChanged();
  if (TREE.jewelPopId === id) renderTreeJewelPop();
}

function setTreeJewelColor(id, color) {
  if (!TREE.nodes[id]) return;
  const cur = TREE.jewelRadii[id];
  if (cur && cur.enabled) {
    cur.color = color;
    treeOnBuildChanged();
  } else {
    TREE._pendingJewelColor = color;
  }
  if (TREE.jewelPopId === id) renderTreeJewelPop();
}

function removeTreeJewelRadius(id) {
  if (!TREE.jewelRadii[id]) return;
  delete TREE.jewelRadii[id];
  treeOnBuildChanged();
  if (TREE.jewelPopId === id) renderTreeJewelPop();
}

function treeJewelRadiusStats(id) {
  const jcfg = TREE.jewelRadii[id];
  const jn = TREE.nodes[id];
  if (!jcfg || !jcfg.enabled || !jn) return null;
  const spec = TREE_JEWEL_RADII[jcfg.size] || TREE_JEWEL_RADII.medium;
  const outer = spec.r;
  const inner = spec.inner || 0;
  let notables = 0, smalls = 0, allocIn = 0;
  for (const n of TREE.list) {
    if (n.id === id || n.asc || n.sp) continue;
    const d = Math.hypot(n.x - jn.x, n.y - jn.y);
    if (d >= inner && d <= outer) {
      const k = treeKind(n);
      if (k === "notable") notables++;
      else if (k === "normal") smalls++;
      if (treeIsActiveAllocated(n.id)) allocIn++;
    }
  }
  return { notables, smalls, allocIn, r: outer, inner };
}

function closeTreeJewelPop() {
  TREE.jewelPopId = null;
  const pop = treeEl("tree-jewel-pop");
  if (pop) pop.style.display = "none";
}

function openTreeJewelPop(id) {
  const n = TREE.nodes[id];
  const kind = n ? treeKind(n) : "";
  if (!n || (kind !== "jewel" && kind !== "keystone")) return;
  TREE.jewelPopId = id;
  treeHideTip();
  renderTreeJewelPop();
}

function renderTreeJewelPop() {
  const pop = treeEl("tree-jewel-pop");
  const box = treeEl("tree-canvas-box");
  if (!pop || !box) return;
  const id = TREE.jewelPopId;
  const n = id ? TREE.nodes[id] : null;
  if (!n) { pop.style.display = "none"; return; }
  const isEn = ACTIVE_LANG === "us";
  const kind = treeKind(n);
  const jcfg = TREE.jewelRadii[id] || null;
  const activeSize = (jcfg && jcfg.enabled) ? jcfg.size : "";
  const activeCol = (jcfg && jcfg.color) || TREE._pendingJewelColor || TREE_JEWEL_COLORS[0];
  const jst = treeJewelRadiusStats(id);
  const inShared = TREE.alloc.has(id);
  const inCurWs = TREE.wsMode !== "main" && treeWsSet(TREE.wsMode).has(id);

  let actionBtn = "";
  if (inShared && TREE.wsMode === "main") {
    actionBtn = `<button type="button" class="btn btn-gold-outline" onclick="treeClickNode('${escAttr(id)}', true)">${isEn ? "Unallocate" : "取消分配"}</button>`;
  } else if (inShared && TREE.wsMode !== "main") {
    actionBtn = `<span style="font-size:11px;color:var(--muted)">${isEn ? "In Shared Trunk" : zhLabel("共用主干已点", "共用主幹已點")}</span>`;
  } else if (inCurWs) {
    actionBtn = `<button type="button" class="btn btn-gold-outline" onclick="treeClickNode('${escAttr(id)}', true)">${isEn ? "Unallocate" : "取消分配"}</button>`;
  } else {
    const path = treeFindPath("main", id);
    const baseSet = treeModeBaseSet("main");
    const cost = path ? path.filter(x => !baseSet.has(x)).length : 0;
    actionBtn = path
      ? `<button type="button" class="btn btn-gold-outline" onclick="treeClickNode('${escAttr(id)}', true); openTreeJewelPop('${escAttr(id)}')">${isEn ? `Allocate (+${cost} pts)` : (ACTIVE_LANG === "tw" ? `分配節點 (+${cost} 點)` : `分配节点 (+${cost} 点)`)}</button>`
      : `<span style="font-size:11px;color:var(--muted)">${isEn ? "Disconnected" : zhLabel("不连通", "不連通")}</span>`;
  }

  const footInfo = jst
    ? `<span style="font-size:11.5px;color:var(--muted)">${isEn
        ? `Core <b style="color:var(--gold-strong)">${jst.notables}</b> · Small <b>${jst.smalls}</b> (${jst.allocIn} alloc)`
        : (ACTIVE_LANG === "tw" ? `核心 <b style="color:var(--gold-strong)">${jst.notables}</b> · 小點 <b>${jst.smalls}</b>（已點 ${jst.allocIn}）` : `核心 <b style="color:var(--gold-strong)">${jst.notables}</b> · 小点 <b>${jst.smalls}</b>（已点 ${jst.allocIn}）`)}</span>`
    : `<span style="font-size:11.5px;color:var(--muted)">${isEn ? "Pick a radius above (click again to cancel)" : zhLabel("选择上方范围预览覆盖（再点取消）", "選擇上方範圍預覽覆蓋（再點取消）")}</span>`;

  let bodyHtml = "";
  if (kind === "keystone") {
    const statsHtml = (n.s && n.s.length)
      ? `<div style="font-size:12.5px;line-height:1.55;color:var(--mod-blue)">${n.s.map(s => escHtml(s)).join("<br/>")}</div>`
      : "";
    const fnOn = activeSize === "fromNothing";
    bodyHtml = `
      ${statsHtml}
      <button type="button" class="tree-fn-btn${fnOn ? " active" : ""}" onclick="toggleTreeJewelSize('${escAttr(id)}','fromNothing')">
        ${isEn
          ? `${fnOn ? "✓ " : ""}From Nothing (1.0 Small · 700 · Remote Alloc)`
          : (ACTIVE_LANG === "tw" ? `${fnOn ? "✓ " : ""}從無到有（1.0 小範圍 · 700 · 隔空加點）` : `${fnOn ? "✓ " : ""}从无到有（1.0 小范围 · 700 · 隔空加点）`)}
      </button>`;
  } else {
    const colorsHtml = `
      <div class="tree-jewel-colors">
        ${TREE_JEWEL_COLORS.map(col =>
          `<button type="button" class="tree-jewel-dot${activeCol === col ? " active" : ""}" style="background:${col};width:20px;height:20px" onclick="setTreeJewelColor('${escAttr(id)}','${col}')"></button>`
        ).join("")}
      </div>`;
    const circleHtml = `
      <div class="tree-jewel-sec-hd">
        <span>${isEn ? "Circular Radius (Time-Lost / Against the Darkness)" : zhLabel("圆形范围珠宝（失落时空 / 抗衡黑暗）", "圓形範圍珠寶（失落時空 / 抗衡黑暗）")}</span>
        <small>${isEn ? "1.0 Base" : zhLabel("1.0 基准", "1.0 基準")}</small>
      </div>
      <div class="tree-jewel-grid">
        ${TREE_JEWEL_CIRCLE_KEYS.map(sk => {
          const sm = TREE_JEWEL_RADII[sk];
          return `<button type="button" class="tree-jewel-tile${activeSize === sk ? " active" : ""}" onclick="toggleTreeJewelSize('${escAttr(id)}','${sk}')">
            <span class="t-nm">${isEn ? sm.en : sm.zh}</span>
            <span class="t-r">${sm.sub}</span>
          </button>`;
        }).join("")}
      </div>`;
    const ringHtml = `
      <div class="tree-jewel-sec-hd">
        <span>${isEn ? "Controlled Metamorphosis (Ring · Remote Alloc)" : zhLabel("受控蜕变（环形 · 支持隔空加点）", "受控蛻變（環形 · 支援隔空加點）")}</span>
      </div>
      <div class="tree-jewel-grid">
        ${TREE_JEWEL_RING_KEYS.map(sk => {
          const sm = TREE_JEWEL_RADII[sk];
          return `<button type="button" class="tree-jewel-tile${activeSize === sk ? " active" : ""}" onclick="toggleTreeJewelSize('${escAttr(id)}','${sk}')">
            <span class="t-nm">${isEn ? sm.en : sm.zh}</span>
            <span class="t-r">${sm.sub}</span>
          </button>`;
        }).join("")}
      </div>`;
    bodyHtml = colorsHtml + circleHtml + ringHtml;
  }

  const hdrTitle = kind === "jewel"
    ? (isEn ? `Jewel Socket #${id}` : (ACTIVE_LANG === "tw" ? `珠寶插槽 #${id}` : `珠宝插槽 #${id}`))
    : (n.n || id);

  pop.innerHTML = `
    <div class="tree-jewel-pop-hdr">
      <span class="tree-jewel-pop-title">${escHtml(hdrTitle)}</span>
      <button type="button" class="tree-jewel-pop-x" onclick="closeTreeJewelPop()">×</button>
    </div>
    <div class="tree-jewel-pop-body">
      ${bodyHtml}
      <div class="tree-jewel-pop-ft">
        ${footInfo}
        ${actionBtn}
      </div>
    </div>`;

  pop.style.display = "block";
  const sx = n.x * TREE.scale + TREE.ox;
  const sy = n.y * TREE.scale + TREE.oy;
  const pw = pop.offsetWidth || 344;
  const ph = pop.offsetHeight || 260;
  const pad = 16;
  let left = sx + pad;
  let top = sy - ph / 2;
  if (left + pw > box.clientWidth - 10) left = Math.max(10, sx - pw - pad);
  if (top + ph > box.clientHeight - 10) top = box.clientHeight - ph - 10;
  if (top < 10) top = 10;
  if (left < 10) left = 10;
  pop.style.left = Math.round(left) + "px";
  pop.style.top = Math.round(top) + "px";
}

function toggleTreePlans() {
  const box = treeEl("tree-canvas-box");
  const fit = treeFitSize();
  const center = treeToWorld(fit.left + fit.w / 2, fit.h / 2);
  TREE.plansOpen = !TREE.plansOpen;
  if (TREE.plansOpen && box && box.clientWidth < 960 && TREE.sideOpen) {
    TREE.sideOpen = false;
    const side = treeEl("tree-side");
    if (side) side.classList.add("collapsed");
  }
  renderTreePlansDrawer();
  renderTreeHud();
  treeCenterOn(center[0], center[1], TREE.scale);
}

function toggleTreeSide() {
  const box = treeEl("tree-canvas-box");
  const fit = treeFitSize();
  const center = treeToWorld(fit.left + fit.w / 2, fit.h / 2);
  TREE.sideOpen = !TREE.sideOpen;
  if (TREE.sideOpen && box && box.clientWidth < 960 && TREE.plansOpen) {
    TREE.plansOpen = false;
    renderTreePlansDrawer();
  }
  const side = treeEl("tree-side");
  if (side) side.classList.toggle("collapsed", !TREE.sideOpen);
  renderTreeHud();
  renderTreeSide();
  treeCenterOn(center[0], center[1], TREE.scale);
}

function toggleTreeFullscreen() {
  const view = treeEl("view-tree");
  if (!view) return;
  const fit = treeFitSize();
  const center = treeToWorld(fit.left + fit.w / 2, fit.h / 2);
  const zoomed = view.classList.toggle("tree-zoomed");
  const btn = treeEl("tree-fs-btn");
  const isEn = ACTIVE_LANG === "us";
  if (btn) btn.textContent = zoomed ? (isEn ? "Exit Fullscreen" : zhLabel("退出全屏", "退出全螢幕")) : (isEn ? "Fullscreen" : zhLabel("全屏", "全螢幕"));
  setTimeout(() => {
    resizeTreeCanvas();
    treeCenterOn(center[0], center[1], TREE.scale);
  }, 40);
}

function renderTreeHud() {
  const hud = treeEl("tree-hud");
  if (!hud) return;
  const isEn = ACTIVE_LANG === "us";
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  const spent = treeSpent("main");
  const ascSpent = treeSpent("asc");
  const s1 = TREE.set1.size, s2 = TREE.set2.size, s3 = TREE.set3.size;
  const plansBtn = TREE.plansOpen ? "" : `<button class="tree-hud-btn" onclick="toggleTreePlans()">${isEn ? "Plans" : zhLabel("天赋方案", "天賦方案")}${TREE.plans.length ? ` (${TREE.plans.length})` : ""}</button>`;
  const undoBtn = (Array.isArray(TREE.aiUndoStack) && TREE.aiUndoStack.length)
    ? `<button class="tree-hud-btn is-undo" onclick="undoAiPlannerTreeUpdate()">${isEn ? "↶ Undo AI Edit" : zhLabel("↶ 撤销 AI 修改", "↶ 撤銷 AI 修改")}</button>`
    : "";
  const toggle = TREE.sideOpen ? "" : `<button class="tree-hud-btn" onclick="toggleTreeSide()">${escHtml(t.treePanelBtn)}</button>`;
  const anoint = TREE.anointId ? `<span class="tree-pts is-anoint">Anoint <strong>1</strong></span>` : "";
  const wsChips =
    (s1 ? `<span class="tree-pts is-ws1">${isEn ? "Set I" : "武器 I"} <strong>${s1}</strong></span>` : "") +
    (s2 ? `<span class="tree-pts is-ws2">${isEn ? "Set II" : "武器 II"} <strong>${s2}</strong></span>` : "") +
    (s3 ? `<span class="tree-pts is-ws3">${isEn ? "Set III" : "武器 III"} <strong>${s3}</strong></span>` : "");
  const activeRadii = Object.entries(TREE.jewelRadii || {}).filter(([jid, jc]) => jc && jc.enabled && TREE.nodes[jid]);
  const radiiHtml = activeRadii.length
    ? `<div class="tree-radii-bar">` + activeRadii.map(([jid, jc]) => {
        const jn = TREE.nodes[jid];
        const sm = TREE_JEWEL_RADII[jc.size] || TREE_JEWEL_RADII.medium;
        const jst = treeJewelRadiusStats(jid);
        const lbl = sm.isFromNothing
          ? `${_bdShortNodeName(jn.n || jid)} · ${isEn ? "From Nothing" : zhLabel("从无到有", "從無到有")}`
          : `#${jid} · ${isEn ? sm.en : sm.zh}`;
        const cntTxt = jst ? (isEn ? ` ${jst.notables}N/${jst.smalls}S` : ` 核心${jst.notables}·小${jst.smalls}`) : "";
        return `<span class="tree-radii-pill" onclick="treeFocusNode('${escAttr(jid)}'); openTreeJewelPop('${escAttr(jid)}')" title="${isEn ? "Click to focus & edit" : zhLabel("点击定位并调整", "點選定位並調整")}">
          <span class="rdot" style="background:${escAttr(jc.color || "#8ce06c")}"></span>
          <span>${escHtml(lbl)}<small style="color:var(--muted)">${escHtml(cntTxt)}</small></span>
          <button type="button" class="rx" onclick="event.stopPropagation();removeTreeJewelRadius('${escAttr(jid)}')" title="${isEn ? "Remove" : zhLabel("取消该范围", "取消該範圍")}">×</button>
        </span>`;
      }).join("") + `</div>`
    : "";
  hud.innerHTML =
    plansBtn +
    `<span class="tree-pts">${t.treeHudPassives(spent, TREE.points.total, TREE.points.total - spent)}</span>` +
    wsChips +
    `<span class="tree-pts is-asc">${t.treeHudAsc(ascSpent, TREE.points.asc)}</span>` + anoint +
    undoBtn +
    toggle +
    radiiHtml;
}

function updateTreeStatusBar() {
  const bar = treeEl("tree-status-bar");
  if (!bar) return;
  const isEn = ACTIVE_LANG === "us";
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  const hasSet3 = treeSupportsSet3();
  const leg3 = treeEl("tree-legend-ws3");
  if (leg3) leg3.style.display = hasSet3 ? "" : "none";
  const sharedCnt = treeSharedSpent();
  const s1 = TREE.set1.size, s2 = TREE.set2.size, s3 = TREE.set3.size;
  const m = TREE.wsMode;
  const wsButtons = `
    <div class="tree-ws-group" title="${isEn ? `Switch allocation layer: Main Q / Weapon Set I W / II E${hasSet3 ? " / III R (Master at Arms)" : ""}. Hotkeys work while the pointer is over the talent canvas.` : `切换当前加点层级：共用主干 Q / 一号武器 W / 二号武器 E${hasSet3 ? " / 三号武器 R（武器大师专属）" : ""}。快捷键仅在鼠标位于天赋画布内时生效。`}">
      <button type="button" class="tree-ws-btn ws-main${m === "main" ? " active" : ""}" onclick="setTreeWsMode('main')">
        <span class="ws-dot" style="background:#e5b968"></span>${isEn ? "Main" : zhLabel("主干", "主幹")}<span class="ws-cnt">${sharedCnt}</span>
      </button>
      <button type="button" class="tree-ws-btn ws-set1${m === "set1" ? " active" : ""}" onclick="setTreeWsMode('set1')">
        <span class="ws-dot" style="background:#ff5c57"></span>${isEn ? "Weapon Set I" : zhLabel("一号武器", "一號武器")}<span class="ws-cnt">${s1}</span>
      </button>
      <button type="button" class="tree-ws-btn ws-set2${m === "set2" ? " active" : ""}" onclick="setTreeWsMode('set2')">
        <span class="ws-dot" style="background:#2ee59d"></span>${isEn ? "Weapon Set II" : zhLabel("二号武器", "二號武器")}<span class="ws-cnt">${s2}</span>
      </button>
      ${hasSet3 ? `
      <button type="button" class="tree-ws-btn ws-set3${m === "set3" ? " active" : ""}" onclick="setTreeWsMode('set3')" title="${isEn ? "Weapon Set III (Master at Arms exclusive)" : zhLabel("武器大师（万兵之主）专属第三套武器天赋", "武器大師（萬兵之主）專屬第三套武器天賦")}">
        <span class="ws-dot" style="background:#56CCF2"></span>${isEn ? "Weapon Set III" : zhLabel("三号武器", "三號武器")}<span class="ws-cnt">${s3}</span>
      </button>` : ""}
    </div>`;
  const clearWsBtn = (m !== "main" && treeWsSet(m).size > 0)
    ? `<button type="button" class="tree-ws-clear" onclick="clearCurrentWsSet()">${isEn ? "Clear " : "清空"}${escHtml(treeWsShort(m))}</button>`
    : "";
  const modeHint = m === "main"
    ? escHtml(t.treeStatusHint)
    : (isEn
        ? `Editing <b style="color:${TREE_WS_META[m].color}">${escHtml(treeWsLabel(m))}</b> (branches from Shared Trunk; shares weapon-set point budget)`
        : (ACTIVE_LANG === "tw" ? `當前正在編輯 <b style="color:${TREE_WS_META[m].color}">${escHtml(treeWsLabel(m))}</b> 天賦（可從主幹任意已點節點延伸，與其它武器套共用武器點數池）` : `当前正在编辑 <b style="color:${TREE_WS_META[m].color}">${escHtml(treeWsLabel(m))}</b> 天赋（可从主干任意已点节点延伸，与其它武器套共用武器点数池）`));
  let html = `${wsButtons}${clearWsBtn}<span>${modeHint}</span>`;
  if (TREE.aiNodes.size) {
    html += `<span class="tree-ai-chip">${isEn ? `AI Path ${TREE.aiCost} pts` : (ACTIVE_LANG === "tw" ? `AI 路線 ${TREE.aiCost} 點` : `AI 路线 ${TREE.aiCost} 点`)}` +
      `<button onclick="applyTreeAiPath()">${isEn ? "Apply" : zhLabel("一键加点", "一鍵加點")}</button>` +
      `<button onclick="clearTreePath()">${isEn ? "Clear" : "清除"}</button></span>`;
  }
  bar.innerHTML = html;
}

function treeActiveNodeIds() {
  const ids = new Set(TREE.alloc);
  for (const id of TREE.ascAlloc) ids.add(id);
  if (TREE.wsMode !== "main") {
    for (const id of treeWsSet(TREE.wsMode)) ids.add(id);
  }
  if (TREE.anointId) ids.add(TREE.anointId);
  return ids;
}

function treeKindCounts() {
  const counts = new Map();
  const bump = (id) => {
    const n = TREE.nodes[id];
    if (!n) return;
    counts.set(n.t, (counts.get(n.t) || 0) + 1);
  };
  for (const id of treeActiveNodeIds()) {
    if (id === TREE.anointId && !TREE.alloc.has(id) && !TREE.ascAlloc.has(id) && (TREE.wsMode === "main" || !treeWsSet(TREE.wsMode).has(id))) continue;
    bump(id);
  }
  if (TREE.anointId) counts.set("涂油", (counts.get("涂油") || 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])
    .map(([t, c]) => `<span class="tree-kind">${escHtml(t)} <b>${c}</b></span>`).join("");
}

function treeSummarize() {
  const isEn = ACTIVE_LANG === "us";
  const map = new Map();
  const add = (id) => {
    const n = TREE.nodes[id];
    if (!n) return;
    const chosenAttr = treeIsAttrNode(n) ? TREE.attrChoices[id] : "";
    const statLines = (chosenAttr && TREE_ATTR_META[chosenAttr])
      ? [isEn ? `+5 to ${TREE_ATTR_META[chosenAttr].en}` : `+5 ${TREE_ATTR_META[chosenAttr].zh}`]
      : (n.s || []);
    for (const line of statLines) {
      const nums = (line.match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
      const key = line.replace(/-?\d+(?:\.\d+)?/g, "#");
      let entry = map.get(key);
      if (!entry) { entry = { key, nums: new Array(nums.length).fill(0), count: 0 }; map.set(key, entry); }
      entry.count += 1;
      nums.forEach((v, i) => { entry.nums[i] += v; });
    }
  };
  for (const id of treeActiveNodeIds()) add(id);
  const fmt = (v) => String(Math.round(v * 100) / 100);
  return [...map.values()].sort((a, b) => b.count - a.count).slice(0, 120).map(entry => {
    let i = 0;
    const text = entry.key.replace(/#/g, () => fmt(entry.nums[i++] || 0));
    return { text, count: entry.count };
  });
}

function toggleTreeAnoint(id) {
  const n = TREE.nodes[id];
  if (!n || !n.a) { treeToast("这个节点没有涂油配方", true); return; }
  TREE.anointId = TREE.anointId === id ? "" : id;
  TREE.selectedId = id;
  treeOnBuildChanged();
  treeToast(TREE.anointId ? `已标记涂油：${n.n}（不占天赋点）` : "已取消涂油标记");
}

function treeNodeCard(n) {
  const isEn = ACTIVE_LANG === "us";
  const roleBadge = treeNodeRoleBadge(n);
  const anointed = TREE.anointId === n.id;
  const pool = treeNodePool(n);
  const baseSet = treeModeBaseSet(pool);
  const wsLabel = treeWsLabel(TREE.wsMode);
  let hint;
  if (n.sp) {
    hint = n.a ? (isEn ? "Anoint-only notable (0 passive points)" : zhLabel("涂油专属核心天赋：靠涂油获得，不占天赋点", "塗油專屬核心天賦：靠塗油獲得，不佔天賦點")) : (isEn ? "Special node: cannot be allocated directly" : zhLabel("特殊机制节点：不能用天赋点直接点亮", "特殊機制節點：不能用天賦點直接點亮"));
  } else if (n.id === TREE.startId || n.id === TREE.ascStartId) {
    hint = isEn ? "Class start (free)" : zhLabel("职业起点（免费，不计点数）", "職業起點（免費，不計點數）");
  } else if (pool === "asc" && TREE.ascAlloc.has(n.id)) {
    hint = isEn ? "Allocated Ascendancy · Click again to refund" : zhLabel("升华已加点 · 再点一次退回", "昇華已加點 · 再點一次退回");
  } else if (pool === "main" && TREE.alloc.has(n.id)) {
    hint = TREE.wsMode === "main"
      ? (isEn ? "Allocated in Main · Click again to refund" : zhLabel("共用主干已加点 · 再点一次退回", "共用主幹已加點 · 再點一次退回"))
      : (isEn ? "Shared Trunk node · Switch to Main to refund" : zhLabel("共用主干节点 · 切回「主干」模式可退回", "共用主幹節點 · 切回「主幹」模式可退回"));
  } else if (pool === "main" && TREE.wsMode !== "main" && treeWsSet(TREE.wsMode).has(n.id)) {
    hint = isEn ? `Allocated in ${wsLabel} · Click again to refund` : (ACTIVE_LANG === "tw" ? `${wsLabel}已加點 · 再點一次退回` : `${wsLabel}已加点 · 再点一次退回`);
  } else {
    const path = TREE.ascKey || !n.asc ? treeFindPath(pool, n.id) : null;
    if (!path) hint = isEn ? "Not connected to current allocation" : zhLabel("与当前加点不连通", "與當前加點不連通");
    else {
      const cost = path.filter(x => !baseSet.has(x)).length;
      const remPool = pool === "asc" ? "asc" : (TREE.wsMode === "main" ? "main" : TREE.wsMode);
      hint = isEn
        ? `Click to allocate in ${pool === "asc" ? "Ascendancy" : wsLabel}: ${cost} pts (${Math.max(0, treeRemaining(remPool))} left)`
        : `点击加入${pool === "asc" ? "升华" : wsLabel}：需要 ${cost} 点（剩余 ${Math.max(0, treeRemaining(remPool))} 点）`;
    }
  }
  const stats = n.choices ? ascEffects({stats:n.s,choices:n.choices},false) : (n.s && n.s.length)
    ? n.s.map(s => "• " + escHtml(s)).join("<br/>")
    : `<span style="color:var(--dim)">${isEn ? "(No stats)" : zhLabel("（无词条）", "（無詞條）")}</span>`;
  const extra = [];
  if (n.f && n.f.length) extra.push(`<div class="tree-node-flavour">${escHtml(n.f[0])}</div>`);
  if (n.a) {
    extra.push(`<div class="tree-node-anoint">${isEn ? "Anoint recipe: " : zhLabel("涂油配方：", "塗油配方：")}${escHtml(n.a)}</div>`);
    extra.push(`<button class="tree-anoint-btn${anointed ? " is-on" : ""}" onclick="toggleTreeAnoint('${escAttr(n.id)}')">` +
      `${anointed ? (isEn ? "Remove Anoint" : zhLabel("取消涂油标记", "取消塗油標記")) : (isEn ? "Mark as Anoint" : zhLabel("标记为涂油", "標記為塗油"))}</button>`);
  }
  if (treeIsAttrNode(n) && treeIsAllocated(n.id)) {
    const curAt = TREE.attrChoices[n.id] || "";
    extra.push(`
      <div class="tree-attr-seg">
        <button type="button" class="tree-attr-btn is-str${curAt === "str" ? " active" : ""}" onclick="setTreeAttrChoice('${escAttr(n.id)}','str')">${isEn ? "+5 STR" : "力量 +5"}</button>
        <button type="button" class="tree-attr-btn is-dex${curAt === "dex" ? " active" : ""}" onclick="setTreeAttrChoice('${escAttr(n.id)}','dex')">${isEn ? "+5 DEX" : "敏捷 +5"}</button>
        <button type="button" class="tree-attr-btn is-int${curAt === "int" ? " active" : ""}" onclick="setTreeAttrChoice('${escAttr(n.id)}','int')">${isEn ? "+5 INT" : "智慧 +5"}</button>
      </div>`);
  }
  return `<div>
      <div class="tree-node-name">${escHtml(n.n || n.id)}</div>
      <div class="tree-node-sub">${escHtml(n.t)}${n.asc ? " · " + escHtml(n.asc) : ""}${roleBadge ? " · " + escHtml(roleBadge) : ""}${anointed ? (isEn ? " · Anointed" : zhLabel(" · 已涂油", " · 已塗油")) : ""}</div>
      <div class="tree-node-stats">${stats}</div>
      ${extra.join("")}
      <div class="tree-node-hint">${escHtml(hint)}</div>
    </div>`;
}

function renderTreeSide() {
  const side = treeEl("tree-side");
  if (!side) return;
  const isEn = ACTIVE_LANG === "us";
  side.classList.toggle("collapsed", !TREE.sideOpen);
  // 窄画布上 316px 面板会直接盖掉大半棵树，改成整幅抽屉，关掉面板再看树
  const box = treeEl("tree-canvas-box");
  side.style.width = box && box.clientWidth < 700 ? Math.max(240, box.clientWidth - 20) + "px" : "";
  const spent = treeSpent("main");
  const sharedSpent = treeSharedSpent();
  const s1 = TREE.set1.size, s2 = TREE.set2.size, s3 = TREE.set3.size;
  const total = TREE.points.total;
  const ascSpent = treeSpent("asc");
  const pct = total ? Math.min(100, (spent / total) * 100) : 0;
  const selected = TREE.selectedId ? TREE.nodes[TREE.selectedId] : null;
  const summary = treeSummarize();
  const hasSet3 = treeSupportsSet3();
  const modeShort = treeWsShort(TREE.wsMode);

  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  let html = `<div class="tree-side-hdr"><strong>${escHtml(t.plannerTitle)}</strong><button onclick="toggleTreeSide()">×</button></div><div class="tree-side-body">`;

  html += `<div>
      <div class="tree-sec-title">${escHtml(t.passivesLabel)} <em>${spent} / ${total} · ${isEn ? `${total - spent} left` : `剩 ${total - spent}`}</em></div>
      <div style="height:6px;background:var(--panel-2);border-radius:99px;overflow:hidden">
        <div style="height:100%;width:${pct.toFixed(1)}%;background:linear-gradient(90deg,#7a5c32,#efc27a)"></div>
      </div>
      <div style="margin-top:7px;display:flex;flex-wrap:wrap;gap:5px;font-size:11px">
        <span class="tree-kind" style="cursor:pointer;${TREE.wsMode === "main" ? "border-color:#c29b61;color:#f2cc85" : ""}" onclick="setTreeWsMode('main')">${isEn ? "Main" : zhLabel("主干", "主幹")} <b>${sharedSpent}</b></span>
        <span class="tree-kind" style="cursor:pointer;${TREE.wsMode === "set1" ? "border-color:#ff5c57;color:#ff8581" : ""}" onclick="setTreeWsMode('set1')">${isEn ? "Set I" : "武器 I"} <b style="color:#ff7a76">${s1}</b></span>
        <span class="tree-kind" style="cursor:pointer;${TREE.wsMode === "set2" ? "border-color:#2ee59d;color:#5ef0b5" : ""}" onclick="setTreeWsMode('set2')">${isEn ? "Set II" : "武器 II"} <b style="color:#3ee8a5">${s2}</b></span>
        ${hasSet3 ? `<span class="tree-kind" style="cursor:pointer;${TREE.wsMode === "set3" ? "border-color:#56CCF2;color:#7edaf7" : ""}" onclick="setTreeWsMode('set3')">${isEn ? "Set III" : "武器 III"} <b style="color:#56CCF2">${s3}</b></span>` : ""}
      </div>
      <div style="margin-top:7px;font-size:11.5px;color:var(--muted)">
        ${escHtml(t.ascPointsLabel)} <b style="color:#c3a0ec;font-family:var(--font-mono)">${ascSpent} / ${TREE.points.asc}</b>
        ${TREE.ascKey ? " · " + escHtml(TREE.ascKey) : " · " + escHtml(t.noAscLabel)}
      </div>
    </div>`;

  html += `<div><div class="tree-sec-title">${escHtml(t.allocCompLabel)} <em>${escHtml(modeShort)}</em></div><div class="tree-kind-row">${treeKindCounts() || `<span class="tree-empty">${escHtml(t.noAllocYet)}</span>`}</div></div>`;

  html += `<div><div class="tree-sec-title">${escHtml(t.activeBonusesLabel)} (${escHtml(modeShort)}) <em>${summary.length}</em></div>` +
    (summary.length
      ? summary.map(row => `<div class="tree-stat-line"><span>${escHtml(row.text)}</span><em>×${row.count}</em></div>`).join("")
      : `<div class="tree-empty">${escHtml(t.bonusesSummaryEmpty)}</div>`) +
    `</div>`;

  html += `<div><div class="tree-sec-title">${escHtml(t.nodeDetailLabel)}</div>${selected ? treeNodeCard(selected) : `<div class="tree-empty">${escHtml(t.nodeDetailEmpty)}</div>`}</div>`;

  if (TREE.searchQ) {
    const rows = TREE.searchList.slice(0, 120);
    html += `<div><div class="tree-sec-title">Results <em>${TREE.searchList.length}</em></div>` +
      (rows.length ? rows.map(id => {
        const n = TREE.nodes[id];
        if (!n) return "";
        return `<div class="tree-hit-row${treeIsAllocated(id) ? " is-alloc" : ""}" onclick="treeFocusNode('${escAttr(id)}')">` +
          `<span>${escHtml(n.t)}</span>${escHtml(n.n || id)}</div>`;
      }).join("") : `<div class="tree-empty">—</div>`) +
      `</div>`;
  }

  html += `</div><div class="tree-side-foot">
      <button class="btn btn-gold-outline" onclick="openTreePlansCardPicker()">${isEn ? "From BD Card" : zhLabel("从卡片导入", "從卡片匯入")}</button>
      <button class="btn" onclick="clearTreeAlloc()">${escHtml(t.clearAllocBtn)}</button>
    </div>`;
  side.innerHTML = html;
}
