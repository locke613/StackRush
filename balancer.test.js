'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const model = require('./balancer');
const idDesign = require('./idmachine');

test('Balancer imports validate the complete bounded routing configuration', () => {
  const partial = { strategy: 'weighted', weights: [2, 5], down: [3, 2] };
  const config = model.validate(partial);
  assert.equal(config.weights.length, 16);
  assert.deepEqual(config.weights.slice(0, 3), [2, 5, 1]);
  assert.deepEqual(config.down, [2, 3]);
  partial.weights[1] = 10;
  assert.equal(config.weights[1], 5);
  assert.deepEqual(model.validate(config), config);
  for (const invalid of [
    null, [], { strategy: 'random' }, { typo: true }, { key: '  ' },
    { key: 'x'.repeat(65) }, { weights: [0] }, { weights: [11] },
    { weights: [1.5] }, { weights: Array(17).fill(1) }, { down: [-1] },
    { down: [2, 2] }, { down: [16] }, { down: ['1'] },
  ]) assert.throws(() => model.validate(invalid), /INVALID_BALANCER/);
});

test('Ingress requires the entire directed path and resolves each API independently', () => {
  assert.equal(model.ingress({ edges: [[0, 1]] }, 1), true);
  const graph = {
    nodes: [
      { id: 0, type: 'user' }, { id: 1, type: 'api' }, { id: 2, type: 'api' },
      { id: 5, type: 'lb', balancer: { strategy: 'hash', key: 'uid' }, offline: true },
    ],
    edges: [[0, 1], [5, 2]],
  };
  assert.equal(model.ingress(graph, 2), false);
  assert.deepEqual(model.routes(graph), {});
  graph.edges.push([0, 5]);
  assert.deepEqual(model.routes(graph), {
    2: { id: 5, offline: true, config: model.normalize(graph.nodes[3].balancer) },
  });
  graph.nodes[3].type = 'redis';
  assert.equal(model.ingress(graph, 2), false);
});

test('Smooth weighted round robin preserves proportions, skips stopped targets and resets credits on resize', () => {
  const c = model.normalize({ strategy: 'weighted', weights: [4, 2, 1] });
  const state = {};
  const pick = (n, count = 3) => Array.from({ length: n }, () => model.pick(c, count, {}, state));
  assert.deepEqual(pick(7), [0, 1, 0, 2, 0, 1, 0]);
  pick(3);
  c.down = [0];
  assert.deepEqual(pick(6), [1, 2, 1, 1, 2, 1]);
  c.down = [0, 1, 2];
  assert.deepEqual(pick(1), [-1]);
  c.down = [];
  assert.deepEqual(pick(3, 2), [0, 1, 0]);
  assert.deepEqual(pick(5, 1), [0, 0, 0, 0, 0]);
});

test('Hash affinity remaps only affected keys and falls back to round robin for absent or non-scalar fields', () => {
  const config = model.normalize({ strategy: 'hash', key: 'uid' });
  const keys = Array.from({ length: 300 }, (_, i) => ({ uid: '热-' + i }));
  const before = keys.map((req) => model.pick(config, 4, req));
  assert.equal(new Set(before).size, 4);
  config.down = [2];
  keys.forEach((req, i) => {
    const after = model.pick(config, 4, req);
    assert.notEqual(after, 2);
    if (before[i] !== 2) assert.equal(after, before[i]);
  });
  const state = {};
  const route = (input) => model.pick(config, 4, input, state);
  for (const uid of [false, 0, '']) assert.equal(route({ uid }), route({ uid }));
  assert.deepEqual([{}, { uid: null }, { uid: [] }, { uid: {} }].map(route), [0, 1, 3, 0]);
});

global.self = global;
Function('require', require('./runtime'))(require);
require('./sandbox')();
const counter = 'machine.state.n = (machine.state.n || 0) + 1; return [machine.index, machine.state.n];';
async function run(config, extra = {}) {
  let data;
  global.postMessage = (message) => { data = message; };
  await global.onmessage({
    data: structuredClone({
      cmd: 'run', api: 1, fleets: { 1: 3 }, requests: [{}], source: counter, services: [],
      balancers: { 1: { id: 8, config } }, ...extra,
    }),
  });
  assert.ok(data && !data.error, data?.error);
  return data;
}

