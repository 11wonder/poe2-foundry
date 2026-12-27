let LAST_UPDATE_INFO = null;

async function checkAppUpdate(silent = false) {
  if (watchingUpdate) return;
  const btn = document.getElementById("upd-check-btn");
  const applyBtn = document.getElementById("upd-apply-btn");
  const badge = document.getElementById("upd-latest-badge");
  const st = document.getElementById("upd-status");
  const notes = document.getElementById("upd-notes");
  const pill = document.getElementById("update-pill-btn");

  if (!silent && btn) btn.disabled = true;
  if (!silent && st) st.textContent = "正在连接 GitHub 检查最新版本…";

  try {
    const info = await updateRequest("/api/update_check", {}, 75000);
    if (watchingUpdate) return;
    LAST_UPDATE_INFO = info;
    if (!info.ok) {
      applyBtn.style.display = "none";
      if (pill) pill.style.display = "none";
      if (st) st.innerHTML = `<span style="color:var(--danger)">${escHtml(info.error || "检查失败")}</span>`;
      return;
    }
    document.getElementById("upd-cur-ver").textContent = "v" + info.current_version;
    if (info.has_update && !info.verified_asset) {
      applyBtn.style.display = "none";
      if (pill) pill.style.display = "none";
      badge.textContent = "待核验 · v" + info.latest_version;
      st.innerHTML = (info.source === "mirror_version"
        ? '仅从镜像获取到版本号，无法连接 GitHub 核验整合包。请检查网络或系统代理后重试，或查看 '
        : '暂时无法核验官方整合包，请稍后重试或查看 ') + '<a href="https://github.com/11wonder/poe2-foundry/releases/latest" target="_blank" rel="noopener">GitHub Releases</a>。';
      return;
    }
    if (info.has_update) {
      badge.innerHTML = `→ 最新 <strong style="color:var(--ok)">v${escHtml(info.latest_version)}</strong>`;
      applyBtn.style.display = "inline-flex";
      const sizeMb = info.asset_size ? `（约 ${(info.asset_size / 1048576).toFixed(1)} MB）` : "";
      st.innerHTML = `发现新版本 <strong>${escHtml(info.release_name)}</strong>${sizeMb}，点击「一键更新并重启」自动升级，或前往 <a href="${escAttr(info.release_url)}" target="_blank" style="color:var(--gold-strong)">GitHub Release</a>。`;
      if (info.release_notes) {
        notes.style.display = "block";
        notes.textContent = info.release_notes;
      }
      if (pill) {
        pill.style.display = "inline-flex";
        pill.textContent = `发现新版 v${info.latest_version} · 一键更新`;
      }
      if (silent && sessionStorage.getItem("poe2_later_ver") !== info.latest_version) {
        openUpdateAnnounceModal(info);
      }
    } else {
      const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
      badge.innerHTML = `<span class="badge-ok">${escHtml(t.upToDateFmt(info.latest_version))}</span>`;
      applyBtn.style.display = "none";
      notes.style.display = "none";
      if (!silent) st.innerHTML = `<span class="badge-ok">✓</span>`;
      if (pill) pill.style.display = "none";
    }
  } catch (e) {
    if (!silent && st) st.innerHTML = `<span style="color:var(--danger)">检查失败：${escHtml(e.message)}</span>`;
  } finally {
    if (!silent && btn) btn.disabled = false;
  }
}

function openUpdateAnnounceModal(info) {
  const modal = document.getElementById("update-announce-modal");
  if (!modal || !info) return;
  const verEl = document.getElementById("upd-ann-ver");
  const metaEl = document.getElementById("upd-ann-meta");
  const notesEl = document.getElementById("upd-ann-notes");
  if (verEl) verEl.textContent = `v${info.current_version} → v${info.latest_version}`;
  if (metaEl) {
    const sizeMb = info.asset_size ? ` · 约 ${(info.asset_size / 1048576).toFixed(1)} MB` : "";
    metaEl.innerHTML = `<strong>${escHtml(info.release_name || ("v" + info.latest_version))}</strong><span style="color:var(--muted)">${escHtml(sizeMb)}</span>`;
  }
  if (notesEl) {
    notesEl.textContent = (info.release_notes || "").trim() || "暂无详细更新日志，可点击下方「立即更新」或前往 GitHub Release 查看。";
  }
  modal.classList.add("open");
}

function dismissUpdateAnnounce() {
  const modal = document.getElementById("update-announce-modal");
  if (modal) modal.classList.remove("open");
  if (LAST_UPDATE_INFO && LAST_UPDATE_INFO.latest_version) {
    try { sessionStorage.setItem("poe2_later_ver", LAST_UPDATE_INFO.latest_version); } catch (e) {}
  }
}

