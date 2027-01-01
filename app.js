'use strict';
const $ = (id) => document.getElementById(id);
const icons = {
  flag: 'M5 21V4m0 1c5-5 9 4 16-1v11c-7 5-11-4-16 1',
  down: 'm6 9 6 6 6-6',
  right: 'm9 6 6 6-6 6',
  book: 'M12 6Q6 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
  volume: 'M3 9h4l5-5v16l-5-5H3z M16 8q4 4 0 8 M19 5q7 7 0 14',
  mute: 'M3 9h4l5-5v16l-5-5H3z M16 9l6 6m0-6-6 6',
  settings:
    'M10 2h4l1 3 2 1 3-.3 2 3.6-2 2v2l2 2-2 3.5-3-.5-2 1L14 22h-4l-1-3-2-1-3 .5L2 15l2-2v-2L2 9l2-3.5L7 6l2-1z M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
  waves: 'M2 6q3-3 7 0t7 0t6 0M2 12q3-3 7 0t7 0t6 0M2 18q3-3 7 0t7 0t6 0',
  minus: 'M5 12h14',
  plus: 'M5 12h14m-7-7v14',
  fit: 'M3 9V4h5m8 0h5v5m0 6v5h-5M8 20H3v-5',
  link: 'M9 15l6-6m-5-2 2-2a5 5 0 0 1 7 7l-2 2m-3 3-2 2a5 5 0 0 1-7-7l2-2',
  undo: 'M4 10h10a6 6 0 0 1 0 12h-4M9 5l-5 5 5 5',
  reset: 'M3 4v6h6M3 10a9 9 0 1 1 2 8',
  box: 'm12 2 10 5v10l-10 5-10-5V7zm0 20V12L2 7m10 5 10-5M7 4.5l10 5',
  code: 'm7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  target: 'M21 12a9 9 0 1 1-9-9m5 9a5 5 0 1 1-5-5m0 5 6-6m-1 1V4l4-3v3h3l-4 3z',
  pulse: 'M2 12h5l3-9 4 18 3-9h5',
  sliders: 'M3 6h5m4 0h9M3 17h10m4 0h4M8 4v4h4V4zm5 11v4h4v-4z',
  terminal: 'm4 5 7 7-7 7m9-1h8',
  expand: 'M9 4H4v5m11-5h5v5M9 20H4v-5m11 5h5v-5',
  check: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M7 12l3 3 7-7',
  circle: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0',
  close: 'm6 6 12 12M6 18 18 6',
  play: 'M6 4v16l14-8z',
  pause: 'M6 4h4v16H6zM15 4h4v16h-4z',
};
const icon = (name, size = 19) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.9" fill="${
    ['play', 'pause'].includes(name) ? 'currentColor' : 'none'
  }"><path d="${icons[name]}"/></svg>`;
document
  .querySelectorAll('[data-i]')
  .forEach(
    (i) =>
      (i.innerHTML = icon(
        i.dataset.i,
        ['down', 'right', 'sliders', 'expand'].includes(i.dataset.i) ? 16 : 19
      ))
  );
const letters = [
  [30, 51, 48, 30, 3, 51, 30],
  [12, 12, 63, 12, 12, 13, 6],
  [0, 0, 30, 3, 31, 51, 31],
  [0, 0, 31, 48, 48, 48, 31],
  [48, 48, 51, 54, 60, 54, 51],
  [62, 51, 51, 62, 54, 51, 51],
  [0, 0, 51, 51, 51, 51, 31],
  [0, 0, 31, 48, 30, 3, 62],
  [48, 48, 62, 51, 51, 51, 51],
];
const mark = $('wordmark').getContext('2d');
for (const shadow of [1, 0])
  letters.forEach((rows, i) =>
    rows.forEach((bits, y) => {
      mark.fillStyle = shadow ? '#513f85' : i < 5 ? '#f4f4ff' : '#ad8bff';
      for (let j = 0; j < 6; j++) if (bits & (32 >> j)) mark.fillRect(i * 7 + j, y + shadow + 1, 1, 1);
    })
  );
const fmt = (n) => Math.round(n).toLocaleString('en-US'),
  pad = (n) => String(n).padStart(2, '0');
const metric = (n) => Number(n.toFixed(2)).toString();
function load(k, def) {
  try {
    return JSON.parse(localStorage.getItem('rush4:' + k)) ?? def;
  } catch {
    return def;
  }
}
function save(k, value) {
  try {
    localStorage.setItem('rush4:' + k, JSON.stringify(value));
  } catch {}
}
let sound = load('sound', true),
  motion = load('motion', true),
  audio;
function beep(freq = 560, duration = 0.07) {
  if (!sound) return;
  try {
    audio ??= new AudioContext();
    const o = audio.createOscillator(),
      g = audio.createGain();
    o.type = 'square';
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.035, audio.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + duration);
    o.connect(g);
    g.connect(audio.destination);
    o.start();
    o.stop(audio.currentTime + duration);
  } catch {}
}
function toggleSound() {
  sound = !sound;
  save('sound', sound);
  $('sound').innerHTML = icon(sound ? 'volume' : 'mute');
  beep();
}
$('sound').onclick = toggleSound;
$('sound').innerHTML = icon(sound ? 'volume' : 'mute');
let proto = false;
let levelId,
  level,
  graph,
  preview,
  report,
  stats,
  waveId,
  tick,
  playing,
  speed = 1,
  logs,
  series,
  undo,
  zoom = 1,
  panX = 0,
  panY = 0,
  size,
  mode = null,
  sourceId = null,
  drag,
  toastTimer,
  elapsed = 0,
  problem = '',
  scores;
