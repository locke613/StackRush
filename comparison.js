// Both plots and request traces share the design colors. Request probes are independent of the load sweep.
function drawComparison(container, { config, runs }, selection = {}) {
  const colors = ['#b9a4ff', '#56d8e5', '#ffc16b', '#fa92c1'];
  const valid = runs.filter((run) => !run.error && run.report);
  const { rates } = config;
  const value = (n) => (Number.isFinite(n) ? nfmt(n) : '–');
  const money = (n) =>
    Number.isFinite(n) ? '$' + n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : '–';
  const title = (run) =>
    `<strong class="cmp-name" style="--series:${colors[runs.indexOf(run)]}">${esc(run.name)}</strong>`;
  const badge = (pass) =>
    `<span class="cmp-flag ${pass ? 'ok' : 'bad'}">${pass ? ui.cmpPass : ui.cmpFail}</span>`;
  const display = (obj) => esc(typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) ?? '–');
  const $part = (name) => container.querySelector('.cmp-' + name);
  container.classList.add('cmpResults');
  const failures = valid.flatMap((run) => run.report.points.filter((p) => !p.pass).map((p) => p.rps));
  let index = selection.index ?? (failures.length ? rates.indexOf(Math.min(...failures)) : rates.length - 1);
  const metrics = {
    p95: ['P95', 'ms', config.p95],
    success: [ui.cmpSuccess, '%', config.success],
    p99: ['P99', 'ms'],
    throughput: [ui.cmpThroughput, 'RPS'],
    cost: [ui.cmpCost, 'USD'],
  };
  let metric = 'p95';
  container.innerHTML =
    tableHTML(
      [
        ui.cmpDesign,
        ui.cmpChecks,
        ui.cmpCeiling,
        ui.cmpBreak,
        ui.trialLimitReason,
        ui.cmpCost + ' · ' + value(Math.max(...rates)) + ' RPS',
      ],
      runs.map((run) => {
        if (!valid.includes(run)) return [title(run), '–', '–', '–', '–', '–'];
        const { points, checks, total, maxPassingRps, firstFailure } = run.report;
        const limit = points.find((p) => !p.pass);
        const why =
          firstFailure != null
            ? `<button class="cmp-jump" data-probe="${firstFailure}">${ui.trialFirst} #${
                firstFailure + 1
              } ↓</button>`
            : !limit
            ? '<span class="ok">' + ui.trialSweepOk + '</span>'
            : [
                limit.p95 > config.p95 ? 'P95 ' + value(limit.p95) + ' ms' : '',
                limit.success < config.success ? ui.cmpSuccess + ' ' + value(limit.success) + '%' : '',
              ]
                .filter(Boolean)
                .join(' · ');
        return [
          title(run),
          `<b class="${checks === total ? 'ok' : 'bad'}">${checks} / ${total}</b>`,
          value(maxPassingRps || null),
          value(limit?.rps),
          why,
          money(run.cost),
        ];
      })
    ) +
    runs
      .filter((r) => r.error)
      .map((r) => `<div class="cmp-error">${title(r)} ${esc(r.error)}</div>`)
      .join('');
  if (!valid.length) return;

  container.insertAdjacentHTML(
    'beforeend',
    `
    <div class="cmp-head"><h3>${ui.cmpChart}</h3>
      <div class="cmp-controls">${Object.entries(metrics)
        .map(([key, [name]]) => `<button type="button" data-metric="${key}">${name}</button>`)
        .join('')}</div>
    </div>
    <section class="cmp-chart">
      <div class="cmp-legend"></div>
      <div class="cmp-scroll"><div style="min-width:${Math.max(260, rates.length * 68 + 74)}px">
        <div class="cmp-plot"></div>
        <div class="cmp-axis" aria-label="${ui.cmpRate}"><span>RPS</span>${rates
      .map((rate, i) => `<button type="button" data-rate="${i}">${value(rate)}</button>`)
      .join('')}</div>
      </div></div>
    </section>
    <div class="cmp-details cmp-grid"></div>
    <div class="cmp-evidence"></div>`
  );

  function chart() {
    const [, unit, target] = metrics[metric];
    const format = (n) => (metric === 'cost' ? money(n) : value(n) + ' ' + unit);
    const upper = Math.max(
      1,
      target || 0,
      ...valid.flatMap((run) => run.report.points.map((p) => p[metric] || 0))
    );
    const x = (i) => (100 * (i + 0.5)) / rates.length + '%';
    const y = (n) => 144 - ((n || 0) / upper) * 132;
    const guides = [0, 0.5, 1]
      .map((t) => `<line x1="0" x2="100%" y1="${y(upper * t)}" y2="${y(upper * t)}" stroke="#364061"/>`)
      .join('');
    const lines = valid
      .map((run) => {
        const points = run.report.points;
        const stroke = colors[runs.indexOf(run)];
        return points
          .map(
            (p, i) => `${
              i
                ? `<line x1="${x(i - 1)}" x2="${x(i)}" y1="${y(points[i - 1][metric])}" y2="${y(
                    p[metric]
                  )}" stroke="${stroke}" stroke-width="2.5"/>`
                : ''
            }
       <circle cx="${x(i)}" cy="${y(p[metric])}" r="${
              i === index ? 5 : 3.5
            }" stroke="${stroke}" stroke-width="2" fill="${
              i === index ? stroke : '#12172a'
            }"><title>${esc(run.name)} · ${value(p.rps)} RPS · ${format(p[metric])}</title></circle>`
          )
          .join('');
      })
      .join('');
    const limit = Number.isFinite(target);
    $part('legend').innerHTML =
      valid
        .map((run) => `<span>${title(run)} ${format(run.report.points[index][metric])}</span>`)
        .join('') + (limit ? `<span class="cmp-target">${ui.cmpTarget} ${format(target)}</span>` : '');
    $part('plot').innerHTML = `<div><span>${value(upper)}</span><span>${value(
      upper / 2
    )}</span><span>0</span></div>
       <svg width="100%" height="156" role="img" aria-label="${metrics[metric][0]} · ${unit}">
        ${guides}<line x1="${x(index)}" x2="${x(index)}" y1="4" y2="152" stroke="#ad98fb" opacity=".55"/>
        ${
          limit
            ? `<line x1="0" x2="100%" y1="${y(target)}" y2="${y(
                target
              )}" stroke="#6be8b9" stroke-dasharray="5 4"/>`
            : ''
        }
        ${lines}
       </svg>`;
    container
      .querySelectorAll('[data-metric]')
      .forEach((b) => b.setAttribute('aria-pressed', String(metric === b.dataset.metric)));
    container
      .querySelectorAll('[data-rate]')
      .forEach((b) => b.setAttribute('aria-pressed', String(index === Number(b.dataset.rate))));
  }

  function detail(run) {
    const p = run.report.points[index];
    const resources = [...p.resources].sort((a, b) => b.load - a.load);
    const table = tableHTML(
      [ui.cmpResource, ui.cmpLoad, ui.cmpWait + ' · ms', ui.cmpPeak + ' · ms', ui.cmpCalls],
      resources.map((r) => [
        esc(r.name),
        `<span class="cmp-load ${r.load >= 1 ? 'bad' : 'ok'}">${value(
          r.load * 100
        )}%<i style="width:${Math.min(100, r.load * 100)}%"></i></span>`,
        value(r.wait),
        value(r.peak),
        value(r.calls),
      ])
    );
    const phases = p.phases?.length
      ? `<details><summary>${ui.cmpPhases}</summary>${tableHTML(
          [ui.cmpSecond, 'RPS', ui.cmpSuccess, 'P95 · ms', ui.cmpTimeouts],
          p.phases.map((phase, t) => {
            const active =
              config.fault && config.fault !== 'none' && t >= config.begin && t < config.end;
            return [
              active ? `<b class="bad">${t + 1}</b>` : t + 1,
              value(phase.rate),
              value(phase.success) + '%',
              value(phase.p95),
              value(phase.timeOut),
            ];
          })
        )}</details>`
      : '';
    const stats = [
      [ui.cmpSuccess, value(p.success) + '%'],
      ['P95', value(p.p95) + ' ms'],
      ['P99', value(p.p99) + ' ms'],
      [ui.cmpThroughput, value(p.throughput) + ' RPS'],
      [ui.cmpTimeouts, value(p.timeouts)],
      [ui.cmpCost, money(p.cost)],
    ];
    return `<section class="cmp-card">
      <div class="cmp-head">${title(run)}<span>${value(p.rps)} RPS · ${badge(p.pass)}</span></div>
      <div class="cmp-stats">${stats
        .map(([label, num]) => `<span><small>${label}</small><b>${num}</b></span>`)
        .join('')}</div>
      <small>${ui.cmpHotspot} · </small><b>${esc(p.hotspot || '–')}</b>
      ${
        p.pressure
          ? `<small class="cmp-pressure">${ui.cmpSecond} ${p.pressure.phase + 1} · ${ui.cmpLoad} ${value(
              p.pressure.load * 100
            )}% · ${ui.cmpWait} ${value(p.pressure.wait)} ms<br>${ui.trialBusyKey} · <b>${esc(
              p.pressure.key
            )}</b> (${value(p.pressure.share * 100)}%)</small>`
          : ''
      }
      ${table}${phases}${p.hardware?.length ? window.hardwareLab.pressure(p.hardware) : ''}
    </section>`;
  }
  function selectRate(i) {
    index = i;
    selection.onChange?.(i);
    chart();
    $part('details').innerHTML = valid.map(detail).join('');
  }
  $part('controls').onclick = (e) => {
    const key = e.target.closest('[data-metric]')?.dataset.metric;
    if (key) {
      metric = key;
      chart();
    }
  };
  $part('axis').onclick = (e) => {
    const i = e.target.closest('[data-rate]')?.dataset.rate;
    if (i !== undefined) selectRate(Number(i));
  };
  $part('plot').onclick = (e) => {
    const svg = e.target.closest('svg');
    if (!svg) return;
    const box = svg.getBoundingClientRect();
    selectRate(
      Math.min(
        rates.length - 1,
        Math.max(0, Math.floor(((e.clientX - box.left) / box.width) * rates.length))
      )
    );
  };
  selectRate(index);

  const count = Math.max(...valid.map((r) => r.history.length));
  if (!count) return;
  const passed = (run, i) =>
    run.verdicts[i] === true && !run.history[i]?.error && run.report.firstFailure !== i;
  const probes = Array.from({ length: count }, (_, i) => ({
    i,
    failed: valid.some((run) => run.history[i] && !passed(run, i)),
    route: valid.find((run) => run.history[i])?.history[i].route || '',
  }));
  $part('evidence').innerHTML = `<div class="cmp-head">
      <h3>${ui.cmpTrace}</h3>
      <select aria-label="${ui.cmpRequest}">${probes
    .map(
      ({ i, failed, route }) =>
        `<option value="${i}">#${i + 1} · ${failed ? ui.cmpFail : ui.cmpPass} · ${esc(route)}</option>`
    )
    .join('')}</select>
    </div><div class="cmp-samples cmp-grid"></div>`;
  function probe(run, i) {
    const h = run.history[i],
      verdict = run.verdicts[i];
    if (!h) return `<section class="cmp-card">${title(run)} · ${ui.cmpNoData}</section>`;
    const worker = Number.isInteger(h.worker) && h.worker >= 0 ? h.worker + 1 : '–';
    const error = [h.error, typeof verdict === 'string' ? verdict : ''].filter(Boolean);
    return `<section class="cmp-card">
      <div class="cmp-head">${title(run)}${badge(passed(run, i))}</div>
      <small>${ui.cmpRequest} #${i + 1} · ${ui.cmpSecond} ${value(h.phase + 1)} · ${esc(h.route)} · ${
      ui.cmpWorker
    } ${worker}</small>
      <pre>${display(h.input)}</pre>
      <small>${ui.cmpResponse} · ${esc(h.status ?? '–')} · ${value(h.ms)} ms</small>
      <pre>${display(h.body)}</pre>
      ${[...new Set(error)].map((s) => `<div class="cmp-error">${esc(s)}</div>`).join('')}
      <small>${ui.cmpSteps} · ${h.calls.length}</small>
      <ol>${h.calls.map((call) => `<li>${esc(call)}</li>`).join('')}</ol>
    </section>`;
  }
  const select = $part('evidence').querySelector('select');
  select.selectedIndex = probes.find((p) => p.failed)?.i ?? 0;
  select.onchange = () => {
    $part('samples').innerHTML = valid.map((r) => probe(r, select.selectedIndex)).join('');
  };
  select.onchange();
  for (const btn of container.querySelectorAll('[data-probe]'))
    btn.onclick = () => {
      select.selectedIndex = +btn.dataset.probe;
      select.onchange();
      $part('evidence').scrollIntoView({ block: 'center' });
    };
  return selectRate;
}
