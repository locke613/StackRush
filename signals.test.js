'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validate, start, tick, compile } = require('./signals');
const custom = require('./custom');
global.self = global;
Function('require', require('./runtime'))(require);
require('./sandbox')();

const wire = (from, to, out = 0, reset = false) => ({ from, to, out, reset });
function board(types, wires) {
  return {
    nodes: types.map((type, i) => ({ id: i + 1, x: i % 7, y: Math.floor(i / 7), type })),
    wires,
  };
}
function pulse(b, keys, state = start()) {
  tick(b, state, keys);
  while (state.pending.length && !state.limited) tick(b, state);
  return state;
}
async function worker(job) {
  let result;
  global.postMessage = (data) => (result = data);
  await global.onmessage({ data: structuredClone(job) });
  assert.ok(result && !result.error, result?.error);
  return result;
}

test('A clean board keeps parallel and loop wires, defaults and positions without editor metadata', () => {
  const raw = board(
    ['source', 'gate', 'count', 'delay', 'lamp'],
    [{ from: 1, to: 2 }, wire(1, 2), wire(2, 2, 1), wire(2, 3, 0, true)]
  );
  raw.nodes[0].x = 6;
  raw.nodes[0].y = 4;
  raw.nodes[0].dragging = true;
  raw.wires[0].color = 'orange';
  const b = validate(raw);
  assert.deepEqual(b.nodes[0], { id: 1, x: 6, y: 4, type: 'source' });
  assert.equal(b.nodes[1].open, true);
  assert.equal(b.nodes[2].n, 2);
  assert.equal(b.nodes[3].n, 2);
  assert.deepEqual(b.wires[0], b.wires[1]);
  assert.deepEqual(b, validate(b));
  b.nodes[0].x = 1;
  b.wires[0].from = 4;
  assert.equal(raw.nodes[0].x, 6);
  assert.equal(raw.wires[0].from, 1);
});

test('Reject invalid layouts, endpoints, ports, settings and keys', () => {
  const valid = board(['source', 'lamp', 'memory', 'count', 'gate'], []);
  const invalid = [
    board([], []),
    board(['lamp'], []),
    board(['source', 'source'], []),
    board(['source', 'other'], []),
    board(['source'], Array(97).fill(wire(1, 1))),
  ];
  for (const w of [
    wire(1, 10),
    wire(2, 3),
    wire(3, 1),
    wire(1, 2, 1),
    wire(3, 2, 2),
    wire(1, 5, 0, true),
    wire(3, 4, 0, 1),
    wire(4, 2, 1),
  ])
    invalid.push({ ...valid, wires: [w] });
  for (const [i, field, value] of [
    [0, 'id', 2],
    [0, 'id', 0],
    [0, 'x', 1],
    [0, 'x', 7],
    [1, 'y', 5],
    [1, 'x', 1.5],
    [3, 'n', 10],
    [3, 'n', 0],
    [3, 'n', 0.1],
    [4, 'open', 1],
  ]) {
    const b = structuredClone(valid);
    b.nodes[i][field] = value;
    invalid.push(b);
  }
  for (const b of invalid) assert.throws(() => validate(b));
  const state = start();
  assert.throws(() => tick(valid, state, ['A', 'X']), /key/);
  assert.deepEqual(state, start());
});

test('Delays add n ticks to wire travel and parallel lamps consume pulses in stable order', () => {
  const b = board(['source', 'delay', 'lamp', 'lamp'], [wire(1, 2), wire(1, 3), wire(1, 3), wire(2, 4)]);
  b.nodes[1].n = 3;
  const state = start();
  assert.equal(tick(b, state, ['B']), state);
  assert.deepEqual(state.events, [{ id: 1, key: 'B', kind: 'send', out: 0 }]);
  assert.equal(state.pending.length, 3);
  assert.equal(state.outputs.length, 0);
  tick(b, state);
  assert.deepEqual(
    state.events.map((e) => e.kind),
    ['delay', 'lamp', 'lamp']
  );
  assert.equal(state.pending[0].due, 6);
  assert.equal(state.cells[3].B, 2);
  tick(b, state);
  assert.deepEqual(state.events, []);
  pulse(b, [], state);
  assert.deepEqual(state.outputs, [
    { id: 3, key: 'B', time: 2 },
    { id: 3, key: 'B', time: 2 },
    { id: 4, key: 'B', time: 6 },
  ]);
  assert.equal(state.time, 6);
});

