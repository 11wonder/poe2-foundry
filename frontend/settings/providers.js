function renderModelSelect(models, currentVal) {
  const sel = document.getElementById("cfg-model-select");
  if (!sel) return;
  const list = [...new Set([...(models || []), ...(currentVal ? [currentVal] : [])])].filter(Boolean);
  CURRENT_MODEL_LIST = list;
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  sel.innerHTML = list.map(m => `<option value="${escAttr(m)}">${escHtml(m)}</option>`).join("") +
    `<option value="__custom__">${escHtml(t.customInputOpt)}</option>`;
  sel.value = list.includes(currentVal) ? currentVal : "__custom__";
}

function onModelSelectChange() {
  const sel = document.getElementById("cfg-model-select");
  if (sel.value === "__custom__") {
    elModel.focus();
    elModel.select();
    return;
  }
  elModel.value = sel.value;
  saveCfg();
}

/* ==================== 服务商 / API Key 归属 ==================== */
function normalizeUrl(u) {
  return String(u || "").trim().replace(/\/+$/, "").toLowerCase();
}

function loadCustomProviders() {
  try {
    const raw = localStorage.getItem(LS_CUSTOM_PROVIDERS);
    const arr = raw ? JSON.parse(raw) : [];
    CUSTOM_PROVIDERS = Array.isArray(arr)
      ? arr
          .filter(p => p && typeof p.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(p.id))
          .map(p => ({
            id: p.id,
            label: String(p.label || p.id),
            url: String(p.url || ""),
            model: String(p.model || ""),
            models: Array.isArray(p.models) ? p.models.map(String).filter(Boolean) : [],
          }))
      : [];
  } catch (_) {
    CUSTOM_PROVIDERS = [];
  }
  return CUSTOM_PROVIDERS;
}

function persistCustomProviders() {
  try {
    localStorage.setItem(LS_CUSTOM_PROVIDERS, JSON.stringify(CUSTOM_PROVIDERS));
  } catch (_) {}
}

function providerList() {
  const out = Object.entries(BUILTIN_PRESETS).map(([id, p]) => ({
    id, label: p.label, label_en: p.label_en || "", url: p.url, model: p.model, models: p.models || [], isOAuth: !!p.isOAuth, custom: false,
  }));
  loadCustomProviders().forEach(p => out.push({ ...p, custom: true }));
  return out;
}

function getProvider(id) {
  if (!id) return null;
  return providerList().find(p => p.id === id) || null;
}

function providerByUrl(url) {
  const u = normalizeUrl(url);
  if (!u) return null;
  const cur = getProvider(ACTIVE_PROVIDER);
  if (cur && cur.url && normalizeUrl(cur.url) === u) return cur;
  return providerList().find(p => p.url && normalizeUrl(p.url) === u) || null;
}

function loadProviderKeys() {
  try {
    const v = JSON.parse(localStorage.getItem(LS_PROVIDER_KEYS) || "{}");
    return (v && typeof v === "object" && !Array.isArray(v)) ? v : {};
  } catch (_) {
    return {};
  }
}

function saveProviderKeys(map) {
  try {
    localStorage.setItem(LS_PROVIDER_KEYS, JSON.stringify(map));
  } catch (_) {}
}

function keyFor(id) {
  const map = loadProviderKeys();
  return typeof map[id] === "string" ? map[id] : "";
}

function setKeyFor(id, key) {
  const map = loadProviderKeys();
  const val = String(key || "").trim();
  if (val) map[id] = val;
  else delete map[id];
  saveProviderKeys(map);
}

/* 把输入框里当前的 Key 写回「它所属的服务商」槽位 */
function storeActiveKey() {
  setKeyFor(ACTIVE_PROVIDER, elKey.value);
}

function activeProviderInfo() {
  return getProvider(ACTIVE_PROVIDER) || {
    id: MANUAL_PROVIDER_ID, label: "手动配置", url: "", model: "", models: [], custom: true,
  };
}

function providerLabel(p) {
  return (ACTIVE_LANG === "us" && p && p.label_en) ? p.label_en : (p ? p.label : "");
}

