const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../assets/affix-tip.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '../assets/affix-tip.css'), 'utf8');

class Element {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
    this.attributes = new Map();
    this.dataset = {};
    this.style = {};
    this.children = [];
    this.parentNode = null;
    this.hidden = false;
    this.hovered = false;
    this.textContent = '';
    this.offsetWidth = 320;
    this.offsetHeight = 180;
    this.scrollTop = 0;
    this.rect = { left: 400, right: 440, top: 200, height: 40 };
    this.classes = new Set();
    this.classList = {
      add: (...names) => names.forEach(name => this.classes.add(name)),
      remove: (...names) => names.forEach(name => this.classes.delete(name)),
      contains: name => this.classes.has(name),
    };
    this._innerHTML = '';
    this.buttons = [];
  }

  set innerHTML(value) {
    this._innerHTML = String(value);
    this.buttons = [];
    for (const match of this._innerHTML.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) {
      const button = new Element('button');
      button.parentNode = this;
      button.textContent = match[2].replace(/<[^>]*>/g, '');
      for (const attr of match[1].matchAll(/([:\w-]+)="([^"]*)"/g)) {
        button.setAttribute(attr[1], attr[2]);
      }
      for (const attr of match[1].matchAll(/\s(data-[\w-]+)(?=\s|$)/g)) button.setAttribute(attr[1], '');
      this.buttons.push(button);
    }
  }

  get innerHTML() {
    return this._innerHTML;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
    if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, char) => char.toUpperCase())] = String(value);
    if (name === 'class') String(value).split(/\s+/).filter(Boolean).forEach(item => this.classes.add(item));
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }

  append(...nodes) {
    for (const node of nodes) {
      node.parentNode = this;
      this.children.push(node);
    }
  }

  contains(target) {
    for (let node = target; node; node = node.parentNode) if (node === this) return true;
    return false;
  }

  closest(selector) {
    const match = selector.match(/^\[data-([\w-]+)\]$/);
    if (!match) return null;
    const key = match[1].replace(/-([a-z])/g, (_, char) => char.toUpperCase());
    for (let node = this; node; node = node.parentNode) if (node.dataset?.[key] !== undefined) return node;
    return null;
  }

  querySelector(selector) {
    const match = selector.match(/^\[data-([\w-]+)\]$/);
    return match ? this.buttons.find(button => button.closest(selector)) || null : null;
  }

  matches(selector) {
    return selector === ':hover' && this.hovered;
  }

  getBoundingClientRect() {
    return this.rect;
  }
}

