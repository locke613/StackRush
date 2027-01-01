'use strict';

const signalModel = (() => {
  function validate(board) {
    if (!Array.isArray(board?.nodes) || !board.nodes.length || board.nodes.length > 35)
      throw Error('A board needs 1–35 pieces.');
    if (!Array.isArray(board.wires) || board.wires.length > 96)
      throw Error('A board supports up to 96 wires.');
    const types = new Map(),
      occupied = new Set();
    const nodes = Array.from(board.nodes, (n) => {
      if (!Number.isSafeInteger(n?.id) || n.id < 1 || types.has(n.id))
        throw Error('Each piece needs a unique positive integer id.');
      const { id, type, x, y } = n;
      if (!['source', 'lamp', 'delay', 'gate', 'memory', 'count'].includes(type))
        throw Error('Unknown piece type.');
      if (!Number.isInteger(x) || x < 0 || x > 6 || !Number.isInteger(y) || y < 0 || y > 4)
        throw Error('Place pieces inside the 7 × 5 board.');
      if (occupied.has(y * 7 + x)) throw Error('Only one piece fits in each cell.');
      occupied.add(y * 7 + x);
      types.set(id, type);
      const node = { id, type, x, y };
      if (type === 'delay' || type === 'count') {
        node.n = n.n === undefined ? 2 : n.n;
        if (!Number.isInteger(node.n) || node.n < 1 || node.n > 9)
          throw Error('n must be an integer from 1 to 9.');
      }
      if (type === 'gate') {
        node.open = n.open === undefined ? true : n.open;
        if (typeof node.open !== 'boolean') throw Error('open must be true or false.');
      }
      return node;
    });
    if (nodes.filter((n) => n.type === 'source').length !== 1)
      throw Error('Provide exactly one source.');
    const wires = Array.from(board.wires, (w) => {
      if (!types.has(w?.from) || !types.has(w?.to)) throw Error('Both wire endpoints must exist.');
      const { from, to, out = 0, reset = false } = w;
      const origin = types.get(from),
        target = types.get(to);
      if (origin === 'lamp' || target === 'source')
        throw Error('Cannot wire from a lamp or into a source.');
      if (out !== 0 && !(out === 1 && (origin === 'gate' || origin === 'memory')))
        throw Error('Only memory and gate have a second output.');
      if (typeof reset !== 'boolean' || (reset && target !== 'memory' && target !== 'count'))
        throw Error('Only memory and count accept reset pulses.');
      return { from, to, out, reset };
    });
    return { nodes, wires };
  }

  // These two functions also run verbatim inside the deployed service.
  function start() {
    return { time: 0, pending: [], cells: {}, events: [], outputs: [], limited: false };
  }

  function tick(board, state, keys = []) {
    if (state.limited) return state;
    function stop() {
      state.limited = true;
      state.pending = [];
      return state;
    }
    if (!Array.isArray(keys)) throw Error('Expected an array of signal keys.');
    if (keys.length > 256) return stop();
    for (const key of keys)
      if (key !== 'A' && key !== 'B' && key !== 'C') throw Error('Use signal key A, B or C.');
    const time = ++state.time;
    state.events = [];
    const arrivals = state.pending.filter((p) => p.due <= time);
    state.pending = state.pending.filter((p) => p.due > time);
    if (!arrivals.length && !keys.length) return state;
    const pieces = new Map(board.nodes.map((n) => [n.id, n]));
    const source = board.nodes.find((n) => n.type === 'source');
    const routes = new Map();
    for (const wire of board.wires) {
      const port = wire.from + ':' + (wire.out ?? 0);
      if (!routes.has(port)) routes.set(port, []);
      routes.get(port).push(wire);
    }
    // Same-tick writes and resets follow arrival order, then source input order.
    for (const key of keys) arrivals.push({ to: source.id, key, born: time });
    for (const { to: id, key, reset, born } of arrivals) {
      const node = pieces.get(id);
      if (!node) continue;
      let kind,
        out = 0,
        due = time + 1;
      if (node.type === 'source') kind = 'send';
      else if (node.type === 'delay') {
        kind = 'delay';
        due += node.n ?? 2;
      } else if (node.type === 'gate') {
        out = node.open === false ? 1 : 0;
        kind = out ? 'closed' : 'open';
      } else {
        const cell = (state.cells[id] ??= { A: 0, B: 0, C: 0 });
        if (reset) {
          cell[key] = 0;
          kind = 'reset';
          out = null;
        } else if (node.type === 'memory') {
          out = cell[key];
          cell[key] = 1;
          kind = out ? 'seen' : 'first';
        } else if (node.type === 'count') {
          const fire = ++cell[key] >= (node.n ?? 2);
          if (fire) cell[key] = 0;
          else out = null;
          kind = fire ? 'fire' : 'wait';
        } else {
          if (state.outputs.length >= 4096) return stop();
          cell[key]++;
          state.outputs.push({ id, key, time });
          kind = 'lamp';
          out = null;
        }
      }
      state.events.push({ id, key, kind, out });
      if (out === null) continue;
      for (const wire of routes.get(id + ':' + out) || []) {
        // Bound feedback per original pulse, even with new inputs every tick.
        if (state.pending.length >= 256 || due - born >= 512) return stop();
        state.pending.push({ from: id, to: wire.to, key, out, reset: wire.reset ?? false, due, born });
      }
    }
    state.pending.sort((a, b) => a.due - b.due);
    return state;
  }

  function compile(board) {
    const clean = validate(board);
    // One timer charges one simulated millisecond per tick. Only the per-key
    // cells persist, so every request gets a fresh timeline and output list.
    const source = `if (event.type === 'timer') {
  reply(event.data.id, event.data.result);
  return;
}
if (event.type !== 'request') return;
const board = ${JSON.stringify(clean)};
${start.toString()}
${tick.toString()}
const key = typeof event.data === 'string' ? event.data : event.data?.key;
const pattern = event.data?.pattern;
const pulse = start();
pulse.cells = disk.cells ?? {};
if (pattern === undefined) tick(board, pulse, [key]);
else {
  if (typeof pattern !== 'string' || !/^[ABC.]{1,64}$/.test(pattern))
    throw Error('Use 1 to 64 ticks of A, B, C or .');
  for (const symbol of pattern) tick(board, pulse, symbol === '.' ? [] : [symbol]);
}
while (pulse.pending.length && !pulse.limited) tick(board, pulse);
if (pulse.limited || pulse.outputs.length > 128) throw Error('Signal limit exceeded');
disk.cells = pulse.cells;
const result = { outputs: pulse.outputs, ticks: pulse.time };
log((pattern ?? key) + ' · ' + result.outputs.length + ' outputs · ' + result.ticks + ' ticks');
timer(pulse.time, { id: event.id, result });`;
    return {
      name: 'Pulse board',
      nodes: 1,
      seed: 42,
      latency: 0,
      jitter: 0,
      loss: 0,
      duplicate: 0,
      timeout: 600,
      horizon: 1800,
      limit: 300,
      links: [],
      edits: [],
      actions: ['A', 'A', 'B'].map((key, i) => ({
        type: 'request',
        at: 600 * i,
        to: 'A',
        id: 'p' + (i + 1),
        data: { key },
      })),
      source,
      invariant: "return world.history.every(r => r.status !== 'timeout') || 'Pulse timed out';",
    };
  }
  return { validate, start, tick, compile };
})();
if (typeof module !== 'undefined') module.exports = signalModel;