function confirmUpdateNow() {
  const modal = document.getElementById("update-announce-modal");
  if (modal) modal.classList.remove("open");
  openSettings(true);
  switchSettingsPane("stats");
  applyAppUpdate();
}

async function createDesktopShortcut() {
  const btn = document.getElementById("shortcut-create-btn");
  const st = document.getElementById("shortcut-status");
  if (btn) btn.disabled = true;
  if (st) st.textContent = "正在识别系统并生成桌面启动图标…";
  try {
    const res = await fetch("/api/create_shortcut", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }).then(r => r.json());
    if (res.ok) {
      if (st) st.innerHTML = `<span class="badge-ok">${escHtml(res.message || "已创建桌面图标")}</span><div class="mono-num" style="margin-top:4px;font-size:11px;color:var(--muted);word-break:break-all">${escHtml(res.path || "")}</div>`;
    } else {
      if (st) st.innerHTML = `<span style="color:var(--danger)">创建失败：${escHtml(res.error || "未知错误")}</span>`;
    }
  } catch (e) {
    if (st) st.innerHTML = `<span style="color:var(--danger)">创建失败：${escHtml(e.message)}</span>`;
  } finally {
    if (btn) btn.disabled = false;
  }
}

const UPDATE_SESSION_KEY = "p2f.pendingUpdate";
let watchingUpdate = false;

async function updateRequest(url, options = {}, timeout = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, {...options, cache:"no-store", signal:controller.signal});
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function resumeAppUpdate() {
  let pending;
  try { pending = JSON.parse(sessionStorage.getItem(UPDATE_SESSION_KEY)); } catch (_) {}
  if (pending?.job) {
    openSettings(true);
    switchSettingsPane("stats");
    await applyAppUpdate(pending);
  } else {
    await checkAppUpdate(true);
  }
}

async function applyAppUpdate(pending = null) {
  if (watchingUpdate) return;
  const applyBtn = document.getElementById("upd-apply-btn");
  const checkBtn = document.getElementById("upd-check-btn");
  const st = document.getElementById("upd-status");
  watchingUpdate = true;
  applyBtn.disabled = checkBtn.disabled = true;
  st.textContent = pending ? "正在恢复更新进度…" : "正在启动更新任务…";
  try {
    if (!pending) {
      const info = LAST_UPDATE_INFO;
      if (!info?.has_update || !info.verified_asset || !info.boot) {
        throw Error("请重新检查更新，确认官方完整包可用。");
      }
      const start = await updateRequest("/api/update_apply", {
        method: "POST", headers: {"Content-Type":"application/json"},
        body: JSON.stringify({boot:info.boot, version:info.latest_version})
      });
      if (!start.ok || !start.job) throw Error(start.error || "启动更新失败");
      pending = {job:start.job, boot:info.boot, version:info.latest_version};
      try { sessionStorage.setItem(UPDATE_SESSION_KEY, JSON.stringify(pending)); } catch (_) {}
    }
    const deadline = Date.now() + 20 * 60 * 1000;
    let offlineAt = 0;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 800));
      let state;
      try {
        state = await updateRequest("/api/update_status");
      } catch (_) {
        offlineAt ||= Date.now();
        if (Date.now() - offlineAt > 90000) throw Error("原端口未恢复，请检查启动日志并重新打开 P2F。");
        st.textContent = "正在等待原端口恢复…";
        continue;
      }
      offlineAt = 0;
      if (state.job !== pending.job) throw Error("更新任务已变化，请刷新页面核对版本。");
      if (state.error) throw Error(state.error);
      if (state.status) st.textContent = state.status;
      if (state.done) {
        if (!state.boot || state.boot === pending.boot || state.version !== pending.version ||
            state.result?.new_version !== pending.version) {
          throw Error("未能验证新版服务，请重新打开 P2F 核对版本。");
        }
        try { sessionStorage.removeItem(UPDATE_SESSION_KEY); } catch (_) {}
        st.textContent = "已确认新版启动，正在刷新…";
        location.reload();
        return;
      }
      if (!state.running) throw Error("更新任务已中断，请重新检查更新。");
    }
    throw Error("等待超时，尚未确认更新完成。请检查服务状态。");
  } catch (err) {
    try { sessionStorage.removeItem(UPDATE_SESSION_KEY); } catch (_) {}
    st.textContent = "更新未完成 · " + err.message;
  } finally {
    watchingUpdate = false;
    applyBtn.disabled = checkBtn.disabled = false;
  }
}
