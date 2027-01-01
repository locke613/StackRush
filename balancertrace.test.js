'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runInNewContext } = require('node:vm');
const { readFileSync } = require('node:fs');
const trafficModel = require('./traffic');
const balancerModel = require('./balancer');
const read = (name) => readFileSync(require.resolve(name), 'utf8');
const journal = read('./journal') + '\n' + read('./fleet');
const ui = { lbOffline: 'LB offline', lbUnavailable: 'No healthy backend' };
const lb = { id: 2, strategy: 'hash', key: 'tenant', ms: 0.25, offline: false };
const event = (out, traces = []) => ({
  api: 1, language: 'java', path: 'GET /item', input: { tenant: 'A' },
  out: { time: 5, ms: 2.25, status: 200, body: 'a', ...out },
  traces,
});

function record(batch) {
  const graph = {
    nodes: [
      { id: 0, type: 'user' }, { id: 1, type: 'api', servers: 3 },
      { id: 2, type: 'lb', balancer: { strategy: 'hash', key: 'tenant', down: [1] } },
    ],
    edges: [[0, 2], [2, 1]],
  };
  return runInNewContext(journal + `
    recordRequests(batch, []);
    const small = manualFleet(findNode(1));
    trafficModel.resize(findNode(1), 5);
    ({ small, large: manualFleet(findNode(1)), logs: projectJournal() });`, {
    ui, trafficModel, balancerModel, graph, batch, activeProject: { id: 1 },
    langNames: { java: 'Java' }, storeState: { time: 11 },
    findNode: (id) => graph.nodes[id],
    lbStrategyName: (name) => name,
    pad: (n) => String(n).padStart(2, '0'),
  });
}

test('Balancer and API journals share the trace and preserve actual worker indices after scaling', () => {
  const batch = [
    event({ lb, workerIndex: 2 }),
    event({ lb: { ...lb, fallback: true }, time: 8, workerIndex: 0, status: 503 }),
  ];
  const { small, large, logs } = record(batch);
  const [routed, fallback] = logs.get(2);
  assert.equal(routed.trace, batch[0].trace);
  assert.equal(routed.workerIndex, 2);
  assert.match(routed.detail, /tenant → API #1 · M03/);
  assert.match(fallback.detail, /roundRobin → API #1 · M01/);
  for (const fleet of [small, large]) {
    assert.equal(fleet.machines[1].down, true);
    assert.equal(fleet.machines[1].logs.length, 0);
    assert.equal(fleet.machines[0].errors, 1);
    const [request, reply] = fleet.machines[2].logs;
    assert.equal(request.trace, routed.trace);
    assert.equal(request.time, routed.time + routed.ms);
    assert.equal(reply.ms, 2);
  }
  assert.equal(large.machines.length, 5);
  assert.equal(large.machines[4].down, false);
});

test('A rejected request stops at the balancer and cannot appear in API logs', () => {
  const batch = [true, false].map((offline) => event({ status: 503, lb: { ...lb, offline } }));
  const { logs } = record(batch);
  assert.ok(!logs.has(1));
  assert.equal(logs.get(2).length, 2);
  assert.ok(logs.get(2)[0].detail.endsWith(ui.lbOffline));
  assert.ok(logs.get(2)[1].detail.endsWith(ui.lbUnavailable));
  assert.ok(batch.every((e) => e.trace && e.machine == null));
});

test('Manual parcels follow both ingress links in reverse on replies, including DB fills', () => {
  const source = read('./conveyor');
  const send = source.slice(source.indexOf('function send(batch)'), source.indexOf('function reset()'));
  const plan = (e) => {
    const rows = runInNewContext(send + '\nsend([e]); sequence;', {
      e, sequence: [], exit() {}, motion: true, clock: 0,
      trafficModel, writeOp: trafficModel.isWrite, manual: trafficModel.audience([]),
    });
    return Array.from(rows, (r, i) => {
      assert.equal(r.at, i * r.ms);
      return (r.back ? '←' : '→') + r.key + (r.fail ? '!' : '');
    });
  };
  assert.deepEqual(plan(event({})), ['→0-1', '←0-1']);
  assert.deepEqual(plan(event({ lb, status: 503 })), ['→0-2', '←0-2!']);
  assert.deepEqual(plan(event({ lb, workerIndex: 0 }, [
    { id: 3, from: 1, op: 'get', loader: true, hit: false },
    { id: 4, from: 3, op: 'query', origin: true },
    { id: 3, from: 1, op: 'set', local: true },
  ])), ['→0-2', '→2-1', '→1-3', '→3-4', '←3-4', '←1-3', '←2-1', '←0-2']);
});
