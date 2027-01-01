'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { layout, defaults } = require('./idcodec');
const zero = { time: 0, region: 0, machine: 0, sequence: 0 };

test('Signed layout reserves bit 63 and packs fields in time, region, machine, sequence order', () => {
  const codec = layout(defaults);
  assert.equal(codec.pack(zero), '0');
  assert.equal(codec.pack({ ...zero, time: 1 }), '4194304');
  assert.equal(codec.pack({ ...zero, region: 1 }), '131072');
  assert.equal(codec.pack({ ...zero, machine: 1 }), '4096');
  assert.equal(codec.pack({ ...zero, sequence: 1 }), '1');
  assert.deepEqual(codec.max, { time: '2199023255551', region: '31', machine: '31', sequence: '4095' });
  const max = '9223372036854775807';
  assert.equal(codec.pack(codec.max), max);
  assert.deepEqual(codec.unpack(max), codec.max);
  assert.throws(() => codec.unpack(1n << 63n), { code: 'OUT_OF_RANGE', field: 'id' });
});

test('Unsigned layout handles every bit and exact expiration beyond Number precision', () => {
  const codec = layout({ ...defaults, signed: false, timeBits: 42, tickMs: 10000 });
  const input = { time: 4398046511103n, region: 31, machine: '31', sequence: 4095 };
  const max = '18446744073709551615';
  assert.equal(codec.pack(input), max);
  assert.deepEqual(codec.unpack(BigInt(max)), codec.max);
  assert.equal(codec.expiresAt, String(BigInt(defaults.epoch) + (1n << 42n) * 10000n));
  assert.throws(() => codec.unpack(1n << 64n), { code: 'OUT_OF_RANGE', field: 'id' });
  assert.throws(() => codec.pack({ ...input, time: 1n << 42n }), {
    code: 'OUT_OF_RANGE',
    field: 'time',
  });
});

test('Zero-width fields can be left out and never admit nonzero values', () => {
  const codec = layout({
    ...defaults,
    signed: false,
    timeBits: 64,
    regionBits: 0,
    machineBits: 0,
    sequenceBits: 0,
  });
  const time = '9007199254740993';
  assert.equal(codec.pack({ time }), time);
  assert.deepEqual(codec.unpack(time), { time, region: '0', machine: '0', sequence: '0' });
  assert.throws(() => codec.pack({ time, sequence: 1 }), { code: 'OUT_OF_RANGE', field: 'sequence' });
});

test('Layout and conversion reject overflow and imprecise numbers instead of wrapping', () => {
  for (const changes of [
    { signed: 1 },
    { timeBits: 0, sequenceBits: 53 },
    { sequenceBits: -1 },
    { machineBits: 5.5 },
    { regionBits: 4 },
    { timeBits: 42 },
    { tickMs: 0 },
    { epoch: Number.MAX_SAFE_INTEGER + 1 },
  ])
    assert.throws(() => layout({ ...defaults, ...changes }), RangeError);
  const codec = layout(defaults);
  for (const field of Object.keys(zero)) {
    for (const value of [-1n, BigInt(codec.max[field]) + 1n])
      assert.throws(() => codec.pack({ ...zero, [field]: value }), { code: 'OUT_OF_RANGE', field });
  }
  for (const value of [2 ** 53, 0.5, NaN, Infinity, true, null, ' 1', '1e2', '0x10', '']) {
    assert.throws(() => codec.pack({ ...zero, time: value }), { code: 'INVALID_INTEGER' });
    assert.throws(() => codec.unpack(value), { code: 'INVALID_INTEGER' });
  }
});

test('The standalone layout source runs unchanged in the offline QuickJS runtime', async () => {
  const worker = {};
  Function('require', 'self', require('./runtime'))(require, worker);
  const [engine] = await worker.engines;
  const config = { ...defaults, signed: false, timeBits: 42 };
  const source = 'const c = (' + layout.toString() + ')(' + JSON.stringify(config) + '); c.pack(c.max);';
  assert.equal(engine.evalCode(source), '18446744073709551615');
});
