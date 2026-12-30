let chatAutoScrollPinned = true;

function isChatNearBottom(threshold = 56) {
  if (!elScroll) return true;
  return (elScroll.scrollHeight - elScroll.scrollTop - elScroll.clientHeight) <= threshold;
}

function syncChatJumpBtn() {
  const btn = document.getElementById("chat-jump-bottom");
  if (!btn || !elScroll) return;
  const scrollable = elScroll.scrollHeight > elScroll.clientHeight + 80;
  const show = scrollable && !chatAutoScrollPinned;
  btn.hidden = !show;
  if (show) {
    const isEn = typeof ACTIVE_LANG !== "undefined" && ACTIVE_LANG === "us";
    btn.textContent = isEn ? "↓ Jump to latest" : (typeof zhLabel === "function" ? zhLabel("↓ 回到底部", "↓ 回到底部") : "↓ 回到底部");
  }
}

function scrollChatToBottom(force = false, smooth = false) {
  if (!elScroll) return;
  if (force) {
    chatAutoScrollPinned = true;
  } else if (!chatAutoScrollPinned) {
    syncChatJumpBtn();
    return;
  }
  if (smooth && typeof elScroll.scrollTo === "function") {
    elScroll.scrollTo({ top: elScroll.scrollHeight, behavior: "smooth" });
  } else {
    elScroll.scrollTop = elScroll.scrollHeight;
  }
  syncChatJumpBtn();
}

if (elScroll) {
  elScroll.addEventListener("wheel", (ev) => {
    if (ev.deltaY < 0 && elScroll.scrollHeight > elScroll.clientHeight + 20) {
      chatAutoScrollPinned = false;
      syncChatJumpBtn();
    }
  }, { passive: true });
  elScroll.addEventListener("touchmove", () => {
    if (!isChatNearBottom(56)) {
      chatAutoScrollPinned = false;
      syncChatJumpBtn();
    }
  }, { passive: true });
  elScroll.addEventListener("scroll", () => {
    chatAutoScrollPinned = isChatNearBottom(56);
    syncChatJumpBtn();
  }, { passive: true });
}

