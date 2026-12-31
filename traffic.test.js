'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const T = require('./traffic');
const { simulate, initial, levels } = require('./engine');
const { simulatePaths } = require('./workload');
const { datasets, stableHash } = require('./policy');

test('Three bad windows lose only the affected users, recovery stops loss', () => {
  const users = T.audience(['ios', 'web']);
  const fail = [
    { name: 'ios', total: 5, ok: 3 },
    { name: 'ios', total: 5, ok: 5 },
    { name: 'web', total: 10, ok: 10 },
  ];
  assert.equal(T.advance(users, fail).lost, 0);
  assert.equal(T.advance(users, fail).lost, 0);
  assert.equal(T.advance(users, fail).delta, 20);
  assert.equal(users.get('web').active, 1000);
  assert.equal(T.advance(users, [{ name: 'ios', total: 1, ok: 1 }]).lost, 20);
  assert.equal(T.advance(users, fail).delta, 0);
  assert.equal(T.advance(users, []).active, 1980);
  assert.equal(users.get('ios').streak, 0);
});
test('Challenge traffic retreats with lost users while bots stay constant', () => {
  const users = T.audience(),
    w = levels[1].waves[2];
  const g = initial(1);
  g.edges = [];
  let sim;
  for (let i = 0; i < 3; i++) {
    sim = simulate(g, T.retained(w, users));
    assert.equal(Math.round(sim.rps), w[1]);
    T.advance(users, sim.clients);
  }
  const after = simulate(g, T.retained(w, users));
  assert.equal(Math.round(after.rps), Math.round(w[1] * (w[4] + 0.9 * (1 - w[4]))));
  assert.equal(after.botRps, sim.botRps);
  assert.equal(T.snapshot(users).lost, 400);
});
test('Per-client outcomes account for hits, coalescing and rejected requests', () => {
  const g = initial(0);
  g.nodes[1].code = 'return {project:true,windowMs:25};';
  const s = simulate(g, levels[0].waves[2]);
  const good = s.clients.reduce((a, r) => a + r.ok, 0);
  assert.ok(Math.abs((good * 100) / s.rps - s.success) < 1e-6);
  for (const [edge, value] of Object.entries(s.flows)) assert.equal(s.lines[edge].total, value);
  assert.ok(s.lines['1-3'].writes > 0);
  // Side-cache misses produce a SET only after a successful DB response.
  assert.ok(s.stats[2].fills > 0 && s.stats[2].fills <= s.stats[2].misses + 1e-6);
  assert.equal(s.lines['1-2'].writes, s.stats[2].fills);
  assert.ok(s.lines['1-3'].total < s.lines['0-1'].total);
});
test('A concentrated challenge partition has exactly the observed hot keys', () => {
  const g = initial(),
    n = g.nodes[3];
  n.code = 'return 2;';
  const s = simulate(g, levels[0].waves[2]).stats[3];
  assert.equal(s.hotspot, true);
  assert.equal(s.peak, 2);
  assert.equal(s.machines.length, 4);
  assert.equal(s.machines[1].keys.size, 0);
  assert.equal(s.machines[2].keys.size, 192);
  assert.ok(Math.abs([...s.machines[2].keys.values()].reduce((a, k) => a + k.work, 0) - s.ops) < 1e-6);
});
function model(keys) {
  const steps = Array.from({ length: 36 }, (_, i) => ({
    api: 1,
    path: 'GET /kv',
    phase: Math.floor(i / 6),
    businessKey: 'slug',
    input: { slug: keys[i % keys.length], client_id: i % 2 ? 'api' : 'mobile' },
  }));
  const responses = steps.map(() => ({ status: 200, body: 1, ms: 8, time: 0 }));
  const traces = steps.map((_, idx) => ({ id: 2, from: 1, idx, ms: 8, time: 0, op: 'query' }));
  return simulatePaths(
    steps,
    { responses, traces },
    [{ kind: 'mysql', id: 2, alias: 'sql', shards: 4 }],
    { rps: 2100, pool: 32, cpu: 8, timeout: 200, bandwidth: 1000 }
  );
}
test('Benchmark hotspots affect latency, failure parcels and client retention', () => {
  const keys = Array.from(
    { length: 4 },
    (_, i) => datasets[0].rows.find((row) => stableHash(row.slug) % 4 === i).slug
  );
  const hot = model([keys[2]]),
    balanced = model(keys);
  assert.ok(hot.success < 60);
  assert.ok(balanced.success > 99);
  const frames = T.replay(hot);
  assert.equal(frames[0].stats[2].peak, 2);
  assert.equal(frames[0].stats[2].hotspot, true);
  assert.ok(frames[0].stats[2].machines[2].keys.has(keys[2]));
  assert.ok(frames[2].lines['1-2'].failed > 0);
  assert.equal(frames[1].clients.lost, 0);
  assert.ok(frames[2].clients.lost > 0);
  assert.equal(frames[5].clients.rows.length, 2);
  assert.equal(frames[5].clients.lost, T.replay(hot)[5].clients.lost);
  assert.equal(T.replay(balanced)[5].clients.lost, 0);
});

