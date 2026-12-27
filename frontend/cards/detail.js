function _bdRarityClass(r) {
  const low = String(r || "").toLowerCase();
  if (low.includes("unique")) return "r-unique";
  if (low.includes("rare")) return "r-rare";
  if (low.includes("magic")) return "r-magic";
  return "r-normal";
}

function _bdGemColorDot(colorStr) {
  const c = String(colorStr || "").toLowerCase();
  if (c.includes("red") || c.includes("str") || c.includes("力")) return "#f07167";
  if (c.includes("green") || c.includes("dex") || c.includes("敏")) return "#57e396";
  if (c.includes("blue") || c.includes("int") || c.includes("智")) return "#6eb5ff";
  return "#d4d0e0";
}

function _bdShortNodeName(name) {
  const m = String(name || "").match(/\(([^)]+)\)$/);
  return m ? m[1] : String(name || "");
}

function editSquireGear() {
  const card = BD_CARDS.active;
  if (!card?.id) return;
  const isEn = ACTIVE_LANG === "us";
  const dialog = document.createElement("dialog");
  dialog.style.cssText = "width:min(520px,90vw);border:1px solid #555;border-radius:12px;background:#181b20;color:#eee;padding:20px";
  dialog.innerHTML = `<strong>${isEn ? "Squire gear" : "补充侍从装备"}</strong>
    <p class="sub">${isEn ? "Paste copied items with slot names. Saved locally and shared with AI when you attach this card. Clear to remove." : "按部位粘贴游戏内复制的装备文本，可一次粘贴多件。保存在本地，引用这张卡片时会发给 AI。清空后保存即可删除。"}</p>
    <textarea aria-label="${isEn ? "Squire gear" : "侍从装备"}" maxlength="16000" rows="12" style="width:100%;box-sizing:border-box;resize:vertical;background:#101215;color:inherit;padding:10px" placeholder="${isEn ? "Weapon, helmet, body armour…" : "主手、头盔、胸甲等装备名称和词缀…"}"></textarea>
    <p role="alert"></p><div style="display:flex;justify-content:flex-end;gap:8px"><button class="btn">${isEn ? "Cancel" : "取消"}</button><button class="btn btn-gold-outline">${isEn ? "Save" : "保存"}</button></div>`;
  const input = dialog.querySelector("textarea");
  input.value = card.snapshot.squire_text || "";
  const [cancel, save] = dialog.querySelectorAll("button");
  cancel.onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  save.onclick = async () => {
    const text = input.value.trim();
    save.disabled = cancel.disabled = input.disabled = true;
    try {
      const response = await fetch("/api/builds/squire", {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({id:card.id, text})});
      if (!response.ok) throw Error(String(response.status));
      card.snapshot.squire_text = text;
      dialog.close();
      if (BD_CARDS.active === card) renderBdCardDetail(card);
    } catch (err) {
      dialog.querySelector("[role=alert]").textContent = (isEn ? "Save failed · " : "保存失败 · ") + err.message;
      save.disabled = cancel.disabled = input.disabled = false;
    }
  };
  document.body.append(dialog);
  dialog.showModal();
  input.focus();
}