let waveAudience, liveWave;
const currentSample = () => preview || liveWave || sample(currentWave(), waveId, tick);
const findNode = (id) => graph.nodes.find((n) => n.id === id);
const currentWave = () => level.waves[waveId];
function log(msg, color = '') {
  logs.push([pad(Math.floor(elapsed / 60)) + ':' + pad(elapsed % 60), msg, color]);
  if (logs.length > 120) logs.shift();
  $('feed').innerHTML = logHTML(logs.slice(-12));
  $('feed').scrollTop = $('feed').scrollHeight;
}
const logHTML = (list) =>
  list
    .map(([t, m, c]) => `<div class="entry"><time>${t}</time><span class="${c}">${m}</span></div>`)
    .join('');
function toast(msg, keep = false) {
  clearTimeout(toastTimer);
  $('toast').hidden = !msg;
  $('toast').textContent = msg;
  if (!keep) toastTimer = setTimeout(() => ($('toast').hidden = true), 2700);
}
function initialize(id) {
  waveRecords.clear();
  levelId = id;
  level = levels[id];
  graph = load('graph' + id, null) || initial(levelId);
  elapsed = 0;
  logs = [];
  undo = [];
  scores = [];
  zoom = 1;
  panX = panY = 0;
  problem = '';
  $('level').innerHTML = `<small>${ui.level} ` + pad(id + 1) + '</small>' + level.title;
  $('brief').textContent = level.desc;
  prepare(0);
  log(ui.systemReady, 'green');
  log(ui.loaded + level.title + ui.fragment);
  log(ui.selectTheDatabaseToInspectQueries, 'blue');
}
function prepare(id) {
  waveAudience = trafficCore.audience();
  liveWave = null;
  waveId = id;
  tick = 0;
  playing = false;
  preview = null;
  stats = { success: 0, p95: 0, block: 0, writeSuccess: 0 };
  series = Array.from({ length: 31 }, (_, i) =>
    Math.round(
      currentWave()[1] *
        (i === 30
          ? 1
          : 0.86 + Math.sin(i * 0.36) * 0.09 + Math.sin(i * 1.7) * 0.054 + Math.sin(i * 3.48) * 0.082)
    )
  );
  setMode(null);
  rebuild();
  update();
}
function setMode(m, id = null) {
  mode = m;
  sourceId = id;
  $('connect').classList.toggle('active', m === 'link');
  document
    .querySelectorAll('.node')
    .forEach((b) => b.classList.toggle('selected', +b.dataset.id === id));
  toast(
    m === 'link'
      ? id === null
        ? ui.selectASourceThenADestination
        : ui.selectADownstreamComponentEscTo
      : '',
    true
  );
}
function checkpoint() {
  undo.push(JSON.stringify(graph));
  if (undo.length > 50) undo.shift();
}
function commit(msg) {
  if (proto) {
    window.belts?.exit();
    persistProject();
  } else save('graph' + levelId, graph);
  setMode(null);
  rebuild();
  update();
  log(msg, 'green');
  beep();
  toast(msg);
}
function view() {
  $('world').style.transform = 'translate(' + panX + 'px,' + panY + 'px) scale(' + zoom + ')';
  $('percent').textContent = Math.round(zoom * 100) + '%';
}
const W = () => $('map').clientWidth,
  H = () => $('map').clientHeight;
