'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { simulate } = require('./ticket');

const run = (changes = {}) =>
  simulate({
    rps: 20000,
    durationMs: 1000,
    workers: 4,
    blockSize: 1,
    serviceMs: 0.5,
    networkMs: 2,
    timeoutMs: 50,
    ...changes,
  });

test('An underloaded ticket counter returns one exact decimal ID per arrival', () => {
  const result = run({ rps: 100, seed: '9007199254740992' });
  assert.equal(result.calls, 100);
  assert.equal(result.throughput, 100);
  assert.equal(result.busyMs, 50);
  assert.equal(result.peakQueue, 0);
  for (const [i, event] of result.events.entries()) {
    assert.equal(event.id, String(9007199254740993n + BigInt(i)));
    assert.equal(event.worker, i % 4);
    assert.equal(event.at, i * 10);
    assert.equal(event.finish - event.at, 2.5);
    assert.equal(event.error, '');
  }
  assert.doesNotThrow(() => JSON.stringify(result));
});

test('Adding API workers does not increase the capacity of the serialized counter', () => {
  const single = run({ workers: 1 });
  const many = run({ workers: 32 });
  assert.equal(many.capacity, 2000);
  assert.equal(many.events.length, 20000);
  assert.equal(many.throughput, single.throughput);
  assert.equal(many.throughput, 1996);
  assert.equal(many.peakQueue, 95);
  assert.equal(many.maxQueueMs, 47.5);
  assert.ok(many.utilization > 0.99);
  assert.ok(many.served > many.servedInWindow);
  assert.ok(many.drainMs > 0 && many.drainMs <= 50);
  assert.equal(many.committed, many.served);
  assert.equal(many.events.filter((e) => e.error === 'TIMEOUT').length, 20000 - many.served);
});

test('Blocks cut SQL calls while preserving uniqueness and only local ordering', () => {
  const result = run({ blockSize: 100 });
  assert.equal(result.capacity, 200000);
  assert.equal(result.calls, 200);
  assert.equal(result.served, 20000);
  assert.equal(new Set(result.events.map((e) => e.id)).size, 20000);
  assert.deepEqual(
    result.events.slice(0, 5).map((e) => e.id),
    ['1', '101', '201', '301', '2']
  );
  assert.equal(result.events[4].finish, result.events[0].finish);
  assert.equal(result.events[80].at, result.events[80].finish);
  assert.equal(result.unused, 0);
  const partial = run({ rps: 101, blockSize: 100 });
  assert.equal(partial.unused, 400 - 101);
  assert.equal(partial.lost, 0);
});

test('Workers keep issuing cached IDs through an outage until the block is depleted', () => {
  const opts = { durationMs: 30, workers: 1, rps: 1000, blockSize: 16, outage: true };
  const result = run(opts);
  assert.equal(result.events[15].id, '16');
  assert.equal(result.events[16].error, 'UNAVAILABLE');
  assert.equal(result.events[16].id, null);
  assert.equal(result.events[19].id, '17');
  assert.deepEqual(run(opts), result);
});

test('A lost reply leaves a permanent gap while an interrupted UPDATE does not', () => {
  const opts = { durationMs: 30, workers: 1, rps: 500, outage: true };
  const lost = run(opts);
  assert.equal(lost.events[4].error, 'UNAVAILABLE');
  assert.equal(lost.lost, 1);
  assert.equal(lost.events[10].id, '6');
  const rolledBack = run({ ...opts, serviceMs: 1.5 });
  assert.equal(rolledBack.events[4].error, 'UNAVAILABLE');
  assert.equal(rolledBack.lost, 0);
  assert.equal(rolledBack.events[10].id, '5');
  const timedOut = run({ rps: 1, blockSize: 10, timeoutMs: 2 });
  assert.equal(timedOut.events[0].error, 'TIMEOUT');
  assert.equal(timedOut.lost, 10);
  assert.equal(run({ rps: 1, seed: timedOut.counter }).events[0].id, '11');
});

test('Atomic block reservations cannot wrap signed or unsigned 64-bit counters', () => {
  for (const signed of [true, false]) {
    const limit = (1n << (signed ? 63n : 64n)) - 1n;
    const opts = { rps: 2, signed, seed: String(limit - 1n) };
    const result = run(opts);
    assert.equal(result.events[0].id, String(limit));
    assert.equal(result.events[1].error, 'EXHAUSTED');
    const block = run({ ...opts, blockSize: 2 });
    assert.equal(block.committed, 0);
    assert.equal(block.counter, opts.seed);
  }
  assert.throws(() => run({ rps: 100001 }), RangeError);
  assert.throws(() => run({ seed: Number.MAX_SAFE_INTEGER + 1 }), RangeError);
});
