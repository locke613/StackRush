'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const lab = require('./cachelab');
const billing = require('./billing');
const { datasets, ddlFor } = require('./policy');
const { languageJob } = require('./languages');
global.self = global;
global.pythonSource = require('./grammars').pythonSource;
Function('require', require('./runtime'))(require);
require('./sandbox')();

const hooks = {
  servicesFor: (id, g) =>
    g.nodes
      .filter((n) => n.alias)
      .map((n) => ({
        ...n,
        kind: n.type,
        connected: g.edges.some(([a, b]) => a === id && b === n.id),
      })),
  estimate: (g, t, cfg) => billing.estimate(g, t, billing.defaults, cfg),
  async worker(job, g) {
    const d = datasets[g.domain];
    let data;
    global.postMessage = (msg) => {
      data = msg;
    };
    await global.onmessage({
      data: structuredClone({
        api: 1,
        seed: { ...d, ddl: ddlFor(d, true) },
        fleets: { 1: 3 },
        ...job,
      }),
    });
    if (data.error) throw Error(data.error);
    return data;
  },
};
async function run(overrides = {}) {
  const { runs } = await lab.run(lab.build({ ...lab.defaults(), ...overrides }), hooks);
  for (const r of runs) assert.equal(r.error, undefined);
  return runs;
}
test('Three independent cold starts, one reference and one load sweep', async () => {
  const [db, redis, etcd] = await run();
  assert.equal(db.cache.origin, 180);
  assert.equal(db.history[0].body.length, 1024);
  for (const r of [redis, etcd]) {
    assert.equal(r.report.checks, 180);
    assert.equal(r.cache.hits, 162);
    assert.equal(r.cache.origin, 18);
    assert.equal(r.cache.errors, 0);
    assert.ok(r.cache.readHit);
    assert.equal(r.report.points[0].hardware[0].hosts.length, 3);
    assert.deepEqual(
      r.history.map((t) => t.body),
      db.history.map((t) => t.body)
    );
  }
  assert.ok(etcd.cache.write.stages.some((s) => s.id === 'raft'));
  assert.ok(!redis.cache.write.stages.some((s) => s.id === 'raft'));
});

test('Cache lab recognizes exact legacy handlers and keeps their Python and Java variants independent', () => {
  for (const bytes of lab.choices.bytes)
    for (const fallback of [false, true]) {
      const { designs } = lab.build({ ...lab.defaults(), bytes, fallback });
      for (const { graph } of designs) {
        const { source, variants } = graph.routes[0];
        const legacy = lab.variantsFor(source);
        assert.deepEqual(legacy, variants);
        assert.ok(legacy.python.includes('mysql.one('));
        assert.ok(legacy.java.includes('mysql.one('));
        assert.equal(lab.variantsFor(source + '\n// custom'), undefined);
        legacy.python = 'return 42';
        assert.deepEqual(lab.variantsFor(source), variants);
      }
    }
});

for (const language of ['python', 'java'])
  test(
    'Cache lab ' + language + ' matches JavaScript on hits, misses, cache errors and SQL fallback',
    async () => {
      for (const [bytes, offline, fallback] of [
        [64, false, false],
        [1024, true, false],
        [8192, true, true],
      ]) {
        const { designs } = lab.build({ ...lab.defaults(), bytes, fallback, failed: offline ? 2 : 0 });
        for (const { name, graph } of designs) {
          const route = graph.routes[0];
          const input = JSON.parse(route.input);
          const services = hooks.servicesFor(route.api, graph);
          if (offline && name === 'Redis') services.find((n) => n.alias === 'redis').offline = true;
          const execute = (r) =>
            hooks.worker(
              {
                cmd: 'run',
                services,
                requests: [input, input],
                ...languageJob(r, graph),
              },
              graph
            );
          const base = await execute(route);
          const alt = await execute({ ...route, language, source: route.variants[language] });
          const responses = (data) => data.responses.map(({ status, body }) => [status, body]);
          const calls = (data) =>
            data.traces.map(({ name, op, args, hit, error }) => [name, op, args, hit, error]);
          const label = name + ' · ' + bytes + ' B';
          assert.deepEqual(responses(alt), responses(base), label);
          assert.deepEqual(calls(alt), calls(base), label);
          if (!offline || fallback || name === 'MySQL')
            assert.equal(alt.responses[0].body.length, bytes);
        }
      }
    }
  );
test('Losing both followers exposes the difference between strict and fail-open handlers', async () => {
  const [, redis, etcd] = await run({ failed: 2 });
  assert.equal(redis.report.checks, 180);
  assert.equal(etcd.cache.read.available, false);
  assert.equal(etcd.report.checks, 0);
  assert.equal(etcd.report.maxPassingRps, 0);
  assert.equal(etcd.cache.origin, 0);
  const recovered = (await run({ failed: 2, fallback: true }))[2];
  assert.equal(recovered.report.checks, 180);
  assert.equal(recovered.cache.origin, 180);
  assert.equal(recovered.cache.hits, 0);
  assert.equal(recovered.cache.errors, 360);
});