function fixture() {
  let now = 0;
  let sequence = 0;
  const timers = new Map();
  const listeners = new Map();
  const body = new Element('body');
  const document = {
    body,
    createElement: tag => new Element(tag),
    addEventListener(type, callback) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(callback);
    },
    dispatch(type, event) {
      for (const callback of listeners.get(type) || []) callback(event);
    },
  };
  const window = new Element('window');
  window.addEventListener = () => {};
  const context = {
    document,
    window,
    innerWidth: 1024,
    innerHeight: 768,
    setTimeout(callback, delay) {
      const id = ++sequence;
      timers.set(id, { callback, at: now + delay });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  };
  vm.runInNewContext(source, context, { filename: 'affix-tip.js' });
  const tip = body.children.find(node => node.id === 'affix-tip');
  const detail = body.children.find(node => node.id === 'affix-source');
  const anchor = new Element('button');
  const item = {
    rarity: 'Rare',
    name: '<Arc & Veil>',
    base_type: '三重冠',
    base_type_en: 'Spiked Tiara',
    ilvl: 82,
    corrupted: true,
    panel: {
      category: 'Helmet',
      requirements: [{ label: 'Level', value: 62, origin: 'item' }, { label: 'Strength', value: 45, origin: 'base' }],
      stats: [{ label: 'Energy Shield', value: 497, origin: 'estimate' }],
    },
    granted_skills: ['Level 20 Fireball'],
    rune_mods: ['+1 to Level of all Fire Skills'],
    skill_details: [{
      name: 'Fireball', level: 20, icon: '/skill-icons/fireball.png',
      hover: {
        tags: ['Fire', 'Spell'], description: 'Hurls a fiery projectile.',
        lv_headers: ['Level', 'Cast Time', '20% increased Spell Damage'],
        lv_row: [20, '0.80', '20% increased Spell Damage'],
        properties: ['Mana Cost: 10'], explicit_mods: [],
      },
    }],
    explicits: ['+20 to Intelligence', '10% increased Fire Damage'],
    affix_details: {
      rune_mods: [{
        tier: 'R', pattern: '+1 to Level of all Fire Skills', rolls: [],
        sources: [{ name: 'Iron Rune', en: 'Iron Rune', type: 'Rune', category: 'Socketable', level: 1, effects: ['+1 to Level of all Fire Skills'], confirmed: true, icon: '/crafting-images/iron.png' }],
      }],
      explicits: [
        {
          tier: 'T2', group: 0, pattern: '+# to Intelligence', rolls: [{ value: 20, low: 10, high: 30, pct: 50 }],
          sources: [{ name: '<Essence & Thing>', en: 'Essence & Thing', type: 'essence', category: 'Helmet', level: 3, effects: ['+20 to Intelligence'], confirmed: false, icon: '', description: '中文工艺原文' }],
        },
        {
          tier: 'T1', group: 0, pattern: '#% increased Fire Damage', rolls: [{ value: 10, low: 5, high: 15, pct: 50 }],
          sources: [{ name: 'Iron Rune', en: 'Iron Rune', type: 'Rune', category: 'Socketable', level: 1, effects: ['10% increased Fire Damage'], confirmed: true, icon: '/crafting-images/iron.png' }],
        },
      ],
    },
  };
  return {
    api: window.AffixTip, tip, detail, anchor, item, document, window,
    tick(delay) {
      now += delay;
      for (const [id, timer] of [...timers]) {
        if (timer.at <= now) {
          timers.delete(id);
          timer.callback();
        }
      }
    },
  };
}

function show(f, english = false) {
  f.api.show({ currentTarget: f.anchor, target: f.anchor }, f.item, english);
}

function sourceButton(f, index = 0) {
  return f.tip.buttons.filter(button => button.classList.contains('at-icon'))[index];
}

test('exports the PR1 API without build-center globals or edit branches', () => {
  const f = fixture();
  assert.deepEqual(Object.keys(f.api).sort(), ['close', 'leave', 'pinned', 'show', 'toggle']);
  assert.doesNotMatch(source, /CardLive|__BD_ITEMS_MAP|ACTIVE_LANG|liveSlot|data-affix-edit/);
});

