/* Offline passive-tree planner. IDs are the English /api/passive_graph IDs. */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.BuildPath = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
  const idSet = value => new Set((Array.isArray(value) ? value : []).filter(id => typeof id === 'string' && id));
  const typeOf = node => String(node && node.t != null ? node.t : node && node.node_type || '').toLowerCase();
  const ascName = node => node && (node.asc != null ? node.asc : node.ascendancy || '');
  const isAscNode = node => !!(node && (ascName(node) || /ascendancy|升华/.test(typeOf(node))));
  const isStart = node => /class start|ascendancy start|职业起点|升华起点/.test(typeOf(node));
  const isBlocked = node => !!node && (node.sp || /mastery|专精/.test(typeOf(node)) || node.dnt || node.is_dnt);

  function budget(value, fallback) {
    if (value == null) value = fallback;
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(0, Math.floor(number)) : (Number.isFinite(Number(fallback)) ? Math.max(0, Math.floor(Number(fallback))) : 0);
  }

  function plan(graph, classKey, ascId, targets, options) {
    const wanted = idSet(targets);
    const result = { main: [], asc: [], added: [], unreachable: [] };
    if (!graph || typeof graph !== 'object' || !graph.nodes || typeof graph.nodes !== 'object' || !Array.isArray(graph.edges)) {
      result.unreachable = [...wanted];
      return result;
    }
    const opts = options && typeof options === 'object' ? options : {};
    const klass = (Array.isArray(graph.class_options) ? graph.class_options : []).find(item => item && item.key === classKey);
    if (!klass || typeof klass.start !== 'string' || !own(graph.nodes, klass.start)) {
      result.unreachable = [...wanted];
      return result;
    }
    const classStart = klass.start;
    const allStarts = new Set(Object.values(graph.class_starts || {}).filter(id => typeof id === 'string'));
    allStarts.add(classStart);
    let ascendancy = null;
    if (ascId != null && ascId !== '') {
      const list = Array.isArray(klass.ascendancies) ? klass.ascendancies : [];
      ascendancy = list.find(item => item && (item.id === ascId || item.name === ascId)) || null;
    }
    const ascStart = ascendancy && typeof ascendancy.start === 'string' && own(graph.nodes, ascendancy.start) ? ascendancy.start : '';
    if (ascStart) allStarts.add(ascStart);

    const adj = new Map();
    for (const id of Object.keys(graph.nodes)) adj.set(id, []);
    for (const edge of graph.edges) {
      if (!Array.isArray(edge) || edge.length < 2) continue;
      const a = edge[0], b = edge[1];
      if (typeof a !== 'string' || typeof b !== 'string' || !adj.has(a) || !adj.has(b)) continue;
      if (!adj.get(a).includes(b)) adj.get(a).push(b);
      if (!adj.get(b).includes(a)) adj.get(b).push(a);
    }

    // A node is allocatable only in its own tree; starts and anoints are never transit nodes.
    function allowed(id, realm) {
      if (typeof id !== 'string' || id === classStart || id === ascStart || !own(graph.nodes, id)) return false;
      const node = graph.nodes[id];
      if (isBlocked(node) || isStart(node) || allStarts.has(id)) return false;
      const asc = isAscNode(node);
      if (realm === 'main') return !asc;
      return !!ascStart && asc && ascName(node) === ascendancy.name;
    }

    function connectedExisting(start, supplied, realm) {
      const candidates = idSet(supplied);
      const kept = [];
      if (!start) return { kept, invalid: [...candidates] };
      const seen = new Set([start]);
      const queue = [start];
      for (let cursor = 0; cursor < queue.length; cursor++) {
        for (const next of adj.get(queue[cursor]) || []) {
          if (!seen.has(next) && candidates.has(next) && allowed(next, realm)) {
            seen.add(next);
            kept.push(next);
            queue.push(next);
          }
        }
      }
      return { kept: [...candidates].filter(id => seen.has(id)), invalid: [...candidates].filter(id => !seen.has(id)) };
    }

    const existingMain = connectedExisting(classStart, opts.main, 'main');
    const existingAsc = connectedExisting(ascStart, opts.asc, 'asc');
    result.main = existingMain.kept;
    result.asc = existingAsc.kept;
    const allocated = {
      main: new Set([classStart, ...existingMain.kept]),
      asc: new Set([...(ascStart ? [ascStart] : []), ...existingAsc.kept])
    };
    const limits = {
      main: budget(opts.mainBudget, graph.points && graph.points.total != null ? graph.points.total : 123),
      asc: budget(opts.ascBudget, graph.points && graph.points.ascendancy != null ? graph.points.ascendancy : 8)
    };

    // Multi-source BFS: each leg has minimum incremental cost and reuses all existing points.
    function shortestLeg(realm, remaining) {
      const sources = allocated[realm];
      const parent = new Map();
      const queue = [];
      for (const source of sources) {
        parent.set(source, null);
        queue.push(source);
      }
      for (let cursor = 0; cursor < queue.length; cursor++) {
        const current = queue[cursor];
        if (remaining.has(current)) {
          const path = [];
          for (let at = current; at != null; at = parent.get(at)) path.push(at);
          path.reverse();
          return { target: current, path, cost: path.filter(id => !sources.has(id)).length };
        }
        for (const next of adj.get(current) || []) {
          if (!parent.has(next) && allowed(next, realm)) {
            parent.set(next, current);
            queue.push(next);
          }
        }
      }
      return null;
    }

    const remaining = { main: new Set(), asc: new Set() };
    for (const id of wanted) {
      if (id === classStart || id === ascStart) continue;
      if (!own(graph.nodes, id)) {
        result.unreachable.push(id);
        continue;
      }
      const realm = isAscNode(graph.nodes[id]) ? 'asc' : 'main';
      if (!allowed(id, realm) || allocated[realm].has(id)) {
        if (!allocated[realm].has(id)) result.unreachable.push(id);
        continue;
      }
      remaining[realm].add(id);
    }
    for (const id of [...existingMain.invalid, ...existingAsc.invalid]) {
      if (!result.unreachable.includes(id) && id !== classStart && id !== ascStart) result.unreachable.push(id);
    }

    for (const realm of ['main', 'asc']) {
      while (remaining[realm].size) {
        const leg = shortestLeg(realm, remaining[realm]);
        if (!leg || allocated[realm].size - (realm === 'main' ? 1 : ascStart ? 1 : 0) + leg.cost > limits[realm]) {
          for (const id of remaining[realm]) result.unreachable.push(id);
          break;
        }
        const fresh = leg.path.filter(id => !allocated[realm].has(id));
        for (const id of fresh) allocated[realm].add(id);
        result[realm].push(...fresh);
        result.added.push(...fresh);
        remaining[realm].delete(leg.target);
      }
    }
    result.unreachable = [...new Set(result.unreachable)];
    return result;
  }

  return { plan };
});
