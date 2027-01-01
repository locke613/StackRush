'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const hardware = require('./hardware');
const billing = require('./billing');
const { simulatePaths } = require('./workload');
const { evaluate } = require('./experiment');
const { replay } = require('./traffic');

const redis = { id: 2, kind: 'redis', alias: 'cache', servers: 1, hardware: hardware.defaults() };
const etcd = { ...redis, kind: 'etcd', members: 3 };
const steps = Array.from({ length: 36 }, (_, i) => ({
  phase: Math.floor(i / 6),
  path: 'GET /lookup',
  api: 1,
  input: {},
}));
const settings = { cpu: 8, pool: 32, bandwidth: 1000, timeout: 250 };
function batch(node, ops) {
  const traces = steps.map((_, idx) => {
    const { op = 'get', bytes = 100, write = false, ...rest } = ops[idx % ops.length];
    const quote = hardware.quote(node, op, bytes, write, rest.copies?.length);
    return {
      idx, op, bytes, write, id: node.id, from: 1, time: 0,
      hardware: quote, ms: quote.ms, ...rest,
    };
  });
  const responses = traces.map((t) => ({
    status: t.error ? 503 : 200,
    body: 0, time: 0, ms: t.ms,
  }));
  return { traces, responses };
}
function run(node, ops, rps, config) {
  const result = simulatePaths(steps, batch(node, ops), [node], { ...settings, rps, ...config });
  const pool = result.pools.find((r) => r.id === node.id);
  return { result, pool, stats: pool.hardware };
}
function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-7, actual + ' vs ' + expected);
}

test('RTT and injected delay occupy no CPU, disk or NIC while requests are in flight', () => {
  const fast = run(redis, [{}], 1200);
  const slow = run(redis, [{ ms: 180 }], 1200);
  near(slow.result.success, 100);
  assert.ok(slow.result.p95 > fast.result.p95 + 175);
  assert.deepEqual(slow.stats, fast.stats);
  assert.equal(slow.stats.queue, 0);
});

test('CPU and disk pipelines overlap, while two CPU-heavy operations serialize', () => {
  const cpu = { ms: 6, hardware: { cpu: 6, disk: 0, network: 0, limit: 6 } };
  const disk = { ms: 6, hardware: { cpu: 0, disk: 6, network: 0, limit: 6 } };
  const mixed = run(redis, [cpu, disk], 240);
  near(mixed.stats.cpu, 0.72);
  near(mixed.stats.disk, 0.72);
  near(mixed.pool.work / 6000, 0.72);
  assert.equal(mixed.stats.queue, 0);
  const full = run(redis, [cpu], 240);
  near(full.stats.cpu, 1.44);
  assert.ok(full.stats.queue > 100);
  assert.ok(full.result.success < 90);
});

test('Synchronous AOF stalls later GETs on the same Redis command loop without charging fsync twice', () => {
  const sync = { ...redis, hardware: { redisSync: 'always', fsyncMs: 10 } };
  const ops = [{ op: 'set', write: true }, { op: 'get' }];
  const write = hardware.quote(sync, 'set', 100, true);
  const read = hardware.quote(sync, 'get', 100, false);
  const moderate = run(sync, ops, 120);
  const [set, get] = moderate.result.samples;
  near(set.wait, 0);
  near(get.wait / get.count, write.cpu + write.disk - 1000 / 120);
  near(moderate.stats.cpu, 60 * (write.cpu + read.cpu) / 1000);
  near(moderate.stats.disk, 60 * write.disk / 1000);
  const heavy = run(sync, ops, 500);
  near(heavy.stats.disk, 250 * write.disk / 1000);
  const late = heavy.result.samples.at(-1);
  assert.ok(late.wait / late.count > 200);
  assert.ok(late.timedOut > 0);
  const background = { ...redis, hardware: { redisSync: 'everysec', fsyncMs: 10 } };
  assert.equal(run(background, ops, 500).stats.queue, 0);
});

test('A Redis fsync backlog stays local to the physical machine', () => {
  const node = {
    ...redis,
    hardware: { redisSync: 'always', fsyncMs: 10 },
    cluster: {
      reads: 'primary',
      members: [
        { id: 1, primary: true, shard: 0 },
        { id: 2, primary: true, shard: 1 },
      ],
    },
  };
  const { stats } = run(node, [{ op: 'set', write: true, machine: 0 }, { machine: 1 }], 500);
  assert.ok(stats.hosts[0].queue > 200);
  assert.equal(stats.hosts[1].queue, 0);
});

test('Shared bandwidth and NIC both constrain payloads, with one transfer on the critical path', () => {
  const slow = { ...redis, hardware: { mbps: 10 } };
  const payload = { bytes: 12500 };
  const normal = run(slow, [payload], 60);
  const quote = hardware.quote(slow, 'get', payload.bytes, false);
  near(normal.result.p95, 0.55 + quote.ms + JSON.stringify([{}, 0]).length / 125000);
  near(normal.stats.network, 60 * quote.network / 1000);
  const congested = run(slow, [payload], 180);
  assert.ok(congested.stats.network > 1);
  assert.ok(congested.stats.queue > 0);
  const wide = run(redis, [payload], 180);
  assert.equal(wide.stats.queue, 0);
  assert.equal(wide.result.success, 100);
  const narrow = run(redis, [payload], 180, { bandwidth: 10 });
  assert.ok(narrow.result.success < 100);
  assert.equal(narrow.stats.queue, 0);
});

