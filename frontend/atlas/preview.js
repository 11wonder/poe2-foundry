function refreshCustomTagOptions(allTags) {
  const sel = document.getElementById("u-tag");
  const cur = sel.value;
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  sel.innerHTML = `<option value="">${escHtml(t.allOpt)}</option>`;
  const dl = document.getElementById("custom-tag-list");
  dl.innerHTML = "";
  allTags.forEach(t => {
    const o = document.createElement("option"); o.value = t; o.textContent = t; sel.appendChild(o);
    const d = document.createElement("option"); d.value = t; dl.appendChild(d);
  });
  if (allTags.includes(cur)) sel.value = cur;
}

const UNIQUE_HOVER_CACHE = {};
const UNIQUE_HOVER_PENDING = new Set();
let ACTIVE_TOOLTIP_KEY = "";

// Descendants stay open
// while crossing the gap, and are replaced only by a new lookup at that depth.
const previewPanels = [elTooltip];
const previewSkills = new Map();
// Ordinary hover follows the pointer. Alt enables inspection until keyup;
// only an Alt-click inside a panel promotes that inspection to a pin.
let previewMode = "hover";
let lastPointer = null;
let dismissedCard = null;
let previewTimer;
let previewDictionary;
let previewPattern;
let hoveredUnique = null;

