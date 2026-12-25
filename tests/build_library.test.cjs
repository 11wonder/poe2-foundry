'use strict';

// Pure Node regression tests: the browser globals and the small IndexedDB
// surface used by assets/build-library.js are simulated locally. No packages.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');

const source = fs.readFileSync(path.join(__dirname, '..', 'assets', 'build-library.js'), 'utf8');
const STORAGE_KEY = 'p2f.build.library.v2';
const DB_NAME = 'p2f.build.library.v3';

function fakeIndexedDB() {
  const databases = new Map();
  let nextPutError = null;

  function database(name) {
    if (!databases.has(name)) databases.set(name, { version: 0, store: undefined });
    return databases.get(name);
  }

  class FakeTransaction {
    constructor(db, write) {
      this.db = db;
      this.write = write;
      this.error = null;
      this.done = false;
      this.pending = 0;
      this.handling = false;
      const request = operation => {
        const req = {};
        this.pending++;
        queueMicrotask(() => {
          this.handling = true;
          try {
            req.result = operation();
            req.onsuccess?.({ target: req });
          } catch (error) {
            req.error = error;
            this.error ||= error;
            req.onerror?.({ target: req });
          } finally {
            this.handling = false;
            this.pending--;
            this.scheduleCompletion();
          }
        });
        return req;
      };
      this.store = {
        get: key => request(() => this.db.store?.get(key)),
        put: (value, key) => request(() => {
          if (nextPutError) {
            const error = nextPutError;
            nextPutError = null;
            throw error;
          }
          if (this.db.store) this.db.store.set(key, structuredClone(value));
        }),
      };
    }
    objectStore(name) {
      assert.equal(name, 'library');
      return this.store;
    }
    scheduleCompletion() {
      queueMicrotask(() => {
        if (this.done || this.pending || this.handling) return;
        if (this.error) this.abort();
        else this.complete();
      });
    }
    abort() {
      if (this.done) return;
      this.done = true;
      queueMicrotask(() => this.onabort?.({ target: this }));
    }
    complete() {
      if (this.done) return;
      this.done = true;
      queueMicrotask(() => this.oncomplete?.({ target: this }));
    }
  }

  return {
    open(name, version) {
      const req = {};
      const db = database(name);
      queueMicrotask(() => {
        if (version > db.version) {
          req.result = {
            createObjectStore: storeName => {
              assert.equal(storeName, 'library');
              db.store = new Map();
            },
            close() {},
            transaction: (_storeName, mode) => new FakeTransaction(db, mode !== 'readonly'),
          };
          db.version = version;
          req.onupgradeneeded?.({ target: req });
        } else {
          req.result = {
            close() {},
            transaction: () => new FakeTransaction(db, true),
          };
        }
        req.onsuccess?.({ target: req });
      });
      return req;
    },
    failNextPut(error) { nextPutError = error; },
    state(name = DB_NAME) {
      return structuredClone(database(name).store?.get('state'));
    },
  };
}

class FakeCustomEvent {
  constructor(type, options = {}) {
    this.type = type;
    this.detail = options.detail;
  }
}

function harness({ storage = new Map(), indexedDB = fakeIndexedDB() } = {}) {
  const listeners = new Map();
  const events = [];
  const localStorage = {
    getItem: key => storage.has(key) ? storage.get(key) : null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: key => storage.delete(key),
    key: index => [...storage.keys()][index] ?? null,
    get length() { return storage.size; },
  };
  const window = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(event) { events.push(event); },
  };
  const context = vm.createContext({
    indexedDB, localStorage, window, crypto: { randomUUID },
    CustomEvent: FakeCustomEvent,
    BroadcastChannel: undefined,
    Promise, Date, JSON, Map, Error, String, Boolean, Array, TextEncoder,
    PobCodec: { invalidate: payload => `invalidated:${payload}` },
  });
  vm.runInContext(source, context, { filename: 'build-library.js' });
  return { library: window.BuildLibrary, events, indexedDB, storage };
}

