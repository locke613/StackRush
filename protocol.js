'use strict';

// Serialized into the protocol sandbox. All clocks and entropy belong to the
// saved world. A handler runs atomically and sees only its own machine.
function protocolRun(config, initial, handle, invariant) {
  'use strict';
  const day = 86400000,
    maxTime = Number.MAX_SAFE_INTEGER;
  const defaults = {
    nodes: 3,
    seed: 42,
    latency: 10,
    jitter: 5,
    loss: 0,
    duplicate: 0,
    timeout: 100,
    horizon: 300,
    limit: 300,
    actions: [],
    links: [],
    edits: [],
  };
  const cfg = { ...defaults, ...config };
  function check(condition, message) {
    if (!condition) throw Error(message);
  }
  function integer(value, name, min = 0, max = maxTime) {
    check(
      Number.isSafeInteger(value) && value >= min && value <= max,
      name + ' must be an integer in [' + min + ', ' + max + ']'
    );
    return value;
  }
  function array(value, name, max) {
    check(Array.isArray(value) && value.length <= max, name + ' must be an array of at most ' + max);
  }
  function object(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }
  // QuickJS has no TextEncoder. Count UTF-8 bytes, including surrogate pairs.
  function bytes(text) {
    let n = text.length;
    if (/[^\x00-\x7f]/.test(text)) {
      for (const c of text) {
        const code = c.codePointAt(0);
        n += code < 128 ? 0 : code < 2048 ? 1 : 2;
      }
    }
    return n;
  }
  function json(value, limit, label) {
    const text = JSON.stringify(value, (_, v) => {
      const t = typeof v;
      if (t === 'number' ? !Number.isFinite(v) : !['string', 'boolean', 'object'].includes(t))
        throw Error(label + ' must be JSON');
      return v;
    });
    check(bytes(text) <= limit, label + ' exceeds ' + limit + ' bytes');
    return text;
  }
  const payload = (value) => JSON.parse(json(value, 8192, 'Payload'));
  integer(cfg.nodes, 'nodes', 1, 8);
  integer(cfg.seed, 'seed', -maxTime);
  integer(cfg.timeout, 'timeout', 1, day);
  integer(cfg.limit, 'limit', 1, 2000);
  array(cfg.actions, 'actions', 256);
  array(cfg.links, 'links', 64);
  array(cfg.edits, 'edits', 256);
  const names = Array.from('ABCDEFGH').slice(0, cfg.nodes);
  function node(id) {
    check(names.includes(id), 'Unknown machine ' + id);
    return id;
  }
  const pair = (from, to) => node(from) + '>' + node(to);
  function profile(p) {
    for (const key of ['latency', 'jitter']) integer(p[key], key, 0, day);
    for (const key of ['loss', 'duplicate'])
      check(Number.isFinite(p[key]) && p[key] >= 0 && p[key] <= 100, key + ' must be in [0, 100]');
    return p;
  }
  profile(cfg);
  const links = new Map();
  for (const link of cfg.links) {
    const key = pair(link.from, link.to);
    check(!links.has(key), 'Duplicate link ' + key);
    links.set(key, profile({ ...cfg, ...link }));
  }
  const edits = new Map();
  for (const edit of cfg.edits) {
    const serial = integer(edit.serial, 'edit serial', 1);
    check(!edits.has(serial), 'Duplicate edit ' + serial);
    if (edit.drop === true) check(edit.delay === undefined, 'An edit can drop or delay, not both');
    else integer(edit.delay, 'edit delay', 0, day);
    edits.set(serial, edit);
  }
  let world =
    initial == null
      ? {
          time: 0,
          serial: 0,
          rng: cfg.seed >>> 0,
          history: [],
          cuts: [],
          queue: [],
          nodes: Object.fromEntries(names.map((id) => [id, { up: true, state: {}, disk: {}, skew: 0 }])),
        }
      : JSON.parse(json(initial, 256000, 'World'));
  integer(world.time, 'time');
  integer(world.serial, 'serial');
  integer(world.rng, 'rng', 0, 0xffffffff);
  integer(cfg.horizon, 'horizon', world.time);
  check(
    names.every((id) => world.nodes[id]) && Object.keys(world.nodes).length === names.length,
    'Machine count has changed. Start a new world.'
  );
  array(world.queue, 'queue', 512);
  array(world.history, 'history', 128);
  array(world.cuts, 'cuts', 64);
  function random() {
    world.rng = (Math.imul(world.rng, 1664525) + 1013904223) >>> 0;
    return world.rng / 4294967296;
  }

  // Serial numbers break ties even after a replay edit or a checkpoint.
  const order = (a, b) => a.at - b.at || a.serial - b.serial;
  function applyEdit(event) {
    const edit = edits.get(event.serial);
    if (!edit || event.edited || !['message', 'timer'].includes(event.type)) return;
    if (edit.drop) event.drop = 'dropped';
    else event.at = integer(event.at + edit.delay, 'edited time');
    event.edited = true;
  }
  for (const event of world.queue) applyEdit(event);
  world.queue.sort(order);
  function schedule(event) {
    check(world.queue.length < 512, 'Queue limit of 512 events exceeded');
    integer(event.at, 'at', world.time);
    event.serial = integer(++world.serial, 'serial', 1);
    applyEdit(event);
    let i = world.queue.length;
    while (i > 0 && order(event, world.queue[i - 1]) < 0) i--;
    world.queue.splice(i, 0, event);
  }
  const ids = new Set(world.history.map((r) => r.id));
  for (const e of world.queue) if (e.type === 'request') ids.add(e.id);
  for (const a of cfg.actions) {
    const event = { type: a.type, at: a.at, to: node(a.to) };
    switch (a.type) {
      case 'request':
        check(
          typeof a.id === 'string' && a.id.length >= 1 && a.id.length <= 128,
          'Request id must be a string of 1 to 128 characters'
        );
        check(!ids.has(a.id), 'Duplicate request id ' + a.id);
        ids.add(a.id);
        event.id = a.id;
        event.data = payload(a.data ?? null);
        break;
      case 'cut':
      case 'heal':
        event.from = node(a.from);
        break;
      case 'skew':
        event.ms = integer(a.ms, 'skew', -day, day);
        break;
      case 'crash':
      case 'restart':
        break;
      default:
        throw Error('Unknown action ' + a.type);
    }
    schedule(event);
  }

  let saved = json(world, 256000, 'World');
  if (handle == null) return { world, frames: [], failure: null, limited: false, processed: 0 };

  // A deployed call can drain older messages on other machines. Capture the
  // actual event clock and recipient without persisting logs in the next world.
  const liveLogs = cfg.trace === false && cfg.untilReply != null ? [] : null;
  function invoke(event, machine, logs) {
    const id = event.to;
    let active = true;
    function ensureActive() {
      check(active, 'Expired machine context');
    }
    const ctx = {
      id,
      peers: names.filter((name) => name !== id),
      now: world.time + machine.skew,
      ...JSON.parse(JSON.stringify({ state: machine.state, disk: machine.disk, event })),
      random() {
        ensureActive();
        return random();
      },
      send(to, data = null) {
        ensureActive();
        const key = pair(id, to),
          p = links.get(key) || cfg;
        const lost = random() * 100 < p.loss;
        const copies = random() * 100 < p.duplicate ? 2 : 1;
        const drop = world.cuts.includes(key) ? 'blocked' : lost ? 'lost' : '';
        for (let i = 0; i < (drop ? 1 : copies); i++) {
          const at = world.time + p.latency + Math.floor(random() * (p.jitter + 1));
          const message = { type: 'message', at, from: id, to, data: payload(data) };
          if (drop) message.drop = drop;
          schedule(message);
        }
      },
      timer(delay, data = null) {
        ensureActive();
        schedule({
          type: 'timer',
          at: world.time + integer(delay, 'timer delay', 0, day),
          to: id,
          data: payload(data),
        });
      },
      reply(requestId, data = null) {
        ensureActive();
        const op = world.history.find((r) => r.id === requestId);
        if (op?.status !== 'pending') return false;
        op.value = payload(data);
        op.status = 'ok';
        op.end = world.time;
        world.queue = world.queue.filter((e) => e.type !== 'timeout' || e.id !== requestId);
        return true;
      },
      log(text) {
        ensureActive();
        if (liveLogs) {
          if (liveLogs.length < 32)
            liveLogs.push({ time: world.time, node: id, text: String(text).slice(0, 500) });
          return;
        }
        check(logs.length < 32, 'Log limit of 32 lines per event exceeded');
        logs.push(String(text).slice(0, 512));
      },
    };
    try {
      const result = handle(ctx);
      check(typeof result?.then !== 'function', 'Handlers must be synchronous');
      check(object(ctx.state) && object(ctx.disk), 'state and disk must be objects');
      const saved = json({ state: ctx.state, disk: ctx.disk }, 32768, id + ' state and disk');
      Object.assign(machine, JSON.parse(saved));
    } finally {
      active = false;
    }
  }
  function dispatch(event, logs) {
    const { type, to, id } = event;
    const machine = world.nodes[to];
    if (event.drop) return event.drop;
    if (type === 'cut' || type === 'heal') {
      const key = pair(event.from, to);
      if (type === 'cut') {
        if (!world.cuts.includes(key)) world.cuts.push(key);
        // Sever in-flight packets as well. A heal can only help later sends.
        for (const e of world.queue)
          if (e.type === 'message' && e.from === event.from && e.to === to && !e.drop)
            e.drop = 'blocked';
      } else world.cuts = world.cuts.filter((k) => k !== key);
      return type;
    }
    if (type === 'skew') {
      machine.skew = event.ms;
      return type;
    }
    if (type === 'crash' || type === 'restart') {
      machine.up = type === 'restart';
      machine.state = {};
      world.queue = world.queue.filter((e) => e.to !== to || e.type !== 'timer');
      if (machine.up) invoke(event, machine, logs);
      return type;
    }
    if (type === 'timeout') {
      const op = world.history.find((r) => r.id === id);
      op.status = 'timeout';
      op.end = world.time;
      return type;
    }
    if (type === 'request') {
      if (world.history.length >= 128) {
        const old = world.history.findIndex((r) => r.status !== 'pending');
        check(old >= 0, 'History limit of 128 pending requests exceeded');
        world.history.splice(old, 1);
      }
      world.history.push({
        id,
        to,
        data: payload(event.data),
        start: world.time,
        end: null,
        status: 'pending',
        value: null,
      });
      // A client deadline is independent of the destination machine's lifetime.
      schedule({ type: 'timeout', at: world.time + cfg.timeout, to, id });
    }
    if (!machine.up) return 'down';
    invoke(event, machine, logs);
    return 'delivered';
  }

  const frames = [];
  let failure = null,
    limited = false,
    processed = 0,
    frameBytes = 0;
  const done = () =>
    cfg.untilReply != null &&
    world.history.some((r) => r.id === cfg.untilReply && r.status !== 'pending');
  while (world.queue.length && world.queue[0].at <= cfg.horizon && !done()) {
    if (processed >= cfg.limit) {
      limited = true;
      break;
    }
    const event = world.queue.shift(),
      logs = [];
    world.time = event.at;
    const outcome = dispatch(event, logs);
    const text = json(world, 256000, 'World');
    const verdict = invariant ? invariant(JSON.parse(text)) : true;
    check(
      typeof verdict === 'boolean' || typeof verdict === 'string',
      'Invariant must return true, false or a reason'
    );
    const violation = verdict === true ? '' : String(verdict || 'Invariant failed').slice(0, 1024);
    if (cfg.trace !== false) {
      const frame = { event, logs, outcome, violation };
      const size = bytes(text);
      frameBytes += bytes(JSON.stringify(frame)) + size + 10;
      if (frameBytes + size + 100 > 1600000) {
        // Resume exactly at the last visible checkpoint rather than losing
        // the transition that would exceed the worker's response budget.
        world = JSON.parse(saved);
        limited = true;
        break;
      }
      frames.push({ ...frame, world: JSON.parse(text) });
    }
    if (violation && failure === null) failure = processed;
    saved = text;
    processed++;
  }
  return { world, frames, failure, limited, processed, ...(liveLogs ? { logs: liveLogs } : {}) };
}
if (typeof module !== 'undefined') module.exports = protocolRun;
