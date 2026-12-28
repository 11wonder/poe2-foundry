function renderPendingChatBuilds() {
  const strip = document.getElementById("build-attach-strip");
  if (!strip) return;
  const isEn = ACTIVE_LANG === "us";
  strip.replaceChildren();
  for (const b of pendingChatBuilds) {
    const dispName = (b.note || "").trim() || b.name || (isEn ? "Unnamed" : "未命名角色");
    const ascDisp = (isEn && b.ascendancy_en) ? b.ascendancy_en : (b.ascendancy || (isEn ? "Exile" : "流放者"));
    const chip = document.createElement("div");
    chip.className = "chat-bd-chip";
    chip.dataset.bid = b.id;
    chip.title = isEn
      ? `${b.note ? `Note: ${b.note} (${b.name || ""})` : (b.name || "")} · Full BD data attached · Click to inspect`
      : `${b.note ? `备注：${b.note}（${b.name || ""}）` : (b.name || "")} · 已挂载全量 BD 数据，点击查看卡片`;
    const avHtml = b.avatar
      ? `<img class="chat-bd-av" src="${escAttr(b.avatar)}" alt="" />`
      : `<span class="chat-bd-av-fb">${escHtml((ascDisp || dispName || "?").slice(0, 1))}</span>`;
    chip.innerHTML = `${avHtml}<div class="chat-bd-info"><span class="chat-bd-name">${escHtml(dispName)}</span><span class="chat-bd-sub">${escHtml(ascDisp)}${b.level ? " · Lv." + escHtml(String(b.level)) : ""}</span></div>`;
    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "chat-bd-rm";
    rm.textContent = "×";
    rm.title = isEn ? "Remove from chat" : zhLabel("从对话移除", "從對話移除");
    rm.addEventListener("click", (e) => {
      e.stopPropagation();
      removePendingChatBuild(b.id);
    });
    chip.addEventListener("click", () => openBdCardFromChat(b.id));
    chip.appendChild(rm);
    strip.appendChild(chip);
  }
  for (const tr of pendingChatTrees) {
    const chip = document.createElement("div");
    chip.className = "chat-bd-chip is-tree";
    chip.dataset.tid = tr.id;
    chip.title = isEn
      ? `${tr.label} · Full passive tree attached · Click to view`
      : (ACTIVE_LANG === "tw" ? `${tr.label} · 已掛載完整天賦樹資料，點選檢視` : `${tr.label} · 已挂载完整天赋树数据，点击查看`);
    chip.innerHTML = `<span class="chat-bd-av-fb">✦</span><div class="chat-bd-info"><span class="chat-bd-name">${escHtml(tr.label)}</span><span class="chat-bd-sub">${escHtml(tr.sub || "")}</span></div>`;
    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "chat-bd-rm";
    rm.textContent = "×";
    rm.title = isEn ? "Remove from chat" : zhLabel("从对话移除", "從對話移除");
    rm.addEventListener("click", (e) => {
      e.stopPropagation();
      removePendingChatTree(tr.id);
    });
    chip.addEventListener("click", () => openTreeSnapshotFromChat(tr.data));
    chip.appendChild(rm);
    strip.appendChild(chip);
  }
  syncBdImportButtons();
  syncTreeChatButtons();
}

function syncTreeChatButtons() {
  const isEn = ACTIVE_LANG === "us";
  const ids = new Set(pendingChatTrees.map(t => t.id));
  const tbBtn = document.getElementById("tree-chat-btn");
  if (tbBtn) {
    const on = ids.has("live_tree");
    tbBtn.textContent = on ? (isEn ? "✓ In Chat" : zhLabel("✓ 已导入对话", "✓ 已匯入對話")) : (isEn ? "Add to Chat" : zhLabel("导入对话", "匯入對話"));
  }
  document.querySelectorAll("[data-tree-plan-chat]").forEach(btn => {
    const on = ids.has("plan_" + btn.dataset.treePlanChat);
    btn.classList.toggle("is-attached", on);
    btn.textContent = on ? (isEn ? "✓ Added" : zhLabel("✓ 已导入", "✓ 已匯入")) : (isEn ? "+ Chat" : zhLabel("+ 对话", "+ 對話"));
  });
}

