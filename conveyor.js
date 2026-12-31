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
  const machineName = (n, i) => 'DB' + pad(n.id) + '-M' + pad(i + 1);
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
        const rate = f ? fmt(f.rate) + ' RPS' : proto ? 'JSON 请求' : fmt(report?.rps || 0) + ' RPS';
        const risk = crowd.rows.some((row) => row.streak > 0);
        label.innerHTML =
          rate +
          (crowd.initial
            ? '<span class="people ' +
              (risk ? 'atRisk' : '') +
              '">' +
              fmt(crowd.active) +
              ' 人' +
              (crowd.lost ? ' · −' + fmt(crowd.lost) : risk ? ' · 风险' : '') +
              '</span>'
            : '');
        b.title = crowd.initial ? '点击查看各客户端的失败率与流失' : '发起请求';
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
      const badge = b.querySelector('.hostCount');
      if (badge) badge.textContent = '×' + trafficModel.sizeOf(n);
      b.title = (n.alias || parts[n.type][0]) + ' · ' + trafficModel.sizeOf(n) + ' 台机器 · 点击管理';
      b.classList.toggle('hotspot', hot);
      b.querySelector('.heatFlag')?.remove();
      if (hot) {
        const caption = (stat.skew >= 1.8 ? '热点' : '过载') + ' · M' + pad(stat.peak + 1);
        b.insertAdjacentHTML('beforeend', '<span class="heatFlag">' + caption + '</span>');
        b.title = caption + ' · 点击查看全部机器和热键';
      }
      if (f) {
        const v = stat?.load || 0;
        b.querySelector('.percent-badge').textContent = f.effects.some(
          (t) => t.id === id && t.kind === 'partition'
        )
          ? '分区'
          : pct(v);
        const bar = b.querySelector('.load b');
        bar.style.width = Math.min(100, v * 100) + '%';
        bar.style.background = loadColor(v);
        b.classList.toggle(
          'down',
          f.effects.some((t) => t.id === id && t.kind === 'partition') ||
            !!(replay.result.config.current && n.offline)
        );
        if (stat?.machines && !hot) b.title = '点击查看机器和热键';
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
        (line ? '请求 ' + fmt(line.total) + ' / 秒 · 返回 ' + fmt(line.returned) + ' / 秒 · ' : '') +
        '点击编辑连线';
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
    const selected = batch.slice(-8);
    const longest = Math.max(...selected.map((e) => e.traces.filter((t) => t.id != null).length));
    const ms = Math.max(38, Math.min(540, 4900 / (2 * longest + 2)));
    selected.forEach((e, i) => {
      let at = clock + i * 220;
      const key = '0-' + e.api,
        write = !/^(GET|HEAD) /.test(e.path);
      sequence.push({ key, write, at, ms });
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
      for (const call of e.traces.filter((t) => t.id != null)) {
        if (call.local) continue;
        if (!call.origin) finishLoad();
        at += ms;
        sequence.push({
          key: call.from + '-' + call.id,
          at,
          ms,
          write: writeOp(call.op),
          fail: call.noReply,
        });
        if (call.loader && !call.hit && !call.error) pending = call;
        else if (!call.noReply) {
          at += ms;
          sequence.push({ key: call.from + '-' + call.id, at, ms, back: true, fail: !!call.error });
        }
      }
      finishLoad();
      sequence.push({ key, at: at + ms, ms, write, back: true, fail: e.out.status >= 400 });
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
      return toast('拓扑或代码已更改，请重新执行压测');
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
      ' RPS</b>　成功 ' +
      metric(f.success) +
      '%　<span class="' +
      (conditions ? 'yellow' : 'green') +
      '">' +
      (conditions || '无故障') +
      '</span></div><div class="deckNav"><button id="deckPause">' +
      (replay.paused ? (f.index === 5 ? '重播' : '继续') : '暂停') +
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
      '<button id="deckReport">报告</button><button id="deckExit">退出</button></div>';
    const panel = $('replayPanel'),
      phase = replay.result.phases[f.index];
    const dbs = graph.nodes.filter((n) => f.stats[n.id]?.machines);
    panel.innerHTML = `<div class="row"><h2>压测回放 · ${f.index}s</h2><small>隔离副本</small></div>
   <div class="beltMetrics"><span>P95<b>${metric(phase.p95)} ms</b></span><span>超时<b class="${
      phase.timeOut ? 'red' : ''
    }">${fmt(phase.timeOut)}</b></span><span>留存<b>${pct(
      f.clients.active / f.clients.initial
    )}</b></span></div>
   <button id="showClients">客户端流失<strong>${fmt(f.clients.lost)} 人　›</strong></button>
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
         ' 台<strong class="' +
         (stat.hotspot ? 'red' : '') +
         '">M' +
         pad(stat.peak + 1) +
         '　' +
         pct(stat.load) +
         '　›</strong></button>'
       );
     })
     .join('')}
   <p>本秒估算 · 请求 / 返回</p>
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
   <p>点击画布上的用户或组件查看详情。发送新请求会退出回放。</p>`;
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
    quick.textContent = '采样中…';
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
      quick.textContent = '▶ 热键演练';
    }
  };
  function clients() {
    const pop = population();
    const rows = pop.rows.slice().sort((a, b) => a.active - b.active || b.failure - a.failure);
    const unit = proto && !replay ? '批' : '秒';
    arenaPage(
      '客户端留存',
      `<div class="labmetrics">${card('初始用户', fmt(pop.initial), '每组 1,000 人')}${card(
        '活跃用户',
        fmt(pop.active),
        '留存 ' + pct(pop.active / pop.initial)
      )}${card('累计流失', fmt(pop.lost), '本' + unit + '流失 ' + fmt(pop.delta))}${card(
        '高失败率',
        rows.filter((r) => r.streak > 0).length + ' 组',
        '失败率 ≥ 20%'
      )}</div>
   ${tableHTML(
     ['客户端', '请求 / ' + unit, '失败率', '连续高失败', '活跃人数', '累计流失', '最近 20 ' + unit],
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
               ' 失败 · 流失 ' +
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
   <p>每个客户端独立计算。连续 3 ${unit}失败率达到 20% 后，每${unit}流失人数为活跃人数 × 失败率 × 10%，四舍五入。恢复后立即停止流失，已离开的用户本轮不回流。</p>
   <p>${
     proto
       ? (replay
           ? '回放按压测超时和错误响应估算流失。压测固定原始速率，拖动时间线不会重复扣除人数。'
           : '每次发送算一批，统计 5xx 和 429。切换项目重新开始。') +
         ' 以 client_id、clientId、client_key 或 tenant_id 分组，缺省为 Web。'
       : '四组模拟客户端按样本序号轮流分配。只统计正常请求，异常流量不参与。流失按比例减少后续实际请求量，每场挑战重新开始。'
   }</p>
   <div class="studiofoot"><span>教学模型 · 合成用户</span>${action('userBack', '返回画布', true)}</div>`
    );
    $('userBack').onclick = closeDialog;
  }
  function machines(view, node, stat, onKey) {
    const list = stat.machines;
    const sql = !!onKey;
    const peak = stat.peak;
    view.innerHTML = `<div class="fleetHead"><div><b>${esc(node.alias || parts[node.type][0])} #${
      node.id
    } · ${list.length} 台机器</b><p>${
      sql
        ? '一个分区对应一台机器。' +
          (stat.fanout > 1 ? '当前查询广播至所有分区。' : '当前查询按分区键定向路由。')
        : '压测模拟 · 业务键哈希路由。底层仍共用 SQLite。'
    }</p></div><button id="focusPeak">定位最忙机器 ↘</button></div>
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
          ' 读 · ' +
          fmt(m.writes) +
          ' 写 / s</small></button>'
        );
      })
      .join('')}</div>
    <div id="machineDetail"></div>
    <div class="notes">红色表示负载达到 95%，或负载至少 65% 且达到集群平均的 1.8 倍。负载按所需处理时间与可用容量之比计算，可超过 100%。</div>`;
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
      ? '本阶段没有请求到达这台机器。'
      : stat.fanout > 1
      ? '读取在多个分区重复执行。检查 WHERE 中的业务键与分区函数是否匹配。'
      : share > 0.5
      ? '单键占比过高。尝试请求合并、热点缓存或拆分写入。单纯增加分区无法拆散一个键。'
      : stat.avg >= 0.95
      ? '多台机器同时接近饱和。检查索引、批量写入和整体并发。'
      : '对比各机器的读写比例和热键分布，检查路由是否均衡。';
    detail.innerHTML =
      '<h3>' +
      machineName(node, i) +
      ' · P' +
      pad(i) +
      '　' +
      (stat.avg ? metric(m.load / stat.avg) : 0) +
      ' × 集群均值</h3>' +
      '<div class="labmetrics">' +
      card(
        '负载',
        '<span style="color:' + loadColor(m.load) + '">' + pct(m.load) + '</span>',
        '平均 ' + pct(stat.avg)
      ) +
      card('平均排队', metric(m.wait / Math.max(rate, 0.0001)) + ' ms', '模型估算') +
      card('失败 / 秒', metric(m.errors), '含本机超时或过载') +
      card('首键负载占比', pct(share), entries.length + ' 个访问键') +
      '</div><p>' +
      hint +
      '</p>' +
      (rate
        ? '<b>热键 · 按负载排序</b>' +
          tableHTML(
            ['业务键', '读取 / s', '写入 / s', '本机负载占比'],
            entries
              .slice(0, 10)
              .map((v, k) => [
                '<button class="blue" data-hotkey="' + k + '">' + esc(v.key) + ' ↗</button>',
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
              ' · 本秒代码样本</h3>' +
              samples
                .map(
                  (s, j) =>
                    '<details ' +
                    (!j ? 'open' : '') +
                    '><summary>' +
                    esc(trafficModel.client(s.step.input)) +
                    '　' +
                    esc(s.step.path) +
                    ' · 模型成功 ' +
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
                        '\n样本状态 ' +
                        s.out.status +
                        '，未计排队'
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
      toast('请等待当前请求完成');
      return true;
    }
    serverFleet(node, replay, showShard);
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
  return { layout, render, send, reset, exit, inspect, machines, start, revision, resume };
})();
