async function runBaseSearch() {
  const tbody = document.getElementById("b-tbody");
  const meta = document.getElementById("b-meta");
  meta.textContent = ACTIVE_LANG === "us" ? "Searching bases..." : zhLabel("查询底材中…", "查詢底材中…");
  const res = await fetch("/api/search_bases", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      lang: ACTIVE_LANG,
      keywords: document.getElementById("b-kw").value,
      group: document.getElementById("b-group").value,
      category: document.getElementById("b-cat").value,
      sort_by: document.getElementById("b-sort").value,
      has_implicit: document.getElementById("b-imp").checked,
    }),
  }).then(r => r.json());
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  meta.textContent = t.basesMetaFmt(res.matched_count, res.truncated);
  tbody.innerHTML = (res.items || []).map(b => {
    const propsHtml = (b.properties || []).map(p => `<div>${escHtml(p)}</div>`).join("") || '<span style="color:var(--dim)">—</span>';
    const dpsBadge = b.phys_dps ? `<div style="color:var(--gold-strong);font-family:var(--font-mono);font-size:11.5px">${escHtml((UI_I18N[ACTIVE_LANG] || UI_I18N.cn).physDpsLabel || "物理 DPS")}: ${b.phys_dps}</div>` : "";
    const impList = [...(b.implicits || []), ...(b.explicits || []), ...(b.descriptions || [])];
    const impHtml = impList.length
      ? impList.map(line => `<div style="color:var(--mod-blue)">${escHtml(line)}</div>`).join("")
      : '<span style="color:var(--dim)">—</span>';
    const imgSrc = b.image_web_path || b.image_url || "";
    const imgHtml = imgSrc
      ? `<img src="${escAttr(imgSrc)}" loading="lazy" alt="${escAttr(b.name)}" style="width:42px;height:42px;object-fit:contain;border-radius:6px;border:1px solid var(--border);background:var(--bg-deep);padding:3px;flex-shrink:0" />`
      : "";
    return `<tr>
      <td>
        <div style="display:flex;align-items:center;gap:10px">
          ${imgHtml}
          <div style="min-width:0">
            <strong style="color:var(--text)">${escHtml(b.name)}</strong>
            <div style="font-size:11px;color:var(--dim);font-family:var(--font-mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(b.name_en || "")}</div>
          </div>
        </div>
      </td>
      <td><span class="tag-pill">${escHtml(b.category || "")}</span></td>
      <td class="mono-num">${b.req_level != null ? b.req_level : "—"}</td>
      <td>${dpsBadge}${propsHtml}</td>
      <td>${impHtml}</td>
    </tr>`;
  }).join("");
  if (document.getElementById("vaal-panel").style.display !== "none") loadVaalPanel();
}

function toggleVaalPanel() {
  const box = document.getElementById("vaal-panel");
  const btn = document.getElementById("vaal-toggle-btn");
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  const open = box.style.display === "none";
  box.style.display = open ? "block" : "none";
  if (btn) btn.textContent = open ? t.vaadinToggleClose : t.vaalToggle;
  if (open) loadVaalPanel();
}

async function loadVaalPanel() {
  const cat = document.getElementById("b-cat").value;
  const grp = document.getElementById("b-group").value;
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  const titleEl = document.getElementById("vaal-panel-title");
  const bodyEl = document.getElementById("vaal-panel-body");
  titleEl.textContent = `${t.vaalTitlePrefix} · ${cat || grp || t.allOpt}`;
  bodyEl.innerHTML = '<span style="color:var(--muted)">…</span>';
  const res = await fetch("/api/search_vaal_enchants", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lang: ACTIVE_LANG, category: cat, group: grp }),
  }).then(r => r.json());
  const items = res.items || [];
  if (!items.length) {
    bodyEl.innerHTML = `<span style="color:var(--muted)">${escHtml(t.vaalEmpty)}</span>`;
    return;
  }
  titleEl.textContent = `${t.vaalTitlePrefix} · ${cat || grp || t.allOpt} (${res.matched_count})`;
  bodyEl.innerHTML = items.map(v => `
    <div style="display:flex;justify-content:space-between;align-items:baseline;gap:10px;padding:4px 0;border-bottom:1px solid var(--border-subtle)">
      <div>
        ${!cat ? `<span class="tag-pill" style="margin-right:6px">${escHtml(v.category)}</span>` : ""}
        <span style="color:var(--mod-blue)">${escHtml(v.text)}</span>
      </div>
      <span class="mono-num" style="font-size:11px;color:var(--dim);flex-shrink:0">iLvL ${v.level} · W ${v.weight}</span>
    </div>
  `).join("");
}
