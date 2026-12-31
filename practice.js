'use strict';
// Each exercise has an observable contract. Architecture choices remain open.
const exercises = [
  {
    title: '短链接服务',
    art: 'mysql',
    domain: 0,
    tier: '基础',
    brief: '让用户用一个短码创建、修改和访问长链接。',
    scale: [10000000, 100, 4, 500, 5, 3],
    target: 100,
    contract:
      'GET /links/:slug 返回目标 URL 字符串，缺失返回 404。PUT 同路径，传 slug、target_url，创建或更新后返回 200。无效参数返回 400。保留 links 表中的示例链接。',
    data: '热门短码贡献约 80% 的读取。链接允许覆盖，已确认的更新必须立即可见。',
    failure: 'Redis 中断时仍需正确读到已提交的链接。恢复后也不能返回旧值。',
    trade: [
      '写库后删除缓存失败，如何避免读到旧值？',
      ['只延长 TTL', '通过版本校验或可靠失效事件协调读写', '给数据库增加只读副本'],
      1,
      '失效消息也可能失败，需要考虑重试、顺序和读路径校验。',
    ],
    change: '同一个热门短码被连续修改，读流量突然翻四倍。如何控制回源并保证读到新版本？',
    routes: [
      ['GET', '/links/:slug', { slug: 's255s' }],
      ['PUT', '/links/:slug', { slug: 'launch', target_url: 'https://example.org/start' }],
    ],
    services: ['redis', 'mysql'],
  },
  {
    title: 'API 限流器',
    art: 'redis',
    domain: 1,
    tier: '基础',
    brief: '控制开放平台中每个客户端的请求频率。',
    scale: [40000000, 0, 5, 120, 1, 2],
    target: 50,
    contract:
      'POST /check，输入 client_key。每个客户从首次请求起 60 秒内最多通过 5 次，允许返回 200，超限返回 429，缺少键返回 400。',
    data: '各租户额度独立，拒绝请求不能续期。模拟时钟从 0 开始，调用 sleep(ms) 或推进时间会消耗窗口。',
    failure: 'Redis 故障时采取保守策略，返回 503 或阻止请求。恢复后保留窗口计数。',
    trade: [
      '多个 API 同时判断额度，怎样避免多放行？',
      ['在同一个原子操作里计数和设置到期时间', '先 GET 再 SET', '每台机器各允许五次'],
      0,
      '并发判断和初始化窗口之间需要原子边界。',
    ],
    change: '两个 Region 需要共享额度，其中一个 Region 被隔离。如何权衡可用性和超额风险？',
    routes: [['POST', '/check', { client_key: 'client-A' }]],
    services: ['redis'],
  },
  {
    title: '限量抢购',
    art: 'db',
    domain: 2,
    tier: '进阶',
    brief: '限量商品开售时，订单不能超卖，重试不能重复扣库存。',
    scale: [2000000, 12, 20, 1200, 3, 3],
    target: 150,
    contract:
      'POST /reserve，传 order_no，每单购买 1 件。全局初始库存 3。成功及重复成功均返回 200，售罄返回 409，缺号返回 400。GET /stock 返回剩余件数（数字）。',
    data: '只有一个 SKU。订单号是幂等键。每轮隔离验证从空订单开始，独立于预置 orders 数据。',
    failure: 'MySQL 不可用时不能误报成功。恢复后允许同一订单重试，库存不能变负。',
    trade: [
      '哪种方案能同时防止重单和并发超卖？',
      ['先查库存再异步扣减', '只在前端禁用按钮', '唯一订单约束与有条件扣减放进同一事务'],
      2,
      '幂等键解决重复，条件写解决并发竞争，共同提交保证一致性。',
    ],
    change: '支付回调重复到达且可能晚于预留超时。画出状态转换和补偿流程。',
    routes: [
      ['POST', '/reserve', { order_no: 'O-01' }],
      ['GET', '/stock', {}],
    ],
    services: ['mysql', 'redis'],
  },
  {
    title: '通知去重',
    art: 'kafka',
    domain: 0,
    tier: '进阶',
    brief: '把通知事件可靠地投递到消息流，处理重复提交。',
    scale: [20000000, 1, 6, 600, 1, 3],
    target: 120,
    contract:
      'POST /notify 输入 id 和 text。向 Kafka 的 notifications 主题写入完整请求，以 id 为消息键。首次及重复请求都返回 202。缺字段返回 400。',
    data: '同一个 id 只应投递一次，不同 id 不能相互覆盖。验证会直接读取 Kafka 中的记录。',
    failure: 'Kafka 不可用时返回 503，恢复后再次提交必须可投递。额外测试会丢失写确认。',
    trade: [
      '发布成功但收到超时，哪项最有助于安全重试？',
      ['换一个事件 ID', '稳定事件 ID 和消费端幂等记录', '直接忽略失败'],
      1,
      '发送端可能无法区分失败和确认丢失，需明确去重边界。',
    ],
    change: '多个消费者乱序处理了同一用户的通知。如何保证按用户有序并支持回放？',
    routes: [['POST', '/notify', { id: 'msg-1', text: 'Hello' }]],
    services: ['kafka', 'redis'],
  },
  {
    title: '版本化 KV',
    art: 'etcd',
    domain: 0,
    tier: '高级',
    brief: '构建支持条件更新的小型配置中心。',
    scale: [500000, 30, 8, 1024, 1, 3],
    target: 80,
    contract:
      'PUT /kv 传 key、expected、next。值是字符串，首次 expected 为 null。匹配返回 200，不匹配返回 409。GET /kv 传 key，返回当前字符串或 404。缺少 key 返回 400。',
    data: '不同 key 相互隔离。以最后一次成功更新作为下一次条件写的基准。',
    failure: 'etcd 隔离时不能确认未经提交的写入，恢复后仍可读取之前的提交。',
    trade: [
      '普通的两阶段读写中，哪项能直接防止并发覆盖？',
      ['以原子 CAS 校验先前版本', '读最近的副本', '在客户端重试 SET'],
      0,
      '读写分离会留下竞争窗口。CAS 需在一致的存储中执行。',
    ],
    change: '客户端写入成功但丢了 ACK。如何设计重试协议区分冲突与自己已提交的写？',
    routes: [
      ['PUT', '/kv', { key: 'color', expected: null, next: 'blue' }],
      ['GET', '/kv', { key: 'color' }],
    ],
    services: ['etcd'],
  },
  {
    title: '快照目录',
    art: 's3',
    domain: 0,
    tier: '高级',
    brief: '在对象存储之上实现带冲突检测的快照发布。',
    scale: [100000, 20, 12, 65000, 2, 3],
    target: 200,
    contract:
      'PUT /snapshot 输入 table、id、base、rows。提交成功返回 201，过期 base 或重复版本返回 409。GET /snapshot 输入 table，返回 {id,base,rows} 或 404。首次 base 为 null。',
    data: '每个版本使用独立对象。失败的提交可以留下孤立对象，读者只能看到最后一次发布成功的版本。',
    failure: 'S3 隔离时不得发布缺失对象的版本。恢复后旧版本仍须可读。',
    trade: [
      '并发写者都基于同一版本，如何只让一位发布？',
      ['覆盖同名对象', '按本地时间选择', '写入独立对象后原子比较并更新目录指针'],
      2,
      '条件提交与独立对象组合，可以避免失败写者污染已发布的数据。',
    ],
    change: '一次提交写完文件后崩溃。如何识别孤儿文件，同时避免误删长查询仍在读取的快照？',
    routes: [
      ['PUT', '/snapshot', { table: 'sales', base: null, id: 'v1', rows: [{ n: 1 }] }],
      ['GET', '/snapshot', { table: 'sales' }],
    ],
    services: ['s3', 'etcd'],
  },
];
function interviewCases(id, d, salt) {
  const cases = [];
  const add = (name, r, input, status, body, options = {}) =>
    cases.push({ name, r, input, status, body, ...options });
  const fault = { fault: true, group: '韧性' },
    critical = { critical: true };
  const a = 'alpha' + salt,
    b = 'beta' + salt,
    c = 'gamma' + salt;
  if (id === 0) {
    const row = d.rows[salt % d.rows.length],
      x = { slug: row.slug },
      v = 'https://example.org/' + salt;
    add('读取已有映射', 0, x, 200, row.target_url);
    add('未知短码', 0, { slug: a }, 404);
    add('拒绝空写入', 1, { slug: a }, 400);
    add('新建映射', 1, { slug: a, target_url: v }, 200);
    add('新建后立即可读', 0, { slug: a }, 200, v, critical);
    add('覆盖已有映射', 1, { ...x, target_url: v + '/v2' }, 200);
    add('旧缓存不可见', 0, x, 200, v + '/v2', critical);
    add('缓存网络隔离', 0, x, 200, v + '/v2', fault);
    add('恢复后另一条映射完整', 0, { slug: a }, 200, v, { ...critical, group: '韧性', advance: 65 });
  } else if (id === 1) {
    add('拒绝匿名请求', 0, {}, 400);
    for (let i = 1; i <= 6; i++)
      add(
        '同一客户第 ' + i + ' 次',
        0,
        { client_key: a },
        i <= 5 ? 200 : 429,
        undefined,
        i === 6 ? critical : {}
      );
    add('租户隔离', 0, { client_key: b }, 200);
    add('到期前仍限流', 0, { client_key: a }, 429, undefined, { advance: 58, ...critical });
    add('窗口重置', 0, { client_key: a }, 200, undefined, { advance: 3 });
    add('计数服务不可达', 0, { client_key: a }, [429, 503], undefined, { ...fault, critical: true });
    add('恢复可用', 0, { client_key: b }, 200, undefined, { group: '韧性' });
  } else if (id === 2) {
    add('初始库存', 1, {}, 200, 3);
    add('缺少幂等键', 0, {}, 400);
    add('下单', 0, { order_no: a }, 200);
    add('同一订单重放', 0, { order_no: a }, 200);
    add('不能重复扣减', 1, {}, 200, 2, critical);
    add('数据库隔离', 0, { order_no: b }, [500, 503], undefined, { ...fault, critical: true });
    add('恢复后重试', 0, { order_no: b }, 200, undefined, { group: '韧性' });
    add('最后一件', 0, { order_no: c }, 200);
    add('拒绝超卖', 0, { order_no: 'last' }, 409, undefined, critical);
    add('售罄仍可重放旧订单', 0, { order_no: a }, 200);
    add('库存守恒', 1, {}, 200, 0, critical);
  } else if (id === 3) {
    const msg = (id) => ({ id, text: 'hello ' + id });
    add('参数校验', 0, { id: a }, 400);
    add('首次发送', 0, msg(a), 202);
    add('重复发送', 0, msg(a), 202, undefined, { messages: [msg(a)], ...critical });
    add('消息队列隔离', 0, msg(b), 503, undefined, fault);
    add('恢复后重试', 0, msg(b), 202, undefined, {
      messages: [msg(a), msg(b)],
      group: '韧性',
      ...critical,
    });
    add('写确认丢失', 0, msg(c), [202, 503], undefined, { ...fault, kind: 'ack' });
    add('重试不重复投递', 0, msg(c), 202, undefined, {
      messages: [msg(a), msg(b), msg(c)],
      group: '韧性',
      ...critical,
    });
  } else if (id === 4) {
    add('参数校验', 0, {}, 400);
    add('空键', 1, { key: a }, 404);
    add('首次条件写', 0, { key: a, expected: null, next: b }, 200);
    add('读取已确认值', 1, { key: a }, 200, b, critical);
    add('拒绝旧基准', 0, { key: a, expected: null, next: a }, 409, undefined, critical);
    add('写入另一键', 0, { key: b, expected: null, next: a }, 200);
    add('更新当前版本', 0, { key: a, expected: b, next: c }, 200);
    add('隔离时禁止确认', 0, { key: a, expected: c, next: b }, [500, 503], undefined, {
      ...fault,
      ...critical,
    });
    add('恢复后值不倒退', 1, { key: a }, 200, c, { ...critical, group: '韧性' });
  } else {
    const table = 't' + salt,
      first = { id: a, base: null, rows: [{ n: salt }] },
      second = { ...first, id: b, base: a };
    add('未发布', 1, { table }, 404);
    add('初始化', 0, { table, ...first }, 201);
    add('提交下一版本', 0, { table, ...second }, 201);
    add('拒绝并发旧版本', 0, { table, ...second, id: c }, 409, undefined, critical);
    add('冲突后版本正确', 1, { table }, 200, second, critical);
    add('对象服务隔离', 0, { table, id: 'lost', base: b, rows: [] }, [500, 503], undefined, {
      ...fault,
      ...critical,
    });
    add('旧快照仍可读取', 1, { table }, 200, second, { group: '韧性', ...critical });
  }
  return cases;
}
function capacityNumbers([daily, ratio, peak, bytes, years, copies]) {
  return [
    daily / 86400,
    (daily * (1 + ratio) * peak) / 86400,
    (daily * 365 * years * bytes * copies) / 1e12,
  ];
}
function calcEstimate(input) {
  const parser = typeof module === 'undefined' ? acorn : require('./acorn');
  if (!input.trim() || input.length > 200) throw Error('填写数字或公式');
  const tree = parser.parse(input, { ecmaVersion: 2022 });
  function calc(n) {
    if (n?.type === 'Literal' && typeof n.value === 'number') return n.value;
    if (n?.type === 'BinaryExpression') {
      const a = calc(n.left),
        b = calc(n.right);
      switch (n.operator) {
        case '+':
          return a + b;
        case '-':
          return a - b;
        case '*':
          return a * b;
        case '/':
          return a / b;
        case '**':
          return a ** b;
      }
    }
    throw Error('只支持数字、括号和算术运算');
  }
  if (tree.body.length !== 1) throw Error('仅填一条公式');
  const result = calc(tree.body[0].expression);
  if (!Number.isFinite(result) || result < 0) throw Error('结果必须为非负有限数');
  return result;
}
// The benchmark uses the main success path, with a fresh, deterministic fixture.
function expectedPeak(id, input, d) {
  const seed = exercises[id].routes[0][2];
  switch (id) {
    case 0:
      return { status: 200, body: d.rows.find((r) => r.slug === input.slug)?.target_url };
    case 1:
      return { status: 200 };
    case 2:
      return { status: 200, body: 3 };
    case 3:
      return { status: 202 };
    case 4:
      return { status: 200, body: seed.next };
    case 5:
      return { status: 200, body: { id: seed.id, base: null, rows: seed.rows } };
  }
}
function reviewStats(attempts) {
  const latest = new Map(),
    totals = new Map();
  const independent = attempts
    .filter((a) => a?.report && !a.usedExample)
    .sort((a, b) => b.report.completed - a.report.completed);
  for (const a of independent) if (!latest.has(a.id)) latest.set(a.id, a);
  for (const a of latest.values())
    for (const [key, score, max] of a.report.points) {
      const total = totals.get(key) || { key, score: 0, max: 0 };
      total.score += score;
      total.max += max;
      totals.set(key, total);
    }
  const areas = [...totals.values()].sort((a, b) => a.score / a.max - b.score / b.max);
  const priority = [...latest.values()].sort(
    (a, b) => Number(b.report.critical) - Number(a.report.critical) || a.report.score - b.report.score
  )[0];
  return { count: independent.length, covered: latest.size, areas, priority };
}
function gradeAttempt(attempt, results, load) {
  const ex = exercises[attempt.id],
    expected = capacityNumbers(ex.scale);
  const estimates = expected.map((v, i) => {
    try {
      return Math.abs(calcEstimate(attempt.estimates[i]) - v) <= v * 0.1;
    } catch {
      return false;
    }
  });
  const groups = (type) => results.filter((r) => (r.group || '功能') === type);
  const fraction = (rs) => rs.filter((r) => r.ok).length / Math.max(1, rs.length);
  const points = [
    ['需求范围', attempt.asked.length * 2, 10, '确认接口、规模、数据、目标与故障约束。'],
    ['容量估算', estimates.filter(Boolean).length * 5, 15, '分别核算写 QPS、总峰值和副本存储。'],
    [
      '接口与正确性',
      Math.round(35 * fraction(groups('功能'))),
      35,
      '查看失败请求及实际返回值，优先修复业务不变量。',
    ],
    [
      '故障与恢复',
      Math.round(15 * fraction(groups('韧性'))),
      15,
      '检查部分写入、恢复路径和重试幂等性。',
    ],
    [
      '峰值服务质量',
      load ? (load.success >= 99 ? 8 : 0) + (load.success >= 95 && load.p95 <= ex.target ? 7 : 0) : 0,
      15,
      '按题设峰值重放，观察成功率与 P95，调整瓶颈服务。',
    ],
    ['权衡追问', attempt.answer === ex.trade[2] ? 10 : 0, 10, ex.trade[3]],
  ];
  const critical = results.some((r) => r.critical && !r.ok);
  const raw = points.reduce((total, r) => r[1] + total, 0);
  return { score: Math.min(raw, critical ? 59 : 100), raw, critical, points, estimates, expected };
}
if (typeof module !== 'undefined')
  module.exports = {
    interviewCases,
    expectedPeak,
    reviewStats,
    exercises,
    calcEstimate,
    capacityNumbers,
    gradeAttempt,
  };
