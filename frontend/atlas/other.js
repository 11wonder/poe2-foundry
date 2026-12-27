let CRAFT_LIST = null;
let MONSTER_MODS_LIST = null;
let BOSSES_LIST = null;
let SOCKETABLES_LIST = null;
let ATLAS_LIST = null;
let SPECTRES_LIST = null;
let MSTATS_LIST = null;
let CATALYSTS_LIST = null;
let QUEST_REWARDS_LIST = null;
let WAYSTONES_LIST = null;
let CONSTANTS_LIST = null;
let ACTIVE_MONSTER_SUB = "mods";
function switchMonsterSub(sub) {
  ACTIVE_MONSTER_SUB = sub;
  ["mods", "bosses", "socketables", "atlas", "spectres", "mstats", "catalysts", "quests", "waystones", "constants"].forEach(k => {
    const btn = document.getElementById("msub-" + k);
    const pane = document.getElementById("mpane-" + k);
    if (btn) btn.className = k === sub ? "btn btn-primary" : "btn";
    if (pane) pane.style.display = k === sub ? "flex" : "none";
  });
  if (sub === "mods") ensureMonsterModsLoaded();
  if (sub === "bosses") ensureBossesLoaded();
  if (sub === "socketables") ensureSocketablesLoaded();
  if (sub === "atlas") ensureAtlasLoaded();
  if (sub === "spectres") ensureSpectresLoaded();
  if (sub === "mstats") ensureMstatsLoaded();
  if (sub === "catalysts") ensureCatalystsLoaded();
  if (sub === "quests") ensureQuestRewardsLoaded();
  if (sub === "waystones") ensureWaystonesLoaded();
  if (sub === "constants") ensureGameConstantsLoaded();
}
async function ensureAtlasLoaded() {
  if (ATLAS_LIST !== null) { renderAtlasTree(); return; }
  const res = await getCatalogJson("/api/atlas_tree");
  ATLAS_LIST = res.items || [];
  const types = [...new Set(ATLAS_LIST.map(x => x.node_type).filter(Boolean))];
  const sel = document.getElementById("ma-type");
  if (sel && types.length) {
    const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
    sel.innerHTML = `<option value="">${escHtml(t.allOpt)}</option>` + types.map(tp => `<option value="${escAttr(tp)}">${escHtml(tp)}</option>`).join("");
  }
  renderAtlasTree();
}
function renderAtlasTree() {
  if (!ATLAS_LIST) return;
  const kw = (document.getElementById("ma-kw").value || "").trim().toLowerCase();
  const ntype = document.getElementById("ma-type").value;
  const kws = kw ? kw.split(/\s+/).filter(Boolean) : [];
  const filtered = ATLAS_LIST.filter(n => {
    if (ntype && n.node_type !== ntype) return false;
    if (kws.length) {
      const hay = [n.name, n.node_type, ...(n.stats || [])].join(" ").toLowerCase();
      if (!kws.every(k => hay.includes(k))) return false;
    }
    return true;
  });
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  document.getElementById("ma-meta").textContent = t.maMetaFmt(filtered.length, ATLAS_LIST.length);
  document.getElementById("ma-tbody").innerHTML = filtered.map(n => `<tr>
    <td><span class="tag-pill">${escHtml(n.node_type)}</span></td>
    <td style="font-weight:600;color:var(--gold-strong)">${escHtml(n.name)}</td>
    <td style="color:var(--mod-blue);line-height:1.5">${(n.stats || []).map(s => `<div>${escHtml(s)}</div>`).join("")}</td>
  </tr>`).join("");
}
let SPECTRE_EXPANDED = new Set();
async function ensureSpectresLoaded() {
  if (SPECTRES_LIST !== null) { renderSpectres(); return; }
  const res = await getCatalogJson("/api/spectres");
  SPECTRES_LIST = res.items || [];
  SPECTRE_EXPANDED = new Set();
  populateSpectreCategories();
  renderSpectres();
}
function populateSpectreCategories() {
  const sel = document.getElementById("msp-cat");
  if (!sel || !SPECTRES_LIST) return;
  const prev = sel.value;
  const counts = {};
  SPECTRES_LIST.forEach(s => {
    const c = (s.category || "").trim();
    if (c) counts[c] = (counts[c] || 0) + 1;
  });
  const cats = Object.keys(counts).sort((a, b) => counts[b] - counts[a]);
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  sel.innerHTML = `<option value="">${escHtml(t.allOpt || "全部")}</option>` +
    cats.map(c => `<option value="${escHtml(c)}">${escHtml(c)} (${counts[c]})</option>`).join("");
  if (prev && counts[prev]) sel.value = prev;
}
function _fmtSpectreResists(resArr) {
  if (!Array.isArray(resArr) || !resArr.length) return '<span style="color:var(--muted)">—</span>';
  const colors = ["#e07b5c", "#69a9e0", "#e5c85c", "#b580d8"];
  return `<span style="font-family:var(--font-mono);font-size:11px;white-space:nowrap">` +
    resArr.slice(0, 4).map((v, i) => `<span style="color:${v === "0%" ? "var(--muted)" : colors[i]}">${escHtml(v)}</span>`).join('<span style="color:var(--border-strong);margin:0 2px">/</span>') +
    `</span>`;
}
function toggleSpectreDetail(slug) {
  if (SPECTRE_EXPANDED.has(slug)) SPECTRE_EXPANDED.delete(slug);
  else SPECTRE_EXPANDED.add(slug);
  renderSpectres();
}
function renderSpectres() {
  if (!SPECTRES_LIST) return;
  const kw = (document.getElementById("msp-kw").value || "").trim().toLowerCase();
  const flt = document.getElementById("msp-filter").value;
  const cat = (document.getElementById("msp-cat")?.value || "").trim();
  const maxSpRaw = (document.getElementById("msp-max-sp")?.value || "").trim();
  const maxSp = maxSpRaw ? parseInt(maxSpRaw, 10) : null;
  const sortBy = document.getElementById("msp-sort")?.value || "spirit_asc";
  const kws = kw ? kw.split(/\s+/).filter(Boolean) : [];
  const filtered = SPECTRES_LIST.filter(s => {
    if (flt === "spectre" && !s.spectre_spirit) return false;
    if (flt === "tame" && !s.tame_spirit) return false;
    if (cat && (s.category || "") !== cat) return false;
    if (maxSp !== null && !Number.isNaN(maxSp)) {
      if (s.spectre_spirit_min == null || s.spectre_spirit_min > maxSp) return false;
    }
    if (kws.length) {
      const hay = [
        s.name, s.name_en, s.name_zh, s.slug, s.category,
        s.spectre_spirit, s.tame_spirit,
        ...(s.areas || []), ...(s.skills || []),
      ].filter(Boolean).join(" ").toLowerCase();
      if (!kws.every(k => hay.includes(k))) return false;
    }
    return true;
  });
  const numVal = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : -1; };
  filtered.sort((a, b) => {
    if (sortBy === "spirit_asc") {
      const sa = a.spectre_spirit_min ?? 99999, sb = b.spectre_spirit_min ?? 99999;
      if (sa !== sb) return sa - sb;
      return (a.tame_spirit_pct ?? 99999) - (b.tame_spirit_pct ?? 99999);
    }
    if (sortBy === "spirit_desc") {
      const sa = a.spectre_spirit_max ?? -1, sb = b.spectre_spirit_max ?? -1;
      if (sa !== sb) return sb - sa;
      return (b.tame_spirit_pct ?? -1) - (a.tame_spirit_pct ?? -1);
    }
    if (sortBy === "dmg_desc") return numVal(b.damage_pct) - numVal(a.damage_pct);
    if (sortBy === "life_desc") return numVal(b.life_pct) - numVal(a.life_pct);
    return (a.name || "").localeCompare(b.name || "");
  });
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  const spTotal = SPECTRES_LIST.filter(s => !!s.spectre_spirit).length;
  document.getElementById("msp-meta").textContent = t.mspMetaFmt(filtered.length, SPECTRES_LIST.length, spTotal);
  const rowsHtml = [];
  filtered.forEach(s => {
    const slug = s.slug || s.name;
    const isOpen = SPECTRE_EXPANDED.has(slug);
    const subName = s.name_en || s.name_zh || "";
    const areas = s.areas || [];
    const areaCell = areas.length
      ? escHtml(areas.slice(0, 3).join("、")) + (areas.length > 3 ? ` <span style="color:var(--muted);font-size:11px">+${areas.length - 3}</span>` : "")
      : '<span style="color:var(--muted)">—</span>';
    rowsHtml.push(`<tr style="cursor:pointer" onclick="toggleSpectreDetail(${JSON.stringify(slug).replace(/"/g, "&quot;")})">
      <td>
        <div style="font-weight:600;color:var(--gold-strong)">${escHtml(s.name)}</div>
        ${subName && subName !== s.name ? `<div style="font-size:11px;color:var(--muted)">${escHtml(subName)}</div>` : ""}
      </td>
      <td>${s.category ? `<span class="tag-pill">${escHtml(s.category)}</span>` : '<span style="color:var(--muted)">—</span>'}</td>
      <td style="color:#5ab3ac;font-family:var(--font-mono);font-weight:600">${escHtml(s.spectre_spirit || "—")}</td>
      <td style="color:var(--gold);font-family:var(--font-mono)">${escHtml(s.tame_spirit || "—")}</td>
      <td style="font-family:var(--font-mono)">${escHtml(s.damage_pct || "-")}</td>
      <td style="font-family:var(--font-mono)">${escHtml(s.life_pct || "-")}</td>
      <td>${_fmtSpectreResists(s.resists)}</td>
      <td style="font-size:12px;color:var(--text-soft)">${areaCell}</td>
    </tr>`);
    if (isOpen) {
      const skillsHtml = (s.skills || []).length
        ? (s.skills || []).map(sk => `<span class="tag-pill" style="font-family:var(--font-mono);font-size:11px">${escHtml(sk)}</span>`).join(" ")
        : '<span style="color:var(--muted)">—</span>';
      const variants = s.variants || [];
      const varHtml = variants.length ? `<div style="margin-top:8px">
        <div style="font-size:11px;color:var(--muted);margin-bottom:4px">${escHtml(t.mspDetVariants || "多变体明细")} (${variants.length})</div>
        <table class="results-table" style="font-size:11px;margin:0">
          <thead><tr>
            <th>${escHtml(t.mspDetVarId || "变体 ID")}</th>
            <th>${escHtml(t.thMspSp || "灵体精魂")}</th>
            <th>${escHtml(t.thMspDmg || "伤害%")}</th>
            <th>${escHtml(t.thMspLife || "生命%")}</th>
            <th>${escHtml(t.thMspRes || "抗性")}</th>
            <th>${escHtml(t.mspDetSkills || "技能")}</th>
          </tr></thead>
          <tbody>${variants.map(v => `<tr>
            <td style="font-family:var(--font-mono);color:var(--text-soft)">${escHtml(v.id || "—")}</td>
            <td style="font-family:var(--font-mono);color:#5ab3ac;font-weight:600">${escHtml(v.spectre_spirit != null ? String(v.spectre_spirit) : "—")}</td>
            <td style="font-family:var(--font-mono)">${escHtml(v.damage_pct || "—")}</td>
            <td style="font-family:var(--font-mono)">${escHtml(v.life_pct || "—")}</td>
            <td>${_fmtSpectreResists(v.resists)}</td>
            <td style="font-family:var(--font-mono);color:var(--muted)">${escHtml((v.skills || []).slice(0, 4).join(", ") || "—")}</td>
          </tr>`).join("")}</tbody>
        </table>
      </div>` : "";
      rowsHtml.push(`<tr style="background:rgba(24,26,31,0.75)"><td colspan="8" style="padding:10px 14px">
        <div style="display:flex;flex-wrap:wrap;gap:14px;font-size:12px;align-items:center;margin-bottom:6px">
          ${s.attack_time ? `<span><span style="color:var(--muted)">${escHtml(t.mspDetAtk || "基础攻速")}:</span> <strong style="font-family:var(--font-mono)">${escHtml(s.attack_time)}</strong></span>` : ""}
          ${areas.length ? `<span><span style="color:var(--muted)">${escHtml(t.mspDetAreas || "全部出现区域")}:</span> ${escHtml(areas.join("、"))}</span>` : ""}
          ${s.url ? `<a href="${escHtml(s.url)}" target="_blank" rel="noopener" style="margin-left:auto;color:var(--gold);text-decoration:none;font-size:12px">${escHtml(t.mspDetLink || "编年史详情")} ↗</a>` : ""}
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:4px;align-items:center">
          <span style="font-size:11px;color:var(--muted);margin-right:4px">${escHtml(t.mspDetSkills || "怪物技能")}:</span>
          ${skillsHtml}
        </div>
        ${varHtml}
      </td></tr>`);
    }
  });
  document.getElementById("msp-tbody").innerHTML = rowsHtml.join("");
}
async function ensureMstatsLoaded() {
  if (MSTATS_LIST !== null) { renderMonsterStats(); return; }
  const res = await getCatalogJson("/api/monster_stats");
  MSTATS_LIST = res.items || [];
  renderMonsterStats();
}
function renderMonsterStats() {
  if (!MSTATS_LIST) return;
  const raw = (document.getElementById("mst-kw").value || "").trim();
  let filtered = MSTATS_LIST;
  const rangeM = raw.match(/^(\d+)\s*[-–~]\s*(\d+)$/);
  if (rangeM) {
    const lo = parseInt(rangeM[1], 10), hi = parseInt(rangeM[2], 10);
    filtered = MSTATS_LIST.filter(r => r.level >= lo && r.level <= hi);
  } else if (/^\d+$/.test(raw)) {
    const lv = parseInt(raw, 10);
    filtered = MSTATS_LIST.filter(r => r.level === lv);
  }
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  document.getElementById("mst-meta").textContent = t.mstMetaFmt(filtered.length, MSTATS_LIST.length);
  document.getElementById("mst-tbody").innerHTML = filtered.map(r => `<tr style="font-family:var(--font-mono);font-size:12px">
    <td style="font-weight:600;color:var(--gold-strong)">${r.level}</td>
    <td>${escHtml(r.damage)}</td>
    <td>${escHtml(r.evasion)}</td>
    <td>${escHtml(r.accuracy)}</td>
    <td style="color:#e57373">${escHtml(r.life)}</td>
    <td style="color:#ffb74d">${escHtml(r.armour)}</td>
    <td style="color:#5ab3ac">${escHtml(r.minion_life)}</td>
    <td style="color:#5ab3ac">${escHtml(r.minion_damage)}</td>
  </tr>`).join("");
}
async function ensureCatalystsLoaded() {
  if (CATALYSTS_LIST !== null) { renderCatalysts(); return; }
  const res = await getCatalogJson("/api/catalysts");
  CATALYSTS_LIST = res.items || [];
  renderCatalysts();
}
function renderCatalysts() {
  if (!CATALYSTS_LIST) return;
  const kw = (document.getElementById("mc-kw").value || "").trim().toLowerCase();
  const kws = kw ? kw.split(/\s+/).filter(Boolean) : [];
  const filtered = CATALYSTS_LIST.filter(c => {
    if (!kws.length) return true;
    const hay = [c.name, c.target_tag, c.description].join(" ").toLowerCase();
    return kws.every(k => hay.includes(k));
  });
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  document.getElementById("mc-meta").textContent = t.mcMetaFmt(filtered.length, CATALYSTS_LIST.length);
  document.getElementById("mc-tbody").innerHTML = filtered.map(c => `<tr>
    <td style="font-weight:600;color:var(--gold-strong)">${escHtml(c.name)}</td>
    <td><span class="tag-pill" style="color:var(--gold-strong);border-color:var(--gold-border)">${escHtml(c.target_tag || "-")}</span></td>
    <td style="color:var(--mod-blue);line-height:1.5">${escHtml(c.description || "")}</td>
  </tr>`).join("");
}
async function ensureQuestRewardsLoaded() {
  if (QUEST_REWARDS_LIST !== null) { renderQuestRewards(); return; }
  const res = await getCatalogJson("/api/quest_rewards");
  QUEST_REWARDS_LIST = res.items || [];
  const cats = [...new Set(QUEST_REWARDS_LIST.map(x => x.category).filter(Boolean))];
  const sel = document.getElementById("mq-cat");
  if (sel && cats.length) {
    const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
    sel.innerHTML = `<option value="">${escHtml(t.allOpt)}</option>` + cats.map(c => `<option value="${escAttr(c)}">${escHtml(c)}</option>`).join("");
  }
  renderQuestRewards();
}
function renderQuestRewards() {
  if (!QUEST_REWARDS_LIST) return;
  const kw = (document.getElementById("mq-kw").value || "").trim().toLowerCase();
  const cat = document.getElementById("mq-cat").value;
  const kws = kw ? kw.split(/\s+/).filter(Boolean) : [];
  const filtered = QUEST_REWARDS_LIST.filter(q => {
    if (cat && q.category !== cat) return false;
    if (kws.length) {
      const hay = [q.name, q.category, q.act, ...(q.rewards || []), q.location].join(" ").toLowerCase();
      if (!kws.every(k => hay.includes(k))) return false;
    }
    return true;
  });
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  document.getElementById("mq-meta").textContent = t.mqMetaFmt(filtered.length, QUEST_REWARDS_LIST.length);
  document.getElementById("mq-tbody").innerHTML = filtered.map(q => `<tr>
    <td><span class="tag-pill" style="${q.act ? "" : "color:var(--gold-strong);border-color:var(--gold-border)"}">${escHtml(q.act ? `${q.category} · ${q.act}` : q.category)}</span></td>
    <td style="font-weight:600;color:var(--gold-strong)">${escHtml(q.name)}</td>
    <td style="color:var(--mod-blue);line-height:1.5">${(q.rewards || []).map(r => `<div>${escHtml(r)}</div>`).join("")}</td>
    <td style="font-size:12px;color:var(--muted)">${escHtml(q.location || "—")}</td>
  </tr>`).join("");
}
async function ensureWaystonesLoaded() {
  if (WAYSTONES_LIST !== null) { renderWaystones(); return; }
  const res = await getCatalogJson("/api/waystones");
  WAYSTONES_LIST = res.items || [];
  const secs = [...new Set(WAYSTONES_LIST.map(x => x.section).filter(Boolean))];
  const sel = document.getElementById("mw-sec");
  if (sel && secs.length) {
    const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
    sel.innerHTML = `<option value="">${escHtml(t.allOpt)}</option>` + secs.map(s => `<option value="${escAttr(s)}">${escHtml(s)}</option>`).join("");
  }
  renderWaystones();
}
function renderWaystones() {
  if (!WAYSTONES_LIST) return;
  const kw = (document.getElementById("mw-kw").value || "").trim().toLowerCase();
  const sec = document.getElementById("mw-sec").value;
  const kws = kw ? kw.split(/\s+/).filter(Boolean) : [];
  const filtered = WAYSTONES_LIST.filter(w => {
    if (sec && w.section !== sec) return false;
    if (kws.length) {
      const hay = [w.section, w.name, w.affix_type, w.level, w.text].join(" ").toLowerCase();
      if (!kws.every(k => hay.includes(k))) return false;
    }
    return true;
  });
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  document.getElementById("mw-meta").textContent = t.mwMetaFmt(filtered.length, WAYSTONES_LIST.length);
  document.getElementById("mw-tbody").innerHTML = filtered.map(w => {
    const meta = [w.affix_type, w.level ? `Lv ${w.level}` : "", w.name].filter(Boolean).join(" · ");
    return `<tr>
      <td><span class="tag-pill">${escHtml(w.section)}</span></td>
      <td style="font-size:12px;color:var(--gold-strong);white-space:nowrap">${escHtml(meta || "—")}</td>
      <td style="color:var(--mod-blue);line-height:1.5">${escHtml(w.text || "")}</td>
    </tr>`;
  }).join("");
}
async function ensureGameConstantsLoaded() {
  if (CONSTANTS_LIST !== null) { renderGameConstants(); return; }
  const res = await getCatalogJson("/api/game_constants");
  CONSTANTS_LIST = res.items || [];
  const cats = [...new Set(CONSTANTS_LIST.map(x => x.category).filter(Boolean))];
  const sel = document.getElementById("mgc-cat");
  if (sel && cats.length) {
    const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
    sel.innerHTML = `<option value="">${escHtml(t.allOpt)}</option>` + cats.map(c => `<option value="${escAttr(c)}">${escHtml(c)}</option>`).join("");
  }
  renderGameConstants();
}
function renderGameConstants() {
  if (!CONSTANTS_LIST) return;
  const kw = (document.getElementById("mgc-kw").value || "").trim().toLowerCase();
  const cat = document.getElementById("mgc-cat").value;
  const kws = kw ? kw.split(/\s+/).filter(Boolean) : [];
  const filtered = CONSTANTS_LIST.filter(c => {
    if (cat && c.category !== cat) return false;
    if (kws.length) {
      const hay = [c.category, c.group, c.code, c.value].join(" ").toLowerCase();
      if (!kws.every(k => hay.includes(k))) return false;
    }
    return true;
  });
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  document.getElementById("mgc-meta").textContent = t.mgcMetaFmt(filtered.length, CONSTANTS_LIST.length);
  document.getElementById("mgc-tbody").innerHTML = filtered.slice(0, 300).map(c => `<tr>
    <td><span class="tag-pill">${escHtml(c.category)}</span></td>
    <td style="font-size:12px;color:var(--muted)">${escHtml(c.group || "")}</td>
    <td style="font-family:var(--font-mono);font-size:12px;color:var(--text)">${escHtml(c.code || "")}</td>
    <td style="font-family:var(--font-mono);font-weight:600;color:var(--gold-strong)">${escHtml(c.value || "")}</td>
  </tr>`).join("");
}
async function ensureBossesLoaded() {
  if (BOSSES_LIST !== null) { renderBosses(); return; }
  const res = await getCatalogJson("/api/bosses");
  BOSSES_LIST = res.items || [];
  const catSel = document.getElementById("mb-cat");
  if (catSel && Array.isArray(res.categories) && res.categories.length) {
    const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
    catSel.innerHTML = `<option value="">${escHtml(t.allOpt)}</option>` +
      res.categories.map(c => `<option value="${escAttr(c)}">${escHtml(c)}</option>`).join("");
  }
  renderBosses();
}
function renderBosses() {
  if (!BOSSES_LIST) return;
  const kw = (document.getElementById("mb-kw").value || "").trim().toLowerCase();
  const cat = document.getElementById("mb-cat").value;
  const kws = kw ? kw.split(/\s+/).filter(Boolean) : [];
  const filtered = BOSSES_LIST.filter(b => {
    if (cat && b.category !== cat) return false;
    if (kws.length) {
      const hay = [b.name, b.english_name, b.category, ...(b.drops || []).map(d => `${d.name} ${d.base_type} ${d.item_class}`)].join(" ").toLowerCase();
      if (!kws.every(k => hay.includes(k))) return false;
    }
    return true;
  });
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  document.getElementById("mb-meta").textContent = t.mbMetaFmt(filtered.length, BOSSES_LIST.length);
  document.getElementById("mb-tbody").innerHTML = filtered.map(b => {
    const dropsHtml = (b.drops || []).length
      ? b.drops.map(d => `<span class="tag-pill" style="cursor:pointer;color:var(--gold-strong);border-color:var(--gold-border)" onclick="openUniqueByName('${escAttr(d.name)}')">${escHtml(d.name)}${d.base_type ? ` (${escHtml(d.base_type)})` : ""}</span>`).join(" ")
      : `<span style="color:var(--muted)">—</span>`;
    return `<tr>
      <td><div style="font-weight:600;color:var(--gold-strong)">${escHtml(b.name)}</div><div style="font-size:11px;color:var(--muted)">${escHtml(b.english_name || "")}</div></td>
      <td><span class="tag-pill">${escHtml(b.category || "-")}</span></td>
      <td style="line-height:1.8">${dropsHtml}</td>
    </tr>`;
  }).join("");
}
async function ensureSocketablesLoaded() {
  if (SOCKETABLES_LIST !== null) { renderSocketables(); return; }
  const res = await getCatalogJson("/api/socketables");
  SOCKETABLES_LIST = res.items || [];
  renderSocketables();
}
function renderSocketables() {
  if (!SOCKETABLES_LIST) return;
  const kw = (document.getElementById("ms-kw").value || "").trim().toLowerCase();
  const onlyBonded = document.getElementById("ms-bonded").value === "1";
  const kws = kw ? kw.split(/\s+/).filter(Boolean) : [];
  const filtered = SOCKETABLES_LIST.filter(it => {
    if (onlyBonded && !(it.bonded_effects || []).length) return false;
    if (kws.length) {
      const hay = [it.name, ...(it.effects || []).map(e => `${e.group} ${(e.categories||[]).join(" ")} ${e.text}`), ...(it.bonded_effects || []).map(e => `${e.group} ${(e.categories||[]).join(" ")} ${e.text}`)].join(" ").toLowerCase();
      if (!kws.every(k => hay.includes(k))) return false;
    }
    return true;
  });
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  document.getElementById("ms-meta").textContent = t.msMetaFmt(filtered.length, SOCKETABLES_LIST.length);
  document.getElementById("ms-tbody").innerHTML = filtered.map(it => {
    const effs = (it.effects || []).map(e => `<div style="margin-bottom:3px"><span class="tag-pill">${escHtml(e.group)}</span> <span style="color:var(--mod-blue)">${escHtml(e.text)}</span></div>`).join("");
    const bonds = (it.bonded_effects || []).map(e => `<div style="margin-bottom:3px"><span class="tag-pill" style="color:var(--gold-strong);border-color:var(--gold-border)">${escHtml(t.bondedPrefix)} · ${escHtml(e.group)}</span> <span style="color:var(--gold)">${escHtml(e.text)}</span></div>`).join("");
    return `<tr>
      <td style="font-weight:600;color:var(--gold-strong)">${escHtml(it.name)}</td>
      <td style="line-height:1.5">${effs}${bonds}</td>
    </tr>`;
  }).join("");
}
async function ensureMonsterModsLoaded() {
  if (MONSTER_MODS_LIST !== null) { renderMonsterMods(); return; }
  const res = await getCatalogJson("/api/monster_mods");
  MONSTER_MODS_LIST = res.items || [];
  const typeSel = document.getElementById("mm-type");
  if (typeSel && Array.isArray(res.types) && res.types.length) {
    const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
    typeSel.innerHTML = `<option value="">${escHtml(t.allOpt)}</option>` +
      res.types.map(tp => `<option value="${escAttr(tp)}">${escHtml(tp)}</option>`).join("");
  }
  renderMonsterMods();
}
function renderMonsterMods() {
  if (!MONSTER_MODS_LIST) return;
  const kw = (document.getElementById("mm-kw").value || "").trim().toLowerCase();
  const mtype = document.getElementById("mm-type").value;
  const kws = kw ? kw.split(/\s+/).filter(Boolean) : [];
  const filtered = MONSTER_MODS_LIST.filter(m => {
    if (mtype && m.mod_type !== mtype) return false;
    if (kws.length) {
      const hay = [m.mod_type, m.name, m.text, String(m.level || "")].join(" ").toLowerCase();
      if (!kws.every(k => hay.includes(k))) return false;
    }
    return true;
  });
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  document.getElementById("mm-meta").textContent = t.mmMetaFmt(filtered.length, MONSTER_MODS_LIST.length);
  document.getElementById("mm-tbody").innerHTML = filtered.map(m => `<tr>
    <td><span class="tag-pill">${escHtml(m.mod_type || "-")}</span></td>
    <td style="color:var(--muted);font-family:var(--font-mono)">${escHtml(String(m.level ?? ""))}</td>
    <td style="font-weight:600;color:var(--gold-strong)">${escHtml(m.name || "-")}</td>
    <td style="color:var(--mod-blue);line-height:1.5">${escHtml(m.text || "")}</td>
  </tr>`).join("");
}
async function ensureCraftingLoaded() {
  if (CRAFT_LIST !== null) { renderCrafting(); return; }
  const res = await getCatalogJson("/api/crafting");
  CRAFT_LIST = res.items || [];
  const catSel = document.getElementById("cr-cat");
  if (catSel && Array.isArray(res.categories) && res.categories.length) {
    const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
    catSel.innerHTML = `<option value="">${escHtml(t.allOpt)}</option>` +
      res.categories.map(c => `<option value="${escAttr(c)}">${escHtml(c)}</option>`).join("");
  }
  renderCrafting();
}
function renderCrafting() {
  if (!CRAFT_LIST) return;
  const kw = (document.getElementById("cr-kw").value || "").trim().toLowerCase();
  const cat = document.getElementById("cr-cat").value;
  const kws = kw ? kw.split(/\s+/).filter(Boolean) : [];
  const filtered = CRAFT_LIST.filter(c => {
    if (cat && c.category !== cat) return false;
    if (kws.length) {
      const hay = [c.name, c.name_en, c.category, c.restriction, c.summary_effect, ...(c.explicit_mods || []), c.description].join(" ").toLowerCase();
      if (!kws.every(k => hay.includes(k))) return false;
    }
    return true;
  });
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  document.getElementById("cr-meta").textContent = t.craftMetaFmt(filtered.length, CRAFT_LIST.length);
  document.getElementById("cr-tbody").innerHTML = filtered.map(c => {
    const imgHtml = c.icon_web_path
      ? `<img src="${escAttr(c.icon_web_path)}" loading="lazy" alt="${escAttr(c.name)}" style="width:36px;height:36px;object-fit:contain;border-radius:6px;border:1px solid var(--border);background:var(--bg-deep);padding:3px;flex-shrink:0" />`
      : "";
    const detailLines = [...(c.explicit_mods || [])];
    if (c.description && !detailLines.includes(c.description)) detailLines.push(c.description);
    const detailHtml = detailLines.map(ln => `<div style="color:var(--mod-blue)">${escHtml(ln)}</div>`).join("") || `<div style="color:var(--muted)">${escHtml(c.summary_effect || "—")}</div>`;
    const sumHtml = c.summary_effect && !detailLines.join("").includes(c.summary_effect)
      ? `<div style="font-size:11.5px;color:var(--muted);margin-bottom:3px">${escHtml(c.summary_effect)}</div>`
      : "";
    return `<tr>
      <td>
        <div style="display:flex;align-items:center;gap:9px">
          ${imgHtml}
          <div style="min-width:0">
            <strong style="color:var(--gold-strong)">${escHtml(c.name)}</strong>
            <div style="font-size:11px;color:var(--dim);font-family:var(--font-mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(c.name_en || "")}</div>
          </div>
        </div>
      </td>
      <td><span class="tag-pill">${escHtml(c.category || "")}</span></td>
      <td style="font-size:12px;color:var(--muted)">${escHtml(c.restriction || "—")}</td>
      <td>${sumHtml}${detailHtml}</td>
    </tr>`;
  }).join("");
}
