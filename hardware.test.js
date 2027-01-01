'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const hw = require('./hardware');

const redis = (hardware, write = false, bytes = 1024, copies = 0) =>
  hw.quote({ kind: 'redis', hardware }, write ? 'set' : 'get', bytes, write, copies);
const etcd = (hardware, write = false, members = 3, failed = 0, bytes = 1024) =>
  hw.quote({ type: 'etcd', hardware, members, failed }, write ? 'put' : 'get', bytes, write);
const ids = (quote) => quote.stages.map((s) => s.id);
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, a + ' ≠ ' + b);

test('Page, serialized worker factory and CommonJS produce identical estimates', () => {
  const page = vm.createContext({ TextEncoder });
  vm.runInContext(readFileSync(require.resolve('./hardware'), 'utf8'), page);
  const source = vm.runInContext('createHardwareModel.toString()', page);
  const copy = vm.runInNewContext('(' + source + ')()', { TextEncoder });
  const args = [{ type: 'etcd', hardware: { cores: 2 } }, 'put', 88, true];
  for (const model of [vm.runInContext('hardwareModel', page), copy]) {
    assert.deepEqual(JSON.parse(JSON.stringify(model.quote(...args))), hw.quote(...args));
    assert.equal(model.footprint('台北', '🐈'), hw.footprint('台北', '🐈'));
  }
});

test('Partial configuration fills defaults and rejects invalid or misspelled fields', () => {
  const partial = Object.freeze({ rttMs: 0.01, redisSync: 'everysec' });
  assert.deepEqual(hw.validate(partial), { ...hw.defaults(), ...partial });
  const editable = hw.validate();
  editable.cores = 10;
  assert.equal(hw.defaults().cores, 4);
  for (const [key, [min, max]] of Object.entries(hw.bounds)) {
    for (const v of [min, max]) assert.equal(hw.validate({ [key]: v })[key], v);
    for (const v of [min - 1, max + 1, String(min), NaN, Infinity, null, false, undefined]) {
      assert.throws(() => hw.validate({ [key]: v }), /INVALID_HARDWARE/);
    }
    if (!key.endsWith('Ms')) assert.throws(() => hw.validate({ [key]: min + 0.5 }));
  }
  for (const v of [null, [], 'text', { redisSync: 'none' }, { etcdRead: 'stale' }, { core: 4 }])
    assert.throws(() => hw.validate(v), /INVALID_HARDWARE/);
});

test('Item size counts UTF-8 bytes and the cost multiplier tracks provisioned resources', () => {
  const key = 'café/🐈',
    value = { food: '魚' };
  assert.equal(hw.footprint(key, value), 64 + Buffer.byteLength(key + JSON.stringify(value)));
  assert.equal(hw.factor(), 1);
  assert.equal(hw.factor({ redisSync: 'always', rttMs: 300, fsyncMs: 5 }), 1);
  for (const [resource, share] of Object.entries({ cores: 0.4, ramMB: 0.3, diskIOPS: 0.2, mbps: 0.1 }))
    close(hw.factor({ [resource]: hw.defaults()[resource] * 2 }), 1 + share);
});

test('Redis commands remain serialized while replication consumes egress without waiting for ACKs', () => {
  assert.ok(redis({ cores: 1 }).cpu > redis({ cores: 2 }).cpu);
  assert.equal(redis({ cores: 2 }).cpu, redis({ cores: 64 }).cpu);
  const primary = redis({}, true),
    copies = redis({}, true, 1024, 3);
  close(copies.network - primary.network, (3 * (1024 + 64)) / 125000);
  assert.equal(copies.wait, primary.wait);
  assert.equal(copies.quorum, 1);
  assert.ok(redis({ mbps: 100 }, true).ms > primary.ms);
  assert.ok(redis({}, true, 4096).cpu > primary.cpu);
  assert.equal(redis({}, false, 1024, 3).network, redis().network);
});

