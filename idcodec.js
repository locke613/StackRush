'use strict';
const idCodec = (() => {
  const defaults = Object.freeze({
    signed: true,
    timeBits: 41,
    regionBits: 5,
    machineBits: 5,
    sequenceBits: 12,
    epoch: 1577836800000,
    tickMs: 1,
  });

  // Keep this function self-contained so the same code can run inside QuickJS.
  // Field values cross the JSON boundary as decimal strings, including 64-bit IDs.
  function layout(config) {
    function fail(code, field) {
      const error = new RangeError(code + ' · ' + field);
      error.code = code;
      error.field = field;
      throw error;
    }
    function integer(value, field) {
      if (typeof value === 'bigint') return value;
      if (Number.isSafeInteger(value)) return BigInt(value);
      if (typeof value === 'string' && /^-?[0-9]+$/.test(value)) return BigInt(value);
      fail('INVALID_INTEGER', field);
    }
    if (typeof config?.signed !== 'boolean') fail('INVALID_LAYOUT', 'signed');
    const fields = ['time', 'region', 'machine', 'sequence'];
    const payloadBits = config.signed ? 63 : 64;
    let remaining = payloadBits;
    const parts = fields.map((name) => {
      const bits = config[name + 'Bits'];
      if (!Number.isInteger(bits) || bits < (name === 'time' ? 1 : 0) || bits > payloadBits)
        fail('INVALID_LAYOUT', name + 'Bits');
      remaining -= bits;
      return { name, shift: BigInt(remaining), mask: (1n << BigInt(bits)) - 1n };
    });
    if (remaining !== 0) fail('INVALID_LAYOUT', 'total');
    const epoch = integer(config.epoch, 'epoch');
    const tickMs = integer(config.tickMs, 'tickMs');
    if (tickMs <= 0n) fail('OUT_OF_RANGE', 'tickMs');
    const expiresAt = String(epoch + (parts[0].mask + 1n) * tickMs);
    const limit = 1n << BigInt(payloadBits);
    function pack(values) {
      let id = 0n;
      for (const { name, mask, shift } of parts) {
        const raw = values?.[name];
        if (raw === undefined && mask === 0n) continue;
        const value = integer(raw, name);
        if (value < 0n || value > mask) fail('OUT_OF_RANGE', name);
        id |= value << shift;
      }
      return String(id);
    }
    function unpack(input) {
      const id = integer(input, 'id');
      if (id < 0n || id >= limit) fail('OUT_OF_RANGE', 'id');
      const result = {};
      for (const { name, mask, shift } of parts) result[name] = String((id >> shift) & mask);
      return result;
    }
    const max = Object.freeze(unpack(limit - 1n));
    return Object.freeze({ pack, unpack, max, expiresAt });
  }
  return Object.freeze({ defaults, layout });
})();
if (typeof module !== 'undefined') module.exports = idCodec;
