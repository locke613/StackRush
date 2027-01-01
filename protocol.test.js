'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const run = require('./protocol');
const request = (id = 'r', at = 0, to = 'A', data = null) => ({ type: 'request', id, at, to, data });
const idle = () => {};

test('Equal timestamps preserve insertion order, including sends and timers with zero delay', () => {
  const config = { actions: [request('a'), request('b')], latency: 0, jitter: 0 };
  const ready = run(config, null, null);
  assert.equal(ready.processed, 0);
  assert.deepEqual(
    ready.world.queue.map((e) => e.id),
    ['a', 'b']
  );
  const result = run(config, null, ({ event, send, timer, reply, state }) => {
    if (event.type === 'request') {
      send('B', event.id);
      timer(0, event.id);
    } else {
      state[event.data] = reply(event.data, event.type);
    }
  });
  assert.deepEqual(
    result.frames.map((f) => f.event.type),
    ['request', 'request', 'message', 'timer', 'message', 'timer']
  );
  assert.deepEqual(result.world.nodes.A.state, { a: false, b: false });
  assert.deepEqual(result.world.nodes.B.state, { a: true, b: true });
  assert.deepEqual(
    result.world.history.map((r) => [r.value, r.end]),
    [
      ['message', 0],
      ['message', 0],
    ]
  );
  assert.equal(result.world.time, 0);
  assert.deepEqual(result.world.queue, []);
  assert.equal(result.processed, 6);
});

test('Seeded link jitter and protocol randomness survive checkpoint, edits and early client return', () => {
  const config = {
    actions: [request()],
    seed: 31,
    latency: 3,
    jitter: 20,
    links: [{ from: 'A', to: 'B', duplicate: 100 }],
  };
  function protocol({ event, send, reply, disk, random }) {
    if (event.type === 'request') send('B', event.id);
    else if (event.to === 'B') send('A', { id: event.data, draw: random() });
    else {
      (disk.draws ??= []).push(event.data.draw);
      reply(event.data.id, event.data.draw);
    }
  }
  const full = run(config, null, protocol);
  assert.deepEqual(full, run(config, null, protocol));
  assert.notEqual(full.world.rng, run({ ...config, seed: 32 }, null, protocol).world.rng);
  assert.equal(full.world.nodes.A.disk.draws.length, 2);
  const partial = run({ ...config, horizon: 1 }, null, protocol);
  assert.equal(partial.world.time, 0);
  assert.equal(partial.world.history[0].status, 'pending');
  const saved = structuredClone(partial.world);
  const continuation = { ...config, actions: [], trace: false };
  const replied = run({ ...continuation, untilReply: 'r' }, partial.world, protocol);
  assert.equal(replied.world.history[0].status, 'ok');
  assert.ok(replied.world.queue.length);
  assert.ok(!replied.world.queue.some((e) => e.type === 'timeout'));
  assert.deepEqual(replied.frames, []);
  assert.deepEqual(partial.world, saved);
  const final = run(continuation, replied.world, protocol);
  assert.deepEqual(final.world, full.world);
  assert.equal(final.processed + replied.processed + partial.processed, full.processed);
});

test('Directed cuts sever traffic already in flight, healing restores future sends, and loss is per link', () => {
  const actions = [
    request('in-flight'),
    { at: 1, type: 'cut', from: 'A', to: 'B' },
    request('during', 2),
    request('reverse', 2, 'B'),
    { at: 3, type: 'heal', from: 'A', to: 'B' },
    request('after', 4),
  ];
  const config = {
    actions,
    jitter: 0,
    links: [
      { from: 'B', to: 'A', latency: 3 },
      { from: 'A', to: 'C', loss: 100 },
    ],
  };
  const { frames, world } = run(config, null, ({ event, id, send, reply }) => {
    if (event.type === 'request') {
      send(id === 'A' ? 'B' : 'A', event.id);
      if (id === 'A') send('C', event.id);
    } else reply(event.data, id);
  });
  assert.deepEqual(frames[1].world.cuts, ['A>B']);
  assert.deepEqual(world.cuts, []);
  assert.equal(frames.filter((f) => f.outcome === 'blocked').length, 2);
  assert.equal(frames.filter((f) => f.outcome === 'lost').length, 3);
  assert.deepEqual(
    world.history.map((r) => [r.status, r.end, r.value]),
    [
      ['timeout', 100, null],
      ['timeout', 102, null],
      ['ok', 5, 'A'],
      ['ok', 14, 'B'],
    ]
  );
});

