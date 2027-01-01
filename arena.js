'use strict';
const arenaStats = {};
const defaultBench = () => ({
  route: endpoint().id,
  second: graph.routes.find((t) => t.id !== endpoint().id)?.id,
  shape: 'hot',
  rps: 4000,
  target: servicesFor()[0]?.id || 0,
  fault: 'none',
  begin: 2,
  end: 4,
  bandwidth: 1000,
  cpu: 8,
  pool: 32,
  cacheSlots: 24,
  timeout: 500,
  current: false,
});
const ident = () => activeProject.id;
const examActive = () => proto && activeProject?.exercise != null;
let attempt = null;
function keepAttempt() {
  if (!attempt) return;
  writeLocal('attempt-' + attempt.project, attempt);
}
function arenaPage(title, content) {
  studio(icon('pulse') + title, '<div class="arena">' + content + '</div>');
}
function nfmt(n) {
  return n.toLocaleString('en-US', { maximumFractionDigits: 3 });
}
const tileStat = (label, v, hint) => card(label, esc(v), esc(hint || ''));
function selectField(label, id, list, value) {
  return '<label>' + label + '<select id="' + id + '">' + selectOpts(list, value) + '</select></label>';
}
function numberField(label, id, value, min, max) {
  return (
    '<label>' +
    label +
    '<input id="' +
    id +
    '" value="' +
    value +
    '" type="number" min="' +
    min +
    '" max="' +
    max +
    '" required></label>'
  );
}
function benchmarkForm() {
  const cache = (arenaStats[ident()] ||= {}),
    c = { ...defaultBench(), ...cache.config };
  if (!graph.routes.some((r) => r.id === c.route)) c.route = endpoint().id;
  const routes = graph.routes.map((r) => [r.id, r.method + ' ' + r.path + ' · API #' + r.api]);
  const services = servicesFor().map((n) => [n.id, n.alias]);
  for (const n of graph.nodes) if (n.type === 'lb') services.push([n.id, 'LB #' + n.id]);
  arenaPage(
    ui.loadTestFaultInjection,
    `<div class="benchLayout"><section>
 <h3>${ui.requestSamples}</h3>
 <div class="formgrid">
 ${selectField(ui.primaryEndpoint, 'benchRoute', routes, c.route)}
 ${selectField(ui.trafficDistribution, 'benchShape', Object.entries(shapes), c.shape)}
 ${selectField(ui.secondEndpointOfMixedTraffic, 'benchSecond', routes, c.second)}
 ${numberField(ui.targetRps, 'benchRps', c.rps, 1, 2000000)}
 ${selectField(
   ui.startingState,
   'benchState',
   [
     [0, ui.freshSamples],
     [1, ui.copyOfCurrentData],
   ],
   +c.current
 )}
 ${numberField(ui.timeoutLimitMs, 'benchTimeout', c.timeout, 1, 60000)}
 </div><div class="notes">${ui.useJsonOrRequestArraysSaved}</div>
 <h3>${ui.resourceAssumptions}</h3><div class="formgrid trio">
 ${numberField(ui.apiSlots3Servers, 'benchCpu', c.cpu, 1, 512)}${numberField(
      ui.sqlPool4Servers,
      'benchPool',
      c.pool,
      1,
      2048
    )}${numberField(ui.bandwidthMbps, 'benchNet', c.bandwidth, 1, 100000)}${numberField(
      ui.redisSlots,
      'benchCache',
      c.cacheSlots,
      1,
      1024
    )}
 </div></section>
 <section class="panel"><h3>${ui.faultTimeline}</h3><div class="formgrid">
 ${selectField(ui.targetInstance, 'benchTarget', services, c.target)}
 ${selectField(ui.event, 'benchFault', Object.entries(faults), c.fault)}
 ${numberField(ui.startSec, 'benchStart', c.begin, 0, 5)}${numberField(
      ui.recoverySec,
      'benchEnd',
      c.end,
      1,
      6
    )}</div>
 <div id="extraFaults"></div><button class="secondary" id="addFault">${ui.addEvent}</button>
 <div id="faultPlot"></div>
 <div class="notes">${ui.label6SimulatedSecondsExecuting6Requests}</div>
 <details><summary>${ui.modelConstraints}</summary><p>${
      ui.weSampleTheHandlerSequentiallyAnd
    }</p></details>
 ${cache.last ? action('viewLast', ui.lastResult) : ''}</section></div>
 <div class="studiofoot"><span id="benchMsg">${ui.operationWonTOverwriteProjectData}</span>${action(
      'openDrills',
      ui.faultDrills
    )}${action('benchRun', ui.runLoadTest, true)}</div>`
  );
  $('openDrills').onclick = window.economy.drills;
  const scheduled = () =>
    Array.from(document.querySelectorAll('.faultWindow')).map((el) => {
      const [n, kind, start, end] = el.querySelectorAll('select,input');
      return { target: +n.value, fault: kind.value, begin: +start.value, end: +end.value };
    });
  let serial = 0;
  const insertFault = ({ target: node, fault, begin, end }) => {
    const box = document.createElement('div');
    box.className = 'faultWindow formgrid';
    const id = 'extra' + serial++;
    box.innerHTML =
      selectField(ui.targetInstance, id + 'target', services, node) +
      selectField(ui.additionalEvents, id + 'kind', Object.entries(faults), fault) +
      numberField(ui.startSec, id + 'start', begin, 0, 5) +
      numberField(ui.recoverySec, id + 'end', end, 1, 6) +
      `<button type="button" class="red">${ui.removeEvent}</button>`;
    box.querySelector('button').onclick = () => {
      box.remove();
      draw();
    };
    box.oninput = draw;
    $('extraFaults').appendChild(box);
    draw();
  };
  const draw = () => {
    for (const [target, fault] of [
      [$('benchTarget'), $('benchFault')],
      ...Array.from(document.querySelectorAll('.faultWindow'), (box) => box.querySelectorAll('select')),
    ]) {
      const lb = findNode(+target.value)?.type === 'lb';
      for (const option of fault.options)
        option.disabled = lb && !['none', 'partition', 'duplicate'].includes(option.value);
      if (fault.selectedOptions[0]?.disabled) fault.value = 'partition';
    }
    $('addFault').hidden = scheduled().length >= 4;
    $('benchSecond').disabled = $('benchShape').value !== 'mixed';
    $('benchState').disabled = $('benchShape').value === 'cold';
    if ($('benchState').disabled) $('benchState').value = '0';
    $('faultPlot').innerHTML =
      '<div class="phaseBar">' +
      Array.from(
        { length: 6 },
        (_, i) =>
          '<span class="' +
          (scheduled().some((e) => e.fault !== 'none' && i >= e.begin && i < e.end) ||
          (i >= +$('benchStart').value && i < +$('benchEnd').value && $('benchFault').value !== 'none')
            ? 'bad'
            : '') +
          '">' +
          i +
          's</span>'
      ).join('') +
      '</div>';
  };
  document.querySelectorAll('.arena input,.arena select').forEach((f) => (f.oninput = draw));
  draw();
  $('addFault').onclick = () =>
    insertFault({ target: services.at(-1)?.[0], fault: 'slow', begin: 3, end: 5 });
  for (const e of c.extra || []) insertFault(e);
  if ($('viewLast')) $('viewLast').onclick = () => benchmarkReport(cache.last);
  $('benchRun').onclick = async () => {
    const msg = $('benchMsg');
    try {
      for (const f of document.querySelectorAll('.arena input')) if (!f.reportValidity()) return;
      const cfg = {
        route: +$('benchRoute').value,
        second: +$('benchSecond').value,
        shape: $('benchShape').value,
        rps: +$('benchRps').value,
        fault: $('benchFault').value,
        target: +$('benchTarget').value,
        begin: +$('benchStart').value,
        end: +$('benchEnd').value,
        cpu: +$('benchCpu').value,
        pool: +$('benchPool').value,
        cacheSlots: +$('benchCache').value,
        bandwidth: +$('benchNet').value,
        timeout: +$('benchTimeout').value,
        current: $('benchState').value === '1' && !$('benchState').disabled,
      };
      cfg.extra = scheduled();
      const windows = [cfg, ...cfg.extra];
      for (const [idx, win] of windows.entries()) {
        if (win.begin >= win.end) throw Error(ui.recoveryTimeMustBeLaterThan);
        if (['region', 'abort'].includes(win.fault) && findNode(win.target)?.type !== 'spanner')
          throw Error(ui.spChoose);
        if (win.fault === 'flush' && !['cache', 'redis', 'cdn'].includes(findNode(win.target)?.type))
          throw Error(ui.toClearEventsPleaseSelectA);
        if (!win.target && !['duplicate', 'none'].includes(win.fault))
          throw Error(ui.connectAServiceFirst);
        const serviceEffect = (e) => !['none', 'flush', 'duplicate'].includes(e.fault);
        if (
          serviceEffect(win) &&
          windows
            .slice(0, idx)
            .some(
              (t) =>
                serviceEffect(t) && t.target === win.target && win.begin < t.end && t.begin < win.end
            )
        )
          throw Error(ui.networkFailuresOnTheSameInstance);
      }
      if (cfg.shape === 'mixed' && cfg.route === cfg.second)
        throw Error(ui.selectADifferentSecondEndpoint);

      msg.textContent = ui.executingInterfaceInIsolatedReplicaAnd;
      const result = await runBenchmark(cfg);
      cache.config = cfg;
      cache.last = result;
      if (msg.isConnected && $('modal').open) benchmarkReport(result);
    } catch (e) {
      msg.textContent = e.message;
      msg.className = 'yellow';
    }
  };
}
async function runBenchmark(cfg, setup, control = false) {
  let design = graph;
  if (control) {
    design = structuredClone(graph);
    const r = design.routes.find((t) => t.id === cfg.route);
    r.source = recipeCode(
      { ...r.recipe, negativeTTL: 0, cooldown: 0 },
      datasets[levelId],
      r.language || 'js'
    );
  }
  const steps = workloadSteps(design, datasets[levelId], cfg);
  const initial = setup ? [setup] : [];
  const services = servicesFor().map((s) => ({ ...s, offline: cfg.current && s.offline }));
  const data = await runWorker({
    cmd: 'test',
    services,
    steps: [...initial, ...steps],
    state: cfg.current ? storeState : { time: 0, stores: {} },
  });
  if (initial.length) {
    data.responses.shift();
    data.traces = data.traces.filter((t) => t.idx > 0).map((t) => ({ ...t, idx: t.idx - 1 }));
  }
  if (cfg.exercise != null)
    data.responses.forEach((out, i) => {
      const expected = expectedPeak(cfg.exercise, steps[i].input, datasets[levelId]);
      out.valid =
        out.status === expected.status &&
        (expected.body === undefined || equalJSON(expected.body, out.body));
    });
  const result = {
    ...simulatePaths(steps, data, services, cfg),
    config: cfg,
    setup,
    owner: ident(),
    revision: window.belts.revision(),
  };
  if (control) result.bill = window.economy.control(result);
  else window.economy.benchmark(result);
  return result;
}
function benchmarkReport(result) {
  const cache = arenaStats[ident()],
    base = cache.base,
    config = result.config;
  const compare = (k, unit = '') =>
    base ? `${ui.baseline2} ` + nfmt(base[k]) + unit + ' · Δ ' + nfmt(result[k] - base[k]) : '';
  const phases = result.phases;
  const rows = result.pools.map((r) => [
    esc(r.name),
    r.lanes,
    fmt(r.calls / 6),
    nfmt(r.work / 60) + '%',
    nfmt(r.wait / Math.max(1, r.calls)) + ' ms',
    nfmt(r.bytes / 750000),
  ]);
  arenaPage(
    `${ui.loadTest2} ` + (window.economy.scenes[config.scenario]?.[0] || shapes[config.shape]),
    `<div class="row"><b>${fmt(config.rps)} RPS · ${[config, ...(config.extra || [])]
      .map((t) => faults[t.fault])
      .join(' + ')} · ${result.samples.length} ${ui.codeSamples}</b><small>${
      ui.belowAreModelEstimates
    }</small></div>
 <div class="labmetrics">${tileStat(
   ui.success,
   nfmt(result.success) + '%',
   compare('success', '%') ||
     (config.scenario === 'absent'
       ? ui.return404OnTime
       : config.exercise != null
       ? ui.matchesProblemStatementAndNotTimed
       : ui.label2Xx3XxAndNotTimedOut)
 )}${tileStat(
      ui.throughputRps,
      fmt(result.throughput),
      compare('throughput') || ui.successfulRequests
    )}${tileStat(
      'P95 · ms',
      nfmt(result.p95),
      compare('p95') || 'P50 ' + nfmt(result.p50) + ' · P99 ' + nfmt(result.p99)
    )}${tileStat(
      ui.estimatedMonthlyCost2,
      window.economy.usd(result.bill.total),
      base?.bill
        ? `${ui.vsBaseline} ` + window.economy.delta(result.bill.total - base.bill.total)
        : ui.atThisTrafficLevel
    )}</div>
 ${window.economy.summary(result)}
 <div class="phaseBar chartBar">${phases
   .map(
     (p, i) =>
       `<button data-phase="${i}" class="${
         result.samples[i * 6].step.effects.length ? 'bad' : ''
       }"><small>${i}s · ${fmt(p.rate)}</small><i style="height:${Math.max(
         3,
         (48 * p.p95) / Math.max(...phases.map((t) => t.p95), 1)
       )}px"></i><strong>${metric(p.p95)} ms</strong><small>${metric(p.success)}%</small></button>`
   )
   .join('')}</div>
 <div class="notes">${ui.clickTimeRangeToReplayBar} ${metric(result.p50)} / ${metric(result.p99)} ${
      ui.msTimeoutApprox
    } ${fmt(phases.reduce((a, p) => a + p.timeOut, 0))} ${ui.requests4}</div>
 ${tableHTML([ui.resources, ui.slots, ui.callsSec, ui.utilization, ui.avgQueue, ui.trafficMbps], rows)}
 ${window.hardwareLab.pressure(result.pools.filter(r => r.hardware).map(r => r.hardware))}
 <div class="row"><b>${ui.requestReplay}</b><span id="frameNo"></span></div>
 <input type="range" min="0" max="35" value="0" id="traceSlider" aria-label="${
   ui.replayedRequests
 }"><div id="benchTrace"></div>
 <div class="studiofoot"><span id="baseInfo">${
   base ? ui.comparedToFixedBaselineOnThis : ui.pinThisRunToCompareAfter
 }</span>${action('benchBill', ui.costDetails)}${action('mapReplay', ui.replayOnCanvas)}${action(
      'setBase',
      ui.pinBaseline
    )}${action('tune', ui.editTest, true)}</div>`
  );
  function replay(index) {
    const s = result.samples[index];
    $('frameNo').textContent =
      index +
      1 +
      ' / 36 · ' +
      s.step.phase +
      's · ' +
      s.out.status +
      (s.out.valid === false ? ` ${ui.doesNotMeetProblemRequirements}` : '');
    $('traceSlider').value = index;
    $('benchTrace').innerHTML =
      '<b>' +
      esc(s.step.path) +
      ' · ' +
      esc(
        s.step.effects
          .map((t) => (result.pools.find((r) => r.id === t.id)?.name || '') + ' ' + faults[t.kind])
          .join(' + ') || ui.noFault
      ) +
      `</b>　<small>${ui.sampleLatency} ` +
      metric(s.out.ms) +
      ` ${ui.msAverageQueueTime} ` +
      metric(s.wait / s.count) +
      ' ms</small><pre>' +
      esc(json(s.step.input).slice(0, 700)) +
      '\n' +
      (s.out.lb ? esc(lbTraceText(s.out, s.step.api)) + '\n' : '') +
      s.trace
        .map((t) =>
          esc(
            (t.origin
              ? `${ui.originFetch2} `
              : t.fill
              ? `${ui.cacheFill2} `
              : t.negative
              ? `${ui.negativeHit} `
              : '') +
              t.name +
              '.' +
              t.op +
              ' ' +
              t.args +
              ' → ' +
              (t.error || t.value || '') +
              ' · ' +
              metric(t.ms) +
              ' ms'
          )
        )
        .join('\n') +
      '\n→ ' +
      esc(JSON.stringify(s.out.body ?? s.out.error ?? null).slice(0, 1200)) +
      '</pre>';
  }
  $('traceSlider').oninput = () => replay(+$('traceSlider').value);
  document
    .querySelectorAll('[data-phase]')
    .forEach((b) => (b.onclick = () => replay(+b.dataset.phase * 6)));
  $('benchBill').onclick = () => {
    if (result.revision !== window.belts.revision()) {
      $('baseInfo').textContent = ui.designChangedPleaseReRunLoad;
      return;
    }
    window.economy.benchmark(result);
    window.economy.open();
  };
  $('mapReplay').onclick = () => window.belts.start(result);
  $('tune').onclick = benchmarkForm;
  $('setBase').onclick = () => {
    cache.base = result;
    $('baseInfo').textContent = ui.baselineFixedForThisRunEasier;
  };
  replay(0);
}
$('loadLab').onclick = benchmarkForm;

const quizNames = [ui.apiScope, ui.scale, ui.dataConsistency, ui.performance, ui.failures];
const prompts = [
  /接口|功能|范围|边界|api|支持|输入|输出|返回|需要做|scope|requirement|feature|boundar|endpoint|input|output|contract|インターフェース|エンドポイント|機能|要件|範囲|入力|出力/i,
  /多少|规模|峰值|容量|存储|流量|比例|qps|rps|dau|留存|副本|how many|scale|traffic|volume|storage|peak|capacity|ratio|retention|replicas?|何件|規模|容量|保存期間|レプリカ|ユーザー数|トラフィック|ピーク/i,
  /一致|热点|数据|幂等|重复|修改|过期|时序|读写|冲突|版本|consisten|hot.?key|data|idempoten|duplicate|stale|version|一貫性|データ|冪等|重複|整合性|読み書き|更新/i,
  /性能|延迟|可用性|目标|sla|slo|p95|p99|响应时间|latency|availability|response time|performance|target|遅延|可用性|目標|応答/i,
  /离线|失败|故障|丢失|降级|断开|恢复|容灾|隔离|超时|分区|宕机|容错|failure|outage|offline|down|recover|loss|timeout|partition|fault|unavailable|障害|停止|復旧|分断|タイムアウト/i,
];
function answersFor(ex) {
  const [daily, ratio, peak, bytes, years, copies] = ex.scale;
  return [
    ex.contract,
    `${ui.dailyWrites} ` +
      fmt(daily) +
      ` ${ui.readsPerWrite} ` +
      ratio +
      `${ui.label1PeakMultiplier} ` +
      peak +
      ` ${ui.recordSize} ` +
      fmt(bytes) +
      ` ${ui.bRetention} ` +
      years +
      ` ${ui.years} ` +
      copies +
      ` ${ui.replicas}`,
    ex.data,
    `${ui.atPeakTargetAtLeast99} ` + ex.target + ` ${ui.msOnThePrimaryRequestPath}`,
    ex.failure,
  ];
}
function refreshPractice() {
  attempt = examActive() ? localProjectData('attempt-' + ident(), null) : null;
  const strip = $('interviewStrip');
  strip.hidden = !attempt;
  if (attempt)
    strip.innerHTML =
      '<button id="resumeQuiz">' +
      icon('book', 16) +
      '<b>' +
      exercises[attempt.id].title +
      '</b><span id="miniTime"></span> ›</button>';
  if (attempt)
    $('resumeQuiz').onclick = () => showExam(attempt.report ? 'report' : attempt.tab || 'ask');
  $('toInterview').setAttribute('aria-pressed', String(!!attempt));
  if (attempt) $('toProto').setAttribute('aria-pressed', 'false');
  practiceClock();
}
function expired(a) {
  return a.deadline && Date.now() >= a.deadline;
}
function timerText(a) {
  if (a.report) return ui.review;
  if (!a.deadline) return ui.freePractice;
  const left = Math.max(0, Math.ceil((a.deadline - Date.now()) / 1000));
  return left ? pad(Math.floor(left / 60)) + ':' + pad(left % 60) : ui.timeUp;
}
let submitting = false;
function practiceClock() {
  if (!attempt || !examActive()) return;
  for (const k of ['miniTime', 'examClock']) if ($(k)) $(k).textContent = timerText(attempt);
  if (expired(attempt) && !attempt.report && !processing && !submitting && !attempt.blocked)
    submitExam(true);
}
setInterval(practiceClock, 1000);
function reviewPanel(stats) {
  if (!stats.covered) return '';
  const a = stats.priority;
  return (
    `<section class="panel"><div class="row"><b>${ui.reviewProgress} ` +
    stats.covered +
    ' / ' +
    exercises.length +
    ` ${ui.questions}</b><small>` +
    stats.count +
    ` ${ui.independentSubmissions}</small></div><p>${ui.statsPerQuestionBasedOnLast}</p>` +
    '<div class="formgrid trio">' +
    stats.areas
      .map(
        (t) =>
          '<div><small>' +
          esc(t.key) +
          '　' +
          Math.round((100 * t.score) / t.max) +
          '%</small>' +
          rectBar(t.score / t.max, t.score === t.max ? 'var(--mint)' : 'var(--purple)') +
          '</div>'
      )
      .join('') +
    '</div>' +
    '<button class="past" data-past="' +
    a.project +
    '">' +
    (a.report.critical
      ? ui.prioritizeFixingCriticalErrors
      : a.report.score === 100
      ? ui.reviewDesign
      : ui.suggestedReview) +
    ' · ' +
    exercises[a.id].title +
    `<span>${ui.review2}</span></button></section>`
  );
}
function gallery() {
  const recent = projectRegistry
    .filter((p) => p.exercise != null)
    .slice()
    .reverse();
  arenaPage(
    ui.interviews,
    `<div class="row"><div><h2>${ui.selectASystemDesignProblem}</h2><small>${
      ui.requirementClarificationCapacityEstimationCodeValidation
    }</small></div>${action('randomQuiz', ui.randomQuestion)}</div>
 <div class="quizGrid">${exercises
   .map(
     (e, i) =>
       `<button data-quiz="${i}"><div class="row"><img src="${sprite(e.art)}"><small>0${i + 1}　${
         e.tier
       }</small></div><strong>${e.title}</strong><span>${e.brief}</span></button>`
   )
   .join('')}</div>
 <div class="notes">${ui.theInterviewerUsesLocalRulesTo}</div>
 ${reviewPanel(reviewStats(recent.map((p) => localProjectData('attempt-' + p.id, null))))}
 ${
   recent.length
     ? `<h3>${ui.recentPracticeAndScores}</h3>` +
       recent
         .slice(0, 8)
         .map((p) => {
           const a = localProjectData('attempt-' + p.id, null);
           return (
             '<button class="past" data-past="' +
             p.id +
             '">' +
             esc(projectTitle(p)) +
             '<span>' +
             esc(a?.report ? a.report.score + ` ${ui.minPostMortem}` : a ? timerText(a) : ui.open2) +
             ' ›</span></button>'
           );
         })
         .join('')
     : ''
 }
 <div class="studiofoot"><span>${ui.newProjectPerSessionOriginalSandbox}</span>${action(
      'returnMap',
      ui.backToCanvas3
    )}</div>`
  );
  $('returnMap').onclick = closeDialog;
  $('randomQuiz').onclick = () => startDialog(Math.floor(Math.random() * exercises.length));
  document
    .querySelectorAll('[data-quiz]')
    .forEach((b) => (b.onclick = () => startDialog(+b.dataset.quiz)));
  document.querySelectorAll('[data-past]').forEach(
    (b) =>
      (b.onclick = () => {
        if (!proto) switchApp(true);
        useProject(projectRegistry.find((p) => p.id === b.dataset.past));
        if (attempt && !submitting) showExam(attempt.report ? 'report' : attempt.tab);
      })
  );
}
function startDialog(id) {
  const e = exercises[id];
  arenaPage(
    e.title,
    `<div class="briefing"><img src="${sprite(e.art)}"><div><small>${
      e.tier
    } · SYSTEM DESIGN</small><h2>${e.brief}</h2><p>${
      ui.theInterviewerExplainsTheBusinessProblem
    }</p></div></div>
 <div class="formgrid">${selectField(
   ui.practiceDuration,
   'examLength',
   [
     [0, ui.freePracticeExamplesAvailable],
     [15, ui.label15MinSprint],
     [30, ui.label30MinTraining],
     [45, ui.label45MinMockInterview],
     [60, ui.label60MinDeepDesign],
   ],
   0
 )}
 ${selectField(
   ui.roleSetsTheFollowUp,
   'examLevel',
   [
     ['junior', ui.juniorApisModels],
     ['senior', ui.seniorCapacityAndReliability],
     ['staff', ui.staffEvolutionCost],
   ],
   'senior'
 )}</div>
 <p>${ui.theTimerKeepsRunningIfYou}</p>
 <div class="studiofoot"><span>${ui.localSelfTestNoAntiCheat}</span>${action(
      'goGallery',
      ui.allQuestions
    )}${action('beginQuiz', ui.startInterview, true)}</div>`
  );
  $('goGallery').onclick = gallery;
  $('beginQuiz').onclick = () => {
    const minutes = +$('examLength').value,
      level = $('examLevel').value;
    const time = Date.now(),
      p = {
        id: 'exam' + time,
        minutes,
        sequence: projectRegistry.filter((t) => t.exercise === id).length + 1,
        domain: e.domain,
        exercise: id,
      };
    p.title = projectTitle(p);
    const g = newPrototype(e.domain);
    g.nodes = g.nodes.slice(0, 2);
    g.edges = [[0, 1]];
    e.services.forEach((type, j) => {
      const node = makeNode(
        type,
        j + 2,
        72,
        e.services.length === 1 ? 50 : 30 + j * 41,
        datasets[e.domain]
      );
      node.alias = type;
      g.nodes.push(node);
      g.edges.push([1, node.id]);
    });
    g.nextId = g.nodes.length;
    g.tests = [];
    g.routes = e.routes.map(([method, path, req], i) => ({
      method,
      path,
      id: i + 1,
      api: 1,
      input: json(req),
      sample: json(req),
      source: `// Implement the handler before submitting.\nreturn reply(501, "TODO");`,
      variants: { python: 'return reply(501, "TODO")', java: 'return reply(501, "TODO");' },
    }));
    const a = {
      project: p.id,
      id,
      level,
      started: time,
      deadline: minutes ? time + minutes * 60000 : 0,
      asked: [],
      dialog: [],
      estimates: ['', '', ''],
      answer: null,
      notes: '',
      tab: 'ask',
      salt: 1 + (time % 170),
      resources: [8, 32, 1000, 24],
    };
    writeLocal('attempt-' + p.id, a);
    writeLocal('project-' + p.id, g);
    projectRegistry.push(p);
    writeLocal('projectsV1', projectRegistry);
    if (!proto) switchApp(true);
    useProject(p);
    showExam('ask');
  };
}
$('toInterview').onclick = () =>
  attempt && examActive() ? showExam(attempt.report ? 'report' : attempt.tab) : gallery();
