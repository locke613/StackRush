'use strict';

// A machine keeps its identity when it changes roles. Shard numbers identify
// routing buckets, not hosts. Promoting a replica never renumbers the buckets.
function createClusterModel(hash, redisFor) {
  function validate(c) {
    const bad = () => {
      throw Error('INVALID_CLUSTER');
    };
    if (
      !Array.isArray(c?.members) ||
      !c.members.length ||
      c.members.length > 16 ||
      !['primary', 'replica'].includes(c.reads)
    )
      bad();
    const ids = new Set(),
      leaders = new Set();
    const members = c.members.map(({ id, shard, primary, down }) => {
      if (
        !Number.isSafeInteger(id) ||
        id < 1 ||
        id > 1e9 ||
        ids.has(id) ||
        !Number.isInteger(shard) ||
        shard < 0 ||
        shard > 15 ||
        typeof primary !== 'boolean' ||
        typeof down !== 'boolean'
      )
        bad();
      if (primary && leaders.has(shard)) bad();
      if (primary) leaders.add(shard);
      ids.add(id);
      return { id, shard, primary, down };
    });
    if (members.some((m) => !leaders.has(m.shard) || m.shard >= leaders.size)) bad();
    const nextId = c.nextId ?? Math.max(...ids) + 1;
    if (!Number.isSafeInteger(nextId) || nextId <= Math.max(...ids) || nextId > 1e9) bad();
    return { members, nextId, reads: c.reads };
  }
  function fresh(count = 1) {
    if (!Number.isInteger(count) || count < 1 || count > 16) throw Error('INVALID_CLUSTER');
    return validate({
      reads: 'primary',
      members: Array.from({ length: count }, (_, shard) => ({
        id: shard + 1,
        shard,
        primary: true,
        down: false,
      })),
    });
  }
  const count = (c) => c.members.filter((m) => m.primary).length;
  const shards = (n) =>
    n.cluster ? count(n.cluster) : n.shards ?? n.servers ?? (['mysql', 'db'].includes(n.type) ? 4 : 1);
  // The same edit operations power drag-and-drop and the keyboard controls.
  function edit(original, action, id, target) {
    const c = validate(original);
    const m = c.members.find((x) => x.id === id);
    if (action === 'add') {
      const leader = c.members.find((x) => x.id === target && x.primary);
      if (target != null && !leader) throw Error('PRIMARY_REQUIRED');
      c.members.push({
        id: c.nextId++,
        shard: leader?.shard ?? count(c),
        primary: !leader,
        down: false,
      });
    } else if (!m) throw Error('UNKNOWN_MACHINE');
    else if (action === 'power') m.down = !m.down;
    else if (action === 'promote') {
      if (m.down || m.primary) throw Error('ONLINE_REPLICA_REQUIRED');
      c.members.find((x) => x.shard === m.shard && x.primary).primary = false;
      m.primary = true;
    } else if (action === 'split' && !m.primary) {
      m.shard = count(c);
      m.primary = true;
    } else if (action === 'remove' || action === 'follow') {
      if (m.primary) {
        if (c.members.some((x) => x !== m && x.shard === m.shard)) throw Error('PROMOTE_FIRST');
        for (const x of c.members) if (x.shard > m.shard) x.shard--;
      }
      if (action === 'remove') c.members.splice(c.members.indexOf(m), 1);
      else {
        const leader = c.members.find((x) => x.id === target && x.primary && x !== m);
        if (!leader) throw Error('PRIMARY_REQUIRED');
        m.primary = false;
        m.shard = leader.shard;
      }
    } else throw Error('INVALID_ACTION');
    return validate(c);
  }
  function router(n, cursors = {}) {
    const c = validate(n.cluster);
    const size = count(c);
    const redis = ['redis', 'cache'].includes(n.kind || n.type)
      ? redisFor(n).create(size, n.routing)
      : null;
    const groups = Array.from({ length: size }, () => ({ replicas: [] }));
    c.members.forEach((m, i) => {
      if (m.primary) groups[m.shard].primary = i;
      else if (!m.down) groups[m.shard].replicas.push(i);
    });
    return (key, write) => {
      let fallback;
      const shard = redis
        ? redis.owner(key, (e) => {
            fallback = e.message;
          })
        : hash(key) % size;
      const { primary, replicas } = groups[shard];
      let index = primary;
      if (!write && c.reads === 'replica' && replicas.length) {
        const cursor = cursors[shard] || 0;
        index = replicas[cursor % replicas.length];
        cursors[shard] = (cursor + 1) % replicas.length;
      }
      const down = !!n.offline || c.members[index].down;
      return { index, shard, down, copies: write && !down ? replicas.slice() : [], fallback };
    };
  }
  return { fresh, validate, shards, edit, router };
}
const clusterModel =
  typeof module === 'undefined'
    ? createClusterModel(stableHash, () => redisRouting)
    : createClusterModel(require('./policy').stableHash, () => require('./redis'));
if (typeof module !== 'undefined') module.exports = clusterModel;

// The offline worker has no parser. Pass a structured clone of the custom
// routing AST, then use the same bounded interpreter as the partition editor.
function clusterWorkerSource() {
  return `
const clusterModel = ((ui) => {
  ${stableHash}
  ${createRedisRouting}
  return (${createClusterModel})(stableHash, (node) => {
    const syntax = { parse: () => node.clusterProgram };
    ${compileBody}
    return createRedisRouting({stableHash,compileBody}, ui);
  });
})(${JSON.stringify(ui)});
`;
}
