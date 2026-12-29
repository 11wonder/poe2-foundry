/* === Local BD Cards Module (P2F Foundry) === */
const BD_DIAG_URL_RE = /(?:wegame\.com\.cn\/helper\/poe2\/?#?\/share\/[A-Za-z0-9_\-]+|poe\.ninja\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?poe2\/(?:builds|profile)\/[^\s]+|pobb\.in\/[A-Za-z0-9_\-]+)/i;
const BD_CARDS = {
  targetId: null,
  epoch: 0,
  treeEpoch: 0,
  get id() { return this.active?.id || null; },
  get revision() { return this.active?.edit_revision || null; },
  get lang() { return ACTIVE_LANG; },
  get planner() { return TREE; },
  ticket(start=false) {
    if (start) this.epoch++;
    const epoch=this.epoch, lang=this.lang, revision=this.revision, id=this.id;
    return () => epoch===this.epoch && lang===this.lang && revision===this.revision && id===this.id;
  },
  refreshReferences(items) {
    let changed=false;
    for (const attached of pendingChatBuilds) {
      const item=items.find(row=>row.id===attached.id);
      if (!item) continue;
      for (const key of ["note","name","level","avatar","ascendancy","ascendancy_en","source_label","edit_revision"])
        if (item[key]!==undefined) attached[key]=item[key];
      changed=true;
    }
    if (changed) renderPendingChatBuilds();
  },
  select(card) {
    this.epoch++;
    this.treeEpoch++;
    this.treeView=null;
    this.targetId=card?.id || null;
    this.active=card;
    if (!card) return;
    const ch=card.snapshot?.character || {};
    const meta={note:card.note || "", name:ch.name, level:ch.level, avatar:ch.avatar,
      ascendancy:ch.ascendancy, ascendancy_en:ch.ascendancy_en, edit_revision:this.revision};
    const item=this.list.find(b=>b.id===card.id);
    if (item) Object.assign(item,meta);
    this.refreshReferences([{...meta,id:card.id,source_label:card.snapshot?.source_label}]);
  },
  loaded: false,
  busy: false,
  list: [],
  active: null,     // full saved build record when viewing detail
  weaponSet: 1,     // 1, 2 or 3
  graph: null,      // cached {nodes, edges, group_centers}
  treeView: null,   // canvas pan/zoom/mode/search/hover state
};

const BD_IMPORT_FILE_MAX_BYTES = 10 * 1024 * 1024;
const BD_UNAVAILABLE_LABELS = {
  items: ["equipment", "装备"],
  jewels: ["jewels", "天赋珠宝"],
  stats: ["character stats", "角色面板"],
  active_weapon_set: ["weapon set selection", "武器组"],
  passives: ["passives", "天赋"],
  passives_summary: ["passive summary", "天赋汇总"],
  skills: ["skills", "技能"],
};

function bdUnavailableFields(rec, snapshot) {
  const summary = rec?.summary || {};
  const candidates = [
    snapshot?.unavailable_fields,
    rec?.snapshot?.unavailable_fields,
    summary.unavailable_fields,
    rec?.unavailable_fields,
    snapshot?.import_summary?.unavailable_fields,
    rec?.import_summary?.unavailable_fields,
    summary.import_summary?.unavailable_fields,
  ];
  const fields = new Set();
  for (const list of candidates) {
    if (Array.isArray(list)) for (const field of list) {
      if (typeof field === "string" && field.trim()) fields.add(field.trim());
    }
  }
  return fields;
}

function bdUnavailableText(fields, isEn) {
  const labels = Object.keys(BD_UNAVAILABLE_LABELS)
    .filter(key => fields.has(key))
    .map(key => BD_UNAVAILABLE_LABELS[key][isEn ? 0 : 1]);
  if ([...fields].some(key => !BD_UNAVAILABLE_LABELS[key])) labels.push(isEn ? "other data" : zhLabel("其他数据", "其他資料"));
  return labels.join(isEn ? ", " : "、");
}

function bdStatText(value, unavailable, key, isEn) {
  if (unavailable.has("stats") || unavailable.has(key) || value === null || value === undefined || value === "") return "—";
  const number = Number(value);
  return Number.isFinite(number) ? number.toLocaleString(isEn ? "en-US" : "zh-CN") : "—";
}

function bdImportWarningInfo(rec, snapshot) {
  const summary = rec?.summary || {};
  const lists = [
    snapshot?.import_warnings,
    rec?.snapshot?.import_warnings,
    rec?.import_warnings,
    summary.import_warnings,
    snapshot?.import_summary?.import_warnings,
    rec?.import_summary?.import_warnings,
    summary.import_summary?.import_warnings,
  ];
  const warnings = lists.find(list => Array.isArray(list) && list.length) || [];
  const counts = [
    summary.warning_count,
    summary.import_summary?.warning_count,
    snapshot?.import_summary?.warning_count,
    rec?.import_summary?.warning_count,
  ].filter(value => value !== null && value !== undefined && Number.isFinite(Number(value)) && Number(value) >= 0).map(Number);
  const ids = [];
  const seen = new Set();
  for (const warning of warnings) {
    const id = warning?.id || warning?.raw_id || warning?.original_id;
    if (typeof id !== "string" || !id.trim() || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return { count: Math.max(warnings.length, ...counts, 0), ids };
}

function ensureBdLumenAssets() {
  if (!document.getElementById("bd-lumen-tooltip")) {
    const tt = document.createElement("div");
    tt.id = "bd-lumen-tooltip";
    tt.className = "bd-tt";
    document.body.appendChild(tt);
  }
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    const vw = document.getElementById("view-bdcards");
    if (vw && vw.classList.contains("bd-zoomed")) {
      vw.classList.remove("bd-zoomed");
      const btn = document.getElementById("bd-fs-btn");
      if (btn) btn.textContent = "全屏";
      if (BD_CARDS.active) setTimeout(() => drawBdStarMap(), 60);
    }
  }
});
