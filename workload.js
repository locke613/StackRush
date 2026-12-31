'use strict';
if (typeof module !== 'undefined') var ui = require('./messages').messagesFor('zh');
// Sample the actual handler on a private state copy, then replay those observed
// service paths through a deterministic, weighted discrete-event queue.
const capacityModel = typeof module === 'undefined' ? trafficModel : require('./traffic');
const routeHash = typeof module === 'undefined' ? stableHash : require('./policy').stableHash;
const workloadRedis = typeof module === 'undefined' ? redisRouting : require('./redis');
const faults = {
  none: ui.noFault,
  partition: ui.networkPartition,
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
  if (!r || !g.edges.some(([a, b]) => a === 0 && b === r.api))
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
  return {
    handler,
    language,
    library,
    input,
    api: r.api,
    servers: capacityModel.sizeOf(g.nodes?.find((n) => n.id === r.api) || { type: 'api' }),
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
function simulatePaths(steps, data, services, config) {
  const costs = {
    redis: [config.cacheSlots || 24, 1],
    mysql: [config.pool, 8],
    kafka: [40, 3],
    cdn: [64, 2],
    etcd: [12, 5],
    s3: [64, 7],
  };
  const resources = {};
  const routers = new Map();
  const create = (id, name, lanes, price) =>
    (resources[id] = { id, name, lanes, price, free: 0, work: 0, calls: 0, wait: 0, bytes: 0, peak: 0 });
  create('wire', ui.network, 1, config.bandwidth / 1000);
  function provision(id, name, n, slots, price) {
    const type = n.type || n.kind,
      count = capacityModel.sizeOf(n);
    const members = type === 'etcd' ? Math.max(0, count - (n.failed || 0)) : count;
    const lanes = slots / capacityModel.baseCount(type);
    const r = create(
      id,
      name,
      Math.max(1, members) * lanes,
      (price * count) / capacityModel.baseCount(type)
    );
    if (type === 'redis') routers.set(id, workloadRedis.create(count, n.routing));
    r.members = members;
    r.cursor = 0;
    r.kind = n.kind || type;
    r.machines = Array.from({ length: count }, (_, i) => ({ free: 0, lanes, phases: phasesFor(i) }));
    function phasesFor(i) {
      return Array.from({ length: 6 }, (_, phase) => ({
        ...capacityModel.machine(),
        samples: new Map(),
        down:
          i >= members ||
          !!n.offline ||
          !!steps[phase * 6]?.effects?.some((e) => e.id === id && e.kind === 'partition'),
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
      trace = data.traces.filter((t) => t.idx === i);
    const id = 'api' + (step.api || 0);
    if (!resources[id])
      provision(
        id,
        'API #' + (step.api || 0),
        { type: 'api', servers: step.servers },
        config.cpu,
        config.cpu * 0.7
      );
    const path = [{ id, ms: 0.55, key: step.path, write: !/^(GET|HEAD) /.test(step.path) }];
    let clock = out.time;
    for (const t of trace.filter((t) => t.id != null)) {
      if (t.time > clock) path.push({ ms: t.time - clock });
      const bytes = t.bytes || 100;
      if (!t.local) path.push({ id: 'wire', ms: bytes / (config.bandwidth * 125), bytes });
      const kind = resources[t.id].kind;
      const op = {
        id: t.id,
        from: t.from ?? step.api,
        ms: t.ms,
        bytes,
        failed: !!(t.error || t.loaderError),
        noReply: !!t.noReply,
        write: capacityModel.isWrite(t.op),
        key: capacityModel.keyFor(kind, t, step.input, step.businessKey),
        call: t,
      };
      if (routers.has(t.id)) op.machine = routers.get(t.id).owner(op.key);
      else if (kind !== 'etcd') op.machine = routeHash(op.key) % resources[t.id].machines.length;
      path.push(op);
      clock = t.time + t.ms;
    }
    if (out.time + out.ms > clock) path.push({ ms: out.time + out.ms - clock });
    const bytes = new TextEncoder().encode(JSON.stringify([step.input, out.body])).length;
    path.push({ id: 'wire', ms: bytes / (config.bandwidth * 125), bytes });
    return {
      step,
      out,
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
    const count = Math.min(1200, Math.max(6, Math.ceil(p.rate / 6) * 6));
    for (let j = 0; j < count; j++) {
      const at = i * 1000 + (j * 1000) / count;
      push({
        start: at,
        at,
        weight: p.rate / count,
        sample: samples[i * 6 + (j % 6)],
        phase: p,
        index: 0,
        wait: 0,
      });
    }
  }
  const values = [];
  let total = 0,
    good = 0;
  while (queue.length) {
    const e = pop(),
      s = e.sample,
      p = e.phase,
      op = s.path[e.index++],
      elapsed = e.at - e.start;
    if (!op || elapsed > config.timeout) {
      const timed = elapsed > config.timeout,
        ms = Math.min(elapsed, config.timeout);
      p.requests += e.weight;
      s.requests += e.weight;
      total += e.weight;
      const expected =
        config.scenario === 'absent' ? s.out.status === 404 : s.out.status >= 200 && s.out.status < 400;
      const success = !timed && s.out.valid !== false && expected;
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
      const lane = r.machines?.[op.machine ?? r.cursor++ % Math.max(1, r.members)] || r;
      const delay = Math.max(0, lane.free - e.at);
      const demand = (op.failed ? Math.min(op.ms, 1) : op.ms) * e.weight;
      const fail = op.failed || elapsed + delay + op.ms > config.timeout;
      if (r.id !== 'wire') {
        op.visits = (op.visits || 0) + e.weight;
        op.failures = (op.failures || 0) + (fail ? e.weight : 0);
        op.demand = (op.demand || 0) + demand / r.lanes;
        if (op.noReply || elapsed + delay + op.ms > config.timeout)
          op.missing = (op.missing || 0) + e.weight;
      }
      if (lane !== r) {
        const m = lane.phases[s.step.phase];
        const api = op.from == null;
        const errors = !api && fail ? e.weight : 0;
        capacityModel.visit(
          m,
          op.key,
          op.write,
          e.weight,
          demand / lane.lanes,
          delay * e.weight,
          errors
        );
        const item = m.samples.get(op) || {
          index: s.sampleIndex,
          count: 0,
          wait: 0,
          errors: 0,
          call: op.call,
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
      r.wait += delay * e.weight;
      r.calls += e.weight;
      r.bytes += (op.bytes || 0) * e.weight;
      e.at += delay;
      e.wait += delay;
      if (e.at - e.start <= config.timeout) {
        lane.free = e.at + demand / lane.lanes;
        r.work += demand / r.lanes;
        r.peak = Math.max(r.peak, delay);
      }
    }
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