const solutions = [
  [
    `if (!req.slug) return reply(400, "slug required");
const key = "url:" + req.slug;
try {
  const hit = redis.get(key);
  if (hit !== null) return hit;
} catch (e) { console.warn(e.message); }
const row = mysql.query("SELECT target_url FROM links WHERE slug = ?", [req.slug]);
if (!row) return notFound();
try { redis.set(key, row.target_url, {ttl:60}); } catch (e) { console.warn(e.message); }
return row.target_url;`,
    `if (!req.slug || !req.target_url) return reply(400, "missing fields");
mysql.begin();
const result = mysql.run("UPDATE links SET target_url = ? WHERE slug = ?",[req.target_url, req.slug]);
if (!result.changes) {
  mysql.run("INSERT INTO links SELECT max(id)+1,1,?,?,? FROM links", [req.slug, req.target_url, now()]);
}
mysql.commit();
redis.del("url:" + req.slug);
return {ok:true};`,
  ],
  [
    `if (!req.client_key) return reply(400, "missing key");
try {
  const key = "limit:" + req.client_key;
  const n = redis.incr(key);
  if (n === 1) redis.expire(key,60);
  return reply(n > 5 ? 429 : 200, {count:n});
} catch (e) { return reply(503, e.message); }`,
  ],
  [
    `if (!req.order_no) return reply(400, "missing order");
mysql.run("CREATE TABLE IF NOT EXISTS reservations (id TEXT PRIMARY KEY)");
mysql.begin();
if (mysql.query("SELECT id FROM reservations WHERE id=?", [req.order_no])) {
  mysql.commit();
  return {reserved:true};
}
const result = mysql.run("INSERT INTO reservations SELECT ? WHERE (SELECT COUNT(*) FROM reservations)<3", [req.order_no]);
mysql.commit();
return reply(result.changes ? 200 : 409, {reserved:!!result.changes});`,
    `mysql.run("CREATE TABLE IF NOT EXISTS reservations (id TEXT PRIMARY KEY)");
return 3 - mysql.query("SELECT COUNT(*) AS n FROM reservations").n;`,
  ],
  [
    `if (!req.id || !req.text) return reply(400, "missing fields");
try {
  // 小样本演示。生产中应考虑事件索引和幂等消费。
  const seen = kafka.consume("notifications",0,500).some(m => m.key === req.id);
  if (!seen) kafka.produce("notifications",req,req.id);
  return reply(202,{accepted:true});
} catch (e) { return reply(503,e.message); }`,
  ],
  [
    `if (!req.key || req.next == null) return reply(400,"missing key or value");
const ok = etcd.compareAndSwap(req.key,req.expected ?? null,req.next);
return reply(ok ? 200 : 409, {ok});`,
    `if (!req.key) return reply(400,"missing key");
return etcd.get(req.key) ?? notFound();`,
  ],
  [
    `const {table,id,base,rows} = req;
const path = table + "/" + id;
if (s3.getObject(path)) return reply(409,"id exists");
s3.putObject(path,{id,base,rows});
const prev = base == null ? null : table + "/" + base;
return reply(etcd.compareAndSwap("head/"+table,prev,path) ? 201 : 409,{id});`,
    `const head = etcd.get("head/" + req.table);
return head === null ? notFound() : s3.getObject(head);`,
  ],
];
if (typeof module !== 'undefined') module.exports.solutions = solutions;
