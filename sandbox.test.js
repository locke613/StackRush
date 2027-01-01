'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { datasets } = require('./policy');
global.self = global;
Function('require', require('./runtime'))(require);
require('./sandbox')();
const client = (id, kind, options = {}) => ({
  id,
  type: kind,
  kind,
  alias: kind,
  connected: true,
  ...options,
});
const services = [
  client(2, 'redis'),
  client(3, 'mysql'),
  client(4, 'etcd', { members: 3, failed: 0 }),
  client(5, 's3'),
  client(6, 'cdn'),
  client(7, 'kafka'),
];
async function job(source, opts = {}) {
  let result;
  global.postMessage = (data) => {
    result = data;
  };
  const seed = {
    ...datasets[0],
    ddl: 'CREATE TABLE links(id BIGINT PRIMARY KEY,tenant_id INT,slug TEXT,target_url TEXT,created_at BIGINT);CREATE INDEX idx ON links(slug);',
  };
  const data = structuredClone({
    source,
    cmd: 'run',
    requests: [{ slug: seed.rows[0].slug }],
    seed,
    api: 1,
    services,
    ...opts,
  });
  await global.onmessage({ data });
  assert.ok(result && !result.error, result?.error);
  return result;
}
const read = `const key="url:"+req.slug;
const hit=await redis.get(key);
if(hit!==null)return hit;
const row=mysql.query('SELECT target_url FROM links WHERE slug = ?', [req.slug]);
if(!row)return notFound();
redis.set(key,row.target_url,{ttl:60});
return row.target_url;`;
test('Cache-aside uses the actual query result, persists on the next request and expires in virtual time', async () => {
  const res = await job(read);
  assert.deepEqual(
    res.traces.map((t) => t.op),
    ['get', 'query', 'set']
  );
  assert.equal(res.responses[0].body, datasets[0].rows[0].target_url);
  const warm = await job(read, { state: res.state });
  assert.equal(warm.responses[0].ms, 1);
  assert.equal(warm.traces[0].hit, true);
  const later = await job('', { state: warm.state, cmd: 'step', seconds: 60 });
  assert.equal(later.state.stores[2].items.length, 0);
  assert.equal((await job(read, { state: later.state })).traces.length, 3);
});
test('Custom JS, reusable helpers, JSON and request batches work without implicit downstream calls', async () => {
  const inputs = [{ n: 2 }, { n: 5 }];
  const r = await job('let total=0;for(let i=0;i<req.n;i++)total+=twice(i);return reply(201,{total});', {
    requests: inputs,
    library: 'function twice(x){return x*2}',
  });
  assert.deepEqual(
    r.responses.map((t) => t.body),
    [{ total: 2 }, { total: 20 }]
  );
  assert.equal(r.traces.length, 0);
});
test('Disconnected services and page APIs are unavailable, offline services can be caught', async () => {
  const r = await job('return [typeof fetch,typeof document,typeof redis]', {
    services: [client(2, 'redis', { connected: false })],
  });
  assert.deepEqual(r.responses[0].body, ['undefined', 'undefined', 'undefined']);
  const failed = await job(
    'try{redis.get("x")}catch(e){console.log(e.message);return reply(503,"fallback")}',
    { services: [client(2, 'redis', { offline: true })] }
  );
  assert.equal(failed.responses[0].status, 503);
  assert.ok(failed.traces[0].error);
  assert.equal(failed.traces[1].op, 'log');
});
test('SQL changes survive export, parameter binding, explicit commit and implicit rollback', async () => {
  const first =
    await job(`mysql.begin();mysql.run("CREATE TABLE labels (id INTEGER PRIMARY KEY, name TEXT)");
 mysql.run("INSERT INTO labels VALUES (?, ?)",[1,"a'b"]);mysql.commit();
 mysql.begin();mysql.run("DELETE FROM labels");throw Error("interrupted");`);
  assert.equal(first.responses[0].status, 500);
  const next = await job(`return mysql.all("SELECT * FROM labels WHERE name = ?",["a'b"])`, {
    state: first.state,
  });
  assert.deepEqual(next.responses[0].body, [{ id: 1, name: "a'b" }]);
  assert.match(next.views[3].find((t) => t.name === 'links').schema, /CREATE INDEX/);
  const multiple = await job('return mysql.run("DELETE FROM links; DROP TABLE links")');
  assert.equal(multiple.responses[0].status, 500);
  assert.equal(multiple.views[3][0].count, 192);
});
test('Counters, TTL, hashes, sorted sets and multiple Redis instances maintain independent state', async () => {
  const r = await job(
    `redis.incr("count");redis.expire("count",3);sleep(1000);
 redis.hset("hash","payload",{version:1});redis.zadd("scores",4,"a");redis.zadd("scores",1,"b");
 return [redis.incrby("count",2),redis.ttl("count"),redis.hget("hash","payload"),redis.zrange("scores",0,-1),redis_8.get("count")]`,
    { services: [...services, client(8, 'redis', { alias: 'redis_8' })] }
  );
  assert.deepEqual(r.responses[0].body, [
    3,
    2,
    { version: 1 },
    [
      { score: 1, member: 'b' },
      { score: 4, member: 'a' },
    ],
    null,
  ]);
});
test('S3 objects, conditional etcd updates, Kafka offsets and CDN expiration', async () => {
  const r = await job(`s3.putObject("demo/v1",req);const ok=etcd.compareAndSwap("head",null,"demo/v1");
 const stale=etcd.compareAndSwap("head",null,"demo/v2");
 kafka.produce("events",s3.getObject(etcd.get("head")),"id");
 cdn.set("page","hello",{ttl:1});sleep(1000);
 return [ok,stale,kafka.consume("events",0,1),cdn.get("page")]`);
  assert.deepEqual(r.responses[0].body, [
    true,
    false,
    [{ offset: 0, key: 'id', value: { slug: datasets[0].rows[0].slug } }],
    null,
  ]);
});
test('Test sequences honor per-route service bindings, failures and time advancement', async () => {
  const step = { api: 1, handler: read, input: { slug: datasets[0].rows[0].slug }, connected: [2, 3] };
  const r = await job('', {
    cmd: 'test',
    steps: [
      step,
      step,
      { ...step, fault: 2, down: true },
      { ...step, fault: 2, down: false, advance: 60 },
      { ...step, connected: [3] },
    ],
  });
  assert.deepEqual(
    r.responses.map((t) => t.status),
    [200, 200, 500, 200, 500]
  );
  assert.equal(r.responses[3].ms, 10);
});
test('Execution limits interrupt runaway requests without disabling the next request', async () => {
  const r = await job('while(true){}', { services: [] });
  assert.equal(r.responses[0].status, 500);
  const after = await job('return 1;');
  assert.equal(after.responses[0].body, 1);
});

