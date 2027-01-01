'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runInNewContext } = require('node:vm');
const { readFileSync } = require('node:fs');
const { languageJob, otherRecipe, loaderArgs, parseLang } = require('./languages');
const { datasets, ddlFor, makeNode } = require('./policy');
const { solutions } = require('./practice');
const idDesign = require('./idmachine');
const cacheLabModel = require('./cachelab');
const machineHandlers = require('./machinehandlers');
const read = (name) => readFileSync(require.resolve(name), 'utf8');
const proto = read('./prototype');
const between = (a, b) => proto.slice(proto.indexOf(a), proto.indexOf(b, proto.indexOf(a)));
const {
  restoreEndpointLanguages: restore,
  endpointDraft,
  ledgerProject,
  snapshotProject,
  idProject,
  newPrototype,
  recipeCode,
  patterns,
} = runInNewContext(
  [
    read('./endpointlang'),
    between('const initialRecipe =', 'const volatileStorage'),
    between('const patternServices =', 'function selectOpts('),
    between('function idProject(', 'function persistProject('),
    between('function ledgerProject(', 'function testStep('),
    '({restoreEndpointLanguages, endpointDraft, ledgerProject, snapshotProject, idProject, newPrototype, recipeCode, patterns: Object.keys(patternServices)})',
  ].join('\n'),
  {
    datasets,
    makeNode,
    json: JSON.stringify,
    initial: require('./engine').initial,
    ledgerVariants: require('./ledgerlang'),
    replicaHandlers: require('./replicahandlers'),
    spannerModel: require('./spanner'),
    interviewVariants: require('./interviewlang'),
    otherRecipe,
    loaderArgs,
    cacheLabModel,
    idDesign,
    solutions,
    machineHandlers,
  }
);

global.self = global;
Function('require', require('./runtime'))(require);
global.pythonSource = require('./grammars').pythonSource;
require('./sandbox')();
async function run(language, source, extra = {}) {
  let data;
  global.postMessage = (msg) => {
    data = msg;
  };
  const d = datasets[0];
  await global.onmessage({
    data: structuredClone({
      cmd: 'run',
      api: 1,
      fleets: { 1: 2 },
      services: [],
      seed: { ...d, ddl: ddlFor(d, true) },
      requests: [{}],
      ...languageJob({ source, language }, {}),
      ...extra,
    }),
  });
  assert.ok(data && !data.error, data?.error);
  return data;
}

test('Existing JS-only copies recover their exact implementations, preserving custom work', () => {
  const examples = [
    ledgerProject(),
    idProject(),
    snapshotProject(),
    ...cacheLabModel.build(cacheLabModel.defaults()).designs.map((d) => d.graph),
  ];
  for (const original of examples) {
    const graph = structuredClone(original);
    delete graph.libraries;
    for (const r of graph.routes) delete r.variants;
    restore(graph);
    for (const [i, r] of graph.routes.entries()) {
      assert.equal(r.source, original.routes[i].source);
      assert.deepEqual({ ...r.variants }, { ...original.routes[i].variants });
    }
    if (original.libraries) assert.deepEqual({ ...graph.libraries }, { ...original.libraries });
    const before = JSON.stringify(graph);
    restore(graph);
    assert.equal(JSON.stringify(graph), before);
  }
  const original = machineHandlers.kv('redis', 'redis_4');
  const old = {
    routes: [
      { source: original.source, variants: { python: 'return "player"' } },
      {
        source: 'return req',
        language: 'python',
        recipe: { pattern: 'custom' },
        variants: { js: original.source },
      },
      { source: 'return req', language: 'python', variants: { js: original.source } },
      { source: original.source + '\n// custom' },
      { source: solutions[0][0], variants: { java: 'return reply(501, "TODO");' } },
      {
        source: '// Implement the handler before submitting.\nreturn reply(501, "TODO");',
        variants: { java: 'return reply(501, "TODO");' },
      },
    ],
  };
  restore(old);
  assert.equal(old.routes[0].variants.python, 'return "player"');
  assert.equal(old.routes[0].variants.java, original.variants.java);
  assert.equal(old.routes[1].source, original.variants.python);
  assert.equal(old.routes[1].variants.js, original.source);
  assert.equal(old.routes[1].recipe, null);
  assert.equal(old.routes[2].source, 'return req');
  assert.equal(old.routes[3].variants, undefined);
  assert.match(old.routes[4].variants.java, /redis.get/);
  assert.match(old.routes[5].variants.java, /TODO/);
});