function showExam(tab = 'ask') {
  const a = attempt,
    e = exercises[a.id],
    locked = !!a.report || expired(a);
  if (!a.report) {
    a.tab = tab;
    keepAttempt();
  }
  const sections = [
    ['ask', ui.clarify],
    ['size', ui.capacity2],
    ['build', ui.buildTest],
    ['talk', ui.tradeOffs2],
    ['report', a.report ? ui.review3 : ui.submit],
  ];
  arenaPage(
    `${ui.mockInterview} ` + e.title,
    `<div class="examNav"><div class="tabs">${sections
      .map(
        ([k, t]) =>
          '<button data-exam="' + k + '" class="' + (k === tab ? 'on' : '') + '">' + t + '</button>'
      )
      .join('')}</div><b id="examClock">${timerText(a)}</b></div>
 <div id="quizContent"></div><div class="studiofoot"><span id="examStatus">${
   a.report ? ui.yourOriginalScoreIsSavedKeep : roleLabel(a.level) + ` ${ui.autoSaveNotesAndEstimates}`
 }</span>${action('allTopics', ui.questionBank)}${action('mapExit', ui.backToCanvas3)}${
      tab !== 'report'
        ? action('nextTab', sections[sections.findIndex(([k]) => k === tab) + 1][1] + ' ›', true)
        : ''
    }</div>`
  );
  document.querySelectorAll('[data-exam]').forEach((b) => (b.onclick = () => showExam(b.dataset.exam)));
  $('mapExit').onclick = closeDialog;
  $('allTopics').onclick = gallery;
  if ($('nextTab'))
    $('nextTab').onclick = () => showExam(sections[sections.findIndex(([k]) => k === tab) + 1][0]);
  const pane = $('quizContent');
  if (tab === 'ask') {
    const answers = answersFor(e);
    pane.innerHTML = `<div class="benchLayout"><section><div class="question"><small>${
      ui.interviewerLocalRules
    }</small><h3>${e.brief}</h3></div>
    <div id="conversation"></div>
    <form id="askForm"><input id="askInput" placeholder="${
      ui.howManyWritesPerDay
    }" maxlength="180" required><button class="secondary">${ui.ask2}</button></form>
    <div class="notes">${ui.youCanAskInYourOwn}</div></section>
    <section class="panel"><h3>${ui.requirementList} ${a.asked.length} / 5</h3>${quizNames
      .map(
        (name, i) =>
          `<button data-topic="${i}" class="past">${name}<span>${
            a.asked.includes(i) ? '✓' : ui.ask
          }</span></button>${a.asked.includes(i) || a.report ? '<p>' + esc(answers[i]) + '</p>' : ''}`
      )
      .join('')}</section></div>`;
    const conversation = $('conversation');
    conversation.innerHTML = a.dialog
      .map(
        ([q, k]) =>
          '<div><b>' +
          esc(q) +
          '</b><p>' +
          esc(answers[k] || ui.pleaseRephraseOrSelectAScope) +
          '</p></div>'
      )
      .join('');
    conversation.scrollTop = conversation.scrollHeight;
    const ask = (q, k) => {
      if (locked) return;
      if (k >= 0 && !a.asked.includes(k)) a.asked.push(k);
      a.dialog.push([q, k]);
      a.dialog = a.dialog.slice(-20);
      showExam('ask');
      $('askInput').focus();
    };
    $('askForm').onsubmit = (ev) => {
      ev.preventDefault();
      const q = $('askInput').value.trim();
      if (q)
        ask(
          q,
          prompts.findIndex((re) => re.test(q))
        );
    };
    document
      .querySelectorAll('[data-topic]')
      .forEach((b) => (b.onclick = () => ask(quizNames[+b.dataset.topic], +b.dataset.topic)));
  } else if (tab === 'size') {
    pane.innerHTML = `<h3>${ui.capacityNotes}</h3><p>${
      a.asked.includes(1) || a.report ? answersFor(e)[1] : ui.firstAskAboutUserScaleTo
    }</p>
    <div class="formgrid trio">${[ui.averageWriteQps, ui.peakTotalQps, ui.replicaTotalCapacityTb]
      .map(
        (name, i) =>
          `<label>${name}<input id="formula${i}" maxlength="200" value="${esc(
            a.estimates[i]
          )}" placeholder="${ui.enterANumberOrFormula}"><output id="out${i}"></output></label>`
      )
      .join('')}</div>
    <p>${ui.assume365DaysYearAnd1}</p>
    ${
      !a.deadline || a.report
        ? `<details><summary>${ui.hintExpandEstimationLogic}</summary><p>${ui.avgWriteDailyWrites86400Peak}</p></details>`
        : ''
    }
    <h3>${ui.resourceBudget}</h3><div class="formgrid trio">${[
      ui.apiSlots3Servers,
      ui.sqlPool4Servers,
      ui.bandwidthMbps2,
      ui.redisSlots,
    ]
      .map((n, i) => numberField(n, 'res' + i, a.resources[i] ?? 24, 1, [512, 2048, 100000, 1024][i]))
      .join('')}</div>
    <div class="notes">${ui.loadTestExercisesUseThePeak}</div>`;
    a.estimates.forEach((v, i) => {
      const input = $('formula' + i),
        out = $('out' + i);
      input.oninput = () => {
        a.estimates[i] = input.value;
        keepAttempt();
        try {
          out.textContent = '= ' + nfmt(calcEstimate(input.value));
        } catch (err) {
          out.textContent = input.value ? err.message : ui.noEstimate;
        }
      };
      input.oninput();
    });
    for (let i = 0; i < 4; i++) {
      $('res' + i).onchange = (ev) => {
        const el = ev.target;
        if (el.checkValidity()) {
          a.resources[i] = +el.value;
          keepAttempt();
        } else el.value = a.resources[i];
      };
    }
  } else if (tab === 'build') {
    pane.innerHTML = `<p>${
      a.asked.includes(0) || a.report ? e.contract : ui.firstAskAboutEndpointsAndBoundaries
    }</p>
   ${graph.routes
     .map(
       (r) =>
         `<button class="past" data-editroute="${r.id}">${esc(r.method + ' ' + r.path)} <span>${
           langNames[r.language || 'js']
         } ${ui.edit}</span></button>`
     )
     .join('')}
   <div class="actionsLine">${action('goLoad', ui.testMyEstimate)}${
      !a.deadline || a.report ? action('previewPeak', ui.previewPeakTest) : ''
    }${action('runPublic', ui.runSamples, true)}${
      !a.deadline || a.report ? action('exampleImpl', ui.referenceSolution) : ''
    }</div>
   <div id="publicResults"></div>
   <p>${ui.onTheCanvasYouCanAdjust}</p>`;
    pane.querySelectorAll('[data-editroute]').forEach(
      (b) =>
        (b.onclick = () => {
          activeEndpoint = +b.dataset.editroute;
          latest = null;
          updatePrototype();
          editRoute();
        })
    );
    $('goLoad').onclick = () => {
      const state = (arenaStats[ident()] ||= {});
      let rate = 4000;
      try {
        rate = Math.min(2000000, Math.max(1, Math.round(calcEstimate(a.estimates[1]))));
      } catch {}
      const [cpu, pool, bandwidth, cacheSlots = 24] = a.resources;
      state.config = { ...defaultBench(), rps: rate, cpu, pool, bandwidth, cacheSlots };
      benchmarkForm();
    };
    if ($('previewPeak'))
      $('previewPeak').onclick = async () => {
        const out = $('publicResults');
        out.textContent = ui.runLoadTestBasedOnSubmission;
        try {
          const { result } = await peakCheck(a);
          if (!result) throw Error(ui.mainEndpointNotFoundAsSpecified);
          if (out.isConnected && $('modal').open) benchmarkReport(result);
        } catch (err) {
          out.textContent = err.message;
        }
      };
    $('runPublic').onclick = async () => {
      const out = $('publicResults');
      out.textContent = ui.running;
      try {
        const rows = await checkExam(a, true);
        out.innerHTML = caseList(rows);
        a.feedback = rows.find((r) => !r.ok)?.name || '';
        keepAttempt();
      } catch (err) {
        out.textContent = err.message;
      }
    };
    if ($('exampleImpl'))
      $('exampleImpl').onclick = () => {
        $('publicResults').innerHTML =
          `<p>${ui.referenceCodeUsesJavascriptToDemonstrate}</p>` +
          solutions[a.id]
            .map(
              (src, i) =>
                '<b>' + esc(e.routes[i].slice(0, 2).join(' ')) + '</b><pre>' + esc(src) + '</pre>'
            )
            .join('') +
          action('applyExample', ui.trySolutionInANewCopy);
        $('applyExample').onclick = () => forkExample(a);
      };
  } else if (tab === 'talk') {
    const prompt =
      roleId(a.level) === 'junior'
        ? ui.describeApiFieldsErrorCodesAnd
        : roleId(a.level) === 'senior'
        ? ui.explainCriticalFailurePathsAndRecovery
        : ui.explainMigrationCrossRegionCostsAnd;
    pane.innerHTML = `<h3>${ui.requirementChange}</h3><p>${e.change}</p><div class="question">${
      a.feedback
        ? ui.sample3 + esc(a.feedback) + ui.failedExplainWhy
        : graph.nodes.length < 3
        ? ui.thereAreNoDownstreamServicesCurrently
        : prompt
    }</div>
    <textarea id="reasoning" placeholder="${ui.recordAssumptionsAlternativesTradeOffsAnd}">${esc(
      a.notes
    )}</textarea>
    <h3>${e.trade[0]}</h3>${e.trade[1]
      .map(
        (choice, i) =>
          '<label class="radioLine"><input type="radio" name="trade" value="' +
          i +
          '" ' +
          (a.answer === i ? 'checked' : '') +
          '>' +
          choice +
          '</label>'
      )
      .join('')}`;
    $('reasoning').oninput = () => {
      a.notes = $('reasoning').value;
      keepAttempt();
    };
    pane.querySelectorAll('[name=trade]').forEach(
      (b) =>
        (b.onchange = () => {
          a.answer = +b.value;
          keepAttempt();
        })
    );
  } else if (a.report) drawGrade(a, pane);
  else {
    pane.innerHTML = `<h2>${ui.submitCurrentSavedDesign}</h2><p>${
      ui.additionalChecksFailureRecoveryAndPeak
    }</p>
  <div class="labmetrics">${tileStat(ui.confirmedRequirements, a.asked.length + '/5')}${tileStat(
      ui.estimatesEntered,
      a.estimates.filter((v) => v.trim()).length + '/3'
    )}${tileStat(ui.numberOfEndpoints, graph.routes.length)}${tileStat(
      ui.tradeOffQuestion,
      a.answer == null ? ui.unanswered : ui.answered
    )}</div>
  <div class="actionsLine">${action('finishExam', ui.submitForGrading, true)}</div>`;
    $('finishExam').onclick = () => submitExam(false);
  }
  if (locked && tab !== 'report')
    pane
      .querySelectorAll('input,textarea,button[data-topic],#askForm button')
      .forEach((el) => (el.disabled = true));
}
function forkExample(a, improve = false) {
  const e = exercises[a.id],
    p = {
      id: 'example' + Date.now(),
      improve,
      exercise: a.id,
      domain: e.domain,
    };
  p.title = projectTitle(p);
  const g = structuredClone(graph);
  if (!improve)
    for (const [i, [method, path, input]] of e.routes.entries()) {
      const route = g.routes.find((t) => t.method === method && t.path === path);
      if (!route) return toast(ui.pleaseRestoreTheAgreedEndpoints);
      Object.assign(route, {
        language: 'js',
        source: solutions[a.id][i],
        variants: interviewVariants(a.id, i),
        input: json(input),
        recipe: null,
        lastTemplate: null,
      });
    }
  if (!improve) {
    g.library = '';
    g.libraries = {};
  }
  if (improve && !g.tests?.length) g.tests = reviewCases(a);
  const clone = {
    ...a,
    deadline: 0,
    started: Date.now(),
    project: p.id,
    report: null,
    tab: 'build',
    blocked: false,
    feedback: '',
    usedExample: !improve || a.usedExample,
    previous: improve ? a.report.score : null,
  };
  projectRegistry.push(p);
  writeLocal('projectsV1', projectRegistry);
  writeLocal('project-' + p.id, g);
  writeLocal('attempt-' + p.id, clone);
  useProject(p);
  showExam('build');
}
function matchRoute(e, i) {
  const [method, path] = e.routes[i];
  return graph.routes.find((r) => r.method === method && r.path === path);
}
async function checkExam(a, preview) {
  const e = exercises[a.id],
    d = datasets[e.domain];
  const cases = interviewCases(a.id, d, preview ? 1 : a.salt).slice(0, preview ? 3 : 100);
  const services = servicesFor().map((s) => ({ ...s, offline: false }));
  const target = services.find((s) => s.kind === e.services[0]);
  const steps = cases.map((c) =>
    prepareStep(graph, matchRoute(e, c.r), c.input, {
      advance: c.advance,
      impair: c.fault && target ? { id: target.id, kind: c.kind || 'partition' } : null,
      inspectTopic: !!c.messages,
    })
  );
  const data = await runWorker({ cmd: 'test', steps, services, state: { time: 0, stores: {} } });
  return cases.map((c, i) => {
    const out = data.responses[i];
    const expected = c.messages?.map((value) => ({ key: value.id, value }));
    const ok =
      !steps[i].unreachable &&
      [c.status].flat().includes(out.status) &&
      (c.body === undefined || equalJSON(c.body, out.body)) &&
      (!expected || equalJSON(expected, out.published));
    const trace = data.traces
      .filter((t) => t.idx === i)
      .map((t) => t.name + '.' + t.op + ' ' + t.args + ' → ' + (t.error || t.value || ''))
      .join('\n');
    return {
      ...c,
      path: e.routes[c.r].slice(0, 2).join(' '),
      ok,
      detail: (
        json({
          input: c.input,
          expected: { status: c.status, body: c.body, published: expected },
          actual: { status: out.status, body: out.body, error: out.error, published: out.published },
        }) +
        '\n' +
        trace
      ).slice(0, 3000),
    };
  });
}
function caseList(results) {
  return results
    .map(
      (t) =>
        '<details class="verdict"><summary><strong class="' +
        (t.ok ? 'green' : 'red') +
        '">' +
        (t.ok ? ui.pass : ui.error) +
        '</strong>　' +
        esc(t.name) +
        (t.critical ? ` ${ui.critical}` : '') +
        '　' +
        esc(t.path) +
        '</summary><pre>' +
        esc(t.detail) +
        '</pre></details>'
    )
    .join('');
}
async function peakCheck(a) {
  const e = exercises[a.id];
  const index = [2, 4, 5].includes(a.id) ? 1 : 0;
  const primary = matchRoute(e, index);

  if (primary) {
    const [cpu, pool, bandwidth, cacheSlots = 24] = a.resources;
    const config = {
      ...defaultBench(),
      exercise: a.id,
      route: primary.id,
      clients: a.id === 1,
      notifications: a.id === 3,
      rps: Math.ceil(capacityNumbers(e.scale)[1]),
      cpu,
      pool,
      bandwidth,
      cacheSlots,
    };
    const setup = a.id === 4 || a.id === 5 ? prepareStep(graph, matchRoute(e, 0), e.routes[0][2]) : null;
    config.fixedInput = e.routes[index][2];
    const result = await runBenchmark(config, setup);
    (arenaStats[ident()] ||= {}).last = result;
    return {
      result,
      summary: {
        success: result.success,
        p95: result.p95,
        p99: result.p99,
        throughput: result.throughput,
        rps: config.rps,
        bottleneck: result.pools[0].name,
        monthly: result.bill.total,
        units: result.units,
      },
    };
  }

  return { summary: null };
}
function reviewCases(a) {
  const target = servicesFor().find((s) => s.kind === exercises[a.id].services[0]);
  return a.report.results.map((c) => ({
    route: c.path,
    input: c.input,
    status: c.status,
    body: c.body,
    advance: c.advance,
    impair: c.fault && target ? { service: target.alias, kind: c.kind || 'partition' } : undefined,
    published: c.messages?.map((value) => ({ key: value.id, value })),
  }));
}
async function submitExam(auto) {
  if (submitting || !attempt || attempt.report || processing) return;
  submitting = true;
  const a = attempt,
    e = exercises[a.id];
  if (auto) showExam('report');
  const status = $('examStatus');
  document.querySelectorAll('.arena button').forEach((b) => (b.disabled = true));
  status.textContent = ui.runningAdditionalTestCasesAndPeak;
  try {
    const results = await checkExam(a, false);
    const { summary } = await peakCheck(a);
    const grade = gradeAttempt(a, results, summary);
    a.report = {
      ...grade,
      completed: Date.now(),
      results,
      load: summary,
      design: graph.routes.map((r) => ({
        name: r.method + ' ' + r.path,
        language: r.language || 'js',
        source: r.source,
      })),
      shared: { js: graph.library || '', ...graph.libraries },
      topology: graph.nodes.map((n) => n.alias || n.type).join(', '),
      edges: graph.edges,
    };
    keepAttempt();
    refreshPractice();
    showExam('report');
  } catch (err) {
    a.blocked = true;
    writeLocal('attempt-' + a.project, a);
    if (status.isConnected)
      document.querySelectorAll('.arena button').forEach((b) => (b.disabled = false));
    status.textContent = `${ui.gradingInterruptedCanRetry} ` + err.message;
    if (!$('modal').open) toast(status.textContent, true);
  } finally {
    submitting = false;
  }
}
function drawGrade(a, pane) {
  const g = a.report,
    m = g.load,
    e = exercises[a.id];
  pane.innerHTML = `<div class="grade"><strong>${g.score}<small> / 100</small></strong><section><h2>${
    g.critical
      ? ui.criticalCorrectnessCheckFailed
      : !m || m.success < 99 || m.p95 > e.target
      ? ui.peakPerformanceNotMet
      : g.results.some((t) => !t.ok)
      ? ui.someFunctionalOrFailureCasesStill
      : g.score >= 85
      ? ui.targetMet
      : ui.keepPracticing
  }</h2>
 <p>${g.results.filter((r) => r.ok).length} / ${g.results.length} ${ui.checksPassed} ${
    a.usedExample ? ui.referenceCopy2 : a.deadline ? ui.timedPractice : ui.freePractice
  } · ${
    g.critical ? `${ui.rawScore} ` + g.raw + ui.criticalErrorsCappedAt59Points : ui.localRuleScore
  }</p></section></div>
 <div class="benchLayout"><section>${localizedPoints(a)
   .map(
     ([label, pts, max, hint]) =>
       '<div class="row"><b>' +
       label +
       '</b><small>' +
       pts +
       ' / ' +
       max +
       '</small></div>' +
       rectBar(pts / max, pts === max ? 'var(--mint)' : 'var(--purple)') +
       (pts < max ? '<small>' + hint + '</small>' : '')
   )
   .join('')}</section>
 <section class="panel"><h3>${ui.peakReplay}</h3><p>${
    m
      ? fmt(m.rps) +
        ` ${ui.rpsSuccessRate} ` +
        metric(m.success) +
        '%<br>P95 ' +
        metric(m.p95) +
        ` ${ui.msTarget} ` +
        e.target +
        ` ms<br>${ui.busiestResource} ` +
        esc(m.bottleneck) +
        ' · ' +
        (m.monthly == null ? metric(m.units) + ` ${ui.unit}` : window.economy.usd(m.monthly) + ui.mo)
      : ui.mainEndpointNotFound
  }</p>
 <small>${ui.evaluatedBasedOnTheMainEndpoint}</small><h3>${ui.capacityReference}</h3>${g.expected
    .map(
      (v, i) =>
        '<p class="estimateLine">' +
        [ui.averageWriteQps, ui.peakTotalQps, ui.totalReplicaTb][i] +
        '　' +
        nfmt(v) +
        ' <span class="' +
        (g.estimates[i] ? 'green' : 'red') +
        '">' +
        (g.estimates[i] ? '✓' : '×') +
        '</span></p>'
    )
    .join('')}
 <p>${ui.tradeOffSuggestion}　${e.trade[1][e.trade[2]]}<br>${e.trade[3]}</p></section></div>
 ${
   a.previous != null
     ? `<p>${ui.previousScore} ` +
       a.previous +
       ` ${ui.ptsChange} ` +
       (g.score - a.previous) +
       ` ${ui.pts2}</p>`
     : ''
 }
 <h3>${ui.checkDetailsAndCounterexamples}</h3>${caseList(g.results)}
 <details><summary>${ui.submitCodeAndDesignExplanation}</summary><pre>${esc(
    a.notes || ui.notFilled
  )}\n${esc(g.topology)}\n${esc(
    g.design.map((t) => t.name + ' · ' + langNames[t.language] + '\n' + t.source).join('\n\n')
  )}</pre></details>
 <p>${ui.usingFixedScenariosAndSequentialRequests}</p>
 <div class="actionsLine">${action('downloadGrade', ui.exportReviewJson)}${action(
    'caseReplay',
    ui.copyToTests
  )}${action('retryQuiz', ui.tryAgain)}${action('improve', ui.practiceThisDesign, true)}</div>`;
  $('caseReplay').onclick = () => {
    $('tests').click();
    $('caseCode').value = json(reviewCases(a));
    $('testStatus').textContent = ui.currentTestCasesLoadedForThis;
  };
  $('improve').onclick = () => forkExample(a, true);
  $('retryQuiz').onclick = () => startDialog(a.id);
  $('downloadGrade').onclick = () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([json(a)], { type: 'application/json' }));
    link.download = 'StackRush-' + e.title + '-review.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 2000);
  };
}
refreshPractice();

let trainingActions = [];
function learnLab() {
  if (!proto) switchApp(true);
  arenaPage(
    ui.replicaLabThreeNodeKvStore,
    `
 <div class="row"><div><h2>${ui.afterASuccessfulWriteWhyIs}</h2><small>${
      ui.operateOnTheSameKeyX
    }</small></div></div>
 <div class="actionsLine"><button class="secondary" id="demoStale">${
   ui.staleRead
 }</button><button class="secondary" id="demoSafe">${
      ui.majorityRead
    }</button><button class="secondary" id="demoRecovery">${
      ui.recoveryReadRepair
    }</button><button class="secondary" id="demoCrash">${ui.diskLoss}</button></div>
 <div class="replicaGrid" id="replicaGrid"></div>
 <div class="benchLayout"><section>
 <div class="formgrid trio">${selectField(
   ui.coordinatorNode,
   'coordinator',
   [
     [0, 'A'],
     [1, 'B'],
     [2, 'C'],
   ],
   0
 )}${selectField(ui.writeAckW, 'writeVotes', [1, 2, 3], 2)}${selectField(
      ui.readAckR,
      'readVotes',
      [1, 2, 3],
      1
    )}</div>
 <div class="actionsLine"><input id="kvValue" maxlength="30" value="v1" aria-label="${
   ui.writeValue
 }">${action('kvWrite', ui.writes, true)}${action('kvRead', ui.read5)}</div>
 <div class="actionsLine"><label class="toggle"><input id="repair" type="checkbox">${
   ui.readRepair
 }</label><label class="toggle"><input id="concurrent" type="checkbox">${
      ui.pauseAfterStart
    }</label>${action('addTick', '+5 ms')}${action('finishTick', '+30 ms')}</div>
 <div id="kvVerdict" class="question"></div><div class="notes" id="quorumNote"></div>
 </section><section class="panel">
 <div class="row"><b>${
   ui.messageTimeline
 }</b><small id="frameLabel"></small></div><input id="frameRange" type="range" min="0" aria-label="${
      ui.timelinePosition
    }"><div id="frameLog"></div>
 <div class="actionsLine">${action('prevFrame', ui.back)}${action('nextFrame', ui.next)}${action(
      'lastFrame',
      ui.latest
    )}</div></section></div>
 <div id="kvHistory"></div>
 <details><summary>${ui.howToInterpretResults}</summary><p>${ui.messagesTake14Or9}</p>
 <p>${ui.theCheckerTestsRealTimeOrderings}</p></details>
 <div class="studiofoot"><span id="labNotice">${ui.dragTheSliderToReviewNew}</span>${action(
      'undoKV',
      ui.undo2
    )}${action('resetKV', ui.reset2)}${action('generateKV', ui.createKvProject, true)}</div>`
  );
  function draw(index) {
    const frames = replicaRun(trainingActions);
    const k = Math.max(0, Math.min(index ?? frames.length - 1, frames.length - 1)),
      f = frames[k];
    $('frameRange').max = frames.length - 1;
    $('frameRange').value = k;
    $('frameLabel').textContent = f.time + ' ms · ' + (k + 1) + ' / ' + frames.length;
    $('frameLog').innerHTML = frames
      .slice(Math.max(0, k - 4), k + 1)
      .map((t) => '<div><time>' + t.time + ' ms</time> ' + esc(t.message) + '</div>')
      .join('');
    $('replicaGrid').innerHTML = f.nodes
      .map(
        (n, i) =>
          `<section class="panel"><img src="${sprite('etcd')}"><b>${n.name} · <span class="${
            n.down ? 'red' : n.isolated ? 'yellow' : 'green'
          }">${n.down ? ui.crash : n.isolated ? ui.isolate : ui.online}</span></b><code>x = ${esc(
            n.value
          )} · #${n.version}</code><div class="kvControls"><button data-node="${i}" data-kv="isolate">${
            n.isolated ? ui.connected4 : ui.isolate
          }</button><button data-node="${i}" data-kv="crash">${
            n.down ? ui.restart : ui.crash
          }</button><button data-node="${i}" data-kv="wipe">${ui.wipeDisk}</button></div></section>`
      )
      .join('');
    document
      .querySelectorAll('[data-kv]')
      .forEach((b) => (b.onclick = () => addAction({ type: b.dataset.kv, node: +b.dataset.node })));
    const verdict = checkRegister(f.history);
    const timeouts = f.history.filter((o) => o.status === 'timeout').length;
    $('kvVerdict').innerHTML =
      '<b class="' +
      (verdict.unknown ? 'yellow' : verdict.ok ? 'green' : 'red') +
      '">' +
      esc(verdict.message) +
      '</b>' +
      (timeouts ? '<p class="yellow">' + timeouts + ` ${ui.timeoutOccurredEvenIfHistoryIs}</p>` : '');
    $('kvHistory').innerHTML = tableHTML(
      [ui.id2, ui.entry, ui.actions, ui.value, ui.start, ui.end, ui.result2],
      f.history.map((o) => [o.id, o.who, o.type, esc(o.value ?? '—'), o.start, o.end ?? '—', o.status])
    );
    $('prevFrame').disabled = k === 0;
    $('nextFrame').disabled = k === frames.length - 1;
    $('labNotice').textContent =
      k === frames.length - 1 ? ui.viewingLatestSnapshot : ui.duringReplayNewOperationsAreAppended;
    note();
  }
  function note() {
    $('quorumNote').textContent =
      +$('writeVotes').value + +$('readVotes').value > 3
        ? `W + R > ${ui.label3ReadWriteSetsIntersectDuring}`
        : ui.wR3ReadWriteSets;
  }
  function addAction(act) {
    if (trainingActions.length >= 60) {
      $('labNotice').textContent = ui.reached60StepsPleaseResetThe;
      return;
    }
    trainingActions.push(act);
    draw();
  }
  const op = (type, node) => ({
    type,
    node,
    w: +$('writeVotes').value,
    r: +$('readVotes').value,
    repair: $('repair').checked,
    concurrent: $('concurrent').checked,
    value: $('kvValue').value,
  });
  $('kvWrite').onclick = () => addAction(op('write', +$('coordinator').value));
  $('kvRead').onclick = () => addAction(op('read', +$('coordinator').value));
  $('addTick').onclick = () => addAction({ type: 'wait', ms: 5 });
  $('finishTick').onclick = () => addAction({ type: 'wait', ms: 30 });
  $('readVotes').onchange = $('writeVotes').onchange = note;
  $('frameRange').oninput = () => draw(+$('frameRange').value);
  $('prevFrame').onclick = () => draw(+$('frameRange').value - 1);
  $('nextFrame').onclick = () => draw(+$('frameRange').value + 1);
  $('lastFrame').onclick = () => draw();
  $('generateKV').onclick = buildKV;
  $('resetKV').onclick = () => {
    trainingActions = [];
    draw();
  };
  $('undoKV').onclick = () => {
    trainingActions.pop();
    draw();
  };
  for (const name of ['Stale', 'Safe', 'Recovery', 'Crash'])
    $('demo' + name).onclick = () => {
      $('writeVotes').value = name === 'Crash' ? '1' : '2';
      $('readVotes').value = ['Safe', 'Recovery'].includes(name) ? '2' : '1';
      $('repair').checked = name === 'Recovery';
      $('concurrent').checked = false;
      $('kvValue').value = 'v1';
      $('coordinator').value = '2';
      const isolate = { type: 'isolate', node: 2 };
      trainingActions =
        name === 'Crash'
          ? [{ type: 'isolate', node: 0 }, op('write', 0), { type: 'wipe', node: 0 }, op('read', 2)]
          : [isolate, op('write', 0), ...(name === 'Recovery' ? [isolate] : []), op('read', 2)];
      draw();
    };
  draw();
}
$('toLearn').onclick = learnLab;

// The editor stores copies, so tweaking a module in one project never edits other designs.
function moduleShelf(language) {
  const view = $('moduleShelf');
  const modules = localProjectData('reusable-' + language, []);
  view.innerHTML =
    `<div class="actionsLine"><input id="moduleName" maxlength="42" placeholder="${ui.moduleNameEGUserstore}"><button id="saveModule" class="secondary">${ui.saveModule}</button></div>` +
    (modules.length
      ? '<div class="actionsLine"><select id="modulePick">' +
        selectOpts(
          modules.map((m, i) => [i, m.name + ' · v' + m.version]),
          modules.length - 1
        ) +
        '</select>' +
        action('insertModule', ui.appendCode) +
        '</div>'
      : '') +
    `<small id="moduleStatus">${ui.theModuleLibraryEnablesCrossProject}</small>`;
  $('saveModule').onclick = () => {
    const name = $('moduleName').value.trim(),
      src = $('library').value;
    if (!name || !src.trim()) {
      $('moduleStatus').textContent = ui.pleaseEnterModuleNameAndShared;
      return;
    }
    const version = 1 + modules.filter((m) => m.name === name).length;
    modules.push({ name, version, src });
    writeLocal('reusable-' + language, modules);
    moduleShelf(language);
    $('moduleStatus').textContent = `${ui.saved} ` + name + ' · v' + version;
  };
  if ($('insertModule'))
    $('insertModule').onclick = () => {
      const src = modules[+$('modulePick').value].src;
      if ($('library').value.includes(src)) {
        $('moduleStatus').textContent = ui.currentCodeAlreadyIncludesThisModule;
        return;
      }
      $('library').value = [$('library').value, src].filter(Boolean).join('\n\n');
      $('library').oninput();
      $('moduleStatus').textContent = ui.addedToDraftConfirmToSave;
    };
}
function buildKV() {
  const w = +$('writeVotes').value,
    r = +$('readVotes').value,
    repair = $('repair').checked;
  const p = { id: 'quorum' + Date.now(), w, r, title: ui.threeReplicaKvW + w + ' R' + r, domain: 0 };
  const g = newPrototype(0);
  g.nodes = g.nodes.slice(0, 2);
  const names = ['redis', 'redis_3', 'redis_4'];
  g.edges = [[0, 1]];
  for (let i = 0; i < 3; i++) {
    g.nodes.push({ ...makeNode('redis', i + 2, 73, 21 + i * 28, datasets[0]), alias: names[i] });
    g.edges.push([1, i + 2]);
  }
  g.nextId = 5;
  g.library = `// Three independent Redis instances. Use virtual time as a single-writer version.