function termPattern(names) {
  const words = [...new Set(names)].filter(Boolean)
    .sort((a,b) => b.length - a.length).map(k => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return words.length ? new RegExp("(?<![A-Za-z])(?:" + words.join("|") + ")(?![A-Za-z])", "g") : null;
}

function previewTerms(text, skills = [], exclude = "", detail = false) {
  const line = String(text || "");
  function skillLink(skill) {
    const name = escHtml(skill.name);
    const slug = escAttr(skill.slug);
    if (!detail) return '<span class="skill-hover" data-preview-skill="' + slug + '">' + name + '</span>';
    const icon = skill.icon_web_path ? '<img class="poe-skill-icon" alt="" src="' + escAttr(skill.icon_web_path) + '" />' : "";
    return icon + '<span class="skill-hover" data-skill-slug="' + slug +
      '" onclick="openSkillDetail(this.dataset.skillSlug)">' + name + '</span>';
  }

  // 授予行的尾部是完整技能名。缺少链接时也保留原文，不把其中的机制词单独链接。
  const grant = line.match(/^(\s*(?:Grants? Skill|获得技能|獲得技能)\s*[:：]\s*(?:(?:Level|等级|等級)\s*\d+\s*)?)(.+?)(\s*)$/i);
  if (grant) {
    const [, prefix, name, suffix] = grant;
    const refs = skills.filter(s => s.slug && s.name === name);
    const candidates = refs.length ? refs : SKILL_INDEX.filter(s => s.name === name);
    if (!candidates.length || candidates.some(s => s.slug !== candidates[0].slug)) return escHtml(line);
    return escHtml(prefix) + skillLink(candidates[0]) + escHtml(suffix);
  }

  if (previewDictionary !== HOVER_KEYWORDS) {
    previewDictionary = HOVER_KEYWORDS;
    previewPattern = termPattern(Object.keys(HOVER_KEYWORDS).filter(k => k.length >= 2));
  }
  function keywords(part) {
    if (!previewPattern) return escHtml(part);
    let html = "", start = 0;
    for (const match of part.matchAll(previewPattern)) {
      const word = match[0];
      if (HOVER_KEYWORDS[word].name === exclude) continue;
      html += escHtml(part.slice(start, match.index)) +
        '<span class="kw-hover" data-kw="' + escAttr(word) + '">' + escHtml(word) + '</span>';
      start = match.index + word.length;
    }
    return html + escHtml(part.slice(start));
  }
  // 只在技能名之间的原始文本上匹配机制，避免短词再次切开已生成的链接。
  const refs = skills.filter(s => s.slug && s.name && !SKILL_STOPWORDS.has(s.name) && line.includes(s.name));
  if (!refs.length) return keywords(line);
  let html = "", start = 0;
  for (const match of line.matchAll(termPattern(refs.map(s => s.name)))) {
    html += keywords(line.slice(start, match.index)) + skillLink(refs.find(s => s.name === match[0]));
    start = match.index + match[0].length;
  }
  return html + keywords(line.slice(start));
}

function previewCloseButton() {
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  return '<button type="button" class="preview-close" aria-label="' + escAttr(t.previewClose) + '">×</button>';
}

function previewSkillHtml(sk) {
  const lines = values => (values || []).map(value => previewTerms(value)).join("<br>");
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  return '<div class="tt-skill-hdr">' +
    (sk.icon_web_path ? '<img alt="" src="' + escAttr(sk.icon_web_path) + '">' : '') +
    '<div><div class="tt-skill-name">' + escHtml(sk.name) + '</div><div class="tt-skill-type">' +
    escHtml(sk.type_line || sk.category) + '</div></div></div><div class="tt-skill-body">' +
    [previewTerms(sk.tags), lines(sk.properties), escHtml(sk.requirements),
      previewTerms(sk.description), '<div class="tt-u-mod">' + lines(sk.explicit_mods) + '</div>',
      sk.quality_mods?.length ? escHtml(t.qualityLabel) + lines(sk.quality_mods) : ""]
      .filter(Boolean).join('<div class="tt-u-sep"></div>') + '</div>';
}

function trimPreviews(keep) {
  clearTimeout(previewTimer);
  while (previewPanels.length > keep) previewPanels.pop().remove();
  previewPanels[keep - 1].querySelector(".preview-active")?.classList.remove("preview-active");
}

function holdPreview() {
  if (previewMode !== "hover" || !ACTIVE_TOOLTIP_KEY.startsWith("u:")) return;
  previewMode = "held";
  elTooltip.classList.add("interactive");
  elTooltip.querySelector(".preview-hint").textContent = UI_I18N[ACTIVE_LANG].previewHeld;
  fitPreview(elTooltip, elTooltip.offsetLeft, elTooltip.offsetTop);
}

function dismissPreview() {
  hideTooltip();
  // Avoid immediately reopening the underlying card on a tiny pointer movement.
  if (lastPointer) {
    dismissedCard = document.elementFromPoint(lastPointer.clientX, lastPointer.clientY)?.closest("[data-unique-slug]");
  }
}

function fitPreview(panel, x, y) {
  panel.style.left = Math.max(8, Math.min(x, innerWidth - panel.offsetWidth - 8)) + "px";
  panel.style.top = Math.max(8, Math.min(y, innerHeight - panel.offsetHeight - 8)) + "px";
}

// Capture on the panel so a skill response can replace its header mid-drag.
let previewDrag = null;
let draggedPreview = false;
function endPreviewDrag() {
  if (!previewDrag) return;
  const {panel, id} = previewDrag;
  previewDrag = null;
  panel.classList.remove("dragging");
  if (panel.hasPointerCapture(id)) panel.releasePointerCapture(id);
}
document.addEventListener("pointerdown", e => {
  if (!e.isPrimary || e.button !== 0) return;
  draggedPreview = false;
  const panel = e.target.closest(".item-preview.interactive");
  if (!panel || !e.target.closest(".tt-u-hdr,.tt-kw-hdr,.tt-skill-hdr")) return;
  e.preventDefault();
  clearTimeout(previewTimer);
  const rect = panel.getBoundingClientRect();
  previewDrag = {panel, id:e.pointerId, x:e.clientX, y:e.clientY, left:rect.left, top:rect.top};
  panel.setPointerCapture(e.pointerId);
  panel.classList.add("dragging");
});
document.addEventListener("pointermove", e => {
  if (!previewDrag || e.pointerId !== previewDrag.id) return;
  const {panel, x, y, left, top} = previewDrag;
  const dx = e.clientX - x, dy = e.clientY - y;
  if (!draggedPreview) {
    if (Math.hypot(dx, dy) < 4) return;
    draggedPreview = true;
    panel.classList.add("repositioned");
    for (const card of previewPanels) card.style.zIndex = card === panel ? "10000" : "";
  }
  fitPreview(panel, left + dx, top + dy);
});
for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
  document.addEventListener(type, e => {
    if (previewDrag?.id === e.pointerId) endPreviewDrag();
  });
}

