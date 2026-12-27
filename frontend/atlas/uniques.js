/* ==================== 左侧：暗金列表 & 游戏内风格详情 ==================== */
function showUniqueList() {
  document.getElementById("uniques-detail-mode").style.display = "none";
  document.getElementById("uniques-list-mode").style.display = "flex";
}

async function openUniqueDetail(slug) {
  hideTooltip();
  switchLeftTab("uniques");
  switchMobilePane("left");
  const u = await fetch(apiUrl("/api/unique/" + encodeURIComponent(slug))).then(r => r.json());
  if (u.error) return;
  UNIQUE_HOVER_CACHE[ACTIVE_LANG + ":" + u.slug] = u;
  CURRENT_DETAIL_ITEM = u;
  document.getElementById("uniques-list-mode").style.display = "none";
  document.getElementById("uniques-detail-mode").style.display = "flex";

  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  const props = (u.detailed_properties && u.detailed_properties.length) ? u.detailed_properties : (u.properties || []);
  const mod = text => previewTerms(text, u.granted_skills, "", true);
  const container = document.getElementById("unique-detail-container");
  container.innerHTML = `
    <div class="poe-card">
      <div class="poe-header">
        <div class="poe-name">${escHtml(u.name)}</div>
        ${u.base_type ? `<div class="poe-base">${escHtml(u.base_type)}</div>` : ""}
      </div>
      <div class="poe-body">
        ${u.image_web_path ? `<img class="poe-art" src="${escAttr(u.image_web_path)}" alt="${escAttr(u.name)}" />` : ""}
        ${props.length ? props.map(p => `<div class="poe-prop">${escHtml(p)}</div>`).join("") : `<div class="poe-prop">${escHtml(u.item_class)}</div>`}
        ${u.requirements ? `<div class="poe-sep"></div><div class="poe-req">${escHtml(u.requirements)}</div>` : ""}
        ${(u.implicit_mods || []).length ? `<div class="poe-sep"></div>` + u.implicit_mods.map(m => `<div class="poe-imp">${mod(m)}</div>`).join("") : ""}
        ${(u.explicit_mods || []).length ? `<div class="poe-sep"></div>` + u.explicit_mods.map(m => `<div class="poe-mod">${mod(m)}</div>`).join("") : ""}
        ${u.corrupted ? `<div class="poe-corrupted">${escHtml(t.corruptedBadge)}</div>` : ""}
        ${(u.cultivated_mods || []).length ? `<div class="poe-cult-box"><div class="poe-cult-title">Cultivated</div>${u.cultivated_mods.map(m => `<div class="poe-cult-mod">${mod(m)}</div>`).join("")}</div>` : ""}
        ${(u.affinity_mods || []).length ? `<div class="poe-cult-box"><div class="poe-cult-title" style="display:flex;justify-content:space-between;align-items:center;gap:8px"><span>Affinities Mods (${u.affinity_mods.length})</span><input type="text" placeholder="Filter…" style="width:150px;padding:2px 6px;font-size:11px;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:4px" oninput="const q=this.value.trim().toLowerCase();this.closest('.poe-cult-box').querySelectorAll('.poe-aff-mod').forEach(el=>{el.style.display=!q||el.textContent.toLowerCase().includes(q)?'':'none'})" /></div><div style="max-height:360px;overflow-y:auto;margin-top:6px;text-align:left">${u.affinity_mods.map(m => `<div class="poe-cult-mod poe-aff-mod" style="padding:4px 0;border-bottom:1px solid rgba(255,255,255,.06);font-size:12px;line-height:1.45">${mod(m)}</div>`).join("")}</div></div>` : ""}
        ${(u.exclusive_mods || []).length ? `<div class="poe-cult-box"><div class="poe-cult-title" style="display:flex;justify-content:space-between;align-items:center;gap:8px"><span>Exclusive Mods (${u.exclusive_mods.length})</span><input type="text" placeholder="Filter…" style="width:150px;padding:2px 6px;font-size:11px;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:4px" oninput="const q=this.value.trim().toLowerCase();this.closest('.poe-cult-box').querySelectorAll('.poe-exc-mod').forEach(el=>{el.style.display=!q||el.textContent.toLowerCase().includes(q)?'':'none'})" /></div><div style="max-height:360px;overflow-y:auto;margin-top:6px;text-align:left">${u.exclusive_mods.map(m => `<div class="poe-cult-mod poe-exc-mod" style="padding:4px 0;border-bottom:1px solid rgba(255,255,255,.06);font-size:12px;line-height:1.45">${mod(m)}</div>`).join("")}</div></div>` : ""}
        ${u.flavour_text ? `<div class="poe-sep"></div><div class="poe-flavour">${escHtml(u.flavour_text).replace(/\n/g, "<br/>")}</div>` : ""}
        ${u.english_name ? `<div class="poe-eng">${escHtml(u.english_name)}</div>` : ""}
      </div>
    </div>

    <div class="detail-tags-card">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <strong style="font-size:12px;color:var(--gold)">${escHtml(t.customTagsHint)}</strong>
        <a href="${escAttr(u.url)}" target="_blank" style="font-size:12px;color:#70c8ff;text-decoration:none">${escHtml(t.poe2dbOrigLink)}</a>
      </div>
      <div class="unique-tags-row" id="detail-tags-row">${renderDetailTagRow(u.slug, u.custom_tags || [])}</div>
    </div>
  `;
  document.getElementById("uniques-detail-mode").scrollTop = 0;
}

