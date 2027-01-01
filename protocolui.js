'use strict';

function protocolEditor(node) {
  const numberFields = {
    nodes: [ui.netMachines, 1, 8],
    seed: [ui.netSeed, 0, 4294967295],
    latency: [ui.netLatency, 0, 86400000],
    jitter: [ui.netJitter, 0, 86400000],
    loss: [ui.netLoss, 0, 100],
    duplicate: [ui.netDup, 0, 100],
    timeout: [ui.timeout + ' · ms', 1, 86400000],
    horizon: [ui.netHorizon, 0, Number.MAX_SAFE_INTEGER],
    limit: [ui.netLimit, 1, 2000],
  };
  const field = (key) => {
    const [label, min, max] = numberFields[key];
    return numberField(label, 'net_' + key, node.custom[key], min, max);
  };
  const templates = [
    ['async', ui.netAsync],
    ['all', ui.netAll],
    ['counter', ui.netCounter],
    ['empty', ui.netEmpty],
  ];
  const tabs = {
    code: ui.netCode,
    scenario: ui.netScenario,
    replay: ui.netReplay,
    modules: ui.netLibrary,
  };
  const kinds = [
    ['request', ui.rpRequest],
    ['crash', ui.rpCrash],
    ['restart', ui.rpRestart],
    ['cut', ui.rpCut],
    ['heal', ui.rpHeal],
    ['skew', ui.rpSkew],
  ];
  const code = (key, label) =>
    `<label class="netBlock">${label}<textarea id="net_${key}" spellcheck="false" autocapitalize="off" autocomplete="off"></textarea></label>`;
  arenaPage(
    ui.netStudio + ' · ' + esc(node.alias),
    `<div id="protocolLab">
    <div class="netBar"><div class="tabs">${Object.entries(tabs)
      .map(([key, title]) => `<button data-net-tab="${key}">${title}</button>`)
      .join('')}</div>
    <div>${action('netMachines', ui.netRack)}${action('netData', ui.netData)}</div></div>
    <section id="net-code">
    <div class="formgrid netSetup"><label>${
      ui.netName
    }<input id="net_name" maxlength="32"></label>${field('nodes')}
      ${selectField(ui.netTemplate, 'netTemplate', templates, 'async')}${action('netLoad', ui.netLoad)}
      <button id="netRestore" hidden>${ui.netRestore}</button>
    </div>
    <div class="netColumns">
      <div>${code('source', 'handle(ctx) · JavaScript')}</div>
      <div>
        <div class="netTip" id="netTip">${ui.netDemo}</div>
        ${code('invariant', ui.netInv + ' · checkWorld(world)')}
        <small>${ui.netInvHelp}</small>
        <details><summary>${ui.netAPI}</summary>
          <small>${ui.netGuide}</small>
          <pre>id, peers, now, state, disk, event
send(to, data)  ·  timer(ms, data)
reply(requestId, value)  ·  log(text)  ·  random()
request / message / timer / restart</pre><small>${ui.netHandler}</small>
        </details>
        <details><summary>${esc(
          node.alias
        )}.request(node, data)</summary><pre id="netExample"></pre><small>${ui.netBind}</small></details>
      </div>
    </div>
    <small class="netWarning">${ui.netReset}</small>
    </section>
    <section id="net-scenario" hidden>
      <div class="formgrid netFields">${Object.keys(numberFields).slice(1).map(field).join('')}</div>
      <div class="netColumns">
        <div>${code('actions', ui.netEvents)}</div>
        <div><div class="panel">
          <h3>${ui.netInsert}</h3>
          <div class="formgrid">${selectField(ui.type, 'netKind', kinds, 'request')}${numberField(
      't · ms',
      'netAt',
      1,
      0,
      Number.MAX_SAFE_INTEGER
    )}
          <label>→ ${ui.rpNode}<select id="netTo"></select></label>
          <label id="netFromLabel">${ui.rpNode} →<select id="netFrom"></select></label>
          ${numberField('± ms', 'netShift', -5, -86400000, 86400000)}
          <label>ID<input id="netId" maxlength="128"></label></div>
          ${code('data', ui.rpPayload + ' · JSON')}
          ${action('netInsert', '＋ ' + ui.netInsert)}
        </div>
        ${code('links', ui.netLinks)}<small>${ui.netLinkHelp}</small>
        <pre>[{"from":"A","to":"B","latency":80,"loss":10}]</pre>
        </div>
      </div>
      <small>${ui.netSearchHelp}</small>
    </section>
    <section id="net-replay" hidden>
      <div id="netSummary"></div><div id="netVerdict"></div><details id="netSide"></details><div id="netReplay"></div>
    </section>
    <section id="net-modules" hidden>
      <p>${ui.netModuleHelp}</p>${action('netSave', '＋ ' + ui.netSave)}<div id="netLibrary"></div>
    </section>
    <div class="studiofoot"><span id="netNote" role="status"></span>
      ${action('netApply', ui.applyChanges)}${action('netBind', ui.netNewAPI)}${action(
      'netSearch',
      ui.netSearch
    )}${action('netRun', '▶ ' + ui.netRun, true)}</div>
  </div>`
  );
  const root = $('protocolLab'),
    control = (key) => $('net_' + key);
  const libraryKey = 'protocolLibrary',
    library = localProjectData(libraryKey, []);
  const fresh = () => root.isConnected && $('modal').open;
  let result = null,
    stop = null,
    index,
    summary = '',
    previous = '',
    search = '',
    edits = [],
    draft,
    revision = 0,
    dirty = false;
  const note = (value, err = false) => {
    $('netNote').textContent = value;
    $('netNote').className = err ? 'yellow' : '';
  };
  const guard = (fn) => async () => {
    try {
      await fn();
    } catch (e) {
      if (fresh()) note(e.message, true);
    }
  };
  const dispose = () => {
    stop?.();
    stop = null;
  };

  const machines = () => {
    const names = 'ABCDEFGH'.slice(0, control('nodes').valueAsNumber).split('');
    for (const id of ['netFrom', 'netTo'])
      $(id).innerHTML = selectOpts(names, $(id).value || (id === 'netTo' ? 'B' : 'A'));
  };
  function eventFields() {
    const type = $('netKind').value;
    $('netFromLabel').hidden = !['cut', 'heal'].includes(type);
    $('netShift').parentElement.hidden = type !== 'skew';
    $('netId').parentElement.hidden = control('data').parentElement.hidden = type !== 'request';
  }
  function sample(c) {
    const first = c.actions.filter((e) => e.type === 'request').sort((a, b) => a.at - b.at)[0];
    return { node: first?.to || 'A', data: first ? first.data ?? null : {} };
  }
  function fill(c) {
    for (const k of ['name', 'source', 'invariant', ...Object.keys(numberFields)])
      control(k).value = c[k];
    for (const k of ['links', 'actions']) control(k).value = json(c[k]);
    $('netTemplate').value =
      templates.find(([k]) => customModel.defaults(k).source === c.source)?.[0] || 'empty';
    const s = sample(c);
    control('data').value = JSON.stringify(s.data);
    $('netExample').textContent = `return ${node.alias}.request(${JSON.stringify(
      s.node
    )}, ${JSON.stringify(s.data)});`;
    $('netTip').hidden = !['async', 'all'].includes($('netTemplate').value);
    $('netId').value = 'r' + (c.actions.length + 1);
    machines();
    eventFields();
    edits = c.edits;
  }
  function readJSON(k) {
    try {
      return JSON.parse(control(k).value);
    } catch (e) {
      throw Error(k + ' · ' + e.message);
    }
  }
  function read() {
    const c = {
      name: control('name').value.trim(),
      source: control('source').value,
      invariant: control('invariant').value,
      actions: readJSON('actions'),
      links: readJSON('links'),
      edits,
    };
    for (const key in numberFields) c[key] = control(key).valueAsNumber;
    const checked = customModel.validate(c);
    acorn.parse('"use strict";\n' + customModel.functions(c), { ecmaVersion: 'latest' });
    return checked;
  }
  function tab(key) {
    dispose();

    for (const k in tabs) $('net-' + k).hidden = k !== key;
    for (const b of root.querySelectorAll('[data-net-tab]'))
      b.classList.toggle('on', b.dataset.netTab === key);
    if (key === 'replay') display();
    if (key === 'modules') list();
    $('body').scrollTop = 0;
  }
  function invalidate(clear = true) {
    revision++;
    if (result) note(ui.netDirty);
    result = null;
    if (clear) edits = [];
    dirty = true;
  }
  function saveDraft() {
    draft = Object.fromEntries(
      [...root.querySelectorAll('[id^="net_"]')].map((el) => [el.id, el.value])
    );
    draft.edits = edits;
    $('netRestore').hidden = false;
  }
  function load(c) {
    saveDraft();
    invalidate();
    fill(c);
    tab('code');
  }
  $('netLoad').onclick = () => load(customModel.defaults($('netTemplate').value));
  $('netRestore').onclick = () => {
    invalidate();
    for (const [id, v] of Object.entries(draft)) if (id !== 'edits') $(id).value = v;
    edits = draft.edits;
    machines();
    $('netRestore').hidden = true;
    try {
      fill(read());
    } catch (e) {
      note(e.message, true);
    }
  };
  for (const el of root.querySelectorAll('[id^="net_"]:not(#net_data)'))
    el.oninput = () => {
      invalidate(![control('name'), control('invariant')].includes(el));
      if (el === control('nodes')) machines();
      if (el === control('source')) $('netTip').hidden = true;
    };
  $('netKind').onchange = eventFields;
  $('netInsert').onclick = guard(() => {
    const actions = readJSON('actions'),
      type = $('netKind').value;
    const a = { type, at: $('netAt').valueAsNumber, to: $('netTo').value };
    if (type === 'request') Object.assign(a, { id: $('netId').value, data: readJSON('data') });
    if (['cut', 'heal'].includes(type)) a.from = $('netFrom').value;
    if (type === 'skew') a.ms = $('netShift').valueAsNumber;
    actions.push(a);
    protocolRun({ nodes: control('nodes').valueAsNumber, actions }, null, null);
    actions.sort((a, b) => a.at - b.at);
    control('actions').value = json(actions);
    $('netId').value = 'r' + (actions.length + 1);
    invalidate();
    note(type + ' → ' + a.to + ' · ' + a.at + ' ms');
  });
  for (const b of root.querySelectorAll('[data-net-tab]')) b.onclick = () => tab(b.dataset.netTab);
  function list() {
    $('netLibrary').innerHTML = library
      .map(
        ({ config, version }, i) => `
      <div class="netRow"><b>${esc(config.name)} · v${version}</b><small>${config.nodes} × ${
          ui.rpNode
        } · ${config.actions.length} ${ui.rpEvents}</small>
      <button data-use="${i}">${ui.netReuse}</button><button data-del="${i}">${ui.delete}</button></div>`
      )
      .join('');
    for (const b of root.querySelectorAll('[data-use]'))
      b.onclick = guard(() => load(customModel.validate(library[b.dataset.use].config)));
    for (const b of root.querySelectorAll('[data-del]'))
      b.onclick = () => {
        library.splice(+b.dataset.del, 1);
        writeLocal(libraryKey, library);
        list();
      };
  }
  $('netSave').onclick = guard(() => {
    const config = read();
    const version =
      1 + Math.max(0, ...library.filter((v) => v.config.name === config.name).map((v) => v.version));
    library.unshift({ config, version });
    writeLocal(libraryKey, library);
    list();
    note(ui.netSaved + ' · v' + version);
  });

  function describe(c, r) {
    const h = r.world.history,
      ok = h.filter((t) => t.status === 'ok'),
      timeout = h.filter((t) => t.status === 'timeout').length;
    const mean = ok.length ? nfmt(ok.reduce((v, t) => v + t.end - t.start, 0) / ok.length) + ' ms' : '—';
    const partial = r.limited || r.unchecked || r.world.queue.length || !r.processed;
    const status =
      r.failure !== null
        ? ui.netFailed
        : !r.processed
        ? ui.netNoEvents
        : partial
        ? ui.netPartial
        : ui.netTrialStatus;
    const max = ok.length ? nfmt(Math.max(...ok.map((t) => t.end - t.start))) + ' ms' : '—';
    return `<b class="${r.failure !== null ? 'rpBad' : partial || timeout ? 'yellow' : 'rpGood'}">${esc(
      c.name
    )} · ${status}</b>
      <span>${ui.netSeed} ${c.seed}</span><span>${ui.netMean} ${esc(mean)}</span><span>${
      ui.netSlow
    } ${esc(max)}</span>
      <span>${ui.rpOk} ${ok.length}/${h.length}</span><span class="${timeout ? 'yellow' : ''}">${
      ui.timeout
    } ${timeout}</span>
      ${partial && r.failure !== null ? ' · ' + ui.netPartial : ''}
      ${r.unchecked ? '<small>' + ui.netSkipped + '</small>' : ''}
      ${r.frames.filter((f) => f.event.type === 'request').length > h.length ? ui.netRetained : ''}`;
  }
  function comparison() {
    const c = read();
    const choices = [
      ...templates.map(([key, title]) => ({ ...customModel.defaults(key), title })),
      ...library.map(({ config, version }) => ({ ...config, title: config.name + ' · v' + version })),
    ].filter((choice) => choice.source !== c.source);
    const panel = $('netSide');
    panel.innerHTML = `<summary>${ui.netSide}</summary>
       <small>${ui.netSideHint}</small>
       <div class="netRow"><select id="netPick" aria-label="${ui.netSide}">${selectOpts(
      choices.map(({ title }, i) => [i, title]),
      0
    )}</select>
       ${action('netTry', ui.netRun)}</div><div id="netAlt"></div>`;
    $('netTry').disabled = !!c.edits.length;
    $('netTry').onclick = guard(async () => {
      const token = revision;
      const choice = choices[+$('netPick').value];
      const alt = customModel.validate({ ...c, source: choice.source, name: choice.name });
      $('netAlt').replaceChildren();
      note(ui.running);
      const { value: r } = await runWorker({
        cmd: 'experiment',
        count: 1,
        input: { config: alt },
        source: customModel.program(alt),
      });
      if (!fresh() || token !== revision) return;
      const keys = customModel.registers(r);
      $('netAlt').innerHTML = `<div class="netRow">${ui.netOther} · ${describe(alt, r)} ${action(
        'netUseAlt',
        ui.netSideOpen
      )}</div>
        ${keys
          .map(
            (v) =>
              `<div class="${v.unknown ? 'yellow' : v.ok ? 'rpGood' : 'rpBad'}">${esc(v.key)} · ${esc(
                v.message
              )}</div>`
          )
          .join('')}`;
      $('netUseAlt').onclick = guard(async () => {
        load(alt);
        await run();
      });
      note(r.limited ? ui.rpLimit : '', r.limited);
    });
    $('netPick').onchange = () => $('netAlt').replaceChildren();
  }
  function display() {
    $('netSummary').innerHTML = result
      ? `<div class="netRow">${summary}
        ${edits.length ? `<button id="netRevert">${ui.netRevert} · ${edits.length}</button>` : ''}</div>
        ${
          previous && previous !== summary
            ? `<div class="netRow netPrev">${ui.netCompare} · ${previous}</div>`
            : ''
        }
        ${search ? `<small>${search}</small>` : ''}`
      : `<p>${ui.netNoRun}</p>`;
    $('netReplay').replaceChildren();
    $('netVerdict').replaceChildren();
    $('netSide').hidden = !result;
    if (!result) return;
    $('netSide').open = false;
    comparison();
    const checks = customModel.registers(result);
    if (checks.length) {
      $('netVerdict').innerHTML = `<details ${checks.length === 1 ? 'open' : ''}><summary>${
        ui.netKV
      } · ${checks.length} <small>${ui.netKVBound}</small></summary>${checks
        .map(
          (v) =>
            `<div class="${v.unknown ? 'yellow' : v.ok ? 'rpGood' : 'rpBad'}">${esc(v.key)} · ${esc(
              v.message
            )}</div>`
        )
        .join('')}</details>`;
    }
    if ($('netRevert')) $('netRevert').onclick = guard(() => run(false, []));
    stop = drawReplay($('netReplay'), result, {
      index,
      onChange: (i) => {
        index = i;
      },
      edit: (serial, delay) =>
        guard(() => {
          const old = edits.find((e) => e.serial === serial);
          const edit =
            delay === null ? { serial, drop: true } : { serial, delay: (old?.delay || 0) + delay };
          // A new branch can create future packets in a different order.
          // Only retain edits to events that already exist at this checkpoint.
          const at = result.frames[index].world.serial;
          return run(
            false,
            [...edits.filter((e) => e.serial !== serial && e.serial <= at), edit],
            index
          );
        })(),
    });
  }
  async function run(scan = false, changes = edits, focus) {
    const c = read();
    const token = revision;
    c.edits = changes;
    note(ui.running);
    let report = '';
    if (scan) {
      // Use the unedited schedule so serial numbers from one seed cannot
      // accidentally target a different packet on the next seed.
      c.edits = [];
      const { value: v } = await runWorker({
        cmd: 'experiment',
        count: 16,
        input: { config: c },
        source: customModel.program(c, 'search'),
      });
      if (!fresh() || token !== revision) return;
      report = `16 × ${ui.netSeed} · ${ui.netFailed} ${esc(v.failed)} · ${ui.netPartial} ${esc(
        v.incomplete
      )} · ${ui.timeout} ${esc(v.timeouts)}`;
      if (Number.isInteger(v.first)) c.seed = v.first;
    }
    const { value: r } = await runWorker({
      cmd: 'experiment',
      count: 1,
      input: { config: c },
      source: customModel.program(c),
    });
    if (!fresh() || token !== revision) return;
    if (scan && edits.length) saveDraft();
    if (c.seed !== control('seed').valueAsNumber || edits !== c.edits) dirty = true;
    control('seed').value = c.seed;
    edits = c.edits;
    previous = summary;
    summary = describe(c, r);
    result = r;
    search = report;
    index = focus ?? r.failure ?? 0;
    note(r.limited ? ui.rpLimit : edits.length ? ui.netBranches + ' × ' + edits.length : '', r.limited);
    tab('replay');
  }
  function apply(bind) {
    const c = read();
    if (processing) throw Error(ui.pleaseWaitForTheCurrentRequest);
    checkpoint();
    node.custom = c;
    node.servers = c.nodes;
    if (bind) {
      const api = endpoint().api;
      if (!graph.edges.some(([a, b]) => a === api && b === node.id)) graph.edges.push([api, node.id]);
      const id = 1 + Math.max(...graph.routes.map((r) => r.id));
      let path = '/' + node.alias,
        i = 1;
      while (graph.routes.some((r) => r.method === 'POST' && r.path === path))
        path = '/' + node.alias + '-' + ++i;
      graph.routes.push({
        id,
        api,
        method: 'POST',
        path,
        language: 'js',
        input: json(sample(c)),
        ...machineHandlers.protocol(node.alias),
      });
      activeEndpoint = id;
    }
    dirty = false;
    protocolDrafts.delete(node);
    dispose();
    latest = null;
    closeDialog();
    commit(node.alias + ' · ' + (bind ? 'POST ' + endpoint().path : ui.applyChanges));
  }
  function preserve() {
    $('modal').removeEventListener('close', preserve);
    dispose();
    if (dirty)
      protocolDrafts.set(node, {
        values: Object.fromEntries(
          [...root.querySelectorAll('[id^="net_"]')].map((el) => [el.id, el.value])
        ),
        edits,
      });
  }
  $('modal').addEventListener('close', preserve, { once: true });
  $('netRun').onclick = guard(() => run());
  $('netSearch').title = ui.netScanNote;
  $('netSearch').onclick = guard(() => run(true));
  $('netApply').onclick = guard(() => apply(false));
  $('netBind').title = ui.netBind;
  $('netBind').onclick = guard(() => apply(true));
  $('netData').onclick = async () => {
    await inspectStore(node.id);
    if (!root.isConnected) preserve();
  };
  $('netMachines').onclick = () => {
    preserve();
    serverFleet(node, null, window.belts.showShard);
  };
  fill(node.custom);
  const saved = protocolDrafts.get(node);
  if (saved) {
    for (const [id, v] of Object.entries(saved.values)) $(id).value = v;
    edits = saved.edits;
    dirty = true;
    machines();
  }
  note(ui.netLiveHelp);
  tab('code');
}
const protocolDrafts = new WeakMap();
