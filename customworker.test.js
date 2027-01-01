'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const protocolRun = require('./protocol');
const customModel = require('./custom');

global.self = global;
Function('require', require('./runtime'))(require);
require('./sandbox')();

// A deterministic component lets us exercise the nested QuickJS boundary, including
// histories with missing replies and old replies that must never be reused.
const program = `
const { initial, at, to, data, timeout, requestId: id } = input;
const world = initial ?? {
  time: 0, nodes: { A: { up: true, state: {}, disk: {}, skew: 0 } }, queue: [], history: []
};
const node = world.nodes[to];
if (!node) throw Error("UNKNOWN_NODE");
if (data.op === "put") node.disk.key = data.value;
const ok = !data.drop;
world.time = at + (ok ? 3 : timeout);
const value = data.op === "inspect"
  ? [typeof __io, typeof fetch, typeof custom, typeof globalThis.marker, count]
  : node.disk.key ?? null;
globalThis.marker = 1;
if (!data.missing)
  world.history.push({ id, to, data, start: at, end: world.time,
    status: ok ? "ok" : "timeout", value: ok ? value : null });
return { world, frames: [], failure: data.violation ? 0 : null, limited: !!data.limit };
`;
const service = {
  id: 3,
  type: 'custom',
  kind: 'custom',
  alias: 'custom',
  connected: true,
  version: 'v1',
  custom: { timeout: 17 },
  program,
};
const source = 'return custom.request("A", req);';
async function batch(requests, options = {}) {
  let result;
  global.postMessage = (message) => {
    result = message;
  };
  const data = structuredClone({
    cmd: 'run',
    api: 1,
    services: [service],
    source,
    requests,
    ...options,
  });
  await global.onmessage({ data });
  assert.ok(result && !result.error, result?.error);
  return result;
}

test('Live async and wait-for-all KV components expose different read-after-write behavior', async () => {
  for (const [config, waits] of [
    [customModel.defaults(), false],
    [customModel.defaults('all'), true],
  ]) {
    const out = await batch([{}], {
      services: [{ ...service, ...customModel.service(config) }],
      source: `const wrote = custom.request('A', { op: 'put', key: 'k', value: 42 });
        const read = { op: 'get', key: 'k' };
        const immediate = custom.request('B', read);
        sleep(50);
        return [wrote, immediate, custom.request('B', read)];`,
    });
    assert.deepEqual(out.responses[0].body, [true, waits ? 42 : null, 42]);
    assert.equal(out.traces[0].ms > 0, waits);
    assert.deepEqual(
      out.traces.map((t) => t.write),
      [true, false, false]
    );
    assert.ok(out.traces.every((t) => t.routeKey === 'k'));
    assert.equal(out.state.stores[3].world.queue.length, 0);
  }
});

test('A dropped replica message times out a live write but cannot undo the primary update', async () => {
  const config = { ...customModel.defaults('all'), timeout: 37, loss: 100 };
  const services = [{ ...service, ...customModel.service(config) }];
  const write = await batch([{ op: 'put', key: 'k', value: 42 }], { services });
  assert.equal(write.responses[0].error, 'CUSTOM_TIMEOUT');
  assert.equal(write.traces[0].ms, 37);
  const read = await batch([{ op: 'get', key: 'k' }], {
    services,
    state: write.state,
    source: 'return [custom.request("A", req), custom.request("B", req)];',
  });
  assert.deepEqual(read.responses[0].body, [42, null]);
});

