function maybeInterceptBuildUrl(text) {
  if (!text || text.length > 16000) return false;
  const trimmed = text.trim();
  const isUrl = BD_DIAG_URL_RE.test(trimmed) && trimmed.replace(/https?:\/\/\S+/gi, "").trim().length <= 40;
  const isPob = trimmed.length >= 120 && /^[A-Za-z0-9_\-+/=\s]+$/.test(trimmed) && trimmed.startsWith("eN");
  if (!isUrl && !isPob) return false;
  elInput.value = "";
  switchLeftTab("bdcards");
  setTimeout(() => {
    const inp = document.getElementById("bd-import-input");
    if (inp) {
      inp.value = trimmed;
      importNewBdCard();
    }
  }, 60);
  return true;
}

async function ensureBdCardsLoaded(forceList) {
  ensureBdLumenAssets();
  if (BD_CARDS.active && !forceList) {
    renderBdCardDetail(BD_CARDS.active);
    return;
  }
  const valid=BD_CARDS.ticket(true);
  try {
    const resp = await fetch(apiUrl("/api/builds"));
    const data = await resp.json();
    if (!valid()) return;
    BD_CARDS.list = data.items || [];
    BD_CARDS.refreshReferences(BD_CARDS.list);
    BD_CARDS.loaded = true;
  } catch (e) {
    if (!valid()) return;
    BD_CARDS.list = [];
  }
  renderBdCardsGallery();
}

