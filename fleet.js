'use strict';
// Queue lanes are positional. A member keeps its identity through promotions
// and removal of an earlier lane.
function machineLabel(node, i) {
  return 'M' + pad(node.cluster?.members[i]?.id ?? i + 1);
}
function memberRole(member) {
  return 'S' + pad(member.shard + 1) + ' · ' + (member.primary ? ui.mcPrimary : ui.mcReplica);
}
// The three modes report different evidence: actual local request traces,
// weighted benchmark samples, or per-second challenge summaries.
function manualFleet(node, ingress = node.type === 'api' && balancerModel.ingress(graph, node.id)) {
  const records = projectJournal().get(node.id) || [];
  const count = trafficModel.sizeOf(node);
  const api = node.type === 'api';
  const machines = Array.from({ length: count }, (_, i) => {
    const m = trafficModel.machine();
    const member = node.cluster?.members[i];
    m.down =
      !!node.offline ||
      !!member?.down ||
      i >= count - (node.failed || 0) ||
      !!ingress?.config?.down.includes(i);
    m.logs = records.filter((r) =>
      member ? (r.machineId ?? r.machine + 1) === member.id : r.machine === i
    );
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
function replayJournal(state, node, which, ingress) {
  const rows = [];
  const machineId = node.cluster?.members[which]?.id;
  const excluded = ingress?.config?.down.includes(which);
  for (const frame of state.frames.slice(0, state.index + 1)) {
    const host = frame.stats[node.id]?.machines[which];
    if (!host) continue;
    if (host.down)
      rows.push({
        machine: which,
        machineId,
        time: frame.index * 1000,
        op: excluded ? ui.lbExcluded : ui.unreachable,
        level: excluded ? 'INFO' : 'ERROR',
        detail: excluded ? ui.loadBalancer + ' #' + ingress.id : ui.instanceOfflineOrNetworkPartition,
      });
    for (const sample of host.samples.values()) {
      const s = state.result.samples[sample.index];
      const t = sample.call;
      const text = t
        ? (t.origin
            ? `${ui.originFetch} `
            : t.negative
            ? `${ui.negativeCache} `
            : t.fill
            ? `${ui.cacheFill} `
            : '') +
          t.args +
          ' → ' +
          (t.error || t.loaderError || t.value || '')
        : JSON.stringify(s.step.input) + ' → ' + (s.out.error || JSON.stringify(s.out.body));
      rows.push({
        machine: which,
        machineId,
        time: frame.index * 1000,
        path: s.step.path,
        level: sample.errors > 0.0001 ? 'ERROR' : 'INFO',
        op:
          `${ui.sample} ` +
          pad(sample.index + 1) +
          ' · ' +
          (t ? t.name + '.' + t.op : 'HTTP ' + s.out.status),
        detail:
          `${ui.assigned} ` +
          metric(sample.count) +
          ` ${ui.failed2} ` +
          metric(sample.errors) +
          ` ${ui.avgQueueTime} ` +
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
    sql = isSql(node.type),
    redis = node.type === 'redis' || (node.type === 'cache' && !!node.cluster),
    cluster = node.cluster,
    canBuild = proto && (redis || sql || node.type === 'cache') && !examActive();
  const current = state?.frames[state.index],
    direct = proto && !state,
    canConfigure = direct && !examActive() && ['cache', 'redis', 'etcd'].includes(node.type),
    metricsAvailable = (sql || redis || node.type === 'spanner') && !direct;
  const ingress = api && proto && balancerModel.ingress(graph, id);
  const stat = direct ? manualFleet(node, ingress) : current ? current.stats[id] : report.stats[id];
  const count = trafficModel.sizeOf(node),
    list = stat?.machines || Array.from({ length: count }, trafficModel.machine);
  const peak = stat?.peak ?? 0;
  const name = node.alias || parts[node.type][0];
  const prefix = (sql ? 'DB' : redis ? 'REDIS' : node.type.toUpperCase()) + pad(id) + '-';
  const source = direct
    ? ui.manualRequestsOnThisPageLast
    : state
    ? `${ui.replay} ` + current.index + ` ${ui.s}`
    : tick
    ? `${ui.challenge} ` + tick + ` ${ui.s}`
    : ui.challengePreview;
  const opts = node.type === 'etcd' ? [3, 5, 7] : Array.from({ length: 16 }, (_, i) => i + 1);
  const healthy = list.filter((m) =>
    ['good', 'idle'].includes(trafficModel.health(m, stat?.avg)[0])
  ).length;
  const machineName = (i) =>
    (node.type === 'custom' ? 'ABCDEFGH'[i] + ' · ' : '') + prefix + machineLabel(node, i);
  const hint =
    cluster
      ? (redis ? redisPlanName(node.routing?.mode || 'mod') + ' · ' : '') + ui.mcFleet
      : node.type === 'custom'
      ? ui.netMachineHint
      : node.type === 'etcd'
      ? ui.oddMembersMajorityConfirmation
      : node.type === 'spanner'
      ? ui.spCompute
      : redis
      ? redisPlanName(node.routing?.mode || 'mod') + ' · ' + ui.redisShared
      : sql
      ? proto
        ? ui.hashByBusinessKeyIndependentQueue
        : ui.partitionFunctionRoutingOnePartitionPer
      : ingress?.config
      ? (ingress.offline ? ui.lbOffline : ui.loadBalancer) + ' #' + ingress.id +
        ' · ' + lbStrategyName(ingress.config.strategy) +
        (ingress.config.strategy === 'hash' ? ' · ' + esc(ingress.config.key) : '')
      : api
      ? ui.roundRobinAllocationSharedEndpointCode
      : proto
      ? ui.keyBasedAllocationSharedComponentData
      : ui.trafficSplitsAccordingToTotalCapacity;
  const display = (m, i) => {
    const [color, label] = trafficModel.health(m, stat?.avg);
    const excluded = ingress?.config?.down.includes(i);
    const total = m.reads + m.writes;
    const percent = direct ? (total ? m.errors / total : 0) : m.load;
    return `<button class="rackCard ${color}" data-machine="${i}" aria-pressed="false">
     <span class="rackTitle"><img alt="" src="${sprite(node.type)}"><span><b>${
      machineName(i)
    }</b><small><i></i>${excluded ? ui.lbExcluded : label}</small></span></span>
     ${cluster ? '<span class="rackValue">' + memberRole(cluster.members[i]) + '</span>' : ''}
     <span class="rackValue">${direct ? ui.failureRate : ui.load}<strong>${
      total ? pct(percent) : '—'
    }</strong></span>
     ${rectBar(percent, 'var(--health)')}
     <span class="rackValue"><small>${
       direct ? fmt(total) + ` ${total === 1 ? ui.singleRequest : ui.requests3}` : fmt(total) + ' RPS'
     }</small><small>${
      excluded
        ? '—'
        : m.down
        ? ui.unreachable
        : direct
        ? m.last
          ? metric(m.last.ms) + ' ms'
          : ui.waiting
        : metric(m.errors) + ` ${ui.failuresS}`
    }</small></span>
   </button>`;
  };
  arenaPage(
    esc(name) + ` ${ui.servers}`,
    `<div class="fleetPage">
    ${redis ? redisTabs(false) : node.type === 'spanner' ? spannerTabs(false) : ''}
    <div class="rackBar">
     <div><h3>${count} ${count === 1 ? ui.singleServer : ui.servers2}${
       cluster ? ' · ' + ui.mcShard + ' × ' + clusterModel.shards(node) : ''
     } <small>${healthy} ${ui.healthy2} ${
      count - healthy
     } ${ui.needAttention}</small></h3><small>${hint}</small>${node.hardware ? '<br><small>' + esc(window.hardwareLab.spec(node)) + '</small>' : ''}</div>
     ${canBuild ? action('buildCluster', ui.mcBuild, true) : ''}
     ${ingress?.config ? action('fleetBalancer', ui.lbConfigure)
       : api && direct ? action('fleetBalancer', '+ ' + ui.loadBalancer) : ''}
     ${cluster ? '' : `<div class="scaleControls"><label for="serverCount">${
       node.type === 'spanner' ? ui.spNodes : ui.servers3
     }</label><button id="scaleDown" aria-label="${
      ui.reduceServers
    }">−</button><select id="serverCount">${selectOpts(
      opts,
      count
    )}</select><button id="scaleUp" aria-label="${ui.addServers}">＋</button>${action(
      'scaleApply',
      ui.applyChanges,
      true
    )}</div>`}
    </div>
    <div class="rackHint" role="status" id="scaleHint"></div>
    <div class="rackList">${list.map(display).join('')}</div>
    <div class="rackSelection"><b id="hostLabel"></b><div class="tabs"><button id="hostLogs">${
      ui.serverLogs
    }</button>${
      metricsAvailable ? action('hostMetrics', ui.loadHotKeys) : ''
    }</div><button id="focusPeak">${direct ? ui.recentIssues : ui.busiestServer} ↘</button></div>
    <div id="machineDetail"></div>
    <details class="rackRules"><summary>${ui.healthAndCapacity}</summary><p>${
      ui.grayIndicatesIdleOrOfflineGreen
    }</p>
    <p>${ui.scalingPreservesSingleInstanceCapacityLoad}</p></details>
    </div><div class="studiofoot"><span>${source}</span>
    ${api && direct ? action('hostSend', ui.sendRequest2) : ''}
    ${canConfigure ? action('hostHardware', ui.hwTitle) : ''}
    ${action('fleetBill', ui.costDetails)}
    ${action('openStore', proto ? (api ? ui.editLogic2 : ui.dataLogs) : ui.componentCode)}
    ${action('backBelts', ui.backToCanvas2, true)}</div>`
  );
  $('fleetBill').onclick = window.economy.open;
  if ($('fleetBalancer')) $('fleetBalancer').onclick = () =>
    ingress?.config ? window.belts.inspect(findNode(ingress.id)) : insertBalancer(node);
  if (canConfigure) $('hostHardware').onclick = () =>
    window.hardwareLab.configure(node, () => serverFleet(node, null, showShard, chosen));
  if (canBuild) $('buildCluster').onclick = () => {
    window.belts.exit();
    window.machineWorkshop.open(node);
  };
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
          ` ${ui.servers4} ` +
          (state
            ? ui.rerunLoadTestAfterApplyingPaused
            : sql
            ? ui.partitionRoutingWillBeRecalculated
            : ui.subsequentRequestsUseNewConfig);
    info.textContent += (info.textContent ? '　' : '') + window.economy.preview(node, next);
  }
  if (cluster) {
    info.textContent = [message, window.economy.preview(node, count)].filter(Boolean).join('　');
  } else {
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
  }
  let selected = Math.min(chosen ?? peak, count - 1);
  function selectHost(i, metrics = false) {
    selected = i;
    document
      .querySelectorAll('.rackList [data-machine]')
      .forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.machine === i)));
    const m = list[i];
    $('hostLabel').textContent = machineName(i) + (cluster ? ' · ' + memberRole(cluster.members[i]) : '');
    $('hostLogs').classList.toggle('on', !metrics);
    $('hostMetrics')?.classList.toggle('on', metrics);
    if (metrics) {
      showShard(
        node,
        stat,
        i,
        state || redis || node.type === 'spanner' ? null : (key) => lab('data', id, String(key))
      );
      return;
    }
    const rows = direct
      ? m.logs
      : state
      ? replayJournal(state, node, i, ingress)
      : waveRecords.get(node.type + '-' + id + '-' + i) || [];
    logPanel(
      $('machineDetail'),
      rows,
      direct ? projectJournal() : null,
      direct
        ? ui.showOnlyLocalLogsClickRequest
        : state
        ? ui.perServerTotalsThroughTheSelected
        : ui.collectPerSecondSummariesOfThis
    );
  }
  document
    .querySelectorAll('.rackList [data-machine]')
    .forEach((b) => (b.onclick = () => selectHost(+b.dataset.machine)));
  $('hostLogs').onclick = () => selectHost(selected);
  if ($('hostMetrics')) $('hostMetrics').onclick = () => selectHost(selected, true);
  $('focusPeak').onclick = () => {
    selectHost(peak, metricsAvailable);
    document.querySelector('[data-machine="' + peak + '"]').scrollIntoView({ block: 'nearest' });
  };
  selectHost(selected, metricsAvailable);
  const openPlan = () =>
    redisPartitionPanel(
      node,
      stat,
      state,
      cluster ? clusterModel.shards(node) : +countInput.value,
      () => serverFleet(node, state, showShard, selected),
      applyScale
    );
  if (node.type === 'spanner') $('geoTab').onclick = () => spannerPanel(node, state, showShard);
  if (node.type === 'custom') {
    $('scaleApply').parentElement.style.display = 'none';
    $('scaleHint').textContent = ui.netScale;
  }
  if (redis) $('routingTab').onclick = openPlan;
  if (!cluster) $('scaleApply').onclick = () => {
    if (redis && ['range', 'slots', 'custom'].includes(node.routing?.mode)) return openPlan();
    applyScale(+countInput.value);
  };
  async function applyScale(next, plan, notice = info) {
    if (processing || (cluster && (!plan || next !== clusterModel.shards(node)))) return;
    const trial = structuredClone(graph);
    const msg = plan
      ? ui.redisApplied + ' · ' + redisPlanName(plan.mode) + ' · ' + next + ' × ' + (cluster ? ui.mcShard : 'Redis')
      : name + ' ' + ui.scaledTo + ' ' + next + ' ' + ui.servers5;
    try {
      const trialNode = trial.nodes.find((n) => n.id === id);
      if (!cluster) trafficModel.resize(trialNode, next);
      if (plan) trialNode.routing = plan;
      if (!proto) simulate(trial, currentSample(), waveId);
      checkpoint();
      if (!cluster) trafficModel.resize(node, next);
      if (plan) node.routing = plan;
      if (proto && plan) appendRecord(id, 'ROUTING', msg);
      if (proto && !cluster && next !== count)
        appendRecord(id, 'SCALE', count + ' → ' + next + ` ${ui.servers5}`);
      commit(msg);
      if (state) {
        notice.textContent = ui.rerunningLoadTestWithNewConfiguration;
        $(plan ? 'applyRouting' : 'scaleApply').disabled = true;
        const result = await runBenchmark(state.result.config, state.result.setup);
        if (!notice.isConnected || !$('modal').open) return;
        const cache = (arenaStats[ident()] ||= {});
        cache.last = result;
        window.belts.resume(result, state.index);
        window.belts.inspect(node);
        $('scaleHint').textContent =
          msg +
          ` ${ui.successAtThisSecond} ` +
          metric(current.success) +
          '% → ' +
          metric(result.phases[state.index].success) +
          '%';
      } else {
        const keep = cluster ? selected : Math.min(next - 1, next > count ? count : selected);
        serverFleet(node, null, showShard, keep, msg);
      }
    } catch (err) {
      if (!notice.isConnected) return;
      if (trafficModel.sizeOf(node) !== count || (plan && node.routing === plan))
        serverFleet(node, null, showShard, 0, msg + `${ui.retestFailed} ` + err.message);
      else notice.textContent = err.message;
    }
  }
  $('backBelts').onclick = closeDialog;
  $('openStore').onclick = () => {
    if (!proto) return lab('edit', id);
    window.belts.exit();
    prototypeNode(node);
  };
  if ($('hostSend')) {
    const r = endpoint().api === id ? endpoint() : graph.routes.find((t) => t.api === id);
    $('hostSend').title = r.method + ' ' + r.path + ` ${ui.usesTheConsoleRepeatCountAnd}`;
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
        latest?.machine != null
          ? `${ui.recentRequests} ` + latest.trace + ' → ' + machineName(latest.machine)
          : latest?.out.lb
          ? latest.trace + ' · ' + (latest.out.lb.offline ? ui.lbOffline : ui.lbUnavailable)
          : $('response').textContent
      );
    };
  }
}
