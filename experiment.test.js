'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { datasets, ddlFor, makeNode } = require('./policy');
const { steps, history, evaluate } = require('./experiment');
const billing = require('./billing');

global.self = global;
Function('require', require('./runtime'))(require);
global.pythonSource = require('./grammars').pythonSource;
require('./sandbox')();
const d = datasets[0];
const services = ['redis', 'mysql'].map((kind, i) => ({
  ...makeNode(kind, i + 4, 70, 30, d),
  kind,
  alias: kind,
  connected: true,
}));
const graph = {
  nodes: [{ id: 1, type: 'api', servers: 2 }, { id: 2, type: 'api', servers: 1 }, ...services],
  edges: [
    [0, 1],
    [0, 2],
    [1, 4],
    [2, 4],
    [1, 5],
  ],
  routes: [
    { method: 'POST', path: '/x', api: 1, language: 'python', source: 'return redis.incr("hits")' },
    { method: 'GET', path: '/x', api: 2, language: 'java', source: 'return redis.get("hits");' },
    { method: 'GET', path: '/missing', api: 1, source: 'return notFound();' },
    { method: 'GET', path: '/bad', api: 1, source: 'throw Error("broken")' },
    { method: 'GET', path: '/read', api: 1, source: 'return redis.get("hits");' },
  ],
};
async function execute(plan) {
  let result;
  global.postMessage = (msg) => (result = msg);
  await global.onmessage({
    data: structuredClone({
      cmd: 'test',
      steps: plan,
      services,
      fleets: { 1: 2, 2: 1 },
      api: 1,
      state: { time: 0, stores: {} },
      seed: { ...d, ddl: ddlFor(d, true) },
    }),
  });
  assert.ok(result && !result.error, result?.error);
  return result;
}

const read = { route: 'GET /read', input: { key: '42' } };
const write = { route: 'POST /x', input: { key: '10' } };
const cfg = { rates: [60], p95: 100, success: 99, timeout: 200 };
const pass = Array(36).fill(true);
test('A plan cycles the same input across six phases, preserving independent API connections', () => {
  const plan = steps(graph, [write, read, { route: 'GET /x', input: {} }], { key: 'user' });
  assert.equal(plan.length, 36);
  assert.deepEqual(
    plan.slice(0, 3).map((s) => s.api),
    [1, 1, 2]
  );
  assert.deepEqual(
    plan.slice(0, 3).map((s) => s.servers),
    [2, 2, 1]
  );
  assert.deepEqual(plan[0].connected, [4, 5]);
  assert.deepEqual(plan[2].connected, [4]);
  assert.equal(plan[35].businessKey, 'user');
  assert.equal(plan[35].phase, 5);
  assert.deepEqual(
    plan.flatMap((s, i) => (s.advance ? [i] : [])),
    [6, 12, 18, 24, 30]
  );
  plan[0].input.key = 'changed';
  assert.equal(plan[3].input.key, '10');
  assert.equal(write.input.key, '10');
});

test('Worker traces, machine indexes and bodies survive JS, Python, Java and cache eviction', async () => {
  const requests = Array(36).fill(read);
  requests[0] = write;
  requests[1] = { route: 'GET /x', input: {} };
  const plan = steps(graph, requests, { fault: 'flush', target: 'redis', begin: 1, end: 3 });
  assert.deepEqual(
    plan.filter((s) => s.flushes.length).map((s) => s.flushes),
    [[4]]
  );
  const data = await execute(plan),
    log = history(plan, data);
  assert.deepEqual(log[0], {
    i: 0,
    phase: 0,
    route: 'POST /x',
    input: write.input,
    status: 200,
    body: 1,
    error: '',
    ms: 1,
    cpuMs: 0,
    worker: 0,
    calls: ['redis.incr'],
  });
  assert.deepEqual(log[1].calls, ['redis.get']);
  assert.equal(log[1].body, 1);
  assert.equal(log[1].worker, 0);
  assert.equal(log[2].worker, 1);
  assert.equal(log[5].body, 1);
  assert.equal(log[6].body, null);
  assert.equal(evaluate(plan, data, services, cfg).checks, 36);
});