const eventsOf = (h, type) => h.events.filter(event => event.type === `p2f-library-${type}`);
const role = (overrides = {}) => ({
  source: 'pob2', filename: 'build.xml', alias: 'Test role', payload: 'payload-1',
  edited: false, statsSnapshot: { dps: 100 }, metadata: { updatedAt: '2026-01-01T00:00:00.000Z' },
  ...overrides,
});
const derive = (source, payload, filename) => ({
  source, payload, filename, edited: false, statsSnapshot: {}, metadata: {},
});
async function multipartHistory() {
  const h = harness();
  await h.library.ready;
  let d = h.library.save(role({ payload: '原始' + '火'.repeat(500) }));
  await h.library.flush();
  d = h.library.save({ ...d, payload: '编辑' + '雪'.repeat(500) });
  await h.library.flush();
  h.library.pin(d, '跨卷命名快照');
  await h.library.flush();
  d = h.library.load();
  d = h.library.save({ ...d, payload: '新版' + '⚡'.repeat(300) });
  await h.library.flush();
  d = h.library.restore(d, 'undo', derive);
  await h.library.flush();
  return { h, parts: h.library.backupParts(false, 2048) };
}
const backupFor = roles => JSON.stringify({ format: 'p2f-library', version: 1, roles });

test('migrates the v2 localStorage library into the v3 journal and uses the valid active role', async () => {
  const storage = new Map([
    ['p2f_active_build_id_v1', 'second'],
    ['p2f_build_documents_v1', JSON.stringify([
      role({ id: 'first', alias: 'First' }),
      role({ id: 'second', alias: 'Second', edited: true, payload: 'payload-2' }),
    ])],
  ]);
  const h = harness({ storage });
  await h.library.ready;
  assert.equal(h.library.status().problem, '');
  assert.equal(h.indexedDB.state().serial, 0);
  assert.equal(h.library.list().length, 2);
  assert.equal(h.library.load().id, 'second');
  // Edited PoB payloads must be invalidated during legacy migration.
  assert.equal(h.library.load().payload, 'invalidated:payload-2');
  assert.deepEqual(structuredClone(h.library.load().statsSnapshot), {});
  assert.equal(eventsOf(h, 'change').filter(event => event.detail.initial).length, 1);
});

test('renaming a background role preserves the selected role across commits', async () => {
  const h=harness();await h.library.ready;
  const first=h.library.save(role()), second=h.library.save(role({alias:'Active'}));
  h.library.save({...first,alias:'Renamed'});await h.library.flush();
  assert.equal(h.library.load().id,second.id);
  assert.equal(h.indexedDB.state().active,second.id);
  assert.equal(h.library.list().find(x=>x.id===first.id).alias,'Renamed');
});

test('a QuotaExceededError rejects flush, restores committed state, and preserves the unsaved backup', async () => {
  const h = harness();
  await h.library.ready;
  const saved = h.library.save(role());
  h.indexedDB.failNextPut(Object.assign(new Error('disk full'), { name: 'QuotaExceededError' }));

  // save() is optimistic; flush() exposes the transaction result.
  assert.equal(h.library.load().id, saved.id);
  assert.equal(h.library.status().pending, 1);
  await assert.rejects(h.library.flush(), /浏览器存储空间不足/);
  assert.deepEqual(h.library.list(), []);
  assert.equal(h.library.status().pending, 0);
  assert.equal(h.library.status().rescue, true);
  assert.match(h.library.status().problem, /未保存/);
  assert.equal(h.indexedDB.state().serial, 0);
  assert.equal(eventsOf(h, 'committed').length, 0);
  assert.equal(eventsOf(h, 'change').filter(event => event.detail.failed).length, 1);
  assert.equal(eventsOf(h, 'error').length, 1);
  assert.equal(JSON.parse(h.library.backup()).roles.length, 0);
  const unsaved = JSON.parse(h.library.recoveryBackup());
  assert.equal(unsaved.format, 'p2f-library');
  assert.equal(unsaved.roles.length, 1);
  assert.equal(unsaved.roles[0].current.payload, 'payload-1');
});

test('repeated failed saves retain every draft and restore the newest first', async () => {
  const h = harness();
  await h.library.ready;
  h.library.save(role({ payload: 'committed' }));
  await h.library.flush();

  for (const payload of ['draft-older', 'draft-newer']) {
    h.indexedDB.failNextPut(Object.assign(new Error('disk full'), { name: 'QuotaExceededError' }));
    h.library.save({ ...h.library.load(), payload });
    await assert.rejects(h.library.flush(), /空间不足/);
  }

  const unsaved = JSON.parse(h.library.recoveryBackup());
  assert.deepEqual(unsaved.roles.map(row => row.current.payload), ['draft-newer', 'draft-older']);

  const restored = harness();
  await restored.library.ready;
  assert.equal(restored.library.importBackup(JSON.stringify(unsaved), derive), 2);
  await restored.library.flush();
  assert.deepEqual(Array.from(restored.library.list(), row => row.payload), ['draft-newer', 'draft-older']);
  assert.equal(restored.library.load().payload, 'draft-newer');
});

