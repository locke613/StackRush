'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { create, defaults, slot, tag, compare } = require('./redis');
const { stableHash, makeNode, datasets } = require('./policy');
const { initial, simulate, levels } = require('./engine');
const { simulatePaths } = require('./workload');
const traffic = require('./traffic');

const keys = datasets[0].rows.map((r) => 'url:' + r.slug);
test('Existing projects use modulo and full Redis keys reach the router', () => {
  const r = create(4);
  for (const key of keys) assert.equal(r.owner(key), stableHash(key) % 4);
  const key = 'x'.repeat(100) + ':{42}';
  assert.equal(traffic.keyFor('redis', { routeKey: key }, {}, 'slug'), key);
  assert.equal(slot(key), slot('42'));
});

test('Scaling a ring adds owners without shuffling keys between existing servers', () => {
  const before = create(4, defaults('ring', 4)),
    after = create(5, defaults('ring', 5));
  for (const k of keys) assert.ok(before.route(k) === after.route(k) || after.route(k) === 4);
  const result = compare(before, after, keys);
  assert.equal(result.moved, result.rows[4].incoming);
  assert.ok(result.moved > 0 && result.moved < compare(create(4), create(5), keys).moved);
  assert.equal(compare(after, before, keys).moved, result.moved);
  assert.throws(() => create(4, { mode: 'ring', vnodes: 0 }));
});

test('Redis Cluster uses CRC16/XMODEM, the first hash tag and explicit inclusive cut points', () => {
  assert.equal(slot('123456789'), 0x31c3);
  assert.equal(slot('cart:{42}:items'), 8000);
  assert.equal(slot('cart:{東京}'), slot('user:{東京}:id'));
  assert.equal(tag('a{}b{42}'), 'a{}b{42}');
  assert.equal(tag('a{one}{two}'), 'one');
  const r = create(3, { mode: 'slots', cuts: [8000, 8001] });
  assert.equal(r.owner('cart:{42}:items'), 1);
  assert.equal(r.owner('123456789'), 2);
  for (const cuts of [[1], [0, 2], [1, 1], [1, 16384], [2, 1], ['8', '9']])
    assert.throws(() => create(3, { mode: 'slots', cuts }));
});

test('Ranges are ordered, inclusive at the start and isolated from edits to the draft', () => {
  const plan = { mode: 'range', cuts: ['m', 'z'] };
  const r = create(3, plan);
  plan.cuts[0] = 'b';
  assert.deepEqual(['a', 'l', 'm', 'n', 'z', 'zz'].map(r.route), [0, 0, 1, 1, 2, 2]);
  assert.throws(() => create(3, { mode: 'range', cuts: ['z', 'm'] }));
});

test('Custom routing uses a bounded policy, validates results and falls back on unseen invalid keys', () => {
  const custom = (source) => create(4, { mode: 'custom', source });
  const r = custom('if (prefix === "cart") return 3; return hash(tag) % shards;');
  assert.equal(r.route('cart:{42}'), 3);
  assert.equal(r.route('user:{42}'), r.route('account:{42}'));
  for (const code of ['while(true){}', 'return document.title;', 'return key.split(":");'])
    assert.throws(() => custom(code));
  const bad = custom('return key === "rare" ? 4 : 0;');
  assert.throws(() => bad.route('rare'));
  let warned = false;
  assert.equal(
    bad.owner('rare', () => (warned = true)),
    stableHash('rare') % 4
  );
  assert.ok(warned);
});

const pinned = { mode: 'custom', source: 'return 2;' };
test('Challenge Redis routes reads and cache fills to a single overloaded machine when pinned', () => {
  const g = initial();
  g.nodes[2] = { ...makeNode('redis', 2, 70, 30, datasets[0]), servers: 4, routing: pinned };
  const wave = [...levels[0].waves[1]];
  wave[1] = 50000;
  g.nodes[1].servers = 16;
  const stat = simulate(g, wave).stats[2];
  assert.equal(stat.peak, 2);
  assert.ok(stat.fills > 0);
  assert.ok(Math.abs(stat.machines[2].work - stat.rps - stat.fills) < 0.00001);
  assert.equal(stat.machines[2].keys.size, 192);
  assert.equal(stat.machines[0].work, 0);
  assert.ok(stat.hotspot);
});
test('Load replay sends Redis work, queueing and hot keys to the configured owner', () => {
  const steps = Array.from({ length: 36 }, (_, i) => ({
    api: 1,
    path: 'GET /kv',
    input: {},
    phase: Math.floor(i / 6),
  }));
  const responses = steps.map(() => ({ status: 200, body: 1, ms: 8, time: 0 }));
  const traces = steps.map((_, idx) => ({
    id: 2,
    from: 1,
    idx,
    ms: 8,
    time: 0,
    op: 'get',
    routeKey: keys[idx],
  }));
  const services = [
    { id: 2, kind: 'redis', type: 'redis', alias: 'redis', servers: 4, routing: pinned },
  ];
  const config = { rps: 5000, pool: 32, cpu: 8, timeout: 200, bandwidth: 1000 };
  const result = simulatePaths(steps, { responses, traces }, services, config);
  const { peak, machines } = traffic.replay(result)[0].stats[2];
  assert.equal(peak, 2);
  assert.ok(machines[2].keys.has(keys[0]));
  assert.ok(machines[2].wait > 0);
  assert.equal(machines[0].work, 0);
});
