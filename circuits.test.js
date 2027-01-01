'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validate } = require('./signals');
const { example, expected, fresh, matches, place, probe, splice, verify } = require('./circuits');

function solution(mode) {
  const board = fresh(mode);
  if (mode === 'once' || mode === 'pair')
    return place(board, mode === 'once' ? 'memory' : 'count', 3, 2, 0).board;
  if (mode === 'copy') board.wires.push({ from: 1, to: 3 }, { from: 3, to: 2 });
  if (mode === 'window') board.wires.push({ from: 4, to: 3 }, { from: 3, to: 4, reset: true });
  return validate(board);
}

const flashes = (list) => list.map(({ key, time }) => key + time);
const examples = {
  once: ['A3', 'B7'],
  pair: ['A5', 'A9'],
  copy: ['A2', 'A5'],
  window: ['A3', 'A8'],
};

for (const [mode, lamps] of Object.entries(examples)) {
  test(mode + ' starts unsolved and accepts a deterministic working design', () => {
    const start = fresh(mode);
    const first = verify(mode, start);
    assert.equal(first.passed, false);
    assert.equal(first.pattern, example[mode]);
    const board = solution(mode);
    const before = structuredClone(board);
    const trace = probe(mode, board);
    assert.deepEqual(flashes(trace.actual), lamps);
    assert.equal(verify(mode, board).passed, true);
    assert.deepEqual(probe(mode, board), trace);
    assert.deepEqual(board, before);
    assert.deepEqual(fresh(mode), start);
  });
}

test('free play has no predefined goal or wires', () => {
  const board = fresh('free');
  assert.deepEqual(board.wires, []);
  assert.equal(verify('free', board), null);
});

test('window suppresses three ticks per key and rejected arrivals never extend the interval', () => {
  const board = solution('window');
  assert.deepEqual(flashes(expected('window', 'A..A')), ['A1']);
  assert.deepEqual(flashes(expected('window', 'A...A')), ['A1', 'A5']);
  assert.deepEqual(flashes(expected('window', 'AAAAAAAAA')), ['A1', 'A5', 'A9']);
  assert.deepEqual(flashes(probe('window', board, 'ABBAABB.A').actual), ['A3', 'B4', 'A7', 'B8', 'A11']);
  for (const [n, pattern] of [
    [1, 'A..A'],
    [3, 'A...A'],
  ]) {
    board.nodes.find((p) => p.type === 'delay').n = n;
    assert.equal(probe('window', board).passed, true);
    assert.equal(verify('window', board).pattern, pattern);
  }
});

test('pair matches the second arrival of each key, even with irregular spacing', () => {
  const pattern = 'AA.A....AA.A';
  const trace = probe('pair', solution('pair'), pattern);
  assert.deepEqual(flashes(trace.actual), ['A4', 'A11', 'A14']);
  const odd = trace.input
    .filter((_, i) => i % 2 === 0)
    .map(({ key, time }) => ({ key, time: time + 2 }));
  assert.equal(matches('pair', odd, pattern), false);
  assert.equal(matches('pair', [{ key: 'A', time: 2 }], 'A...A'), false);
  assert.equal(matches('pair', [], 'ABC'), true);
  assert.equal(matches('pair', [{ key: 'A', time: 3 }], 'ABC'), false);
});

test('coincident copies are unordered but their key multiplicities and spacing matter', () => {
  const trace = probe('copy', solution('copy'), 'C..A');
  assert.equal(trace.passed, true);
  const [a, b, c, d] = trace.actual;
  assert.equal(b.time, c.time);
  assert.equal(matches('copy', [a, c, b, d], 'C..A'), true);
  assert.equal(matches('copy', [a, b, b, d], 'C..A'), false);
  assert.equal(matches('copy', [a, b, c, { ...d, time: d.time + 1 }], 'C..A'), false);
});

test('designs matching only the visible sequence fail a reproducible extra probe', () => {
  const once = solution('once');
  once.nodes.push({ id: 4, type: 'delay', n: 9, x: 3, y: 4 });
  once.wires.push({ from: 3, to: 4 }, { from: 4, to: 3, reset: true });
  const pair = solution('pair');
  pair.nodes.push({ id: 4, type: 'count', n: 5, x: 3, y: 4 });
  pair.wires.push({ from: 1, to: 4 }, { from: 4, to: 2 });
  const copy = place(solution('copy'), 'memory', 2, 2, 0).board;
  copy.wires.find((w) => w.to === 3).from = 4;
  for (const [mode, design] of Object.entries({ once, pair, copy })) {
    const board = validate(design);
    assert.equal(probe(mode, board).passed, true);
    const failure = verify(mode, board);
    assert.equal(failure.passed, false);
    assert.notEqual(failure.pattern, example[mode]);
    assert.equal(probe(mode, board, failure.pattern).passed, false);
  }
});

test('silent feedback fails even if the visible flashes are correct', () => {
  const board = solution('once');
  board.nodes.push({ id: 4, type: 'gate', x: 3, y: 4 });
  board.wires.push({ from: 1, to: 4 }, { from: 4, to: 4 });
  const failure = verify('once', validate(board));
  assert.deepEqual(flashes(failure.actual), examples.once);
  assert.equal(failure.limited, true);
  assert.equal(failure.passed, false);
});

