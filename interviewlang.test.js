'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { datasets, ddlFor, makeNode } = require('./policy');
const { exercises, solutions, interviewCases } = require('./practice');
const { prepareStep } = require('./workload');
const variants = require('./interviewlang');
global.self = global;
Function('require', require('./runtime'))(require);
global.pythonSource = require('./grammars').pythonSource;
require('./sandbox')();

async function simulate(id, language, cases) {
  const exercise = exercises[id];
  const d = datasets[exercise.domain];
  const services = exercise.services.map((kind, i) => ({
    ...makeNode(kind, i + 2, 70, 30, d),
    kind,
    alias: kind,
    connected: true,
  }));
  const graph = {
    nodes: services,
    edges: [[0, 1], ...services.map((n) => [1, n.id])],
    routes: exercise.routes.map(([method, path], i) => ({
      method,
      path,
      id: i + 1,
      api: 1,
      language,
      source: language === 'js' ? solutions[id][i] : variants(id, i)[language],
    })),
  };
  const steps = cases.map((c) =>
    prepareStep(graph, graph.routes[c.r], c.input, {
      advance: c.advance,
      impair: c.fault ? { kind: c.kind || 'partition', id: 2 } : null,
      inspectTopic: !!c.messages,
    })
  );
  let result;
  global.postMessage = (message) => {
    result = message;
  };
  await global.onmessage({
    data: structuredClone({
      cmd: 'test',
      seed: { ...d, ddl: ddlFor(d, true) },
      api: 1,
      steps,
      services,
      state: { time: 0, stores: {} },
    }),
  });
  assert.ok(!result.error, result.error);
  const responses = result.responses.map(({ status, body, published }) => ({
    status,
    body,
    published,
  }));
  // Compare actual service calls, independent of each language's logging API.
  const calls = result.traces
    .filter((t) => t.id != null)
    .map(({ idx, name, op, args, error }) => ({ idx, name, op, args, error }));
  return { responses, calls };
}

for (const [id, exercise] of exercises.entries()) {
  test('Interview examples in Python and Java match JavaScript · ' + exercise.title, async () => {
    const cases = interviewCases(id, datasets[exercise.domain], 37);
    const js = await simulate(id, 'js', cases);
    for (const language of ['python', 'java']) {
      const actual = await simulate(id, language, cases);
      assert.deepEqual(actual.responses, js.responses, language + ' · HTTP and Kafka');
      assert.deepEqual(actual.calls, js.calls, language + ' · service traces');
    }
  });
}