test('rejects a stale cross-tab write without overwriting the newer committed state', async () => {
  const indexedDB = fakeIndexedDB();
  const first = harness({ indexedDB });
  const second = harness({ indexedDB });
  await Promise.all([first.library.ready, second.library.ready]);

  // Tab two commits first while tab one still holds serial 0 in memory.
  second.library.save(role({ alias: 'Newer tab', payload: 'newer-payload' }));
  await second.library.flush();
  assert.equal(second.indexedDB.state().serial, 1);
  assert.equal(second.library.load().alias, 'Newer tab');

  first.library.save(role({ alias: 'Stale tab', payload: 'stale-payload' }));
  await assert.rejects(first.library.flush(), /另一页面已更新角色库/);
  assert.equal(first.library.load().alias, 'Newer tab');
  assert.equal(first.library.load().payload, 'newer-payload');
  assert.equal(first.indexedDB.state().serial, 1);
  assert.equal(first.indexedDB.state().rows[0].alias, 'Newer tab');
  assert.equal(eventsOf(first, 'committed').length, 0);
  first.library.save(role({ alias: 'After conflict', payload: 'retry-payload' }));
  await first.library.flush();
  assert.equal(first.library.status().problem, '');
  assert.equal(first.library.load().alias,'After conflict');
  assert.equal(JSON.parse(first.library.recoveryBackup()).roles[0].current.payload,'stale-payload');
  assert.equal(JSON.parse(first.library.backup()).roles.length,2);
});

test('stale activation never creates a fake rescue or blocks later writes', async () => {
  const indexedDB=fakeIndexedDB(),a=harness({indexedDB});
  await a.library.ready;
  const original=a.library.save(role());await a.library.flush();
  const b=harness({indexedDB});await b.library.ready;
  b.library.save({...b.library.load(),alias:'Newest'});await b.library.flush();
  a.library.activate(original.id);
  await assert.rejects(a.library.flush(),/另一页面已更新/);
  assert.equal(a.library.status().rescue,false);
  const newest=a.library.load();assert.equal(newest.alias,'Newest');
  a.library.save({...newest,alias:'Retry'});await a.library.flush();
  assert.equal(a.library.load().alias,'Retry');
});

test('failed optimistic batch can be retried and preserves edits even after a queued delete', async () => {
  const h=harness();await h.library.ready;
  const d=h.library.save(role());await h.library.flush();
  h.indexedDB.failNextPut(Object.assign(new Error('disk full'),{name:'QuotaExceededError'}));
  h.library.save({...d,payload:'draft-to-recover'});
  h.library.remove(d.id);
  await assert.rejects(h.library.flush(),/空间不足/);
  assert.equal(h.library.load().payload,d.payload);
  assert.equal(JSON.parse(h.library.recoveryBackup()).roles[0].current.payload,'draft-to-recover');
  h.library.save({...h.library.load(),payload:'next-committed'});await h.library.flush();
  assert.equal(JSON.parse(h.library.backup()).roles[0].current.payload,'next-committed');
  h.library.clearRecovery();assert.equal(h.library.status().rescue,false);
});

test('recovery log survives a new page and clearRecovery persists across another restart', async () => {
  const storage = new Map(), indexedDB = fakeIndexedDB();
  const first = harness({ storage, indexedDB });
  await first.library.ready;
  indexedDB.failNextPut(Object.assign(new Error('disk full'), { name: 'QuotaExceededError' }));
  first.library.save(role({ payload: 'persisted-draft' }));
  await assert.rejects(first.library.flush(), /空间不足/);

  const reopened = harness({ storage, indexedDB });
  await reopened.library.ready;
  assert.equal(reopened.library.status().rescue, true);
  assert.equal(JSON.parse(reopened.library.recoveryBackup()).roles[0].current.payload, 'persisted-draft');

  first.library.clearRecovery();
  const cleared = harness({ storage, indexedDB });
  await cleared.library.ready;
  assert.equal(cleared.library.status().rescue, false);
  assert.deepEqual(JSON.parse(cleared.library.recoveryBackup()).roles, []);
});

