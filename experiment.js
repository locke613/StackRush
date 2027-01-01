'use strict';

// A shared workload is independent of graph-local route and service IDs.
// Only the handler calls are sampled. The offered rates replay the same trace.
const experimentModel = (() => {
  const engine = typeof module === 'undefined' ? { prepareStep, simulatePaths } : require('./workload');
  const traffic = typeof module === 'undefined' ? trafficModel : require('./traffic');
  const billing = typeof module === 'undefined' ? billingModel : require('./billing');
  const labels = typeof module === 'undefined' ? ui : require('./messages').messagesFor('en');
  const seconds = 6;
  function sampleCount(n = 36) {
    if (!Number.isInteger(n) || n < 6 || n > 180 || n % seconds !== 0) throw Error(labels.trialSamples);
    return n;
  }
  const faultKinds = [
    'none',
    'duplicate',
    'flush',
    'partition',
    'region',
    'abort',
    'slow',
    'loss',
    'ack',
  ];

  function object(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }
  function steps(graph, requests, cfg = {}) {
    const total = sampleCount(cfg.samples);
    const perSecond = total / seconds;
    if (!Array.isArray(requests) || !requests.length || requests.length > total)
      throw Error(labels.expRequests.replace('36', total));
    const { fault = 'none', target, begin = 0, end = seconds } = cfg;
    if (!faultKinds.includes(fault)) throw Error(labels.expFault + ' · ' + fault);
    if (
      fault !== 'none' &&
      (!Number.isInteger(begin) || !Number.isInteger(end) || begin < 0 || begin >= end || end > seconds)
    )
      throw Error(labels.expWindow);
    const node = target ? graph.nodes.find((n) => n.alias === target) : null;
    const applies = fault !== 'none' && (node || (fault === 'duplicate' && !target));
    if (node && fault === 'flush' && !['redis', 'cache', 'cdn'].includes(node.type || node.kind))
      throw Error(labels.expCache);
    if (node && ['region', 'abort'].includes(fault) && (node.type || node.kind) !== 'spanner')
      throw Error(labels.expSpanner);
    const prepared = new Map();
    const plan = Array.from(requests, (request, i) => {
      const label = labels.expRequest + ' ' + (i + 1) + ' · ';
      if (!object(request) || typeof request.route !== 'string' || !/^[A-Z]+ \/\S*$/.test(request.route))
        throw Error(label + labels.expRoute);
      if (!object(request.input)) throw Error(label + labels.expInput);
      if (
        request.advance !== undefined &&
        (!Number.isFinite(request.advance) || request.advance < 0 || request.advance > 31536000)
      )
        throw Error(label + labels.expAdvance);
      if (request.api != null && (!Number.isSafeInteger(request.api) || request.api < 1))
        throw Error(label + labels.expApi);
      const matches = graph.routes.filter(
        (r) =>
          r.method + ' ' + r.path === request.route && (request.api == null || request.api === r.api)
      );
      const route = matches[0];
      if (matches.length > 1) return { unreachable: request.route + ' · ' + labels.expAmbiguous };
      if (!prepared.has(route)) {
        try {
          prepared.set(route, engine.prepareStep(graph, route, {}));
        } catch (error) {
          // A broken handler in one candidate must not cancel the experiment.
          prepared.set(route, { unreachable: error.message });
        }
      }
      return prepared.get(route);
    });
    return Array.from({ length: total }, (_, i) => {
      const phase = Math.floor(i / perSecond);
      const active = applies && phase >= begin && phase < end;
      const duplicate = active && fault === 'duplicate' && i % 2 === 1;
      const index = (duplicate ? i - 1 : i) % requests.length;
      const { route, input, advance } = requests[index];
      return {
        ...plan[index],
        path: route,
        input: structuredClone(input),
        phase,
        requestIndex: index,
        businessKey: cfg.key || 'key',
        advance: duplicate ? 0 : advance ?? (i && i % perSecond === 0 ? 1 : 0),
        effects: active ? [{ kind: fault, id: node?.id }] : [],
        flushes: active && fault === 'flush' && i === begin * perSecond ? [node.id] : [],
        duplicate: !!duplicate,
      };
    });
  }

  function validateBatch(plan, data) {
    const total = sampleCount(plan?.length);
    if (plan?.length !== total || !Array.isArray(data?.responses) || data.responses.length !== total)
      throw Error(labels.expBatch.replaceAll('36', total));
    return total;
  }
  function history(plan, data) {
    const total = validateBatch(plan, data);
    const calls = Array.from({ length: total }, () => []);
    for (const t of data.traces || []) if (t.id != null) calls[t.idx].push(t.name + '.' + t.op);
    return plan.map((step, i) => {
      const out = data.responses[i];
      return {
        i,
        phase: step.phase,
        route: step.path,
        input: step.input,
        status: out.status,
        body: out.body ?? null,
        error: out.error || '',
        ms: out.ms,
        cpuMs: out.cpuMs || 0,
        worker: out.workerIndex ?? out.idWorker ?? null,
        calls: calls[i],
      };
    });
  }

  function hotspot(pools) {
    let peak = 0,
      name = '',
      detail = null;
    for (const r of pools) {
      if (!r.machines) {
        if (r.work >= 0.95 * seconds * 1000 && r.work / (seconds * 1000) > peak) {
          name = r.name;
          peak = r.work / (seconds * 1000);
          detail = null;
        }
        continue;
      }
      for (let i = 0; i < seconds; i++) {
        const stat = traffic.diagnose(r.machines.map((m) => ({ load: m.phases[i].work / 1000 })));
        if (stat.hotspot && stat.load > peak) {
          name = r.name + ' · M' + String(r.machines[stat.peak].machineId ?? stat.peak + 1).padStart(2, '0');
          peak = stat.load;
          const phase = r.machines[stat.peak].phases[i];
          const top = [...phase.keys.values()].sort((a, b) => b.work - a.work)[0];
          const volume = phase.reads + phase.writes;
          detail = {
            phase: i,
            load: peak,
            wait: volume ? phase.wait / volume : 0,
            key: top?.key,
            share: volume && top ? top.rate / volume : 0,
          };
        }
      }
    }
    return { hotspot: name, pressure: detail };
  }

  function evaluate(plan, data, services, cfg, verdicts) {
    const total = validateBatch(plan, data);
    if (verdicts != null && (!Array.isArray(verdicts) || verdicts.length !== total))
      throw Error(labels.expVerdicts.replaceAll('36', total));
    const config = {
      cpu: 8,
      pool: 32,
      cacheSlots: 24,
      bandwidth: 1000,
      timeout: 500,
      success: 99,
      p95: 100,
      shape: 'steady',
      ...cfg,
    };
    if (
      !Array.isArray(config.rates) ||
      !config.rates.length ||
      config.rates.some((rps) => !Number.isFinite(rps) || rps <= 0)
    )
      throw Error(labels.expRates);
    for (const key of ['cpu', 'pool', 'cacheSlots', 'bandwidth', 'timeout', 'p95'])
      if (!Number.isFinite(config[key]) || config[key] <= 0)
        throw Error(key + ' · ' + labels.expPositive);
    if (!Number.isFinite(config.success) || config.success < 0 || config.success > 100)
      throw Error(labels.expSuccess);
    if (!['steady', 'burst'].includes(config.shape)) throw Error(labels.expShape);
    let checks = 0,
      firstFailure = null,
      maxPassingRps = 0;
    // Keep actual status codes in the worker history. Only the replay's copy is
    // normalized so an expected miss or rejection can satisfy a custom contract.
    const responses = data.responses.map((out, i) => {
      const verdict = verdicts == null ? out.status >= 200 && out.status < 400 : verdicts[i];
      if (typeof verdict !== 'boolean' && !(typeof verdict === 'string' && verdict.trim()))
        throw Error(labels.expVerdict + ' ' + (i + 1) + ' · ' + labels.expVerdictType);
      const valid = verdict === true && !plan[i].unreachable && !out.error;
      if (valid) checks++;
      else if (firstFailure === null) firstFailure = i;
      return { ...out, valid, status: valid ? 200 : out.status };
    });
    const replay = { responses, traces: data.traces || [] };
    const points = config.rates.map((rps) => {
      const result = engine.simulatePaths(plan, replay, services, { ...config, rps });
      const { success, p95, p99, throughput, pools } = result;
      const pass = checks === total && success >= config.success && p95 <= config.p95;
      if (pass) maxPassingRps = Math.max(maxPassingRps, rps);
      const phases = result.phases.map((p) => ({
        rate: p.rate,
        success: p.success,
        p95: p.p95,
        timeOut: p.timeOut,
        timeouts: p.timeOut,
      }));
      const resources = pools.map((r) => ({
        name: r.name,
        load: r.work / (seconds * 1000),
        wait: r.calls ? r.wait / r.calls : 0,
        peak: r.peak,
        calls: r.calls,
      }));
      return {
        rps,
        pass,
        success,
        p95,
        p99,
        throughput,
        traffic: billing.benchmark(result),
        timeouts: phases.reduce((n, p) => n + p.timeouts, 0),
        ...hotspot(pools),
        hardware: pools.filter((r) => r.hardware).map((r) => r.hardware),
        resources,
        phases,
      };
    });
    return { points, checks, total, firstFailure, maxPassingRps };
  }
  return { steps, history, evaluate, sampleCount };
})();
if (typeof module !== 'undefined') module.exports = experimentModel;
