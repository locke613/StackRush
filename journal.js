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
  rows.push({ id, time: storeState.time, op, level, detail: String(detail).slice(0, 1750), ...info });
  if (rows.length > 250) rows.splice(0, rows.length - 250);
}
const journalCursors = new WeakMap();
function recordRequests(batch, audit) {
  const journal = projectJournal();
  if (!journalCursors.has(journal)) journalCursors.set(journal, new Map());
  const cursors = journalCursors.get(journal);
  function assign(node, key) {
    const count = trafficModel.sizeOf(node);
    if (!['api', 'etcd'].includes(node.type)) return stableHash(key) % count;
    const next = cursors.get(node.id) || 0;
    cursors.set(node.id, next + 1);
    return next % Math.max(1, count - (node.failed || 0));
  }
  for (const [i, event] of batch.entries()) {
    const { out, api, path, traces, language } = event;
    const trace = 'R' + String(++traceNumber).padStart(4, '0');
    event.trace = trace;
    const machine = assign(findNode(api));
    event.machine = machine;
    const ctx = { trace, path, machine };
    appendRecord(api, 'REQUEST', langNames[language] + ' · ' + JSON.stringify(event.input), 'INFO', {
      ...ctx,
      time: out.time,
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
            ? '回源 · '
            : frame.negative
            ? '负缓存 · '
            : frame.fill
            ? '回填 · '
            : frame.loaderError
            ? '回源失败 · '
            : '') +
          frame.args +
          ' → ' +
          (frame.error || frame.loaderError || frame.value || '');
      const node = internal ? null : findNode(frame.id);
      const key = internal
        ? null
        : trafficModel.keyFor(adapters[node.type], frame, event.input, datasets[levelId].key);
      frame.machine = internal ? machine : assign(node, key);
      if (!internal && !frame.local)
        appendRecord(
          frame.from ?? api,
          '→ ' + op,
          frame.name + ' / M' + pad(frame.machine + 1) + ' · ' + msg,
          level,
          {
            ...ctx,
            machine: frame.origin ? assign(findNode(frame.from), frame.parentKey) : machine,
            time: frame.time,
            ms: frame.ms,
          }
        );
      appendRecord(frame.id ?? api, op, msg, level, {
        ...ctx,
        machine: frame.machine,
        key,
        write: trafficModel.isWrite(frame.op),
        time: frame.time,
        ms: internal ? null : frame.ms,
        hit: frame.hit,
      });
    }
    for (const e of audit.filter((e) => e.idx === i))
      appendRecord(e.id, e.op, e.detail, e.level, {
        trace,
        path,
        time: e.time,
        machine: traces.findLast((t) => t.id === e.id && t.time <= e.time)?.machine,
      });
    appendRecord(
      api,
      'HTTP ' + out.status,
      out.error || JSON.stringify(out.body),
      out.status >= 500 ? 'ERROR' : out.status >= 400 ? 'WARN' : 'INFO',
      { ...ctx, time: out.time + out.ms, ms: out.ms }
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
  container.innerHTML = `<div class="logToolbar"><select aria-label="日志级别" id="severity"><option value="">全部级别</option><option>ERROR</option><option>WARN</option><option>INFO</option></select><input type="search" aria-label="搜索日志" id="logSearch" placeholder="搜索操作、Key 或请求编号"><button id="logBack" hidden>返回实例</button><small id="logCount"></small></div><div id="logLines"></div><p class="logNote">${
    note ||
    (journal
      ? '每个实例保留本页最近 250 条。点击请求编号查看跨服务日志。时间为沙盘时钟，长内容会截断。'
      : '流量挑战按模拟秒记录已部署实例的汇总数据。逐次调用请在原型沙盘中查看。')
  }</p>`;
  const name = (id) => {
    const n = findNode(id);
    return n?.alias || 'API #' + id;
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
    $('logCount').textContent = (focus ? focus + ' · ' : '') + filtered.length + ' 条';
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
     ${r.machine != null ? '<span class="machineTag">M' + pad(r.machine + 1) + '</span>' : ''}<b>${esc(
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
          ? '没有符合条件的记录。'
          : note
          ? '这台机器暂无日志。'
          : journal
          ? '该实例尚无日志。发送调用它的请求后，再来查看。'
          : '开始流量挑战后，这里会按秒记录负载和运行情况。') +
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
    ' 后台日志 <span id="recordCount"></span></button></div><div id="logView" hidden></div>'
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
        ? '无多数派'
        : s.conflicts > 0
        ? '对象键冲突'
        : s.load > 1
        ? '超出容量'
        : s.load > 0.95
        ? '负载偏高'
        : '运行采样';
    rows.push({
      time: elapsed * 1000,
      op: fault,
      path: currentWave()[0],
      level: s.denied > 0 || s.load > 1 ? 'ERROR' : fault === '运行采样' ? 'INFO' : 'WARN',
      detail: [
        fmt(s.rps) + ' RPS',
        '负载 ' + metric(s.load * 100) + '%',
        ...[
          ['reads', '读'],
          ['writes', '写'],
          ['dropped', '丢弃'],
          ['conflicts', '冲突'],
          ['denied', '拒绝'],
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
          ' RPS · 负载 ' +
          pct(m.load) +
          ' · 读 ' +
          metric(m.reads) +
          '/s · 写 ' +
          metric(m.writes) +
          '/s · 失败 ' +
          metric(m.errors) +
          '/s' +
          (top ? ' · 热键 ' + top.key : ''),
      });
      if (history.length > 120) history.shift();
    });
  }
}
