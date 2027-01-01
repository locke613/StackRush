'use strict';
// Fictional USD rates. Machines are provisioned all month even when idle.
const billingModel = (() => {
  const fleet = typeof module === 'undefined' ? trafficModel : require('./traffic');
  // USD per machine-month, USD per million operations
  const rates = {
    api: [36, 0.025],
    custom: [36, 0.025],
    redis: [48, 0.012],
    mysql: [86, 0.14],
    spanner: [300, 0],
    kafka: [74, 0.06],
    etcd: [32, 0.05],
    s3: [8, 0.42],
    cdn: [12, 0.09],
    lb: [24, 0.01],
    limit: [25, 0.01],
  };
  const defaults = {
    hours: 730,
    budget: 1500,
    cluster: 12,
    network: 0.06,
    disk: 0.08,
    storage: 100,
    rps: 1000,
    machines: {},
  };
  function price(n, cfg = {}, options = defaults) {
    const type = { db: 'mysql', cache: 'redis', queue: 'kafka' }[n.type] || n.type;
    const [monthly, unit] = rates[type];
    const factors = {
      spanner: n.spanner?.topology === 'regional' ? 1 : n.spanner?.topology === 'west' ? 2.1 : 1.8,
      api: (cfg.cpu || 8) / 8,
      mysql: (cfg.pool || 32) / 32,
      redis: (cfg.cacheSlots || 24) / 24,
    };
    const factor = n.hardware && (type === 'redis' || type === 'etcd')
      ? (typeof module === 'undefined' ? hardwareModel : require('./hardware')).factor(n.hardware)
      : factors[type] || 1;
    return { machine: (options.machines?.[type] ?? monthly) * factor, unit, type };
  }
  function benchmark(result) {
    const seconds = result.phases.length;
    return {
      calls: Object.fromEntries(result.pools.map((r) => [r.id, r.calls / seconds])),
      bytes: result.pools.find((r) => r.id === 'wire').bytes / seconds,
      rps: result.requests / seconds,
      good: result.throughput,
    };
  }
  function manual(batch, rps) {
    const weight = rps / batch.length;
    const traffic = { calls: {}, bytes: 0, good: 0, rps };
    function count(id, operations = 1) {
      traffic.calls[id] = (traffic.calls[id] || 0) + operations * weight;
    }
    for (const e of batch) {
      const lb = e.out.lb;
      const forwarded = !lb || e.out.workerIndex != null;
      if (lb) count(lb.id);
      if (forwarded) count('api' + e.api);
      const bytes = new TextEncoder().encode(JSON.stringify([e.input, e.out.body])).length;
      traffic.bytes += bytes * weight * (lb && forwarded ? 2 : 1);
      if (e.out.status >= 200 && e.out.status < 400) traffic.good += weight;
      for (const t of e.traces)
        if (t.id != null) {
          // Replication consumes service operations but no client-facing bandwidth.
          const peers = t.hardware?.peer && t.write && (!t.error || t.noReply) ? t.hardware.online - 1 : 0;
          count(t.id, 1 + (t.copies?.length || peers));
          if (!t.local) traffic.bytes += (t.bytes || t.hardware?.bytes || 100) * weight;
        }
    }
    return traffic;
  }
  function challenge(report) {
    const calls = {};
    for (const [id, s] of Object.entries(report.stats)) calls[id] = s.rps + (s.fills || 0);
    return {
      calls,
      bytes: report.bytes,
      rps: report.rps,
      good: ((report.readRps + report.writeRps) * report.success) / 100,
    };
  }
  function estimate(graph, traffic, options = defaults, cfg = {}) {
    const seconds = options.hours * 3600;
    const rows = graph.nodes
      .filter((n) => n.type !== 'user')
      .map((n) => {
        const count = fleet.sizeOf(n);
        const { machine, unit, type } = price(n, cfg, options);
        const rate = traffic?.calls['api' + n.id] ?? traffic?.calls[n.id] ?? 0;
        const fixed = options.cluster + count * machine;
        const variable = ((rate * seconds) / 1e6) * unit;
        return { id: n.id, type, count, machine, unit, rate, fixed, variable, total: fixed + variable };
      });
    const gb = ((traffic?.bytes || 0) * seconds) / 1e9;
    const storage = options.storage * options.disk;
    const network = gb * options.network;
    const compute = rows.reduce((s, r) => s + r.fixed, 0);
    const operations = rows.reduce((s, r) => s + r.variable, 0);
    const fixed = compute + storage,
      variable = operations + network,
      total = fixed + variable;
    const successful = (traffic?.good || 0) * seconds;
    return {
      rows,
      gb,
      network,
      storage,
      operations,
      compute,
      fixed,
      variable,
      total,
      perMillion: successful ? (total * 1e6) / successful : null,
    };
  }
  return { rates, defaults, price, estimate, benchmark, manual, challenge };
})();
if (typeof module !== 'undefined') module.exports = billingModel;
