'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { simulatePaths } = require('./workload');
const traffic = require('./traffic');
const billing = require('./billing');

const cache = {
  id: 2,
  kind: 'redis',
  type: 'redis',
  alias: 'redis',
  servers: 4,
  routing: { mode: 'slots', cuts: [8192] },
  cluster: {
    reads: 'replica',
    members: [
      { id: 2, primary: false, shard: 0, down: true },
      { id: 5, primary: true, shard: 0, down: false },
      { id: 7, primary: false, shard: 0, down: false },
      { id: 9, primary: true, shard: 1, down: false },
    ],
  },
};
const sql = {
  id: 3,
  kind: 'mysql',
  type: 'mysql',
  alias: 'mysql',
  shards: 2,
  cluster: {
    reads: 'replica',
    members: [
      { id: 12, primary: false, shard: 0, down: false },
      { id: 15, primary: true, shard: 0, down: false },
    ],
  },
};
function simulate(node, operations, rps = 60) {
  const steps = Array.from({ length: 36 }, (_, i) => ({
    api: 1,
    phase: Math.floor(i / 6),
    input: { slug: 'a' },
    path: 'POST /key',
    businessKey: 'slug',
  }));
  const traces = steps.map((_, idx) => ({
    idx,
    id: node.id,
    name: node.alias,
    from: 1,
    time: 0,
    ms: node.kind === 'mysql' ? 8 : 1,
    bytes: 10,
    ...operations[idx % operations.length],
  }));
  const responses = traces.map((t) => ({ time: 0, ms: t.ms, status: 200, body: 1 }));
  return simulatePaths(steps, { responses, traces }, [node], {
    rps,
    cpu: 8,
    pool: 32,
    cacheSlots: 24,
    bandwidth: 1000,
    timeout: 200,
  });
}
const write = {
  op: 'set',
  machine: 1,
  machineId: 5,
  clusterKey: 'cart:{42}',
  copies: [2],
  args: '["cart:{42}",1]',
};

test('One Redis write reaches the chosen primary and live replica, billed without an extra client hop', () => {
  const run = simulate(cache, [write]);
  const plain = simulate(cache, [{ ...write, copies: [] }]);
  assert.equal(run.p95, plain.p95);
  const frame = traffic.replay(run)[0];
  assert.equal(frame.lines['1-2'].total, 60);
  assert.equal(frame.lines['2-2'], undefined);
  const machines = frame.stats[2].machines;
  assert.deepEqual(
    machines.map((m) => m.down),
    [true, false, false, false]
  );
  assert.deepEqual(
    machines.map((m) => m.writes),
    [0, 60, 60, 0]
  );
  assert.ok(machines[2].keys.has(write.clusterKey));
  const call = machines[2].samples.values().next().value.call;
  assert.match(call.op, /REPLICA ← M05/);
  assert.equal(call.machineId, 7);
  const projected = billing.benchmark(run);
  const manual = billing.manual(
    [
      {
        api: 1,
        input: { slug: 'a' },
        out: { body: 1, status: 200 },
        traces: [{ ...write, id: 2, bytes: 10 }],
      },
    ],
    60
  );
  assert.equal(projected.calls[2], 120);
  assert.equal(projected.calls[2], manual.calls[2]);
  assert.equal(projected.bytes, manual.bytes);
  assert.equal(projected.bytes, billing.benchmark(plain).bytes);
  assert.equal(billing.estimate({ nodes: [cache] }, projected).rows[0].count, 4);
});

test('Applied writes replicate after an ACK is lost, while an unreachable primary has no copies', () => {
  const lost = { ...write, error: 'lost ack', noReply: true };
  const frame = traffic.replay(simulate(cache, [lost]))[0];
  assert.equal(frame.stats[2].machines[1].errors, 60);
  assert.equal(frame.stats[2].machines[2].writes, 60);
  assert.equal(frame.stats[2].machines[2].errors, 0);
  assert.equal(frame.lines['1-2'].returned, 0);
  const down = structuredClone(cache);
  down.cluster.members[1].down = true;
  const blocked = traffic.replay(simulate(down, [{ ...lost, copies: [], ms: 100 }]))[0];
  assert.equal(blocked.stats[2].machines[1].down, true);
  assert.equal(blocked.stats[2].machines[2].writes, 0);
  assert.equal(blocked.lines['1-2'].returned, 0);
  assert.equal(blocked.lines['0-1'].returned, 60);
});