test('LB dispatch occurs before execution, survives sends and keeps separate backend state', async () => {
  const config = { strategy: 'weighted', weights: [2, 1], down: [2] };
  const first = await run(config, { setup: 'if (typeof machine !== "undefined") throw Error();' });
  const next = await run(config, { state: first.state, requests: [{}, {}] });
  assert.deepEqual([first.responses[0], ...next.responses].map((r) => r.body), [[0, 1], [1, 1], [0, 2]]);
  assert.equal(next.state.time, 3.75);
  assert.equal(next.responses[0].time, 2.25);
  assert.equal(next.responses[0].ms, 0.25);
  assert.deepEqual(next.responses[0].lb, { id: 8, strategy: 'weighted', ms: 0.25, offline: false });
  assert.deepEqual(next.traces, []);
});

test('Session affinity selects the same handler state across sends and failover', async () => {
  const config = { strategy: 'hash', key: 'client_id' };
  const req = { client_id: 0 };
  const first = await run(config, { requests: [req, req, {}] });
  const [a, b, fallback] = first.responses;
  assert.equal(a.lb.fallback, false);
  assert.equal(fallback.lb.fallback, true);
  assert.deepEqual(b.body, [a.workerIndex, 2]);
  config.down = [a.workerIndex];
  const second = await run(config, { state: first.state, requests: [req, req] });
  assert.notEqual(second.responses[0].workerIndex, a.workerIndex);
  assert.equal(second.responses[1].workerIndex, second.responses[0].workerIndex);
  config.down = [];
  const third = await run(config, { state: second.state, requests: [req] });
  assert.equal(third.responses[0].workerIndex, a.workerIndex);
});

test('The ingress hop delays downstream calls once and does not become a service operation', async () => {
  const service = { id: 2, type: 'redis', kind: 'redis', alias: 'redis', connected: true };
  const options = { source: 'machine.work(2); return redis.incr("n");', services: [service] };
  const first = await run({}, options);
  const [response] = first.responses;
  const [call] = first.traces;
  assert.equal(first.traces.length, 1);
  assert.equal(call.op, 'incr');
  assert.equal(call.time, response.time + response.lb.ms);
  assert.equal(response.ms, response.lb.ms + call.ms + 2);
  const blocked = await run({ down: [0, 1, 2] }, { ...options, state: first.state });
  assert.deepEqual(blocked.traces, []);
  const next = await run({}, { ...options, state: blocked.state });
  assert.equal(next.responses[0].body, 2);
});

test('Partition, offline ingress and empty target sets return 503 without invoking a handler or advancing the cursor', async () => {
  const step = { api: 1, input: {}, connected: [], handler: counter };
  const partition = { ...step, effects: [{ id: 8, kind: 'partition' }] };
  const batch = await run({}, { cmd: 'test', steps: [step, partition, step] });
  assert.deepEqual(batch.responses.map((r) => r.status), [200, 503, 200]);
  assert.deepEqual(batch.responses.map((r) => r.workerIndex), [0, undefined, 1]);
  assert.equal(batch.responses[1].lb.offline, true);
  const blocked = await run({ down: [0, 1, 2] }, { state: batch.state });
  assert.deepEqual(blocked.state.machines, batch.state.machines);
  assert.equal(blocked.responses[0].status, 503);
  assert.equal(blocked.responses[0].lb.offline, false);
  const offline = await run({}, { balancers: { 1: { id: 8, offline: true } } });
  assert.equal(offline.responses[0].status, 503);
  assert.equal(offline.responses[0].ms, 0.25);
  assert.equal(offline.state.machines, undefined);
  const restored = await run({}, { state: blocked.state });
  assert.deepEqual(restored.responses[0].body, [2, 1]);
});

test('Load tests may resolve ingress per step and do not route direct APIs through another pool', async () => {
  const step = { input: {}, connected: [], handler: counter, servers: 2, api: 1 };
  const first = { ...step, lb: { id: 8, config: { down: [0] } } };
  const direct = { ...step, api: 2 };
  const out = await run({}, {
    cmd: 'test', balancers: {}, fleets: { 2: 2 }, steps: [first, direct, first, direct],
  });
  assert.deepEqual(out.responses.map((r) => r.body), [[1, 1], [0, 1], [1, 2], [1, 1]]);
  assert.deepEqual(out.responses.map((r) => r.ms), [0.25, 0, 0.25, 0]);
});

test('ID machine identity stays aligned with the load-balanced API backend', async () => {
  const d = { ...idDesign.defaults(), workers: 2 };
  const out = await run({ down: [0] }, {
    source: 'return [machine.index, nextId()];', idSource: idDesign.deploy(d),
    idMode: d.mode, idWorkers: d.workers, requests: [{}, {}, {}],
  });
  assert.ok(out.responses.every((r) => r.status === 200 && r.workerIndex === 1 &&
    r.idWorker === 1 && r.body[0] === 1));
  assert.equal(new Set(out.responses.map((r) => r.body[1])).size, 3);
});
