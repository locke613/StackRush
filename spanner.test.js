'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const sp = require('./spanner');
const { simulate, initial, levels } = require('./engine');
const { makeNode, datasets } = require('./policy');
const { simulatePaths } = require('./workload');
const { estimate } = require('./billing');

test('A witness can rescue a quorum but cannot serve data or lead', () => {
  const c = sp.cluster({ topology: 'west', client: 3 }, true);
  assert.equal(c.leader.id, 2);
  assert.equal(c.votes, 3);
  assert.equal(c.majority, 3);
  assert.equal(c.nearest.id, 5);
  assert.equal(c.quorumMs, 24);
  const lost = sp.cluster({ topology: 'west', client: 3, down: [0, 1, 4] });
  assert.equal(lost.leader, null);
  assert.equal(sp.plan(lost, true).available, false);
  assert.equal(sp.plan(lost, false).available, false);
  assert.equal(sp.plan(lost, false, 1, 15000).replica, 5);
  assert.equal(sp.cluster({ topology: 'regional', down: [0] }).leader.id, 1);
  assert.equal(sp.cluster({ topology: 'regional' }, true).leader, null);
  assert.throws(() => sp.config({ topology: 'regional', down: [4] }));
});
test('Commit wait overlaps voting and distributed writes have a prepare phase', () => {
  const c = sp.cluster(),
    single = sp.plan(c, true),
    two = sp.plan(c, true, 2);
  assert.equal(single.wait, 6);
  assert.equal(single.durable, 13);
  assert.equal(two.ms - single.ms, two.prepare);
  assert.ok(two.prepare > 0);
  assert.equal(sp.plan(sp.cluster({ epsilon: 15 }), true).durable, 30);
  assert.equal(sp.split(1, 'range'), sp.split(2, 'range'));
  assert.notEqual(sp.split(1, 'range'), sp.split(7001, 'range'));
});
test('Spanner strong reads pay for leader coordination, stale reads may stay near the client', () => {
  const c = sp.cluster({ topology: 'west', client: 3 });
  const strong = sp.plan(c, false),
    stale = sp.plan(c, false, 1, 15000);
  assert.ok(strong.rpc > 0);
  assert.equal(stale.rpc, 0);
  assert.equal(strong.replica, 5);
  assert.equal(stale.ms, 2);
  assert.equal(sp.plan(c, false, 1, 1).ms, strong.ms);
});
test('Challenge workload and costs react to placement, key skew and loss of quorum', () => {
  const g = initial(),
    n = (g.nodes[3] = makeNode('spanner', 3, 70, 70, datasets[0]));
  n.servers = 4;
  n.spanner = { topology: 'regional' };
  const cost = () => estimate(g, null).total;
  const regional = cost();
  const run = () => simulate(g, levels[0].waves[1]);
  const healthy = run();
  n.spanner = { topology: 'nam3', down: [0, 1] };
  assert.ok(cost() > regional);
  assert.ok(run().writeSuccess > 95);
  n.spanner.down.push(4);
  assert.equal(run().writeSuccess, 0);
  n.spanner.down = [];
  n.code = 'return {key:1,staleMs:0};';
  assert.ok(run().writeSuccess < healthy.writeSuccess);
  assert.equal(run().stats[3].machines.filter((m) => m.work).length, 1);
});
test('Load replay serializes competing commits even with spare compute', () => {
  const steps = Array.from({ length: 36 }, (_, i) => ({
    api: 1,
    path: 'POST /pay',
    phase: Math.floor(i / 6),
    input: {},
  }));
  const responses = steps.map(() => ({ status: 200, body: 1, ms: 15, time: 0 }));
  function run(hot) {
    const traces = steps.map((_, idx) => ({
      id: 2,
      from: 1,
      idx,
      ms: 15,
      time: 0,
      op: 'commit',
      split: idx % 8,
      spanner: {
        splits: [idx % 8],
        lockKeys: [hot ? 'same' : String(idx)],
        commitTs: 12,
        durable: 13,
        prepare: 0,
      },
    }));
    return simulatePaths(
      steps,
      { responses, traces },
      [{ type: 'spanner', kind: 'spanner', id: 2, alias: 'spanner', servers: 8 }],
      { rps: 180, pool: 32, cpu: 8, timeout: 150, bandwidth: 1000 }
    );
  }
  assert.ok(run(true).success < 60);
  assert.ok(run(false).success > 99);
});
