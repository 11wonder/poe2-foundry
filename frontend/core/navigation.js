function toggleConvSidebar() {
  if (window.innerWidth <= 960) {
    const isConv = document.getElementById("pane-conv").classList.contains("mobile-active");
    switchMobilePane(isConv ? "chat" : "conv");
    return;
  }
  const shell = document.getElementById("app-shell");
  shell.classList.toggle("sidebar-collapsed");
  setTimeout(() => { if (TREE.loaded) { resizeTreeCanvas(); renderTree(); } }, 200);
}
function switchMobilePane(side) {
  const map = { left: "atlas", right: "chat", conv: "conv", chat: "chat", atlas: "atlas" };
  const target = map[side] || "chat";
  ["conv", "chat", "atlas"].forEach(p => {
    const el = document.getElementById("pane-" + p);
    if (el) el.classList.toggle("mobile-active", p === target);
  });
}
function syncAtlasFsBtn() {
  const btn = document.getElementById("atlas-fs-btn");
  const shell = document.getElementById("app-shell");
  if (!btn || !shell) return;
  const isFs = shell.classList.contains("atlas-fullscreen");
  const isEn = ACTIVE_LANG === "us";
  btn.classList.toggle("btn-gold-outline", isFs);
  btn.title = isFs
    ? (isEn ? "Restore split view (show chat pane)" : zhLabel("恢复分屏（显示左侧对话栏）", "恢復分屏（顯示左側對話欄）"))
    : (isEn ? "Expand Compendium fullscreen (hide chat pane)" : zhLabel("全屏展示图鉴（收起左侧对话栏）", "全螢幕展示圖鑑（收起左側對話欄）"));
  const icon = isFs
    ? `<svg class="ic ic-sm" viewBox="0 0 24 24"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`
    : `<svg class="ic ic-sm" viewBox="0 0 24 24"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;
  btn.innerHTML = `${icon}<span>${isFs ? (isEn ? "Split View" : zhLabel("退出全屏", "退出全螢幕")) : (isEn ? "Fullscreen" : zhLabel("全屏", "全螢幕"))}</span>`;
}

function toggleAtlasFullscreen(forceState) {
  const shell = document.getElementById("app-shell");
  if (!shell) return;
  const next = typeof forceState === "boolean" ? forceState : !shell.classList.contains("atlas-fullscreen");
  shell.classList.toggle("atlas-fullscreen", next);
  if (next) switchMobilePane("atlas");
  syncAtlasFsBtn();
  const refresh = () => {
    if (typeof TREE !== "undefined" && TREE.loaded) {
      if (typeof resizeTreeCanvas === "function") resizeTreeCanvas();
      if (typeof requestTreeRender === "function") requestTreeRender();
    }
    if (typeof BD_CARDS !== "undefined" && BD_CARDS.treeView && typeof drawBdStarMap === "function") {
      drawBdStarMap();
    }
    if (typeof TIMELESS_STATE !== "undefined" && TIMELESS_STATE.loaded && document.getElementById("view-timeless")?.classList.contains("active")) {
      if (typeof renderTimelessRight === "function") renderTimelessRight();
    }
  };
  refresh();
  setTimeout(refresh, 300);
}

// Keep the four primary categories fixed, including while a secondary view is open.
function syncCategoryMenu() {
  const more = document.querySelector(".pane-bar .more");
  const active = document.querySelector("#extra-sections .active");
  const label = ACTIVE_LANG === "us" ? "More categories" : zhLabel("更多分类", "更多分類");
  more.classList.toggle("selected", !!active);
  more.title = active ? label + " · " + active.textContent : label;
  more.setAttribute("aria-label", more.title);
}

for (const trigger of document.querySelectorAll(".pane-bar [popovertarget]")) {
  const menu = document.getElementById(trigger.getAttribute("popovertarget"));
  menu.addEventListener("beforetoggle", event => {
    if (event.newState !== "open") return;
    const rect = trigger.getBoundingClientRect();
    menu.style.top = rect.bottom + 8 + "px";
    menu.style.left = Math.max(6, Math.min(innerWidth - 166, rect.left)) + "px";
  });
  menu.addEventListener("click", event => {
    if (event.target.closest("button")) menu.hidePopover();
  });
}

function switchLeftTab(tab) {
  window.AffixTip?.close();
  ["uniques", "mods", "bases", "craft", "skills", "tree", "asc", "timeless", "anoint", "monsters", "logic", "bdcards"].forEach(t => {
    const tb = document.getElementById("tab-" + t);
    const vw = document.getElementById("view-" + t);
    if (tb) tb.classList.toggle("active", tab === t);
    if (vw) vw.classList.toggle("active", tab === t);
  });
  // 离开天赋树或 BD 卡片时自动退出全屏
  if (tab !== "tree") {
    const treeView = document.getElementById("view-tree");
    if (treeView && treeView.classList.contains("tree-zoomed")) {
      treeView.classList.remove("tree-zoomed");
      const fsBtn = document.getElementById("tree-fs-btn");
      if (fsBtn) fsBtn.textContent = "全屏";
    }
  }
  if (tab !== "bdcards") {
    const bdView = document.getElementById("view-bdcards");
    if (bdView) bdView.classList.remove("bd-zoomed");
  }
  syncCategoryMenu();
  if (tab === "bases" && !document.getElementById("b-tbody").children.length) runBaseSearch();
  if (tab === "craft") ensureCraftingLoaded();
  if (tab === "skills" && !document.getElementById("sk-grid").children.length) runSkillSearch();
  if (tab === "tree") ensureTreeLoaded();
  if (tab === "asc") ensureAscLoaded();
  if (tab === "timeless") ensureTimelessLoaded();
  if (tab === "anoint") ensureAnointsLoaded();
  if (tab === "monsters") ensureMonsterModsLoaded();
  if (tab === "logic") loadCustomLogic();
  if (tab === "bdcards") ensureBdCardsLoaded();
}