function placeChild(panel, parent, target) {
  if (panel.classList.contains("repositioned")) {
    return fitPreview(panel, panel.offsetLeft, panel.offsetTop);
  }
  const rect = parent.getBoundingClientRect();
  const width = panel.offsetWidth;
  const positions = [rect.right + 8, rect.left - width - 8];
  const free = positions.find(x => x >= 8 && x + width <= innerWidth - 8 &&
    previewPanels.slice(0,-1).every(p => {
      const r = p.getBoundingClientRect();
      return x >= r.right || x + width <= r.left;
    }));
  // On a narrow screen overlap the older card, keeping the active term visible where possible.
  const anchor = target.getBoundingClientRect();
  if (free !== undefined) return fitPreview(panel, free, anchor.top - 36);
  if (anchor.right + width + 16 <= innerWidth) return fitPreview(panel, anchor.right + 8, anchor.top - 36);
  if (anchor.left >= width + 16) return fitPreview(panel, anchor.left - width - 8, anchor.top - 36);
  const above = anchor.top > innerHeight - anchor.bottom;
  const room = (above ? anchor.top : innerHeight - anchor.bottom) - 16;
  panel.style.maxHeight = Math.max(100, room) + "px";
  fitPreview(panel, rect.left, above ? anchor.top - panel.offsetHeight - 8 : anchor.bottom + 8);
}

async function openChildPreview(target, parent, depth) {
  if (!target.isConnected || previewMode === "hover") return;
  trimPreviews(depth);
  target.classList.add("preview-active");
  const panel = document.createElement("div");
  panel.className = "item-preview interactive";
  for (const card of previewPanels) card.style.zIndex = "";
  previewPanels.push(panel);
  document.body.append(panel);
  const render = html => {
    if (!panel.isConnected) return;
    panel.innerHTML = previewCloseButton() + html;
    if (depth === 2) panel.querySelectorAll("[data-kw],[data-preview-skill]").forEach(el => el.replaceWith(el.textContent));
    placeChild(panel, parent, target);
  };
  const slug = target.dataset.previewSkill;
  if (!slug) {
    const kw = HOVER_KEYWORDS[target.dataset.kw];
    render('<div class="tt-kw-hdr">' + escHtml(kw.name) + '</div><div class="tt-kw-body">' +
      previewTerms(kw.description, [], kw.name) + '</div>');
    return;
  }
  const key = ACTIVE_LANG + ":" + slug;
  if (!previewSkills.has(key)) {
    render('<div class="tt-skill-hdr">' + escHtml(target.textContent) + ' …</div>');
    try {
      const res = await fetch(apiUrl("/api/skill/" + encodeURIComponent(slug)));
      const sk = await res.json();
      if (!res.ok || sk.error) throw new Error();
      previewSkills.set(key, sk);
    } catch {
      render('<div class="tt-kw-hdr">' + escHtml(UI_I18N[ACTIVE_LANG].previewError) + '</div>');
      target.classList.remove("preview-active");
      return;
    }
  }
  if (panel.isConnected) render(previewSkillHtml(previewSkills.get(key)));
}

document.addEventListener("mouseover", e => {
  if (previewMode === "hover" || previewDrag) return;
  clearTimeout(previewTimer);
  const parent = e.target.closest(".item-preview");
  const depth = previewPanels.indexOf(parent) + 1;
  const target = e.target.closest("[data-kw],[data-preview-skill]");
  if (!depth || depth >= 3 || !target || target.classList.contains("preview-active")) return;
  previewTimer = setTimeout(() => openChildPreview(target, parent, depth), 110);
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && previewMode !== "hover") {
    e.preventDefault();
    e.stopImmediatePropagation();
    dismissPreview();
  } else if (e.key === "Alt" && !e.repeat && previewMode === "hover" && lastPointer) {
    const {clientX, clientY} = lastPointer;
    const target = document.elementFromPoint(clientX, clientY);
    if (!target?.closest("[data-unique-slug]")) return;
    e.preventDefault();
    dismissedCard = null;
    handlePreviewMove({target, clientX, clientY, altKey:true});
  }
}, true);
document.addEventListener("keyup", e => {
  if (e.key !== "Alt") return;
  if (previewMode === "held" || hoveredUnique?.event.altKey) dismissPreview();
}, true);
window.addEventListener("blur", () => {
  endPreviewDrag();
  lastPointer = null;
  if (previewMode !== "pinned") hideTooltip();
});
document.addEventListener("click", e => {
  const close = e.target.closest(".preview-close");
  if (!close) {
    if (!draggedPreview && previewMode === "held" && e.altKey && e.target.closest(".item-preview")) {
      previewMode = "pinned";
      elTooltip.classList.add("pinned");
      elTooltip.querySelector(".preview-hint").textContent = UI_I18N[ACTIVE_LANG].previewPinned;
      elTooltip.insertAdjacentHTML("afterbegin", previewCloseButton());
    }
    return;
  }
  const depth = previewPanels.indexOf(close.closest(".item-preview"));
  if (depth > 0) trimPreviews(depth);
  else dismissPreview();
});
window.addEventListener("resize", () => {
  if (previewMode === "hover") return hideTooltip();
  fitPreview(elTooltip, elTooltip.offsetLeft, elTooltip.offsetTop);
  for (let i = 1; i < previewPanels.length; i++) {
    const parent = previewPanels[i - 1];
    const target = parent.querySelector(".preview-active");
    if (!target) return trimPreviews(i);
    previewPanels[i].style.maxHeight = "";
    placeChild(previewPanels[i], parent, target);
  }
});

