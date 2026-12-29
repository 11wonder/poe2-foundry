const RS_KEYS = [
  "context_window", "max_output_tokens", "request_timeout_sec",
  "temperature", "require_tool_first", "single_max_steps", "expert_max_steps",
  "limit_uniques", "limit_mods", "limit_bases", "limit_skills", "limit_rank_top_n",
  "limit_passives", "limit_anoints", "limit_keywords",
  "limit_mech_uniques", "limit_mech_mods", "limit_mech_skills",
];

function switchSettingsPane(pane) {
  ["api", "limits", "stats"].forEach(p => {
    document.getElementById("snav-" + p).classList.toggle("active", p === pane);
    document.getElementById("spane-" + p).classList.toggle("active", p === pane);
  });
}

async function loadRuntimeSettingsUI() {
  try {
    const res = await fetch("/api/settings").then(r => r.json());
    const s = res.settings || {};
    RS_KEYS.forEach(k => {
      const el = document.getElementById("rs-" + k);
      if (!el) return;
      if (el.type === "checkbox") el.checked = !!s[k];
      else el.value = s[k] ?? "";
    });
  } catch (_) {}
}

async function saveRuntimeSettingsUI() {
  saveCfg();
  const payload = {};
  RS_KEYS.forEach(k => {
    const el = document.getElementById("rs-" + k);
    if (!el) return;
    if (el.type === "checkbox") { payload[k] = el.checked; return; }
    const raw = String(el.value ?? "").trim();
    if (raw === "") return;          // 留空 = 这一项不动，避免 0 / NaN 把参数打回默认
    const num = Number(raw);
    if (Number.isFinite(num)) payload[k] = num;
  });
  const isEn = ACTIVE_LANG === "us";
  const st = document.getElementById("rs-status");
  st.textContent = isEn ? "Saving..." : zhLabel("保存中…", "儲存中…");
  try {
    const res = await fetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings: payload }),
    }).then(r => r.json());
    if (res.ok) {
      st.innerHTML = isEn ? '<span class="badge-ok">✓ Saved and applied</span>' : zhLabel('<span class="badge-ok">✓ 已保存并生效</span>', '<span class="badge-ok">✓ 已儲存並生效</span>');
      setTimeout(() => openSettings(false), 350);
    } else {
      st.innerHTML = `<span style="color:var(--danger)">${escHtml(res.error || (isEn ? "Save failed" : zhLabel("保存失败", "儲存失敗")))}</span>`;
    }
  } catch (e) {
    st.innerHTML = `<span style="color:var(--danger)">${escHtml(e.message)}</span>`;
  }
}

async function resetRuntimeSettings() {
  const isEn = ACTIVE_LANG === "us";
  const res = await fetch("/api/settings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reset: true }),
  }).then(r => r.json());
  if (res.ok) {
    await loadRuntimeSettingsUI();
    document.getElementById("rs-status").innerHTML = isEn
      ? '<span class="badge-ok">✓ Restored defaults</span>'
      : zhLabel('<span class="badge-ok">✓ 已恢复默认参数</span>', '<span class="badge-ok">✓ 已恢復預設引數</span>');
  }
}

function openSettings(open) {
  document.getElementById("settings-modal").classList.toggle("open", open);
  if (open) {
    document.getElementById("rs-status").textContent = "";
    loadRuntimeSettingsUI();
  }
}
function toggleKeyVis() {
  elKey.type = elKey.type === "password" ? "text" : "password";
}
