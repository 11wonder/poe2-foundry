'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const BuildPath = require('../assets/build-path.js');

function node(id, t = 'Small', asc = '') {
  return { id, t, asc };
}

function fixture() {
  const nodes = {
    class: node('class', 'Class Start'),
    a: node('a'), b: node('b'), c: node('c'), d: node('d'),
    detour: node('detour'), h1: node('h1'), h2: node('h2'), h3: node('h3'), h4: node('h4'),
    isolated: node('isolated'), other: node('other', 'Class Start'),
    wrong: node('wrong', 'Small', 'Wrong Ascendancy'),
    asc: node('asc', 'Ascendancy Start', 'Chosen Ascendancy'),
    x: node('x', 'Notable', 'Chosen Ascendancy'),
    y: node('y', 'Small', 'Chosen Ascendancy'),
    wrong2: node('wrong2', 'Small', 'Other Ascendancy'),
    mastery: node('mastery', 'Mastery'),
    anoint: Object.assign(node('anoint'), { sp: 1 })
  };
  const edges = [
    ['class', 'a'], ['a', 'b'], ['b', 'c'], ['c', 'd'],
    ['class', 'detour'], ['detour', 'h1'], ['h1', 'h2'], ['h2', 'h3'], ['h3', 'h4'], ['h4', 'd'],
    ['class', 'other'], ['class', 'wrong'], ['wrong', 'c'],
    ['class', 'asc'], ['asc', 'x'], ['x', 'y'], ['y', 'wrong2'],
    ['a', 'mastery'], ['mastery', 'd'], ['a', 'anoint'], ['anoint', 'd']
  ];
  const graph = {
    nodes, edges,
    class_starts: { Class: 'class', Other: 'other' },
    class_options: [{
      key: 'Class', start: 'class', ascendancies: [
        { id: 'chosen', name: 'Chosen Ascendancy', start: 'asc' },
        { id: 'other', name: 'Other Ascendancy', start: 'wrong' }
      ]
    }],
    points: { total: 123, ascendancy: 8 }
  };
  return graph;
}

const options = { mainBudget: 20, ascBudget: 8, main: [], asc: [] };

test('exports a browser global and CommonJS planner', () => {
  assert.equal(typeof BuildPath.plan, 'function');
  assert.equal(typeof window, 'undefined');
});

test('finds the shortest path, without either start, and does not use the long detour', () => {
  assert.deepEqual(BuildPath.plan(fixture(), 'Class', '', ['d'], options), {
    main: ['a', 'b', 'c', 'd'], asc: [], added: ['a', 'b', 'c', 'd'], unreachable: []
  });
});

test('reuses allocated points for minimum incremental cost', () => {
  const result = BuildPath.plan(fixture(), 'Class', '', ['b', 'd'], options);
  assert.deepEqual(result.main, ['a', 'b', 'c', 'd']);
  assert.deepEqual(result.added, ['a', 'b', 'c', 'd']);
  assert.deepEqual(result.unreachable, []);
  const reused = BuildPath.plan(fixture(), 'Class', '', ['d'], { ...options, main: ['a', 'b'] });
  assert.deepEqual(reused.added, ['c', 'd']);
  assert.deepEqual(reused.main, ['a', 'b', 'c', 'd']);
});

test('allocates only the selected ascendancy and keeps its budget separate', () => {
  const result = BuildPath.plan(fixture(), 'Class', 'chosen', ['d', 'y'], options);
  assert.deepEqual(result.main, ['a', 'b', 'c', 'd']);
  assert.deepEqual(result.asc, ['x', 'y']);
  assert.deepEqual(result.added, ['a', 'b', 'c', 'd', 'x', 'y']);
  assert.deepEqual(result.unreachable, []);
});

test('rejects wrong ascendancy nodes and other class starts', () => {
  const result = BuildPath.plan(fixture(), 'Class', 'chosen', ['wrong', 'wrong2', 'other', 'isolated'], options);
  assert.deepEqual(result, { main: [], asc: [], added: [], unreachable: ['wrong', 'wrong2', 'other', 'isolated'] });
});

test('never traverses mastery, anoint, or another start as a shortcut', () => {
  const graph = fixture();
  graph.edges = graph.edges.filter(([a, b]) => ![['a', 'b'], ['b', 'c'], ['c', 'd'], ['class', 'detour'], ['detour', 'd']]
    .some(pair => pair[0] === a && pair[1] === b));
  const result = BuildPath.plan(graph, 'Class', '', ['d'], options);
  assert.deepEqual(result.unreachable, ['d']);
  assert.deepEqual(result.added, []);
});

