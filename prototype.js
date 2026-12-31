'use strict';
const projectRegistry = load('projectsV1', [{ id: 'demo', title: ui.urlShortener }]);
if (!projectRegistry.some((p) => p.id === 'snapshots'))
  projectRegistry.push({ id: 'snapshots', title: ui.snapshotCommits, domain: 0, snapshot: true });
let activeProject,
  storeState,
  sqlViews,
  activeEndpoint,
  worker,
  processing = false,
  events = [],
  latest = null;
const adapters = {
  cache: 'redis',
  db: 'mysql',
  queue: 'kafka',
  redis: 'redis',
  mysql: 'mysql',
  kafka: 'kafka',
  etcd: 'etcd',
  s3: 's3',
  cdn: 'cdn',
};
const apiDocs = {
  redis: [
    'get(key)',
    'getOrLoad(key, id, field, value, ttl, negativeTTL, cooldown)',
    'set(key, value, {ttl: 60})',
    'del(key)',
    'expire(key, seconds)',
    'ttl(key)',
    'incr(key)',
    'incrby(key, delta)',
    'hset(key, field, value)',
    'hget(key, field)',
    'hgetall(key)',
    'zadd(key, score, member)',
    'zrange(key, 0, -1)',
  ],
  mysql: [
    'query(sql, [params])',
    'all(sql, [params])',
    'run(sql, [params])',
    'begin()',
    'commit()',
    'rollback()',
  ],
  kafka: ['produce(topic, value, key)', 'consume(topic, offset, limit)'],
  etcd: ['get(key)', 'put(key, value)', 'compareAndSwap(key, expected, next)', 'delete(key)'],
  s3: ['getObject(key)', 'putObject(key, value)', 'deleteObject(key)', 'listObjects(prefix)'],
  cdn: ['get(key)', 'set(key, value, {ttl: 60})', 'delete(key)'],
};
const json = (v) => JSON.stringify(v, null, 2);
const endpoint = () => graph.routes.find((r) => r.id === activeEndpoint) || graph.routes[0];
const servicesFor = (api = endpoint().api) =>
  graph.nodes
    .filter((n) => adapters[n.type])
    .map((n) => ({
      ...n,
      kind: adapters[n.type],
      origin: adapters[n.type] === 'redis' ? graph.edges.find(([a]) => a === n.id)?.[1] : undefined,
      connected: graph.edges.some(([a, b]) => a === api && b === n.id),
    }));