global.pythonSource = require('./grammars').pythonSource;
const { languageJob, otherRecipe, policyExample } = require('./languages');
const { template, compileNode, makeNode } = require('./policy');
for (const language of ['python', 'java']) {
  const sample = datasets[0],
    first = sample.rows[0];
  const preset = (pattern) =>
    otherRecipe(
      { key: 'slug', value: 'target_url', prefix: 'url:', ttl: 60, limit: 1, fallback: true, pattern },
      sample,
      language
    );
  const run = (source, options = {}) =>
    job('', { ...languageJob({ language, source }, {}), ...options });
  test(language + ' · generated read, update, cache invalidation and fallback', async () => {
    const cold = await run(preset('cache'));
    assert.equal(cold.responses[0].body, first.target_url);
    const warm = await job(read, { state: cold.state });
    assert.equal(warm.traces.length, 1);
    const changed = await run(preset('write'), {
      state: warm.state,
      requests: [{ slug: first.slug, target_url: 'updated' }],
    });
    assert.deepEqual(
      changed.traces.map((t) => t.op),
      ['run', 'del']
    );
    const down = await run(preset('cache'), {
      state: changed.state,
      services: services.map((n) => ({ ...n, offline: n.kind === 'redis' })),
    });
    assert.equal(down.responses[0].body, 'updated');
    assert.ok(down.traces.some((t) => t.name === 'console' && t.args.includes('redis')));
    assert.equal(down.traces.filter((t) => t.error).length, 2);
  });
  test(
    language + ' · service templates handle typed data, rate limits and version conflicts',
    async () => {
      const input = { ...first, next: 'v1' };
      for (const [pattern, status] of [
        ['limit', 429],
        ['cas', 409],
        ['object', 200],
        ['sql', 200],
        ['set', 200],
        ['event', 202],
      ]) {
        const r = await run(preset(pattern), { requests: [input, input] });
        assert.equal(r.responses[1].status, status, pattern + ' ' + JSON.stringify(r.responses));
      }
    }
  );
  test(language + ' · shared functions, loops and captured output', async () => {
    const py = language === 'python';
    const source = py
      ? 'print("hi")\nreturn sum(twice(n) for n in range(4))'
      : 'System.out.println("hi");int s=0; for(int n=0;n<4;n++)s+=twice(n);return s;';
    const library = py ? 'def twice(n):\n    return 2*n' : 'static int twice(int n) {return 2*n;}';
    const r = await job('', languageJob({ language, source }, { libraries: { [language]: library } }));
    assert.equal(r.responses[0].body, 12);
    assert.match(r.traces[0].args, /hi/);
    assert.equal(r.traces[0].time, 1);
  });
  test(language + ' · all challenge presets produce the same decisions as JavaScript', () => {
    for (const type of 'redis mysql kafka etcd cdn s3 api db cache queue lb limit'.split(' ')) {
      for (const example of [false, true]) {
        const node = makeNode(type, 1, 2, 3, sample);
        node.code = template(type, sample, example);
        const exec = (n, write) =>
          compileNode(n, sample).exec(
            { ...first, write, rate: write ? 50 : 5 },
            { writes: write ? 0.55 : 0.1, shards: 3, rps: 4000, targets: 2, prefixes: 4 }
          );
        const variant = { ...node, language, code: policyExample(node.code, language) };
        for (const write of [false, true])
          assert.deepEqual(exec(variant, write), exec(node, write), type);
      }
    }
  });
}
test('Background records track TTL, eviction and SQL rollback, with IDs and log levels', async () => {
  const r = await job(
    `redis.set('a','a');redis.set('b','b',1);
 console.warn('test');mysql.begin();sleep(1200);redis.get('b');`,
    { services: [client(2, 'redis', { entries: 1 }), client(3, 'mysql')] }
  );
  assert.deepEqual(
    r.audit.map((v) => v.op),
    ['EVICTED', 'EXPIRED', 'ROLLBACK']
  );
  assert.deepEqual(
    r.audit.map((v) => v.id),
    [2, 2, 3]
  );
  assert.equal(r.traces[2].op, 'warn');
  assert.equal(r.audit[1].idx, 0);
  assert.equal(r.audit[1].time, r.responses[0].time + r.responses[0].ms);
});