function renderBdCardDetail(rec) {
  ensureBdLumenAssets();
  const isEn = ACTIVE_LANG === "us";
  const vw = document.getElementById("view-bdcards");
  if (!vw || !rec) return;
  const s = rec.snapshot || {};
  const c = s.character || {};
  const st = s.stats || {};
  const ps = s.passives_summary || {};
  const unavailable = bdUnavailableFields(rec, s);
  const unavailableText = bdUnavailableText(unavailable, isEn);
  const warningInfo = bdImportWarningInfo(rec, s);
  const items = s.items || [];
  const skills = cardSkillGroups(s);
  const effects = (s.skills||[]).map(g=>pobEffect(g,isEn)).filter(Boolean);
  const jewels = s.jewels || [];
  const ws3Count = ps.weapon_set_3_count || s.tree_build?.weapon_set_3?.length || s.weapon_set_3_hashes?.length || 0;
  const hasWs3 = ws3Count > 0 || Number(s.active_weapon_set) === 3 ||
    items.some(it => it.slot === "Weapon3" || it.slot === "Offhand3") ||
    [c.ascendancy, c.ascendancy_en, c.ascendancy_raw, s.tree_build?.ascendancy].some(name =>
      /master[ _-]*at[ _-]*arms|万兵之主|武器大师/i.test(name || ""));
  const selectedSet = Number(BD_CARDS.weaponSet);
  const wset = selectedSet === 3 && hasWs3 ? 3 : selectedSet === 2 ? 2 : 1;
  const ascDisp = (isEn && c.ascendancy_en) ? c.ascendancy_en : (c.ascendancy || (isEn ? "Exile" : "流放者"));

  const bySlot = {};
  const flasks = [];
  for (const it of items) {
    if (it.slot === "Flask") flasks.push(it);
    else if (!bySlot[it.slot]) bySlot[it.slot] = it;
  }

  window.__BD_ITEMS_MAP = {};
  let _idx = 0;
  function regItem(obj) {
    const id = "i" + (++_idx);
    window.__BD_ITEMS_MAP[id] = obj;
    return id;
  }

  function pinAttrs(id, unique) {
    return ` tabindex="0" role="button" onkeydown="bdPinItem(event,'${id}')"${unique ? '' : ` onclick="bdPinItem(event,'${id}')"`}`;
  }

  function renderDollSlot(slotKey, label, sizeCls, badge) {
    const it = bySlot[slotKey] || null;
    const badgeHtml = badge ? `<span class="bd-slot-badge${badge === "III" ? " set3" : badge === "II" ? " set2" : ""}">${badge}</span>` : "";
    if (!it) {
      return `<div class="bd-slot ${sizeCls}" data-pob-slot="${slotKey}"><div class="bd-slot-lbl"><span>${escHtml(label)}</span>${badgeHtml}</div><div class="bd-slot-empty">—</div></div>`;
    }
    const iid = regItem(it);
    const title = isEn ? (it.db_name || it.name || it.base_type_en || it.base_type || "") : (it.db_name || it.name || it.base_type || "");
    const rCls = _bdRarityClass(it.rarity);
    const clickAttr = it.db_slug ? ` onclick="bdJumpUnique('${escAttr(it.db_slug)}')"` : "";
    return `
      <div class="bd-slot ${sizeCls} ${rCls}${it.db_slug ? " clickable" : ""}"${clickAttr}${pinAttrs(iid, it.db_slug)}
           onmouseenter="showBdItemTooltip(event, window.__BD_ITEMS_MAP['${iid}'])"
           onmousemove="positionBdTooltip(event)" onmouseleave="hideBdTooltip()">
        <div class="bd-slot-lbl" data-pob-slot="${slotKey}"><span>${escHtml(label)}</span>${badgeHtml}</div>
        <div class="bd-slot-art">
          ${it.icon ? `<img class="bd-slot-img" src="${escAttr(it.icon)}" alt="" loading="lazy" />` : `<span class="bd-slot-empty">${escHtml((isEn && it.base_type_en) || it.base_type || "")}</span>`}
        </div>
        <div class="bd-slot-name ${rCls}">${escHtml(title)}</div>
      </div>`;
  }

  const mainHandKey = "Weapon" + (wset === 1 ? "" : wset);
  const offHandKey = "Offhand" + (wset === 1 ? "" : wset);
  const setBadge = ["", "I", "II", "III"][wset];
  const hasRing3 = Boolean(bySlot["Ring3"]);

  const squire = skills.find(sk => ["Summon Squire", "召唤侍从", "召喚侍從", "SquireCompanionPlayer"].includes(sk.name));
  const knight = squire || [c.ascendancy_raw, c.ascendancy_en, c.ascendancy].some(n => /^(knight|骑士|断罪骁骑)$/i.test(n));
  const squireItems = s.squire_items || [];
  const squireSlots = {Weapon:"主手", Offhand:"副手", Helm:"头盔", BodyArmour:"胸甲", Gloves:"手套", Boots:"鞋子", Amulet:"项链", Ring:"戒指 1", Ring2:"戒指 2", Belt:"腰带"};
  const squireLinks = (squire?.socketedGems || []).map(g => {
    const label = g.is_support === false ? (isEn ? "Active" : "主动") : g.is_support === true ? (isEn ? "Support" : "辅助") : "";
    return `<span style="display:inline-block;margin:3px 12px 3px 0"><span class="sub">${label}</span> ${escHtml(g.db_name || g.name)}</span>`;
  }).join("");
  const squireHtml = knight ? `
    <div id="bd-sec-squire" class="bd-panel">
      <div class="bd-panel-hd">
        <span class="bd-panel-title">${isEn ? "Knight · Squire" : "骑士 · 侍从"}${squire?.level ? (isEn ? " · Summon Squire Lv." : " · 召唤侍从 Lv.") + escHtml(String(squire.level)) : ""}</span>
        ${rec.id ? `<button type="button" class="bd-nav-pill" onclick="editSquireGear()">${s.squire_text ? (isEn ? "Edit gear notes" : "编辑补录") : (isEn ? "Add gear text" : "补充侍从装备")}</button>` : ""}
      </div>
      ${squireLinks ? `<div style="font-size:13px">${squireLinks}</div>` : ""}
      ${squireItems.length ? `<div class="bd-mini-strip">${squireItems.map(item => {
        const id = regItem(item);
        return `<div class="bd-mini-slot"${pinAttrs(id, false)} onmouseenter="showBdItemTooltip(event,window.__BD_ITEMS_MAP['${id}'])" onmousemove="positionBdTooltip(event)" onmouseleave="hideBdTooltip()">
          <div class="lbl">${escHtml(isEn ? item.slot : (squireSlots[item.slot] || item.slot))}</div>
          ${item.icon ? `<img src="${escAttr(item.icon)}" alt=""/>` : ""}
          <div class="nm ${_bdRarityClass(item.rarity)}">${escHtml(item.db_name || item.name || item.base_type)}</div></div>`;
      }).join("")}</div>` : `<div class="sub">${isEn ? "No Squire gear in this import. Add copied item text for AI analysis." : "导入数据未提供侍从装备。可粘贴装备文本，随卡片一起分析。"}</div>`}
      ${s.squire_text ? `<details open><summary>${isEn ? "Manually added gear" : "手动补录的装备"}</summary><div style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:220px;overflow:auto;font-size:13px;line-height:1.6">${escHtml(s.squire_text)}</div></details>` : ""}
    </div>` : "";

  const flasksHtml = flasks.length ? `
    <div class="bd-sub-sec">
      <div class="bd-sub-sec-title">${isEn ? "Flasks & Charms" : "药剂与咒符"} (${flasks.length})</div>
      <div class="bd-mini-strip">
        ${flasks.map((fl, i) => {
          const iid = regItem(fl);
          const rCls = _bdRarityClass(fl.rarity);
          const lbl = fl.subkind === "charm"
            ? (isEn ? `Charm ${i + 1}` : `咒符 ${i + 1}`)
            : (fl.base_type?.includes("魔力") || fl.base_type?.includes("Mana")
              ? (isEn ? "Mana Flask" : "魔力药剂")
              : (fl.base_type?.includes("生命") || fl.base_type?.includes("Life")
                ? (isEn ? "Life Flask" : "生命药剂")
                : (isEn ? `Flask ${i + 1}` : `药剂 ${i + 1}`)));
          const nm = (isEn && fl.name) ? fl.name : (fl.db_name || fl.name || fl.base_type || "");
          return `<div class="bd-mini-slot ${rCls}${fl.db_slug ? " clickable" : ""}"${fl.db_slug ? ` onclick="bdJumpUnique('${escAttr(fl.db_slug)}')"` : ""}${pinAttrs(iid, fl.db_slug)}
            onmouseenter="showBdItemTooltip(event, window.__BD_ITEMS_MAP['${iid}'])"
            onmousemove="positionBdTooltip(event)" onmouseleave="hideBdTooltip()">
            <div class="lbl">${escHtml(lbl)}</div>
            ${fl.icon ? `<img src="${escAttr(fl.icon)}" alt="" loading="lazy" />` : ""}
            <div class="nm ${rCls}">${escHtml(nm)}</div>
          </div>`;
        }).join("")}
      </div>
    </div>` : "";

  const jewelsHtml = jewels.length ? `
    <div class="bd-sub-sec">
      <div class="bd-sub-sec-title">${isEn ? "Jewels" : "天赋珠宝"} (${jewels.length})</div>
      <div class="bd-mini-strip">
        ${jewels.map((jw) => {
          const iid = regItem(jw);
          const rCls = _bdRarityClass(jw.rarity);
          const nm = (isEn && jw.name) ? jw.name : (jw.db_name || jw.name || jw.base_type || (isEn ? "Jewel" : "珠宝"));
          return `<div class="bd-mini-slot ${rCls}${jw.db_slug ? " clickable" : ""}"${jw.db_slug ? ` onclick="bdJumpUnique('${escAttr(jw.db_slug)}')"` : ""}${pinAttrs(iid, jw.db_slug)}
            onmouseenter="showBdItemTooltip(event, window.__BD_ITEMS_MAP['${iid}'])"
            onmousemove="positionBdTooltip(event)" onmouseleave="hideBdTooltip()">
            <div class="lbl">${isEn ? "Jewel" : "珠宝"}</div>
            ${jw.icon ? `<img src="${escAttr(jw.icon)}" alt="" loading="lazy" />` : ""}
            <div class="nm ${rCls}">${escHtml(nm)}</div>
          </div>`;
        }).join("")}
      </div>
    </div>` : "";

  let mainSkill = null;
  if (skills.length) {
    mainSkill = skills.find(sk => sk.primary) || skills.slice().sort((a, b) => (b.socketedGems.length - a.socketedGems.length) || ((b.level || 0) - (a.level || 0)))[0];
  }
  const statText = (value, key) => bdStatText(value, unavailable, key, isEn);
  const percentText = (value, key) => {
    const text = statText(value, key);
    return text === "—" ? text : `${text}%`;
  };
  const hasValue = value => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
  const hasEhp = hasValue(st.ehp);
  const poolTotal = hasValue(st.life) && hasValue(st.energy_shield) ? Number(st.life) + Number(st.energy_shield) : null;
  const resChip = (lbl, val, cap, key) => {
    const text = statText(val, key);
    const state = text === "—" ? "missing" : Number(val) < cap ? "bad" : "ok";
    return `<span class="bd-res-chip ${state}">${lbl} ${text}${text === "—" ? "" : "%"}</span>`;
  };

  window.__BD_GEMS_MAP = {};
  let _gidx = 0;
  function regGem(g, isSup) {
    const id = "g" + (++_gidx);
    window.__BD_GEMS_MAP[id] = { gem: g, isSup };
    return id;
  }

  const skillsHtml = skills.length
    ? skills.map(sk => {
        const aid = regGem(sk, sk.role === "support");
        const sups = sk.socketedGems;
        const weapon = /^(Weapon|Offhand)[23]?$/.test(sk.source_slot||"")
          ? items.find(it=>it.slot===sk.source_slot) : null;
        const missing = !sk.db_slug && weapon;
        const skName = missing && sk.unnamed
          ? (isEn ? "Uncatalogued weapon skill" : "未收录的武器技能")
          : (isEn && sk.hover && sk.hover.en) ? sk.hover.en : (sk.db_name || sk.name);
        const icon = sk.icon || weapon?.icon;
        const fallback = !sk.icon && weapon?.icon;
        const metaParts = [];
        if (sk.primary) metaParts.push(isEn ? "Primary group" : "主技能组");
        if (sk.level) metaParts.push(`Lv.${sk.level}`);
        if (sk.quality) metaParts.push(isEn ? `${sk.quality}% Q` : `${sk.quality}%品`);
        const source = cardSkillOrigin(sk, isEn);
        if (source) metaParts.push(source);
        if (fallback) metaParts.push(isEn ? "Weapon icon" : "显示来源武器图标");
        metaParts.push(cardGemCount(sk, isEn));
        const activePill = `
          <div class="bd-gem-pill active-gem" onclick="bdJumpSkill('${escAttr(sk.db_slug || "")}')"
               onmouseenter="showBdGemTooltip(event, window.__BD_GEMS_MAP['${aid}'].gem, false)"
               onmousemove="positionBdTooltip(event)" onmouseleave="hideBdTooltip()">
            <span class="bd-gem-dot" style="background:${_bdGemColorDot(sk.gem_color)}"></span>
            ${icon ? `<img src="${escAttr(icon)}" alt="" loading="lazy" />` : ""}
            <div class="bd-gem-info" title="${escAttr(missing ? sk.skill_id || sk.name || "" : "")}">
              <span class="bd-gem-name">${escHtml(skName)}</span>
              <span class="bd-gem-sub">${sk.level ? `Lv.${sk.level}` : ""}${sk.quality ? (isEn ? ` · ${sk.quality}% Q` : ` · ${sk.quality}%品`) : ""}</span>
            </div>
          </div>`;
        const supPills = sups.map(sup => {
          const isSupport = sup.role !== "active";
          const kind = !isSupport ? (isEn ? "Active" : "主动") : sup.role === "unknown" ? (isEn ? "Gem" : "宝石") : (isEn ? "Support" : "辅助");
          const sid = regGem(sup, isSupport);
          const supName = (isEn && sup.hover && sup.hover.en) ? sup.hover.en : (sup.db_name || sup.name);
          return `<span class="bd-gem-plus">+</span>
            <div class="bd-gem-pill${isSupport ? "" : " socketed-active"}" onclick="bdJumpSkill('${escAttr(sup.db_slug || "")}')"
                 onmouseenter="showBdGemTooltip(event, window.__BD_GEMS_MAP['${sid}'].gem, ${isSupport})"
                 onmousemove="positionBdTooltip(event)" onmouseleave="hideBdTooltip()">
              <span class="bd-gem-dot" style="background:${_bdGemColorDot(sup.gem_color)}"></span>
              ${sup.icon ? `<img src="${escAttr(sup.icon)}" alt="" loading="lazy" />` : ""}
              <div class="bd-gem-info">
                <span class="bd-gem-name">${escHtml(supName)}</span>
                <span class="bd-gem-sub">${kind}${sup.level ? ` · Lv.${sup.level}` : ""}</span>
              </div>
            </div>`;
        }).join("");
        return `
          <div class="bd-skill-card" data-pob-skill-group="${Number.isInteger(sk.group_index) ? sk.group_index : ''}">
            <div class="bd-skill-hd">
              <div class="bd-skill-title">${escHtml(skName)}</div>
              <span class="bd-skill-meta">${escHtml(metaParts.join(" · "))}</span>
            </div>
            <div class="bd-gem-flow">${activePill}${supPills}</div>
          </div>`;
      }).join("")
    : `<div class="bd-empty">${isEn ? "No skill links in imported data" : "导入数据未包含技能连线"}</div>`;

  const isZoomed = vw.classList.contains("bd-zoomed");
  const canTree = Boolean(s.tree_build && s.tree_build.class_start && (s.tree_build.passives || []).length);
  const ws1Count = ps.weapon_set_1_count || ((s.tree_build && s.tree_build.weapon_set_1) || []).length;
  const ws2Count = ps.weapon_set_2_count || ((s.tree_build && s.tree_build.weapon_set_2) || []).length;
  const heroAvHtml = c.avatar
    ? `<img src="${escAttr(c.avatar)}" alt="${escAttr(ascDisp)}" />`
    : `<div class="bd-card-av-fallback">${escHtml((ascDisp || c.name || "?").slice(0, 1))}</div>`;
  const isAttached = pendingChatBuilds.some(b => b.id === rec.id);
  const mainSkillName = mainSkill ? ((isEn && mainSkill.hover && mainSkill.hover.en) ? mainSkill.hover.en : (mainSkill.db_name || mainSkill.name)) : "—";
  const unavailableNotice = unavailable.size
    ? `<div class="bd-unavailable-note">${isEn ? "Not included in this import: " : "本次导入未提供："}<b>${escHtml(unavailableText)}</b>. ${isEn ? "Unavailable values are shown as —, not as zero." : "缺失值显示为 —，不会按 0 处理。"}</div>`
    : "";
  const warningNotice = warningInfo.count
    ? `<details class="bd-import-warnings"><summary>${warningInfo.count} ${isEn ? "mapping warnings" : "条映射提示"}</summary>
        <div>${isEn ? "Some imported skills or passives could not be fully matched against the local references. Original IDs, when provided, are listed below." : "部分导入的技能或天赋未能与本地参考完整匹配。若导入结果提供了原始 ID，列在下方。"}</div>
        ${warningInfo.ids.length
          ? `<div class="bd-warning-ids">${warningInfo.ids.map(id => `<code>${escHtml(id)}</code>`).join("")}</div>`
          : `<div style="margin-top:6px;color:var(--bd-muted)">${isEn ? "No original IDs were provided for these warnings." : "这些提示未提供原始 ID。"}</div>`}
      </details>`
    : "";

  vw.innerHTML = `
    <div class="bd-topbar">
      <div class="bd-topbar-l">
        <button class="bd-tb-btn" type="button" onclick="ensureBdCardsLoaded(true)">${isEn ? "← Cards" : "← 卡片"}</button>
        <div class="bd-nav-seg">
          <button class="bd-nav-pill" type="button" onclick="document.getElementById('bd-sec-paperdoll')?.scrollIntoView({behavior:'smooth'})">${isEn ? "Gear" : "装备"}</button>
          <button class="bd-nav-pill" type="button" onclick="document.getElementById('bd-sec-stats')?.scrollIntoView({behavior:'smooth'})">${isEn ? "Stats" : "面板"}</button>
          <button class="bd-nav-pill" type="button" onclick="document.getElementById('bd-sec-skills')?.scrollIntoView({behavior:'smooth'})">${isEn ? "Skills" : "技能"}</button>
          <button class="bd-nav-pill" type="button" onclick="document.getElementById('bd-sec-tree')?.scrollIntoView({behavior:'smooth'})">${isEn ? "Tree" : "星图"}</button>
        </div>
      </div>
      <div class="bd-topbar-r">
        <button class="bd-tb-btn primary${isAttached ? " is-attached" : ""}" data-bd-chat-id="${escAttr(rec.id || "")}" type="button" onclick="bdImportToChat('${escAttr(rec.id || "")}')">${isAttached ? (isEn ? "✓ In Chat" : "✓ 已导入对话") : (isEn ? "Add to Chat" : "导入对话")}</button>
        ${canTree ? `<button class="bd-tb-btn gold" type="button" onclick="bdImportToTreePlanner()">${isEn ? "Load in Tree" : "导入天赋树"}</button>` : ""}
        <button class="bd-tb-btn" id="bd-fs-btn" type="button" onclick="toggleBdFullscreen()">${isZoomed ? (isEn ? "Exit Fullscreen" : "退出全屏") : (isEn ? "Fullscreen" : "全屏")}</button>
      </div>
    </div>

    <div class="bd-shell">
      <!-- Hero Character Header Banner -->
      <div class="bd-hero">
        <div class="bd-hero-av">${heroAvHtml}</div>
        <div class="bd-hero-body">
          <div style="min-width:0">
            <div class="bd-hero-id-row">
              <span class="bd-hero-name">${escHtml((rec.note || "").trim() || c.name || (isEn ? "Unnamed" : "未命名角色"))}</span>
              <span class="bd-hero-asc">${escHtml(ascDisp)} · Lv.${escHtml(c.level === null || c.level === undefined || c.level === "" ? "?" : String(c.level))}</span>
              ${rec.id ? `<button class="bd-note-btn${rec.note ? " has-note" : ""}" type="button" title="${isEn ? "Edit custom note (shown first in chat chips)" : "编辑自定义备注（导入对话时优先显示备注）"}" onclick="openBdNoteInline(this,'${escAttr(rec.id)}','detail')">${rec.note ? (isEn ? "✎ Edit Note" : "✎ 修改备注") : (isEn ? "+ Add Note" : "+ 添加备注")}</button>` : ""}
            </div>
            <div class="bd-hero-meta">
              ${rec.note && c.name && rec.note !== c.name ? `<span>${isEn ? "Name: " : "原名："}${escHtml(c.name)}</span>` : ""}
              <span>${isEn ? "Source: " : "来源："}${escHtml(s.source_label || "-")}</span>
              <span>${isEn
                ? `Passives ${statText(ps.total_allocated, "total_allocated")} + Asc ${statText(ps.ascendancy_allocated, "ascendancy_allocated")}${ws1Count || ws2Count || ws3Count ? ` (Set I ${statText(ws1Count, "weapon_set_1_count")} / II ${statText(ws2Count, "weapon_set_2_count")}${hasWs3 ? ` / III ${statText(ws3Count, "weapon_set_3_count")}` : ""})` : ""}`
                : `天赋 ${statText(ps.total_allocated, "total_allocated")} + 升华 ${statText(ps.ascendancy_allocated, "ascendancy_allocated")}${ws1Count || ws2Count || ws3Count ? `（套I ${statText(ws1Count, "weapon_set_1_count")} / 套II ${statText(ws2Count, "weapon_set_2_count")}${hasWs3 ? ` / 套III ${statText(ws3Count, "weapon_set_3_count")}` : ""}）` : ""}`}</span>
              ${ps.anoint ? `<span>${isEn ? "Anoint: " : "涂油："}${escHtml(ps.anoint)}</span>` : ""}
            </div>
          </div>
          <div class="bd-hero-attrs">
            <div class="bd-hero-attr"><span class="k">${isEn ? "STR" : "力"}</span><span class="v" style="color:var(--bd-str)">${escHtml(statText(st.strength, "strength"))}</span></div>
            <div class="bd-hero-attr"><span class="k">${isEn ? "DEX" : "敏"}</span><span class="v" style="color:var(--bd-dex)">${escHtml(statText(st.dexterity, "dexterity"))}</span></div>
            <div class="bd-hero-attr"><span class="k">${isEn ? "INT" : "智"}</span><span class="v" style="color:var(--bd-int)">${escHtml(statText(st.intelligence, "intelligence"))}</span></div>
          </div>
        </div>
      </div>

      ${unavailableNotice}
      ${warningNotice}

      <!-- Section 1: 精密对齐装备人偶 + 核心面板 STATS -->
      <div id="bd-sec-paperdoll" class="bd-sec-grid">
        <div class="bd-panel">
          <div class="bd-panel-hd">
            <span class="bd-panel-title">${isEn ? "Equipment" : "装备人偶"} <span class="bd-panel-hint">${isEn ? "Hover for mods · Click uniques for details" : "悬停看词缀 · 点击暗金进图鉴"}</span></span>
            <div class="bd-wset-tabs">
              <button type="button" class="bd-wset-btn${wset === 1 ? " active" : ""}" onclick="bdSetWeaponSet(1)">${isEn ? "Set I" : "武器套 I"}</button>
              <button type="button" class="bd-wset-btn set2${wset === 2 ? " active" : ""}" onclick="bdSetWeaponSet(2)">${isEn ? "Set II" : "武器套 II"}</button>
              ${hasWs3 ? `<button type="button" class="bd-wset-btn set3${wset === 3 ? " active" : ""}" onclick="bdSetWeaponSet(3)">${isEn ? "Set III" : "武器套 III"}</button>` : ""}
            </div>
          </div>
          ${unavailable.has("items") ? `<div class="bd-unavailable-inline">${isEn ? "Equipment data is not included in this import; empty slots do not mean the character is unequipped." : "本次导入未提供装备数据；空槽位不代表未穿戴装备。"}</div>` : ""}

          <div class="bd-doll-stage">
            <div class="bd-doll-top">
              ${renderDollSlot(mainHandKey, isEn ? "Main Hand" : "主手", "weapon", setBadge)}
              <div class="bd-doll-mid-col">
                ${renderDollSlot("Helm", isEn ? "Helmet" : "头盔", "helm")}
                ${renderDollSlot("BodyArmour", isEn ? "Body Armour" : "胸甲", "body")}
              </div>
              ${renderDollSlot(offHandKey, isEn ? "Off Hand" : "副手", "weapon", setBadge)}
            </div>
            <div class="bd-doll-acc ${hasRing3 ? "c4" : "c3"}">
              ${renderDollSlot("Ring", isEn ? "Ring 1" : "戒指 1", "acc")}
              ${renderDollSlot("Amulet", isEn ? "Amulet" : "项链", "acc")}
              ${renderDollSlot("Ring2", isEn ? "Ring 2" : "戒指 2", "acc")}
              ${hasRing3 ? renderDollSlot("Ring3", isEn ? "Ring 3" : "戒指 3", "acc") : ""}
            </div>
            <div class="bd-doll-bot">
              ${renderDollSlot("Gloves", isEn ? "Gloves" : "手套", "armour-bot")}
              ${renderDollSlot("Belt", isEn ? "Belt" : "腰带", "armour-bot")}
              ${renderDollSlot("Boots", isEn ? "Boots" : "鞋子", "armour-bot")}
            </div>
          </div>

          ${flasksHtml}
          ${jewelsHtml}
        </div>

        <div id="bd-sec-stats" class="bd-panel">
          <div class="bd-panel-hd">
            <span class="bd-panel-title">${isEn ? "Core Stats" : "核心面板 · STATS"}</span>
            <span style="font-size:11px;color:var(--bd-muted)">${escHtml(c.league || s.source_label || "")}</span>
          </div>
          <div class="bd-stats-grid">
            <div class="bd-stat-box">
              <div class="k">${isEn ? "Life / ES / Mana" : "生命 / 护盾 / 魔力"}</div>
              <div class="v">${statText(st.life, "life")} / ${statText(st.energy_shield, "energy_shield")} / ${statText(st.mana, "mana")}</div>
              <div class="sub">${isEn ? "Spirit" : "精魂"} ${statText(st.spirit, "spirit")}</div>
            </div>
            <div class="bd-stat-box">
              <div class="k">${hasEhp ? (isEn ? "Effective HP (EHP)" : "有效血池 EHP") : (isEn ? "Life + ES Pool" : "生命 + 护盾总池")}</div>
              <div class="v">${hasEhp ? `${statText(st.ehp, "ehp")} EHP` : statText(poolTotal, "pool")}</div>
              <div class="sub">${hasValue(st.dps) ? `${isEn ? "DPS" : "面板 DPS"} ${statText(st.dps, "dps")}` : "—"}</div>
            </div>
            <div class="bd-stat-box">
              <div class="k">${isEn ? "Armour / Evasion / Block" : "护甲 / 闪避 / 格挡"}</div>
              <div class="v">${hasValue(st.armour) ? `${isEn ? "AR" : "甲"} ${statText(st.armour, "armour")}` : hasValue(st.evasion) ? `${isEn ? "EV" : "闪"} ${statText(st.evasion, "evasion")}` : "—"}</div>
              <div class="sub">${isEn
                ? `PDR ${percentText(st.phys_reduction, "phys_reduction")} · Evade ${percentText(st.evasion_chance, "evasion_chance")} · Block ${percentText(st.block_chance, "block_chance")}${hasValue(st.movement_speed) ? ` · MS ${percentText(st.movement_speed, "movement_speed")}` : ""}`
                : `减伤 ${percentText(st.phys_reduction, "phys_reduction")} · 闪避 ${percentText(st.evasion_chance, "evasion_chance")} · 格挡 ${percentText(st.block_chance, "block_chance")}${hasValue(st.movement_speed) ? ` · 移速 ${percentText(st.movement_speed, "movement_speed")}` : ""}`}</div>
            </div>
            <div class="bd-stat-box">
              <div class="k">${isEn ? "Main Skill" : "主要技能"}</div>
              <div class="v">${escHtml(mainSkillName)}</div>
              <div class="sub">${mainSkill ? `${mainSkill.level ? `Lv.${mainSkill.level} · ` : ""}${cardGemCount(mainSkill, isEn)} · ${isEn ? `${skills.length} Groups` : `共 ${skills.length} 组`}` : "—"}</div>
            </div>
            <div class="bd-stat-box" style="grid-column:1 / -1">
              <div class="k">${isEn ? "Resistances" : "元素与混沌抗性"}</div>
              <div class="bd-res-row">
                ${resChip(isEn ? "Fire" : "火", st.fire_res, 75, "fire_res")}
                ${resChip(isEn ? "Cold" : "冰", st.cold_res, 75, "cold_res")}
                ${resChip(isEn ? "Light" : "电", st.lightning_res, 75, "lightning_res")}
                ${resChip(isEn ? "Chaos" : "混", st.chaos_res, 0, "chaos_res")}
              </div>
              ${ps.anoint ? `<div class="sub" style="margin-top:4px">${isEn ? "Amulet Anoint: " : "项链涂油："}${escHtml(ps.anoint)}</div>` : ""}
            </div>
          </div>
        </div>
      </div>

      ${squireHtml}

      <!-- Section 2: 技能连线 -->
      <div id="bd-sec-skills" class="bd-panel">
        <div class="bd-panel-hd">
          <span class="bd-panel-title">${isEn ? "Skill Links" : "技能连线"} (${skills.length}) <span class="bd-panel-hint">${isEn ? "Hover for gem card · Click for scaling details" : "悬停看完整技能卡 · 点击进详情"}</span></span>
        </div>
        <div class="bd-skills-grid">${skillsHtml}</div>
        ${effects.length ? `<div class="bd-sub-sec-title">${isEn ? "PoB calculation effects" : "PoB 计算效果"} · ${effects.map(escHtml).join(" · ")}</div>` : ""}
      </div>

      <!-- Section 3: 交互式天赋星图 -->
      <div id="bd-sec-tree" class="bd-panel">
        <div class="bd-panel-hd">
          <span class="bd-panel-title">${isEn ? "Passive Tree" : "天赋星图"} <span class="bd-panel-hint">${isEn ? "Switch Weapon Sets · Search nodes · Click to inspect" : "支持武器套切换 · 搜节点 · 点击看词条"}</span></span>
        </div>
        <div class="bd-tree-bar">
          <div class="bd-tree-modes" id="bd-tree-modes">
            <button type="button" class="bd-tbtn active" data-mode="all" onclick="bdSetTreeMode('all')">${isEn ? "All Passives" : "全部天赋"}</button>
            <button type="button" class="bd-tbtn m-set1" data-mode="set1" onclick="bdSetTreeMode('set1')">${isEn ? "Weapon Set I" : "第一套武器"} (${statText(ws1Count, "weapon_set_1_count")})</button>
            <button type="button" class="bd-tbtn m-set2" data-mode="set2" onclick="bdSetTreeMode('set2')">${isEn ? "Weapon Set II" : "第二套武器"} (${statText(ws2Count, "weapon_set_2_count")})</button>
            ${hasWs3 ? `<button type="button" class="bd-tbtn m-set3" data-mode="set3" onclick="bdSetTreeMode('set3')">${isEn ? "Weapon Set III" : "第三套武器"} (${statText(ws3Count, "weapon_set_3_count")})</button>` : ""}
            ${(ws1Count || ws2Count || ws3Count) ? `<button type="button" class="bd-tbtn" data-mode="diff" onclick="bdSetTreeMode('diff')">${isEn ? "Set Diff" : "武器套差异"}</button>` : ""}
            <button type="button" class="bd-tbtn m-asc" data-mode="asc" onclick="bdSetTreeMode('asc')">${isEn ? "Ascendancy" : "升华树"} (${statText(ps.ascendancy_allocated, "ascendancy_allocated")})</button>
          </div>
          <div class="bd-tree-tools">
            <input id="bd-tree-search" class="bd-tree-search" type="text" placeholder="${isEn ? "Search passive name or stat…" : "搜索天赋名或词条…"}" oninput="bdSetTreeSearch(this.value)" />
            <label class="bd-tree-chk"><input id="bd-tree-bg-chk" type="checkbox" checked onchange="bdToggleTreeBg(this.checked)" />${isEn ? "Show Unallocated" : "显示未点节点"}</label>
          </div>
        </div>
        <div class="bd-tree-layout">
          <div class="bd-tree-canvas-wrap" id="bd-tree-wrap">
            <div id="bd-asc-art" aria-hidden="true" hidden></div>
            <canvas id="bd-tree-canvas"></canvas>
            <div class="bd-tree-legend">
              <span><b style="color:#e5b968">●</b> ${isEn ? "Main" : "主干"} (${statText(ps.total_allocated, "total_allocated")})</span>
              ${ws1Count ? `<span><b style="color:#ff5c57">●</b> ${isEn ? "Set I" : "武器套 I"} (${ws1Count})</span>` : ""}
              ${ws2Count ? `<span><b style="color:#2ee59d">●</b> ${isEn ? "Set II" : "武器套 II"} (${ws2Count})</span>` : ""}
              ${ws3Count ? `<span><b style="color:#56CCF2">●</b> ${isEn ? "Set III" : "武器套 III"} (${ws3Count})</span>` : ""}
              <span><b style="color:#b388ff">●</b> ${escHtml(ascDisp)} (${statText(ps.ascendancy_allocated, "ascendancy_allocated")})</span>
            </div>
            <div class="bd-tree-ctrls">
              <button class="bd-tb-btn" type="button" onclick="bdZoomStar(1.25)">＋</button>
              <button class="bd-tb-btn" type="button" onclick="bdZoomStar(0.8)">－</button>
              <button class="bd-tb-btn" type="button" onclick="bdFitStarView('allocated')">${isEn ? "Fit" : "居中"}</button>
            </div>
          </div>
          <div class="bd-tree-side" id="bd-tree-side"></div>
        </div>
      </div>
    </div>
  `;

  if (s.stats_stale || s.stats_missing) {
    vw.querySelectorAll('.bd-hero-attr .v').forEach(el => el.textContent = '—');
    vw.querySelector('#bd-sec-stats .bd-stats-grid').textContent = isEn
      ? 'No calculated stats. Export to PoB2 to calculate them.' : '暂无计算面板，请导出到 PoB2 后计算。';
  }
  window.PobCardEdit?.mount(vw, rec, isEn, wset);
  initBdStarMap(s);
}
