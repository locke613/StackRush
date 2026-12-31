'use strict';
// Parse function bodies, then interpret only a small, finite set of expressions.
// No eval, property traversal, user-defined calls, mutation or loops.
const syntax = typeof module === 'undefined' ? acorn : require('./acorn.js');
function compileBody(source, fields, env) {
  if (!source.trim() || source.length > 3500) throw Error('代码长度应为 1–3500 字符');
  const root = syntax.parse(source, {
    ecmaVersion: 2020,
    allowReturnOutsideFunction: true,
    locations: true,
  });
  const names = new Set(env),
    uses = new Set();
  const ops = {
    '+': (a, b) => a + b,
    '-': (a, b) => a - b,
    '*': (a, b) => a * b,
    '/': (a, b) => a / b,
    '%': (a, b) => a % b,
    '>': (a, b) => a > b,
    '>=': (a, b) => a >= b,
    '<': (a, b) => a < b,
    '<=': (a, b) => a <= b,
    '===': (a, b) => a === b,
    '!==': (a, b) => a !== b,
    '==': (a, b) => a == b,
    '!=': (a, b) => a != b,
    '^': (a, b) => a ^ b,
    '&': (a, b) => a & b,
    '|': (a, b) => a | b,
    '>>>': (a, b) => a >>> b,
    '>>': (a, b) => a >> b,
    '<<': (a, b) => a << b,
  };
  const helpers = {
    min: Math.min,
    max: Math.max,
    floor: Math.floor,
    ceil: Math.ceil,
    abs: Math.abs,
    round: Math.round,
    hash: stableHash,
  };
  const invalid = (node, msg) => {
    throw Error('第 ' + node.loc.start.line + ' 行 · ' + msg);
  };
  function expression(n) {
    if (!n) throw Error('缺少表达式');
    if (n.type === 'Identifier' && names.has(n.name)) return (v) => v[n.name];
    if (n.type === 'MemberExpression' && !n.computed && n.object.name === 'req') {
      const key = n.property.name;
      if (!fields.includes(key)) invalid(n, '未知请求字段 ' + key);
      uses.add(key);
      return (v) => v.req[key];
    }
    if (n.type === 'Literal' && ['number', 'string', 'boolean'].includes(typeof n.value))
      return () => n.value;
    if (
      n.type === 'CallExpression' &&
      n.callee.type === 'Identifier' &&
      Object.hasOwn(helpers, n.callee.name)
    ) {
      const args = n.arguments.map(expression);
      return (v) => helpers[n.callee.name](...args.map((a) => a(v)));
    }
    if (n.type === 'UnaryExpression' && ['!', '-', '+', '~'].includes(n.operator)) {
      const get = expression(n.argument);
      return (v) =>
        n.operator === '!'
          ? !get(v)
          : n.operator === '-'
          ? -get(v)
          : n.operator === '~'
          ? ~get(v)
          : +get(v);
    }
    if (n.type === 'BinaryExpression' && Object.hasOwn(ops, n.operator)) {
      const x = expression(n.left),
        y = expression(n.right),
        op = ops[n.operator];
      return (v) => {
        const out = op(x(v), y(v));
        if (typeof out === 'string' && out.length > 2048) throw Error('字符串过长');
        if (typeof out === 'number' && !Number.isFinite(out)) invalid(n, '无效算术结果');
        return out;
      };
    }
    if (n.type === 'LogicalExpression' && ['&&', '||'].includes(n.operator)) {
      const x = expression(n.left),
        y = expression(n.right);
      return (v) => (n.operator === '&&' ? x(v) && y(v) : x(v) || y(v));
    }
    if (n.type === 'ConditionalExpression') {
      const t = expression(n.test),
        yes = expression(n.consequent),
        no = expression(n.alternate);
      return (v) => (t(v) ? yes(v) : no(v));
    }
    if (n.type === 'ObjectExpression') {
      const pairs = n.properties.map((p) => {
        if (p.type !== 'Property' || p.computed || p.key.type !== 'Identifier' || p.kind !== 'init')
          invalid(p, '只支持普通对象字段');
        return [p.key.name, expression(p.value)];
      });
      return (v) => Object.fromEntries(pairs.map(([k, get]) => [k, get(v)]));
    }
    invalid(n, '不支持 ' + (n.name || n.type));
  }
  function statement(n) {
    if (n.type === 'ReturnStatement') return expression(n.argument);
    if (n.type === 'VariableDeclaration' && n.kind === 'const') {
      const list = n.declarations.map((d) => {
        const k = d.id.name;
        if (!k || names.has(k) || k === 'req' || Object.hasOwn(helpers, k))
          invalid(n, '请使用独立的局部变量名');
        const value = expression(d.init);
        names.add(k);
        return [k, value];
      });
      return (v) => {
        for (const [k, value] of list) v[k] = value(v);
      };
    }
    if (n.type === 'IfStatement') {
      const t = expression(n.test),
        yes = statement(n.consequent),
        no = n.alternate ? statement(n.alternate) : () => {};
      return (v) => (t(v) ? yes(v) : no(v));
    }
    if (n.type === 'BlockStatement' || n.type === 'Program') {
      const outer = [...names],
        ops = n.body.map(statement);
      names.clear();
      outer.forEach((k) => names.add(k));
      return (v) => {
        for (const op of ops) {
          const result = op(v);
          if (result !== undefined) return result;
        }
      };
    }
    invalid(n, '只允许 const、if / else 和 return');
  }
  const run = statement(root);
  return { uses, exec: (req, vars) => run(Object.assign(Object.create(null), vars, { req })) };
}
function stableHash(value) {
  let h = 31;
  for (const c of String(value)) h = (Math.imul(h, 131) + c.charCodeAt(0)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  return (h ^ (h >>> 16)) >>> 0;
}
const domains = [
  ['links', 'slug', 'target_url', 'https://store.example/item/', 's'],
  ['tokens', 'client_key', 'scope', 'read:stats/team/', 'cli'],
  ['orders', 'order_no', 'items', 'sku=blue&qty=2&warehouse=', 'ord'],
];
const datasets = domains.map(([table, key, payload, prefix, code]) => {
  const rows = Array.from({ length: 192 }, (_, i) => ({
    id: i + 10001,
    tenant_id: i % 5 < 3 ? 1 : 2 + (i % 29),
    [key]: code + (100000 + i * 137).toString(36),
    [payload]:
      prefix +
      (1000 + i) +
      (i % 4 === 0
        ? ''
        : table === 'links'
        ? ['', '?ref=app', '?ref=web', '?ref=share'][i % 4]
        : table === 'tokens'
        ? ['', '/feed', '/events', '/metrics'][i % 4]
        : '&lot=' + i),
    created_at: 1735718400 + i * 61,
  }));
  return { table, key, payload, rows, fields: Object.keys(rows[0]) };
});
function ddlFor(d, indexed = false) {
  return (
    `CREATE TABLE ${d.table} (
  id BIGINT PRIMARY KEY,
  tenant_id INT NOT NULL,
  ${d.key} VARCHAR(32) NOT NULL,
  ${d.payload} TEXT NOT NULL,
  created_at BIGINT NOT NULL
);` + (indexed ? `\nCREATE INDEX idx_lookup ON ${d.table} (${d.key});` : '')
  );
}
// SQL DDL subset. Validate the entire sample corpus and derive an access plan.
function parseSchema(sql, d) {
  if (sql.length > 4096) throw Error('SQL 最长 4096 字符');
  const lines = sql
    .replace(/--[^\n]*/g, '')
    .toLowerCase()
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
  const table = lines.shift()?.match(/^create\s+table\s+(\w+)\s*\(([\s\S]+)\)$/);
  if (!table || table[1] !== d.table) throw Error('需要 CREATE TABLE ' + d.table + ' (...) 和分号');
  const columns = [],
    indexes = [],
    names = new Set();
  for (const part of table[2].split(',')) {
    const m = part
      .trim()
      .match(
        /^(\w+)\s+(bigint|int|integer|smallint|text|varchar\((\d+)\)|char\((\d+)\))(?:\s+not\s+null)?(\s+primary\s+key)?$/
      );
    if (!m) throw Error('字段格式错误 · ' + part.trim().slice(0, 70));
    const [, key, type, len, pad, primary] = m;
    if (!d.fields.includes(key) || columns.some((c) => c.key === key))
      throw Error('未知或重复字段 ' + key);
    const vals = d.rows.map((r) => r[key]);
    let width = { bigint: 8, int: 4, integer: 4, smallint: 2 }[type];
    if (!!width !== (typeof vals[0] === 'number')) throw Error(key + ' 的类型不匹配');
    if (width) {
      if (vals.some((x) => x >= 2 ** (width * 8 - 1))) throw Error(key + ' 超出 ' + type + ' 的范围');
    } else {
      if (len || pad) {
        if (Number(len || pad) > 4096 || vals.some((s) => s.length > Number(len || pad)))
          throw Error(key + ' 长度需要 ' + Math.max(...vals.map((s) => s.length)) + ' 到 4096');
      }
      width = pad
        ? Number(pad)
        : Math.ceil(vals.reduce((sum, s) => sum + s.length, 0) / vals.length) + (len ? 2 : 4);
    }
    if (primary) {
      if (indexes.length || new Set(vals).size !== vals.length) throw Error('需要单个唯一主键');
      indexes.push({ name: 'primary', keys: [key] });
      names.add('primary');
    }
    columns.push({ key, type, width, primary: !!primary });
  }
  if (columns.length !== d.fields.length || !indexes.length)
    throw Error('保留所有业务字段，并指定一个 PRIMARY KEY');
  for (const line of lines) {
    const m = line.match(/^create\s+index\s+(\w+)\s+on\s+(\w+)\s*\(([\w,\s]+)\)$/);
    if (!m || m[2] !== d.table || names.has(m[1]))
      throw Error('请检查索引名称、表名及 CREATE INDEX 语法');
    const keys = m[3].split(',').map((k) => k.trim());
    if (keys.some((k) => !d.fields.includes(k)) || new Set(keys).size !== keys.length)
      throw Error('索引列无效');
    indexes.push({ name: m[1], keys });
    names.add(m[1]);
  }
  const usable = indexes.filter((i) => i.keys[0] === d.key);
  const covering = usable.find((i) => i.keys.includes(d.payload));
  const index = covering || usable[0];
  const bytes = columns.reduce((n, c) => n + c.width, 16);
  const indexBytes = indexes.reduce(
    (n, i) => n + 12 + i.keys.reduce((a, k) => a + columns.find((c) => c.key === k).width, 0),
    0
  );
  const plan = covering ? 'Index Only Scan' : index ? 'Index Scan' : 'Seq Scan';
  return {
    columns,
    indexes,
    indexBytes,
    bytes,
    plan,
    index,
    covering,
    write: 1.3 + bytes / 220 + indexBytes / 170,
  };
}
const isSql = (t) => t === 'db' || t === 'mysql';
const isCache = (t) => t === 'cache' || t === 'redis';
const isStore = (t) => isSql(t) || t === 's3' || t === 'etcd';
const serviceOptions = {
  redis: [
    ['entries', '容量（键）', [8, 16, 32, 64, 128, 192], 64],
    ['eviction', '淘汰策略', ['LFU', 'LRU'], 'LFU'],
  ],
  kafka: [
    ['partitions', '分区数', [1, 2, 4, 8, 16], 4],
    ['acks', '生产者确认', ['all', '1'], 'all'],
  ],
  etcd: [
    ['members', '成员数', [3, 5, 7], 3],
    ['failed', '离线成员', [0, 1, 2, 3, 4, 5, 6, 7], 0],
  ],
  s3: [['prefixes', '前缀数', [1, 2, 4, 8, 16], 4]],
  mysql: [['pool', '缓冲池（页）', [4, 8, 16, 32, 64], 16]],
  cdn: [['regions', '边缘区域', [1, 2, 4, 8], 1]],
};
const hooks = {
  redis: [
    '缓存键与淘汰',
    'return { key: "v1:" + req.KEY, ttl: 45 };',
    '指定键和有效期（0–3600 秒）。LFU 优先保留高频键，LRU 用模拟最近访问顺序估算。容量按样本键数计算。',
  ],
  kafka: [
    '消息分区与批次',
    'return { key: req.tenant_id, batch: 16, wait: 8 };',
    '写入按 key 哈希分区，batch 为每批 1–256 条，wait 为 0–100 毫秒。读取旁路直达下游。all 增加确认延迟，1 仅等首领确认。',
  ],
  etcd: [
    '读取一致性',
    'return { serializable: false };',
    '默认线性一致读。serializable 为 true 时允许本地旧读。写入与线性一致读需多数成员在线。调整离线数，观察可用性。',
  ],
  s3: [
    '对象键与前缀',
    'return { key: "data/" + req.KEY };',
    'key 为非空对象路径。模拟器按首段前缀分摊负载。用 prefixes 变量分散请求，避免不同记录使用同一键。',
  ],
  mysql: [
    '分区函数',
    'return hash(req.KEY) % shards;',
    '模拟 InnoDB 聚簇主键、二级索引回表与缓冲池。分区函数返回 0 到 shards − 1 的整数。',
  ],
  api: [
    '投影与请求合并',
    'return { project: false, windowMs: 0 };',
    'project 控制是否仅读取业务列。windowMs 为同键读取合并窗口（0–100 毫秒），能降低下游压力，但会增加等待。',
  ],
  cache: [
    '缓存键与失效',
    'return { key: req.KEY, ttl: 30 };',
    '返回 key 和 0–3600 秒的 ttl。同一键映射到不同记录会产生冲突，长 TTL 有过期读风险。',
  ],
  cdn: [
    '边缘缓存',
    'return { key: req.KEY, ttl: 10 };',
    '返回 key 和 0–3600 秒的 ttl。边缘命中不占用 API 资源，区域越多，本地访问更快，但单区命中率可能降低。',
  ],
  db: [
    '分区函数',
    'return req.tenant_id % shards;',
    '返回 0 到 shards − 1 的整数。查询只提供业务键，引用其他列会触发分区广播。',
  ],
  limit: [
    '来源配额',
    'return 12;',
    '返回每个来源每秒允许的请求数，范围 0–50000。req.rate 表示该来源的请求频率。',
  ],
  lb: [
    '请求路由',
    'return hash(req.KEY) % targets;',
    '返回下游编号 0 到 targets − 1，编号按连线顺序排列。',
  ],
  queue: [
    '批量提交',
    'return { batch: 4, wait: 8 };',
    '返回每批 1–256 条和等待 0–100 ms。实际批量受写入速率限制。',
  ],
};
function template(type, d, example = false) {
  const examples = {
    redis: 'const ttl = writes > 0.2 ? 8 : 90;\nreturn { key: req.KEY, ttl };',
    kafka: 'const batch = writes > 0.3 ? 48 : 8;\nreturn { key: req.KEY, batch, wait: 12 };',
    etcd: 'return { serializable: !req.write && writes < 0.15 };',
    s3: 'const prefix = hash(req.KEY) % prefixes;\nreturn { key: prefix + "/" + req.KEY };',
    mysql: 'return hash(req.KEY) % shards;',
    db: 'return hash(req.KEY) % shards;',
    api: 'const windowMs = rps > 3000 ? 4 : 0;\nreturn { project: !req.write, windowMs };',
    cache: 'const ttl = writes > 0.3 ? 5 : 60;\nreturn { key: req.KEY, ttl };',
    cdn: 'if (writes > 0.25) return { key: req.KEY, ttl: 0 };\nreturn { key: req.KEY, ttl: 20 };',
    limit: 'if (req.rate > 40) return 2;\nreturn 24;',
    lb: 'return hash(req.id) % targets;',
    queue: 'const batch = writes > 0.3 ? 32 : 8;\nreturn { batch, wait: 10 };',
  };
  return (example ? examples[type] : hooks[type][1]).replaceAll('KEY', d.key);
}
function makeNode(type, id, x, y, d) {
  if (!id) return { type, id, x, y };
  return {
    type,
    id,
    x,
    y,
    code: template(type, d),
    ...(isSql(type) ? { sql: ddlFor(d, type === 'mysql'), shards: 4 } : {}),
    ...Object.fromEntries((serviceOptions[type] || []).map(([k, , , v]) => [k, v])),
  };
}
const hookCache = new WeakMap();
function compileNode(n, d) {
  const old = hookCache.get(n);
  if (
    old &&
    old.language === n.language &&
    old.source === n.code &&
    old.sql === n.sql &&
    old.domain === d
  )
    return old;
  const db = isSql(n.type);
  const rule = compileBody(
    (typeof module === 'undefined' ? policySource : require('./languages').policySource)(
      n.code,
      n.language
    ),
    db ? d.fields : [...d.fields, 'write', 'rate'],
    db
      ? ['shards']
      : ['targets', 'rps', 'wave', 'writes', 'event', ...(n.type === 's3' ? ['prefixes'] : [])]
  );
  const compiled = {
    ...rule,
    domain: d,
    source: n.code,
    language: n.language,
    sql: n.sql,
    schema: db ? parseSchema(n.sql, d) : null,
  };
  hookCache.set(n, compiled);
  return compiled;
}
if (typeof module !== 'undefined')
  module.exports = {
    isSql,
    isCache,
    isStore,
    serviceOptions,
    compileBody,
    compileNode,
    datasets,
    template,
    makeNode,
    parseSchema,
    ddlFor,
    stableHash,
  };
