'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const idDesign = require('./idmachine');

global.self = global;
Function('require', require('./runtime'))(require);
require('./sandbox')();

async function job(data) {
  let result;
  global.postMessage = (message) => {
    result = message;
  };
  await global.onmessage({ data: structuredClone(data) });
  return result;
}

const experiment = (source, input = null, count = 1) => job({ cmd: 'experiment', source, input, count });

const mysql = { id: 3, type: 'mysql', kind: 'mysql', alias: 'mysql', connected: true };
const seed = {
  table: 'links',
  ddl: 'CREATE TABLE links(id INTEGER PRIMARY KEY)',
  fields: ['id'],
  rows: [{ id: 7 }],
};
const batch = (source, options = {}) =>
  job({ cmd: 'run', api: 1, services: [], requests: [{}], source, ...options });

test('Experiments receive JSON and count in a fresh QuickJS context without service access', async () => {
  const input = { labels: ['a', '"\\\n', '雪'], enabled: true };
  const result = await experiment(
    `globalThis.touched = true;
     return {
       labels: Array.from({ length: count }, (_, i) => input.labels[i % input.labels.length]),
       access: [typeof document, typeof fetch, typeof __io, typeof mysql, typeof process]
     };`,
    input,
    4
  );
  assert.deepEqual(result, {
    value: { labels: [...input.labels, 'a'], access: Array(5).fill('undefined') },
  });
  assert.deepEqual(await experiment('return [typeof touched, count, input];', false, 0), {
    value: ['undefined', 0, false],
  });
  assert.deepEqual(await experiment('return null;'), { value: null });
});

test('Experiments report invalid programs, thrown errors and non-JSON or asynchronous results', async () => {
  assert.equal((await experiment('return 1;', null, 0.5)).error, 'INVALID_COUNT');
  assert.equal((await experiment('throw Error("bad input");')).error, 'bad input');
  assert.ok((await experiment('return )')).error);
  assert.equal((await experiment('return Promise.resolve(42);')).error, 'SYNC_ONLY');
  for (const source of ['return 1n;', 'return { rate: Infinity };', 'return;']) {
    assert.equal((await experiment(source)).error, 'INVALID_RESULT');
  }
});

test('Wire budgets count UTF-8 bytes in both directions', async () => {
  assert.equal((await experiment('return 1;', '雪'.repeat(700000))).error, 'INPUT_LIMIT');
  assert.equal((await experiment('return "雪".repeat(700000);')).error, 'RESULT_LIMIT');
});

test('An experiment hitting memory or time limits cannot poison the next execution', async () => {
  assert.match((await experiment('return new ArrayBuffer(64000000);')).error, /memory/i);
  assert.match((await experiment('while (true) {}')).error, /interrupt|timeout/i);
  assert.deepEqual(await experiment('return count + 1;'), { value: 2 });
});

test('Blank MySQL accepts a custom schema and leaves seeded MySQL and Spanner projects intact', async () => {
  const blank = { blank: true, services: [mysql] };
  const fresh = await batch('return mysql.all("SELECT name FROM sqlite_master")', blank);
  assert.deepEqual(fresh.responses[0].body, []);
  assert.deepEqual(fresh.views[3], []);
  const custom = await batch('mysql.run("CREATE TABLE inbox(id INTEGER)");', {
    ...blank,
    state: fresh.state,
  });
  const restored = await batch('return mysql.all("SELECT * FROM inbox")', {
    ...blank,
    state: custom.state,
  });
  assert.deepEqual(restored.responses[0].body, []);
  assert.deepEqual(
    restored.views[3].map((v) => v.name),
    ['inbox']
  );
  const normal = await batch('return mysql.query("SELECT id FROM links")', { services: [mysql], seed });
  assert.deepEqual(normal.responses[0].body, { id: 7 });
  const spanner = { id: 4, kind: 'spanner', type: 'spanner', alias: 'spanner', connected: true };
  const mixed = await batch('return 1;', { blank: true, services: [mysql, spanner], seed });
  assert.deepEqual(mixed.views[3], []);
  assert.deepEqual(
    mixed.views[4].map((v) => v.name),
    []
  );
  const seeded = await batch('return 1;', { services: [spanner], seed });
  assert.deepEqual(
    seeded.views[4].map((v) => v.name),
    ['Accounts', 'Receipts', 'links']
  );
});

const counter = `machine.state.hits = (machine.state.hits || 0) + 1;
return [machine.index, machine.state.hits];`;