test('A checker can accept HTTP misses without changing worker results or hiding thrown errors', async () => {
  const requests = Array(36).fill(read);
  requests[5] = { route: 'GET /missing', input: {} };
  const plan = steps(graph, requests),
    data = await execute(plan);
  const defaultReport = evaluate(plan, data, services, cfg);
  assert.equal(defaultReport.checks, 35);
  assert.equal(defaultReport.firstFailure, 5);
  assert.equal(defaultReport.maxPassingRps, 0);
  const report = evaluate(plan, data, services, cfg, pass);
  assert.equal(report.checks, 36);
  assert.equal(report.firstFailure, null);
  assert.equal(report.maxPassingRps, 60);
  assert.equal(report.points[0].success, 100);
  assert.equal(history(plan, data)[5].status, 404);
  const rejections = [...pass];
  rejections[6] = 'stale read';
  rejections[8] = false;
  const failed = evaluate(plan, data, services, { ...cfg, success: 0 }, rejections);
  assert.equal(failed.firstFailure, 6);
  assert.equal(failed.checks, 34);
  assert.ok(!failed.points[0].pass);
  assert.ok(failed.points[0].success < 100);
});

test('Missing routes, ambiguous endpoints, compiler errors and disconnected APIs fail in isolation', async () => {
  const candidate = {
    ...graph,
    edges: [
      [0, 1],
      [1, 4],
    ],
    routes: [
      ...graph.routes,
      { ...graph.routes[4], api: 2 },
      { method: 'GET', path: '/invalid', api: 1, language: 'java', source: 'return ( ;' },
    ],
  };
  const plan = steps(candidate, [
    { route: 'GET /unknown', input: {} },
    read,
    { ...read, api: 1 },
    { route: 'GET /x', input: {} },
    { route: 'GET /invalid', input: {} },
    { route: 'GET /bad', input: {} },
  ]);
  const data = await execute(plan),
    log = history(plan, data);
  assert.deepEqual(
    log.slice(0, 6).map((row) => row.status),
    [503, 503, 200, 503, 503, 500]
  );
  assert.match(log[1].error, /Ambiguous/);
  assert.match(log[5].error, /broken/);
  const result = evaluate(plan, data, services, cfg, pass);
  assert.equal(result.checks, 6);
  assert.equal(result.firstFailure, 0);
  assert.equal(result.points[0].pass, false);
});

test('Failure windows resolve aliases per candidate and duplicate whole requests only within the window', async () => {
  const failure = { fault: 'partition', target: 'redis', begin: 2, end: 4 };
  const plan = steps(graph, [read], failure);
  const log = history(plan, await execute(plan));
  assert.deepEqual(
    log.filter((r) => r.error).map((r) => r.phase),
    [...Array(6).fill(2), ...Array(6).fill(3)]
  );
  const other = steps(graph, [read], { ...failure, target: 'redis_6' });
  assert.ok(other.every((s) => !s.effects.length));
  const repeat = steps(graph, [write, read], { fault: 'duplicate', begin: 1, end: 2 });
  assert.deepEqual(
    repeat.flatMap((s, i) => (s.duplicate ? [i] : [])),
    [7, 9, 11]
  );
  assert.equal(repeat[7].path, write.route);
  assert.deepEqual(repeat[7].input, write.input);
  assert.equal(repeat[13].path, read.route);
});