const through =
  'const v=redis.getOrLoad("rt:"+req.slug,req.slug,"slug","target_url",60,10,2); return v===null?notFound():v;';
const linked = [client(2, 'redis', { origin: 3 }), client(3, 'mysql', { connected: false })];
test('Read-through performs parameterized origin lookup, local fill and subsequent hits without direct SQL access', async () => {
  const res = await job(through, {
    services: linked,
    requests: [datasets[0].rows[0], datasets[0].rows[0]],
  });
  assert.deepEqual(
    res.traces.map((t) => [t.from, t.id, t.op]),
    [
      [1, 2, 'get'],
      [2, 3, 'query'],
      [2, 2, 'set'],
      [1, 2, 'get'],
    ]
  );
  assert.equal(res.traces[2].local, true);
  assert.equal(res.traces[3].hit, true);
  assert.equal(res.responses[1].body, datasets[0].rows[0].target_url);
  assert.equal((await job(through)).responses[0].status, 500);
});
test('Missing rows have their own TTL and cannot change the lookup query', async () => {
  const bad = { slug: "' OR 1=1 --" };
  const res = await job(through, { services: linked, requests: [bad, bad] });
  assert.deepEqual(
    res.responses.map((t) => t.status),
    [404, 404]
  );
  assert.equal(res.traces.at(-1).negative, true);
  assert.equal(res.traces.length, 4);
  res.state.time += 11000;
  const retry = await job(through, { services: linked, requests: [bad], state: res.state });
  assert.equal(retry.traces[1].origin, true);
});
test('Failed origins never fill, open a breaker after two errors, and probe after cooldown', async () => {
  const steps = [0, 1, 2, 3].map((i) => ({
    api: 1,
    handler: through,
    connected: [2],
    input: datasets[0].rows[0],
    effects: i < 2 ? [{ id: 3, kind: 'partition' }] : [],
    advance: i === 3 ? 3 : 0,
  }));
  const res = await job(through, { services: linked, cmd: 'test', steps });
  assert.deepEqual(
    res.responses.map((t) => t.status),
    [500, 500, 500, 200]
  );
  assert.equal(res.traces.filter((t) => t.fill).length, 1);
  assert.equal(res.traces.filter((t) => t.origin).length, 3);
  assert.equal(res.traces.find((t) => t.idx === 2).error, '回源熔断中');
});

test('The offline worker reports service errors in the selected language and leaves data intact', async () => {
  const { messagesFor } = require('./messages');
  const startWorker = require('./sandbox');
  try {
    for (const locale of ['en', 'zh', 'ja']) {
      const messages = messagesFor(locale);
      startWorker(messages);
      const result = await job('try { redis.get(null); } catch (e) { return [e.message, req.slug]; }', {
        requests: [{ slug: '缓存・キャッシュ' }],
      });
      assert.deepEqual(result.responses[0].body, [messages.validKeyNameRequired, '缓存・キャッシュ']);
    }
  } finally {
    startWorker();
  }
});

const spannerJob = (source, opts = {}, spanner = {}) =>
  job(source, { services: [client(8, 'spanner', { spanner })], ...opts });