function renderBdCardsGallery(noticeMsg, noticeKind) {
  ensureBdLumenAssets();
  const isEn = ACTIVE_LANG === "us";
  BD_CARDS.select(null);
  const vw = document.getElementById("view-bdcards");
  if (!vw) return;
  vw.classList.remove("bd-zoomed");

  const cardsHtml = BD_CARDS.list.length
    ? `<div class="bd-gallery-grid">` + BD_CARDS.list.map(c => {
        const unknownStats = c.stats_stale || c.stats_missing || c.unavailable_fields?.includes('stats');
        const resStr = unknownStats ? '—' : `${c.fire_res}/${c.cold_res}/${c.lightning_res}/${c.chaos_res}%`;
        const iconsHtml = (c.unique_icons || []).slice(0, 4).map(u => `<img src="${escAttr(u.icon)}" title="${escAttr(u.name)}" loading="lazy" />`).join("");
        const ascDisp = (isEn && c.ascendancy_en) ? c.ascendancy_en : (c.ascendancy || (isEn ? "Exile" : "流放者"));
        const avHtml = c.avatar
          ? `<img src="${escAttr(c.avatar)}" alt="${escAttr(ascDisp)}" loading="lazy" />`
          : `<div class="bd-card-av-fallback">${escHtml((ascDisp || c.name || "?").slice(0, 1))}</div>`;
        const subBits = [c.note && c.name ? c.name : "", c.main_skill, c.source_label].filter(Boolean).join(" · ");
        const dispTitle = (c.note || "").trim() || c.name || (isEn ? "Unnamed" : "未命名角色");
        const isAttached = pendingChatBuilds.some(b => b.id === c.id);
        const unavailable = bdUnavailableFields(c, c.snapshot);
        const unavailableText = bdUnavailableText(unavailable, isEn);
        const warningInfo = bdImportWarningInfo(c, c.snapshot);
        return `
          <div class="bd-card-item" onclick="openSavedBdCard('${escAttr(c.id)}')">
            <div class="bd-card-av">${avHtml}</div>
            <div class="bd-card-body">
              <div class="bd-card-top">
                <div style="min-width:0;flex:1">
                  <div class="bd-card-title-wrap">
                    <span class="bd-card-name" title="${escAttr(dispTitle)}">${escHtml(dispTitle)}</span>
                    <span class="bd-card-pill">${escHtml(ascDisp)} Lv.${escHtml(c.level === null || c.level === undefined || c.level === "" ? "?" : String(c.level))}</span>
                  </div>
                  <div class="bd-card-sub">${escHtml(subBits || "-")}</div>
                </div>
                <div class="bd-card-acts">
                  <button class="bd-note-btn${c.note ? " has-note" : ""}" type="button" title="${c.note ? (isEn ? "Edit note: " : zhLabel("修改备注：", "修改備註：")) + escAttr(c.note) : (isEn ? "Add custom note" : zhLabel("添加自定义备注", "新增自定義備註"))}" onclick="event.stopPropagation();openBdNoteInline(this,'${escAttr(c.id)}','gallery')">${c.note ? (isEn ? "✎ Note" : zhLabel("✎ 备注", "✎ 備註")) : (isEn ? "+ Note" : zhLabel("+ 备注", "+ 備註"))}</button>
                  <button class="bd-card-add-chat${isAttached ? " is-attached" : ""}" data-bd-chat-id="${escAttr(c.id)}" type="button" title="${isEn ? "Attach full build data to chat" : zhLabel("导入该 BD 全量数据到对话框", "匯入該 BD 全量資料到對話方塊")}" onclick="event.stopPropagation();bdImportToChat('${escAttr(c.id)}')">${isAttached ? (isEn ? "✓ Added" : zhLabel("✓ 已导入", "✓ 已匯入")) : (isEn ? "+ Chat" : zhLabel("+ 对话", "+ 對話"))}</button>
                  <button class="bd-card-del" type="button" title="${isEn ? "Delete card" : zhLabel("删除此卡片", "刪除此卡片")}" onclick="event.stopPropagation();confirmDeleteBdCard('${escAttr(c.id)}')">×</button>
                </div>
              </div>
              <div class="bd-card-metrics">
                <div class="bd-card-metric"><span>${isEn ? "Life/ES" : "血/盾"}</span><b>${unknownStats ? '—' : escHtml(`${c.life || 0}/${c.energy_shield || 0}`)}</b></div>
                <div class="bd-card-metric"><span>${isEn ? "Res" : "抗性"}</span><b>${escHtml(resStr)}</b></div>
              </div>
              ${unavailable.size ? `<div class="bd-card-unavailable">${isEn ? "Not included: " : "未提供："}${escHtml(unavailableText)}</div>` : ""}
              ${warningInfo.count ? `<div class="bd-card-warning">${warningInfo.count} ${isEn ? "mapping warnings · open card for original IDs" : zhLabel("条映射提示 · 打开卡片查看原始 ID", "條對映提示 · 開啟卡片檢視原始 ID")}</div>` : ""}
              <div class="bd-card-foot">
                <div class="bd-card-icons">${iconsHtml}</div>
                <span class="mono-num">${isEn ? "Passives" : zhLabel("天赋", "天賦")} ${escHtml(bdStatText(c.passives_count, unavailable, "passives_summary", isEn))} + ${escHtml(bdStatText(c.ascendancy_count, unavailable, "passives_summary", isEn))}</span>
              </div>
            </div>
          </div>`;
      }).join("") + `</div>`
    : `<div class="bd-empty">${isEn
        ? `No local BD cards yet.<br/>Paste a <b>WeGame share URL</b>, <b>pobb.in link</b>, or <b>PoB2 export code</b>, or import a <b>.build/.xml/.txt</b> file above.`
        : zhLabel(`暂无本地 BD 卡片。<br/>在上方粘贴 <b>WeGame 分享链接</b>、<b>pobb.in 链接</b> 或 <b>PoB2 导出码</b>，也可导入 <b>.build/.xml/.txt</b> 文件。`, `暫無本地 BD 卡片。<br/>在上方貼上 <b>WeGame 分享連結</b>、<b>pobb.in 連結</b> 或 <b>PoB2 匯出碼</b>，也可匯入 <b>.build/.xml/.txt</b> 檔案。`)}</div>`;

  vw.innerHTML = `
    <div class="bd-shell">
      <div class="bd-import-bar">
        <div class="bd-import-row">
          <textarea id="bd-import-input" placeholder="${isEn ? "Paste a WeGame share URL, pobb.in link, PoB2 export code, or import a .build/.xml/.txt file…" : zhLabel("粘贴 WeGame 分享链接、pobb.in 链接、PoB2 导出码，或导入 .build/.xml/.txt 文件…", "貼上 WeGame 分享連結、pobb.in 連結、PoB2 匯出碼，或匯入 .build/.xml/.txt 檔案…")}"></textarea>
          <button class="btn btn-primary" id="bd-import-btn" type="button" onclick="importNewBdCard()" style="min-width:110px">${isEn ? "Import BD Card" : zhLabel("导入生成卡片", "匯入生成卡片")}</button>
          <button class="btn" id="bd-file-btn" type="button" onclick="document.getElementById('bd-file-input').click()">${isEn ? "Import file" : zhLabel("导入文件", "匯入檔案")}</button>
          <input id="bd-file-input" type="file" accept=".build,.xml,.txt,application/xml,text/plain" hidden onchange="importBdFile(this)" />
        </div>
        <div id="bd-import-msg" class="bd-import-msg ${escAttr(noticeKind || "")}" style="display:${noticeMsg ? "block" : "none"}">${noticeMsg ? escHtml(noticeMsg).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, "<code>$1</code>") : ""}</div>
      </div>
      ${cardsHtml}
    </div>
  `;
}

