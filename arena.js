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
  arenaPage(
    '接口压测与故障注入',
    `<div class="benchLayout"><section>
 <h3>请求样本</h3>
 <div class="formgrid">
 ${selectField('主接口', 'benchRoute', routes, c.route)}
 ${selectField('流量分布', 'benchShape', Object.entries(shapes), c.shape)}
 ${selectField('混合流量的第二接口 · 1/3', 'benchSecond', routes, c.second)}
 ${numberField('目标 RPS', 'benchRps', c.rps, 1, 2000000)}
 ${selectField(
   '数据起点',
   'benchState',
   [
     [0, '全新样本'],
     [1, '当前数据副本'],
   ],
   +c.current
 )}
 ${numberField('超时上限 · ms', 'benchTimeout', c.timeout, 1, 60000)}
 </div><div class="notes">使用接口中保存的 JSON 或请求数组。单条输入按样本表轮换业务键，热点模式每 6 条有 5 条使用首个键。「重复当前输入」保留原值。冷缓存模式每秒开始时清空全部 Redis 和 CDN 数据。</div>
 <h3>资源假设</h3><div class="formgrid trio">
 ${numberField('API 并行槽 · 3 台基准', 'benchCpu', c.cpu, 1, 512)}${numberField(
      'SQL 连接池 · 4 台基准',
      'benchPool',
      c.pool,
      1,
      2048
    )}${numberField('带宽 · Mbps', 'benchNet', c.bandwidth, 1, 100000)}${numberField(
      'Redis 并行槽',
      'benchCache',
      c.cacheSlots,
      1,
      1024
    )}
 </div></section>
 <section class="panel"><h3>故障时间线</h3><div class="formgrid">
 ${selectField('目标实例', 'benchTarget', services, c.target)}
 ${selectField('事件', 'benchFault', Object.entries(faults), c.fault)}
 ${numberField('开始 · 秒', 'benchStart', c.begin, 0, 5)}${numberField(
      '恢复 · 秒',
      'benchEnd',
      c.end,
      1,
      6
    )}</div>
 <div id="extraFaults"></div><button class="secondary" id="addFault">＋ 叠加事件</button>
 <div id="faultPlot"></div>
 <div class="notes">6 个模拟秒，每秒顺序执行 6 个请求，共享本轮状态。重复投递会将相邻请求变为相同输入。故障只影响隔离副本。</div>
 <details><summary>模型与限制</summary><p>代码按顺序执行，获取参数、返回值和真实调用顺序。按每秒最多 1,200 个加权到达事件，重放服务等待、网络传输和资源争用。API 固定占用 0.55 ms，服务耗时来自沙盘。资源输入按默认规模计算（API 3 台、SQL 4 台、Redis 1 台）。扩缩容保留单机容量。SQL 按业务键哈希路由。可在结果页选择「画布回放」查看排队和流失。超时或非 2xx / 3xx 计入失败，延迟含失败与超时。月费使用可修改的教学模拟价。模型不执行并发事务，不能用于真实硬件选型。间歇丢包按样本及调用序号确定性选择，丢失写确认会保留已执行的副作用。</p></details>
 ${cache.last ? action('viewLast', '查看上次结果') : ''}</section></div>
 <div class="studiofoot"><span id="benchMsg">操作不会改写项目数据。</span>${action(
   'openDrills',
   '故障演练'
 )}${action('benchRun', '执行压测', true)}</div>`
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
      selectField('目标实例', id + 'target', services, node) +
      selectField('附加事件', id + 'kind', Object.entries(faults), fault) +
      numberField('开始 · 秒', id + 'start', begin, 0, 5) +
      numberField('恢复 · 秒', id + 'end', end, 1, 6) +
      '<button type="button" class="red">移除事件</button>';
    box.querySelector('button').onclick = () => {
      box.remove();
      draw();
    };
    box.oninput = draw;
    $('extraFaults').appendChild(box);
    draw();
  };
  const draw = () => {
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
        if (win.begin >= win.end) throw Error('恢复时间必须晚于故障开始');
        if (win.fault === 'flush' && !['cache', 'redis', 'cdn'].includes(findNode(win.target)?.type))
          throw Error('清空事件请选择一个缓存实例');
        if (!win.target && !['duplicate', 'none'].includes(win.fault)) throw Error('请先连接一个服务');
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
          throw Error('同一实例的网络故障不能重叠');
      }
      if (cfg.shape === 'mixed' && cfg.route === cfg.second) throw Error('请选择不同的第二个接口');

      msg.textContent = '正在隔离副本中执行接口并重放流量…';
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
    base ? '基准 ' + nfmt(base[k]) + unit + ' · Δ ' + nfmt(result[k] - base[k]) : '';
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
    '压测结果 · ' + (window.economy.scenes[config.scenario]?.[0] || shapes[config.shape]),
    `<div class="row"><b>${fmt(config.rps)} RPS · ${[config, ...(config.extra || [])]
      .map((t) => faults[t.fault])
      .join(' + ')} · ${result.samples.length} 个代码样本</b><small>以下为模型估算</small></div>
 <div class="labmetrics">${tileStat(
   '成功率',
   nfmt(result.success) + '%',
   compare('success', '%') ||
     (config.scenario === 'absent'
       ? '按时返回 404'
       : config.exercise != null
       ? '符合题设且未超时'
       : '2xx / 3xx 且未超时')
 )}${tileStat('吞吐 · RPS', fmt(result.throughput), compare('throughput') || '成功请求')}${tileStat(
      'P95 · ms',
      nfmt(result.p95),
      compare('p95') || 'P50 ' + nfmt(result.p50) + ' · P99 ' + nfmt(result.p99)
    )}${tileStat(
      '预计月费',
      window.economy.usd(result.bill.total),
      base?.bill
        ? '对照差额 ' + window.economy.delta(result.bill.total - base.bill.total)
        : '按本轮流量外推'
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
 <div class="notes">点击时间段回放。柱高为 P95，底部为成功率。P50 / P99 为 ${metric(
   result.p50
 )} / ${metric(result.p99)} ms。超时约 ${fmt(phases.reduce((a, p) => a + p.timeOut, 0))} 次。</div>
 ${tableHTML(['资源', '并行槽', '调用/s', '利用率', '平均排队', '流量 Mbps'], rows)}
 <div class="row"><b>逐请求回放</b><span id="frameNo"></span></div>
 <input type="range" min="0" max="35" value="0" id="traceSlider" aria-label="回放请求"><div id="benchTrace"></div>
 <div class="studiofoot"><span id="baseInfo">${
   base ? '已与本页固定基准对比' : '可固定结果，修改代码后再比较。'
 }</span>${action('benchBill', '费用明细')}${action('mapReplay', '画布回放')}${action(
      'setBase',
      '固定基准'
    )}${action('tune', '调整压测', true)}</div>`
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
      (s.out.valid === false ? ' · 不符合题设' : '');
    $('traceSlider').value = index;
    $('benchTrace').innerHTML =
      '<b>' +
      esc(s.step.path) +
      ' · ' +
      esc(
        s.step.effects
          .map((t) => (result.pools.find((r) => r.id === t.id)?.name || '') + ' ' + faults[t.kind])
          .join(' + ') || '无故障'
      ) +
      '</b>　<small>样本耗时 ' +
      metric(s.out.ms) +
      ' ms · 平均排队 ' +
      metric(s.wait / s.count) +
      ' ms</small><pre>' +
      esc(json(s.step.input).slice(0, 700)) +
      '\n' +
      s.trace
        .map((t) =>
          esc(
            (t.origin ? '[回源] ' : t.fill ? '[回填] ' : t.negative ? '[负命中] ' : '') +
              t.name +
              '.' +
              t.op +
              ' ' +
              t.args +
              ' → ' +
              (t.error || t.value || '') +
              ' · ' +
              t.ms +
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
      $('baseInfo').textContent = '设计已变更，请重新压测以更新账单';
      return;
    }
    window.economy.benchmark(result);
    window.economy.open();
  };
  $('mapReplay').onclick = () => window.belts.start(result);
  $('tune').onclick = benchmarkForm;
  $('setBase').onclick = () => {
    cache.base = result;
    $('baseInfo').textContent = '已固定本次基准，使用相同流量更容易比较。';
  };
  replay(0);
}
$('loadLab').onclick = benchmarkForm;

