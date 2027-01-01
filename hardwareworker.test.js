'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const model = require('./hardware');
const { fresh } = require('./cluster');
global.self = global;
Function('require', require('./runtime'))(require);
require('./sandbox')();

function node(kind, options = {}) {
  return {
    id: 2,
    type: kind,
    alias: kind,
    kind,
    connected: true,
    hardware: {},
    ...(kind === 'etcd' ? { members: 3, failed: 0 } : {}),
    ...options,
  };
}
async function run(service, source, extra = {}) {
  let result;
  global.postMessage = (data) => (result = data);
  const job = { cmd: 'run', api: 1, requests: [{}], services: [service], source, ...extra };
  await global.onmessage({ data: structuredClone(job) });
  assert.ok(result && !result.error, result?.error);
  return result;
}

test('Hardware prices full UTF-8 requests and replies, including structured Redis reads', async () => {
  const redis = node('redis', { entries: 1, hardware: { mbps: 10, redisSync: 'always' } });
  const value = '茶'.repeat(3000);
  const out = await run(
    redis,
    `
    redis.set('k', req.value);
    redis.get('k');
    redis.hset('h','body',req.value);
    redis.hset('h','id',42);
    redis.hget('h','id');
    return redis.hgetall('h').body.length;
  `,
    { requests: [{ value }] }
  );
  assert.equal(out.responses[0].body, value.length);
  const [write, read, , , field, all] = out.traces;
  for (const t of out.traces) {
    assert.equal(t.hardware.bytes, t.bytes);
    assert.equal(t.ms, model.quote(redis, t.op, t.bytes, t.write).ms);
  }
  assert.equal(read.bytes, Buffer.byteLength('["k"]') + Buffer.byteLength(JSON.stringify(value)));
  assert.equal(read.hardware.usedBytes, model.footprint('k', value));
  assert.ok(write.hardware.disk > 0 && read.hardware.disk === 0);
  assert.ok(all.ms > field.ms);
  assert.equal(out.state.stores[2].items.length, 2);
  assert.equal(out.responses[0].ms, out.traces.reduce((time, t) => time + t.ms, 1) - 1);
  const legacy = await run({ ...redis, hardware: undefined }, 'return redis.get("k")', {
    state: out.state,
  });
  assert.equal(legacy.traces[0].ms, 1);
  assert.equal(legacy.traces[0].hardware, undefined);
  assert.equal(legacy.state.stores[2].items.length, 1);
});

test('Redis prices healthy replicas and preserves delayed calls, ACK loss and host timeouts', async () => {
  const cluster = fresh(1);
  cluster.members.push({ id: 2, shard: 0, primary: false, down: false });
  cluster.nextId = 3;
  const redis = node('redis', { cluster });
  const out = await run(redis, 'return redis.incr("hits")', {
    requests: [{}, {}, {}],
    steps: ['slow', 'ack', 'partition'].map((kind) => ({ impair: { id: 2, kind } })),
  });
  assert.deepEqual(
    out.responses.map((r) => r.status),
    [200, 500, 500]
  );
  const [slow, ack, lost] = out.traces;
  assert.equal(slow.ms, slow.hardware.ms + 180);
  assert.equal(ack.hardware.network, model.quote(redis, 'incr', ack.bytes, true, 1).network);
  assert.deepEqual(ack.copies, [1]);
  assert.ok(ack.noReply && lost.noReply);
  assert.equal(lost.ms, 100);
  assert.equal(out.state.stores[2].items[0][1].value, 2);
  const conditional = await run(redis, 'redis.set("hits",7,{nx:true});redis.incrby("hits",-2)', {
    state: out.state,
  });
  const [skipped, zero] = conditional.traces;
  assert.equal(skipped.hardware.bytes, skipped.bytes);
  assert.equal(skipped.hardware.network, model.quote(redis, 'set', skipped.bytes, true, 0).network);
  assert.equal(zero.hardware.network, model.quote(redis, 'incrby', zero.bytes, true, 1).network);
  assert.deepEqual(zero.copies, [1]);
  cluster.members[0].down = true;
  const down = await run(redis, 'redis.set("key",42)');
  assert.ok(down.traces[0].noReply);
  assert.equal(down.traces[0].ms, 100);
  assert.equal(down.state.stores[2].items.length, 0);
});

for (const eviction of ['LRU', 'LFU']) {
  test('Redis ' + eviction + ' evicts only from the full shard on a growing overwrite', async () => {
    const redis = node('redis', {
      hardware: { ramMB: 1 },
      cluster: fresh(2),
      routing: { mode: 'range', cuts: ['m'] },
      eviction,
    });
    const out = await run(
      redis,
      `
      const big = 'x'.repeat(60000);
      redis.set('z',big);
      redis.set('grow','small');
      redis.set('k0',big);
      redis.get('k0');
      for(let i=1;i<=16;i++) redis.set('k'+i,big);
      redis.set('grow',big);
      return redis.get('z').length;
    `
    );
    assert.equal(out.responses[0].body, 60000);
    const items = new Map(out.state.stores[2].items);
    const victim = eviction === 'LFU' ? 'k1' : 'k0';
    assert.equal(items.size, 18);
    assert.ok(!items.has(victim));
    assert.equal(items.get('grow').value.length, 60000);
    assert.equal(out.audit.find((event) => event.op === 'EVICTED').detail, victim);
    assert.equal(out.traces.at(-2).hardware.evicted, 1);
    assert.ok(out.traces.at(-2).hardware.usedBytes <= 1048576);
    assert.equal(out.traces.at(-1).hardware.usedBytes, model.footprint('z', items.get('z').value));
  });
}

