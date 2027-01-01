'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { datasets, stableHash, ddlFor } = require('./policy');
global.self = global;
Function('require', require('./runtime'))(require);
require('./sandbox')();

const seed = { ...datasets[0], ddl: ddlFor(datasets[0], true) };
const slug = seed.rows[0].slug;
function service(kind, shards = 1, replicas = 1) {
  const members = Array.from({ length: shards * (1 + replicas) }, (_, index) => ({
    id: index + 7,
    shard: index % shards,
    primary: index < shards,
    down: false,
  }));
  return {
    id: kind === 'redis' ? 2 : 3,
    type: kind,
    kind,
    alias: kind,
    connected: true,
    ...(kind === 'redis' ? { servers: members.length } : { shards }),
    cluster: { members, reads: 'replica', nextId: members.length + 7 },
  };
}
async function run(services, source, opts = {}) {
  let out;
  global.postMessage = (message) => (out = message);
  await global.onmessage({
    data: structuredClone({
      services,
      source,
      cmd: 'run',
      api: 1,
      requests: [{ slug }],
      seed,
      ...opts,
    }),
  });
  assert.ok(out && !out.error, out?.error);
  return out;
}

test('Redis reads rotate across healthy replicas across jobs; only applied writes replicate', async () => {
  const cache = service('redis', 1, 3);
  cache.cluster.members[2].down = true;
  const first = await run(
    [cache],
    `
    redis.set('k', 0);
    redis.set('k', 4, { nx: true });
    redis.del('missing');
    redis.incr('k');
    return redis.get('k');`
  );
  assert.equal(first.responses[0].body, 1);
  assert.deepEqual(
    first.traces.map((t) => t.copies),
    [[1, 3], undefined, undefined, [1, 3], undefined]
  );
  const next = await run([cache], 'return redis.get("k")', { state: first.state });
  assert.equal(next.responses[0].body, 1);
  assert.deepEqual(
    [first.traces.at(-1).machineId, next.traces[0].machineId].sort((a, b) => a - b),
    [8, 10]
  );
  cache.cluster.reads = 'primary';
  const primary = await run([cache], 'return redis.get("k")', { state: next.state });
  assert.equal(primary.traces[0].machineId, 7);
});

test('A failed Redis shard rejects writes without mutating; promotion preserves shard ownership', async () => {
  const cache = service('redis', 2);
  cache.routing = { mode: 'range', cuts: ['m'] };
  const members = cache.cluster.members;
  members[1].down = true;
  const first = await run([cache], 'return redis.incr(req.key)', {
    requests: [{ key: 'z' }, { key: 'a' }],
  });
  assert.deepEqual(
    first.responses.map((r) => r.status),
    [500, 200]
  );
  const failed = first.traces[0];
  assert.equal(failed.machine, 1);
  assert.equal(failed.shard, 1);
  assert.equal(failed.copies, undefined);
  assert.equal(failed.ms, 100);
  assert.ok(failed.noReply && failed.error.includes('M08'));
  assert.deepEqual(
    first.state.stores[2].items.map(([key]) => key),
    ['a']
  );
  members[1].primary = false;
  members[3].primary = true;
  const retry = await run([cache], 'return redis.incr("z")', { state: first.state });
  assert.equal(retry.responses[0].body, 1);
  assert.equal(retry.traces[0].shard, 1);
  assert.equal(retry.traces[0].machineId, 10);
  assert.deepEqual(retry.traces[0].copies, []);
});

test('A Redis custom policy addresses logical shards and exposes a bad-key fallback', async () => {
  const cache = service('redis', 2);
  cache.routing = { mode: 'custom', source: 'return key === "bad" ? shards : shards - 1;' };
  const out = await run([cache], 'return [redis.incr("ok"), redis.get("ok"), redis.get("bad")]');
  assert.deepEqual(out.responses[0].body, [1, 1, null]);
  assert.equal(out.traces[0].machine, 1);
  assert.deepEqual(out.traces[0].copies, [3]);
  assert.equal(out.traces[1].machine, 3);
  assert.equal(out.traces[2].shard, stableHash('bad') % 2);
  assert.ok(out.traces[2].fallback);
});