function renderProviderChips() {
  const box = document.getElementById("provider-chips");
  if (!box) return;
  const isEn = ACTIVE_LANG === "us";
  const keys = loadProviderKeys();
  const html = providerList().map(p => {
    const active = p.id === ACTIVE_PROVIDER;
    const hasKey = p.isOAuth ? !!CHATGPT_OAUTH_STATE.logged_in : !!(keys[p.id] || "").trim();
    const cls = "btn provider-chip" + (active ? " chip-active" : "") + (hasKey ? " has-key" : "");
    const plbl = providerLabel(p);
    const tip = p.isOAuth
      ? `${plbl} · ${CHATGPT_OAUTH_STATE.logged_in ? (isEn ? "Signed in" : zhLabel("已登录", "已登入")) : (isEn ? "Not signed in" : zhLabel("未登录", "未登入"))}`
      : `${plbl} · ${p.url || (isEn ? "No Base URL" : zhLabel("未设置 Base URL", "未設定 Base URL"))} · ${hasKey ? (isEn ? "Key saved" : zhLabel("已保存 Key", "已儲存 Key")) : (isEn ? "No key" : zhLabel("未保存 Key", "未儲存 Key"))}`;
    const main = `<button class="${cls}" onclick="applyProvider('${p.id}')" title="${escAttr(tip)}">` +
      `${escHtml(plbl)}<span class="chip-dot"></span></button>`;
    if (!p.custom) return main;
    const pen = `<svg class="ic" viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>`;
    const cross = `<svg class="ic" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
    return `<span class="chip-wrap">${main}` +
      `<button class="btn btn-icon chip-mini" onclick="editProvider('${p.id}')" title="${isEn ? "Edit provider" : zhLabel("编辑该服务商", "編輯該服務商")}">${pen}</button>` +
      `<button class="btn btn-icon chip-mini" onclick="deleteProvider('${p.id}')" title="${isEn ? "Delete provider" : zhLabel("删除该服务商", "刪除該服務商")}">${cross}</button></span>`;
  }).join("");
  const manualHasKey = !!(keys[MANUAL_PROVIDER_ID] || "").trim();
  const manualCls = "btn provider-chip" +
    (ACTIVE_PROVIDER === MANUAL_PROVIDER_ID ? " chip-active" : "") +
    (manualHasKey ? " has-key" : "");
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  const manualChip = `<button class="${manualCls}" onclick="applyProvider('${MANUAL_PROVIDER_ID}')" ` +
    `title="Manual Base URL">${escHtml(t.manualUrlBtn)}<span class="chip-dot"></span></button>`;
  box.innerHTML = html + manualChip +
    `<button class="btn btn-gold-outline" onclick="openProviderEditor()">${escHtml(t.addCustomProvBtn)}</button>`;
  updateProviderLabels();
}

function updateProviderLabels() {
  const p = activeProviderInfo();
  const isOAuth = !!p.isOAuth;
  const keyBlock = document.getElementById("api-key-block");
  const oauthBlock = document.getElementById("chatgpt-oauth-block");
  if (keyBlock) keyBlock.style.display = isOAuth ? "none" : "block";
  if (oauthBlock) oauthBlock.style.display = isOAuth ? "block" : "none";
  if (elUrl) elUrl.readOnly = isOAuth;
  if (isOAuth) {
    renderChatGptOAuthUI();
    return;
  }
  const isEn = ACTIVE_LANG === "us";
  const lb = document.getElementById("cfg-key-label");
  if (lb) {
    lb.textContent = isEn
      ? `API Key (Current provider: ${p.label}, stored locally in browser)`
      : (ACTIVE_LANG === "tw" ? `API Key（當前服務商：${p.label}，僅儲存在本地瀏覽器）` : `API Key（当前服务商：${p.label}，仅保存在本地浏览器）`);
  }
  if (elKey) elKey.placeholder = isEn ? `sk-... (${p.label} only)` : (ACTIVE_LANG === "tw" ? `sk-...（${p.label} 專用）` : `sk-...（${p.label} 专用）`);
  const hint = document.getElementById("key-hint");
  if (hint) {
    if (keyFor(p.id).trim()) {
      hint.innerHTML = isEn
        ? `<span class="badge-ok">✓ Saved dedicated key for "${escHtml(p.label)}"</span> — switching providers automatically switches keys.`
        : (ACTIVE_LANG === "tw" ? `<span class="badge-ok">✓ 已為「${escHtml(p.label)}」單獨儲存 Key</span>，切換服務商時自動換成對應服務商的 Key。` : `<span class="badge-ok">✓ 已为「${escHtml(p.label)}」单独保存 Key</span>，切换服务商时自动换成对应服务商的 Key。`);
    } else {
      hint.innerHTML = isEn
        ? `No dedicated key saved for "${escHtml(p.label)}" yet — switching providers never reuses another provider's key.`
        : (ACTIVE_LANG === "tw" ? `「${escHtml(p.label)}」還沒有單獨的 Key —— 切換過來不會沿用其他服務商的 Key，填好後會只記在這個服務商名下。` : `「${escHtml(p.label)}」还没有单独的 Key —— 切换过来不会沿用其他服务商的 Key，填好后会只记在这个服务商名下。`);
    }
  }
}

