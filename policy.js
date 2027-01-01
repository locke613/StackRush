'use strict';
if (typeof module !== 'undefined') var ui = require('./messages').messagesFor('zh');
// Parse function bodies, then interpret only a small, finite set of expressions.
// No eval, property traversal, user-defined calls, mutation or loops.
const syntax = typeof module === 'undefined' ? acorn : require('./acorn.js');
function compileBody(source, fields, env) {
  if (!source.trim() || source.length > 3500) throw Error(ui.codeLengthMustBeBetween1);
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
    throw Error(`${ui.step} ` + node.loc.start.line + ` ${ui.fragment3} ` + msg);
  };
  function expression(n) {
    if (!n) throw Error(ui.missingExpression);
    if (n.type === 'Identifier' && names.has(n.name)) return (v) => v[n.name];
    if (n.type === 'MemberExpression' && !n.computed && n.object.name === 'req') {
      const key = n.property.name;
      if (!fields.includes(key)) invalid(n, `${ui.unknownRequestField} ` + key);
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
        if (typeof out === 'string' && out.length > 2048) throw Error(ui.stringTooLong);
        if (typeof out === 'number' && !Number.isFinite(out)) invalid(n, ui.invalidArithmeticResult);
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
          invalid(p, ui.onlySupportsPlainObjectFields);
        return [p.key.name, expression(p.value)];
      });
      return (v) => Object.fromEntries(pairs.map(([k, get]) => [k, get(v)]));
    }
    invalid(n, `${ui.unsupported} ` + (n.name || n.type));
  }
  function statement(n) {
    if (n.type === 'ReturnStatement') return expression(n.argument);
    if (n.type === 'VariableDeclaration' && n.kind === 'const') {
      const list = n.declarations.map((d) => {
        const k = d.id.name;
        if (!k || names.has(k) || k === 'req' || Object.hasOwn(helpers, k))
          invalid(n, ui.pleaseUseIndependentLocalVariableNames);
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
    invalid(n, ui.onlyConstIfElseAndReturn);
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
  if (sql.length > 4096) throw Error(ui.sqlMaxLength4096Chars);
  const lines = sql
    .replace(/--[^\n]*/g, '')
    .toLowerCase()
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
  const table = lines.shift()?.match(/^create\s+table\s+(\w+)\s*\(([\s\S]+)\)$/);
  if (!table || table[1] !== d.table)
    throw Error(`${ui.requiresCreateTable} ` + d.table + ` ${ui.andSemicolon}`);
  const columns = [],
    indexes = [],
    names = new Set();
  for (const part of table[2].split(',')) {
    const m = part
      .trim()
      .match(
        /^(\w+)\s+(bigint|int|integer|smallint|text|varchar\((\d+)\)|char\((\d+)\))(?:\s+not\s+null)?(\s+primary\s+key)?$/
      );
    if (!m) throw Error(`${ui.invalidColumn} ` + part.trim().slice(0, 70));
    const [, key, type, len, pad, primary] = m;
    if (!d.fields.includes(key) || columns.some((c) => c.key === key))
      throw Error(`${ui.unknownOrDuplicateField} ` + key);
    const vals = d.rows.map((r) => r[key]);
    let width = { bigint: 8, int: 4, integer: 4, smallint: 2 }[type];
    if (!!width !== (typeof vals[0] === 'number')) throw Error(key + ` ${ui.typeMismatch}`);
    if (width) {
      if (vals.some((x) => x >= 2 ** (width * 8 - 1)))
        throw Error(key + ` ${ui.exceeds} ` + type + ` ${ui.outOfRange}`);
    } else {
      if (len || pad) {
        if (Number(len || pad) > 4096 || vals.some((s) => s.length > Number(len || pad)))
          throw Error(
            key + ` ${ui.lengthRequired} ` + Math.max(...vals.map((s) => s.length)) + ` ${ui.to4096}`
          );
      }
      width = pad
        ? Number(pad)
        : Math.ceil(vals.reduce((sum, s) => sum + s.length, 0) / vals.length) + (len ? 2 : 4);
    }
    if (primary) {
      if (indexes.length || new Set(vals).size !== vals.length)
        throw Error(ui.requiresASingleUniquePrimaryKey);
      indexes.push({ name: 'primary', keys: [key] });
      names.add('primary');
    }
    columns.push({ key, type, width, primary: !!primary });
  }
  if (columns.length !== d.fields.length || !indexes.length)
    throw Error(ui.preserveAllBusinessFieldsAndSpecify);
  for (const line of lines) {
    const m = line.match(/^create\s+index\s+(\w+)\s+on\s+(\w+)\s*\(([\w,\s]+)\)$/);
    if (!m || m[2] !== d.table || names.has(m[1])) throw Error(ui.checkIndexNameTableNameAnd);
    const keys = m[3].split(',').map((k) => k.trim());
    if (keys.some((k) => !d.fields.includes(k)) || new Set(keys).size !== keys.length)
      throw Error(ui.invalidIndexColumn);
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
const isStore = (t) => isSql(t) || t === 'spanner' || t === 's3' || t === 'etcd';
const serviceOptions = {
  spanner: [],
  redis: [
    ['entries', ui.capacityKeys, [8, 16, 32, 64, 128, 192], 64],
    ['eviction', ui.evictionPolicy, ['LFU', 'LRU'], 'LFU'],
  ],
  kafka: [
    ['partitions', ui.partitionCount, [1, 2, 4, 8, 16], 4],
    ['acks', ui.producerAck, ['all', '1'], 'all'],
  ],
  etcd: [
    ['members', ui.memberCount, [3, 5, 7], 3],
    ['failed', ui.offlineMembers, [0, 1, 2, 3, 4, 5, 6, 7], 0],
  ],
  s3: [['prefixes', ui.prefixCount, [1, 2, 4, 8, 16], 4]],
  mysql: [['pool', ui.bufferPoolPages, [4, 8, 16, 32, 64], 16]],
  cdn: [['regions', ui.edgeRegions, [1, 2, 4, 8], 1]],
};
const hooks = {
  spanner: [ui.spPolicy, 'return { key: req.KEY, staleMs: 0 };', ui.spPolicyHelp],
  redis: [
    ui.cacheKeyAndEviction,
    'return { key: "v1:" + req.KEY, ttl: 45 };',
    ui.specifyKeyTtl03600SLfu,
  ],
  kafka: [
    ui.messagePartitionAndBatch,
    'return { key: req.tenant_id, batch: 16, wait: 8 };',
    ui.writesHashPartitionedByKeyBatch,
  ],
  etcd: [
    ui.readConsistency,
    'return { serializable: false };',
    ui.defaultLinearizableReadsSerializableTrueAllows,
  ],
  s3: [ui.objectKeyAndPrefix, 'return { key: "data/" + req.KEY };', ui.keyIsNonEmptyObjectPath],
  mysql: [
    ui.partitionFunction,
    'return hash(req.KEY) % shards;',
    ui.simulatesInnodbClusteredPrimaryKeySecondary,
  ],
  api: [
    ui.projectionAndCoalescing,
    'return { project: false, windowMs: 0 };',
    ui.projectControlsReadingOnlyBusinessColumns,
  ],
  cache: [ui.cacheKeyAndExpiration, 'return { key: req.KEY, ttl: 30 };', ui.returnKeyAndATtlOf],
  cdn: [ui.edgeCache, 'return { key: req.KEY, ttl: 10 };', ui.returnKeyAndATtlOf2],
  db: [ui.partitionFunction, 'return req.tenant_id % shards;', ui.returnAnIntegerFrom0To2],
  limit: [ui.sourceQuota, 'return 12;', ui.returnRequestsPerSecondAllowedPer],
  lb: [ui.requestRouting, 'return hash(req.KEY) % targets;', ui.returnAnIndexFrom0To],
  queue: [ui.batchSubmit, 'return { batch: 4, wait: 8 };', ui.return1256ItemsPerBatch],
};
function template(type, d, example = false) {
  const examples = {
    spanner: 'return { key: req.KEY, staleMs: 15000 };',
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
    code: type === 'custom' ? '' : template(type, d),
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