function rebuild() {
  size = Math.max(56, Math.min(152, W() * 0.132, H() * 0.232));
  $('map').style.setProperty('--size', size + 'px');
  $('entities').innerHTML = graph.nodes
    .map(
      (n) => `
    <button data-id="${n.id}" class="node ${sourceId === n.id ? 'selected' : ''}" style="left:${
        n.x
      }%;top:${n.y}%;--hue:${hues[n.type]}" aria-label="${parts[n.type][0]} ${ui.settings2}">
      <img draggable="false" src="${sprite(n.type, true)}">
      <span class="label">${n.type === 'custom' ? '<span class="protocolName" title="' + esc(n.custom.name) + '">' + esc(n.custom.name) + '</span>' : parts[n.type][0]}${
        n.id ? '<span class="hostCount"></span><span class="percent-badge"></span>' : ''
      }</span>
      <span class="${n.id ? 'load' : 'userload'}">${n.id ? '<b></b>' : ''}</span>
    </button>`
    )
    .join('');
  $('undo').disabled = !undo.length;
  view();
  wires();
  if (proto) protoReadings();
  else if (report) readings();
}
// Offset each lane along its local normal, including vertical bends.
function wirePath(a, b, lane) {
  const x = (a.x * W()) / 100,
    y = (a.y * H()) / 100,
    u = (b.x * W()) / 100,
    v = (b.y * H()) / 100;
  const dx = u - x,
    dy = v - y,
    len = Math.max(1, Math.hypot(dx, dy));
  const sign = Math.sign(dx) || 1,
    dir = Math.sign(dy);
  if (Math.abs(dx) < size * 0.95 || Math.abs(dy) < 54) {
    const ox = (-dy * lane) / len,
      oy = (dx * lane) / len;
    return `M${x + ox} ${y + oy} L${u + ox} ${v + oy}`;
  }
  const fan =
    graph.edges.filter(([start]) => start === a.id).length > 1
      ? Math.min(size * 0.16, Math.abs(dy) / 4) * dir
      : 0;
  const start = y + fan + sign * lane,
    end = v + sign * lane,
    m = x + dx * 0.51 - dir * lane;
  const r = Math.min(15, Math.abs(end - start) / 3, Math.abs(dx) / 6);
  return `M${x} ${start} H${m - sign * r} Q${m} ${start} ${m} ${start + r * dir} V${
    end - r * dir
  } Q${m} ${end} ${m + sign * r} ${end} H${u}`;
}
function wires() {
  $('paths').innerHTML = graph.edges
    .map(([a, b]) => {
      const from = findNode(a),
        to = findNode(b),
        color = hues[to.type],
        lane = Math.min(10, Math.max(6, size * 0.077)),
        d = wirePath(from, to, -lane),
        back = wirePath(from, to, lane);
      return `<g data-edge="${a}-${b}" fill="none" stroke="${color}">
      <path d="${d}" class="railBase"/><path d="${d}" class="railSide"/>
      <path d="${d}" class="railBed"/><path d="${d}" class="railSlats"/>
      <path d="${back}" class="replyBase"/><path d="${back}" class="replyBed"/><path d="${back}" class="replyTicks"/>
      <path class="laneArrow" d="M-4 -4L1 0L-4 4"/>
      <path class="laneArrow reverse" d="M-4 -4L1 0L-4 4"/>
      <g class="cargo"></g>
      <path class="wire" d="${d} ${back}" data-a="${a}" data-b="${b}"><title>${ui.clickToEditConnection}</title></path></g>`;
    })
    .join('');
  window.belts?.layout();
}
function readings() {
  document.querySelectorAll('.node').forEach((b) => {
    const s = report.stats[b.dataset.id];
    if (!s) return;
    const bar = b.querySelector('.load b');
    if (bar) {
      b.querySelector('.percent-badge').textContent = Math.round(s.load * 100) + '%';
      bar.style.width = Math.min(100, s.load * 100) + '%';
      bar.style.background = s.load > 0.95 ? '#ff607b' : s.load > 0.75 ? '#ffbf54' : 'var(--mint)';
      b.title = `${ui.load} ` + Math.round(s.load * 100) + '% · ' + fmt(s.rps) + ' RPS';
      if (s.load > 0.95 && !b.querySelector('.warn'))
        b.insertAdjacentHTML('beforeend', '<span class="warn">!</span>');
      if (s.load <= 0.95) b.querySelector('.warn')?.remove();
    } else b.querySelector('.userload').textContent = fmt(report.rps) + ' RPS';
  });
  document
    .querySelectorAll('[data-edge]')
    .forEach((g) => (g.style.opacity = report.flows[g.dataset.edge] ? 1 : 0.22));
  window.belts?.render();
}
function chart() {
  const max = Math.max(...series) * 1.24;
  const pts = series.map((n, i) => [i * 10, 85 - (82 * n) / max]);
  const d = 'M' + pts.map((p) => p.join(' ')).join(' L');
  $(
    'plot'
  ).innerHTML = `<defs><linearGradient id="area" x2="0" y2="1"><stop stop-color="#25c8ff" stop-opacity=".32"/><stop offset="1" stop-color="#25c8ff" stop-opacity=".015"/></linearGradient></defs>
  <path d="M0 4H300M0 31H300M0 58H300M0 85H300" stroke="#353c57" stroke-dasharray="4 4"/>
  <path d="${d}V86H0Z" fill="url(#area)"/><path d="${d}" fill="none" stroke="#4ddaff" stroke-width="2" stroke-linejoin="round"/>
  <circle cx="300" cy="${pts[30][1]}" r="4" fill="#65eaff"/></svg>`;
}
function check(name, value, good) {
  return (
    '<div class="check ' +
    (good ? 'good' : '') +
    '"><i>' +
    icon(good ? 'check' : 'circle', 16) +
    '</i>' +
    name +
    '<b>' +
    value +
    '</b></div>'
  );
}
function update(advance = false) {
  if (proto) {
    updatePrototype();
    return;
  }
  if (advance) liveWave = trafficCore.retained(sample(currentWave(), waveId, tick + 1), waveAudience);
  const wave = currentSample();
  try {
    report = simulate(graph, wave, waveId);
  } catch (error) {
    playing = false;
    toast(`${ui.policyError} ` + error.message, true);
    report = {
      ...simulate(initial(levelId), wave, waveId),
      success: 0,
      writeSuccess: 0,
      p95: 999,
      stats: {},
      flows: {},
    };
  }
  const rps = report.rps;
  if (advance && !playing) {
    $('play').innerHTML = icon('play', 17) + ui.resume;
    $('status').textContent = ui.policyErrorPaused;
    return;
  }
  if (advance) {
    elapsed++;
    const now = trafficCore.advance(waveAudience, report.clients);
    if (now.delta)
      log(
        `${ui.lost} ` + fmt(now.delta) + ` ${ui.usersRetained} ` + fmt(now.active) + ` ${ui.users}`,
        'red'
      );
    sampleServiceLogs();
    tick++;
    series.shift();
    series.push(rps);
    if (tick === 7) {
      log(incidents[waveId].join(' · '), 'yellow');
      beep(240, 0.13);
    }
    if (tick === 13) log(incidents[waveId][0] + ` ${ui.finished}`, 'green');
    for (const k of Object.keys(stats)) stats[k] += report[k];
  } else series[30] = rps;
  const { success, block, p95 } = report;
  $('waveNo').textContent = `${ui.scenario} ` + (waveId + 1) + ' / 3';
  $('status').textContent = playing
    ? wave[0] + ' · ' + (duration - tick) + 's'
    : tick
    ? ui.paused
    : preview
    ? ui.preview
    : ui.ready;
  $('incident').hidden = !wave[6];
  if (wave[6]) $('incident').textContent = '⚠ ' + incidents[waveId][0] + ' · ' + (13 - tick) + 's';
  $('progress').style.width = (tick / duration) * 100 + '%';
  $('play').innerHTML =
    icon(playing ? 'pause' : 'play', 17) +
    (playing ? ui.pause : tick ? ui.resume : waveId ? ui.nextScenario : ui.startChallenge);
  $('traffic').disabled = !!tick || playing;
  $('rps').innerHTML = fmt(rps) + '<small>RPS</small>';
  $('latency').innerHTML = p95 + '<small>ms</small>';
  $('success').innerHTML = metric(success) + '<small>%</small>';
  $('success').classList.toggle('red', success < level.sla);
  $('latency').classList.toggle('red', p95 > level.latency);
  $('checks').innerHTML =
    check(ui.requestSuccess, '≥ ' + level.sla + '%', success >= level.sla) +
    check(ui.p95Latency, '≤ ' + level.latency + ' ms', p95 <= level.latency) +
    (level.block
      ? check(ui.botBlockRate, '≥ ' + level.block + '%', block >= level.block)
      : check(ui.writeSuccess, '≥ 99%', report.writeSuccess >= 99));
  chart();
  readings();
  const worst = graph.nodes
    .filter((n) => n.id && report.stats[n.id])
    .sort((a, b) => report.stats[b.id].load - report.stats[a.id].load)[0];
  const hotspot = graph.nodes.find((n) => report.stats[n.id]?.hotspot);
  const issue = hotspot
    ? parts[hotspot.type][0] +
      ' #' +
      hotspot.id +
      ' · M' +
      pad(report.stats[hotspot.id].peak + 1) +
      ` ${ui.highLoadClickToFindHot}`
    : Object.values(report.stats).some((s) => s.denied > 0)
    ? ui.etcdLostQuorumCheckOfflineMembers
    : Object.values(report.stats).some((s) => s.conflicts > 0)
    ? ui.s3KeyCollisionCheckPathGeneration
    : worst && report.stats[worst.id].load > 0.95
    ? parts[worst.type][0] + ` ${ui.overloadedCheckMetrics}`
    : success < level.sla
    ? ui.requestsDroppedCheckConnectionsAndLimits
    : p95 > level.latency
    ? ui.latencyAboveTargetCheckBusyComponents
    : block < level.block
    ? ui.botTrafficIsGettingThroughAdd
    : '';
  if (issue !== problem) {
    if (issue) log(issue, 'yellow');
    else log(ui.allMetricsRecovered, 'green');
    problem = issue;
  }
}
function run() {
  if (playing) {
    playing = false;
    update();
    log(ui.simulationPaused);
    return;
  }
  setMode(null);
  preview = null;
  playing = true;
  update();
  if (!playing) return;
  log(
    (tick ? ui.resume2 : ui.start) + `${ui.scenario} ` + (waveId + 1) + ' · ' + currentWave()[0],
    'blue'
  );
  beep(740);
}
let last = performance.now();
setInterval(() => {
  const now = performance.now();
  if (!playing || $('modal').open || document.hidden) {
    last = now;
    return;
  }
  if (now - last < 1000 / speed) return;
  last = now;
  update(true);
  if (tick >= duration) finish();
}, 40);
$('play').onclick = () => {
  last = performance.now();
  run();
};
$('speed').onclick = () => {
  speed = speed === 4 ? 1 : speed * 2;
  $('speed').textContent = speed + '×';
};
function openDialog(title, html, actions = {}) {
  $('modal').classList.remove('lab', 'studio');
  $('heading').innerHTML = title;
  $('body').innerHTML = html;
  if (!$('modal').open) $('modal').showModal();
  $('body').scrollTop = 0;
  for (const [key, fn] of Object.entries(actions)) $(key).onclick = fn;
}
function closeDialog() {
  $('modal').close();
  last = performance.now();
}
$('close').onclick = closeDialog;
$('modal').onclick = (e) => {
  if (e.target === $('modal')) {
    const rect = e.target.getBoundingClientRect();
    if (
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom
    )
      closeDialog();
  }
};
const action = (id, title, primary = false) =>
  `<button id="${id}" class="${primary ? 'primary' : 'secondary'}">${title}</button>`;
