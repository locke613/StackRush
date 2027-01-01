'use strict';

// Keep the deployed endpoint, workshop probe and legacy-template matching in sync.
const machineHandlers = (() => {
  function route(source, python, java) {
    return { source, variants: { python, java } };
  }
  function kv(kind, client) {
    if (kind === 'redis')
      return route(
        `if (req.op === "read") return ${client}.get(req.key);
return ${client}.set(req.key, req.value);`,
        `if req.get("op") == "read":
    return ${client}.get(req["key"])
return ${client}.set(req["key"], req.get("value"))`,
        `if ("read".equals(req.get("op"))) {
    return ${client}.get(req.get("key"));
}
return ${client}.set(req.get("key"), req.get("value"));`
      );
    const read = 'SELECT v FROM machine_kv WHERE k = ?';
    const create = 'CREATE TABLE IF NOT EXISTS machine_kv (k TEXT PRIMARY KEY, v TEXT)';
    const write = 'INSERT OR REPLACE INTO machine_kv (v,k) VALUES (?,?)';
    return route(
      `if (req.op === "read") {
  return ${client}.one("${read}", [req.key]);
}
${client}.run("${create}");
return ${client}.run("${write}", [req.value, req.key]);`,
      `if req.get("op") == "read":
    return ${client}.one("${read}", [req["key"]])
${client}.run("${create}")
return ${client}.run("${write}", [req.get("value"), req["key"]])`,
      `if ("read".equals(req.get("op"))) {
    return ${client}.one("${read}", List.of(req.get("key")));
}
${client}.run("${create}");
return ${client}.run("${write}", List.of(req.get("value"), req.get("key")));`
    );
  }
  function play(client, demo) {
    const prefix = JSON.stringify(demo.prefix);
    const js = `const key = ${prefix} + req.key;\n`;
    const py = `key = ${prefix} + str(req["key"])\n`;
    const java = `var key = ${prefix} + String.valueOf(req.get("key"));\n`;
    if (demo.kind === 'count')
      return route(
        js +
          `const count = ${client}.incr(key);
return { key, count };`,
        py +
          `count = ${client}.incr(key)
return {"key": key, "count": count}`,
        java +
          `var count = ${client}.incr(key);
return Map.of("key", key, "count", count);`
      );
    return route(
      js +
        `const saved = ${client}.set(key, req.value, { nx: true });
return { key, saved, value: ${client}.get(key) };`,
      py +
        `saved = ${client}.set(key, req.get("value"), nx=True)
return {"key": key, "saved": saved, "value": ${client}.get(key)}`,
      java +
        `var saved = ${client}.set(key, req.get("value"), Map.of("nx", true));
return Map.of("key", key, "saved", saved, "value", ${client}.get(key));`
    );
  }
  function protocol(client) {
    return route(
      `return ${client}.request(req.node || 'A', req.data);`,
      `node = req.get("node") or "A"
return ${client}.request(node, req.get("data"))`,
      `var node = req.get("node");
if (node == null || "".equals(node)) node = "A";
return ${client}.request(node, req.get("data"));`
    );
  }
  function signal(client) {
    return route(
      `return ${client}.request("A",req);`,
      `return ${client}.request("A", req)`,
      `return ${client}.request("A", req);`
    );
  }

  // Old local projects have only a JS body. Never infer a template from the
  // route path or a partial match: a player may have edited the handler.
  function variantsFor(source) {
    if (typeof source !== 'string') return;
    const alias = source.match(/\b((redis|mysql|custom)(?:_[1-9]\d{0,8})?)\./);
    if (!alias) return;
    const [, client, kind] = alias;
    const candidates = kind === 'custom' ? [protocol(client), signal(client)] : [kv(kind, client)];
    const demo = source.match(/^const key = "(play:(count|first)(?:-\d+)?:)"/);
    if (kind === 'redis' && demo) candidates.push(play(client, { kind: demo[2], prefix: demo[1] }));
    return candidates.find((candidate) => candidate.source === source)?.variants;
  }
  return { kv, play, protocol, signal, variantsFor };
})();
if (typeof module !== 'undefined') module.exports = machineHandlers;
