'use strict';
if (typeof module !== 'undefined') var ui = require('./messages').messagesFor('zh');
// Exact search for a single register with a bounded number of completed operations.
// A write that timed out can still have taken effect. Leave it pending in the search.
function checkRegister(history) {
  const h = history.filter((o) => o.status === 'ok' || o.type === 'write');
  if (h.length > 12) return { unknown: true, message: ui.moreThan12OperationsPleaseReset };
  const before = h.map((o, j) =>
    h.reduce(
      (mask, t, i) =>
        t.status === 'ok' && (t.end < o.start || (t.end === o.start && i < j)) ? mask | (1 << i) : mask,
      0
    )
  );
  const required = h.reduce((mask, t, i) => (t.status === 'ok' ? mask | (1 << i) : mask), 0);
  const explored = new Set();
  function visit(mask, value) {
    if ((mask & required) === required) return [];
    const key = mask + '|' + value;
    if (explored.has(key)) return null;
    explored.add(key);
    for (let i = 0; i < h.length; i++) {
      const op = h[i];
      if (
        mask & (1 << i) ||
        (before[i] & mask) !== before[i] ||
        (op.type === 'read' && op.value !== value)
      )
        continue;
      const rest = visit(mask | (1 << i), op.type === 'write' ? op.value : value);
      if (rest) return [op.id, ...rest];
    }
    return null;
  }
  const order = visit(0, 'v0');
  return {
    ok: !!order,
    order,
    message: !order
      ? ui.counterexampleFoundNoSingleKeyRead
      : order.length
      ? `${ui.feasibleLinearizationOrder}　` + order.map((id) => '#' + id).join(' → ')
      : ui.waitingForAReadWriteTo,
  };
}
function replicaRun(actions) {
  let time = 0,
    version = 0,
    serial = 0;
  const nodes = ['A', 'B', 'C'].map((name) => ({
    name,
    value: 'v0',
    version: 0,
    isolated: false,
    down: false,
  }));
  const history = [],
    frames = [],
    pending = [];
  const log = (message) =>
    frames.push({
      time,
      message,
      nodes: structuredClone(nodes),
      history: structuredClone(history),
      pending: pending.length,
    });
  const link = (i, j) =>
    !nodes[i].down && !nodes[j].down && (i === j || (!nodes[i].isolated && !nodes[j].isolated));
  function schedule(delay, fn) {
    pending.push({ at: time + delay, fn, n: serial++ });
    pending.sort((a, b) => a.at - b.at || a.n - b.n);
  }
  function advance(to) {
    while (pending.length && pending[0].at <= to) {
      const e = pending.shift();
      time = e.at;
      e.fn();
    }
    time = to;
  }
  const update = (n, v) => {
    if (n.version < v.version) {
      n.version = v.version;
      n.value = v.value;
    }
  };
  function issue(a) {
    const who = a.node,
      name = nodes[who].name,
      write = a.type === 'write',
      need = write ? a.w : a.r;
    const op = {
      id: history.length + 1,
      start: time,
      type: a.type,
      who: name,
      status: 'pending',
      value: write ? a.value : null,
      version: write ? ++version : null,
    };
    history.push(op);
    const responses = [];
    const title = '#' + op.id + ' ' + name + ' ' + (write ? 'PUT ' + a.value : 'GET');
    for (let i = 0; i < 3; i++) {
      const delay = i === who ? 1 : (i - who + 3) % 3 === 1 ? 4 : 9;
      if (!link(who, i)) continue;
      schedule(delay, () => {
        const n = nodes[i];
        if (!link(who, i)) {
          log(title + ' → ' + n.name + ` ${ui.messageLost}`);
          return;
        }
        if (write) update(n, op);
        const copy = { ...n };
        log(
          title +
            ' → ' +
            n.name +
            (write ? ` ${ui.writeVersion} ` + n.version : ` ${ui.readFrom} ` + n.value)
        );
        schedule(delay, () => {
          if (!link(i, who) || op.status !== 'pending') return;
          responses.push(copy);
          if (responses.length < need) {
            log(title + ` ${ui.received} ` + responses.length + '/' + need + ` ${ui.vote}`);
            return;
          }
          const best = responses.slice().sort((x, y) => y.version - x.version)[0];
          if (!write) {
            op.value = best.value;
            op.version = best.version;
            if (a.repair)
              nodes.forEach((target, j) => {
                if (target.version < best.version && link(who, j))
                  schedule(5, () => {
                    if (link(who, j)) {
                      update(target, best);
                      log(`${ui.readRepair2} ` + target.name + ' · ' + target.value);
                    }
                  });
              });
          }
          op.status = 'ok';
          op.end = time;
          log(title + ` ${ui.done3} ` + responses.map((r) => r.name).join('+') + ' → ' + op.value);
        });
      });
    }
    schedule(24, () => {
      if (op.status === 'pending') {
        op.end = time;
        op.status = 'timeout';
        log(title + ` ${ui.timeoutOnlyReceived} ` + responses.length + '/' + need + ` ${ui.vote}`);
      }
    });
    log(title + ` ${ui.initiateRequired} ` + need + ` ${ui.vote}`);
  }
  log(ui.initialValueV0SingleKeyX);
  for (const action of actions) {
    const n = nodes[action.node];
    if (action.type === 'wait') {
      advance(time + action.ms);
      log(`${ui.advance} ` + action.ms + ' ms');
      continue;
    }
    if (['write', 'read'].includes(action.type)) {
      issue(action);
      if (!action.concurrent) advance(time + 26);
      continue;
    }
    if (action.type === 'isolate') {
      n.isolated = !n.isolated;
      log(n.name + (n.isolated ? ` ${ui.networkIsolation}` : ` ${ui.restoreConnection}`));
    }
    if (action.type === 'crash') {
      n.down = !n.down;
      log(n.name + (n.down ? ` ${ui.crashDataPersisted}` : ` ${ui.restart}`));
    }
    if (action.type === 'wipe') {
      n.version = 0;
      n.value = 'v0';
      log(n.name + ` ${ui.lostLocalData}`);
    }
  }
  return frames;
}
if (typeof module !== 'undefined') module.exports = { checkRegister, replicaRun };
