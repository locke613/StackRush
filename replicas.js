'use strict';
// Exact search for a single register with a bounded number of completed operations.
// A write that timed out can still have taken effect. Leave it pending in the search.
function checkRegister(history) {
  const h = history.filter((o) => o.status === 'ok' || o.type === 'write');
  if (h.length > 12) return { unknown: true, message: '超过 12 次操作，请重置后验证更短的历史。' };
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
      ? '发现反例，没有满足实时顺序的单键读写历史。'
      : order.length
      ? '可行线性化顺序　' + order.map((id) => '#' + id).join(' → ')
      : '等待完成一次读写。',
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
          log(title + ' → ' + n.name + ' 消息丢失');
          return;
        }
        if (write) update(n, op);
        const copy = { ...n };
        log(title + ' → ' + n.name + (write ? ' 写入版本 ' + n.version : ' 读到 ' + n.value));
        schedule(delay, () => {
          if (!link(i, who) || op.status !== 'pending') return;
          responses.push(copy);
          if (responses.length < need) {
            log(title + ' 收到 ' + responses.length + '/' + need + ' 票');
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
                      log('读修复 → ' + target.name + ' · ' + target.value);
                    }
                  });
              });
          }
          op.status = 'ok';
          op.end = time;
          log(title + ' 完成 · ' + responses.map((r) => r.name).join('+') + ' → ' + op.value);
        });
      });
    }
    schedule(24, () => {
      if (op.status === 'pending') {
        op.end = time;
        op.status = 'timeout';
        log(title + ' 超时 · 仅收到 ' + responses.length + '/' + need + ' 票');
      }
    });
    log(title + ' 发起 · 需要 ' + need + ' 票');
  }
  log('初始值 v0 · 单键 x · 三副本');
  for (const action of actions) {
    const n = nodes[action.node];
    if (action.type === 'wait') {
      advance(time + action.ms);
      log('推进 ' + action.ms + ' ms');
      continue;
    }
    if (['write', 'read'].includes(action.type)) {
      issue(action);
      if (!action.concurrent) advance(time + 26);
      continue;
    }
    if (action.type === 'isolate') {
      n.isolated = !n.isolated;
      log(n.name + (n.isolated ? ' 网络隔离' : ' 恢复连接'));
    }
    if (action.type === 'crash') {
      n.down = !n.down;
      log(n.name + (n.down ? ' 宕机，保留数据' : ' 重启'));
    }
    if (action.type === 'wipe') {
      n.version = 0;
      n.value = 'v0';
      log(n.name + ' 丢失本地数据');
    }
  }
  return frames;
}
if (typeof module !== 'undefined') module.exports = { checkRegister, replicaRun };