test('Deferred message logs retain their machine and event clock without adding workload calls', async () => {
  const config = {
    ...customModel.defaults(),
    latency: 4,
    jitter: 0,
    source: `if (event.type === 'request') {
      log(event.data.op);
      if (event.data.op === 'send') send('B');
      reply(event.id, true);
    } else if (event.type === 'message') {
      log('<i>late message</i>');
      timer(2);
    } else log(event.type);`,
  };
  const node = { ...service, servers: 3, ...customModel.service(config) };
  const first = await batch([{ op: 'send' }], { services: [node] });
  assert.equal(first.audit.length, 1);
  assert.equal(first.audit[0].detail, 'send');
  const delayed = await batch([{ op: 'read' }], {
    services: [node],
    state: first.state,
    source: 'sleep(20); return custom.request("C", req);',
  });
  assert.deepEqual(
    delayed.audit.map((r) => [r.customNode, r.time, r.detail]),
    [
      ['B', 5, '<i>late message</i>'],
      ['B', 7, 'timer'],
      ['C', 22, 'read'],
    ]
  );
  assert.equal(delayed.traces.length, 1);
  assert.ok(!('logs' in delayed.traces[0]));
  assert.ok(!('logs' in delayed.state.stores[3].world));
  const later = await batch([{ op: 'read' }], { services: [node], state: delayed.state });
  assert.deepEqual(
    later.audit.map((r) => r.detail),
    ['read']
  );

  // Exercise the actual journal, fleet filter and HTML renderer with a minimal DOM.
  const elements = {};
  const env = {
    activeProject: { id: 1 },
    storeState: delayed.state,
    ui: {},
    langNames: { js: 'JS' },
    trafficModel: require('./traffic'),
    stableHash: () => 0,
    redisRouting: {},
    datasets: [{ key: 'key' }],
    levelId: 0,
    adapters: { custom: 'custom' },
    pad: String,
    metric: String,
    findNode: (id) => (id === 3 ? node : { id: 1, type: 'api' }),
    $: (id) => (elements[id] ??= { value: '' }),
    esc: (s) => String(s).replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
    container: { querySelectorAll: () => [] },
    batch: [
      {
        api: 1,
        language: 'js',
        input: {},
        path: 'GET /read',
        out: delayed.responses[0],
        traces: delayed.traces,
      },
    ],
    audit: delayed.audit,
  };
  const scripts = ['./workload', './journal', './fleet']
    .map((path) => require('node:fs').readFileSync(require.resolve(path), 'utf8'))
    .join('\n');
  const machines = require('node:vm').runInNewContext(
    scripts +
      `
    recordRequests(batch, audit);
    const machines = manualFleet(findNode(3)).machines;
    logPanel(container, machines[1].logs, projectJournal());
    machines;`,
    env
  );
  assert.equal(machines[1].logs.length, 2);
  assert.equal(machines[1].reads + machines[1].writes, 0);
  assert.equal(machines[2].reads + machines[2].writes, 1);
  const html = elements.logLines.innerHTML;
  assert.match(html, /B · &lt;i&gt;late message&lt;\/i&gt;/);
  assert.ok(!html.includes('<i>late message</i>'));
  assert.ok(html.includes('.005') && html.includes('.007'));
});

test('Live log collection is bounded per call, including calls with no reply', async () => {
  const config = {
    ...customModel.defaults('empty'),
    source: `for (let i = 0; i < 50; i++) log('x'.repeat(700));
    if (event.data.ok) reply(event.id, true);`,
  };
  const out = await batch([{ ok: true }, {}], {
    services: [{ ...service, ...customModel.service(config) }],
  });
  assert.deepEqual(
    out.responses.map((r) => r.status),
    [200, 500]
  );
  assert.equal(out.responses[1].error, 'CUSTOM_TIMEOUT');
  for (const idx of [0, 1]) {
    const lines = out.audit.filter((r) => r.idx === idx);
    assert.equal(lines.length, 32);
    assert.ok(lines.every((line) => line.op === 'LOG' && line.detail.length === 500));
  }
  const studio = protocolRun({ trace: false }, null, () => {});
  assert.ok(!('logs' in studio));
});

test('A component resumes its world across batches with distinct request IDs and measured latency', async () => {
  const payload = { nested: ['雪', 0, false] };
  const first = await batch([{ op: 'put', value: payload }, { op: 'get' }]);
  assert.deepEqual(
    first.responses.map((r) => r.body),
    [payload, payload]
  );
  const later = await batch([], { cmd: 'step', seconds: 2, state: first.state });
  const next = await batch([{ op: 'get' }], { state: later.state });
  assert.deepEqual(next.responses[0].body, payload);
  const world = next.state.stores[3].world;
  assert.equal(next.state.time, world.time);
  assert.deepEqual(
    world.history.map((r) => [r.start, r.end]),
    [
      [1, 4],
      [5, 8],
      [2009, 2012],
    ]
  );
  const traces = [...first.traces, ...next.traces];
  assert.deepEqual(
    traces.map((t) => t.requestId),
    world.history.map((r) => r.id)
  );
  assert.equal(new Set(traces.map((t) => t.requestId)).size, 3);
  assert.ok(traces.every((t) => t.ms === 3 && t.op === 'request' && t.routeKey === 'A'));
});

test('A missing or timed-out reply cannot reuse another response or undo a durable write', async () => {
  const out = await batch([
    { op: 'put', value: 'old' },
    { op: 'put', value: 'new', drop: true },
    { op: 'get', drop: true, missing: true },
    { op: 'get' },
  ]);
  assert.deepEqual(
    out.responses.map((r) => r.status),
    [200, 500, 500, 200]
  );
  assert.deepEqual(
    out.responses.map((r) => r.ms),
    [3, 17, 17, 3]
  );
  assert.ok(out.traces.slice(1, 3).every((t) => t.noReply && t.error === 'CUSTOM_TIMEOUT'));
  assert.equal(out.responses[3].body, 'new');
  assert.equal(out.state.stores[3].world.history[1].status, 'timeout');
});