const initialRecipe = (d) => ({
  pattern: 'cache',
  key: d.key,
  prefix: d.table === 'links' ? 'url:' : d.table + ':',
  value: d.payload,
  ttl: 60,
  fallback: true,
});
function recipeCode(config, d, language = 'js') {
  if (language !== 'js') return otherRecipe(config, d, language);
  const { key, value, pattern, ttl, prefix, fallback, limit = 5 } = config;
  const {
    redis = 'redis',
    mysql = 'mysql',
    kafka = 'kafka',
    s3 = 's3',
    etcd = 'etcd',
  } = config.clients || {};
  const k = 'req[' + JSON.stringify(key) + ']',
    cacheKey = JSON.stringify(prefix) + ' + ' + k;
  const query =
    'await ' + mysql + '.query("SELECT * FROM ' + d.table + ' WHERE ' + key + ' = ?", [' + k + '])';
  const select = value === '*' ? 'row' : 'row[' + JSON.stringify(value) + ']';
  const guard = 'if (' + k + ' == null) return reply(400, "Missing ' + key + '");\n';
  const safe = (code) =>
    fallback
      ? 'try {\n' +
        code
          .split('\n')
          .map((l) => '  ' + l)
          .join('\n') +
        '\n} catch (err) {\n  console.log("Cache unavailable", err.message);\n}'
      : code;
  const dbRead = 'const row = ' + query + ';\nif (!row) return notFound();\n';
  switch (pattern) {
    case 'through':
      return (
        guard +
        'const key = ' +
        cacheKey +
        ';\nconst value = await ' +
        redis +
        '.getOrLoad(key, ' +
        k +
        ', ' +
        loaderArgs(config) +
        ');\nif (value === null) return notFound();\nreturn value;'
      );
    case 'cache':
      return (
        guard +
        'const key = ' +
        cacheKey +
        ';\n' +
        safe('const hit = await ' + redis + '.get(key);\nif (hit !== null) return hit;') +
        '\n\n' +
        dbRead +
        'const value = ' +
        select +
        ';\n' +
        safe('await ' + redis + '.set(key, value, { ttl: ' + ttl + ' });') +
        '\nreturn value;'
      );
    case 'sql':
      return guard + dbRead + 'return ' + select + ';';
    case 'set':
      return (
        guard +
        'const key = ' +
        cacheKey +
        ';\nconst value = ' +
        (value === '*' ? 'req' : 'req[' + JSON.stringify(value) + ']') +
        ';\nif (value === undefined) return reply(400, "Missing value");\nawait ' +
        redis +
        '.set(key, value, { ttl: ' +
        ttl +
        ' });\nreturn { key, value };'
      );
    case 'limit':
      return (
        guard +
        'const key = ' +
        cacheKey +
        ';\nconst count = await ' +
        redis +
        '.incr(key);\nif (count === 1) await ' +
        redis +
        '.expire(key, ' +
        ttl +
        ');\nif (count > ' +
        limit +
        ') return reply(429, { count });\nreturn { count, allowed: true };'
      );
    case 'write':
      return (
        guard +
        'if (req.' +
        d.payload +
        ' == null) return reply(400, "Missing ' +
        d.payload +
        '");\nconst result = await ' +
        mysql +
        '.run(\n  "UPDATE ' +
        d.table +
        ' SET ' +
        d.payload +
        ' = ? WHERE ' +
        key +
        ' = ?",\n  [req.' +
        d.payload +
        ', ' +
        k +
        ']\n);\nif (!result.changes) return notFound();\nawait ' +
        redis +
        '.del(' +
        cacheKey +
        ');\nreturn result;'
      );
    case 'event':
      return (
        guard +
        'const offset = await ' +
        kafka +
        '.produce("updates", req, ' +
        k +
        ');\nreturn reply(202, { offset });'
      );
    case 'object':
      return (
        guard +
        'const key = ' +
        cacheKey +
        ';\nawait ' +
        s3 +
        '.putObject(key, req);\nreturn await ' +
        s3 +
        '.getObject(key);'
      );
    case 'cas':
      return (
        guard +
        'if (req.next == null) return reply(400, "Missing next");\nconst key = ' +
        cacheKey +
        ';\nconst ok = await ' +
        etcd +
        '.compareAndSwap(key, req.expected ?? null, req.next);\nreturn reply(ok ? 200 : 409, { ok, current: ' +
        etcd +
        '.get(key) });'
      );
    default:
      return 'return req;';
  }
}
function newPrototype(domain) {
  const d = datasets[domain],
    recipe = initialRecipe(d),
    a = initial(domain);
  a.nodes[2] = { ...makeNode('redis', 2, 71, 30, d), alias: 'redis' };
  a.nodes[3] = { ...makeNode('mysql', 3, 71, 71, d), alias: 'mysql' };
  const key = d.rows[0][d.key],
    path = '/' + d.table + '/:' + d.key;
  a.routes = [
    {
      id: 1,
      api: 1,
      method: 'GET',
      path,
      recipe,
      source: recipeCode(recipe, d),
      input: json({ [d.key]: key }),
    },
    {
      id: 2,
      api: 1,
      method: 'PUT',
      path,
      recipe: { ...recipe, pattern: 'write' },
      source: recipeCode({ ...recipe, pattern: 'write' }, d),
      input: json({ [d.key]: key, [d.payload]: d.rows[0][d.payload] + '-updated' }),
    },
  ];
  for (const r of a.routes) r.sample = r.input;
  a.nextId = 4;
  const read = 'GET ' + path,
    write = 'PUT ' + path,
    input = JSON.parse(a.routes[0].sample),
    change = JSON.parse(a.routes[1].sample);
  const miss = ['redis.get', 'mysql.query', 'redis.set'];
  a.tests = [
    { route: read, input, status: 200, body: d.rows[0][d.payload], calls: miss },
    { route: read, input, status: 200, calls: ['redis.get'] },
    { route: read, input, advance: 60, status: 200, calls: miss },
    { route: write, input: change, status: 200, calls: ['mysql.run', 'redis.del'] },
    { route: read, input, status: 200, body: change[d.payload], calls: miss },
    { route: read, input, offline: 'redis', status: 200, body: change[d.payload] },
    { route: read, input: { [d.key]: 'unknown' }, online: 'redis', status: 404 },
  ];

  return a;
}
const volatileStorage = new Map();
function localProjectData(key, fallback) {
  return volatileStorage.has(key) ? JSON.parse(volatileStorage.get(key)) : load(key, fallback);
}
function writeLocal(key, value) {
  const data = JSON.stringify(value);
  try {
    localStorage.setItem('rush4:' + key, data);
    volatileStorage.delete(key);
  } catch {
    volatileStorage.set(key, data);
    toast(ui.localStorageUnavailableOrFullChanges);
  }
}
function persistProject() {
  writeLocal('project-' + activeProject.id, graph);
}
function useProject(project) {
  window.belts?.reset();
  activeProject = project;
  save('project', project.id);
  graph =
    localProjectData('project-' + project.id, null) ||
    (project.snapshot ? snapshotProject() : newPrototype(project.domain || 0));
  if (project.snapshot && !graph.libraries) {
    const base = snapshotProject();
    if (graph.library === base.library) {
      graph.libraries = base.libraries;
      for (const route of graph.routes) {
        const preset = base.routes.find((r) => r.source === route.source && r.method === route.method);
        if (preset && !route.variants) route.variants = preset.variants;
      }
    }
  }
  levelId = graph.domain;
  level = levels[levelId];
  storeState = localProjectData('state-' + project.id, { time: 0, stores: {} });
  sqlViews = {};
  events = [];
  latest = null;
  undo = [];
  logs = [];
  report = null;
  panX = panY = 0;
  zoom = 1;
  activeEndpoint = graph.routes[0].id;
  $('level').textContent = projectTitle(project);
  setMode(null);
  persistProject();
  rebuild();
  updatePrototype();
  window.refreshPractice?.();
}
function updatePrototype() {
  window.belts?.exit();
  activeEndpoint = endpoint().id;
  $('route').innerHTML = graph.routes
    .map(
      (r) =>
        '<option value="' +
        r.id +
        '">' +
        esc(
          r.method +
            ' ' +
            r.path +
            (graph.nodes.filter((n) => n.type === 'api').length > 1 ? ' · #' + r.api : '') +
            ' · ' +
            (r.language && r.language !== 'js' ? langNames[r.language] : 'JS')
        ) +
        '</option>'
    )
    .join('');
  $('route').value = activeEndpoint;
  $('payload').value = endpoint().input;
  drawResults();
  protoReadings();
}
function protoReadings() {
  if (!proto) return;
  const sec = Math.floor(storeState.time / 1000);
  $('simTime').textContent = [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, sec % 60]
    .map(pad)
    .join(':');
  const frames = latest?.traces || [];
  document.querySelectorAll('.node').forEach((b) => {
    const id = +b.dataset.id,
      n = findNode(id);
    if (!n) return;
    if (!id) {
      b.querySelector('.userload').textContent = ui.jsonRequest;
      return;
    }
    const count = n.type === 'api' ? +(latest?.api === id) : frames.filter((t) => t.id === id).length;
    b.querySelector('.percent-badge').textContent = n.offline
      ? ui.offline
      : count
      ? count + ` ${ui.fragment2}`
      : n.type === 'api'
      ? { python: 'Py', java: 'Java', js: 'JS' }[
          (endpoint().api === id ? endpoint() : graph.routes.find((r) => r.api === id))?.language || 'js'
        ]
      : '#' + id;
    b.classList.toggle('down', !!n.offline);
    b.title =
      (n.alias || 'API #' + id) + ' · ' + trafficModel.sizeOf(n) + ` ${ui.serversViewHealthAndLogs}`;
  });
  document.querySelectorAll('[data-edge]').forEach((g) => {
    const [a, b] = g.dataset.edge.split('-').map(Number);
    const active =
      !!latest && (a === 0 ? b === latest.api : frames.some((t) => t.from === a && t.id === b));
    g.classList.toggle('used', active);
    g.style.opacity = active ? 1 : latest ? 0.32 : 0.75;
  });
  window.belts?.render();
}
function prototypeCanLink(a, b) {
  return (
    a !== b &&
    (a === 0
      ? findNode(b).type === 'api'
      : findNode(a).type === 'api'
      ? !!adapters[findNode(b).type]
      : adapters[findNode(a).type] === 'redis' &&
        adapters[findNode(b).type] === 'mysql' &&
        !graph.edges.some(([id]) => id === a)) &&
    !graph.edges.some((e) => e[0] === a && e[1] === b)
  );
}
function addPrototype(type, loc) {
  const api = endpoint().api;
  const pos = position(loc?.x ?? (type === 'api' ? 32 : 89), loc?.y ?? (type === 'api' ? 24 : 50));
  if (!pos) return toast(ui.removeAnotherComponentToMakeRoom);
  checkpoint();
  const id = Math.max(graph.nextId, ...Object.keys(storeState.stores).map((k) => Number(k) + 1));
  graph.nextId = id + 1;
  const node = makeNode(type, id, pos.x, pos.y, datasets[levelId]);
  const kind = adapters[type];
  if (kind) node.alias = graph.nodes.some((n) => n.alias === kind) ? kind + '_' + id : kind;
  graph.nodes.push(node);
  if (type === 'api') {
    const r = {
      id: Math.max(...graph.routes.map((r) => r.id)) + 1,
      api: id,
      path: '/api/' + id,
      method: 'POST',
      input: '{}',
      source: 'return req;',
    };
    graph.routes.push(r);
    activeEndpoint = r.id;
    graph.edges.push([0, id]);
  } else if (!loc) graph.edges.push([api, id]);
  latest = null;
  commit(parts[type][0] + (loc && kind ? ` ${ui.addedConnectItFromAnApi}` : ` ${ui.connected3}`));
}
function prototypeEdge(a, b) {
  const target = findNode(b);
  openDialog(
    ui.connection,
    '<p>' +
      esc(
        a
          ? adapters[findNode(a).type] === 'redis'
            ? `${ui.readThroughOnAMissGetorload} ` + target.alias + ` ${ui.andFillsTheCachePlainGet}`
            : 'API #' + a + ` ${ui.canCall} ` + target.alias + ui.disconnectingBreaksCallsToThisInstance
          : ui.usersCanReachApi + b + ui.disconnectingMakesItUnreachable
      ) +
      '</p><div class="row">' +
      action('unlink', ui.disconnect2) +
      action('done', ui.reply, true) +
      '</div>',
    {
      unlink: () => {
        checkpoint();
        graph.edges = graph.edges.filter((e) => e[0] !== a || e[1] !== b);
        latest = null;
        closeDialog();
        commit(ui.disconnected2);
      },
      done: closeDialog,
    }
  );
}
function prototypeNode(node) {
  if (!node.id) {
    $('payload').focus();
    return;
  }
  if (node.type === 'api') {
    if (endpoint().api !== node.id) {
      activeEndpoint = graph.routes.find((r) => r.api === node.id).id;
      latest = null;
      updatePrototype();
    }
    editRoute();
    return;
  }
  inspectStore(node.id);
}
function deleteInstance(n) {
  if (n.type === 'api' && !graph.routes.some((r) => r.api !== n.id))
    return toast(ui.keepAtLeastOneApiServer);
  checkpoint();
  graph.nodes = graph.nodes.filter((t) => t !== n);
  graph.edges = graph.edges.filter((e) => !e.includes(n.id));
  graph.routes = graph.routes.filter((r) => r.api !== n.id);
  latest = null;
  closeDialog();
  commit(ui.componentRemovedUndoIsAvailable);
}
function runWorker(task) {
  if (processing) return Promise.reject(Error(ui.waitForThePreviousRunTo));
  processing = true;
  document.body.classList.add('busy');
  $('send').disabled = true;
  const d = datasets[levelId],
    api = endpoint().api;
  const payload = {
    state: storeState,
    api,
    library: graph.library,
    services: servicesFor(),
    seed: { ...d, ddl: ddlFor(d, true) },
    ...task,
  };
  const current = graph,
    project = activeProject;
  return new Promise((resolve, reject) => {
    if (!worker) {
      const url = URL.createObjectURL(
        new Blob(
          [
            runtimeSource,
            '\nconst pythonSource=',
            JSON.stringify(pythonSource),
            ';',
            '\n(',
            sandboxWorker.toString(),
            ')(',
            JSON.stringify(ui),
            ');',
          ],
          { type: 'text/javascript' }
        )
      );
      worker = new Worker(url);
      URL.revokeObjectURL(url);
    }
    const timeout = setTimeout(
      () => abort(ui.executionTimedOutChangesWereDiscarded),
      task.language === 'python' || task.steps?.some((s) => s.language === 'python') ? 18000 : 6000
    );
    function abort(msg) {
      clearTimeout(timeout);
      worker.terminate();
      worker = null;
      reject(Error(msg));
    }
    worker.onerror = (e) => abort(e.message || ui.runtimeFailedToStart);
    worker.onmessage = ({ data }) => {
      clearTimeout(timeout);
      if (data.error) {
        if (task.cmd === 'sql') appendRecord(task.node, 'SQL', task.sql + ' · ' + data.error, 'ERROR');
        return reject(Error(data.error));
      }
      if (!proto || current !== graph || project !== activeProject)
        return reject(Error(ui.projectChanged));
      if (task.cmd === 'test') return resolve(data);
      storeState = data.state;
      sqlViews = data.views;
      for (const e of data.audit)
        if (e.idx == null) appendRecord(e.id, e.op, e.detail, e.level, { time: e.time });
      if (task.cmd === 'sql')
        appendRecord(task.node, 'SQL', task.sql + ' · ' + data.responses[0].body.length + ` ${ui.rows}`);
      if (task.cmd === 'remove')
        appendRecord(task.node, 'DELETE', task.key + ` ${ui.manualDelete}`, 'WARN');
      if (task.cmd === 'reset') appendRecord(task.node, 'RESET', ui.instanceDataReset, 'WARN');
      writeLocal('state-' + project.id, storeState);
      protoReadings();
      resolve(data);
    };
    worker.postMessage(payload);
  }).finally(() => {
    processing = false;
    document.body.classList.remove('busy');
    $('send').disabled = false;
  });
}
function reqList(text, repeat) {
  const input = JSON.parse(text),
    list = Array.isArray(input) ? input : [input];
  if (
    !list.length ||
    list.length * repeat > 50 ||
    list.some((r) => !r || typeof r !== 'object' || Array.isArray(r))
  )
    throw Error(ui.enterAJsonObjectOrArray);
  return Array.from({ length: repeat }, () => list).flat();
}
async function sendRequest() {
  if (processing) return;
  try {
    const r = endpoint(),
      requests = reqList($('payload').value, +$('repeat').value);
    if (!graph.edges.some(([a, b]) => a === 0 && b === r.api)) throw Error(ui.connectTheClientToThisApi);
    r.input = $('payload').value;
    persistProject();
    const { responses, traces, audit } = await runWorker({
      cmd: 'run',
      ...languageJob(r, graph),
      requests,
    });
    const batch = responses.map((out, i) => ({
      api: r.api,
      language: r.language || 'js',
      path: r.method + ' ' + r.path,
      input: requests[i],
      out,
      traces: traces.filter((t) => t.idx === i),
    }));
    recordRequests(batch, audit);
    window.belts?.send(batch);
    window.economy?.manual([...batch]);
    events = [...batch.reverse(), ...events].slice(0, 100);
    latest = events[0];
    drawResults();
    protoReadings();
    beep(latest.out.status >= 400 ? 200 : 660);
  } catch (e) {
    latest = null;
    $('response').textContent = e.message;
    $('statusLine').textContent = ui.notRun;
    $('calls').textContent = ui.checkParametersAndConnections;
    protoReadings();
  }
}
function drawResults() {
  const out = latest?.out;
  $('statusLine').innerHTML = out
    ? '<b class="' +
      (out.status < 400 ? 'green' : 'red') +
      '">' +
      esc(out.status) +
      '</b> · ' +
      metric(out.ms) +
      ` ${ui.msSimulated}`
    : ui.ready2;
  $('response').textContent = out ? out.error || json(out.body ?? null) : ui.sendARequestToSeeThe;
  $('calls').innerHTML = !out
    ? '<div class="empty">' +
      (activeProject.snapshot
        ? `${ui.sendPutToCommitASnapshot}<br>${ui.runTestsToSeeStaleWrites}`
        : endpoint().recipe?.pattern === 'cache'
        ? `${ui.theFirstRequestReadsTheDatabase}<br>${ui.sendItAgainWhichCallsDisappear}`
        : ui.sendARequestToInspectCalls) +
      '</div>'
    : latest.traces.length
    ? latest.traces
        .map(
          (t, i) =>
            `<button class="callRow" data-call="${i}"><span>${pad(i + 1)}</span><b>${esc(
              t.name + '.' + t.op
            )}</b><small class="${t.error || t.loaderError ? 'red' : t.hit ? 'green' : ''}">${
              t.loaderError
                ? t.tripped
                  ? ui.tripped
                  : ui.originError
                : t.error
                ? t.error === ui.circuitOpen
                  ? ui.open
                  : ui.error3
                : t.negative
                ? t.fill
                  ? ui.cachedMiss
                  : ui.negHit
                : t.fill
                ? ui.fill
                : t.origin
                ? t.hit
                  ? ui.origin2
                  : ui.noRow
                : t.hit === undefined
                ? t.ms + ' ms'
                : t.hit
                ? ui.hit2
                : ui.miss
            }</small></button>`
        )
        .join('')
    : `<div class="empty">${ui.noDownstreamCalls}</div>`;
  document
    .querySelectorAll('[data-call]')
    .forEach((b) => (b.onclick = () => historyView(latest, +b.dataset.call)));
  $('allCalls').textContent = `${ui.history2} ` + events.length + ' ›';
}
function studio(title, html) {
  openDialog(title, html);
  $('modal').classList.add('studio', 'lab');
  $('modal').scrollTop = 0;
}
function historyView(event = latest || events[0], focus = -1) {
  if (!event) return toast(ui.sendARequestFirst);
  const rows = events
    .map(
      (e, i) =>
        `<button data-event="${i}" class="histItem ${event === e ? 'selected' : ''}"><b class="${
          e.out.status < 400 ? 'green' : 'red'
        }">${esc(e.out.status)}</b>${esc(e.path)}<small>${e.out.ms} ms</small></button>`
    )
    .join('');
  const list = event.traces
    .map(
      (t, i) =>
        `<details ${focus === i ? 'open' : ''}><summary>${pad(i + 1)}　${esc(t.name + '.' + t.op)} · ${
          t.ms
        } ms</summary><pre>${esc(t.args)}\n→ ${esc(t.error || t.value || '')}</pre></details>`
    )
    .join('');
  studio(
    `${ui.requestHistory} ` +
      esc(event.trace || '') +
      ' · ' +
      langNames[event.language || 'js'] +
      ` ${ui.last100}`,
    `<div class="historyGrid"><div>${rows}</div><div><b>${esc(event.path)}</b><pre>${esc(
      json(event.input)
    )}</pre>${list}<pre>${esc(json(event.out))}</pre>${action(
      'loadRequest',
      ui.loadRequest
    )}</div></div>`
  );
  document
    .querySelectorAll('[data-event]')
    .forEach((b) => (b.onclick = () => historyView(events[+b.dataset.event])));
  $('loadRequest').onclick = () => {
    const r = graph.routes.find((r) => r.api === event.api && event.path === r.method + ' ' + r.path);
    if (!r) return toast(ui.originalEndpointRemovedOrRenamed);
    activeEndpoint = r.id;
    r.input = json(event.input);
    latest = null;
    closeDialog();
    updatePrototype();
    persistProject();
  };
}
$('route').onchange = () => {
  activeEndpoint = +$('route').value;
  latest = null;
  updatePrototype();
};
$('payload').oninput = () => {
  endpoint().input = $('payload').value;
  persistProject();
};
$('send').onclick = sendRequest;
$('sampleReq').onclick = () => {
  const r = endpoint();
  r.input = r.sample || json(datasets[levelId].rows[0]);
  $('payload').value = r.input;
  persistProject();
};
$('handler').onclick = () => editRoute();
$('newRoute').onclick = () => editRoute(true);
$('allCalls').onclick = () => historyView();
async function advanceClock(seconds) {
  try {
    await runWorker({ cmd: 'step', seconds });
    toast(`${ui.advancedBy} ` + seconds + ` ${ui.s}`);
  } catch (e) {
    toast(e.message);
  }
}
$('forward').onclick = () => advanceClock(60);
$('timeMore').onclick = () =>
  openDialog(
    ui.advanceVirtualTime,
    `<p>${ui.theClockPausesWhenIdleCalls}</p><div class="row">` +
      [1, 10, 300, 3600].map((s) => action('time' + s, '+' + s + 's')).join('') +
      '</div>',
    Object.fromEntries(
      [1, 10, 300, 3600].map((s) => [
        'time' + s,
        () => {
          closeDialog();
          advanceClock(s);
        },
      ])
    )
  );
