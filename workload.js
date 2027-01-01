'use strict';
if (typeof module !== 'undefined') var ui = require('./messages').messagesFor('zh');
// Sample the actual handler on a private state copy, then replay those observed
// service paths through a deterministic, weighted discrete-event queue.
const capacityModel = typeof module === 'undefined' ? trafficModel : require('./traffic');
const routeHash = typeof module === 'undefined' ? stableHash : require('./policy').stableHash;
const workloadRedis = typeof module === 'undefined' ? redisRouting : require('./redis');
const workloadBalancer = () => typeof module === 'undefined' ? balancerModel : require('./balancer');
const faults = {
  none: ui.noFault,
  partition: ui.networkPartition,
  region: ui.spLoss,
  abort: ui.spAbort,
  slow: ui.serviceLatency180Ms,
  loss: ui.intermittentPacketLoss,
  ack: ui.writeAckLost,
  flush: ui.clearCache,
  duplicate: ui.duplicateDelivery,
};
const shapes = {
  steady: ui.uniformAccess,
  hot: ui.hotKeys2,
  burst: ui.burst,
  cold: ui.coldCache,
  mixed: ui.readWriteMix,
  same: ui.repeatCurrentInput,
};
function prepareStep(g, r, input, extra = {}) {
  const ingress = r && workloadBalancer().ingress(g, r.api);
  if (!ingress)
    return {
      unreachable: r ? ui.userNotConnectedToThisApi : ui.requiredEndpointMissing,
      input,
      ...extra,
    };
  const {
    source: handler,
    language,
    library,
  } = (typeof module === 'undefined' ? languageJob : require('./languages').languageJob)(r, g);
  const servers = capacityModel.sizeOf(g.nodes?.find((n) => n.id === r.api) || { type: 'api' });
  if (ingress !== true && g.idLab?.workers < servers) {
    // An additional API in an ID experiment can have more provisioned hosts
    // than the set of generator identities that may execute nextId().
    for (let i = g.idLab.workers; i < servers; i++)
      if (!ingress.config.down.includes(i)) ingress.config.down.push(i);
  }
  return {
    handler,
    language,
    library,
    input,
    api: r.api,
    ...(ingress !== true && { lb: ingress }),
    servers,
    connected: g.edges.filter(([a]) => a === r.api).map(([, b]) => b),
    ...extra,
  };
}
function workloadSteps(g, d, config) {
  const r = g.routes.find((t) => t.id === config.route);
  if (!r) throw Error(ui.pleaseSelectAValidEndpoint);
  const second = g.routes.find((t) => t.id === config.second);
  if (config.shape === 'mixed' && !second) throw Error(ui.pleaseSetTheSecondEndpoint);
  const inputs = new Map();
  function data(t) {
    if (!inputs.has(t)) {
      const raw = config.fixedInput ?? JSON.parse(t.input),
        list = Array.isArray(raw) ? raw : [raw];
      if (!list.length || list.some((obj) => !obj || typeof obj !== 'object' || Array.isArray(obj)))
        throw Error(ui.checkTheJsonInputForThe);
      inputs.set(t, list);
    }
    return inputs.get(t);
  }
  const steps = [];
  // Stratify generated uniform samples so six repeated requests do not create
  // a spurious hot partition. User-provided arrays retain their exact order.
  const uniform = Array.from({ length: 4 }, (_, slot) =>
    d.rows.filter((row) => routeHash(row[d.key]) % 4 === slot)
  );

  const coldCaches = g.nodes.filter((n) => ['redis', 'cache', 'cdn'].includes(n.type)).map((n) => n.id);
  const handlers = new Map();
  for (let i = 0; i < 36; i++) {
    const phase = Math.floor(i / 6);
    const events = [config, ...(config.extra || [])].filter(
      (e) => phase >= e.begin && phase < e.end && e.fault !== 'none'
    );
    const last = steps.at(-1),
      fault = events.some((t) => t.fault === 'duplicate') ? 'duplicate' : 'none';
    const effects = events.map((e) => ({ kind: e.fault, id: e.target }));
    const flushes = events.filter((t) => t.fault === 'flush' && i === t.begin * 6).map((t) => t.target);
    if (config.shape === 'cold' && i % 6 === 0)
      for (const id of coldCaches) {
        effects.push({ kind: 'flush', id });
        flushes.push(id);
      }
    if (fault === 'duplicate' && i % 2 === 1) {
      steps.push({ ...last, effects, duplicate: true, advance: 0, flushes: [] });
      continue;
    }
    const route = config.shape === 'mixed' && i % 3 === 2 ? second : r;
    const list = data(route);
    const pick = config.shape === 'hot' && i % 6 !== 5 ? 0 : i;
    const input = { ...list[pick % list.length] };
    if (list.length === 1 && config.shape !== 'same' && Object.hasOwn(input, d.key))
      input[d.key] =
        (config.shape === 'steady' ? uniform[i % 4][Math.floor(i / 4)] : null)?.[d.key] ??
        d.rows[(pick * 17) % d.rows.length][d.key];
    if (config.clients) input.client_key = 'load-' + i;
    if (config.notifications) input.id = 'notification-' + i;
    if (!handlers.has(route.id)) handlers.set(route.id, prepareStep(g, route, {}));
    steps.push({
      ...handlers.get(route.id),
      input,
      businessKey: d.key,
      path: route.method + ' ' + route.path,
      phase,
      advance: i > 0 && i % 6 === 0 ? 1 : 0,
      effects,
      flushes,
    });
  }
  return steps;
}
// The event simulator addresses machines by letter. Use the same assignment
// for live logs and queue replay, even if all callers use the same data key.
function protocolMachine(name, count) {
  const index = 'ABCDEFGH'.indexOf(name);
  return name?.length === 1 && index >= 0 && index < count ? index : 0;
}
function simulatePaths(steps, data, services, config) {
  const perPhase = steps.length / 6;
  const balancer = workloadBalancer();
  const costs = {
    custom: [1, 1], // one serial handler per machine
    redis: [config.cacheSlots || 24, 1],
    mysql: [config.pool, 8],
    spanner: [8.5, 12],
    kafka: [40, 3],
    cdn: [64, 2],
    etcd: [12, 5],
    s3: [64, 7],
  };
  const resources = {};
  const routers = new Map();
  const hardware = new Map();
  let model;
  const devices = ['cpu', 'disk', 'network'];
  // Each range has its own throughput ceiling. Commit locks serialize competing
  // writes even when other ranges and compute nodes have spare capacity.
  const rangeFree = new Map(),
    lockFree = new Map();
  const create = (id, name, lanes, price) =>
    (resources[id] = { id, name, lanes, price, free: 0, work: 0, calls: 0, wait: 0, bytes: 0, peak: 0 });
  create('wire', ui.network, 1, config.bandwidth / 1000);
  function provision(id, name, n, slots, price) {
    const type = n.type || n.kind,
      count = capacityModel.sizeOf(n);
    const excluded = n.balancer && new Set(n.balancer.down.filter((i) => i < count));
    const members = excluded
      ? count - excluded.size
      : n.cluster
      ? n.cluster.members.filter((m) => !m.down).length
      : type === 'etcd'
      ? Math.max(0, count - (n.failed || 0))
      : count;
    const physical = n.hardware && ['redis', 'etcd'].includes(n.kind);
    if (physical) {
      model ??= typeof module === 'undefined' ? hardwareModel : require('./hardware');
      hardware.set(id, n);
      price = costs[n.kind][1] * model.factor(n.hardware);
    }
    const lanes = physical ? 1 : slots / capacityModel.baseCount(type);
    const blockingAof = n.kind === 'redis' && n.hardware?.redisSync === 'always';
    const r = create(
      id,
      name,
      Math.max(1, members) * lanes,
      (price * count) / capacityModel.baseCount(type)
    );
    if (n.cluster) routers.set(id, { node: n });
    else if (type === 'redis') routers.set(id, workloadRedis.create(count, n.routing));
    r.members = members;
    r.cursor = 0;
    if (n.balancer) r.routingState = {};
    r.kind = n.kind || type;
    r.machines = Array.from({ length: count }, (_, i) => ({
      free: 0,
      lanes,
      ...(physical && { index: i, deviceFree: { cpu: 0, disk: 0, network: 0 } }),
      ...(blockingAof && { commandFree: 0 }),
      machineId: n.cluster?.members[i].id ?? (physical ? i + 1 : undefined),
      phases: phasesFor(i),
    }));
    function phasesFor(i) {
      return Array.from({ length: 6 }, (_, phase) => ({
        ...capacityModel.machine(),
        ...(physical && { hardware: { cpu: 0, disk: 0, network: 0 } }),
        samples: new Map(),
        down:
          (excluded ? excluded.has(i) : n.cluster ? n.cluster.members[i].down : i >= members) ||
          !!n.offline ||
          !!steps[phase * perPhase]?.effects?.some((e) => e.id === id && e.kind === 'partition'),
      }));
    }
  }
  for (const s of services) {
    const [slots, price] = costs[s.kind];
    provision(
      s.id,
      s.alias,
      s,
      slots,
      (price * slots) / (s.kind === 'mysql' ? 32 : s.kind === 'redis' ? 24 : slots)
    );
  }
  const samples = steps.map((step, i) => {
    const out = data.responses[i],
      lb = step.lb;
    const id = 'api' + (step.api || 0);
    if (!resources[id])
      provision(
        id,
        'API #' + (step.api || 0),
        { type: 'api', servers: step.servers, balancer: lb?.config },
        config.cpu,
        config.cpu * 0.7
      );
    const path = [];
    const bytes = new TextEncoder().encode(JSON.stringify([step.input, out.body])).length;
    const write = !/^(GET|HEAD) /.test(step.path);
    let clock = out.time;
    let rejected = false;
    if (lb) {
      // A separate, queued ingress with a nominal capacity of 18,000 RPS.
      if (!resources[lb.id])
        provision(lb.id, ui.loadBalancer + ' #' + lb.id, { type: 'lb', offline: lb.offline }, 4.5, 2);
      const offline = resources[lb.id].machines[0].phases[step.phase].down || out.lb?.offline;
      rejected = offline || !resources[id].members;
      const ms = out.lb?.ms ?? 0.25;
      path.push({
        id: lb.id, from: 0, ms, key: step.path, write, bytes,
        failed: rejected, work: offline ? 0 : ms,
      });
      // The sampled worker clock includes the ingress hop before handler execution.
      clock += out.lb?.ms ?? 0;
    }
    if (!rejected) {
      const api = { id, ms: 0.55 + (out.cpuMs || 0), key: step.path, write };
      if (lb?.config.strategy === 'hash' && balancer.hasKey(step.input, lb.config.key)) {
        // A sticky key always selects the same host across this sample's arrivals.
        api.key = String(step.input[lb.config.key]).slice(0, 96);
        api.machine = balancer.pick(lb.config, resources[id].machines.length, step.input);
      }
      path.push(api);
    }
    const trace = rejected ? [] : data.traces.filter((t) => t.idx === i);
    for (const t of trace.filter((t) => t.id != null)) {
      if (t.time > clock) path.push({ ms: t.time - clock });
      const node = hardware.get(t.id);
      const bytes = t.bytes || t.hardware?.bytes || 100;
      if (!t.local) {
        const transfer = bytes / (config.bandwidth * 125);
        const wire = { id: 'wire', ms: transfer, bytes };
        if (node && t.hardware) {
          // Both interfaces carry the same client payload. Reserve capacity on
          // the shared link but add only the time beyond the quoted host NIC.
          const mbps = node.hardware.mbps ?? model.defaults().mbps;
          wire.work = transfer;
          wire.ms = Math.max(0, transfer - (t.hardware.bytes ?? bytes) / (mbps * 125));
        }
        path.push(wire);
      }
      const kind = resources[t.id].kind;
      const op = {
        id: t.id,
        from: t.from ?? step.api,
        ms: kind === 'custom' ? Math.max(0.25, t.ms) : t.ms,
        bytes,
        failed: !!(t.error || t.loaderError),
        noReply: !!t.noReply,
        write: t.write ?? capacityModel.isWrite(t.op),
        key: t.clusterKey ?? capacityModel.keyFor(kind, t, step.input, step.businessKey),
        call: t,
      };
      if (node) op.hardware = t.hardware;
      const routing = routers.get(t.id);
      if (routing?.node) {
        // Preserve transaction affinity and the worker's shard assignment.
        // Only older traces lack a recorded physical machine.
        const hosts = resources[t.id].machines;
        if (t.machine == null) {
          routing.route ??= (typeof module === 'undefined' ? clusterModel : require('./cluster'))
            .router(routing.node);
          op.machine = routing.route(op.key, op.write).index;
        } else op.machine = t.machine;
        const host = hosts[op.machine];
        if (host.phases[step.phase].down) {
          op.failed = op.noReply = true;
        } else if (node && kind === 'redis' && !op.write && node.cluster.reads === 'replica') {
          const shard = node.cluster.members[op.machine].shard;
          const groups = (routing.replicas ??= []);
          if (!groups[shard]) {
            const indices = [];
            for (const [i, m] of node.cluster.members.entries())
              if (!m.down && !m.primary && m.shard === shard) indices.push(i);
            groups[shard] = { indices, cursor: Math.max(0, indices.indexOf(op.machine)) };
          }
          if (groups[shard].indices.length > 1) op.readShard = shard;
        } else if (t.copies?.length) {
          // Applied writes (including lost acknowledgments) generate internal
          // operations. Their queues compete with reads but never add API hops.
          const replica = node && model.quote(node, t.op, bytes, true, 0);
          op.copies = t.copies
            .filter((i) => !hosts[i].phases[step.phase].down)
            .map((machine) => ({
              id: t.id,
              from: t.id,
              machine,
              ms: replica?.ms ?? costs[kind][1],
              ...(replica && { hardware: replica }),
              write: true,
              key: op.key,
              call: {
                name: t.name,
                op: 'REPLICA ← M' + String(host.machineId).padStart(2, '0') + ' · ' + t.op,
                args: t.args,
                machine,
                machineId: hosts[machine].machineId,
              },
            }));
        }
      } else if (node && kind === 'etcd') {
        const pool = resources[t.id];
        // A weighted sample can replay many times. Rotate local reads at
        // dispatch so the sampled member does not receive an entire cohort.
        if (op.write || node.hardware.etcdRead !== 'serializable') op.machine = 0;
        if (op.hardware?.peer) {
          op.peers = [];
          for (const [machine, host] of pool.machines.entries()) {
            if (!machine || host.phases[step.phase].down) continue;
            op.peers.push({
              machine,
              hardware: op.hardware.peer,
              key: op.key,
              write: op.write,
              from: t.id,
              call: {
                name: t.name,
                op: op.write ? 'RAFT ← M01 · ' + t.op : 'ReadIndex ← M01',
                args: op.write ? t.args : '',
                machine,
                machineId: host.machineId,
              },
            });
          }
        }
      } else if (kind === 'spanner') op.machine = (t.split || 0) % resources[t.id].machines.length;
      else if (kind === 'custom')
        op.machine = protocolMachine(t.customNode, resources[t.id].machines.length);
      else if (routing) op.machine = routing.owner(op.key);
      else if (kind !== 'etcd') op.machine = routeHash(op.key) % resources[t.id].machines.length;
      path.push(op);
      clock = t.time + t.ms;
    }
    const end = out.time + out.ms - (out.cpuMs || 0);
    if (!rejected && end > clock) path.push({ ms: end - clock });
    // A forwarded request and its response traverse both links.
    if (lb && !rejected) path.push({ id: 'wire', ms: bytes / (config.bandwidth * 125), bytes });
    path.push({ id: 'wire', ms: bytes / (config.bandwidth * 125), bytes });
    return {
      step,
      out,
      rejected,
      trace,
      path,
      sampleIndex: i,
      timedOut: 0,
      requests: 0,
      ok: 0,
      wait: 0,
      duration: 0,
      count: 0,
    };
  });
  const queue = [];
  function push(e) {
    let i = queue.length;
    queue.push(e);
    while (i) {
      const p = (i - 1) >> 1;
      if (queue[p].at <= e.at) break;
      queue[i] = queue[p];
      i = p;
    }
    queue[i] = e;
  }
  function pop() {
    const top = queue[0],
      v = queue.pop();
    if (queue.length) {
      let i = 0;
      while (2 * i + 1 < queue.length) {
        let j = i * 2 + 1;
        if (j + 1 < queue.length && queue[j + 1].at < queue[j].at) j++;
        if (queue[j].at >= v.at) break;
        queue[i] = queue[j];
        i = j;
      }
      queue[i] = v;
    }
    return top;
  }
  const phases = Array.from({ length: 6 }, (_, i) => ({
    rate: config.rps * (config.shape === 'burst' && i >= 2 && i < 4 ? 4 : 1),
    ok: 0,
    requests: 0,
    values: [],
    timeOut: 0,
  }));
  for (const [i, p] of phases.entries()) {
    const count = Math.min(Math.floor(1200 / perPhase), Math.ceil(p.rate / perPhase)) * perPhase;
    for (let j = 0; j < count; j++) {
      const at = i * 1000 + (j * 1000) / count;
      push({
        start: at,
        at,
        weight: p.rate / count,
        sample: samples[i * perPhase + (j % perPhase)],
        phase: p,
        index: 0,
        wait: 0,
      });
    }
  }
  const values = [];
  let total = 0,
    good = 0;
  // Model independent pipelines per host. An operation waits for the busiest
  // device it uses, and the rest can continue serving other work concurrently.
  function deviceDelay(host, usage, at) {
    if (!usage) return 0;
    let delay = Math.max(0, (host.commandFree ?? 0) - at);
    for (const key of devices)
      if (usage[key]) delay = Math.max(delay, host.deviceFree[key] - at);
    return delay;
  }
  function visit(host, op, e, delay, demand, fail, serve, heartbeat = false) {
    const m = host.phases[e.sample.step.phase];
    // Packet loss and offline hosts have no service-side execution. An applied
    // write with a missing ACK still carries the worker's resource quote.
    if (host.deviceFree && (m.down || !op.hardware)) return;
    const api = op.from == null;
    const errors = !api && fail ? e.weight : 0;
    if (!heartbeat)
      capacityModel.visit(m, op.key, op.write, e.weight, demand, delay * e.weight, errors);
    if (host.deviceFree) {
      const load = m.hardware;
      for (const key of devices) {
        const amount = (op.hardware[key] ?? 0) * e.weight;
        load[key] += amount;
        if (serve && amount)
          host.deviceFree[key] = Math.max(e.at, host.deviceFree[key]) + amount;
      }
      // Synchronous AOF holds the Redis command loop until fsync completes.
      // This ordering constraint overlaps the device reservations above and
      // leaves NIC transfers, RPC waits and injected faults outside the loop.
      if (serve && host.commandFree != null) {
        const occupied = (op.hardware.cpu + op.hardware.disk) * e.weight;
        host.commandFree = Math.max(e.at, host.commandFree) + occupied;
      }
      // One second of CPU and one second of disk can run in the same second.
      m.work = Math.max(load.cpu, load.disk, load.network);
    }
    const item = m.samples.get(op) || {
      index: e.sample.sampleIndex,
      count: 0,
      wait: 0,
      errors: 0,
      call: host.deviceFree && (op.machine == null || op.readShard != null)
        ? { ...op.call, machine: host.index, machineId: host.machineId }
        : op.call,
    };
    item.count += e.weight;
    item.wait += delay * e.weight;
    item.errors += errors;
    m.samples.set(op, item);
    if (api) {
      e.host = m;
      e.apiSample = item;
    }
  }
  while (queue.length) {
    const e = pop(),
      s = e.sample,
      p = e.phase,
      op = e.copy ?? s.path[e.index++],
      elapsed = e.at - e.start;
    if (!e.copy && (!op || elapsed > config.timeout)) {
      const timed = elapsed > config.timeout,
        ms = Math.min(elapsed, config.timeout);
      p.requests += e.weight;
      s.requests += e.weight;
      total += e.weight;
      const expected =
        config.scenario === 'absent' ? s.out.status === 404 : s.out.status >= 200 && s.out.status < 400;
      const success = !timed && !s.rejected && s.out.valid !== false && expected;
      if (e.host && !success) {
        e.host.errors += e.weight;
        e.apiSample.errors += e.weight;
      }
      if (timed) {
        p.timeOut += e.weight;
        s.timedOut += e.weight;
      } else if (success) {
        good += e.weight;
        p.ok += e.weight;
        s.ok += e.weight;
      }
      const pair = [ms, e.weight];
      values.push(pair);
      p.values.push(pair);
      s.wait += e.wait;
      s.duration += ms;
      s.count++;
      continue;
    }
    const r = resources[op.id];
    if (r) {
      let machine = op.machine;
      // One worker sample can stand for thousands of requests. Route at
      // dispatch so a round-robin sample doesn't stick to one server.
      if (r.routingState && machine == null)
        machine = balancer.pick(s.step.lb.config, r.machines.length, s.step.input, r.routingState);
      if (op.readShard != null) {
        const group = routers.get(op.id).replicas[op.readShard];
        machine = group.indices[group.cursor++ % group.indices.length];
      }
      const lane = r.machines?.[machine ?? r.cursor++ % Math.max(1, r.members)] || r;
      const geo = op.call?.spanner;
      const locks = (geo?.lockKeys || []).map((k) => op.id + ':' + k);
      const ranges = (geo?.splits || []).map((i) => op.id + ':' + i);
      const ready = Math.max(
        lane.free,
        ...locks.map((k) => lockFree.get(k) || 0),
        ...ranges.map((k) => rangeFree.get(k) || 0)
      );
      let delay = lane.deviceFree ? deviceDelay(lane, op.hardware, e.at) : Math.max(0, ready - e.at);
      // Raft has one leader and concurrent followers. Only enough ACKs for a
      // majority gate the caller. The base RTT and WAL time are already in ms.
      const waits = op.peers?.map((peer) =>
        deviceDelay(r.machines[peer.machine], peer.hardware, e.at)
      );
      if (waits) {
        const quorumWait = [...waits].sort((a, b) => a - b)[op.hardware.quorum - 2];
        delay = Math.max(delay, quorumWait ?? 0);
      }
      const work = geo
        ? geo.commitTs != null ? 2.4 : geo.stage === 'BEGIN' ? 0.25 : 1
        : op.work ?? op.ms;
      const perCall = lane.deviceFree ? op.hardware?.limit ?? 0 : op.failed ? Math.min(work, 1) : work;
      const demand = perCall * e.weight;
      const serve = !!e.copy || elapsed + delay <= config.timeout;
      const fail = op.failed || (!e.copy && elapsed + delay + op.ms > config.timeout);
      if (!e.copy && r.id !== 'wire') {
        op.visits = (op.visits || 0) + e.weight;
        op.failures = (op.failures || 0) + (fail ? e.weight : 0);
        op.demand = (op.demand || 0) + demand / r.lanes;
        if (op.noReply || elapsed + delay + op.ms > config.timeout)
          op.missing = (op.missing || 0) + e.weight;
      }
      if (lane !== r) visit(lane, op, e, delay, demand / lane.lanes, fail, serve);
      if (op.peers)
        for (const [i, peer] of op.peers.entries()) {
          const { cpu, disk, network } = peer.hardware;
          const work = Math.max(cpu, disk, network) * e.weight;
          visit(r.machines[peer.machine], peer, e, waits[i], work, false, serve, !op.write);
          // Bill applied copies like Redis replication, including lost ACKs.
          // ReadIndex heartbeats consume host resources only.
          if (op.write && (!op.failed || op.noReply)) {
            r.calls += e.weight;
            r.wait += waits[i] * e.weight;
            r.peak = Math.max(r.peak, waits[i]);
          }
        }
      r.wait += delay * e.weight;
      r.calls += e.weight;
      r.bytes += (op.bytes || 0) * e.weight;
      e.at += delay;
      e.wait += delay;
      if (serve) {
        for (const k of locks) lockFree.set(k, e.at + (geo.durable + geo.prepare) * e.weight);
        for (const k of ranges) rangeFree.set(k, e.at + demand / 2.6);
        if (!lane.deviceFree) {
          lane.free = e.at + demand / lane.lanes;
          r.work += demand / r.lanes;
        }
        r.peak = Math.max(r.peak, delay);
        // Dispatch only once the primary has executed the operation. A slow
        // replica can accumulate a backlog past the caller's deadline.
        if (op.copies)
          for (const copy of op.copies)
            push({ ...e, at: e.at + op.ms, copy });
      }
    }
    if (e.copy) continue;
    e.at += op.ms;
    push(e);
  }
  function percentile(list, fraction) {
    const target = list.reduce((n, [, w]) => n + w, 0) * fraction;
    let count = 0;
    for (const [v, w] of list.sort(([a], [b]) => a - b)) {
      count += w;
      if (count >= target) return v;
    }
    return 0;
  }
  for (const p of phases) {
    p.p95 = percentile(p.values, 0.95);
    p.success = (100 * p.ok) / p.requests;
    delete p.values;
  }
  // Report offered pressure, including requests timing out in a queue. Keep
  // each device's busiest one-second window visible even on an idle pool.
  for (const id of hardware.keys()) {
    const r = resources[id];
    const hosts = r.machines.map((lane, i) => {
      const machine = 'M' + String(lane.machineId ?? i + 1).padStart(2, '0');
      const row = { machine, cpu: 0, disk: 0, network: 0 };
      let wait = 0,
        count = 0;
      for (const m of lane.phases) {
        r.work += m.work / r.lanes;
        for (const key of devices) row[key] = Math.max(row[key], m.hardware[key] / 1000);
        for (const sample of m.samples.values()) {
          wait += sample.wait;
          count += sample.count;
        }
      }
      return { ...row, queue: count ? wait / count : 0 };
    });
    const peak = (row) => Math.max(row.cpu, row.disk, row.network);
    const busiest = hosts.reduce((a, b) => peak(a) >= peak(b) ? a : b);
    r.hardware = {
      name: r.name,
      machine: busiest.machine,
      queue: r.calls ? r.wait / r.calls : 0,
      hosts,
    };
    for (const key of devices) r.hardware[key] = Math.max(...hosts.map((row) => row[key]));
  }
  const pools = Object.values(resources).sort((a, b) => b.work - a.work);
  return {
    p50: percentile(values, 0.5),
    p95: percentile(values, 0.95),
    p99: percentile(values, 0.99),
    success: (100 * good) / total,
    throughput: good / 6,
    requests: total,
    units: pools.reduce((a, r) => a + r.price, 0),
    pools,
    phases,
    samples,
  };
}
if (typeof module !== 'undefined') module.exports = { workloadSteps, simulatePaths, prepareStep };
