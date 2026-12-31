'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { datasets, ddlFor, makeNode } = require('./policy');
const { replicaRun, checkRegister } = require('./replicas');
const {
  exercises,
  solutions,
  interviewCases,
  capacityNumbers,
  calcEstimate,
  gradeAttempt,
  reviewStats,
  expectedPeak,
} = require('./practice');
const { prepareStep, workloadSteps, simulatePaths } = require('./workload');

global.self = global;
Function('require', require('./runtime'))(require);
global.pythonSource = require('./grammars').pythonSource;
require('./sandbox')();
function fixture(id = 0) {
  const e = exercises[id],
    d = datasets[e.domain];
  const services = e.services.map((kind, i) => ({
    ...makeNode(kind, i + 2, 70, 30, d),
    kind,
    alias: kind,
    connected: true,
  }));
  const g = {
    nodes: services,
    edges: [[0, 1], ...services.map((n) => [1, n.id])],
    routes: e.routes.map(([method, path, input], i) => ({
      id: i + 1,
      api: 1,
      method,
      path,
      input: JSON.stringify(input),
      source: solutions[id][i],
    })),
  };
  async function run(steps) {
    let result;
    global.postMessage = (x) => (result = x);
    const data = {
      cmd: 'test',
      seed: { ...d, ddl: ddlFor(d, true) },
      services,
      steps,
      api: 1,
      state: { time: 0, stores: {} },
    };
    await global.onmessage({ data: structuredClone(data) });
    assert.ok(!result.error, result.error);
    return result;
  }
  return { e, d, g, services, run };
}
for (const [id, exercise] of exercises.entries()) {
  test('Reference contract, failure and recovery · ' + exercise.title, async () => {
    const { d, g, run } = fixture(id);
    const cases = interviewCases(id, d, 37);
    const steps = cases.map((c) =>
      prepareStep(g, g.routes[c.r], c.input, {
        advance: c.advance,
        impair: c.fault ? { kind: c.kind || 'partition', id: 2 } : null,
        inspectTopic: !!c.messages,
      })
    );
    const { responses } = await run(steps);
    assert.equal(responses.length, cases.length);
    cases.forEach((c, i) => {
      const o = responses[i];
      assert.ok([c.status].flat().includes(o.status), c.name + JSON.stringify(o));
      if (c.body !== undefined) assert.deepEqual(o.body, c.body, c.name);
      if (c.messages)
        assert.deepEqual(
          o.published,
          c.messages.map((value) => ({ key: value.id, value }))
        );
    });
    const index = [2, 4, 5].includes(id) ? 1 : 0;
    const input = exercise.routes[index][2];
    const path = [prepareStep(g, g.routes[index], input)];
    if (id >= 4) path.unshift(prepareStep(g, g.routes[0], exercise.routes[0][2]));
    const out = (await run(path)).responses.at(-1);
    const expected = expectedPeak(id, input, d);
    assert.equal(out.status, expected.status);
    if (expected.body !== undefined) assert.deepEqual(out.body, expected.body);
  });
}
test('Estimate expressions use only arithmetic, critical failures cap grade', () => {
  assert.equal(calcEstimate('10 ** 7 * (1 + 100) * 4 / 86400'), capacityNumbers(exercises[0].scale)[1]);
  for (const exp of ['1/0', '2-3', '3;1', 'process.exit()', 'x=4', '1,2'])
    assert.throws(() => calcEstimate(exp));
  const a = {
    id: 0,
    asked: [0, 1, 2, 3, 4],
    answer: 1,
    estimates: capacityNumbers(exercises[0].scale).map(String),
  };
  const results = interviewCases(0, datasets[0], 5).map((c) => ({ ...c, ok: true }));
  const load = { success: 100, p95: 50 };
  assert.equal(gradeAttempt(a, results, load).score, 100);
  assert.equal(gradeAttempt(a, results, { ...load, success: 0 }).score, 85);
  results.find((c) => c.critical).ok = false;
  assert.equal(gradeAttempt(a, results, load).score, 59);
});
test('Study progress uses latest independent attempt per exercise', () => {
  const a = (id, completed, score, usedExample = false, critical = false) => ({
    id,
    usedExample,
    report: { completed, score, critical, points: [['估算', score, 100]] },
  });
  const stats = reviewStats([
    null,
    a(0, 1, 40),
    a(0, 2, 70),
    a(0, 3, 100, true),
    a(1, 4, 59, false, true),
  ]);
  assert.equal(stats.covered, 2);
  assert.equal(stats.count, 3);
  assert.equal(stats.areas[0].score, 129);
  assert.equal(stats.priority.id, 1);
});
const config = {
  route: 1,
  rps: 4000,
  shape: 'steady',
  fault: 'none',
  timeout: 250,
  bandwidth: 1000,
  pool: 64,
  cpu: 16,
  cacheSlots: 24,
};
test('Stacked faults, cache flush and duplicate replay are isolated and deterministic', async () => {
  const { d, g, run } = fixture();
  const steps = workloadSteps(g, d, {
    ...config,
    shape: 'same',
    target: 2,
    fault: 'partition',
    begin: 2,
    end: 4,
    extra: [
      { target: 3, fault: 'slow', begin: 3, end: 4 },
      { target: 2, fault: 'flush', begin: 4, end: 5 },
      { fault: 'duplicate', begin: 4, end: 6 },
    ],
  });
  assert.equal(steps.length, 36);
  assert.equal(steps[25].duplicate, true);
  assert.deepEqual(steps[24].flushes, [2]);
  assert.deepEqual(steps[25].flushes, []);
  const { traces, responses } = await run(steps);
  const at = (i) => traces.filter((t) => t.idx === i);
  assert.equal(at(1).length, 1);
  assert.match(at(18)[0].error, /分区/);
  assert.equal(at(18).find((t) => t.id === 3).ms, 188);
  assert.equal(at(24).length, 3);
  assert.equal(at(25).length, 1);
  assert.ok(responses.every((o) => o.status === 200));
  assert.deepEqual(
    workloadSteps(g, d, { ...config, shape: 'cold' })
      .filter((s) => s.flushes.length)
      .map((t) => t.phase),
    [0, 1, 2, 3, 4, 5]
  );
});
test('Observed SQL paths saturate small pools and recover with more concurrency', async () => {
  const { d, g, run, services } = fixture();
  const steps = workloadSteps(g, d, config);
  const data = await run(steps);
  const small = simulatePaths(steps, data, services, { ...config, pool: 1 });
  const large = simulatePaths(steps, data, services, config);
  assert.equal(small.p95, config.timeout);
  assert.ok(small.success < large.success);
  assert.ok(large.p95 < 30);
  assert.ok(large.units > small.units);
  assert.equal(large.p95, simulatePaths(steps, data, services, config).p95);
  data.responses.forEach((o) => (o.valid = false));
  assert.equal(simulatePaths(steps, data, services, config).success, 0);
});
test('Prepared requests enforce connectivity, run Python and Java on the same store', async () => {
  const { g, run } = fixture();
  const route = g.routes[0];
  const steps = [
    prepareStep({ ...g, edges: [] }, route, {}),
    prepareStep(g, { ...route, language: 'python', source: 'return redis.incr("hits")' }, {}),
    prepareStep(g, { ...route, language: 'java', source: 'return redis.get("hits");' }, {}),
  ];
  const { responses } = await run(steps);
  assert.deepEqual(
    responses.map((o) => o.status),
    [503, 200, 200]
  );
  assert.deepEqual(
    responses.slice(1).map((o) => o.body),
    [1, 1]
  );
});
test('Stale read has no linearization, majority requires availability, recovery repairs C', () => {
  const isolate = { type: 'isolate', node: 2 },
    write = { type: 'write', node: 0, w: 2, value: 'v1' },
    read = { type: 'read', node: 2, r: 2, repair: true };
  const last = (...acts) => replicaRun([isolate, write, ...acts]).at(-1);
  assert.equal(checkRegister(last({ ...read, r: 1 }).history).ok, false);
  assert.equal(last(read).history[1].status, 'timeout');
  const recovered = last(isolate, read);
  assert.equal(checkRegister(recovered.history).ok, true);
  assert.equal(recovered.nodes[2].value, 'v1');
});
test('Overlaps, equal timestamps, uncertain writes and checker bound', () => {
  const w = { type: 'write', start: 0, end: 5, id: 1, status: 'ok', value: 'v1' },
    r = { type: 'read', start: 4, end: 6, id: 2, status: 'ok', value: 'v0' };
  assert.deepEqual(checkRegister([w, r]).order, [2, 1]);
  assert.equal(checkRegister([w, { ...r, start: 5 }]).ok, false);
  assert.equal(
    checkRegister([
      { ...w, status: 'timeout' },
      { ...r, start: 7, end: 9, value: 'v1' },
    ]).ok,
    true
  );
  assert.equal(checkRegister(Array(13).fill(w)).unknown, true);
});
