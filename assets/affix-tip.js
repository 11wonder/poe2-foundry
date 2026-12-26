// PR1: read-only equipment details. This module deliberately has no build-center,
// editing, language-global, or item-map dependencies; callers pass the item data.
(() => {
  'use strict';

  const tip = document.createElement('section');
  const detail = document.createElement('aside');
  tip.id = 'affix-tip';
  detail.id = 'affix-source';
  tip.hidden = detail.hidden = true;
  tip.setAttribute('role', 'dialog');
  tip.setAttribute('aria-modal', 'false');
  tip.setAttribute('aria-labelledby', 'affix-tip-title');
  detail.setAttribute('role', 'dialog');
  detail.setAttribute('aria-modal', 'false');
  detail.setAttribute('aria-labelledby', 'affix-source-title');
  document.body.append(tip, detail);

  let anchor = null;
  let locked = false;
  let held = false;
  let english = false;
  let active = null;
  let buttons = [];
  let leaveTimer = 0;
  let detailTimer = 0;

  const t = (zh, en) => english ? en : zh;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
  const escAttr = esc;
  const list = value => Array.isArray(value) ? value : [];
  const clamp = (value, capacity, gutter = 6) => Math.max(gutter, Math.min(value, Math.max(gutter, capacity - gutter)));

  function safeIcon(src) {
    // Only same-origin, local static assets are accepted. Missing or remote
    // pictures deliberately fall back to readable source text.
    if (typeof src !== 'string' || !/^\/(?:assets|crafting-images|skill-icons)\/[\w./~-]+$/.test(src)) return '';
    if (src.split('/').includes('..')) return '';
    return `<img src="${escAttr(src)}" alt="" loading="lazy">`;
  }

  function sourceName(source) {
    return source?.name || source?.en || t('未知来源', 'Unknown source');
  }

  function typeName(kind) {
    const key = String(kind || '').toLowerCase().replace(/[ _-]/g, '');
    const names = {
      r: t('镶嵌物', 'Socketable'),
      c: t('工艺词缀', 'Crafted'),
      d: t('亵渎', 'Desecrated'),
      v: t('腐化', 'Corruption'),
      rune: t('符文', 'Rune'),
      uniquerune: t('独特符文', 'Unique rune'),
      soulcore: t('灵魂核心', 'Soul core'),
      idol: t('神像', 'Idol'),
      abyssaleye: t('深渊之眼', 'Abyssal eye'),
      congealedmist: t('凝结之雾', 'Congealed mist'),
      essence: t('精华', 'Essence'),
      perfectessence: t('完美精华', 'Perfect essence'),
    };
    return names[key] || String(kind || '');
  }

  function colon() {
    return t('：', ': ');
  }

  function place(el, rect, dy = 0) {
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    let left = rect.left - width - 8;
    if (left < 6) left = rect.right + 8;
    if (left + width > innerWidth - 6) left = clamp(left, innerWidth - width);
    el.style.left = `${left}px`;
    el.style.top = `${clamp(rect.top + rect.height / 2 + dy - height / 2, innerHeight - height)}px`;
  }

  function placeBeside(el, preferredRect, fallbackRect) {
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    let left = preferredRect.right + 8;
    if (left + width > innerWidth - 6) left = preferredRect.left - width - 8;
    if (left < 6) left = clamp(fallbackRect.left, innerWidth - width);
    let top = preferredRect.top + preferredRect.height / 2 - height / 2;
    if (top + height > innerHeight - 6 && preferredRect.top - height - 8 >= 6) top = preferredRect.top - height - 8;
    el.style.left = `${left}px`;
    el.style.top = `${clamp(top, innerHeight - height)}px`;
  }

  function clearDetail() {
    clearTimeout(detailTimer);
    if (active) active.classList.remove('viewing');
    active = null;
    held = false;
    detail.hidden = true;
  }

  function close() {
    clearTimeout(leaveTimer);
    clearDetail();
    anchor = null;
    locked = false;
    buttons = [];
    tip.hidden = true;
  }

  function pin(value) {
    locked = Boolean(value);
    const button = tip.querySelector('[data-pin]');
    if (!button) return;
    button.textContent = locked ? t('已固定', 'Pinned') : t('固定', 'Pin');
    button.setAttribute('aria-pressed', String(locked));
    button.setAttribute('aria-label', locked
      ? t('取消固定装备详情', 'Unpin equipment details')
      : t('固定装备详情', 'Pin equipment details'));
  }

  function isInside(el, target) {
    return Boolean(el && target && (el === target || el.contains(target)));
  }

  function leave(event) {
    clearTimeout(leaveTimer);
    if (event?.relatedTarget && (isInside(tip, event.relatedTarget) || isInside(detail, event.relatedTarget) || isInside(anchor, event.relatedTarget))) return;
    leaveTimer = setTimeout(() => {
      if (!locked && !tip.matches(':hover') && !detail.matches(':hover') && !anchor?.matches(':hover')) close();
    }, 280);
  }

  function action(data, body, label, className) {
    const index = buttons.push(data) - 1;
    return `<button type="button" class="${className}" aria-label="${escAttr(label)}" data-info="${index}">${body}</button>`;
  }

  const fieldNames = {
    granted_skills: () => t('授予技能', 'Granted skills'),
    rune_mods: () => t('镶嵌词缀', 'Socketable modifiers'),
    enchants: () => t('附魔', 'Enchantments'),
    implicits: () => t('隐含词缀', 'Implicit modifiers'),
    desecrated: () => t('亵渎词缀', 'Desecrated modifiers'),
    explicits: () => t('显式词缀', 'Explicit modifiers'),
  };

  function fieldName(field) {
    return fieldNames[field] ? fieldNames[field]() : field;
  }

  function group(lines, meta, field) {
    if (!list(lines).length) return '';
    const heading = `<div class="at-block-title">${esc(fieldName(field))}</div>`;
    if (field === 'granted_skills') {
      return `<div class="at-block granted_skills" aria-label="${escAttr(fieldName(field))}">${heading}${lines.map((line, index) => {
        const gem = meta?.[index];
        return gem
          ? action({ gem }, `${safeIcon(gem.icon)}<span>${esc(line)}</span>`, `${t('查看技能', 'View skill')}${colon()}${line}`, 'at-grant')
          : `<div>${esc(line)}</div>`;
      }).join('')}</div>`;
    }

    const rows = lines.map((line, index) => {
      const mod = meta?.[index];
      if (mod?.group != null && mod.group !== index) return '';
      const indices = mod?.group == null
        ? [index]
        : list(meta).flatMap((row, other) => row?.group === index ? [other] : []);
      const rolls = indices.flatMap(other => list(meta?.[other]?.rolls));
      const tier = mod?.tier || (field === 'rune_mods' ? 'R' : field === 'desecrated' ? 'D' : '');
      const bars = rolls.map(roll => {
        const pct = Math.max(0, Math.min(100, Number(roll.pct) || 0));
        return `<i style="--roll:${pct}%" class="${pct === 100 ? 'max' : ''}"></i>`;
      }).join('');
      const modLabel = [typeName(tier), mod?.pattern].filter(Boolean).join(' · ') || fieldName(field);
      const left = mod
        ? action({ ...mod, rolls }, `<b>${esc(tier) || '·'}</b>${bars}`, modLabel, 'at-tier')
        : `<span class="at-tier">${esc(tier)}</span>`;
      const sources = list(mod?.sources).map(source => {
        const name = sourceName(source);
        const image = safeIcon(source.icon);
        const body = image || `<span class="at-source-text">${esc(name)}</span>`;
        return action({ source, mod }, body, `${t('查看来源', 'View source')}${colon()}${name}`, `at-icon${image ? '' : ' is-text'}`);
      }).join('');
      return `<div class="at-row" data-tier="${escAttr(tier)}">${left}<div class="at-lines">${indices.map(other => `<div>${esc(lines[other])}</div>`).join('')}</div><div class="at-icons">${sources}</div></div>`;
    }).join('');
    return `<div class="at-block ${field}" aria-label="${escAttr(fieldName(field))}">${heading}${rows}</div>`;
  }

  function sourceGuide(source) {
    const kind = String(source?.type || '').toLowerCase().replace(/[ _-]/g, '');
    if (kind === 'essence') return t('将魔法物品升级为稀有物品，并保证获得对应类型的词缀。', 'Upgrades a magic item to rare and guarantees a modifier of this type.');
    if (kind === 'perfectessence') {
      if (!english && String(source?.description || '').startsWith('Removes a random modifier')) return t('从稀有物品上移除一条随机词缀，再添加一条指定类型的词缀。', 'Removes a random modifier from a rare item, then adds a modifier of this type.');
      return t('特殊工艺词缀，效果取决于物品类别。', 'A special crafting modifier whose effects depend on the item class.');
    }
    if (kind === 'desecrated') return t('用于亵渎此装备类别；揭示结果不保证出现这条词缀。', 'Desecrates equipment in this class; this outcome is not guaranteed.');
    if (kind === 'soulcore') return t('嵌入对应类别的灵魂核心插槽后生效。', 'Socket into a compatible soul core socket.');
    if (kind === 'idol') return t('放入对应类别的神像插槽后生效。', 'Place in a compatible idol socket.');
    if (kind === 'abyssaleye') return t('放入对应类别的深渊之眼插槽后生效。', 'Place in a compatible abyssal eye socket.');
    if (kind === 'congealedmist') return t('放入对应类别的凝结之雾插槽后生效。', 'Place in a compatible congealed mist socket.');
    if (['rune', 'uniquerune'].includes(kind)) return t('镶入对应类别的装备插槽后生效。', 'Socket into a compatible equipment slot.');
    if (['corrupted', 'corruptionupgrade'].includes(kind)) return t('由装备腐化产生的隐含词缀。', 'An implicit modifier granted by corrupting equipment.');
    if (kind === 'bonded') return t('来自带有绑定词缀的装备。', 'A modifier from equipment with bonded affixes.');
    if (kind === 'normal') return t('普通词缀，可来自对应类别的掉落装备。', 'A regular modifier that can drop on equipment in this category.');
    return t('此来源可用于对应类别的装备。', 'This source can be used on equipment in the matching category.');
  }

  function skillStats(hover) {
    return list(hover.lv_headers).map((label, index) => {
      if (!index || !hover.lv_row?.[index] || /require|需求|力量|智慧|敏捷|^(str|dex|int)(ength|terity|elligence)?$/i.test(label)) return '';
      const pattern = /\d+(?:\.\d+)?(?:\s*[-—–]\s*\d+(?:\.\d+)?)?/;
      const range = /\d\s*[-—–]\s*\d/.test(label);
      const raw = String(hover.lv_row[index]);
      const value = range ? raw.replace(/^(\d+(?:\.\d+)?),\s+(\d+(?:\.\d+)?)$/, '$1 – $2') : raw;
      const match = label.match(pattern);
      if (!match || pattern.test(label.slice(match.index + match[0].length))) return `<div>${esc(label)}${colon()}<b>${esc(value)}</b></div>`;
      return `<div>${esc(label.slice(0, match.index))} <b>${esc(value)}</b> ${esc(label.slice(match.index + match[0].length))}</div>`;
    }).join('');
  }

  function inspect(button, persist = false) {
    if (held && !persist) return;
    clearDetail();
    clearTimeout(leaveTimer);
    const entry = buttons[Number(button.dataset.info)];
    if (!entry) return;
    active = button;
    button.classList.add('viewing');
    const source = entry.source;
    const mod = entry.mod || entry;
    const gem = entry.gem;
    const title = gem
      ? `${gem.name || t('未知技能', 'Unknown skill')} · Lv.${gem.level ?? '?'}`
      : source ? sourceName(source) : [typeName(mod.tier), mod.side, mod.name].filter(Boolean).join(' · ') || fieldName('explicits');
    let body = '';

    if (gem) {
      const hover = gem.hover || {};
      const stats = skillStats(hover);
      const props = list(hover.properties).filter(line => !/^\s*(等级|level)\s*[:：]/i.test(line));
      const mods = list(hover.explicit_mods).filter(line => !stats || !/[（(]\d+\s*[-—–]/.test(line));
      body = `<div class="at-gem">${safeIcon(gem.icon)}<div>${esc(list(hover.tags).join(' · ') || t('装备授予技能', 'Item-granted skill'))}</div></div>` +
        (props.length ? `<small>${props.map(esc).join(' · ')}</small>` : '') +
        `<p>${esc(hover.description || t('技能图鉴未提供说明。', 'No skill description is available.'))}</p>` +
        (stats ? `<div class="at-effect">${stats}</div>` : '') +
        mods.map(line => `<p>${esc(line)}</p>`).join('') +
        `<small>${t('装备授予 · 技能图鉴数值，未计角色加成', 'Item-granted · skill atlas values before character modifiers')}</small>`;
    } else if (source) {
      body += `<small>${source.confirmed ? t('已在装备上确认', 'Confirmed on this item') : t('可用来源 · 非制作记录', 'Possible source · not craft history')}</small>`;
      if (source.en && source.en !== source.name) body += `<div class="at-en">${esc(source.en)}</div>`;
      body += `<p>${esc(source.category || t('来源类别未提供', 'Source category unavailable'))}${source.level != null && source.level !== '' ? ` · ${t('词缀等级', 'Mod level')} ${esc(source.level)}` : ''}</p>`;
      const effects = list(source.effects);
      body += effects.length ? `<div class="at-effect">${effects.map(esc).join('<br>')}</div>` : '';
      body += `<p>${esc(sourceGuide(source))}</p>`;
      // Backend craft descriptions are Chinese source text. In English mode use
      // an explicit English field when available rather than leaking Chinese UI.
      const description = english ? source.description_en : source.description;
      if (description) body += `<div class="at-desc">${esc(description)}</div>`;
      body += safeIcon(source.icon);
    } else {
      body += `<small>${t('本地词缀库匹配', 'Local database match')}${mod.level != null && mod.level !== '' ? ` · ${t('词缀等级', 'Mod level')} ${esc(mod.level)}` : ''}</small>`;
      if (mod.pattern) body += `<div class="at-effect">${esc(mod.pattern)}</div>`;
      for (const roll of list(mod.rolls)) {
        const bounds = roll.low != null && roll.high != null ? `<span>${esc(roll.low)} – ${esc(roll.high)}</span>` : '';
        body += `<p>${esc(roll.value ?? '')}　${bounds}　<b>${esc(roll.pct ?? '')}%</b></p>`;
      }
      if (!list(mod.rolls).length) body += `<p>${t('固定数值', 'Fixed value')}</p>`;
    }

    detail.innerHTML = `<header><strong id="affix-source-title">${esc(title)}</strong><button data-dismiss type="button" aria-label="${t('关闭来源详情', 'Close source details')}">×</button></header>${body}`;
    detail.hidden = false;
    detail.scrollTop = 0;
    held = persist;
    if (persist) pin(true);
    const tipRect = tip.getBoundingClientRect();
    const buttonRect = button.getBoundingClientRect();
    placeBeside(detail, tipRect, buttonRect);
  }

  function render(item, target) {
    const rarity = String(item.rarity || '').toLowerCase();
    const unique = ['unique', '暗金', '传奇', '傳奇'].includes(rarity);
    const name = (unique && (english ? item.name_en : '') || item.name) || item.db_name || item.name || item.base_type || t('未命名装备', 'Unnamed equipment');
    const base = (english && item.base_type_en) || item.base_type;
    const panel = item.panel || {};
    const requirements = list(panel.requirements);
    const props = list(panel.stats).map(stat => {
      const note = stat.origin === 'base' ? t('底材', 'Base') : stat.origin === 'estimate' ? t('推算', 'Estimated') : '';
      return `<div>${esc(stat.label)}${colon()}<b>${esc(stat.value)}</b>${note ? ` <em>${note}</em>` : ''}</div>`;
    }).join('');
    const text = `<div class="at-stats">${panel.category ? `<div>${esc(panel.category)}</div>` : ''}${props}${item.ilvl ? `<div>${t('物品等级', 'Item level')}${colon()}<b>${esc(item.ilvl)}</b></div>` : ''}</div>` +
      (requirements.length ? `<div class="at-req">${requirements.every(req => req.origin === 'base') ? t('底材需求', 'Base requirements') : t('需求', 'Requires')}${colon()}${requirements.map(req => {
        const label = String(req.label || '');
        if (/^(等级|level)$/i.test(label)) return `${esc(english ? 'Level' : '等级')} <b>${esc(req.value)}</b>`;
        return `<b>${esc(req.value)}</b> ${esc(label)}`;
      }).join('　')}</div>` : '');
    const fields = ['granted_skills', 'rune_mods', 'enchants', 'implicits', 'desecrated', 'explicits'];
    const blocks = fields.map(field => group(
      item[field] || (field === 'explicits' ? item.mods : null),
      field === 'granted_skills' ? item.skill_details : item.affix_details?.[field],
      field,
    )).join('');
    tip.dataset.rarity = rarity;
    tip.innerHTML = `<header><strong id="affix-tip-title">${esc(name)}${base && base !== name ? `<br><span class="at-base">${esc(base)}</span>` : ''}</strong><button data-pin type="button"></button><button data-close type="button" aria-label="${t('关闭装备详情', 'Close equipment details')}">×</button></header>${text}${blocks}${item.corrupted ? `<p>${t('已腐化', 'Corrupted')}</p>` : ''}<footer>${buttons.length ? `<span class="at-hover-hint">${t('悬停查看详情 · 点击固定', 'Hover for details · click to pin')}</span><span class="at-touch-hint">${t('点击来源查看详情 · 再次点击装备关闭', 'Tap a source for details · tap the item again to close')}</span>` : ''}</footer>`;
    tip.hidden = false;
    tip.scrollTop = 0;
    pin(false);
    const rect = target?.getBoundingClientRect?.() || { left: innerWidth / 2, right: innerWidth / 2, top: innerHeight / 2, height: 0 };
    place(tip, rect);
  }

  function show(event, item, isEnglish = false) {
    if (locked || !item || typeof item !== 'object') return;
    const target = event?.currentTarget || event?.target || null;
    if (target === anchor && !tip.hidden) {
      clearTimeout(leaveTimer);
      return;
    }
    close();
    anchor = target;
    english = Boolean(isEnglish);
    render(item, target);
  }

  function toggle(event, item, isEnglish = false) {
    if (!item || typeof item !== 'object') return false;
    const target = event?.currentTarget || event?.target || null;
    if (!tip.hidden && anchor === target) {
      close();
      return false;
    }
    // A pinned card can still be replaced by an explicit click/tap/Enter on a
    // different item, but ordinary hover show() remains non-disruptive.
    close();
    anchor = target;
    english = Boolean(isEnglish);
    render(item, target);
    pin(true);
    return true;
  }

  tip.onpointerenter = detail.onpointerenter = () => {
    clearTimeout(leaveTimer);
    clearTimeout(detailTimer);
  };
  tip.onpointerleave = detail.onpointerleave = leave;
  tip.onpointerover = tip.onfocusin = event => {
    const button = event.target.closest?.('[data-info]');
    if (button && isInside(tip, button)) {
      clearTimeout(detailTimer);
      if (active !== button) inspect(button);
    }
  };
  tip.onpointerout = event => {
    if (!held && event.target.closest?.('[data-info]') && !isInside(active, event.relatedTarget)) detailTimer = setTimeout(clearDetail, 240);
  };
  tip.onfocusout = event => {
    if (held || !active || isInside(detail, event.relatedTarget)) return;
    const next = event.relatedTarget?.closest?.('[data-info]');
    if (next && isInside(tip, next)) return;
    detailTimer = setTimeout(clearDetail, 180);
  };
  tip.onclick = event => {
    const button = event.target.closest?.('[data-info]');
    if (button && isInside(tip, button)) {
      if (held && active === button) clearDetail();
      else inspect(button, true);
    } else if (event.target.closest?.('[data-pin]')) {
      pin(!locked);
      if (!locked) clearDetail();
    } else if (event.target.closest?.('[data-close]')) {
      close();
    }
  };
  detail.onclick = event => {
    if (event.target.closest?.('[data-dismiss]')) clearDetail();
  };
  document.addEventListener('pointerdown', event => {
    if (!tip.hidden && !isInside(tip, event.target) && !isInside(detail, event.target) && !isInside(anchor, event.target)) close();
  }, true);
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || tip.hidden) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!detail.hidden) clearDetail();
    else close();
  }, true);
  window.addEventListener('resize', close);

  window.AffixTip = { show, toggle, close, leave, pinned: () => locked };
})();
