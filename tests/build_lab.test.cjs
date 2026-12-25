'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'assets', 'build-lab.js'), 'utf8');
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const tick = () => new Promise(resolve => setImmediate(resolve));

function draft(id = 'build-a', revision = 1, extra = {}) {
  return {
    id, revision, source: 'pob2', payload: `<build id="${id}" rev="${revision}"/>`,
    tree: { classKey: 'Warrior', main: [1], asc: [] },
    mainGroup: 1, skills: [{ group: 1, gems: [{ id: 'gem-a' }] }],
    passives: [], equipment: { slots: [{ slot: 'Weapon', itemId: 'item-a' }], sockets: [] },
    statsSnapshot: {}, ...extra,
  };
}

function result(rev, overrides = {}) {
  return {
    snapshot: false, revision: rev, version: '0.26.0',
    baseline: {
      stats: { Life: 100 }, classId: 1, group: 1,
      equipped: { Weapon: 'item-a' },
    },
    verification: { roundTrip: true, allocated: [1], gems: { '1:1': 'gem-a' } },
    ...overrides,
  };
}

function harness({ current = draft(), available = true, version = '0.26.0', onCompare } = {}) {
  let loaded = current;
  let renderCount = 0;
  let timerId = 0;
  const timers = new Map();
  const listeners = new Map();
  const requests = [];
  const context = {
    console, Date, JSON, Number, Object, String, RegExp, AbortController, Map, Set,
    BuildCenter: { render: () => { renderCount += 1; } },
    BuildDraft: { classId: () => 1 },
    BuildRules: { check: () => [] },
    BuildLabels: { stat: x => x, slot: x => x },
    escAttr: x => String(x),
    confirm: () => true,
    document: { querySelector: () => null },
    fetch: async (url, options = {}) => {
      if (url === '/api/build/status') {
        return { ok: true, json: async () => ({ engine: { available, version, missing: ['missing-bridge'] }, gems: { gameIds: 0, mapped: 0 } }) };
      }
      assert.equal(url, '/api/build/compare');
      const call = { options, response: deferred() };
      requests.push(call);
      if (onCompare) return onCompare(call, requests.length);
      return call.response.promise;
    },
    setTimeout: fn => { const id = ++timerId; timers.set(id, fn); return id; },
    clearTimeout: id => timers.delete(id),
  };
  context.window = {
    P2FBuildModel: { load: () => loaded },
    addEventListener: (name, fn) => { listeners.set(name, fn); },
  };
  vm.runInNewContext(source, context, { filename: 'build-lab.js' });
  const api = context.window.BuildLab;
  assert.ok(api, 'BuildLab public API must be exported on window');
  return {
    api, context, requests, timers,
    setDraft: value => { loaded = value; },
    getDraft: () => loaded,
    renders: () => renderCount,
    change: (detail = {}) => listeners.get('p2f-library-change')({ detail }),
    bind: () => {
      const root = { addEventListener: (name, fn) => { listeners.set(name, fn); } };
      api.bind(root, { jump: () => {}, popup: () => {} });
      return {
        click: op => listeners.get('click')({ target: { closest: selector => selector === '[data-lab]' ? { dataset: { lab: op } } : null } }),
        change: checked => listeners.get('change')({ target: { matches: selector => selector === '[data-auto]', checked } }),
      };
    },
    runTimers: async () => {
      const pending = [...timers.entries()];
      timers.clear();
      for (const [, fn] of pending) fn();
      await tick();
      await tick();
    },
  };
}

function jsonResponse(data, ok = true) {
  return { ok, json: async () => data };
}

test('public API exposes simulation and draft-scoped cached views', async () => {
  const h = harness();
  for (const name of ['status', 'view', 'bar', 'issueHtml', 'issuesFor', 'bind', 'simulate', 'calculate', 'cancel']) {
    assert.equal(typeof h.api[name], 'function', `missing public API: ${name}`);
  }
  assert.equal(h.api.view(h.getDraft()), undefined);
  const pending = h.api.calculate(h.getDraft());
  await tick();
  assert.equal(h.requests.length, 1);
  assert.deepEqual(JSON.parse(h.requests[0].options.body), {
    buildXml: h.getDraft().payload, revision: 1, verify: false,
  });
  assert.equal(h.requests[0].options.signal.aborted, false);
  h.requests[0].response.resolve(jsonResponse(result(1)));
  await pending;
  assert.equal(h.api.view(h.getDraft()).baseline.stats.Life, 100);
  assert.deepEqual(h.api.view(draft('other', 1)), undefined);
  assert.deepEqual(h.api.view(draft('build-a', 2)), undefined);
  assert.deepEqual(h.api.view(draft('build-a', 1, { payload: 'same revision after rollback, different source' })), undefined);
});

