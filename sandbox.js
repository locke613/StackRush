// This function is serialized into an offline worker together with the bundled runtimes.
// Only JSON crosses the QuickJS boundary. No application JS executes in the page realm.
function sandboxWorker(ui = require('./messages').messagesFor('zh'), spanner = require('./spanner')) {
  const encode = (bytes) => {
    let str = '';
    for (let i = 0; i < bytes.length; i += 8192)
      str += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(str);
  };
  const decode = (str) => Uint8Array.from(atob(str), (c) => c.charCodeAt(0));
  const bytes = (text) => new TextEncoder().encode(text).length;
  const size = (value) => bytes(JSON.stringify(value));
  const keyOf = (value) => {
    if (!['number', 'string'].includes(typeof value) || String(value).length > 1024)
      throw Error(ui.validKeyNameRequired);
    return String(value);
  };
  function check(test, msg) {
    if (!test) throw Error(msg);
  }
  // Skulpt and its builtins live entirely inside the per-request QuickJS context.
  function runPython(code, services, payload, hostMachine, issueId) {
    Sk.configure({
      __future__: Sk.python3,
      output: (s) => {
        if (s.trim()) console.log(s.trimEnd());
      },
      read: (path) => {
        if (Object.hasOwn(Sk.builtinFiles.files, path)) return Sk.builtinFiles.files[path];
        throw Error('No such module: ' + path);
      },
    });
    Sk.builtins.req = Sk.ffi.remapToPy(payload);
    if (issueId) {
      Sk.builtins.nextId = new Sk.builtin.func(function () {
        try {
          return Sk.ffi.remapToPy(issueId());
        } catch (e) {
          throw new Sk.builtin.RuntimeError(e.message);
        }
      });
    }
    if (hostMachine) {
      Sk.builtins._machineIndex = Sk.ffi.remapToPy(hostMachine.index);
      Sk.builtins._machineState = Sk.ffi.remapToPy(hostMachine.state);
    }
    Sk.builtins._invoke = new Sk.builtin.func(function (id, operation, args) {
      const convert = (v) => Sk.ffi.remapToJs(v);
      try {
        return Sk.ffi.remapToPy(call(convert(id), convert(operation), convert(args)));
      } catch (e) {
        throw new Sk.builtin.RuntimeError(e.message);
      }
    });
    const bindings = services
      .map(({ alias, kind, id }) => alias + ' = ' + kind + '_' + id + ' = _Client(' + id + ')')
      .join('\n');
    const helpers =
      `class _Client:
    def __init__(self, num):
        self.num = num
    def __getattr__(self, name):
        def run(*args, **kwargs):
            if kwargs:
                args = args + (kwargs,)
            return _invoke(self.num, name, list(args))
        return run
def reply(status, body):
    return {"status": status, "body": body}
def redirectTo(url):
    return reply(302, {"location": url})
def notFound():
    return reply(404, {"error": "Not found"})
def now():
    return _invoke(-1, "now", [])
def sleep(ms):
    return _invoke(-1, "sleep", [ms])
` +
      (hostMachine ? `class _Machine:
    def __init__(self):
        self.index = _machineIndex
        self.state = _machineState
    def work(self, ms):
        return _invoke(-1, "cpu", [ms])
machine = _Machine()
` : '') +
      bindings +
      '\n';
    try {
      const module = Sk.importMainWithBody('handler', false, helpers + code, false);
      if (hostMachine) {
        const saved = Sk.ffi.remapToJs(Sk.builtins._machineState);
        for (const key of Object.keys(hostMachine.state)) delete hostMachine.state[key];
        Object.defineProperties(hostMachine.state, Object.getOwnPropertyDescriptors(saved));
      }
      return Sk.ffi.remapToJs(module.$d._response);
    } catch (e) {
      const line = e.traceback?.at(-1)?.lineno - helpers.split('\n').length + 1;
      throw Error(
        'Python · ' +
          String(e).replace(/ on line \d+$/, '') +
          (line > 0 ? `  · line  ` + line + ` ` : '')
      );
    }
  }
  // Both standalone experiments and nested custom services run without the
  // request VM's clients or I/O bridge. A nested call shares the request deadline.
  function isolated(Q, job, deadline = Infinity) {
    const experiment = job.cmd === 'experiment';
    check(Date.now() <= deadline, 'interrupted');
    let program = job.program;
    if (experiment) {
      check(typeof job.source === 'string', 'INVALID_SOURCE');
      check(Number.isSafeInteger(job.count) && job.count >= 0, 'INVALID_COUNT');
      const input = JSON.stringify(job.input ?? null);
      check(bytes(job.source) + bytes(input) <= 2000000, 'INPUT_LIMIT');
      program = `"use strict";
          const result = (function experiment(input, count) {
${job.source}
          })(JSON.parse(${JSON.stringify(input)}), ${job.count});
          JSON.stringify(result, (_, v) => {
            if (typeof v?.then === "function") throw Error("SYNC_ONLY");
            if (["undefined", "bigint", "function", "symbol"].includes(typeof v) ||
                (typeof v === "number" && !Number.isFinite(v))) throw Error("INVALID_RESULT");
            return v;
          });`;
    }
    const rt = Q.newRuntime();
    rt.setMemoryLimit((experiment ? 32 : 64) * 1024 * 1024);
    rt.setMaxStackSize(512 * 1024);
    const vm = rt.newContext(),
      expires = Math.min(deadline, Date.now() + (experiment ? 1500 : 4000));
    rt.setInterruptHandler(() => Date.now() > expires);
    try {
      const result = vm.evalCode(program, experiment ? 'experiment.js' : 'machine.js');
      if (result.error) {
        try {
          const reason = vm.dump(result.error);
          throw Error(String(reason?.message || reason || 'ERROR').slice(0, 2000));
        } finally {
          result.error.dispose();
        }
      }
      try {
        const text = vm.getString(result.value);
        if (experiment) {
          check(bytes(text) <= 2000000, 'RESULT_LIMIT');
          return { value: JSON.parse(text) };
        }
        check(text.length < 20000000, 'RESULT_LIMIT');
        return { rows: JSON.parse(text) };
      } finally {
        result.value.dispose();
      }
    } finally {
      vm.dispose();
      rt.dispose();
    }
  }
  async function main(job) {
    const [Q, SQL] = await self.engines;
    if (job.cmd === 'experiment' || job.cmd === 'idSample') return isolated(Q, job);
    const { services, seed, cmd, source, requests, api } = job;
    const state = job.state || { time: 0, stores: {} },
      dbs = new Map(),
      maps = new Map();
    const ids = new Map(services.map((s) => [s.id, s]));
    const metered = (n) => n.hardware && (n.kind === 'redis' || n.kind === 'etcd');
    let hardware;
    for (const n of services) {
      if (!metered(n)) continue;
      hardware ??= typeof hardwareModel !== 'undefined' ? hardwareModel : require('./hardware');
      n.hardware = hardware.validate(n.hardware);
    }
    const audit = [];
    let requestIndex = null;
    function record(node, op, detail, level = 'INFO', time = state.time, customNode) {
      if (audit.length < 800)
        audit.push({
          id: node.id,
          idx: requestIndex,
          time,
          ...(customNode ? { customNode } : {}),
          op,
          detail: String(detail).slice(0, 500),
          level,
        });
    }
    const store = (node) => {
      let s = state.stores[node.id];
      if (!s || s.type !== node.type || (node.kind === 'custom' && s.version !== node.version)) {
        s = state.stores[node.id] = {
          type: node.type,
          items: [],
          hits: 0,
          misses: 0,
          calls: 0,
          revision: 0,
          evicted: 0,
        };
        if (node.kind === 'custom') s.version = node.version;
      }
      return s;
    };
    function database(n) {
      if (!dbs.has(n.id)) {
        const saved = store(n).database;
        const db = new SQL.Database(saved ? decode(saved) : undefined);
        dbs.set(n.id, db);
        if (!saved && job.idSource && n.alias === 'mysql')
          db.run(
            'CREATE TABLE id_counter(slot INTEGER PRIMARY KEY,hi INTEGER NOT NULL); INSERT INTO id_counter VALUES (1,0);'
          );
        else if (!saved && !job.blank) {
          db.run(seed.ddl);
          if (n.kind === 'spanner')
            db.run(
              'CREATE TABLE Accounts(id INTEGER PRIMARY KEY,balance INTEGER NOT NULL CHECK(balance>=0)); INSERT INTO Accounts VALUES(1,1000),(2,1000),(7001,1000); CREATE TABLE Receipts(sender INTEGER, recipient INTEGER, amount INTEGER, request_id TEXT PRIMARY KEY);'
            );
          const stmt = db.prepare(
            'INSERT INTO ' + seed.table + ' VALUES (' + seed.fields.map(() => '?').join(',') + ')'
          );
          try {
            for (const row of seed.rows) stmt.run(seed.fields.map((k) => row[k]));
          } finally {
            stmt.free();
          }
        }
        db.run('PRAGMA foreign_keys=ON; PRAGMA max_page_count=512; PRAGMA trusted_schema=OFF;');
      }
      return dbs.get(n.id);
    }
    function sql(n, method, query, params = [], db = database(n)) {
      if (['begin', 'commit', 'rollback'].includes(method)) {
        db.run(method);
        return true;
      }
      check(typeof query === 'string' && query.length < 16000, ui.sqlStatementRequired);
      check(
        /^\s*(SELECT|WITH|CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|EXPLAIN|REPLACE)\b/i.test(query),
        ui.thisSqlIsNotEnabledUse
      );
      const statements = db.iterateStatements(query);
      const stmt = statements.next().value;
      check(stmt, ui.sqlStatementRequired);
      try {
        check(!statements.getRemainingSQL().trim(), ui.onlyOneSqlStatementCanBe);
        stmt.bind(params);
        const rows = [];
        while (stmt.step()) {
          const row = stmt.getAsObject(undefined, { useBigInt: !!job.idSource });
          if (job.idSource)
            for (const [key, value] of Object.entries(row)) {
              if (typeof value === 'bigint')
                row[key] = Number.isSafeInteger(Number(value)) ? Number(value) : String(value);
            }
          rows.push(row);
          if (method === 'query' || method === 'one') break;
          if (rows.length > 500) throw Error(ui.resultExceeds500RowsPleaseUse);
        }
        if (method === 'run') return { changes: db.getRowsModified() };
        return method === 'all' ? rows : rows[0] ?? null;
      } finally {
        statements.return();
      }
    }
    // Each worker batch runs requests serially. SQL supplies real constraints and
    // rollback. A bounded history of pre-commit images supplies MVCC snapshots.
    const transactions = new Map();
    function spannerCall(n, op, args, item, regionFailure = false) {
      const s = store(n);
      const cluster = spanner.cluster(n.spanner, regionFailure);
      const { leader, cfg, votes, majority } = cluster;
      const tx = transactions.get(n.id);
      const reading = ['one', 'query', 'all', 'readAt'].includes(op);
      const write = op === 'run';
      const finishing = op === 'commit';
      const at = state.time;
      const [statement, params = [], bound = 0] = args;
      const age = op === 'readAt' ? at - bound : reading ? bound : 0;
      if (op === 'readAt')
        check(Number.isSafeInteger(bound) && bound >= 0, 'INVALID_ARGUMENT · timestamp');
      check(
        Number.isSafeInteger(age) && age >= 0 && (!tx || (!age && op !== 'readAt')),
        'INVALID_ARGUMENT · timestamp'
      );
      const db = database(n);
      if (op === 'rollback') {
        check(tx, 'FAILED_PRECONDITION · begin');
        transactions.delete(n.id);
        db.run('ROLLBACK');
        return true;
      }
      if (op === 'begin') check(!tx, 'FAILED_PRECONDITION · transaction active');
      if (finishing) check(tx, 'FAILED_PRECONDITION · begin');
      if (write || reading) {
        check(
          typeof statement === 'string' &&
            (reading ? /^\s*SELECT\b/i : /^\s*(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|REPLACE)\b/i).test(
              statement
            ),
          'INVALID_ARGUMENT · SQL'
        );
      }
      const bindings = Array.isArray(params) ? params : Object.values(params || {});
      const key = String(bindings.at(-1) ?? 'scan');
      const split = spanner.split(key, cfg.layout);
      const parts = tx?.parts || new Set();
      if (reading || write) {
        if (!bindings.length || /^\s*(CREATE|ALTER|DROP)\b/i.test(statement)) {
          for (let i = 0; i < 8; i++) parts.add(i);
        } else parts.add(split);
      }
      const commits = (write && !tx) || (finishing && tx.dirty);
      const plan = spanner.plan(cluster, commits, parts.size, age, !!tx || write);
      if (plan.available && !commits && (tx || op === 'begin'))
        plan.stage = op === 'begin' ? 'BEGIN' : finishing ? 'COMMIT' : write ? 'DML' : 'READ';
      const elected = leader && (s.lastLeader ?? (cfg.preferred === 1 ? 2 : 0)) !== leader.id;
      const failover = elected ? 80 : 0;
      const ms = (op === 'begin' && plan.available ? 1 : plan.ms) + failover;
      if (leader) {
        s.lastLeader = leader.id;
        delete s.lostAt;
      } else s.lostAt ??= at;
      item.ms += ms;
      tick(ms);
      item.routeKey = finishing ? tx.key : key;
      item.split = finishing ? [...parts][0] ?? 0 : split;
      item.spanner = {
        ...plan,
        votes,
        majority,
        leader: leader?.id ?? null,
        splits: [...parts],
        failover,
      };
      const summary =
        (leader ? 'L' + (leader.id + 1) + ' · ' : '') +
        votes +
        '/' +
        majority +
        ' votes · ' +
        ms +
        ' ms';
      if (!plan.available || (!leader && at - age > s.lostAt)) {
        record(n, 'UNAVAILABLE', summary, 'ERROR');
        throw Error('UNAVAILABLE · ' + ui.spQuorumLost);
      }
      if (elected) record(n, 'ELECTION', summary);
      function before() {
        const image = encode(db.export());
        db.run('PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; PRAGMA max_page_count=512;');
        return image;
      }
      function publish(image) {
        const timestamp = state.time - plan.durable + cfg.epsilon;
        const history = (s.history ??= []);
        history.push({ until: timestamp, image });
        while (history.length > 10 || history.reduce((sum, v) => sum + v.image.length, 0) > 550000)
          s.oldest = history.shift().until;
        s.commitTs = timestamp;
        s.revision++;
        item.spanner.commitTs = timestamp;
        item.spanner.lockKeys = tx ? [...tx.writes] : [key];
        record(
          n,
          plan.stage,
          summary + ' · ' + parts.size + ' split(s) · ts=' + timestamp + ' · TT ' + plan.wait + ' ms'
        );
        return { commitTs: timestamp, splits: [...parts], twoPhase: parts.size > 1 };
      }
      if (op === 'begin') {
        const image = before();
        db.run('BEGIN');
        transactions.set(n.id, { image, parts, writes: new Set(), dirty: false, key: 'transaction' });
        return true;
      }
      if (finishing) {
        db.run('COMMIT');
        transactions.delete(n.id);
        return commits ? publish(tx.image) : { readOnly: true };
      }
      if (write) {
        const image = tx ? null : before();
        const result = sql(n, 'run', statement, params);
        if (tx) {
          tx.dirty = true;
          tx.key = key;
          tx.writes.add(key);
          return result;
        }
        return { ...result, ...publish(image) };
      }
      if (tx) tx.key = key;
      const timestamp = at - age;
      if (s.oldest != null && timestamp < s.oldest) throw Error('OUT_OF_RANGE · ' + ui.spHistoryGone);
      const snapshot = age > 0 ? s.history?.find((h) => timestamp < h.until) : null;
      const version = snapshot ? new SQL.Database(decode(snapshot.image)) : null;
      try {
        const result = sql(n, op === 'all' ? 'all' : 'query', statement, params, version || db);
        item.spanner.readTs = timestamp;
        record(
          n,
          age ? 'SNAPSHOT' : 'READ',
          'R' + (plan.replica + 1) + ' · ts=' + timestamp + ' · ' + summary
        );
        return result;
      } finally {
        version?.close();
      }
    }

    // Each Redis shard owns its own memory budget. Its replicas store the
    // same keys. Values change only on put, so byte sizes and ownership
    // can be cached for this job, even if the previous run used other routing.
    const allocations = new WeakMap();
    function allocation(n, key, entry) {
      if (!allocations.has(entry))
        allocations.set(entry, {
          bytes: hardware.footprint(key, entry.value),
          shard: n.kind === 'redis' && n.cluster ? routerFor(n)(key, true).shard : 0,
        });
      return allocations.get(entry);
    }
    function usage(n, m, shard) {
      let bytes = 0;
      for (const [key, entry] of m) {
        const a = allocation(n, key, entry);
        if (a.shard === shard) bytes += a.bytes;
      }
      return bytes;
    }
    function evict(n, m, key) {
      m.delete(key);
      record(n, 'EVICTED', key, 'WARN');
      store(n).evicted++;
    }
    function victims(n, m) {
      const score = (v) => (n.eviction === 'LFU' ? v.freq : v.last);
      return [...m].sort((a, b) => score(a[1]) - score(b[1]));
    }
    function fit(n, m, shard, key, incoming = 0) {
      const budget = n.hardware.ramMB * 1048576;
      const old = m.has(key) ? allocation(n, key, m.get(key)).bytes : 0;
      let over = usage(n, m, shard) - old + incoming - budget;
      if (over <= 0) return;
      // Never lose an existing key on a rejected overwrite or evict etcd data.
      check(n.kind === 'redis' && incoming <= budget, 'QUOTA_EXCEEDED');
      for (const [k, entry] of victims(n, m)) {
        const a = allocation(n, k, entry);
        if (k === key || a.shard !== shard) continue;
        evict(n, m, k);
        over -= a.bytes;
        if (over <= 0) break;
      }
    }
    function entries(n) {
      const first = !maps.has(n.id);
      if (first) maps.set(n.id, new Map(store(n).items));
      const m = maps.get(n.id);
      for (const [k, v] of m)
        if (v.expires != null && v.expires <= state.time) {
          m.delete(k);
          record(n, 'EXPIRED', k);
        }
      if (n.kind === 'redis' && n.hardware) {
        // Reconcile saved data once after RAM, topology or partition changes.
        if (first && m.size) {
          const shards = new Set();
          for (const [key, entry] of m) shards.add(allocation(n, key, entry).shard);
          for (const shard of shards) fit(n, m, shard);
        }
      } else if (n.kind === 'redis' && m.size > (n.entries || 192)) {
        const excess = m.size - (n.entries || 192);
        for (const [key] of victims(n, m).slice(0, excess)) evict(n, m, key);
      }
      return m;
    }
    function tick(ms) {
      check(Number.isFinite(ms) && ms >= 0 && ms <= 31536000000, ui.timeMustBeBetween0And);
      state.time += ms;
    }
    function customCall(n, [to, data = null], item, deadline) {
      const s = store(n);
      const timeout = n.custom?.timeout ?? 100;
      check(typeof to === 'string' && to.length, 'INVALID_TARGET');
      check(Number.isSafeInteger(timeout) && timeout > 0, 'INVALID_TIMEOUT');
      const at = Math.floor(state.time);
      const requestId = 'r-' + n.id + '-' + s.calls;
      item.requestId = requestId;
      const { value } = isolated(
        Q,
        {
          cmd: 'experiment',
          source: n.program,
          count: 1,
          input: { initial: s.world ?? null, at, to, data, requestId, timeout },
        },
        deadline
      );
      const { world, failure, limited } = value || {};
      check(!limited, 'CUSTOM_LIMIT');
      check(
        Number.isSafeInteger(world?.time) &&
          world.time >= (s.world?.time ?? 0) &&
          world.time <= at + timeout &&
          Array.isArray(world.history),
        'CUSTOM_RESULT'
      );
      tick(Math.max(0, world.time - state.time));
      item.ms = state.time - item.time;
      // A client timeout or lost ACK does not undo server-side writes or timers.
      s.world = world;
      // Logs are audit records, never service calls or part of the saved world.
      if (Array.isArray(value.logs)) {
        for (const line of value.logs.slice(0, 32)) {
          if (
            Number.isSafeInteger(line?.time) &&
            line.time >= 0 &&
            line.time <= world.time &&
            typeof line.node === 'string' &&
            /^[A-H]$/.test(line.node) &&
            typeof line.text === 'string'
          )
            record(n, 'LOG', line.text, 'INFO', line.time, line.node);
        }
      }
      check(failure == null, 'CUSTOM_INVARIANT · ' + failure);
      const reply = world.history.find((entry) => entry.id === requestId);
      if (reply?.status !== 'ok') {
        item.noReply = true;
        throw Error('CUSTOM_TIMEOUT');
      }
      return reply.value;
    }
    function invoke(n, op, args) {
      const s = store(n);
      if (n.offline) throw Error(n.alias + ` ${ui.offline3}`);
      if (n.kind === 'mysql') return sql(n, op, ...args);
      const m = entries(n);
      const [first, second, third] = args;
      const key = keyOf(first ?? (op === 'listObjects' ? '' : first));
      const old = m.get(key);
      function expiration(ttl) {
        if (ttl == null) return null;
        check(Number.isFinite(ttl) && ttl > 0 && ttl <= 31536000, ui.ttlMustBeAPositiveNumber);
        return state.time + ttl * 1000;
      }
      function put(value, expires = null, kind) {
        check(value !== undefined && size(value) <= 65536, ui.singleItemLimitIs64Kb);
        const v = {
          value,
          expires,
          kind:
            kind ||
            (Array.isArray(value)
              ? 'Array'
              : value === null
              ? 'Null'
              : typeof value === 'object'
              ? 'JSON'
              : typeof value),
          last: state.time,
          freq: (old?.freq || 0) + 1,
          rev: s.revision + 1,
        };
        if (metered(n)) {
          const a = allocation(n, key, v);
          fit(n, m, a.shard, key, a.bytes);
        } else if (n.kind === 'redis' && !old && m.size >= (n.entries || 192))
          evict(n, m, victims(n, m)[0][0]);
        s.revision = v.rev;
        m.set(key, v);
        return v;
      }
      function hit() {
        if (old) {
          s.hits++;
          old.freq++;
          old.last = state.time;
        } else s.misses++;
        return old?.value ?? null;
      }
      if (n.kind === 'redis' || n.kind === 'cdn') {
        if (op === 'get') return hit();
        if (op === 'set') {
          if (third?.nx && old) return false;
          put(second, expiration(typeof third === 'number' ? third : third?.ttl));
          return true;
        }
        if (op === 'del' || op === 'delete') return +m.delete(key);
        if (op === 'expire') {
          if (!old) return false;
          old.expires = expiration(second);
          return true;
        }
        if (op === 'ttl')
          return !old ? -2 : old.expires == null ? -1 : Math.ceil((old.expires - state.time) / 1000);
        if (op === 'incr' || op === 'incrby') {
          const base = old ? old.value : 0,
            delta = second ?? 1;
          check(
            Number.isSafeInteger(base) &&
              Number.isSafeInteger(delta) &&
              Number.isSafeInteger(base + delta),
            ui.incrRequiresAnInteger
          );
          return put(base + delta, old?.expires ?? null).value;
        }
        if (op === 'hset' || op === 'hget' || op === 'hgetall') {
          check(!old || old.kind === 'Hash', ui.wrongtypeHashRequired);
          if (op === 'hgetall') return hit();
          const f = keyOf(second);
          if (op === 'hget') {
            const v = hit();
            return v && Object.hasOwn(v, f) ? v[f] : null;
          }
          put({ ...old?.value, [f]: third }, old?.expires ?? null, 'Hash');
          return true;
        }
        if (op === 'zadd' || op === 'zrange') {
          check(!old || old.kind === 'Sorted Set', ui.wrongtypeSortedSetRequired);
          const list = old?.value || [];
          if (op === 'zrange') {
            if (n.hardware) hit();
            return list.slice(second, third === -1 ? undefined : third + 1);
          }
          check(Number.isFinite(second), ui.scoreMustBeANumber);
          const member = keyOf(third);
          put(
            [...list.filter((x) => x.member !== member), { score: second, member }].sort(
              (a, b) => a.score - b.score
            ),
            old?.expires ?? null,
            'Sorted Set'
          );
          return true;
        }
      }
      if (n.kind === 'kafka') {
        const topic = old?.value || [];
        if (op === 'produce') {
          const event = { offset: topic.length, key: third ?? null, value: second };
          put([...topic, event], null, 'Topic');
          return event.offset;
        }
        if (op === 'consume') return topic.slice(second || 0, (second || 0) + (third ?? 10));
      }
      if (n.kind === 's3') {
        if (op === 'putObject') return put(second, null, 'Object').rev;
        if (op === 'getObject') return hit();
        if (op === 'deleteObject') return m.delete(key);
        if (op === 'listObjects') return [...m.keys()].filter((k) => k.startsWith(key));
      }
      if (n.kind === 'etcd') {
        if (!n.hardware && n.members - n.failed <= n.members / 2) throw Error(ui.etcdHasNoQuorum);
        if (op === 'get') return hit();
        if (op === 'put') return put(second).rev;
        if (op === 'delete') return m.delete(key);
        if (op === 'compareAndSwap') {
          if (JSON.stringify(old?.value ?? null) !== JSON.stringify(second)) return false;
          put(third);
          return true;
        }
      }
      throw Error(n.alias + ` ${ui.unsupported} ` + op);
    }
    const traces = [],
      responses = [];
    const allowed = {
      custom: 'request',
      redis: 'get getOrLoad set del delete expire ttl incr incrby hset hget hgetall zadd zrange',
      cdn: 'get set delete',
      spanner: 'query one all run begin commit rollback readAt',
      mysql: 'query one all run begin commit rollback',
      etcd: 'get put delete compareAndSwap',
      kafka: 'produce consume',
      s3: 'getObject putObject deleteObject listObjects',
    };
    const latency = { custom: 0, spanner: 0, redis: 1, mysql: 8, etcd: 5, kafka: 4, s3: 24, cdn: 3 };
    const routers = new Map();
    function totalChanges(n) {
      return database(n).exec('SELECT total_changes()')[0].values[0][0];
    }
    function routerFor(n) {
      if (!routers.has(n.id)) {
        const model = typeof clusterModel !== 'undefined' ? clusterModel : require('./cluster');
        routers.set(n.id, model.router(n, (store(n).readCursors ??= {})));
      }
      return routers.get(n.id);
    }
    const isRead = (op) => ['get', 'hget', 'hgetall', 'zrange', 'ttl'].includes(op);
    const redisApplied = (op, result) => !['set', 'del', 'delete', 'expire'].includes(op) || !!result;
    function routeCluster(n, op, args, item, payload, tx) {
      const sql = n.kind === 'mysql';
      // A query may itself mutate the database (e.g. UPDATE ... RETURNING).
      // Only send clear read-only statements to a replica. Transactions stay
      // on the primary chosen at BEGIN, including their reads and rollback.
      const write = sql
        ? !['query', 'one', 'all'].includes(op) || !/^\s*(SELECT|EXPLAIN)\b/i.test(args[0])
        : !isRead(op);
      const key = sql ? payload?.[seed?.key] ?? item.routeKey : item.routeKey;
      item.clusterKey =
        tx?.key ??
        String(
          key ?? payload?.key ?? payload?.id ?? payload?.table ?? payload?.[seed?.key] ?? ui.noKey
        ).slice(0, sql ? 96 : 1024);
      const route = tx?.route ?? routerFor(n)(item.clusterKey, write);
      item.machine = route.index;
      item.machineId = n.cluster.members[route.index].id;
      item.shard = route.shard;
      item.write = write;
      if (route.fallback) item.fallback = route.fallback;
      if (route.down) {
        item.noReply = true;
        item.ms = 100;
      }
      return route;
    }
    // Estimate the reply at dispatch, before advancing virtual time. A key
    // may still expire in flight. Use the full value, never the log preview.
    function estimateReply(n, op, args) {
      const [key, field, end] = args;
      const old = entries(n).get(String(key));
      const value = old?.value;
      if (op === 'get' || op === 'hgetall') return value ?? null;
      if (op === 'hget') return value && Object.hasOwn(value, field) ? value[field] : null;
      if (op === 'zrange')
        return Array.isArray(value) ? value.slice(field, end === -1 ? undefined : end + 1) : [];
      if (op === 'ttl')
        return !old ? -2 : old.expires == null ? -1 : Math.ceil((old.expires - state.time) / 1000);
      if (op === 'put') return store(n).revision + 1;
      if (op === 'set') return !(end?.nx && old);
      if (op === 'compareAndSwap') return JSON.stringify(value ?? null) === JSON.stringify(field);
      if (op === 'del' || op === 'delete') return n.kind === 'redis' ? Number(!!old) : !!old;
      if (op === 'expire') return !!old;
      if (op === 'incr' || op === 'incrby') return Number(value ?? 0) + Number(field ?? 1);
      return true;
    }
    function quoteCall(n, op, args, item, route, slow) {
      item.write = !isRead(op);
      if (!item.noReply) {
        const reply = estimateReply(n, op, args);
        const bytes = size(args) + size(reply);
        const copies = route && redisApplied(op, reply) ? route.copies.length : 0;
        const quote = hardware.quote(n, op, bytes, item.write, copies, item.fillReplyBytes);
        item.hardware = { ...quote, bytes };
        item.ms = quote.ms + (slow ? 180 : 0);
        if (!quote.online) item.noReply = true;
      }
      if (n.kind === 'etcd') {
        // Failed members are the highest numbered hosts. Local reads rotate
        // across survivors. Replicas share one logical snapshot in this model.
        const local = !item.write && n.hardware.etcdRead === 'serializable';
        const s = store(n);
        const online = item.hardware?.online ?? Math.max(0, (n.members ?? 3) - (n.failed ?? 0));
        item.machine = local && online ? (s.readCursor ?? 0) % online : 0;
        item.machineId = item.machine + 1;
        if (local && online) s.readCursor = (item.machine + 1) % online;
      }
    }
    function execute(
      payload,
      idx,
      handler = source,
      caller = api,
      language = job.language,
      library = job.library
    ) {
      requestIndex = idx;
      const start = state.time;
      const assignment = {};
      // A setup script has no ingress or API machine. Resolve front-door
      // failures before starting the handler or advancing any machine cursor.
      const step = job.steps?.[idx];
      const route = idx >= 0 && (job.balancers?.[caller] ?? step?.lb);
      let count = idx >= 0 ? job.fleets?.[caller] : null;
      let selected;
      if (route && route !== true) {
        const model = typeof balancerModel !== 'undefined' ? balancerModel : require('./balancer');
        const config = model.normalize(route.config);
        const offline =
          !!route.offline ||
          !!step?.effects?.some((e) => e.id === route.id && e.kind === 'partition');
        const lb = { id: route.id, strategy: config.strategy, ms: 0.25, offline };
        tick(lb.ms);
        count ??= step?.servers ?? job.idWorkers;
        if (job.idSource) count = Math.min(count, job.idWorkers);
        if (!offline) {
          const cursors = (state.balancers ??= {});
          if (cursors[route.id]?.api !== caller) cursors[route.id] = { api: caller };
          selected = model.pick(config, count, payload, cursors[route.id]);
        }
        if (offline || selected < 0) {
          requestIndex = null;
          return {
            status: 503,
            lb,
            time: start,
            ms: lb.ms,
            error: offline ? ui.lbOffline : ui.lbUnavailable,
          };
        }
        if (config.strategy === 'hash') {
          lb.key = config.key;
          lb.fallback = !model.hasKey(payload, config.key);
        }
        assignment.lb = lb;
      }
      const pool =
        idx >= 0 && job.idSource
          ? (state.idMachines ??= { cursor: 0, snow: {}, single: {}, block: {} })
          : null;
      const index = pool ? (selected ?? pool.cursor++ % job.idWorkers) : null;
      if (pool) assignment.idWorker = index;
      if (pool && job.idMode === 'snow' && pool.version !== job.idVersion) {
        pool.snow = {};
        pool.version = job.idVersion;
      }
      if (pool && job.idMode === 'block') {
        const counter = services.find((s) => s.alias === 'mysql')?.id;
        if (counter !== pool.counter) pool.block = {};
        pool.counter = counter;
      }
      const slots = pool?.[job.idMode || 'snow'];
      const py = language === 'python';
      let fleet;
      let binding = '';
      if (Number.isSafeInteger(count) && count > 0) {
        const machines = (state.machines ??= {});
        machines[caller] ??= { cursor: 0, slots: {} };
        fleet = machines[caller];
        const workerIndex = selected ?? index ?? fleet.cursor++ % count;
        assignment.workerIndex = workerIndex;
        const machine = JSON.stringify({ index: workerIndex, state: fleet.slots[workerIndex] || {} });
        binding = `const machine = Object.freeze({...JSON.parse(${JSON.stringify(
          machine
        )}), work: ms=>call(-1,'cpu',[ms])});`;
      }
      let calls = 0;
      const aborted = new Set();
      const mysqlTransactions = new Set();
      const clusterTransactions = new Map();
      const rt = Q.newRuntime();
      rt.setMemoryLimit((py ? 40 : 16) * 1024 * 1024);
      rt.setMaxStackSize((py ? 1024 : 512) * 1024);
      const vm = rt.newContext(),
        expires = Date.now() + (py ? 850 : 280);
      rt.setInterruptHandler(() => Date.now() > expires);
      const short = (v) => JSON.stringify(v ?? null).slice(0, 1300);
      function callService(n, op, args, from = caller, meta = {}) {
        const id = n.id;
        let item;
        try {
          const currentStep = job.steps?.[idx];
          const impairment =
            currentStep?.effects?.find((t) => t.id === id && !['duplicate', 'flush'].includes(t.kind)) ??
            currentStep?.impair;
          const fault = !meta.local && impairment?.id === id ? impairment.kind : '';
          const lost = fault === 'loss' && (idx + calls) % 3 === 0;
          const ms =
            n.offline || lost || fault === 'partition'
              ? 100
              : latency[n.kind] + (fault === 'slow' ? 180 : 0);
          item = {
            idx,
            id,
            time: state.time,
            from,
            ...meta,
            name: n.alias,
            op: n.kind === 'redis' && op === 'delete' ? 'del' : op,
            args: short(args),
            ms,
          };
          item.noReply = !!(n.offline || lost || fault === 'partition');
          if (n.kind === 'custom' && typeof args[0] === 'string') {
            item.customNode = args[0];
            if (args[1]?.op === 'get') item.write = false;
            if (args[1]?.op === 'put') item.write = true;
          }
          if (n.kind === 'mysql' || n.kind === 'spanner') {
            // SQL stays on one logical database. Parameters can select a machine
            // when the request does not include the dataset's business key.
            const parameters = Array.isArray(args[1]) ? args[1] : [];
            const param = parameters.at(-1);
            if (typeof param === 'string' || typeof param === 'number')
              item.routeKey = String(param).slice(0, 96);
          } else if (args.length)
            item.routeKey = String(
              n.kind === 'kafka' && op === 'produce' ? args[2] ?? args[0] : args[0]
            ).slice(0, n.kind === 'redis' ? 1024 : 96);
          if (n.kind === 'custom' && typeof args[1]?.key === 'string')
            item.routeKey = args[1].key.slice(0, 96);
          if (
            n.kind === 'mysql' &&
            op === 'query' &&
            /^\s*(INSERT|REPLACE|UPDATE|DELETE)\b/i.test(args[0])
          ) {
            item.write = true;
            if (job.idSource && /^UPDATE id_counter SET hi/i.test(args[0]))
              item.routeKey = 'id_counter:1';
          }
          traces.push(item);
          const tx = clusterTransactions.get(id);
          const route =
            n.cluster && ['redis', 'mysql'].includes(n.kind)
              ? routeCluster(n, op, args, item, payload, tx)
              : null;
          if (metered(n)) quoteCall(n, op, args, item, route, fault === 'slow');
          tick(item.ms);
          store(n).calls++;
          if (lost || fault === 'partition')
            throw Error(n.alias + (lost ? ` ${ui.packetTimeout}` : ` ${ui.networkPartition}`));
          if (n.offline) throw Error(n.alias + ' ' + ui.offline3);
          if (route?.down)
            throw Error(n.alias + ' / M' + String(item.machineId).padStart(2, '0') + ' ' + ui.offline3);
          if (item.hardware && !item.hardware.available)
            throw Error(item.hardware.online ? ui.etcdHasNoQuorum : n.alias + ' ' + ui.offline3);
          if (
            n.kind === 'spanner' &&
            fault === 'abort' &&
            !aborted.has(id) &&
            ((op === 'commit' && transactions.get(id)?.dirty) || (op === 'run' && !transactions.has(id)))
          ) {
            aborted.add(id);
            item.ms += 3;
            tick(3);
            record(n, 'ABORTED', ui.spAbort, 'WARN');
            throw Error('ABORTED · ' + ui.spAbort);
          }
          // WITH can precede a SELECT or a mutation. Keep ambiguous requests
          // on the primary, but don't send empty updates to the replicas.
          const trackRows =
            route &&
            n.kind === 'mysql' &&
            item.write &&
            ['run', 'query', 'one', 'all'].includes(op) &&
            !/^\s*(CREATE|ALTER|DROP)\b/i.test(args[0]);
          const before = trackRows ? totalChanges(n) : null;
          const value =
            n.kind === 'spanner'
              ? spannerCall(n, op, args, item, fault === 'region')
              : n.kind === 'custom'
              ? customCall(n, args, item, expires)
              : invoke(n, op, args);
          if (route && item.write) {
            // Record replication only after a successful mutation, before a
            // possible lost acknowledgement. Uncommitted writes are private.
            if (op === 'begin') {
              clusterTransactions.set(id, { key: item.clusterKey, route, dirty: false });
            } else if (op === 'commit' || op === 'rollback') {
              clusterTransactions.delete(id);
              if (op === 'commit' && tx?.dirty) item.copies = route.copies;
            } else {
              const applied = trackRows ? totalChanges(n) !== before : redisApplied(op, value);
              if (applied && tx) tx.dirty = true;
              else if (applied) item.copies = route.copies;
            }
          }
          item.bytes = size(args) + size(value ?? null);
          if (
            fault === 'ack' &&
            (!route || item.copies != null) &&
            !(n.kind === 'spanner' && transactions.has(n.id)) &&
            (n.kind === 'custom' ||
              item.write ||
              [
                'set',
                'del',
                'delete',
                'expire',
                'hset',
                'zadd',
                'incr',
                'incrby',
                'put',
                'putObject',
                'deleteObject',
                'produce',
                'run',
                'commit',
                'compareAndSwap',
              ].includes(op))
          ) {
            item.noReply = true;
            throw Error(n.alias + ` ${ui.writeExecutedAcksLost}`);
          }
          const result = JSON.stringify({ value });
          check(result.length <= 128000, ui.resultTooLargePleaseNarrowThe);
          item.value = short(value);
          if (!item.write && ['get', 'hget', 'getObject', 'query', 'one'].includes(op))
            item.hit = value !== null;
          return { item, value };
        } catch (e) {
          if (n.kind === 'spanner' && transactions.has(id)) {
            transactions.delete(id);
            try {
              database(n).run('ROLLBACK');
            } catch {}
            record(n, 'ROLLBACK', e.message, 'WARN');
          }
          if (item) item.error = e.message;
          throw e;
        } finally {
          if (item?.hardware) {
            item.hardware.usedBytes = usage(n, maps.get(id), item.shard ?? 0);
            item.hardware.evicted = store(n).evicted;
          }
        }
      }
      // A simulated cache-side loader. The only DB it can use is the topology's origin.
      function loadThrough(n, [key, lookup, field, column, ttl = 60, negativeTTL = 0, cooldown = 0]) {
        const db = ids.get(n.origin);
        check(['mysql', 'spanner'].includes(db?.kind), ui.connectRedisMysqlFirst);
        check(
          seed.fields.includes(field) && (column === '*' || seed.fields.includes(column)),
          ui.pleaseUseColumnNamesFromThe
        );
        check(typeof lookup === 'string' || typeof lookup === 'number', ui.queryKeyNeedsAStringOr);
        check(
          [ttl, negativeTTL, cooldown].every((v) => Number.isFinite(v) && v >= 0 && v <= 31536000) &&
            ttl > 0,
          ui.pleaseCheckTtlAndCircuitBreaker
        );
        const { item, value } = callService(n, 'get', [key], caller, { loader: true });
        if (item.hit) return value;
        if (entries(n).has(keyOf(key))) {
          item.hit = true;
          item.negative = true;
          return null;
        }
        const cache = store(n);
        if (cooldown && cache.openUntil > state.time && cache.origin === db.id) {
          item.error = ui.circuitOpen;
          throw Error(item.error);
        }
        let row;
        try {
          row = callService(
            db,
            'query',
            ['SELECT ' + column + ' FROM ' + seed.table + ' WHERE ' + field + ' = ? LIMIT 1', [lookup]],
            n.id,
            {
              origin: true,
              parentKey: item.routeKey,
              ...(item.machine != null
                ? { parentMachine: item.machine, parentMachineId: item.machineId }
                : {}),
            }
          ).value;
          cache.failures = cache.openUntil = 0;
        } catch (e) {
          item.loaderError = e.message;
          cache.failures = cache.origin === db.id ? (cache.failures || 0) + 1 : 1;
          cache.origin = db.id;
          if (cooldown && cache.failures >= 2) {
            cache.openUntil = state.time + cooldown * 1000;
            item.tripped = true;
            record(n, 'BREAKER', `${ui.consecutiveOriginFetchFailuresPaused} ` + cooldown + 's', 'WARN');
          }
          throw e;
        }
        const loaded = row === null ? null : column === '*' ? row : row[column];
        const seconds = loaded == null ? negativeTTL : ttl;
        const responseBytes = size([key]) + size(loaded);
        // The original GET already reserved framing and a null reply. Send
        // the remaining payload while filling, sharing one link reservation.
        const fillReplyBytes = item.hardware ? Math.max(0, responseBytes - item.hardware.bytes) : 0;
        if (seconds)
          callService(n, 'set', [key, loaded, seconds], n.id, {
            local: true,
            fill: true,
            fillReplyBytes,
            negative: loaded == null,
          });
        item.bytes = responseBytes;
        if (item.hardware) item.hardware.bytes = responseBytes;
        return loaded;
      }
      const host = vm.newFunction('__io', (str) => {
        try {
          check(++calls <= 150, ui.maximum150InvocationsPerRequest);
          const wire = vm.getString(str);
          check(wire.length <= 96000, ui.callParameterTooLong);
          const [id, op, args] = JSON.parse(wire);
          check(typeof op === 'string' && Array.isArray(args), ui.callFormatError);
          if (id === -1) {
            if (slots && op === 'idRead') {
              // A rolled-back UPDATE must never leave a usable block in worker state.
              check(job.idMode === 'snow' || !mysqlTransactions.size, 'ID_TRANSACTION');
              return vm.newString(JSON.stringify({ value: { index, state: slots[index] || {} } }));
            }
            if (slots && op === 'idSave') {
              check(args[0] && typeof args[0] === 'object' && size(args[0]) <= 8192, 'STATE_LIMIT');
              slots[index] = args[0];
              return vm.newString('{"value":true}');
            }
            if (op === 'cpu' && binding) {
              const ms = args[0];
              check(
                Number.isFinite(ms) && ms >= 0 && (assignment.cpuMs || 0) + ms <= 60000,
                'INVALID_CPU_MS'
              );
              assignment.cpuMs = (assignment.cpuMs || 0) + ms;
              return vm.newString('{"value":null}');
            }
            if (op === 'sleep') tick(args[0]);
            else if (['log', 'warn', 'error'].includes(op))
              traces.push({ idx, time: state.time, name: 'console', op, args: short(args), ms: 0 });
            else check(op === 'now', ui.unknownOperation);
            return vm.newString(JSON.stringify({ value: state.time }));
          }
          const n = ids.get(id);
          check(
            n && n.connected && allowed[n.kind]?.split(' ').includes(op),
            ui.serviceDisconnectedOrMethodNotFound
          );
          const value = op === 'getOrLoad' ? loadThrough(n, args) : callService(n, op, args).value;
          if (n.kind === 'mysql') {
            if (op === 'begin') mysqlTransactions.add(id);
            if (op === 'commit' || op === 'rollback') mysqlTransactions.delete(id);
          }
          return vm.newString(JSON.stringify({ value }));
        } catch (e) {
          return vm.newString(JSON.stringify({ error: e.message }));
        }
      });
      vm.setProp(vm.global, '__io', host);
      host.dispose();
      const clients = services
        .filter((n) => n.connected)
        .map((n) => {
          const client = 'client(' + n.id + ',' + JSON.stringify(allowed[n.kind]) + ')';
          return (
            'const ' +
            n.alias +
            '=' +
            client +
            ';' +
            (n.alias === n.kind ? 'const ' + n.kind + '_' + n.id + '=' + n.alias + ';' : '')
          );
        })
        .join('\n');
      const pythonCode = py
        ? (library || '') +
          '\ndef _handle(req):\n' +
          (handler || 'pass')
            .split('\n')
            .map((line) => '    ' + line)
            .join('\n') +
          '\n_response = _handle(req)'
        : '';
      const body = py
        ? 'return (' +
          runPython.toString() +
          ')(' +
          JSON.stringify(pythonCode) +
          ',' +
          JSON.stringify(
            services.filter((n) => n.connected).map(({ alias, kind, id }) => ({ alias, kind, id }))
          ) +
          ',req,' + (binding ? 'machine' : 'null') + ',' + (pool ? 'nextId' : 'null') + ')'
        : (library || '') + '\n' + handler;
      const userCode = `"use strict";
        let outcome;
        const call=(id,op,args)=>{const r=JSON.parse(__io(JSON.stringify([id,op,args])));if(r.error)throw new Error(r.error);return r.value};
        const client=(id,methods)=>Object.freeze(Object.fromEntries(methods.split(' ').map(op=>[op,(...args)=>call(id,op,args)])));
        const now=()=>call(-1,'now',[]),sleep=ms=>call(-1,'sleep',[ms]),console={log:(...args)=>call(-1,'log',args),warn:(...args)=>call(-1,'warn',args),error:(...args)=>call(-1,'error',args)};
        const reply=(status,body)=>({status,body}), redirectTo=url=>reply(302,{location:url}),notFound=()=>reply(404,{error:"Not found"});
        const req=JSON.parse(${JSON.stringify(JSON.stringify(payload))}),request=req;
        ${clients}
        ${binding}
        ${pool ? job.idSource : ''}
        const fail=e=>{outcome=JSON.stringify({status:500,error:String(e?.message||e),stack:e?.stack||''})};
        (async function handler(req){
${body}
        })(req).then(value=>{outcome=JSON.stringify(value&&Number.isInteger(value.status)&&'body' in value?value:reply(200,value??null))},fail).catch(fail);`;
      const run = (code) => {
        const r = vm.evalCode(code, 'handler.js');
        if (r.error) {
          const reason = vm.dump(r.error);
          r.error.dispose();
          throw Error(reason.message || String(reason));
        }
        return r.value;
      };
      const readText = (expression) => {
        const value = run(expression);
        try {
          return vm.getString(value);
        } finally {
          value.dispose();
        }
      };
      try {
        if (py)
          run(
            'var window=globalThis,self=globalThis,setTimeout=()=>{};\n' + pythonSource + '\n'
          ).dispose();
        run(userCode).dispose();
        for (let i = 0; i < 32; i++) {
          const job = rt.executePendingJobs(64);
          if (job.error) {
            job.error.dispose();
            throw Error(ui.asyncExecutionInterrupted);
          }
          if (job.value === 0) break;
        }
        const text = readText('outcome');
        check(text && text !== 'undefined' && text.length < 160000, ui.requestNotFinishedOrReturnedData);
        const out = JSON.parse(text);
        check(
          Number.isInteger(out?.status) && out.status >= 100 && out.status < 600,
          ui.invalidResponseStatusCode
        );
        if (binding && !('error' in out)) {
          const saved = readText('JSON.stringify(machine.state)');
          check(bytes(saved) <= 8192, 'STATE_LIMIT');
          const snapshot = JSON.parse(saved);
          check(snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot), 'INVALID_STATE');
          fleet.slots[assignment.workerIndex] = snapshot;
        }
        // Account for declared CPU at completion. Replay folds this time into
        // API capacity, while sleep remains an elapsed-time-only delay.
        if (assignment.cpuMs) tick(assignment.cpuMs);
        return { ...out, ...assignment, time: start, ms: state.time - start };
      } catch (e) {
        if (assignment.cpuMs) tick(assignment.cpuMs);
        return {
          status: 500,
          ...assignment,
          time: start,
          error: e.message,
          ms: state.time - start,
        };
      } finally {
        for (const [id, db] of dbs)
          try {
            db.run('ROLLBACK');
            record(ids.get(id), 'ROLLBACK', ui.requestFinishedRollbackUncommittedTransactions, 'WARN');
          } catch {}
        transactions.clear();
        requestIndex = null;
        vm.dispose();
        rt.dispose();
      }
    }
    const views = {};
    try {
      if ((cmd === 'run' || cmd === 'test') && !state.setupDone && job.setup?.trim()) {
        const connections = services.map((n) => n.connected);
        try {
          for (const node of services) node.connected = true;
          const init = execute({}, -1, job.setup, api, 'js', '');
          if (init.status >= 400) {
            const reason =
              init.error || (typeof init.body === 'string' ? init.body : JSON.stringify(init.body));
            throw Error(
              'SETUP · ' + init.status + (reason ? ' · ' + String(reason).slice(0, 2000) : '')
            );
          }
          state.setupDone = true;
        } finally {
          services.forEach((node, i) => (node.connected = connections[i]));
          traces.length = 0;
        }
      }
      if (cmd === 'step') tick(job.seconds * 1000);
      if (cmd === 'remove') entries(ids.get(job.node)).delete(job.key);
      if (cmd === 'reset') {
        delete state.stores[job.node];
        if (state.idMachines && ids.get(job.node)?.kind === 'mysql') state.idMachines.block = {};
      }
      if (cmd === 'sql') {
        const n = ids.get(job.node);
        check(n?.kind === 'mysql' || n?.kind === 'spanner', ui.sqlInstanceRequired);
        const rows =
          n.kind === 'spanner'
            ? spannerCall(n, /^\s*SELECT\b/i.test(job.sql) ? 'all' : 'run', [job.sql], { ms: 0 })
            : sql(n, 'all', job.sql);
        responses.push({ status: 200, body: rows, ms: 0 });
      }
      if (cmd === 'test') {
        // Replay on a private copy. Each step resolves its own route and API permissions.
        for (const [i, step] of job.steps.entries()) {
          for (const id of step.flushes || []) entries(ids.get(id)).clear();
          if (step.advance != null) tick(step.advance * 1000);
          if (step.fault != null) ids.get(step.fault).offline = step.down;
          if (step.unreachable) {
            responses.push({ status: 503, ms: 0, time: state.time, error: step.unreachable });
            continue;
          }
          if (step.handler != null) {
            for (const n of services) n.connected = step.connected.includes(n.id);
            tick(1);
            responses.push(execute(step.input, i, step.handler, step.api, step.language, step.library));
            if (step.inspectTopic) {
              const events = services
                .filter((n) => n.kind === 'kafka')
                .flatMap((n) => entries(n).get('notifications')?.value || []);
              responses.at(-1).published = events.map(({ key, value }) => ({ key, value }));
            }
          } else responses.push({ status: 200, ms: 0 });
          if (traces.length > 800) throw Error(ui.testCallsExceed800Steps);
        }
      }
      if (cmd === 'run') {
        for (let i = 0; i < requests.length; i++) {
          tick(1);
          responses.push(execute(requests[i], i));
          if (traces.length > 800) throw Error(ui.thisRoundExceeds800StepsPlease);
        }
      }
      for (const n of services) {
        const s = store(n);
        if (n.kind === 'mysql' || n.kind === 'spanner') {
          const db = database(n);
          const tables = sql(
            n,
            'all',
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name LIMIT 24"
          );
          views[n.id] = tables.map(({ name }) => {
            const table = '"' + name.replaceAll('"', '""') + '"';
            const schema = sql(
              n,
              'all',
              'SELECT sql FROM sqlite_master WHERE tbl_name = ? AND sql IS NOT NULL ORDER BY type DESC',
              [name]
            )
              .map((r) => r.sql + ';')
              .join('\n');
            return {
              name,
              schema,
              count: sql(n, 'one', 'SELECT count(*) AS n FROM ' + table).n,
              rows: sql(n, 'all', 'SELECT * FROM ' + table + ' LIMIT 200'),
            };
          });
          s.database = encode(db.export());
        } else s.items = [...entries(n)];
      }
      check(size(state) < 2000000, ui.sandboxDataExceeds2MbThis);
      return { state, views, traces, responses, audit };
    } finally {
      for (const db of dbs.values()) db.close();
    }
  }
  self.onmessage = async (e) => {
    try {
      self.postMessage(await main(e.data));
    } catch (err) {
      self.postMessage({ error: err.message });
    }
  };
}
if (typeof module !== 'undefined') module.exports = sandboxWorker;
