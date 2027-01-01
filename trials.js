'use strict';
// A workload and its oracle belong to the project, separate from each design.
// A run never uses a live database or runs player code in the browser realm.
const trialModel = (() => {
  const engine = typeof module === 'undefined' ? experimentModel : require('./experiment');
  const words = typeof module === 'undefined' ? ui : require('./messages').messagesFor('en');

  function defaults(requests) {
    return {
      samples: 36,
      goal: '',
      requests: JSON.stringify(requests, null, 2),
      generate: false,
      generator: `return Array.from({length: count}, (_, i) => {
  const r = input[i % input.length];
  return { ...r, input: { ...r.input, seq: i } };
});`,
      rule: 'http',
      field: 'id',
      oracle: `const { history, stores } = input;
return history.map((r, i) => {
  if (r.status !== 200) return "HTTP " + r.status;
  return true;
});`,
      rates: '100, 1000, 5000, 15000',
      success: 99,
      p95: 100,
      timeout: 500,
      shape: 'steady',
      key: 'key',
      fault: 'none',
      target: '',
      begin: 2,
      end: 4,
      cpu: 8,
      pool: 32,
      cacheSlots: 24,
      bandwidth: 1000,
    };
  }
  function clean(raw) {
    const result = defaults([]);
    for (const key in result) {
      const v = raw?.[key];
      if (typeof v !== typeof result[key]) throw Error(words.trialInvalid + ' · ' + key);
      if (typeof v === 'string' && v.length > (key === 'requests' ? 300000 : 20000))
        throw Error(words.trialTooLarge + ' · ' + key);
      result[key] = v;
    }
    if (
      !['http', 'unique', 'expected', 'reference', 'custom'].includes(result.rule) ||
      !['steady', 'burst'].includes(result.shape) ||
      !['none', 'duplicate', 'ack', 'partition', 'region', 'abort', 'slow', 'loss', 'flush'].includes(
        result.fault
      )
    )
      throw Error(words.trialInvalid);
    return result;
  }
  function config(raw) {
    const plan = clean(raw);
    engine.sampleCount(plan.samples);
    const rates = [
      ...new Set(
        plan.rates
          .split(/[,，\s]+/)
          .filter(Boolean)
          .map(Number)
      ),
    ].sort((a, b) => a - b);
    if (
      !rates.length ||
      rates.length > 8 ||
      rates.some((n) => !Number.isSafeInteger(n) || n <= 0 || n > 2000000)
    )
      throw Error(words.trialRatesHelp);
    for (const [k, min, max] of [
      ['success', 0, 100],
      ['p95', 0.01, 60000],
      ['timeout', 1, 60000],
      ['begin', 0, 5],
      ['end', 1, 6],
      ['cpu', 1, 512],
      ['pool', 1, 2048],
      ['bandwidth', 1, 100000],
      ['cacheSlots', 1, 1024],
    ]) {
      const value = plan[k];
      if (
        !Number.isFinite(value) ||
        value < min ||
        value > max ||
        (!['p95', 'success'].includes(k) && !Number.isInteger(value))
      )
        throw Error(words.trialInvalid + ' · ' + k);
    }
    if (plan.fault !== 'none' && plan.begin >= plan.end) throw Error(words.recoveryTimeMustBeLaterThan);
    if (plan.rule === 'unique' && !plan.field.trim()) throw Error(words.trialField);
    if (['none', 'duplicate'].includes(plan.fault)) plan.target = '';
    else if (!plan.target) throw Error(words.connectAServiceFirst);
    return { ...plan, rates };
  }
  async function generate(config, worker) {
    const count = engine.sampleCount(config.samples);
    const input = JSON.parse(config.requests);
    const requests = config.generate
      ? (await worker({ cmd: 'experiment', source: config.generator, input, count })).value
      : input;
    if (!Array.isArray(requests) || !requests.length || requests.length > count)
      throw Error(words.expRequests.replace('36', count));
    // Bound the expanded sequence before copying a potentially large payload hundreds of times.
    const bytes = requests.map((r) => new TextEncoder().encode(JSON.stringify(r)).length);
    let used = 0;
    for (let i = 0; i < count; i++) {
      used += bytes[i % bytes.length];
      if (used > 2000000) throw Error(words.trialTooLarge);
    }
    if (
      config.rule === 'expected' &&
      requests.some((r) => !r || (!Object.hasOwn(r, 'expected') && !Object.hasOwn(r, 'status')))
    )
      throw Error(words.trialExpectedHint);
    return requests;
  }
  function equal(a, b) {
    if (a === b) return true;
    if (
      !a ||
      !b ||
      typeof a !== 'object' ||
      typeof b !== 'object' ||
      Array.isArray(a) !== Array.isArray(b)
    )
      return false;
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]))
    );
  }
  function assertions(config, history, reference) {
    const seen = new Map();
    return history.map((row, i) => {
      const ok = row.status >= 200 && row.status < 400;
      if (config.rule === 'reference') {
        const ref = reference?.[i];
        if (!ref || ref.error || ref.status >= 500) return words.trialReferenceError;
        if (row.status !== ref.status) return 'HTTP ' + row.status + ' ≠ ' + ref.status;
        return (
          equal(row.body, ref.body) || words.trialMismatch + ' ' + JSON.stringify(ref.body).slice(0, 150)
        );
      }
      if (config.rule === 'expected') {
        if (row.status !== (row.request.status ?? 200))
          return 'HTTP ' + row.status + ' ≠ ' + (row.request.status ?? 200);
        if (Object.hasOwn(row.request, 'expected') && !equal(row.body, row.request.expected))
          return words.trialMismatch + ' ' + JSON.stringify(row.request.expected).slice(0, 150);
        return true;
      }
      if (!ok) return 'HTTP ' + row.status;
      if (config.rule !== 'unique') return true;
      const field = config.field.trim();
      let value = row.body;
      if (field !== '$')
        for (const k of field.split('.'))
          value = value != null && Object.hasOwn(value, k) ? value[k] : undefined;
      if (
        !['number', 'string'].includes(typeof value) ||
        value === '' ||
        (typeof value === 'number' && !Number.isSafeInteger(value))
      )
        return words.trialAbsent + ' · ' + field;
      const key = String(value);
      if (seen.has(key)) return words.trialAgain + ' #' + (1 + seen.get(key));
      seen.set(key, i);
      return true;
    });
  }
  // Only expose the same bounded, decoded data shown in Service data to an oracle.
  function inspect(services, data) {
    return Object.fromEntries(
      services.map((n) => {
        const store = data.state.stores[n.id];
        return [n.alias, n.kind === 'custom' ? store?.world ?? null : data.views?.[n.id] ?? store?.items ?? []];
      })
    );
  }
  async function run(designs, plan, { worker, servicesFor, estimate, progress = () => {} }) {
    const cfg = config(plan);
    const count = cfg.samples;
    if (cfg.rule === 'reference' && designs.length < 2) throw Error(words.trialReference);
    if (cfg.target && !designs.some((d) => d.graph.nodes.some((n) => n.alias === cfg.target)))
      throw Error(words.trialNoService);
    const requests = await generate(cfg, worker);
    const runs = [];
    let reference = null;
    for (const [index, entry] of designs.entries()) {
      const { name, graph } = entry;
      progress(index);
      try {
        const services = servicesFor(graph.routes[0].api, graph);
        const steps = engine.steps(graph, requests, cfg);
        const data = await worker(
          { cmd: 'test', steps, services, state: { time: 0, stores: {} } },
          graph
        );
        const history = engine.history(steps, data);
        for (const row of history) row.request = requests[steps[row.i].requestIndex];
        if (index === 0 && designs.length > 1) reference = history;
        const verdicts =
          cfg.rule === 'custom'
            ? (
                await worker({
                  cmd: 'experiment',
                  source: cfg.oracle,
                  count,
                  input: {
                    history,
                    reference,
                    stores: inspect(services, data),
                    machines: data.state.machines || {},
                  },
                })
              ).value
            : assertions(cfg, history, reference);
        if (!Array.isArray(verdicts) || verdicts.length !== count)
          throw Error(words.trialVerdict.replaceAll('36', count));
        const report = engine.evaluate(steps, data, services, cfg, verdicts);
        for (const point of report.points) point.cost = estimate(graph, point.traffic, cfg).total;
        runs.push({ name, report, history, verdicts, cost: report.points.at(-1).cost });
      } catch (e) {
        runs.push({ name, error: e.message || String(e) });
      }
    }
    return { config: cfg, requests, runs };
  }
  return { defaults, clean, config, generate, assertions, run };
})();
if (typeof module !== 'undefined') module.exports = trialModel;
