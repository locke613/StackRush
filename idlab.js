'use strict';

$('idStudio').onclick = idLabEditor;

function idLabEditor() {
  const c = structuredClone(graph.idLab);
  const fields = ['time', 'region', 'machine', 'sequence'];
  const names = [ui.idTime, ui.idRegion, ui.idMachine, ui.idSeq];
  const strategies = [
    ['snow', 'Snowflake'],
    ['single', ui.idSingle],
    ['block', ui.idBlock],
  ];
  const presets = [
    [true, 41, 5, 5, 12],
    [true, 39, 0, 8, 16],
    [false, 42, 0, 10, 12],
  ];
  const incident = [
    ['normal', ui.idNormal],
    ['rollback', ui.idRollback],
    ['duplicate', ui.idDuplicate],
    ['restart', ui.idRestart],
    ['outage', ui.idDown],
  ];
  const control = (k) => $('uid-' + k);
  const number = (key, label, min, max) => numberField(label, 'uid-' + key, c[key], min, max);
  const select = (key, label, options) => selectField(label, 'uid-' + key, options, c[key]);
  const date = (k, label) =>
    `<label>${label}<input type="datetime-local" step="0.001" id="uid-${k}" value="${new Date(c[k])
      .toISOString()
      .slice(0, -1)}" required></label>`;
  let current = 0,
    report = null,
    revision = 0;
  const template =
    Object.keys(idDesign.templates).find((k) => idDesign.templates[k] === c.source) || 'custom';
  arenaPage(
    ui.idTitle,
    `<div id="idLab">
    <div class="tabs">${[ui.idLayout, ui.idMachines, ui.idVerify]
      .map((t, i) => `<button data-idtab="${i}">0${i + 1}　${t}</button>`)
      .join('')}</div>
    <section id="uid-0">
    <p>${ui.idGoal}</p>
    <div class="panel">
      <div class="row"><b id="uid-used"></b>${selectField(
        '',
        'uid-preset',
        [
          ['', ui.idPreset],
          ['0', 'Snowflake · 41 / 5 / 5 / 12'],
          ['1', ui.idFast + ' · 39 / 0 / 8 / 16'],
          ['2', 'uint64 · 42 / 0 / 10 / 12'],
        ],
        ''
      )}${action('uid-fit', ui.idFit)}</div>
      <div id="uid-strip" class="idBits"></div>
      <div class="formgrid idWidths">${selectField(
        ui.idType,
        'uid-signed',
        [
          ['1', ui.idSigned],
          ['0', ui.idUnsigned],
        ],
        c.signed ? '1' : '0'
      )}${fields.map((k, i) => number(k + 'Bits', names[i], i ? 0 : 1, i ? 63 : 64)).join('')}</div>
      <div class="formgrid idDates">${date('epoch', ui.idEpoch)}${date('start', ui.idStart)}${number(
      'tickMs',
      ui.idTick,
      1,
      60000
    )}</div>
    </div>
    <div class="labmetrics" id="uid-capacity"></div>
    <div class="panel">
      <div class="row"><b>${
        ui.idInspector
      }</b><input id="uid-id" aria-label="ID" maxlength="24" inputmode="numeric">${action(
      'uid-decode',
      ui.idDecode
    )}${action('uid-example', ui.idExample)}</div>
      <div class="formgrid idValues">${fields
        .map(
          (k, i) => `<label>${names[i]}<input id="uid-${k}" maxlength="24" inputmode="numeric"></label>`
        )
        .join('')}${action('uid-encode', ui.idEncode)}</div>
      <output id="uid-date"></output>
    </div></section>
    <section id="uid-1" hidden>
      <p>${ui.idLayoutOnly}</p>
      <div class="benchLayout">
        <div class="panel"><div class="row">${number(
          'workers',
          ui.idHosts,
          1,
          16
        )}<label><input id="uid-persist" type="checkbox" ${c.persist ? 'checked' : ''}> ${
      ui.idPersist
    }</label></div>
          <p>${ui.idWorkerNote}</p><div id="uid-fleet"></div>
        </div>
        <div class="panel">
          <div class="row"><b>nextId() · JS</b>${selectField(
            '',
            'uid-template',
            [
              ['custom', ui.idCustom],
              ['wait', ui.idWait],
              ['reject', ui.idReject],
              ['wrap', ui.idWrap],
            ],
            template
          )}</div>
          <textarea id="uid-source" aria-label="JavaScript" maxlength="5000" spellcheck="false"></textarea>
          <small>${ui.idLogicNote}</small>
          <pre>pack(tick, region, machine, sequence)
maxSequence · BigInt</pre>
        </div>
      </div></section>
    <section id="uid-2" hidden>
      <div class="formgrid idLoad">
        ${number('rps', 'RPS', 1, 10000000)}${number('durationMs', ui.idDuration, 1, 60000)}${number(
      'timeoutMs',
      ui.idDeadline,
      1,
      60000
    )}${number('toleranceMs', ui.idTolerance, 0, 60000)}${number('targetMs', ui.idTarget, 0.01, 60000)}
        ${number('serviceMs', ui.idService, 0.001, 1000)}${number(
      'networkMs',
      ui.idNetwork,
      0,
      10000
    )}${number('blockSize', ui.idSize, 2, 100000)}${select('fault', ui.idFault, incident)}${number(
      'rollbackMs',
      ui.idRollbackMs,
      1,
      60000
    )}
      </div>
      <div id="uid-results" aria-live="polite"></div>
      <p>${ui.idScope}</p>
    </section>
    <div class="studiofoot"><span id="uid-message" role="status"></span>
      ${select('mode', 'nextId() ', strategies)}
      ${action('uid-apply', ui.idApply)}${action('uid-next', ui.idNext + ' →', true)}${action(
      'uid-run',
      ui.idRun,
      true
    )}
    </div></div>`
  );
  const root = $('idLab');
  control('source').value = c.source;
  control('preset').setAttribute('aria-label', ui.idPreset);
  control('template').setAttribute('aria-label', ui.idMachines);
  for (const k of ['serviceMs', 'networkMs', 'targetMs']) control(k).step = 'any';
  const message = (text = '', bad = false) => {
    control('message').textContent = text;
    control('message').classList.toggle('red', bad);
  };
  function tab(i) {
    current = i;
    for (const btn of root.querySelectorAll('[data-idtab]')) {
      const active = +btn.dataset.idtab === i;
      control(btn.dataset.idtab).hidden = !active;
      btn.classList.toggle('on', active);
    }
    control('next').hidden = i === 2;
    control('run').hidden = i !== 2;
    if (i === 1) fleet();
    if (i === 0) layout();
    if (i === 2 && !report) empty();
    message();
    $('modal').scrollTop = 0;
  }
  for (const btn of root.querySelectorAll('[data-idtab]')) btn.onclick = () => tab(+btn.dataset.idtab);
  control('next').onclick = () => tab(current + 1);
  function read() {
    for (const k in c) {
      const e = control(k);
      if (!e) continue;
      if (k === 'signed') c[k] = e.value === '1';
      else if (e.type === 'checkbox') c[k] = e.checked;
      else if (e.type === 'datetime-local') c[k] = e.valueAsNumber;
      else if (e.type === 'number') c[k] = e.valueAsNumber;
      else c[k] = e.value;
    }
    control('rollbackMs').disabled = c.fault !== 'rollback';
  }
  function config() {
    read();
    const cfg = idDesign.validate(c);
    acorn.parse(
      'function generate(state,tick,region,machine,maxSequence,pack,waitUntil,index){\n"use strict";\n' +
        c.source +
        '\n}',
      { ecmaVersion: 'latest' }
    );
    return cfg;
  }
  function displayTime(ms) {
    if (BigInt(ms) > 8640000000000000n) return ms + ' ms';
    return new Date(Number(ms)).toISOString().replace('T', ' ').replace('.000Z', '').replace('Z', '');
  }
  function strip(id) {
    const colors = ['var(--dim)', 'var(--cyan)', 'var(--purple)', 'var(--mint)', 'var(--gold)'];
    const widths = [+c.signed, ...fields.map((k) => c[k + 'Bits'])];
    const bits = id ? BigInt(id).toString(2).padStart(64, '0') : '·'.repeat(64);
    let offset = 0;
    control('strip').innerHTML = widths
      .map((w, i) => {
        if (!w) return '';
        const text = bits.slice(offset, (offset += w));
        return `<span style="--tone:${colors[i]};grid-column:span ${w}" title="${
          [ui.idSign, ...names][i]
        } · ${w} bit">${[...text].map((ch) => '<i>' + ch + '</i>').join('')}</span>`;
      })
      .join('');
  }
  function inspect(mode) {
    const msg = control('date');
    try {
      const codec = idCodec.layout(c);
      if (mode === 'example') {
        const t = Math.floor((c.start - c.epoch + c.nodes[0].skew) / c.tickMs);
        if (!Number.isSafeInteger(t) || t < 0 || BigInt(t) > BigInt(codec.max.time))
          throw Error(ui.idDateWarn);
        control('id').value = codec.pack({ time: t, ...c.nodes[0], sequence: 0 });
      } else if (mode === 'encode') {
        control('id').value = codec.pack(Object.fromEntries(fields.map((k) => [k, control(k).value])));
      }
      const parts = codec.unpack(control('id').value);
      for (const k of fields) control(k).value = parts[k];
      msg.textContent = displayTime(BigInt(c.epoch) + BigInt(parts.time) * BigInt(c.tickMs)) + ' UTC';
      msg.classList.remove('red');
      strip(control('id').value);
    } catch (e) {
      strip(null);
      msg.textContent = e.message;
      msg.classList.add('red');
    }
  }
  function layout() {
    const used = fields.reduce((n, k) => n + c[k + 'Bits'], +c.signed);
    control('used').textContent = (Number.isFinite(used) ? used : '–') + ' / 64 bit';
    control('used').classList.toggle('red', used !== 64);
    control('strip').replaceChildren();
    control('date').textContent = '';
    for (const k of ['id', ...fields]) control(k).value = '';
    try {
      const { max, expiresAt } = idCodec.layout(c);
      const seq = BigInt(max.sequence) + 1n;
      control('capacity').innerHTML =
        tileStat(ui.idSpace, nfmt((BigInt(max.region) + 1n) * (BigInt(max.machine) + 1n))) +
        tileStat(ui.idPerTick, nfmt(seq)) +
        tileStat(ui.idCapacity, nfmt((seq * 1000n) / BigInt(c.tickMs))) +
        tileStat(ui.idExpires, displayTime(expiresAt));
      inspect('example');
    } catch (e) {
      control('capacity').innerHTML =
        '<span class="red">' + esc(used !== 64 ? ui.idRange : e.message) + '</span>';
    }
  }
  for (const k of ['example', 'encode', 'decode'])
    control(k).onclick = () => {
      try {
        idCodec.layout(c);
        inspect(k);
      } catch (e) {
        message(e.message, true);
      }
    };
  control('fit').onclick = () => {
    control('timeBits').value = 64 - Number(c.signed) - c.regionBits - c.machineBits - c.sequenceBits;
    changed();
  };
  control('preset').onchange = () => {
    const p = presets[control('preset').value];
    if (!p) return;
    control('signed').value = Number(p[0]);
    fields.forEach((k, i) => (control(k + 'Bits').value = p[i + 1]));
    control('preset').value = '';
    changed();
  };
  function fleet() {
    const rows = c.nodes
      .slice(0, Math.max(0, Math.min(16, c.workers)))
      .map((node, i) => [
        '#' + (i + 1),
        ...['region', 'machine', 'skew'].map(
          (k) =>
            `<input type="number" aria-label="#${i + 1} ${k}" data-host="${i}" data-key="${k}" value="${
              node[k]
            }">`
        ),
        `<span id="uid-health${i}"></span>`,
      ]);
    control('fleet').innerHTML = tableHTML(['API', ui.idRegion, ui.idMachine, ui.idSkew, ''], rows);
    health();
  }
  function health() {
    const active = c.nodes.slice(0, c.workers);
    let codec;
    try {
      codec = idCodec.layout(c);
    } catch {}
    active.forEach((node, i) => {
      const mark = control('health' + i);
      if (!mark) return;
      const conflict = active.some(
        (v, j) => j !== i && v.region === node.region && v.machine === node.machine
      );
      let label = conflict ? ui.idConflict : '';
      try {
        codec.pack({ ...node, time: 0, sequence: 0 });
      } catch {
        label = ui.idOutside;
      }
      mark.textContent = label ? '⚠' : '✓';
      mark.className = label ? 'red' : 'green';
      mark.title = label;
    });
  }
  function empty() {
    control(
      'results'
    ).innerHTML = `<div class="panel"><h3>${ui.idSingle} · ${ui.idBlock}</h3>${ui.idLock}</div><p>${ui.idTrial}</p>`;
  }
  function changed() {
    read();
    revision++;
    report = null;
    if (current === 0) layout();
    if (current === 1) health();
    if (current === 2) empty();
    message();
  }
  root.addEventListener('input', (e) => {
    const el = e.target;
    const key = el.id.slice(4);
    if (el.dataset.host != null) c.nodes[+el.dataset.host][el.dataset.key] = el.valueAsNumber;
    else if (key === 'mode') {
      c.mode = el.value;
      return;
    } else if (key === 'template') {
      if (idDesign.templates[el.value]) control('source').value = idDesign.templates[el.value];
    } else if (key === 'source') control('template').value = 'custom';
    else if (!Object.hasOwn(c, key)) return;
    changed();
    if (key === 'workers') fleet();
  });
  control('apply').onclick = () => {
    try {
      const cfg = config();
      const api = graph.nodes.find((n) => n.type === 'api');
      if (cfg.mode !== 'snow' && !servicesFor(api.id).some((n) => n.connected && n.alias === 'mysql'))
        throw Error(ui.idSqlLink);
      checkpoint();
      graph.idLab = cfg;
      latest = null;
      trafficModel.resize(api, cfg.workers);
      closeDialog();
      commit(ui.idApplied);
      updatePrototype();
    } catch (e) {
      message(e.message, true);
    }
  };
  control('run').onclick = async () => {
    const button = control('run'),
      rev = revision;
    try {
      const cfg = config();
      if (Math.ceil((c.rps * c.durationMs) / 1000) > 100000) throw Error(ui.idLimit);
      if (c.fault === 'duplicate' && c.workers < 2) throw Error(ui.idNeedTwo);
      const n = Math.ceil((c.rps * c.durationMs) / 1000);
      if (
        (c.fault === 'duplicate' && n < 2) ||
        (['restart', 'rollback'].includes(c.fault) &&
          Math.ceil((c.durationMs * c.rps) / (2000 * c.workers)) * c.workers >= n)
      )
        throw Error(ui.idMissedFault);
      button.disabled = true;
      message(ui.idRunning);
      const { rows } = await runWorker({ cmd: 'idSample', program: idDesign.program(cfg) });
      if (rev !== revision || !root.isConnected) return;
      report = idReport.compare(cfg, rows);
      showResults();
      message(nfmt(rows.length) + ' × 3');
    } catch (e) {
      if (rev === revision && root.isConnected) message(e.message, true);
    } finally {
      button.disabled = false;
    }
  };
  read();
  tab(0);
  function showResults() {
    const headers = [
      ui.idStrategy,
      ui.idSpeed,
      'P99 ms',
      ui.idUnique,
      ui.idErrors,
      ui.idInvalid,
      ui.idDup,
      ui.idBack,
      ui.idLate,
      ui.status,
    ];
    const flag = (n) => `<span class="${n ? 'red' : ''}">${nfmt(n)}</span>`;
    const p99 = (a) =>
      a.ok ? `<span class="${a.p99 > c.targetMs ? 'red' : ''}">${nfmt(a.p99)}</span>` : '—';
    const counts = (a) => [
      flag(a.errors),
      flag(a.invalid + (a.mismatches || 0)),
      flag(a.duplicates),
      flag(a.localBackwards),
      flag(a.outOfOrder),
    ];
    const { runs } = report;
    const rows = strategies.map(([mode, label]) => {
      const a = runs[mode];
      return [
        label,
        nfmt(a.throughput),
        p99(a),
        nfmt(a.unique),
        ...counts(a),
        a.pass ? `<b class="green">${ui.idPass}</b>` : `<b class="red">${ui.idFail}</b>`,
      ];
    });
    const sql = strategies.slice(1).map(([mode, label]) => {
      const s = runs[mode].sql;
      return [
        label,
        nfmt(s.capacity),
        nfmt(s.calls),
        nfmt(s.utilization * 100) + '%',
        nfmt(s.peakQueue),
        nfmt(s.maxQueueMs) + ' ms',
        nfmt(s.unused),
      ];
    });
    const first = strategies.find(([mode]) => !runs[mode].pass)?.[0] || c.mode;
    control('results').innerHTML =
      tableHTML(headers, rows) +
      `<div class="idSql">${tableHTML(
        [ui.idStrategy, ui.idCap, ui.idCalls, ui.idBusy, ui.idPeak, ui.idQueue, ui.idUnused],
        sql
      )}${idQueueGraph(runs, c.durationMs, c.blockSize)}</div>
      <p>${ui.idLock}</p>
      <details id="uid-scale"><summary>${ui.idScale}</summary><small>${
        ui.idScaleNote
      }</small><div id="uid-sweep"></div></details>
      <div class="row">${selectField(ui.idDetails + ' ', 'uid-detail', strategies, first)}${action(
        'uid-export',
        ui.idExport
      )}</div>
      <div id="uid-evidence"></div><p>${ui.idCriteria}</p>`;
    const loadSweep = () => (report.scaling ??= idReport.sweep(report.config));
    control('scale').ontoggle = () => {
      if (!report || !control('scale')?.open) return;
      control('sweep').innerHTML = tableHTML(
        ['RPS', ui.idPeak, '1 API · ID/s', '16 API · ID/s', '16 API × ' + c.blockSize + ' · ID/s'],
        loadSweep().map((r) => [r.rps, r.queue, r.one, r.many, r.blocks].map(nfmt))
      );
    };
    control('export').onclick = () => {
      loadSweep();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([json(report)], { type: 'application/json' }));
      a.download = 'StackRush-ids.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 3000);
    };
    const evidence = () => {
      const mode = control('detail').value;
      const a = runs[mode];
      const event = (e) => {
        let value = esc(e.error || e.id);
        if (mode === 'snow' && !e.error && e.id) {
          try {
            const p = idCodec.layout(c).unpack(e.id);
            value = `<button class="idJump" data-decode="${value}">${value}</button> <small>${p.time} / ${p.region} / ${p.machine} / ${p.sequence}</small>`;
          } catch {}
        }
        if (e.expected)
          value += `<br>${ui.idExpected}　${e.expected.min}…${e.expected.max} / ${e.expected.region} / ${e.expected.machine}`;
        return `<div>+${nfmt(e.at)} ms　#${e.worker + 1}　→　${value}　<small>Δ ${nfmt(
          e.finish - e.at
        )} ms</small></div>`;
      };
      const labels = {
        mismatches: ui.idMismatch,
        duplicates: ui.idDup,
        invalid: ui.idInvalid,
        errors: ui.idErrors,
        outOfOrder: ui.idLate,
        localBackwards: ui.idBack,
        latency: 'P99',
      };
      const failures = Object.entries(a.examples)
        .map(
          ([key, pair]) =>
            `<div class="idPair"><b>${labels[key]}</b><div>${[...pair]
              .reverse()
              .map(event)
              .join('')}</div></div>`
        )
        .join('');
      control('evidence').innerHTML =
        `<div class="panel"><h3>${failures ? ui.idProof : ui.idTrace}</h3>${
          failures || a.sample.map(event).join('')
        }${Object.entries(a.errorCodes)
          .map(([k, count]) => `<small>${esc(k)} × ${nfmt(count)}　</small>`)
          .join('')}</div>` +
        tableHTML(
          ['API', 'N', 'P99 ms', ...headers.slice(4, -1)],
          a.byWorker.map((w, i) => ['#' + (i + 1), nfmt(w.total), p99(w), ...counts(w)])
        ) +
        (mode === 'snow' ? '<p>' + ui.idLayoutCheck + '</p>' : '');
      for (const el of root.querySelectorAll('[data-decode]'))
        el.onclick = () => {
          tab(0);
          control('id').value = el.dataset.decode;
          inspect('decode');
        };
    };
    control('detail').onchange = evidence;
    evidence();
  }
}

function idQueueGraph({ single, block }, durationMs, blockSize) {
  const limit = Math.max(1, ...single.wait, ...block.wait);
  const line = (run, color) =>
    `<polyline points="${run.wait
      .map((ms, i) => i + ',' + (40 - (ms / limit) * 38))
      .join(' ')}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke"/>`;
  return `<div class="idPlot"><small>${ui.idPlot}</small>
    <svg viewBox="0 0 79 42" preserveAspectRatio="none" role="img" aria-label="${ui.idPlot}">
      ${line(single, 'var(--gold)')}${line(block, 'var(--mint)')}
    </svg>
    <small><b>1</b> / <b>×${blockSize}</b>　0 – ${nfmt(durationMs)} ms</small>
  </div>`;
}