test('etcd leader handles linearizable reads and peers acknowledge without extra client reads', () => {
  const node = { ...etcd, failed: 1 };
  const strong = run(node, [{}], 60);
  const hosts = (sim) => replay(sim.result)[0].stats[2].machines;
  assert.deepEqual(hosts(strong).map((h) => h.reads), [60, 0, 0]);
  assert.equal(strong.pool.calls / 6, 60);
  assert.ok(strong.stats.hosts[1].network > 0);
  assert.equal(strong.stats.hosts[2].network, 0);
  const local = run({ ...node, hardware: { etcdRead: 'serializable' } }, [{ machine: 0 }], 60);
  assert.deepEqual(hosts(local).map((h) => h.reads), [30, 30, 0]);
  assert.equal(hosts(local)[1].samples.values().next().value.call.machine, 1);
  assert.ok(local.result.p95 < strong.result.p95);
  const down = run({ ...node, failed: 3 }, [{ noReply: true, error: 'offline' }], 60);
  assert.deepEqual(hosts(down).map((h) => h.reads), [0, 0, 0]);
  assert.equal(down.result.success, 0);
});

test('etcd WAL pressure reaches each live member and the experiment flags saturation', () => {
  const write = [{ op: 'put', write: true }];
  const points = (node) => evaluate(steps, batch(node, write), [node], {
    ...settings, rates: [300, 1200],
  }).points;
  const [low, high] = points(etcd);
  assert.equal(low.pass, true);
  assert.equal(high.pass, false);
  assert.ok(high.timeouts > 0);
  assert.equal(high.traffic.calls[2], 3600);
  assert.equal(high.hardware[0].name, 'cache');
  assert.equal(high.hardware[0].machine, 'M01');
  for (const host of high.hardware[0].hosts) {
    near(host.disk, 1.6);
    assert.ok(host.queue > 0);
  }
  assert.equal(points({ ...etcd, hardware: { fsyncMs: 0.1 } })[1].pass, true);
});

test('One busy follower can lag without blocking Raft while a quorum is available', () => {
  const node = { ...etcd, hardware: { etcdRead: 'serializable' } };
  // Three local reads per cycle rotate through the fleet. Keep M02 busy
  // while the next write reaches the leader.
  const slow = { ms: 100, hardware: { cpu: 100, disk: 0, network: 0, limit: 100 } };
  const write = { op: 'put', write: true };
  const { stats, result } = run(node, [{}, slow, write, {}, write, write], 60);
  assert.ok(stats.hosts[1].queue > 0);
  const request = result.samples[2];
  near(request.wait, 0);
});

test('Redis copies pay local execution costs and preserve physical IDs, including lost ACKs', () => {
  const node = {
    ...redis, hardware: { redisSync: 'always' },
    cluster: {
      members: [
        { id: 5, primary: true, shard: 0 },
        { id: 7, primary: false, shard: 0 },
        { id: 9, primary: false, shard: 0, down: true },
      ],
    },
  };
  const write = { op: 'set', write: true, machine: 0, copies: [1], noReply: true, error: 'ack' };
  const { stats, result } = run(node, [write], 60);
  const replica = hardware.quote(node, 'set', 100, true, 0);
  assert.equal(stats.machine, 'M05');
  assert.equal(stats.hosts[1].machine, 'M07');
  near(stats.hosts[1].disk, 60 * replica.disk / 1000);
  near(stats.hosts[1].network, 60 * replica.network / 1000);
  assert.ok(stats.hosts[0].network > stats.hosts[1].network);
  assert.equal(stats.hosts[2].cpu, 0);
  assert.deepEqual(replay(result)[0].stats[2].machines.map((h) => h.writes), [60, 60, 0]);
});

test('A single Redis read sample rotates within its shard without touching stopped replicas', () => {
  const node = {
    ...redis,
    hardware: { mbps: 10 },
    cluster: {
      reads: 'replica',
      members: [
        { id: 1, primary: true, shard: 0 },
        { id: 2, primary: false, shard: 0 },
        { id: 3, primary: false, shard: 0 },
        { id: 5, primary: false, shard: 0, down: true },
        { id: 8, primary: true, shard: 1 },
        { id: 9, primary: false, shard: 1 },
      ],
    },
  };
  const read = { machine: 1, bytes: 12500 };
  const data = batch(node, [read, { ...read, machine: 2 }]);
  const resize = (samples) => {
    const plan = steps.slice(0, samples).map((s, i) => ({ ...s, phase: Math.floor(6 * i / samples) }));
    return simulatePaths(plan, data, [node], { ...settings, rps: 160 });
  };
  const one = resize(6);
  assert.equal(one.success, 100);
  near(one.p95, resize(12).p95);
  const machines = one.pools.find((r) => r.id === node.id).machines;
  assert.deepEqual(machines.map((h) => h.phases[0].reads), [0, 80, 80, 0, 0, 0]);
  assert.equal(machines[2].phases[0].samples.values().next().value.call.machineId, 3);
});

test('etcd bills each live write copy once, including ACK loss and excluding quorum failure', () => {
  const write = { op: 'put', write: true };
  const two = { ...etcd, failed: 1 };
  const one = { ...etcd, failed: 2 };
  for (const [node, request, calls] of [
    [two, write, 120],
    [two, { ...write, error: 'ack', noReply: true }, 120],
    [one, { ...write, error: 'quorum' }, 60],
  ]) {
    const { result } = run(node, [request], 60);
    const [{ out, trace }] = result.samples;
    const manual = billing.manual([{ api: 1, input: {}, out, traces: trace }], 60);
    assert.equal(manual.calls[2], calls);
    const replayed = billing.benchmark(result);
    assert.equal(replayed.calls[2], manual.calls[2]);
    assert.equal(replayed.bytes, manual.bytes);
  }
});