function finish() {
  playing = false;
  const s = stats.success / duration,
    p = stats.p95 / duration,
    b = stats.block / duration,
    write = stats.writeSuccess / duration,
    ok = s >= level.sla && p <= level.latency && (level.block ? b >= level.block : write >= 99);
  const final = ok && waveId === 2;
  const result =
    check(ui.avgSuccess, metric(s) + '%', s >= level.sla) +
    check(ui.avgP95, metric(p) + ' ms', p <= level.latency) +
    (level.block
      ? check(ui.avgBlocked, metric(b) + '%', b >= level.block)
      : check(ui.writeSuccess, metric(write) + '%', write >= 99));
  const audience = trafficCore.snapshot(waveAudience);
  const old = waveId;
  log(`${ui.scenario} ` + (old + 1) + ' ' + (ok ? ui.done : ui.failed), ok ? 'green' : 'yellow');
  if (ok) scores.push(Math.round(s * 10 - p));
  const score = scores.reduce((s, n) => s + n, 0);
  if (final) {
    save('best' + levelId, Math.max(score, load('best' + levelId, 0)));
    scores = [];
  }
  prepare(final ? 0 : ok ? old + 1 : old);
  beep(ok ? 840 : 175, 0.22);
  openDialog(
    final
      ? ui.levelComplete
      : ok
      ? `${ui.scenario} ` + (old + 1) + ` ${ui.passed}`
      : `${ui.scenario} ` + (old + 1) + ` ${ui.failed}`,
    (final ? '<div class="big">' + score + ` ${ui.pts}</div>` : '') +
      result +
      `<p>${ui.retained} ` +
      fmt(audience.active) +
      ' / ' +
      fmt(audience.initial) +
      ` ${ui.usersLostThisRound} ` +
      fmt(audience.lost) +
      ` ${ui.users}</p>` +
      '<p>' +
      (final
        ? ui.allThreeScenariosPassedImproveSuccess
        : ok
        ? `${ui.nextScenario2} ` +
          currentWave()[0] +
          `${ui.about} ` +
          fmt(currentWave()[1]) +
          ` ${ui.rpsYouCanAdjustYourDesign}`
        : level.help) +
      '</p><div class="row">' +
      action('build', ui.backToCanvas) +
      action(
        'next',
        final ? (levelId === 2 ? ui.chooseLevel : ui.nextLevel) : ok ? ui.nextScenario : ui.retry,
        true
      ) +
      '</div>',
    {
      build: closeDialog,
      next: () => {
        closeDialog();
        if (final) {
          if (levelId === 2) chooseLevel();
          else initialize(levelId + 1);
        } else run();
      },
    }
  );
}
function chooseLevel() {
  openDialog(
    ui.chooseChallenge,
    levels
      .map(
        (l, i) =>
          `<button class="choice ${i === levelId ? 'current' : ''}" data-stage="${i}"><b>${pad(
            i + 1
          )}</b><span>${l.title}<small>${l.desc}</small><small>${
            load('best' + i, 0) ? `${ui.best} ` + load('best' + i, 0) + ` ${ui.pts}` : ui.notClearedYet
          }</small></span></button>`
      )
      .join('') + `<p>${ui.switchingLevelsSavesYourDesignAnd}</p>`
  );
  $('body')
    .querySelectorAll('[data-stage]')
    .forEach(
      (btn) =>
        (btn.onclick = () => {
          closeDialog();
          if (+btn.dataset.stage !== levelId) initialize(+btn.dataset.stage);
        })
    );
}
$('levels').onclick = chooseLevel;
function info() {
  openDialog(
    `${ui.level} ` + pad(levelId + 1) + ' · ' + level.title,
    '<p>' +
      level.desc +
      '</p>' +
      level.waves
        .map(
          ([title, r, w, h, b], i) =>
            `<div class="choice ${i === waveId ? 'current' : ''}"><b>${i + 1}</b><span>${title} · ${fmt(
              r
            )} RPS<small>${ui.writes} ${Math.round(100 * w)}${ui.hotKeys} ${Math.round(100 * h)}${
              ui.bots
            } ${Math.round(100 * b)}%</small><small>${ui.at7S} ${incidents[i][1]}</small></span></div>`
        )
        .join('') +
      `<div class="detail">${ui.eachScenarioRunsFor} ` +
      duration +
      ` ${ui.secondsScoresUseTheAverageOf}<br>${ui.success2} ` +
      level.sla +
      '% · P95 ≤ ' +
      level.latency +
      ' ms' +
      (level.block ? ` ${ui.block} ` + level.block + '%' : ` ${ui.writes99}`) +
      '</div><p>' +
      level.help +
      '</p><div class="row">' +
      action('done', ui.backToCanvas2, true) +
      '</div>',
    { done: closeDialog }
  );
}
$('details').onclick = $('wave').onclick = info;
$('guide').onclick = () =>
  openDialog(
    ui.guide,
    `
  <b>${ui.label01InspectTheData}</b><p>${ui.sortRecordsByTrafficInMetrics}</p>
  <b>${ui.label02ChangeTheDesign}</b><p>${ui.selectAComponentToScaleIt}</p>
  <b>${ui.label03RunTraffic}</b><p>${ui.dragServicesOntoTheCanvasOr}</p>
  <div class="detail">${ui.rpsMeasuresRequestsPerSecondP95}</div>
  <div class="row">${action('docs', ui.levelDetails)}${action('done', ui.gotIt, true)}</div>`,
    { docs: info, done: closeDialog }
  );