test('A gate toggles in flight, routing one key to the reset ports while preserving other keys', () => {
  const b = board(
    ['source', 'gate', 'memory', 'count', 'lamp', 'lamp', 'lamp'],
    [
      wire(1, 2),
      wire(2, 3),
      wire(2, 4),
      wire(2, 3, 1, true),
      wire(2, 4, 1, true),
      wire(3, 5),
      wire(3, 6, 1),
      wire(4, 7),
    ]
  );
  const state = pulse(b, ['A', 'B']);
  assert.deepEqual(
    state.outputs.map((o) => o.id),
    [5, 5]
  );
  tick(b, state, ['A']);
  b.nodes[1].open = false;
  tick(b, state);
  assert.deepEqual(state.events, [{ id: 2, key: 'A', kind: 'closed', out: 1 }]);
  tick(b, state);
  assert.deepEqual(
    state.events.map((e) => e.kind),
    ['reset', 'reset']
  );
  assert.deepEqual(state.cells[3], { A: 0, B: 1, C: 0 });
  assert.deepEqual(state.cells[4], { A: 0, B: 1, C: 0 });
  b.nodes[1].open = true;
  pulse(b, ['A', 'B'], state);
  assert.deepEqual(
    state.outputs.slice(2).map((o) => [o.key, o.id]),
    [
      ['A', 5],
      ['B', 6],
      ['B', 7],
    ]
  );
  assert.deepEqual(state.cells[4], { A: 1, B: 0, C: 0 });
});

test('A self-resetting memory remembers duplicate keys for one tick. Counters fire every nth arrival', () => {
  const b = board(
    ['source', 'memory', 'count', 'lamp'],
    [wire(1, 2), wire(2, 2, 0, true), wire(2, 3), wire(2, 3, 1), wire(3, 4)]
  );
  b.nodes[2].n = 3;
  const state = tick(b, start(), ['A', 'A', 'B', 'A', 'A', 'A', 'A']);
  tick(b, state);
  assert.deepEqual(
    state.events.map((e) => e.kind),
    ['first', 'seen', 'first', 'seen', 'seen', 'seen', 'seen']
  );
  tick(b, state);
  assert.equal(state.events.filter((e) => e.kind === 'fire').length, 2);
  assert.equal(state.events.filter((e) => e.kind === 'wait').length, 5);
  assert.deepEqual(state.cells[2], { A: 0, B: 0, C: 0 });
  assert.deepEqual(state.cells[3], { A: 0, B: 1, C: 0 });
  tick(b, state);
  assert.equal(state.cells[4].A, 2);
});

test('Bounded fan-out and runaway feedback cannot wedge a board or create a successful live reply', async () => {
  const loop = board(['source', 'gate'], [wire(1, 2), wire(2, 2)]);
  const state = pulse(loop, ['C']);
  assert.equal(state.limited, true);
  assert.equal(state.pending.length, 0);
  assert.ok(state.time <= 512);
  const branched = pulse({ ...loop, wires: [...loop.wires, wire(2, 2)] }, ['A']);
  assert.equal(branched.limited, true);
  assert.ok(branched.time < 12);
  const out = await worker({
    cmd: 'run',
    api: 1,
    requests: [{}],
    services: [
      {
        id: 2,
        type: 'custom',
        kind: 'custom',
        alias: 'custom',
        connected: true,
        ...custom.service(compile(loop)),
      },
    ],
    source: 'return custom.request("A","C");',
  });
  assert.equal(out.responses[0].status, 500);
  assert.match(out.responses[0].error, /Signal limit/);
});