test('Redis AOF separates asynchronous disk demand from per-record durable latency', () => {
  const write = redis({}, true);
  const background = redis({ redisSync: 'everysec' }, true);
  const durable = redis({ redisSync: 'always' }, true);
  assert.equal(write.disk, 0);
  assert.ok(background.disk > 0 && background.disk < durable.disk);
  assert.deepEqual(ids(durable), ['rpc', 'cpu', 'aof']);
  assert.equal(redis({ redisSync: 'always' }).disk, 0);
  assert.equal(redis({ redisSync: 'everysec', fsyncMs: 99 }, true).ms, background.ms);
  close(durable.ms - background.ms, durable.disk);
  assert.ok(redis({ redisSync: 'always', diskIOPS: 100 }, true).ms > durable.ms);
  assert.ok(redis({ redisSync: 'always' }, true, 4096).disk > durable.disk);
});

test('etcd linearizable reads check the quorum and serializable reads stay local', () => {
  const linear = etcd(),
    local = etcd({ etcdRead: 'serializable' });
  assert.deepEqual(ids(linear), ['rpc', 'cpu', 'readIndex', 'apply']);
  assert.deepEqual(ids(local), ['rpc', 'cpu', 'apply']);
  assert.ok(linear.ms > local.ms && linear.network > local.network);
  assert.equal(linear.disk, 0);
  assert.equal(linear.peer.disk, 0);
  assert.equal(local.peer, undefined);
  assert.equal(etcd({}, false, 1).ms, local.ms);
  assert.equal(etcd({}, false, 3, 2).available, false);
  assert.equal(etcd({ etcdRead: 'serializable' }, false, 3, 2).available, true);
  assert.equal(etcd({ etcdRead: 'serializable' }, false, 3, 3).available, false);
});

test('etcd WAL syncs on the leader and followers in parallel, waiting only for a majority', () => {
  const write = etcd({}, true, 5),
    oneDown = etcd({}, true, 5, 1);
  assert.deepEqual(ids(write), ['rpc', 'cpu', 'wal', 'raft', 'apply']);
  assert.equal(write.quorum, 3);
  assert.equal(write.online, 5);
  assert.equal(write.peer.disk, write.disk);
  assert.equal(oneDown.online, 4);
  close(write.network - oneDown.network, write.peer.network);
  const raft = (op) => op.stages.find((s) => s.id === 'raft').ms;
  close(raft(write), raft(oneDown));
  close(raft(write) - raft(etcd({}, true, 3)), write.peer.network);
  close(etcd({ fsyncMs: 11 }, true, 5).ms - write.ms, 10);
  assert.ok(etcd({ rttMs: 10 }, true).ms > write.ms);
  const lost = etcd({ etcdRead: 'serializable' }, true, 4, 2);
  assert.equal(lost.quorum, 3);
  assert.equal(lost.available, false);
  assert.deepEqual(ids(lost), ['rpc', 'cpu']);
  assert.equal(lost.disk, 0);
});

test('Resource demands and timing stay deterministic at the supported extremes', () => {
  for (const i of [0, 1]) {
    const h = Object.fromEntries(Object.entries(hw.bounds).map(([k, v]) => [k, v[i]]));
    for (const q of [redis(h), redis(h, true, 2 ** 24, 15), etcd(h, true), etcd(h, false, 3, 3)]) {
      assert.equal(q.limit, Math.max(q.cpu, q.network, q.disk));
      assert.equal(
        q.ms,
        q.stages.reduce((sum, step) => sum + step.ms, 0)
      );
      assert.ok(q.ms >= q.wait);
      assert.deepEqual(JSON.parse(JSON.stringify(q)), q);
    }
  }
  assert.throws(() => redis({}, false, -1));
  assert.throws(() => redis({}, false, NaN));
  assert.throws(() => redis({}, true, 1, 16));
  assert.throws(() => etcd({}, true, 0));
});