test('damage selection is scoped to the draft, never substitutes FullDPS or a different group', () => {
  const {api,getDraft}=harness(),d=getDraft();
  d.skills.push({group:2,gems:[{id:'gem-b'}]},{group:3,enabled:false,gems:[{id:'gem-c'}]});
  d.statsSnapshot={CombinedDPS:0,FullDPS:400,TotalDPS:50};
  assert.equal(api.skillDps(d,1).value,undefined);
  d.statsSnapshot.CombinedDPS=200;
  assert.equal(api.skillDps(d,1).value,200);assert.equal(api.skillDps(d,2).value,undefined);
  for(const ids of [[],[1,1],[1,2,3],[3]])assert.throws(()=>api.choose(d,ids));
  api.choose(d,[2,1]);assert.deepEqual([...api.selected(d)],[2,1]);
  assert.deepEqual([...api.selected({...d,id:'other'})],[1]);
  assert.equal(d.mainGroup,1);
  d.skills[1].gems[0].id='replacement';assert.deepEqual([...api.selected(d)],[1]);
});

test('skill report distinguishes fallback, minion and player without adding their damage', async()=>{
  for(const [skillLinked,player,expected,note] of [[false,8,undefined,'未识别技能'],[true,0,12,'召唤物'],[true,15,15,undefined]]){
    const h=harness(),d=h.getDraft(),pending=h.api.calculate(d);await tick();
    h.requests[0].response.resolve(jsonResponse(result(1,{baseline:{group:1,skill:skillLinked?'Summon':'Punch',skillLinked,
      stats:{Life:100,CombinedDPS:player,FullDPS:9999},minion:{skill:'Basic Attack',combinedDPS:12}}})));
    await pending;const row=h.api.skillDps(d,1);assert.equal(row.value,expected);assert.equal(row.note,note);
  }
});

test('out-of-order completions cannot overwrite a newer revision', async () => {
  const h = harness();
  const oldDraft = h.getDraft();
  const oldPending = h.api.calculate(oldDraft);
  await tick();
  h.setDraft(draft('build-a', 2));
  const newDraft = h.getDraft();
  const newPending = h.api.calculate(newDraft);
  await tick();
  assert.equal(h.requests[0].options.signal.aborted, true, 'switching revisions aborts the obsolete request');
  h.requests[1].response.resolve(jsonResponse(result(2)));
  await newPending;
  h.requests[0].response.resolve(jsonResponse(result(1, { baseline: { stats: { Life: 999 }, equipped: {}, classId: 1, group: 1 } })));
  await oldPending;
  assert.equal(h.api.view(newDraft).revision, 2);
  assert.equal(h.api.view(oldDraft), undefined, 'stale revision result must not enter the cache');
});

test('a normal recalculation cannot clear a known fidelity failure', async () => {
  const h = harness();
  const d = h.getDraft();
  const first = h.api.calculate(d, true);
  await tick();
  h.requests[0].response.resolve(jsonResponse(result(1, {
    verification: { roundTrip: false, allocated: [1], gems: { '1:1': 'gem-a' } },
  })));
  await first;
  assert.ok(h.api.view(d).discrepancies.length);
  assert.equal(h.api.issuesFor(d,{}).find(x=>x.code==='FIDELITY_FAILED')?.severity,'error');
  assert.equal(h.api.skillDps(d,1).note,'核验未通过');
  const second = h.api.calculate(d);
  await tick();
  h.requests[1].response.resolve(jsonResponse(result(1, { verification: undefined })));
  await second;
  assert.ok(h.api.view(d).discrepancies.length);
  assert.equal(h.api.view(d).verification.roundTrip, false);
});

test('switching drafts rejects results even if the request resolves before its abort handler', async () => {
  const h = harness();
  const a = h.getDraft();
  const pendingA = h.api.calculate(a);
  await tick();
  const b = draft('build-b', 1);
  h.setDraft(b);
  const pendingB = h.api.calculate(b);
  await tick();
  h.requests[1].response.resolve(jsonResponse(result(1)));
  await pendingB;
  h.requests[0].response.resolve(jsonResponse(result(1, { baseline: { stats: { Life: 999 }, equipped: {} } })));
  await pendingA;
  assert.equal(h.api.view(a), undefined);
  assert.equal(h.api.view(b).baseline.stats.Life, 100);
});

