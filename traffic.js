'use strict';
if (typeof module !== 'undefined') var ui = require('./messages').messagesFor('zh');
// Cohorts represent simulated audiences, not distinct application accounts.
const trafficModel = (() => {
  const names = ['Web', 'iOS', 'Android', ui.desktop];
  function client(input) {
    return String(
      input?.client_id ?? input?.clientId ?? input?.client_key ?? input?.tenant_id ?? 'Web'
    ).slice(0, 80);
  }
  function audience(labels = names) {
    return new Map(
      [...new Set(labels)].map((name) => [
        name,
        { name, active: 1000, streak: 0, failure: 0, lost: 0, rate: 0, history: [] },
      ])
    );
  }
  function advance(users, samples) {
    const groups = new Map();
    for (const { name, total, ok } of samples) {
      if (!users.has(name)) users.set(name, audience([name]).get(name));
      const group = groups.get(name) || { total: 0, ok: 0 };
      group.total += total;
      group.ok += ok;
      groups.set(name, group);
    }
    for (const row of users.values()) {
      const { total, ok } = groups.get(row.name) || { total: 0, ok: 0 };
      row.rate = total;
      row.failure = total ? Math.max(0, Math.min(1, 1 - ok / total)) : 0;
      row.streak = row.failure >= 0.2 - 1e-10 ? row.streak + 1 : 0;
      row.lost = row.streak >= 3 ? Math.round(row.active * 0.1 * row.failure) : 0;
      row.active -= row.lost;
      row.history.push({ failure: row.failure, rate: total, lost: row.lost });
      if (row.history.length > 20) row.history.shift();
    }
    return snapshot(users);
  }
  function snapshot(users) {
    const rows = [...users.values()];
    const active = rows.reduce((a, b) => a + b.active, 0),
      initial = rows.length * 1000;
    return {
      initial,
      active,
      lost: initial - active,
      delta: rows.reduce((a, b) => a + b.lost, 0),
      rows,
    };
  }
  function retained(wave, users) {
    const scaled = [...wave];
    scaled[7] = Object.fromEntries([...users].map(([name, c]) => [name, c.active / 1000]));
    return scaled;
  }
  const baseCount = (type) =>
    type === 'api' || type === 'etcd' ? 3 : type === 'db' || type === 'mysql' ? 4 : 1;
  function sizeOf(n) {
    if (n.cluster) return n.cluster.members.length;
    const type = n.type || n.kind;
    const v = type === 'db' || type === 'mysql' ? n.shards : type === 'etcd' ? n.members : n.servers;
    return Number.isInteger(v) && v >= 1 && v <= 16 ? v : baseCount(type);
  }
  function resize(n, count) {
    if (n.cluster) throw Error(ui.mcBuild);
    if (!Number.isInteger(count) || count < 1 || count > 16) throw Error(ui.enter116Servers);
    if (n.type === 'etcd') {
      if (![3, 5, 7].includes(count)) throw Error(ui.etcdSupports35Or7);
      if (n.failed > count) throw Error(ui.restoreOfflineMembersFirst);
      n.members = count;
    } else if (['mysql', 'db'].includes(n.type)) n.shards = count;
    else n.servers = count;
  }
  const isWrite = (op) =>
    ![
      'get',
      'hget',
      'hgetall',
      'zrange',
      'ttl',
      'query',
      'readAt',
      'one',
      'all',
      'getObject',
      'listObjects',
      'consume',
    ].includes(op);
  function keyFor(kind, t, input, field) {
    const key = kind === 'mysql' ? input[field] ?? t.routeKey : t.routeKey;
    return String(key ?? input.key ?? input.id ?? input.table ?? input[field] ?? ui.noKey).slice(
      0,
      kind === 'redis' ? 1024 : 96
    );
  }
  // The challenge engine uses fractional demand, so round-robin front ends
  // divide each cohort evenly. SQL machines instead own specific shards.
  function spread(n, s, wait) {
    if (s.machines) return s.machines;
    const count = sizeOf(n),
      online = Math.max(0, count - (n.type === 'etcd' ? n.failed : 0));
    return Array.from({ length: count }, (_, i) => {
      const m = machine();
      if (i >= online) {
        m.down = true;
        return m;
      }
      m.reads = (s.rps - s.writes) / online;
      m.writes = s.writes / online;
      m.errors = s.dropped / online;
      m.wait = (wait * s.rps) / online;
      m.load = s.load;
      return m;
    });
  }
  function health(m, avg = 0) {
    if (m.down) return ['offline', ui.offline];
    const volume = m.reads + m.writes;
    if (!volume) return ['idle', ui.idle];
    if (m.load >= 0.95 || (m.load >= 0.65 && m.load >= 1.8 * avg))
      return ['hot', m.load >= 0.95 ? ui.overload : ui.hotspot];
    if (m.errors / volume >= 0.2) return ['hot', ui.error2];
    if (m.load >= 0.75 || m.errors > 0 || m.wait / volume > 50) return ['warm', ui.warning];
    return ['good', ui.healthy];
  }
  function machine() {
    return { work: 0, load: 0, reads: 0, writes: 0, wait: 0, errors: 0, keys: new Map() };
  }
  function visit(m, key, write, rate, work, wait = 0, errors = 0) {
    m[write ? 'writes' : 'reads'] += rate;
    m.work += work;
    m.wait += wait;
    m.errors += errors;
    const k = m.keys.get(key) || { key, rate: 0, work: 0, writes: 0 };
    k.rate += rate;
    k.work += work;
    if (write) k.writes += rate;
    m.keys.set(key, k);
  }
  function diagnose(machines) {
    const peak = machines.reduce((i, m, j) => (m.load > machines[i].load ? j : i), 0);
    const load = machines[peak].load,
      avg = machines.reduce((a, b) => a + b.load, 0) / machines.length;
    const skew = avg > 0 ? load / avg : 0;
    const hotspot = load >= 0.95 || (load >= 0.65 && skew >= 1.8);
    return { peak, load, avg, skew, hotspot };
  }
  function link(frame, from, to, count, write, failed = 0, missing = 0) {
    const key = from + '-' + to;
    const route = (frame.lines[key] ??= { total: 0, writes: 0, failed: 0, returned: 0, rejected: 0 });
    route.total += count;
    route.writes += write ? count : 0;
    route.failed += failed;
    route.returned += Math.max(0, count - missing);
    if (failed - missing > 1e-8) route.rejected += failed - missing;
    return route;
  }
  // Each replay second is an immutable view. Seeking never changes the population.
  function replay(result) {
    const users = audience(result.samples.map((s) => client(s.step.input)));
    const perPhase = result.samples.length / result.phases.length;
    return result.phases.map((p, index) => {
      const group = result.samples.slice(index * perPhase, (index + 1) * perPhase);
      const clients = structuredClone(
        advance(
          users,
          group.map((s) => ({ name: client(s.step.input), total: s.requests, ok: s.ok }))
        )
      );
      const frame = { clients, stats: {}, lines: {}, rate: p.rate, success: p.success, index };
      for (const pool of result.pools) {
        if (pool.id === 'wire') continue;
        const id = Number(String(pool.id).replace('api', ''));
        const machines = pool.machines?.map((m) => m.phases[index]);
        const stat = { load: 0, rate: 0, machines };
        if (machines) {
          for (const m of machines) m.load = m.work / 1000;
          Object.assign(stat, diagnose(machines));
        }
        frame.stats[id] = stat;
      }
      for (const s of group) {
        const { api, lb } = s.step;
        if (!api) continue;
        const write = !/^(GET|HEAD) /.test(s.step.path);
        link(
          frame,
          0,
          lb?.id ?? api,
          s.requests,
          write,
          s.requests - s.ok,
          s.timedOut || 0
        );
        for (const op of s.path) {
          if (!op.visits) continue;
          const stat = frame.stats[op.from == null ? api : op.id];
          if (!stat) continue;
          stat.rate += op.visits;
          if (!stat.machines) stat.load += op.demand / 1000;
          if (lb && op.from == null) {
            // Only forwarded attempts reach the API. A timeout in the LB
            // queue cannot create a phantom backend request or reply.
            const forwardedErrors = Math.max(0, op.visits - s.ok);
            const missing = Math.max(0, op.visits - (s.requests - s.timedOut));
            link(frame, lb.id, api, op.visits, write, forwardedErrors, missing);
          } else if (op.from != null && op.from !== op.id && op.id !== lb?.id)
            link(frame, op.from, op.id, op.visits, op.write, op.failures, op.missing || 0);
        }
      }
      return frame;
    });
  }
  return {
    names,
    baseCount,
    sizeOf,
    resize,
    isWrite,
    keyFor,
    spread,
    health,
    client,
    audience,
    advance,
    snapshot,
    retained,
    machine,
    visit,
    diagnose,
    link,
    replay,
  };
})();
if (typeof module !== 'undefined') module.exports = trafficModel;
