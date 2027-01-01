'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const idDesign = require('./idmachine');
const idCodec = require('./idcodec');
const idAudit = require('./idaudit');
const ticketModel = require('./ticket');

// Exercise the same QuickJS and SQL boundary as the browser worker.
global.self = global;
Function('require', require('./runtime'))(require);
require('./sandbox')();

async function job(data) {
  let result;
  global.postMessage = (message) => {
    result = message;
  };
  await global.onmessage({ data: structuredClone(data) });
  assert.ok(result && !result.error, result?.error);
  return result;
}

const design = (changes) => idDesign.validate({ ...idDesign.defaults(), ...changes });

async function sample(c) {
  const { rows } = await job({ cmd: 'idSample', program: idDesign.program(c) });
  const events = idDesign.events(c, rows);
  return { events, audit: idAudit.check(events, c) };
}

function api(c, count, state, options = {}) {
  return job({
    cmd: 'run',
    api: 1,
    source: 'return nextId();',
    requests: Array.from({ length: count }, () => ({})),
    idSource: idDesign.deploy(c),
    idWorkers: c.workers,
    idVersion: idDesign.version(c),
    idMode: c.mode,
    services:
      c.mode === 'snow'
        ? []
        : [{ id: 3, type: 'mysql', kind: 'mysql', alias: 'mysql', connected: true }],
    seed: {
      table: 'links',
      fields: ['id'],
      ddl: 'CREATE TABLE links(id INTEGER PRIMARY KEY)',
      rows: [],
    },
    state,
    ...options,
  });
}

test('Custom machine state and full-width IDs survive deployment and separate request batches', async () => {
  const c = design({
    workers: 2,
    signed: false,
    timeBits: 42,
    tickMs: 10,
    start: idCodec.defaults.epoch + 2 ** 41 * 10,
    durationMs: 5,
    rps: 1000,
    source: `state.count = (state.count ?? 0) + 1;
return pack(tick, region, machine, state.count * 2);`,
  });
  c.nodes[1].region = 3;
  const { events, audit } = await sample(c);
  assert.equal(audit.unique, 5);
  assert.equal(events[0].id, '9223372036854775810');
  const first = await api(c, 3);
  const next = await api(c, 2, first.state);
  const responses = first.responses.concat(next.responses);
  assert.deepEqual(
    responses.map((r) => r.idWorker),
    [0, 1, 0, 1, 0]
  );
  assert.deepEqual(
    responses.map((r) => r.body),
    events.map((e) => e.id)
  );
  const codec = idCodec.layout(c);
  assert.deepEqual(codec.unpack(responses[3].body), {
    time: String(2 ** 41),
    region: '3',
    machine: '1',
    sequence: '4',
  });
  assert.equal(codec.unpack(responses[4].body).sequence, '6');
});

test('Sequence exhaustion trades latency against rejection or duplicate IDs', async () => {
  const base = design({ workers: 1, timeBits: 52, sequenceBits: 1, durationMs: 1, rps: 6000 });
  const wait = await sample(base);
  assert.equal(wait.audit.unique, 6);
  assert.equal(wait.audit.p99, 2.05);
  const timedOut = await sample({ ...base, timeoutMs: 2 });
  assert.deepEqual(timedOut.audit.errorCodes, { TIMEOUT: 2 });
  assert.equal(timedOut.events.at(-1).id, null);
  const reject = await sample({ ...base, source: idDesign.templates.reject });
  assert.deepEqual(reject.audit.errorCodes, { SEQUENCE_FULL: 4 });
  const wrap = await sample({ ...base, source: idDesign.templates.wrap });
  assert.equal(wrap.audit.unique, 2);
  assert.equal(wrap.audit.duplicates, 4);
  assert.equal(wrap.audit.localBackwards, 2);
});