async function importBdFile(input) {
  const file = input?.files?.[0];
  if (!file) return;
  const isEn = ACTIVE_LANG === "us";
  const msgEl = document.getElementById("bd-import-msg");
  const showError = message => {
    if (!msgEl) return;
    msgEl.className = "bd-import-msg err";
    msgEl.textContent = message;
    msgEl.style.display = "block";
  };
  try {
    if (!/\.(build|xml|txt)$/i.test(file.name)) {
      throw new Error(isEn ? "Choose a .build, .xml, or .txt file." : zhLabel("请选择 .build、.xml 或 .txt 文件。", "請選擇 .build、.xml 或 .txt 檔案。"));
    }
    if (!file.size) throw new Error(isEn ? "The selected file is empty." : zhLabel("所选文件为空。", "所選檔案為空。"));
    if (file.size > BD_IMPORT_FILE_MAX_BYTES) {
      throw new Error(isEn ? "The file exceeds the 10 MiB import limit." : zhLabel("文件超过 10 MiB 导入大小限制。", "檔案超過 10 MiB 匯入大小限制。"));
    }
    if (BD_CARDS.busy) throw new Error(isEn ? "Another import is already in progress." : zhLabel("已有导入任务正在进行，请稍候。", "已有匯入任務正在進行，請稍候。"));
    const text = (await file.text()).replace(/^\uFEFF/, "").trim();
    if (!text) throw new Error(isEn ? "The selected file has no build text." : zhLabel("所选文件没有可导入的构筑文本。", "所選檔案沒有可匯入的構築文字。"));
    await importNewBdCard(text);
  } catch (err) {
    showError((isEn ? "Import failed: " : zhLabel("导入失败：", "匯入失敗：")) + (err?.message || String(err)));
  } finally {
    input.value = "";
  }
}