/* 切换服务商：先存下当前 Key，再载入目标服务商的 URL / 模型 / Key */
function applyProvider(id) {
  if (id !== MANUAL_PROVIDER_ID && !getProvider(id)) return;
  storeActiveKey();
  ACTIVE_PROVIDER = id;
  try { localStorage.setItem(LS_ACTIVE_PROVIDER, id); } catch (_) {}
  const p = activeProviderInfo();
  if (id !== MANUAL_PROVIDER_ID) {
    const models = (p.models && p.models.length) ? p.models : detectPresetModels(p.url);
    elUrl.value = p.url || "";
    // 自定义服务商没填默认模型时，退到模型列表第一个，避免把空模型名发出去
    if (p.model) elModel.value = p.model;
    else if (models.length) elModel.value = models[0];
    renderModelSelect(models, elModel.value);
    document.getElementById("models-status").textContent = "";
  }
  elKey.value = keyFor(id);
  loadVisionSettings();
  saveCfg();
}

/* 手动改 Base URL：若正好等于某个服务商的地址，就切到那个服务商（连同它的 Key） */
function onBaseUrlInput() {
  const match = providerByUrl(elUrl.value);
  if (match && match.id !== ACTIVE_PROVIDER) {
    storeActiveKey();
    ACTIVE_PROVIDER = match.id;
    try { localStorage.setItem(LS_ACTIVE_PROVIDER, ACTIVE_PROVIDER); } catch (_) {}
    elKey.value = keyFor(ACTIVE_PROVIDER);
  }
  saveCfg();
}

/* ==================== 自定义服务商编辑器 ==================== */
function openProviderEditor(id) {
  PE_EDITING_ID = id || "";
  const p = id ? getProvider(id) : null;
  document.getElementById("pe-title").textContent = p ? `编辑服务商：${p.label}` : "添加自定义服务商";
  document.getElementById("pe-label").value = p ? p.label : "";
  document.getElementById("pe-url").value = p ? p.url : "";
  document.getElementById("pe-model").value = p ? (p.model || "") : "";
  document.getElementById("pe-models").value = p ? (p.models || []).join(", ") : "";
  document.getElementById("pe-key").value = p ? keyFor(p.id) : "";
  document.getElementById("pe-status").textContent = "";
  document.getElementById("pe-test-btn").disabled = false;
  document.getElementById("provider-editor").style.display = "block";
  document.getElementById("pe-label").focus();
}

function closeProviderEditor() {
  PE_EDITING_ID = "";
  document.getElementById("provider-editor").style.display = "none";
}

function genProviderId() {
  return "custom_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
}

function parseModelList(raw) {
  return String(raw || "").split(/[,，\n;；]/).map(s => s.trim()).filter(Boolean);
}