test('Only the restarted worker reissues IDs, and persistent sequence state prevents it', async () => {
  const c = design({ workers: 2, durationMs: 8, tickMs: 10, rps: 1000, fault: 'restart' });
  const { audit } = await sample(c);
  assert.ok(audit.byWorker[0].duplicates > 0);
  assert.equal(audit.byWorker[1].duplicates, 0);
  const [reused, original] = audit.examples.duplicates;
  assert.ok(reused.at >= c.durationMs / 2);
  assert.equal(original.at, 0);
  assert.equal((await sample({ ...c, persist: true })).audit.unique, 8);
  const collision = await sample({ ...c, fault: 'duplicate' });
  assert.deepEqual(
    collision.audit.byWorker.map((w) => w.duplicates),
    [0, 4]
  );
});

test('A short run still restarts worker zero if only one request remains for it', async () => {
  const c = design({ workers: 2, durationMs: 4, tickMs: 10, rps: 1000, fault: 'restart' });
  const { audit } = await sample(c);
  assert.equal(audit.duplicates, 1);
  assert.deepEqual(
    audit.examples.duplicates.map((e) => e.at),
    [2, 0]
  );
});

test('A sample cannot pass with non-JSON state that deployed workers cannot save', async () => {
  const c = design({
    workers: 1,
    durationMs: 2,
    rps: 1000,
    source: 'state.next = (state.next || 0n) + 1n; return state.next;',
  });
  const { audit } = await sample(c);
  assert.equal(audit.errors, 2);
  assert.equal(audit.unique, 0);
  const { responses } = await api(c, 2);
  assert.deepEqual(
    responses.map((r) => r.status),
    [500, 500]
  );
});

test('Invalid machine values and unsafe custom numbers cannot pass the audit', async () => {
  const c = design({ workers: 2, durationMs: 4, rps: 1000 });
  c.nodes[1].machine = 2 ** c.machineBits;
  const overflow = await sample(c);
  assert.deepEqual(overflow.audit.errorCodes, { 'OUT_OF_RANGE · machine': 2 });
  assert.equal(overflow.audit.unique, 2);
  const unsafe = await sample({ ...c, source: 'return Number.MAX_SAFE_INTEGER + 1;' });
  assert.equal(unsafe.audit.invalid, 4);
  assert.equal(unsafe.audit.unique, 0);
});

test('Rollback can reject requests on one worker while other workers continue', async () => {
  const c = design({
    workers: 2,
    durationMs: 8,
    rps: 1000,
    fault: 'rollback',
    rollbackMs: 5,
    source: idDesign.templates.reject,
  });
  const { audit } = await sample(c);
  assert.deepEqual(audit.errorCodes, { CLOCK_ROLLBACK: 2 });
  assert.deepEqual(
    audit.byWorker.map((w) => w.ok),
    [2, 4]
  );
  const wait = await sample({ ...c, source: idDesign.templates.wait });
  assert.equal(wait.audit.unique, 8);
  assert.equal(wait.audit.localBackwards, 0);
});

test('Deployed SQL reservations match the ticket model, including partially used blocks', async () => {
  for (const mode of ['single', 'block']) {
    const c = design({ mode, workers: 2, blockSize: 3, rps: 1000, durationMs: 7, toleranceMs: 0 });
    const expected = ticketModel.simulate({ ...c, blockSize: mode === 'block' ? c.blockSize : 1 });
    const first = await api(c, 3);
    const next = await api(c, 4, first.state);
    const responses = first.responses.concat(next.responses);
    assert.deepEqual(
      responses.map((r) => r.body),
      expected.events.map((e) => e.id)
    );
    assert.deepEqual(
      responses.map((r) => r.idWorker),
      expected.events.map((e) => e.worker)
    );
    assert.equal(first.traces.length + next.traces.length, expected.calls);
    assert.equal(
      String(next.views[3].find((v) => v.name === 'id_counter').rows[0].hi),
      expected.counter
    );
    const audit = idAudit.check(expected.events, c);
    assert.equal(audit.unique, 7);
    assert.equal(audit.localBackwards, 0);
    assert.equal(audit.outOfOrder, mode === 'block' ? 2 : 0);
  }
});

