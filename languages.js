'use strict';
if (typeof module !== 'undefined') var ui = require('./messages').messagesFor('zh');
const langNames = { js: 'JavaScript', python: 'Python', java: 'Java' };
const syntaxTrees = typeof module === 'undefined' ? grammars : require('./grammars').grammars;

// Parse a Java method body. Lower supported syntax to code executed only in the
// isolated QuickJS context, never in the DOM. No JVM or class loading.
function parseLang(language, source, prefix = 0) {
  const tree = syntaxTrees[language].parse(source);
  tree.iterate({
    enter(n) {
      if (n.type.isError) {
        const line = Math.max(1, source.slice(0, n.from).split('\n').length - prefix);
        throw Error(
          langNames[language] +
            ` ${ui.step} ` +
            line +
            ` ${ui.syntaxErrorOnRowCheck} ` +
            (source.slice(n.from, n.from + 16).split('\n')[0] || ui.rowEnd)
        );
      }
    },
  });
  return tree.topNode;
}
function javaRuntime() {
  const List = { of: (...values) => values, copyOf: (a) => [...a] },
    Arrays = { asList: List.of };
  const Map = {
    of: (...values) => {
      if (values.length % 2) throw Error(`Map.of requires key-value pairs`);
      return Object.fromEntries(
        Array.from({ length: values.length / 2 }, (_, i) => [values[2 * i], values[2 * i + 1]])
      );
    },
  };
  const Integer = { parseInt: (s) => parseInt(s, 10), valueOf: Number },
    Long = { parseLong: Integer.parseInt, valueOf: Number },
    Double = { parseDouble: Number };
  const Objects = { equals: (a, b) => a === b };
  // JSON values cross the sandbox boundary as primitives, not boxed objects.
  const __instanceOf = (value, type) => {
    if (type === 'String') return typeof value === 'string';
    if (type === 'Number') return typeof value === 'number';
    if (type === 'Boolean') return typeof value === 'boolean';
    if (type === 'List') return Array.isArray(value);
    if (type === 'Map') return value != null && typeof value === 'object' && !Array.isArray(value);
    return value != null;
  };
  const System = { out: { println: console.log, print: console.log }, err: { println: console.error } };
  const __j = (o, op, ...args) => {
    if (o == null) throw Error('NullPointerException · ' + op);
    const [k, v] = args;
    if (o === String && op === 'valueOf') return String(k);
    if (o === Objects && op === 'equals') return Objects.equals(k, v);
    if (op === 'equals') return o === k;
    if (op === 'equalsIgnoreCase') return o.toLowerCase() === k.toLowerCase();
    if (op === 'getMessage') return o.message;
    if (op === 'length') return o.length;
    if (op === 'size') return o.length ?? Object.keys(o).length;
    if (op === 'isEmpty') return (o.length ?? Object.keys(o).length) === 0;
    if (op === 'contains') return o.includes(k);
    if (op === 'containsKey') return Object.hasOwn(o, k);
    if (op === 'keySet') return Object.keys(o);
    if (op === 'getOrDefault') return Object.hasOwn(o, k) ? o[k] : v;
    if (op === 'get' && typeof o.get !== 'function') return Object.hasOwn(o, k) ? o[k] : null;
    if (op === 'put' && typeof o.put !== 'function') {
      const prev = Object.hasOwn(o, k) ? o[k] : null;
      Object.defineProperty(o, k, { value: v, enumerable: true, configurable: true, writable: true });
      return prev;
    }
    if (op === 'add' && Array.isArray(o)) {
      o.push(k);
      return true;
    }
    if (op === 'intValue' || op === 'longValue') return Math.trunc(o);
    if (op === 'doubleValue') return Number(o);
    if (typeof o[op] !== 'function') throw Error(`Unsupported method · ` + op);
    return o[op](...args);
  };
}
function compileJava(source, library = '', policy = false) {
  const text = 'class Endpoint { Object handle(){\n' + source + '\n}\n' + library + '\n}';
  const root = parseLang('java', text, 1);
  const raw = (n) => text.slice(n.from, n.to);
  function children(n) {
    const a = [];
    for (let c = n.firstChild; c; c = c.nextSibling)
      if (!['LineComment', 'BlockComment'].includes(c.name)) a.push(c);
    return a;
  }
  const body = root.getChild('ClassDeclaration')?.getChild('ClassBody');
  const handler = body?.getChild('MethodDeclaration');
  if (!handler || children(root).length !== 1) throw Error(ui.pleaseFillInTheJavaMethod);
  function emit(n) {
    const cs = children(n),
      first = cs[0],
      last = cs.at(-1);
    const unsupported = () => {
      throw Error(`${ui.javaNotYetSupported} ` + n.name + ' · ' + raw(n).slice(0, 50));
    };
    switch (n.name) {
      case 'LocalVariableDeclaration':
      case 'FieldDeclaration':
        return (
          (policy ? 'const ' : 'let ') +
          cs
            .filter((t) => t.name === 'VariableDeclarator')
            .map(emit)
            .join(',') +
          ';'
        );
      case 'MethodDeclaration': {
        const params = n
          .getChild('FormalParameters')
          .getChildren('FormalParameter')
          .map((p) => raw(p.getChild('Definition')));
        return (
          'function ' +
          raw(n.getChild('Definition')) +
          '(' +
          params.join(',') +
          ')' +
          emit(n.getChild('Block'))
        );
      }
      case 'CatchFormalParameter':
        return '(' + raw(n.getChild('Definition')) + ')';
      case 'CastExpression':
        return '(' + emit(last) + ')';
      case 'InstanceofExpression': {
        const type = raw(last);
        if (policy || cs.length !== 3 || !['String', 'Number', 'Boolean', 'List', 'Map', 'Object'].includes(type))
          unsupported();
        return '__instanceOf(' + emit(first) + ',' + JSON.stringify(type) + ')';
      }
      case 'EnhancedForStatement': {
        const spec = n.getChild('ForSpec');
        return (
          'for(const ' +
          raw(spec.getChild('Definition')) +
          ' of ' +
          emit(children(spec).at(-2)) +
          ')' +
          emit(last)
        );
      }
      case 'IntegerLiteral':
        return raw(n).replace(/[lL]$/, '');
      case 'FloatingPointLiteral':
        return raw(n).replace(/[dDfF]$/, '');
      case 'ObjectCreationExpression': {
        const type = raw(cs[1]).split('<')[0];
        if (['HashMap', 'LinkedHashMap', 'TreeMap'].includes(type))
          return 'Object.assign({},...[' + emit(last).slice(1, -1) + '])';
        if (['ArrayList', 'LinkedList'].includes(type))
          return 'Array.from((' + (emit(last).slice(1, -1) || '[]') + ') || [])';
        if (type.endsWith('Exception') || type === 'Error') return 'new Error' + emit(last);
        unsupported();
        break;
      }
      case 'ArrayCreationExpression':
        if (last.name === 'ArrayInitializer') return emit(last);
        unsupported();
        break;
      case 'ArrayInitializer':
        return '[' + cs.slice(1, -1).map(emit).join(' ') + ']';
      case 'MethodInvocation': {
        if (cs.length === 2) return raw(first) + emit(last);
        if (cs.length !== 4) unsupported();
        if (policy) {
          const name = raw(first) + '.' + raw(cs[2]),
            args = children(last)
              .slice(1, -1)
              .filter((a) => a.name !== ',')
              .map(emit);
          if (name === 'req.get' && args.length === 1) return 'req.' + policyField(args[0]);
          if (name === 'Map.of' && args.length % 2 === 0)
            return (
              '{' +
              args.flatMap((v, i) => (i % 2 ? [] : [policyField(v) + ':' + args[i + 1]])).join(',') +
              '}'
            );
          unsupported();
        }
        const args = emit(last).slice(1, -1).trim();
        return '__j(' + emit(first) + ',' + JSON.stringify(raw(cs[2])) + (args ? ',' + args : '') + ')';
      }
      case 'ClassDeclaration':
      case 'LambdaExpression':
      case 'TryWithResourcesStatement':
      case 'InterfaceDeclaration':
      case 'SwitchExpression':
      case 'MethodReference':
        unsupported();
        break;
    }
    return n.firstChild ? cs.map(emit).join(' ') : raw(n);
  }
  const js = javaRuntime.toString();
  const lib = children(body).slice(2, -1).map(emit).join('\n');
  const block = emit(handler.getChild('Block'));
  if (policy) return block;
  const result = js.slice(js.indexOf('{') + 1, js.lastIndexOf('}')) + '\n' + lib + '\n' + block;
  const parser = typeof module === 'undefined' ? acorn : require('./acorn');
  try {
    parser.parse('function handler(req){\n' + result + '\n}', { ecmaVersion: 'latest' });
  } catch {
    throw Error(ui.javaMethodBodyContainsUnsupportedExpressions);
  }
  return result;
}
function languageJob(route, graph) {
  const language = route.language || 'js',
    source = route.source;
  const library = language === 'js' ? graph.library || '' : graph.libraries?.[language] || '';
  if (language === 'java') return { language, source: compileJava(source, library), library: '' };
  return { language, source, library };
}
function loaderArgs(c) {
  return [c.key, c.value, c.ttl, c.negativeTTL ?? 10, c.cooldown ?? 2]
    .map((v) => JSON.stringify(v))
    .join(', ');
}
function otherRecipe(config, d, language, legacyJava = false) {
  const { key, value, pattern, ttl, prefix, fallback, limit = 5 } = config;
  const {
    redis = 'redis',
    mysql = 'mysql',
    kafka = 'kafka',
    s3 = 's3',
    etcd = 'etcd',
  } = config.clients || {};
  const py = language === 'python',
    q = JSON.stringify;
  const field = (o, k) => o + '.get(' + q(k) + ')';
  const k = field('req', key),
    payload = field('req', d.payload);
  const keyExpr = q(prefix) + ' + ' + (py ? 'str' : 'String.valueOf') + '(' + k + ')';
  const list = (xs) => (py ? '[' + xs + ']' : 'List.of(' + xs + ')');
  const sql = q('SELECT * FROM ' + d.table + ' WHERE ' + key + ' = ?');
  const update = q('UPDATE ' + d.table + ' SET ' + d.payload + ' = ? WHERE ' + key + ' = ?');
  // The old Java generator used var. Reproduce that exact output only when
  // checking whether a saved handler still belongs to its template.
  const define = (name, expr, type = 'Object') =>
    (py ? '' : legacyJava ? 'var ' : type + ' ') + name + ' = ' + expr + (py ? '' : ';');
  const stmt = (s) => s + (py ? '' : ';');
  const cond = (test, action) =>
    py ? 'if ' + test + ':\n    ' + action : 'if (' + test + ') ' + action + ';';
  const missing = (expr, desc) =>
    cond(expr + (py ? ' is None' : ' == null'), 'return reply(400, ' + q('Missing ' + desc) + ')');
  const guard = missing(k, key);
  const db = [
    define('row', mysql + '.query(' + sql + ', ' + list(k) + ')', 'Map<String, Object>'),
    cond(py ? 'row is None' : 'row == null', 'return notFound()'),
  ];
  const select = value === '*' ? 'row' : field('row', value);
  const safe = (lines) => {
    if (!fallback) return lines;
    return [
      py ? 'try:' : 'try {',
      ...lines
        .join('\n')
        .split('\n')
        .map((l) => '    ' + l),
      ...(py
        ? ['except Exception as e:', '    print("Cache unavailable", e)']
        : ['} catch (Exception e) {', '    System.out.println(e.getMessage());', '}']),
    ];
  };
  const useKey = define('key', keyExpr, 'String');
  const ret = (x) => stmt('return ' + x);
  const set = stmt(redis + '.set(key, value, ' + ttl + ')');
  const result = (lines) => [guard, ...lines].join('\n');
  switch (pattern) {
    case 'through':
      return result([
        useKey,
        define('value', redis + '.getOrLoad(key, ' + k + ', ' + loaderArgs(config) + ')'),
        cond(py ? 'value is None' : 'value == null', 'return notFound()'),
        ret('value'),
      ]);
    case 'cache':
      return result([
        useKey,
        ...safe([
          define('hit', redis + '.get(key)'),
          cond(py ? 'hit is not None' : 'hit != null', 'return hit'),
        ]),
        '',
        ...db,
        define('value', select),
        ...safe([set]),
        ret('value'),
      ]);
    case 'spanner':
      return result([
        define('row', (config.clients?.spanner || 'spanner') + '.query(' + sql + ', ' + list(k) + ')', 'Map<String, Object>'),
        db[1],
        ret(select),
      ]);
    case 'sql':
      return result([...db, ret(select)]);
    case 'write':
      return result([
        missing(payload, d.payload),
        define('result', mysql + '.run(' + update + ', ' + list(payload + ', ' + k) + ')', 'Map<String, Number>'),
        cond('result.get("changes")' + (py || legacyJava ? '' : '.intValue()') + ' == 0', 'return notFound()'),
        stmt(redis + '.delete(' + keyExpr + ')'),
        ret('result'),
      ]);
    case 'set':
      return result([
        useKey,
        define('value', value === '*' ? 'req' : field('req', value)),
        missing('value', 'value'),
        set,
        ret(py ? '{"key": key, "value": value}' : 'Map.of("key", key, "value", value)'),
      ]);
    case 'limit':
      return result([
        useKey,
        define('count', redis + '.incr(key)', 'long'),
        cond('count == 1', redis + '.expire(key, ' + ttl + ')'),
        cond(
          'count > ' + limit,
          'return reply(429, ' + (py ? '{"count": count}' : 'Map.of("count", count)') + ')'
        ),
        ret(py ? '{"count": count, "allowed": True}' : 'Map.of("count", count, "allowed", true)'),
      ]);
    case 'event':
      return result([
        define('offset', kafka + '.produce("updates", req, ' + k + ')', 'long'),
        ret('reply(202, ' + (py ? '{"offset": offset}' : 'Map.of("offset", offset)') + ')'),
      ]);
    case 'object':
      return result([useKey, stmt(s3 + '.putObject(key, req)'), ret(s3 + '.getObject(key)')]);
    case 'cas':
      return result([
        missing('req.get("next")', 'next'),
        useKey,
        define('ok', etcd + '.compareAndSwap(key, req.get("expected"), req.get("next"))', 'boolean'),
        ret(
          py
            ? 'reply(200 if ok else 409, {"ok": ok, "current": ' + etcd + '.get(key)})'
            : 'reply(ok ? 200 : 409, Map.of("ok", ok, "current", ' + etcd + '.get(key)))'
        ),
      ]);
    default:
      return ret('req');
  }
}
if (typeof module !== 'undefined')
  module.exports = { parseLang, compileJava, languageJob, otherRecipe, loaderArgs };

