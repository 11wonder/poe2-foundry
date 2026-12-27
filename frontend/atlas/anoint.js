/* ==================== 右侧：液化情感与涂油配方 ==================== */
let ANOINT_DATA = { loaded: false, emotions: [], anoints: [] };
async function ensureAnointsLoaded() {
  if (ANOINT_DATA.loaded) { renderAnoints(); return; }
  const data = await getCatalogJson("/api/anoints");
  ANOINT_DATA = { loaded: true, emotions: data.emotions || [], anoints: data.anoints || [] };
  document.getElementById("an-emotions-box").innerHTML =
    `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:6px">` +
    ANOINT_DATA.emotions.map(e => `
      <div style="display:flex;gap:8px;padding:6px;background:var(--bg);border:1px solid var(--border);border-radius:6px;font-size:11.5px">
        ${e.icon_web_path ? `<img src="${escAttr(e.icon_web_path)}" style="width:28px;height:28px;object-fit:contain;flex-shrink:0" />` : ""}
        <div style="min-width:0"><strong style="color:var(--gold)">${escHtml(e.name)}</strong><div style="color:var(--muted);margin-top:2px">${(e.effects || []).slice(0, 2).map(x => escHtml(x)).join("<br/>")}</div></div>
      </div>`).join("") + `</div>`;
  renderAnoints();
}
function toggleEmotionItems() {
  const box = document.getElementById("an-emotions-box");
  box.style.display = box.style.display === "none" ? "block" : "none";
}
function renderAnoints() {
  if (!ANOINT_DATA.loaded) return;
  const kw = (document.getElementById("an-kw").value || "").trim().toLowerCase();
  const emoStr = (document.getElementById("an-emo").value || "").trim().toLowerCase();
  const only = document.getElementById("an-only").checked;
  const kws = kw ? kw.split(/\s+/).filter(Boolean) : [];
  const emos = emoStr ? emoStr.split(/\s+/).filter(Boolean) : [];

  const list = ANOINT_DATA.anoints.filter(a => {
    if (only && !a.anoint_only) return false;
    if (kws.length) {
      const blob = `${a.name} ${a.english_name} ${(a.stats || []).join(" ")}`.toLowerCase();
      if (!kws.every(k => blob.includes(k))) return false;
    }
    if (emos.length) {
      const full = (a.emotions_full || []).map(x => x.toLowerCase());
      const used = full.map(() => false);
      for (const want of emos) {
        const idx = full.findIndex((f, i) => !used[i] && f.includes(want));
        if (idx < 0) return false;
        used[idx] = true;
      }
    }
    return true;
  });

  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  document.getElementById("an-meta").textContent = t.anMetaFmt(list.length, ANOINT_DATA.anoints.length);

  document.getElementById("an-tbody").innerHTML = list.slice(0, 100).map(a => `
    <tr>
      <td><strong style="color:${a.anoint_only ? "#ff9e7d" : "var(--gold)"}">${escHtml(a.name)}</strong>${a.anoint_only ? `<div style="font-size:10px;color:#ff9e7d">${escHtml(t.anOnlyBadge)}</div>` : ""}</td>
      <td style="color:#7be3db">${(a.emotions_full || []).map(e => `<span class="tag-pill" style="color:#7be3db;border-color:#2b555c">${escHtml(e)}</span>`).join("")}</td>
      <td style="color:var(--mod-blue)">${(a.stats || []).map(s => escHtml(s)).join("<br/>")}</td>
    </tr>`).join("");
}