test('version mismatch, malformed snapshot, failed HTTP and engine errors are rejected', async () => {
  const wrongVersion = harness();
  const p1 = wrongVersion.api.simulate('<xml/>', 4);
  await tick();
  wrongVersion.requests[0].response.resolve(jsonResponse(result(4, { version: '0.25.0' })));
  await assert.rejects(p1);

  const wrongRevision = harness();
  const p2 = wrongRevision.api.simulate('<xml/>', 4);
  await tick();
  wrongRevision.requests[0].response.resolve(jsonResponse(result(3)));
  await assert.rejects(p2);

  const importedSnapshot = harness();
  const p3 = importedSnapshot.api.simulate('<xml/>', 4);
  await tick();
  importedSnapshot.requests[0].response.resolve(jsonResponse(result(4, { snapshot: true })));
  await assert.rejects(p3);

  const badStats = harness();
  const p4 = badStats.api.simulate('<xml/>', 4);
  await tick();
  badStats.requests[0].response.resolve(jsonResponse(result(4, { baseline: { stats: { Life: NaN } } })));
  await assert.rejects(p4);

  const httpFailure = harness();
  const p5 = httpFailure.api.simulate('<xml/>', 4);
  await tick();
  httpFailure.requests[0].response.resolve(jsonResponse({ error: 'bridge exploded' }, false));
  await assert.rejects(p5, /bridge exploded/);

  const noEngine = harness({ available: false });
  await assert.rejects(noEngine.api.simulate('<xml/>', 4));
  assert.equal(noEngine.requests.length, 0, 'unavailable engine must not call compare');
  const status = await noEngine.api.status();
  assert.equal(status.engine.available, false);
  assert.match(noEngine.api.bar(noEngine.getDraft()), /data-lab="setup"[^>]*>安装离线引擎/);
  assert.doesNotMatch(noEngine.api.bar(noEngine.getDraft()), /data-lab="calc"/);
});

test('DPS waits for a click, then runs without prompting', async()=>{
  const h=harness(),d=h.getDraft(),ui=h.bind();await h.api.status();
  h.context.confirm=()=>assert.fail('unexpected confirmation');
  assert.equal(h.api.skillDps(d,1).note,'待计算');
  assert.match(h.api.bar(d),/>计算DPS</);
  assert.equal(h.requests.length,0);
  ui.click('calc');await tick();assert.equal(h.requests.length,1);
  h.requests[0].response.resolve(jsonResponse(result(1)));await tick();
  assert.equal(h.api.view(d).baseline.stats.Life,100);
});

test('a failed retry of the same revision cannot masquerade as a live result',async()=>{
  const h=harness(),d=h.getDraft();
  const ok=h.api.calculate(d);await tick();h.requests[0].response.resolve(jsonResponse(result(1)));await ok;
  assert.equal(h.api.view(d).baseline.stats.Life,100);
  const retry=h.api.calculate(d);await tick();
  assert.throws(()=>h.api.choose(d,[1]),/等待/);
  h.requests[1].response.resolve(jsonResponse({error:'failed'},false));await retry;
  assert.equal(h.api.view(d),undefined);assert.equal(h.api.skillDps(d,1).note,'计算失败');
  assert.doesNotMatch(h.api.bar(d),/本机实算/);
  assert.doesNotMatch(h.api.bar({...d,payload:'reused revision'}),/failed/);
  const again=h.api.calculate(d);await tick();h.requests[2].response.resolve(jsonResponse(result(1)));await again;
  assert.equal(h.api.view(d).baseline.stats.Life,100);
});

test('failed recalculation preserves the draft and previous successful revision', async () => {
  const h = harness();
  const first = h.getDraft();
  let pending = h.api.calculate(first);
  await tick();
  h.requests[0].response.resolve(jsonResponse(result(1)));
  await pending;
  h.setDraft(draft('build-a', 2));
  const second = h.getDraft();
  pending = h.api.calculate(second);
  await tick();
  h.requests[1].response.resolve(jsonResponse({ error: 'parse failed' }, false));
  await pending;
  assert.equal(h.getDraft().payload, second.payload);
  assert.equal(h.api.view(first).baseline.stats.Life, 100);
  assert.equal(h.api.view(second), undefined);
  assert.match(h.api.bar(second, []), /parse failed/);
});

