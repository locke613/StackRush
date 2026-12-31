'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const billing = require('./billing');
const { initial, simulate, levels } = require('./engine');
const { simulatePaths } = require('./workload');
const traffic = require('./traffic');
test('Provisions the full system, including unlinked and offline capacity', () => {
  const graph = initial();
  const base = billing.estimate(graph);
  assert.equal(base.total, 544);
  assert.equal(base.perMillion, null);
  traffic.resize(graph.nodes[1], 5);
  graph.nodes.push({ id: 4, type: 'redis', servers: 2, offline: true });
  const after = billing.estimate(graph);
  assert.equal(after.total - base.total, 2 * 36 + 2 * 48 + 12);
  const custom = { ...billing.defaults, cluster: 25, machines: { redis: 10 } };
  const bill = billing.estimate(graph, null, custom, { cpu: 16, pool: 16 });
  assert.equal(bill.compute, 4 * 25 + 5 * 72 + 4 * 43 + 3 * 10);
});
test('Network and operations are billed once, including failed work and local fills', () => {
  const graph = initial();
  const t = billing.manual(
    [
      {
        api: 1,
        input: {},
        out: { status: 500, body: null },
        traces: [
          { id: 2, bytes: 15 },
          { id: 3, bytes: 20 },
          { id: 2, local: true, bytes: 999 },
        ],
      },
    ],
    100
  );
  assert.equal(t.bytes, 4400);
  const bill = billing.estimate(graph, t, { ...billing.defaults, hours: 1 });
  assert.equal(bill.rows[1].rate, 200);
  assert.equal(bill.rows[2].rate, 100);
  assert.equal(bill.perMillion, null);
  assert.ok(
    Math.abs(bill.variable - ((0.025 + 0.012 * 2 + 0.14) * 0.36 + ((4400 * 3600) / 1e9) * 0.06)) < 1e-9
  );
  assert.equal(billing.estimate(graph, t, { ...billing.defaults, hours: 0 }).total, 544);
});
test('Read-through on challenge bills successful fills without an extra API to cache hop', () => {
  const graph = initial();
  graph.edges = [
    [0, 1],
    [1, 2],
    [2, 3],
  ];
  const r = simulate(graph, levels[0].waves[0]);
  const t = billing.challenge(r);
  assert.ok(r.stats[2].fills > 0);
  assert.equal(t.calls[2], r.stats[2].rps + r.stats[2].fills);
  assert.equal(r.lines['1-2'].total, r.stats[2].rps);
  assert.ok(r.lines['2-3'].returned >= r.stats[2].fills);
  assert.ok(billing.estimate(graph, t).perMillion > 0);
});
test('Weighted origin calls and replies are routed via Redis. Expected misses do not lose users', () => {
  const cfg = {
    scenario: 'absent',
    rps: 60,
    cpu: 8,
    cacheSlots: 24,
    pool: 32,
    bandwidth: 1000,
    timeout: 500,
  };
  const steps = Array.from({ length: 36 }, (_, i) => ({
    api: 1,
    phase: Math.floor(i / 6),
    input: { slug: 'bad' },
    path: 'GET /links',
    businessKey: 'slug',
  }));
  const data = {
    responses: steps.map(() => ({ status: 404, body: null, time: 0, ms: 10 })),
    traces: steps.flatMap((_, idx) => [
      { idx, id: 2, from: 1, op: 'get', loader: true, time: 0, ms: 1, bytes: 10 },
      { idx, id: 3, from: 2, op: 'query', origin: true, time: 1, ms: 8, bytes: 15 },
      { idx, id: 2, from: 2, op: 'set', local: true, time: 9, ms: 1, bytes: 60 },
    ]),
  };
  const result = simulatePaths(
    steps,
    data,
    [
      { id: 2, kind: 'redis' },
      { id: 3, kind: 'mysql' },
    ],
    cfg
  );
  const t = billing.benchmark(result);
  assert.equal(t.calls[2], 120);
  assert.equal(t.calls[3], 60);
  assert.equal(t.good, 60);
  assert.equal(t.bytes, (25 + JSON.stringify([steps[0].input, null]).length) * 60);
  const frame = traffic.replay(result)[0];
  assert.equal(frame.lines['2-3'].returned, 60);
  assert.equal(frame.lines['2-2'], undefined);
  assert.equal(frame.lines['1-3'], undefined);
  assert.equal(frame.lines['0-1'].failed, 0);
  data.responses[0].status = 500;
  assert.ok(
    simulatePaths(
      steps,
      data,
      [
        { id: 2, kind: 'redis' },
        { id: 3, kind: 'mysql' },
      ],
      cfg
    ).success < 100
  );
});
