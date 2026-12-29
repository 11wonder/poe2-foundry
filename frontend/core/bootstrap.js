function applyConfigPayload(cfg) {
  UNIQUE_INDEX = (cfg.unique_index || [])
    .filter(x => x.name && x.name.length >= 2)
    .sort((a, b) => b.name.length - a.name.length);
  UNIQUE_NAME_TO_SLUG = { ...CROSS_UNIQUE_NAME_TO_SLUG };
  UNIQUE_INDEX.forEach(x => { UNIQUE_NAME_TO_SLUG[x.name] = x.slug; });

  SKILL_INDEX = (cfg.skill_index || [])
    .filter(x => x.name && x.name.length >= 2)
    .sort((a, b) => b.name.length - a.name.length);

  BASE_INDEX = (cfg.base_index || [])
    .filter(x => x.name && x.name.length >= 3)
    .sort((a, b) => b.name.length - a.name.length);

  PASSIVE_INDEX = (cfg.passive_index || [])
    .filter(x => x.id && x.name);

  const st = cfg.stats;
  if (st) {
    const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
    document.getElementById("stat-card").innerHTML = t.statLinesFmt(st);

    const resetSel = (id, arr) => {
      const sel = document.getElementById(id);
      if (!sel) return;
      sel.innerHTML = `<option value="">${escHtml(t.allOpt)}</option>`;
      (arr || []).forEach(v => { const o = document.createElement("option"); o.value = v; o.textContent = v; sel.appendChild(o); });
    };
    resetSel("s-cat", st.categories);
    resetSel("s-src", st.sources);
    resetSel("b-group", st.base_groups);
    resetSel("b-cat", st.base_categories);
    resetSel("u-tab", st.unique_tabs);
    resetSel("u-cls", st.unique_classes);
    refreshCustomTagOptions(st.unique_custom_tags || []);
  }
}

async function init() {
  const urlParams = new URLSearchParams(window.location.search);
  const qLang = (urlParams.get("lang") || "").trim().toLowerCase();
  if (qLang === "en" || qLang === "us") {
    ACTIVE_LANG = "us";
    try { localStorage.setItem(LS_GLOBAL_LANG, "us"); } catch (_) {}
  } else if (["tw", "zh-tw", "zh-hant", "zh-hant-tw", "zh-hk"].includes(qLang.replaceAll("_", "-"))) {
    ACTIVE_LANG = "tw";
    try { localStorage.setItem(LS_GLOBAL_LANG, "tw"); } catch (_) {}
  } else if (qLang === "zh" || qLang === "cn") {
    ACTIVE_LANG = "cn";
    try { localStorage.setItem(LS_GLOBAL_LANG, "cn"); } catch (_) {}
  } else {
    try {
      const savedLang = localStorage.getItem(LS_GLOBAL_LANG);
      if (savedLang === "us" || savedLang === "en") ACTIVE_LANG = "us";
      else if (savedLang === "tw") ACTIVE_LANG = "tw";
      else if (savedLang === "cn" || savedLang === "zh") ACTIVE_LANG = "cn";
    } catch (_) {}
  }
  applyUiI18n(ACTIVE_LANG);
  // 只拉关键词词典（~0.5MB）；失败也不阻塞工作台初始化，退化为「无悬浮解释」。
  const [cfg, hoverData, smap] = await Promise.all([
    getCatalogJson("/api/config"),
    fetch(apiUrl("/api/hover_data?scope=keywords")).then(r => r.json()).catch(() => ({})),
    fetch("/api/slug_map").then(r => r.json()).catch(() => null),
  ]);
  if (smap) { SLUG_MAP = smap; rebuildCrossLangIndices(); }

  HOVER_KEYWORDS = hoverData.keywords || {};
  applyConfigPayload(cfg);

  elUrl.value = localStorage.getItem("poe2_base_url") || cfg.default_base_url;
  elModel.value = localStorage.getItem("poe2_model") || cfg.default_model;
  elFastModel.value = localStorage.getItem("poe2_fast_model") || "";

  // 服务商与「各自独立」的 API Key：URL 命中哪个服务商就用它的槽位，否则落到手动槽位
  loadCustomProviders();
  const savedProviderId = localStorage.getItem(LS_ACTIVE_PROVIDER) || "";
  const savedProv = getProvider(savedProviderId);
  if (savedProv && (!savedProv.url || normalizeUrl(savedProv.url) === normalizeUrl(elUrl.value))) {
    ACTIVE_PROVIDER = savedProv.id;
  } else {
    const urlProvider = providerByUrl(elUrl.value);
    ACTIVE_PROVIDER = urlProvider
      ? urlProvider.id
      : (savedProv ? savedProviderId : MANUAL_PROVIDER_ID);
  }
  // 旧版只存了一个 Key，迁移到当前服务商名下后再删掉旧键，避免继续串用
  let legacyKey = "";
  try { legacyKey = localStorage.getItem("poe2_api_key") || ""; } catch (_) {}
  if (legacyKey && !keyFor(ACTIVE_PROVIDER).trim()) setKeyFor(ACTIVE_PROVIDER, legacyKey);
  try { localStorage.removeItem("poe2_api_key"); } catch (_) {}
  elKey.value = keyFor(ACTIVE_PROVIDER);
  loadVisionSettings();
  renderModelSelect(detectPresetModels(elUrl.value), elModel.value);
  renderProviderChips();
  fetchChatGptOAuthStatus();
  const savedMode = localStorage.getItem("poe2_agent_mode");
  document.getElementById("agent-mode").value = (savedMode === "multi" || savedMode === "single") ? savedMode : "single";
  updateConciseBtn();
  document.getElementById("model-badge").textContent = elModel.value;

  if (cfg.has_env_key) {
    document.getElementById("env-hint").innerHTML = ACTIVE_LANG === "us"
      ? '<span class="badge-ok">✓ Detected API_KEY in backend .env</span> (leave blank here to use it automatically)'
      : zhLabel('<span class="badge-ok">✓ 已检测到后端 .env 中的 API_KEY</span>（此处留空将自动使用）', '<span class="badge-ok">✓ 已檢測到後端 .env 中的 API_KEY</span>（此處留空將自動使用）');
  }
  const st = cfg.stats;
  const sMeta = document.getElementById("s-meta");
  if (sMeta && st && st.total_records) {
    sMeta.textContent = ACTIVE_LANG === "us"
      ? `Enter keywords to filter ${st.total_records.toLocaleString()} modifiers (${st.category_count} categories).`
      : (ACTIVE_LANG === "tw" ? `輸入關鍵詞篩選 ${st.total_records.toLocaleString()} 條詞綴（${st.category_count} 分類）。` : `输入关键词筛选 ${st.total_records.toLocaleString()} 条词缀（${st.category_count} 分类）。`);
  }

  if (cfg.version) {
    const vEl = document.getElementById("upd-cur-ver");
    if (vEl) vEl.textContent = "v" + cfg.version;
  }

  // 默认加载暗金列表 & 恢复多对话会话 & 静默检查更新
  const qTab = (urlParams.get("tab") || "").trim().toLowerCase();
  if (qTab && ["uniques", "mods", "bases", "craft", "skills", "tree", "asc", "anoint", "logic"].includes(qTab)) {
    switchMobilePane("atlas");
    switchLeftTab(qTab);
  } else {
    runUniqueSearch();
  }
  loadConversations();
  if (urlParams.get("preview") && !qTab) switchMobilePane("atlas");
  if (urlParams.get("settings") === "1") {
    openSettings(true);
  }
  resumeAppUpdate();
}