// Challenge hooks are evaluated for every traffic sample. Normalize their small,
// finite expression language into the existing checked policy interpreter.
function policyField(token) {
  if (!/^["'][A-Za-z_]\w*["']$/.test(token)) throw Error(ui.fieldNameMustBeAString);
  return token.slice(1, -1);
}
function policySource(source, language) {
  if (!language || language === 'js') return source;
  if (source.length > 3500) throw Error(ui.codeLengthLimit3500Characters);
  if (language === 'java') return compileJava(source, '', true);
  const tree = parseLang('python', source);
  function emit(n) {
    const cs = [];
    for (let c = n.firstChild; c; c = c.nextSibling) if (c.name !== 'Comment') cs.push(c);
    const raw = source.slice(n.from, n.to),
      first = cs[0];
    const join = () => cs.map(emit).join(' ');
    switch (n.name) {
      case 'Script':
        return cs.map(emit).join('\n');
      case 'Body':
        return '{' + cs.slice(1).map(emit).join('\n') + '}';
      case 'ReturnStatement':
        return join() + ';';
      case 'AssignStatement':
        return 'const ' + join() + ';';
      case 'IfStatement':
        if (cs.length === 3 || cs.length === 5)
          return (
            'if (' + emit(cs[1]) + ') ' + emit(cs[2]) + (cs.length === 5 ? ' else ' + emit(cs[4]) : '')
          );
        break;
      case 'ConditionalExpression':
        return '(' + emit(cs[2]) + ' ? ' + emit(first) + ' : ' + emit(cs[4]) + ')';
      case 'DictionaryExpression': {
        const items = [];
        for (let i = 1; i < cs.length - 1; i += 4)
          items.push(policyField(emit(cs[i])) + ':' + emit(cs[i + 2]));
        return '{' + items.join(', ') + '}';
      }
      case 'MemberExpression':
        if (emit(first) === 'req' && cs[1]?.name === 'Subscript')
          return 'req.' + policyField(emit(cs[1].firstChild.nextSibling));
        return cs.map(emit).join('');
      case 'CallExpression':
        if (emit(first) === 'req.get') return 'req.' + policyField(emit(cs[1]).slice(1, -1).trim());
        return join();
      case 'Boolean':
        return raw.toLowerCase();
      case 'BinaryExpression':
      case 'UnaryExpression':
      case 'ArgList':
      case 'ParenthesizedExpression':
        return join();
      case 'not':
        return '!';
      case 'and':
        return '&&';
      case 'or':
        return '||';
      default:
        if (!n.firstChild) return raw;
    }
    throw Error(`${ui.policyNotSupported} ` + n.name);
  }
  return emit(tree);
}
function policyExample(source, language) {
  if (!language || language === 'js') return source;
  const py = language === 'python',
    end = py ? '' : ';';
  const parser = typeof module === 'undefined' ? acorn : require('./acorn');
  const tree = parser.parse(source, { ecmaVersion: 2020, allowReturnOutsideFunction: true });
  function code(n) {
    switch (n.type) {
      case 'Identifier':
        return n.name;
      case 'Literal':
        return py && typeof n.value === 'boolean' ? (n.value ? 'True' : 'False') : n.raw;
      case 'ReturnStatement':
        return 'return ' + code(n.argument) + end;
      case 'IfStatement':
        return 'if (' + code(n.test) + ')' + (py ? ':\n    ' : ' ') + code(n.consequent);
      case 'VariableDeclaration':
        return (
          (py ? '' : 'var ') + code(n.declarations[0].id) + ' = ' + code(n.declarations[0].init) + end
        );
      case 'ConditionalExpression':
        return py
          ? code(n.consequent) + ' if ' + code(n.test) + ' else ' + code(n.alternate)
          : code(n.test) + ' ? ' + code(n.consequent) + ' : ' + code(n.alternate);
      case 'ObjectExpression':
        return (
          (py ? '{' : 'Map.of(') +
          n.properties
            .map((p) => JSON.stringify(p.key.name) + (py ? ': ' : ', ') + code(p.value))
            .join(', ') +
          (py ? '}' : ')')
        );
      case 'MemberExpression':
        return py ? 'req["' + n.property.name + '"]' : 'req.get("' + n.property.name + '")';
      case 'BinaryExpression':
      case 'LogicalExpression':
        return (
          code(n.left) + ' ' + (py && n.operator === '&&' ? 'and' : n.operator) + ' ' + code(n.right)
        );
      case 'UnaryExpression':
        return py ? '(not ' + code(n.argument) + ')' : '!' + code(n.argument);
      case 'CallExpression':
        return code(n.callee) + '(' + n.arguments.map(code).join(', ') + ')';
      default:
        throw Error(`${ui.missingPolicyTemplate} ` + n.type);
    }
  }
  return tree.body.map(code).join('\n');
}
if (typeof module !== 'undefined') Object.assign(module.exports, { policySource, policyExample });
