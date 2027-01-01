'use strict';

// Library and method bodies are separate drafts, just like the deployed JS project.
function replicaHandlers(w, r, repair) {
  if (![1, 2, 3].includes(w) || ![1, 2, 3].includes(r) || typeof repair !== 'boolean')
    throw Error('INVALID_REPLICA_SETTINGS');
  const labels = typeof module === 'undefined' ? ui : require('./messages').messagesFor('en');
  const writeFailure = JSON.stringify(labels.writeDidNotReceiveEnoughAcknowledgments);
  const readFailure = JSON.stringify(labels.readDidNotGetEnoughAcks);
  const python = `# Three independent Redis instances. Use virtual time as a single-writer version.
nodes = [redis, redis_3, redis_4]
W, R, repair = ${w}, ${r}, ${repair ? 'True' : 'False'}

def put_replica(key, value):
    row = {"value": value, "version": now()}
    votes = 0
    for node in nodes:
        try:
            node.set(key, row)
            votes += 1
        except Exception as error:
            print(error)
    if votes < W:
        raise RuntimeError(${writeFailure})
    return {"votes": votes, "version": row["version"]}

def get_replica(key, first=0):
    replies = 0
    best = None
    for i in range(len(nodes)):
        node = nodes[(first + i) % len(nodes)]
        try:
            row = node.get(key)
            replies += 1
            if row is not None and (best is None or row["version"] > best["version"]):
                best = row
        except Exception as error:
            print(error)
        if replies >= R:
            break
    if replies < R:
        raise RuntimeError(${readFailure})
    if repair and best is not None:
        for node in nodes:
            try:
                old = node.get(key)
                if old is None or old["version"] < best["version"]:
                    node.set(key, best)
            except Exception as error:
                print(error)
    return None if best is None else best["value"]`;
  const java = `// Three independent Redis instances. Use virtual time as a single-writer version.
int W = ${w};
int R = ${r};
boolean repair = ${repair};

Object putReplica(String key, Object value) {
    var nodes = List.of(redis, redis_3, redis_4);
    var row = Map.of("value", value, "version", now());
    int votes = 0;
    for (var node : nodes) {
        try {
            node.set(key, row);
            votes++;
        } catch (Exception error) {
            System.err.println(error.getMessage());
        }
    }
    if (votes < W) throw new RuntimeException(${writeFailure});
    return Map.of("votes", votes, "version", row.get("version"));
}

Object getReplica(String key, int first) {
    var nodes = List.of(redis, redis_3, redis_4);
    int replies = 0;
    Map<String, Object> best = null;
    for (int i = 0; i < nodes.size() && replies < R; i++) {
        var node = nodes.get((first + i) % nodes.size());
        try {
            var row = node.get(key);
            replies++;
            if (row != null && (best == null || row.get("version") > best.get("version")))
                best = row;
        } catch (Exception error) {
            System.err.println(error.getMessage());
        }
    }
    if (replies < R) throw new RuntimeException(${readFailure});
    if (repair && best != null) {
        for (var node : nodes) {
            try {
                var old = node.get(key);
                if (old == null || old.get("version") < best.get("version"))
                    node.set(key, best);
            } catch (Exception error) {
                System.err.println(error.getMessage());
            }
        }
    }
    return best == null ? null : best.get("value");
}`;
  return {
    libraries: { python, java },
    variants: [
      {
        python: 'return put_replica(req["key"], req.get("value"))',
        java: 'return putReplica(req.get("key"), req.get("value"));',
      },
      {
        python: `value = get_replica(req["key"], req.get("first") or 0)
return notFound() if value is None else value`,
        java: `var value = getReplica(req.get("key"), req.getOrDefault("first", 0));
return value == null ? notFound() : value;`,
      },
    ],
  };
}
if (typeof module !== 'undefined') module.exports = replicaHandlers;