test('Per-request advance replaces the phase delay and duplicate deliveries use the original request index', () => {
  const requests = [
    { ...write, advance: 0 },
    { ...read, advance: 0.125 },
    read,
    { ...write, advance: 31536000 },
  ];
  const plan = steps(graph, requests, { fault: 'duplicate', begin: 2, end: 3 });
  assert.deepEqual(
    plan.slice(0, 4).map((s) => s.advance),
    [0, 0.125, 0, 31536000]
  );
  assert.equal(plan[6].advance, 1);
  assert.equal(plan[12].advance, 0);
  assert.deepEqual(
    plan.slice(12, 18).map((s) => s.requestIndex),
    [0, 0, 2, 2, 0, 0]
  );
  assert.equal(plan[13].advance, 0);
  assert.equal(plan[15].advance, 0);
  const repeated = steps(graph, [{ ...read, advance: 12 }], { fault: 'duplicate' });
  assert.equal(repeated[0].advance, 12);
  assert.equal(repeated[1].advance, 0);
  for (const advance of [-1, 31536001, null, '1', NaN, Infinity])
    assert.throws(() => steps(graph, [{ ...read, advance }]), /advance/);
});

test('Resource saturation, burst phases and billing are measured from the same compact replay', () => {
  const plan = steps(graph, [read]);
  const data = {
    responses: plan.map(() => ({ status: 200, body: 1, ms: 8, time: 0, idWorker: 2 })),
    traces: plan.map((_, idx) => ({ idx, id: 5, name: 'mysql', from: 1, ms: 8, time: 0, op: 'query' })),
  };
  const snapshot = structuredClone(data);
  assert.equal(history(plan, data)[0].worker, 2);
  const result = evaluate(plan, data, services, { ...cfg, rates: [60, 2100] });
  assert.deepEqual(data, snapshot);
  assert.deepEqual(result, JSON.parse(JSON.stringify(result)));
  assert.equal(result.maxPassingRps, 60);
  const [low, high] = result.points;
  assert.equal(low.hotspot, '');
  assert.equal(low.throughput, 60);
  assert.equal(low.traffic.calls[5], 60);
  assert.equal(low.traffic.rps, 60);
  assert.ok(billing.estimate(graph, low.traffic).total > 0);
  assert.match(high.hotspot, /mysql · M\d+/);
  assert.ok(high.success < 60);
  assert.ok(high.timeouts > 0);
  assert.ok(high.resources.find((r) => r.name === 'mysql').wait > 0);
  assert.ok(high.phases.some((p) => p.timeouts > 0 && p.timeOut === p.timeouts));
  assert.ok(!('samples' in high));
  const burst = evaluate(plan, data, services, { ...cfg, shape: 'burst', p95: 1 }).points[0];
  assert.deepEqual(
    burst.phases.map((p) => p.rate),
    [60, 60, 240, 240, 60, 60]
  );
  assert.equal(burst.traffic.rps, 120);
  assert.equal(burst.success, 100);
  assert.ok(!burst.pass);
});

test('Workload and verdict errors are actionable before replay', () => {
  for (const workload of [[], null, Array(37).fill(read)])
    assert.throws(() => steps(graph, workload), /1 to 36/);
  for (const request of [
    null,
    {},
    { ...read, input: [] },
    { ...read, route: '/x' },
    { ...read, api: 'api' },
  ])
    assert.throws(() => steps(graph, [read, request]), /Request 2/);
  assert.throws(() => steps(graph, [read], { fault: 'loss', begin: 1, end: 1 }), /window/);
  assert.throws(() => steps(graph, [read], { fault: 'abort', target: 'redis' }), /Spanner/);
  assert.throws(() => steps(graph, [read], { fault: 'flush', target: 'mysql' }), /cache/);
  const plan = steps(graph, [read]),
    data = { responses: plan.map(() => ({ status: 200 })) };
  assert.throws(() => history(plan, {}), /36/);
  assert.throws(() => evaluate(plan, data, services, cfg, [true]), /verdict/);
  assert.throws(() => evaluate(plan, data, services, cfg, [0, ...pass.slice(1)]), /Verdict 1/);
  assert.throws(() => evaluate(plan, data, services, { rates: [Infinity] }), /rate/);
});
