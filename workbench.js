'use strict';
// Versioned experiments are saved separately from graph undo history and live data.
window.trialEditor = (() => {
  const key = () => 'trials-' + activeProject.id;
  const saved = () => localProjectData(key(), null);
  const lastResults = new Map();
  const badge = () => {
    const n = saved()?.versions.length || 0;
    $('experimentCount').textContent = n ? '× ' + (n + 1) + '  ›' : '›';
  };
  function read(raw) {
    if (raw == null) return null;
    if (!Array.isArray(raw.versions) || raw.versions.length > 3) throw Error(ui.trialInvalid);
    return {
      plan: trialModel.clean(raw.plan),
      versions: raw.versions.map((v) => {
        if (typeof v.name !== 'string' || !v.name.trim() || v.name.length > 42)
          throw Error(ui.trialInvalid);
        return { name: v.name, graph: readDesign({ format: 'stackrush-1', graph: v.graph }) };
      }),
    };
  }
  const path = (r) => r.method + ' ' + r.path;
  function samples(r) {
    const rows = reqList(r.input, 1);
    const ambiguous = graph.routes.filter((t) => path(t) === path(r)).length > 1;
    return rows.map((input) => ({ route: path(r), ...(ambiguous ? { api: r.api } : {}), input }));
  }
  function fresh() {
    let requests;
    try {
      requests = samples(endpoint());
    } catch {
      requests = [{ route: path(endpoint()), input: {} }];
    }
    const plan = trialModel.defaults(requests);
    if (requests.length > 36) plan.samples = 60;
    return { versions: [], plan };
  }
  function summary(g) {
    return g.nodes
      .filter((n) => n.type !== 'user')
      .map((n) => `<span>${esc(n.type === 'lb' ? 'LB #' + n.id + ' · ' + lbStrategyName(n.balancer.strategy) : n.alias || 'API #' + n.id)} <b>×${trafficModel.sizeOf(n)}</b>${n.hardware ? ' · ' + esc(window.hardwareLab.spec(n)) : ''}</span>`)
      .join('');
  }
  function viewGraph(g) {
    return (
      `<div class="trialNodes">${summary(g)}</div>` +
      g.nodes.filter(n => n.type === 'custom').map(n =>
        `<details><summary>${esc(n.alias)} · ${esc(n.custom.name)}</summary><pre>${esc(n.custom.source)}</pre></details>`
      ).join('') +
      g.routes
        .map(
          (r) =>
            `<details><summary>${esc(path(r))} · ${langNames[r.language || 'js']}</summary><pre>${esc(
              r.source
            )}</pre></details>`
        )
        .join('') +
      (g.setup ? `<details><summary>${ui.trialSetup}</summary><pre>${esc(g.setup)}</pre></details>` : '')
    );
  }
  function open() {
    if (!proto || examActive()) return;
    const owner = activeProject,
      live = graph;
    const trial = structuredClone(saved() || fresh());
    const { plan, versions } = trial;
    const routes = graph.routes.map((r) => [r.id, path(r) + ' · API #' + r.api]);
    const el = (k) => $('trial-' + k);
    const num = (k, title, min, max) => numberField(title, 'trial-' + k, plan[k], min, max);
    const select = (k, title, list) => selectField(title, 'trial-' + k, list, plan[k]);
    const text = (k, label, len) =>
      `<label>${label}<input id="trial-${k}" value="${esc(plan[k])}" maxlength="${len}"></label>`;
    const code = (k, label) =>
      `<textarea id="trial-${k}" aria-label="${label}" spellcheck="false" maxlength="${
        k === 'requests' ? 300000 : 20000
      }"></textarea>`;
    const currentAPI = graph.nodes.find((n) => n.id === endpoint().api);
    const other = projectRegistry.filter(
      (p) => p !== activeProject && p.exercise == null && localProjectData('project-' + p.id, null)
    );
    let current = 0,
      busy = false,
      output = null;
    const allDesigns = () => [...versions, { name: ui.trialLive, graph: structuredClone(graph) }];
    const signature = () => JSON.stringify([graph, trial]);
    const cached = lastResults.get(owner.id);
    if (cached?.key === signature()) output = cached.output;
    arenaPage(
      ui.trials,
      `<div id="trialLab">
      <div class="tabs">${[ui.trialDesigns, ui.trialPlan, ui.trialRates, ui.trialResults]
        .map((v, i) => `<button data-trialtab="${i}">0${i + 1}　${v}</button>`)
        .join('')}</div>
      <section id="trial-0">
        <label class="trialGoal">${ui.trialGoal}<input id="trial-goal" maxlength="250" placeholder="${
        ui.trialGoalExample
      }" value="${esc(plan.goal)}"></label>
        <div class="benchLayout">
          <section class="panel">
            <div class="row"><h3>${ui.trialLive}</h3>${action('trial-edit', ui.editLogic)}</div>
            <small>${esc(projectTitle(owner))} · ${esc(path(endpoint()))}</small>
            <div class="trialNodes" id="trial-nodes"></div>
            <div class="row">${numberField(
              'API #' + currentAPI.id + ' × ',
              'trial-count',
              trafficModel.sizeOf(currentAPI),
              1,
              16
            )}<small>${ui.trialEmpty}</small></div>
            <p>${ui.trialWorking}</p>
            <div class="trialActions"><input id="trial-name" aria-label="${
              ui.trialVersion
            }" placeholder="${ui.trialVersion}" maxlength="42">${action(
        'trial-save',
        ui.trialSave
      )}</div>
          </section>
          <section class="panel">
            <h3>${ui.trialSaved}</h3>
            <small>${ui.trialSavedNote}</small>
            <div id="trial-versions"></div>
            ${
              other.length
                ? `<details id="trial-others"><summary>${
                    ui.trialFromProject
                  }</summary><div class="trialActions"><select aria-label="${
                    ui.trialFromProject
                  }" id="trial-from">${selectOpts(
                    other.map((p) => [p.id, projectTitle(p)]),
                    other[0].id
                  )}</select>${action('trial-capture', ui.trialCapture)}</div></details>`
                : ''
            }
          </section>
        </div>
        <details class="panel" id="trial-startup"><summary>${ui.trialSetup}</summary>
          <p>${ui.trialSetupHint}</p><small>${ui.trialServices} · ${
        graph.nodes
          .filter((n) => n.alias)
          .map((n) => esc(n.alias))
          .join(', ') || ui.trialNoServices
      }</small>
          ${code('setup', ui.trialSetup)}<small>${storeState.setupDone ? ui.trialOldData : ''}</small>
        </details>
      </section>
      <section id="trial-1" hidden>
        <div class="benchLayout">
          <section class="panel">
            <div class="row"><h3>${ui.trialSequence}</h3>${select(
        'samples',
        ui.trialSamples + ' ',
        [6, 12, 24, 36, 60, 90, 120, 180]
      )}</div>
            <div class="trialActions"><select id="trial-route" aria-label="${
              ui.endpointLogic
            }">${selectOpts(routes, endpoint().id)}</select>${action(
        'trial-replace',
        ui.trialReplace
      )}${action('trial-add', ui.trialAppend)}</div>
            ${code('requests', ui.trialSequence)}
            <small>${ui.trialRequestHint}</small>
            <label class="trialSwitch"><input type="checkbox" id="trial-generate" ${
              plan.generate ? 'checked' : ''
            }> ${ui.trialGenerate}</label>
            <div id="trial-gen"><small>${ui.trialGenHint}</small>${code(
        'generator',
        ui.trialGenerate
      )}</div>
            ${action('trial-preview', ui.trialPreview)}
            <div id="trial-inputPreview"></div>
          </section>
          <section class="panel">
            <h3>${ui.trialCheck}</h3>
            ${select('rule', '', [
              ['http', ui.trialHttp],
              ['reference', ui.trialParity],
              ['expected', ui.trialExpected],
              ['unique', ui.trialUnique],
              ['custom', ui.trialCustom],
            ])}
            <div id="trial-http"><p>${ui.trialHttpHint}</p></div>
            <div id="trial-reference"><p>${ui.trialParityHelp}</p><b id="trial-ref"></b></div>
            <div id="trial-expected"><p>${ui.trialExpectedHint}</p><pre>${esc(
        json({ route: path(endpoint()), input: { key: 'a' }, status: 200, expected: { key: 'a' } })
      )}</pre></div>
            <div id="trial-unique"><p>${ui.trialUniqueHint}</p>${text('field', ui.trialField, 120)}</div>
            <div id="trial-custom"><p>${ui.trialCustomHint}</p>${code('oracle', ui.trialCheck)}
              <details><summary>${ui.trialFields}</summary><pre>input.history[i]
  .i, .phase, .worker, .route, .input
  .status, .body, .error, .ms, .cpuMs, .calls
  .request
input.reference?.[i]
input.stores[alias]
input.machines[api].slots[index]</pre></details>
            </div>
          </section>
        </div>
      </section>
      <section id="trial-2" hidden>
        <div class="benchLayout">
          <section class="panel">
            <h3>${ui.trialRates}</h3>
            <div class="formgrid">
              ${text('rates', ui.trialOffer, 110)}
              ${select('shape', ui.trafficDistribution, [
                ['steady', ui.trialSteady],
                ['burst', ui.trialBurst],
              ])}
              ${num('p95', ui.trialLatency, 0.01, 60000)}${num('success', ui.trialSlo, 0, 100)}
              ${num('timeout', ui.timeoutLimitMs, 1, 60000)}${text('key', ui.trialKey, 120)}
            </div>
            <small>${ui.trialRatesHelp} ${ui.trialCriteria}</small>
          </section>
          <section class="panel">
            <h3>${ui.faultTimeline}</h3>
            <div class="formgrid">
              ${select('fault', ui.event, Object.entries(faults))}<label>${
        ui.targetInstance
      }<select id="trial-target"></select></label>
              ${num('begin', ui.startSec, 0, 5)}${num('end', ui.recoverySec, 1, 6)}
            </div>
            <div id="trial-timeline"></div><small>${ui.trialFaultNote}</small>
          </section>
        </div>
        <details class="panel"><summary>${ui.resourceAssumptions}</summary><div class="formgrid">
          ${num('cpu', ui.apiSlots3Servers, 1, 512)}${num('pool', ui.sqlPool4Servers, 1, 2048)}${num(
        'cacheSlots',
        ui.redisSlots,
        1,
        1024
      )}${num('bandwidth', ui.bandwidthMbps, 1, 100000)}
        </div></details>
        <p>${ui.trialModel}</p>
      </section>
      <section id="trial-3" hidden>
        <p id="trial-context"></p><div id="trial-result"></div><p>${ui.trialCriteria} ${
        ui.trialModel
      }</p>
      </section>
      <div class="studiofoot"><span id="trial-note" role="status"></span>
        ${action('trial-export', ui.trialReport)}${action('trial-close', ui.trialPlanSave)}${action(
        'trial-next',
        ui.trialNext + ' →'
      )}${action('trial-run', ui.trialRun, true)}
      </div>
    </div>`
    );
    const root = $('trialLab');
    const visible = () =>
      root.isConnected && $('modal').open && owner === activeProject && live === graph;
    function note(text = '', failed = false) {
      el('note').textContent = text;
      el('note').classList.toggle('red', failed);
    }
    for (const k of ['requests', 'generator', 'oracle']) el(k).value = plan[k];
    for (const k of ['requests', 'generator', 'oracle', 'setup'])
      el(k).onkeydown = (e) => {
        if (e.key !== 'Tab' || e.shiftKey) return;
        e.preventDefault();
        const t = e.target;
        t.setRangeText('  ', t.selectionStart, t.selectionEnd, 'end');
        dirty();
      };
    el('setup').value = graph.setup || '';
    el('setup').placeholder =
      "mysql.run('CREATE TABLE items (key TEXT PRIMARY KEY, value INTEGER)');\nmysql.run('INSERT INTO items VALUES (?, ?)', ['a', 1]);";
    el('rule').setAttribute('aria-label', ui.trialCheck);
    for (const k of ['success', 'p95']) el(k).step = 'any';
    function sync() {
      for (const k in plan) {
        const e = el(k);
        plan[k] =
          k === 'samples'
            ? +e.value
            : e.type === 'checkbox'
            ? e.checked
            : e.type === 'number'
            ? e.valueAsNumber
            : e.value;
      }
    }
    function setupTargets() {
      const aliases = [
        ...new Set(
          [...graph.nodes, ...versions.flatMap((v) => v.graph.nodes)]
            .filter((n) => n.alias)
            .map((n) => n.alias)
        ),
      ];
      el('target').innerHTML = selectOpts(aliases, plan.target);
      plan.target = el('target').value;
    }
    function controls() {
      el('gen').hidden = !el('generate').checked;
      for (const mode of ['http', 'unique', 'expected', 'reference', 'custom'])
        el(mode).hidden = el('rule').value !== mode;
      const disabled = el('fault').value === 'none';
      el('target').disabled = disabled || el('fault').value === 'duplicate';
      el('begin').disabled = el('end').disabled = disabled;
      el('timeline').innerHTML =
        '<div class="phaseBar">' +
        Array.from(
          { length: 6 },
          (_, i) =>
            `<span class="${
              !disabled && i >= +el('begin').value && i < +el('end').value ? 'bad' : ''
            }">${i}s</span>`
        ).join('') +
        '</div>';
    }
    function navigation() {
      for (const btn of root.querySelectorAll('[data-trialtab]')) {
        const i = +btn.dataset.trialtab;
        el(i).hidden = i !== current;
        btn.classList.toggle('on', i === current);
        btn.disabled = i === 3 && !output;
      }
      el('next').hidden = current > 1;
      el('export').hidden = current !== 3 || !output;
      el('run').textContent = versions.length ? ui.trialRunAll : ui.trialRun;
    }
    function tab(i) {
      current = i;
      navigation();
      note(current === 0 ? ui.trialEditNote : '');
      $('modal').scrollTop = 0;
    }
    function dirty() {
      const stale = !!output;
      output = null;
      el('inputPreview').replaceChildren();
      navigation();
      if (stale) note(ui.trialChanged);
      else if (el('note').classList.contains('red')) note();
    }
    function save() {
      sync();
      const count = el('count').valueAsNumber;
      if (!Number.isInteger(count) || count < 1 || count > 16) throw Error(ui.enter116Servers);
      if (Object.values(plan).some((v) => typeof v === 'number' && !Number.isFinite(v)))
        throw Error(ui.trialInvalid);
      trialModel.clean(plan);
      if (count !== trafficModel.sizeOf(currentAPI) || (graph.setup || '') !== el('setup').value) {
        checkpoint();
        trafficModel.resize(currentAPI, count);
        if (el('setup').value) graph.setup = el('setup').value;
        else delete graph.setup;
        latest = null;
        commit(ui.trialUpdated);
        updatePrototype();
      }
      writeLocal(key(), trial);
      badge();
    }
    function add(name, design) {
      if (versions.length >= 3) throw Error(ui.trialLimit);
      if (!name || name === ui.trialLive || versions.some((v) => v.name === name))
        throw Error(ui.trialTaken);
      save();
      versions.push({ name, graph: structuredClone(design) });
      changedVersions();
    }
    function changedVersions() {
      setupTargets();
      writeLocal(key(), trial);
      badge();
      versionRows();
      dirty();
      note(ui.trialUpdated);
    }
    function versionRows() {
      el('ref').textContent = versions[0]?.name || ui.trialReference;
      el('nodes').innerHTML = summary(graph);
      let next = versions.length + 1;
      while (versions.some((v) => v.name === 'V' + next)) next++;
      el('name').value = versions.length ? 'V' + next : ui.trialBaseline;
      el('save').disabled = versions.length >= 3;
      if (el('capture')) el('capture').disabled = versions.length >= 3;
      el('versions').innerHTML =
        versions
          .map(
            ({ name, graph: g }, i) => `<div class="trialCard">
        <details><summary>${esc(name)}</summary>${viewGraph(g)}</details>
        <div class="trialActions"><button data-branch="${i}">${
              ui.trialBranch
            } ↗</button><button class="red" data-drop="${i}" aria-label="${ui.trialDelete}" title="${
              ui.trialDelete
            }">×</button></div>
      </div>`
          )
          .join('') ||
        `<div class="trialPlaceholder">${ui.trialSave} → ${ui.editLogic} → ${ui.trialRunAll}</div>`;
      for (const b of root.querySelectorAll('[data-drop]'))
        b.onclick = guard(() => {
          if (!confirm(ui.trialConfirm)) return;
          save();
          versions.splice(+b.dataset.drop, 1);
          changedVersions();
        });
      for (const b of root.querySelectorAll('[data-branch]'))
        b.onclick = guard(() => {
          save();
          const v = versions[+b.dataset.branch];
          const p = {
            id: String(Date.now()),
            title: v.name,
            domain: v.graph.domain,
            ids: !!v.graph.idLab,
            blank: !!v.graph.blank,
          };
          projectRegistry.push(p);
          writeLocal('projectsV1', projectRegistry);
          writeLocal('project-' + p.id, v.graph);
          writeLocal('trials-' + p.id, trial);
          closeDialog();
          useProject(p);
        });
    }
    function guard(fn) {
      return async () => {
        if (busy) return;
        try {
          await fn();
        } catch (e) {
          if (visible()) note(e.message, true);
        }
      };
    }
    function lock(value) {
      busy = value;
      for (let i = 0; i < 4; i++) el(i).inert = value;
      for (const b of root.querySelectorAll('.studiofoot button, [data-trialtab]')) b.disabled = value;
      if (!value) navigation();
    }
    for (const b of root.querySelectorAll('[data-trialtab]')) b.onclick = () => tab(+b.dataset.trialtab);
    el('next').onclick = () => tab(current + 1);
    el('edit').onclick = guard(() => {
      save();
      editRoute();
    });
    el('save').onclick = guard(() => add(el('name').value.trim(), graph));
    if (el('capture'))
      el('capture').onclick = guard(() => {
        const p = other.find((t) => t.id === el('from').value);
        add(projectTitle(p).slice(0, 42), localProjectData('project-' + p.id, null));
      });
    el('close').onclick = guard(() => {
      save();
      closeDialog();
      toast(ui.trialUpdated);
    });
    for (const k of ['replace', 'add'])
      el(k).onclick = guard(() => {
        const rows = samples(graph.routes.find((r) => r.id === +el('route').value));
        const next = k === 'add' ? [...JSON.parse(el('requests').value), ...rows] : rows;
        if (next.length > +el('samples').value)
          throw Error(ui.expRequests.replace('36', el('samples').value));
        el('requests').value = json(next);
        dirty();
      });
    el('preview').onclick = guard(async () => {
      sync();
      lock(true);
      try {
        const rows = await trialModel.generate(plan, runWorker);
        if (!visible()) return;
        experimentModel.steps(graph, rows, { samples: plan.samples });
        el('inputPreview').innerHTML = `<p>${ui.trialPreviewNote}</p><pre>${esc(json(rows))}</pre>`;
      } finally {
        if (visible()) lock(false);
      }
    });
    el('run').onclick = guard(async () => {
      save();
      const jobs = allDesigns();
      lock(true);
      note(ui.trialRunning + '…');
      try {
        const result = await trialModel.run(jobs, plan, {
          worker: (...args) => {
            if (!visible()) throw Error(ui.projectChanged);
            return runWorker(...args);
          },
          servicesFor,
          estimate: window.economy.estimateFor,
          progress: (i) => {
            if (visible())
              note(ui.trialRunning + ' ' + (i + 1) + ' / ' + jobs.length + ' · ' + jobs[i].name);
          },
        });
        if (!visible()) return;
        output = result;
        lastResults.clear();
        lastResults.set(owner.id, { key: signature(), output });
        renderResult();
        tab(3);
      } finally {
        if (visible()) lock(false);
      }
    });
    el('export').onclick = () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([json(output)], { type: 'application/json' }));
      a.download = 'StackRush-experiment.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 3000);
    };
    function renderResult() {
      const cfg = output.config;
      el('context').textContent = [
        cfg.goal,
        ui.trialSamples + ' × ' + cfg.samples,
        'P95 ≤ ' + cfg.p95 + ' ms',
        ui.cmpSuccess + ' ≥ ' + cfg.success + '%',
        faults[cfg.fault],
        cfg.target,
      ]
        .filter(Boolean)
        .join('　·　');
      drawComparison(el('result'), output);
    }
    root.addEventListener('input', (e) => {
      if (current === 3 || ['trial-name', 'trial-route', 'trial-from'].includes(e.target.id)) return;
      if (e.target === el('count')) {
        const preview = structuredClone(graph);
        preview.nodes.find((n) => n.id === currentAPI.id).servers = el('count').valueAsNumber;
        el('nodes').innerHTML = summary(preview);
      }
      controls();
      dirty();
    });
    setupTargets();
    versionRows();
    controls();
    if (output) renderResult();
    tab(0);
  }
  $('experiments').onclick = open;
  if (proto) badge();
  return { open, badge, saved, read };
})();