test('clearing one page recovery does not delete another page later log', async () => {
  const storage = new Map(), indexedDB = fakeIndexedDB();
  const first = harness({ storage, indexedDB });
  const second = harness({ storage, indexedDB });
  await Promise.all([first.library.ready, second.library.ready]);

  indexedDB.failNextPut(Object.assign(new Error('disk full'), { name: 'QuotaExceededError' }));
  first.library.save(role({ payload: 'first-page-draft' }));
  await assert.rejects(first.library.flush(), /空间不足/);

  indexedDB.failNextPut(Object.assign(new Error('disk full'), { name: 'QuotaExceededError' }));
  second.library.save(role({ payload: 'second-page-draft' }));
  await assert.rejects(second.library.flush(), /空间不足/);

  first.library.clearRecovery();
  const reopened = harness({ storage, indexedDB });
  await reopened.library.ready;
  const payloads = JSON.parse(reopened.library.recoveryBackup()).roles.map(row => row.current.payload);
  assert.deepEqual(payloads, ['second-page-draft']);
});

test('localStorage failure marks recovery memory-only without changing committed roles', async () => {
  const storage = new Map();
  const h = harness({ storage });
  await h.library.ready;
  const committed = h.library.save(role({ payload: 'committed-payload' }));
  await h.library.flush();
  const before = h.library.backup();

  storage.set = () => { throw Object.assign(new Error('localStorage full'), { name: 'QuotaExceededError' }); };
  h.indexedDB.failNextPut(Object.assign(new Error('disk full'), { name: 'QuotaExceededError' }));
  h.library.save({ ...committed, payload: 'memory-only-draft' });
  await assert.rejects(h.library.flush(), /空间不足/);

  assert.equal(h.library.status().memoryOnly, true);
  assert.equal(JSON.parse(h.library.recoveryBackup()).roles[0].current.payload, 'memory-only-draft');
  assert.equal(h.library.load().payload, 'committed-payload');
  assert.equal(h.library.backup(), before);
});

test('small recovery budget keeps a current-only copy across reload and full history on the live page',async()=>{
  const storage=new Map(),indexedDB=fakeIndexedDB(),h=harness({storage,indexedDB});
  await h.library.ready;
  const original=h.library.save(role());await h.library.flush();
  storage.set=function(k,v){if(v.includes('"history"'))throw Error('quota');return Map.prototype.set.call(this,k,v)};
  indexedDB.failNextPut(new Error('failed write'));
  h.library.save({...original,payload:'last edit'});await assert.rejects(h.library.flush());
  assert.ok(JSON.parse(h.library.recoveryBackup()).roles[0].history);
  const reopened=harness({storage,indexedDB});await reopened.library.ready;
  assert.ok(reopened.library.status().compact);
  const [part]=reopened.library.backupParts(true);
  assert.equal(JSON.parse(part).roles[0].history,undefined);
  reopened.library.importBackup(part,derive);await reopened.library.flush();
  assert.equal(reopened.library.load().payload,'last edit');
  assert.equal(reopened.library.list().length,2);
});

test('backupParts splits 501 roles into independently importable JSON volumes', async () => {
  const h = harness();
  await h.library.ready;
  for (let i = 0; i < 501; i++) h.library.save(role({ alias: `Role ${i}`, payload: `payload-${i}` }));
  await h.library.flush();

  const parts = h.library.backupParts();
  assert.equal(parts.length, 2);
  assert.equal(parts.reduce((sum, part) => sum + JSON.parse(part).roles.length, 0), 501);
  for (const part of parts) {
    assert.equal(typeof part, 'string');
    assert.ok(JSON.parse(part).roles.length <= 500);
    const restored = harness();
    await restored.library.ready;
    assert.equal(restored.library.importBackup(part, derive), JSON.parse(part).roles.length);
    await restored.library.flush();
    assert.equal(restored.library.list().length, JSON.parse(part).roles.length);
  }
});

test('small mixed v1/v2 volumes preserve multibyte payloads under reverse assembly', async () => {
  const h = harness();
  await h.library.ready;
  h.library.save(role({ alias: 'Small', payload: 'tiny' }));
  await h.library.flush();
  const multibyte = '火焰'.repeat(180) + '🧪'.repeat(60);
  h.library.save(role({ alias: 'Multibyte', payload: multibyte }));
  await h.library.flush();

  const parts = h.library.backupParts(false, 2048);
  const formats = new Set(parts.map(part => JSON.parse(part).format));
  assert.ok(formats.has('p2f-library') && formats.has('p2f-history'));
  for (const part of parts) assert.ok(new TextEncoder().encode(part).length <= 2048);

  const restored = harness();
  await restored.library.ready;
  assert.equal(restored.library.importParts(parts.map(part => JSON.parse(part)).reverse(), derive), 2);
  await restored.library.flush();
  assert.equal(restored.library.list().length, 2);
  assert.equal(restored.library.list().find(row => row.alias === 'Multibyte').payload, multibyte);
});