function appendMessage(role, content, toolTrace, toolSkills, routeInfo, expertTrace, passivePath, autoJump = true, elapsedSec = null, images = [], visionSummary = "", builds = [], trees = [], plannerTreeUpdate = null, plannerTreePrev = null) {
  const welcome = document.getElementById("welcome");
  if (welcome) welcome.remove();

  const wrap = document.createElement("div");
  wrap.className = "msg " + role;

  let mentioned = [];
  let mentionedSkills = [];
  let mentionedBases = [];
  let mentionedPassives = [];
  let rendered = "";
  if (role === "assistant") {
    content = content || "";
    const visible = content.replace(/\*\*|`/g, "");
    mentioned = findMentionedUniques(visible, content);
    mentionedSkills = findMentionedSkills(visible, toolSkills);
    mentionedBases = findMentionedBases(visible, [...mentioned.map(x => x.name), ...mentionedSkills.map(x => x.name)]);
    mentionedPassives = findMentionedPassives(visible, [...mentioned.map(x => x.name), ...mentionedSkills.map(x => x.name), ...mentionedBases.map(x => x.name)]);
    const matched = new Set();
    rendered = renderMarkdown(content, mentioned, mentionedSkills, mentionedBases, mentionedPassives, matched);
    const imageNames = new Set([...content.matchAll(/!\[([^\]]*)\]\(\/unique-images\/[^)]+\)/g)].map(m => m[1]));
    mentioned = mentioned.filter(x => matched.has(x.name) || imageNames.has(x.name));
    mentionedSkills = mentionedSkills.filter(x => matched.has(x.name));
    mentionedBases = mentionedBases.filter(x => matched.has(x.name));
    mentionedPassives = mentionedPassives.filter(x => matched.has(x.matchText));
  }

  const isEn = ACTIVE_LANG === "us";
  const timeTag = elapsedSec != null ? (isEn ? ` · ${elapsedSec}s` : (ACTIVE_LANG === "tw" ? ` · 耗時 ${elapsedSec}s` : ` · 耗时 ${elapsedSec}s`)) : "";

  // 多专家协作轨迹（如有）
  if (expertTrace && expertTrace.length) {
    const details = document.createElement("details");
    details.className = "tools-box";
    const rMode = (routeInfo && routeInfo.mode === "multi_expert")
      ? (isEn
          ? `Multi-Specialist: ${(routeInfo.experts || []).join(" + ")} -> Synthesis`
          : (ACTIVE_LANG === "tw" ? `多專家併發協作：${(routeInfo.experts || []).join(" + ")} → 主控彙總` : `多专家并发协作：${(routeInfo.experts || []).join(" + ")} → 主控汇总`))
      : (isEn
          ? `Smart Route -> ${(routeInfo && routeInfo.experts ? routeInfo.experts[0] : expertTrace[0].label)}`
          : (ACTIVE_LANG === "tw" ? `智慧路由 → ${(routeInfo && routeInfo.experts ? routeInfo.experts[0] : expertTrace[0].label)}` : `智能路由 → ${(routeInfo && routeInfo.experts ? routeInfo.experts[0] : expertTrace[0].label)}`));
    const totalCalls = (toolTrace || []).length;
    details.innerHTML =
      `<summary>${escHtml(rMode)}${isEn ? ` (${totalCalls} queries${timeTag}, click to expand)` : (ACTIVE_LANG === "tw" ? `（${totalCalls} 次查庫${timeTag}，點選展開）` : `（${totalCalls} 次查库${timeTag}，点击展开）`)}</summary>` +
      (routeInfo && routeInfo.reason ? `<div style="margin-top:4px;color:var(--muted)">${isEn ? "Route reason: " : zhLabel("路由依据：", "路由依據：")}${escHtml(routeInfo.reason)}</div>` : "") +
      expertTrace.map(ex => `
        <details class="expert-card">
          <summary>${escHtml(ex.label)}${isEn ? ` (${ex.tool_count} queries)` : (ACTIVE_LANG === "tw" ? `（${ex.tool_count} 次查庫）` : `（${ex.tool_count} 次查库）`)}</summary>
          ${ex.task ? `<div style="font-size:11px;color:var(--muted);margin-top:4px">${isEn ? "Subtask: " : zhLabel("子任务：", "子任務：")}${escHtml(ex.task)}</div>` : ""}
          ${(ex.tools || []).map(t => `<div class="tool-item">▸ ${escHtml(t.name)}(${escHtml(JSON.stringify(t.args))}) → ${escHtml(JSON.stringify(t.summary))}</div>`).join("")}
          ${expertTrace.length > 1 && ex.summary ? `<div class="expert-report">${escHtml(ex.summary)}</div>` : ""}
        </details>
      `).join("");
    wrap.appendChild(details);
  } else if (toolTrace && toolTrace.length) {
    const details = document.createElement("details");
    details.className = "tools-box";
    details.innerHTML = `<summary>${isEn ? `Called ${toolTrace.length} local DB tools${timeTag} (click to expand)` : (ACTIVE_LANG === "tw" ? `已呼叫 ${toolTrace.length} 次本地資料庫工具${timeTag}（點選展開）` : `已调用 ${toolTrace.length} 次本地数据库工具${timeTag}（点击展开）`)}</summary>` +
      toolTrace.map(t => `<div class="tool-item">▸ ${escHtml(t.name)}(${escHtml(JSON.stringify(t.args))})\n  ${isEn ? "Summary: " : "摘要："}${escHtml(JSON.stringify(t.summary))}</div>`).join("");
    wrap.appendChild(details);
  }

  const routedSkillOnly = expertTrace && expertTrace.length === 1 && expertTrace[0].expert === "skill";
  const usedSkillTool = routedSkillOnly || (toolTrace || []).some(t => /rank_skills_by_level|search_skills|get_skill_detail/.test(t.name));
  const jumpToSkillFirst = mentionedSkills.length > 0 && (mentioned.length === 0 || routedSkillOnly || (usedSkillTool && !(expertTrace && expertTrace.length === 1 && expertTrace[0].expert === "gear")));

  if (mentioned.length) {
    const bar = document.createElement("div");
    bar.className = "linked-bar";
    bar.innerHTML = `<span class="linked-bar-label">${isEn ? "Linked Uniques: " : zhLabel("联动暗金：", "聯動暗金：")}</span>` +
      mentioned.map((u, idx) =>
        `<button class="linked-chip ${(!jumpToSkillFirst && idx === 0) ? "active" : ""}" onclick="selectLinkedChip(this, 'unique', '${escAttr(u.slug)}')">${escHtml(u.label || u.name)}</button>`
      ).join("");
    wrap.appendChild(bar);
  }

  if (mentionedSkills.length) {
    const sbar = document.createElement("div");
    sbar.className = "linked-bar linked-bar-skill";
    sbar.innerHTML = `<span class="linked-bar-label">${isEn ? "Linked Skills: " : zhLabel("联动技能：", "聯動技能：")}</span>` +
      mentionedSkills.slice(0, 15).map((s, idx) =>
        `<button class="linked-chip linked-chip-skill ${(jumpToSkillFirst && idx === 0) ? "active" : ""}" onclick="selectLinkedChip(this, 'skill', '${escAttr(s.slug)}')">${escHtml(s.name)}</button>`
      ).join("");
    wrap.appendChild(sbar);
  }

  if (mentionedBases.length) {
    const bbar = document.createElement("div");
    bbar.className = "linked-bar linked-bar-base";
    bbar.innerHTML = `<span class="linked-bar-label">${isEn ? "Linked Bases: " : zhLabel("联动底材：", "聯動底材：")}</span>` +
      mentionedBases.slice(0, 15).map((b, idx) =>
        `<button class="linked-chip linked-chip-base ${(!mentioned.length && !mentionedSkills.length && idx === 0) ? "active" : ""}" onclick="selectLinkedChip(this, 'base', '${escAttr(b.name)}', '${escAttr(b.category)}')">${escHtml(b.name)}</button>`
      ).join("");
    wrap.appendChild(bbar);
  }

  if (mentionedPassives.length) {
    const pbar = document.createElement("div");
    pbar.className = "linked-bar linked-bar-passive";
    pbar.innerHTML = `<span class="linked-bar-label">${isEn ? "Linked Passives: " : zhLabel("联动天赋：", "聯動天賦：")}</span>` +
      mentionedPassives.slice(0, 15).map((p, idx) =>
        `<button class="linked-chip linked-chip-passive ${(!mentioned.length && !mentionedSkills.length && !mentionedBases.length && idx === 0) ? "active" : ""}" onclick="selectLinkedChip(this, 'passive', '${escAttr(p.id)}')" title="${escAttr(p.name)}">${escHtml(p.matchText)}</button>`
      ).join("");
    wrap.appendChild(pbar);
  }

  if (role === "user" && ((Array.isArray(builds) && builds.length) || (Array.isArray(trees) && trees.length))) {
    const bstrip = document.createElement("div");
    bstrip.className = "msg-bd-strip";
    for (const b of (builds || [])) {
      if (!b || !b.id) continue;
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = "msg-bd-pill";
      const dispName = (b.note || "").trim() || b.name || (isEn ? "Unnamed" : "未命名角色");
      const ascDisp = (isEn && b.ascendancy_en) ? b.ascendancy_en : (b.ascendancy || (isEn ? "Exile" : "流放者"));
      pill.title = isEn ? "Click to inspect BD card (full build data sent to model)" : zhLabel("点击查看该 BD 卡片（后台已推送全量数据给模型）", "點選檢視該 BD 卡片（後臺已推送全量資料給模型）");
      pill.innerHTML =
        (b.avatar ? `<img src="${escAttr(b.avatar)}" alt="" />` : "") +
        `<span>${escHtml(dispName)}</span>` +
        `<small>${escHtml(ascDisp)}${b.level ? " Lv." + escHtml(String(b.level)) : ""}</small>`;
      pill.addEventListener("click", () => openBdCardFromChat(b.id));
      bstrip.appendChild(pill);
    }
    for (const tr of (trees || [])) {
      if (!tr || !tr.data) continue;
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = "msg-bd-pill is-tree";
      pill.title = isEn ? "Click to open in Passive Tree Planner (full tree data sent to model)" : zhLabel("点击切换到右侧天赋树（后台已推送完整天赋数据给模型）", "點選切換到右側天賦樹（後臺已推送完整天賦資料給模型）");
      pill.innerHTML = `<span>✦ ${escHtml(tr.label || (isEn ? "Passive Tree" : zhLabel("天赋方案", "天賦方案")))}</span><small>${escHtml(tr.sub || "")}</small>`;
      pill.addEventListener("click", () => openTreeSnapshotFromChat(tr.data));
      bstrip.appendChild(pill);
    }
    if (bstrip.childElementCount) wrap.appendChild(bstrip);
  }

  const bubble = document.createElement("div");
  bubble.className = "bubble" + (role === "assistant" ? " md" : "");
  bubble.innerHTML = role === "assistant" ? rendered : escHtml(content).replace(/\n/g, "<br/>");
  wrap.appendChild(bubble);
  if (role === "user" && images.length) {
    const gallery = document.createElement("div");
    gallery.className = "msg-images";
    for (const image of images) {
      if (!image || !/^data:image\/(png|jpeg|webp);base64,/i.test((image.previewUrl || image.dataUrl) || "")) continue;
      const img = document.createElement("img");
      img.className = "msg-image";
      img.src = (image.previewUrl || image.dataUrl);
      img.alt = image.name || "用户上传图片";
      img.title = `${image.name || "图片"}（点击放大）`;
      img.addEventListener("click", () => { const modal=document.createElement("dialog"); const zoom=img.cloneNode(); zoom.style.cssText="max-width:85vw;max-height:80vh;cursor:zoom-out"; modal.append(zoom); modal.onclick=()=>modal.close(); modal.onclose=()=>modal.remove(); document.body.append(modal); modal.showModal(); });
      gallery.appendChild(img);
    }
    if (gallery.childElementCount) wrap.appendChild(gallery);
  }
  if (role === "user" && visionSummary) {
    const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
    const details = document.createElement("details");
    details.className = "msg-vision-details";
    const summary = document.createElement("summary");
    summary.textContent = t.visionParsedSummary || "查看图片识别结果";
    const pre = document.createElement("pre");
    pre.textContent = visionSummary;
    details.append(summary, pre);
    wrap.appendChild(details);
  }



  if (role === "assistant" && plannerTreeUpdate && typeof plannerTreeUpdate === "object") {
    const bar = document.createElement("div");
    bar.className = "ai-tree-edit-bar";
    const mainPts = (plannerTreeUpdate.passives || []).length + Math.max(
      (plannerTreeUpdate.weapon_set_1 || []).length,
      (plannerTreeUpdate.weapon_set_2 || []).length,
      (plannerTreeUpdate.weapon_set_3 || []).length
    );
    const lbl = document.createElement("span");
    lbl.textContent = isEn
      ? `✦ AI updated right-panel passive tree (${mainPts} pts)`
      : (ACTIVE_LANG === "tw" ? `✦ AI 已直接修改右側天賦樹（當前 ${mainPts} 點）` : `✦ AI 已直接修改右侧天赋树（当前 ${mainPts} 点）`);
    const acts = document.createElement("div");
    acts.className = "ai-tree-edit-bar-acts";
    const btnView = document.createElement("button");
    btnView.type = "button";
    btnView.textContent = isEn ? "View Tree" : zhLabel("查看天赋树", "檢視天賦樹");
    btnView.addEventListener("click", () => openTreeSnapshotFromChat(plannerTreeUpdate));
    acts.appendChild(btnView);
    if (plannerTreePrev) {
      const btnUndo = document.createElement("button");
      btnUndo.type = "button";
      btnUndo.className = "is-undo";
      btnUndo.textContent = isEn ? "Undo Edit" : zhLabel("撤销修改", "撤銷修改");
      btnUndo.addEventListener("click", () => undoAiPlannerTreeUpdate(plannerTreePrev));
      acts.appendChild(btnUndo);
    }
    bar.append(lbl, acts);
    wrap.appendChild(bar);
  }

  elScroll.appendChild(wrap);
  scrollChatToBottom(role === "user");

  // 自动联动左侧：仅在实时收到新回复时自动跳转（切换历史对话时不强切左侧）
  if (autoJump && role === "assistant") {
    if (plannerTreeUpdate) {
      switchLeftTab("tree");
      if (window.innerWidth <= 900) switchMobilePane("right");
    } else if (passivePath && passivePath.legs && passivePath.legs.length) {
      showPassivePathOnTree(passivePath);
      if (window.innerWidth <= 900) switchMobilePane("right");
    } else if (jumpToSkillFirst) {
      openSkillDetail(mentionedSkills[0].slug);
      if (window.innerWidth <= 900) switchMobilePane("right");
    } else if (mentioned.length) {
      openUniqueDetail(mentioned[0].slug);
      if (window.innerWidth <= 900) switchMobilePane("right");
    } else if (mentionedBases.length) {
      openBaseItem(mentionedBases[0].name, mentionedBases[0].category);
      if (window.innerWidth <= 900) switchMobilePane("right");
    }
  }
  return wrap;
}

function selectLinkedChip(btn, type, slug, extra) {
  btn.closest(".msg").querySelectorAll(".linked-chip").forEach(b => b.classList.remove("active"));
  btn.classList.add("active");
  if (type === "skill") openSkillDetail(slug);
  else if (type === "base") openBaseItem(slug, extra || "");
  else if (type === "passive") openPassiveNode(slug);
  else openUniqueDetail(slug);
}

function askExample(text) { elInput.value = text; sendChat(); }