test('A crash cancels volatile timers, leaves client deadlines and packets intact, and preserves disk on restart', () => {
  const config = {
    jitter: 0,
    timeout: 20,
    actions: [
      request('old'),
      { at: 1, type: 'crash', to: 'A' },
      request('down', 2),
      { at: 3, type: 'skew', to: 'A', ms: -10 },
      { at: 4, type: 'restart', to: 'A' },
      { at: 5, type: 'skew', to: 'A', ms: 7 },
    ],
  };
  const { world, frames } = run(config, null, ({ event, now, state, disk, timer, send }) => {
    if (event.type === 'request') {
      state.old = true;
      disk.committed = 1;
      send('B', 'sent before outage');
      timer(12, 'stale');
    } else if (event.type === 'restart') {
      state.reboot = now;
      timer(5, 'new');
    } else if (event.type === 'timer') state[event.data] = now;
    else state.message = event.data;
  });
  assert.equal(frames[1].world.nodes.A.up, false);
  assert.equal(frames[2].outcome, 'down');
  assert.deepEqual(world.nodes.A, {
    up: true,
    state: { reboot: -6, new: 16 },
    disk: { committed: 1 },
    skew: 7,
  });
  assert.equal(world.nodes.B.state.message, 'sent before outage');
  assert.deepEqual(
    world.history.map((r) => r.end),
    [20, 22]
  );
  assert.ok(world.history.every((r) => r.status === 'timeout'));
});

test('Serial edits delay or drop exactly the selected copy. A timeout never rolls back later writes', () => {
  const config = { actions: [request()], jitter: 0, timeout: 15, duplicate: 100 };
  function handle({ event, send, reply, disk }) {
    if (event.type === 'request') send('B', event.id);
    else {
      disk.writes = (disk.writes || 0) + 1;
      disk.replied = reply(event.data, disk.writes);
    }
  }
  const normal = run(config, null, handle);
  const [a, b] = normal.frames.filter((f) => f.event.type === 'message').map((f) => f.event.serial);
  const edits = [
    { serial: a, delay: 10 },
    { serial: b, drop: true },
  ];
  const changed = run({ ...config, edits }, null, handle);
  assert.equal(normal.world.history[0].status, 'ok');
  assert.equal(changed.world.history[0].status, 'timeout');
  assert.equal(changed.world.time, 20);
  assert.deepEqual(changed.world.nodes.B.disk, { writes: 1, replied: false });
  assert.deepEqual(
    changed.frames.map((f) => f.outcome),
    ['delivered', 'dropped', 'timeout', 'delivered']
  );
  const checkpoint = run({ ...config, edits, horizon: 5 }, null, handle);
  const resumed = run({ edits }, checkpoint.world, handle);
  assert.deepEqual(resumed.world, changed.world);
});

test('Payloads, machine storage, invariant inputs, logs and saved frames are independent snapshots', () => {
  const input = { n: 1 };
  let stale;
  const config = { actions: [request('x', 0, 'A', input)], jitter: 0 };
  const { frames, failure, world } = run(
    config,
    null,
    (ctx) => {
      const { event, state, send, reply, log } = ctx;
      if (event.type === 'request') {
        stale = ctx;
        state.n = 1;
        send('B', event.data);
        event.data.n = 2;
        send('C', event.data);
        event.data.n = 3;
        log('sent');
      } else {
        stale.state.n = 100;
        assert.throws(() => stale.timer(10), /Expired/);
        state.n = event.data.n;
        reply('x', event.data);
        event.data.n = 9;
      }
    },
    (w) => {
      w.nodes.A.state.n = 99;
      w.queue.length = 0;
      if (w.nodes.C.state.n) return false;
      return w.nodes.B.state.n ? 'unexpected write' : true;
    }
  );
  assert.equal(failure, 1);
  assert.deepEqual(
    frames.map((f) => f.violation),
    ['', 'unexpected write', 'Invariant failed']
  );
  assert.deepEqual(frames[0].logs, ['sent']);
  assert.equal(frames[0].world.nodes.B.state.n, undefined);
  assert.equal(frames[0].world.history[0].status, 'pending');
  assert.equal(world.history[0].value.n, 1);
  assert.equal(world.nodes.A.state.n, 1);
  assert.equal(world.nodes.C.state.n, 2);
  world.nodes.B.state.n = 70;
  assert.equal(frames.at(-1).world.nodes.B.state.n, 1);
  assert.equal(input.n, 1);
});