async function testProviderEditor() {
  const st = document.getElementById("pe-status");
  const btn = document.getElementById("pe-test-btn");
  const url = document.getElementById("pe-url").value.trim();
  const key = document.getElementById("pe-key").value.trim();
  const modelsInput = document.getElementById("pe-models");
  if (!url) { st.innerHTML = '<span style="color:var(--danger)">请先填写 Base URL</span>'; return; }
  btn.disabled = true;
  st.textContent = "正在连接接口…";
  try {
    const res = await fetch("/api/models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ base_url: url, api_key: key }),
    }).then(r => r.json());
    if (res.error) {
      st.innerHTML = `<span style="color:var(--danger)">${escHtml(res.error)}</span>`;
    } else if (res.models && res.models.length) {
      if (!parseModelList(modelsInput.value).length) modelsInput.value = res.models.slice(0, 12).join(", ");
      st.innerHTML = `<span class="badge-ok">✓ 连接成功，接口返回 ${res.models.length} 个模型</span>` +
        `（已填入前 12 个，可自行增删）`;
    } else {
      st.textContent = "连接成功，但接口未返回模型列表（可手动填模型名）。";
    }
  } catch (e) {
    st.innerHTML = `<span style="color:var(--danger)">连接失败：${escHtml(e.message)}</span>`;
  } finally {
    btn.disabled = false;
  }
}

function saveProviderEditor() {
  const st = document.getElementById("pe-status");
  const label = document.getElementById("pe-label").value.trim();
  const url = document.getElementById("pe-url").value.trim();
  const model = document.getElementById("pe-model").value.trim();
  const models = parseModelList(document.getElementById("pe-models").value);
  const key = document.getElementById("pe-key").value.trim();
  if (!label) { st.innerHTML = '<span style="color:var(--danger)">请填写服务商名称</span>'; return; }
  if (!url) { st.innerHTML = '<span style="color:var(--danger)">请填写 Base URL</span>'; return; }
  if (!/^https?:\/\//i.test(url)) {
    st.innerHTML = '<span style="color:var(--danger)">Base URL 需要以 http:// 或 https:// 开头</span>';
    return;
  }
  const editingId = PE_EDITING_ID;
  const dup = providerList().find(p => p.label === label && p.id !== editingId);
  if (dup) {
    st.innerHTML = `<span style="color:var(--danger)">已有同名服务商「${escHtml(dup.label)}」，换个名字吧</span>`;
    return;
  }
  loadCustomProviders();
  let id = editingId;
  if (editingId) {
    const idx = CUSTOM_PROVIDERS.findIndex(p => p.id === editingId);
    if (idx < 0) { st.innerHTML = '<span style="color:var(--danger)">这个服务商已经被删除了，请重新添加</span>'; return; }
    CUSTOM_PROVIDERS[idx] = { ...CUSTOM_PROVIDERS[idx], label, url, model, models };
  } else {
    id = genProviderId();
    CUSTOM_PROVIDERS.push({ id, label, url, model, models });
  }
  persistCustomProviders();
  if (key) setKeyFor(id, key);   // 留空 = 保留原有 Key
  closeProviderEditor();
  applyProvider(id);
}

function editProvider(id) {
  if (!getProvider(id)) return;
  openProviderEditor(id);
}

function deleteProvider(id) {
  const p = getProvider(id);
  if (!p) return;
  if (!confirm(`删除服务商「${p.label}」？它保存的 API Key 也会一并删除。`)) return;
  const wasActive = ACTIVE_PROVIDER === id;
  // 先清空输入框，避免切换服务商时把「待删除的 Key」又写回这个槽位
  if (wasActive) elKey.value = "";
  CUSTOM_PROVIDERS = loadCustomProviders().filter(x => x.id !== id);
  persistCustomProviders();
  setKeyFor(id, "");
  if (wasActive) {
    const next = providerList()[0];
    applyProvider(next ? next.id : MANUAL_PROVIDER_ID);
  } else {
    saveCfg();
  }
}