async function importNewBdCard(fileText) {
  if (BD_CARDS.busy) return;
  const isEn = ACTIVE_LANG === "us";
  const inp = document.getElementById("bd-import-input");
  const btn = document.getElementById("bd-import-btn");
  const msgEl = document.getElementById("bd-import-msg");
  const raw = (typeof fileText === "string" ? fileText : (inp?.value || "")).trim();
  if (!raw) {
    if (msgEl) { msgEl.className = "bd-import-msg err"; msgEl.textContent = isEn ? "Paste a build link or PoB2 export code, or choose a .build/.xml/.txt file first." : zhLabel("请先粘贴链接或 PoB2 导出码，或选择 .build/.xml/.txt 文件。", "請先貼上連結或 PoB2 匯出碼，或選擇 .build/.xml/.txt 檔案。"); msgEl.style.display = "block"; }
    return;
  }
  const valid=BD_CARDS.ticket(true);
  BD_CARDS.busy = true;
  if (btn) { btn.disabled = true; btn.textContent = isEn ? "Importing…" : "解析中…"; }
  if (msgEl) msgEl.style.display = "none";
  try {
    const resp = await fetch("/api/build/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input: raw, lang: apiLanguage(), save: true }),
    });
    const rawText = await resp.text();
    if (!valid()) return;
    let data;
    try { data = JSON.parse(rawText); } catch (_) {
      throw new Error(resp.status === 404 ? (isEn ? "Backend not restarted. Please restart web_ui.py." : zhLabel("后端服务未重启，请重启 web_ui.py 后重试。", "後端服務未重啟，請重啟 web_ui.py 後重試。")) : `HTTP ${resp.status}`);
    }
    if (!resp.ok) throw new Error(data.error || resp.statusText);
    if (data.status === "needs_pob_code") {
      if (msgEl) {
        msgEl.className = "bd-import-msg warn";
        msgEl.innerHTML = escHtml(data.message || "").replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, "<code>$1</code>");
        msgEl.style.display = "block";
      }
      return;
    }
    BD_CARDS.select(data);
    BD_CARDS.weaponSet = (data.snapshot && data.snapshot.active_weapon_set) || 1;
    renderBdCardDetail(data);
  } catch (err) {
    if (msgEl) {
      msgEl.className = "bd-import-msg err";
      msgEl.textContent = (isEn ? "Import failed: " : zhLabel("解析失败：", "解析失敗：")) + err.message;
      msgEl.style.display = "block";
    }
  } finally {
    BD_CARDS.busy = false;
    if (btn) { btn.disabled = false; btn.textContent = isEn ? "Import BD Card" : zhLabel("导入生成卡片", "匯入生成卡片"); }
  }
}

async function openSavedBdCard(id) {
  BD_CARDS.targetId=id;
  const valid=BD_CARDS.ticket(true);
  try {
    const resp = await fetch(apiUrl("/api/builds/" + encodeURIComponent(id)));
    if (!resp.ok) throw new Error(ACTIVE_LANG === "us" ? "Failed to load" : zhLabel("读取失败", "讀取失敗"));
    const rec = await resp.json();
    if (!valid()) return;
    BD_CARDS.select(rec);
    BD_CARDS.weaponSet = (rec.snapshot && rec.snapshot.active_weapon_set) || 1;
    renderBdCardDetail(rec);
  } catch (e) {
    if (!valid()) return;
    renderBdCardsGallery((ACTIVE_LANG === "us" ? "Failed to open card: " : zhLabel("无法打开该卡片：", "無法開啟該卡片：")) + e.message, "err");
  }
}

