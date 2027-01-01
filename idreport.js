'use strict';
const idReport = (() => {
  const [design, audit, codec, ticket] =
    typeof module === 'undefined'
      ? [idDesign, idAudit, idCodec, ticketModel]
      : [require('./idmachine'), require('./idaudit'), require('./idcodec'), require('./ticket')];
  // Keep only a short trace and the first failing pairs in the downloadable report.
  function compare(config, rows) {
    function summarize(events) {
      const a = audit.check(events, config);
      if (a.p99 > config.targetMs)
        a.examples.latency = [events.find((e) => !e.error && e.finish - e.at === a.p99)];
      a.pass = a.unique === a.total && !a.localBackwards && !a.outOfOrder && a.p99 <= config.targetMs;
      a.sample = events.slice(0, Math.min(16, config.workers + 1));
      return a;
    }
    function mysql(blockSize) {
      const { events, ...sql } = ticket.simulate({
        ...config,
        blockSize,
        outage: config.fault === 'outage',
      });
      const wait = Array(80).fill(0);
      for (const e of events) {
        const bucket = Math.min(79, Math.floor((e.at / config.durationMs) * 80));
        wait[bucket] = Math.max(e.queueMs, wait[bucket]);
      }
      return { ...summarize(events), sql, wait };
    }
    const events = design.events(config, rows);
    const snow = summarize(events);
    verifyLayout(events, config, snow);
    return { config, runs: { snow, single: mysql(1), block: mysql(config.blockSize) } };
  }

  // Validate the declared layout even when the player's code bypasses pack().
  // A clock field may advance during a requested wait, never beyond completion.
  function verifyLayout(events, config, result) {
    const bits = codec.layout(config);
    result.mismatches = 0;
    for (const w of result.byWorker) w.mismatches = 0;
    for (const e of events) {
      if (e.error) continue;
      let parts;
      try {
        parts = bits.unpack(e.id);
      } catch {
        continue;
      }
      const i = e.worker;
      const node = config.nodes[config.fault === 'duplicate' && i === 1 ? 0 : i];
      const rollback = config.fault === 'rollback' && i === 0 && e.at >= config.durationMs / 2;
      const delta =
        config.start - config.epoch + config.nodes[i].skew - (rollback ? config.rollbackMs : 0);
      const min = Math.floor((delta + Math.floor(e.at)) / config.tickMs);
      const max = Math.floor((delta + Math.floor(e.finish)) / config.tickMs);
      if (
        parts.region !== String(node.region) ||
        parts.machine !== String(node.machine) ||
        BigInt(parts.time) < min ||
        BigInt(parts.time) > max
      ) {
        result.mismatches++;
        result.byWorker[i].mismatches++;
        result.examples.mismatches ??= [
          { ...e, expected: { region: node.region, machine: node.machine, min, max } },
        ];
        result.pass = false;
      }
    }
  }

  // Evaluate the same row at different loads, with and without API scale-out.
  // Use a common, healthy, one-second window, capped at 100,000 arrivals.
  function sweep(config) {
    const limit = 1000 / config.serviceMs;
    const rates = new Set(
      [0.5, 1, 2, 10].map((x) => Math.min(100000, Math.max(1, Math.round(x * limit))))
    );
    rates.add(Math.min(config.rps, 100000));
    return [...rates]
      .sort((a, b) => a - b)
      .map((rps) => {
        function run(workers, blockSize) {
          return ticket.simulate({
            ...config,
            rps,
            workers,
            blockSize,
            durationMs: 1000,
            outage: false,
          });
        }
        const one = run(1, 1);
        return {
          rps,
          one: one.throughput,
          many: run(16, 1).throughput,
          blocks: run(16, config.blockSize).throughput,
          queue: one.peakQueue,
        };
      });
  }
  return { compare, sweep };
})();
if (typeof module !== 'undefined') module.exports = idReport;