function detectPresetModels(url) {
  const raw = String(url || "").trim();
  if (!raw) return CURRENT_MODEL_LIST.length ? CURRENT_MODEL_LIST : BUILTIN_PRESETS.deepseek.models;
  let host = "";
  try { host = new URL(raw).hostname.toLowerCase(); } catch (_) { host = raw.toLowerCase(); }
  for (const p of providerList()) {
    if (!p.url) continue;
    let ph = "";
    try { ph = new URL(p.url).hostname.toLowerCase(); } catch (_) { continue; }
    if (ph && host.includes(ph)) return p.models && p.models.length ? p.models : CURRENT_MODEL_LIST;
  }
  return CURRENT_MODEL_LIST.length ? CURRENT_MODEL_LIST : BUILTIN_PRESETS.deepseek.models;
}

async function fetchChatGptOAuthStatus() {
  try {
    const st = await fetch("/api/oauth/chatgpt/status").then(r => r.json());
    CHATGPT_OAUTH_STATE = st || { logged_in: false, account: {}, pending: false, error: "" };
  } catch (_) {}
  renderProviderChips();
  return CHATGPT_OAUTH_STATE;
}

function renderChatGptOAuthUI() {
  const acctEl = document.getElementById("oauth-acct-text");
  const loginBtn = document.getElementById("oauth-login-btn");
  const logoutBtn = document.getElementById("oauth-logout-btn");
  const stEl = document.getElementById("oauth-status");
  if (!acctEl || !loginBtn || !logoutBtn) return;

  const isEn = ACTIVE_LANG === "us";
  if (CHATGPT_OAUTH_STATE.logged_in) {
    const acct = CHATGPT_OAUTH_STATE.account || {};
    const label = acct.email || acct.name || acct.sub || (isEn ? "ChatGPT Account" : zhLabel("ChatGPT 账号", "ChatGPT 賬號"));
    acctEl.innerHTML = isEn
      ? `<span class="badge-ok">✓ Connected: ${escHtml(label)}</span>`
      : (ACTIVE_LANG === "tw" ? `<span class="badge-ok">✓ 已連線：${escHtml(label)}</span>` : `<span class="badge-ok">✓ 已连接：${escHtml(label)}</span>`);
    loginBtn.textContent = isEn ? "Re-authorize" : zhLabel("重新授权", "重新授權");
    logoutBtn.style.display = "inline-flex";
  } else {
    acctEl.textContent = isEn ? "Not signed in to ChatGPT" : zhLabel("未登录 ChatGPT 账号", "未登入 ChatGPT 賬號");
    loginBtn.textContent = "Sign in with ChatGPT";
    logoutBtn.style.display = "none";
  }
  if (stEl && CHATGPT_OAUTH_STATE.error && !CHATGPT_OAUTH_STATE.pending) {
    stEl.innerHTML = `<span style="color:var(--danger)">${escHtml(CHATGPT_OAUTH_STATE.error)}</span>`;
  }
}