test('long finite paths can add a constant latency beyond 96 ticks', () => {
  let board = solution('pair');
  for (let i = 0; i < 10; i++) {
    board = place(board, 'delay', i % 7, Math.floor(i / 7), 0).board;
    board.nodes.at(-1).n = 9;
  }
  assert.deepEqual(flashes(probe('pair', board).actual), ['A105', 'A109']);
  assert.equal(verify('pair', board).passed, true);
});

test('parallel instances have separate memory and stable placement, leaving both inputs untouched', () => {
  const host = fresh('once');
  host.wires.push({ from: 1, to: 2 });
  const template = solution('once');
  const original = structuredClone({ host, template });
  const first = splice(host, 0, template);
  assert.deepEqual(first.nodes.at(-1), { id: 3, type: 'memory', x: 3, y: 2 });
  const both = splice(first, 2, template);
  assert.deepEqual(both, splice(first, 2, template));
  assert.equal(both.nodes.length, 4);
  assert.notEqual(both.nodes[2].id, both.nodes[3].id);
  assert.deepEqual(flashes(probe('once', both, 'AABA').actual), ['A3', 'A3', 'B5', 'B5']);
  both.nodes[0].x = 0;
  both.wires[0].to = 2;
  assert.deepEqual({ host, template }, original);
  assert.deepEqual(first, splice(host, 0, template));
});

test('splice preserves outer and inner port choices, including a feedback reset', () => {
  const host = solution('once');
  host.nodes.push({ id: 4, type: 'gate', x: 2, y: 3, open: false });
  host.wires.push({ from: 1, to: 4 }, { from: 4, out: 1, to: 3, reset: true });
  const template = solution('window');
  template.wires.find((w) => w.to === 2).out = 1;
  const result = splice(host, 3, template);
  const [delay, mem] = result.nodes.slice(-2);
  assert.equal(delay.type, 'delay');
  assert.equal(delay.n, 2);
  assert.equal(mem.type, 'memory');
  assert.deepEqual(result.wires.slice(3), [
    { from: 4, out: 1, to: mem.id, reset: false },
    { from: mem.id, out: 1, to: 3, reset: true },
    { from: mem.id, out: 0, to: delay.id, reset: false },
    { from: delay.id, out: 0, to: mem.id, reset: true },
  ]);
  assert.deepEqual(splice(host, 3, fresh('once')), validate(host));
  assert.equal(verify('window', splice(fresh('once'), 0, solution('window'))).passed, true);
});

test('each template lamp maps to the original destination without collapsing parallel pulses', () => {
  const host = fresh('once');
  host.nodes.push({ id: 7, type: 'lamp', x: 6, y: 1 }, { id: 8, type: 'lamp', x: 6, y: 3 });
  host.wires.unshift({ from: 1, to: 7 });
  host.wires.push({ from: 1, to: 8 });
  const fanout = fresh('once');
  fanout.nodes.push({ id: 8, type: 'lamp', x: 4, y: 2 });
  fanout.wires.push({ from: 1, to: 8 });
  const result = splice(host, 1, fanout);
  assert.deepEqual(result.nodes, host.nodes);
  assert.deepEqual(
    probe('once', result, 'A').actual.map((o) => o.id),
    [7, 2, 2, 8]
  );
  assert.equal(verify('copy', splice(fresh('once'), 0, solution('copy'))).passed, true);
});

test('splice rejects missing wires, malformed templates and paths ending at reset ports', () => {
  const board = fresh('once');
  for (const i of [-1, 1, 0.5, '0', undefined])
    assert.throws(() => splice(board, i, board), { code: 'WIRE' });
  assert.throws(() => splice(null, 0, board), /board/i);
  assert.throws(() => splice(board, 0, null), /board/i);
  const noPath = solution('once');
  noPath.wires[0].reset = true;
  assert.throws(() => splice(board, 0, noPath), { code: 'PATH' });
  noPath.wires = [
    { from: 1, to: 3 },
    { from: 3, to: 3 },
  ];
  assert.throws(() => splice(board, 0, noPath), { code: 'PATH' });
  assert.throws(() => splice(board, 0, fresh('free')), { code: 'PATH' });
  assert.deepEqual(board, fresh('once'));
});

test('splice accounts for replaced wires and shared boundary pieces at board limits', () => {
  const full = fresh('once');
  for (let i = 0; i < 35; i++) {
    const x = i % 7,
      y = Math.floor(i / 7);
    if (!full.nodes.some((n) => n.x === x && n.y === y))
      full.nodes.push({ id: full.nodes.length + 1, type: 'gate', x, y });
  }
  assert.throws(() => splice(full, 0, solution('once')), { code: 'CELLS' });
  full.nodes.pop();
  assert.equal(splice(full, 0, solution('pair')).nodes.length, 35);
  const many = fresh('once');
  many.wires = Array.from({ length: 96 }, () => ({ from: 1, to: 2 }));
  assert.throws(() => splice(many, 0, solution('once')), { code: 'WIRES' });
  assert.deepEqual(splice(many, 0, fresh('once')), validate(many));
  many.wires.pop();
  assert.equal(splice(many, 0, solution('once')).wires.length, 96);
});