test('cancel aborts in-flight work and suppresses late success and late errors', async () => {
  const h = harness();
  const d = h.getDraft();
  const pending = h.api.calculate(d);
  await tick();
  h.api.cancel();
  assert.equal(h.requests[0].options.signal.aborted, true);
  const renders = h.renders();
  h.requests[0].response.resolve(jsonResponse(result(1)));
  await pending;
  assert.equal(h.api.view(d), undefined);
  assert.equal(h.renders(), renders, 'cancelled request must not render again');

  const again = h.api.calculate(d);
  await tick();
  h.api.cancel();
  h.requests[1].response.resolve(jsonResponse({ error: 'late failure' }, false));
  await again;
  assert.doesNotMatch(h.api.bar(d, []), /late failure/);
});

test('explicit calculate ignores inactive drafts and non-PoB sources', async () => {
  const h = harness();
  await h.api.calculate(draft('different', 1));
  await h.api.calculate(draft('build-a', 2));
  await h.api.calculate(draft('build-a', 1, { source: 'custom' }));
  assert.equal(h.requests.length, 0);
});

test('auto recalculation starts through the public change binding and debounces rapid edits', async () => {
  const h = harness();
  const ui = h.bind();
  ui.change(true);
  await tick();
  assert.equal(h.timers.size, 0, 'enabling auto calculates immediately');
  h.requests[0].response.resolve(jsonResponse(result(1)));
  await tick();
  await tick();

  h.setDraft(draft('build-a', 2));
  h.change();
  assert.equal(h.timers.size, 1);
  h.setDraft(draft('build-a', 3));
  h.change();
  assert.equal(h.timers.size, 1, 'rapid edits replace the pending debounce timer');
  await h.runTimers();
  assert.equal(h.requests.length, 2, 'only the latest edit triggers a compare');
  assert.equal(JSON.parse(h.requests[1].options.body).revision, 3);
  assert.equal(JSON.parse(h.requests[1].options.body).buildXml, '<build id="build-a" rev="3"/>');
  h.requests[1].response.resolve(jsonResponse(result(3)));
  await tick();
  await tick();
  assert.equal(h.api.view(h.getDraft()).revision, 3);

  ui.change(false);
  h.setDraft(draft('build-a', 4));
  h.change();
  assert.equal(h.timers.size, 0, 'disabling auto removes pending recalculation');
  assert.equal(h.requests.length, 2);
});

test('auto recalculation rejects a result after another edit cancels it', async () => {
  const h = harness();
  const ui = h.bind();
  ui.change(true);
  h.setDraft(draft('build-a', 2));
  h.change();
  await h.runTimers();
  assert.equal(h.requests.length, 2);
  h.setDraft(draft('build-a', 3));
  h.change();
  assert.equal(h.requests[1].options.signal.aborted, true);
  h.requests[1].response.resolve(jsonResponse(result(2)));
  await tick();
  assert.equal(h.api.view(h.getDraft()), undefined);
  await h.runTimers();
  assert.equal(JSON.parse(h.requests[2].options.body).revision, 3);
  h.requests[2].response.resolve(jsonResponse(result(3)));
  await tick();
  await tick();
  assert.equal(h.api.view(h.getDraft()).revision, 3);
});

test('external or failed library changes stop automatic recalculation', async () => {
  for (const detail of [{ external: true }, { failed: true }]) {
    const h = harness();
    const ui = h.bind();
    ui.change(true);
    await tick();
    await tick();
    h.requests[0].response.resolve(jsonResponse(result(1)));
    await tick();
    await tick();
    h.setDraft(draft('build-a', 2));
    h.change(detail);
    assert.equal(h.timers.size, 0);
    assert.doesNotMatch(h.api.bar(h.getDraft(), []), /data-auto checked/);
  }
});

test('verify flag and candidate XML are forwarded by simulate', async () => {
  const h = harness();
  const pending = h.api.simulate('<xml/>', 7, { verify: true, candidate: '<candidate/>' });
  await tick();
  assert.deepEqual(JSON.parse(h.requests[0].options.body), {
    buildXml: '<xml/>', revision: 7, verify: true, candidateXml: '<candidate/>',
  });
  assert.equal(h.requests[0].options.headers['Content-Type'], 'application/json');
  h.requests[0].response.resolve(jsonResponse(result(7)));
  await pending;
});