function renderDetailTagRow(slug, tags) {
  const s = escAttr(slug);
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  const pills = tags.map(tag =>
    `<span class="utag">${escHtml(tag)}<button onclick="removeDetailTag('${s}', ${escAttr(JSON.stringify(tag))})">×</button></span>`
  ).join("");
  return pills +
    `<input class="utag-input" list="custom-tag-list" placeholder="${escAttr(t.addTagPh)}" onkeydown="if(event.key==='Enter'){addDetailTag('${s}', this)}" />` +
    `<button class="btn" style="padding:3px 9px;border-radius:99px" onclick="addDetailTag('${s}', this.previousElementSibling)">${escHtml(t.addTagBtn)}</button>`;
}

async function saveDetailTags(slug, newTags) {
  const res = await fetch("/api/unique_tags", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ slug, tags: newTags }),
  }).then(r => r.json());
  if (res.error) return;
  if (CURRENT_DETAIL_ITEM && CURRENT_DETAIL_ITEM.slug === slug) {
    CURRENT_DETAIL_ITEM.custom_tags = res.tags;
  }
  const row = document.getElementById("detail-tags-row");
  if (row) row.innerHTML = renderDetailTagRow(slug, res.tags);
  refreshCustomTagOptions(res.all_tags || []);
}
function addDetailTag(slug, inputEl) {
  const raw = (inputEl.value || "").trim();
  if (!raw) return;
  const cur = (CURRENT_DETAIL_ITEM && CURRENT_DETAIL_ITEM.custom_tags) || [];
  const merged = [...cur];
  raw.split(/[\s,，、]+/).map(s => s.trim()).filter(Boolean).forEach(t => { if (!merged.includes(t)) merged.push(t); });
  inputEl.value = "";
  saveDetailTags(slug, merged);
}
function removeDetailTag(slug, tag) {
  const cur = (CURRENT_DETAIL_ITEM && CURRENT_DETAIL_ITEM.custom_tags) || [];
  saveDetailTags(slug, cur.filter(t => t !== tag));
}

async function runUniqueSearch() {
  showUniqueList();
  const payload = {
    lang: ACTIVE_LANG,
    keywords: document.getElementById("u-kw").value,
    tab: document.getElementById("u-tab").value,
    item_class: document.getElementById("u-cls").value,
    custom_tag: document.getElementById("u-tag").value,
    only_cultivated: document.getElementById("u-cult").checked,
  };
  const data = await fetch("/api/search_uniques", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }).then(r => r.json());

  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  document.getElementById("u-meta").textContent = t.uMetaFmt(data.matched_count, data.truncated);

  for (const u of (data.items || [])) {
    if (u && u.slug) UNIQUE_HOVER_CACHE[ACTIVE_LANG + ":" + u.slug] = u;
  }

  document.getElementById("u-grid").innerHTML = data.items.map(u => {
    const totalMods = (u.explicit_mods || []).length;
    const moreBadge = totalMods > 3
      ? `<div style="margin-top:3px;font-size:11px;color:var(--muted)">${ACTIVE_LANG === "us" ? `+${totalMods - 3} more mods (hover for all)` : `还有 ${totalMods - 3} 条词缀（悬浮查看全部）`}</div>`
      : "";
    return `
    <div class="u-list-card" data-unique-slug="${escAttr(u.slug)}" onclick="openUniqueDetail('${escAttr(u.slug)}')">
      ${u.image_web_path ? `<img class="u-list-img" src="${escAttr(u.image_web_path)}" loading="lazy" />` : ""}
      <div style="min-width:0;flex:1">
        <div class="u-list-name">${escHtml(u.name)}</div>
        <div class="u-list-sub">${escHtml(u.base_type || u.item_class)} · ${escHtml(u.item_class)}</div>
        <div class="u-list-preview">${(u.explicit_mods || []).slice(0, 3).map(m => escHtml(m)).join("<br/>")}</div>
        ${moreBadge}
        ${(u.custom_tags || []).length ? `<div style="margin-top:4px">${u.custom_tags.map(t => `<span class="tag-pill" style="color:var(--gold);border-color:var(--gold)">${escHtml(t)}</span>`).join("")}</div>` : ""}
      </div>
    </div>`;
  }).join("");
}
document.getElementById("u-kw").addEventListener("keydown", e => { if (e.key === "Enter") runUniqueSearch(); });
