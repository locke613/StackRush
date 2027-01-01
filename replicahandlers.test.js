'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { languageJob } = require('./languages');
const replicaHandlers = require('./replicahandlers');
global.self = global;
Function('require', require('./runtime'))(require);
global.pythonSource = require('./grammars').pythonSource;
require('./sandbox')();

async function run(language, w, r, repair) {
  const { libraries, variants } = replicaHandlers(w, r, repair);
  const clients = ['redis', 'redis_3', 'redis_4'].map((alias, i) => ({
    id: i + 2,
    kind: 'redis',
    type: 'redis',
    alias,
    connected: true,
  }));
  const step = (op, input, fault) => {
    const { source, library } = languageJob(
      { source: variants[op][language], language },
      { libraries }
    );
    return {
      api: 1,
      language,
      library,
      handler: source,
      input,
      connected: [2, 3, 4],
      ...(fault != null ? { fault: 4, down: fault } : {}),
    };
  };
  const steps = [
    step(1, { key: 'missing' }),
    step(0, { key: 'x', value: 'old' }),
    step(0, { key: 'x', value: 'new' }, true),
    step(1, { key: 'x' }),
    step(1, { key: 'x', first: 2 }, false),
    step(0, { key: 'y', value: false }),
    step(1, { key: 'y' }),
  ];
  let result;
  global.postMessage = (msg) => {
    result = msg;
  };
  await global.onmessage({ data: { cmd: 'test', api: 1, steps, services: clients } });
  assert.ok(!result.error, result.error);
  return result;
}

for (const lang of ['python', 'java']) {
  test(
    lang + ' quorum library handles majority availability, missing keys and optional repair',
    async () => {
      for (const repair of [false, true]) {
        const result = await run(lang, 2, 2, repair);
        const rs = result.responses;
        assert.deepEqual(
          rs.map((r) => r.status),
          [404, 200, 200, 200, 200, 200, 200],
          rs.map((r) => r.error).join(' ')
        );
        assert.equal(rs[1].body.votes, 3);
        assert.equal(rs[2].body.votes, 2);
        assert.ok(rs[2].body.version > rs[1].body.version);
        assert.equal(rs[3].body, 'new');
        assert.equal(rs[4].body, 'new');
        assert.equal(rs[6].body, false);
        assert.equal(
          new Map(result.state.stores[4].items).get('x').value.value,
          repair ? 'new' : 'old'
        );
        const calls = result.traces.filter((t) => t.idx === 4 && t.id != null);
        assert.deepEqual(
          calls.slice(0, 2).map((t) => t.id),
          [4, 2]
        );
        assert.equal(
          calls.some((t) => t.id === 4 && t.op === 'set'),
          repair
        );
      }
    }
  );
  test(lang + ' replica votes can reject partial writes or return one stale read', async () => {
    const strict = await run(lang, 3, 3, false);
    assert.equal(strict.responses[2].status, 500);
    assert.match(strict.responses[2].error, /Write did not/);
    assert.equal(strict.responses[3].status, 500);
    assert.match(strict.responses[3].error, /Read did not/);
    assert.equal(strict.responses[4].body, 'new');
    const relaxed = await run(lang, 1, 1, false);
    assert.equal(relaxed.responses[2].status, 200);
    assert.equal(relaxed.responses[4].body, 'old');
  });
}
test('Replica project settings reject invalid thresholds before constructing library text', () => {
  for (const args of [
    [0, 1, false],
    [1, 4, false],
    [1, 1, 'true'],
  ])
    assert.throws(() => replicaHandlers(...args), /INVALID_REPLICA_SETTINGS/);
});