function _buildTreeChipMeta(id, data, fallbackName) {
  const isEn = ACTIVE_LANG === "us";
  const d = data || {};
  const mainCnt = (d.passives || []).length;
  const w1 = (d.weapon_set_1 || []).length;
  const w2 = (d.weapon_set_2 || []).length;
  const w3 = (d.weapon_set_3 || []).length;
  const pts = mainCnt + Math.max(w1, w2, w3);
  const ascCnt = (d.ascendancy_passives || []).length;
  const jrCnt = Object.values(d.jewel_radii || {}).filter(v => v && v.enabled).length;
  const label = (d.name || "").trim() || fallbackName || (isEn ? "Current Passive Tree" : zhLabel("当前天赋树", "當前天賦樹"));
  const clsAsc = d.ascendancy || d.class || d.class_key || (isEn ? "Passive Tree" : zhLabel("天赋树", "天賦樹"));
  const subParts = [clsAsc, `${pts}${isEn ? " pts" : zhLabel("点", "點")}`];
  if (ascCnt) subParts.push(`${isEn ? "Asc" : zhLabel("升华", "昇華")}${ascCnt}`);
  if (jrCnt) subParts.push(`${isEn ? "Jewel" : zhLabel("珠宝", "珠寶")}${jrCnt}`);
  return { id, label, sub: subParts.join(" · "), data: JSON.parse(JSON.stringify(d)) };
}

function attachTreeSnapshotToChat(meta) {
  if (!meta || !meta.id) return;
  const idx = pendingChatTrees.findIndex(t => t.id === meta.id);
  if (idx === -1) {
    pendingChatTrees.push(meta);
  } else {
    pendingChatTrees[idx] = meta;
  }
  renderPendingChatBuilds();
  const el = document.querySelector(`#build-attach-strip .chat-bd-chip[data-tid="${CSS.escape(meta.id)}"]`);
  if (el) { el.classList.remove("pulse"); void el.offsetWidth; el.classList.add("pulse"); }
  const shell = document.getElementById("app-shell");
  if (shell && shell.classList.contains("atlas-fullscreen")) toggleAtlasFullscreen(false);
  if (window.innerWidth <= 900) switchMobilePane("chat");
  if (elInput) elInput.focus();
}

function attachCurrentTreeToChat() {
  const isEn = ACTIVE_LANG === "us";
  if (!TREE.loaded) {
    treeToast(isEn ? "Passive tree is still loading..." : zhLabel("天赋树正在加载中…", "天賦樹正在載入中…"), true);
    return;
  }
  const d = treeBuildData();
  const meta = _buildTreeChipMeta("live_tree", d, isEn ? "Current Planner Tree" : zhLabel("当前规划器天赋", "當前規劃器天賦"));
  attachTreeSnapshotToChat(meta);
  treeToast(isEn ? "Attached current passive tree to chat" : zhLabel("已将当前天赋树导入对话", "已將當前天賦樹匯入對話"));
}

function attachSavedPlanToChat(planId) {
  const isEn = ACTIVE_LANG === "us";
  const plan = (TREE.plans || []).find(p => p.id === planId);
  if (!plan || !plan.data) return;
  const d = Object.assign({}, plan.data, { name: plan.name || plan.data.name || "" });
  const meta = _buildTreeChipMeta("plan_" + plan.id, d, plan.name);
  attachTreeSnapshotToChat(meta);
  treeToast(isEn ? `Attached plan "${plan.name}" to chat` : (ACTIVE_LANG === "tw" ? `已將方案「${plan.name}」匯入對話` : `已将方案「${plan.name}」导入对话`));
}

function removePendingChatTree(id) {
  pendingChatTrees = pendingChatTrees.filter(t => t.id !== id);
  renderPendingChatBuilds();
}

function openTreeSnapshotFromChat(data) {
  switchLeftTab("tree");
  if (data && TREE.loaded) {
    applyTreeBuild(data);
    resetTreeView();
  }
}