test('Switching, saving and reopening keeps independent edits and never fabricates an echo for missing logic', () => {
  const r = cacheLabModel.build(cacheLabModel.defaults()).designs[1].graph.routes[0];
  const drafts = endpointDraft(r, datasets[0]);
  drafts.remember(r.source, false);
  const python = drafts.select('python', { pattern: 'custom' });
  assert.match(python.source, /redis\.set/);
  const edited = python.source + '\n# custom';
  drafts.remember(edited, false);
  const java = drafts.select('java', { pattern: 'custom' });
  assert.match(java.source, /mysql\.one/);
  drafts.remember(java.source, false);
  const copy = endpointDraft(
    { ...r, language: 'java', source: java.source, variants: drafts.save() },
    datasets[0]
  );
  copy.remember(java.source, false);
  assert.equal(copy.select('python', {}).source, edited);
  assert.equal(copy.select('js', {}).source, r.source);

  const custom = endpointDraft({ source: 'return myStore();' }, datasets[0]);
  custom.remember('return myStore();', false);
  assert.equal(custom.select('python', { pattern: 'custom' }).source, '');
  assert.equal(custom.reference().source, 'return myStore();');
  const linked = newPrototype(0).routes[0];
  const generated = endpointDraft(linked, datasets[0]);
  generated.remember(linked.source, true);
  for (const language of ['python', 'java']) {
    const next = generated.select(language, linked.recipe);
    assert.ok(next.generated);
    assert.match(next.source, /mysql\.query/);
    assert.match(next.source, /redis\.set/);
  }
});

test('A template chosen on an empty Java draft generates Java and keeps the JS original recoverable', () => {
  const d = datasets[0];
  const route = { source: 'const slug = req.slug; return slug;' };
  const drafts = endpointDraft(route, d);
  drafts.remember(route.source, false);
  const blank = drafts.select('java', { pattern: 'custom' });
  assert.equal(blank.source, '');
  assert.equal(drafts.reference().language, 'js');
  const config = { ...newPrototype(0).routes[0].recipe, pattern: 'limit', limit: 7 };
  drafts.chooseTemplate(blank.source, blank.generated);
  const java = drafts.select('java', config);
  assert.match(java.source, /String key = .*req\.get\("slug"\)/);
  assert.match(java.source, /long count = redis\.incr\(key\)/);
  assert.match(java.source, /count > 7/);
  drafts.remember(java.source, true);
  assert.equal(drafts.save().js, route.source);
  assert.match(drafts.select('js', config).source, /await redis\.incr/);
  assert.equal(drafts.previous(), route.source);
  drafts.remember(drafts.previous(), false);
  assert.equal(drafts.select('js', config).source, route.source);
});