test('Bounded loops, UTF-8 traces and histories stop at resumable checkpoints', () => {
  const cycle = ({ timer, state }) => {
    state.n = (state.n || 0) + 1;
    timer(0);
  };
  const short = run(
    { limit: 3, actions: [request()], trace: false },
    null,
    cycle,
    (w) => w.nodes.A.state.n < 2
  );
  assert.equal(short.limited, true);
  assert.equal(short.failure, 1);
  assert.equal(short.processed, 3);
  const trace = run({ limit: 300 }, short.world, (ctx) => {
    ctx.state.large = '漢😀'.repeat(2000);
    cycle(ctx);
  });
  assert.ok(trace.limited && trace.processed < 300);
  assert.ok(Buffer.byteLength(JSON.stringify(trace)) <= 1600000);
  assert.deepEqual(trace.world, trace.frames.at(-1).world);
  assert.equal(trace.world.nodes.A.state.n, trace.processed + 3);
  const actions = Array.from({ length: 140 }, (_, i) => request('id' + i, i));
  const result = run({ actions, trace: false }, null, ({ event, reply }) => reply(event.id, true));
  assert.equal(result.world.history.length, 128);
  assert.equal(result.world.history[0].id, 'id12');
  assert.equal(result.world.history.at(-1).id, 'id139');
});

test('Validation runs before execution and rejects unsafe budgets, duplicate ids, bad clocks and non-JSON state', () => {
  for (const config of [
    { nodes: 9 },
    { loss: 101 },
    { jitter: -1 },
    { latency: 0.5 },
    { seed: Infinity },
    { limit: 0 },
    { timeout: 0 },
    { links: [{ from: 'A', to: 'Z' }] },
    { edits: [{ serial: 0, drop: true }] },
    { edits: [{ serial: 1, drop: true, delay: 1 }] },
    { actions: [request(), request()] },
    { actions: [{ type: 'restart', to: 'A', at: -1 }] },
    { actions: [request('a', 0, 'D')] },
  ])
    assert.throws(() => run(config, null, null));
  const cfg = { actions: [request()] };
  assert.throws(() => run(cfg, null, ({ state }) => (state.bad = 1n)), /JSON/);
  assert.throws(() => run(cfg, null, ({ timer }) => timer(-1)), /timer delay/);
  assert.throws(() => run(cfg, null, ({ send }) => send('B', 'x'.repeat(8192))), /Payload/);
  assert.throws(
    () =>
      run(cfg, null, ({ send }) => {
        for (let i = 0; i < 512; i++) send('B');
      }),
    /Queue/
  );
  assert.throws(() => run(cfg, null, idle, () => null), /Invariant/);
});

test('Serialized simulator gives the same strict JSON result in QuickJS and Node', async () => {
  global.self = global;
  Function('require', require('./runtime'))(require);
  require('./sandbox')();
  const config = {
    seed: 140,
    actions: [request('a', 0, 'B', { value: '漢😀' })],
    duplicate: 50,
    jitter: 9,
  };
  function handle(ctx) {
    if (ctx.event.type === 'request') ctx.send('A', ctx.event);
    else ctx.reply(ctx.event.data.id, [ctx.random(), ctx.event.data.data.value]);
  }
  const source = 'return (' + run.toString() + ')(input,null,' + handle.toString() + ',w=>true);';
  let result;
  global.postMessage = (data) => (result = data);
  await global.onmessage({ data: { cmd: 'experiment', count: 1, source, input: config } });
  assert.ok(!result.error, result.error);
  assert.deepEqual(result.value, run(config, null, handle));
});