async function startChatGptOAuth() {
  const btn = document.getElementById("oauth-login-btn");
  const stEl = document.getElementById("oauth-status");
  if (btn) btn.disabled = true;
  if (stEl) stEl.textContent = "正在准备本地授权回调…";
  try {
    const res = await fetch("/api/oauth/chatgpt/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }).then(r => r.json());
    if (res.error) throw new Error(res.error);
    const authUrl = res.auth_url;
    window.open(authUrl, "_blank", "noopener");
    if (stEl) {
      stEl.innerHTML = `请在弹出的浏览器窗口中完成登录授权… 如未自动打开，请点击：<a href="${escAttr(authUrl)}" target="_blank" rel="noopener" style="color:var(--gold)">前往 ChatGPT 授权</a>`;
    }
    if (OAUTH_POLL_TIMER) clearInterval(OAUTH_POLL_TIMER);
    OAUTH_POLL_TIMER = setInterval(async () => {
      const st = await fetchChatGptOAuthStatus();
      if (!st.pending) {
        clearInterval(OAUTH_POLL_TIMER);
        OAUTH_POLL_TIMER = null;
        if (btn) btn.disabled = false;
        if (st.logged_in) {
          if (stEl) stEl.innerHTML = `<span class="badge-ok">✓ 授权成功，已自动保存动态注册凭证</span>`;
        } else if (st.error) {
          if (stEl) stEl.innerHTML = `<span style="color:var(--danger)">授权失败：${escHtml(st.error)}</span>`;
        }
      }
    }, 1000);
  } catch (e) {
    if (btn) btn.disabled = false;
    if (stEl) stEl.innerHTML = `<span style="color:var(--danger)">启动授权失败：${escHtml(e.message)}</span>`;
  }
}

async function logoutChatGptOAuth() {
  const stEl = document.getElementById("oauth-status");
  try {
    await fetch("/api/oauth/chatgpt/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    await fetchChatGptOAuthStatus();
    if (stEl) stEl.textContent = "已退出 ChatGPT 登录。";
  } catch (e) {
    if (stEl) stEl.innerHTML = `<span style="color:var(--danger)">退出失败：${escHtml(e.message)}</span>`;
  }
}

async function fetchRemoteModels() {
  const isEn = ACTIVE_LANG === "us";
  const st = document.getElementById("models-status");
  const btn = document.getElementById("fetch-models-btn");
  btn.disabled = true;
  st.textContent = isEn ? "Fetching available models..." : zhLabel("正在从接口拉取可用模型列表…", "正在從介面拉取可用模型列表…");
  try {
    const isOAuth = ACTIVE_PROVIDER === "chatgpt_oauth";
    const res = await fetch("/api/models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        lang: ACTIVE_LANG,
        base_url: elUrl.value.trim(),
        api_key: isOAuth ? SIWC_SENTINEL : elKey.value.trim(),
        auth_mode: isOAuth ? "chatgpt_oauth" : "api_key",
      }),
    }).then(r => r.json());
    if (res.error) {
      st.innerHTML = `<span style="color:var(--danger)">${escHtml(res.error)}</span>`;
    } else if (res.models && res.models.length) {
      renderModelSelect(res.models, elModel.value.trim() || res.models[0]);
      st.innerHTML = isEn
        ? `<span class="badge-ok">✓ Fetched ${res.models.length} available models</span>`
        : (ACTIVE_LANG === "tw" ? `<span class="badge-ok">✓ 已拉取 ${res.models.length} 個可用模型</span>` : `<span class="badge-ok">✓ 已拉取 ${res.models.length} 个可用模型</span>`);
    } else {
      st.textContent = isEn
        ? "No models returned by endpoint — enter a model name manually."
        : zhLabel("接口未返回模型列表，可手动输入模型名。", "介面未返回模型列表，可手動輸入模型名。");
    }
  } catch (e) {
    st.innerHTML = `<span style="color:var(--danger)">${isEn ? "Fetch failed: " : zhLabel("拉取失败：", "拉取失敗：")}${escHtml(e.message)}</span>`;
  } finally {
    btn.disabled = false;
  }
}

function updateConciseBtn() {
  const b = document.getElementById("concise-btn");
  if (!b) return;
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  b.textContent = CONCISE_MODE ? t.concise : t.detailed;
  b.classList.toggle("btn-gold-outline", CONCISE_MODE);
}
function toggleConcise() {
  CONCISE_MODE = !CONCISE_MODE;
  localStorage.setItem("poe2_concise", String(CONCISE_MODE));
  updateConciseBtn();
}

function saveCfg() {
  localStorage.setItem("poe2_base_url", elUrl.value);
  localStorage.setItem("poe2_model", elModel.value);
  localStorage.setItem("poe2_fast_model", elFastModel.value);
  try { localStorage.setItem(LS_ACTIVE_PROVIDER, ACTIVE_PROVIDER); } catch (_) {}
  storeActiveKey();
  document.getElementById("model-badge").textContent = elModel.value || "";
  const sel = document.getElementById("cfg-model-select");
  if (sel) {
    sel.value = CURRENT_MODEL_LIST.includes(elModel.value) ? elModel.value : "__custom__";
  }
  renderProviderChips();
}
elUrl.addEventListener("input", onBaseUrlInput);
elUrl.addEventListener("input", loadVisionSettings);
[elModel, elFastModel, elKey].forEach(el => el.addEventListener("input", saveCfg));

// 先渲染一次服务商按钮：即使 /api/config 拉取失败，设置面板里也不会空无一物
renderProviderChips();
