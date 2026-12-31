const test = require('node:test');
const assert = require('node:assert/strict');
const { simulate, initial, levels, canLink, sample, duration } = require('./engine');
const { datasets, template, makeNode, parseSchema, ddlFor, compileBody } = require('./policy');
const baseline = levels[0].waves[0],
  peak = levels[0].waves[2];
const d = datasets[0];
function design(i) {
  const g = initial(i),
    data = datasets[i];
  if (i === 1) {
    g.nodes.push(makeNode('limit', 4, 28, 51, data));
    g.edges.splice(0, 1, [0, 4], [4, 1]);
  }
  if (i === 2) {
    g.nodes.push(makeNode('queue', 4, 55, 65, data));
    g.edges.splice(2, 1, [1, 4], [4, 3]);
  }
  for (const n of g.nodes.slice(1)) n.code = template(n.type, data, true);
  g.nodes[3].sql = ddlFor(data, true);
  return g;
}
test('invalid topology, cycles and disconnected paths', () => {
  const g = initial();
  g.nodes.push(makeNode('lb', 4, 0, 0, d), makeNode('limit', 5, 0, 0, d));
  g.edges.push([4, 5]);
  assert.equal(canLink(g, 5, 4), false);
  assert.equal(canLink(g, 0, 1), false);
  assert.equal(canLink(g, 0, 3), false);
  assert.equal(canLink(g, 5, 1), true);
  g.edges.pop();
  g.edges.pop();
  assert.equal(simulate(g, baseline).writeSuccess, 0);
  g.edges = [];
  assert.equal(simulate(g, baseline).success, 0);
});
test('subsets reject unknown fields, browser calls, invalid partition and unsafe inputs', () => {
  for (const source of [
    'return req.blah',
    'return req.id.toString()',
    'while(true){}',
    'return window',
    'return eval(1)',
    'return req.constructor',
    'return this',
    'req.id = 2;',
  ])
    assert.throws(() => compileBody(source, d.fields, []));
  const g = initial();
  for (const code of ['return 4;', 'return 1/0;', 'return -1;', 'return 0.1;']) {
    g.nodes[3].code = code;
    assert.throws(() => simulate(g, baseline));
  }
  g.nodes[3].code = 'const k = hash(req.slug); if (k % 2 === 1) return 1; return 0;';
  assert.equal(simulate(g, baseline).stats[3].shards[2].rows, 0);
});
test('schema validation, prefix order, projection and index maintenance', () => {
  const sql = ddlFor(d);
  for (const bad of [
    sql.replace('VARCHAR(32)', 'VARCHAR(2)'),
    sql.replace('created_at BIGINT', 'created_at SMALLINT'),
    sql.replace('id BIGINT PRIMARY KEY', 'id BIGINT').replace('INT NOT NULL', 'INT PRIMARY KEY'),
    sql + 'DROP TABLE links;',
    sql.replace('slug VARCHAR(32)', 'slug INT'),
  ])
    assert.throws(() => parseSchema(bad, d));
  const a = parseSchema(sql, d),
    b = parseSchema(sql + 'CREATE INDEX x ON links(tenant_id,slug);', d),
    c = parseSchema(sql + 'CREATE INDEX x ON links(slug,target_url);', d);
  assert.equal(a.plan, 'Seq Scan');
  assert.equal(b.plan, 'Seq Scan');
  assert.equal(c.plan, 'Index Only Scan');
  assert.ok(c.write > b.write && b.write > a.write);
  const g = design(0);
  const projected = simulate(g, peak);
  g.nodes[1].code = 'return {project:false,windowMs:4};';
  assert.ok(simulate(g, peak).stats[1].load > projected.stats[1].load);
});
test('tenant broadcast, point lookup and hotspot are different', () => {
  const g = initial(),
    a = simulate(g, peak);
  g.nodes[3].code = template('db', d, true);
  const b = simulate(g, peak);
  assert.equal(a.stats[3].fanout, 4);
  assert.equal(b.stats[3].fanout, 1);
  assert.ok(b.stats[3].ops < a.stats[3].ops);
  assert.equal(
    b.stats[3].shards.reduce((s, h) => s + h.rows, 0),
    192
  );
  g.nodes[3].code = 'return 0;';
  assert.ok(simulate(g, peak).stats[3].load > b.stats[3].load);
});
test('cache collisions, TTL expiry and coalesced reads affect results', () => {
  const g = design(0),
    good = simulate(g, peak, 2, 0);
  assert.ok(good.trace.some((t) => t.node === 3 && t.kind === 'write'));
  g.nodes[1].code = 'return {project:true};';
  assert.ok(simulate(g, peak).stats[2].rps > good.stats[2].rps);
  g.nodes[2].code = 'return {key:req.tenant_id,ttl:120};';
  const bad = simulate(g, peak);
  assert.ok(bad.collision > 0 && bad.success < good.success);
  g.nodes[2].code = 'return {key:req.slug,ttl:3600};';
  assert.ok(simulate(g, peak).stale > good.stale);
});
test('rate decisions must distinguish bot traffic from ordinary requests', () => {
  const g = design(1),
    w = levels[1].waves[2];
  const good = simulate(g, w, 2);
  g.nodes[4].code = 'return 1;';
  assert.ok(simulate(g, w, 2).success < good.success);
  g.nodes[4].code = 'return 1000;';
  assert.equal(simulate(g, w, 2).block, 0);
});
test('queue batch size affects write work and the load balancer routes actual keys', () => {
  const g = design(2),
    w = levels[2].waves[2];
  const batch = simulate(g, w, 2);
  g.nodes[4].code = 'return {batch:1,wait:0};';
  assert.ok(simulate(g, w, 2).stats[3].ops > batch.stats[3].ops);
  const g2 = design(0);
  g2.nodes.push(makeNode('lb', 4, 0, 0, d), makeNode('api', 5, 0, 0, d));
  g2.edges.splice(0, 1, [0, 4], [4, 1], [4, 5], [5, 2], [5, 3]);
  g2.nodes[4].code = 'return 0;';
  const a = simulate(g2, peak);
  assert.equal(a.stats[5].rps, 0);
  g2.nodes[4].code = 'return req.id % targets;';
  const b = simulate(g2, peak);
  assert.ok(b.stats[1].load < a.stats[1].load && b.stats[5].rps > 0);
});
test('each optimized design passes its three complete scenarios with incidents', () => {
  for (const [i, l] of levels.entries()) {
    const g = design(i);
    for (const [index, w] of l.waves.entries()) {
      const scores = { success: 0, p95: 0, block: 0, writeSuccess: 0 };
      for (let t = 1; t <= duration; t++) {
        const a = simulate(g, sample(w, index, t), index);
        for (const k of Object.keys(scores)) scores[k] += a[k] / duration;
      }
      assert.ok(
        scores.success >= l.sla &&
          scores.p95 <= l.latency &&
          (l.block ? scores.block >= l.block : scores.writeSuccess >= 99),
        JSON.stringify({ i, index, scores })
      );
    }
  }
});
function serviceGraph(type) {
  const g = initial(),
    id = type === 'redis' ? 2 : ['kafka', 'cdn'].includes(type) ? 4 : 3;
  const n = (g.nodes[id] = makeNode(type, id, 0, 0, d));
  if (type === 'kafka') g.edges.splice(2, 1, [1, 4], [4, 3]);
  if (type === 'cdn') g.edges.splice(0, 1, [0, 4], [4, 1]);
  return [g, n];
}
const burst = ['写入突增', 6400, 0.6, 0.7, 0];
test('Redis residency obeys capacity, retention policy and TTL', () => {
  const [g, n] = serviceGraph('redis');
  const a = simulate(g, baseline).stats[n.id];
  assert.equal(a.resident, 64);
  assert.equal(a.excluded, 128);
  n.entries = 8;
  const b = simulate(g, baseline).stats[n.id];
  assert.ok(b.hit < a.hit);
  n.eviction = 'LRU';
  n.entries = 16;
  const c = simulate(g, baseline).stats[n.id];
  n.eviction = 'LFU';
  assert.ok(c.hit < simulate(g, baseline).stats[n.id].hit);
  n.code = 'return {key:req.slug,ttl:0};';
  assert.equal(simulate(g, baseline).stats[n.id].hit, 0);
});
test('MySQL uses indexed schema, primary key bytes and buffer pool', () => {
  const [g, n] = serviceGraph('mysql');
  const a = simulate(g, baseline).stats[n.id];
  assert.equal(a.schema.plan, 'Index Scan');
  n.pool = 4;
  const b = simulate(g, baseline).stats[n.id];
  assert.ok(b.load > a.load && b.poolHit < a.poolHit);
  n.sql = n.sql.replace('id BIGINT PRIMARY KEY', 'id INT PRIMARY KEY');
  assert.ok(simulate(g, baseline).stats[n.id].schema.indexBytes < a.schema.indexBytes);
});
test('Kafka partition skew, acknowledgment delay and read bypass', () => {
  const [g, n] = serviceGraph('kafka');
  const a = simulate(g, burst);
  n.code = template('kafka', d, true);
  const b = simulate(g, burst);
  assert.ok(a.stats[4].load > 1 && b.stats[4].load < 1);
  const ack = () => simulate(g, baseline, 0, 0).trace.find((t) => t.node === 4 && t.kind === 'write').ms;
  const wait = ack();
  n.acks = '1';
  assert.equal(wait - ack(), 4);
  assert.match(
    simulate(g, baseline, 0, 0).trace.find((t) => t.node === 4 && t.kind === 'read').detail,
    /旁路/
  );
});
test('etcd loses quorum and allows local reads only if configured', () => {
  const [g, n] = serviceGraph('etcd');
  n.failed = 1;
  assert.ok(simulate(g, baseline).writeSuccess > 99);
  n.failed = 2;
  const a = simulate(g, baseline);
  assert.equal(a.writeSuccess, 0);
  n.code = 'return {serializable:true};';
  const b = simulate(g, baseline);
  assert.equal(b.writeSuccess, 0);
  assert.ok(b.success > a.success && b.stats[n.id].stale > 0);
  n.failed = 3;
  assert.equal(simulate(g, baseline).stats[n.id].denied, simulate(g, baseline).stats[n.id].rps);
});
test('S3 key distribution, collisions, and optional catalog dependency', () => {
  const [g, n] = serviceGraph('s3');
  const a = simulate(g, burst);
  n.code = template('s3', d, true);
  const b = simulate(g, burst);
  assert.ok(a.stats[3].load > b.stats[3].load);
  assert.equal(b.stats[3].buckets.length, 4);
  g.nodes.push(makeNode('etcd', 4, 0, 0, d));
  assert.ok(canLink(g, 3, 4));
  g.edges.push([3, 4]);
  const c = simulate(g, baseline, 0, 0);
  assert.ok(c.trace.some((t) => t.node === 4 && t.detail.includes('目录')));
  g.nodes[4].failed = 2;
  assert.equal(simulate(g, baseline).writeSuccess, 0);
  n.code = 'return {key:"bad"};';
  assert.ok(simulate(g, baseline).stats[3].conflicts > 0);
});
test('CDN has origin misses, regional locality and support for prior saves', () => {
  const [g, n] = serviceGraph('cdn');
  const a = simulate(g, baseline);
  n.regions = 8;
  const b = simulate(g, baseline);
  assert.ok(a.stats[1].rps < b.stats[1].rps && a.stats[n.id].hit > b.stats[n.id].hit);
  delete n.regions;
  assert.equal(simulate(g, baseline).stats[n.id].hit, a.stats[n.id].hit);
});