$('settings').onclick = () =>
  openDialog(
    ui.gameSettings,
    `<label class="row">${ui.soundEffects}<input type="checkbox" id="fx" ` +
      (sound ? 'checked' : '') +
      `></label><label class="row">${ui.animateTraffic}<input type="checkbox" id="motion" ` +
      (motion ? 'checked' : '') +
      `></label><p>${ui.yourBrowserSavesDesignsAndPolicies}</p><div class="row">` +
      action('startOver', ui.restartLevel) +
      action('done', ui.done, true) +
      '</div>',
    {
      fx: toggleSound,
      motion: () => {
        motion = !motion;
        save('motion', motion);
        wires();
      },
      startOver: () => {
        closeDialog();
        scores = [];
        prepare(0);
        log(ui.levelRestarted);
      },
      done: closeDialog,
    }
  );
$('history').onclick = () => openDialog(ui.eventLog, logHTML([...logs].reverse()));
function sandbox() {
  const w = preview || currentWave();
  openDialog(
    ui.trafficPreview,
    `
    <p>${ui.previewChangesImmediatelyChallengesUseThe}</p>
    ${[
      [ui.requests, w[1], 100, 20000, 100, ' RPS'],
      [ui.writesInLegitimateTraffic, w[2] * 100, 0, 100, 1, '%'],
      [ui.hotKeyShare, w[3] * 100, 0, 100, 1, '%'],
      [ui.botTraffic, w[4] * 100, 0, 95, 1, '%'],
    ]
      .map(
        ([name, v, min, max, step, unit], i) => `
    <label for="slider${i}" class="row">${name}<b><span id="value${i}">${Math.round(
          v
        )}</span>${unit}</b></label>
    <input type="range" id="slider${i}" min="${min}" max="${max}" step="${step}" value="${Math.round(
          v
        )}">`
      )
      .join('')}
    <div id="estimate" class="detail"></div>
    <div class="row">${action('clear', ui.restoreDefaults)}${action(
      'apply',
      ui.applyToPreview,
      true
    )}</div>`,
    {
      clear: () => {
        preview = null;
        closeDialog();
        update();
      },
      apply: () => {
        preview = read();
        closeDialog();
        update();
        log(`${ui.preview2} ` + fmt(preview[1]) + ' RPS', 'blue');
      },
    }
  );
  function read() {
    return [ui.sandbox2, ...Array.from({ length: 4 }, (_, i) => +$('slider' + i).value / (i ? 100 : 1))];
  }
  function estimate() {
    const wave = read();
    for (let i = 0; i < 4; i++) $('value' + i).textContent = $('slider' + i).value;
    try {
      const s = simulate(graph, wave, waveId);
      $('estimate').textContent =
        `${ui.success} ` +
        metric(s.success) +
        '% · P95 ' +
        s.p95 +
        ` ${ui.msBlocked} ` +
        metric(s.block) +
        '%';
      $('apply').disabled = false;
    } catch (e) {
      $('estimate').textContent = e.message;
      $('apply').disabled = true;
    }
  }
  for (let i = 0; i < 4; i++) $('slider' + i).oninput = estimate;
  estimate();
}
$('traffic').onclick = sandbox;
function edgeDialog(a, b) {
  if (proto) return prototypeEdge(a, b);
  const x = findNode(a),
    y = findNode(b);
  const options = Object.keys(parts).filter((t) => allowed(x.type, t) && allowed(t, y.type));
  openDialog(
    parts[x.type][0] + ' → ' + parts[y.type][0],
    `<p>${ui.currentTraffic} ` +
      fmt(report.flows[a + '-' + b] || 0) +
      ' RPS</p>' +
      (options.length
        ? `<b>${ui.insertAComponent}</b><div class="group">` +
          options.map((t) => action('insert' + t, parts[t][0])).join('') +
          '</div>'
        : '') +
      '<div class="row">' +
      action('unlink', ui.disconnect) +
      action('done', ui.reply, true) +
      '</div>',
    {
      unlink: () => {
        checkpoint();
        graph.edges = graph.edges.filter(([i, j]) => i !== a || j !== b);
        closeDialog();
        commit(ui.disconnected);
      },
      done: closeDialog,
    }
  );
  for (const t of options) {
    $('insert' + t).onclick = () => {
      closeDialog();
      add(t, null, [a, b]);
    };
  }
}
function select(n) {
  if (mode !== 'link') {
    if (window.belts?.inspect(n)) return;
    if (proto) prototypeNode(n);
    else nodeDialog(n);
    return;
  }
  if (sourceId === null) {
    if (
      proto
        ? !['user', 'lb', 'api', 'redis', 'cache'].includes(n.type)
        : isSql(n.type) || ['etcd', 'spanner'].includes(n.type)
    ) {
      toast(ui.thisStorageNodeIsADestination);
      return;
    }
    setMode('link', n.id);
    return;
  }
  if (n.id === sourceId) {
    setMode(null);
    return;
  }
  if (proto ? !prototypeCanLink(sourceId, n.id) : !canLink(graph, sourceId, n.id)) {
    toast(ui.checkDirectionDuplicateLinksAndCycles);
    return;
  }
  checkpoint();
  if (proto && findNode(sourceId).type === 'lb')
    graph.edges = graph.edges.filter(([a, b]) => !(a === 0 && b === n.id));
  graph.edges.push([sourceId, n.id]);
  commit(ui.connected);
}
function position(x, y, exclude) {
  const cx = Math.max(7, Math.min(93, x)),
    cy = Math.max(19, Math.min(77, y));
  let best = null,
    dist = Infinity;
  function test(a, b) {
    if (
      graph.nodes.some(
        (n) =>
          n.id !== exclude &&
          (Math.abs(n.x - a) * W()) / 100 < size * 1.03 &&
          (Math.abs(n.y - b) * H()) / 100 < size + 29
      )
    )
      return;
    const d = Math.hypot((a - cx) * W(), (b - cy) * H());
    if (d < dist) {
      dist = d;
      best = { x: a, y: b };
    }
  }
  test(cx, cy);
  if (!best) for (let i = 9; i <= 92; i += 2) for (let j = 22; j <= 77; j += 2) test(i, j);
  return best;
}
function compatible(type, n) {
  return (
    (isCache(type) && isCache(n.type)) ||
    (['kafka', 'queue'].includes(type) && ['kafka', 'queue'].includes(n.type)) ||
    (isStore(type) &&
      isStore(n.type) &&
      !graph.edges.some(([a]) => a === n.id) &&
      graph.edges.every(([a, b]) => b !== n.id || allowed(findNode(a).type, type)))
  );
}
function place(type, dropTarget) {
  if (proto) return add(type);
  if (!serviceOptions[type]) {
    add(type);
    return;
  }
  const options = graph.nodes.filter(
    (n) => n.type !== type && compatible(type, n) && (!dropTarget || dropTarget === n)
  );
  const bucket =
    type === 'etcd' &&
    !dropTarget &&
    graph.nodes.find((n) => n.type === 's3' && !graph.edges.some(([a]) => a === n.id));
  if (!options.length && !bucket) {
    add(type);
    return;
  }
  const title = parts[type][0];
  openDialog(
    '<img src="' + sprite(type) + `">${ui.add} ` + title,
    '<p>' +
      parts[type][4] +
      '</p>' +
      (bucket
        ? '<button class="choice current" id="catalog"><img src="' +
          sprite('s3') +
          `"><span>${ui.useEtcdAsTheS3Catalog}<small>${ui.keepObjectStorageAndUseEtcd}</small></span></button>`
        : '') +
      options
        .map(
          (n) =>
            '<button class="choice" data-replace="' +
            n.id +
            '"><img src="' +
            sprite(n.type) +
            `"><span>${ui.replace} ` +
            parts[n.type][0] +
            ' #' +
            n.id +
            `<small>${ui.keepThePositionAndLinksUse} ` +
            title +
            ` ${ui.implementationYouCanUndoThis}</small></span></button>`
        )
        .join('') +
      '<button class="choice" id="alongside">' +
      icon('plus') +
      `<span>${ui.addInstance}<small>${ui.keepExistingNodesAndConnectAutomatically}</small></span></button>`
  );
  if (bucket)
    $('catalog').onclick = () => {
      closeDialog();
      add(type, null, null, bucket);
    };
  $('alongside').onclick = () => {
    closeDialog();
    add(type);
  };
  document.querySelectorAll('[data-replace]').forEach(
    (b) =>
      (b.onclick = () => {
        const old = findNode(+b.dataset.replace);
        checkpoint();
        graph.nodes[graph.nodes.indexOf(old)] = makeNode(type, old.id, old.x, old.y, datasets[levelId]);
        closeDialog();
        commit(ui.replaced + parts[old.type][0] + `${ui.with} ` + title);
      })
  );
}
function add(type, loc = null, edge = null, upstreamNode = null) {
  if (proto && type === 'machine') return window.machineWorkshop.open(null, loc);
  if (proto) return addPrototype(type, loc);
  if (!loc && !edge && !upstreamNode) {
    edge = graph.edges.find(
      ([a, b]) => allowed(findNode(a).type, type) && allowed(type, findNode(b).type)
    );
    if (isCache(type) && graph.nodes.some((n) => n.type === 'api')) edge = null;
  }
  const id = Math.max(...graph.nodes.map((n) => n.id)) + 1;
  const links = [];
  let target = loc || { x: 45, y: 23 };
  if (upstreamNode) {
    links.push([upstreamNode.id, id]);
    target = { x: upstreamNode.x + 18, y: upstreamNode.y };
  } else if (edge) {
    const [a, b] = edge.map(findNode);
    target = {
      x: (a.x + b.x) / 2,
      y: (Math.abs(a.x - b.x) * W()) / 100 > size * 2 ? b.y : (a.y + b.y) / 2,
    };
    links.push([a.id, id], [id, b.id]);
  } else if (!loc) {
    const peer = graph.nodes.find((n) => n.type === type);
    if (peer) {
      target = { x: peer.x, y: peer.y + 22 };
      for (const [a, b] of graph.edges) {
        if (b === peer.id) links.push([a, id]);
        if (a === peer.id) links.push([id, b]);
      }
    } else {
      const upstream =
        graph.nodes.find((n) => n.type === 'api' && allowed(n.type, type)) ||
        graph.nodes.find((n) => allowed(n.type, type));
      if (upstream) links.push([upstream.id, id]);
    }
  }
  const pos = position(target.x, target.y);
  if (!pos) {
    toast(ui.removeAComponentToMakeRoom);
    return;
  }
  checkpoint();
  if (edge) graph.edges = graph.edges.filter(([a, b]) => a !== edge[0] || b !== edge[1]);
  graph.nodes.push(makeNode(type, id, pos.x, pos.y, datasets[levelId]));
  graph.edges.push(...links);
  commit(
    parts[type][0] + (links.length ? ` ${ui.connected2}` : ` ${ui.addedConnectItToReceiveTraffic}`)
  );
}
function shelf(services) {
  $('services').setAttribute('aria-pressed', String(services));
  $('basic').setAttribute('aria-pressed', String(!services));
  $('tiles').classList.toggle('common', services);
  $('tiles').innerHTML = (
    proto
      ? services
        ? ['machine', 'lb', 'custom', 'redis', 'mysql', 'kafka', 'etcd', 's3', 'cdn', 'spanner']
        : ['machine', 'lb', 'api', 'cache', 'db', 'queue']
      : services
      ? ['redis', 'mysql', 'kafka', 'etcd', 's3', 'cdn', 'spanner']
      : ['lb', 'api', 'cache', 'db', 'limit', 'queue', 'cdn']
  )
    .map(
      (t) =>
        t === 'machine' ? `<button class="tile" data-type="machine" title="${ui.mcStart}"><img src="${sprite('api')}" draggable="false">${ui.mcMachine}<small>${ui.mcBuild}</small></button>` :
        `<button class="tile" data-type="${t}" title="${proto && t === 'lb' ? ui.lbHint : parts[t][4]}"><img src="${sprite(
          t
        )}" draggable="false">${parts[t][0]}<small>${parts[t][1]}</small></button>`
    )
    .join('');
}
$('services').onclick = () => shelf(true);
$('basic').onclick = () => shelf(false);
shelf(true);
$('connect').onclick = () => setMode(mode ? '' : 'link');
$('undo').onclick = () => {
  if (undo.length) {
    if (proto) latest = null;
    graph = JSON.parse(undo.pop());
    commit(ui.undone);
  }
};
$('reset').onclick = () =>
  openDialog(
    ui.resetArchitecture,
    `<p>${ui.restoreTheInitialNodesConnectionsAnd}</p><div class="row">` +
      action('cancel', ui.cancel) +
      action('confirm', ui.reset, true) +
      '</div>',
    {
      cancel: closeDialog,
      confirm: () => {
        checkpoint();
        graph = initial(levelId);
        closeDialog();
        prepare(waveId);
        commit(ui.designReset);
      },
    }
  );
