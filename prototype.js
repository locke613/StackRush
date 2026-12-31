'use strict';
const projectRegistry = load('projectsV1', [{ id: 'demo', title: '短链接服务' }]);
if (!projectRegistry.some((p) => p.id === 'snapshots'))
  projectRegistry.push({ id: 'snapshots', title: '快照提交', domain: 0, snapshot: true });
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
    toast('本地存储不可用或已满，当前修改仅在本页保留');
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
  $('level').textContent = project.title;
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
      b.querySelector('.userload').textContent = 'JSON 请求';
      return;
    }
    const count = n.type === 'api' ? +(latest?.api === id) : frames.filter((t) => t.id === id).length;
    b.querySelector('.percent-badge').textContent = n.offline
      ? '离线'
      : count
      ? count + ' 次'
      : n.type === 'api'
      ? { python: 'Py', java: 'Java', js: 'JS' }[
          (endpoint().api === id ? endpoint() : graph.routes.find((r) => r.api === id))?.language || 'js'
        ]
      : '#' + id;
    b.classList.toggle('down', !!n.offline);
    b.title = (n.alias || 'API #' + id) + ' · ' + trafficModel.sizeOf(n) + ' 台机器 · 查看健康与日志';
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
  if (!pos) return toast('画布空间不足，先移除其他组件');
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
  commit(parts[type][0] + (loc && kind ? ' 已添加，请从 API 连线' : ' 已连接'));
}
function prototypeEdge(a, b) {
  const target = findNode(b);
  openDialog(
    '连接详情',
    '<p>' +
      esc(
        a
          ? adapters[findNode(a).type] === 'redis'
            ? '读穿缓存 · getOrLoad 未命中时向 ' + target.alias + ' 查询并回填。普通 get 不会查库。'
            : 'API #' + a + ' 可以使用 ' + target.alias + '。断开后，引用它的代码将报错。'
          : '用户可以请求 API #' + b + '。断开后，此 API 将不可达。'
      ) +
      '</p><div class="row">' +
      action('unlink', '断开连接') +
      action('done', '返回', true) +
      '</div>',
    {
      unlink: () => {
        checkpoint();
        graph.edges = graph.edges.filter((e) => e[0] !== a || e[1] !== b);
        latest = null;
        closeDialog();
        commit('连接已断开');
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
  if (n.type === 'api' && !graph.routes.some((r) => r.api !== n.id)) return toast('请保留一个 API 服务');
  checkpoint();
  graph.nodes = graph.nodes.filter((t) => t !== n);
  graph.edges = graph.edges.filter((e) => !e.includes(n.id));
  graph.routes = graph.routes.filter((r) => r.api !== n.id);
  latest = null;
  closeDialog();
  commit('已移除组件，可撤销');
}
function runWorker(task) {
  if (processing) return Promise.reject(Error('请等待上次执行完成'));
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
            ')();',
          ],
          { type: 'text/javascript' }
        )
      );
      worker = new Worker(url);
      URL.revokeObjectURL(url);
    }
    const timeout = setTimeout(
      () => abort('执行超时，本轮数据未保存'),
      task.language === 'python' || task.steps?.some((s) => s.language === 'python') ? 18000 : 6000
    );
    function abort(msg) {
      clearTimeout(timeout);
      worker.terminate();
      worker = null;
      reject(Error(msg));
    }
    worker.onerror = (e) => abort(e.message || '运行环境无法启动');
    worker.onmessage = ({ data }) => {
      clearTimeout(timeout);
      if (data.error) {
        if (task.cmd === 'sql') appendRecord(task.node, 'SQL', task.sql + ' · ' + data.error, 'ERROR');
        return reject(Error(data.error));
      }
      if (!proto || current !== graph || project !== activeProject) return reject(Error('项目已切换'));
      if (task.cmd === 'test') return resolve(data);
      storeState = data.state;
      sqlViews = data.views;
      for (const e of data.audit)
        if (e.idx == null) appendRecord(e.id, e.op, e.detail, e.level, { time: e.time });
      if (task.cmd === 'sql')
        appendRecord(task.node, 'SQL', task.sql + ' · ' + data.responses[0].body.length + ' 行结果');
      if (task.cmd === 'remove') appendRecord(task.node, 'DELETE', task.key + ' · 手动删除', 'WARN');
      if (task.cmd === 'reset') appendRecord(task.node, 'RESET', '实例数据已重置', 'WARN');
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
    throw Error('请输入 JSON 对象或数组，单次最多 50 个请求');
  return Array.from({ length: repeat }, () => list).flat();
}
async function sendRequest() {
  if (processing) return;
  try {
    const r = endpoint(),
      requests = reqList($('payload').value, +$('repeat').value);
    if (!graph.edges.some(([a, b]) => a === 0 && b === r.api)) throw Error('用户未连接到当前 API');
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
    $('statusLine').textContent = '未执行';
    $('calls').textContent = '检查请求参数和连线';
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
      ' ms 模拟'
    : '尚未发送';
  $('response').textContent = out ? out.error || json(out.body ?? null) : '发送一次请求，查看返回值。';
  $('calls').innerHTML = !out
    ? '<div class="empty">' +
      (activeProject.snapshot
        ? '先发 PUT 提交快照，再发 GET 查看当前版本。<br>运行场景测试，观察过期写入如何被拒绝。'
        : endpoint().recipe?.pattern === 'cache'
        ? '首次请求会查询数据库并写入缓存。<br>再发一次，看看哪些调用消失了。'
        : '发送请求后，这里会显示每次调用的参数和结果。') +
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
                  ? '触发熔断'
                  : '回源失败'
                : t.error
                ? t.error === '回源熔断中'
                  ? '熔断'
                  : '错误'
                : t.negative
                ? t.fill
                  ? '缓存空值'
                  : '负命中'
                : t.fill
                ? '回填'
                : t.origin
                ? t.hit
                  ? '回源'
                  : '无记录'
                : t.hit === undefined
                ? t.ms + ' ms'
                : t.hit
                ? '命中'
                : '未命中'
            }</small></button>`
        )
        .join('')
    : '<div class="empty">没有调用下游服务</div>';
  document
    .querySelectorAll('[data-call]')
    .forEach((b) => (b.onclick = () => historyView(latest, +b.dataset.call)));
  $('allCalls').textContent = '历史 ' + events.length + ' ›';
}
function studio(title, html) {
  openDialog(title, html);
  $('modal').classList.add('studio', 'lab');
  $('modal').scrollTop = 0;
}
function historyView(event = latest || events[0], focus = -1) {
  if (!event) return toast('先发送一个请求');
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
    '请求历史 · ' +
      esc(event.trace || '') +
      ' · ' +
      langNames[event.language || 'js'] +
      ' · 最近 100 次',
    `<div class="historyGrid"><div>${rows}</div><div><b>${esc(event.path)}</b><pre>${esc(
      json(event.input)
    )}</pre>${list}<pre>${esc(json(event.out))}</pre>${action('loadRequest', '载入请求')}</div></div>`
  );
  document
    .querySelectorAll('[data-event]')
    .forEach((b) => (b.onclick = () => historyView(events[+b.dataset.event])));
  $('loadRequest').onclick = () => {
    const r = graph.routes.find((r) => r.api === event.api && event.path === r.method + ' ' + r.path);
    if (!r) return toast('原接口已删除或更名');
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
    toast('虚拟时间已推进 ' + seconds + ' 秒');
  } catch (e) {
    toast(e.message);
  }
}
$('forward').onclick = () => advanceClock(60);
$('timeMore').onclick = () =>
  openDialog(
    '推进虚拟时间',
    '<p>空闲时计时暂停。每次调用和手动推进时间都会影响 TTL。</p><div class="row">' +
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
  cache: '旁路缓存 · API 查库并回填',
  through: '读穿缓存 · Redis 回源 MySQL',
  sql: '只查 SQL 数据库',
  write: '更新数据库并删除缓存',
  set: '将请求写入 Redis',
  limit: 'Redis 计数限流',
  event: '发布 Kafka 消息',
  object: '写入并读取 S3',
  cas: 'etcd 条件更新',
  custom: '自定义返回',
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
function parseIntent(text, d, c, requestFields) {
  const intent = text.trim().toLowerCase();
  if (!intent) throw Error('先输入一句需求');
  const pattern = [
    [/限流|rate limit/, 'limit'],
    [/kafka|消息/, 'event'],
    [/s3|对象存储/, 'object'],
    [/etcd|条件更新/, 'cas'],
    [/更新.*(库|sql)|删除缓存/, 'write'],
    [/仅查|只查|不缓存|不用缓存/, 'sql'],
    [/写入redis|写入 *redis|存入 *redis/, 'set'],
    [/读穿|回源|read.through/, 'through'],
    [/缓存|cache/, 'cache'],
  ].find(([re]) => re.test(intent))?.[1];
  if (!pattern) throw Error('未匹配本地规则。可尝试“按 ' + d.key + ' 缓存 ' + d.payload + ' 10 分钟”');
  const next = changePattern(c, pattern, d);
  const max = intent.match(/(\d+)\s*次/);
  if (max && pattern === 'limit') next.limit = +max[1];
  const hit = intent.match(/(\d+)\s*(小时|分钟|秒|hours?|minutes?|seconds?|h\b|m\b|s\b)/);
  if (hit) next.ttl = +hit[1] * (/小时|^h/.test(hit[2]) ? 3600 : /分钟|^m/.test(hit[2]) ? 60 : 1);
  const k = intent.match(/(?:按|使用|用|by )\s*([a-z_]\w*)/);
  const choices = patternServices[pattern].includes('mysql') ? d.fields : requestFields;
  if (k) {
    next.key = choices.find((f) => f.toLowerCase() === k[1]);
    if (!next.key) throw Error('未找到字段 ' + k[1] + '，请检查请求或表结构');
  }
  if (/整行|所有字段|整个|全部字段/.test(intent)) next.value = '*';
  else {
    const found = choices.find(
      (f) => intent.split(/[^a-z_0-9]+/).includes(f.toLowerCase()) && f !== next.key
    );
    if (found) next.value = found;
  }
  const pref = intent.match(/前缀\s*[为是]?\s*([a-z0-9_\-]+:?)/);
  if (pref) next.prefix = pref[1];
  if (/降级|回源/.test(intent)) next.fallback = !/不降级|不回源/.test(intent);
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
    return db ? (n?.origin ? '回源至 ' : '保存时自动连接 ') + esc(db.alias) : '请先连线 Redis → MySQL';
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
    icon('code') + ' 接口逻辑 · API #' + r.api,
    `
   ${logTabs('接口逻辑')}<div id="detailView"><div class="routeHead"><select id="verb">${selectOpts(
      ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      r.method
    )}</select><input id="path" placeholder="/links/:slug" aria-label="接口路径" value="${esc(
      r.path
    )}"><button id="apiWire">${icon('link', 15)}连接服务</button></div>
   <div class="builder">
    <section><div class="row"><b>逻辑模板</b><span class="sub">可选</span></div>
     <select id="pattern" aria-label="业务逻辑模板">${selectOpts(
       Object.entries(recipes),
       c.pattern
     )}</select>
     <div id="fields"></div>
     <details id="intents"><summary>用一句话填表 · 本地规则</summary>
       <textarea id="intent" placeholder="按 ${d.key} 缓存 ${d.payload} 10 分钟"></textarea>
       <button id="parse" class="secondary">解析为配置</button>
       <small>识别缓存、只查库、限流、Kafka、S3、etcd 等模板。请核对生成的逻辑。</small>
     </details>
     <div class="serviceList"><b>已连接服务</b><div>${
       connected
         .map(
           (t) =>
             `<button data-doc="${t.id}"><img src="${sprite(t.type)}">${esc(t.alias)}${
               t.offline ? ' · 离线' : ''
             }</button>`
         )
         .join('') || '无'
     }</div><div id="methodList"></div></div>
    </section>
    <section><div class="row"><select id="language" aria-label="编程语言">${selectOpts(
      Object.entries(langNames),
      language
    )}</select><small id="editorMode"></small></div>
     <textarea id="logic" aria-label="接口代码" spellcheck="false"></textarea>
     <div class="notes" id="languageHelp"></div>
     <details id="moduleEditor"><summary>共享模块 · 同语言的接口可用</summary>
       <p>这里的函数和对象在每次请求开始时定义。各接口只能使用自己的连线。保存后对当前项目中相同语言的接口生效。</p>
       <div id="moduleShelf"></div><textarea id="library" aria-label="项目共享代码" spellcheck="false" placeholder="function findUser(id) { return redis.get('user:' + id) }"></textarea>
     </details>
     <details><summary>函数与限制</summary><p>支持 reply(状态码, 内容)、redirectTo(url)、notFound()、now()、sleep(ms)。query 返回首行，all 返回数组，run 返回 changes。Redis 的 ttl 单位为秒。每个请求独立执行，跨请求数据请存入服务。无网络和 DOM。</p></details>
    </section>
   </div>
   <div class="studiofoot"><span id="feedback" role="status"></span>${
     !create && graph.routes.some((t) => t.api !== r.api) ? action('dropApi', '移除 API') : ''
   }${
      !create && graph.routes.filter((t) => t.api === r.api).length > 1
        ? action('dropRoute', '删除接口')
        : ''
    }${action('saveHandler', '保存')}${action('saveAndSend', '保存并发送', true)}</div></div>`
  );
  $('logic').value = code;
  $('library').value = libraries[language];
  bindLogs(r.api);
  function languageHelp() {
    moduleShelf(language);
    $('languageHelp').textContent = {
      js: '填写 async 函数体，req 是输入 JSON。可使用 await 和 console.log()。SQL 由 SQLite 执行。',
      python:
        '填写 Python 函数体。req 是字典，服务同步调用。用 print() 输出日志，删除键用 redis.delete()。Skulpt 支持部分 Python 3 和标准库。',
      java: '填写 Java 方法体，req.get("字段") 读取输入。支持 var、Map.of、List.of、分支、循环和 try/catch。用 System.out.println() 写日志。仅支持 Java 子集，未运行 JVM 或静态类型检查。',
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
        (line <= start ? '共享模块' : '接口') +
          '语法错误 · 第 ' +
          Math.max(1, line <= start ? line : line - start) +
          ' 行 · ' +
          e.message.split(' (')[0],
        true
      );
      return false;
    }
  }
  function reflect() {
    $('editorMode').textContent = generated ? '模板同步' : '手写代码';
    if (!validate()) return;
    const used = [...$('logic').value.matchAll(/\b(redis|mysql|s3|etcd|kafka|cdn)(?:_\d+)?(?=\.)/g)].map(
      (m) => m[0]
    );
    const missing = [...new Set(used)].filter(
      (k) => !connected.some((n) => n.alias === k || n.kind + '_' + n.id === k)
    );
    tell(
      missing.length
        ? '尚未连接 ' + missing.join('、') + '，调用时可能失败'
        : generated
        ? '修改左侧配置会同步生成代码'
        : '手写代码已保留，点击生成才会替换',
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
          ' 实例<select data-client="' +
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
         ? '<label>查找字段<select id="keyField">' + selectOpts(keys, c.key) + '</select></label>'
         : ''
     }
     ${
       showValue
         ? '<label>返回 / 缓存 Value<select id="valueField">' +
           selectOpts([...keys, ['*', c.pattern === 'set' ? '整个请求 JSON' : '整行 JSON']], c.value) +
           '</select></label>'
         : ''
     }
     ${
       ['sql', 'custom', 'event'].includes(c.pattern)
         ? ''
         : '<label>Key 前缀<input id="prefix" value="' + esc(c.prefix) + '" maxlength="80"></label>'
     }
     ${
       showTTL
         ? '<label>TTL（秒）<input id="ttl" type="number" min="1" max="31536000" value="' +
           c.ttl +
           '"></label>'
         : ''
     }
     ${
       c.pattern === 'limit'
         ? '<label>最多请求数<input type="number" min="1" id="limitCount" value="' +
           (c.limit ?? 5) +
           '"></label>'
         : ''
     }
     ${clientFields}
     ${
       c.pattern === 'through'
         ? numberField('空值 TTL（秒）', 'negativeTTL', c.negativeTTL ?? 10, 0, 31536000) +
           numberField('熔断（秒）', 'cooldown', c.cooldown ?? 2, 0, 31536000)
         : ''
     }
    </div>
    ${
      c.pattern === 'cache'
        ? '<label class="toggle"><input type="checkbox" id="fallback" ' +
          (c.fallback ? 'checked' : '') +
          '> Redis 出错时回源</label>'
        : ''
    }
    <div id="flow"></div><button data-small id="generate" class="secondary">用模板替换代码</button>`;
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
            ' → 未命中 → 缓存层查库并回填。连续失败 2 次熔断，填 0 关闭对应保护。<br>' +
            originHint(c, connected),
          cache: 'GET ' + esc(example) + '<br>未命中 → SQL → SET · ' + c.ttl + 's',
          write: 'UPDATE → DEL ' + esc(example),
          sql: 'SELECT · ' + esc(d.table),
          limit: '计数 → ' + c.ttl + ' 秒内最多 ' + c.limit + ' 次',
          set: 'SET ' + esc(example) + ' · ' + c.ttl + 's',
          custom: '直接返回输入 JSON',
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
      tell('TTL 需要在 1 到 31536000 秒之间', true);
      return false;
    }
    if (generated && c.pattern === 'limit' && (!Number.isSafeInteger(c.limit) || c.limit < 1)) {
      tell('请求数需要是正整数', true);
      return false;
    }
    const path = $('path').value.trim(),
      method = $('verb').value;
    if (!/^\/[^\s]{0,150}$/.test(path)) {
      tell('请输入以 / 开头的路径', true);
      return false;
    }
    if (
      graph.routes.some(
        (t) => t.id !== r.id && t.api === r.api && t.path === path && t.method === method
      )
    ) {
      tell('同一 API 的接口名称重复', true);
      return false;
    }
    let link;
    if (generated && c.pattern === 'through') {
      const n = connected.find((s) => s.alias === (c.clients.redis || 'redis'));
      if (!n || (!n.origin && !availableOrigin())) {
        tell('请先连线 API → Redis → MySQL', true);
        return false;
      }
      if ([c.negativeTTL, c.cooldown].some((v) => !(v >= 0 && v <= 31536000))) {
        tell('空值 TTL 和熔断秒数应在 0 到 31536000 之间', true);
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
    commit('接口逻辑已保存');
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
      commit('已删除接口，可撤销');
    };
  fields();
}
async function inspectStore(id, showLogs = false) {
  const services = servicesFor();
  if (!services.length) return toast('先添加一个服务');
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
        )}">${esc(t.alias)}${t.offline ? ' · 离线' : ''}</button>`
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
    icon('pulse') + ' 服务数据 · ' + esc(node.alias),
    `
   <div class="tabs storeTabs">${tabs}</div>${logTabs('实例数据')}<div id="detailView">
   <div class="labmetrics">${card('累计调用', s.calls, '含失败请求')}${card(
      isDb ? '总行数' : '当前键数',
      rows,
      isDb ? 'SQLite 内存库' : '实例独立存储'
    )}${card('读取命中', s.hits + s.misses ? pct(s.hits / (s.hits + s.misses)) : '—', '键读取')}${card(
      '实例状态',
      node.offline ? '离线' : '在线',
      node.connected ? '当前 API 已连接' : '当前 API 未连接'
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
       : '<b>数据浏览</b>'
   }
   <input id="filterStore" placeholder="筛选键或值" aria-label="筛选键或值">
   <button id="skip">时间 +60s</button><button id="offline" class="yellow">${
     node.offline ? '恢复在线' : '模拟离线'
   }</button>
   </div>
   ${knobs ? '<div class="storeTools">' + knobs + '</div>' : ''}
   <div id="storeRows"></div>
   ${
     isDb
       ? '<details><summary>表结构与索引</summary><pre id="schema"></pre></details><details id="sqlConsole"><summary>SQL 控制台 · SQLite 方言</summary><textarea id="statement" spellcheck="false"></textarea><button id="executeSql" class="secondary">执行单条 SQL</button><pre id="sqlOutput"></pre></details>'
       : ''
   }
   <div class="studiofoot"><span id="dbNote"></span>${action('dropNode', '移除组件')}${action(
      'resetData',
      '重置数据'
    )}${action('backMap', '返回画布', true)}</div></div>`
  );
  bindLogs(n.id, showLogs);
  const filter = (val) => json(val).toLowerCase().includes($('filterStore').value.toLowerCase());
  function draw() {
    if (isDb) {
      const t = selection.find((t) => t.name === $('tableName').value);
      const keys = Object.keys(t?.rows[0] || {});
      $('schema').textContent = t?.schema || '暂无表';
      $('storeRows').innerHTML = t?.rows.length
        ? tableHTML(
            keys.map(esc),
            t.rows.filter(filter).map((row) => keys.map((k) => esc(row[k] ?? 'NULL')))
          )
        : '<p>暂无记录，可使用 SQL 控制台插入数据。</p>';
      $('dbNote').textContent = '预览前 200 行 · 使用 SQL 查询其他记录';
    } else {
      $('storeRows').innerHTML = s.items.length
        ? tableHTML(
            ['Key', '类型', 'Value', 'TTL', '大小', '操作'],
            s.items
              .map(([key, x], i) => [key, x, i])
              .filter(filter)
              .map(([key, x, i]) => [
                esc(key),
                esc(x.kind),
                '<button class="cellValue" data-value="' +
                  i +
                  '">' +
                  esc(JSON.stringify(x.value)) +
                  '</button>',
                x.expires == null ? '∞' : Math.ceil((x.expires - storeState.time) / 1000) + 's',
                new TextEncoder().encode(JSON.stringify(x.value)).length + ' B',
                '<button class="red" data-erase="' + i + '">删除</button>',
              ])
          )
        : '<p>这个实例里还没有数据。用接口调用它的写入方法，再回来查看。</p>';
      $('dbNote').textContent = '点击 Value 展开详情 · 累计淘汰 ' + s.evicted + ' 个键';
      document.querySelectorAll('[data-value]').forEach(
        (b) =>
          (b.onclick = () => {
            const [key, x] = s.items[+b.dataset.value];
            openDialog(
              esc(key),
              '<pre class="jsonView">' +
                esc(json(x.value)) +
                '</pre><div class="row">' +
                action('backInspect', '返回数据', true) +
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
      n.offline ? '已模拟服务离线' : '服务已恢复',
      n.offline ? 'WARN' : 'INFO'
    );
    latest = null;
    closeDialog();
    commit(n.alias + (n.offline ? ' 已离线' : ' 已恢复'));
  };
  $('backMap').onclick = closeDialog;
  $('resetData').onclick = () => {
    if (!$('resetData').dataset.confirm) {
      $('resetData').textContent = '确认清空并重建';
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
    '原型项目',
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
          esc(p.title) +
          '<small>' +
          (p.snapshot ? 'S3 + etcd' : datasets[p.domain || 0].table) +
          ' · ' +
          (p === activeProject ? '当前项目' : '打开项目') +
          '</small></span></button>'
      )
      .join('') +
      '<p>每个项目独立保存在本机浏览器。请使用测试数据，避免输入密钥或客户信息。</p><div class="projectForm"><input id="pName" maxlength="26" placeholder="新项目名称"><select id="pDomain">' +
      selectOpts(
        datasets.map((d, i) => [i, d.table + ' · ' + levels[i].title]),
        0
      ) +
      '</select></div><div class="row">' +
      action('forkProject', '复制当前设计') +
      action('createProject', '新建项目', true) +
      '</div><p>复制或导出会包含接口代码、请求输入和测试步骤，请先检查敏感信息。服务数据及 SQL 控制台的改动不包含在内。</p><div class="row">' +
      action('importDesign', '导入为新项目') +
      action('exportDesign', '导出设计 JSON') +
      '</div><input id="projectFile" type="file" accept=".json" hidden><p id="projectError" role="alert"></p>'
  );
  $('exportDesign').onclick = () => {
    const a = document.createElement('a');
    const data = json({ format: 'stackrush-1', title: activeProject.title, graph });
    a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
    a.download = 'StackRush-' + activeProject.title + '.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  };
  $('importDesign').onclick = () => $('projectFile').click();
  $('projectFile').onchange = async (e) => {
    const file = e.target.files[0],
      error = $('projectError');
    if (!file) return;
    try {
      if (file.size > 4000000) throw Error('设计文件超过 4 MB');
      const data = JSON.parse(await file.text());
      const imported = readDesign(data);
      if (!error.isConnected || !$('modal').open) return;
      const project = {
        id: String(Date.now()),
        title: String(data.title || '导入项目').slice(0, 26),
        domain: imported.domain,
      };
      projectRegistry.push(project);
      writeLocal('projectsV1', projectRegistry);
      writeLocal('project-' + project.id, imported);
      closeDialog();
      useProject(project);
      toast('已导入独立项目，请先检查接口代码再执行');
    } catch (err) {
      error.textContent = '导入失败 · ' + err.message;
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
          ? activeProject.title + ' 副本'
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
    '第一次运行沙盘',
    '<p><b>1　连续发送两次 GET</b><br>默认示例先查 Redis。第一次未命中会查库并写回，第二次直接命中。点调用链可看参数和返回值。</p><p><b>2　观察数据如何变化</b><br>点 Redis →「服务数据与日志」看键值，推进 60 秒测试过期。切到 PUT 更新数据库并删除缓存，再发 GET 验证新值。</p><p><b>3　实现自己的接口</b><br>点 API →「编辑接口逻辑」选择模板或编写 JavaScript、Python、Java 代码。点击机器查看日志，通过请求编号追踪调用。包裹沿请求轨道发出，信封沿绿色轨道返回。连线允许访问服务，只有代码调用才会产生流量。点组件库可接入当前接口所属的 API。</p><p>请求 JSON 数组按顺序执行。各服务在本机模拟，SQL 使用 SQLite 方言。延迟为虚拟时间，流量挑战另有独立的估算模型。</p><p><b>4　进阶练习</b><br>点「热键演练」用隔离副本重放高流量。红色数据库可以下钻到机器与热键，点用户查看连续失败造成的流失。压测与故障支持自定义流量和回放。选择模拟面试可练习六种设计题。原理实验可复现旧读，并把参数生成三副本 KV 项目。</p><p><b>5　比较扩容与缓存策略</b><br>点顶部月费查看整套架构的估算，固定对照后增减机器。选择「故障演练」新建读穿缓存示例，再试缓存穿透或数据库分区。getOrLoad 是模拟缓存层提供的方法，未命中才从 Redis 连线的 MySQL 查库回填。</p><div class="row">' +
      action('done', '开始实验', true) +
      '</div>',
    { done: closeDialog }
  );
}
function resetPrototype() {
  openDialog(
    '重置服务数据',
    '<p>清空当前项目的服务数据与请求历史，数据库恢复到样本状态，虚拟时间归零。保留接口、连线和离线设置。此操作无法撤销。</p><div class="row">' +
      action('cancel', '取消') +
      action('confirm', '重置数据', true) +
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
        toast('服务数据已重置');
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
  if (processing) return toast('等待当前请求完成');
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
  $('code').innerHTML = icon('code') + (proto ? '接口逻辑' : '组件工作台');
  $('dashboard').innerHTML = icon('pulse') + '<span>' + (proto ? '服务数据' : '数据面板') + '</span>';
  $('dashboard').title = proto ? '服务数据' : '数据面板';
  $('reset').title = proto ? '重置服务数据' : '重置架构';
  $('levels').title = proto ? '切换或新建原型项目' : '切换关卡';
  shelf(true);
  if (proto) {
    $('levels').onclick = projects;
    $('guide').onclick = protoHelp;
    $('settings').onclick = () =>
      openDialog(
        '沙盘设置',
        '<label class="row">音效<input type="checkbox" id="fx" ' +
          (sound ? 'checked' : '') +
          '></label><label class="row">调用动画<input type="checkbox" id="motion" ' +
          (motion ? 'checked' : '') +
          '></label><p>项目和模拟数据仅保存在当前浏览器。刷新后请求历史会清空。</p><div class="row">' +
          action('done', '完成', true) +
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
    // 对象写完后再发布目录。版本冲突会留下未引用的对象。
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
    throw Error('第 ' + (index + 1) + ' 步 · ' + msg);
  };
  if (!step || typeof step !== 'object' || Array.isArray(step)) fail('需要一个 JSON 对象');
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
  if (extra.length) fail('未知字段 ' + extra.join(', '));
  const result = {};
  if ('advance' in step) {
    if (!Number.isFinite(step.advance) || step.advance < 0) fail('advance 需要非负秒数');
    result.advance = step.advance;
  }
  if ('offline' in step || 'online' in step) {
    if ('offline' in step && 'online' in step) fail('请分两步切换服务');
    const n = servicesFor().find((n) => n.alias === (step.offline ?? step.online));
    if (!n) fail('找不到指定的服务');
    result.down = 'offline' in step;
    result.fault = n.id;
  }
  if (!step.route) {
    if (
      !Object.keys(result).length ||
      ['status', 'body', 'calls', 'input', 'api', 'impair', 'published'].some((k) => k in step)
    )
      fail('请指定 route');
    return result;
  }
  const matches = graph.routes.filter(
    (r) => r.method + ' ' + r.path === step.route && (step.api == null || step.api === r.api)
  );
  if (!matches.length) fail('找不到接口 ' + step.route);
  if (matches.length > 1) fail('请用 api 指定 API 编号');
  const r = matches[0];
  if (!graph.edges.some(([a, b]) => a === 0 && b === r.api)) fail('用户未连接到 API #' + r.api);
  if (!step.input || typeof step.input !== 'object' || Array.isArray(step.input))
    fail('input 需要一个 JSON 对象');
  const statuses = [step.status].flat();
  if (!statuses.length || !statuses.every((n) => Number.isInteger(n) && n >= 100 && n < 600))
    fail('请填写期望的 status 或状态码数组');
  if ('impair' in step) {
    const instance = servicesFor().find((n) => n.alias === step.impair?.service);
    if (!instance || !['partition', 'slow', 'ack', 'loss'].includes(step.impair.kind))
      fail('检查单步故障的 service 和 kind');
    result.impair = { id: instance.id, kind: step.impair.kind };
  }
  if ('published' in step) {
    if (!Array.isArray(step.published)) fail('published 需要消息数组');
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
    icon('check') + ' 场景测试',
    `
 <div class="caseTop"><span>在隔离副本中依次执行，不影响画布上的数据。</span><select id="baseline"><option value="empty">从初始数据开始</option><option value="copy">从当前数据开始</option></select></div>
 <details><summary>编写步骤 · 请求、故障和断言</summary><p>route 填方法和路径，input 填请求对象，status 是期望状态码或允许的状态码数组。impair 可填 {&quot;service&quot;:&quot;kafka&quot;,&quot;kind&quot;:&quot;ack&quot;}，单步模拟确认丢失，另支持 partition、slow、loss。published 以 [{key,value}] 比较所有 Kafka 实例的 notifications 消息。可选 body 比较整个响应，calls 检查服务调用顺序。advance 先推进指定秒数，offline 或 online 可切换一个服务。初始数据使用原始样本和当前连线、实例设置，所有服务上线。</p><p>${graph.routes
   .map((r) => esc(r.method + ' ' + r.path + ' · API #' + r.api))
   .join('　')}</p></details>
 <div class="caseGrid"><div><textarea id="caseCode" aria-label="场景步骤" spellcheck="false"></textarea></div><div id="checksList"><p>点击运行，逐步检查返回值和调用顺序。</p></div></div>
 <div class="studiofoot"><span id="testStatus" role="status">最多 50 步</span>${action(
   'caseSave',
   '保存步骤'
 )}${action('caseRun', '运行测试', true)}</div>`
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
        throw Error('请填写 1 到 50 个步骤');
      const steps = tests.map(testStep);
      if (!execute) {
        graph.tests = tests;
        persistProject();
        status.textContent = '已保存';
        return;
      }
      status.textContent = '运行中…';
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
          const title = s.route || (s.advance != null ? '推进 ' + s.advance + 's' : '切换实例状态');
          return (
            '<details ' +
            (mismatch.length ? 'open' : '') +
            '><summary><span class="' +
            (mismatch.length ? 'red' : 'green') +
            '">' +
            (mismatch.length ? '失败' : '通过') +
            '</span>　' +
            pad(i + 1) +
            ' · ' +
            esc(title) +
            (s.route ? ' · ' + out.status : '') +
            '</summary><pre>' +
            esc(
              (mismatch.length ? '不匹配 ' + mismatch.join(', ') + '\n期望 ' + json(s) + '\n' : '') +
                '实际 ' +
                json({ ...actual, error: out.error })
            ) +
            '</pre></details>'
          );
        })
        .join('');
      status.textContent = passed + ' / ' + tests.length + ' 通过 · 点击保存可复用步骤';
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
    if (!condition) throw Error('需要有效的 StackRush 项目文件');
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