test('A real protocol resumes pending timers and restarts before processing the next client request', async () => {
  const program = `
    const { initial, at, to, data, requestId, timeout } = input;
    const actions = initial ? [] : [
      { type: 'crash', at: 12, to: 'B' }, { type: 'restart', at: 18, to: 'B' }
    ];
    actions.push({ type: 'request', id: requestId, at, to, data });
    return (${protocolRun.toString()})({
      nodes: 2, latency: 4, jitter: 0, trace: false, untilReply: requestId,
      timeout, actions, horizon: at + timeout,
    }, initial, ({ id, state, disk, now, event, send, reply, timer }) => {
      if (event.type === 'request' && id === 'A') {
        timer(14);
        send('B', { id: event.id, value: event.data.value });
      } else if (event.type === 'message') {
        state.cached = true;
        disk.value = event.data.value;
        reply(event.data.id, 'stored');
      } else if (event.type === 'timer') disk.fired = now;
      else if (event.type === 'restart') state.boot = now;
      else if (event.type === 'request') reply(event.id, { disk, state });
    });`;
  const services = [{ ...service, program }];
  const first = await batch([{ value: 42 }], { services });
  assert.equal(first.responses[0].body, 'stored');
  assert.equal(first.traces[0].ms, 4);
  const next = await batch([{}], {
    services,
    state: first.state,
    source: 'sleep(20); return custom.request("B", req);',
  });
  assert.deepEqual(next.responses[0].body, { disk: { value: 42 }, state: { boot: 18 } });
  assert.equal(next.traces[0].ms, 0);
  assert.equal(next.traces[0].customNode, 'B');
  assert.equal(next.state.stores[3].world.nodes.A.disk.fired, 15);
});

test('Changing the version invalidates only that component and reset clears its world', async () => {
  const other = { ...service, id: 4, alias: 'custom_4' };
  const first = await batch([{}], {
    services: [service, other],
    source: 'custom.request("A", {op:"put",value:1}); return custom_4.request("A",{op:"put",value:2});',
  });
  const services = [{ ...service, version: 'v2' }, other];
  const next = await batch([{}], {
    state: first.state,
    services,
    source: 'return [custom.request("A",req),custom_4.request("A",req)];',
  });
  assert.deepEqual(next.responses[0].body, [null, 2]);
  const reset = await batch([], { cmd: 'reset', node: 4, services, state: next.state });
  assert.ok(!reset.state.stores[4].world);
  assert.equal(reset.state.stores[3].world.history.length, 1);
});

test('Slow, lost, partitioned, lost-ACK and offline calls preserve the correct side effects', async () => {
  const steps = ['none', 'slow', 'loss', 'partition', 'ack', 'none'].map((kind) => ({
    connected: [3],
    handler: source,
    api: 1,
    effects: [{ id: 3, kind }],
    input: kind === 'none' ? { op: 'get' } : { op: 'put', value: kind },
  }));
  const out = await batch([], { cmd: 'test', steps });
  assert.deepEqual(
    out.responses.map((r) => r.status),
    [200, 200, 500, 500, 500, 200]
  );
  assert.deepEqual(
    out.traces.map((t) => t.ms),
    [3, 183, 100, 100, 3, 3]
  );
  assert.deepEqual(
    out.traces.map((t) => t.noReply),
    [false, false, true, true, true, false]
  );
  assert.ok(out.traces.every((t) => t.customNode === 'A'));
  assert.equal(out.responses.at(-1).body, 'ack');
  const { world } = out.state.stores[3];
  assert.equal(world.history.length, 4);
  const offline = await batch([{ op: 'put', value: 'offline' }], {
    state: out.state,
    services: [{ ...service, offline: true }],
  });
  assert.equal(offline.responses[0].status, 500);
  assert.deepEqual(offline.state.stores[3].world, world);
});

test('Custom calls use fresh, isolated contexts and require a connected client', async () => {
  const out = await batch([{ op: 'inspect' }, { op: 'inspect' }]);
  for (const response of out.responses) {
    assert.deepEqual(response.body, ['undefined', 'undefined', 'undefined', 'undefined', 1]);
  }
  const disconnected = await batch([{}], { services: [{ ...service, connected: false }] });
  assert.equal(disconnected.responses[0].status, 500);
  assert.equal(disconnected.traces.length, 0);
});

test('Limits discard partial progress while an invariant failure keeps its evidence', async () => {
  const limited = await batch([{ op: 'put', value: 9, limit: true }, {}]);
  assert.match(limited.responses[0].error, /CUSTOM_LIMIT/);
  assert.equal(limited.responses[1].body, null);
  const failed = await batch([{ op: 'put', value: 8, violation: true }]);
  assert.match(failed.responses[0].error, /CUSTOM_INVARIANT/);
  assert.equal(failed.state.stores[3].world.nodes.A.disk.key, 8);
});

test('A runaway component is interrupted without breaking the next API request', async () => {
  const failed = await batch([{}], { services: [{ ...service, program: 'while(true) {}' }] });
  assert.equal(failed.responses[0].status, 500);
  assert.match(failed.traces[0].error, /interrupted/);
  const recovered = await batch([{ op: 'put', value: 'ok' }], { state: failed.state });
  assert.equal(recovered.responses[0].body, 'ok');
});
