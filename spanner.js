'use strict';
// This factory is also bundled into the offline worker. All times are virtual ms.
// The topology follows regional / nam3. RTTs and capacity are game parameters.
function createSpannerModel() {
  const regions = ['us-east4', 'us-east1', 'us-central1', 'us-west1'];
  const rtt = [
    [1, 13, 28, 72],
    [13, 1, 24, 68],
    [28, 24, 1, 45],
    [72, 68, 45, 1],
  ];
  const defaults = { topology: 'nam3', client: 0, preferred: 0, epsilon: 3, layout: 'range', down: [] };
  function config(input = {}) {
    const { topology, client, preferred, epsilon, layout, down } = { ...defaults, ...input };
    if (
      !['regional', 'nam3', 'west'].includes(topology) ||
      ![0, 1, 2, 3].includes(client) ||
      ![0, 1].includes(preferred) ||
      ![1, 3, 7, 15].includes(epsilon) ||
      !['range', 'hash'].includes(layout) ||
      !Array.isArray(down) ||
      !down.every(
        (i) =>
          Number.isInteger(i) &&
          i >= 0 &&
          i < (topology === 'regional' ? 3 : topology === 'nam3' ? 5 : 6)
      )
    )
      throw Error('INVALID_ARGUMENT · Spanner');
    return {
      topology,
      client,
      preferred: topology === 'regional' ? 0 : preferred,
      epsilon,
      layout,
      down: [...new Set(down)],
    };
  }
  function cluster(input, loseRegion = false) {
    const cfg = config(input);
    const list = cfg.topology === 'regional' ? [0, 0, 0] : [0, 0, 1, 1, 2];
    if (cfg.topology === 'west') list.push(3);
    const replicas = list.map((region, id) => ({
      id,
      region,
      role: id === 4 ? 'W' : id === 5 ? 'RO' : 'RW',
      up: !cfg.down.includes(id) && !(loseRegion && region === cfg.preferred),
    }));
    const majority = Math.floor(replicas.filter((r) => r.role !== 'RO').length / 2) + 1;
    const online = replicas.filter((r) => r.up);
    const voters = online.filter((r) => r.role !== 'RO');
    const readers = online.filter((r) => r.role !== 'W');
    const leader =
      voters.length < majority
        ? null
        : readers.find((r) => r.role === 'RW' && r.region === cfg.preferred) ||
          readers.find((r) => r.role === 'RW');
    const nearest = readers
      .slice()
      .sort((a, b) => rtt[cfg.client][a.region] - rtt[cfg.client][b.region])[0];
    const votes = leader
      ? voters.map((r) => (r === leader ? 0 : rtt[leader.region][r.region])).sort((a, b) => a - b)
      : [];
    const quorumMs = leader ? votes[majority - 1] : 0;
    return {
      cfg,
      replicas,
      leader,
      nearest,
      majority,
      votes: voters.length,
      quorumMs,
      failover: !!leader && leader.region !== cfg.preferred,
    };
  }
  function plan(c, write, participants = 1, age = 0, transaction = false) {
    const { leader, nearest, quorumMs, cfg } = c;
    const lag = nearest && leader ? rtt[nearest.region][leader.region] + cfg.epsilon : 0;
    // A stale replica can answer only up to its safe timestamp (checked by the worker).
    const local = !write && age > 0 && age >= lag;
    if (!nearest || (!local && !leader))
      return { available: false, ms: 100, stage: 'UNAVAILABLE', replica: null };
    const serving = write || transaction ? leader : nearest;
    const network = rtt[cfg.client][serving.region];
    const rpc = !write && !local && serving !== leader ? rtt[serving.region][leader.region] : 0;
    const prepare = write && participants > 1 ? quorumMs + 2 : 0;
    const wait = write ? 2 * cfg.epsilon : 0;
    // Consensus and waiting past the uncertainty interval overlap.
    const durable = write ? Math.max(wait, quorumMs) : 0;
    return {
      available: true,
      replica: serving.id,
      network,
      rpc,
      prepare,
      wait,
      durable,
      ms: network + rpc + prepare + durable + 1,
      stage: write ? (prepare ? '2PC + Paxos' : 'Paxos') : age ? 'MVCC' : 'Strong',
    };
  }
  function split(key, layout) {
    const value = String(key);
    if (layout === 'hash') {
      let h = 2166136261;
      for (const c of value) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
      return (h >>> 0) % 8;
    }
    // Eight representative ordered ranges. The sample ledger has keys 1..8000.
    if (/^\d+$/.test(value)) return Math.max(0, Math.min(7, Math.floor((Number(value) - 1) / 1000)));
    if (/^(s|cli|ord)[0-9a-z]{4}$/.test(value))
      return Math.max(0, Math.min(7, Math.floor((parseInt(value.slice(-4), 36) - 100000) / 3288)));
    const bucket = parseInt(value.slice(0, 2), 36);
    return Math.min(7, Math.floor(((Number.isFinite(bucket) ? bucket : 0) * 8) / 1296));
  }
  return { regions, defaults, config, cluster, plan, split };
}
const spannerModel = createSpannerModel();
if (typeof module !== 'undefined') module.exports = { ...spannerModel, createSpannerModel };
