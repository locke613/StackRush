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
    let source = ui.noSamplesFixedCostsOnly,
      traffic;
    if (!proto && report) {
      traffic = model.challenge(report);
      source = ui.trafficChallengeCurrentSecond;
    } else if (last) {
      if (last.batch) {
        traffic = model.manual(last.batch, opts.rps);
        source =
          `${ui.manualRequestLastBatch} ` + last.batch.length + ` ${ui.requestsAtTheConfiguredRps}`;
      } else {
        traffic = last.traffic;
        source = last.source;
      }
      if (last.revision !== window.belts.revision()) source = ui.designChangedUsingPreviousTrafficUntil;
    }
    return { ...model.estimate(graph, traffic, opts, config), source, traffic };
  }
  function refresh() {
    const bill = current(),
      btn = $('billing');
    btn.classList.toggle('over', bill.total > settings().budget);
    btn.title = bill.source + ' · ' + usd(bill.total) + ui.moCostDetailsAndFaultDrills;
    $('monthUSD').textContent = usd(bill.total, 0);
  }
  function benchmark(result) {
    const data = {
      config: result.config,
      traffic: model.benchmark(result),
      source:
        result.config.scenario === 'absent'
          ? ui.cachePenetrationReturning404OnTime
          : ui.recentLoadTestAverageTrafficOver,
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
      `${ui.clusterFixedCost} ` +
      usd(row.fixed + change) +
      ui.mo +
      (change ? ' (' + delta(change) + ')' : '') +
      ` ${ui.system}` +
      (bill.traffic ? `${ui.atCurrentTraffic} ` : `${ui.fixedCost} `) +
      usd(bill.total + change) +
      ui.mo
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
      ui.systemCostsUsdMonth,
      `<div id="ledger"></div>
    <details class="moneySettings"><summary>${ui.editRatesBudgetAndTraffic}</summary>
    <form id="prices"><div class="formgrid trio">
    ${number(ui.monthlyBudgetUsd, 'budget', 1e10)}${number(
        ui.hoursWithTrafficPerMonth,
        'hours',
        730
      )}${number(ui.totalStorageGb, 'storage', 1e9)}
    ${number(ui.storageUsdPerGbMonth, 'disk')}${number(ui.transferCostUsdGb, 'network')}${number(
        ui.fixedClusterManagementFee,
        'cluster'
      )}
    ${proto ? number(ui.rpsForManualRequests, 'rps', 1e7) : ''}
    ${prices.map((type) => number(parts[type][0] + ` ${ui.perServerMonth}`, type)).join('')}
    </div><button class="secondary" type="reset">${ui.restoreDefaultPrices}</button></form></details>
    <div class="notes">${ui.illustrativePricesOnlyServersAndClusters}${
        proto ? ui.transferEstimatedBasedOnSerializedSize : ui.transferEstimatedBasedOnStorageLayer
      }${ui.budgetIsForNotificationOnly}</div>
    <div class="studiofoot"><span id="billNote">${ui.changesSavedForThis}${
        proto ? ui.project : ui.level
      }</span>${action('pinBill', ui.pinEstimate)}${
        proto ? action('costBench', ui.loadTest) : ''
      }${action('drills', ui.faultDrills, true)}</div>`
    );
    function draw() {
      const b = current(),
        base = pinned.get(key()),
        total = b.total || 1;
      const diff = base
        ? `${ui.baseline} ` + usd(base.total) + ' · ' + delta(b.total - base.total)
        : `${ui.perHour} ` + usd(b.total / 730);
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
        [ui.cluster, b.compute, '#a38aff'],
        [ui.storage, b.storage, '#66d9f4'],
        [ui.calls, b.operations, '#f6c873'],
        [ui.transfer, b.network, '#49e1a7'],
      ];
      $('ledger').innerHTML = `<div class="row"><b>${b.source}${
        b.traffic ? ' · ' + fmt(b.traffic.rps) + ' RPS' : ''
      }</b>
       <span class="${b.total > opt.budget ? 'red' : 'green'}">${
        b.total > opt.budget ? `${ui.overBudget} ` : `${ui.remainingBudget} `
      }${usd(Math.abs(opt.budget - b.total))}</span></div>
       <div class="labmetrics">${tileStat(ui.estimatedMonthlyCost, usd(b.total), diff)}${tileStat(
        ui.fixedCosts,
        usd(b.fixed),
        b.rows.length +
          ` ${ui.clusters} ` +
          b.rows.reduce((sum, r) => sum + r.count, 0) +
          ` ${ui.servers5}`
      )}
       ${tileStat(
         ui.usage,
         usd(b.variable),
         fmt(b.gb) + ' GB · ' + opt.hours + ` ${ui.hours}`
       )}${tileStat(
        ui.per1MSuccesses,
        b.perMillion == null ? '—' : usd(b.perMillion, 3),
        b.traffic ? fmt(b.traffic.good) + ` ${ui.successSec}` : ui.waitingForTrafficSamples
      )}</div>
       <div class="costBar">${groups
         .map(([, v, c]) => '<i style="width:' + (100 * v) / total + '%;background:' + c + '"></i>')
         .join('')}</div>
       <div class="costLegend">${groups
         .map(([k, v, c]) => '<span style="color:' + c + '">' + k + '　' + usd(v) + '</span>')
         .join('')}</div>
       ${tableHTML(
         [
           ui.cluster,
           ui.countUnitPrice,
           ui.fixedInclFees,
           ui.callsSec,
           ui.usd1M,
           ui.callCost,
           ui.subtotal,
         ],
         rows
       )}
       <small>${ui.plusStorage} ${fmt(opt.storage)} GB × ${usd(opt.disk, 3)}${ui.transfer2} ${fmt(
        b.gb
      )} GB × ${usd(opt.network, 3)}${ui.eachClusterIncludes} ${usd(opt.cluster)} ${
        ui.inManagementFees
      }</small>`;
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
      $('billNote').textContent = ui.currentEstimateLockedCompareAfterAdjusting;
    };
    $('drills').onclick = drills;
    if (proto) $('costBench').onclick = benchmarkForm;
  }

  const scenes = {
    normal: [ui.warmCacheBaseline, ui.read6ValidKeysRepeatedlyTo],
    absent: [ui.cachePenetration, ui.repeatedlyQueryANonExistentKey],
    outage: [ui.cacheFlushDbPartition, ui.clearCacheAtSecond2Simultaneously],
    storm: [ui.massExpirySlowSql, ui.clearCacheEverySecondToSimulate],
    spike: [ui.trafficSpikeColdStart, ui.clearCacheAtSecond2Traffic],
  };
  function example() {
    if (processing) return;
    const p = { id: 'origin' + Date.now(), domain: 0, title: ui.readThroughCache };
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
    toast(ui.newIndependentProjectCreatedCompareTwo, true);
  }
  function drills() {
    const routes = proto ? graph.routes.filter((r) => r.method === 'GET') : [];
    const usable = routes.length > 0;
    arenaPage(
      ui.faultDrillsCacheAndDatabase,
      `<div class="benchLayout"><section>
    <h3>${ui.chooseAScenario}</h3>
    ${Object.entries(scenes)
      .map(
        ([id, [title, text]]) =>
          `<button data-drill="${id}" class="drill"><b>${title}</b><small>${text}</small></button>`
      )
      .join('')}
   </section><section><div class="panel"><h3>${ui.isolatedCopy6Seconds}</h3>
   ${
     usable
       ? `<div class="formgrid">${selectField(
           ui.readEndpoint,
           'drillRoute',
           routes.map((r) => [r.id, '#' + r.api + ' ' + r.path]),
           routes.includes(endpoint()) ? endpoint().id : routes[0].id
         )}${numberField(ui.requestsSec, 'drillRps', 1200, 1, 100000)}</div>
   <p id="drillPlan"></p><div id="drillStatus" role="status"></div>${action(
     'runDrill',
     ui.runDrill,
     true
   )}`
       : `<p>${ui.createAGetEndpointInThe}</p>`
   }
   </div><div class="panel" style="margin-top:16px"><h3>API → Redis → MySQL</h3>
   <p>${ui.readThroughExamplesCompleteQueryRefill}</p>
   ${action(
     'exampleOrigin',
     ui.createReadThroughExample
   )}</div></section></div><div class="studiofoot"><span>${
        ui.operationsAffectOnlyLoadTestReplicas
      }</span>${action('backLedger', ui.systemCosts)}</div>`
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
        (cache?.alias || ui.missingRedis) +
        ' / ' +
        (db?.alias || ui.missingSql) +
        ui.requestsUseSampleKeys +
        (compare ? ui.aSecondRunDisablesNegativeCaching : ui.useCurrentEndpointCodeToFix);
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
        msg.textContent = ui.pleaseCheckTheJsonInputFor;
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
      msg.textContent = ui.simulatingRequestsAndQueues;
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
        if (t.error === ui.circuitOpen) blocked += weight;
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
        ? `<div class="notes">${ui.redisHit} ${pct(hit / (hit + miss))} ${ui.missed} ${fmt(
            miss
          )}/s · SQL ${fmt(sqlRate(result))}${ui.sCacheFills} ${fmt(fill)}${ui.sNegativeHits} ${fmt(
            negative
          )}${ui.sCircuitOpen} ${fmt(blocked)}/s</div>`
        : '';
    return (
      (result.config.scenario === 'absent'
        ? `<div class="notes">${ui.inThisSessionOnlyNonTimeout}</div>`
        : '') +
      info +
      (base
        ? `<div class="compareOrigin">${ui.protectionOffCurrentCodeSql} ${fmt(base.sql)} → ${fmt(
            sqlRate(result)
          )}/s　P95 ${metric(base.p95)} → ${metric(result.p95)} ${ui.msSuccess} ${metric(
            base.success
          )}% → ${metric(result.success)}${ui.monthlyDelta} ${delta(
            result.bill.total - base.total
          )}</div>`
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
    machineCost: (n) => {
      const opt = settings();
      const rate = model.price(n, readings.get(key())?.config, opt).machine;
      return usd(rate * trafficModel.sizeOf(n) + opt.cluster) + ui.mo;
    },
    spannerCost: (n) =>
      usd(model.price(n, {}, settings()).machine * trafficModel.sizeOf(n) + settings().cluster) + ui.mo,
    forget: () => readings.delete(key()),
    manual: (batch) => measure({ batch, config: readings.get(key())?.config }),
    estimateFor: (design, traffic, config) => model.estimate(design, traffic, settings(), config),
    control: (result) => model.estimate(graph, model.benchmark(result), settings(), result.config),
  };
})();