test('reverse-assembled history volumes retain named pins and undo/redo', async () => {
  const { parts } = await multipartHistory();
  const historyParts = parts.map(part => JSON.parse(part)).filter(part => part.format === 'p2f-history');
  assert.ok(historyParts.length > 1);
  assert.equal(new Set(historyParts.map(part => part.id)).size, 1);

  const restored = harness();
  await restored.library.ready;
  assert.equal(restored.library.importParts(parts.map(part => JSON.parse(part)).reverse(), derive), 1);
  await restored.library.flush();
  let d = restored.library.load();
  assert.equal(d.payload, '编辑' + '雪'.repeat(500));
  assert.equal(restored.library.logFor(d).pins[0].title, '跨卷命名快照');
  d = restored.library.restore(d, 'redo', derive);
  await restored.library.flush();
  assert.equal(d.payload, '新版' + '⚡'.repeat(300));
  d = restored.library.restore(d, 'undo', derive);
  await restored.library.flush();
  assert.equal(d.payload, '编辑' + '雪'.repeat(500));
  d = restored.library.restore(d, 'pin', derive, 0);
  await restored.library.flush();
  assert.equal(d.payload, '编辑' + '雪'.repeat(500));
});

test('missing duplicate and wrong-group history volumes never write partial state', async () => {
  const { parts } = await multipartHistory();
  const { parts: otherParts } = await multipartHistory();
  const data = parts.map(part => JSON.parse(part));
  const target = harness();
  await target.library.ready;
  target.library.save(role({ alias: 'Existing', payload: 'committed' }));
  await target.library.flush();
  const before = target.library.backup();
  const serial = target.indexedDB.state().serial;

  const wrong = JSON.parse(JSON.stringify(data));
  const wrongPart = wrong.find(part => part.format === 'p2f-history');
  const otherPart = otherParts.map(part => JSON.parse(part)).find(part => part.format === 'p2f-history');
  wrongPart.id = otherPart.id;
  wrongPart.total = otherPart.total;
  const cases = [
    data.slice(0, -1),
    [...data, data[0]],
    [...wrong, ...otherParts.map(part => JSON.parse(part))],
  ];
  for (const input of cases) {
    assert.throws(() => target.library.importParts(input, derive), /不完整|重复|匹配|无效/);
    assert.equal(target.library.backup(), before);
    assert.equal(target.indexedDB.state().serial, serial);
  }
});

test('new saves over 12 MiB are rejected synchronously without changing state', async () => {
  const h = harness();
  await h.library.ready;
  h.library.save(role({ payload: 'committed-payload' }));
  await h.library.flush();
  const before = h.library.backup();
  const serial = h.indexedDB.state().serial;

  assert.throws(() => h.library.save(role({ payload: 'x'.repeat(12 * 1024 * 1024 + 1) })));
  assert.equal(h.library.backup(), before);
  assert.equal(h.library.load().payload, 'committed-payload');
  assert.equal(h.library.list().length, 1);
  assert.equal(h.indexedDB.state().serial, serial);
});

test('a failed backup import is atomic: no partial rows, history, active role, or serial are committed', async () => {
  const h = harness();
  await h.library.ready;
  const existing = h.library.save(role({ alias: 'Existing' }));
  await h.library.flush();
  const beforeState = h.indexedDB.state();
  const beforeBackup = h.library.backup();
  const entry = source => ({ source, filename: 'build.xml', alias: 'Imported', payload: 'imported-payload', edited: false });
  const history = current => ({ original: current, past: [], future: [], pins: [] });
  const incoming = [
    { current: entry('pob2'), history: history(entry('pob2')) },
    { current: entry('ninja-build'), history: history(entry('ninja-build')) },
  ];

  assert.throws(
    () => h.library.importBackup(backupFor(incoming), (source, payload) => {
      if (source === 'ninja-build') throw new Error('synthetic parse failure');
      return derive(source, payload, 'build.xml');
    }),
    /synthetic parse failure/,
  );
  assert.equal(h.library.list().length, 1);
  assert.equal(h.library.load().id, existing.id);
  assert.equal(h.library.status().pending, 0);
  assert.equal(h.library.status().problem, '');
  assert.equal(h.library.backup(), beforeBackup);
  assert.deepEqual(h.indexedDB.state(), beforeState);
});

