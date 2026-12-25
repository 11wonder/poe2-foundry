/* Lossless adapter between BuildDocument roles and the v030 passive planner. */
(() => {
  'use strict';
  const ATTRS = ['str', 'dex', 'int'];
  const WEAPONS = ['weapon_set_1', 'weapon_set_2', 'weapon_set_3'];
  const text = value => String(value == null ? '' : value).trim();
  const key = value => text(value).toLowerCase();
  const uniqueIds = values => [...new Set((Array.isArray(values) ? values : []).map(text).filter(Boolean))];

  function identity(plan) {
    return {
      class_key: key(plan && (plan.class_key || plan.class)),
      class_start: text(plan && plan.class_start),
      ascendancy: key(plan && plan.ascendancy).split('(')[0].trim(),
      ascendancy_id: key(plan && plan.ascendancy_id),
      ascendancy_start: text(plan && plan.ascendancy_start),
    };
  }

  function sameIdentity(a, b) {
    const left = identity(a), right = identity(b);
    if (left.class_key !== right.class_key || left.class_start !== right.class_start ||
        left.ascendancy_start !== right.ascendancy_start) return false;
    if (left.ascendancy && right.ascendancy && left.ascendancy !== right.ascendancy) return false;
    if (left.ascendancy_id && right.ascendancy_id && left.ascendancy_id !== right.ascendancy_id) return false;
    return true;
  }

  function attributes(value) {
    const out = {};
    if (!value || typeof value !== 'object') return out;
    for (const [id, attr] of Object.entries(value)) {
      const normalized = key(attr);
      if (text(id) && ATTRS.includes(normalized)) out[text(id)] = normalized;
    }
    return out;
  }

  function radii(value) {
    const out = {};
    if (!value || typeof value !== 'object') return out;
    for (const [id, raw] of Object.entries(value)) {
      if (!text(id) || !raw || typeof raw !== 'object' || raw.enabled === false) continue;
      out[text(id)] = {
        size: text(raw.size) || 'medium',
        color: text(raw.color) || '#8ce06c',
        enabled: true,
      };
    }
    return out;
  }

  function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object') {
      const out = {};
      for (const name of Object.keys(value).sort()) out[name] = canonical(value[name]);
      return out;
    }
    return value;
  }

  function sameWeaponSets(a, b) {
    return uniqueIds(a).sort().join('\n') === uniqueIds(b).sort().join('\n');
  }

  function same(a, b) {
    if (!sameIdentity(a, b)) return false;
    const ignore = plan => new Set([text(plan.class_start), text(plan.ascendancy_start), text(plan.anoint)].filter(Boolean));
    const points = (plan, field) => uniqueIds(plan && plan[field]).filter(id => !ignore(plan).has(id)).sort();
    if (points(a, 'passives').join('\n') !== points(b, 'passives').join('\n')) return false;
    if (points(a, 'ascendancy_passives').join('\n') !== points(b, 'ascendancy_passives').join('\n')) return false;
    for (const field of WEAPONS) if (!sameWeaponSets(a && a[field], b && b[field])) return false;
    if (text(a && a.anoint) !== text(b && b.anoint)) return false;
    if (JSON.stringify(canonical(attributes(a && a.attr_choices))) !==
        JSON.stringify(canonical(attributes(b && b.attr_choices)))) return false;
    return JSON.stringify(canonical(radii(a && a.jewel_radii))) ===
           JSON.stringify(canonical(radii(b && b.jewel_radii)));
  }

  function plan(d) {
    if (!d || !d.tree || !d.character) throw new Error('构筑缺少天赋或角色数据。');
    const t = d.tree;
    if (!text(t.classKey) && !text(d.character.classId)) throw new Error('构筑缺少基础职业。');
    if (!text(t.classStart)) throw new Error('构筑缺少职业起点。');
    const weaponIds = new Set();
    const groups = {weapon_set_1: [], weapon_set_2: [], weapon_set_3: []};
    for (const passive of Array.isArray(d.passives) ? d.passives : []) {
      const id = text(passive && (passive.nodeId || passive.id));
      if(passive?.quest||id===text(t.classStart)||id===text(t.ascStart))continue;
      if (!id || !Array.isArray(passive.weapon_sets) || !passive.weapon_sets.length) continue;
      const memberships = uniqueIds(passive.weapon_sets).map(Number);
      if (memberships.some(group => ![1, 2, 3].includes(group))) {
        throw new Error('构筑包含未知武器分组：' + id + '。');
      }
      if (memberships.length > 1) throw new Error('节点属于多个武器组，无法安全映射：' + id + '。');
      const field = WEAPONS[memberships[0] - 1];
      groups[field].push(id);
      weaponIds.add(id);
    }
    const starts = new Set([text(t.classStart), text(t.ascStart)].filter(Boolean));
    const shared = uniqueIds([...(t.main || []), ...(t.other || [])])
      .filter(id => !starts.has(id) && !weaponIds.has(id));
    return {
      app: 'poe2-foundry',
      kind: 'passive-build',
      version: 1,
      name: text(d.metadata && d.metadata.name),
      class: text(t.classKey || d.character.classId),
      class_key: text(t.classKey || d.character.classId),
      class_start: text(t.classStart),
      ascendancy: text(d.character.ascendancyName || d.character.ascendancyId),
      ascendancy_id: text(d.character.ascendancyId),
      ascendancy_start: text(t.ascStart),
      passives: shared,
      ascendancy_passives: uniqueIds(t.asc).filter(id => id !== text(t.ascStart)),
      weapon_set_1: uniqueIds(groups.weapon_set_1),
      weapon_set_2: uniqueIds(groups.weapon_set_2),
      weapon_set_3: uniqueIds(groups.weapon_set_3),
      attr_choices: attributes(t.attributes),
      jewel_radii: radii(t.jewelRadii),
      anoint: text(t.anoint),
    };
  }

  function attribute(tag, name) {
    const match = tag.match(new RegExp('(?:^|\\s)' + name + '\\s*=\\s*(["\'])([\\s\\S]*?)\\1', 'i'));
    return match ? match[2] : '';
  }

  function setAttribute(tag, name, value) {
    const escaped = String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const pattern = new RegExp('(\\s' + name + '\\s*=\\s*)(["\'])[\\s\\S]*?\\2', 'i');
    if (pattern.test(tag)) return tag.replace(pattern, (whole, prefix, quote) =>
      prefix + quote + escaped.replace(quote === '"' ? /"/g : /'/g, quote === '"' ? '&quot;' : '&apos;') + quote);
    const trimmed = tag.replace(/\s*\/?>$/, '');
    return trimmed + ' ' + name + '="' + escaped + '"' + (tag.endsWith('/>') ? '/>' : '>');
  }

  function activeSpecSpan(xml) {
    const scan = xml.replace(/<!--[\s\S]*?-->/g, comment => ' '.repeat(comment.length));
    const tree = /<Tree\b[^>]*>([\s\S]*?)<\/Tree\s*>/i.exec(scan);
    if (!tree) throw new Error('PoB2 XML 缺少 Tree。');
    const active = Number(attribute(tree[0], 'activeSpec') || 1);
    const specs = [];
    const regex = /<Spec\b[^>]*?\/>|<Spec\b[^>]*>[\s\S]*?<\/Spec\s*>/gi;
    let match;
    while ((match = regex.exec(scan))) specs.push({start: match.index, end: regex.lastIndex, xml: match[0]});
    if (!specs.length) throw new Error('PoB2 XML 缺少 Spec。');
    const spec = specs[active - 1] || specs[0];
    return {start: spec.start, end: spec.end, xml: spec.xml, treeStart: tree.index, treeEnd: tree.index + tree[0].length};
  }

  function appendToSpec(spec, element) {
    if (/\/\s*>$/.test(spec)) return spec.replace(/\s*\/>$/, '>' + element + '</Spec>');
    return spec.replace(/<\/Spec\s*>$/i, element + '</Spec>');
  }

  function updateOptionalGroup(spec, name, nodes) {
    const pattern = new RegExp('<' + name + '\\b[^>]*?\\/>|<' + name + '\\b[^>]*>[\\s\\S]*?<\\/' + name + '\\s*>', 'i');
    const existing = pattern.exec(spec);
    if (existing) {
      const opening = existing[0].match(/^<[^>]+>/)[0];
      const updated = setAttribute(opening, 'nodes', nodes.join(','));
      return spec.slice(0, existing.index) + updated + existing[0].slice(opening.length) + spec.slice(existing.index + existing[0].length);
    }
    return nodes.length ? appendToSpec(spec, '<' + name + ' nodes="' + nodes.join(',') + '"/>') : spec;
  }

  function updateAttributes(spec, choices, allocated) {
    const invalid = Object.keys(choices).filter(id => !allocated.has(id));
    if (invalid.length) throw new Error('属性节点未分配，未写回：' + invalid.join(',') + '。');
    const pattern = /<AttributeOverride\b[^>]*?\/>|<AttributeOverride\b[^>]*>[\s\S]*?<\/AttributeOverride\s*>/i;
    const existing = pattern.exec(spec);
    const values = {
      strNodes: Object.keys(choices).filter(id => choices[id] === 'str'),
      dexNodes: Object.keys(choices).filter(id => choices[id] === 'dex'),
      intNodes: Object.keys(choices).filter(id => choices[id] === 'int'),
    };
    if (!existing && !Object.values(values).some(ids => ids.length)) return spec;
    let element = existing ? existing[0] : '<AttributeOverride/>';
    const opening = element.match(/^<[^>]+>/)[0];
    let updated = opening;
    for (const [name, ids] of Object.entries(values)) updated = setAttribute(updated, name, ids.join(','));
    element = updated + element.slice(opening.length);
    if (existing) return spec.slice(0, existing.index) + element + spec.slice(existing.index + existing[0].length);
    return appendToSpec(spec, element);
  }

  function socketIds(spec) {
    const sockets = /<Sockets\b[^>]*>([\s\S]*?)<\/Sockets\s*>/i.exec(spec);
    if (!sockets) return [];
    const out = [];
    const regex = /<Socket\b[^>]*\/?>/gi;
    let match;
    while ((match = regex.exec(sockets[1]))) {
      const item = attribute(match[0], 'itemId');
      if (item && item !== '0') out.push(text(attribute(match[0], 'nodeId')));
    }
    return out.filter(Boolean);
  }

  function patchPob(d, next) {
    if (!d || d.source !== 'pob2' || typeof d.payload !== 'string') throw new Error('只有 PoB2 XML 构筑可以此方式写回。');
    if (!next || next.kind !== 'passive-build') throw new Error('目标不是有效的 P2F 天赋数据。');
    const before = plan(d);
    if (!sameIdentity(before, next)) throw new Error('职业或升华已改变，不能仅更新天赋节点。');
    if (text(before.anoint) !== text(next.anoint)) throw new Error('PoB2 涂油来自项链，不能在天赋写回中修改。');
    if (JSON.stringify(canonical(before.jewel_radii)) !== JSON.stringify(canonical(radii(next.jewel_radii)))) {
      throw new Error('珠宝半径已在规划器中改变；PoB2 XML 无法保真保存该编辑。');
    }
    for (const field of WEAPONS) {
      if (!Array.isArray(next[field]) && next[field] != null) throw new Error('武器分组格式无效：' + field + '。');
    }
    const attrs = attributes(next.attr_choices);
    const xml = d.payload;
    if (/<!\s*(?:DOCTYPE|ENTITY)\b|<\?xml-stylesheet/i.test(xml)) throw new Error('不支持含外部声明的 PoB2 XML。');
    if (window.PobCodec && typeof window.PobCodec.parse === 'function') window.PobCodec.parse(xml);
    const span = activeSpecSpan(xml);
    let spec = span.xml;
    const originalNodes = uniqueIds(attribute(spec.match(/^<Spec\b[^>]*>/)[0], 'nodes').split(','));
    const known = new Set(uniqueIds([
      ...(d.tree.main || []), ...(d.tree.asc || []), ...(d.tree.other || []),
      ...(Array.isArray(d.passives) ? d.passives.map(p => p && (p.nodeId || p.id)) : []),
      d.tree.classStart, d.tree.ascStart, d.tree.anoint,
    ]));
    const other = new Set(uniqueIds(d.tree.other));
    const preserved = originalNodes.filter(id => !known.has(id) || other.has(id));
    const weaponGroups = WEAPONS.map(field => uniqueIds(next[field]));
    const allocated = new Set(uniqueIds([
      text(next.class_start), text(next.ascendancy_start), ...(next.passives || []),
      ...(next.ascendancy_passives || []), ...weaponGroups.flat(), ...preserved,
    ]));
    // Amulet-granted passives are not extra allocated nodes.
    if(next.anoint&&originalNodes.includes(text(next.anoint)))allocated.add(text(next.anoint));
    for (const socket of socketIds(spec)) {
      if (!allocated.has(socket)) throw new Error('写回会拆掉已插珠宝，请先移除该珠宝：' + socket + '。');
    }
    const opening = spec.match(/^<Spec\b[^>]*>/)[0];
    spec = setAttribute(opening, 'nodes', [...allocated].join(','))+spec.slice(opening.length);
    for (let index = 0; index < WEAPONS.length; index++) {
      spec = updateOptionalGroup(spec, 'WeaponSet' + (index + 1), weaponGroups[index]);
    }
    spec = updateAttributes(spec, attrs, allocated);
    return xml.slice(0, span.start) + spec + xml.slice(span.end);
  }

  window.BuildTreeLink = Object.freeze({plan, same, patchPob});
})();
