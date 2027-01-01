'use strict';

// Keep live requests, the routing preview and replay on the same implementation.
// This factory is also serialized into the standalone sandbox worker.
function createBalancerModel() {
  const strategies = ['roundRobin', 'weighted', 'hash'];
  const validKey = (v) =>
    typeof v === 'string' && v.length <= 64 && v.trim().length > 0 && !/[\u0000-\u001f]/.test(v);
  const validWeight = (v) => Number.isInteger(v) && v >= 1 && v <= 10;
  const validIndex = (v) => Number.isInteger(v) && v >= 0 && v < 16;
  function normalize(input) {
    return {
      strategy: strategies.includes(input?.strategy) ? input.strategy : 'roundRobin',
      key: validKey(input?.key) ? input.key.trim() : 'slug',
      weights: Array.from({ length: 16 }, (_, i) => {
        const weight = input?.weights?.[i];
        return validWeight(weight) ? weight : 1;
      }),
      down: Array.isArray(input?.down)
        ? [...new Set(input.down.filter(validIndex))].sort((a, b) => a - b)
        : [],
    };
  }
  function validate(input) {
    if (
      !input ||
      typeof input !== 'object' ||
      Array.isArray(input) ||
      Object.keys(input).some((key) => !['strategy', 'key', 'weights', 'down'].includes(key)) ||
      ('strategy' in input && !strategies.includes(input.strategy)) ||
      ('key' in input && !validKey(input.key)) ||
      ('weights' in input &&
        (!Array.isArray(input.weights) ||
          input.weights.length > 16 ||
          !input.weights.every(validWeight))) ||
      ('down' in input &&
        (!Array.isArray(input.down) ||
          input.down.length > 16 ||
          !input.down.every(validIndex) ||
          new Set(input.down).size !== input.down.length))
    )
      throw Error('INVALID_BALANCER');
    return normalize(input);
  }

  // Highest-random-weight (rendezvous) routing. Each machine gets its own
  // deterministic score, so removing one only moves the keys it owned.
  function score(seed, i) {
    let h = seed ^ Math.imul(i + 1, 0x9e3779b9);
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    return (h ^ (h >>> 16)) >>> 0;
  }
  function hasKey(input, key) {
    return (
      input != null &&
      Object.hasOwn(input, key) &&
      ['string', 'number', 'boolean'].includes(typeof input[key])
    );
  }
  function pick(config, count, input, state = {}) {
    if (!Number.isInteger(count) || count < 1 || count > 16) return -1;
    const down = config.down || [];
    if (config.strategy === 'hash' && hasKey(input, config.key)) {
      const key = JSON.stringify(input[config.key]);
      let seed = 2166136261;
      for (let i = 0; i < key.length; i++) seed = Math.imul(seed ^ key.charCodeAt(i), 16777619);
      let best = -1, selected = -1;
      for (let i = 0; i < count; i++) {
        if (down.includes(i)) continue;
        const rank = score(seed, i);
        if (rank > best) {
          selected = i;
          best = rank;
        }
      }
      return selected;
    }
    if (config.strategy === 'weighted') {
      // Smooth weighted round robin. A changed pool starts with equal credit,
      // so a restored machine never tries to catch up after a long outage.
      const weights = Array.from({ length: count }, (_, i) =>
        down.includes(i) ? 0 : config.weights?.[i] ?? 1
      );
      const signature = weights.join(',');
      if (state.signature !== signature) {
        state.signature = signature;
        state.credit = Array(count).fill(0);
      }
      let selected = -1, total = 0;
      for (let i = 0; i < count; i++) {
        if (!weights[i]) continue;
        state.credit[i] += weights[i];
        total += weights[i];
        if (selected < 0 || state.credit[i] > state.credit[selected]) selected = i;
      }
      if (selected >= 0) state.credit[selected] -= total;
      return selected;
    }
    // Also used when a hash field is absent or is not a scalar JSON value.
    for (let offset = 0; offset < count; offset++) {
      const i = ((state.cursor || 0) + offset) % count;
      if (down.includes(i)) continue;
      state.cursor = (i + 1) % count;
      return i;
    }
    return -1;
  }

  function ingress(graph, api) {
    const incoming = graph.edges.find(([, to]) => to === api);
    if (!incoming) return false;
    const [id] = incoming;
    if (id === 0) return true;
    const lb = graph.nodes?.find((n) => n.id === id && n.type === 'lb');
    if (!lb || !graph.edges.some(([a, b]) => a === 0 && b === id)) return false;
    return { id, offline: !!lb.offline, config: normalize(lb.balancer) };
  }
  function routes(graph) {
    const result = {};
    for (const n of graph.nodes || []) {
      if (n.type !== 'api') continue;
      const path = ingress(graph, n.id);
      if (path && path !== true) result[n.id] = path;
    }
    return result;
  }
  return { normalize, validate, hasKey, pick, ingress, routes };
}
const balancerModel = createBalancerModel();
if (typeof module !== 'undefined') module.exports = balancerModel;