test('A deployed worker consumes the remainder of its reservation during a MySQL outage', async () => {
  const c = design({ mode: 'block', workers: 1, blockSize: 3 });
  const first = await api(c, 1);
  const down = await api(c, 3, first.state, {
    services: [{ id: 3, type: 'mysql', kind: 'mysql', alias: 'mysql', connected: true, offline: true }],
  });
  assert.deepEqual(
    down.responses.map((r) => r.status),
    [200, 200, 500]
  );
  assert.deepEqual(
    down.responses.slice(0, 2).map((r) => r.body),
    ['2', '3']
  );
  assert.equal(down.responses[2].idWorker, 0);
  const recovered = await api(c, 1, down.state);
  assert.equal(recovered.responses[0].body, '4');
});

test('SQL reservations carry exact integers across the JS safe-integer boundary', async () => {
  const c = design({ mode: 'block', workers: 1, blockSize: 2 });
  const first = await api(c, 1, undefined, {
    source: 'mysql.run("UPDATE id_counter SET hi=9007199254740992 WHERE slot=1"); return nextId();',
  });
  const next = await api(c, 2, first.state);
  assert.equal(first.responses[0].body, '9007199254740993');
  assert.deepEqual(
    next.responses.map((r) => r.body),
    ['9007199254740994', '9007199254740995']
  );
});

test('SQL cannot partially reserve a block or advance past the signed limit', async () => {
  const c = design({ mode: 'block', workers: 1, blockSize: 2 });
  const blocked = await api(c, 1, undefined, {
    source: 'mysql.run("UPDATE id_counter SET hi=9223372036854775806 WHERE slot=1"); return nextId();',
  });
  assert.equal(blocked.responses[0].status, 500);
  assert.equal(blocked.responses[0].error, 'EXHAUSTED');
  const last = await api({ ...c, mode: 'single' }, 2, blocked.state);
  assert.equal(last.responses[0].body, '9223372036854775807');
  assert.equal(last.responses[1].error, 'EXHAUSTED');
  const stored = await api(c, 1, last.state, {
    source: 'return mysql.query("SELECT CAST(hi AS TEXT) AS hi FROM id_counter WHERE slot=1").hi;',
  });
  assert.equal(stored.responses[0].body, '9223372036854775807');
});

test('A rolled-back user transaction cannot leave a live SQL reservation on a worker', async () => {
  const c = design({ mode: 'block', workers: 2, blockSize: 3 });
  const { responses } = await api(c, 4, undefined, {
    requests: [{ fault: true }, {}, {}, {}],
    source: `if (req.fault) {
  mysql.begin();
  nextId();
  throw Error("crash");
}
return nextId();`,
  });
  assert.equal(responses[0].error, 'ID_TRANSACTION');
  assert.deepEqual(
    responses.slice(1).map((r) => r.body),
    ['1', '4', '2']
  );
});

test('A lost reservation reply burns its block and cannot be retried from local state', async () => {
  const c = design({ mode: 'block', workers: 1, blockSize: 3 });
  const step = { handler: 'return nextId();', input: {}, api: 1, language: 'js', connected: [3] };
  const result = await api(c, 0, undefined, {
    cmd: 'test',
    steps: [{ ...step, impair: { id: 3, kind: 'ack' } }, step],
  });
  assert.equal(result.responses[0].status, 500);
  assert.equal(result.responses[1].body, '4');
  assert.equal(result.traces[0].noReply, true);
  assert.equal(result.traces[0].write, true);
  assert.equal(result.traces[0].routeKey, 'id_counter:1');
});

