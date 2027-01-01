'use strict';
// Use the same graphs, handlers and experiment engine as a player-created project.
const cacheLabModel = (() => {
  const trials = typeof module === 'undefined' ? trialModel : require('./trials');
  const cluster = typeof module === 'undefined' ? clusterModel : require('./cluster');
  const hw = typeof module === 'undefined' ? hardwareModel : require('./hardware');
  const policy = typeof module === 'undefined' ? { makeNode, datasets } : require('./policy');
  const samples = 180;
  const choices = { keys: [6, 18, 60, 90, 150, 180], bytes: [64, 1024, 8192], failed: [0, 1, 2] };
  const defaults = () => ({
    keys: 18,
    bytes: 1024,
    failed: 0,
    fallback: false,
    burst: false,
    hardware: hw.defaults(),
  });

  // ASCII padding keeps each value exactly the selected size, including the URL.
  const query = 'SELECT substr(target_url || hex(zeroblob(?)), 1, ?) AS v FROM links WHERE slug = ?';
  function handler(kind, bytes, fallback) {
    const sql = `const row = mysql.one(
  "${query}",
  [${bytes}, ${bytes}, req.slug]
);`;
    if (!kind) return sql + '\nreturn row.v;';
    const read = `const cached = ${kind}.get(key);
if (cached !== null) return cached;`;
    const write = `${kind}.${kind === 'redis' ? 'set' : 'put'}(key, row.v);`;
    const protect = (code) =>
      fallback
        ? 'try {\n  ' + code.replaceAll('\n', '\n  ') + '\n} catch (error) { /* Serve from MySQL. */ }'
        : code;
    return ['const key = "url:" + req.slug;', protect(read), sql, protect(write), 'return row.v;'].join(
      '\n'
    );
  }

  function variants(kind, bytes, fallback) {
    const pythonSQL = `row = mysql.one(
    "${query}",
    [${bytes}, ${bytes}, req["slug"]]
)`;
    const javaSQL = `var row = mysql.one(
    "${query}",
    List.of(${bytes}, ${bytes}, req.get("slug"))
);`;
    const python = [pythonSQL, 'return row["v"]'];
    const java = [javaSQL, 'return row.get("v");'];
    if (kind) {
      const op = kind === 'redis' ? 'set' : 'put';
      const protect = (body, py) => {
        if (!fallback) return body;
        const block = '    ' + body.replaceAll('\n', '\n    ');
        return py
          ? 'try:\n' + block + '\nexcept Exception:\n    pass  # Serve from MySQL.'
          : 'try {\n' + block + '\n} catch (Exception error) { /* Serve from MySQL. */ }';
      };
      python.unshift(
        'key = "url:" + req["slug"]',
        protect(`cached = ${kind}.get(key)\nif cached is not None:\n    return cached`, true)
      );
      python.splice(-1, 0, protect(`${kind}.${op}(key, row["v"])`, true));
      java.unshift(
        'var key = "url:" + req.get("slug");',
        protect(`var cached = ${kind}.get(key);\nif (cached != null) return cached;`, false)
      );
      java.splice(-1, 0, protect(`${kind}.${op}(key, row.get("v"));`, false));
    }
    return { python: python.join('\n'), java: java.join('\n') };
  }

  // Match only unchanged handlers from earlier editable copies.
  function variantsFor(source) {
    for (const kind of [undefined, 'redis', 'etcd'])
      for (const bytes of choices.bytes)
        for (const fallback of [false, true])
          if (source === handler(kind, bytes, fallback)) return variants(kind, bytes, fallback);
  }

  function build(options) {
    const { keys, bytes, failed, fallback, burst } = options;
    if (
      typeof burst !== 'boolean' ||
      typeof fallback !== 'boolean' ||
      Object.entries(choices).some(([k, list]) => !list.includes(options[k]))
    )
      throw Error('INVALID_CACHE_EXPERIMENT');
    const hardware = hw.validate(options.hardware);
    const d = policy.datasets[0];
    // Each replay second repeats 30 traces. Spread new keys evenly by default
    // so the miss fraction remains stable as the offered rate changes.
    const requests = Array.from({ length: samples }, (_, i) => {
      const k = burst ? i % keys : Math.floor(i / 30) * (keys / 6) + (i % (keys / 6));
      return { route: 'GET /read', input: { slug: d.rows[k].slug } };
    });
    const input = JSON.stringify(requests[0].input, null, 2);
    const plan = {
      ...trials.defaults(requests),
      samples,
      key: 'slug',
      rule: 'reference',
      rates: '100, 1000, 2500, 5000, 10000, 25000',
    };
    function design(name, kind) {
      const node = (t, id, x, y) => policy.makeNode(t, id, x, y, d);
      const nodes = [
        node('user', 0, 14, 50),
        { ...node('api', 1, 42, 50), servers: 3 },
        { ...node('mysql', 3, 74, kind ? 72 : 50), alias: 'mysql', shards: 4 },
      ];
      const edges = [
        [0, 1],
        [1, 3],
      ];
      if (kind) {
        const cache = { ...node(kind, 2, 74, 27), alias: kind, hardware: { ...hardware } };
        if (kind === 'redis') {
          cache.cluster = cluster.edit(cluster.edit(cluster.fresh(), 'add', null, 1), 'add', null, 1);
          cache.cluster.members.forEach((m, i) => {
            m.down = i >= 3 - failed;
          });
          cache.servers = 3;
          cache.routing = { mode: 'slots', cuts: [] };
        } else {
          cache.members = 3;
          cache.failed = failed;
        }
        nodes.push(cache);
        edges.push([1, 2]);
      }
      const routes = [
        {
          id: 1,
          api: 1,
          method: 'GET',
          path: '/read',
          language: 'js',
          source: handler(kind, bytes, fallback),
          variants: variants(kind, bytes, fallback),
          input,
          sample: input,
        },
      ];
      return { name, graph: { domain: 0, nodes, edges, routes, tests: [], nextId: 4 } };
    }
    return { plan, designs: [design('MySQL'), design('Redis', 'redis'), design('etcd', 'etcd')] };
  }

  function summarize(traces) {
    const info = { origin: 0, hits: 0, misses: 0, errors: 0, evicted: 0, used: 0 };
    for (const t of traces) {
      if (t.id === 3) info.origin++;
      if (t.id !== 2) continue;
      if (t.error) {
        info.errors++;
        info.firstError ??= t.error;
      } else if (t.op === 'get') {
        if (t.hit) info.hits++;
        else info.misses++;
      }
      if (!t.hardware) continue;
      info.used = Math.max(info.used, t.hardware.usedBytes || 0);
      info.evicted = Math.max(info.evicted, t.hardware.evicted || 0);
      if (t.write) info.write ??= t.hardware;
      else if (!info.read || (t.hit && !info.readHit)) {
        info.read = t.hardware;
        info.readHit = !!t.hit;
      }
    }
    return info;
  }

  async function run(scenario, hooks) {
    const stats = new Map();
    const output = await trials.run(scenario.designs, scenario.plan, {
      ...hooks,
      async worker(job, g) {
        const data = await hooks.worker(job, g);
        if (job.cmd === 'test') stats.set(g, summarize(data.traces));
        return data;
      },
    });
    output.runs.forEach((r, i) => {
      r.cache = stats.get(scenario.designs[i].graph);
    });
    return output;
  }
  return { choices, defaults, build, run, variantsFor };
})();
if (typeof module !== 'undefined') module.exports = cacheLabModel;
