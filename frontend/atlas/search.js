/* ==================== 左侧：词缀查库 & 技能库 & 知识逻辑 ==================== */
async function runModSearch() {
  const payload = {
    lang: ACTIVE_LANG,
    keywords: document.getElementById("s-kw").value,
    category: document.getElementById("s-cat").value,
    source: document.getElementById("s-src").value,
    affix_type: document.getElementById("s-type").value,
    min_number: document.getElementById("s-min").value,
  };
  const data = await fetch("/api/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }).then(r => r.json());
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  document.getElementById("s-meta").textContent = t.modsMetaFmt(data.matched_raw_rows, data.grouped_count);
  document.getElementById("s-tbody").innerHTML = data.items.map(it => `
    <tr>
      <td>${escHtml(it.source)}</td>
      <td>${escHtml(it.affix_type)}</td>
      <td>${escHtml(it.name)}</td>
      <td>${escHtml(it.level)}</td>
      <td>${escHtml(it.text)}</td>
      <td>${escHtml(it.weight)}</td>
      <td>${it.categories.map(c => `<span class="tag-pill">${escHtml(c)}</span>`).join("")}</td>
    </tr>`).join("");
}
document.getElementById("s-kw").addEventListener("keydown", e => { if (e.key === "Enter") runModSearch(); });

function showSkillList() {
  document.getElementById("skills-detail-mode").style.display = "none";
  document.getElementById("skills-list-mode").style.display = "flex";
}

let CURRENT_SUP_ITEMS = [];
function filterSupGrid(query) {
  const q = (query || "").trim().toLowerCase();
  const list = q
    ? CURRENT_SUP_ITEMS.filter(x => (x.name || "").toLowerCase().includes(q) || (x.description || "").toLowerCase().includes(q))
    : CURRENT_SUP_ITEMS;
  const grid = document.getElementById("sup-grid-body");
  if (!grid) return;
  grid.innerHTML = list.map(x => `
    <div class="sup-item" onclick="openSkillDetail('${escAttr(x.slug)}')">
      ${x.icon_web_path ? `<img src="${escAttr(x.icon_web_path)}" loading="lazy" />` : ""}
      <div style="min-width:0">
        <div style="color:#7be3db;font-weight:600">${escHtml(x.name)}</div>
        <div style="font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(x.gem_color || x.category || "")}</div>
      </div>
    </div>`).join("");
}

async function openSkillDetail(slug) {
  hideTooltip();
  switchLeftTab("skills");
  switchMobilePane("left");
  const sk = await fetch(apiUrl("/api/skill/" + encodeURIComponent(slug))).then(r => r.json());
  if (sk.error) return;
  document.getElementById("skills-list-mode").style.display = "none";
  document.getElementById("skills-detail-mode").style.display = "flex";

  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  const lv = sk.level_effect || { headers: [], rows: [] };
  const rec = sk.recommended_supports || [];
  const supBy = sk.supported_by_items || [];
  const supGems = sk.supported_gems_items || [];
  CURRENT_SUP_ITEMS = supBy.length ? supBy : supGems;
  const supTitle = supBy.length ? t.supByTitle(supBy.length) : (supGems.length ? t.supGemTitle(supGems.length) : "");

  const box = document.getElementById("skill-detail-container");
  box.innerHTML = `
    <div class="skill-card-main">
      <div class="skill-card-hdr">
        ${sk.icon_web_path ? `<img src="${escAttr(sk.icon_web_path)}" />` : ""}
        <div style="flex:1;min-width:0">
          <div style="font-size:18px;font-weight:700;color:#54e1d6">${escHtml(sk.name)} <span style="font-size:12px;color:#8cb8bc;font-weight:400">${escHtml(sk.english_name || "")}</span></div>
          <div style="font-size:12px;color:#9eb5b8;margin-top:2px">${escHtml(sk.category || "")} · ${escHtml(sk.gem_color || "")} ${sk.type_line ? "· " + escHtml(sk.type_line) : ""}</div>
        </div>
        <a href="${escAttr(sk.url)}" target="_blank" style="font-size:12px;color:#70c8ff;text-decoration:none;white-space:nowrap">${escHtml(t.poe2dbLink)}</a>
      </div>
      <div class="skill-card-body">
        ${sk.tags ? `<div style="color:#a9b4c9"><strong>${escHtml(t.tagsLabel)}</strong>${escHtml(sk.tags)}</div>` : ""}
        ${sk.active_types ? `<div style="color:#8f9bb3;font-size:12px"><strong>Active Type：</strong>${escHtml(sk.active_types)}</div>` : ""}
        ${(sk.properties || []).length ? `<div style="color:#dce2ef">${sk.properties.map(p => escHtml(p)).join(" ｜ ")}</div>` : ""}
        ${sk.requirements ? `<div style="color:#b8c0d4">${escHtml(sk.requirements)}</div>` : ""}
        ${(sk.from_sources || []).length ? `<div style="color:#c9b48a;font-size:12px">${sk.from_sources.map(f => escHtml(f)).join("；")}</div>` : ""}
        ${sk.description ? `<div style="color:#96d4a8;font-style:italic;padding-top:6px;border-top:1px solid #22303c">${escHtml(sk.description).replace(/\n/g, "<br/>")}</div>` : ""}
        ${(sk.explicit_mods || []).length ? `<div style="color:#8b9dff;padding-top:6px;border-top:1px solid #22303c">${sk.explicit_mods.map(m => "• " + escHtml(m)).join("<br/>")}</div>` : ""}
        ${(sk.quality_mods || []).length ? `<div style="color:var(--gold);padding-top:6px;border-top:1px solid #22303c"><strong>${escHtml(t.qualityLabel)}</strong>${sk.quality_mods.map(m => escHtml(m)).join(" / ")}</div>` : ""}
        ${(sk.secondary_quality_mods || []).length ? `<div style="color:#5ab3ac;padding-top:6px;border-top:1px solid #22303c"><strong>${escHtml(t.secQualityLabel)}</strong>${sk.secondary_quality_mods.map(m => escHtml(m)).join(" / ")}</div>` : ""}
        ${sk.drop_source ? `<div style="color:var(--gold-strong);padding-top:6px;border-top:1px solid #22303c"><strong>${escHtml(t.dropSourceLabel)}</strong>${escHtml(sk.drop_source)}</div>` : ""}
        ${(sk.alternate_qualities || []).length ? sk.alternate_qualities.map(q => `<div style="color:#b99bff;padding-top:6px;border-top:1px solid #22303c"><strong>${escHtml(q.quality)}：</strong>${(q.effects || []).map(m => escHtml(m)).join(" / ")}</div>`).join("") : ""}
      </div>
    </div>

    ${rec.length ? `
      <div class="skill-section">
        <div class="skill-sec-hdr">${escHtml(t.recSupTitle)}</div>
        <div>
          ${rec.map(r => `
            <div class="rec-tier-row">
              <span class="rec-tier-badge">T${escHtml(r.tier)}</span>
              <div style="flex:1">${r.gems.map(g => `<span class="rec-gem-chip" onclick="openSkillDetail('${escAttr(g.slug)}')">${escHtml(g.name)}</span>`).join("")}</div>
            </div>`).join("")}
        </div>
      </div>` : ""}

    ${lv.rows && lv.rows.length ? `
      <div class="skill-section">
        <div class="skill-sec-hdr">${escHtml(t.levelTableTitle(lv.rows.length))}</div>
        <div class="level-table-wrap">
          <table class="level-table">
            <thead><tr>${lv.headers.map(h => `<th>${escHtml(h)}</th>`).join("")}</tr></thead>
            <tbody>${lv.rows.map(row => `<tr>${row.map(c => `<td>${escHtml(c)}</td>`).join("")}</tr>`).join("")}</tbody>
          </table>
        </div>
      </div>` : ""}

    ${CURRENT_SUP_ITEMS.length ? `
      <div class="skill-section">
        <div class="skill-sec-hdr">
          <span>${escHtml(supTitle)}</span>
          <input style="width:190px;padding:4px 8px;font-size:12px" placeholder="${escAttr(t.filterGemPh)}" oninput="filterSupGrid(this.value)" />
        </div>
        <div class="sup-grid" id="sup-grid-body"></div>
      </div>` : ""}
  `;
  if (CURRENT_SUP_ITEMS.length) filterSupGrid("");
  document.getElementById("skills-detail-mode").scrollTop = 0;
}

// —— 技能宝石：全量列表 + poe2db 式关键词标签筛选 ——
let SKILL_FACETS = [];          // [{tag, count}]，后端按出现次数排好序
const SKILL_TAG_SEL = new Set();
const SKILL_TAG_FIRST = 40;     // 默认先露 40 个高频标签，其余折叠
let SKILL_TAGS_EXPANDED = false;
let SKILL_SEARCH_SEQ = 0;       // 连点标签时只认最后一次请求
let SKILL_RENDER_SEQ = 0;       // 分批渲染的令牌，旧批次自动作废

function skillChipHtml(f) {
  const on = SKILL_TAG_SEL.has(f.tag);
  const titleTxt = ACTIVE_LANG === "us" ? `${f.tag}: ${f.count} gems` : (ACTIVE_LANG === "tw" ? `${f.tag}：${f.count} 個寶石` : `${f.tag}：${f.count} 个宝石`);
  return `<button class="tag-chip${on ? " active" : ""}" data-tag="${escAttr(f.tag)}" title="${escAttr(titleTxt)}" onclick="toggleSkillTag(this.dataset.tag)">${escHtml(f.tag)}<span class="tag-num">${f.count}</span></button>`;
}

function renderSkillTagCloud() {
  const box = document.getElementById("sk-tagcloud");
  if (!box) return;
  const isEn = ACTIVE_LANG === "us";
  // 窄屏一行只放得下五六个标签，默认就少露一些，免得筛选条吃掉半屏
  const firstN = window.innerWidth < 720 ? 24 : SKILL_TAG_FIRST;
  const primary = SKILL_FACETS.slice(0, firstN);
  const rest = SKILL_FACETS.slice(firstN);
  // 已选中的标签即使被折叠也必须留着，否则点掉了就取消不掉
  const shown = SKILL_TAGS_EXPANDED ? SKILL_FACETS.slice() : primary.concat(rest.filter(f => SKILL_TAG_SEL.has(f.tag)));
  box.innerHTML = shown.map(skillChipHtml).join("");

  const more = document.getElementById("sk-tag-more");
  if (more) {
    if (rest.length) {
      more.style.display = "";
      more.textContent = SKILL_TAGS_EXPANDED
        ? (isEn ? "Collapse tags" : zhLabel("收起标签", "收起標籤"))
        : (isEn ? `Show ${rest.length} more tags` : (ACTIVE_LANG === "tw" ? `展開其餘 ${rest.length} 個標籤` : `展开其余 ${rest.length} 个标签`));
    } else {
      more.style.display = "none";
    }
  }
  const sel = document.getElementById("sk-tag-selected");
  if (sel) {
    const tags = Array.from(SKILL_TAG_SEL);
    sel.innerHTML = tags.length
      ? (isEn
          ? `Selected: <b>${tags.map(escHtml).join(" + ")}</b> (match all, click again to remove)`
          : (ACTIVE_LANG === "tw" ? `已選：<b>${tags.map(escHtml).join(" + ")}</b>（需同時命中，再點一次取消）` : `已选：<b>${tags.map(escHtml).join(" + ")}</b>（需同时命中，再点一次取消）`))
      : (isEn ? "No tags selected · multi-select (AND match)" : zhLabel("未选择标签 · 可多选，同时命中才算数", "未選擇標籤 · 可多選，同時命中才算數"));
  }
}

function toggleSkillTagMore() {
  SKILL_TAGS_EXPANDED = !SKILL_TAGS_EXPANDED;
  renderSkillTagCloud();
}

function toggleSkillTag(tag) {
  if (SKILL_TAG_SEL.has(tag)) SKILL_TAG_SEL.delete(tag); else SKILL_TAG_SEL.add(tag);
  renderSkillTagCloud();
  runSkillSearch();
}

function resetSkillFilters() {
  SKILL_TAG_SEL.clear();
  SKILL_TAGS_EXPANDED = false;
  document.getElementById("sk-kw").value = "";
  document.getElementById("sk-cat").value = "";
  document.getElementById("sk-col").value = "";
  renderSkillTagCloud();
  runSkillSearch();
}

function skillCardHtml(sk) {
  return `
    <div class="u-list-card" onclick="openSkillDetail('${escAttr(sk.slug)}')">
      ${sk.icon_web_path ? `<img class="u-list-img" src="${escAttr(sk.icon_web_path)}" loading="lazy" />` : ""}
      <div style="min-width:0;flex:1">
        <div class="u-list-name" style="color:#54e1d6">${escHtml(sk.name)} <span style="font-size:11px;color:var(--muted);font-weight:400">${escHtml(sk.type_line || sk.category)}</span></div>
        <div class="u-list-sub">${escHtml(sk.gem_color || "")} ${sk.tags ? "· " + escHtml(sk.tags) : ""}</div>
        <div class="u-list-preview">${(sk.explicit_mods || []).slice(0, 3).map(m => escHtml(m)).join("<br/>")}</div>
      </div>
    </div>`;
}

function renderSkillCards(items) {
  const grid = document.getElementById("sk-grid");
  const seq = ++SKILL_RENDER_SEQ;
  grid.innerHTML = "";
  if (!items.length) {
    grid.innerHTML = `<div class="sk-empty">${ACTIVE_LANG === "us" ? "No matching gems — try removing a tag or clearing keywords." : zhLabel("没有命中任何宝石 —— 取消一两个标签或清空关键词再试。", "沒有命中任何寶石 —— 取消一兩個標籤或清空關鍵詞再試。")}</div>`;
    return;
  }
  // 全库近千张卡片，一次 innerHTML 会卡住主线程；按帧分批追加，滚到哪都有内容
  const CHUNK = 120;
  let idx = 0;
  const paint = () => {
    if (seq !== SKILL_RENDER_SEQ) return;
    const html = items.slice(idx, idx + CHUNK).map(skillCardHtml).join("");
    grid.insertAdjacentHTML("beforeend", html);
    idx += CHUNK;
    if (idx < items.length) requestAnimationFrame(paint);
  };
  paint();
}

async function runSkillSearch() {
  showSkillList();
  const seq = ++SKILL_SEARCH_SEQ;
  const meta = document.getElementById("sk-meta");
  meta.textContent = ACTIVE_LANG === "us" ? "Searching..." : zhLabel("查询中…", "查詢中…");
  const data = await fetch("/api/search_skills", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      lang: ACTIVE_LANG,
      keywords: document.getElementById("sk-kw").value,
      category: document.getElementById("sk-cat").value,
      gem_color: document.getElementById("sk-col").value,
      tags: Array.from(SKILL_TAG_SEL),
    }),
  }).then(r => r.json()).catch(e => ({ error: String(e) }));
  if (seq !== SKILL_SEARCH_SEQ) return;
  if (data.error) { meta.textContent = (ACTIVE_LANG === "us" ? "Search failed: " : zhLabel("查询失败：", "查詢失敗：")) + data.error; return; }
  if (Array.isArray(data.facets) && data.facets.length) {
    SKILL_FACETS = data.facets;
    renderSkillTagCloud();
  } else {
    // 后端还是旧版本（没有 facets）时先收起筛选条，不要留一个空壳
    document.getElementById("sk-tagbar").style.display = "none";
  }
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  meta.textContent = t.skillsMetaFmt(data.matched_count, data.total || (data.items || []).length);
  renderSkillCards(data.items || []);
}
document.getElementById("sk-kw").addEventListener("keydown", e => { if (e.key === "Enter") runSkillSearch(); });
// 输入即筛（防抖 280ms），跟标签点选一样即时；查询按钮保留给习惯点的人
let SKILL_KW_TIMER = null;
document.getElementById("sk-kw").addEventListener("input", () => {
  clearTimeout(SKILL_KW_TIMER);
  SKILL_KW_TIMER = setTimeout(runSkillSearch, 280);
});


async function loadCustomLogic() {
  const res = await getCatalogJson("/api/custom_logic");
  const ed = document.getElementById("logic-editor");
  ed.value = res.content || "";
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  document.getElementById("logic-status").textContent = t.logicLoadedFmt(ed.value.length);
}
async function saveCustomLogic() {
  const ed = document.getElementById("logic-editor");
  const st = document.getElementById("logic-status");
  const isEn = ACTIVE_LANG === "us";
  st.textContent = isEn ? "Saving..." : zhLabel("保存中…", "儲存中…");
  const res = await fetch(apiUrl("/api/custom_logic"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content: ed.value }),
  }).then(r => r.json());
  st.innerHTML = res.ok
    ? (isEn ? `<span class="badge-ok">✓ Saved (${res.length} chars)</span>` : (ACTIVE_LANG === "tw" ? `<span class="badge-ok">✓ 已儲存生效（${res.length} 字）</span>` : `<span class="badge-ok">✓ 已保存生效（${res.length} 字）</span>`))
    : (isEn ? "Save failed" : zhLabel("保存失败", "儲存失敗"));
}
document.getElementById("logic-editor").addEventListener("keydown", e => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") { e.preventDefault(); saveCustomLogic(); }
});
