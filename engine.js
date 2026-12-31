'use strict';
const model =
  typeof module === 'undefined'
    ? { compileNode, datasets, makeNode, stableHash, isSql, isStore, isCache, serviceOptions }
    : require('./policy.js');
const trafficCore = typeof module === 'undefined' ? trafficModel : require('./traffic');
const parts = {
  redis: ['Redis', '内存缓存', 15500, 1, '放在 API 后，按容量和淘汰策略缓存热点读取。'],
  mysql: ['MySQL', '关系数据库', 7800, 12, '用聚簇主键、二级索引和缓冲池优化查询。'],
  kafka: ['Kafka', '分区事件流', 10500, 3, '插入 API 与存储之间，模拟按键分区、批量消费和确认延迟。'],
  etcd: ['etcd', '一致性 KV', 3500, 3, '作为小规模键值存储或 S3 的元数据目录，测试多数派失效。'],
  s3: ['S3', '对象存储', 14000, 27, '作为持久化终点，优化对象路径。可连接 etcd 模拟目录操作。'],
  lb: ['负载均衡', '路由', 18000, 2, '根据请求字段选择下游实例。'],
  api: ['API 服务', '投影', 7700, 9, '选择读取字段，平衡网络字节与计算开销。'],
  cache: ['缓存', '键与 TTL', 12000, 2, '拦截热点读取。未命中时回源到存储路径。'],
  db: ['数据库', '分区与索引', 7800, 12, '编辑表结构、索引和分区函数，控制读写开销。'],
  limit: ['限流器', '配额', 20000, 2, '按来源速率执行配额，防止异常请求占满后端。'],
  queue: ['消息队列', '批处理', 9500, 3, '合并写入以降低数据库负载，同时增加等待时间。'],
  cdn: ['CDN', '边缘缓存', 20000, 4, '在 API 之前缓存读取，减少回源。'],
  user: ['用户', '请求', Infinity, 0, '检查流量、样本数据和请求分布。'],
};
const levels = [
  {
    title: '短链接服务',
    desc: '优化短码查询，兼顾跳转延迟和创建成功率。',
    sla: 99,
    latency: 100,
    help: '查询只有 slug。试试按 slug 的哈希分区，并为 slug 建索引。高峰时再检查 API 读取了多少列。',
    waves: [
      ['日常访问', 1200, 0.1, 0.85, 0],
      ['热门链接', 3900, 0.05, 0.98, 0],
      ['创建高峰', 5400, 0.18, 0.89, 0],
    ],
  },
  {
    title: 'API 限流器',
    desc: '保护开放接口，拦截异常请求，同时保证正常用户访问。',
    sla: 98,
    latency: 85,
    block: 95,
    help: '在入口加限流器，按 req.rate 区分高频来源。观察误伤率，同时为 client_key 选择索引和分区。',
    waves: [
      ['开放测试', 1500, 0.1, 0.88, 0.1],
      ['机器人来袭', 6500, 0.1, 0.87, 0.65],
      ['混合流量', 10500, 0.1, 0.9, 0.64],
    ],
  },
  {
    title: '秒杀订单',
    desc: '应对限时抢购与订单写入高峰，保证下单请求及时完成。',
    sla: 99,
    latency: 95,
    help: '按 order_no 分区，在 API 和数据库间加入队列。批次越大，单次写入开销越低，等待过久也会拖慢订单。',
    waves: [
      ['活动预热', 2100, 0.05, 0.96, 0],
      ['开售瞬间', 6400, 0.22, 0.93, 0],
      ['订单涌入', 5100, 0.68, 0.64, 0],
    ],
  },
];
const duration = 20;
const incidents = [
  ['缓存失效', '热点比例降低 20%，更多请求回源'],
  ['流量突增', '请求量额外增长 6%'],
  ['数据库降速', '数据库容量暂时降低 8%'],
];
function sample(wave, index, second) {
  const incident = second >= 7 && second <= 12;
  const sampleWave = [...wave];
  if (incident && index === 0) sampleWave[3] *= 0.8;
  if (incident && index === 1) sampleWave[1] *= 1.06;
  sampleWave[5] = incident && index === 2 ? 0.92 : 1;
  sampleWave[6] = Number(incident);
  const factor = second ? 1 + 0.027 * Math.sin(second * 1.46) + 0.018 * Math.cos(second * 0.84) : 1;
  sampleWave[1] = Math.round(sampleWave[1] * factor);
  return sampleWave;
}
function initial(domain = 0) {
  const d = model.datasets[domain];
  return {
    domain,
    nodes: [
      ['user', 14, 51],
      ['api', 42, 51],
      ['cache', 71, 30],
      ['db', 71, 71],
    ].map(([t, x, y], i) => model.makeNode(t, i, x, y, d)),
    edges: [
      [0, 1],
      [1, 2],
      [1, 3],
    ],
  };
}
function allowed(from, to) {
  return !!{
    user: ['lb', 'api', 'limit', 'cdn'],
    limit: ['lb', 'api', 'cdn'],
    lb: ['api', 'limit', 'cdn'],
    cdn: ['api', 'limit', 'lb'],
    api: ['cache', 'redis', 'db', 'mysql', 'queue', 'kafka', 's3', 'etcd'],
    cache: ['db', 'mysql', 'queue', 'kafka', 's3', 'etcd'],
    redis: ['db', 'mysql', 'queue', 'kafka', 's3', 'etcd'],
    queue: ['db', 'mysql', 's3', 'etcd'],
    kafka: ['db', 'mysql', 's3', 'etcd'],
    s3: ['etcd'],
  }[from]?.includes(to);
}
function canLink({ nodes, edges }, a, b) {
  const kind = (id) => nodes.find((n) => n.id === id)?.type;
  const reaches = (x, y) => x === y || edges.some(([s, t]) => s === x && reaches(t, y));
  return allowed(kind(a), kind(b)) && !reaches(b, a) && !edges.some(([s, t]) => s === a && t === b);
}
// Each cohort represents repeated requests to one logical row. Floating point
// weights preserve the requested mix instead of adding sampling noise.
function workload(d, wave) {
  const [, rps, writes, hot, bots] = wave,
    normal = rps * (1 - bots),
    jobs = [];
  const add = (i, kind, count, rate) => {
    const client = trafficCore.names[i % trafficCore.names.length];
    if (kind !== 'bot') count *= wave[7]?.[client] ?? 1;
    if (!count) return;
    const req = { ...d.rows[i], write: kind === 'write', rate };
    jobs.push({ i, kind, count, client, req, time: 6, project: false, batch: 1 });
  };
  const n = d.rows.length;
  for (let i = 0; i < n; i++) {
    add(i, 'read', normal * (1 - writes) * ((1 - hot) / n + (i < 16 ? hot / 16 : 0)), (i % 18) + 1);
    add(i, 'write', (normal * writes) / n, (i % 8) + 1);
    if (i < 32) add(i, 'bot', (rps * bots) / 32, 130 + 13 * i);
  }
  return jobs;
}
const total = (list, f) => list.reduce((n, j) => n + f(j), 0);
function simulate(graph, wave, index = 0, traceId = -1) {
  const { nodes, edges } = graph,
    d = model.datasets[graph.domain];
  const [, offered, writes, hot, bots] = wave;
  const jobs = workload(d, wave);
  const clients = trafficCore.names.map((name) => ({ name, total: 0, ok: 0 }));
  for (const j of jobs) if (j.kind !== 'bot') clients[j.i % clients.length].total += j.count;
  const normal = wave[7] ? total(clients, (c) => c.total) : offered * (1 - bots);
  const rps = wave[7] ? normal + offered * bots : offered;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out = new Map(
    nodes.map((n) => [n, edges.filter(([a]) => a === n.id).map(([, b]) => byId.get(b))])
  );
  const inbox = new Map(nodes.map((n) => [n, []]));
  inbox.set(byId.get(0), jobs);
  const stats = {},
    flows = {},
    lines = {},
    responses = [],
    trace = [];
  function note(n, j, detail) {
    if (j.i === traceId)
      trace.push({ node: n.id, kind: j.kind, rate: j.req.rate, count: j.count, ms: j.time, detail });
  }
  let stopped = 0,
    collision = 0,
    stale = 0,
    bytes = 0,
    completedWrites = 0;
  const rowTraffic = d.rows.map(() => 0);
  jobs.forEach((j) => (rowTraffic[j.i] += j.count));
  const pending = new Set(nodes);
  function send(from, targets, j, route = j.i) {
    if (!targets.length || j.count < 1e-10) return;
    const to = targets[route % targets.length],
      line = from.id + '-' + to.id;
    flows[line] = (flows[line] || 0) + j.count;
    const edge = trafficCore.link({ lines }, from.id, to.id, j.count, j.req.write, 0, j.count);
    j.hops = { edge, group: j.group || 1, parent: j.hops };
    inbox.get(to).push(j);
  }
  function respond(j, count, error = false) {
    for (let hop = j.hops; hop; hop = hop.parent) {
      const replies = (count * (j.group || 1)) / hop.group;
      hop.edge.returned += replies;
      if (error) hop.edge.rejected += replies;
    }
  }
  function done(j, count, delay) {
    respond(j, count);
    if (j.kind === 'read' && count)
      for (let fill = j.cacheFill; fill; fill = fill.parent) {
        const writes = (count * (j.group || 1)) / fill.group;
        const cache = stats[fill.id];
        cache.fills = (cache.fills || 0) + writes;
        cache.load += writes / cache.capacity;
        delay += parts[fill.type][3];
        if (fill.from != null) {
          trafficCore.link({ lines }, fill.from, fill.id, writes, true, 0);
          flows[fill.from + '-' + fill.id] += writes;
        }
      }
    if (j.kind === 'bot' || !count) return;
    if (j.kind === 'write') completedWrites += count;
    clients[j.i % clients.length].ok += count * (j.group || 1);
    responses.push([j.time + delay, count * (j.group || 1)]);
  }
  while (pending.size) {
    // A side cache resolves before the sibling database/queue receives misses.
    const ready = [...pending].filter((t) => ![...pending].some((p) => out.get(p).includes(t)));
    const n =
      ready.find((t) => model.isCache(t.type)) ||
      ready.find((t) => !model.isStore(t.type) && !['queue', 'kafka'].includes(t.type)) ||
      ready.find((t) => ['queue', 'kafka'].includes(t.type)) ||
      ready[0];
    if (!n) throw Error('连线存在循环');
    pending.delete(n);
    const type = n.type,
      targets = out.get(n),
      input = inbox.get(n);
    const count = total(input, (j) => j.count);
    const scale = type === 'etcd' ? 1 : trafficCore.sizeOf(n) / trafficCore.baseCount(type);
    const capacity = (parts[type][2] * scale) / nodes.filter((x) => x.type === type).length;
    const s = (stats[n.id] = {
      rps: count,
      load: 0,
      capacity,
      reads: total(input, (j) => (j.kind === 'read' ? j.count : 0)),
      writes: total(input, (j) => (j.req.write ? j.count : 0)),
      dropped: 0,
    });
    if (type === 'user') {
      for (const j of input) send(n, targets, j);
      continue;
    }
    for (const [key, label, options, def] of model.serviceOptions[type] || []) {
      if (!options.includes(n[key] ?? def)) throw Error(parts[type][0] + ' · ' + label + '无效');
    }
    const rule = model.compileNode(n, d);
    const vars = {
      shards: n.shards,
      prefixes: n.prefixes,
      targets: Math.max(1, targets.length),
      wave: index + 1,
      writes,
      rps,
      event: wave[6] || 0,
    };
    const fail = (msg) => {
      throw Error(parts[type][0] + ' #' + n.id + ' · ' + msg);
    };
    const number = (x, min, max, int = false) =>
      Number.isFinite(x) && x >= min && x <= max && (!int || Number.isInteger(x));
    if (type === 'etcd') {
      const quorum = Math.floor(n.members / 2) + 1,
        online = n.members - n.failed;
      if (online < 0) fail('离线数不能大于成员数');
      s.quorum = quorum;
      s.online = online;
      s.localReads = 0;
      s.denied = 0;
      s.stale = 0;
      let ops = 0;
      for (const j of input) {
        const a = rule.exec(j.req, vars);
        if (typeof a?.serializable !== 'boolean') fail('请返回布尔值 serializable');
        j.local = !j.req.write && a.serializable;
        if (j.local) s.localReads += j.count;
        j.denied = online < (j.local ? 1 : quorum);
        if (j.denied) s.denied += j.count;
        else ops += j.count * (j.local ? 0.42 : j.req.write ? 1.6 + 0.25 * quorum : 1);
      }
      s.load = ops / capacity;
      for (const j of input) {
        const served = j.denied ? 0 : j.count / Math.max(1, s.load);
        const old = j.local
          ? served * Math.min(0.9, writes * (online < quorum ? 0.9 : 0.012 + 0.03 * n.failed))
          : 0;
        s.stale += old;
        stale += old * (j.group || 1);
        s.dropped += j.count - served + old;
        j.time += (j.local ? 2 : 4 + quorum * 2 + n.failed * 3) + pressure(s.load, 7);
        bytes += j.count * (j.catalog ? 32 : 96);
        note(
          n,
          j,
          (j.catalog ? '目录 · ' : '') +
            (j.denied
              ? '无可用法定人数'
              : j.local
              ? '本地读'
              : j.req.write
              ? '多数派提交'
              : '线性一致读')
        );
        respond(j, j.denied ? j.count : old, true);
        done(j, served - old, 0);
      }
      continue;
    }
    if (type === 's3') {
      const keys = new Map(),
        prefixes = new Map();
      for (const j of input) {
        const a = rule.exec(j.req, vars);
        if (typeof a?.key !== 'string' || !a.key.length || a.key.length > 1024)
          fail('对象键应为 1–1024 字符');
        j.path = a.key;
        j.prefix = j.path.includes('/') ? j.path.split('/')[0] : '';
        const existing = keys.get(j.path);
        if (existing !== undefined && existing !== j.i) keys.set(j.path, -1);
        else keys.set(j.path, j.i);
        const weight = j.count * (j.req.write ? 1.65 : 1);
        prefixes.set(j.prefix, (prefixes.get(j.prefix) || 0) + weight);
      }
      const limit = Math.min(2500, capacity / n.prefixes);
      const aggregate = total([...prefixes.values()], (v) => v) / capacity;
      s.buckets = [...prefixes].map(([key, v]) => ({ key, load: Math.max(aggregate, v / limit) }));
      s.load = Math.max(0, ...s.buckets.map((b) => b.load));
      s.conflicts = 0;
      s.objects = keys.size;
      for (const j of input) {
        const load = Math.max(aggregate, prefixes.get(j.prefix) / limit);
        const conflict = keys.get(j.path) === -1;
        const served = conflict ? 0 : j.count / Math.max(1, load);
        if (conflict) {
          s.conflicts += j.count;
          respond(j, j.count, true);
        }
        s.dropped += j.count - served;
        bytes += j.count * (j.path.length + String(j.req[d.payload]).length);
        j.time += parts[type][3] + (j.req.write ? 10 : 0) + pressure(load, 8);
        note(
          n,
          j,
          (j.req.write ? 'PUT ' : 'GET ') + j.path.slice(0, 80) + (conflict ? ' · 键冲突' : '')
        );
        if (targets.length) {
          j.count = served;
          j.catalog = true;
          send(n, targets, j);
        } else done(j, served, 0);
      }
      continue;
    }
    if (model.isSql(type)) {
      if (!number(n.shards, 1, 16, true)) fail('分区数需要 1–16');
      const schema = (s.schema = rule.schema);
      if (type === 'mysql') {
        const pk = schema.indexes[0].keys[0];
        const pkWidth = schema.columns.find((c) => c.key === pk).width;
        const extra = pkWidth * (schema.indexes.length - 1);
        const pages = Math.ceil((d.rows.length * (schema.bytes + schema.indexBytes + extra)) / 4096);
        s.poolHit = Math.min(1, n.pool / pages);
        s.pages = pages;
        s.schema = {
          ...schema,
          indexBytes: schema.indexBytes + extra,
          write: schema.write + extra / 170,
        };
      }
      const scatter = [...rule.uses].some((k) => k !== d.key);
      const shards = (s.shards = Array.from({ length: n.shards }, () => ({
        rows: 0,
        ...trafficCore.machine(),
      })));
      const locations = (s.locations = d.rows.map((row) => {
        const p = rule.exec(row, vars);
        if (!number(p, 0, n.shards - 1, true)) fail('分区函数应返回 0 到 ' + (n.shards - 1) + ' 的整数');
        shards[p].rows++;
        return p;
      }));
      s.fanout = scatter ? n.shards : 1;
      const all = shards.map((_, i) => i);
      const unit = Math.min(2600, capacity / n.shards) * (wave[5] || 1);
      s.capacity = unit * n.shards;
      for (const j of input) {
        if (!j.req.write) {
          if (j.project) s.projected = true;
          else s.full = true;
        }
        const clustered = type === 'mysql' && schema.index?.name === 'primary';
        const indexOnly = schema.covering && j.project;
        const write = j.req.write;
        const returned = j.project
          ? schema.columns.find((c) => c.key === d.payload).width
          : schema.bytes;
        bytes += j.count * (write ? schema.bytes : returned);
        let work = write
          ? s.schema.write * (0.36 + 0.64 / j.batch)
          : schema.index
          ? (indexOnly ? 0.48 : 0.77) + returned / 480
          : 3.3 + schema.bytes / 110;
        if (type === 'mysql') {
          const lookups = write ? 1 : !schema.index ? 4 : clustered || indexOnly ? 1 : 2;
          work += lookups * (1 - s.poolHit) * 0.85;
          if (!write && schema.index && !clustered && !indexOnly) work += 0.22;
        }
        j.cost = work;
        j.dest = write || !scatter ? [locations[j.i]] : all;
        for (const k of j.dest) {
          const shard = shards[k];
          trafficCore.visit(shard, j.req[d.key], write, j.count, j.count * work);
        }
      }
      for (const shard of shards) {
        shard.load = shard.work / unit;
        shard.wait = pressure(shard.load, 8) * (shard.reads + shard.writes);
        shard.errors = (shard.reads + shard.writes) * (1 - 1 / Math.max(1, shard.load));
      }
      s.machines = shards;
      Object.assign(s, trafficCore.diagnose(shards));
      s.load = Math.max(...shards.map((h) => h.load));
      s.ops = total(shards, (h) => h.work);
      for (const j of input) {
        const load = Math.max(...j.dest.map((k) => shards[k].load));
        const fraction = 1 / Math.max(1, load);
        s.dropped += j.count * (1 - fraction);
        j.time += 4 + 6 * j.cost + 2 * (j.dest.length - 1) + pressure(load, 8);
        if (j.i === traceId)
          note(
            n,
            j,
            (j.req.write ? '写入 ×' + j.batch.toFixed(1) : schema.plan) +
              ' · P' +
              j.dest.join(', P') +
              ' · 完成 ' +
              (100 * fraction).toFixed(1) +
              '%'
          );
        done(j, j.count * fraction, 0);
      }
      continue;
    }
    const keyed = new Map(),
      popularity = new Map();
    if (type === 'kafka') s.stream = Array(n.partitions).fill(0);
    let work = 0,
      hits = 0;
    for (const j of input) {
      const a = (j.action = rule.exec(j.req, vars));
      if (type === 'api' && (typeof a?.project !== 'boolean' || !number(a.windowMs ?? 0, 0, 100)))
        fail('请返回布尔值 project 和可选的 windowMs 0–100');
      if (type === 'limit' && !number(a, 0, 50000)) fail('配额范围为 0–50000');
      if (type === 'lb' && !number(a, 0, vars.targets - 1, true)) fail('下游编号超出范围');
      if (
        (type === 'queue' || type === 'kafka') &&
        (!number(a?.batch, 1, 256, true) || !number(a?.wait, 0, 100))
      )
        fail('请返回 batch 1–256 和 wait 0–100');
      if (type === 'kafka') {
        if (!['number', 'string'].includes(typeof a?.key)) fail('key 必须是字符串或数值');
        if (!j.req.write) continue;
        j.partition = model.stableHash(a.key) % n.partitions;
        s.stream[j.partition] += j.count;
      }
      if (model.isCache(type) || type === 'cdn') {
        if (!['number', 'string'].includes(typeof a?.key) || !number(a.ttl, 0, 3600))
          fail('返回 key 和 ttl (0–3600)');
        if (j.kind === 'read' && a.ttl > 0) {
          if (!keyed.has(a.key)) keyed.set(a.key, j.i);
          popularity.set(a.key, (popularity.get(a.key) || 0) + j.count);
        }
      }
      work += j.count * (type === 'api' && !j.req.write && !a.project ? 1.6 : 1);
    }
    s.load = work / capacity;
    if (type === 'redis') {
      const rank = (key) =>
        n.eviction === 'LFU'
          ? popularity.get(key)
          : popularity.get(key) /
            -Math.log((model.stableHash('recent' + String(key)) + 0.5) / 4294967296);
      const ranked = [...keyed.keys()].sort((a, b) => rank(b) - rank(a));
      for (const key of ranked.slice(n.entries)) keyed.delete(key);
      s.resident = keyed.size;
      s.excluded = ranked.length - keyed.size;
    }
    if (type === 'kafka') {
      s.perPartition = Math.min(1850, capacity / n.partitions);
      s.load = Math.max(...s.stream) / s.perPartition;
      s.batchTotal = 0;
    }
    const delay = parts[type][3] + pressure(s.load, 7);
    const stores = targets.filter((t) => !model.isCache(t.type)),
      caches = targets.filter((t) => model.isCache(t.type));
    for (const j of input) {
      const a = j.action;
      if (type === 'kafka' && !j.req.write) {
        note(n, j, '读取旁路');
        send(n, targets, j);
        continue;
      }
      const localLoad = type === 'kafka' ? s.stream[j.partition] / s.perPartition : s.load;
      const kept = j.count / Math.max(1, localLoad);
      s.dropped += j.count - kept;
      j.count = kept;
      j.time +=
        type === 'kafka' ? parts[type][3] + pressure(localLoad, 7) + (n.acks === 'all' ? 5 : 1) : delay;
      switch (type) {
        case 'api':
          j.project = a.project;
          if (a.windowMs && j.kind === 'read') {
            j.group = 1 + (j.count * a.windowMs) / 1000;
            j.count /= j.group;
            j.time += a.windowMs / 2;
          }
          if (j.i === traceId)
            note(
              n,
              j,
              (j.req.write ? '写入' : a.project ? '字段投影' : '完整行') +
                (j.group ? ' · 合并 ' + j.group.toFixed(2) + '×' : '')
            );

          if (caches.length && (!j.req.write || !stores.length)) {
            const dest = caches[j.i % caches.length];
            if (!out.get(dest).length) j.fallback = { from: n, stores };
            send(n, [dest], j);
          } else send(n, stores, j);
          break;
        case 'lb':
          note(n, j, '下游 ' + a);
          send(n, targets, j, a);
          break;
        case 'limit': {
          const reject = j.count * (1 - Math.min(1, a / j.req.rate));
          respond(j, reject, true);
          if (j.kind === 'bot') stopped += reject;
          else s.dropped += reject;
          j.count -= reject;
          note(n, j, '配额 ' + a + ' · 拒绝 ' + reject.toFixed(2));
          send(n, targets, j);
          break;
        }
        case 'redis':
        case 'cache':
        case 'cdn': {
          if (j.kind === 'read') {
            const frequency = j.i < 16 ? 0.11 : 0.001;
            const regions = type === 'cdn' ? n.regions || 1 : 1;
            const h = !keyed.has(a.key)
              ? 0
              : (type === 'cdn' ? 0.72 : 0.97) * (1 - Math.exp((-frequency * a.ttl) / regions));
            if (type === 'cdn') j.time += 12 / regions;
            const matched = j.count * h;
            const wrong = keyed.get(a.key) !== j.i ? matched : 0;
            const expired = (matched - wrong) * Math.min(0.75, (writes * a.ttl) / 2800);
            if (j.i === traceId)
              note(
                n,
                j,
                '键 ' +
                  String(a.key).slice(0, 32) +
                  ' · 命中 ' +
                  (100 * h).toFixed(1) +
                  '% · 回源 ' +
                  (j.count - matched).toFixed(2)
              );
            hits += matched;
            collision += wrong * (j.group || 1);
            stale += expired * (j.group || 1);
            s.dropped += wrong + expired;
            respond(j, wrong + expired, true);
            done(j, matched - wrong - expired, 0);
            j.count -= matched;
            s.misses = (s.misses || 0) + j.count;
            j.cacheFill = {
              id: n.id,
              type,
              group: j.group || 1,
              from: j.fallback?.from.id,
              parent: j.cacheFill,
            };
          }
          if (j.fallback) {
            // A side-cache miss returns to the API before it queries the store.
            j.hops.edge.returned += j.count;
            j.hops = j.hops.parent;
            const f = j.fallback;
            delete j.fallback;
            send(f.from, f.stores, j);
          } else send(n, targets, j);
          break;
        }
        case 'kafka':
        case 'queue':
          if (j.req.write) {
            const rate = type === 'kafka' ? s.stream[j.partition] : s.writes;
            j.batch = Math.max(1, Math.min(a.batch, 1 + (rate * a.wait) / 1000));
            if (type === 'kafka') s.batchTotal += j.batch * j.count;
            j.time += Math.min(a.wait, ((a.batch - 1) * 1000) / Math.max(rate, 1));
          }
          note(
            n,
            j,
            j.req.write
              ? (type === 'kafka' ? 'P' + j.partition + ' · acks=' + n.acks + ' · ' : '') +
                  '合并写入 ×' +
                  j.batch.toFixed(1)
              : '透传'
          );
          send(n, targets, j);
          break;
      }
    }
    if (model.isCache(type) || type === 'cdn') s.hit = hits / Math.max(0.0001, s.reads);
  }
  for (const n of nodes)
    if (n.id) {
      const s = stats[n.id];
      if (!s.machines) {
        const demand = s.fills ? { ...s, rps: s.rps + s.fills, writes: s.writes + s.fills } : s;
        s.machines = trafficCore.spread(n, demand, pressure(s.load, 7));
        Object.assign(s, trafficCore.diagnose(s.machines));
      }
    }
  responses.sort((a, b) => a[0] - b[0]);
  const ok = total(responses, (a) => a[1]);
  let left = ok * 0.95,
    p95 = 999;
  for (const [time, count] of responses) {
    left -= count;
    if (left <= 0) {
      p95 = Math.ceil(time);
      break;
    }
  }
  const pct = (a, b) => (b ? Math.min(100, (100 * a) / b) : 100);
  return {
    rps,
    stats,
    trace,
    flows,
    lines,
    clients,
    offered,
    p95,
    success: pct(ok, normal),
    writeSuccess: pct(completedWrites, normal * writes),
    block: pct(stopped, offered * bots),
    bytes,
    collision,
    stale,
    rowTraffic,
    readRps: normal * (1 - writes),
    writeRps: normal * writes,
    botRps: offered * bots,
  };
}
function pressure(load, base) {
  return base * Math.min(20, (0.34 * load) / Math.max(0.017, 1 - load));
}
if (typeof module !== 'undefined')
  module.exports = { simulate, initial, levels, canLink, sample, duration, workload };
