'use strict';
// The three modes report different evidence: actual local request traces,
// weighted benchmark samples, or per-second challenge summaries.
function manualFleet(node) {
  const records = projectJournal().get(node.id) || [];
  const count = trafficModel.sizeOf(node);
  const api = node.type === 'api';
  const machines = Array.from({ length: count }, (_, i) => {
    const m = trafficModel.machine();
    m.down = !!node.offline || i >= count - (node.failed || 0);
    m.logs = records.filter((r) => r.machine === i);
    const calls = m.logs.filter((r) => (api ? r.op.startsWith('HTTP ') : r.key != null)).slice(-20);
    for (const r of calls) {
      const error = api ? Number(r.op.slice(5)) >= 500 || r.op === 'HTTP 429' : r.level === 'ERROR';
      trafficModel.visit(
        m,
        r.key ?? r.path,
        api ? !/^(GET|HEAD) /.test(r.path) : r.write,
        1,
        r.ms || 0,
        0,
        +error
      );
    }
    m.last = calls.at(-1);
    return m;
  });
  const peak = machines.reduce(
    (best, m, i) =>
      m.errors > machines[best].errors ||
      (m.errors === machines[best].errors && (m.last?.time ?? -1) > (machines[best].last?.time ?? -1))
        ? i
        : best,
    0
  );
  return { machines, peak, avg: 0 };
}
function replayJournal(state, node, which) {
  const rows = [];
  for (const frame of state.frames.slice(0, state.index + 1)) {
    const host = frame.stats[node.id]?.machines[which];
    if (!host) continue;
    if (host.down)
      rows.push({
        machine: which,
        time: frame.index * 1000,
        op: '不可达',
        level: 'ERROR',
        detail: '实例离线或网络分区',
      });
    for (const sample of host.samples.values()) {
      const s = state.result.samples[sample.index];
      const t = sample.call;
      const text = t
        ? (t.origin ? '回源 · ' : t.negative ? '负缓存 · ' : t.fill ? '回填 · ' : '') +
          t.args +
          ' → ' +
          (t.error || t.loaderError || t.value || '')
        : JSON.stringify(s.step.input) + ' → ' + (s.out.error || JSON.stringify(s.out.body));
      rows.push({
        machine: which,
        time: frame.index * 1000,
        path: s.step.path,
        level: sample.errors > 0.0001 ? 'ERROR' : 'INFO',
        op: '样本 ' + pad(sample.index + 1) + ' · ' + (t ? t.name + '.' + t.op : 'HTTP ' + s.out.status),
        detail:
          '分配 ' +
          metric(sample.count) +
          ' · 失败 ' +
          metric(sample.errors) +
          ' · 平均排队 ' +
          metric(sample.wait / sample.count) +
          ' ms\n' +
          text.slice(0, 1000),
      });
    }
  }
  return rows;
}
function serverFleet(node, state, showShard, chosen, message = '') {
  const id = node.id,
    api = node.type === 'api',
    sql = isSql(node.type);
  const current = state?.frames[state.index],
    direct = proto && !state;
  const stat = direct ? manualFleet(node) : current ? current.stats[id] : report.stats[id];
  const count = trafficModel.sizeOf(node),
    list = stat?.machines || Array.from({ length: count }, trafficModel.machine);
  const peak = stat?.peak ?? 0;
  const name = node.alias || parts[node.type][0];
  const prefix = (sql ? 'DB' : node.type.toUpperCase()) + pad(id) + '-M';
  const source = direct
    ? '本页手动请求 · 最近 20 次 / 台'
    : state
    ? '压测回放 · 第 ' + current.index + ' 秒'
    : tick
    ? '流量挑战 · 第 ' + tick + ' 秒'
    : '流量挑战 · 预览';
  const opts = node.type === 'etcd' ? [3, 5, 7] : Array.from({ length: 16 }, (_, i) => i + 1);
  const healthy = list.filter((m) =>
    ['good', 'idle'].includes(trafficModel.health(m, stat?.avg)[0])
  ).length;
  const hint =
    node.type === 'etcd'
      ? '奇数成员 · 多数派确认'
      : sql
      ? proto
        ? '按业务键哈希 · 每台独立排队'
        : '分区函数路由 · 每台一个分区'
      : api
      ? '轮询分配 · 共享接口代码'
      : proto
      ? '按键分配 · 共享组件数据'
      : '按组件总容量模拟分流';
  const display = (m, i) => {
    const [color, label] = trafficModel.health(m, stat?.avg);
    const total = m.reads + m.writes;
    const percent = direct ? (total ? m.errors / total : 0) : m.load;
    return `<button class="rackCard ${color}" data-machine="${i}" aria-pressed="false">
     <span class="rackTitle"><img alt="" src="${sprite(node.type)}"><span><b>${
      prefix + pad(i + 1)
    }</b><small><i></i>${label}</small></span></span>
     <span class="rackValue">${direct ? '失败率' : '负载'}<strong>${
      total ? pct(percent) : '—'
    }</strong></span>
     ${rectBar(percent, 'var(--health)')}
     <span class="rackValue"><small>${
       direct ? fmt(total) + ' 次请求' : fmt(total) + ' RPS'
     }</small><small>${
      m.down
        ? '不可达'
        : direct
        ? m.last
          ? metric(m.last.ms) + ' ms'
          : '待请求'
        : metric(m.errors) + ' 失败/s'
    }</small></span>
   </button>`;
  };
  arenaPage(
    esc(name) + ' · 服务器管理',
    `<div class="fleetPage">
    <div class="rackBar">
     <div><h3>${count} 台机器 <small>${healthy} 正常 · ${
      count - healthy
    } 需关注</small></h3><small>${hint}</small></div>
     <div class="scaleControls"><label for="serverCount">机器数</label><button id="scaleDown" aria-label="减少机器">−</button><select id="serverCount">${selectOpts(
       opts,
       count
     )}</select><button id="scaleUp" aria-label="增加机器">＋</button>${action(
      'scaleApply',
      '应用变更',
      true
    )}</div>
    </div>
    <div class="rackHint" role="status" id="scaleHint"></div>
    <div class="rackList">${list.map(display).join('')}</div>
    <div class="rackSelection"><b id="hostLabel"></b><div class="tabs"><button id="hostLogs">机器日志</button>${
      sql && !direct ? action('hostMetrics', '负载与热键') : ''
    }</div><button id="focusPeak">${direct ? '定位异常 / 最近' : '定位最忙机器'} ↘</button></div>
    <div id="machineDetail"></div>
    <details class="rackRules"><summary>健康状态与容量说明</summary><p>灰色为空闲或离线，绿色为健康，黄色表示负载达到 75%、平均排队超过 50 ms 或存在失败。红色表示失败率达到 20%、负载达到 95% 或出现明显热点。手动请求按每台最近 20 次调用评估失败率，API 统计 5xx 和 429。</p>
    <p>扩缩容保留单机处理能力。压测采用默认规模的资源配置，API 默认三台，SQL 默认四台。服务状态和数据由组件共享。机器数改变分流、排队与月费。etcd 使用独立的多数派规则。</p></details>
    </div><div class="studiofoot"><span>${source}</span>
    ${api && direct ? action('hostSend', '发送当前请求') : ''}
    ${action('fleetBill', '费用明细')}
    ${action('openStore', proto ? (api ? '编辑接口逻辑' : '服务数据与日志') : '组件代码')}
    ${action('backBelts', '返回画布', true)}</div>`
  );
  $('fleetBill').onclick = window.economy.open;
  const info = $('scaleHint'),
    countInput = $('serverCount');
  function sync() {
    const next = +countInput.value;
    $('scaleUp').disabled = next === opts.at(-1);
    $('scaleDown').disabled = next === opts[0];
    $('scaleApply').disabled = next === count;
    info.textContent =
      next === count
        ? message
        : count +
          ' → ' +
          next +
          ' 台 · ' +
          (state
            ? '应用后重新压测，停在当前秒。'
            : sql
            ? '将重新计算分区路由。'
            : '后续请求使用新配置。');
    info.textContent += (info.textContent ? '　' : '') + window.economy.preview(node, next);
  }
  countInput.onchange = sync;
  $('scaleDown').onclick = () => {
    countInput.selectedIndex--;
    sync();
  };
  $('scaleUp').onclick = () => {
    countInput.selectedIndex++;
    sync();
  };
  sync();
  let selected = Math.min(chosen ?? peak, count - 1);
  function selectHost(i, metrics = false) {
    selected = i;
    document
      .querySelectorAll('.rackList [data-machine]')
      .forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.machine === i)));
    const m = list[i];
    $('hostLabel').textContent = prefix + pad(i + 1);
    $('hostLogs').classList.toggle('on', !metrics);
    $('hostMetrics')?.classList.toggle('on', metrics);
    if (metrics) {
      showShard(node, stat, i, state ? null : (key) => lab('data', id, String(key)));
      return;
    }
    const rows = direct
      ? m.logs
      : state
      ? replayJournal(state, node, i)
      : waveRecords.get(node.type + '-' + id + '-' + i) || [];
    logPanel(
      $('machineDetail'),
      rows,
      direct ? projectJournal() : null,
      direct
        ? '仅显示本机日志。点击请求编号可跨机器追踪，返回后恢复本机视图。'
        : state
        ? '按本机实际分流汇总至当前秒。HTTP 状态来自代码样本，失败数包含模型超时。'
        : '流量挑战按秒采集本机摘要。启动挑战后会更新日志。'
    );
  }
  document
    .querySelectorAll('.rackList [data-machine]')
    .forEach((b) => (b.onclick = () => selectHost(+b.dataset.machine)));
  $('hostLogs').onclick = () => selectHost(selected);
  if ($('hostMetrics')) $('hostMetrics').onclick = () => selectHost(selected, true);
  $('focusPeak').onclick = () => {
    selectHost(peak, sql && !direct);
    document.querySelector('[data-machine="' + peak + '"]').scrollIntoView({ block: 'nearest' });
  };
  selectHost(selected, sql && !direct);
  $('scaleApply').onclick = async () => {
    if (processing) return;
    const next = +countInput.value;
    const trial = structuredClone(graph);
    const msg = name + ' 已调整为 ' + next + ' 台';
    try {
      trafficModel.resize(
        trial.nodes.find((n) => n.id === id),
        next
      );
      if (!proto) simulate(trial, currentSample(), waveId);
      checkpoint();
      trafficModel.resize(node, next);
      if (proto) appendRecord(id, 'SCALE', count + ' → ' + next + ' 台');
      commit(msg);
      if (state) {
        info.textContent = '正在使用新配置重新压测…';
        $('scaleApply').disabled = true;
        const result = await runBenchmark(state.result.config, state.result.setup);
        if (!info.isConnected || !$('modal').open) return;
        const cache = (arenaStats[ident()] ||= {});
        cache.last = result;
        window.belts.resume(result, state.index);
        window.belts.inspect(node);
        $('scaleHint').textContent =
          msg +
          ' · 同秒成功率 ' +
          metric(current.success) +
          '% → ' +
          metric(result.phases[state.index].success) +
          '%';
      } else
        serverFleet(node, null, showShard, Math.min(next - 1, next > count ? count : selected), msg);
    } catch (err) {
      if (!info.isConnected) return;
      if (trafficModel.sizeOf(node) !== count)
        serverFleet(node, null, showShard, 0, msg + '，重测失败 · ' + err.message);
      else info.textContent = err.message;
    }
  };
  $('backBelts').onclick = closeDialog;
  $('openStore').onclick = () => {
    if (!proto) return lab('edit', id);
    window.belts.exit();
    prototypeNode(node);
  };
  if ($('hostSend')) {
    const r = endpoint().api === id ? endpoint() : graph.routes.find((t) => t.api === id);
    $('hostSend').title = r.method + ' ' + r.path + ' · 按控制台次数发送，会写入原型数据';
    $('hostSend').onclick = async () => {
      if (processing) return;
      if (r.api !== endpoint().api) {
        activeEndpoint = r.id;
        latest = null;
        updatePrototype();
      }
      await sendRequest();
      if (!info.isConnected || !$('modal').open) return;
      serverFleet(
        node,
        null,
        showShard,
        latest?.machine ?? selected,
        latest
          ? '最近请求 ' + latest.trace + ' → ' + prefix + pad(latest.machine + 1)
          : $('response').textContent
      );
    };
  }
}