test('Live protocol logs and benchmark replay attribute zero-latency calls to the addressed machine', () => {
  const billing = require('./billing');
  const traffic = require('./traffic');
  const { simulatePaths } = require('./workload');
  const node = { id: 2, type: 'custom', kind: 'custom', alias: 'custom', servers: 3 };
  const steps = Array.from({ length: 6 }, (_, phase) => ({
    api: 1,
    phase,
    input: {},
    path: 'GET /echo',
  }));
  const data = {
    responses: steps.map(() => ({ status: 200, body: 'ok', ms: 0, time: 0 })),
    traces: steps.map((_, idx) => ({
      idx,
      id: 2,
      name: 'custom',
      customNode: 'C',
      from: 1,
      ms: 0,
      time: 0,
      op: 'request',
    })),
  };
  const result = simulatePaths(steps, data, [node], { cpu: 8, rps: 60, bandwidth: 1000, timeout: 500 });
  const custom = result.pools.find((p) => p.id === 2);
  assert.deepEqual(
    custom.machines.map((m) => m.phases[0].work),
    [0, 0, 15]
  );
  assert.equal(result.samples[0].path.find((p) => p.id === 2).ms, 0.25);
  const bill = billing.estimate({ nodes: [node] }, billing.benchmark(result)).rows[0];
  assert.equal(bill.rate, 60);
  assert.equal(bill.count, 3);
  assert.equal(bill.machine, 36);
  assert.equal(bill.unit, 0.025);

  // Load the two browser scripts together as on the project page.
  const script = (name) => require('node:fs').readFileSync(require.resolve(name), 'utf8');
  const env = {
    activeProject: { id: 1 },
    storeState: { time: 0 },
    ui: {},
    langNames: { js: 'JS' },
    adapters: { custom: 'custom' },
    trafficModel: traffic,
    stableHash: () => 0,
    redisRouting: {},
    datasets: [{ key: 'key' }],
    levelId: 0,
    pad: String,
    findNode: (id) => (id === 2 ? node : { id: 1, type: 'api' }),
    batch: [{ ...steps[0], language: 'js', out: data.responses[0], traces: [data.traces[0]] }],
  };
  const rows = require('node:vm').runInNewContext(
    script('./workload') +
      '\n' +
      script('./journal') +
      '\nrecordRequests(batch, []); projectJournal().get(2);',
    env
  );
  assert.equal(rows[0].machine, 2);
  assert.match(rows[0].detail, /^C · /);
});

test('A trial invariant inspects the deployed component world after live handler calls', async () => {
  const trials = require('./trials');
  const billing = require('./billing');
  const custom = require('./custom');
  const service = {
    id: 2,
    alias: 'custom',
    type: 'custom',
    kind: 'custom',
    servers: 3,
    connected: true,
    ...custom.service({
      ...custom.defaults('empty'),
      nodes: 3,
      source: `
      disk.count=(disk.count||0)+1;
      reply(event.id,disk.count);
    `,
    }),
  };
  const graph = {
    nodes: [{ id: 1, type: 'api' }, service],
    edges: [
      [0, 1],
      [1, 2],
    ],
    routes: [{ api: 1, method: 'POST', path: '/count', source: 'return custom.request("C", req);' }],
  };
  const plan = {
    ...trials.defaults([{ route: 'POST /count', input: {} }]),
    samples: 6,
    rates: '60',
    rule: 'custom',
    oracle: `const w=input.stores.custom;
    return input.history.map((row,i)=>w.history.length===count &&
      w.nodes.C.disk.count===count && row.body===i+1);`,
  };
  global.self = global;
  Function('require', require('./runtime'))(require);
  require('./sandbox')();
  const { runs } = await trials.run([{ name: 'counter', graph }], plan, {
    servicesFor: () => [service],
    estimate: (g, t, cfg) => billing.estimate(g, t, billing.defaults, cfg),
    async worker(job) {
      let result;
      global.postMessage = (msg) => (result = msg);
      await global.onmessage({ data: structuredClone({ api: 1, blank: true, ...job }) });
      if (result.error) throw Error(result.error);
      return result;
    },
  });
  assert.ok(!runs[0].error, runs[0].error);
  assert.equal(runs[0].report.checks, 6);
  assert.equal(runs[0].report.maxPassingRps, 60);
});
