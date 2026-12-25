const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../assets/card-passive.js'), 'utf8');

function fixture() {
  const graph = {
    points: { total: 3, ascendancy: 2, weapon: 2 },
    class_options: [{ key: 'Witch', start: 'start', ascendancies: [
      { id: 'Witch1', name: 'Infernalist', en: 'Infernalist', start: 'ascStart' },
    ] }],
    nodes: {
      start: { t: 'class start' }, a: { t: 'normal' }, b: { t: 'normal' }, c: { t: 'normal' }, w: { t: 'normal' },
      ascStart: { t: 'ascendancy start', asc: 'Infernalist' }, ascA: { t: 'notable', asc: 'Infernalist' },
    },
    edges: [['start', 'a'], ['a', 'b'], ['b', 'c'], ['start', 'w'], ['ascStart', 'ascA']],
  };
  const plan = {
    kind: 'passive-build', class_key: 'Witch', class_start: 'start',
    ascendancy: 'Infernalist', ascendancy_id: 'Witch1', ascendancy_start: 'ascStart',
    passives: ['a'], ascendancy_passives: [], weapon_set_1: [], weapon_set_2: [], weapon_set_3: [],
    anoint: '', attr_choices: {}, jewel_radii: {},
  };
  const d = {
    source: 'pob2', payload: '<PathOfBuilding2/>',
    tree: { version: '1_0', classKey: 'Witch', classStart: 'start', ascStart: 'ascStart', main: ['a'], asc: [], other: [] },
    passives: [{ id: 'a', nodeId: 'a', kind: 'main' }],
    character: { classId: 'Witch', ascendancyId: 'Witch1', ascendancyName: 'Infernalist' },
  };
  const calls = [];
  const window = { BuildTreeLink: {
    plan: doc => JSON.parse(JSON.stringify(plan)),
    patchPob: (doc, next) => { calls.push(JSON.parse(JSON.stringify(next))); return '<patched/>'; },
    same: () => true,
  } };
  vm.runInNewContext(source, { window });
  return { api: window.CardPassive, graph, d, plan, calls, window };
}

test('adds an adjacent node and returns patched XML', () => {
  const f = fixture();
  assert.equal(f.api.toggle(f.d, f.graph, 'b', 'all'), '<patched/>');
  assert.deepEqual(f.calls[0].passives, ['a', 'b']);
});

test('rejects non-adjacent additions and disconnecting removals', () => {
  let f = fixture();
  assert.throws(() => f.api.toggle(f.d, f.graph, 'c', 'all'), /相邻|连接/);
  assert.equal(f.calls.length, 0);
  f = fixture(); f.plan.passives = ['a', 'b'];
  assert.throws(() => f.api.toggle(f.d, f.graph, 'a', 'all'), /连接/);
  assert.equal(f.calls.length, 0);
});

test('removes a leaf and supports ascendancy nodes', () => {
  let f = fixture(); f.plan.passives = ['a', 'b'];
  f.api.toggle(f.d, f.graph, 'b', 'all');
  assert.deepEqual(f.calls[0].passives, ['a']);
  f = fixture();
  f.api.toggle(f.d, f.graph, 'ascA', 'asc');
  assert.deepEqual(f.calls[0].ascendancy_passives, ['ascA']);
  assert.throws(() => f.api.toggle(f.d, f.graph, 'b', 'asc'), /不属于/);
});

test('supports each weapon set and diff across all sets without duplicate allocation', () => {
  for (const mode of ['set1', 'set2', 'set3']) {
    const f = fixture();
    f.api.toggle(f.d, f.graph, 'w', mode);
    assert.deepEqual(f.calls[0]['weapon_set_' + mode.slice(-1)], ['w']);
  }
  let f = fixture();
  f.api.toggle(f.d, f.graph, 'w', 'diff');
  for (const field of ['weapon_set_1', 'weapon_set_2', 'weapon_set_3']) assert.deepEqual(f.calls[0][field], ['w']);
  f = fixture(); f.plan.weapon_set_1 = ['w']; f.plan.weapon_set_2 = ['w'];
  f.api.toggle(f.d, f.graph, 'w', 'diff');
  for (const field of ['weapon_set_1', 'weapon_set_2', 'weapon_set_3']) assert.deepEqual(f.calls[0][field], []);
  f = fixture(); f.plan.passives = ['a', 'w'];
  assert.throws(() => f.api.toggle(f.d, f.graph, 'w', 'set1'), /其他天赋分组/);
});

test('rejects old trees, unknown nodes, unclear identity and over-budget edits', () => {
  let f = fixture(); f.d.tree.version = '0_5';
  assert.throws(() => f.api.toggle(f.d, f.graph, 'b', 'all'), /旧版/);
  f = fixture();
  assert.throws(() => f.api.toggle(f.d, f.graph, 'missing', 'all'), /未知/);
  f = fixture(); f.plan.class_key = 'Unknown';
  assert.throws(() => f.api.toggle(f.d, f.graph, 'b', 'all'), /职业不明确/);
  f = fixture(); f.graph.points.total = 1;
  assert.throws(() => f.api.toggle(f.d, f.graph, 'b', 'all'), /预算/);
  assert.equal(f.calls.length, 0);
});
