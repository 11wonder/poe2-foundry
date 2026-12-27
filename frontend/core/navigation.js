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
    ? (isEn ? "Restore split view (show chat pane)" : "恢复分屏（显示左侧对话栏）")
    : (isEn ? "Expand Compendium fullscreen (hide chat pane)" : "全屏展示图鉴（收起左侧对话栏）");
  const icon = isFs
    ? `<svg class="ic ic-sm" viewBox="0 0 24 24"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`
    : `<svg class="ic ic-sm" viewBox="0 0 24 24"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;
  btn.innerHTML = `${icon}<span>${isFs ? (isEn ? "Split View" : "退出全屏") : (isEn ? "Fullscreen" : "全屏")}</span>`;
}

function toggleAtlasFullscreen(forceState) {
  const shell = document.getElementById("app-shell");
  if (!shell) return;
  const next = typeof forceState === "boolean" ? forceState : !shell.classList.contains("atlas-fullscreen");
  shell.classList.toggle("atlas-fullscreen", next);
  syncAtlasFsBtn();
  const refresh = () => {
    if (typeof updateNavScrollBtns === "function") updateNavScrollBtns();
    if (typeof TREE !== "undefined" && TREE.loaded) {
      if (typeof resizeTreeCanvas === "function") resizeTreeCanvas();
      if (typeof requestTreeRender === "function") requestTreeRender();
    }
    if (typeof BD_CARDS !== "undefined" && BD_CARDS.treeView && typeof drawBdStarMap === "function") {
      drawBdStarMap();
    }
  };
  refresh();
  setTimeout(refresh, 300);
}

function scrollNavTabs(dir) {
  const el = document.getElementById("atlas-nav-tabs");
  if (!el) return;
  el.scrollBy({ left: dir * 192, behavior: "smooth" });
}
function updateNavScrollBtns() {
  const el = document.getElementById("atlas-nav-tabs");
  const prev = document.getElementById("nav-prev");
  const next = document.getElementById("nav-next");
  if (!el || !prev || !next) return;
  prev.disabled = el.scrollLeft <= 2;
  next.disabled = el.scrollLeft + el.clientWidth >= el.scrollWidth - 2;
}
(function initNavTabsScroll() {
  const el = document.getElementById("atlas-nav-tabs");
  if (!el) return;
  el.addEventListener("scroll", updateNavScrollBtns, { passive: true });
  el.addEventListener("wheel", e => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    }
  }, { passive: false });
  updateNavScrollBtns();
})();

function switchLeftTab(tab) {
  window.AffixTip?.close();
  ["uniques", "mods", "bases", "craft", "skills", "tree", "asc", "anoint", "monsters", "logic", "bdcards"].forEach(t => {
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
  const activeBtn = document.getElementById("tab-" + tab);
  if (activeBtn && tab !== "bdcards") activeBtn.scrollIntoView({ behavior: "smooth", inline: "nearest", block: "nearest" });
  if (tab === "bases" && !document.getElementById("b-tbody").children.length) runBaseSearch();
  if (tab === "craft") ensureCraftingLoaded();
  if (tab === "skills" && !document.getElementById("sk-grid").children.length) runSkillSearch();
  if (tab === "tree") ensureTreeLoaded();
  if (tab === "asc") ensureAscLoaded();
  if (tab === "anoint") ensureAnointsLoaded();
  if (tab === "monsters") ensureMonsterModsLoaded();
  if (tab === "logic") loadCustomLogic();
  if (tab === "bdcards") ensureBdCardsLoaded();
}
