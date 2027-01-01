'use strict';
// A single atomic UPDATE increments a shared MySQL counter by blockSize.
// The row lock is held only during serviceMs. The network round trip is
// outside the lock. Workers can request more blocks while old ones are in flight.
const ticketModel = (() => {
  function simulate({
    rps,
    durationMs,
    workers,
    blockSize = 1,
    serviceMs,
    networkMs = 0,
    timeoutMs,
    outage = false,
    seed = 0,
    signed = false,
  }) {
    const count = Math.ceil((rps * durationMs) / 1000);
    if (
      ![rps, durationMs, workers, blockSize].every((n) => Number.isSafeInteger(n) && n > 0) ||
      count > 100000 ||
      !Number.isSafeInteger(count * blockSize) ||
      !Number.isFinite(serviceMs) ||
      serviceMs <= 0 ||
      !Number.isFinite(networkMs) ||
      networkMs < 0 ||
      !Number.isFinite(timeoutMs) ||
      timeoutMs <= 0
    )
      throw RangeError('Invalid ticket workload');

    const limit = (1n << (signed ? 63n : 64n)) - 1n;
    if (
      (typeof seed === 'number' && !Number.isSafeInteger(seed)) ||
      !/^\d{1,20}$/.test(String(seed)) ||
      BigInt(seed) > limit
    )
      throw RangeError('Invalid starting counter');
    let counter = BigInt(seed);
    const increment = BigInt(blockSize);
    const down = outage ? durationMs / 3 : Infinity;
    const up = 2 * down;
    const oneWay = networkMs / 2;
    // A queued UPDATE has a lock wait budget. Never start a queued statement
    // after its budget expires. An immediately acquired lock can still commit
    // even if the client times out or loses the response during the outage.
    const waitBudget = Math.max(0, timeoutMs - serviceMs - networkMs);
    const epsilon = 1e-8;
    const blocks = new Map();
    const starts = [];
    const events = [];
    let available = 0,
      head = 0,
      calls = 0,
      committed = 0,
      lost = 0;
    let busyMs = 0,
      peakQueue = 0,
      maxQueueMs = 0,
      lastFinish = 0;
    let served = 0,
      servedInWindow = 0;
    for (let i = 0; i < count; i++) {
      const at = (i * 1000) / rps;
      const worker = i % workers;
      const event = { at, worker, finish: at, id: null, error: '', queueMs: 0, dbCall: false };
      let block = blocks.get(worker);
      if (!block || !block.remaining) {
        calls++;
        event.dbCall = true;
        const arrival = at + oneWay;
        const start = Math.max(arrival, available);
        const duringOutage = arrival >= down && arrival < up;
        const interrupted = arrival < down && start + serviceMs > down;
        const wait = start - arrival;
        if (duringOutage) {
          event.finish = arrival + oneWay;
          event.error = 'UNAVAILABLE';
        } else if (wait > waitBudget + epsilon) {
          event.finish = at + timeoutMs;
          event.queueMs = waitBudget;
          event.error = 'TIMEOUT';
        } else {
          // FIFO depth excludes the active transaction and expired admissions.
          while (head < starts.length && starts[head] <= arrival + epsilon) head++;
          if (wait > epsilon) starts.push(start);
          peakQueue = Math.max(peakQueue, starts.length - head);
          event.queueMs = wait;
          available = interrupted ? down : start + serviceMs;
          busyMs += Math.max(0, Math.min(available, durationMs) - start);
          event.finish = available + oneWay;
          if (interrupted) {
            event.error = 'UNAVAILABLE';
          } else if (counter + increment > limit) {
            event.error = 'EXHAUSTED';
          } else {
            committed++;
            counter += increment;
            if (arrival < down && event.finish >= down) event.error = 'UNAVAILABLE';
            if (event.finish > at + timeoutMs + epsilon) event.error = 'TIMEOUT';
            if (event.error) {
              lost += blockSize;
            } else {
              block = { ready: event.finish, next: counter - increment + 1n, remaining: blockSize };
              blocks.set(worker, block);
            }
          }
        }
      }
      if (event.finish > at + timeoutMs + epsilon) {
        event.finish = at + timeoutMs;
        event.error = 'TIMEOUT';
      }
      if (!event.error) {
        // Requests that share a pending reservation wait for the same reply.
        // Any remaining IDs are local and work even if MySQL then goes down.
        event.finish = Math.max(at, block.ready);
        event.id = String(block.next++);
        block.remaining--;
        served++;
        if (event.finish <= durationMs + epsilon) servedInWindow++;
      }
      maxQueueMs = Math.max(maxQueueMs, event.queueMs);
      lastFinish = Math.max(lastFinish, event.finish);
      events.push(event);
    }
    const allocated = committed * blockSize;
    return {
      events,
      calls,
      committed,
      allocated,
      lost,
      unused: allocated - served,
      capacity: (1000 * blockSize) / serviceMs,
      peakQueue,
      maxQueueMs,
      busyMs,
      utilization: Math.min(1, busyMs / durationMs),
      // Events and served include the drain. Throughput and utilization use
      // only the requested observation window, including cold start.
      served,
      servedInWindow,
      throughput: (servedInWindow * 1000) / durationMs,
      drainMs: Math.max(0, lastFinish - durationMs),
      counter: String(counter),
    };
  }
  return { simulate };
})();
if (typeof module !== 'undefined') module.exports = ticketModel;