function changeZoom(delta) {
  zoom = Math.max(0.55, Math.min(1.8, +(zoom + delta).toFixed(2)));
  view();
}
$('plus').onclick = () => changeZoom(0.1);
$('minus').onclick = () => changeZoom(-0.1);
$('fit').onclick = () => {
  zoom = 1;
  panX = panY = 0;
  view();
};
$('map').onwheel = (e) => {
  if (innerWidth > 850) {
    e.preventDefault();
    changeZoom(e.deltaY < 0 ? 0.1 : -0.1);
  }
};
function point(x, y) {
  const rect = $('map').getBoundingClientRect();
  return {
    x: 50 + ((x - rect.left - W() / 2 - panX) / zoom / W()) * 100,
    y: 50 + ((y - rect.top - H() / 2 - panY) / zoom / H()) * 100,
  };
}
function down(e) {
  if (e.button !== 0 || drag) return;
  const node = e.target.closest('.node'),
    tile = e.target.closest('.tile'),
    wire = e.target.closest('.wire');
  if (!node && !tile && !wire && e.target.closest('button,.tools,.stagebox,#flowDeck')) return;
  drag = { node, tile, wire, x: e.clientX, y: e.clientY, panX, panY, el: e.target, id: e.pointerId };
  if (node) drag.n = findNode(+node.dataset.id);
  e.target.setPointerCapture(e.pointerId);
}
$('map').onpointerdown = $('tiles').onpointerdown = down;
window.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const { node, tile, x, y } = drag,
    dx = e.clientX - x,
    dy = e.clientY - y;
  if (!drag.moved && Math.hypot(dx, dy) < 6) return;
  drag.moved = true;
  if (tile) {
    if (!$('ghost'))
      document.body.insertAdjacentHTML(
        'beforeend',
        '<img id="ghost" src="' + sprite(tile.dataset.type === 'machine' ? 'api' : tile.dataset.type) + '">'
      );
    $('ghost').style.left = e.clientX + 'px';
    $('ghost').style.top = e.clientY + 'px';
  } else if (node) {
    node.style.left = drag.n.x + (dx / W() / zoom) * 100 + '%';
    node.style.top = drag.n.y + (dy / H() / zoom) * 100 + '%';
  } else {
    panX = Math.max(-W() * 0.7, Math.min(W() * 0.7, drag.panX + dx));
    panY = Math.max(-H() * 0.7, Math.min(H() * 0.7, drag.panY + dy));
    view();
  }
});
window.addEventListener('pointerup', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const { node, n, tile, moved, wire, x, y } = drag;
  drag = null;
  $('ghost')?.remove();
  if (tile) {
    if (!moved) {
      place(tile.dataset.type);
      return;
    }
    const dest = document.elementFromPoint(e.clientX, e.clientY);
    if (!dest?.closest('#map')) return;
    const line = dest.closest('.wire');
    const edge = line ? [+line.dataset.a, +line.dataset.b] : null;
    const t = tile.dataset.type;
    const onNode = dest.closest('.node');
    if (proto && t === 'lb') {
      const target = onNode ? findNode(+onNode.dataset.id) : edge && findNode(edge[1]);
      if (target?.type === 'lb') return openBalancer(target);
      if (target?.type === 'api') return insertBalancer(target);
    }
    if (proto && t === 'machine' && onNode) {
      const target = findNode(+onNode.dataset.id);
      if (['redis', 'mysql'].includes(adapters[target.type]))
        return window.machineWorkshop.open(target, null, true);
    }
    if (!proto && onNode && serviceOptions[t]) {
      const peer = findNode(+onNode.dataset.id);
      if (peer.type !== t && compatible(t, peer)) {
        place(t, peer);
        return;
      }
    }
    if (!proto && edge && allowed(findNode(edge[0]).type, t) && allowed(t, findNode(edge[1]).type))
      add(t, null, edge);
    else add(t, point(e.clientX, e.clientY));
  } else if (node) {
    if (!moved) {
      select(n);
      return;
    }
    const pos = position(
      n.x + ((e.clientX - x) / W() / zoom) * 100,
      n.y + ((e.clientY - y) / H() / zoom) * 100,
      n.id
    );
    if (pos) {
      checkpoint();
      Object.assign(n, pos);
      if (proto) persistProject();
      else save('graph' + levelId, graph);
    }
    rebuild();
  } else if (!moved) {
    if (wire) edgeDialog(+wire.dataset.a, +wire.dataset.b);
    else setMode(null);
  }
});
window.addEventListener('pointercancel', () => {
  drag = null;
  $('ghost')?.remove();
  rebuild();
});
document.addEventListener('click', (e) => {
  if (e.detail !== 0) return;
  const n = e.target.closest('.node'),
    t = e.target.closest('.tile');
  if (n) select(findNode(+n.dataset.id));
  if (t) place(t.dataset.type);
});
window.addEventListener('keydown', (e) => {
  if ($('modal').open) return;
  if (e.key === 'Escape') setMode(null);
  if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !e.target.matches('textarea,input')) {
    e.preventDefault();
    $('undo').click();
  }
  if (!proto && e.code === 'Space' && e.target === document.body) {
    e.preventDefault();
    $('play').click();
  }
});
initialize(0);
new ResizeObserver(() => {
  space($('space'));
  rebuild();
}).observe($('map'));