function confirmDeleteBdCard(id) {
  if (!id) return;
  const old = document.getElementById("bd-del-mask");
  if (old) old.remove();
  const isEn = ACTIVE_LANG === "us";
  const card = (BD_CARDS.list || []).find(x => x.id === id) || (BD_CARDS.active && BD_CARDS.active.id === id ? BD_CARDS.active : null);
  const label = (card && (card.note || card.name || (card.snapshot && card.snapshot.character && card.snapshot.character.name))) || (isEn ? "this BD card" : zhLabel("该 BD 卡片", "該 BD 卡片"));

  const mask = document.createElement("div");
  mask.id = "bd-del-mask";
  mask.className = "bd-del-mask";
  mask.innerHTML = `
    <div class="bd-del-dialog" role="dialog" aria-modal="true">
      <div class="bd-del-hd">
        <span class="bd-del-title">${isEn ? "Delete BD Card Permanently" : zhLabel("永久删除 BD 卡片", "永久刪除 BD 卡片")}</span>
        <button type="button" class="bd-del-x" aria-label="Close">×</button>
      </div>
      <div class="bd-del-body">
        <div class="bd-del-target">${isEn
          ? `Are you sure you want to delete <b>${escHtml(label)}</b>?`
          : (ACTIVE_LANG === "tw" ? `確定要刪除 <b>「${escHtml(label)}」</b> 嗎？` : `确定要删除 <b>「${escHtml(label)}」</b> 吗？`)}</div>
        <div class="bd-del-warn">${isEn
          ? "Once deleted, this card cannot be recovered. Are you sure you want to permanently delete it?"
          : zhLabel("删除后将无法找回，且不会进入回收站。是否确认永久删除该卡片？", "刪除後將無法找回，且不會進入回收站。是否確認永久刪除該卡片？")}</div>
      </div>
      <div class="bd-del-ft">
        <button type="button" class="bd-del-cancel">${isEn ? "Cancel" : "取消"}</button>
        <button type="button" class="bd-del-ok">${isEn ? "Delete Permanently" : zhLabel("确认永久删除", "確認永久刪除")}</button>
      </div>
    </div>`;

  const close = () => {
    document.removeEventListener("keydown", onKey, true);
    mask.remove();
  };
  const onKey = (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
  };
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
  mask.querySelector(".bd-del-x").addEventListener("click", close);
  mask.querySelector(".bd-del-cancel").addEventListener("click", close);
  mask.querySelector(".bd-del-ok").addEventListener("click", async () => {
    close();
    await deleteSavedBdCard(id);
  });
  document.addEventListener("keydown", onKey, true);
  document.body.appendChild(mask);
  mask.querySelector(".bd-del-cancel").focus();
}

async function deleteSavedBdCard(id) {
  const valid=BD_CARDS.ticket();
  const response=await fetch("/api/builds/delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  }).catch(() => {});
  if (!response?.ok) return;
  removePendingChatBuild(id);
  if (valid()) await ensureBdCardsLoaded(true);
}

function toggleBdFullscreen() {
  const vw = document.getElementById("view-bdcards");
  if (!vw) return;
  vw.classList.toggle("bd-zoomed");
  const btn = document.getElementById("bd-fs-btn");
  const isEn = ACTIVE_LANG === "us";
  if (btn) btn.textContent = vw.classList.contains("bd-zoomed") ? (isEn ? "Exit Fullscreen" : zhLabel("退出全屏", "退出全螢幕")) : (isEn ? "Fullscreen" : zhLabel("全屏", "全螢幕"));
  setTimeout(() => drawBdStarMap(), 60);
}

function bdSetWeaponSet(num) {
  BD_CARDS.weaponSet = [2, 3].includes(num) ? num : 1;
  if (BD_CARDS.active) renderBdCardDetail(BD_CARDS.active);
}

function bdJumpUnique(slug) {
  if (!slug) return;
  hideBdTooltip();
  const vw = document.getElementById("view-bdcards");
  if (vw) vw.classList.remove("bd-zoomed");
  switchLeftTab("uniques");
  openUniqueDetail(slug);
}

function bdJumpSkill(slug) {
  if (!slug) return;
  hideBdTooltip();
  const vw = document.getElementById("view-bdcards");
  if (vw) vw.classList.remove("bd-zoomed");
  switchLeftTab("skills");
  openSkillDetail(slug);
}

function openBdNoteInline(btn, cardId, scope) {
  if (!btn || !cardId) return;
  const item = (BD_CARDS.active && BD_CARDS.active.id === cardId)
    ? BD_CARDS.active
    : (BD_CARDS.list || []).find(x => x.id === cardId);
  const curNote = (item && item.note) || "";
  const host = btn.parentElement;
  if (!host) return;
  const wrap = document.createElement("span");
  wrap.className = "bd-note-editor";
  wrap.onclick = (e) => e.stopPropagation();
  const inp = document.createElement("input");
  inp.type = "text";
  inp.className = "bd-note-input";
  inp.maxLength = 80;
  inp.value = curNote;
  const isEn = ACTIVE_LANG === "us";
  inp.placeholder = isEn ? "Enter note (e.g. #1 Dual Mace)" : zhLabel("输入备注（如：榜一双锤）", "輸入備註（如：榜一雙錘）");
  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "bd-note-save";
  saveBtn.textContent = isEn ? "Save" : zhLabel("保存", "儲存");
  let committed = false;
  const commit = async (val) => {
    if (committed) return;
    committed = true;
    await saveBdCardNote(cardId, val, scope);
  };
  const cancel = () => {
    if (committed) return;
    committed = true;
    if (scope === "detail" && BD_CARDS.active) renderBdCardDetail(BD_CARDS.active);
    else renderBdCardsGallery();
  };
  saveBtn.onmousedown = (e) => { e.preventDefault(); e.stopPropagation(); commit(inp.value); };
  inp.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === "Enter") { e.preventDefault(); commit(inp.value); }
    else if (e.key === "Escape") { e.preventDefault(); cancel(); }
  };
  inp.onblur = () => { commit(inp.value); };
  wrap.append(inp, saveBtn);
  btn.replaceWith(wrap);
  inp.focus();
  inp.select();
}

