'use strict';
window.economy = (() => {
  const model = billingModel;
  const usd = (v, d = 2) =>
    '$' + v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  const delta = (v) => (v >= 0 ? '+' : '−') + usd(Math.abs(v));
  const key = () => (proto ? 'project-' + ident() : 'wave-' + levelId);
  const options = new Map(),
    readings = new Map(),
    pinned = new Map();
  function settings() {
    if (!options.has(key()))
      options.set(key(), { ...model.defaults, ...localProjectData('rates-' + key(), {}) });
    return options.get(key());
  }
  function measure(data) {
    readings.set(key(), { ...data, revision: window.belts.revision() });
    refresh();
  }
  function current(opts = settings()) {
    const last = readings.get(key());
    const config = last?.config || {};
    let source = '尚无流量样本 · 仅常驻费用',
      traffic;
    if (!proto && report) {
      traffic = model.challenge(report);
      source = '流量挑战 · 当前秒';
    } else if (last) {
      if (last.batch) {
        traffic = model.manual(last.batch, opts.rps);
        source = '手动请求 · 最近一批 ' + last.batch.length + ' 条，按设定 RPS 外推';
      } else {
        traffic = last.traffic;
        source = last.source;
      }
      if (last.revision !== window.belts.revision())
        source = '设计已更改 · 暂按上次流量估算，请重新采样';
    }
    return { ...model.estimate(graph, traffic, opts, config), source, traffic };
  }
  function refresh() {
    const bill = current(),
      btn = $('billing');
    btn.classList.toggle('over', bill.total > settings().budget);
    btn.title = bill.source + ' · ' + usd(bill.total) + '/月 · 查看明细和故障演练';
    $('monthUSD').textContent = usd(bill.total, 0);
  }
  function benchmark(result) {
    const data = {
      config: result.config,
      traffic: model.benchmark(result),
      source:
        result.config.scenario === 'absent'
          ? '缓存穿透 · 按时返回 404 视为成功'
          : '最近压测 · 6 秒平均流量',
    };
    measure(data);
    result.bill = current();
  }
  function preview(node, next) {
    const bill = current(),
      row = bill.rows.find((r) => r.id === node.id);
    if (!row) return '';
    const change = (next - row.count) * row.machine;
    return (
      '本集群常驻 ' +
      usd(row.fixed + change) +
      '/月' +
      (change ? '（' + delta(change) + '）' : '') +
      ' · 全系统' +
      (bill.traffic ? '同流量估算 ' : '常驻 ') +
      usd(bill.total + change) +
      '/月'
    );
  }
  function open() {
    const opt = settings(),
      prices = [...new Set(current().rows.map((r) => r.type))];
    const number = (label, k, max = 1000000) =>
      numberField(label, 'fee-' + k, opt[k] ?? opt.machines[k] ?? model.rates[k][0], 0, max).replace(
        'type="number"',
        'type="number" step="any"'
      );
    arenaPage(
      '系统费用 · USD / 月',
      `<div id="ledger"></div>
    <details class="moneySettings"><summary>修改费率、预算与流量假设</summary>
    <form id="prices"><div class="formgrid trio">
    ${number('月预算 USD', 'budget', 1e10)}${number('每月有流量的小时数', 'hours', 730)}${number(
        '总存储量 GB',
        'storage',
        1e9
      )}
    ${number('存储 USD / GB·月', 'disk')}${number('传输 USD / GB', 'network')}${number(
        '每集群固定管理费',
        'cluster'
      )}
    ${proto ? number('手动请求外推 RPS', 'rps', 1e7) : ''}
    ${prices.map((type) => number(parts[type][0] + ' 单机月价', type)).join('')}
    </div><button class="secondary" type="reset">恢复默认费率</button></form></details>
    <div class="notes">教学模拟价，非云厂商报价。机器和集群按整月计费，含离线、空闲和未连接的实例。压测中的 API、Redis、SQL 单机价按并行槽相对默认值折算。调用与传输按平均速率乘活跃时长，计入失败请求。存储量由你填写。${
      proto ? '传输按请求和返回的序列化大小估算，不含缓存内部回填。' : '传输按存储层数据吞吐估算。'
    }预算仅用于提醒。</div>
    <div class="studiofoot"><span id="billNote">修改自动保存到当前${
      proto ? '项目' : '关卡'
    }</span>${action('pinBill', '固定对照')}${proto ? action('costBench', '接口压测') : ''}${action(
        'drills',
        '故障演练',
        true
      )}</div>`
    );
    function draw() {
      const b = current(),
        base = pinned.get(key()),
        total = b.total || 1;
      const diff = base
        ? '对照 ' + usd(base.total) + ' · ' + delta(b.total - base.total)
        : '每小时 ' + usd(b.total / 730);
      const rows = b.rows.map((r) => {
        const n = findNode(r.id);
        return [
          esc(n.alias || parts[n.type][0]) + ' #' + r.id,
          r.count + ' × ' + usd(r.machine),
          usd(r.fixed),
          nfmt(r.rate),
          usd(r.unit, 3),
          usd(r.variable),
          '<b>' + usd(r.total) + '</b>',
        ];
      });
      const groups = [
        ['集群', b.compute, '#a38aff'],
        ['存储', b.storage, '#66d9f4'],
        ['调用', b.operations, '#f6c873'],
        ['传输', b.network, '#49e1a7'],
      ];
      $('ledger').innerHTML = `<div class="row"><b>${b.source}${
        b.traffic ? ' · ' + fmt(b.traffic.rps) + ' RPS' : ''
      }</b>
       <span class="${b.total > opt.budget ? 'red' : 'green'}">${
        b.total > opt.budget ? '超预算 ' : '剩余预算 '
      }${usd(Math.abs(opt.budget - b.total))}</span></div>
       <div class="labmetrics">${tileStat('全系统月估算', usd(b.total), diff)}${tileStat(
        '常驻费用',
        usd(b.fixed),
        b.rows.length + ' 集群 · ' + b.rows.reduce((sum, r) => sum + r.count, 0) + ' 台'
      )}
       ${tileStat('流量费用', usd(b.variable), fmt(b.gb) + ' GB · ' + opt.hours + ' 小时')}${tileStat(
        '每百万成功请求',
        b.perMillion == null ? '—' : usd(b.perMillion, 3),
        b.traffic ? fmt(b.traffic.good) + ' 成功 / 秒' : '等待流量样本'
      )}</div>
       <div class="costBar">${groups
         .map(([, v, c]) => '<i style="width:' + (100 * v) / total + '%;background:' + c + '"></i>')
         .join('')}</div>
       <div class="costLegend">${groups
         .map(([k, v, c]) => '<span style="color:' + c + '">' + k + '　' + usd(v) + '</span>')
         .join('')}</div>
       ${tableHTML(
         ['集群', '台数 × 单价', '常驻含管理费', '调用/s', '单价/百万', '调用费', '小计'],
         rows
       )}
       <small>另计共享存储 ${fmt(opt.storage)} GB × ${usd(opt.disk, 3)}，传输 ${fmt(b.gb)} GB × ${usd(
        opt.network,
        3
      )}。每个集群含 ${usd(opt.cluster)} 管理费。</small>`;
    }
    draw();
    function saveRates() {
      writeLocal('rates-' + key(), opt);
      draw();
      refresh();
    }
    $('prices').onsubmit = (e) => e.preventDefault();
    $('prices').oninput = () => {
      for (const el of $('prices').querySelectorAll('input'))
        if (el.validity.valid) {
          const k = el.id.slice(4);
          if (prices.includes(k)) opt.machines = { ...opt.machines, [k]: +el.value };
          else opt[k] = +el.value;
        }
      saveRates();
    };
    $('prices').onreset = (e) => {
      e.preventDefault();
      Object.assign(opt, model.defaults);
      saveRates();
      open();
    };
    $('pinBill').onclick = () => {
      pinned.set(key(), current());
      draw();
      $('billNote').textContent = '已固定当前估算，可调整架构后对比';
    };
    $('drills').onclick = drills;
    if (proto) $('costBench').onclick = benchmarkForm;
  }

  const scenes = {
    normal: ['热读基线', '重复读取 6 个有效键，观察首轮回填后数据库流量的变化。'],
    absent: [
      '缓存穿透',
      '反复查询同一不存在的键。本场景以按时返回 404 为成功。比较负缓存前后的 SQL 调用量。',
    ],
    outage: [
      '清缓存 + 数据库分区',
      '第 2 秒清空缓存，同时切断数据库 2 秒。观察回源失败、熔断与恢复探测。',
    ],
    storm: [
      '缓存雪崩 + 慢查询',
      '每秒清空缓存，模拟一批键同时失效。第 2 至 4 秒数据库额外延迟 180 ms，观察连接池排队。',
    ],
    spike: ['流量突增 + 冷启动', '第 2 秒清空缓存，连续 2 秒流量翻四倍。观察单个分片和尾延迟。'],
  };
  function example() {
    if (processing) return;
    const p = { id: 'origin' + Date.now(), domain: 0, title: '读穿缓存实验' };
    const g = newPrototype(0),
      r = g.routes[0];
    g.edges.push([2, 3]);
    r.recipe = { ...r.recipe, pattern: 'through', negativeTTL: 10, cooldown: 2 };
    r.source = recipeCode(r.recipe, datasets[0]);
    // Cache downtime now fails closed, unlike the default cache-aside template.
    const down = g.tests.find((t) => t.offline === 'redis');
    down.status = 500;
    delete down.body;
    projectRegistry.push(p);
    writeLocal('projectsV1', projectRegistry);
    writeLocal('project-' + p.id, g);
    if (!proto) switchApp(true);
    useProject(p);
    closeDialog();
    toast('已新建独立项目 · 连发两次 GET 对比查库与命中', true);
  }
  function drills() {
    const routes = proto ? graph.routes.filter((r) => r.method === 'GET') : [];
    const usable = routes.length > 0;
    arenaPage(
      '故障演练 · 缓存与数据库',
      `<div class="benchLayout"><section>
    <h3>选择一组故障</h3>
    ${Object.entries(scenes)
      .map(
        ([id, [title, text]]) =>
          `<button data-drill="${id}" class="drill"><b>${title}</b><small>${text}</small></button>`
      )
      .join('')}
   </section><section><div class="panel"><h3>隔离副本 · 6 秒</h3>
   ${
     usable
       ? `<div class="formgrid">${selectField(
           '读取接口',
           'drillRoute',
           routes.map((r) => [r.id, '#' + r.api + ' ' + r.path]),
           routes.includes(endpoint()) ? endpoint().id : routes[0].id
         )}${numberField('请求 / 秒', 'drillRps', 1200, 1, 100000)}</div>
   <p id="drillPlan"></p><div id="drillStatus" role="status"></div>${action(
     'runDrill',
     '执行演练',
     true
   )}`
       : '<p>请在原型沙盘创建 GET 接口，或使用下方示例。</p>'
   }
   </div><div class="panel" style="margin-top:16px"><h3>API → Redis → MySQL</h3>
   <p>读穿示例会在缓存层完成查询、回填和熔断。可修改接口代码与 TTL，再回来对比。原项目和数据会保留。</p>
   ${action(
     'exampleOrigin',
     '新建读穿缓存示例'
   )}</div></section></div><div class="studiofoot"><span>操作仅影响压测副本，示例另存为新项目。</span>${action(
        'backLedger',
        '系统费用'
      )}</div>`
    );
    $('exampleOrigin').onclick = example;
    $('backLedger').onclick = open;
    let scenario = 'outage';
    const buttons = [...document.querySelectorAll('[data-drill]')];
    function plan() {
      buttons.forEach((btn) => btn.setAttribute('aria-pressed', scenario === btn.dataset.drill));
      if (!usable) return;
      const route = routes.find((r) => r.id === +$('drillRoute').value);
      const cache =
        servicesFor(route.api).find(
          (s) =>
            s.connected &&
            s.kind === 'redis' &&
            (!route.recipe || s.alias === (route.recipe.clients?.redis || 'redis'))
        ) || servicesFor(route.api).find((s) => s.connected && s.kind === 'redis');
      const db =
        route.recipe?.pattern === 'through'
          ? findNode(cache?.origin)
          : servicesFor(route.api).find(
              (s) =>
                s.connected &&
                s.kind === 'mysql' &&
                (!route.recipe?.clients?.mysql || route.recipe.clients.mysql === s.alias)
            ) || findNode(cache?.origin);
      const compare =
        route.recipe?.pattern === 'through' &&
        route.source === recipeCode(route.recipe, datasets[levelId], route.language || 'js');
      $('drillPlan').textContent =
        scenes[scenario][0] +
        ' · ' +
        (cache?.alias || '缺少 Redis') +
        ' / ' +
        (db?.alias || '缺少 SQL') +
        '。按数据集主键生成请求。' +
        (compare ? '同时运行关闭负缓存与熔断的对照组。' : '使用当前接口代码，可在结果页固定基准。');
      $('runDrill').disabled = !cache || !db;
      return { route, cache, db, compare };
    }
    for (const b of buttons)
      b.onclick = () => {
        scenario = b.dataset.drill;
        plan();
      };
    plan();
    if (!usable) return;
    $('drillRoute').onchange = plan;
    $('runDrill').onclick = async () => {
      if (processing || !$('drillRps').reportValidity()) return;
      const { route, cache, db, compare } = plan(),
        msg = $('drillStatus');
      const d = datasets[levelId],
        input = reqListSafe(route);
      if (!input) {
        msg.textContent = '请先检查接口的 JSON 输入';
        return;
      }
      const cfg = {
        ...defaultBench(),
        route: route.id,
        shape: 'same',
        rps: +$('drillRps').value,
        target: db.id,
        scenario,
        fixedInput: d.rows.slice(0, 6).map((row) => ({ ...input, [d.key]: row[d.key] })),
      };
      const flush = { fault: 'flush', target: cache.id, begin: 2, end: 3 };
      if (scenario === 'absent') cfg.fixedInput = { ...input, [d.key]: '__missing_key__' };
      if (scenario === 'outage') Object.assign(cfg, { fault: 'partition', extra: [flush] });
      if (scenario === 'storm') Object.assign(cfg, { shape: 'cold', fault: 'slow' });
      if (scenario === 'spike') Object.assign(cfg, { shape: 'burst', ...flush });
      msg.textContent = '正在模拟请求和队列…';
      try {
        const control = compare ? await runBenchmark(cfg, null, true) : null;
        const result = await runBenchmark(cfg);
        if (control)
          result.control = {
            sql: sqlRate(control),
            p95: control.p95,
            total: control.bill.total,
            success: control.success,
          };
        (arenaStats[ident()] ||= {}).last = result;
        if (msg.isConnected && $('modal').open) benchmarkReport(result);
      } catch (err) {
        msg.textContent = err.message;
      }
    };
  }
  function reqListSafe(r) {
    try {
      return reqList(r.input, 1)[0];
    } catch {
      return null;
    }
  }
  function sqlRate(result) {
    return result.pools.filter((p) => p.kind === 'mysql').reduce((sum, p) => sum + p.calls / 6, 0);
  }
  function summary(result) {
    let fill = 0,
      hit = 0,
      miss = 0,
      negative = 0,
      blocked = 0;
    for (const s of result.samples)
      for (const op of s.path) {
        const t = op.call,
          weight = (op.visits || 0) / 6;
        if (!t) continue;
        if (t.fill) fill += weight;
        if (t.negative && t.hit) negative += weight;
        if (t.error === '回源熔断中') blocked += weight;
        if (
          t.op === 'get' &&
          t.hit != null &&
          result.pools.find((p) => p.id === t.id)?.kind === 'redis'
        ) {
          if (t.hit) hit += weight;
          else miss += weight;
        }
      }
    const base = result.control;
    const info =
      hit + miss
        ? `<div class="notes">Redis 命中 ${pct(hit / (hit + miss))} · 未命中 ${fmt(miss)}/s · SQL ${fmt(
            sqlRate(result)
          )}/s · 读穿回填 ${fmt(fill)}/s · 负命中 ${fmt(negative)}/s · 熔断拦截 ${fmt(blocked)}/s</div>`
        : '';
    return (
      (result.config.scenario === 'absent'
        ? '<div class="notes">本场仅将未超时的 404 计为正确响应，超时或其他状态均算失败。</div>'
        : '') +
      info +
      (base
        ? `<div class="compareOrigin">关闭负缓存和熔断 → 当前代码　SQL ${fmt(base.sql)} → ${fmt(
            sqlRate(result)
          )}/s　P95 ${metric(base.p95)} → ${metric(result.p95)} ms　成功率 ${metric(
            base.success
          )}% → ${metric(result.success)}%　月费 ${delta(result.bill.total - base.total)}</div>`
        : '')
    );
  }
  $('billing').onclick = open;
  refresh();
  return {
    refresh,
    benchmark,
    preview,
    open,
    drills,
    summary,
    usd,
    delta,
    scenes,
    forget: () => readings.delete(key()),
    manual: (batch) => measure({ batch, config: readings.get(key())?.config }),
    control: (result) => model.estimate(graph, model.benchmark(result), settings(), result.config),
  };
})();
