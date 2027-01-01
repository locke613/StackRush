'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { prepareStep, workloadSteps, simulatePaths } = require('./workload');
const { datasets, ddlFor } = require('./policy');
const balancer = require('./balancer');
const traffic = require('./traffic');
const billing = require('./billing');

global.self = global;
Function('require', require('./runtime'))(require);
require('./sandbox')();

const domain = datasets[0];
function design(config, source = 'return machine.index;') {
  return {
    nodes: [
      { id: 0, type: 'user' },
      { id: 1, type: 'api', servers: 3 },
      { id: 2, type: 'redis', kind: 'redis', alias: 'redis', connected: true },
      { id: 3, type: 'lb', balancer: config },
    ],
    edges: [[0, 3], [3, 1], [1, 2]],
    routes: [{ id: 1, api: 1, method: 'GET', path: '/test', input: '{"slug":"hot"}', source }],
  };
}
async function run(graph, override = {}) {
  const options = {
    route: 1, rps: 600, shape: 'same', fault: 'none',
    cpu: 8, pool: 32, bandwidth: 1000, timeout: 200,
    ...override,
  };
  const steps = workloadSteps(graph, domain, options);
  const services = [graph.nodes[2]];
  let data;
  global.postMessage = (value) => { data = value; };
  const job = {
    cmd: 'test', seed: { ...domain, ddl: ddlFor(domain, true) },
    services, steps, api: 1, fleets: { 1: 3 }, balancers: balancer.routes(graph),
  };
  await global.onmessage({ data: structuredClone(job) });
  assert.ok(data && !data.error, data?.error);
  const result = simulatePaths(steps, data, services, options);
  const batch = result.samples.map(({ step, out, trace }) => ({
    api: step.api, input: step.input, out, traces: trace,
  }));
  return {
    result, batch, frames: traffic.replay(result),
    manual: billing.manual(batch, options.rps), benchmark: billing.benchmark(result),
  };
}

test('Prepared routes require a complete ingress and leave direct API requests unchanged', () => {
  const g = design({ strategy: 'weighted', weights: [2, 4, 1] });
  const prepare = () => prepareStep(g, g.routes[0], {});
  assert.equal(prepare().lb.id, 3);
  assert.equal(prepare().lb.config.strategy, 'weighted');
  assert.deepEqual(prepare().connected, [2]);
  g.idLab = { workers: 2 };
  assert.deepEqual(prepare().lb.config.down, [2]);
  g.edges.shift();
  assert.ok(prepare().unreachable);
  g.edges = [[0, 1]];
  assert.equal(prepare().api, 1);
  assert.equal(prepare().lb, undefined);
});

test('Weighted routing skips a middle worker, bills every hop and includes ingress latency once', async () => {
  const g = design({ strategy: 'weighted', weights: [3, 9, 1], down: [1] }, 'return redis.get(req.slug);');
  const { result, frames, manual, benchmark, batch } = await run(g);
  const frame = frames[0];
  assert.equal(result.success, 100);
  assert.deepEqual(frame.stats[1].machines.map((m) => m.reads), [450, 0, 150]);
  assert.equal(frame.stats[1].machines[1].down, true);
  assert.equal(frame.stats[3].rate, 600);
  assert.equal(frame.lines['0-1'], undefined);
  for (const edge of ['0-3', '3-1', '1-2']) assert.equal(frame.lines[edge].returned, 600);
  assert.equal(batch[0].traces[0].time - batch[0].out.time, 0.25);
  const payload = JSON.stringify([batch[0].input, batch[0].out.body]).length;
  const transfer = (2 * payload + (batch[0].traces[0].bytes || 100)) / 125000;
  assert.ok(Math.abs(result.p95 - (0.55 + 0.25 + 1 + transfer)) < 1e-8);
  assert.equal(benchmark.calls[3], 600);
  assert.equal(benchmark.calls.api1, 600);
  assert.equal(benchmark.calls[2], 600);
  assert.ok(Math.abs(manual.bytes - benchmark.bytes) < 1e-6);
  const lb = billing.estimate(g, benchmark).rows.find((r) => r.type === 'lb');
  assert.equal(lb.fixed, 24 + billing.defaults.cluster);
  assert.ok(lb.variable > 0);
});

test('A hot sticky key saturates one worker and an absent key distributes requests', async () => {
  const g = design({ strategy: 'hash', key: 'slug' });
  const sticky = await run(g, { rps: 9000 });
  const peak = sticky.frames[0].stats[1];
  assert.equal(peak.hotspot, true);
  assert.equal(peak.peak, sticky.batch[0].out.workerIndex);
  assert.equal(peak.machines[peak.peak].keys.get('hot').rate, 9000);
  assert.ok(sticky.result.success < 60);
  assert.ok(sticky.frames[5].clients.lost > 0);
  g.nodes[3].balancer.key = 'missing';
  const fallback = await run(g, { rps: 9000 });
  assert.deepEqual(fallback.frames[0].stats[1].machines.map((m) => m.reads), [3000, 3000, 3000]);
  assert.ok(fallback.result.success > 99);
});

test('An ingress partition drops backend calls during the selected interval and recovers', async () => {
  const g = design({}, 'return redis.get(req.slug);');
  const { frames, benchmark, batch } = await run(g, { fault: 'partition', target: 3, begin: 2, end: 4 });
  assert.deepEqual(frames.map((f) => f.stats[1].rate), [600, 600, 0, 0, 600, 600]);
  assert.equal(frames[2].stats[3].machines[0].down, true);
  assert.equal(frames[2].lines['0-3'].rejected, 600);
  assert.equal(frames[2].lines['3-1'], undefined);
  assert.equal(frames[2].lines['1-2'], undefined);
  assert.equal(batch[12].out.status, 503);
  assert.equal(batch[24].out.status, 200);
  assert.equal(benchmark.calls[3], 600);
  assert.equal(benchmark.calls.api1, 400);
  assert.equal(benchmark.calls[2], 400);
});

test('Offline and empty balancers reject at the first hop and never bill an API or database attempt', async () => {
  for (const offline of [true, false]) {
    const g = design({ down: offline ? [] : [0, 1, 2] }, 'return redis.get(req.slug);');
    g.nodes[3].offline = offline;
    const { frames, benchmark, manual } = await run(g);
    assert.equal(frames[0].lines['0-3'].rejected, 600);
    assert.equal(frames[0].lines['3-1'], undefined);
    assert.equal(frames[0].stats[3].machines[0].errors, 600);
    assert.equal(benchmark.calls.api1, 0);
    assert.equal(benchmark.calls[2], 0);
    assert.deepEqual(Object.keys(manual.calls), ['3']);
    assert.ok(Math.abs(manual.bytes - benchmark.bytes) < 1e-6);
  }
});

test('An overloaded balancer times out requests before forwarding them to idle capacity', async () => {
  const { frames, result, benchmark } = await run(design({}), { cpu: 64, rps: 30000, timeout: 50 });
  assert.ok(result.throughput < 19000);
  assert.ok(benchmark.calls.api1 < benchmark.calls[3]);
  const frame = frames[4];
  assert.ok(frame.stats[3].hotspot);
  assert.equal(frame.lines['3-1'].total, frame.stats[1].rate);
  assert.equal(frame.lines['0-3'].returned, frame.lines['3-1'].returned);
  assert.equal(frame.lines['0-3'].rejected, 0);
});
