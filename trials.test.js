'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const trials = require('./trials');
const billing = require('./billing');
global.self = global;
Function('require', require('./runtime'))(require);
require('./sandbox')();

function design(name, source, services = [], servers = 3, setup = '') {
  return {
    name,
    graph: {
      nodes: [
        { id: 1, type: 'api', servers },
        ...services.map((type, i) => ({ type, kind: type, alias: type, id: i + 2, connected: true })),
      ],
      routes: [{ api: 1, path: '/book', method: 'POST', source }],
      edges: [[0, 1], ...services.map((_, i) => [1, i + 2])],
      setup,
    },
  };
}
function hooks() {
  let generated = 0;
  return {
    generated: () => generated,
    servicesFor: (id, g) => g.nodes.filter((n) => n.kind),
    estimate: (g, traffic, cfg) => billing.estimate(g, traffic, billing.defaults, cfg),
    async worker(job, g) {
      let data;
      if (job.cmd === 'experiment' && Array.isArray(job.input)) generated++;
      global.postMessage = (msg) => (data = msg);
      await global.onmessage({
        data: structuredClone({
          blank: true,
          api: 1,
          fleets: { 1: g?.nodes[0].servers },
          setup: g?.setup,
          ...job,
        }),
      });
      if (data.error) throw Error(data.error);
      return data;
    },
  };
}
const sample = { route: 'POST /book', input: { key: 'a' } };
const baseline = design(
  'local',
  `const left=machine.state.left??8;
if(left===0)return reply(409,"Sold out");
machine.state.left=left-1;
return {reserved:true};`
);
const shared = design(
  'shared',
  'return redis.incr("reserved")>8?reply(409,"Sold out"):{reserved:true};',
  ['redis']
);

test('One generated workload drives independent designs. The business check catches overselling and accepts expected rejection', async () => {
  const plan = trials.defaults([sample]);
  plan.generate = true;
  plan.rule = 'custom';
  plan.oracle = 'return input.history.map(({status},i)=>i<8 ? status===200 : status===409||"Oversold");';
  const io = hooks();
  const { runs } = await trials.run([baseline, shared], plan, io);
  assert.equal(io.generated(), 1);
  const [a, b] = runs;
  assert.deepEqual(
    a.history.map((r) => r.input),
    b.history.map((r) => r.input)
  );
  assert.equal(a.report.firstFailure, 8);
  assert.equal(a.verdicts[8], 'Oversold');
  assert.equal(a.history[8].status, 200);
  assert.equal(a.report.maxPassingRps, 0);
  assert.equal(b.history[8].status, 409);
  assert.equal(b.report.checks, 36);
  assert.equal(b.report.maxPassingRps, 5000);
  assert.equal(b.report.points.at(-1).pass, false);
  assert.ok(b.cost > a.cost);
  assert.equal(b.history[0].input.seq, 0);
  assert.deepEqual((await trials.run([shared], plan, io)).runs[0].history, b.history);
});

test('Repeated test cases compare exact JSON after setup. Custom checks can read final SQL rows', async () => {
  const graph = design(
    'SQL',
    'return mysql.query("SELECT value, id FROM items WHERE id=?",[req.id]);',
    ['mysql'],
    1,
    'mysql.run("CREATE TABLE items(id INTEGER, value TEXT)");mysql.run("INSERT INTO items VALUES(1, ?)",["x"])'
  );
  const plan = {
    ...trials.defaults([{ ...sample, input: { id: 1 }, expected: { id: 1, value: 'x' } }]),
    rule: 'expected',
    samples: 12,
    rates: '20',
  };
  const a = (await trials.run([graph], plan, hooks())).runs[0];
  assert.equal(a.report.checks, 12);
  assert.equal(a.history[0].calls.length, 1);
  plan.rule = 'custom';
  plan.oracle = 'return input.history.map(r=>r.body.id===input.stores.mysql[0].rows[0].id)';
  const b = (await trials.run([graph], plan, hooks())).runs[0];
  assert.equal(b.report.checks, 12);
});

test('Dynamic sample count, CPU time and API scaling change saturation without charging wait twice', async () => {
  const plan = { ...trials.defaults([sample]), rates: '3000, 10, 3000', samples: 60 };
  const body = 'machine.work(4); sleep(2); return req.key;';
  const {
    runs: [a, b],
  } = await trials.run([design('one', body, [], 1), design('many', body, [], 12)], plan, hooks());
  assert.equal(a.history.length, 60);
  assert.equal(a.history[0].ms, 6);
  assert.equal(a.history[0].cpuMs, 4);
  assert.ok(Math.abs(a.report.points[0].p95 - 6.55) < 0.001);
  assert.equal(a.report.points.length, 2);
  assert.equal(a.report.maxPassingRps, 10);
  assert.equal(b.report.maxPassingRps, 3000);
  assert.ok(b.cost > a.cost);
  assert.match(a.report.points[1].hotspot, /API #1/);
});

test('A broken initializer is isolated and a missing endpoint cannot pass a custom rule', async () => {
  const plan = {
    ...trials.defaults([sample]),
    samples: 6,
    rates: '1',
    rule: 'custom',
    oracle: 'return input.history.map(()=>true)',
  };
  const broken = design('fail', 'return req;', [], 1, 'throw Error("boom")');
  const missing = design('other', 'return req;');
  missing.graph.routes[0].path = '/other';
  const {
    runs: [a, b, c],
  } = await trials.run([broken, missing, shared], plan, hooks());
  assert.match(a.error, /boom/);
  assert.equal(b.report.checks, 0);
  assert.equal(c.report.checks, 6);
});

test('Built-in uniqueness, bounds and invalid verdict lists do not silently pass', async () => {
  const plan = {
    ...trials.defaults([sample]),
    rule: 'unique',
    field: 'nested.key',
    samples: 6,
    rates: '1',
  };
  const graph = design('one', 'return {nested:req};');
  const {
    runs: [a],
  } = await trials.run([graph], plan, hooks());
  assert.equal(a.report.firstFailure, 1);
  assert.match(a.verdicts[1], /#1/);
  for (const changes of [
    { rates: '0' },
    { rates: '3000000' },
    { samples: 7 },
    { rule: 'invalid' },
    { shape: 'bad' },
  ])
    assert.throws(() => trials.config({ ...plan, ...changes }));
  const bad = { ...plan, rule: 'custom', oracle: 'return [true];' };
  assert.match((await trials.run([graph], bad, hooks())).runs[0].error, /6/);
});

test('Reference comparison detects incorrect successful responses and supports alternate implementations', async () => {
  const plan = { ...trials.defaults([sample]), rule: 'reference', rates: '10', samples: 6 };
  const original = design('original', 'return {k:req.key,n:1}');
  const optimized = design('optimized', 'return {n:1,k:req.key}');
  const regression = design('regression', 'return {n:2,k:req.key}');
  const {
    runs: [a, b, c],
  } = await trials.run([original, optimized, regression], plan, hooks());
  assert.equal(a.report.checks, 6);
  assert.equal(b.report.checks, 6);
  assert.equal(c.report.checks, 0);
  assert.equal(c.history[0].status, 200);
  await assert.rejects(trials.run([original], plan, hooks()), /reference/);
});