function replicaStore(nodes, W, R, repair) {
  return {
    put(key, value) {
      const row = { value, version: now() };
      let votes = 0;
      for (const node of nodes) {
        try { node.set(key, row); votes++; }
        catch (e) { console.warn(e.message); }
      }
      if (votes < W) throw Error(${JSON.stringify(ui.writeDidNotReceiveEnoughAcknowledgments)});
      return { votes, version: row.version };
    },
    get(key, first = 0) {
      const replies = [];
      for (let i=0; i<nodes.length && replies.length<R; i++) {
        const node = nodes[(first + i) % nodes.length];
        try { replies.push(node.get(key)); }
        catch (e) { console.warn(e.message); }
      }
      if (replies.length < R) throw Error(${JSON.stringify(ui.readDidNotGetEnoughAcks)});
      const best = replies.filter(Boolean).sort((a,b)=>b.version-a.version)[0];
      if (repair && best) {
        for (const node of nodes) {
          try {
            const old = node.get(key);
            if (!old || old.version < best.version) node.set(key, best);
          } catch (e) { console.warn(e.message); }
        }
      }
      return best?.value ?? null;
    }
  };
}
const kv = replicaStore([redis, redis_3, redis_4], ${w}, ${r}, ${repair});`;
  const alternatives = replicaHandlers(w, r, repair);
  g.libraries = alternatives.libraries;
  g.routes = [
    ['PUT', { key: 'x', value: 'v1' }, 'return kv.put(req.key, req.value);'],
    ['GET', { key: 'x', first: 2 }, 'return kv.get(req.key, req.first) ?? notFound();'],
  ].map(([method, input, source], i) => ({
    method,
    path: '/kv',
    variants: alternatives.variants[i],
    id: i + 1,
    api: 1,
    input: json(input),
    sample: json(input),
    source,
  }));
  g.tests = [
    { route: 'PUT /kv', input: { key: 'x', value: 'v0' }, status: 200 },
    {
      route: 'PUT /kv',
      input: { key: 'x', value: 'v1' },
      offline: 'redis_4',
      status: w <= 2 ? 200 : 500,
    },
    {
      route: 'GET /kv',
      input: { key: 'x', first: 2 },
      online: 'redis_4',
      status: 200,
      ...(w <= 2 ? { body: 'v1' } : {}),
    },
  ];
  projectRegistry.push(p);
  writeLocal('projectsV1', projectRegistry);
  writeLocal('project-' + p.id, g);
  closeDialog();
  useProject(p);
  toast(ui.independentProjectGeneratedRunScenarioTests, true);
}
