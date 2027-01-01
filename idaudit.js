'use strict';

const idAudit = {
  // Input order is request arrival order, even if responses finished out of order.
  // Only successful, in-range results can participate in an ID comparison.
  check(events, { durationMs, workers, signed = true, toleranceMs = 0 }) {
    const limit = 1n << (signed ? 63n : 64n);
    const byWorker = Array.from({ length: workers }, () => ({
      total: 0,
      ok: 0,
      errors: 0,
      invalid: 0,
      duplicates: 0,
      localBackwards: 0,
      outOfOrder: 0,
      p99: 0,
    }));
    const previous = new Array(workers);
    const first = new Map();
    const values = new Array(events.length);
    const examples = {};
    const errorsByCode = new Map();
    const latencies = [];
    const workerLatencies = Array.from({ length: workers }, () => []);
    let elapsed = durationMs,
      errors = 0,
      invalid = 0,
      duplicates = 0,
      localBackwards = 0,
      outOfOrder = 0;
    let cursor = 0,
      high;

    for (let i = 0; i < events.length; i++) {
      const event = events[i];
      const { at, finish, worker, id, error } = event;
      const host = byWorker[worker];
      host.total++;
      elapsed = Math.max(elapsed, finish);
      if (error) {
        errors++;
        host.errors++;
        errorsByCode.set(error, (errorsByCode.get(error) || 0) + 1);
        examples.errors ??= [event];
        continue;
      }

      // Treat "001" and "1" as the same numeric ID. Never round via Number
      // or parse an arbitrarily large integer supplied by a custom generator.
      const digits = typeof id === 'string' && /^[0-9]+$/.test(id) ? id.replace(/^0+/, '') || '0' : '';
      const value = digits && digits.length <= 20 ? BigInt(digits) : limit;
      if (value >= limit) {
        invalid++;
        host.invalid++;
        examples.invalid ??= [event];
        continue;
      }
      values[i] = value;
      host.ok++;
      const latency = finish - at;
      latencies.push(latency);
      workerLatencies[worker].push(latency);

      const original = first.get(value);
      if (original) {
        duplicates++;
        host.duplicates++;
        examples.duplicates ??= [event, original];
      } else first.set(value, event);

      const prev = previous[worker];
      if (prev !== undefined && value <= values[prev]) {
        localBackwards++;
        host.localBackwards++;
        examples.localBackwards ??= [event, events[prev]];
      }
      previous[worker] = i;

      // Keep only the largest eligible ID. Checking every pair would make
      // clock-skew experiments quadratic. Exact tolerance boundaries are allowed.
      while (cursor < i && events[cursor].at + toleranceMs < at) {
        const older = values[cursor];
        if (older !== undefined && (high === undefined || older > values[high])) high = cursor;
        cursor++;
      }
      if (high !== undefined && value < values[high]) {
        outOfOrder++;
        host.outOfOrder++;
        examples.outOfOrder ??= [event, events[high]];
      }
    }
    function p99(samples) {
      if (!samples.length) return 0;
      samples.sort((a, b) => a - b);
      return samples[Math.ceil((samples.length * 99) / 100) - 1];
    }
    byWorker.forEach((host, worker) => {
      host.p99 = p99(workerLatencies[worker]);
    });
    return {
      total: events.length,
      ok: latencies.length,
      unique: first.size,
      errors,
      invalid,
      duplicates,
      localBackwards,
      outOfOrder,
      p99: p99(latencies),
      throughput: elapsed > 0 ? (first.size * 1000) / elapsed : 0,
      byWorker,
      examples,
      errorCodes: Object.fromEntries(errorsByCode),
    };
  },
};
if (typeof module !== 'undefined') module.exports = idAudit;