// Older offline databases only contain plain-text stats.
function plainUniqueCard(u) {
  const rows = [];
  const add = (kind, text) => rows.push([kind, [["plain", text]]]);
  const props = u.detailed_properties?.length ? u.detailed_properties : u.properties || [];
  for (const prop of props) add("property", prop);
  for (const [kind, lines] of [["requirements", [u.requirements]], ["implicitMod", u.implicit_mods],
      ["explicitMod", u.explicit_mods], ["FlavourText", [u.flavour_text]]]) {
    if (!lines?.[0]) continue;
    if (rows.length) rows.push(["separator", []]);
    for (const line of lines) add(kind, line);
  }
  if (u.corrupted) add("corrupted", (UI_I18N[ACTIVE_LANG] || UI_I18N.cn).corruptedBadge);
  if (u.english_name) add("english", u.english_name);
  return {title:[u.name, u.base_type || u.item_class], rows};
}

function renderUniqueCard(u, detail = false) {
  const card = u.card || plainUniqueCard(u);
  function token([kind, text, slug]) {
    if (!kind) return escHtml(text);
    if (kind === "br") return "<br>";
    if (kind === "plain") return previewTerms(text, u.granted_skills, "", detail);
    if (kind === "skill") {
      const skill = u.granted_skills?.find(s => s.slug === slug) || SKILL_INDEX.find(s => s.slug === slug);
      const attr = detail ? 'data-skill-slug' : 'data-preview-skill';
      const icon = skill?.icon_web_path ? `<img class="poe-skill-icon" src="${escAttr(skill.icon_web_path)}" alt="">` : "";
      return `${icon}<span class="skill-hover" ${attr}="${escAttr(slug)}" ${detail ? 'onclick="openSkillDetail(this.dataset.skillSlug)"' : ""}>${escHtml(text)}</span>`;
    }
    if (kind === "KeywordPopups") return previewTerms(text, [], "", detail);
    const value = escHtml(text);
    return `<span class="uc-${escAttr(kind)}">${kind === "mod-value" ? value.replaceAll("—", '<span class="uc-dash">—</span>') : value}</span>`;
  }
  return `<div class="unique-card">
    <div class="uc-panel">
      <div class="uc-title ${detail ? "" : "tt-u-hdr"}">${card.title.map(t => `<div>${escHtml(t)}</div>`).join("")}</div>
      <div class="uc-content">${card.rows.map(([kind, parts]) =>
        `<div class="uc-${escAttr(kind)}">${parts.map(token).join("")}</div>`).join("")}</div>
    </div>
    ${u.image_web_path ? `<img class="uc-art" src="${escAttr(u.image_web_path)}" alt="${escAttr(u.name)}">` : ""}
  </div>`;
}

function renderUniqueTooltipHtml(u) {
  const t = UI_I18N[ACTIVE_LANG] || UI_I18N.cn;
  const mod = text => previewTerms(text, u.granted_skills);
  const cultMods = u.cultivated_mods || [];
  const affCount = (u.affinity_mods || []).length;
  const excCount = (u.exclusive_mods || []).length;
  const tags = u.custom_tags || [];
  const extraParts = [];
  if (affCount) extraParts.push(`Affinities Mods (${affCount})`);
  if (excCount) extraParts.push(`Exclusive Mods (${excCount})`);
  return `
    ${renderUniqueCard(u)}
    <div class="tt-u-body">
      ${cultMods.length ? `<div class="tt-u-cult"><div class="tt-u-cult-title">Cultivated</div>${cultMods.map(m => `<div class="tt-u-cult-mod">${mod(m)}</div>`).join("")}</div>` : ""}
      ${extraParts.length ? `<div class="tt-u-extra">+ ${escHtml(extraParts.join(" · "))}</div>` : ""}
      ${tags.length ? `<div style="margin-top:6px">${tags.map(tag => `<span class="tag-pill" style="color:var(--gold);border-color:var(--gold)">${escHtml(tag)}</span>`).join("")}</div>` : ""}
      <div class="tt-u-foot">
        <span class="preview-hint">${escHtml(/Mac/.test(navigator.platform) ? t.previewHold.replace("Alt", "⌥ Option") : t.previewHold)}</span>
      </div>
    </div>`;
}