test('a failed restore leaves the current document and undo history unchanged', async () => {
  const h = harness();
  await h.library.ready;
  const original = h.library.save(role({ payload: 'original-payload' }));
  await h.library.flush();
  const current = h.library.save(role({ ...original, payload: 'current-payload' }));
  await h.library.flush();
  const before = h.library.backup();
  const beforeHistory = h.library.logFor(current);

  assert.throws(() => h.library.restore(current, 'undo', () => {
    throw new Error('synthetic restore failure');
  }), /synthetic restore failure/);
  assert.equal(h.library.load().payload, 'current-payload');
  assert.equal(h.library.load().revision, current.revision);
  assert.equal(h.library.backup(), before);
  assert.deepEqual(h.library.logFor(current), beforeHistory);
  assert.equal(h.library.status().pending, 0);
  assert.equal(h.library.status().problem, '');
});

test('eight roles survive interleaved edits, refreshes, restore and the 20-step history cap', async () => {
  let storage = new Map(), indexedDB = fakeIndexedDB();
  let h = harness({ storage, indexedDB });
  await h.library.ready;
  const names = Array.from({ length: 8 }, (_, i) => `Stress ${i}`);
  const shadow = new Map();
  for (const name of names) {
    const payload = `${name}:initial`;
    h.library.save(role({ alias: name, payload }));
    shadow.set(name, { current: payload, original: payload, past: [], future: [] });
  }
  await h.library.flush();
  let active = names.at(-1);
  const row = name => h.library.list().find(item => item.alias === name);
  async function verify() {
    assert.equal(h.library.list().length, names.length);
    assert.equal(h.library.load().alias, active);
    for (const name of names) {
      const expected = shadow.get(name), log = h.library.logFor(row(name));
      assert.equal(row(name).payload, expected.current);
      assert.equal(log.original.payload, expected.original);
      assert.equal(log.past.length, expected.past.length);
      assert.equal(log.future.length, expected.future.length);
      assert.ok(log.past.length <= 20 && log.future.length <= 20);
    }
  }
  for (let step = 0; step < 160; step++) {
    const name = names[step % names.length], expected = shadow.get(name);
    const op = step % 5;
    if (op === 0 || op === 4) {
      expected.past.push(expected.current);
      expected.past = expected.past.slice(-20);
      expected.current = `${name}:${step}`;
      expected.future = [];
      h.library.save({ ...row(name), payload: expected.current });
    } else if (op === 1) {
      active = names[(names.indexOf(name) + 1) % names.length];
      h.library.activate(row(active).id);
    } else if (op === 2 && expected.past.length) {
      expected.future.push(expected.current);
      expected.current = expected.past.pop();
      h.library.restore(row(name), 'undo', derive);
    } else if (op === 3 && expected.future.length) {
      expected.past.push(expected.current);
      expected.past = expected.past.slice(-20);
      expected.current = expected.future.pop();
      h.library.restore(row(name), 'redo', derive);
    }
    await h.library.flush();
    await verify();
    if (step === 39) {
      const restored = harness();
      await restored.library.ready;
      restored.library.importBackup(h.library.backup(), derive);
      await restored.library.flush();
      h = restored; storage = h.storage; indexedDB = h.indexedDB;
      active = h.library.list()[0].alias;
    } else if (step === 79) {
      h = harness({ storage, indexedDB });
      await h.library.ready;
    }
    await verify();
  }
  for (const name of names) {
    const expected = shadow.get(name);
    if (!expected.past.length) continue;
    expected.future.push(expected.current);
    expected.current = expected.past.pop();
    h.library.restore(row(name), 'undo', derive);
    expected.past.push(expected.current);
    expected.past = expected.past.slice(-20);
    expected.current = expected.future.pop();
    h.library.restore(row(name), 'redo', derive);
  }
  for (let step = 0; step < 25; step++) {
    const expected = shadow.get(names[0]);
    expected.past.push(expected.current);
    expected.past = expected.past.slice(-20);
    expected.current = `${names[0]}:cap:${step}`;
    expected.future = [];
    h.library.save({ ...row(names[0]), payload: expected.current });
  }
  await h.library.flush();
  await verify();
  assert.equal(h.library.logFor(row(names[0])).past.length, 20);
});