async function saveBdCardNote(cardId, rawNote, scope) {
  const note = String(rawNote || "").trim().slice(0, 80);
  const valid=BD_CARDS.ticket();
  try {
    const resp = await fetch("/api/builds/note", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: cardId, note }),
    });
    if (resp.ok) {
      const data = await resp.json();
      const savedNote = (data.item && data.item.note) ?? note;
      if (BD_CARDS.active && BD_CARDS.active.id === cardId) BD_CARDS.active.note = savedNote;
      const inList = (BD_CARDS.list || []).find(x => x.id === cardId);
      if (inList) inList.note = savedNote;
      let changedChat = false;
      for (const b of pendingChatBuilds) {
        if (b.id === cardId) { b.note = savedNote; changedChat = true; }
      }
      if (changedChat) renderPendingChatBuilds();
    }
  } catch (_) {}
  if (!valid()) return;
  if (scope === "detail" && BD_CARDS.active && BD_CARDS.active.id === cardId) {
    renderBdCardDetail(BD_CARDS.active);
  } else {
    renderBdCardsGallery();
  }
}

function bdImportToChat(cardId) {
  hideBdTooltip();
  if (cardId && BD_CARDS.active && BD_CARDS.active.id === cardId) {
    attachBuildToChat(BD_CARDS.active);
    return;
  }
  if (cardId) {
    const found = (BD_CARDS.list || []).find(x => x.id === cardId);
    if (found) { attachBuildToChat(found); return; }
  }
  if (BD_CARDS.active && BD_CARDS.active.id) {
    attachBuildToChat(BD_CARDS.active);
  }
}

async function bdImportToTreePlanner() {
  const tb = BD_CARDS.active?.snapshot?.tree_build;
  if (!tb || !tb.class_start) return;
  hideBdTooltip();
  const vw = document.getElementById("view-bdcards");
  if (vw) vw.classList.remove("bd-zoomed");
  switchLeftTab("tree");
  // Wait until TREE.loaded is true (switchLeftTab may have just kicked off ensureTreeLoaded)
  if (!TREE.loaded) {
    if (!TREE.loading) await ensureTreeLoaded();
    let tries = 0;
    while (!TREE.loaded && tries < 100) {
      await new Promise(r => setTimeout(r, 80));
      tries++;
    }
  }
  if (!TREE.loaded) return;
  if (applyTreeBuild(tb)) {
    saveTreeBuild();
    resetTreeView();
    requestTreeRender();
  }
}