const idReport = require('./idreport');
test('The three strategies see equal traffic and report different bottlenecks', async () => {
  const c = design({});
  const { rows } = await job({ cmd: 'idSample', program: idDesign.program(c) });
  const result = idReport.compare(c, rows);
  const { snow, single, block } = result.runs;
  assert.equal(snow.pass, true);
  assert.equal(snow.mismatches, 0);
  assert.equal(snow.unique, 20000);
  assert.equal(single.total, snow.total);
  assert.equal(single.pass, false);
  assert.equal(single.errors, 17905);
  assert.equal(single.sql.capacity, 2000);
  assert.equal(single.examples.errors[0].error, 'TIMEOUT');
  assert.equal(block.total, snow.total);
  assert.equal(block.pass, false);
  assert.equal(block.sql.calls, 200);
  assert.equal(block.duplicates, 0);
  assert.equal(block.outOfOrder, 11100);
  assert.ok(JSON.stringify(result).length < 18000);
  const series = idReport.sweep(c);
  assert.equal(series[0].one, series[0].many);
  assert.equal(series.at(-1).one, 1996);
  assert.equal(series.at(-1).many, 1996);
  assert.equal(series.at(-1).blocks, 20000);
});

test('Independent layout checks catch unique IDs with fabricated machine or time fields', async () => {
  for (const source of [
    'return pack(tick, region, machine + 1, 0);',
    'return pack(tick+1,region,machine,0);',
  ]) {
    const c = design({ rps: 1000, durationMs: 10, source });
    const { rows } = await job({ cmd: 'idSample', program: idDesign.program(c) });
    const {
      runs: { snow },
    } = idReport.compare(c, rows);
    assert.equal(snow.unique, 10);
    assert.equal(snow.pass, false);
    assert.equal(snow.mismatches, 10);
    assert.equal(snow.examples.mismatches[0].expected.machine, 0);
  }
});

test('Clock and sequence waits can legitimately advance the encoded timestamp', async () => {
  const c = design({
    rps: 6000,
    durationMs: 5,
    workers: 2,
    timeBits: 52,
    sequenceBits: 1,
    fault: 'rollback',
  });
  const { rows } = await job({ cmd: 'idSample', program: idDesign.program(c) });
  const {
    runs: { snow },
  } = idReport.compare(c, rows);
  assert.equal(snow.mismatches, 0);
  assert.equal(snow.duplicates, 0);
  assert.ok(snow.p99 > 1);
});

test('Player input limits cover imported settings, bad layouts, and excessive sampling', () => {
  assert.throws(() => design({ workers: 17 }), /workers/);
  assert.throws(() => design({ timeBits: 40 }), /INVALID_LAYOUT/);
  assert.throws(() => design({ nodes: [] }), /nodes/);
  assert.throws(() => design({ source: ' ' }), /JavaScript/);
  assert.throws(() => idDesign.program(design({ rps: 100001 })), /SAMPLE_LIMIT/);
});

test('The API keeps counters on traffic changes and starts fresh on epoch changes', async () => {
  const c = design({ workers: 1, tickMs: 1000 });
  const start = await api(c, 1);
  const again = await api({ ...c, rps: 30000 }, 1, start.state);
  const latest = { ...c, epoch: c.start };
  const revised = await api(latest, 1, again.state);
  assert.equal(idCodec.layout(c).unpack(again.responses[0].body).sequence, '1');
  assert.equal(revised.responses[0].body, '0');
});

test('Copying an address leaves the receiving clock independent', async () => {
  const c = design({ workers: 2, rps: 2000, durationMs: 2, fault: 'duplicate' });
  c.nodes[1].skew = 10;
  const { rows } = await job({ cmd: 'idSample', program: idDesign.program(c) });
  const {
    runs: { snow },
  } = idReport.compare(c, rows);
  assert.equal(snow.duplicates, 0);
  assert.equal(snow.mismatches, 0);
  const ticks = rows.map(([id]) => Number(idCodec.layout(c).unpack(id).time));
  assert.equal(ticks[1] - ticks[0], 10);
});