test('Redis expiry frees RAM and resizing a restored cache reconciles its capacity', async () => {
  const redis = node('redis', { hardware: { ramMB: 2 } });
  const out = await run(
    redis,
    `
    const big = 'x'.repeat(60000);
    redis.set('expiry',big,1);
    for(let i=1;i<18;i++) redis.set('k'+i,big);
  `
  );
  assert.equal(out.state.stores[2].items.length, 18);
  redis.hardware.ramMB = 1;
  const resized = await run(redis, 'return redis.get("expiry")', { state: out.state });
  assert.equal(resized.traces[0].hardware.evicted, 1);
  const expired = await run(redis, 'sleep(1100); return redis.get("expiry")', { state: out.state });
  assert.equal(expired.traces[0].hardware.evicted, 0);
  assert.equal(expired.audit[0].op, 'EXPIRED');
  assert.ok(expired.traces[0].hardware.usedBytes <= 1048576);
});

test('etcd rotates serializable reads across survivors while consensus paths require a majority', async () => {
  const etcd = node('etcd', { hardware: { etcdRead: 'serializable' }, failed: 1 });
  const out = await run(
    etcd,
    `
    etcd.put('k',1);
    etcd.get('k');
    etcd.get('k');
    etcd.get('k');
    return etcd.compareAndSwap('k',1,2);
  `
  );
  assert.equal(out.responses[0].body, true);
  assert.deepEqual(
    out.traces.map((t) => t.machineId),
    [1, 1, 2, 1, 1]
  );
  assert.deepEqual(
    out.traces.map((t) => t.hardware.quorum),
    [2, 1, 1, 1, 2]
  );
  assert.equal(out.traces[0].ms, model.quote(etcd, 'put', out.traces[0].bytes, true).ms);
  const next = await run(etcd, 'return etcd.get("k")', { state: out.state });
  assert.equal(next.traces[0].machine, 1);
  etcd.failed = 2;
  const lost = await run(etcd, 'return req.read ? etcd.get("k") : etcd.put("k",3)', {
    state: out.state,
    requests: [{ read: true }, {}],
  });
  assert.equal(lost.responses[0].body, 2);
  assert.equal(lost.responses[1].status, 500);
  assert.equal(lost.state.stores[2].revision, 2);
  assert.equal(lost.traces[1].hardware.available, false);
  const down = await run({ ...etcd, failed: 3 }, 'return etcd.get("k")');
  assert.equal(down.responses[0].status, 500);
  assert.ok(down.traces[0].noReply);
  etcd.hardware.etcdRead = 'linearizable';
  const denied = await run(etcd, 'return etcd.get("k")', { state: out.state });
  assert.equal(denied.responses[0].status, 500);
  assert.equal(denied.traces[0].hardware.quorum, 2);
  const restored = await run({ ...etcd, failed: 1 }, 'return etcd.get("k")', { state: out.state });
  assert.equal(restored.traces[0].machine, 0);
  assert.ok(restored.traces[0].hardware.stages.some((stage) => stage.id === 'readIndex'));
});

test('etcd rejects a write beyond RAM without evicting or consuming a revision', async () => {
  const etcd = node('etcd', { hardware: { ramMB: 1 } });
  const out = await run(
    etcd,
    `
    const big = 'x'.repeat(60000);
    etcd.put('target',1);
    for(let i=0;i<17;i++) etcd.put('k'+i,big);
    etcd.put('target',big);
  `
  );
  assert.match(out.responses[0].error, /QUOTA_EXCEEDED/);
  const store = out.state.stores[2];
  assert.equal(store.revision, 18);
  assert.equal(store.items.length, 18);
  assert.equal(new Map(store.items).get('target').value, 1);
  assert.equal(out.traces.at(-1).hardware.evicted, 0);
  assert.equal(out.traces.at(-1).hardware.usedBytes, out.traces.at(-2).hardware.usedBytes);
});

test('Redis read-through pays for one round trip, a database lookup and a local fill', async () => {
  const { datasets, ddlFor } = require('./policy');
  const d = datasets[0],
    seed = { ...d, ddl: ddlFor(d, true) };
  const redis = node('redis', { origin: 3, hardware: { rttMs: 10, redisSync: 'always' } });
  const sql = { id: 3, type: 'mysql', kind: 'mysql', alias: 'mysql', connected: false };
  const out = await run(
    redis,
    'return redis.getOrLoad("url:"+req.slug,req.slug,"slug","target_url");',
    {
      services: [redis, sql],
      seed,
      requests: [{ slug: d.rows[0].slug }],
    }
  );
  assert.equal(out.responses[0].body, d.rows[0].target_url);
  const [get, origin, fill] = out.traces;
  assert.equal(get.hardware.wait, 10);
  assert.equal(get.hardware.bytes, get.bytes);
  assert.equal(origin.op, 'query');
  assert.ok(fill.local && fill.hardware.disk > 0);
  assert.equal(fill.hardware.wait, 0);
  assert.ok(fill.hardware.network > 0);
  assert.ok(out.responses[0].ms < 21);
});