test('The compiled board and live requests match the tick model for delays, suppressed signals and persistent counters', async () => {
  const b = board(
    ['source', 'memory', 'count', 'delay', 'lamp', 'lamp'],
    [wire(1, 2), wire(2, 4), wire(4, 5), wire(2, 3, 1), wire(3, 6)]
  );
  const c = custom.validate(compile(b));
  assert.equal(c.nodes, 1);
  const keys = ['A', 'A', 'B', 'A', 'A', 'B', 'B'];
  const state = start();
  const expected = keys.map((key) => {
    const before = state.outputs.length,
      time = state.time;
    pulse(b, [key], state);
    return {
      outputs: state.outputs.slice(before).map((o) => ({ ...o, time: o.time - time })),
      ticks: state.time - time,
    };
  });
  assert.deepEqual(expected[1], { outputs: [], ticks: 3 });
  const demo = await worker({
    cmd: 'experiment',
    source: custom.program(c),
    input: { config: c },
    count: 1,
  });
  assert.equal(demo.value.failure, null);
  assert.deepEqual(
    demo.value.world.history.map((r) => r.value),
    expected.slice(0, 3)
  );
  const service = {
    id: 2,
    type: 'custom',
    kind: 'custom',
    alias: 'custom',
    connected: true,
    ...custom.service(c),
  };
  const job = { cmd: 'run', api: 1, services: [service], source: 'return custom.request("A",req.key);' };
  const first = await worker({ ...job, requests: keys.slice(0, 2).map((key) => ({ key })) });
  const second = await worker({
    ...job,
    state: first.state,
    requests: keys.slice(2).map((key) => ({ key })),
  });
  const responses = [...first.responses, ...second.responses];
  assert.deepEqual(
    responses.map((r) => r.body),
    expected
  );
  assert.deepEqual(
    responses.map((r) => r.ms),
    expected.map((r) => r.ticks)
  );
  assert.deepEqual(second.state.stores[2].world.nodes.A.disk.cells, state.cells);
});

test('A deployed pattern shares one timeline, including idle ticks and delayed memory resets', async () => {
  const b = board(
    ['source', 'memory', 'delay', 'lamp', 'lamp'],
    [wire(1, 2), wire(2, 4), wire(2, 3), wire(3, 2, 0, true), wire(2, 5, 1)]
  );
  const pattern = 'AA..AB';
  const expected = start();
  for (const key of pattern) tick(b, expected, key === '.' ? [] : [key]);
  while (expected.pending.length) tick(b, expected);
  assert.deepEqual(
    expected.outputs.map((o) => [o.id, o.key, o.time]),
    [
      [4, 'A', 3],
      [5, 'A', 4],
      [4, 'A', 7],
      [4, 'B', 8],
    ]
  );
  const config = custom.validate(compile(b));
  const service = {
    id: 2,
    type: 'custom',
    kind: 'custom',
    alias: 'custom',
    connected: true,
    ...custom.service(config),
  };
  const result = await worker({
    cmd: 'run',
    api: 1,
    services: [service],
    source: 'return custom.request("A",req);',
    requests: [{ pattern }, { pattern: 'C' + '.'.repeat(63) }, { pattern: '.' }, { key: 'B' }],
  });
  const [timeline, trailing, idle, single] = result.responses;
  assert.deepEqual(timeline.body, { outputs: expected.outputs, ticks: expected.time });
  assert.equal(timeline.ms, expected.time);
  assert.equal(trailing.body.ticks, 64);
  assert.deepEqual(idle.body, { outputs: [], ticks: 1 });
  assert.deepEqual(single.body.outputs, [{ id: 4, key: 'B', time: 3 }]);
  const invalid = await worker({
    cmd: 'run',
    api: 1,
    services: [service],
    source: 'return custom.request("A",req);',
    requests: ['', 'A'.repeat(65), 'Aa', 'A.1', null, 42].map((pattern) => ({ pattern })),
  });
  for (const response of invalid.responses) assert.match(response.error, /1 to 64 ticks/);
});

test('The largest allowed board fits the deployed source budget', () => {
  const b = board(['source', ...Array(34).fill('gate')], []);
  for (const n of b.nodes) n.id = Number.MAX_SAFE_INTEGER - n.id;
  b.wires = Array.from({ length: 96 }, () => wire(b.nodes[1].id, b.nodes[2].id, 1));
  assert.ok(custom.validate(compile(b)).source.length <= 16000);
});
