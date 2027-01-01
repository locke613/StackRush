'use strict';
// Machine logic runs inside QuickJS. The lab and the deployed API share the same
// factory. Never evaluate a player's JavaScript in the page or worker host.
const idDesign = (() => {
  const codec = typeof module === 'undefined' ? idCodec : require('./idcodec');
  const templates = {
    wait: `let t = Math.max(tick, state.last ?? tick);
let seq = t === state.last ? BigInt(state.seq) + 1n : 0n;
if (seq > maxSequence) {
  t++;
  seq = 0n;
}
waitUntil(t);
state.last = t;
state.seq = String(seq);
return pack(t, region, machine, seq);`,
    reject: `if (tick < state.last) throw Error("CLOCK_ROLLBACK");
const seq = tick === state.last ? BigInt(state.seq) + 1n : 0n;
if (seq > maxSequence) throw Error("SEQUENCE_FULL");
state.last = tick;
state.seq = String(seq);
return pack(tick, region, machine, seq);`,
    wrap: `const next = tick === state.last ? BigInt(state.seq) + 1n : 0n;
const seq = next & maxSequence;
state.last = tick;
state.seq = String(seq);
return pack(tick, region, machine, seq);`,
  };
  function defaults() {
    return {
      ...codec.defaults,
      start: Date.UTC(2026, 0, 1),
      workers: 4,
      nodes: Array.from({ length: 16 }, (_, i) => ({ region: 0, machine: i, skew: 0 })),
      source: templates.wait,
      mode: 'snow',
      persist: false,
      rps: 20000,
      durationMs: 1000,
      timeoutMs: 50,
      serviceMs: 0.5,
      networkMs: 2,
      blockSize: 100,
      toleranceMs: 5,
      targetMs: 10,
      fault: 'normal',
      rollbackMs: 5,
    };
  }
  // Only retain typed, bounded design parameters when importing a project.
  function validate(input) {
    const c = defaults();
    const fail = (k) => {
      throw Error('INVALID · ' + k);
    };
    for (const key of ['signed', 'persist']) {
      if (typeof input?.[key] !== 'boolean') fail(key);
      c[key] = input[key];
    }
    for (const [key, min, max] of [
      ['workers', 1, 16],
      ['timeBits', 1, 64],
      ['regionBits', 0, 63],
      ['machineBits', 0, 63],
      ['sequenceBits', 0, 63],
      ['epoch', 0, 253402300799999],
      ['start', 0, 253402300799999],
      ['tickMs', 1, 60000],
      ['rps', 1, 10000000],
      ['durationMs', 1, 60000],
      ['timeoutMs', 1, 60000],
      ['serviceMs', 0.001, 1000],
      ['networkMs', 0, 10000],
      ['blockSize', 2, 100000],
      ['toleranceMs', 0, 60000],
      ['targetMs', 0.01, 60000],
      ['rollbackMs', 1, 60000],
    ]) {
      const v = input[key];
      if (
        !Number.isFinite(v) ||
        v < min ||
        v > max ||
        (!['serviceMs', 'targetMs', 'networkMs'].includes(key) && !Number.isInteger(v))
      )
        fail(key);
      c[key] = v;
    }
    codec.layout(c);
    if (!['snow', 'single', 'block'].includes(input.mode)) fail('mode');
    if (!['normal', 'rollback', 'duplicate', 'restart', 'outage'].includes(input.fault)) fail('fault');
    c.mode = input.mode;
    c.fault = input.fault;
    if (typeof input.source !== 'string' || input.source.length > 5000 || !input.source.trim())
      fail('JavaScript');
    c.source = input.source;
    if (!Array.isArray(input.nodes) || input.nodes.length !== 16) fail('nodes');
    c.nodes = input.nodes.map((n) => {
      for (const k of ['region', 'machine', 'skew'])
        if (
          !Number.isSafeInteger(n?.[k]) ||
          n[k] < (k === 'skew' ? -60000 : 0) ||
          n[k] > (k === 'skew' ? 60000 : Number.MAX_SAFE_INTEGER)
        )
          fail(k);
      return { region: n.region, machine: n.machine, skew: n.skew };
    });
    return c;
  }
  // The following functions have no dependencies on page globals.
  function machineFactory(c, layout, generate) {
    const codec = layout(c);
    const maxSequence = BigInt(codec.max.sequence);
    const pack = (time, region, machine, sequence) => codec.pack({ time, region, machine, sequence });
    return function issue(state, index, at, node) {
      const { region, machine, skew } = node;
      const wall = Math.floor(at) + c.start + skew;
      const tick = Math.floor((wall - c.epoch) / c.tickMs);
      let delay = 0;
      function waitUntil(t) {
        if (!Number.isSafeInteger(t) || !Number.isSafeInteger(t * c.tickMs)) throw Error('INVALID_TICK');
        delay = Math.max(delay, c.epoch + t * c.tickMs - wall);
      }
      const value = generate(state, tick, region, machine, maxSequence, pack, waitUntil, index);
      const id =
        typeof value === 'bigint' || Number.isSafeInteger(value)
          ? String(value)
          : typeof value === 'string' && value.length <= 80
          ? value
          : 'INVALID_ID';
      return { id, delay };
    };
  }
  function simulate(c, issue) {
    const n = Math.ceil((c.rps * c.durationMs) / 1000);
    if (n > 100000) throw Error('SAMPLE_LIMIT');
    const states = [];
    const results = [];
    let restarted = false;
    for (let i = 0; i < n; i++) {
      const worker = i % c.workers;
      const at = (i * 1000) / c.rps;
      const incident = at >= c.durationMs / 2;
      const node = { ...c.nodes[worker] };
      if (c.fault === 'duplicate' && worker === 1) {
        node.machine = c.nodes[0].machine;
        node.region = c.nodes[0].region;
      }
      if (worker === 0 && incident) {
        if (c.fault === 'rollback') node.skew -= c.rollbackMs;
        if (c.fault === 'restart' && !restarted && (i >= n / 2 + c.workers || i + c.workers >= n)) {
          if (!c.persist) states[0] = null;
          restarted = true;
        }
      }
      try {
        const state = JSON.parse(states[worker] || '{}');
        const { id, delay } = issue(state, worker, at, node);
        const saved = JSON.stringify(state);
        if (encodeURIComponent(saved).replace(/%[0-9A-F]{2}/g, 'x').length > 8192)
          throw Error('STATE_LIMIT');
        states[worker] = saved;
        results.push([id, delay, '']);
      } catch (e) {
        results.push([null, 0, String(e?.message || e || 'ERROR').slice(0, 100)]);
      }
    }
    return JSON.stringify(results);
  }
  function factorySource(c) {
    return (
      '(' +
      machineFactory.toString() +
      ')(' +
      JSON.stringify(c) +
      ',(' +
      codec.layout.toString() +
      '),function(state,tick,region,machine,maxSequence,pack,waitUntil,index){\n' +
      c.source +
      '\n})'
    );
  }
  function program(c) {
    if (Math.ceil((c.rps * c.durationMs) / 1000) > 100000) throw Error('SAMPLE_LIMIT');
    return (
      '"use strict"; (' + simulate.toString() + ')(' + JSON.stringify(c) + ',' + factorySource(c) + ')'
    );
  }
  function events(c, rows) {
    if (!Array.isArray(rows) || rows.length !== Math.ceil((c.rps * c.durationMs) / 1000))
      throw Error('INVALID_RESULT');
    return rows.map((row, i) => {
      if (
        !Array.isArray(row) ||
        !(row[0] === null || typeof row[0] === 'string') ||
        !Number.isFinite(row[1]) ||
        row[1] < 0 ||
        typeof row[2] !== 'string'
      )
        throw Error('INVALID_RESULT');
      const [id, delay, error] = row;
      const worker = i % c.workers,
        at = (i * 1000) / c.rps;
      const timeout = delay + 0.05 > c.timeoutMs;
      return {
        worker,
        at,
        finish: at + Math.min(c.timeoutMs, delay + 0.05),
        id: timeout ? null : id,
        error: timeout ? 'TIMEOUT' : error,
      };
    });
  }
  // The API runs one request per VM. Save only JSON machine state on the host.
  function deploy(c) {
    const fn = c.mode === 'snow' ? factorySource(c) : 'null';
    const block = c.mode === 'block' ? c.blockSize : 1;
    return `const nextId = (()=>{
      const issue=${fn};
      const nodes=${JSON.stringify(c.nodes)};
      return ()=>{
        const {index,state}=call(-1,'idRead',[]);
        let id;
        if(issue){
          const result=issue(state,index,now(),nodes[index]);
          if(result.delay>0)sleep(result.delay);
          id=result.id;
        }else{
          if(!state.left){
            const row=mysql.query("UPDATE id_counter SET hi=hi+? WHERE slot=1 AND hi<=9223372036854775807-? RETURNING CAST(hi AS TEXT) AS hi",[${block},${block}]);
            if(!row)throw Error('EXHAUSTED');
            state.left=${block};
            state.next=String(BigInt(row.hi)-BigInt(state.left)+1n);
          }
          id=state.next;
          state.next=String(BigInt(id)+1n);
          state.left--;
        }
        call(-1,'idSave',[state]);
        return id;
      };
    })();`;
  }
  // A new epoch or bit layout makes old ticks and sequences meaningless.
  // Keep per-machine state across changes to traffic, faults, fleet size or clocks.
  function version(c) {
    return JSON.stringify([
      c.signed,
      c.timeBits,
      c.regionBits,
      c.machineBits,
      c.sequenceBits,
      c.tickMs,
      c.epoch,
      c.start,
      c.source,
    ]);
  }
  return { templates, defaults, validate, program, events, deploy, version };
})();
if (typeof module !== 'undefined') module.exports = idDesign;
