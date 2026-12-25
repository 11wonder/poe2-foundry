/* Direct passive clicks for card-editing copies. All writes go through BuildTreeLink. */
(() => {
  'use strict';
  const text = value => String(value == null ? '' : value).trim();
  const lower = value => text(value).toLowerCase();
  const unique = values => [...new Set((Array.isArray(values) ? values : []).map(text).filter(Boolean))];
  const modes = new Set(['all', 'asc', 'set1', 'set2', 'set3', 'diff']);
  const weaponFields = ['weapon_set_1', 'weapon_set_2', 'weapon_set_3'];

  function fail(message) { throw new Error(message); }

  function identity(graph, plan) {
    const options = Array.isArray(graph.class_options) ? graph.class_options : [];
    const matches = options.filter(option => option && option.key === plan.class_key);
    if (matches.length !== 1) fail('基础职业不明确，无法安全修改天赋。');
    const option = matches[0];
    if (text(option.start) !== text(plan.class_start) || !graph.nodes[plan.class_start]) {
      fail('职业起点与图谱不一致，无法安全修改天赋。');
    }
    const ascId = lower(plan.ascendancy_id), ascName = lower(plan.ascendancy).split('(')[0].trim();
    const ascendancies = Array.isArray(option.ascendancies) ? option.ascendancies : [];
    const ascMatches = ascendancies.filter(asc => asc && (
      (ascId && lower(asc.id) === ascId) ||
      (ascName && (lower(asc.name) === ascName || lower(asc.en) === ascName)) ||
      (plan.ascendancy_start && text(asc.start) === text(plan.ascendancy_start))
    ));
    if (plan.ascendancy_start && ascMatches.length !== 1) fail('升华身份或起点不明确，无法安全修改天赋。');
    if (!plan.ascendancy_start && (ascId || ascName)) fail('角色缺少升华起点，无法安全修改天赋。');
    const ascendancy = plan.ascendancy_start ? ascMatches[0] : null;
    if (ascendancy && (!graph.nodes[ascendancy.start] || text(ascendancy.start) !== text(plan.ascendancy_start))) {
      fail('升华起点与图谱不一致，无法安全修改天赋。');
    }
    return { option, ascendancy };
  }

  function adjacency(graph) {
    const adj = new Map(Object.keys(graph.nodes).map(id => [id, []]));
    for (const edge of graph.edges) {
      if (!Array.isArray(edge) || edge.length < 2) continue;
      const [a, b] = edge;
      if (!adj.has(a) || !adj.has(b)) continue;
      if (!adj.get(a).includes(b)) adj.get(a).push(b);
      if (!adj.get(b).includes(a)) adj.get(b).push(a);
    }
    return adj;
  }

  function nodeInfo(graph, id, ctx) {
    const node = graph.nodes[id];
    const type = lower(node && (node.t != null ? node.t : node.node_type));
    const ascName = lower(node && (node.asc != null ? node.asc : node.ascendancy));
    const blocked = !!(node && (node.sp || node.dnt || node.is_dnt || /mastery|专精/.test(type)));
    const start = id === ctx.plan.class_start || id === ctx.plan.ascendancy_start ||
      /class start|ascendancy start|职业起点|升华起点/.test(type);
    const ascendancy = !!(ascName || /ascendancy|升华/.test(type));
    return { node, type, ascName, blocked, start, ascendancy };
  }

  function allowed(id, realm, ctx) {
    if (!graphOwn(ctx.graph, id)) return false;
    const info = nodeInfo(ctx.graph, id, ctx);
    if (info.blocked || info.start) return false;
    if (realm === 'asc') {
      return !!ctx.ascendancy && info.ascendancy && info.ascName === lower(ctx.ascendancy.name || ctx.ascendancy.en);
    }
    return !info.ascendancy;
  }

  function graphOwn(graph, id) { return Object.prototype.hasOwnProperty.call(graph.nodes, id); }

  function disconnected(start, ids, realm, ctx) {
    if (!start) return unique(ids);
    const wanted = new Set(unique(ids)), seen = new Set([start]), queue = [start];
    for (let cursor = 0; cursor < queue.length; cursor++) {
      for (const next of ctx.adj.get(queue[cursor]) || []) {
        if (!seen.has(next) && wanted.has(next) && allowed(next, realm, ctx)) {
          seen.add(next); queue.push(next);
        }
      }
    }
    return [...wanted].filter(id => !seen.has(id));
  }

  function budget(graph, field, fallback) {
    const points = graph.points || {};
    const value = points[field] == null ? fallback : points[field];
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0) fail('图谱缺少有效的天赋点预算。');
    return Math.floor(number);
  }

  function validate(plan, ctx) {
    const realms = [
      ['passives', 'main', ctx.plan.class_start, budget(ctx.graph, 'total', 123)],
      ['ascendancy_passives', 'asc', ctx.plan.ascendancy_start, budget(ctx.graph, 'ascendancy', 8)],
      ...weaponFields.map((field, index) => [field, 'main', ctx.plan.class_start,
        budget(ctx.graph, 'weapon', budget(ctx.graph, 'total', 123))]),
    ];
    for (const [field, realm, start, limit] of realms) {
      const ids = unique(plan[field]);
      if (ids.length > limit) fail(`${field} 超过天赋点预算（${ids.length} / ${limit}）。`);
      for (const id of ids) {
        if (!graphOwn(ctx.graph, id)) fail('包含未知天赋节点：' + id + '。');
        if (!allowed(id, realm, ctx)) fail('节点不属于当前职业、升华或武器组：' + id + '。');
      }
      const path=weaponFields.includes(field)?unique([...plan.passives,...ids]):ids;
      if(realm==='main'&&path.length>budget(ctx.graph,'total',123))fail('共享与武器套加点总数超过天赋点预算。');
      const missing = disconnected(start, path, realm, ctx);
      if (missing.length) fail('天赋连接已断开，未修改：' + missing.join('、') + '。');
    }
  }

  function targetsFor(mode) {
    if (mode === 'all') return ['passives'];
    if (mode === 'asc') return ['ascendancy_passives'];
    if (mode === 'diff') return weaponFields;
    return ['weapon_set_' + mode.slice(-1)];
  }

  function toggle(d, graph, id, mode) {
    if (!d || d.source !== 'pob2' || typeof d.payload !== 'string') fail('只有 PoB2 XML 构筑可以点击修改天赋。');
    if (!modes.has(mode)) fail('未知天赋编辑模式：' + text(mode) + '。');
    if (!graph || !graph.nodes || !Array.isArray(graph.edges)) fail('天赋图谱数据不完整。');
    id = text(id);
    if (!id) fail('缺少天赋节点 ID。');
    if (!graphOwn(graph, id)) fail('未知天赋节点：' + id + '。');
    if (d.tree?.version !== '1_0') fail('旧版天赋树不能直接编辑，请先在 PoB2 转换为 1_0。');
    const plan = window.BuildTreeLink.plan(d);
    const { option, ascendancy } = identity(graph, plan);
    const ctx = { graph, plan, option, ascendancy, adj: adjacency(graph) };
    validate(plan, ctx);
    if (id === plan.class_start || id === plan.ascendancy_start || id === plan.anoint) {
      fail('职业起点、升华起点和涂油节点不能通过点击修改。');
    }
    const info = nodeInfo(graph, id, ctx);
    if (info.blocked) fail('该节点不可直接分配。');
    const realm = mode === 'asc' ? 'asc' : 'main';
    if (!allowed(id, realm, ctx)) fail('节点不属于当前编辑的职业或升华范围。');

    const next = JSON.parse(JSON.stringify(plan));
    const targets = targetsFor(mode);
    const present = targets.filter(field => unique(next[field]).includes(id));
    if (present.length) {
      for (const field of targets) next[field] = unique(next[field]).filter(value => value !== id);
      delete next.attr_choices[id];
    } else {
      const elsewhere = [
        ...unique(next.passives), ...unique(next.ascendancy_passives), ...weaponFields.flatMap(field => unique(next[field])),
      ];
      if (elsewhere.includes(id)) fail('节点已在其他天赋分组，不能重复分配。');
      for (const field of targets) next[field] = unique(next[field]).concat(id);
    }
    validate(next, ctx);
    const xml = window.BuildTreeLink.patchPob(d, next);
    if (window.P2FBuildModel && window.PobCodec) {
      const check = window.P2FBuildModel.fromPob(window.PobCodec.parse(xml));
      window.P2FBuildModel.mapTree(check, graph, {});
      if (!window.BuildTreeLink.same(next, window.BuildTreeLink.plan(check))) fail('写回校验失败，未采用本次修改。');
    }
    return xml;
  }

  window.CardPassive = Object.freeze({ toggle });
})();
