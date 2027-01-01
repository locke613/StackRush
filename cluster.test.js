'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runInNewContext } = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const model = require('./cluster');
const policy = require('./policy');
const traffic = require('./traffic');
const redis = require('./redis');
const acorn = require('./acorn');
const ui = require('./messages').messagesFor('en');
const read = (f) => readFileSync(join(__dirname, f), 'utf8');
const { fresh, edit, validate, shards, router } = model;

test('Adding a shard, following, splitting and promoting keep physical identity and a single leader', () => {
  const original = fresh(1);
  let c = edit(original, 'add');
  assert.equal(shards({ cluster: c }), 2);
  c = edit(c, 'follow', 1, 2);
  assert.equal(shards({ cluster: c }), 1);
  assert.equal(traffic.sizeOf({ cluster: c }), 2);
  assert.throws(() => edit(c, 'remove', 2), /PROMOTE_FIRST/);
  assert.throws(() => edit(c, 'follow', 2, 1), /PROMOTE_FIRST/);
  c = edit(c, 'promote', 1);
  c = edit(c, 'split', 2);
  assert.deepEqual(c, fresh(2));
  c = edit(c, 'remove', 1);
  c = edit(c, 'add', null, 2);
  assert.deepEqual(
    c.members.map((m) => [m.id, m.shard, m.primary]),
    [
      [2, 0, true],
      [3, 0, false],
    ]
  );
  assert.deepEqual(original, fresh());
  assert.throws(() => traffic.resize({ cluster: c }, 5));
});

test('Availability is per shard and a promotion preserves the Redis slot range', () => {
  let c = edit(fresh(2), 'add', null, 1);
  c.reads = 'replica';
  const n = { type: 'redis', routing: { mode: 'slots', cuts: [8192] }, cluster: c };
  const key = 'cart:{42}';
  assert.equal(redis.slot(key), 8000);
  assert.deepEqual(router(n)(key, true).copies, [2]);
  n.cluster = edit(c, 'power', 1);
  assert.equal(router(n)(key, true).down, true);
  assert.equal(router(n)(key, false).index, 2);
  assert.equal(router(n)('order:s255s', true).down, false);
  n.cluster = edit(n.cluster, 'promote', 3);
  assert.equal(router(n)(key, true).index, 2);
  assert.deepEqual(router(n)(key, true).copies, []);
  assert.equal(router(n)('order:s255s', true).index, 1);
  n.cluster = edit(n.cluster, 'power', 1);
  assert.deepEqual(router(n)(key, true).copies, [0]);
  assert.equal(router(n)(key, false).index, 0);
  assert.equal(router({ ...n, offline: true })(key, false).down, true);
});

test('Invalid topology imports cannot create duplicate leaders, orphan replicas or ambiguous IDs', () => {
  const c = fresh(2);
  for (const patch of [
    { id: 1 },
    { primary: false },
    { shard: 0 },
    { shard: 2 },
    { down: 'yes' },
    { id: -1 },
  ])
    assert.throws(() => validate({ ...c, members: [c.members[0], { ...c.members[1], ...patch }] }));
  assert.throws(() => validate({ ...c, nextId: 1 }));
  assert.throws(() => validate({ ...c, reads: 'unknown' }));
  assert.throws(() => edit(fresh(16), 'add'));
  assert.throws(() => edit(fresh(), 'remove', 1));
  assert.throws(() => edit(edit(fresh(), 'add', null, 1), 'follow', 2, 2));
  assert.throws(() => edit(edit(edit(fresh(), 'add', null, 1), 'power', 2), 'promote', 2));
});

test('The serialized browser worker matches the editor for custom, range, slots, ring and modulo routing', () => {
  const context = { ...policy, ui, redisRouting: redis, TextEncoder };
  const source = runInNewContext(
    read('redis.js') + '\n' + read('cluster.js') + '\nclusterWorkerSource()',
    context
  );
  const worker = runInNewContext(source + '\nclusterModel', { TextEncoder });
  for (const mode of ['custom', 'range', 'slots', 'ring', 'mod']) {
    const n = {
      kind: 'redis',
      cluster: edit(fresh(3), 'add', null, 1),
      routing: redis.defaults(mode, 3),
    };
    if (mode === 'custom') {
      n.routing.source = 'if (key === "bad") return 5; return hash(tag) % shards;';
      n.clusterProgram = structuredClone(
        acorn.parse(n.routing.source, {
          ecmaVersion: 2020,
          allowReturnOutsideFunction: true,
          locations: true,
        })
      );
    }
    const main = router(n),
      copy = worker.router(n);
    for (const key of ['bad', 'a', 'cart:{42}', 'カート', '你好']) {
      assert.deepEqual(structuredClone(copy(key, true)), main(key, true));
    }
  }
});

test('Exported service designs keep roles and routing and discard unknown cluster fields', () => {
  const src = read('prototype.js');
  const readDesign = runInNewContext(
    src.slice(src.indexOf('const adapters ='), src.indexOf('const apiDocs =')) +
      src.slice(src.indexOf('function readDesign(')) +
      '\nreadDesign',
    {
      ...policy,
      ui,
      trafficModel: traffic,
      clusterModel: model,
      redisRouting: redis,
      langNames: { js: 'JavaScript' },
    }
  );
  const template = {
    id: 2,
    type: 'redis',
    alias: 'redis',
    x: 80,
    y: 44,
    servers: 2,
    cluster: edit(fresh(), 'add', null, 1),
    routing: redis.defaults('slots', 1),
  };
  template.cluster.members[0].extra = 'ignored';
  const graph = {
    domain: 0,
    nodes: [{ type: 'user', id: 0, x: 1, y: 1 }, { type: 'api', id: 1, x: 30, y: 44 }, template],
    edges: [
      [0, 1],
      [1, 2],
    ],
    routes: [{ api: 1, id: 1, method: 'POST', path: '/kv', source: 'return req;', input: '{}' }],
  };
  const data = { format: 'stackrush-1', graph };
  const node = readDesign(data).nodes[2];
  assert.deepEqual(node.cluster, edit(fresh(), 'add', null, 1));
  assert.equal(node.servers, 2);
  assert.deepEqual(node.routing.cuts, []);
  template.routing.cuts = [22];
  assert.throws(() => readDesign(data));
  template.type = template.alias = 'mysql';
  template.shards = 1;
  assert.equal(traffic.sizeOf(readDesign(data).nodes[2]), 2);
  template.cluster.members[1].primary = true;
  assert.throws(() => readDesign(data));
});