test('keeps the v030 visual structure and a text fallback with an accessible source name', () => {
  assert.match(css, /header\{display:flex/);
  assert.match(css, /width:min\(307px,calc\(100vw - 12px\)\)/);
  assert.match(css, /grid-template-columns:44px minmax\(0,1fr\) 75px/);
  assert.match(css, /@media\(max-width:470px\)/);
  assert.doesNotMatch(css, /at-block-title|at-touch-hint|at-base|pointer:coarse/);

  const f = fixture();
  show(f);
  assert.equal(f.tip.hidden, false);
  assert.match(f.tip.innerHTML, /class="at-block granted_skills"/);
  assert.match(f.tip.innerHTML, /class="at-block explicits"/);
  assert.doesNotMatch(f.tip.innerHTML, /at-block-title|授予技能|显式词缀/);
  assert.match(f.tip.innerHTML, /已腐化/);
  assert.match(f.tip.innerHTML, /&lt;Arc &amp; Veil&gt;/);
  const essence = f.tip.buttons.find(button => button.classList.contains('at-icon') && button.getAttribute('aria-label').includes('Essence'));
  assert.equal(essence.textContent, '&lt;');
  assert.match(essence.getAttribute('aria-label'), /Essence &amp; Thing/);
  assert.doesNotMatch(f.tip.innerHTML, /<Essence/);
  assert.equal(f.tip.querySelector('[data-pin]').textContent, '固定');
  assert.equal(f.tip.querySelector('[data-pin]').getAttribute('aria-pressed'), 'false');
  assert.equal((f.tip.innerHTML.match(/at-row/g) || []).length, 2);
  assert.match(f.tip.innerHTML, /\+20 to Intelligence/);
  assert.match(f.tip.innerHTML, /10% increased Fire Damage/);
  f.tip.onpointerover({ target: essence });
  assert.match(f.detail.innerHTML, /<details class="at-desc"><summary>查看工艺原文与适用范围<\/summary>/);
});

test('renders complete English labels and English source guidance without Chinese craft text', () => {
  const f = fixture();
  show(f, true);
  assert.match(f.tip.innerHTML, /class="at-block granted_skills"/);
  assert.match(f.tip.innerHTML, /class="at-block explicits"/);
  assert.doesNotMatch(f.tip.innerHTML, /Granted skills|Explicit modifiers|at-block-title/);
  assert.match(f.tip.innerHTML, /Item level: /);
  assert.match(f.tip.innerHTML, /Requires: /);
  assert.match(f.tip.innerHTML, /Estimated/);
  assert.equal(f.tip.querySelector('[data-pin]').textContent, 'Pin');
  const essence = f.tip.buttons.find(button => button.classList.contains('at-icon') && button.getAttribute('aria-label').includes('Essence'));
  f.tip.onpointerover({ target: essence });
  assert.equal(f.detail.hidden, false);
  assert.match(f.detail.innerHTML, /Possible source · not craft history/);
  assert.match(f.detail.innerHTML, /Upgrade a magic item to rare/);
  assert.match(f.detail.innerHTML, /Mod level 3/);
  assert.doesNotMatch(f.detail.innerHTML, /中文工艺原文|可用来源|词缀等级/);
});

test('source hover is transient, click pins both layers, and Escape closes one layer at a time', () => {
  const f = fixture();
  show(f, true);
  const button = sourceButton(f);
  f.tip.onpointerover({ target: button });
  assert.equal(f.api.pinned(), false);
  assert.equal(button.classList.contains('viewing'), true);
  f.tip.onclick({ target: button });
  assert.equal(f.api.pinned(), true);
  assert.equal(f.detail.hidden, false);
  f.document.dispatch('keydown', { key: 'Escape', preventDefault() {}, stopImmediatePropagation() {} });
  assert.equal(f.detail.hidden, true);
  assert.equal(f.tip.hidden, false);
  assert.equal(f.api.pinned(), true);
  f.document.dispatch('keydown', { key: 'Escape', preventDefault() {}, stopImmediatePropagation() {} });
  assert.equal(f.tip.hidden, true);
  assert.equal(f.api.pinned(), false);
});

test('toggle supports pinned replacement, same-item dismissal, and event.target integration', () => {
  const f = fixture();
  assert.equal(f.api.toggle({ target: f.anchor }, f.item, true), true);
  assert.equal(f.api.pinned(), true);
  show(f); // Locked hover must not replace the pinned card.
  assert.match(f.tip.innerHTML, /class="at-block explicits"/);
  const other = new Element('button');
  assert.equal(f.api.toggle({ currentTarget: other }, { rarity: 'Magic', name: 'Other' }, false), true);
  assert.match(f.tip.innerHTML, /Other/);
  assert.equal(f.api.pinned(), true);
  assert.equal(f.api.toggle({ currentTarget: other }, f.item, false), false);
  assert.equal(f.tip.hidden, true);
});

test('restores the unique-atlas footer action without making it a hard dependency', () => {
  const f = fixture();
  const calls = [];
  f.window.bdJumpUnique = slug => calls.push(slug);
  f.item.db_slug = 'test-unique';
  show(f, true);
  const atlas = f.tip.querySelector('[data-atlas]');
  assert.ok(atlas);
  assert.match(atlas.textContent, /Unique details/);
  atlas.onclick();
  assert.deepEqual(calls, ['test-unique']);
  assert.equal(f.tip.hidden, true);
});

test('keyboard focus keeps source details while moving into them and dismisses on focus exit', () => {
  const f = fixture();
  show(f, true);
  const button = sourceButton(f);
  f.tip.onfocusin({ target: button });
  assert.equal(f.detail.hidden, false);
  f.tip.onfocusout({ relatedTarget: f.tip.querySelector('[data-pin]') });
  f.tick(180);
  assert.equal(f.detail.hidden, true);
  assert.equal(f.tip.hidden, false);

  f.tip.onfocusin({ target: button });
  f.tip.onfocusout({ relatedTarget: f.detail.querySelector('[data-dismiss]') });
  f.tick(180);
  assert.equal(f.detail.hidden, false);
});

test('leave waits for the pointer and never dismisses a pinned card', () => {
  const f = fixture();
  show(f);
  f.api.leave();
  f.tick(279);
  assert.equal(f.tip.hidden, false);
  f.tick(1);
  assert.equal(f.tip.hidden, true);

  show(f);
  f.anchor.hovered = true;
  f.api.leave();
  f.tick(281);
  assert.equal(f.tip.hidden, false);
  f.api.close();

  f.api.toggle({ currentTarget: f.anchor }, f.item, false);
  f.api.leave();
  f.tick(1000);
  assert.equal(f.tip.hidden, false);
});

test('outside pointer closes the card, while pin and source-dismiss controls remain independent', () => {
  const f = fixture();
  show(f);
  f.tip.querySelector('[data-pin]');
  f.tip.onclick({ target: f.tip.querySelector('[data-pin]') });
  assert.equal(f.api.pinned(), true);
  f.tip.onclick({ target: f.tip.querySelector('[data-pin]') });
  assert.equal(f.api.pinned(), false);
  f.tip.onpointerover({ target: sourceButton(f, 1) });
  f.tip.onclick({ target: sourceButton(f, 1) });
  assert.equal(f.detail.hidden, false);
  f.detail.onclick({ target: f.detail.querySelector('[data-dismiss]') });
  assert.equal(f.detail.hidden, true);
  assert.equal(f.api.pinned(), true);
  f.document.dispatch('pointerdown', { target: new Element('div') });
  assert.equal(f.tip.hidden, true);
});

test('accepts safe local icons and rejects remote or traversal URLs', () => {
  const f = fixture();
  show(f);
  assert.match(f.tip.innerHTML, /src="\/crafting-images\/iron.png"/);
  f.item.affix_details.explicits[0].sources[0].icon = 'https://example.invalid/x.png';
  f.item.affix_details.rune_mods[0].sources[0].icon = '/assets/../secret.png';
  f.api.close();
  show(f);
  assert.doesNotMatch(f.tip.innerHTML, /example\.invalid|\/secret\.png|<img[^>]+src="\/assets/);
  const essence = f.tip.buttons.find(button => button.classList.contains('at-icon') && button.getAttribute('aria-label').includes('Essence'));
  assert.equal(essence.textContent, '&lt;');
});

test('missing optional metadata and sparse arrays degrade to text instead of throwing', () => {
  const f = fixture();
  f.api.show({ currentTarget: f.anchor }, {
    rarity: 'Normal', name: 'Plain item', mods: ['+10 to Life'],
    granted_skills: ['Level 1 Spark'], skill_details: [null],
    affix_details: { explicits: [null, undefined] },
  }, true);
  assert.equal(f.tip.hidden, false);
  assert.match(f.tip.innerHTML, /class="at-block explicits"/);
  assert.match(f.tip.innerHTML, /\+10 to Life/);
  assert.match(f.tip.innerHTML, /Level 1 Spark/);
  assert.equal(f.tip.querySelector('[data-info]'), null);
});

test('shows selected jewel affinity stages without claiming they are active', () => {
  const f = fixture();
  delete f.item.explicits;
  f.item.mods = ['获得 低阶灵巧亲和', 'unmatched'];
  f.item.affix_details.explicits = [
    { affinity: true, name: '低阶灵巧亲和', pattern: '1: 技能速度提高 4% ｜ 2: 移动速度提高 2%' },
    null,
  ];
  show(f);
  assert.match(f.tip.innerHTML, /低阶灵巧亲和/);
  assert.match(f.tip.innerHTML, /未判定激活档位/);
  assert.match(f.tip.innerHTML, /移动速度提高 2%/);
  assert.match(f.tip.innerHTML, /unmatched/);
});
