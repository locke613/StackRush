'use strict';
// Logs live in memory. They are deliberately separate from exported designs.
const sessionLogs = new Map();
let traceNumber = 0;
function projectJournal() {
  if (!sessionLogs.has(activeProject.id)) sessionLogs.set(activeProject.id, new Map());
  return sessionLogs.get(activeProject.id);
}
function appendRecord(id, op, detail, level = 'INFO', info = {}) {
  const journal = projectJournal();
  if (!journal.has(id)) journal.set(id, []);
  const rows = journal.get(id);
  const row = { id, time: storeState.time, op, level, detail: String(detail).slice(0, 1750), ...info };
  // Array positions may change after a machine leaves the cluster. Keep the
  // original label on old requests, including audit rows from the same call.
  if (row.machine != null)
    row.machineId ??= findNode(id)?.cluster?.members[row.machine]?.id ?? row.machine + 1;
  rows.push(row);
  if (rows.length > 250) rows.splice(0, rows.length - 250);
}
const journalCursors = new WeakMap();
function recordRequests(batch, audit) {
  const journal = projectJournal();
  if (!journalCursors.has(journal)) journalCursors.set(journal, new Map());
  const cursors = journalCursors.get(journal);
  const routers = new Map();
  function assign(node, key, write = false) {
    const count = trafficModel.sizeOf(node);
    if (node.cluster) {
      if (!routers.has(node.id)) routers.set(node.id, clusterModel.router(node));
      return routers.get(node.id)(key, write).index;
    }
    if (node.type === 'redis') {
      if (!routers.has(node.id)) routers.set(node.id, redisRouting.create(count, node.routing));
      return routers
        .get(node.id)
        .owner(key, (e) =>
          appendRecord(node.id, 'ROUTING', e.message + ' · ' + ui.redisFallback, 'WARN')
        );
    }
    if (!['api', 'etcd'].includes(node.type)) return stableHash(key) % count;
    const next = cursors.get(node.id) || 0;
    cursors.set(node.id, next + 1);
    return next % Math.max(1, count - (node.failed || 0));
  }
  function recordAudit(e, ctx, traces) {
    const machine = e.customNode
      ? protocolMachine(e.customNode, trafficModel.sizeOf(findNode(e.id)))
      : traces.findLast((t) => t.id === e.id && t.time <= e.time)?.machine;
    appendRecord(e.id, e.op, e.customNode ? e.customNode + ' · ' + e.detail : e.detail, e.level, {
      ...ctx,
      time: e.time,
      machine,
    });
  }
  // Setup calls have no HTTP request or trace to attach to.
  for (const e of audit) if (e.idx === -1 && e.customNode) recordAudit(e);
  for (const [i, event] of batch.entries()) {
    const { out, api, path, traces, language } = event;
    const trace = 'R' + String(++traceNumber).padStart(4, '0');
    event.trace = trace;
    const lb = out.lb;
    if (lb) {
      const forwarded = out.workerIndex != null;
      const policy =
        lbStrategyName(lb.strategy) +
        (lb.key ? ' · ' + lb.key : '') +
        (lb.fallback ? ' → ' + lbStrategyName('roundRobin') : '');
      const destination = forwarded
        ? 'API #' + api + ' · M' + pad(out.workerIndex + 1)
        : lb.offline
        ? ui.lbOffline
        : ui.lbUnavailable;
      appendRecord(
        lb.id,
        forwarded ? 'ROUTE' : 'HTTP ' + out.status,
        policy + ' → ' + destination,
        forwarded ? 'INFO' : 'ERROR',
        { trace, path, time: out.time, ms: lb.ms, machine: 0, workerIndex: out.workerIndex }
      );
      // A response generated at the balancer never ran on an API machine.
      if (!forwarded) continue;
    }
    const machine = out.workerIndex ?? out.idWorker ?? assign(findNode(api));
    event.machine = machine;
    const ctx = { trace, path, machine };
    const ingressMs = lb?.ms ?? 0;
    appendRecord(api, 'REQUEST', langNames[language] + ' · ' + JSON.stringify(event.input), 'INFO', {
      ...ctx,
      time: out.time + ingressMs,
    });
    for (const frame of traces) {
      const internal = frame.id == null;
      const level =
        frame.error || frame.loaderError || frame.op === 'error'
          ? 'ERROR'
          : frame.op === 'warn' || (frame.op === 'compareAndSwap' && frame.value === 'false')
          ? 'WARN'
          : 'INFO';
      const op = internal ? 'STDOUT' : frame.name + '.' + frame.op;
      const msg = internal
        ? frame.args
        : (frame.origin
            ? `${ui.originFetch} `
            : frame.negative
            ? `${ui.negativeCache} `
            : frame.fill
            ? `${ui.cacheFill} `
            : frame.loaderError
            ? `${ui.originFetchFailed} `
            : '') +
          frame.args +
          ' → ' +
          (frame.error || frame.loaderError || frame.value || '');
      const node = internal ? null : findNode(frame.id);
      const key = internal
        ? null
        : frame.clusterKey ?? trafficModel.keyFor(adapters[node.type], frame, event.input, datasets[levelId].key);
      const write = frame.write ?? trafficModel.isWrite(frame.op);
      frame.machine = internal
        ? machine
        : node.type === 'spanner'
        ? (frame.split || 0) % trafficModel.sizeOf(node)
        : node.type === 'custom'
        ? protocolMachine(frame.customNode, trafficModel.sizeOf(node))
        : frame.machine ?? assign(node, key, write);
      if (node?.cluster) frame.machineId ??= node.cluster.members[frame.machine].id;
      if (node?.cluster && frame.fallback)
        appendRecord(frame.id, 'ROUTING', frame.fallback + ' · ' + ui.redisFallback, 'WARN', {
          ...ctx,
          machine: frame.machine,
          machineId: frame.machineId,
          time: frame.time,
        });
      if (!internal && !frame.local)
        appendRecord(
          frame.from ?? api,
          '→ ' + op,
          frame.name + ' / M' + pad(frame.machineId ?? frame.machine + 1) + ' · ' + msg,
          level,
          {
            ...ctx,
            machine: frame.origin
              ? frame.parentMachine ?? assign(findNode(frame.from), frame.parentKey)
              : machine,
            machineId: frame.parentMachineId,
            time: frame.time,
            ms: frame.ms,
          }
        );
      const detail = frame.hardware
        ? window.hardwareLab.describe(frame.hardware) + ' · ' + msg
        : frame.spanner
        ? msg +
          ' · ' +
          frame.spanner.stage +
          ' · ' +
          frame.spanner.votes +
          '/' +
          frame.spanner.majority +
          ' · ' +
          frame.ms +
          ' ms'
        : frame.customNode
        ? frame.customNode + ' · ' + msg
        : msg;
      appendRecord(frame.id ?? api, op, detail, level, {
        ...ctx,
        machine: frame.machine,
        machineId: frame.machineId,
        splits: frame.spanner?.splits,
        key,
        write,
        time: frame.time,
        ms: internal ? null : frame.ms,
        hit: frame.hit,
      });
      if (node?.cluster && frame.copies)
        for (const index of frame.copies)
          appendRecord(frame.id, 'REPLICA ← M' + pad(frame.machineId) + ' · ' + op, frame.args, 'INFO', {
            ...ctx,
            machine: index,
            key,
            write: true,
            time: frame.time + frame.ms,
            ms: adapters[node.type] === 'mysql' ? 8 : 1,
          });
    }
    for (const e of audit) if (e.idx === i) recordAudit(e, ctx, traces);
    appendRecord(
      api,
      'HTTP ' + out.status,
      out.error || JSON.stringify(out.body),
      out.status >= 500 ? 'ERROR' : out.status >= 400 ? 'WARN' : 'INFO',
      { ...ctx, time: out.time + out.ms, ms: out.ms - ingressMs }
    );
  }
}
function logClock(time) {
  const ms = Math.floor(time),
    s = Math.floor(time / 1000);
  return (
    [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map(pad).join(':') +
    '.' +
    String(ms % 1000).padStart(3, '0')
  );
}
function logPanel(container, rows, journal = null, note = '') {
  let focus = '';
  container.innerHTML = `<div class="logToolbar"><select aria-label="${
    ui.logLevel
  }" id="severity"><option value="">${
    ui.allLevels
  }</option><option>ERROR</option><option>WARN</option><option>INFO</option></select><input type="search" aria-label="${
    ui.searchLogs
  }" id="logSearch" placeholder="${ui.searchByOperationKeyOrRequest}"><button id="logBack" hidden>${
    ui.backToInstance
  }</button><small id="logCount"></small></div><div id="logLines"></div><p class="logNote">${
    note || (journal ? ui.eachInstanceRetainsTheLast250 : ui.trafficChallengesRecordAggregatedDataOf)
  }</p>`;
  const name = (id) => {
    const n = findNode(id);
    return n?.alias || (n?.type === 'lb' ? ui.loadBalancer : 'API') + ' #' + id;
  };
  function render() {
    const query = $('logSearch').value.toLowerCase(),
      level = $('severity').value;
    const selected = focus ? [...journal.values()].flat().filter((r) => r.trace === focus) : rows;
    const filtered = selected
      .filter(
        (r) =>
          (!level || level === r.level) && (!query || JSON.stringify(r).toLowerCase().includes(query))
      )
      .sort((a, b) => (focus ? a.time - b.time : b.time - a.time));
    $('logCount').textContent = (focus ? focus + ' · ' : '') + filtered.length + ` ${ui.items}`;
    $('logBack').hidden = !focus;
    $('logLines').innerHTML =
      filtered
        .map(
          (r) => `<div class="logLine">
    <div class="logMeta"><time>${logClock(r.time)}</time><strong class="lvl${r.level}">${
            r.level
          }</strong>
     ${r.trace ? '<button data-logtrace="' + r.trace + '">' + r.trace + '</button>' : ''}
     ${focus ? '<span>' + esc(name(r.id)) + '</span>' : ''}
     ${r.machine != null ? '<span class="machineTag">M' + pad(r.machineId ?? r.machine + 1) + '</span>' : ''}<b>${esc(
            r.op
          )}</b>${
            r.hit != null
              ? '<span class="' +
                (r.hit ? 'green' : 'yellow') +
                '">' +
                (r.hit ? 'HIT' : 'MISS') +
                '</span>'
              : ''
          }
     ${r.ms != null ? '<small>' + metric(r.ms) + ' ms</small>' : ''}
     <small>${esc(r.path || '')}</small></div>
    <div class="logDetail">${esc(r.detail)}</div></div>`
        )
        .join('') ||
      '<p class="logEmpty">' +
        (selected.length
          ? ui.noRecordsMatchTheCriteria
          : note
          ? ui.noLogsAvailableForThisServer
          : journal
          ? ui.noLogsAvailableForThisInstance
          : ui.afterStartingTheTrafficChallengeLoad) +
        '</p>';
    container.querySelectorAll('[data-logtrace]').forEach(
      (b) =>
        (b.onclick = () => {
          focus = b.dataset.logtrace;
          $('logSearch').value = '';
          $('severity').value = '';
          render();
        })
    );
    $('logLines').scrollTop = 0;
  }
  $('logBack').onclick = () => {
    focus = '';
    render();
  };
  $('logSearch').oninput = render;
  $('severity').onchange = render;
  render();
}
function logTabs(title) {
  return (
    '<div class="tabs inspectTabs"><button id="showDetails" class="on">' +
    title +
    '</button><button id="showLogs">' +
    icon('terminal', 15) +
    ` ${ui.serviceLogs} <span id="recordCount"></span></button></div><div id="logView" hidden></div>`
  );
}
function bindLogs(id, initial = false) {
  const journal = projectJournal();
  function toggle(show) {
    const rows = journal.get(id) || [];
    $('recordCount').textContent = rows.length;
    $('showDetails').classList.toggle('on', !show);
    $('showLogs').classList.toggle('on', show);
    $('detailView').hidden = show;
    $('logView').hidden = !show;
    if (show) logPanel($('logView'), rows, journal);
  }
  $('showLogs').onclick = () => toggle(true);
  $('showDetails').onclick = () => toggle(false);
  toggle(initial);
}
const waveRecords = new Map();
function sampleServiceLogs() {
  for (const node of graph.nodes) {
    const s = report.stats[node.id];
    if (!s || !node.id) continue;
    const key = node.type + '-' + node.id;
    if (!waveRecords.has(key)) waveRecords.set(key, []);
    const rows = waveRecords.get(key);
    const fault =
      s.denied > 0
        ? ui.noQuorum2
        : s.conflicts > 0
        ? ui.objectKeyConflict
        : s.load > 1
        ? ui.exceedsCapacity
        : s.load > 0.95
        ? ui.highLoad
        : ui.sample2;
    rows.push({
      time: elapsed * 1000,
      op: fault,
      path: currentWave()[0],
      level: s.denied > 0 || s.load > 1 ? 'ERROR' : fault === ui.sample2 ? 'INFO' : 'WARN',
      detail: [
        fmt(s.rps) + ' RPS',
        `${ui.load} ` + metric(s.load * 100) + '%',
        ...[
          ['reads', ui.read],
          ['writes', ui.write],
          ['dropped', ui.discard],
          ['conflicts', ui.conflict],
          ['denied', ui.reject],
        ]
          .filter(([k]) => s[k] > 0)
          .map(([k, label]) => label + ' ' + metric(s[k]) + '/s'),
      ].join(' · '),
    });
    if (rows.length > 120) rows.shift();
    s.machines.forEach((m, i) => {
      const id = key + '-' + i;
      if (!waveRecords.has(id)) waveRecords.set(id, []);
      const history = waveRecords.get(id);
      const [color, state] = trafficModel.health(m, s.avg);
      const top = [...m.keys.values()].sort((a, b) => b.work - a.work)[0];
      history.push({
        time: elapsed * 1000,
        op: state,
        machine: i,
        path: currentWave()[0],
        level: ['hot', 'offline'].includes(color) ? 'ERROR' : color === 'warm' ? 'WARN' : 'INFO',
        detail:
          fmt(m.reads + m.writes) +
          ` ${ui.rpsLoad} ` +
          pct(m.load) +
          ` ${ui.read2} ` +
          metric(m.reads) +
          `${ui.sWrite} ` +
          metric(m.writes) +
          `${ui.sFailed} ` +
          metric(m.errors) +
          '/s' +
          (top ? ` ${ui.hotKey} ` + top.key : ''),
      });
      if (history.length > 120) history.shift();
    });
  }
}
