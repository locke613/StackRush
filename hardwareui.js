'use strict';
// Both views use the same settings and stage labels as the worker traces.
window.hardwareLab = (() => {
  const model = hardwareModel,
    lab = cacheLabModel;
  const labels = {
    cores: ui.hwCores,
    ramMB: ui.hwRam,
    diskIOPS: ui.hwDisk,
    fsyncMs: 'fsync · ms',
    mbps: ui.hwNetwork,
    rttMs: 'RTT · ms',
  };
  const stages = {
    rpc: ['RPC', '#63d7f6'],
    cpu: ['CPU', '#a792ff'],
    wal: ['WAL', '#ffb974'],
    raft: ['Raft', '#ff88a0'],
    readIndex: ['ReadIndex', '#ffcc6c'],
    apply: ['Apply', '#50dfab'],
    aof: ['AOF', '#ffb974'],
  };
  const spec = ({ hardware: h, type }) =>
    [
      h.cores + ' vCPU',
      nfmt(h.ramMB) + ' MiB',
      nfmt(h.diskIOPS) + ' IOPS',
      nfmt(h.mbps) + ' Mbps',
      'RTT ' + nfmt(h.rttMs) + ' ms',
      'fsync ' + nfmt(h.fsyncMs) + ' ms',
      type === 'etcd' ? h.etcdRead : 'AOF ' + h.redisSync,
    ].join(' · ');
  const describe = (q) =>
    q.stages.map((s) => stages[s.id][0] + ' ' + nfmt(s.ms) + ' ms').join(' + ') +
    (q.usedBytes == null ? '' : ' · RAM ' + nfmt(q.usedBytes) + ' B') +
    (q.evicted ? ' · ' + ui.hwEvicted + ' ' + q.evicted : '') +
    (q.quorum > 1 ? ' · ' + ui.hwQuorum + ' ' + q.online + '/' + q.quorum : '');
  const field = (k, list, v, title) => selectField(title, 'hw-' + k, list, v);
  const val = (k) => $('hw-' + k).value;
  function resources(h) {
    return (
      '<div class="hwFields">' +
      Object.entries(labels)
        .map(([k, title]) =>
          numberField(title, 'hw-' + k, h[k], ...model.bounds[k]).replace(
            'type="number"',
            k.endsWith('Ms') ? 'type="number" step="any"' : 'type="number"'
          )
        )
        .join('') +
      '</div>'
    );
  }
  function policies(h, type) {
    return (
      (type === 'etcd'
        ? ''
        : field('redisSync', ['off', 'everysec', 'always'], h.redisSync, ui.hwAof)) +
      (type === 'redis'
        ? ''
        : field(
            'etcdRead',
            [
              ['linearizable', ui.hwStrong],
              ['serializable', ui.hwLocal],
            ],
            h.etcdRead,
            ui.hwRead
          ))
    );
  }
  function readSettings(previous) {
    const h = { ...previous };
    for (const k of Object.keys(labels)) h[k] = $('hw-' + k).valueAsNumber;
    for (const k of ['redisSync', 'etcdRead']) if ($('hw-' + k)) h[k] = val(k);
    return model.validate(h);
  }
  function bar(title, q) {
    if (!q) return '';
    const state = q.quorum > 1 ? ' · ' + ui.hwQuorum + ' ' + q.online + '/' + q.quorum : '';
    return `<div class="hwPath">
      <div><b>${title}</b><small>${state}</small><strong class="${q.available ? '' : 'red'}">${
      q.available ? nfmt(q.ms) + ' ms' : ui.error
    }</strong></div>
      <div class="hwStrip">${q.stages
        .map((s) => `<i style="flex:${s.ms};background:${stages[s.id][1]}"></i>`)
        .join('')}</div>
      <div class="hwLegend">${q.stages
        .map((s) => `<span style="color:${stages[s.id][1]}">${stages[s.id][0]} ${nfmt(s.ms)}</span>`)
        .join('')}</div>
    </div>`;
  }
  const devices = [
    ['cpu', 'CPU', ui.hwCpuTip],
    ['disk', 'Disk', ui.hwDiskTip],
    ['network', 'NIC', ui.hwNicTip],
  ];
  function pressure(rows) {
    if (!rows.length) return '';
    return rows
      .map(
        (r) => `<div class="hwPressure">
      <div class="row"><b>${ui.hwPressure} · ${esc(r.name)}</b><small>${ui.cmpWait} ${nfmt(
          r.queue
        )} ms</small></div>
      ${devices
        .map(
          ([k, label]) => `<div class="hwMeter"><span>${label} · ${
            r[k] ? r.hosts.find((m) => m[k] === r[k]).machine : '—'
          }</span>
        ${rectBar(r[k], loadColor(r[k]))}<b style="color:${loadColor(r[k])}">${pct(r[k])}</b></div>`
        )
        .join('')}
      <details><summary>${ui.hwByHost}</summary>
      <small>${ui.hwPressureHint}</small>
      ${tableHTML(
        ['', ...devices.map((d) => d[1]), ui.cmpWait],
        r.hosts.map((m) => [
          m.machine,
          ...devices.map(([k]) => `<span style="color:${loadColor(m[k])}">${pct(m[k])}</span>`),
          nfmt(m.queue) + ' ms',
        ])
      )}</details></div>`
      )
      .join('');
  }

  function configure(node, back) {
    if (!proto || examActive()) return;
    const type = adapters[node.type];
    const h = model.validate(node.hardware);
    arenaPage(
      ui.hwTitle + ' · ' + esc(node.alias),
      `
      <div class="hwLab"><section class="panel"><div class="row"><b>${
        ui.hwAssume
      }</b><strong id="hwPrice"></strong></div>
      <div id="hwSettings">${resources(h)}<div class="hwFields">${policies(h, type)}</div></div>
      <p>${type === 'etcd' ? ui.hwConsistency : ui.hwAsync}</p><small>${ui.hwCapacity}</small></section>
      <section class="panel"><b>${ui.hwPreview}</b><div id="hwPreview" class="hwGrid"></div>
      <p>${ui.hwModel}</p></section>
      <div class="studiofoot"><span></span>${
        node.hardware ? action('hwRestore', ui.hwLegacyAction) : ''
      }
        ${action('hwBack', ui.servers2)}${action('hwApply', ui.hwSubmit, true)}</div></div>`
    );
    function preview() {
      try {
        const n = { ...node, hardware: readSettings(h) };
        const primary = n.cluster?.members.find((m) => m.primary);
        const copies =
          n.cluster?.members.filter((m) => !m.down && !m.primary && m.shard === primary.shard).length ||
          0;
        if (primary?.down) n.offline = true;
        const op = type === 'etcd' ? 'put' : 'set';
        $('hwPrice').textContent = ui.clusterFixedCost + ' ' + window.economy.machineCost(n);
        $('hwPreview').innerHTML =
          bar('GET', model.quote(n, 'get', 1024, false)) +
          bar(op.toUpperCase(), model.quote(n, op, 1024, true, copies));
        $('hwApply').disabled = false;
      } catch (e) {
        $('hwPrice').textContent = '';
        $('hwPreview').textContent = e.message;
        $('hwApply').disabled = true;
      }
    }
    function apply(settings) {
      checkpoint();
      if (settings) node.hardware = settings;
      else delete node.hardware;
      latest = null;
      window.economy.forget();
      commit(ui.hwSaved);
      back();
    }
    $('hwSettings').oninput = preview;
    $('hwBack').onclick = back;
    $('hwApply').onclick = () => apply(readSettings(h));
    if ($('hwRestore')) $('hwRestore').onclick = () => apply(null);
    preview();
  }

  // Keep the baseline first so the editable project has the same response oracle.
  function fork({ plan, designs }, live) {
    const { name, graph: design } = designs[live];
    const project = {
      id: String(Date.now()),
      title: ui.hwCompare + ' · ' + name,
      domain: design.domain,
    };
    const versions = designs.filter((_, i) => i !== live);
    projectRegistry.push(project);
    writeLocal('projectsV1', projectRegistry);
    writeLocal('project-' + project.id, design);
    writeLocal('trials-' + project.id, { plan, versions });
    const prices = localProjectData('rates-' + activeProject.id, null);
    if (prices) writeLocal('rates-' + project.id, prices);
    closeDialog();
    useProject(project);
    window.trialEditor.open();
  }

  function summary(runs, index) {
    const cols = [
      ui.cmpDesign,
      ui.cmpChecks,
      ui.hitRate2,
      ui.hwOrigin,
      'DB RPS',
      'P95 · ms',
      ui.cmpSuccess,
      ui.cmpThroughput + ' · RPS',
      ui.cmpCost,
    ];
    return tableHTML(
      cols,
      runs.map((r, i) => {
        const p = r.report.points[index],
          c = r.cache;
        const valid = r.report.checks === r.report.total;
        return [
          `<b class="hwName hwN${i}">${r.name}</b> <span class="${p.pass ? 'green' : 'red'}">${
            p.pass ? ui.cmpPass : ui.cmpFail
          }</span>`,
          `<span class="${valid ? '' : 'red'}">${r.report.checks}/${r.report.total}</span>`,
          c.hits + c.misses ? pct(c.hits / (c.hits + c.misses)) : '—',
          c.origin,
          nfmt(p.traffic.calls[3] || 0),
          p.throughput ? nfmt(p.p95) : '—',
          metric(p.success) + '%',
          nfmt(p.throughput),
          window.economy.usd(p.cost, 0),
        ];
      })
    );
  }

  function serviceCard(r, index, i) {
    const p = r.report.points[index],
      c = r.cache;
    return `<section class="panel">
      <div class="row"><strong class="hwName hwN${i}">${r.name}</strong><small>RAM ${nfmt(
      c.used / 1024
    )} KiB · ${ui.hwEvicted} ${c.evicted}</small></div>
      ${c.errors ? `<p class="red">${ui.hwErrors} × ${c.errors} · ${esc(c.firstError)}</p>` : ''}
      <small>${ui.hwSampleTime} · ms</small>
      ${bar('GET' + (c.readHit ? ' · HIT' : c.misses ? ' · MISS' : ''), c.read)}
      ${bar(i === 1 ? 'SET' : 'PUT', c.write)}
      ${pressure(p.hardware)}
    </section>`;
  }

  function guidance(runs, index, opts) {
    const [, redis, etcd] = runs;
    if (opts.failed === 2) return opts.fallback ? ui.hwFallbackTip : ui.hwNoQuorum;
    if (redis.cache.evicted && etcd.cache.firstError?.includes('QUOTA_EXCEEDED')) return ui.hwRamTip;
    const issues = [];
    for (const r of [redis, etcd]) {
      for (const h of r.report.points[index].hardware) {
        for (const [k, name, tip] of devices)
          if (h[k] > 1) issues.push({ load: h[k], label: r.name + ' · ' + name, tip });
      }
    }
    if (issues.length) {
      const { label, load, tip } = issues.sort((a, b) => b.load - a.load)[0];
      return label + ' ' + pct(load) + ' · ' + ui.hwOver + ' · ' + tip;
    }
    return opts.keys === 180 ? ui.hwMissTip : ui.hwHot;
  }

  function results(root, output, opts, selected) {
    const { runs, config } = output;
    root.innerHTML = `<div class="hwRates"><b>RPS</b>${config.rates
      .map((rate, i) => `<button data-hwrate="${i}">${nfmt(rate)}</button>`)
      .join('')}</div>
      <div id="hwSummary"></div><small>${ui.hwSample} ${ui.hwSlo}</small>
      <p id="hwTip"></p>
      <div id="hwCards" class="hwGrid"></div>
      <details class="panel"><summary>${ui.hwDetail}</summary><div id="hwCurves"></div></details>
      <p>${ui.hwReplay}</p>`;
    const buttons = root.querySelectorAll('[data-hwrate]');
    function change(index) {
      selected.index = index;
      buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === index)));
      $('hwSummary').innerHTML = summary(runs, index);
      $('hwTip').textContent = guidance(runs, index, opts);
      $('hwCards').innerHTML = serviceCard(runs[1], index, 1) + serviceCard(runs[2], index, 2);
    }
    const selectRate = drawComparison($('hwCurves'), output, {
      index: selected.index,
      onChange: change,
    });
    buttons.forEach((b, i) => {
      b.onclick = () => selectRate(i);
    });
  }

  function open() {
    if (!proto || examActive()) return;
    const initial = lab.defaults(),
      h = initial.hardware;
    const presets = [
      [ui.hwWarm, {}],
      [ui.hwCold, { keys: 180 }],
      [ui.hwTight, { bytes: 8192, keys: 150, ramMB: 1 }],
      [ui.hwLost, { failed: 2 }],
    ];
    arenaPage(
      ui.hwCompare + ' · Redis / etcd / MySQL',
      `
      <div class="hwLab"><div class="hwIntro"><b>${ui.hwIntro}</b><small>${ui.hwTopology}</small></div>
      <fieldset id="hwOptions" class="panel">
        <div class="hwPresets">${presets
          .map(([label], i) => `<button data-hwpreset="${i}">${label}</button>`)
          .join('')}</div>
        <div class="hwFields hwTraffic">
        ${field('keys', lab.choices.keys, initial.keys, ui.hwKeyCount)}
        ${field(
          'bytes',
          [
            [64, '64 B'],
            [1024, '1 KiB'],
            [8192, '8 KiB'],
          ],
          initial.bytes,
          ui.hwPayload
        )}
        ${field(
          'burst',
          [
            [0, ui.hwEven],
            [1, ui.hwBurst],
          ],
          0,
          ui.hwMix
        )}
        ${field('failed', lab.choices.failed, 0, ui.offlineMembers)}
        ${field(
          'fallback',
          [
            [0, ui.hwStrict],
            [1, ui.hwFallback],
          ],
          0,
          ui.hwPolicy
        )}
        </div>
        <details id="hwAdvanced"><summary>${ui.hwAssume} · Redis AOF / etcd</summary>
        ${resources(h)}<div class="hwFields hwPolicy">${policies(h)}</div>
        <small>${ui.hwAsync} ${ui.hwConsistency}</small></details>
      </fieldset>
      <div id="hwOutput"></div>
      <div class="studiofoot"><span id="hwStatus" role="status"></span>
      ${field(
        'live',
        [
          [1, 'Redis'],
          [2, 'etcd'],
        ],
        1,
        ui.hwEdit
      )}${action('hwFork', ui.hwFork)}
      ${action('hwRun', ui.trialRunAll, true)}</div></div>`
    );
    const form = $('hwOptions'),
      out = $('hwOutput'),
      submit = $('hwRun'),
      copy = $('hwFork'),
      status = $('hwStatus');
    const selected = { index: 3 };
    let scenario;
    function dirty() {
      out.replaceChildren();
      copy.disabled = true;
      status.textContent = ui.hwDirty;
    }
    async function run() {
      if (form.disabled) return;
      dirty();
      try {
        const invalid = form.querySelector(':invalid');
        if (invalid) {
          $('hwAdvanced').open = true;
          invalid.reportValidity();
          return;
        }
        const opts = {
          keys: +val('keys'),
          bytes: +val('bytes'),
          failed: +val('failed'),
          burst: !!+val('burst'),
          fallback: !!+val('fallback'),
          hardware: readSettings(h),
        };
        scenario = lab.build(opts);
        form.disabled = submit.disabled = true;
        const output = await lab.run(scenario, {
          servicesFor,
          estimate: window.economy.estimateFor,
          worker: runWorker,
          progress(i) {
            if (!out.isConnected || !$('modal').open) throw Error(ui.projectChanged);
            status.textContent =
              ui.trialRunning + ' ' + scenario.designs[i].name + ' · ' + (i + 1) + '/3';
          },
        });
        if (!out.isConnected || !$('modal').open) return;
        const failed = output.runs.find((r) => r.error);
        if (failed) throw Error(failed.name + ' · ' + failed.error);
        results(out, output, opts, selected);
        status.textContent = ui.hwModel;
        copy.disabled = false;
      } catch (error) {
        status.textContent = error.message;
      } finally {
        form.disabled = submit.disabled = false;
      }
    }
    form.oninput = dirty;
    submit.onclick = run;
    copy.onclick = () => fork(scenario, +val('live'));
    form.querySelectorAll('[data-hwpreset]').forEach((b, i) => {
      b.onclick = () => {
        const values = { ...initial, ...h, burst: 0, fallback: 0, ...presets[i][1] };
        for (const input of form.querySelectorAll('input,select'))
          input.value = values[input.id.slice(3)];
        $('hwAdvanced').open = i === 2;
        run();
      };
    });
    run();
  }
  $('cacheCompare').textContent = ui.hwCompare + ' ›';
  $('cacheCompare').onclick = open;
  return { configure, open, describe, pressure, spec };
})();
