'use strict';
// The visible exercise and the extra probes all use the same circuit simulator.
// A passing circuit may use any combination of parts, including feedback.
const circuitLab = (() => {
  const model = typeof module === 'undefined' ? signalModel : require('./signals');
  const names = ['once', 'pair', 'copy', 'window', 'free'];
  const example = {
    once: 'A.A.B',
    pair: 'A.A.A.A',
    copy: 'A',
    window: 'AAA..A',
    free: 'A',
  };
  // Keep the first failing probe small enough to replay by hand. Exercise
  // different key orders, quiet periods, bursts, and exact timing boundaries.
  const checks = {
    once: ['B.A.B.B.A.C', 'A', 'CCABBC', 'AAAAAAAAAA', 'A...........A'],
    pair: ['B', 'B.B.B', 'ABBA', 'CACBCA', 'A......A', 'AA.A....AA.A', 'CCCCCCCCCC'],
    copy: ['B', 'C', 'A.....B', 'AA', 'C..AB..B', 'ACBACBACB'],
    window: ['A..A', 'A...A', 'AAAAAAAAA', 'BBBB.B', 'A.A..A', 'ABA..BA', 'C..C..C', 'ABC.ABC.ABC'],
  };
  function input(mode, pattern = example[mode]) {
    return Array.from(pattern, (key, i) => (key === '.' ? null : { key, time: i + 1 })).filter(Boolean);
  }
  function expected(mode, pattern) {
    const record = {},
      result = [];
    for (const e of input(mode, pattern)) {
      const { key, time } = e;
      if (mode === 'copy') {
        result.push(e, { key, time: time + 3 });
      } else if (mode === 'pair') {
        record[key] = (record[key] || 0) + 1;
        if (record[key] % 2 === 0) result.push(e);
      } else if (!record[key] || (mode === 'window' && time - record[key] >= 4)) {
        result.push(e);
        record[key] = time;
      }
    }
    return result.sort((a, b) => a.time - b.time);
  }
  // Lamp order within one tick depends on wire insertion order. Compare the
  // whole set of flashes on that tick, including repeated keys.
  const order = (a, b) => a.time - b.time || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  function matches(mode, outputs, pattern, latency) {
    const goal = expected(mode, pattern);
    if (goal.length !== outputs.length) return false;
    if (!goal.length) return true;
    const shift = latency ?? outputs[0].time - goal[0].time;
    // The shortest path from a source to a lamp is one wire.
    if (!Number.isSafeInteger(shift) || shift < 1) return false;
    goal.sort(order);
    return outputs
      .slice()
      .sort(order)
      .every((e, i) => e.key === goal[i].key && e.time === goal[i].time + shift);
  }
  function probe(mode, board, pattern = example[mode], latency) {
    const state = model.start();
    for (const key of pattern) model.tick(board, state, key === '.' ? [] : [key]);
    // The simulator bounds each pulse's lifetime. A valid long delay chain
    // must finish, and even a silent feedback loop must fail verification.
    while (!state.limited && state.pending.length) model.tick(board, state);
    return {
      input: input(mode, pattern),
      expected: expected(mode, pattern),
      actual: state.outputs,
      limited: state.limited,
      passed: !state.limited && matches(mode, state.outputs, pattern, latency),
    };
  }
  function verify(mode, board) {
    if (mode === 'free') return null;
    // Different designs can use different path lengths. Calibrate once on
    // the visible example so a late flash cannot masquerade as a later input.
    let latency;
    for (const pattern of [example[mode], ...checks[mode]]) {
      const v = probe(mode, board, pattern, latency);
      if (!v.passed) return { ...v, pattern };
      if (v.actual.length) latency ??= v.actual[0].time - v.expected[0].time;
    }
    return { passed: true };
  }
  function fresh(mode) {
    const nodes = [
      { id: 1, type: 'source', x: 1, y: 2 },
      { id: 2, type: 'lamp', x: 5, y: 2 },
    ];
    const wires = mode === 'free' ? [] : [{ from: 1, to: 2 }];
    if (mode === 'copy' || mode === 'window') {
      nodes.push({ id: 3, type: 'delay', x: 3, y: 4, n: 2 });
      if (mode === 'window') {
        nodes.push({ id: 4, type: 'memory', x: 3, y: 2 });
        wires.splice(0, 1, { from: 1, to: 4 }, { from: 4, to: 2 });
      }
    }
    return model.validate({ nodes, wires });
  }
  // Insert a new part on one branch without disturbing any sibling branches.
  function place(board, type, x, y, wireIndex = -1) {
    const b = structuredClone(board);
    const id = Array.from({ length: 35 }, (_, i) => i + 1).find((i) => !b.nodes.some((n) => n.id === i));
    b.nodes.push({ id, type, x, y });
    if (wireIndex >= 0) {
      const w = b.wires[wireIndex];
      if (!w || type === 'lamp') throw Error('WIRE');
      b.wires.splice(
        wireIndex,
        1,
        { from: w.from, to: id, out: w.out },
        { from: id, to: w.to, reset: w.reset }
      );
    }
    return { board: model.validate(b), id };
  }
  // A blueprint's source and lamps act as input and output ports. Only its
  // internal pieces take up space or acquire state on the destination board.
  function splice(board, wireIndex, template) {
    const host = model.validate(board);
    function reject(code, message) {
      throw Object.assign(new Error(message), { code });
    }
    if (!Number.isInteger(wireIndex) || wireIndex < 0 || wireIndex >= host.wires.length)
      reject('WIRE', 'Select an existing wire for the blueprint.');
    const wire = host.wires[wireIndex];
    const part = model.validate(template);
    const source = part.nodes.find((n) => n.type === 'source');
    const lamps = new Set(part.nodes.filter((n) => n.type === 'lamp').map((n) => n.id));
    const inner = part.nodes.filter((n) => n !== source && !lamps.has(n.id));

    // Either output of a switch can carry signals. Reset inputs consume them.
    const reachable = new Set([source.id]);
    for (const id of reachable)
      for (const w of part.wires) if (w.from === id && !w.reset) reachable.add(w.to);
    if (![...lamps].some((id) => reachable.has(id)))
      reject('PATH', 'Connect the blueprint source to at least one lamp.');
    if (host.nodes.length + inner.length > 35)
      reject('CELLS', 'Not enough empty cells for this blueprint.');
    if (host.wires.length - 1 + part.wires.length > 96)
      reject('WIRES', 'This blueprint would exceed the 96-wire limit.');

    const ids = new Map([[source.id, wire.from]]);
    for (const id of lamps) ids.set(id, wire.to);
    if (inner.length) {
      const from = host.nodes.find((n) => n.id === wire.from);
      const to = host.nodes.find((n) => n.id === wire.to);
      // Center the original layout on the chosen wire, then snap each piece
      // to its nearest empty cell. Row-major order breaks ties consistently.
      function offset(axis) {
        const coords = inner.map((n) => n[axis]);
        return (from[axis] + to[axis] - Math.min(...coords) - Math.max(...coords)) / 2;
      }
      const dx = offset('x'),
        dy = offset('y');
      const occupied = new Set(host.nodes.map((n) => n.y * 7 + n.x));
      const free = Array.from({ length: 35 }, (_, i) => i).filter((i) => !occupied.has(i));
      const used = new Set(host.nodes.map((n) => n.id));
      let id = 1;
      for (const n of inner) {
        while (used.has(id)) id++;
        const distance = (i) => ((i % 7) - n.x - dx) ** 2 + (Math.floor(i / 7) - n.y - dy) ** 2;
        const cell = free.reduce((a, b) => (distance(a) <= distance(b) ? a : b));
        free.splice(free.indexOf(cell), 1);
        ids.set(n.id, id);
        host.nodes.push({ ...n, id, x: cell % 7, y: Math.floor(cell / 7) });
        id++;
      }
    }
    // Inserting at the original wire's index preserves same-tick arrival order
    // among siblings. Multiple lamp wires may intentionally share a destination.
    const wires = part.wires.map((w) => ({
      from: ids.get(w.from),
      to: ids.get(w.to),
      out: w.from === source.id ? wire.out : w.out,
      reset: lamps.has(w.to) ? wire.reset : w.reset,
    }));
    host.wires.splice(wireIndex, 1, ...wires);
    return model.validate(host);
  }
  function read(value = {}) {
    const mode = names.includes(value?.mode) ? value.mode : 'once',
      boards = {},
      done = {};
    for (const name of names) {
      if (value?.boards?.[name]) boards[name] = model.validate(value.boards[name]);
      if (value?.done?.[name] === true) done[name] = true;
    }
    return { mode, boards, done };
  }
  return { names, example, input, expected, matches, verify, probe, fresh, place, splice, read };
})();
if (typeof module !== 'undefined') module.exports = circuitLab;