const recipes = {
  cache: ui.cacheAsideApiLoadsFromSql,
  through: ui.readThroughRedisLoadsFromMysql,
  sql: ui.sqlLookupOnly,
  write: ui.updateSqlAndInvalidateCache,
  set: ui.storeRequestInRedis,
  limit: ui.redisRateLimiter,
  event: ui.publishToKafka,
  object: ui.writeAndReadS3,
  cas: ui.conditionalEtcdUpdate,
  custom: ui.customResponse,
};
const patternServices = {
  cache: ['redis', 'mysql'],
  through: ['redis'],
  sql: ['mysql'],
  write: ['mysql', 'redis'],
  set: ['redis'],
  limit: ['redis'],
  event: ['kafka'],
  object: ['s3'],
  cas: ['etcd'],
  custom: [],
};
function selectOpts(values, selected) {
  return values
    .map((v) => {
      const [value, label] = Array.isArray(v) ? v : [v, v];
      return (
        '<option value="' +
        esc(value) +
        '" ' +
        (value === selected ? 'selected' : '') +
        '>' +
        esc(label) +
        '</option>'
      );
    })
    .join('');
}
function changePattern(c, pattern, d) {
  const next = { ...c, pattern };
  if (pattern === 'limit' && c.pattern !== 'limit') next.prefix = 'rate:';
  if (c.pattern === 'limit' && pattern !== 'limit' && next.prefix === 'rate:')
    next.prefix = initialRecipe(d).prefix;
  if (pattern === 'set' && c.pattern !== 'set') next.value = '*';
  return next;
}
function ruleExample(d) {
  return ui.cacheRuleExample.replace('{key}', d.key).replace('{value}', d.payload);
}
function parseIntent(text, d, c, requestFields) {
  const intent = text.trim().toLowerCase();
  if (!intent) throw Error(ui.enterARequirementFirst);
  const pattern = [
    [/限流|レート制限|流量制限|rate[ -]?limit/, 'limit'],
    [/kafka|消息|メッセージ/, 'event'],
    [/s3|对象存储|オブジェクトストレージ|object storage/, 'object'],
    [/etcd|条件更新|条件付き更新/, 'cas'],
    [
      /更新.*(库|sql)|削除.*キャッシュ|キャッシュ.*削除|削除.*db|db.*更新|删除缓存|update.*(sql|db|database)|invalidate/,
      'write',
    ],
    [
      /仅查|只查|不缓存|不用缓存|sql only|only sql|no cach|without cach|sql のみ|sqlのみ|キャッシュなし/,
      'sql',
    ],
    [/写入 *redis|存入 *redis|(?:store|save|write|set).*redis|redis.*(?:書き込|保存)/, 'set'],
    [/读穿|リードスルー|read[ -]?through|自动回源/, 'through'],
    [/缓存|cache|キャッシュ/, 'cache'],
  ].find(([re]) => re.test(intent))?.[1];
  if (!pattern) throw Error(ui.noRuleMatch + ruleExample(d));
  const next = changePattern(c, pattern, d);
  const max = intent.match(/(\d+)\s*(?:次|回|requests?|times?|calls?)/);
  if (max && pattern === 'limit') next.limit = +max[1];
  const hit = intent.match(/(\d+)\s*(小时|分钟|時間|分|秒|hours?|minutes?|seconds?|h\b|m\b|s\b)/);
  if (hit)
    next.ttl = +hit[1] * (/小时|時間|^h/.test(hit[2]) ? 3600 : /分钟|分|^m/.test(hit[2]) ? 60 : 1);
  const k =
    intent.match(/(?:按|使用|用|キー\s*[=:：]?|by |using |key[ =:]+)\s*([a-z_]\w*)/) ||
    intent.match(/([a-z_]\w*)\s*(?:で|ごとに|をキーに)/);
  const choices =
    pattern === 'through' || patternServices[pattern].includes('mysql') ? d.fields : requestFields;
  if (k) {
    next.key = choices.find((f) => f.toLowerCase() === k[1]);
    if (!next.key) throw Error(`${ui.unknownField} ` + k[1] + ui.checkTheRequestOrSchema);
  }
  if (
    /整行|所有字段|整个|全部字段|whole row|entire row|full row|all fields|行全体|全フィールド/.test(
      intent
    )
  )
    next.value = '*';
  else {
    const found = choices.find(
      (f) => intent.split(/[^a-z_0-9]+/).includes(f.toLowerCase()) && f !== next.key
    );
    if (found) next.value = found;
  }
  const pref = intent.match(/(?:前缀|prefix|プレフィックス|接頭辞)\s*[为是:=：]?\s*([a-z0-9_\-]+:?)/);
  if (pref) next.prefix = pref[1];
  if (/降级|回源|fallback|フォールバック/.test(intent))
    next.fallback = !/不降级|不回源|no fallback|フォールバックなし/.test(intent);
  return next;
}
function editRoute(create = false) {
  const d = datasets[levelId];
  const r = create
    ? {
        id: Math.max(...graph.routes.map((t) => t.id)) + 1,
        api: endpoint().api,
        method: 'POST',
        path: '/new',
        recipe: { ...initialRecipe(d), pattern: 'custom' },
        input: '{}',
      }
    : structuredClone(endpoint());
  let language = r.language || 'js';
  const variants = { ...r.variants },
    libraries = {
      js: graph.library || '',
      python: graph.libraries?.python || '',
      java: graph.libraries?.java || '',
    };
  let c = { ...(r.recipe || r.lastTemplate || { ...initialRecipe(d), pattern: 'custom' }) },
    code = r.source ?? recipeCode(c, d, language);
  let generated = !!r.recipe && recipeCode(c, d, language) === code;
  const connected = servicesFor(r.api).filter((s) => s.connected);
  function originHint(c, services) {
    const n = services.find((s) => s.alias === (c.clients.redis || 'redis'));
    const db = findNode(n?.origin) || availableOrigin();
    return db
      ? (n?.origin ? `${ui.origin3} ` : `${ui.connectOnSave} `) + esc(db.alias)
      : ui.connectRedisMysqlFirst;
  }
  function availableOrigin() {
    const dbs = graph.nodes.filter((n) => adapters[n.type] === 'mysql');
    return dbs.length === 1 ? dbs[0] : null;
  }
  let sampleInput = {};
  try {
    sampleInput = reqList(r.input, 1)[0];
  } catch {}
  const requestFields = [
    ...new Set([
      ...Object.keys(sampleInput).filter((k) => /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(k)),
      ...d.fields,
    ]),
  ];
  c.clients = { ...c.clients };
  studio(
    icon('code') + ` ${ui.endpointLogicApi}` + r.api,
    `
   ${logTabs(
     ui.endpointLogic
   )}<div id="detailView"><div class="routeHead"><select id="verb">${selectOpts(
      ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      r.method
    )}</select><input id="path" placeholder="/links/:slug" aria-label="${ui.endpointPath}" value="${esc(
      r.path
    )}"><button id="apiWire">${icon('link', 15)}${ui.connectService}</button></div>
   <div class="builder">
    <section><div class="row"><b>${ui.template}</b><span class="sub">${ui.optional}</span></div>
     <select id="pattern" aria-label="${ui.logicTemplate}">${selectOpts(
      Object.entries(recipes),
      c.pattern
    )}</select>
     <div id="fields"></div>
     <details id="intents"><summary>${ui.describeARuleOffline}</summary>
       <textarea id="intent" placeholder="${esc(ruleExample(d))}"></textarea>
       <button id="parse" class="secondary">${ui.applyRule}</button>
       <small>${ui.tryCacheSqlRateLimitKafka}</small>
     </details>
     <div class="serviceList"><b>${ui.connectedServices}</b><div>${
      connected
        .map(
          (t) =>
            `<button data-doc="${t.id}"><img src="${sprite(t.type)}">${esc(t.alias)}${
              t.offline ? ` ${ui.offline2}` : ''
            }</button>`
        )
        .join('') || ui.none
    }</div><div id="methodList"></div></div>
    </section>
    <section><div class="row"><select id="language" aria-label="${ui.programmingLanguage}">${selectOpts(
      Object.entries(langNames),
      language
    )}</select><small id="editorMode"></small></div>
     <textarea id="logic" aria-label="${ui.handler}" spellcheck="false"></textarea>
     <div class="notes" id="languageHelp"></div>
     <details id="moduleEditor"><summary>${ui.sharedModuleSameLanguageOnly}</summary>
       <p>${ui.functionsAndObjectsAreInitializedOn}</p>
       <div id="moduleShelf"></div><textarea id="library" aria-label="${
         ui.projectLibrary
       }" spellcheck="false" placeholder="function findUser(id) { return redis.get('user:' + id) }"></textarea>
     </details>
     <details><summary>${ui.functionsAndLimits}</summary><p>${
      ui.useReplyStatusBodyRedirecttoUrl
    }</p></details>
    </section>
   </div>
   <div class="studiofoot"><span id="feedback" role="status"></span>${
     !create && graph.routes.some((t) => t.api !== r.api) ? action('dropApi', ui.removeApi) : ''
   }${
      !create && graph.routes.filter((t) => t.api === r.api).length > 1
        ? action('dropRoute', ui.deleteEndpoint)
        : ''
    }${action('saveHandler', ui.save)}${action('saveAndSend', ui.saveSend, true)}</div></div>`
  );
  $('logic').value = code;
  $('library').value = libraries[language];
  bindLogs(r.api);
  function languageHelp() {
    moduleShelf(language);
    $('languageHelp').textContent = {
      js: ui.enterAnAsyncFunctionBodyReq,
      python: ui.enterAPythonFunctionBodyReq,
      java: `${ui.enterAJavaMethodBodyRead}"${ui.field}"${ui.useVarMapOfListOf}`,
    }[language];
    $('library').placeholder = {
      js: 'function twice(x) { return 2*x; }',
      python: 'def twice(x):\n    return 2*x',
      java: 'static int twice(int x) { return 2*x; }',
    }[language];
    $('methodList').textContent = '';
  }
  languageHelp();
  const tell = (msg, bad = false) => {
    $('feedback').textContent = msg;
    $('feedback').className = bad ? 'yellow' : 'green';
  };
  function validate() {
    const lib = $('library').value;
    const start = lib.split('\n').length;
    try {
      for (const source of [
        $('logic').value,
        ...(lib !== (language === 'js' ? graph.library || '' : graph.libraries?.[language] || '')
          ? graph.routes
              .filter((t) => t.id !== r.id && (t.language || 'js') === language)
              .map((t) => t.source)
          : []),
      ])
        if (language === 'python')
          parseLang(
            'python',
            lib +
              '\ndef _handle(req):\n' +
              source
                .split('\n')
                .map((line) => '    ' + line)
                .join('\n'),
            start + 1
          );
        else if (language === 'java') compileJava(source, lib);
        else
          acorn.parse('async function handler(req){\n' + lib + '\n' + source + '\n}', {
            ecmaVersion: 'latest',
          });
      return true;
    } catch (e) {
      if (language !== 'js') {
        tell(e.message, true);
        return false;
      }
      const line = (e.loc?.line || 2) - 1;
      tell(
        (line <= start ? ui.sharedModule : ui.endpoint) +
          `${ui.syntaxErrorLine} ` +
          Math.max(1, line <= start ? line : line - start) +
          ` ${ui.fragment3} ` +
          e.message.split(' (')[0],
        true
      );
      return false;
    }
  }
  function reflect() {
    $('editorMode').textContent = generated ? ui.linkedToTemplate : ui.customCode;
    if (!validate()) return;
    const used = [...$('logic').value.matchAll(/\b(redis|mysql|s3|etcd|kafka|cdn)(?:_\d+)?(?=\.)/g)].map(
      (m) => m[0]
    );
    const missing = [...new Set(used)].filter(
      (k) => !connected.some((n) => n.alias === k || n.kind + '_' + n.id === k)
    );
    tell(
      missing.length
        ? `${ui.missingConnectionTo} ` + missing.join(', ') + ui.callsMayFail
        : generated
        ? ui.formChangesUpdateTheGeneratedCode
        : ui.yourCodeStaysIntactUntilYou,
      !!missing.length
    );
  }
  function refreshCode() {
    if (generated) $('logic').value = recipeCode(c, d, language);
    $('generate').hidden = generated;
    reflect();
  }
  function fields() {
    const showTTL = ['cache', 'through', 'set', 'limit'].includes(c.pattern);
    const showValue = ['cache', 'through', 'sql', 'set'].includes(c.pattern);
    const kinds = patternServices[c.pattern];
    const keys = c.pattern === 'through' || kinds.includes('mysql') ? d.fields : requestFields;
    const clientFields = kinds
      .map((kind) => {
        const names = connected.filter((n) => n.kind === kind).map((n) => n.alias);
        const current = c.clients[kind] || kind;
        if (!names.length || (names.length === 1 && names[0] === current)) return '';
        return (
          '<label>' +
          kind +
          ` ${ui.instance}<select data-client="` +
          kind +
          '">' +
          selectOpts(names, current) +
          '</select></label>'
        );
      })
      .join('');
    $('fields').innerHTML = `<div class="configFields">
     ${
       c.pattern !== 'custom'
         ? `<label>${ui.lookupField}<select id="keyField">` +
           selectOpts(keys, c.key) +
           '</select></label>'
         : ''
     }
     ${
       showValue
         ? `<label>${ui.returnCacheValue}<select id="valueField">` +
           selectOpts(
             [...keys, ['*', c.pattern === 'set' ? ui.fullRequestJson : ui.fullRowJson]],
             c.value
           ) +
           '</select></label>'
         : ''
     }
     ${
       ['sql', 'custom', 'event'].includes(c.pattern)
         ? ''
         : `<label>${ui.keyPrefix}<input id="prefix" value="` +
           esc(c.prefix) +
           '" maxlength="80"></label>'
     }
     ${
       showTTL
         ? `<label>${ui.ttlS}<input id="ttl" type="number" min="1" max="31536000" value="` +
           c.ttl +
           '"></label>'
         : ''
     }
     ${
       c.pattern === 'limit'
         ? `<label>${ui.requestLimit}<input type="number" min="1" id="limitCount" value="` +
           (c.limit ?? 5) +
           '"></label>'
         : ''
     }
     ${clientFields}
     ${
       c.pattern === 'through'
         ? numberField(ui.negativeTtlS, 'negativeTTL', c.negativeTTL ?? 10, 0, 31536000) +
           numberField(ui.cooldownS, 'cooldown', c.cooldown ?? 2, 0, 31536000)
         : ''
     }
    </div>
    ${
      c.pattern === 'cache'
        ? '<label class="toggle"><input type="checkbox" id="fallback" ' +
          (c.fallback ? 'checked' : '') +
          `> ${ui.fallBackToSqlIfRedis}</label>`
        : ''
    }
    <div id="flow"></div><button data-small id="generate" class="secondary">${
      ui.replaceCodeWithTemplate
    }</button>`;
    const sync = () => {
      if ($('keyField')) c.key = $('keyField').value;
      if ($('valueField')) c.value = $('valueField').value;
      if ($('prefix')) c.prefix = $('prefix').value;
      if ($('ttl')) c.ttl = Number($('ttl').value);
      if ($('negativeTTL')) {
        c.negativeTTL = +$('negativeTTL').value;
        c.cooldown = +$('cooldown').value;
      }
      if ($('fallback')) c.fallback = $('fallback').checked;
      if ($('limitCount')) c.limit = Number($('limitCount').value);
      document
        .querySelectorAll('[data-client]')
        .forEach((el) => (c.clients[el.dataset.client] = el.value));
      const raw = sampleInput[c.key] ?? d.rows[0][c.key];
      const example = c.prefix + (typeof raw === 'object' ? json(raw) : String(raw));
      $('flow').innerHTML =
        {
          through:
            'GET ' +
            esc(example) +
            ` ${ui.missFetchAndFillTwoConsecutive}<br>` +
            originHint(c, connected),
          cache: 'GET ' + esc(example) + `<br>${ui.missSqlSet} ` + c.ttl + 's',
          write: 'UPDATE → DEL ' + esc(example),
          sql: 'SELECT · ' + esc(d.table),
          limit: `${ui.count} ` + c.ttl + ` ${ui.sLimit} ` + c.limit + ` ${ui.fragment2}`,
          set: 'SET ' + esc(example) + ' · ' + c.ttl + 's',
          custom: ui.returnTheInputJson,
        }[c.pattern] || esc(recipes[c.pattern]);
      refreshCode();
    };
    $('fields')
      .querySelectorAll('input,select')
      .forEach((f) => (f.oninput = sync));
    $('generate').onclick = () => {
      generated = true;
      sync();
    };
    sync();
  }
  function rememberLanguage() {
    if (generated) delete variants[language];
    else variants[language] = $('logic').value;
    libraries[language] = $('library').value;
  }
  $('language').onchange = () => {
    rememberLanguage();
    language = $('language').value;
    generated = typeof variants[language] !== 'string';
    $('logic').value = generated ? recipeCode(c, d, language) : variants[language];
    $('library').value = libraries[language];
    languageHelp();
    refreshCode();
  };
  $('library').oninput = reflect;
  $('logic').oninput = () => {
    generated = false;
    refreshCode();
  };
  $('library').onkeydown = $('logic').onkeydown = (e) => {
    if (language === 'python' && e.key === 'Enter' && !e.shiftKey) {
      const t = e.target,
        before = t.value.slice(0, t.selectionStart).split('\n').pop();
      const indent = before.match(/^ */)[0] + (before.trimEnd().endsWith(':') ? '    ' : '');
      e.preventDefault();
      t.setRangeText('\n' + indent, t.selectionStart, t.selectionEnd, 'end');
      t.oninput();
      return;
    }
    if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();
      e.target.setRangeText(
        language === 'python' ? '    ' : '  ',
        e.target.selectionStart,
        e.target.selectionEnd,
        'end'
      );
      e.target.oninput();
    }
  };
  $('pattern').onchange = () => {
    c = changePattern(c, $('pattern').value, d);
    fields();
  };
  $('parse').onclick = () => {
    try {
      c = parseIntent($('intent').value, d, c, requestFields);
      $('pattern').value = c.pattern;
      fields();
    } catch (e) {
      tell(e.message, true);
    }
  };
  document.querySelectorAll('[data-doc]').forEach(
    (b) =>
      (b.onclick = () => {
        const service = connected.find((t) => t.id === +b.dataset.doc);
        $('methodList').innerHTML = apiDocs[service.kind]
          .map((fn) => {
            if (language !== 'js')
              fn = fn
                .replace('{ttl: 60}', language === 'python' ? 'ttl=60' : '60')
                .replace('del(', 'delete(')
                .replace('[params]', language === 'java' ? 'List.of(params)' : '[params]');
            return '<code>' + esc(service.alias + '.' + fn) + '</code>';
          })
          .join('');
      })
  );
  function apply() {
    if (!validate()) return false;
    if (
      generated &&
      ['cache', 'through', 'set', 'limit'].includes(c.pattern) &&
      (!Number.isFinite(c.ttl) || c.ttl <= 0 || c.ttl > 31536000)
    ) {
      tell(ui.ttlMustBe131536000Seconds, true);
      return false;
    }
    if (generated && c.pattern === 'limit' && (!Number.isSafeInteger(c.limit) || c.limit < 1)) {
      tell(ui.enterAPositiveRequestCount, true);
      return false;
    }
    const path = $('path').value.trim(),
      method = $('verb').value;
    if (!/^\/[^\s]{0,150}$/.test(path)) {
      tell(ui.pathsMustStartWith, true);
      return false;
    }
    if (
      graph.routes.some(
        (t) => t.id !== r.id && t.api === r.api && t.path === path && t.method === method
      )
    ) {
      tell(ui.duplicateEndpointOnThisApi, true);
      return false;
    }
    let link;
    if (generated && c.pattern === 'through') {
      const n = connected.find((s) => s.alias === (c.clients.redis || 'redis'));
      if (!n || (!n.origin && !availableOrigin())) {
        tell(ui.connectApiRedisMysqlFirst, true);
        return false;
      }
      if ([c.negativeTTL, c.cooldown].some((v) => !(v >= 0 && v <= 31536000))) {
        tell(ui.negativeTtlAndCooldownMustBe, true);
        return false;
      }
      if (!n.origin) link = [n.id, availableOrigin().id];
    }
    checkpoint();
    if (link) graph.edges.push(link);
    rememberLanguage();
    graph.library = libraries.js;
    graph.libraries = { python: libraries.python, java: libraries.java };
    delete variants[language];
    r.variants = variants;
    r.language = language;
    r.lastTemplate = generated ? null : c;
    Object.assign(r, { path, method, source: $('logic').value, recipe: generated ? c : null });
    if (generated && c.pattern !== 'custom')
      r.sample = json({ ...d.rows[0], ...(c.pattern === 'cas' ? { expected: null, next: 'v1' } : {}) });
    if (create) {
      r.input = r.sample || '{}';
      graph.routes.push(r);
    } else graph.routes[graph.routes.findIndex((t) => t.id === r.id)] = r;
    activeEndpoint = r.id;
    latest = null;
    closeDialog();
    commit(ui.endpointSaved);
    return true;
  }
  $('saveHandler').onclick = apply;
  $('saveAndSend').onclick = () => {
    if (apply()) sendRequest();
  };
  $('apiWire').onclick = () => {
    if (apply()) setMode('link', r.api);
  };
  if ($('dropApi')) $('dropApi').onclick = () => deleteInstance(findNode(r.api));
  if ($('dropRoute'))
    $('dropRoute').onclick = () => {
      checkpoint();
      graph.routes = graph.routes.filter((t) => t.id !== r.id);
      latest = null;
      closeDialog();
      commit(ui.endpointRemovedUndoIsAvailable);
    };
  fields();
}
async function inspectStore(id, showLogs = false) {
  const services = servicesFor();
  if (!services.length) return toast(ui.addAServiceFirst);
  const node = services.find((t) => t.id === id) || services[0];
  const n = findNode(node.id);
  try {
    await runWorker({ cmd: 'inspect' });
  } catch (e) {
    toast(e.message);
    return;
  }
  const s = storeState.stores[n.id];
  const tabs = services
    .map(
      (t) =>
        `<button data-inspect="${t.id}" class="${t.id === node.id ? 'on' : ''}"><img src="${sprite(
          t.type
        )}">${esc(t.alias)}${t.offline ? ` ${ui.offline2}` : ''}</button>`
    )
    .join('');
  const isDb = node.kind === 'mysql';
  const selection = sqlViews[node.id] || [];
  const knobs = (['redis', 'etcd'].includes(node.type) ? serviceOptions[node.type] : [])
    .map(
      ([k, label, values]) =>
        '<label>' +
        label +
        ' <select data-knob="' +
        k +
        '">' +
        selectOpts(values, n[k]) +
        '</select></label>'
    )
    .join('');
  const rows = isDb ? selection.reduce((v, t) => t.count + v, 0) : s.items.length;
  studio(
    icon('pulse') + ` ${ui.serviceData} ` + esc(node.alias),
    `
   <div class="tabs storeTabs">${tabs}</div>${logTabs(ui.instanceData)}<div id="detailView">
   <div class="labmetrics">${card(ui.totalCalls, s.calls, ui.includesFailures)}${card(
      isDb ? ui.rows2 : ui.keys,
      rows,
      isDb ? ui.sqliteInMemory : ui.perInstanceStore
    )}${card(
      ui.hitRate,
      s.hits + s.misses ? pct(s.hits / (s.hits + s.misses)) : '—',
      ui.keyReads
    )}${card(
      ui.status,
      node.offline ? ui.offline : ui.online,
      node.connected ? ui.connectedToThisApi : ui.notLinkedToThisApi
    )}</div>
   <div class="storeTools">
   ${
     isDb
       ? '<select id="tableName">' +
         selectOpts(
           selection.map((t) => t.name),
           selection[0]?.name
         ) +
         '</select>'
       : `<b>${ui.browseData}</b>`
   }
   <input id="filterStore" placeholder="${ui.filterKeysOrValues}" aria-label="${ui.filterKeysOrValues}">
   <button id="skip">${ui.advance60S}</button><button id="offline" class="yellow">${
      node.offline ? ui.bringOnline : ui.takeOffline
    }</button>
   </div>
   ${knobs ? '<div class="storeTools">' + knobs + '</div>' : ''}
   <div id="storeRows"></div>
   ${
     isDb
       ? `<details><summary>${ui.schemaAndIndexes}</summary><pre id="schema"></pre></details><details id="sqlConsole"><summary>${ui.sqlConsoleSqliteDialect}</summary><textarea id="statement" spellcheck="false"></textarea><button id="executeSql" class="secondary">${ui.runStatement}</button><pre id="sqlOutput"></pre></details>`
       : ''
   }
   <div class="studiofoot"><span id="dbNote"></span>${action('dropNode', ui.removeComponent)}${action(
      'resetData',
      ui.resetData
    )}${action('backMap', ui.backToCanvas2, true)}</div></div>`
  );
  bindLogs(n.id, showLogs);
  const filter = (val) => json(val).toLowerCase().includes($('filterStore').value.toLowerCase());
  const owner = n.type === 'redis' ? redisRouting.create(trafficModel.sizeOf(n), n.routing).owner : null;
  function draw() {
    if (isDb) {
      const t = selection.find((t) => t.name === $('tableName').value);
      const keys = Object.keys(t?.rows[0] || {});
      $('schema').textContent = t?.schema || ui.noTables;
      $('storeRows').innerHTML = t?.rows.length
        ? tableHTML(
            keys.map(esc),
            t.rows.filter(filter).map((row) => keys.map((k) => esc(row[k] ?? 'NULL')))
          )
        : `<p>${ui.noRecordsInsertRowsInThe}</p>`;
      $('dbNote').textContent = ui.first200RowsUseSqlFor;
    } else {
      $('storeRows').innerHTML = s.items.length
        ? tableHTML(
            ['Key', ...(owner ? [ui.redisOwner] : []), ui.type, 'Value', 'TTL', ui.size, ui.actions],
            s.items
              .map(([key, x], i) => [key, x, i])
              .filter(filter)
              .map(([key, x, i]) => [
                esc(key),
                ...(owner ? ['M' + pad(owner(key) + 1)] : []),
                esc(x.kind),
                '<button class="cellValue" data-value="' +
                  i +
                  '">' +
                  esc(JSON.stringify(x.value)) +
                  '</button>',
                x.expires == null ? '∞' : Math.ceil((x.expires - storeState.time) / 1000) + 's',
                new TextEncoder().encode(JSON.stringify(x.value)).length + ' B',
                '<button class="red" data-erase="' + i + `">${ui.delete}</button>`,
              ])
          )
        : `<p>${ui.noDataYetSendARequest}</p>`;
      $('dbNote').textContent = `${ui.selectAValueForDetailsEvicted} ` + s.evicted + ` ${ui.keys2}`;
      document.querySelectorAll('[data-value]').forEach(
        (b) =>
          (b.onclick = () => {
            const [key, x] = s.items[+b.dataset.value];
            openDialog(
              esc(key),
              '<pre class="jsonView">' +
                esc(json(x.value)) +
                '</pre><div class="row">' +
                action('backInspect', ui.result, true) +
                '</div>',
              { backInspect: () => inspectStore(n.id) }
            );
          })
      );
      document
        .querySelectorAll('[data-erase]')
        .forEach(
          (b) => (b.onclick = () => mutate({ cmd: 'remove', key: s.items[+b.dataset.erase][0] }))
        );
    }
  }
  async function mutate(task) {
    try {
      await runWorker({ ...task, node: n.id });
      await inspectStore(n.id);
    } catch (e) {
      $('dbNote').textContent = e.message;
    }
  }
  document.querySelectorAll('[data-knob]').forEach(
    (el) =>
      (el.onchange = () => {
        checkpoint();
        const k = el.dataset.knob;
        n[k] = typeof n[k] === 'number' ? +el.value : el.value;
        if (n.failed > n.members) n.failed = n.members;
        appendRecord(n.id, 'CONFIG', k + ' = ' + n[k]);
        persistProject();
        $('undo').disabled = false;
        inspectStore(n.id);
      })
  );
  $('filterStore').oninput = draw;
  document
    .querySelectorAll('[data-inspect]')
    .forEach((b) => (b.onclick = () => inspectStore(+b.dataset.inspect, !$('logView').hidden)));
  $('skip').onclick = () => mutate({ cmd: 'step', seconds: 60 });
  $('offline').onclick = () => {
    checkpoint();
    n.offline = !n.offline;
    appendRecord(
      n.id,
      n.offline ? 'OFFLINE' : 'ONLINE',
      n.offline ? ui.serviceOffline : ui.serviceRestored,
      n.offline ? 'WARN' : 'INFO'
    );
    latest = null;
    closeDialog();
    commit(n.alias + (n.offline ? ` ${ui.offline3}` : ` ${ui.restored}`));
  };
  $('backMap').onclick = closeDialog;
  $('resetData').onclick = () => {
    if (!$('resetData').dataset.confirm) {
      $('resetData').textContent = ui.clearAndRebuild;
      $('resetData').dataset.confirm = '1';
      return;
    }
    mutate({ cmd: 'reset' });
  };
  $('dropNode').onclick = () => deleteInstance(n);
  if (isDb) {
    $('tableName').onchange = draw;
    $('statement').value = 'SELECT * FROM ' + datasets[levelId].table + ' LIMIT 5';
    $('executeSql').onclick = async () => {
      try {
        const result = await runWorker({ cmd: 'sql', node: n.id, sql: $('statement').value });
        selection.splice(0, selection.length, ...sqlViews[n.id]);
        $('tableName').innerHTML = selectOpts(
          selection.map((t) => t.name),
          $('tableName').value
        );
        draw();
        $('sqlOutput').textContent = json(result.responses[0].body);
      } catch (e) {
        $('sqlOutput').textContent = e.message;
      }
    };
  }
  draw();
}

