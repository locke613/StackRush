'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const handlers = require('./machinehandlers');
const { languageJob } = require('./languages');
const { fresh } = require('./cluster');
const custom = require('./custom');
const { compile } = require('./signals');
global.self = global;
Function('require', require('./runtime'))(require);
global.pythonSource = require('./grammars').pythonSource;
require('./sandbox')();

const service = (kind, alias, options = {}) => ({
  id: 5,
  type: kind,
  kind,
  alias,
  connected: true,
  ...options,
});
async function parity(node, route, requests) {
  let baseline;
  for (const language of ['js', 'python', 'java']) {
    const source = language === 'js' ? route.source : route.variants[language];
    const data = {
      cmd: 'run',
      api: 1,
      blank: true,
      services: [node],
      requests,
      ...languageJob({ language, source }, {}),
    };
    let result;
    global.postMessage = (msg) => {
      result = msg;
    };
    await global.onmessage({ data: structuredClone(data) });
    assert.ok(!result.error, result.error);
    for (const r of result.responses) assert.equal(r.status, 200, r.error);
    const actual = {
      bodies: result.responses.map((r) => r.body),
      calls: result.traces.map((t) => [t.op, t.machineId, t.customNode, t.routeKey]),
    };
    if (baseline) assert.deepEqual(actual, baseline, language);
    else baseline = actual;
  }
  return baseline.bodies;
}

for (const kind of ['redis', 'mysql']) {
  test(
    kind + ' cluster starter writes, retrieves and misses on the same machines in all languages',
    async () => {
      const alias = kind + '_5';
      const bodies = await parity(
        service(kind, alias, { cluster: fresh(2) }),
        handlers.kv(kind, alias),
        [
          { op: 'write', key: 'foo', value: 'bar' },
          { op: 'read', key: 'foo' },
          { op: 'read', key: 'missing' },
        ]
      );
      assert.deepEqual(bodies[1], kind === 'redis' ? 'bar' : { v: 'bar' });
      assert.equal(bodies[2], null);
    }
  );
}
test('Redis playground controls retain the counted key and the first-write-wins policy', async () => {
  const cache = service('redis', 'redis_5');
  const requests = [
    { key: 'x', value: 1 },
    { key: 'x', value: 2 },
  ];
  const play = (kind) =>
    parity(cache, handlers.play(cache.alias, { kind, prefix: 'play:' + kind + '-2:' }), requests);
  assert.deepEqual((await play('count'))[1], { key: 'play:count-2:x', count: 2 });
  assert.deepEqual((await play('first'))[1], { key: 'play:first-2:x', saved: false, value: 1 });
});

test('Custom services accept the default target and an explicit replica', async () => {
  const endpoint = handlers.protocol('custom_5');
  const node = service('custom', 'custom_5', custom.service({ ...custom.defaults('empty'), nodes: 2 }));
  const inputs = [{ data: { key: 'v' } }, { node: 'B', data: { value: [1, 2] } }];
  assert.deepEqual(
    await parity(node, endpoint, inputs),
    inputs.map((i) => i.data)
  );
});
test('Signal endpoints forward the entire input through a live circuit', async () => {
  const config = compile({
    nodes: [
      { id: 1, x: 0, y: 0, type: 'source' },
      { id: 2, x: 1, y: 0, type: 'lamp' },
    ],
    wires: [{ from: 1, to: 2 }],
  });
  const node = service('custom', 'custom', custom.service(config));
  const [result] = await parity(node, handlers.signal('custom'), [{ pattern: 'A.A' }]);
  assert.equal(result.outputs.length, 2);
});

test('Only exact unedited deployed JS handlers qualify for migration', () => {
  for (const r of [
    handlers.kv('redis', 'redis'),
    handlers.kv('mysql', 'mysql_4'),
    handlers.play('redis', { kind: 'count', prefix: 'play:count:' }),
    handlers.play('redis_9', { kind: 'first', prefix: 'play:first-2:' }),
    handlers.protocol('custom_3'),
    handlers.signal('custom'),
  ]) {
    assert.deepEqual(handlers.variantsFor(r.source), r.variants);
    assert.equal(handlers.variantsFor(r.source + '\n// manual edit'), undefined);
  }
  assert.equal(handlers.variantsFor(handlers.signal('bad.custom').source), undefined);
  assert.equal(handlers.variantsFor(handlers.signal('custom_0').source), undefined);
  assert.equal(
    handlers.variantsFor(handlers.play('redis', { kind: 'count', prefix: 'other:' }).source),
    undefined
  );
});