test('enforces total main and ascendancy budgets', () => {
  assert.deepEqual(BuildPath.plan(fixture(), 'Class', '', ['d'], { ...options, mainBudget: 3 }), {
    main: [], asc: [], added: [], unreachable: ['d']
  });
  assert.deepEqual(BuildPath.plan(fixture(), 'Class', 'chosen', ['y'], { ...options, ascBudget: 1 }), {
    main: [], asc: [], added: [], unreachable: ['y']
  });
  assert.deepEqual(BuildPath.plan(fixture(), 'Class', '', ['d'], { ...options, main: ['a', 'b'], mainBudget: 5 }).added, ['c', 'd']);
  assert.deepEqual(BuildPath.plan(fixture(), 'Class', '', ['d'], { ...options, main: ['a', 'b'], mainBudget: 3 }), {
    main: ['a', 'b'], asc: [], added: [], unreachable: ['d']
  });
});

test('continues with other targets after a disconnected target', () => {
  const result = BuildPath.plan(fixture(), 'Class', '', ['isolated', 'a'], options);
  assert.deepEqual(result.main, ['a']);
  assert.deepEqual(result.unreachable, ['isolated']);
});

test('filters disconnected and illegal existing nodes without mutating inputs', () => {
  const graph = fixture();
  const opts = { mainBudget: 20, ascBudget: 8, main: ['a', 'isolated', 'wrong', 'a'], asc: ['x', 'wrong2'] };
  const beforeGraph = JSON.stringify(graph), beforeOpts = JSON.stringify(opts);
  const targets = ['c', 'y', 'missing', 'missing'];
  const beforeTargets = JSON.stringify(targets);
  const result = BuildPath.plan(graph, 'Class', 'chosen', targets, opts);
  assert.deepEqual(result.main, ['a', 'b', 'c']);
  assert.deepEqual(result.asc, ['x', 'y']);
  assert.deepEqual(result.unreachable, ['missing', 'isolated', 'wrong', 'wrong2']);
  assert.equal(JSON.stringify(graph), beforeGraph);
  assert.equal(JSON.stringify(opts), beforeOpts);
  assert.equal(JSON.stringify(targets), beforeTargets);
  result.main.push('changed');
  assert.equal(JSON.stringify(opts), beforeOpts);
});

test('drops start targets and already allocated targets from added and unreachable', () => {
  const result = BuildPath.plan(fixture(), 'Class', 'chosen', ['class', 'asc', 'a'], { ...options, main: ['a'] });
  assert.deepEqual(result, { main: ['a'], asc: [], added: [], unreachable: [] });
});

test('preserves the caller order of valid existing points', () => {
  const result = BuildPath.plan(fixture(), 'Class', 'chosen', [], { ...options, main: ['b', 'a'], asc: ['y', 'x'] });
  assert.deepEqual(result.main, ['b', 'a']);
  assert.deepEqual(result.asc, ['y', 'x']);
  assert.deepEqual(result.added, []);
});

test('validates class selection and tolerates missing or malformed inputs', () => {
  assert.deepEqual(BuildPath.plan(fixture(), 'Missing', '', ['a'], options).unreachable, ['a']);
  assert.deepEqual(BuildPath.plan(null, 'Class', '', ['a'], options).unreachable, ['a']);
  assert.deepEqual(BuildPath.plan({ nodes: {}, edges: null }, 'Class', '', ['a'], options).unreachable, ['a']);
  assert.deepEqual(BuildPath.plan(fixture(), 'Class', '', null, null), { main: [], asc: [], added: [], unreachable: [] });
  assert.deepEqual(BuildPath.plan(fixture(), 'Class', 'not-an-ascendancy', ['a', 'x'], options).unreachable, ['x']);
});

test('uses graph point defaults and treats negative or fractional budgets safely', () => {
  const graph = fixture();
  graph.points = { total: 4, ascendancy: 2 };
  assert.deepEqual(BuildPath.plan(graph, 'Class', 'chosen', ['d', 'y'], {}).added, ['a', 'b', 'c', 'd', 'x', 'y']);
  graph.points.total = 3;
  assert.deepEqual(BuildPath.plan(graph, 'Class', '', ['d'], {}).unreachable, ['d']);
  assert.deepEqual(BuildPath.plan(fixture(), 'Class', '', ['a'], { ...options, mainBudget: -1 }).added, []);
  assert.deepEqual(BuildPath.plan(fixture(), 'Class', '', ['a'], { ...options, mainBudget: 1.9 }).added, ['a']);
});

test('does not expose the selected ascendancy start as a main transit node', () => {
  const graph = fixture();
  graph.edges = graph.edges.filter(([a, b]) => !(a === 'class' && (b === 'a' || b === 'detour')));
  const result = BuildPath.plan(graph, 'Class', 'chosen', ['a'], options);
  assert.deepEqual(result.unreachable, ['a']);
});
