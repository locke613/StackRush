'use strict';

// Build a plain-data service definition and a QuickJS program. Player source is
// never evaluated by the host. The same event loop also drives deployed calls.
const customModel = (() => {
  const run = typeof module === 'undefined' ? protocolRun : require('./protocol');
  const settings = [
    'nodes',
    'seed',
    'latency',
    'jitter',
    'loss',
    'duplicate',
    'timeout',
    'limit',
    'links',
  ];
  const request = (at, to, id, data) => ({ at, type: 'request', to, id, data });
  function defaults(preset = 'async') {
    const base = {
      nodes: 3,
      seed: 42,
      latency: 12,
      jitter: 4,
      loss: 0,
      duplicate: 0,
      timeout: 100,
      horizon: 200,
      limit: 300,
      links: [],
      edits: [],
    };
    if (preset === 'counter')
      return {
        ...base,
        name: 'Counter',
        nodes: 1,
        actions: [
          request(0, 'A', 'a', { delta: 1 }),
          { at: 10, type: 'crash', to: 'A' },
          { at: 20, type: 'restart', to: 'A' },
          request(30, 'A', 'b', { delta: 2 }),
        ],
        source: `if (event.type === 'restart') log('Recovered ' + disk.count);
if (event.type === 'request') {
  disk.count = (disk.count ?? 0) + event.data.delta;
  state.calls = (state.calls ?? 0) + 1;
  timer(5, { id: event.id, value: disk.count });
}
if (event.type === 'timer') {
  reply(event.data.id, event.data.value);
}`,
        invariant: `const n = world.nodes.A;
const total = world.history
  .filter(r => r.status === 'ok')
  .reduce((sum, r) => sum + r.data.delta, 0);
return (n.disk.count ?? 0) >= total || 'Lost an increment';`,
      };
    if (preset === 'empty')
      return {
        ...base,
        name: 'Echo',
        nodes: 1,
        actions: [request(0, 'A', 'test', { hello: 'world' })],
        source: `if (event.type === 'request') {
  log(id + ' @ ' + now);
  reply(event.id, event.data);
}`,
        invariant: 'return true;',
      };
    const wait = preset === 'all';
    return {
      ...base,
      name: wait ? 'Wait KV' : 'Async KV',
      actions: [
        request(0, 'A', 'w1', { op: 'put', key: 'k', value: 'v1' }),
        request(5, 'B', 'r1', { op: 'get', key: 'k' }),
        request(60, 'B', 'r2', { op: 'get', key: 'k' }),
      ],
      source: `const { type, data, from } = event;
if (type === 'request') {
  const key = ':' + data.key;
  if (data.op === 'get') {
    log('Read ' + data.key);
    reply(event.id, disk[key] ?? null);
  } else if (data.op === 'put') {
    disk[key] = data.value;
    log('Write ' + data.key);
    for (const peer of peers)
      send(peer, { key, value: data.value, write: event.id });
    ${
      wait
        ? `if (!peers.length) reply(event.id, true);
    else state[':' + event.id] = [...peers];`
        : `reply(event.id, true);`
    }
  }
}
if (type === 'message' && data.write) {
  disk[data.key] = data.value;
  log('Replicated from ' + from);${
    wait
      ? `
  send(from, { ack: data.write });
}
if (type === 'message' && data.ack) {
  const k = ':' + data.ack;
  if (!state[k]) return;
  state[k] = state[k].filter(peer => peer !== from);
  if (!state[k].length) {
    reply(data.ack, true);
    delete state[k];
  }`
      : ''
  }
}`,
      invariant: `// One scalar register per key, initially null.
const bad = checkKV().find(r => r.ok === false);
if (!bad) return true;
return bad.key + ' · ' + world.history
  .filter(r => r.data.key === bad.key)
  .map(r => r.id + ' @ ' + r.to + ' → ' +
    JSON.stringify(r.data.op === 'put' ? r.data.value : r.value))
  .join(' / ');`,
    };
  }
  function pick(c, keys) {
    return Object.fromEntries(keys.map((k) => [k, c[k]]));
  }
  function validate(c) {
    if (!c || typeof c.name !== 'string' || !c.name.trim() || c.name.length > 32)
      throw Error('name: 1–32');
    for (const key of ['source', 'invariant']) {
      if (typeof c[key] !== 'string' || !c[key].trim() || c[key].length > 16000)
        throw Error(key + ': 1–16000');
    }
    if (!Number.isInteger(c.seed) || c.seed < 0 || c.seed > 4294967295)
      throw Error('seed: 0–4294967295');
    const clean = pick(c, [...settings, 'name', 'source', 'invariant', 'horizon', 'actions', 'edits']);
    if (JSON.stringify(clean).length > 128000) throw Error('128 KB');
    run(clean, null, null);
    return clean;
  }
  const context = 'const { id, peers, now, state, disk, event, send, timer, reply, log, random } = ctx;';
  function functions(c, live = false) {
    return `function handle(ctx) {
  ${context}
${c.source}
}
function checkWorld(world, checkKV) {
${live ? 'return true;' : c.invariant}
}`;
  }
  function program(c, mode = 'test') {
    const live = mode === 'live';
    const core = pick(c, settings);
    const setup = live
      ? `const config = JSON.parse(${JSON.stringify(JSON.stringify(core))});
config.actions = [{type:'request', at:input.at, to:input.to, data:input.data, id:input.requestId}];
config.horizon = input.at + input.timeout;
config.untilReply = input.requestId;
config.trace = false;
return simulate(config,input.initial,handle,null);`
      : mode === 'search'
      ? `
let failed=0, incomplete=0, first=null, timeouts=0;
for(let i=0; i<count; i++){
  const seed=(input.config.seed+i)>>>0;
  const result=simulate({...input.config, seed, trace:false},null,handle,checkWorld);
  if(result.failure!==null){ failed++; first ??= seed; }
  if(!result.processed || result.limited || result.unchecked || result.world.queue.length) incomplete++;
  if(result.expired) timeouts++;
}
return {failed,incomplete,first,timeouts};`
      : 'return simulate(input.config,null,handle,checkWorld);';
    return `globalThis.Date = undefined;
Math.random = () => { throw Error('Use random()'); };
${simulator(live)}
${functions(c, live)}
${setup}`;
  }
  function service(c) {
    return {
      custom: c,
      version: JSON.stringify(pick(c, [...settings, 'source'])),
      program: program(c, 'live'),
    };
  }
  const registerCheck = () =>
    typeof module === 'undefined' ? checkRegister : require('./replicas').checkRegister;
  // A new observer belongs to each simulation, including each seed in a sweep.
  // An invocation happens before any replies made inside its handler. Tracking
  // that order distinguishes overlap from sequential calls within the same ms.
  function observer(check) {
    let step = 0;
    const starts = new Map(),
      ends = new Map();
    return function observe(world) {
      for (const r of world.history) {
        if (!starts.has(r.id)) starts.set(r.id, step);
        if (r.status === 'ok' && !ends.has(r.id)) ends.set(r.id, step + 1);
      }
      step += 2;
      return function checkKV() {
        if (starts.size !== world.history.length) return [];
        const groups = new Map();
        const encode = (v) => (v === null ? 'v0' : 'v:' + JSON.stringify(v));
        for (const r of world.history) {
          const data = r.data;
          if (!['put', 'get'].includes(data?.op) || typeof data.key !== 'string') return [];
          const type = data.op === 'put' ? 'write' : 'read';
          const v = type === 'write' ? data.value : r.value;
          if (v !== null && !['number', 'string', 'boolean'].includes(typeof v)) return [];
          if (!groups.has(data.key)) groups.set(data.key, []);
          groups
            .get(data.key)
            .push({
              id: r.id,
              type,
              status: r.status,
              start: starts.get(r.id),
              end: ends.get(r.id),
              value: encode(v),
            });
        }
        return Array.from(groups, ([key, h]) => ({ key, ...check(h) }));
      };
    };
  }
  function registers(result) {
    if (result.frames.filter((f) => f.event.type === 'request').length !== result.world.history.length)
      return [];
    const observe = observer(registerCheck());
    let check;
    for (const { world } of result.frames) check = observe(world);
    return check ? check() : [];
  }
  function simulator(live) {
    if (live) return `const simulate = (${run.toString()});`;
    return `const engine = (${run.toString()});
function simulate(cfg,initial,handler,verify) {
  const ui = { moreThan12OperationsPleaseReset:'UNKNOWN', counterexampleFoundNoSingleKeyRead:'INVALID',
    feasibleLinearizationOrder:'ORDER', waitingForAReadWriteTo:'PENDING' };
  const observe = (${observer.toString()})(${registerCheck().toString()});
  let unchecked = false, expired = false;
  const result = engine(cfg,initial,handler,world=>{
    expired ||= world.history.some(r=>r.status==='timeout');
    const inspect = observe(world);
    return verify(world, () => {
      const keys = inspect();
      if(world.history.length && (!keys.length || keys.some(k=>k.unknown))) unchecked = true;
      return keys;
    });
  });
  return {...result, unchecked, expired};
}`;
  }
  return { defaults, validate, program, service, functions, registers };
})();
if (typeof module !== 'undefined') module.exports = customModel;