function projects() {
  openDialog(
    ui.projects,
    projectRegistry
      .map(
        (p, i) =>
          '<button class="choice ' +
          (p === activeProject ? 'current' : '') +
          '" data-project="' +
          i +
          '">' +
          icon('box') +
          '<span>' +
          esc(projectTitle(p)) +
          '<small>' +
          (p.snapshot ? 'S3 + etcd' : datasets[p.domain || 0].table) +
          ' · ' +
          (p === activeProject ? ui.currentProject : ui.openProject) +
          '</small></span></button>'
      )
      .join('') +
      `<p>${ui.eachProjectIsStoredSeparatelyIn}</p><div class="projectForm"><input id="pName" maxlength="26" placeholder="${ui.newProjectName}"><select id="pDomain">` +
      selectOpts(
        datasets.map((d, i) => [i, d.table + ' · ' + levels[i].title]),
        0
      ) +
      '</select></div><div class="row">' +
      action('forkProject', ui.duplicateDesign) +
      action('createProject', ui.newProject, true) +
      `</div><p>${ui.copiesAndExportsIncludeCodeInputs}</p><div class="row">` +
      action('importDesign', ui.importAsNewProject) +
      action('exportDesign', ui.exportDesignJson) +
      '</div><input id="projectFile" type="file" accept=".json" hidden><p id="projectError" role="alert"></p>'
  );
  $('exportDesign').onclick = () => {
    const a = document.createElement('a');
    const data = json({ format: 'stackrush-1', title: projectTitle(activeProject), graph });
    a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
    a.download = 'StackRush-' + projectTitle(activeProject) + '.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  };
  $('importDesign').onclick = () => $('projectFile').click();
  $('projectFile').onchange = async (e) => {
    const file = e.target.files[0],
      error = $('projectError');
    if (!file) return;
    try {
      if (file.size > 4000000) throw Error(ui.designFileExceeds4Mb);
      const data = JSON.parse(await file.text());
      const imported = readDesign(data);
      if (!error.isConnected || !$('modal').open) return;
      const project = {
        id: String(Date.now()),
        title: String(data.title || ui.importedProject).slice(0, 26),
        domain: imported.domain,
      };
      projectRegistry.push(project);
      writeLocal('projectsV1', projectRegistry);
      writeLocal('project-' + project.id, imported);
      closeDialog();
      useProject(project);
      toast(ui.importedASeparateProjectReviewThe);
    } catch (err) {
      error.textContent = `${ui.importFailed} ` + err.message;
    }
    e.target.value = '';
  };
  document.querySelectorAll('[data-project]').forEach(
    (b) =>
      (b.onclick = () => {
        closeDialog();
        const p = projectRegistry[+b.dataset.project];
        if (p !== activeProject) useProject(p);
      })
  );
  function create(fork) {
    const domain = fork ? levelId : +$('pDomain').value;
    const project = {
      id: String(Date.now()),
      snapshot: fork && !!activeProject.snapshot,
      title:
        $('pName').value.trim() ||
        (fork
          ? projectTitle(activeProject) + ` ${ui.copy}`
          : levels[domain].title + ' ' + (projectRegistry.length + 1)),
      domain,
    };
    projectRegistry.push(project);
    writeLocal('projectsV1', projectRegistry);
    if (fork) writeLocal('project-' + project.id, graph);
    closeDialog();
    useProject(project);
  }
  $('createProject').onclick = () => create(false);
  $('forkProject').onclick = () => create(true);
}
function protoHelp() {
  openDialog(
    ui.gettingStarted,
    `<p><b>${ui.label1SendGetTwice}</b><br>${ui.defaultExampleFirstQueryMissesRedis}</p><p><b>${ui.label2WatchTheDataChange}</b><br>${ui.clickRedisServiceDataLogsTo}</p><p><b>${ui.label3BuildAnEndpoint}</b><br>${ui.clickApiEditEndpointLogicTo}</p><p>${ui.executeRequestJsonArrayInOrder}</p><p><b>${ui.label4FindABottleneck}</b><br>${ui.tryTheHotKeyDrillOn}</p><p><b>${ui.label5CompareCostAndReliability}</b><br>${ui.openCostAndPinTheEstimate}</p><div class="row">` +
      action('done', ui.start2, true) +
      '</div>',
    { done: closeDialog }
  );
}
function resetPrototype() {
  openDialog(
    ui.resetServiceData,
    `<p>${ui.clearCurrentProjectSServiceData}</p><div class="row">` +
      action('cancel', ui.cancel) +
      action('confirm', ui.resetData, true) +
      '</div>',
    {
      cancel: closeDialog,
      confirm: () => {
        window.belts?.reset();
        storeState = { time: 0, stores: {} };
        sqlViews = {};
        events = [];
        sessionLogs.delete(activeProject.id);
        window.economy?.forget();
        latest = null;
        writeLocal('state-' + activeProject.id, storeState);
        closeDialog();
        updatePrototype();
        toast(ui.serviceDataReset);
      },
    }
  );
}
const gameHandlers = Object.fromEntries(
  ['dashboard', 'levels', 'guide', 'settings', 'reset', 'code'].map((k) => [k, $(k).onclick])
);
let gameLevel = 0;
function switchApp(enabled) {
  if (!processing) window.belts?.reset();
  if (processing) return toast(ui.waitForThisRequestToFinish);
  if (!proto) gameLevel = levelId;
  playing = false;
  setMode(null);
  closeDialog();
  proto = enabled;
  document.body.classList.toggle('proto', proto);
  $('toProto').setAttribute('aria-pressed', String(proto));
  $('toGame').setAttribute('aria-pressed', String(!proto));
  save('appMode', proto ? 'proto' : 'game');
  $('incident').hidden = true;
  $('code').innerHTML = icon('code') + (proto ? ui.endpointLogic : ui.workbench);
  $('dashboard').innerHTML =
    icon('pulse') + '<span>' + (proto ? ui.serviceData2 : ui.metrics) + '</span>';
  $('dashboard').title = proto ? ui.serviceData2 : ui.metrics;
  $('reset').title = proto ? ui.resetServiceData : ui.resetArchitecture;
  $('levels').title = proto ? ui.switchOrCreatePrototypeProject : ui.switchLevel;
  shelf(true);
  if (proto) {
    $('levels').onclick = projects;
    $('guide').onclick = protoHelp;
    $('settings').onclick = () =>
      openDialog(
        ui.sandboxSettings,
        `<label class="row">${ui.sound}<input type="checkbox" id="fx" ` +
          (sound ? 'checked' : '') +
          `></label><label class="row">${ui.traceAnimation}<input type="checkbox" id="motion" ` +
          (motion ? 'checked' : '') +
          `></label><p>${ui.projectsAndSimulatedDataAreSaved}</p><div class="row">` +
          action('done', ui.done, true) +
          '</div>',
        {
          fx: toggleSound,
          motion: () => {
            motion = !motion;
            save('motion', motion);
            wires();
            protoReadings();
          },
          done: closeDialog,
        }
      );
    $('dashboard').onclick = () => inspectStore();
    $('code').onclick = () => editRoute();
    $('reset').onclick = resetPrototype;
    useProject(projectRegistry.find((p) => p.id === load('project', 'demo')) || projectRegistry[0]);
  } else {
    for (const [k, fn] of Object.entries(gameHandlers)) $(k).onclick = fn;
    initialize(gameLevel);
    window.refreshPractice?.();
  }
}
$('toProto').onclick = () => {
  if (!proto) switchApp(true);
  if (activeProject.exercise != null) useProject(projectRegistry.find((p) => p.exercise == null));
};
$('toGame').onclick = () => {
  if (proto) switchApp(false);
};
switchApp(load('appMode', 'proto') === 'proto');
resumeLanguageSwitch();

// A small, deliberately inspectable snapshot protocol. Publishing the head may
// fail after the immutable object has been written. That object remains visible.
function snapshotProject() {
  const a = initial(0);
  a.nodes[2] = { ...makeNode('s3', 2, 71, 30, datasets[0]), alias: 's3' };
  a.nodes[3] = { ...makeNode('etcd', 3, 71, 71, datasets[0]), alias: 'etcd' };
  a.nextId = 4;
  a.library = `const snapshots = {
  read(table) {
    const head = etcd.get("head/" + table);
    return head === null ? null : s3.getObject(head);
  },
  commit({ table, base, id, rows }) {
    const key = table + "/" + id;
    if (s3.getObject(key) !== null) return false;
    s3.putObject(key, { id, base, rows });
    // Publish the catalog after writing the object. A conflict can leave an unreferenced object.
    const previous = base == null ? null : table + "/" + base;
    return etcd.compareAndSwap("head/" + table, previous, key);
  }
};`;
  const first = { table: 'sales', base: null, id: 'v1', rows: [{ sku: 'pen', qty: 3 }] };
  const read = { table: 'sales' };
  a.routes = [
    {
      id: 1,
      api: 1,
      path: '/snapshot',
      method: 'PUT',
      source: `if (!req.table || !req.id || !Array.isArray(req.rows))
  return reply(400, "Missing table, id or rows");
if (!snapshots.commit(req))
  return reply(409, "Version conflict");
return reply(201, snapshots.read(req.table));`,
      input: json(first),
    },
    {
      id: 2,
      api: 1,
      path: '/snapshot',
      method: 'GET',
      source: 'return snapshots.read(req.table) ?? notFound();',
      input: json(read),
    },
  ];
  for (const r of a.routes) r.sample = r.input;
  a.libraries = {
    python: `def read_snapshot(table):
    head = etcd.get("head/" + table)
    return None if head is None else s3.getObject(head)

def commit_snapshot(data):
    table = data["table"]
    key = table + "/" + data["id"]
    if s3.getObject(key) is not None:
        return False
    base = data.get("base")
    s3.putObject(key, {"id": data["id"], "base": base, "rows": data["rows"]})
    previous = None if base is None else table + "/" + base
    return etcd.compareAndSwap("head/" + table, previous, key)`,
    java: `Object readSnapshot(String table) {
    var head = etcd.get("head/" + table);
    return head == null ? null : s3.getObject(head);
}
boolean commitSnapshot(Map<String,Object> data) {
    var table = data.get("table");
    var key = table + "/" + data.get("id");
    if (s3.getObject(key) != null) return false;
    var base = data.get("base");
    var item = new HashMap<String,Object>();
    item.put("id", data.get("id"));
    item.put("base", base);
    item.put("rows", data.get("rows"));
    s3.putObject(key, item);
    var previous = base == null ? null : table + "/" + base;
    return etcd.compareAndSwap("head/" + table, previous, key);
}`,
  };
  a.routes[0].variants = {
    python: `if not req.get("table") or not req.get("id") or not isinstance(req.get("rows"), list):
    return reply(400, "Missing table, id or rows")
if not commit_snapshot(req):
    return reply(409, "Version conflict")
return reply(201, read_snapshot(req["table"]))`,
    java: `if (req.get("table") == null || req.get("id") == null || req.get("rows") == null)
    return reply(400, "Missing table, id or rows");
if (!commitSnapshot(req)) return reply(409, "Version conflict");
return reply(201, readSnapshot(req.get("table")));`,
  };
  a.routes[1].variants = {
    python: `item = read_snapshot(req["table"])
return notFound() if item is None else item`,
    java: `var item = readSnapshot(req.get("table"));
return item == null ? notFound() : item;`,
  };
  const get = 'GET /snapshot',
    put = 'PUT /snapshot';
  const next = { ...first, id: 'v2', base: 'v1', rows: [{ sku: 'pen', qty: 2 }] };
  a.tests = [
    { route: get, input: read, status: 404 },
    { route: put, input: first, status: 201 },
    { route: put, input: next, status: 201 },
    { route: put, input: { ...next, id: 'v3', rows: [] }, status: 409 },
    {
      route: get,
      input: read,
      status: 200,
      body: { id: 'v2', base: 'v1', rows: next.rows },
      calls: ['etcd.get', 's3.getObject'],
    },
  ];
  return a;
}

function testStep(step, index) {
  const fail = (msg) => {
    throw Error(`${ui.step} ` + (index + 1) + ` ${ui.fragment4} ` + msg);
  };
  if (!step || typeof step !== 'object' || Array.isArray(step)) fail(ui.aJsonObjectIsRequired);
  const extra = Object.keys(step).filter(
    (k) =>
      ![
        'advance',
        'online',
        'offline',
        'api',
        'route',
        'input',
        'status',
        'body',
        'calls',
        'impair',
        'published',
      ].includes(k)
  );
  if (extra.length) fail(`${ui.unknownField2} ` + extra.join(', '));
  const result = {};
  if ('advance' in step) {
    if (!Number.isFinite(step.advance) || step.advance < 0) fail(ui.advanceRequiresANonNegativeNumber);
    result.advance = step.advance;
  }
  if ('offline' in step || 'online' in step) {
    if ('offline' in step && 'online' in step) fail(ui.changeServiceStateInTwoSeparate);
    const n = servicesFor().find((n) => n.alias === (step.offline ?? step.online));
    if (!n) fail(ui.serviceNotFound);
    result.down = 'offline' in step;
    result.fault = n.id;
  }
  if (!step.route) {
    if (
      !Object.keys(result).length ||
      ['status', 'body', 'calls', 'input', 'api', 'impair', 'published'].some((k) => k in step)
    )
      fail(ui.pleaseSpecifyRoute);
    return result;
  }
  const matches = graph.routes.filter(
    (r) => r.method + ' ' + r.path === step.route && (step.api == null || step.api === r.api)
  );
  if (!matches.length) fail(`${ui.endpointNotFound} ` + step.route);
  if (matches.length > 1) fail(ui.pleaseSpecifyTheApiIdUsing);
  const r = matches[0];
  if (!graph.edges.some(([a, b]) => a === 0 && b === r.api))
    fail(ui.clientIsDisconnectedFromApi + r.api);
  if (!step.input || typeof step.input !== 'object' || Array.isArray(step.input))
    fail(ui.inputRequiresAJsonObject);
  const statuses = [step.status].flat();
  if (!statuses.length || !statuses.every((n) => Number.isInteger(n) && n >= 100 && n < 600))
    fail(ui.pleaseFillInTheExpectedStatus);
  if ('impair' in step) {
    const instance = servicesFor().find((n) => n.alias === step.impair?.service);
    if (!instance || !['partition', 'slow', 'ack', 'loss'].includes(step.impair.kind))
      fail(ui.checkTheServiceAndKindFor);
    result.impair = { id: instance.id, kind: step.impair.kind };
  }
  if ('published' in step) {
    if (!Array.isArray(step.published)) fail(ui.publishedRequiresAMessageArray);
    result.inspectTopic = true;
  }
  const { source: handler, language, library } = languageJob(r, graph);
  return {
    ...result,
    handler,
    language,
    library,
    api: r.api,
    connected: servicesFor(r.api)
      .filter((s) => s.connected)
      .map((s) => s.id),
    input: step.input,
  };
}
function equalJSON(a, b) {
  if (a === b) return true;
  if (
    !a ||
    !b ||
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((k) => Object.hasOwn(b, k) && equalJSON(a[k], b[k]))
  );
}
$('tests').onclick = () => {
  studio(
    icon('check') + ` ${ui.tests}`,
    `
 <div class="caseTop"><span>${
   ui.executeSequentiallyInIsolatedReplicasWithout
 }</span><select id="baseline"><option value="empty">${ui.initialData}</option><option value="copy">${
      ui.currentData
    }</option></select></div>
 <details><summary>${ui.writingTestsRequestsFaultsAndAssertions}</summary><p>${
      ui.setRouteToTheMethodAnd
    }</p><p>${graph.routes
      .map((r) => esc(r.method + ' ' + r.path + ' · API #' + r.api))
      .join('　')}</p></details>
 <div class="caseGrid"><div><textarea id="caseCode" aria-label="${
   ui.scenarioSteps
 }" spellcheck="false"></textarea></div><div id="checksList"><p>${
      ui.clickRunToStepThroughReturn
    }</p></div></div>
 <div class="studiofoot"><span id="testStatus" role="status">${ui.max50Steps}</span>${action(
      'caseSave',
      ui.saveSteps
    )}${action('caseRun', ui.runTests, true)}</div>`
  );
  $('caseCode').value =
    '[\n  ' + (graph.tests || []).map((s) => JSON.stringify(s)).join(',\n  ') + '\n]';
  const status = $('testStatus'),
    list = $('checksList');
  const run = async (execute) => {
    try {
      status.className = '';
      list.textContent = '';
      const tests = JSON.parse($('caseCode').value);
      if (!Array.isArray(tests) || !tests.length || tests.length > 50)
        throw Error(ui.pleaseEnter1To50Steps);
      const steps = tests.map(testStep);
      if (!execute) {
        graph.tests = tests;
        persistProject();
        status.textContent = ui.saved;
        return;
      }
      status.textContent = ui.running;
      const copy = $('baseline').value === 'copy';
      const { responses, traces } = await runWorker({
        cmd: 'test',
        steps,
        state: copy ? storeState : { time: 0, stores: {} },
        services: servicesFor().map((n) => ({ ...n, offline: copy && n.offline })),
      });
      let passed = 0;
      list.innerHTML = tests
        .map((s, i) => {
          const out = responses[i],
            frames = traces.filter((t) => t.idx === i);
          const actual = {
            status: out.status,
            body: out.body,
            published: out.published,
            calls: frames.filter((t) => t.id != null).map((t) => t.name + '.' + t.op),
          };
          const mismatch = Object.keys(actual).filter(
            (k) =>
              k in s &&
              (k === 'status' ? ![s[k]].flat().includes(actual[k]) : !equalJSON(actual[k], s[k]))
          );
          if (!mismatch.length) passed++;
          const title =
            s.route || (s.advance != null ? `${ui.advance} ` + s.advance + 's' : ui.switchInstanceState);
          return (
            '<details ' +
            (mismatch.length ? 'open' : '') +
            '><summary><span class="' +
            (mismatch.length ? 'red' : 'green') +
            '">' +
            (mismatch.length ? ui.error : ui.pass) +
            '</span>　' +
            pad(i + 1) +
            ' · ' +
            esc(title) +
            (s.route ? ' · ' + out.status : '') +
            '</summary><pre>' +
            esc(
              (mismatch.length
                ? `${ui.mismatch} ` + mismatch.join(', ') + `\n${ui.expected} ` + json(s) + '\n'
                : '') +
                `${ui.actual} ` +
                json({ ...actual, error: out.error })
            ) +
            '</pre></details>'
          );
        })
        .join('');
      status.textContent = passed + ' / ' + tests.length + ` ${ui.passedSaveTheseStepsToReuse}`;
      status.className = passed === tests.length ? 'green' : 'yellow';
    } catch (e) {
      status.className = 'yellow';
      status.textContent = e.message;
    }
  };
  $('caseRun').onclick = () => run(true);
  $('caseSave').onclick = () => run(false);
};

// Import only design data. Rebuild node defaults locally, never load saved engine state.
function readDesign(data) {
  const check = (condition) => {
    if (!condition) throw Error(ui.validStackrushProjectFileRequired);
  };
  const g = data?.graph;
  check(data?.format === 'stackrush-1' && g && Number.isInteger(g.domain) && datasets[g.domain]);
  const d = datasets[g.domain],
    ids = new Map(),
    aliases = new Set(),
    routes = new Set();
  const validId = (x) => Number.isSafeInteger(x) && x > 0 && x < 1e9;
  const nodes = g.nodes.map((n) => {
    check(
      !ids.has(n.id) &&
        (n.id === 0
          ? n.type === 'user'
          : validId(n.id) &&
            typeof n.type === 'string' &&
            (n.type === 'api' || Object.hasOwn(adapters, n.type)))
    );
    check([n.x, n.y].every((v) => Number.isFinite(v) && v >= 0 && v <= 100));
    const out = makeNode(n.type, n.id, n.x, n.y, d);
    if (n.id && (n.servers != null || n.shards != null)) {
      const sql = isSql(n.type);
      const count = sql ? n.shards : n.servers;
      if (count != null && n.type !== 'etcd') trafficModel.resize(out, count);
    }
    if (n.type === 'redis' && n.routing != null)
      out.routing = redisRouting.create(trafficModel.sizeOf(out), n.routing).plan;
    ids.set(n.id, n.type);
    const kind = adapters[n.type];
    if (kind) {
      check((n.alias === kind || n.alias === kind + '_' + n.id) && !aliases.has(n.alias));
      aliases.add(n.alias);
      out.alias = n.alias;
      out.offline = !!n.offline;
      for (const [key, , values] of serviceOptions[n.type] || [])
        if (values.includes(n[key])) out[key] = n[key];
    }
    return out;
  });
  check(ids.get(0) === 'user');
  const origins = new Set();
  const edges = g.edges.map(([a, b]) => {
    check(
      ids.has(a) &&
        ids.has(b) &&
        (a === 0
          ? ids.get(b) === 'api'
          : ids.get(a) === 'api'
          ? adapters[ids.get(b)]
          : adapters[ids.get(a)] === 'redis' && adapters[ids.get(b)] === 'mysql' && !origins.has(a))
    );
    if (adapters[ids.get(a)] === 'redis') origins.add(a);
    return [a, b];
  });
  const handlers = g.routes.map((r) => {
    check(validId(r.id) && !routes.has(r.id) && ids.get(r.api) === 'api');
    check(
      ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method) &&
        typeof r.path === 'string' &&
        /^\/[^\s]{0,150}$/.test(r.path)
    );
    check(typeof r.source === 'string' && typeof r.input === 'string');
    routes.add(r.id);
    const out = {
      id: r.id,
      api: r.api,
      method: r.method,
      path: r.path,
      source: r.source,
      language: ['js', 'python', 'java'].includes(r.language) ? r.language : 'js',
      variants: Object.fromEntries(
        Object.keys(langNames)
          .filter((k) => typeof r.variants?.[k] === 'string')
          .map((k) => [k, r.variants[k]])
      ),
      input: r.input,
      sample: typeof r.sample === 'string' ? r.sample : r.input,
    };
    const c = r.recipe || r.lastTemplate;
    if (
      c &&
      typeof c.pattern === 'string' &&
      Object.hasOwn(recipes, c.pattern) &&
      typeof c.prefix === 'string' &&
      Number.isFinite(c.ttl) &&
      Number.isFinite(c.negativeTTL ?? 0) &&
      Number.isFinite(c.cooldown ?? 0) &&
      Number.isSafeInteger(c.limit ?? 5) &&
      typeof c.key === 'string' &&
      typeof c.value === 'string' &&
      /^[a-zA-Z_]\w*$/.test(c.key) &&
      (!patternServices[c.pattern].includes('mysql') || d.fields.includes(c.key)) &&
      Object.entries(c.clients || {}).every(
        ([kind, name]) => Object.hasOwn(apiDocs, kind) && aliases.has(name)
      ) &&
      (c === r.lastTemplate || recipeCode(c, d, out.language) === r.source)
    ) {
      if (c === r.lastTemplate) out.lastTemplate = c;
      else out.recipe = c;
    }
    return out;
  });
  check(handlers.length && nodes.every((n) => n.type !== 'api' || handlers.some((r) => r.api === n.id)));
  return {
    nodes,
    edges,
    routes: handlers,
    nextId: Math.max(...ids.keys()) + 1,
    domain: g.domain,
    library: typeof g.library === 'string' ? g.library : '',
    libraries: Object.fromEntries(
      ['python', 'java']
        .filter((k) => typeof g.libraries?.[k] === 'string')
        .map((k) => [k, g.libraries[k]])
    ),
    tests: Array.isArray(g.tests) ? g.tests : [],
  };
}
