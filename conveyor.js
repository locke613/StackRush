'use strict';
// The map reads the same operation counters as the benchmark and challenge.
// Layout is sampled once on resize/drag, not from the SVG on every frame.
window.belts = (() => {
  const NS = 'http://www.w3.org/2000/svg';
  const deck = $('flowDeck'),
    quick = $('quickFlow');
  let rails = [],
    replay = null,
    manual = trafficModel.audience([]),
    sequence = [],
    clock = 0,
    lastTime = 0;
  const active = () => replay?.frames[replay.index];
  const population = () => active()?.clients ?? trafficModel.snapshot(proto ? manual : waveAudience);
  const machineName = (n, i) =>
    (n.type === 'spanner' ? 'SPANNER' : ['redis', 'cache'].includes(n.type) ? 'REDIS' : 'DB') +
    pad(n.id) +
    '-' +
    machineLabel(n, i);
  const writeOp = trafficModel.isWrite;
  function layout() {
    rails = Array.from(document.querySelectorAll('[data-edge]'), (g) => {
      const path = g.querySelector('.railBed'),
        length = path.getTotalLength();
      const inset = Math.min(size * 0.45, length * 0.34),
        span = length - 2 * inset;
      function coordinates(line, reverse) {
        const length = line.getTotalLength(),
          offset = Math.min(size * 0.45, length * 0.34);
        const dist = length - 2 * offset;
        const points = Array.from({ length: Math.max(3, Math.ceil(dist / 2)) }, (_, i) => {
          const pt = line.getPointAtLength(offset + Math.min(dist, i * 2));
          return 'translate(' + Math.round(pt.x) + ' ' + Math.round(pt.y) + ')';
        });
        const at = offset + dist * (reverse ? 0.12 : 0.88);
        const tip = line.getPointAtLength(at),
          tail = line.getPointAtLength(at + (reverse ? 3 : -3));
        g.querySelector(reverse ? '.reverse' : '.laneArrow').setAttribute(
          'transform',
          'translate(' +
            tip.x +
            ' ' +
            tip.y +
            ') rotate(' +
            (Math.atan2(tip.y - tail.y, tip.x - tail.x) * 180) / Math.PI +
            ')'
        );
        return points;
      }
      const points = coordinates(path, false),
        back = coordinates(g.querySelector('.replyBed'), true);
      return {
        key: g.dataset.edge,
        to: +g.dataset.edge.split('-')[1],
        g,
        points,
        back,
        replyTicks: g.querySelector('.replyTicks'),
        span,
        layer: g.querySelector('.cargo'),
        slats: g.querySelector('.railSlats'),
        boxes: [],
      };
    });
    render();
  }
  function parcel(rail, i, t, kind, fall = 0) {
    let el = rail.boxes[i];
    if (!el) {
      el = document.createElementNS(NS, 'g');
      el.innerHTML =
        '<path fill="#090c20" d="M-9 -7H-6V-10H8V-8H11V6H8V9H-8V7H-10V-6Z"/><path fill="var(--front)" d="M-8 -4H5V7H-8Z"/><path fill="var(--lid)" d="M-8 -5L-5 -8H9L5 -4H-8Z"/><path fill="var(--side)" d="M5 -4L9 -8V4L5 7Z"/><path fill="#fff6d7" d="M-3 -4L0 -8H3L0 -4V0H-3Z"/><path fill="#12172f" d="M-6 3H-2V5H-6Z"/><path class="cross" fill="#fff" d="M-5 -2H-3V0H-1V-2H1V0H-1V2H1V4H-1V2H-3V4H-5V2H-3V0H-5Z"/>';
      el.innerHTML +=
        '<g class="envelope"><rect x="-9" y="-7" width="18" height="14" rx="2" fill="#0b182b"/><rect x="-7" y="-5" width="14" height="10" fill="var(--response)"/><path d="M-7 -4L0 1L7 -4" fill="none" stroke="#105767" stroke-width="2"/><path d="M-6 -5H6L0 -1Z" fill="#effffe"/></g>';
      rail.layer.append(el);
      rail.boxes.push(el);
    }
    const cls = 'parcel ' + kind;
    if (el.getAttribute('class') !== cls) el.setAttribute('class', cls);
    el.style.display = '';
    const points = kind.startsWith('reply') ? rail.back : rail.points;
    const point = points[Math.round(Math.min(1, Math.max(t, 0)) * (points.length - 1))];
    const scale = Math.max(0.63, Math.min(1.18, size / 118));
    el.setAttribute(
      'transform',
      point + ' translate(0 ' + Math.round(-4 + fall * 25) + ') scale(' + scale * (1 - fall * 0.8) + ')'
    );
  }
  function render() {
    window.economy?.refresh();
    const f = active(),
      s = proto ? f : report;
    const crowd = population();
    $('map').classList.toggle('replaying', !!f);
    quick.hidden = !proto || !!replay;
    deck.hidden = !replay;
    $('replayPanel').hidden = !replay;
    for (const b of document.querySelectorAll('.node')) {
      const id = +b.dataset.id,
        n = findNode(id),
        stat = s?.stats[id];
      if (!n) continue;
      if (!id) {
        const label = b.querySelector('.userload');
        const rate = f ? fmt(f.rate) + ' RPS' : proto ? ui.jsonRequest : fmt(report?.rps || 0) + ' RPS';
        const risk = crowd.rows.some((row) => row.streak > 0);
        label.innerHTML =
          rate +
          (crowd.initial
            ? '<span class="people ' +
              (risk ? 'atRisk' : '') +
              '">' +
              fmt(crowd.active) +
              ` ${ui.users}` +
              (crowd.lost ? ' · −' + fmt(crowd.lost) : risk ? ` ${ui.risk}` : '') +
              '</span>'
            : '');
        b.title = crowd.initial ? ui.viewFailureRateAndChurnBy : ui.sendRequest3;
        b.classList.toggle('losing', risk);
        const stamp = [proto ? 'proto' : 'game', f?.index ?? tick, crowd.lost].join('-');
        if (crowd.delta && b.dataset.loss !== stamp && motion) {
          b.dataset.loss = stamp;
          const trail = document.createElement('span');
          trail.className = 'leaving';
          trail.innerHTML = '<i></i><i></i><i></i>−' + fmt(crowd.delta);
          b.append(trail);
          setTimeout(() => trail.remove(), 1500);
        }
        continue;
      }
      const hot = !!stat?.hotspot;
      const count = trafficModel.sizeOf(n);
      const lb = proto && n.type === 'api' && balancerModel.ingress(graph, id);
      const excluded = lb?.config?.down.filter((i) => i < count).map((i) => machineLabel(n, i));
      const offline = n.cluster
        ? n.cluster.members.flatMap((member, i) =>
            (f ? stat?.machines?.[i]?.down : n.offline || member.down) ? [machineLabel(n, i)] : []
          )
        : excluded || [];
      const status = excluded ? ui.lbExcluded : ui.mcOffline;
      const badge = b.querySelector('.hostCount');
      if (badge) badge.textContent = '×' + count + (offline.length ? ' · ' + offline.length + '↓' : '');
      b.title = (n.alias || parts[n.type][0]) + ' · ' + count + ` ${ui.serversManage}`;
      b.classList.toggle('hotspot', hot);
      b.querySelector('.heatFlag')?.remove();
      if (hot || offline.length) {
        const caption = hot
          ? (stat.skew >= 1.8 ? ui.hotspot : ui.overload) + ' · ' + machineLabel(n, stat.peak)
          : (offline.length === 1 ? offline[0] : offline.length + '/' + count) + ' · ' + status;
        b.insertAdjacentHTML('beforeend', '<span class="heatFlag">' + caption + '</span>');
        if (hot) b.title = caption + ` ${ui.viewAllServersAndHotKeys}`;
        if (offline.length) b.title += ' · ' + status + ' ' + offline.join(', ');
      }
      if (n.cluster || excluded) {
        b.classList.toggle('down', offline.length === count);
        b.setAttribute('aria-label', b.title);
      }
      if (f) {
        const v = stat?.load || 0;
        b.querySelector('.percent-badge').textContent = f.effects.some(
          (t) => t.id === id && t.kind === 'partition'
        )
          ? ui.partition
          : pct(v);
        const bar = b.querySelector('.load b');
        bar.style.width = Math.min(100, v * 100) + '%';
        bar.style.background = loadColor(v);
        if (!n.cluster && !excluded)
          b.classList.toggle(
            'down',
            f.effects.some((t) => t.id === id && t.kind === 'partition') ||
              !!((n.type === 'lb' || replay.result.config.current) && n.offline)
          );
        if (stat?.machines && !hot && !offline.length) b.title = ui.viewServersAndHotKeys;
      }
      if (proto && n.type === 'lb') {
        b.title = (n.offline ? ui.lbOffline : ui.lbConfigure) + ' · ' + lbStrategyName(n.balancer.strategy);
        b.setAttribute('aria-label', b.title);
      }
    }
    for (const rail of rails) {
      const line = s?.lines[rail.key],
        stat = s?.stats[rail.to];
      rail.line = line;
      rail.load = stat?.load || 0;
      rail.drop = line?.total ? Math.max(0, 1 - line.returned / line.total) : 0;
      rail.g.classList.toggle('jam', rail.load > 0.95);
      if (f) rail.g.style.opacity = line ? 1 : 0.28;
      rail.g.querySelector('title').textContent =
        (line
          ? `${ui.requests2} ` +
            fmt(line.total) +
            ` ${ui.sResponse} ` +
            fmt(line.returned) +
            ` ${ui.sec} `
          : '') + ui.clickToEditConnection;
      if (!motion || (!line && !sequence.length))
        rail.boxes.forEach((el) => (el.style.display = 'none'));
    }
    if (replay) paintDeck();
    paint();
  }
  function paint() {
    for (const rail of rails) {
      let used = 0;
      const line = rail.line;
      if (motion && line?.total) {
        const dy = Math.min(1, rail.load);
        const spacing = Math.max(17, Math.min(28, size * 0.21));
        const max = Math.max(1, Math.floor(rail.span / spacing));
        const count = Math.min(
          max,
          Math.max(
            1,
            Math.round((rail.span * (0.14 + 0.86 * Math.sqrt(Math.min(1, line.total / 6000)))) / spacing)
          )
        );
        const shift = clock * (1 - dy * 0.37) * 0.115;
        rail.slats.setAttribute('stroke-dashoffset', -Math.floor(shift % 12));
        const travel = shift / Math.max(rail.span, 70);
        for (let i = 0; i < count; i++) {
          const pos = travel + i / count;
          const step = i - Math.floor(pos) * count;
          const sample = (n) => (((n * 0.61803399) % 1) + 1) % 1;
          let t = pos % 1;
          // Compress spacing upstream of a saturated destination.
          if (rail.load > 0.95) t = 1 - Math.pow(1 - t, 1.35);
          const failed = sample(step + 1.3) < rail.drop && t > 0.63;
          const kind = failed ? 'bad' : sample(step + 7) < line.writes / line.total ? 'write' : 'read';
          parcel(rail, used++, t, kind, failed ? Math.max(0, (t - 0.87) / 0.13) : 0);
        }
        // Count delivered replies, including explicit errors, but not lost ACKs or timeouts.
        rail.replyTicks.setAttribute('stroke-dashoffset', Math.floor((clock * 0.14) % 14));
        if (line.returned > 1e-6) {
          const replies = Math.max(1, Math.round(((count * line.returned) / line.total) * 0.73));
          const travel = (clock * 0.137) / Math.max(rail.span, 70) + 0.24;
          for (let i = 0; i < replies; i++) {
            const pos = travel + i / replies;
            const failed =
              ((((i - Math.floor(pos) * replies + 0.71) * 0.61803399) % 1) + 1) % 1 <
              line.rejected / line.returned;
            parcel(rail, used++, 1 - (pos % 1), failed ? 'reply bad' : 'reply');
          }
        }
      } else if (motion && proto && !replay) {
        for (const event of sequence) {
          if (event.key !== rail.key) continue;
          const t = (clock - event.at) / event.ms;
          if (t < 0 || t > 1) continue;
          parcel(
            rail,
            used++,
            event.back ? 1 - t : t,
            event.back
              ? event.fail
                ? 'reply bad'
                : 'reply'
              : event.fail && t > 0.6
              ? 'bad'
              : event.write
              ? 'write'
              : 'read',
            !event.back && event.fail ? Math.max(0, (t - 0.85) / 0.15) : 0
          );
        }
      }
      for (let j = used; j < rail.boxes.length; j++) rail.boxes[j].style.display = 'none';
    }
  }
  function animate(now) {
    requestAnimationFrame(animate);
    if (now - lastTime < 30) return;
    const dt = Math.min(90, now - lastTime);
    lastTime = now;
    if (document.hidden || $('modal').open || (!proto && tick && !playing) || replay?.paused) return;
    if (replay) {
      replay.elapsed += dt;
      if (replay.elapsed > 2400) {
        replay.elapsed = 0;
        if (replay.index < 5) {
          replay.index++;
          render();
        } else {
          replay.paused = true;
          paintDeck();
          return;
        }
      }
    }
    if (!motion || (proto && !replay && !sequence.length)) return;
    clock += dt * (proto ? 1 : Math.sqrt(speed));
    sequence = sequence.filter((e) => clock < e.at + e.ms);
    paint();
  }
  function send(batch) {
    exit();
    const samples = batch.map((e) => ({
      name: trafficModel.client(e.input),
      total: 1,
      ok: +(e.out.status < 500 && e.out.status !== 429),
    }));
    trafficModel.advance(manual, samples);
    sequence = [];
    if (!motion) return;
    // Bound the animation duration on long batches. Preserve call order and the final request.
    const selected = batch.slice(-8).map((e) => {
      const { lb, workerIndex } = e.out;
      const hops = ['0-' + (lb?.id ?? e.api)];
      if (lb && workerIndex != null) hops.push(lb.id + '-' + e.api);
      return { e, hops, calls: e.traces.filter((t) => t.id != null) };
    });
    const longest = Math.max(...selected.map(({ hops, calls }) => calls.length + hops.length));
    const ms = Math.max(38, Math.min(540, 4900 / (2 * longest)));
    selected.forEach(({ e, hops, calls }, i) => {
      let at = clock + i * 220;
      const write = !/^(GET|HEAD) /.test(e.path);
      hops.forEach((key, j) => sequence.push({ key, write, at: at + j * ms, ms }));
      at += (hops.length - 1) * ms;
      let pending;
      function finishLoad() {
        if (!pending) return;
        at += ms;
        sequence.push({
          key: pending.from + '-' + pending.id,
          at,
          ms,
          back: true,
          fail: !!pending.loaderError,
        });
        pending = null;
      }
      for (const call of calls) {
        if (call.local) continue;
        if (!call.origin) finishLoad();
        at += ms;
        sequence.push({
          key: call.from + '-' + call.id,
          at,
          ms,
          write: call.write ?? writeOp(call.op),
          fail: call.noReply,
        });
        if (call.loader && !call.hit && !call.error) pending = call;
        else if (!call.noReply) {
          at += ms;
          sequence.push({ key: call.from + '-' + call.id, at, ms, back: true, fail: !!call.error });
        }
      }
      finishLoad();
      for (const key of hops.reverse()) {
        at += ms;
        sequence.push({ key, at, ms, write, back: true, fail: e.out.status >= 400 });
      }
    });
  }
  function reset() {
    manual = trafficModel.audience([]);
    exit();
  }
  function exit() {
    sequence = [];
    if (!replay) return;
    replay = null;
    deck.hidden = true;
    if (proto) protoReadings();
  }
  function start(result) {
    if (result.owner !== ident() || result.revision !== revision())
      return toast(ui.topologyOrCodeChangedRunThe);
    closeDialog();
    sequence = [];
    window.economy?.benchmark(result);
    replay = { result, frames: trafficModel.replay(result), index: 0, paused: false, elapsed: 0 };
    for (const f of replay.frames) f.effects = result.samples[f.index * 6].step.effects;
    render();
  }
  function revision() {
    return stableHash(
      JSON.stringify([
        graph.nodes.map(({ x, y, ...rest }) => rest),
        graph.edges,
        graph.routes,
        graph.library,
        graph.libraries,
      ])
    );
  }
  function paintDeck() {
    const f = active();
    const conditions = f.effects
      .map((t) => esc((findNode(t.id)?.alias || '') + ' ' + faults[t.kind]))
      .join(' · ');
    deck.innerHTML =
      '<div class="deckTitle"><b>' +
      fmt(f.rate) +
      ` RPS</b>　${ui.success3} ` +
      metric(f.success) +
      '%　<span class="' +
      (conditions ? 'yellow' : 'green') +
      '">' +
      (conditions || ui.noFault) +
      '</span></div><div class="deckNav"><button id="deckPause">' +
      (replay.paused ? (f.index === 5 ? ui.replay2 : ui.resume2) : ui.pause2) +
      '</button>' +
      replay.frames
        .map(
          (p, i) =>
            '<button data-second="' +
            i +
            '" class="' +
            (i === f.index ? 'active' : '') +
            (p.success < 95 ? ' trouble' : '') +
            '">' +
            i +
            's</button>'
        )
        .join('') +
      `<button id="deckReport">${ui.report}</button><button id="deckExit">${ui.exit}</button></div>`;
    const panel = $('replayPanel'),
      phase = replay.result.phases[f.index];
    const dbs = graph.nodes.filter((n) => f.stats[n.id]?.machines);
    panel.innerHTML = `<div class="row"><h2>${ui.loadTestReplay} ${f.index}s</h2><small>${
      ui.isolatedCopy
    }</small></div>
   <div class="beltMetrics"><span>P95<b>${metric(phase.p95)} ms</b></span><span>${ui.timeout}<b class="${
      phase.timeOut ? 'red' : ''
    }">${fmt(phase.timeOut)}</b></span><span>${ui.retained}<b>${pct(
      f.clients.active / f.clients.initial
    )}</b></span></div>
   <button id="showClients">${ui.clientChurn}<strong>${fmt(f.clients.lost)} ${
      ui.users3
    }</strong></button>
   ${dbs
     .map((n) => {
       const stat = f.stats[n.id];
       return (
         '<button data-fleet="' +
         n.id +
         '">' +
         esc(n.alias || parts[n.type][0]) +
         ' · ' +
         stat.machines.length +
         ` ${ui.servers5}<strong class="` +
         (stat.hotspot ? 'red' : '') +
         '">' +
         machineLabel(n, stat.peak) +
         '　' +
         pct(stat.load) +
         '　›</strong></button>'
       );
     })
     .join('')}
   <p>${ui.estimateForThisSecondRequestsResponses}</p>
   ${Object.entries(f.lines)
     .map(([id, row]) => {
       const [a, b] = id.split('-').map(Number),
         name = (n) => esc(findNode(n).alias || parts[findNode(n).type][0]);
       return (
         '<div class="row"><span>' +
         name(a) +
         ' → ' +
         name(b) +
         '</span><b>' +
         fmt(row.total) +
         ' / ' +
         fmt(row.returned) +
         '</b></div>'
       );
     })
     .join('')}
   <p>${ui.clickUsersOrComponentsOnThe}</p>`;
    $('showClients').onclick = clients;
    panel
      .querySelectorAll('[data-fleet]')
      .forEach((b) => (b.onclick = () => inspect(findNode(+b.dataset.fleet))));
    $('deckPause').onclick = () => {
      if (replay.paused && f.index === 5) {
        replay.index = 0;
        replay.elapsed = 0;
      }
      replay.paused = !replay.paused;
      render();
    };
    deck.querySelectorAll('[data-second]').forEach(
      (b) =>
        (b.onclick = () => {
          replay.paused = true;
          replay.index = +b.dataset.second;
          replay.elapsed = 0;
          render();
        })
    );
    $('deckReport').onclick = () => benchmarkReport(replay.result);
    $('deckExit').onclick = exit;
  }
  quick.onclick = async () => {
    if (processing) return;
    const cache = servicesFor().find((s) => s.connected && s.kind === 'redis');
    const cfg = {
      ...defaultBench(),
      shape: 'same',
      rps: 9000,
      fault: cache ? 'partition' : 'none',
      target: cache?.id,
      begin: 1,
      end: 5,
    };
    quick.disabled = true;
    quick.textContent = ui.sampling;
    try {
      const r = endpoint();
      const setup = cache && r.method === 'GET' ? prepareStep(graph, r, reqList(r.input, 1)[0]) : null;
      const result = await runBenchmark(cfg, setup);
      (arenaStats[ident()] ||= {}).last = result;
      start(result);
    } catch (e) {
      toast(e.message);
    } finally {
      quick.disabled = false;
      quick.textContent = ui.hotKeyDrill;
    }
  };
  function clients() {
    const pop = population();
    const rows = pop.rows.slice().sort((a, b) => a.active - b.active || b.failure - a.failure);
    const unit = proto && !replay ? ui.batch : ui.s;
    arenaPage(
      ui.clientRetention,
      `<div class="labmetrics">${card(
        ui.initialUsers,
        fmt(pop.initial),
        ui.label1000UsersPerGroup
      )}${card(
        ui.activeUsers,
        fmt(pop.active),
        `${ui.retained} ` + pct(pop.active / pop.initial)
      )}${card(
        ui.cumulativeChurn,
        fmt(pop.lost),
        (unit === ui.s ? ui.currentSecond : ui.current + unit) + ` · ${ui.lost} ` + fmt(pop.delta)
      )}${card(
        ui.highFailureRate,
        rows.filter((r) => r.streak > 0).length + ` ${ui.group}`,
        ui.failureRate20
      )}</div>
   ${tableHTML(
     [
       ui.client,
       `${ui.request} ` + unit,
       ui.failureRate,
       ui.failureStreak,
       ui.activeUsers2,
       ui.cumulativeChurn,
       `${ui.last20} ` + unit,
     ],
     rows.map((row) => [
       esc(row.name),
       fmt(row.rate),
       '<span class="' + (row.streak ? 'red' : 'green') + '">' + pct(row.failure) + '</span>',
       row.streak + ' ' + unit,
       fmt(row.active),
       fmt(1000 - row.active),
       '<span class="churnTrend">' +
         row.history
           .map(
             (h) =>
               '<i title="' +
               pct(h.failure) +
               ` ${ui.failedChurned} ` +
               h.lost +
               '" style="height:' +
               Math.max(3, 24 * h.failure) +
               'px;background:' +
               (h.failure >= 0.2 ? '#ff7284' : 'var(--mint)') +
               '"></i>'
           )
           .join('') +
         '</span>',
     ])
   )}
   <p>${ui.eachClientGroupStartsLosingUsers} ${unit}${ui.isTheSamplingUnitAtA}${unit}${
        ui.losesActiveUsersFailureRate10
      }</p>
   <p>${
     proto
       ? (replay ? ui.replayEstimatesChurnBasedOnLoad : ui.eachSendCountsAsABatch) +
         ` ${ui.groupByClientIdClientidClient}`
       : ui.fourSimulatedClientsAreAssignedSequentially
   }</p>
   <div class="studiofoot"><span>${ui.teachingModelSyntheticUsers}</span>${action(
        'userBack',
        ui.backToCanvas2,
        true
      )}</div>`
    );
    $('userBack').onclick = closeDialog;
  }
  function machines(view, node, stat, onKey) {
    const list = stat.machines;
    const sql = !!onKey;
    const peak = stat.peak;
    view.innerHTML = `<div class="fleetHead"><div><b>${esc(node.alias || parts[node.type][0])} #${
      node.id
    } · ${list.length} ${list.length === 1 ? ui.singleServer : ui.servers2}</b><p>${
      sql
        ? ui.onePartitionMapsToOneServer +
          (stat.fanout > 1 ? ui.theCurrentQueryIsBroadcastTo : ui.theCurrentQueryIsRoutedDirectly)
        : ui.loadTestSimulationBusinessKeyHash
    }</p></div><button id="focusPeak">${ui.locateBusiestServer}</button></div>
    <div class="fleetGrid">${list
      .map((m, i) => {
        const hot = m.load >= 0.95 || (m.load >= 0.65 && m.load >= 1.8 * stat.avg);
        return (
          '<button data-machine="' +
          i +
          '" class="' +
          (hot ? 'hot' : '') +
          '"><div><i></i><b>' +
          machineName(node, i) +
          '</b><strong>' +
          pct(m.load) +
          '</strong></div>' +
          rectBar(m.load, hot ? '#ff607b' : loadColor(m.load)) +
          '<small>' +
          fmt(m.reads) +
          ` ${ui.read3} ` +
          fmt(m.writes) +
          ` ${ui.writesS}</small></button>`
        );
      })
      .join('')}</div>
    <div id="machineDetail"></div>
    <div class="notes">${ui.redIndicatesLoadReaching95Or}</div>`;
    function choose(i) {
      view
        .querySelectorAll('[data-machine]')
        .forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.machine === i)));
      showShard(node, stat, i, onKey);
    }
    view
      .querySelectorAll('[data-machine]')
      .forEach((b) => (b.onclick = () => choose(+b.dataset.machine)));
    $('focusPeak').onclick = () => {
      choose(peak);
      view.querySelector('[data-machine="' + peak + '"]').scrollIntoView({ block: 'nearest' });
    };
    choose(peak);
  }
  function showShard(node, stat, i, onKey) {
    const list = stat.machines;
    const m = list[i],
      rate = m.reads + m.writes;
    const entries = [...m.keys.values()].sort((a, b) => b.work - a.work);
    const top = entries[0],
      share = top ? top.work / m.work : 0;
    const detail = $('machineDetail');
    const hint = !rate
      ? ui.noRequestsHaveArrivedAtThis
      : stat.fanout > 1
      ? ui.readOperationsAreExecutedRedundantlyAcross
      : share > 0.5
      ? ui.singleKeySkewIsTooHigh
      : stat.avg >= 0.95
      ? ui.multipleServersAreSimultaneouslyApproachingSaturation
      : ui.compareReadWriteRatiosAndHot;
    detail.innerHTML =
      '<h3>' +
      machineName(node, i) +
      ' · ' +
      (node.cluster ? memberRole(node.cluster.members[i]) : 'P' + pad(i)) +
      '　' +
      (stat.avg ? metric(m.load / stat.avg) : 0) +
      ` ${ui.clusterAverage}</h3>` +
      '<div class="labmetrics">' +
      card(
        ui.load,
        '<span style="color:' + loadColor(m.load) + '">' + pct(m.load) + '</span>',
        `${ui.average} ` + pct(stat.avg)
      ) +
      card(ui.avgQueue, metric(m.wait / Math.max(rate, 0.0001)) + ' ms', ui.modelEstimate) +
      card(ui.failuresS2, metric(m.errors), ui.includesLocalTimeoutOrOverload) +
      card(ui.topKeyShare, pct(share), entries.length + ` ${ui.distinctKeys}`) +
      '</div><p>' +
      hint +
      '</p>' +
      (rate
        ? `<b>${ui.hotKeysSortedByLoad}</b>` +
          tableHTML(
            [ui.businessKeys, ui.readsS, ui.writesS2, ui.serverLoadShare],
            entries
              .slice(0, 10)
              .map((v, k) => [
                ['spanner', 'redis'].includes(node.type) && !replay
                  ? esc(v.key)
                  : '<button class="blue" data-hotkey="' + k + '">' + esc(v.key) + ' ↗</button>',
                metric(v.rate - v.writes),
                metric(v.writes),
                pct(v.work / m.work),
              ])
          )
        : '');
    detail.querySelectorAll('[data-hotkey]').forEach(
      (b) =>
        (b.onclick = () => {
          const key = entries[+b.dataset.hotkey].key;
          if (onKey) return onKey(key);
          const f = active(),
            samples = replay.result.samples.filter(
              (s) =>
                s.step.phase === f.index &&
                s.path.some((op) => op.id === node.id && op.key === key && op.visits)
            );
          $('keySamples')?.remove();
          detail.insertAdjacentHTML(
            'beforeend',
            '<section id="keySamples"><h3>' +
              esc(key) +
              ` ${ui.codeSamplesForThisSecond}</h3>` +
              samples
                .map(
                  (s, j) =>
                    '<details ' +
                    (!j ? 'open' : '') +
                    '><summary>' +
                    esc(trafficModel.client(s.step.input)) +
                    '　' +
                    esc(s.step.path) +
                    ` ${ui.modelSuccess} ` +
                    pct(s.ok / s.requests) +
                    '</summary><pre>' +
                    esc(
                      json(s.step.input).slice(0, 800) +
                        '\n' +
                        s.trace
                          .map(
                            (t) =>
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
                          .join('\n') +
                        `\n${ui.sampleStatus} ` +
                        s.out.status +
                        ui.queueTimeExcluded
                    ) +
                    '</pre></details>'
                )
                .join('') +
              '</section>'
          );
          $('keySamples').scrollIntoView({ block: 'nearest' });
        })
    );
  }

  function inspect(node) {
    if (!node.id && population().initial) {
      clients();
      return true;
    }
    if (!node.id) return false;
    if (processing) {
      toast(ui.pleaseWaitForTheCurrentRequest);
      return true;
    }
    if (proto && node.type === 'lb') openBalancer(node, replay);
    else if (node.type === 'custom' && !replay) protocolEditor(node);
    else if (node.type === 'spanner' && !replay) spannerPanel(node, null, showShard);
    else serverFleet(node, replay, showShard);
    return true;
  }
  function resume(result, index) {
    start(result);
    if (replay) {
      replay.index = index;
      replay.paused = true;
      render();
    }
  }
  layout();
  requestAnimationFrame(animate);
  return { layout, render, send, reset, exit, inspect, machines, start, revision, resume, showShard };
})();
