'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const custom = require('./custom');

global.self = global;
Function('require', require('./runtime'))(require);
require('./sandbox')();

// Run the generated program through the same isolated QuickJS worker as the editor.
async function execute(config, mode = 'test', count = 1) {
  const source = custom.program(config, mode);
  let result;
  global.postMessage = (msg) => (result = msg);
  await global.onmessage({ data: { cmd: 'experiment', source, count, input: { config } } });
  assert.ok(result && !result.error, result?.error);
  return result.value;
}

test('All sample programs validate. Echo returns the input and Counter recovers its disk on restart', async () => {
  for (const preset of ['empty', 'counter', 'async', 'all']) {
    const config = custom.defaults(preset);
    assert.deepEqual(custom.validate(config), config);
  }
  const echo = custom.defaults('empty');
  const echoed = await execute(echo);
  assert.deepEqual(echoed.world.history[0].value, echo.actions[0].data);
  assert.equal(echoed.failure, null);
  assert.deepEqual(custom.registers(echoed), []);
  const counter = await execute(custom.defaults('counter'));
  assert.equal(counter.failure, null);
  assert.deepEqual(
    counter.world.history.map((r) => r.value),
    [1, 3]
  );
  assert.equal(counter.world.nodes.A.disk.count, 3);
  assert.equal(counter.world.nodes.A.state.calls, 1);
  assert.deepEqual(custom.registers(counter), []);
});

test('A seed sweep reports the first failing execution and replay reproduces its counterexample', async () => {
  const config = { ...custom.defaults(), seed: 30, latency: 1, jitter: 10 };
  const summary = await execute(config, 'search', 8);
  assert.ok(summary.failed > 0 && summary.failed < 8);
  assert.ok(summary.first > config.seed && summary.first < config.seed + 8);
  assert.equal(summary.incomplete, 0);
  assert.equal(summary.timeouts, 0);
  const failed = [];
  for (let seed = config.seed; seed < config.seed + 8; seed++) {
    const result = await execute({ ...config, seed });
    if (result.failure !== null) failed.push(seed);
  }
  assert.equal(summary.failed, failed.length);
  assert.equal(summary.first, failed[0]);
  const replay = await execute({ ...config, seed: summary.first });
  assert.match(replay.frames[replay.failure].violation, /r1/);
  assert.deepEqual(await execute({ ...config, seed: summary.first }), replay);
});

test('Sweeps distinguish timeouts and unfinished work from invariant failures and preserve seed zero', async () => {
  const wait = custom.defaults('all');
  assert.deepEqual(await execute({ ...wait, loss: 100 }, 'search', 3), {
    failed: 0,
    incomplete: 0,
    timeouts: 3,
    first: null,
  });
  assert.deepEqual(await execute({ ...wait, horizon: 1 }, 'search', 3), {
    failed: 0,
    incomplete: 3,
    timeouts: 0,
    first: null,
  });
  assert.deepEqual(await execute({ ...custom.defaults(), seed: 0 }, 'search', 3), {
    failed: 3,
    incomplete: 0,
    timeouts: 0,
    first: 0,
  });
});

test('Validation strips unrelated project fields and rejects unsafe settings before simulation', () => {
  const config = custom.defaults();
  assert.deepEqual(custom.validate({ ...config, world: {}, program: 'untrusted' }), config);
  for (const fields of [
    { name: '  ' },
    { name: 'a'.repeat(33) },
    { source: '' },
    { invariant: '  ' },
    { source: 'x'.repeat(16001) },
    { nodes: 0 },
    { loss: -1 },
    { links: [{ from: 'A', to: 'X' }] },
    { actions: [config.actions[0], config.actions[0]] },
    { edits: [{ serial: 3, delay: -10 }] },
    { actions: [{ ...config.actions[0], data: 'x'.repeat(128001) }] },
  ])
    assert.throws(() => custom.validate({ ...config, ...fields }));
});

test('Test-only edits keep live service identity while behavior or topology changes replace it', () => {
  const config = custom.defaults();
  const original = custom.service(config);
  const alternate = custom.service({
    ...config,
    name: 'Renamed',
    invariant: 'return false;',
    actions: [],
    horizon: 10,
    edits: [{ serial: 3, drop: true }],
  });
  assert.equal(original.version, alternate.version);
  assert.equal(original.program, alternate.program);
  for (const fields of [
    { nodes: 4 },
    { seed: 1 },
    { latency: 3 },
    { jitter: 1 },
    { loss: 5 },
    { duplicate: 5 },
    { timeout: 25 },
    { limit: 100 },
    { links: [{ from: 'A', to: 'B', latency: 70 }] },
    { source: 'reply(event.id, null);' },
  ])
    assert.notEqual(custom.service({ ...config, ...fields }).version, original.version);
});