test('All endpoint templates follow the selected language even with existing example drafts', () => {
  const d = datasets[0];
  const route = cacheLabModel.build(cacheLabModel.defaults()).designs[1].graph.routes[0];
  const original = { ...route.variants, js: route.source };
  const drafts = endpointDraft(route, d);
  drafts.chooseTemplate(route.source, false);
  for (const pattern of patterns) {
    const config = { ...newPrototype(0).routes[0].recipe, pattern, ttl: 93 };
    for (const language of ['java', 'python', 'js']) {
      const { source, generated } = drafts.select(language, config);
      assert.ok(generated, language + ' ' + pattern);
      assert.equal(source, recipeCode(config, d, language));
      assert.equal(drafts.previous(), original[language]);
      if (language === 'java') {
        assert.doesNotMatch(source, /\b(?:await|const|var|let)\b|req\[/);
        if (pattern !== 'custom') assert.match(source, /req\.get\("slug"\)/);
        languageJob({ language, source }, {});
      } else if (language === 'python') {
        assert.doesNotMatch(source, /;|\bawait\b/);
        parseLang('python', 'def handle(req):\n    ' + source.replaceAll('\n', '\n    '));
      } else {
        require('./acorn').parse('async function handle(req){\n' + source + '\n}', { ecmaVersion: 'latest' });
      }
      drafts.remember(source, generated);
    }
  }
});

test('Only exact old or mislabeled templates are regenerated on load', () => {
  const d = datasets[0];
  const g = newPrototype(0);
  const [mislabeled, old] = g.routes;
  mislabeled.language = 'java';
  old.language = 'java';
  old.source = otherRecipe(old.recipe, d, 'java', true);
  assert.match(old.source, /var result/);
  const edited = { ...old, source: old.source + '\n// local edits' };
  g.routes.push(edited);
  restore(g);
  assert.match(mislabeled.source, /Map<String, Object> row/);
  assert.match(old.source, /Map<String, Number> result/);
  assert.match(edited.source, /var result/);
  assert.match(edited.source, /local edits/);
});

test('All languages see the same worker-local state, CPU time and rollback boundary', async () => {
  const py =
    'machine.state["n"] = machine.state.get("n", 0) + 1\nmachine.work(2)\nreturn [machine.index, machine.state["n"]]';
  const java =
    'machine.state.put("n", machine.state.getOrDefault("n",0)+1); machine.work(2); return List.of(machine.index,machine.state.get("n"));';
  const start = await run('python', py, { requests: [{}, {}, {}] });
  assert.deepEqual(
    start.responses.map((r) => r.body),
    [
      [0, 1],
      [1, 1],
      [0, 2],
    ]
  );
  assert.equal(start.responses[0].cpuMs, 2);
  const next = await run('java', java, { state: start.state });
  assert.deepEqual(next.responses[0].body, [1, 2]);
  assert.equal(next.responses[0].cpuMs, 2);
  const broken = await run('python', 'machine.state["n"]=99\nraise RuntimeError("discard")', {
    state: next.state,
  });
  assert.equal(broken.responses[0].status, 500);
  const ok = await run('js', 'return [machine.index,machine.state.n];', {
    state: broken.state,
    requests: [{}, {}],
  });
  assert.deepEqual(
    ok.responses.map((r) => r.body),
    [
      [1, 2],
      [0, 2],
    ]
  );
  const large = await run('python', 'machine.state["big"]="x"*8193\nreturn True', { state: ok.state });
  assert.equal(large.responses[0].error, 'STATE_LIMIT');
});

test('Python and Java POST /ids invoke the selected generator without losing 64-bit string precision', async () => {
  const { routes } = idProject();
  for (const mode of ['snow', 'single', 'block']) {
    const c = idDesign.validate({ ...idDesign.defaults(), mode });
    const extra = {
      idSource: idDesign.deploy(c),
      idVersion: idDesign.version(c),
      idMode: mode,
      idWorkers: c.workers,
      services: [{ type: 'mysql', kind: 'mysql', alias: 'mysql', id: 2, connected: true }],
      requests: [{}, {}],
    };
    const js = await run('js', routes[0].source, extra);
    for (const lang of ['python', 'java']) {
      const out = await run(lang, routes[0].variants[lang], extra);
      assert.equal(out.responses[0].status, 200, out.responses[0].error);
      assert.equal(typeof out.responses[0].body.id, 'string');
      assert.deepEqual(
        out.responses.map((r) => r.body),
        js.responses.map((r) => r.body)
      );
      assert.deepEqual(
        out.traces.map((t) => t.op),
        js.traces.map((t) => t.op)
      );
    }
  }
});

test('Snapshot helpers publish S3 objects and reject malformed rows and conflicting heads', async () => {
  const g = snapshotProject();
  for (const lang of ['js', 'python', 'java']) {
    let state;
    const services = g.nodes.slice(2).map((n) => ({ ...n, kind: n.type, connected: true }));
    const cases = [
      ...g.tests,
      { route: 'PUT /snapshot', input: { table: 'x', id: 'v1', rows: 'bad' }, status: 400 },
    ];
    for (const c of cases) {
      const route = g.routes.find((r) => r.method + ' ' + r.path === c.route);
      const source = lang === 'js' ? route.source : route.variants[lang];
      const out = await run(lang, source, {
        ...languageJob({ language: lang, source }, g),
        services,
        state,
        requests: [c.input],
      });
      state = out.state;
      assert.equal(out.responses[0].status, c.status, out.responses[0].error);
      if (c.body) assert.deepEqual(out.responses[0].body, structuredClone(c.body));
    }
  }
});
