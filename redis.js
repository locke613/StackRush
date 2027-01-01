'use strict';
// A component has a single logical keyspace. This plan assigns ownership and
// traffic to machines without copying values into the graph or exported design.
function createRedisRouting(policy, labels) {
  const hash = policy.stableHash;
  const encoder = new TextEncoder();
  const example = 'return hash(tag) % shards;';
  function tag(key) {
    const left = key.indexOf('{');
    const right = key.indexOf('}', left + 1);
    return left >= 0 && right > left + 1 ? key.slice(left + 1, right) : key;
  }
  // Redis Cluster uses CRC16/XMODEM over UTF-8 bytes, with a hash tag exception.
  function slot(key) {
    let crc = 0;
    for (const b of encoder.encode(tag(key))) {
      crc ^= b << 8;
      for (let i = 0; i < 8; i++) crc = ((crc << 1) ^ (crc & 32768 ? 0x1021 : 0)) & 65535;
    }
    return crc & 16383;
  }
  function defaults(mode, count) {
    if (mode === 'ring') return { mode, vnodes: 128 };
    if (mode === 'custom') return { mode, source: example };
    if (mode === 'slots' || mode === 'range')
      return {
        mode,
        cuts: Array.from({ length: count - 1 }, (_, i) =>
          mode === 'slots'
            ? Math.floor(((i + 1) * 16384) / count)
            : String.fromCharCode(97 + Math.floor(((i + 1) * 26) / count))
        ),
      };
    return { mode: 'mod' };
  }
  function create(count, config = { mode: 'mod' }) {
    if (!Number.isInteger(count) || count < 1 || count > 16) throw Error(labels.enter116Servers);
    const mode = config?.mode;
    let pick,
      plan = { mode };
    if (mode === 'mod') pick = (key) => hash(key) % count;
    else if (mode === 'ring') {
      const v = config.vnodes;
      if (!Number.isInteger(v) || v < 1 || v > 256) throw Error(labels.redisBadTokens);
      plan.vnodes = v;
      const ring = [];
      for (let machine = 0; machine < count; machine++) {
        for (let i = 0; i < v; i++) ring.push([hash('redis/' + machine + '/' + i), machine]);
      }
      ring.sort((a, b) => a[0] - b[0]);
      pick = (key) => {
        const h = hash(key);
        let lo = 0,
          hi = ring.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (ring[mid][0] < h) lo = mid + 1;
          else hi = mid;
        }
        return ring[lo % ring.length][1];
      };
    } else if (mode === 'slots' || mode === 'range') {
      const cuts = config.cuts;
      if (
        !Array.isArray(cuts) ||
        cuts.length !== count - 1 ||
        !cuts.every(
          (x, i) =>
            (mode === 'slots'
              ? Number.isInteger(x) && x > 0 && x < 16384
              : typeof x === 'string' && x.length > 0 && x.length <= 1024) &&
            (!i || x > cuts[i - 1])
        )
      )
        throw Error(labels.redisBadCuts + ' ' + (count - 1));
      plan.cuts = cuts.slice();
      pick = (key) => {
        const value = mode === 'slots' ? slot(key) : key;
        const i = plan.cuts.findIndex((c) => value < c);
        return i < 0 ? count - 1 : i;
      };
    } else if (mode === 'custom' && typeof config.source === 'string') {
      plan.source = config.source;
      const fn = policy.compileBody(plan.source, [], ['key', 'prefix', 'tag', 'slot', 'shards']);
      pick = (key) =>
        fn.exec(
          {},
          { key, prefix: key.split(':', 1)[0], tag: tag(key), slot: slot(key), shards: count }
        );
    } else throw Error(labels.redisInvalidPlan);
    function route(key) {
      const i = pick(String(key));
      if (!Number.isInteger(i) || i < 0 || i >= count)
        throw Error(labels.redisInvalidOwner + ' 0–' + (count - 1));
      return i;
    }
    // A conditional rule can still fail on a previously unseen key. Never lose
    // the response of an already executed handler because of a reporting error.
    function owner(key, onError) {
      try {
        return route(key);
      } catch (error) {
        onError?.(error);
        return hash(key) % count;
      }
    }
    return { plan, route, owner, count };
  }
  function compare(before, after, keys) {
    const rows = Array.from({ length: Math.max(before.count, after.count) }, () => ({
      before: 0,
      after: 0,
      incoming: 0,
      outgoing: 0,
    }));
    let moved = 0;
    for (const key of keys) {
      const a = before.owner(key),
        b = after.route(key);
      rows[a].before++;
      rows[b].after++;
      if (a !== b) {
        rows[a].outgoing++;
        rows[b].incoming++;
        moved++;
      }
    }
    return { rows, moved };
  }
  return { create, defaults, compare, slot, tag };
}
const redisRouting = typeof module === 'undefined'
  ? createRedisRouting({ stableHash, compileBody }, ui)
  : createRedisRouting(require('./policy'), require('./messages').messagesFor('en'));
if (typeof module !== 'undefined') module.exports = redisRouting;