test('Async replication fails the register check. Waiting for all replicas allows the early read before the write', async () => {
  const asyncResult = await execute(custom.defaults());
  assert.notEqual(asyncResult.failure, null);
  const [stale] = custom.registers(asyncResult);
  assert.equal(stale.key, 'k');
  assert.equal(stale.ok, false);
  const waitResult = await execute(custom.defaults('all'));
  assert.equal(waitResult.failure, null);
  const [wait] = custom.registers(waitResult);
  assert.equal(wait.ok, true);
  assert.deepEqual(wait.order, ['r1', 'w1', 'r2']);
});

test('A read delivered after an acknowledged write in the same millisecond cannot return a stale value', async () => {
  const config = custom.defaults();
  const [write, read] = config.actions;
  const result = await execute({ ...config, actions: [write, { ...read, at: write.at }] });
  const [w, r] = result.world.history;
  assert.equal(result.failure, 1);
  assert.equal(w.end, r.start);
  assert.equal(r.value, null);
  assert.equal(custom.registers(result)[0].ok, false);
  // A trace missing an invocation cannot establish real-time precedence.
  assert.deepEqual(custom.registers({ ...result, frames: result.frames.slice(1) }), []);
});

test('A timed-out write can explain a later successful read from a replica that received the write', async () => {
  const config = custom.defaults('all');
  const [write, read] = config.actions;
  const result = await execute({
    ...config,
    links: [{ from: 'A', to: 'C', loss: 100 }],
    actions: [write, { ...read, at: config.timeout + 1 }],
  });
  const [w, r] = result.world.history;
  assert.equal(w.status, 'timeout');
  assert.equal(r.value, write.data.value);
  const [register] = custom.registers(result);
  assert.equal(register.ok, true);
  assert.deepEqual(register.order, [write.id, read.id]);
});

test('The 12-operation exact search limit is per key. Larger histories remain unknown', async () => {
  const config = custom.defaults();
  const read = config.actions[1];
  const actions = Array.from({ length: 13 }, (_, at) => ({ ...read, id: 'get' + at, at }));
  const [unknown] = custom.registers(await execute({ ...config, actions }));
  assert.equal(unknown.unknown, true);
  assert.equal(unknown.ok, undefined);
  actions[12].data = { op: 'get', key: 'second' };
  const groups = custom.registers(await execute({ ...config, actions }));
  assert.deepEqual(
    groups.map((g) => [g.key, g.ok, g.order.length]),
    [
      ['k', true, 12],
      ['second', true, 1],
    ]
  );
});

test('A read can precede a pending write when the read handler completes both calls', async () => {
  const config = custom.defaults();
  config.actions.pop();
  config.source = "if(event.id==='r1'){reply('r1',null);reply('w1',true);}";
  const [verdict] = custom.registers(await execute(config));
  assert.deepEqual(verdict.order, ['r1', 'w1']);
});

test('The bundled invariant and seed scan verify subsequent writes instead of freezing the first value', async () => {
  const config = custom.defaults();
  const [w, r] = config.actions;
  config.actions = [
    w,
    { ...w, at: 30, id: 'w2', data: { ...w.data, value: 'v2' } },
    { ...r, at: 31, to: 'A' },
  ];
  const trial = await execute(config);
  assert.equal(trial.failure, null);
  assert.equal(custom.registers(trial)[0].ok, true);
  config.actions[2].to = 'B';
  const stale = await execute(config);
  assert.equal(stale.failure, 4);
  assert.equal(custom.registers(stale)[0].ok, false);
  assert.equal((await execute(config, 'search', 4)).failed, 4);
});

test('The built-in KV invariant marks unverified histories incomplete, including seed sweeps', async () => {
  const config = custom.defaults();
  config.actions = [{ ...config.actions[0], data: { op: 'put', key: 'k', value: { nested: true } } }];
  assert.equal((await execute(config)).unchecked, true);
  assert.equal((await execute(config, 'search', 2)).incomplete, 2);
  config.invariant = 'return true;';
  assert.equal((await execute(config)).unchecked, false);
});
