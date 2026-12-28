function hideBdTooltip() {
  window.AffixTip?.leave?.();
  const tt = document.getElementById("bd-lumen-tooltip");
  if (!tt) return;
  tt.style.display = "none";
  tt.className = "bd-tt";
}

function positionBdTooltip(ev) {
  const tt = document.getElementById("bd-lumen-tooltip");
  if (!tt || tt.style.display === "none") return;
  const pad = 14;
  let x = ev.clientX + pad;
  let y = ev.clientY + pad;
  const r = tt.getBoundingClientRect();
  if (x + r.width > window.innerWidth - 8) x = Math.max(8, ev.clientX - r.width - pad);
  if (y + r.height > window.innerHeight - 8) y = Math.max(8, window.innerHeight - r.height - 8);
  tt.style.left = x + "px";
  tt.style.top = y + "px";
}

function showBdItemTooltip(ev, item) {
  if(window.AffixTip){hideBdTooltip();window.AffixTip.show(ev,item,ACTIVE_LANG==='us');return;}
  ensureBdLumenAssets();
  const isEn = ACTIVE_LANG === "us";
  const tt = document.getElementById("bd-lumen-tooltip");
  if (!tt || !item) return;
  const rar = (item.rarity || "Normal").toLowerCase();
  const rarCls = rar.includes("unique") ? "r-unique" : (rar.includes("rare") ? "r-rare" : (rar.includes("magic") ? "r-magic" : ""));
  const titleColor = rarCls === "r-unique" ? "#C97E46" : (rarCls === "r-rare" ? "#E5C567" : (rarCls === "r-magic" ? "#8EA2D8" : "#ECEEF2"));
  const title = isEn ? (item.db_name || item.name || item.base_type_en || item.base_type || "") : (item.db_name || item.name || item.base_type || "");
  const bt = (isEn && item.base_type_en) ? item.base_type_en : (item.base_type || "");
  const sub = (bt && bt !== title) ? bt : "";
  const blocks = [];
  if (item.ilvl) blocks.push(`<div class="bd-tt-sub">${isEn ? "Item Level " : zhLabel("物品等级 ", "物品等級 ")}${escHtml(String(item.ilvl))}</div>`);
  if ((item.granted_skills || []).length) {
    blocks.push(`<div class="bd-tt-hr"></div>` + item.granted_skills.map(m => `<div class="bd-tt-mod granted">${escHtml(m)}</div>`).join(""));
  }
  if ((item.rune_mods || []).length) {
    blocks.push(`<div class="bd-tt-hr"></div>` + item.rune_mods.map(m => `<div class="bd-tt-mod rune">${escHtml(m)}</div>`).join(""));
  }
  if ((item.enchants || []).length) {
    blocks.push(`<div class="bd-tt-hr"></div>` + item.enchants.map(m => `<div class="bd-tt-mod enchant">${escHtml(m)}</div>`).join(""));
  }
  if ((item.implicits || []).length) {
    blocks.push(`<div class="bd-tt-hr"></div>` + item.implicits.map(m => `<div class="bd-tt-mod implicit">${escHtml(m)}</div>`).join(""));
  }
  if ((item.desecrated || []).length) {
    blocks.push(`<div class="bd-tt-hr"></div>` + item.desecrated.map(m => `<div class="bd-tt-mod enchant">${escHtml(m)}</div>`).join(""));
  }
  const exp = item.explicits || item.mods || [];
  if (exp.length) {
    blocks.push(`<div class="bd-tt-hr"></div>` + exp.map(m => `<div class="bd-tt-mod explicit">${escHtml(m)}</div>`).join(""));
  }
  if (item.corrupted) {
    blocks.push(`<div class="bd-tt-hr"></div><div class="bd-tt-mod corrupted">${isEn ? "Corrupted" : "已腐化"}</div>`);
  }
  if (item.db_slug) {
    blocks.push(`<div class="bd-tt-sub" style="margin-top:6px;color:#C29B61">${isEn ? "Click to open in P2F Unique Compendium" : zhLabel("点击跳转 P2F 暗金图鉴详情", "點選跳轉 P2F 暗金圖鑑詳情")}</div>`);
  }
  tt.className = "bd-tt " + rarCls;
  tt.innerHTML = `<div class="bd-tt-hd" style="color:${titleColor}">${escHtml(title)}</div>${sub ? `<div class="bd-tt-sub">${escHtml(sub)}</div>` : ""}${blocks.join("")}`;
  tt.style.display = "block";
  positionBdTooltip(ev);
}

// Preserve the original card's click-to-pin behavior; unique cards still
// navigate to the atlas when clicked. Keyboard users can inspect either kind.
function bdPinItem(ev, id) {
  if (ev.type === 'keydown') {
    if (!['Enter', ' '].includes(ev.key) || ev.target !== ev.currentTarget) return;
    ev.preventDefault();
  }
  hideBdTooltip();
  window.AffixTip?.toggle(ev, window.__BD_ITEMS_MAP?.[id], ACTIVE_LANG === 'us');
}