test('Round-robin workers retain isolated state across request batches and per-API test steps', async () => {
  const fleets = { 1: 2, 8: 1 };
  const first = await batch(counter, { fleets, requests: [{}, {}, {}] });
  assert.deepEqual(
    first.responses.map((r) => r.body),
    [
      [0, 1],
      [1, 1],
      [0, 2],
    ]
  );
  const next = await job({
    cmd: 'test',
    fleets,
    state: first.state,
    services: [],
    steps: [8, 1, 8, 1].map((api) => ({ api, connected: [], input: {}, handler: counter })),
  });
  assert.deepEqual(
    next.responses.map((r) => r.body),
    [
      [0, 1],
      [1, 2],
      [0, 2],
      [0, 3],
    ]
  );
  assert.deepEqual(
    next.responses.map((r) => r.workerIndex),
    [0, 1, 0, 0]
  );
  const plain = await batch('return typeof machine;');
  assert.equal(plain.responses[0].body, 'undefined');
  assert.ok(!('workerIndex' in plain.responses[0]));
  assert.ok(!('machines' in plain.state));
});

test('Oversized state, thrown errors and unserializable changes preserve the last good snapshot', async () => {
  const { responses } = await batch(
    `machine.state.hits = (machine.state.hits || 0) + 1;
    if (req.big) machine.state.payload = '雪'.repeat(3000);
    if (req.bad) machine.state.payload = 1n;
    if (req.fail) throw Error('oops');
    return machine.state.hits;`,
    { fleets: { 1: 1 }, requests: [{}, { big: true }, { bad: true }, { fail: true }, {}] }
  );
  assert.deepEqual(
    responses.map((r) => r.status),
    [200, 500, 500, 500, 200]
  );
  assert.ok(responses.every((r) => r.workerIndex === 0));
  assert.equal(responses[1].error, 'STATE_LIMIT');
  assert.equal(responses[4].body, 2);
});

test('ID designs and handler state share a worker index and preserve the counter in blank mode', async () => {
  const design = { ...idDesign.defaults(), workers: 2, mode: 'single' };
  const out = await batch('return [machine.index, nextId()];', {
    fleets: { 1: 3 },
    idSource: idDesign.deploy(design),
    idMode: design.mode,
    idWorkers: design.workers,
    blank: true,
    setup: 'await Promise.resolve();',
    services: [mysql],
    requests: [{}, {}, {}],
  });
  assert.deepEqual(
    out.responses.map((r) => r.body),
    [
      [0, '1'],
      [1, '2'],
      [0, '3'],
    ]
  );
  assert.deepEqual(
    out.responses.map((r) => r.workerIndex),
    [0, 1, 0]
  );
  assert.ok(out.responses.every((r) => r.workerIndex === r.idWorker));
  assert.deepEqual(
    out.views[3].map((v) => v.name),
    ['id_counter']
  );
});

test('Setup runs once before the first batch with all services, then restores route permissions', async () => {
  const options = {
    fleets: { 1: 2 },
    blank: true,
    services: [{ ...mysql, connected: false }],
    setup: `await mysql.run('CREATE TABLE queue(id INTEGER PRIMARY KEY)');
      await mysql.run('INSERT INTO queue VALUES (?)', [5]); console.log('ready');`,
  };
  const first = await batch('return [machine.index, typeof mysql];', options);
  assert.equal(first.state.setupDone, true);
  assert.deepEqual(first.responses[0].body, [0, 'undefined']);
  assert.deepEqual(first.traces, []);
  const second = await batch('return mysql.query("SELECT id FROM queue");', {
    ...options,
    services: [mysql],
    state: first.state,
  });
  assert.equal(second.responses[0].workerIndex, 1);
  assert.deepEqual(second.responses[0].body, { id: 5 });
  assert.equal(second.traces.length, 1);
  const replay = await job({
    ...options,
    cmd: 'test',
    api: 1,
    steps: [
      { api: 1, input: {}, connected: [3], handler: 'return mysql.query("SELECT id FROM queue");' },
    ],
  });
  assert.equal(replay.responses[0].workerIndex, 0);
  assert.deepEqual(replay.responses[0].body, { id: 5 });
  assert.equal(replay.traces.length, 1);
});

test('A failing setup aborts the entire batch with an explanatory error', async () => {
  for (const setup of ['throw Error("bad schema")', 'return reply(409, "bad schema")']) {
    const out = await batch('throw Error("should not run");', { setup });
    assert.match(out.error, /^SETUP · .*bad schema/);
    assert.ok(!out.state && !out.responses);
  }
});