test('The same 1 MiB limit evicts Redis keys but rejects oversized etcd state', async () => {
  const [, redis, etcd] = await run({ keys: 150, bytes: 8192, hardware: { ramMB: 1 } });
  assert.ok(redis.cache.evicted > 0);
  assert.equal(redis.report.checks, 180);
  assert.ok(redis.cache.used <= 1048576);
  assert.ok(etcd.cache.errors > 0);
  assert.match(etcd.cache.firstError, /QUOTA_EXCEEDED/);
  assert.ok(etcd.report.checks < 180);
});

test('Synchronous AOF and local reads only change their own protocol paths', async () => {
  const [, redis, etcd] = await run({
    hardware: { redisSync: 'always', etcdRead: 'serializable', fsyncMs: 7 },
  });
  assert.ok(redis.cache.write.stages.find((s) => s.id === 'aof').ms > 7);
  assert.ok(!etcd.cache.read.stages.some((s) => s.id === 'readIndex'));
  assert.ok(etcd.cache.write.stages.some((s) => s.id === 'raft'));
  assert.ok(etcd.report.points.at(-1).hardware[0].disk > 1);
  assert.ok(redis.report.points.at(-1).hardware[0].queue > 0);
});
test('Price scales per cache host, including those provisioned offline', () => {
  const hardware = lab.defaults().hardware;
  for (const type of ['redis', 'cache', 'etcd']) {
    const base = billing.price({ type, hardware }, { cacheSlots: 32 });
    const bigger = billing.price({ type, hardware: { ...hardware, cores: 8 } });
    assert.equal(bigger.machine, base.machine * 1.4);
    assert.equal(bigger.unit, base.unit);
  }
});

test('Front-loading new keys changes peak fill pressure without changing the sample hit rate', async () => {
  const [, , even] = await run();
  const [, , burst] = await run({ burst: true });
  const point = (r) => r.report.points.find((p) => p.rps === 1000);
  assert.equal(even.cache.hits, burst.cache.hits);
  assert.ok(Math.abs(point(even).traffic.calls[3] - 100) < 0.01);
  assert.ok(Math.abs(point(burst).traffic.calls[3] - 100) < 0.01);
  assert.ok(point(burst).hardware[0].disk > 5 * point(even).hardware[0].disk);
  assert.ok(point(burst).p95 > point(even).p95);
});

test('Project imports preserve both cache designs and validate hardware before use', () => {
  const { readFileSync } = require('node:fs');
  const { runInNewContext } = require('node:vm');
  const src = readFileSync(require.resolve('./prototype'), 'utf8');
  const readDesign = runInNewContext(
    src.slice(src.indexOf('const adapters ='), src.indexOf('const apiDocs =')) +
      src.slice(src.indexOf('function readDesign(')) +
      '\nreadDesign',
    {
      ...require('./policy'),
      ui: require('./messages').messagesFor('en'),
      trafficModel: require('./traffic'),
      clusterModel: require('./cluster'),
      hardwareModel: require('./hardware'),
      redisRouting: require('./redis'),
      langNames: { js: 'JavaScript', python: 'Python', java: 'Java' },
    }
  );
  const { designs } = lab.build({
    ...lab.defaults(),
    failed: 1,
    hardware: { redisSync: 'always', etcdRead: 'serializable', cores: 7 },
  });
  for (const { graph } of designs) {
    const data = { format: 'stackrush-1', graph };
    const copy = readDesign(data);
    const cache = copy.nodes.find((n) => n.id === 2);
    assert.equal(copy.routes[0].source, graph.routes[0].source);
    assert.deepEqual({ ...copy.routes[0].variants }, graph.routes[0].variants);
    if (!cache) continue;
    assert.deepEqual(cache.hardware, graph.nodes.at(-1).hardware);
    assert.equal(
      cache.type === 'redis' ? cache.cluster.members.filter((m) => m.down).length : cache.failed,
      1
    );
    graph.nodes.at(-1).hardware.mbps = 0;
    assert.throws(() => readDesign(data), /INVALID_HARDWARE/);
  }
  const graph = designs[0].graph;
  graph.nodes[1].hardware = {};
  assert.throws(() => readDesign({ format: 'stackrush-1', graph }));
});

test('Manual bills include applied writes to etcd followers and rejected request traffic', () => {
  const traces = [
    { id: 2, hardware: { peer: {}, online: 3, bytes: 1000 }, write: true },
    { id: 2, hardware: { peer: {}, online: 3, bytes: 100 }, write: false },
    { id: 2, hardware: { online: 1, bytes: 5000 }, write: true, error: 'NO_QUORUM' },
  ];
  const event = { api: 1, input: {}, out: { status: 200, body: 0 }, traces };
  const projection = billing.manual([event], 10);
  assert.equal(projection.calls[2], 50);
  assert.equal(projection.bytes, 10 * (6100 + JSON.stringify([{}, 0]).length));
});