/* Rich full PoE2 Gem Hover Card (matching ninja-to-html skill showGemTooltip) */
function showBdGemTooltip(ev, gem, isSupport) {
  ensureBdLumenAssets();
  const isEn = ACTIVE_LANG === "us";
  const tt = document.getElementById("bd-lumen-tooltip");
  if (!tt || !gem) return;
  const h = gem.hover || {};
  const title = (isEn && h.en) ? h.en : (gem.db_name || gem.name || "");
  const subParts = [];
  if (!isEn && h.en && h.en !== title) subParts.push(h.en);
  subParts.push(h.category || (isSupport ? (isEn ? "Support Gem" : zhLabel("辅助宝石", "輔助寶石")) : (isEn ? "Skill Gem" : zhLabel("技能宝石", "技能寶石"))));
  if (h.color || gem.gem_color) subParts.push(h.color || gem.gem_color);

  const calcBits = [];
  if (gem.level) calcBits.push(`Lv.${gem.level}`);
  if (gem.quality) calcBits.push(isEn ? `Quality ${gem.quality}%` : (ACTIVE_LANG === "tw" ? `品質 ${gem.quality}%` : `品质 ${gem.quality}%`));

  const tags = (h.tags && h.tags.length ? h.tags : (gem.tags || [])).join(" · ");
  const props = (h.properties || []).slice(0, 6).join(" ｜ ");

  let lvHtml = "";
  if (h.lv_headers && h.lv_headers.length && h.lv_row && h.lv_row.length) {
    const pairs = h.lv_headers.map((hd, i) => `<strong>${escHtml(hd)}</strong>: ${escHtml(h.lv_row[i] || "-")}`).slice(0, 6).join(" ｜ ");
    lvHtml = `<div class="bd-tt-lv"><div style="color:#C29B61;margin-bottom:2px">${isEn ? `Current Level Stats (Lv.${escHtml(h.lv_row[0] || String(gem.level || ""))})` : (ACTIVE_LANG === "tw" ? `當前等級數值（Lv.${escHtml(h.lv_row[0] || String(gem.level || ""))}）` : `当前等级数值（Lv.${escHtml(h.lv_row[0] || String(gem.level || ""))}）`)}</div><div>${pairs}</div></div>`;
  }

  const expMods = (h.explicit_mods || []).slice(0, 7);
  const qMods = (h.quality_mods || []).slice(0, 2);

  tt.className = "bd-tt r-gem";
  tt.innerHTML = `
    <div class="bd-tt-gem-hd">
      ${gem.icon ? `<img src="${escAttr(gem.icon)}" alt="" />` : ""}
      <div>
        <div class="bd-tt-hd" style="color:#5AB3AC">${escHtml(title)}</div>
        <div class="bd-tt-sub">${escHtml(subParts.join(" · "))}</div>
      </div>
    </div>
    ${calcBits.length ? `<div class="bd-tt-sub" style="color:#D4AE74;margin-top:5px;font-family:var(--font-mono)">${escHtml(calcBits.join(" ｜ "))}</div>` : ""}
    ${tags ? `<div class="bd-tt-tags">${escHtml(tags)}</div>` : ""}
    ${props ? `<div class="bd-tt-props">${escHtml(props)}</div>` : ""}
    ${h.requirements ? `<div class="bd-tt-sub">${escHtml(h.requirements)}</div>` : ""}
    ${h.description ? `<div class="bd-tt-hr"></div><div class="bd-tt-desc">${escHtml(h.description)}</div>` : ""}
    ${expMods.length ? `<div class="bd-tt-hr"></div>` + expMods.map(m => `<div class="bd-tt-mod explicit">${escHtml(m)}</div>`).join("") : ""}
    ${qMods.length ? `<div class="bd-tt-hr"></div>` + qMods.map(m => `<div class="bd-tt-mod qual">${isEn ? "Quality: " : zhLabel("品质：", "品質：")}${escHtml(m)}</div>`).join("") : ""}
    ${lvHtml}
    ${gem.db_slug ? `<div class="bd-tt-sub" style="margin-top:6px;color:#C29B61">${isEn ? "Click for P2F full skill scaling (Lv.1–40 & supports)" : zhLabel("点击跳转 P2F 完整技能详情（1–40 级数值 & 推荐辅助）", "點選跳轉 P2F 完整技能詳情（1–40 級數值 & 推薦輔助）")}</div>` : ""}
  `;
  tt.style.display = "block";
  positionBdTooltip(ev);
}

function showBdNodeTooltip(ev, name, stats, roleLabel, roleColor) {
  ensureBdLumenAssets();
  const tt = document.getElementById("bd-lumen-tooltip");
  if (!tt) return;
  tt.className = "bd-tt";
  tt.innerHTML = `
    <div class="bd-tt-hd" style="color:${escAttr(roleColor || "#D4AE74")}">${escHtml(name || "")}</div>
    ${roleLabel ? `<div class="bd-tt-sub">${escHtml(roleLabel)}</div>` : ""}
    ${(stats && stats.length) ? `<div class="bd-tt-hr"></div>` + stats.map(s => `<div class="bd-tt-mod explicit">${escHtml(s)}</div>`).join("") : ""}
  `;
  tt.style.display = "block";
  positionBdTooltip(ev);
}