function showTooltip(html, evt, key = "") {
  if (!key || ACTIVE_TOOLTIP_KEY !== key || elTooltip.style.display === "none") {
    elTooltip.innerHTML = html;
    ACTIVE_TOOLTIP_KEY = key;
  }
  elTooltip.style.display = "block";
  elTooltip.scrollTop = 0;
  moveTooltip(evt);
}
function moveTooltip(evt) {
  if (elTooltip.style.display === "none") return;
  const pad = 14;
  const w = elTooltip.offsetWidth || 340;
  const h = elTooltip.offsetHeight || 180;
  let x = evt.clientX + pad;
  let y = evt.clientY + pad;
  if (x + w > window.innerWidth - 8) x = Math.max(8, evt.clientX - w - pad);
  if (y + h > window.innerHeight - 8) y = Math.max(8, window.innerHeight - h - 8);
  elTooltip.style.left = x + "px";
  elTooltip.style.top = y + "px";
}
function hideTooltip() {
  hoveredUnique = null;
  if (previewMode !== "hover") {
    endPreviewDrag();
    trimPreviews(1);
    previewMode = "hover";
    elTooltip.classList.remove("interactive", "pinned", "repositioned");
    elTooltip.style.zIndex = "";
  }
  elTooltip.style.display = "none";
  ACTIVE_TOOLTIP_KEY = "";
}

function showUniquePreview(u, e, key) {
  if (ACTIVE_TOOLTIP_KEY === key) moveTooltip(e);
  else showTooltip(renderUniqueTooltipHtml(u), e, key);
  hoveredUnique = null;
  if (e.altKey) holdPreview();
}

document.addEventListener("scroll", e => {
  if (previewMode === "hover" && e.target !== elTooltip) hideTooltip();
}, true);
document.addEventListener("mouseleave", () => {
  lastPointer = dismissedCard = null;
  if (previewMode === "hover") hideTooltip();
});
document.addEventListener("mousemove", handlePreviewMove);
function handlePreviewMove(e) {
  lastPointer = {clientX:e.clientX, clientY:e.clientY};
  if (previewMode !== "hover") return;
  if (dismissedCard && dismissedCard === e.target.closest("[data-unique-slug]") && !e.altKey) return;
  dismissedCard = null;
  hoveredUnique = null;
  // 1. 机制关键词悬浮解释
  const kwEl = e.target.closest("[data-kw]");
  if (kwEl) {
    const kw = HOVER_KEYWORDS[kwEl.dataset.kw];
    if (kw) {
      showTooltip(`<div class="tt-kw-hdr">${escHtml(kw.name)}</div><div class="tt-kw-body">${escHtml(kw.description)}</div>`, e, "kw:" + kwEl.dataset.kw);
      return;
    }
  }
  // 2. 暗金装备卡片 / 聊天内暗金链接悬浮完整详情
  const uEl = e.target.closest("[data-unique-slug]");
  if (uEl) {
    const slug = uEl.dataset.uniqueSlug;
    const cacheKey = ACTIVE_LANG + ":" + slug;
    const cached = UNIQUE_HOVER_CACHE[cacheKey];
    if (cached) {
      showUniquePreview(cached, e, "u:" + cacheKey);
      return;
    }
    hideTooltip();
    hoveredUnique = { cacheKey, event:e };
    if (slug && !UNIQUE_HOVER_PENDING.has(cacheKey)) {
      UNIQUE_HOVER_PENDING.add(cacheKey);
      const reqLang = ACTIVE_LANG;
      fetch(apiUrl("/api/unique/" + encodeURIComponent(slug)))
        .then(r => r.json())
        .then(u => {
          if (u && !u.error) {
            UNIQUE_HOVER_CACHE[cacheKey] = u;
            if (previewMode === "hover" && hoveredUnique?.cacheKey === cacheKey && reqLang === ACTIVE_LANG) {
              showUniquePreview(u, hoveredUnique.event, "u:" + cacheKey);
            }
          }
        })
        .catch(() => {})
        .finally(() => UNIQUE_HOVER_PENDING.delete(cacheKey));
    }
    return;
  }
  hideTooltip();
}