test('Machine counts are bounded, API scaling changes challenge load and SQL scales ownership', () => {
  const g = initial(),
    wave = levels[0].waves[1],
    api = g.nodes[1],
    db = g.nodes[3];
  const before = simulate(g, wave);
  assert.equal(before.stats[1].machines.length, 3);
  T.resize(api, 6);
  T.resize(db, 5);
  const after = simulate(g, wave);
  assert.equal(after.stats[1].machines.length, 6);
  assert.equal(after.stats[3].shards.length, 5);
  assert.equal(
    after.stats[3].shards.reduce((n, m) => n + m.rows, 0),
    192
  );
  assert.equal(after.stats[1].load, before.stats[1].load / 2);
  assert.ok(
    Math.abs(after.stats[1].machines.reduce((n, m) => n + m.reads + m.writes, 0) - after.stats[1].rps) <
      1e-6
  );
  for (const n of [-1, 0, 1.5, 17]) assert.throws(() => T.resize(api, n));
  assert.throws(() => T.resize({ type: 'etcd', members: 3 }, 4));
  assert.equal(T.health({ reads: 7, writes: 3, errors: 2 })[0], 'hot');
  assert.equal(T.health({ reads: 7, writes: 3, errors: 1 })[0], 'warm');
  assert.equal(T.health({ down: true })[0], 'offline');
});

test('Challenge responses unwind coalesced requests and cache misses exactly once', () => {
  const g = initial();
  g.nodes[1].code = 'return {project:true,windowMs:25};';
  const result = simulate(g, levels[0].waves[0]);
  const lines = result.lines;
  for (const line of Object.values(lines)) {
    assert.ok(line.returned > 0 && line.returned <= line.total + 1e-6);
    assert.ok(line.rejected <= line.returned);
  }
  const ingress = lines['0-1'];
  assert.ok(Math.abs(ingress.returned - ingress.rejected - (result.rps * result.success) / 100) < 1e-6);
  assert.ok(Math.abs(lines['1-2'].returned - lines['1-2'].total) < 1e-6);
  g.edges = [[0, 1]];
  const broken = simulate(g, levels[0].waves[0]);
  assert.equal(broken.lines['0-1'].returned, 0);
});

function apiRun(count, status = 200, rps = 11000, missing = false) {
  const steps = Array.from({ length: 36 }, (_, i) => ({
    api: 1,
    servers: count,
    path: 'GET /ping',
    phase: Math.floor(i / 6),
    input: { id: i },
  }));
  const responses = steps.map(() => ({ status, body: 1, ms: missing ? 100 : 0, time: 0 }));
  const traces = missing
    ? steps.map((_, idx) => ({
        idx,
        from: 1,
        id: 2,
        time: 0,
        ms: 100,
        op: 'get',
        error: 'offline',
        noReply: true,
      }))
    : [];
  return simulatePaths(steps, { responses, traces }, [{ id: 2, kind: 'redis', alias: 'redis' }], {
    rps,
    pool: 32,
    cpu: 8,
    timeout: 400,
    bandwidth: 1000,
  });
}
test('Round-robin API workers have independent queues and correct per-host counters', () => {
  const tiny = apiRun(1),
    many = apiRun(4);
  assert.ok(tiny.success < 60 && many.success > 99);
  assert.ok(many.units > tiny.units);
  const f = T.replay(many)[1];
  assert.equal(f.stats[1].machines.length, 4);
  for (const m of f.stats[1].machines) {
    assert.ok(Math.abs(m.reads - 2750) < 1e-6);
    assert.ok(Math.abs([...m.samples.values()].reduce((a, b) => a + b.count, 0) - m.reads) < 1e-6);
    assert.equal(m.errors, 0);
  }
  const dropped = T.replay(tiny)[4];
  assert.ok(dropped.lines['0-1'].returned < dropped.lines['0-1'].total);
  assert.equal(dropped.lines['0-1'].rejected, 0);
});
test('HTTP errors travel back, missing service responses do not, and successful fallback still replies', () => {
  const error = T.replay(apiRun(3, 503, 600))[0];
  assert.equal(error.lines['0-1'].returned, 600);
  assert.equal(error.lines['0-1'].rejected, 600);
  assert.equal(error.stats[1].machines[1].errors, 200);
  const fallback = T.replay(apiRun(3, 200, 600, true))[0];
  assert.equal(fallback.lines['1-2'].returned, 0);
  assert.equal(fallback.lines['0-1'].returned, 600);
  assert.equal(fallback.lines['0-1'].rejected, 0);
});
