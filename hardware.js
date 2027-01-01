'use strict';

// Shared by the page and the isolated worker. All constants below are editable
// simulation assumptions, in milliseconds. They are not vendor benchmarks.
function createHardwareModel() {
  const defaults = () => ({
    cores: 4,
    ramMB: 16384,
    diskIOPS: 3000,
    fsyncMs: 1,
    mbps: 1000,
    rttMs: 0.5,
    redisSync: 'off',
    etcdRead: 'linearizable',
  });
  const bounds = Object.freeze({
    cores: [1, 128],
    ramMB: [1, 1048576],
    diskIOPS: [1, 1000000],
    fsyncMs: [0, 1000],
    mbps: [1, 100000],
    rttMs: [0, 1000],
  });
  for (const range of Object.values(bounds)) Object.freeze(range);
  function validate(input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('INVALID_HARDWARE');
    const out = defaults();
    for (const key of Object.keys(input)) {
      if (!Object.hasOwn(out, key)) throw Error('INVALID_HARDWARE · ' + key);
      const v = input[key];
      const valid =
        key === 'redisSync'
          ? ['off', 'everysec', 'always'].includes(v)
          : key === 'etcdRead'
          ? ['linearizable', 'serializable'].includes(v)
          : Number.isFinite(v) &&
            v >= bounds[key][0] &&
            v <= bounds[key][1] &&
            (key.endsWith('Ms') || Number.isInteger(v));
      if (!valid) throw Error('INVALID_HARDWARE · ' + key);
      out[key] = v;
    }
    return out;
  }
  let utf8;
  function footprint(key, value) {
    // Approximate a key, its JSON value and 64 bytes of entry metadata.
    utf8 ??= new TextEncoder();
    return 64 + utf8.encode(String(key)).length + utf8.encode(JSON.stringify(value)).length;
  }
  function factor(input) {
    const h = validate(input),
      base = defaults();
    // Fictional proportions of the default machine's monthly price.
    return (
      ((40 * h.cores) / base.cores +
        (30 * h.ramMB) / base.ramMB +
        (20 * h.diskIOPS) / base.diskIOPS +
        (10 * h.mbps) / base.mbps) /
      100
    );
  }

  // ms measures one caller's critical path. Resource demands measure the
  // busy time charged to each queue. A network round trip consumes time
  // without reserving a CPU or a NIC for the entire round trip.
  function quote(n, op, bytes, write, copies = 0, fillReplyBytes = null) {
    const h = validate(n.hardware);
    const kind = n.kind || n.type;
    const etcd = kind === 'etcd';
    if (!etcd && kind !== 'redis' && kind !== 'cache') throw Error('INVALID_HARDWARE_SERVICE');
    if (
      !Number.isSafeInteger(bytes) ||
      bytes < 0 ||
      (fillReplyBytes != null &&
        (etcd || !write || !Number.isSafeInteger(fillReplyBytes) || fillReplyBytes < 0)) ||
      !Number.isInteger(copies) ||
      copies < 0 ||
      copies > 15
    )
      throw Error('INVALID_HARDWARE_REQUEST');
    const members = etcd ? n.members ?? 3 : 1 + copies;
    const failed = etcd ? n.failed ?? 0 : 0;
    if (!Number.isSafeInteger(members) || members < 1 || !Number.isSafeInteger(failed) || failed < 0)
      throw Error('INVALID_HARDWARE_MEMBERS');
    const online = n.offline ? 0 : Math.max(0, members - failed);
    const consensus = etcd && (write || h.etcdRead === 'linearizable');
    const quorum = consensus ? Math.floor(members / 2) + 1 : 1;
    const available = online >= quorum;
    const stages = [];
    let cpu = 0,
      disk = 0,
      network = 0,
      wait = 0,
      peer;
    const stage = (id, ms) => stages.push({ id, ms });
    // Mbps is decimal. Count 96 bytes of framing for the client exchange,
    // one 4 KiB I/O per aligned block, and one barrier per durable write.
    const wire = (b) => b / (125 * h.mbps);
    const kib = bytes / 1024;
    const logBytes = bytes + 64;
    const durable = (Math.ceil(logBytes / 4096) * 1000) / h.diskIOPS + h.fsyncMs;
    if (!online) {
      wait = 100;
      stage('rpc', wait);
    } else {
      // A cache-side fill completes the original GET, with no second RPC.
      wait = fillReplyBytes == null ? h.rttMs : 0;
      network = wire(fillReplyBytes ?? bytes + 96);
      if (wait + network) stage('rpc', wait + network);
      if (!etcd) {
        // One serial command loop per Redis machine. Extra cores can absorb
        // protocol work but cannot split a single command across threads.
        const structured = ['hgetall', 'hset', 'zadd', 'zrange'].includes(op);
        const command = (write ? 0.026 : 0.018) + 0.002 * kib + (structured ? 0.012 : 0);
        const framing = 0.006 + 0.001 * kib * (1 + (write ? copies : 0));
        const append = write && h.redisSync !== 'off' ? 0.006 + kib * 0.001 : 0;
        cpu = Math.max(command + append, (command + framing + append) / h.cores);
        stage('cpu', command + framing);
        // Replication consumes sender bandwidth. No replica ACK is required.
        if (write) network += copies * wire(logBytes);
        if (append) {
          // A background flush packs records into pages. It occupies the disk
          // without a per-write fsync on the caller's path.
          const always = h.redisSync === 'always';
          disk = always ? durable : ((logBytes / 4096) * 1000) / h.diskIOPS;
          stage('aof', append + (always ? disk : 0));
        }
      } else {
        const peers = consensus ? online - 1 : 0;
        const dispatch = 0.06 + 0.008 * kib + 0.005 * peers;
        cpu = dispatch / h.cores;
        stage('cpu', dispatch);
        if (available) {
          const apply = (write ? 0.045 : 0.025) + 0.004 * kib;
          const process = write ? 0.02 + 0.002 * kib : 0.01;
          // State machine writes apply serially. Local reads can use all cores.
          cpu = Math.max(write ? apply : 0, (dispatch + apply) / h.cores);
          if (write) {
            disk = durable;
            stage('wal', disk);
          }
          if (peers) {
            // The leader fans out to every reachable peer. Only the first
            // quorum - 1 acknowledgments are on the caller's critical path.
            const transfer = wire(write ? logBytes + 64 : 128);
            network += peers * transfer;
            peer = {
              cpu: write ? Math.max(apply, (process + apply) / h.cores) : process / h.cores,
              disk,
              network: transfer,
            };
            // The leader writes its WAL in parallel with the followers. The
            // raft stage only charges the portion beyond the local barrier.
            const ack = (quorum - 1) * transfer + h.rttMs + process + peer.disk;
            const extra = Math.max(0, ack - disk);
            wait += h.rttMs + process;
            stage(write ? 'raft' : 'readIndex', extra);
          }
          stage('apply', apply);
        }
      }
    }
    const ms = stages.reduce((sum, step) => sum + step.ms, 0);
    return {
      ms,
      cpu,
      disk,
      network,
      wait,
      limit: Math.max(cpu, disk, network),
      stages,
      quorum,
      online,
      available,
      ...(peer ? { peer } : {}),
    };
  }
  return { defaults, bounds, validate, footprint, factor, quote };
}
const hardwareModel = createHardwareModel();
if (typeof module !== 'undefined') module.exports = hardwareModel;