test('Read-through reports the cache replica, database host and primary-side fill independently', async () => {
  const cache = { ...service('redis'), origin: 3 };
  const db = service('mysql');
  const out = await run(
    [cache, db],
    `
    return redis.getOrLoad("url:" + req.slug, req.slug, "slug", "target_url");`
  );
  assert.equal(out.responses[0].body, seed.rows[0].target_url);
  assert.deepEqual(
    out.traces.map((t) => [t.name, t.machine]),
    [
      ['redis', 1],
      ['mysql', 1],
      ['redis', 0],
    ]
  );
  assert.equal(out.traces[1].parentMachineId, 8);
  assert.deepEqual(out.traces[2].copies, [1]);
});

test('MySQL selects by business key, then parameter, pinning transactions until commit or rollback', async () => {
  const db = service('mysql', 2);
  const key = seed.rows.find((r) => stableHash(r.slug) % 2 !== stableHash(slug) % 2).slug;
  const owner = stableHash(slug) % 2;
  const out = await run(
    [db],
    `
    mysql.begin();
    mysql.run("UPDATE links SET target_url = ? WHERE slug = ?", ["updated", req.slug]);
    mysql.one("SELECT * FROM links WHERE slug = ?", [req.other]);
    mysql.commit();
    mysql.begin();
    mysql.run("UPDATE links SET target_url = ? WHERE slug = ?", ["undone", req.slug]);
    mysql.rollback();
    return mysql.query("SELECT target_url FROM links WHERE slug = ?", [req.slug]).target_url;`,
    { requests: [{ slug, other: key }] }
  );
  assert.equal(out.responses[0].body, 'updated');
  assert.ok(out.traces.slice(0, 7).every((t) => t.machine === owner && t.clusterKey === slug));
  assert.deepEqual(
    out.traces.filter((t) => t.copies).map((t) => [t.op, t.copies]),
    [['commit', [owner + 2]]]
  );
  assert.equal(out.traces.at(-1).machine, owner + 2);
  const param = await run(
    [db],
    'return mysql.one("SELECT * FROM links WHERE slug = ?", [req.other])',
    { requests: [{ other: key }] }
  );
  assert.equal(param.traces[0].clusterKey, key);
  assert.equal(param.traces[0].machine, 1 - owner + 2);
});

test('A down MySQL primary cannot change rows through query or all; a lost ACK still replicates', async () => {
  const db = service('mysql');
  db.cluster.members[0].down = true;
  const source = `return mysql[req.op]("UPDATE links SET target_url='new' WHERE slug=? RETURNING target_url", [req.slug]);`;
  const out = await run([db], source, {
    requests: [
      { slug, op: 'all' },
      { slug, op: 'query' },
    ],
  });
  assert.ok(out.traces.every((t) => t.machineId === 7 && t.error && !t.copies));
  assert.equal(out.views[3][0].rows[0].target_url, seed.rows[0].target_url);
  db.cluster.members[0].down = false;
  const ack = await run([db], '', {
    cmd: 'test',
    state: out.state,
    steps: [
      {
        api: 1,
        handler: source,
        input: { slug, op: 'query' },
        connected: [3],
        effects: [{ id: 3, kind: 'ack' }],
      },
    ],
  });
  assert.equal(ack.responses[0].status, 500);
  assert.equal(ack.traces[0].noReply, true);
  assert.deepEqual(ack.traces[0].copies, [1]);
  assert.equal(ack.views[3][0].rows[0].target_url, 'new');
});

test('Empty MySQL mutations and read-only transactions do not generate replica work', async () => {
  const out = await run(
    [service('mysql')],
    `
    mysql.begin();
    mysql.run("UPDATE links SET target_url='unused' WHERE 0");
    mysql.commit();
    mysql.begin();
    mysql.query("SELECT 1");
    mysql.commit();
    mysql.query("WITH vals(v) AS (SELECT 1) SELECT v FROM vals");
    return mysql.query("WITH vals(v) AS (SELECT ?) UPDATE links SET target_url='actual' WHERE slug IN (SELECT v FROM vals) RETURNING target_url", [req.slug]);`
  );
  assert.equal(out.responses[0].body.target_url, 'actual');
  assert.ok(out.traces.slice(0, -1).every((t) => !t.copies));
  assert.deepEqual(out.traces.at(-1).copies, [1]);
});