const debit = 'spanner.run("UPDATE Accounts SET balance=balance-25 WHERE id=?", [1]);';
const balance = 'SELECT balance FROM Accounts WHERE id=?';
test('Spanner snapshots survive reload and readAt uses an inclusive commit timestamp', async () => {
  const first = await spannerJob(`spanner.begin(); ${debit}
    spanner.run("UPDATE Accounts SET balance=balance+25 WHERE id=?", [7001]);
    return spanner.commit();`);
  const ack = first.responses[0].body;
  assert.equal(ack.twoPhase, true);
  assert.ok(ack.commitTs < first.state.time);
  const result = await spannerJob(
    `return [
    spanner.readAt("${balance}",[1],req.t-1),
    spanner.readAt("${balance}",[1],req.t),
    spanner.query("${balance}",[1],15000),
    spanner.query("${balance}",[1]),
    spanner.query("SELECT SUM(balance) AS total FROM Accounts")
  ];`,
    { state: first.state, requests: [{ t: ack.commitTs }] }
  );
  assert.deepEqual(result.responses[0].body, [
    { balance: 1000 },
    { balance: 975 },
    { balance: 1000 },
    { balance: 975 },
    { total: 3000 },
  ]);
});
test('Spanner rolls back failed transactions, including statements caught by the handler', async () => {
  const result = await spannerJob(`spanner.begin(); ${debit}
    try { spanner.run("UPDATE Accounts SET balance=-1 WHERE id=?", [7001]); }catch(e){}
    return spanner.query("${balance}",[1]);`);
  assert.equal(result.responses[0].body.balance, 1000);
  assert.ok(result.audit.some((e) => e.op === 'ROLLBACK'));
  const rejected = await spannerJob(`return spanner.query("DELETE FROM Accounts");`);
  assert.equal(rejected.responses[0].status, 500);
});
test('A lost ACK follows a durable commit, an injected ABORTED rolls back before a retry', async () => {
  const tx = 'spanner.begin();' + debit + 'return spanner.commit();';
  const step = (handler, kind) => ({
    handler,
    connected: [8],
    api: 1,
    input: {},
    effects: kind ? [{ id: 8, kind }] : [],
  });
  const result = await spannerJob('', {
    cmd: 'test',
    steps: [
      step(tx, 'abort'),
      step(`return spanner.query("${balance}",[1]);`),
      step(tx, 'ack'),
      step(`return spanner.query("${balance}",[1]);`),
      step(`function transfer(){${tx}}try{return transfer();}catch(e){return transfer();}`, 'abort'),
      step(`return spanner.query("${balance}",[1]);`),
    ],
  });
  assert.deepEqual(
    result.responses.map((r) => r.status),
    [500, 200, 500, 200, 200, 200]
  );
  assert.deepEqual(
    [1, 3, 5].map((i) => result.responses[i].body.balance),
    [1000, 975, 950]
  );
});
test('During quorum loss a safe historical snapshot can be read while writes fail', async () => {
  const noLeader = { down: [0, 1, 4] };
  const result = await spannerJob(`${debit} return true;`, {}, noLeader);
  assert.match(result.responses[0].error, /UNAVAILABLE/);
  const stale = await spannerJob(
    `return spanner.query("${balance}",[1],15000);`,
    { state: result.state },
    noLeader
  );
  assert.equal(stale.responses[0].body.balance, 1000);
  const expired = await spannerJob(
    `sleep(16000); return spanner.query("${balance}",[1],15000);`,
    { state: result.state },
    noLeader
  );
  assert.match(expired.responses[0].error, /UNAVAILABLE/);
});
test('Snapshot retention expires old versions instead of returning a newer value', async () => {
  const result = await spannerJob(
    `for(let i=0;i<12;i++){${debit}}return spanner.readAt("${balance}",[1],0);`
  );
  assert.match(result.responses[0].error, /OUT_OF_RANGE/);
  assert.ok(result.state.stores[8].history.length <= 10);
});

test('Read-through Redis can use Spanner as its only origin, respecting quorum and cache hits', async () => {
  const cache = client(2, 'redis', { origin: 8 });
  const sp = client(8, 'spanner', { connected: false });
  const first = await job(through, { services: [cache, sp] });
  assert.deepEqual(
    first.traces.map((t) => t.op),
    ['get', 'query', 'set']
  );
  assert.equal(first.traces[1].spanner.stage, 'Strong');
  assert.equal(first.traces[1].from, 2);
  sp.spanner = { down: [0, 1, 4] };
  const hit = await job(through, { services: [cache, sp], state: first.state });
  assert.equal(hit.responses[0].body, datasets[0].rows[0].target_url);
  assert.equal(hit.traces.length, 1);
  const cold = await job(through, { services: [cache, sp] });
  assert.match(cold.responses[0].error, /UNAVAILABLE/);
});
