// This function is serialized into an offline worker together with the bundled runtimes.
// Only JSON crosses the QuickJS boundary. No application JS executes in the page realm.
function sandboxWorker(ui = require('./messages').messagesFor('zh')) {
  const encode = (bytes) => {
    let str = '';
    for (let i = 0; i < bytes.length; i += 8192)
      str += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(str);
  };
  const decode = (str) => Uint8Array.from(atob(str), (c) => c.charCodeAt(0));
  const size = (value) => new TextEncoder().encode(JSON.stringify(value)).length;
  const keyOf = (value) => {
    if (!['number', 'string'].includes(typeof value) || String(value).length > 1024)
      throw Error(ui.validKeyNameRequired);
    return String(value);
  };
  function check(test, msg) {
    if (!test) throw Error(msg);
  }
  // Skulpt and its builtins live entirely inside the per-request QuickJS context.
  function runPython(code, services, payload) {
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
      bindings +
      '\n';
    try {
      const module = Sk.importMainWithBody('handler', false, helpers + code, false);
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
  async function main(job) {
    const [Q, SQL] = await self.engines;
    const { services, seed, cmd, source, requests, api } = job;
    const state = job.state || { time: 0, stores: {} },
      dbs = new Map(),
      maps = new Map();
    const ids = new Map(services.map((s) => [s.id, s]));
    const audit = [];
    let requestIndex = null;
    function record(node, op, detail, level = 'INFO') {
      if (audit.length < 800)
        audit.push({
          id: node.id,
          idx: requestIndex,
          time: state.time,
          op,
          detail: String(detail).slice(0, 500),
          level,
        });
    }
    const store = (node) => {
      let s = state.stores[node.id];
      if (!s || s.type !== node.type)
        s = state.stores[node.id] = {
          type: node.type,
          items: [],
          hits: 0,
          misses: 0,
          calls: 0,
          revision: 0,
          evicted: 0,
        };
      return s;
    };
    function database(n) {
      if (!dbs.has(n.id)) {
        const saved = store(n).database;
        const db = new SQL.Database(saved ? decode(saved) : undefined);
        dbs.set(n.id, db);
        if (!saved) {
          db.run(seed.ddl);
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
    function sql(n, method, query, params = []) {
      const db = database(n);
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
          rows.push(stmt.getAsObject());
          if (method === 'query' || method === 'one') break;
          if (rows.length > 500) throw Error(ui.resultExceeds500RowsPleaseUse);
        }
        if (method === 'run') return { changes: db.getRowsModified() };
        return method === 'all' ? rows : rows[0] ?? null;
      } finally {
        statements.return();
      }
    }
    function entries(n) {
      if (!maps.has(n.id)) maps.set(n.id, new Map(store(n).items));
      const m = maps.get(n.id);
      for (const [k, v] of m)
        if (v.expires != null && v.expires <= state.time) {
          m.delete(k);
          record(n, 'EXPIRED', k);
        }
      if (n.kind === 'redis' && m.size > (n.entries || 192)) {
        const score = (v) => (n.eviction === 'LFU' ? v.freq : v.last);
        const excess = m.size - (n.entries || 192);
        for (const [key] of [...m].sort((a, b) => score(a[1]) - score(b[1])).slice(0, excess)) {
          m.delete(key);
          record(n, 'EVICTED', key, 'WARN');
          store(n).evicted++;
        }
      }
      return m;
    }
    function tick(ms) {
      check(Number.isFinite(ms) && ms >= 0 && ms <= 31536000000, ui.timeMustBeBetween0And);
      state.time += ms;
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
        if (n.kind === 'redis' && !old && m.size >= (n.entries || 192)) {
          const score = (v) => (n.eviction === 'LFU' ? v.freq : v.last);
          const victim = [...m].sort((a, b) => score(a[1]) - score(b[1]))[0];
          m.delete(victim[0]);
          record(n, 'EVICTED', victim[0], 'WARN');
          s.evicted++;
        }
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
          rev: ++s.revision,
        };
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
          if (op === 'zrange') return list.slice(second, third === -1 ? undefined : third + 1);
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
        if (n.members - n.failed <= n.members / 2) throw Error(ui.etcdHasNoQuorum);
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
      redis: 'get getOrLoad set del delete expire ttl incr incrby hset hget hgetall zadd zrange',
      cdn: 'get set delete',
      mysql: 'query one all run begin commit rollback',
      etcd: 'get put delete compareAndSwap',
      kafka: 'produce consume',
      s3: 'getObject putObject deleteObject listObjects',
    };
    const latency = { redis: 1, mysql: 8, etcd: 5, kafka: 4, s3: 24, cdn: 3 };
    function execute(
      payload,
      idx,
      handler = source,
      caller = api,
      language = job.language,
      library = job.library
    ) {
      requestIndex = idx;
      const py = language === 'python';
      const start = state.time;
      let calls = 0;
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
          if (n.kind === 'mysql') {
            // This is a routing hint for the capacity model only. SQL stays on one SQLite database.
            const parameters = Array.isArray(args[1]) ? args[1] : [];
            const param = parameters.at(-1);
            if (typeof param === 'string' || typeof param === 'number')
              item.routeKey = String(param).slice(0, 96);
          } else if (args.length)
            item.routeKey = String(
              n.kind === 'kafka' && op === 'produce' ? args[2] ?? args[0] : args[0]
            ).slice(0, n.kind === 'redis' ? 1024 : 96);
          traces.push(item);
          tick(ms);
          store(n).calls++;
          if (lost || fault === 'partition')
            throw Error(n.alias + (lost ? ` ${ui.packetTimeout}` : ` ${ui.networkPartition}`));
          const value = invoke(n, op, args);
          item.bytes = size(args) + size(value ?? null);
          if (
            fault === 'ack' &&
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
            ].includes(op)
          ) {
            item.noReply = true;
            throw Error(n.alias + ` ${ui.writeExecutedAcksLost}`);
          }
          const result = JSON.stringify({ value });
          check(result.length <= 128000, ui.resultTooLargePleaseNarrowThe);
          item.value = short(value);
          if (['get', 'hget', 'getObject', 'query', 'one'].includes(op)) item.hit = value !== null;
          return { item, value };
        } catch (e) {
          if (item) item.error = e.message;
          throw e;
        }
      }
      // A simulated cache-side loader. The only DB it can use is the topology's origin.
      function loadThrough(n, [key, lookup, field, column, ttl = 60, negativeTTL = 0, cooldown = 0]) {
        const db = ids.get(n.origin);
        check(db?.kind === 'mysql', ui.connectRedisMysqlFirst);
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
            { origin: true, parentKey: item.routeKey }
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
        if (seconds)
          callService(n, 'set', [key, loaded, seconds], n.id, {
            local: true,
            fill: true,
            negative: loaded == null,
          });
        item.bytes = size([key]) + size(loaded);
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
          ',req)'
        : (library || '') + '\n' + handler;
      const userCode = `"use strict";
        let outcome;
        const call=(id,op,args)=>{const r=JSON.parse(__io(JSON.stringify([id,op,args])));if(r.error)throw new Error(r.error);return r.value};
        const client=(id,methods)=>Object.freeze(Object.fromEntries(methods.split(' ').map(op=>[op,(...args)=>call(id,op,args)])));
        const now=()=>call(-1,'now',[]),sleep=ms=>call(-1,'sleep',[ms]),console={log:(...args)=>call(-1,'log',args),warn:(...args)=>call(-1,'warn',args),error:(...args)=>call(-1,'error',args)};
        const reply=(status,body)=>({status,body}), redirectTo=url=>reply(302,{location:url}),notFound=()=>reply(404,{error:"Not found"});
        const req=JSON.parse(${JSON.stringify(JSON.stringify(payload))}),request=req;
        ${clients}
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
        const result = run('outcome');
        let text;
        try {
          text = vm.getString(result);
        } finally {
          result.dispose();
        }
        check(text && text !== 'undefined' && text.length < 160000, ui.requestNotFinishedOrReturnedData);
        const out = JSON.parse(text);
        check(
          Number.isInteger(out?.status) && out.status >= 100 && out.status < 600,
          ui.invalidResponseStatusCode
        );
        return { ...out, time: start, ms: state.time - start };
      } catch (e) {
        return { status: 500, time: start, error: e.message, ms: state.time - start };
      } finally {
        for (const [id, db] of dbs)
          try {
            db.run('ROLLBACK');
            record(ids.get(id), 'ROLLBACK', ui.requestFinishedRollbackUncommittedTransactions, 'WARN');
          } catch {}
        requestIndex = null;
        vm.dispose();
        rt.dispose();
      }
    }
    const views = {};
    try {
      if (cmd === 'step') tick(job.seconds * 1000);
      if (cmd === 'remove') entries(ids.get(job.node)).delete(job.key);
      if (cmd === 'reset') delete state.stores[job.node];
      if (cmd === 'sql') {
        const n = ids.get(job.node);
        check(n?.kind === 'mysql', ui.sqlInstanceRequired);
        const rows = sql(n, 'all', job.sql);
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
        if (n.kind === 'mysql') {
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
