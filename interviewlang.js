'use strict';
// Keep the same exercise and route order as solutions in practice.js.
// Return fresh drafts so editing one project cannot change another example.
const interviewVariants = (() => {
  const routes = [
    // URL shortener
    [
      {
        python: `slug = req.get("slug")
if not slug:
    return reply(400, "slug required")

key = "url:" + slug
try:
    hit = redis.get(key)
    if hit is not None:
        return hit
except Exception as error:
    print(error)

row = mysql.query("SELECT target_url FROM links WHERE slug = ?", [slug])
if row is None:
    return notFound()
try:
    redis.set(key, row["target_url"], ttl=60)
except Exception as error:
    print(error)
return row["target_url"]`,
        java: `var slug = req.get("slug");
if (slug == null || slug.isEmpty()) return reply(400, "slug required");

var key = "url:" + slug;
try {
    var hit = redis.get(key);
    if (hit != null) return hit;
} catch (Exception error) {
    System.err.println(error.getMessage());
}

var row = mysql.query("SELECT target_url FROM links WHERE slug = ?", List.of(slug));
if (row == null) return notFound();
try {
    redis.set(key, row.get("target_url"), Map.of("ttl", 60));
} catch (Exception error) {
    System.err.println(error.getMessage());
}
return row.get("target_url");`,
      },
      {
        python: `slug = req.get("slug")
url = req.get("target_url")
if not slug or not url:
    return reply(400, "missing fields")

mysql.begin()
result = mysql.run("UPDATE links SET target_url = ? WHERE slug = ?", [url, slug])
if not result["changes"]:
    mysql.run(
        "INSERT INTO links SELECT max(id)+1,1,?,?,? FROM links",
        [slug, url, now()]
    )
mysql.commit()
redis.delete("url:" + slug)
return {"ok": True}`,
        java: `var slug = req.get("slug");
var url = req.get("target_url");
if (slug == null || slug.isEmpty() || url == null || url.isEmpty())
    return reply(400, "missing fields");

mysql.begin();
var result = mysql.run("UPDATE links SET target_url = ? WHERE slug = ?", List.of(url, slug));
if (result.get("changes") == 0) {
    mysql.run(
        "INSERT INTO links SELECT max(id)+1,1,?,?,? FROM links",
        List.of(slug, url, now())
    );
}
mysql.commit();
redis.delete("url:" + slug);
return Map.of("ok", true);`,
      },
    ],
    // Fixed-window rate limit
    [
      {
        python: `client = req.get("client_key")
if not client:
    return reply(400, "missing key")
try:
    key = "limit:" + client
    count = redis.incr(key)
    if count == 1:
        redis.expire(key, 60)
    return reply(429 if count > 5 else 200, {"count": count})
except Exception as error:
    return reply(503, str(error))`,
        java: `var client = req.get("client_key");
if (client == null || client.isEmpty()) return reply(400, "missing key");
try {
    var key = "limit:" + client;
    var count = redis.incr(key);
    if (count == 1) redis.expire(key, 60);
    return reply(count > 5 ? 429 : 200, Map.of("count", count));
} catch (Exception error) {
    return reply(503, error.getMessage());
}`,
      },
    ],
    // Flash sale
    [
      {
        python: `order = req.get("order_no")
if not order:
    return reply(400, "missing order")

mysql.run("CREATE TABLE IF NOT EXISTS reservations (id TEXT PRIMARY KEY)")
mysql.begin()
if mysql.query("SELECT id FROM reservations WHERE id=?", [order]) is not None:
    mysql.commit()
    return {"reserved": True}
result = mysql.run(
    "INSERT INTO reservations SELECT ? WHERE (SELECT COUNT(*) FROM reservations)<3",
    [order]
)
mysql.commit()
reserved = result["changes"] > 0
return reply(200 if reserved else 409, {"reserved": reserved})`,
        java: `var order = req.get("order_no");
if (order == null || order.isEmpty()) return reply(400, "missing order");

mysql.run("CREATE TABLE IF NOT EXISTS reservations (id TEXT PRIMARY KEY)");
mysql.begin();
if (mysql.query("SELECT id FROM reservations WHERE id=?", List.of(order)) != null) {
    mysql.commit();
    return Map.of("reserved", true);
}
var result = mysql.run(
    "INSERT INTO reservations SELECT ? WHERE (SELECT COUNT(*) FROM reservations)<3",
    List.of(order)
);
mysql.commit();
var reserved = result.get("changes") > 0;
return reply(reserved ? 200 : 409, Map.of("reserved", reserved));`,
      },
      {
        python: `mysql.run("CREATE TABLE IF NOT EXISTS reservations (id TEXT PRIMARY KEY)")
row = mysql.query("SELECT COUNT(*) AS n FROM reservations")
return 3 - row["n"]`,
        java: `mysql.run("CREATE TABLE IF NOT EXISTS reservations (id TEXT PRIMARY KEY)");
var row = mysql.query("SELECT COUNT(*) AS n FROM reservations");
return 3 - row.get("n");`,
      },
    ],
    // Notification deduplication
    [
      {
        python: `event_id = req.get("id")
if not event_id or not req.get("text"):
    return reply(400, "missing fields")
try:
    # Small samples only. At scale, index event IDs and make consumers idempotent.
    messages = kafka.consume("notifications", 0, 500)
    if not any(m["key"] == event_id for m in messages):
        kafka.produce("notifications", req, event_id)
    return reply(202, {"accepted": True})
except Exception as error:
    return reply(503, str(error))`,
        java: `var eventId = req.get("id");
var text = req.get("text");
if (eventId == null || eventId.isEmpty() || text == null || text.isEmpty())
    return reply(400, "missing fields");
try {
    // Small samples only. At scale, index event IDs and make consumers idempotent.
    for (var message : kafka.consume("notifications", 0, 500)) {
        if (Objects.equals(message.get("key"), eventId))
            return reply(202, Map.of("accepted", true));
    }
    kafka.produce("notifications", req, eventId);
    return reply(202, Map.of("accepted", true));
} catch (Exception error) {
    return reply(503, error.getMessage());
}`,
      },
    ],
    // Versioned KV
    [
      {
        python: `key = req.get("key")
if not key or req.get("next") is None:
    return reply(400, "missing key or value")
ok = etcd.compareAndSwap(key, req.get("expected"), req["next"])
return reply(200 if ok else 409, {"ok": ok})`,
        java: `var key = req.get("key");
if (key == null || key.isEmpty() || req.get("next") == null)
    return reply(400, "missing key or value");
var ok = etcd.compareAndSwap(key, req.get("expected"), req.get("next"));
return reply(ok ? 200 : 409, Map.of("ok", ok));`,
      },
      {
        python: `key = req.get("key")
if not key:
    return reply(400, "missing key")
value = etcd.get(key)
return notFound() if value is None else value`,
        java: `var key = req.get("key");
if (key == null || key.isEmpty()) return reply(400, "missing key");
var value = etcd.get(key);
return value == null ? notFound() : value;`,
      },
    ],
    // Snapshot catalog
    [
      {
        python: `table = req["table"]
version = req["id"]
base = req.get("base")
path = table + "/" + version
if s3.getObject(path) is not None:
    return reply(409, "id exists")

snapshot = {"id": version}
if "base" in req:
    snapshot["base"] = base
snapshot["rows"] = req["rows"]
s3.putObject(path, snapshot)
previous = None if base is None else table + "/" + base
ok = etcd.compareAndSwap("head/" + table, previous, path)
return reply(201 if ok else 409, {"id": version})`,
        java: `var table = req.get("table");
var version = req.get("id");
var base = req.get("base");
var path = table + "/" + version;
if (s3.getObject(path) != null) return reply(409, "id exists");

var snapshot = new LinkedHashMap<String, Object>();
snapshot.put("id", version);
if (req.containsKey("base")) snapshot.put("base", base);
snapshot.put("rows", req.get("rows"));
s3.putObject(path, snapshot);
var previous = base == null ? null : table + "/" + base;
var ok = etcd.compareAndSwap("head/" + table, previous, path);
return reply(ok ? 201 : 409, Map.of("id", version));`,
      },
      {
        python: `head = etcd.get("head/" + req["table"])
return notFound() if head is None else s3.getObject(head)`,
        java: `var head = etcd.get("head/" + req.get("table"));
return head == null ? notFound() : s3.getObject(head);`,
      },
    ],
  ];
  return (id, i) => ({ ...routes[id][i] });
})();
if (typeof module !== 'undefined') module.exports = interviewVariants;