function getCurrentPlannerTreeSnapshot() {
  if (typeof TREE !== "undefined" && TREE.loaded) {
    return JSON.parse(JSON.stringify(treeBuildData()));
  }
  try {
    const raw = storedPlannerTree();
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function applyAiPlannerTreeUpdate(treeData, pushUndo = true) {
  if (!treeData || typeof treeData !== "object") return null;
  const isEn = ACTIVE_LANG === "us";
  const prev = getCurrentPlannerTreeSnapshot();
  if (pushUndo && prev) {
    if (!Array.isArray(TREE.aiUndoStack)) TREE.aiUndoStack = [];
    TREE.aiUndoStack.push(prev);
    if (TREE.aiUndoStack.length > 10) TREE.aiUndoStack.shift();
  }
  try { localStorage.setItem(TREE.buildKey || "p2f_passive_build_v1", JSON.stringify(treeData)); } catch (_) {}
  if (typeof TREE !== "undefined" && TREE.loaded) {
    applyTreeBuild(treeData);
    renderTreePlansDrawer();
    renderTreeHud();
    renderTreeSide();
    requestTreeRender();
    treeToast(isEn ? "AI updated your passive tree (Undo available)" : zhLabel("AI 已直接更新右侧天赋树（可一键撤销）", "AI 已直接更新右側天賦樹（可一鍵撤銷）"));
  } else { syncPlannerTreeToServer(treeData); }
  return prev;
}

function undoAiPlannerTreeUpdate(specificPrev) {
  const isEn = ACTIVE_LANG === "us";
  const target = specificPrev || (Array.isArray(TREE.aiUndoStack) && TREE.aiUndoStack.length ? TREE.aiUndoStack.pop() : null);
  if (!target) {
    treeToast(isEn ? "Nothing to undo" : zhLabel("没有可撤销的 AI 修改", "沒有可撤銷的 AI 修改"), true);
    return;
  }
  if (specificPrev && Array.isArray(TREE.aiUndoStack) && TREE.aiUndoStack.length) {
    TREE.aiUndoStack.pop();
  }
  try { localStorage.setItem(TREE.buildKey || "p2f_passive_build_v1", JSON.stringify(target)); } catch (_) {}
  if (typeof TREE !== "undefined" && TREE.loaded) {
    applyTreeBuild(target);
    renderTreePlansDrawer();
    renderTreeHud();
    renderTreeSide();
    requestTreeRender();
    treeToast(isEn ? "Reverted AI passive tree edit" : zhLabel("已撤销 AI 对天赋树的修改", "已撤銷 AI 對天賦樹的修改"));
  } else {
    syncPlannerTreeToServer(target);
  }
}

function syncBdImportButtons() {
  const isEn = ACTIVE_LANG === "us";
  const ids = new Set(pendingChatBuilds.map(b => b.id));
  document.querySelectorAll("[data-bd-chat-id]").forEach(btn => {
    const on = ids.has(btn.dataset.bdChatId);
    btn.classList.toggle("is-attached", on);
    if (btn.classList.contains("bd-tb-btn")) {
      btn.textContent = on ? (isEn ? "✓ In Chat" : zhLabel("✓ 已导入对话", "✓ 已匯入對話")) : (isEn ? "Add to Chat" : zhLabel("导入对话", "匯入對話"));
    } else {
      btn.textContent = on ? (isEn ? "✓ Added" : zhLabel("✓ 已导入", "✓ 已匯入")) : (isEn ? "+ Chat" : zhLabel("+ 对话", "+ 對話"));
    }
  });
}

function attachBuildToChat(item) {
  if (!item) return;
  const snap = item.snapshot || null;
  const ch = (snap && snap.character) || {};
  const id = String(item.id || "").trim();
  if (!id) return;
  const meta = {
    id,
    note: (item.note || "").trim(),
    name: item.name || ch.name || (ACTIVE_LANG === "us" ? "Unnamed" : "未命名角色"),
    ascendancy: item.ascendancy || ch.ascendancy || "",
    ascendancy_en: item.ascendancy_en || ch.ascendancy_en || "",
    level: item.level || ch.level || 0,
    avatar: item.avatar || ch.avatar || "",
    source_label: item.source_label || (snap && snap.source_label) || "",
  };
  const existing = pendingChatBuilds.find(b => b.id === id);
  if (!existing) {
    pendingChatBuilds.push(meta);
    renderPendingChatBuilds();
  } else {
    Object.assign(existing,meta);
    existing.ascendancy_en = meta.ascendancy_en || existing.ascendancy_en;
    renderPendingChatBuilds();
    const el = document.querySelector(`#build-attach-strip .chat-bd-chip[data-bid="${CSS.escape(id)}"]`);
    if (el) { el.classList.remove("pulse"); void el.offsetWidth; el.classList.add("pulse"); }
  }
  const vw = document.getElementById("view-bdcards");
  if (vw && vw.classList.contains("bd-zoomed")) {
    vw.classList.remove("bd-zoomed");
    const fsBtn = document.getElementById("bd-fs-btn");
    if (fsBtn) fsBtn.textContent = ACTIVE_LANG === "us" ? "Fullscreen" : zhLabel("全屏", "全螢幕");
  }
  const shell = document.getElementById("app-shell");
  if (shell && shell.classList.contains("atlas-fullscreen")) toggleAtlasFullscreen(false);
  if (window.innerWidth <= 900) switchMobilePane("chat");
  if (elInput) elInput.focus();
}

function removePendingChatBuild(id) {
  pendingChatBuilds = pendingChatBuilds.filter(b => b.id !== id);
  renderPendingChatBuilds();
}

function openBdCardFromChat(id) {
  if (!id) return;
  switchLeftTab("bdcards");
  openSavedBdCard(id);
}
