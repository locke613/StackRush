'use strict';

// The workshop edits a draft. Test requests go through the normal worker with
// private data. Only an explicit deploy changes the current project.
window.machineWorkshop = (() => {
  const model = clusterModel;
  const iconFor = (t) => '<img draggable="false" alt="" src="' + sprite(t) + '">';
  const label = (m) => 'M' + pad(m.id);
  const serial = (shard) => 'S' + pad(shard + 1);
  const launch = $('openMachines');
  launch.innerHTML = iconFor('api') + ui.mcBuild;
  launch.title = ui.mcStart;
  launch.onclick = () => open();

  function open(node = null, loc = null, attach = false) {
    if (!proto || processing || examActive()) return;
    const project = graph;
    const types = ['redis', 'mysql', 'custom'];
    const names = ['Redis', 'MySQL', ui.mcCustom];
    const initial = node?.cluster || model.fresh(node ? trafficModel.sizeOf(node) : 1);
    const originalShards = model.shards({ cluster: initial });
    let kind = node ? adapters[node.type] : 'redis';
    let c = model.validate(initial);
    let selected = c.members[0].id;
    let strategy = node ? node.routing?.mode || 'mod' : 'slots';
    let scratch,
      trial,
      note = '',
      dragging;
    const attempts = [];
    const history = [];
    const id =
      node?.id ?? Math.max(graph.nextId, ...Object.keys(storeState.stores).map((k) => Number(k) + 1));
    const api = endpoint().api;
    const key = datasets[levelId].rows[0][datasets[levelId].key];
    const full = () => c.members.length >= (kind === 'custom' ? 8 : 16);
    const leaders = () => c.members.filter((m) => m.primary).sort((a, b) => a.shard - b.shard);
    const leader = (m) => leaders().find((p) => p.shard === m.shard);
    const current = () => c.members.find((m) => m.id === selected);
    const linked = (m) => m.primary && c.members.some((v) => !v.primary && v.shard === m.shard);
    const temp = () => {
      const n = node ? structuredClone(node) : makeNode(kind, id, 0, 0, datasets[levelId]);
      if (!node) n.alias = graph.nodes.some((s) => s.alias === kind) ? kind + '_' + id : kind;
      if (kind === 'custom') {
        n.custom = customModel.defaults(c.members.length === 1 ? 'empty' : 'async');
        n.servers = n.custom.nodes = c.members.length;
      } else {
        n.cluster = model.validate(c);
        if (kind === 'mysql') n.shards = leaders().length;
        else {
          n.servers = c.members.length;
          n.routing =
            node?.routing?.mode === strategy &&
            (!node.routing.cuts || leaders().length === originalShards)
              ? node.routing
              : redisRouting.defaults(strategy, leaders().length);
        }
      }
      return n;
    };
    studio(
      iconFor('api') + ' ' + ui.mcBuild + (node ? ' · ' + esc(node.alias) : ''),
      `
      <div id="mcLab">
        <div class="mcHead">
          <div id="mcSoftware" class="mcRow"></div>
          <div id="mcBudget"></div>
        </div>
        <div class="mcMain">
          <section class="mcBench">
            <div class="mcRow mcBar">
              <b id="mcCount"></b><span class="grow"></span>
              <button id="mcUndo" title="${ui.undo}" aria-label="${ui.undo}">${icon(
        'undo',
        16
      )}</button>
              <button id="mcAdd">＋ ${ui.mcAdd}</button>
            </div>
            <div id="mcMap"></div>
            <div id="mcInspector"></div>
          </section>
          <section class="mcSide">
            <div id="mcPolicy"></div>
            <div id="mcTry">
              <h3>${ui.mcProbe}</h3>
              <div class="mcInputs">
                <label>Key<input id="mcKey" maxlength="96" spellcheck="false"></label>
                <label>Value<input id="mcValue" maxlength="128" value="v1"></label>
              </div>
              <div class="mcRow mcButtons">
                <button id="mcWrite">${ui.write} ↗</button><button id="mcRead">${ui.read} ↙</button>
              </div>
              <div id="mcTrace" role="status"></div>
              <small>${ui.mcIsolated}</small>
            </div>
            <div id="mcNote" role="status"></div>
          </section>
        </div>
        <div class="studiofoot">
          <span id="mcSummary"></span>
          <button id="mcCancel">${ui.cancel}</button>
          ${action('mcApply', node ? ui.applyChanges : ui.mcDeploy, true)}
        </div>
      </div>`
    );
    const root = $('mcLab');
    $('mcKey').value = 'order:' + key;
    function snapshot() {
      history.push(structuredClone({ c, selected, strategy, kind }));
      if (history.length > 50) history.shift();
    }
    function edit(action, target, who = selected) {
      if (processing) return;
      try {
        const next = model.edit(c, action, who, target);
        snapshot();
        c = next;
        selected =
          action === 'add'
            ? c.members.at(-1).id
            : c.members.some((m) => m.id === who)
            ? who
            : c.members[0].id;
        refresh();
      } catch (e) {
        $('mcNote').textContent = e.message === 'PROMOTE_FIRST' ? ui.mcPromoteFirst : ui.mcInvalid;
      }
    }
    function refresh() {
      note = '';
      trial = null;
      draw();
    }
    function readings() {
      const custom = kind === 'custom';
      const p = leaders();
      const live = p.filter((m) => !m.down && !node?.offline).length;
      $('mcCount').innerHTML =
        c.members.length +
        ' ' +
        ui.mcMachines +
        (custom
          ? ''
          : ' <small class="' +
            (live === p.length ? 'green' : 'red') +
            '">' +
            live +
            '/' +
            p.length +
            ' ' +
            ui.mcWritable +
            '</small>');
      const n = temp();
      $('mcBudget').innerHTML =
        '<small>' +
        ui.clusterFixedCost +
        '</small> <b>' +
        window.economy.machineCost(n) +
        '</b>';
      $('mcSoftware').innerHTML = types
        .map((t, i) =>
          node && t !== kind
            ? ''
            : '<button data-soft="' +
              t +
              '" aria-pressed="' +
              (t === kind) +
              '" ' +
              (node || (t === 'custom' && c.members.length > 8) ? 'disabled' : '') +
              '>' +
              iconFor(t) +
              names[i] +
              '</button>'
        )
        .join('');
      $('mcSummary').textContent = node
        ? ui.mcPreserve
        : custom
        ? ui.mcProgram
        : 'API #' + api + ' → ' + n.alias + ' · ' + ui.mcSample;
      $('mcUndo').disabled = !history.length;
      $('mcAdd').disabled = full();
      $('mcTry').hidden = custom;
      $('mcApply').textContent = node ? ui.applyChanges : custom ? ui.mcEditCode : ui.mcDeploy;
    }
    function card(m) {
      const custom = kind === 'custom';
      const index = c.members.indexOf(m);
      const role = custom ? ui.mcMachine : m.primary ? ui.mcPrimary : ui.mcReplica;
      const offline = !custom && (m.down || node?.offline);
      const route = trial?.machine === index;
      const copy = trial?.copies?.includes(index);
      return `<button class="mcHost ${offline ? 'mcDown' : ''} ${
        route ? 'mcHit' : copy ? 'mcCopy' : ''
      }"
        data-host="${m.id}" draggable="${!custom}" aria-pressed="${m.id === selected}">
        <span class="mcLight"></span>${iconFor('api')}
        <span><b>${custom ? 'ABCDEFGH'[index] : label(m)}</b><small>${
        offline ? ui.mcOffline : role
      }</small></span>
        ${
          route || copy
            ? '<em>' +
              (copy ? ui.mcSynced : trial.error ? ui.error : trial.write ? ui.write : ui.read) +
              '</em>'
            : ''
        }
      </button>`;
    }
    function layout() {
      const members = c.members;
      if (kind === 'custom') {
        $('mcMap').innerHTML = '<div class="mcPeers">' + members.map(card).join('') + '</div>';
        return;
      }
      const shards = leaders();
      const slots = kind === 'redis' && strategy === 'slots';
      const limits = slots ? [0, ...temp().routing.cuts, 16384] : [];
      $('mcMap').innerHTML = shards
        .map((p) => {
          const replicas = members.filter((m) => !m.primary && m.shard === p.shard);
          const range = slots ? limits[p.shard] + '–' + (limits[p.shard + 1] - 1) : '';
          return `<div class="mcLane ${trial?.shard === p.shard ? 'mcRouted' : ''}">
          <div class="mcShard"><b>${serial(p.shard)}</b><small>${range}</small></div>
          ${card(p)}
          <span class="mcBus ${p.down || node?.offline ? 'mcBroken' : ''}">${
            replicas.length ? '→' : '┄'
          }</span>
          <div class="mcCopies">${replicas.map(card).join('')}
            ${full() ? '' : '<button data-copy="' + p.id + '">＋ ' + ui.mcReplica + '</button>'}
          </div>
        </div>`;
        })
        .join('');
    }
    function inspect() {
      const m = current();
      const custom = kind === 'custom';
      const choices = leaders()
        .filter((p) => p !== m)
        .map((p) => [p.id, ui.mcFollow + ' ' + label(p)]);
      const selector =
        !custom && choices.length && !linked(m)
          ? '<select id="mcRole" aria-label="' +
            ui.mcRole +
            '">' +
            selectOpts(
              [['new', m.primary ? ui.mcPrimary : ui.mcSplit], ...choices],
              m.primary ? 'new' : leader(m).id
            ) +
            '</select>'
          : '';
      const actions = custom
        ? ''
        : selector +
          '<button id="mcPower" class="' +
          (m.down ? 'green' : 'yellow') +
          '">' +
          (m.down ? ui.mcRestart : ui.mcStop) +
          '</button>' +
          (!m.primary
            ? '<button id="mcPromote" ' + (m.down ? 'disabled' : '') + '>' + ui.mcPromote + '</button>'
            : '');
      $('mcInspector').innerHTML = `<div class="mcRow">
        <b>${custom ? 'ABCDEFGH'[c.members.indexOf(m)] : label(m)}</b>
        ${actions}
        <span class="grow"></span>
        <button id="mcRemove" ${c.members.length === 1 || (!custom && linked(m)) ? 'disabled' : ''}>${
        ui.delete
      }</button>
      </div><small>${custom ? ui.mcProgram : linked(m) ? ui.mcPromoteFirst : ui.mcDrag}</small>`;
      if ($('mcRole'))
        $('mcRole').onchange = (e) => {
          if (e.target.value === 'new') edit('split');
          else edit('follow', +e.target.value);
        };
    }
    function policy() {
      if (kind === 'custom') {
        $('mcPolicy').innerHTML = '<h3>' + ui.mcCustom + '</h3><p>' + ui.mcCustomHint + '</p>';
        return;
      }
      const available = [...new Set(['slots', 'mod', 'ring', node?.routing?.mode].filter(Boolean))];
      $('mcPolicy').innerHTML =
        (kind === 'redis'
          ? '<label>' +
            ui.redisStrategy +
            '<select id="mcRouting">' +
            selectOpts(
              available.map((v) => [v, redisPlanName(v)]),
              strategy
            ) +
            '</select></label>'
          : '<b>MySQL · ' + ui.mcShard + '</b><small>' + ui.mcSQL + '</small>') +
        '<label>' +
        ui.mcReads +
        '<select id="mcReads">' +
        selectOpts(
          [
            ['primary', ui.mcPrimary],
            ['replica', ui.mcPrefer],
          ],
          c.reads
        ) +
        '</select></label><small>' +
        ui.mcFleet +
        '</small>';
      $('mcReads').onchange = (e) => {
        snapshot();
        c.reads = e.target.value;
        refresh();
      };
      if ($('mcRouting'))
        $('mcRouting').onchange = (e) => {
          snapshot();
          strategy = e.target.value;
          refresh();
        };
    }
    function trace() {
      $('mcTrace').innerHTML = attempts.length
        ? attempts.join('')
        : '<small>' + ui.mcChallenge + '</small>';
      const newCuts =
        kind === 'redis' &&
        node?.routing?.cuts &&
        strategy === node.routing.mode &&
        originalShards !== leaders().length;
      $('mcNote').textContent =
        note ||
        (node?.offline
          ? ui.mcAllDown
          : newCuts
          ? ui.mcNewCuts
          : kind !== 'custom' && leaders().some((p) => p.down)
          ? ui.mcRecover
          : '');
    }
    function rememberProbe(t, lastKey, elapsed) {
      const line =
        '<div class="mcAttempt">' +
        '<b class="' +
        (t.error ? 'red' : 'green') +
        '">' +
        esc(lastKey) +
        ' → ' +
        serial(t.shard) +
        ' → M' +
        pad(t.machineId) +
        (t.copies?.length ? ' → ' + t.copies.map((i) => label(c.members[i])).join(', ') : '') +
        '</b><div>' +
        (t.write ? ui.write : ui.read) +
        ' · ' +
        elapsed +
        ' ms · ' +
        esc(t.error || t.value || 'null') +
        '</div>' +
        (t.fallback ? '<small>' + ui.redisFallback + '</small>' : '') +
        '</div>';
      attempts.unshift(line);
      if (attempts.length > 5) attempts.pop();
    }
    function draw() {
      readings();
      layout();
      inspect();
      policy();
      trace();
    }
    async function probe(write) {
      if (processing) return;
      const n = temp(),
        input = { key: $('mcKey').value, value: $('mcValue').value, op: write ? 'write' : 'read' };
      if (!input.key) {
        $('mcKey').focus();
        return;
      }
      root.inert = true;
      $('mcTrace').textContent = '…';
      try {
        const out = await runWorker({
          cmd: 'test',
          state: scratch || { time: 0, stores: {} },
          setup: '',
          blank: true,
          idSource: undefined,
          library: '',
          services: [{ ...n, kind, connected: true }],
          steps: [
            {
              handler: machineHandlers.kv(kind, n.alias).source,
              input,
              api,
              connected: [id],
              library: '',
              language: 'js',
            },
          ],
        });
        if (!root.isConnected || !$('modal').open) return;
        scratch = out.state;
        trial = out.traces.filter((t) => t.id === id).at(-1);
        if (trial) rememberProbe(trial, input.key, out.responses[0].ms);
        note = trial ? '' : out.responses[0]?.error;
        if (!write && kind === 'mysql' && trial?.error?.includes('no such table'))
          note = ui.mcFirstWrite;
        draw();
        root.querySelector('.mcHit')?.scrollIntoView({ block: 'nearest' });
      } catch (e) {
        $('mcTrace').textContent = e.message;
      } finally {
        root.inert = false;
      }
    }
    function deploy() {
      if (processing || graph !== project) return;
      const n = temp();
      const pos = node || position(loc?.x ?? 82, loc?.y ?? 50);
      if (!pos) {
        $('mcNote').textContent = ui.removeAnotherComponentToMakeRoom;
        return;
      }
      if (n.custom) n.custom = customModel.validate(n.custom);
      checkpoint();
      if (node) {
        const converting = !node.cluster;
        Object.assign(node, n);
        for (const m of c.members) {
          const old = initial.members.find((x) => x.id === m.id);
          if (
            converting ||
            !old ||
            old.primary !== m.primary ||
            old.shard !== m.shard ||
            old.down !== m.down
          ) {
            appendRecord(
              id,
              'CLUSTER',
              serial(m.shard) +
                ' · ' +
                (m.primary ? ui.mcPrimary : ui.mcReplica) +
                ' · ' +
                (m.down ? ui.mcOffline : ui.online),
              m.down ? 'WARN' : 'INFO',
              { machine: c.members.indexOf(m), machineId: m.id }
            );
          }
        }
      } else {
        Object.assign(n, pos);
        graph.nodes.push(n);
        graph.edges.push([api, id]);
        graph.nextId = id + 1;
        if (kind !== 'custom') {
          const rid = Math.max(...graph.routes.map((r) => r.id)) + 1;
          let path = '/' + n.alias + '/kv',
            suffix = 1;
          while (graph.routes.some((r) => r.method === 'POST' && r.path === path))
            path = '/' + n.alias + '/kv-' + ++suffix;
          const sample = json({ op: 'write', key: $('mcKey').value, value: $('mcValue').value });
          graph.routes.push({
            id: rid,
            api,
            path,
            method: 'POST',
            language: 'js',
            ...machineHandlers.kv(kind, n.alias),
            sample,
            input: sample,
          });
          activeEndpoint = rid;
        }
      }
      latest = null;
      closeDialog();
      commit(n.alias + ' · ' + c.members.length + ' ' + ui.mcMachines);
      if (kind === 'custom') protocolEditor(n);
    }
    root.onclick = (e) => {
      const b = e.target.closest('button');
      if (!b || processing) return;
      const data = b.dataset;
      if (data.host) {
        selected = +data.host;
        layout();
        inspect();
      } else if (data.copy) edit('add', +data.copy);
      else if (data.soft && kind !== data.soft) {
        snapshot();
        kind = data.soft;
        scratch = null;
        attempts.length = 0;
        if (kind === 'custom') {
          c = model.fresh(c.members.length);
          selected = 1;
        }
        refresh();
      } else if (b.id === 'mcAdd') edit('add');
      else if (b.id === 'mcRemove') edit('remove');
      else if (b.id === 'mcPower') edit('power');
      else if (b.id === 'mcPromote') edit('promote');
      else if (b.id === 'mcUndo' && history.length) {
        const last = history.pop();
        if (last.kind !== kind) {
          scratch = null;
          attempts.length = 0;
        }
        ({ c, selected, kind, strategy } = last);
        refresh();
      } else if (b.id === 'mcWrite' || b.id === 'mcRead') probe(b.id === 'mcWrite');
      else if (b.id === 'mcApply') deploy();
      else if (b.id === 'mcCancel') closeDialog();
    };
    root.ondragstart = (e) => {
      const host = e.target.closest('[data-host]');
      if (!host || kind === 'custom') return;
      dragging = +host.dataset.host;
      e.dataTransfer.setData('text/plain', String(dragging));
      e.dataTransfer.effectAllowed = 'move';
    };
    root.ondragover = (e) => {
      const host = e.target.closest('[data-host]');
      if (!dragging || !host || +host.dataset.host === dragging) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      host.classList.add('mcTarget');
    };
    root.ondragleave = (e) => e.target.closest('[data-host]')?.classList.remove('mcTarget');
    root.ondragend = () => {
      dragging = null;
      root.querySelectorAll('.mcTarget').forEach((h) => h.classList.remove('mcTarget'));
    };
    root.ondrop = (e) => {
      e.preventDefault();
      const m = c.members.find((m) => m.id === +e.target.closest('[data-host]')?.dataset.host);
      if (dragging && m && m.id !== dragging) edit('follow', leader(m).id, dragging);
      dragging = null;
    };
    if (attach && !full()) edit('add', leaders()[0].id);
    else draw();
  }
  return { open };
})();
