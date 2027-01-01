'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runInNewContext } = require('node:vm');
const { readFileSync } = require('node:fs');
const model = require('./balancer');
const read = (path) => readFileSync(require.resolve(path), 'utf8');
const proto = read('./prototype');
const between = (from, to) => proto.slice(proto.indexOf(from), proto.indexOf(to, proto.indexOf(from)));
const source = [
  read('./balancerui').split('function openBalancer(')[0],
  between('const adapters =', 'const apiDocs ='),
  between('function prototypeCanLink(', 'function addPrototype('),
  between('function deleteInstance(', 'function runWorker('),
  between('function reqList(', 'async function sendRequest('),
  proto.slice(proto.indexOf('function readDesign(')),
  '({ insertBalancer, lbPreview, prototypeCanLink, deleteInstance, readDesign })',
].join('\n');

function fixture() {
  const graph = {
    domain: 0, nextId: 4,
    nodes: [
      { id: 0, type: 'user', x: 10, y: 40 },
      { id: 1, type: 'api', x: 50, y: 50, servers: 3 },
      { id: 2, type: 'redis', x: 80, y: 50, alias: 'redis' },
      { id: 3, type: 'api', x: 50, y: 20 },
    ],
    edges: [[0, 1], [1, 2], [0, 3]],
    routes: [1, 3].map((api) => ({
      api, id: api, method: 'POST', path: '/run', source: 'return req;', input: '{"userId":0}',
    })),
  };
  const opened = [], undo = [];
  const controls = runInNewContext(source, {
    ...require('./policy'), ui: require('./messages').messagesFor('en'),
    trafficModel: require('./traffic'), balancerModel: model, langNames: { js: 'JavaScript' },
    graph, levelId: 0, latest: null, storeState: { stores: { 7: {} } }, processing: false,
    structuredClone, position: (x, y) => ({ x, y }), findNode: (id) => graph.nodes.find((n) => n.id === id),
    endpoint: () => graph.routes[0], openBalancer: (n) => opened.push(n),
    checkpoint: () => undo.push(structuredClone(graph)), commit() {}, closeDialog() {},
  });
  return { ...controls, graph, opened, undo };
}

test('Insert and remove a balancer without changing other APIs or backend links', () => {
  const { graph, opened, undo, insertBalancer, deleteInstance, prototypeCanLink } = fixture();
  const original = structuredClone(graph);
  insertBalancer(graph.nodes[1]);
  const [lb] = opened;
  assert.equal(lb.id, 8);
  assert.equal(lb.balancer.key, 'userId');
  assert.deepEqual([lb.x, lb.y], [30, 45]);
  assert.deepEqual(undo[0], original);
  assert.deepEqual(structuredClone(graph.edges), [[1, 2], [0, 3], [0, 8], [8, 1]]);
  assert.equal(model.ingress(graph, 1).id, 8);
  for (const [a, b] of [[0, 1], [0, 8], [8, 3], [8, 2], [3, 8]]) {
    assert.equal(prototypeCanLink(a, b), false);
  }
  insertBalancer(graph.nodes[1]);
  assert.equal(opened[1], lb);
  assert.equal(undo.length, 1);
  deleteInstance(lb);
  assert.deepEqual(structuredClone(graph.nodes), original.nodes);
  assert.deepEqual(structuredClone(graph.edges).sort(), original.edges.sort());
  assert.deepEqual(graph.routes, original.routes);
  assert.equal(undo.length, 2);
});

test('Project import preserves balancer policy and rejects bypasses and ambiguous targets', () => {
  const { graph, opened, insertBalancer, readDesign } = fixture();
  insertBalancer(graph.nodes[1]);
  const [lb] = opened;
  lb.balancer = model.normalize({ strategy: 'weighted', weights: [2, 1, 3], down: [1] });
  lb.offline = true;
  const file = JSON.parse(JSON.stringify({ format: 'stackrush-1', graph }));
  const restored = readDesign(file);
  assert.deepEqual(model.routes(restored), model.routes(graph));
  assert.equal(model.ingress(restored, 3), true);
  for (const edge of [[0, 1], [0, 8], [3, 8], [8, 2], [8, 3]]) {
    const copy = structuredClone(file);
    // Isolate the single-target rule from the second API's existing user link.
    if (edge[1] === 3) copy.graph.edges = copy.graph.edges.filter(([, b]) => b !== 3);
    if (edge[1] === 2) copy.graph.edges = copy.graph.edges.filter(([a]) => a !== 8);
    copy.graph.edges.push(edge);
    assert.throws(() => readDesign(copy));
  }
  file.graph.nodes.at(-1).balancer.weights[0] = 11;
  assert.throws(() => readDesign(file), /INVALID_BALANCER/);
});

test('Preview follows the live cursor without consuming it, including hash fallback and failures', () => {
  const { lbPreview } = fixture();
  const payloads = [{ uid: 17 }, {}, { uid: 0 }];
  for (const strategy of ['weighted', 'roundRobin', 'hash']) {
    const config = model.normalize({ strategy, key: 'uid', weights: [2, 1, 3], down: [1] });
    const cursor = { api: 1 };
    model.pick(config, 3, {}, cursor);
    const saved = structuredClone(cursor);
    const preview = lbPreview({ config }, 3, payloads, 'payload', cursor);
    assert.deepEqual(cursor, saved);
    const picks = Array.from({ length: 60 }, (_, i) => model.pick(config, 3, payloads[i % 3], saved));
    assert.deepEqual([...preview.sequence], picks.slice(0, 12));
    assert.deepEqual([...preview.hits], [0, 1, 2].map((i) => picks.filter((x) => x === i).length));
    assert.equal(preview.fallback, strategy === 'hash' ? 20 : 0);
    const failed = lbPreview({ config, offline: true }, 3, payloads, 'payload', cursor);
    assert.deepEqual([...failed.hits], [0, 0, 0]);
    assert.ok(failed.sequence.every((i) => i === -1));
  }
});