const quizNames = ['接口与边界', '用户规模', '读写与一致性', '性能目标', '故障策略'];
const prompts = [
  /接口|功能|范围|边界|api|支持|输入|输出|返回|需要做/i,
  /多少|规模|峰值|容量|存储|流量|比例|qps|rps|dau|留存|副本/i,
  /一致|热点|数据|幂等|重复|修改|过期|时序|读写|冲突|版本/i,
  /性能|延迟|可用性|目标|sla|slo|p95|p99|响应时间/i,
  /离线|失败|故障|丢失|降级|断开|恢复|容灾|隔离|超时|分区|宕机|容错/i,
];
function answersFor(ex) {
  const [daily, ratio, peak, bytes, years, copies] = ex.scale;
  return [
    ex.contract,
    '每天写入 ' +
      fmt(daily) +
      ' 条，读写比 ' +
      ratio +
      '∶1，峰值为平均负载的 ' +
      peak +
      ' 倍。每条 ' +
      fmt(bytes) +
      ' B，保留 ' +
      years +
      ' 年，合计 ' +
      copies +
      ' 份副本。',
    ex.data,
    '目标峰值下成功率至少 99%，P95 不超过 ' + ex.target + ' ms。按主要正常请求路径评估。',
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
  if (a.report) return '查看复盘';
  if (!a.deadline) return '自由练习';
  const left = Math.max(0, Math.ceil((a.deadline - Date.now()) / 1000));
  return left ? pad(Math.floor(left / 60)) + ':' + pad(left % 60) : '已到时';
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
    '<section class="panel"><div class="row"><b>复习进度 · ' +
    stats.covered +
    ' / ' +
    exercises.length +
    ' 题</b><small>' +
    stats.count +
    ' 次独立交卷</small></div><p>每道题按最近一次自主作答统计，不计参考副本。</p>' +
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
    (a.report.critical ? '优先修复关键错误' : a.report.score === 100 ? '回顾设计' : '建议复习') +
    ' · ' +
    exercises[a.id].title +
    '<span>查看复盘 ›</span></button></section>'
  );
}
function gallery() {
  const recent = projectRegistry
    .filter((p) => p.exercise != null)
    .slice()
    .reverse();
  arenaPage(
    '模拟面试',
    `<div class="row"><div><h2>选择一道系统设计题</h2><small>需求澄清、容量估算、代码验证、故障追问和复盘</small></div>${action(
      'randomQuiz',
      '随机抽题'
    )}</div>
 <div class="quizGrid">${exercises
   .map(
     (e, i) =>
       `<button data-quiz="${i}"><div class="row"><img src="${sprite(e.art)}"><small>0${i + 1}　${
         e.tier
       }</small></div><strong>${e.title}</strong><span>${e.brief}</span></button>`
   )
   .join('')}</div>
 <div class="notes">本地规则面试官按题目上下文回答。练习可随时看参考实现，限时模式仅在交卷后显示。成绩用于自评。</div>
 ${reviewPanel(reviewStats(recent.map((p) => localProjectData('attempt-' + p.id, null))))}
 ${
   recent.length
     ? '<h3>最近的练习与成绩</h3>' +
       recent
         .slice(0, 8)
         .map((p) => {
           const a = localProjectData('attempt-' + p.id, null);
           return (
             '<button class="past" data-past="' +
             p.id +
             '">' +
             esc(p.title) +
             '<span>' +
             esc(a?.report ? a.report.score + ' 分 · 复盘' : a ? timerText(a) : '打开') +
             ' ›</span></button>'
           );
         })
         .join('')
     : ''
 }
 <div class="studiofoot"><span>每次开题使用独立项目，原沙盘数据会保留。</span>${action(
   'returnMap',
   '回到画布'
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
    } · SYSTEM DESIGN</small><h2>${
      e.brief
    }</h2><p>面试官先给出业务背景，其他条件需要你提问。我们预建了接口签名和初始连线，接口逻辑由你实现。</p></div></div>
 <div class="formgrid">${selectField(
   '练习时长',
   'examLength',
   [
     [0, '自由练习 · 允许查看示例'],
     [15, '15 分钟 · 冲刺'],
     [30, '30 分钟 · 训练'],
     [45, '45 分钟 · 模拟面试'],
     [60, '60 分钟 · 深入设计'],
   ],
   0
 )}
 ${selectField(
   '岗位方向 · 影响设计追问',
   'examLevel',
   [
     ['基础', '初级 · API 与模型'],
     ['进阶', '高级 · 容量与可靠性'],
     ['架构', 'Staff · 演进与成本'],
   ],
   '进阶'
 )}</div>
 <p>限时模式按实际时间计时，关闭页面或切换项目不会暂停。时间到后以已保存版本交卷，离开项目时将在下次打开时结算。提交前请保存接口。所有检查均在本机完成。</p>
 <div class="studiofoot"><span>本地自测，不具有防作弊能力。</span>${action(
   'goGallery',
   '返回题库'
 )}${action('beginQuiz', '开始面试', true)}</div>`
  );
  $('goGallery').onclick = gallery;
  $('beginQuiz').onclick = () => {
    const minutes = +$('examLength').value,
      level = $('examLevel').value;
    const time = Date.now(),
      p = {
        id: 'exam' + time,
        title:
          e.title +
          ' · ' +
          (minutes ? minutes + ' 分钟' : '练习') +
          ' #' +
          (projectRegistry.filter((t) => t.exercise === id).length + 1),
        domain: e.domain,
        exercise: id,
      };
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
      source: '// 实现接口后再提交\nreturn reply(501, "TODO");',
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
    ['ask', '需求澄清'],
    ['size', '容量估算'],
    ['build', '架构与验证'],
    ['talk', '设计追问'],
    ['report', a.report ? '成绩复盘' : '交卷'],
  ];
  arenaPage(
    '模拟面试 · ' + e.title,
    `<div class="examNav"><div class="tabs">${sections
      .map(
        ([k, t]) =>
          '<button data-exam="' + k + '" class="' + (k === tab ? 'on' : '') + '">' + t + '</button>'
      )
      .join('')}</div><b id="examClock">${timerText(a)}</b></div>
 <div id="quizContent"></div><div class="studiofoot"><span id="examStatus">${
   a.report ? '原始成绩已封存，可继续修改项目练习。' : a.level + ' · 自动保存笔记和估算'
 }</span>${action('allTopics', '题库')}${action('mapExit', '回到画布')}${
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
    pane.innerHTML = `<div class="benchLayout"><section><div class="question"><small>面试官 · 本地规则</small><h3>${
      e.brief
    }</h3></div>
    <div id="conversation"></div>
    <form id="askForm"><input id="askInput" placeholder="例如，每天有多少写入？" maxlength="180" required><button class="secondary">提问</button></form>
    <div class="notes">可以用自己的话提问，也可以点选右侧主题。未匹配的提问不扣分。</div></section>
    <section class="panel"><h3>需求清单 · ${a.asked.length} / 5</h3>${quizNames
      .map(
        (name, i) =>
          `<button data-topic="${i}" class="past">${name}<span>${
            a.asked.includes(i) ? '✓' : '询问 ›'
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
          esc(answers[k] || '请换个问法，或从需求清单中选择一个范围。') +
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
    pane.innerHTML = `<h3>容量笔记</h3><p>${
      a.asked.includes(1) || a.report ? answersFor(e)[1] : '先询问「用户规模」获取估算参数。'
    }</p>
    <div class="formgrid trio">${['平均写 QPS', '峰值总 QPS', '副本总容量 · TB']
      .map(
        (name, i) =>
          `<label>${name}<input id="formula${i}" maxlength="200" value="${esc(
            a.estimates[i]
          )}" placeholder="输入数字或公式"><output id="out${i}"></output></label>`
      )
      .join('')}</div>
    <p>一年按 365 天，1 TB = 10¹² B。总峰值包含读取和写入。计算器支持 +、-、*、/、** 和括号，误差在 10% 内可得分。</p>
    ${
      !a.deadline || a.report
        ? '<details><summary>提示 · 展开估算思路</summary><p>平均写 = 日写入 ÷ 86400。总峰值 = 平均写 × (1 + 读写比) × 峰值倍数。容量 = 日写入 × 365 × 年数 × 单条字节数 × 副本数 ÷ 10¹²。</p></details>'
        : ''
    }
    <h3>资源预算</h3><div class="formgrid trio">${[
      'API 并行槽 · 3 台基准',
      'SQL 连接池 · 4 台基准',
      '带宽 Mbps',
      'Redis 并行槽',
    ]
      .map((n, i) => numberField(n, 'res' + i, a.resources[i] ?? 24, 1, [512, 2048, 100000, 1024][i]))
      .join('')}</div>
    <div class="notes">练习压测沿用此处的峰值与资源配置。交卷按题设峰值核验，避免用较低的流量掩盖瓶颈。</div>`;
    a.estimates.forEach((v, i) => {
      const input = $('formula' + i),
        out = $('out' + i);
      input.oninput = () => {
        a.estimates[i] = input.value;
        keepAttempt();
        try {
          out.textContent = '= ' + nfmt(calcEstimate(input.value));
        } catch (err) {
          out.textContent = input.value ? err.message : '待估算';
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
      a.asked.includes(0) || a.report ? e.contract : '先询问接口与边界，或根据下列接口自行设计。'
    }</p>
   ${graph.routes
     .map(
       (r) =>
         `<button class="past" data-editroute="${r.id}">${esc(r.method + ' ' + r.path)} <span>${
           langNames[r.language || 'js']
         } · 编辑 ›</span></button>`
     )
     .join('')}
   <div class="actionsLine">${action('goLoad', '按估算压测')}${
      !a.deadline || a.report ? action('previewPeak', '预演交卷峰值') : ''
    }${action('runPublic', '运行样例', true)}${
      !a.deadline || a.report ? action('exampleImpl', '参考实现') : ''
    }</div>
   <div id="publicResults"></div>
   <p>在画布上可以调整连线、添加实例、选择语言和查看日志。评分按约定的方法和路径匹配。样例执行与交卷使用全新的服务副本。</p>`;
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
        out.textContent = '按交卷条件执行压测…';
        try {
          const { result } = await peakCheck(a);
          if (!result) throw Error('找不到题目约定的主接口');
          if (out.isConnected && $('modal').open) benchmarkReport(result);
        } catch (err) {
          out.textContent = err.message;
        }
      };
    $('runPublic').onclick = async () => {
      const out = $('publicResults');
      out.textContent = '运行中…';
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
          '<p>参考代码使用 JavaScript，演示顺序执行时的行为。请对照并发、故障和补偿风险继续改进。</p>' +
          solutions[a.id]
            .map(
              (src, i) =>
                '<b>' + esc(e.routes[i].slice(0, 2).join(' ')) + '</b><pre>' + esc(src) + '</pre>'
            )
            .join('') +
          action('applyExample', '将参考实现写入新练习副本');
        $('applyExample').onclick = () => forkExample(a);
      };
  } else if (tab === 'talk') {
    const prompt =
      a.level === '基础'
        ? '描述 API 字段、错误码和索引。'
        : a.level === '进阶'
        ? '说明关键故障路径与恢复策略。'
        : '说明迁移、跨地域成本与回滚策略。';
    pane.innerHTML = `<h3>需求变更</h3><p>${e.change}</p><div class="question">${
      a.feedback
        ? '样例「' + esc(a.feedback) + '」尚未通过，请解释失败原因。'
        : graph.nodes.length < 3
        ? '目前没有下游服务，如何跨请求保存状态？'
        : prompt
    }</div>
    <textarea id="reasoning" placeholder="记录假设、备选方案、取舍和验证计划。回答供复盘和人工评价，不按字数计分。">${esc(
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
    pane.innerHTML = `<h2>提交当前保存的设计</h2><p>将在独立副本中运行额外检查、故障恢复和峰值压测。关键不变量失败时总分最高为 59 分。主观设计说明保留给自己或面试官审阅。</p>
  <div class="labmetrics">${tileStat('已确认需求', a.asked.length + '/5')}${tileStat(
      '已填估算',
      a.estimates.filter((v) => v.trim()).length + '/3'
    )}${tileStat('接口数量', graph.routes.length)}${tileStat(
      '权衡题',
      a.answer == null ? '未答' : '已答'
    )}</div>
  <div class="actionsLine">${action('finishExam', '确认交卷并评分', true)}</div>`;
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
      title: e.title + (improve ? ' · 改进版' : ' · 参考副本'),
      exercise: a.id,
      domain: e.domain,
    };
  const g = structuredClone(graph);
  if (!improve)
    for (const [i, [method, path, input]] of e.routes.entries()) {
      const route = g.routes.find((t) => t.method === method && t.path === path);
      if (!route) return toast('请先还原约定的接口');
      Object.assign(route, {
        language: 'js',
        source: solutions[a.id][i],
        input: json(input),
        recipe: null,
      });
    }
  if (!improve) g.library = '';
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
        (t.ok ? '通过' : '失败') +
        '</strong>　' +
        esc(t.name) +
        (t.critical ? ' · 关键' : '') +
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
  status.textContent = '正在执行额外用例与峰值压测…';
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
    status.textContent = '评分中断，可重试 · ' + err.message;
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
      ? '关键正确性检查失败'
      : !m || m.success < 99 || m.p95 > e.target
      ? '峰值性能未达标'
      : g.results.some((t) => !t.ok)
      ? '仍有功能或故障用例失败'
      : g.score >= 85
      ? '通过本轮目标'
      : '建议继续练习'
  }</h2>
 <p>${g.results.filter((r) => r.ok).length} / ${g.results.length} 项检查通过 · ${
    a.usedExample ? '参考副本' : a.deadline ? '限时练习' : '自由练习'
  } · ${g.critical ? '原始分 ' + g.raw + '，关键错误封顶 59 分' : '本地规则评分'}</p></section></div>
 <div class="benchLayout"><section>${g.points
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
 <section class="panel"><h3>峰值回放</h3><p>${
   m
     ? fmt(m.rps) +
       ' RPS · 成功率 ' +
       metric(m.success) +
       '%<br>P95 ' +
       metric(m.p95) +
       ' ms · 目标 ' +
       e.target +
       ' ms<br>最忙资源 ' +
       esc(m.bottleneck) +
       ' · ' +
       (m.monthly == null ? metric(m.units) + ' 单位' : window.economy.usd(m.monthly) + '/月')
     : '未找到主要接口'
 }</p>
 <small>按主接口成功路径评估，延迟含超时。错误状态或返回值不符会降低成功率。</small><h3>容量参考</h3>${g.expected
   .map(
     (v, i) =>
       '<p class="estimateLine">' +
       ['平均写 QPS', '峰值总 QPS', '副本总 TB'][i] +
       '　' +
       nfmt(v) +
       ' <span class="' +
       (g.estimates[i] ? 'green' : 'red') +
       '">' +
       (g.estimates[i] ? '✓' : '×') +
       '</span></p>'
   )
   .join('')}
 <p>权衡题建议　${e.trade[1][e.trade[2]]}。<br>${e.trade[3]}</p></section></div>
 ${
   a.previous != null
     ? '<p>对比上次 ' + a.previous + ' 分，本次变化 ' + (g.score - a.previous) + ' 分。</p>'
     : ''
 }
 <h3>检查详情与反例</h3>${caseList(g.results)}
 <details><summary>交卷代码与设计说明</summary><pre>${esc(a.notes || '未填写')}\n${esc(
    g.topology
  )}\n${esc(
    g.design.map((t) => t.name + ' · ' + langNames[t.language] + '\n' + t.source).join('\n\n')
  )}</pre></details>
 <p>使用固定场景和顺序请求检查，不能证明所有并发执行都正确。沟通与开放式回答需人工复核。</p>
 <div class="actionsLine">${action('downloadGrade', '导出复盘 JSON')}${action(
    'caseReplay',
    '转成场景测试'
  )}${action('retryQuiz', '重新开题')}${action('improve', '用当前设计再练', true)}</div>`;
  $('caseReplay').onclick = () => {
    $('tests').click();
    $('caseCode').value = json(reviewCases(a));
    $('testStatus').textContent = '已装入本轮用例。保存步骤会替换项目原有测试。';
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
    '原理实验 · 三副本 KV',
    `
 <div class="row"><div><h2>一次成功写入，为什么还会读到旧值？</h2><small>操作同一个键 x，观察副本传播、确认票数和真实时间顺序。</small></div></div>
 <div class="actionsLine"><button class="secondary" id="demoStale">演示旧读</button><button class="secondary" id="demoSafe">多数派读取</button><button class="secondary" id="demoRecovery">恢复与读修复</button><button class="secondary" id="demoCrash">单副本丢失</button></div>
 <div class="replicaGrid" id="replicaGrid"></div>
 <div class="benchLayout"><section>
 <div class="formgrid trio">${selectField(
   '协调节点',
   'coordinator',
   [
     [0, 'A'],
     [1, 'B'],
     [2, 'C'],
   ],
   0
 )}${selectField('写确认 W', 'writeVotes', [1, 2, 3], 2)}${selectField(
      '读确认 R',
      'readVotes',
      [1, 2, 3],
      1
    )}</div>
 <div class="actionsLine"><input id="kvValue" maxlength="30" value="v1" aria-label="写入值">${action(
   'kvWrite',
   '写入',
   true
 )}${action('kvRead', '读取')}</div>
 <div class="actionsLine"><label class="toggle"><input id="repair" type="checkbox">读修复</label><label class="toggle"><input id="concurrent" type="checkbox">发起后暂停</label>${action(
   'addTick',
   '+5 ms'
 )}${action('finishTick', '+30 ms')}</div>
 <div id="kvVerdict" class="question"></div><div class="notes" id="quorumNote"></div>
 </section><section class="panel">
 <div class="row"><b>消息时间线</b><small id="frameLabel"></small></div><input id="frameRange" type="range" min="0" aria-label="时间线位置"><div id="frameLog"></div>
 <div class="actionsLine">${action('prevFrame', '上一步')}${action('nextFrame', '下一步')}${action(
      'lastFrame',
      '回到最新'
    )}</div></section></div>
 <div id="kvHistory"></div>
 <details><summary>如何解读结果</summary><p>协调节点分别在 1 / 4 / 9 ms 后访问本机和另外两台副本，回包耗时相同。写按发起顺序分配全局版本，读返回最先响应的 R 票中的最高版本。超时为 24 ms，已写入的值仍可能可见。隔离节点可自读自写。开启发起后暂停，可交错多个请求再推进时间。</p>
 <p>检查器对最多 12 次单键操作枚举符合实时先后关系的合法顺序。写超时视为结果不确定。找到可行顺序只说明本次历史成立。这里未实现 Raft、时钟漂移或完整的多键事务。「生成 KV 项目」沿用 W、R 和读修复设置，生成基于三个 Redis 实例的顺序调用代码与回归测试，不复制实验事件。</p></details>
 <div class="studiofoot"><span id="labNotice">拖动滑块复盘。新操作追加到最新时刻。</span>${action(
   'undoKV',
   '撤销操作'
 )}${action('resetKV', '重置实验')}${action('generateKV', '生成 KV 项目', true)}</div>`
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
          }">${n.down ? '宕机' : n.isolated ? '隔离' : '在线'}</span></b><code>x = ${esc(n.value)} · #${
            n.version
          }</code><div class="kvControls"><button data-node="${i}" data-kv="isolate">${
            n.isolated ? '连通' : '隔离'
          }</button><button data-node="${i}" data-kv="crash">${
            n.down ? '重启' : '宕机'
          }</button><button data-node="${i}" data-kv="wipe">丢盘</button></div></section>`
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
      (timeouts
        ? '<p class="yellow">' + timeouts + ' 次超时。即便历史合法，请求也可能不可用。</p>'
        : '');
    $('kvHistory').innerHTML = tableHTML(
      ['编号', '入口', '操作', '值', '开始', '结束', '结果'],
      f.history.map((o) => [o.id, o.who, o.type, esc(o.value ?? '—'), o.start, o.end ?? '—', o.status])
    );
    $('prevFrame').disabled = k === 0;
    $('nextFrame').disabled = k === frames.length - 1;
    $('labNotice').textContent =
      k === frames.length - 1 ? '正在查看最新时刻。' : '回放中，新增操作会追加到最新时刻。';
    note();
  }
  function note() {
    $('quorumNote').textContent =
      +$('writeVotes').value + +$('readVotes').value > 3
        ? 'W + R > 3，读写集合相交。分区时少数派可能无法完成请求。集合相交本身不能证明线性一致性。'
        : 'W + R ≤ 3，读写集合可能不相交。试试隔离 C，再从 A 写入、从 C 读取。';
  }
  function addAction(act) {
    if (trainingActions.length >= 60) {
      $('labNotice').textContent = '已达到 60 步，请重置实验';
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
    '<div class="actionsLine"><input id="moduleName" maxlength="42" placeholder="模块名 · 如 UserStore"><button id="saveModule" class="secondary">保存到模块库</button></div>' +
    (modules.length
      ? '<div class="actionsLine"><select id="modulePick">' +
        selectOpts(
          modules.map((m, i) => [i, m.name + ' · v' + m.version]),
          modules.length - 1
        ) +
        '</select>' +
        action('insertModule', '追加到共享代码') +
        '</div>'
      : '') +
    '<small id="moduleStatus">模块库按语言在本机跨项目复用。追加后检查客户端名称，保存接口后生效。</small>';
  $('saveModule').onclick = () => {
    const name = $('moduleName').value.trim(),
      src = $('library').value;
    if (!name || !src.trim()) {
      $('moduleStatus').textContent = '请填写模块名和共享代码';
      return;
    }
    const version = 1 + modules.filter((m) => m.name === name).length;
    modules.push({ name, version, src });
    writeLocal('reusable-' + language, modules);
    moduleShelf(language);
    $('moduleStatus').textContent = '已保存 ' + name + ' · v' + version;
  };
  if ($('insertModule'))
    $('insertModule').onclick = () => {
      const src = modules[+$('modulePick').value].src;
      if ($('library').value.includes(src)) {
        $('moduleStatus').textContent = '当前代码已包含此模块';
        return;
      }
      $('library').value = [$('library').value, src].filter(Boolean).join('\n\n');
      $('library').oninput();
      $('moduleStatus').textContent = '已加入草稿。确认后保存接口。';
    };
}
function buildKV() {
  const w = +$('writeVotes').value,
    r = +$('readVotes').value,
    repair = $('repair').checked;
  const p = { id: 'quorum' + Date.now(), title: '三副本 KV · W' + w + ' R' + r, domain: 0 };
  const g = newPrototype(0);
  g.nodes = g.nodes.slice(0, 2);
  const names = ['redis', 'redis_3', 'redis_4'];
  g.edges = [[0, 1]];
  for (let i = 0; i < 3; i++) {
    g.nodes.push({ ...makeNode('redis', i + 2, 73, 21 + i * 28, datasets[0]), alias: names[i] });
    g.edges.push([1, i + 2]);
  }
  g.nextId = 5;
  g.library = `// 顺序调用三个独立 Redis 实例。沙盘时钟用作单写者版本。
function replicaStore(nodes, W, R, repair) {
  return {
    put(key, value) {
      const row = { value, version: now() };
      let votes = 0;
      for (const node of nodes) {
        try { node.set(key, row); votes++; }
        catch (e) { console.warn(e.message); }
      }
      if (votes < W) throw Error("写入未获得足够确认，部分副本可能已更新");
      return { votes, version: row.version };
    },
    get(key, first = 0) {
      const replies = [];
      for (let i=0; i<nodes.length && replies.length<R; i++) {
        const node = nodes[(first + i) % nodes.length];
        try { replies.push(node.get(key)); }
        catch (e) { console.warn(e.message); }
      }
      if (replies.length < R) throw Error("读取未获得足够确认");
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
  g.routes = [
    ['PUT', { key: 'x', value: 'v1' }, 'return kv.put(req.key, req.value);'],
    ['GET', { key: 'x', first: 2 }, 'return kv.get(req.key, req.first) ?? notFound();'],
  ].map(([method, input, source], i) => ({
    method,
    path: '/kv',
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
  toast('已生成独立项目。运行场景测试，检查恢复后的读取。', true);
}
