'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { languageJob, parseLang } = require('./languages');
const { datasets, makeNode, ddlFor } = require('./policy');
const ledgerVariants = require('./ledgerlang');
global.self = global;
Function('require', require('./runtime'))(require);
global.pythonSource = require('./grammars').pythonSource;
require('./sandbox')();

// Reuse the shipped SQL, initial balances, request sequence and fault schedule.
const src = readFileSync(require.resolve('./prototype'), 'utf8');
const graph = runInNewContext(
  src.slice(src.indexOf('function ledgerProject('), src.indexOf('function snapshotProject(')) +
    '\nledgerProject()',
  {
    ledgerVariants,
    datasets,
    makeNode,
    spannerModel: require('./spanner'),
    newPrototype: () => ({ nodes: [{ id: 0 }, { id: 1 }] }),
    json: JSON.stringify,
  }
);
const service = { ...graph.nodes[2], kind: 'spanner', connected: true };
const d = datasets[0];
async function run(language, cases) {
  const routes = new Map(
    graph.routes.map((r) => {
      const source = language === 'js' ? r.source : ledgerVariants(r.id)[language];
      if (language === 'python')
        parseLang(
          'python',
          'def _handle(req):\n' +
            source
              .split('\n')
              .map((line) => '    ' + line)
              .join('\n')
        );
      const job = languageJob({ language, source }, graph);
      return [r.method + ' ' + r.path, { handler: job.source, language, library: job.library }];
    })
  );
  const steps = cases.map(({ route, input, advance, impair }) => ({
    ...routes.get(route),
    input,
    advance,
    connected: [service.id],
    api: 1,
    ...(impair ? { impair: { id: service.id, kind: impair.kind } } : {}),
  }));
  let result;
  global.postMessage = (data) => {
    result = data;
  };
  await global.onmessage({
    data: structuredClone({
      cmd: 'test',
      api: 1,
      services: [service],
      steps,
      seed: { ...d, ddl: ddlFor(d, true) },
    }),
  });
  assert.ok(result && !result.error, result?.error);
  return result;
}

for (const language of ['python', 'java']) {
  test(
    language + ' · all Spanner ledger routes preserve responses, work and retry timing',
    async () => {
      const baseline = await run('js', graph.tests);
      const result = await run(language, graph.tests);
      const response = ({ status, body, ms }) => ({ status, body, ms });
      for (const [i, r] of result.responses.entries()) {
        assert.equal(
          r.status,
          graph.tests[i].status,
          'Case ' + (i + 1) + ' · ' + (r.error || JSON.stringify(r.body))
        );
        assert.deepEqual(response(r), response(baseline.responses[i]));
      }
      const record = ({ idx, op, args }) => ({ idx, op, args });
      assert.deepEqual(result.traces.map(record), baseline.traces.map(record));
    }
  );
  test(language + ' · invalid transfers, duplicate receipts and missing accounts', async () => {
    const transfer = { from: 1, to: 7001, amount: 25, requestId: 'id-1' };
    const cases = [
      ...[null, true, '1', 1.25, 0, -1, 2 ** 53].map((amount) => ({ ...transfer, amount })),
      {},
      { ...transfer, to: 1 },
      { ...transfer, requestId: 42 },
      { ...transfer, requestId: '' },
      { ...transfer, to: 99 },
      transfer,
      transfer,
      { ...transfer, amount: 26 },
    ].map((input) => ({ route: 'POST /transfer', input }));
    cases.push(
      { route: 'GET /balance', input: { id: 99 } },
      { route: 'GET /balance', input: { id: 1 } }
    );
    const baseline = await run('js', cases);
    const result = await run(language, cases);
    for (const [i, r] of result.responses.entries()) {
      assert.deepEqual(r, baseline.responses[i], 'Case ' + (i + 1) + ' · ' + JSON.stringify(r));
    }
  });
}