test('Unassigned Redis frames use logical slot cuts and skip offline replicas', () => {
  const read = { op: 'get', routeKey: 'cart:{42}' };
  const owner = { op: 'get', routeKey: '123456789' };
  const frame = traffic.replay(simulate(cache, [read, owner]))[0];
  assert.deepEqual(
    frame.stats[2].machines.map((m) => m.reads),
    [0, 0, 30, 30]
  );
});

test('MySQL replicas compete with concurrent reads without holding up primary acknowledgments', () => {
  const update = { op: 'run', machine: 1, machineId: 15, clusterKey: 'txn', copies: [0] };
  const read = { op: 'query', machine: 0, machineId: 12, clusterKey: 'read' };
  const run = simulate(sql, [update, read], 1140);
  const baseline = simulate(sql, [{ ...update, copies: [] }, read], 1140);
  assert.equal(baseline.success, 100);
  assert.ok(run.success < 100);
  const { machines } = traffic.replay(run).at(-1).stats[3];
  assert.ok(machines[0].errors > 0);
  assert.equal(machines[1].errors, 0);
  assert.equal(machines[0].writes, machines[1].writes);
  assert.ok(machines[0].keys.has('txn') && machines[0].keys.has('read'));
  assert.ok(!machines[0].keys.has('a'));
});

test('Live journal keeps stable machine names, replication events and origin callers after reordering', () => {
  const nodes = [null, { type: 'api', id: 1 }, structuredClone(cache), sql];
  const elements = {};
  const env = {
    ui: {},
    activeProject: { id: 1 },
    storeState: { time: 20 },
    adapters: { redis: 'redis', mysql: 'mysql' },
    langNames: { js: 'JS' },
    datasets: [{ key: 'slug' }],
    levelId: 0,
    pad: (n) => String(n).padStart(2, '0'),
    metric: String,
    esc: String,
    trafficModel: traffic,
    findNode: (id) => nodes[id],
    $: (id) => (elements[id] ??= { value: '' }),
    container: { querySelectorAll: () => [] },
    events: [
      {
        api: 1,
        input: {},
        language: 'js',
        path: 'GET /key',
        out: { status: 200, body: 1, ms: 10, time: 0 },
        traces: [
          {
            id: 2,
            name: 'redis',
            op: 'get',
            machine: 2,
            machineId: 7,
            time: 0,
            ms: 1,
            clusterKey: write.clusterKey,
          },
          {
            id: 3,
            name: 'mysql',
            op: 'query',
            machine: 0,
            machineId: 12,
            time: 1,
            ms: 8,
            clusterKey: 'a',
            from: 2,
            origin: true,
            parentMachine: 2,
            parentMachineId: 7,
          },
          { id: 2, name: 'redis', ...write, time: 9, ms: 1, local: true },
        ],
      },
    ],
  };
  const journal = require('node:fs').readFileSync(require.resolve('./journal'), 'utf8');
  const rows = require('node:vm').runInNewContext(
    journal +
      '\n' +
      require('node:fs').readFileSync(require.resolve('./fleet'), 'utf8') +
      `
      recordRequests(events, [{ idx: 0, id: 2, op: 'SET', time: 10, detail: 'saved', level: 'INFO' }]);
      findNode(2).cluster.members.shift();
      const rows = projectJournal().get(2);
      logPanel(container, rows, projectJournal());
      container.fleet = manualFleet(findNode(2));
      rows;`,
    env
  );
  assert.deepEqual(
    Array.from(rows, (r) => r.machineId),
    [7, 7, 5, 7, 5]
  );
  assert.match(rows[1].detail, /mysql \/ M12/);
  assert.match(rows[3].op, /REPLICA ← M05/);
  assert.equal(rows[3].key, write.clusterKey);
  assert.equal(rows[3].write, true);
  assert.equal(rows[3].trace, rows[2].trace);
  assert.match(elements.logLines.innerHTML, /machineTag">M07/);
  assert.deepEqual(
    Array.from(env.container.fleet.machines, (m) => m.logs.length),
    [2, 3, 0]
  );
});
