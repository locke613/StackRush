# StackRush

Design a service, send real requests through your handler, and see what fails under simulated load. StackRush is an offline, browser-based game for learning system design and rehearsing interviews.

**[Download the standalone game](https://github.com/locke613/StackRush/raw/refs/heads/main/StackRush.html)** and open `StackRush.html` in Chrome. From a checkout, you can also open `index.html` directly. Both versions run without a server, package installation, cloud account, or network connection.

Choose **English**, **Simplified Chinese**, or **Japanese** in the header. English is the default. Language selection is independent of the language you use to write code. Switching the interface language reloads the page, preserves saved projects, and clears temporary logs and replays. Save your changes first.

![The URL shortener with an API server connected to Redis and MySQL](preview.png)

| Start here | What to try |
| --- | --- |
| [Build a cluster](#build-a-cluster) | Start with one machine. Try sharding, replication and failover, then deploy an API. |
| [Sandbox](#sandbox) | Write an endpoint in JavaScript, Python, or Java. Inspect each service call and its side effects. |
| [Load balancer](#load-balancer) | Route traffic across API machines, drain a backend, and reproduce a hot key or an ingress outage. |
| [Cache lab](#cache-lab) | Compare Redis, etcd and direct MySQL under identical requests, then edit any cache handler. |
| [Design experiments](#design-experiments) | Start from a blank project, define your own workload and checks, and compare versions. |
| [Protocol lab](#protocol-lab) | Program distributed nodes, break a replicated store and replay the first incorrect read. |
| [Unique ID generator](#unique-id-generator) | Allocate 64 bits, program a worker, reproduce collisions and benchmark a shared MySQL counter. |
| [Spanner lab](#spanner-lab) | Transfer money across splits, inspect historical balances, and survive a region outage. |
| [Servers and traces](#servers-and-traces) | [Partition Redis keys](#partition-redis-keys). Follow a hot key from a slow request to one overloaded shard. |
| [Load tests and faults](#load-tests-and-faults) | Partition Redis, slow down MySQL, and compare queueing and tail latency. |
| [Cost and reliability](#cost-and-reliability) | Compare monthly costs and replay a cache failure with and without protection. |
| [Challenges](#challenges) | Tune a URL shortener, rate limiter, or flash sale under changing traffic. |
| [Interviews](#interviews) | Clarify requirements, estimate capacity, implement a design, and review the results. |
| [Replica lab](#replica-lab) | Reproduce a stale read and test whether a single-key history is linearizable. |
| [Development](#development) | Run the tests, update translations, and rebuild the standalone game. |

## Build a cluster

In **Sandbox**, click **Machine** in the tray or **Build cluster** on the canvas. Start with M01. Choose Redis or MySQL. Each row is one logical shard with a primary and optional replicas. The monthly estimate counts physical machines, including stopped machines.

### Try a failover

1. Write `v1` to `order:s255s`. **Add machine** gives M02 its own shard. With the default Redis slot plan, this key belongs to slot 8259 on S02. Read it again and check the route.
2. Drag M02 onto M01 or select M02 and choose **Follow M01**. Compare the same two machines with one writable shard. **+ Replica** adds a follower directly.
3. Choose **Healthy replicas first** and stop M01. Read the key, then try writing `v2`. M02 serves the read. The write to the offline primary times out and leaves the value unchanged.
4. Select M02, click **Promote**, and retry the write. Restart M01. It rejoins as a replica. Read again to check which machine served `v2`. The test panel retains the last five results. Test data stays separate from the project and is discarded when the workshop closes or the software changes.
5. **Deploy to canvas** connects the new service to the selected API and creates an editable POST endpoint. Send the sample write, then change `"op"` to `"read"` and send again. MySQL creates the sample table on the first write. Click the service on the canvas to inspect machine logs.

To change an existing service, click its server view and choose **Build cluster**. You can also drag a Machine from the tray onto a Redis or MySQL service to stage a replica on the first shard. Apply changes to keep the existing data, API and connections. Changing a follower to **New shard** creates an independent primary. Promote a follower before moving or removing a primary that still has replicas. Machine IDs persist through role changes and project export. Undo restores the design. It does not roll back writes.

### What the simulator measures

- Redis routes to a logical shard before choosing a machine. Use **Partitioning** on the deployed service for explicit slot boundaries, ranges or a custom rule. Changing the number of shards rebuilds range boundaries. Promoting a replica preserves the shard and its key range.
- MySQL uses a business key or a bound SQL parameter as a routing hint. Transactions stay on the primary selected at the start. Unambiguous reads can rotate over healthy replicas of that shard, falling back to the primary when none are available. Writes always target the primary.
- Both models support up to 16 machines. Each machine has its own queue, health and logs. Applied writes add replica work and service operation charges. Each component uses a shared logical dataset. Data placement, replication and recovery are instantaneous, even when replica work queues up. There is no automatic election, data loss, lag, migration traffic or quorum protocol in these two presets.
- Choose **Custom** to build a programmable service on 1–8 machines. A single node starts with an echo handler. Multiple nodes start with an asynchronous key-value store. **Deploy & edit code** opens the [Protocol lab](#protocol-lab), where nodes have separate disks, timers and messages. Use the lab to model a delayed copy, a partition or a different acknowledgment rule.

## Signal blocks

Open **Sandbox → Guide → Signal blocks** to play without writing code. Each colored pulse carries a key. The first circuit sends A twice and B once. All three requests reach the lamp, even though the second A repeats the first request.

1. Tap **Memory** in the tray. It snaps into the direct wire and the same test runs again.
2. Click tick **04** above the board. Memory has already seen A, so the second A leaves through the unconnected lower outlet. The lamp stays dark. Step forward or press Play to see B pass.
3. Try adding a second lamp and connect it to the lower outlet. Now you can count rejected requests separately. The original goal counts *all* flashes, so this experiment changes your result.
4. **Test circuit** runs the visible example and additional patterns. If another pattern fails, select **Play this case** to examine it. Any layout that produces the expected key sequence and timing can pass.

![A working duplicate filter with per-tick rewind and the last four signal events](signal-blocks.png)

### Build a circuit

Drag blocks onto the grid or select a block and tap an empty space. Connect an outlet on the right to another block by tapping both ends or dragging between them. Connect one outlet to several destinations to copy a signal. Select a wire to cut it or insert another block. Each wire takes one tick. Arrivals in the same tick are processed in queue order, followed by new button inputs.

| Part | Rule |
| --- | --- |
| Button | Send the selected key. The A, B and C buttons send a pulse immediately. |
| Memory | Route new keys upward and repeats downward. Sending a key to the pink ↺ socket forgets it. |
| Counter | Forward every Nth pulse for each key, then start counting again. The ↺ socket clears one key. |
| Delay | Hold a pulse for N extra ticks before it travels along the next wire. |
| Switch | Click to choose the upper or lower outlet, even while pulses are moving. |
| Lamp | Record one output per arrival, including identical copies. |

Select a counter or delay and change N with **−** or **+**. Use **Clear** to empty memory and stop pulses while keeping the layout. Back up one tick to inspect state, or undo an edit to restore the wiring. Test runs start clean. The first manual pulse after a test starts a separate run. Subsequent manual pulses share the same memory.

The four goals cover duplicate suppression, batching, a delayed copy and a per-key cooldown. **Free build** starts with an unconnected button and lamp. **Try a loop** loads a feedback circuit. Throw the switch to stop it. Undo steps back through your changes. Trying the built-in loop leaves your saved layout intact until you change the wiring. For precise input timing choose **Send a pattern**. Each letter is a key and each period is an idle tick. For example, `A...A` sends the second A four ticks after the first.

### Reuse a circuit

- **Blueprints → Save blueprint** saves a local copy across projects in this browser. **Load** opens a copy in Free build.
- To combine designs, select a wire and open **Blueprints → Insert on wire**. The saved button becomes the upstream connection and each saved lamp feeds the destination. The internal blocks remain editable. Every copy has its own state.
- **Create API** adds a custom service and a new `POST /signal` route, using a suffix when needed. Press **Send request** to run the sample through the API. Send `{"key":"A"}` or `{"pattern":"A.A.B"}`. The response lists every lamp, key and arrival tick. Select the service on the canvas to inspect the generated JavaScript in [Protocol lab](#protocol-lab).

The project saves each layout and its completed goals. Blueprint copies stay in the local library. Deployment takes a snapshot. Editing a board later leaves deployed handlers intact. Each API call simulates the pattern to completion, charges one virtual millisecond per tick and keeps memory and counters between calls. Use a single pattern to simulate overlapping pulses. Use a circuit that settles before deploying. The simulator limits a board to 35 parts, 96 wires and 256 in-flight pulses. Playback pauses every 64 continuous ticks. Each pulse has a bounded lifetime of 512 ticks. The API accepts up to 64 input ticks and returns up to 128 flashes per call.

### Try a connected Redis instance

In a blank project, add Redis. The connection gives the endpoint permission to call Redis. If the route has no Redis calls, the console now offers two experiments. **Count per key** increments a counter. Try the same key twice and switch keys to see the independent values. **Keep first value** writes only when a key is absent. Send another value to see the original survive. Each example creates an editable endpoint and sends one sample to the project's Redis store. **Go back** returns to the previous endpoint.


## Sandbox

### Your first three minutes

1. In **URL shortener**, send the default GET twice. The first trace shows `redis.get`, `mysql.query`, and `redis.set`. The second only needs `redis.get`. Select a call to inspect its arguments, result, and duration.
2. Select Redis and open **Data & logs**. Inspect the value, data type, and remaining TTL of `url:s255s`. Advance the clock by 60 seconds and send GET again. Watch the expired entry reload. Take Redis offline to exercise the fallback path.
3. Switch to PUT, send an update, and repeat GET. Inspect the updated MySQL row, schema, and indexes. The SQL console accepts one query, DDL statement, or write at a time. Writes change this project's local database.
4. Open **Edit logic**. Change the key prefix, cached value, TTL, or fallback behavior. Try `Cache the full row by slug for 10 minutes, prefix v2:` in the rule form. Review the generated code and choose **Save & send**. Changing the value type leaves old entries in place. Use a new prefix, remove the old keys, or advance time.
5. Open **Tests** and run the seven default checks. Expand failures to compare expected and actual results. You can edit and save the test steps to match your own contract.

[Endpoint editor](prototype-editor.png) · [Python editor](python-editor.png)

### Load balancer

Choose an endpoint in **Sandbox**, then click **Services → Load balancer** or drag the component onto an API. StackRush inserts **Users → LB → API** and leaves downstream links intact. Each LB selects a machine within one API fleet. The endpoint still identifies the handler. You can add a separate balancer for another API. **Remove LB** restores the direct connection on a connected path.

Try the following experiment in the URL shortener.

1. Set the API fleet to three machines. **Round robin** sends the next 60 requests evenly across M01, M02 and M03. The colored strip shows the first 12 assignments. Preview uses a copy of the routing state and makes no writes.
2. Choose **Weighted round robin**, set M01 to 3 and M03 to 1, and switch M02 off. Over 60 requests the preview shows 45 for M01 and 15 for M03. The excluded machine stays provisioned and retains its local data. Switch it on to return it to the pool.
3. Choose **Key affinity**, enter `slug` and compare **Repeat current JSON** with **60 different keys** and **80% one hot key**. Rendezvous hashing keeps matching values together. Removing a machine remaps its keys. Missing, null or non-scalar fields fall back to round robin.
4. **Save & send** executes the console payload. Open the trace to see which machine ran the handler. **Service logs** records the routing decision. **View API machines** shows each backend's own request history. Preview traffic choices leave the console payload unchanged.
5. In **Load & faults**, choose the LB as the target, select **Network Partition**, and run the test with a start of 2 seconds and recovery at 4 seconds. During the outage requests return 503 before the handler runs. Taking the LB offline or excluding every backend has the same effect.

The simulator models one routing instance with a nominal 18,000 RPS ceiling and a 0.25 ms hop. A forwarded request adds an extra payload transfer. Cost includes the LB instance and request operations. The load test replays sampled handler paths and queues incoming traffic by policy. Manual exclusion is immediate. This model omits active health probes, connection draining, automatic retries and redundant LB failover.

### Connections and handlers

Connect users to an API, then connect that API to the services its code calls. Clicking a component adds it to the active API. Dragging it onto empty space lets you wire it manually. Each service instance has separate storage. You can select an instance in a template or route requests across several instances in code. Click a connected service in the editor to see its variable name and methods.

A connection gives an API access to a client. Calls in the handler determine what travels over the connection. Use **+** next to the endpoint selector to create a route. Its method and path identify it inside the sandbox. There is no HTTP listener. Supply path parameters in the JSON payload. An object sends one request. An array or a repeat count runs a sequential batch. The console shows the last result and retains up to 100 requests in memory.

Choosing a template or applying a rule immediately generates code in the selected language. Switch languages to see the same template with the same settings. **Restore previous code** brings back the current language's earlier draft before you save. Editing the code by hand stops automatic updates from individual fields such as TTL. Choose **Replace code with template** to reconnect the editor to those fields. The optional text form uses local keyword rules to infer templates, fields, prefixes, durations, and limits.

Try this input with `Store profile in Redis by userId for 1 minute, prefix profile:`. The expected Redis key is `profile:17` with a JSON object as its value.

```json
{"userId":17,"profile":{"name":"Tom"}}
```

Try `Rate limit by userId to 2 requests per 10 seconds` to observe 429 responses and window expiry.

### Handler languages

Choose a programming language above the code editor. Built-in examples include runnable JavaScript, Python and Java implementations, including Cache lab copies, machine deployments, the Spanner ledger, snapshot commits, replicated KV, ID generation and interview reference solutions. A new interview still starts with an unsolved handler in each language. Existing projects recover missing implementations when their saved JavaScript matches a built-in example.

**Save & send** runs the selected implementation. The last saved language is active for that endpoint in tests and experiments. Other endpoints can use different languages. Template-linked handlers regenerate from the same configuration. Hand-written variants and shared modules are saved independently. If a custom handler has no implementation in the selected language, the editor starts empty. Expand **Reference only** below the editor to inspect another language's code. Write the missing handler or apply a template before saving. Switching languages does not translate arbitrary edits.

| Language | Execution model |
| --- | --- |
| JavaScript | QuickJS runs an async function body. `req` contains the JSON input. Use functions, loops, exceptions, `await`, and `console.log`, `warn`, or `error`. |
| Python | Skulpt runs a subset of Python 3. Enter a function body. `req` is a dictionary and clients return synchronously. Use `print` for logs and `redis.delete(key)` for deletion. Containers, functions, loops, comprehensions, exceptions, and parts of the standard library are available. No pip or native extensions. |
| Java | Lezer parses a method body and the sandbox translates it for QuickJS. Supported constructs include local variables, branches, loops, try/catch, common string methods, selected Map and List methods, and shared helpers. There is no JVM, static type checker, threading, or dependency loader. Numeric, equality, and exception behavior follow the sandbox. |

For example, connect Redis and count visits with Python.

```python
key = "visits:" + req["slug"]
count = redis.incr(key)
print(key, count)
return {"visits": count}
```

Then switch to Java and read the same counter.

```java
String key = "visits:" + req.get("slug");
var count = redis.get(key);
System.out.println(key + " = " + count);
return Map.of("visits", count);
```

Returning a JSON value gives HTTP 200. Use `reply(status, body)`, `notFound()`, or `redirectTo(url)` for other responses. `now()` returns virtual milliseconds. `sleep(ms)` advances the clock, which pauses when idle. Each request initializes its own shared functions and objects. Store state in a connected service to retain it between requests.

### Service clients

| Client | Methods and behavior |
| --- | --- |
| Custom | `custom.request(node, data)` runs a [user-defined distributed service](#protocol-lab) and returns its reply. |
| Redis | `get`, `getOrLoad`, `set`, `del`, `incr`, `expire`, hashes, and sorted sets. Store JSON with `set(key, value, {ttl: 60, nx: true})`. TTLs use seconds. Misses return null. Choose LFU or LRU eviction. |
| Spanner | See the [transfer lab](#spanner-lab) for replicated SQL, historical reads, transactions, and regional failover. |
| MySQL | SQLite via sql.js. Use `?` placeholders and a parameter array. `query` returns one row or null, `all` returns an array, and `run` returns a changes object. Use `begin`, `commit`, and `rollback`. Open transactions roll back at the end of a request. |
| Kafka | `produce(topic, value, key)` appends to a topic and returns a zero-based offset. Read with `consume(topic, offset, limit)`. Consumer groups and replica synchronization are outside the model. |
| etcd | `get`, `put`, `delete`, and `compareAndSwap(key, expected, next)`. Missing keys use null. Conditional updates compare JSON serialization. Writes and linearizable reads require a majority. Machine settings also support local serializable reads. |
| S3 | `putObject`, `getObject`, `deleteObject`, and `listObjects` store JSON by object key and list by prefix. |
| CDN | `get`, `set`, and `delete` provide an explicit, TTL-based edge cache. |

### Scenario tests and snapshot commits

Tests run on a separate copy of the initial samples or current service data. They leave the project's clock and data unchanged. The initial option uses your topology and instance settings with services online. Each request specifies `route`, `input`, and an expected `status` or array of allowed codes. Optional fields include `api` to disambiguate routes, `body` for exact response checks, and `calls` for call order.

```json
[
  {"route":"GET /links/:slug","input":{"slug":"s255s"},"status":200},
  {"route":"GET /links/:slug","input":{"slug":"s255s"},"status":200,"calls":["redis.get"]},
  {"offline":"redis","advance":60},
  {"route":"GET /links/:slug","input":{"slug":"s255s"},"status":200}
]
```

`advance` moves time forward in seconds before a request. `offline` and `online` change service availability. Add `"impair":{"service":"kafka","kind":"ack"}` to simulate a successful write whose acknowledgment disappears. Other faults include `partition`, `slow`, and `loss`. The `published` array compares keys and values on the `notifications` topic across Kafka instances.

Open **Snapshot commits** from the project menu. PUT writes an object to S3, then conditionally updates a catalog pointer in etcd. GET follows that pointer. Both endpoints use the shared `snapshots` module. In the five-step test, v1 and v2 publish successfully. A v3 write based on v1 returns 409 and readers still see v2. Consider how you would clean up unreferenced objects. This exercise models sequential publication and version conflicts. It does not implement a complete Iceberg or Raft protocol.

[Snapshot scenario results](snapshot-tests.png)

### Projects and execution limits

Use the project menu to create, duplicate, import, or export a design. An export contains topology, handlers, shared code, inputs, and tests. Service state, SQL console changes, the virtual clock, and history stay local. Import creates a separate project. Review imported code before execution and check for sensitive data before sharing. Use synthetic records. Moving the HTML file, changing browsers, or clearing site data can affect local saves.

JavaScript and Java requests have 16 MiB and about 280 ms of execution time. Python has 40 MiB and about 850 ms including interpreter startup. Limits include 150 host calls per request, 50 requests per manual batch and 800 trace entries per batch, 64 KiB per stored item, and 2 MB for serialized project state. The worker times out after 6 seconds, or 18 seconds with Python. Handlers have no browser DOM or network access. A later error does not undo completed service writes. Use explicit SQL transactions where atomicity matters.

## Cache lab

Open **Sandbox → Cache lab** above the request console. The lab runs three isolated versions of `GET /read`. All use the same three API machines, four MySQL shards and seeded links. The reference queries MySQL directly. Each cache version uses three equal machines. The API looks up `url:<slug>`, queries MySQL on a miss, writes the result to the cache and returns it. Redis starts with one primary and two asynchronous replicas. The etcd group has three voting members.

1. Start with **Repeated reads**. Each version executes 180 requests for 18 keys with 1 KiB values. Check for 162 hits and 18 database reads per cache. Each status and JSON body must match direct MySQL. Choose a traffic level to see how many queries reach the database per second, end-to-end P95, success rate, throughput and monthly cost.
2. Change **New keys** to **All up front**. Run again. The same number of fills arrives in a shorter interval. Compare peak disk demand and queueing. Try increasing fsync time, switching Redis AOF to `always`, or switching etcd to local reads. Expand **By machine** to locate the busiest host for each device.
3. Try **1 MiB limit** for 150 keys with 8 KiB values. Watch Redis evict keys and etcd reject writes. With **Two followers down**, the Redis primary still serves traffic. The remaining etcd member cannot commit fills. Set **On cache error** to **Use MySQL** and rerun to see how protecting responses shifts work to the database.
4. Pick Redis or etcd and click **Open editable copy**. A new project contains the working handler, direct MySQL as the first saved design, the other cache as the second and the same experiment plan. Edit the handler or topology and rerun **Compare designs**. The original project and service data stay separate.

### Machine settings and assumptions

Open a Redis or etcd component on the canvas and choose **Machine settings**. Preview a 1 KiB operation and the cluster's fixed price, then apply the settings to every machine in that service. Existing projects retain fixed latency until enabled. Request history and machine logs show operation stages. Load tests and design experiments show the peak one-second demand for each device. A value above 100% indicates offered work beyond capacity. A stage bar describes a single call before queueing.

- Defaults per machine are 4 cores, a 16,384 MiB data budget, 3,000 IOPS, 1 ms fsync, 1,000 Mbps and 0.5 ms RTT. CPU, disk and network have separate queues. The fixed machine price scales with cores, capacity, IOPS and bandwidth relative to defaults, weighted 40%, 30%, 20% and 10%. Stopped machines are still billed. Applied replica writes count toward operation charges. Read heartbeats consume resources.
- Redis has a serial command loop. The model approximates [Redis persistence](https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/) with AOF off, background writes (`everysec`) or a synchronous flush (`always`). The synchronous path blocks later commands. Data size counts UTF-8 key and JSON value bytes plus 64 bytes of overhead. Each shard has its own budget. Shrinking it or restoring the prior key limit may evict entries on the next access.
- The etcd model uses [network round trips and durable writes](https://etcd.io/docs/v3.6/op-guide/performance/) to estimate a replicated log write. The leader and followers flush concurrently. The leader waits for enough peers to form a majority. A linearizable read includes a ReadIndex round trip. A serializable read can use one online member. [Local reads may be stale](https://etcd.io/docs/v3.6/learning/api_guarantees/). The simulator uses one logical snapshot and omits replication lag, elections, batching and recovery. Its per-member data budget is a simplified quota.
- Each rate replays six groups of 30 sampled request paths. Each second repeats and weights its group's paths at the offered rate. This preserves the sampled hit and miss mix, including any initial burst. It does not rerun the handler concurrently or reproduce a cache stampede. MySQL uses the existing SQL pool model. All timings and prices are simulation assumptions. Validate deployment decisions with representative load tests on real infrastructure.

## Design experiments

Open the project selector in **Sandbox** and choose **New blank project**. You start with one client, one API machine and a `POST /run` handler that echoes its JSON input. Change the route, add services on the canvas and edit the code. MySQL and Spanner start with empty databases in a blank project. You can also open **Design experiments** above the request console in any existing sandbox project.

### Compare versions of your own service

1. Write a question in **Designs**. Click **Save a version** to capture the current topology, routes, helper code, API fleet sizes and setup. Change the working design and run it against up to three saved versions. **Capture a saved project** adds another local project. **Open as new project** forks a saved design so you can edit it independently.
2. In **Requests & checks**, use an endpoint's saved JSON, append other routes or write a request generator. Choose how to recognize a correct answer.
3. In **Load & targets**, choose up to eight offered rates, a steady flow or a fourfold burst, latency and success targets, a timeout, and a fault window. A service fault follows the alias across versions and leaves versions without that service unaffected.
4. Run the experiment. Click a rate to compare latency, throughput, resource queues, hot machines, dominant keys and estimated monthly cost. Click a failed request to see what each endpoint returned and which services it called. A design passes a rate when every functional check passes and the replay meets both targets. The highest passing point bounds what you have tested. The actual limit may lie between points.

![An experiment comparing correctness, load and cost across two designs](design-comparison.png)

### Reproduce a failure with successful HTTP responses

Suppose a venue has eight seats. Set the current API fleet to three machines in **Designs**, then click **Edit logic**. Try this JavaScript in `POST /run` and save the handler.

```js
const left = machine.state.left ?? 8;
if (left <= 0) return reply(409, "Sold out");
machine.state.left = left - 1;
return { reserved: true };
```

Save a version called **Local stock**. Back on the canvas, add Redis and replace the handler with a shared atomic counter.

```js
const reserved = redis.incr("reserved");
if (reserved > 8) return reply(409, "Sold out");
return { reserved: true };
```

In **Requests & checks**, keep the default 36 samples and choose **Custom check · JavaScript**. Each request in this experiment is a new attempt to book one seat.

```js
return input.history.map(({ status }, i) => {
  if (i < 8) return status === 200;
  return status === 409 || "Oversold";
});
```

Request 9 exposes the difference. With three independent counters, the API accepts 24 reservations. The shared counter rejects the ninth purchase. The local version passes 20 of 36 checks, the shared version passes 36. Try partitioning Redis or increasing the API fleet. To model retries of the same purchase, add a request identifier and check idempotency separately.

![The first oversold seat compared with the expected rejection](design-counterexample.png)

### Customize the experiment

**Initial data.** Write a JavaScript setup script under **Designs → Initialize services**. It can use all service clients in the current project to create a custom schema and seed values. For example, after adding MySQL, try the following.

```js
mysql.run("CREATE TABLE items (key TEXT PRIMARY KEY, value INTEGER)");
mysql.run("INSERT INTO items VALUES (?, ?)", ["a", 1]);
```

Setup runs once before the first request on fresh state. The ordinary handler only sees connected clients. Each experimental design gets its own fresh state. The manual session retains data and machine state across batches. A full project data reset makes the next manual request run setup again. Writes made through the SQL console stay in the manual session.

**Machine logic.** JavaScript, Python and Java handlers share a zero-based `machine.index` and up to 8 KiB of `machine.state` per API machine. Access state as a JavaScript object, a Python dictionary or a Java map. Direct requests rotate independently for each API. A connected load balancer selects the machine before the handler runs. A normal return saves local JSON state. A thrown exception discards local mutations, while completed downstream writes remain. Call `machine.work(2)` to charge two extra milliseconds of modeled API compute. The charge is applied at completion and included in the replay's API queue. `sleep(2)` advances virtual time without consuming those compute slots.

**Request sequence.** Each entry has a `route` such as `POST /run` and an `input` object. Add `api` if several API nodes expose the same method and path. Optional `advance` replaces the default clock advance before that request, in seconds. Short lists repeat to fill the selected sample count. A JavaScript generator receives the list as `input` and the sample count as `count`. Its returned array is shared by every design in a run. This example makes every fifth request use a different key.

```js
return Array.from({ length: count }, (_, i) => ({
  route: "POST /run",
  input: { key: i % 5 === 4 ? "cold-" + i : "a", seq: i }
}));
```

**Checks.** Choose successful HTTP status, exact `status` and `expected` JSON body on the request, response field uniqueness, or parity with the first saved design. Parity compares status and JSON regardless of object key order. Identical bugs can pass a parity check. For domain rules, return one verdict per request from the custom JavaScript check. Use `true` for a pass and `false` or a reason string for failure. Thrown errors and unreachable routes always fail.

| Custom check input | Contents |
| --- | --- |
| `input.history[i]` | Zero-based sample, phase and worker, request descriptor, route, input, HTTP status, response body, error, elapsed ms, declared CPU ms and client calls |
| `input.reference` | First saved design's history when available |
| `input.stores[alias]` | Final service inspection data, including SQL table summaries with up to 200 rows per table, key/value entries or the final world of a custom service |
| `input.machines[api].slots[index]` | Saved local state for one API machine |

**Interpretation.** Each design executes 6–180 sequential samples across six phases. The capacity model replays observed paths with weighted requests over six seconds at each tested rate. It estimates contention and timeouts. It cannot establish concurrent transaction safety or discover every possible interleaving. Changing the offered rate reweights paths without rerunning business logic at that wall-clock speed. The declared compute time and the fictional monthly cost rates are assumptions. For timed ID issuance use the dedicated ID lab.

**Saving and sharing.** Save the experiment or run it to persist settings. Project JSON includes the setup script, request generator, checks and versions. **Export report** downloads the sampled requests, verdicts, responses, traces and estimated metrics. Review both files for sensitive data before sharing. Generator and check code runs in isolated QuickJS with a 32 MiB memory limit, a 1.5 second deadline, and a 2 MB limit on input plus source and on output. The 800 trace entry limit still applies to a batch. Reduce the sample count for expensive handlers.


## Protocol lab

In **Sandbox**, open a blank project and click **Custom** under **Services**. Write a node handler, deliver messages in a different order and inspect the state of each machine. The lab starts every run from an empty cluster. Your live service data stays separate.

### Find a stale read in three requests

1. Choose **Run scenario**. At 0 ms, A writes `k = "v1"` and immediately acknowledges the client. At 5 ms, B returns `null`. All three requests succeed, yet the first read contradicts the acknowledged write.
2. In **Replay**, click A and B to compare their disks. The queue still contains the replication message to B. Step forward until it arrives at 14 ms with the default seed, then inspect the read at 60 ms. Click a pinned node again to follow the event recipient automatically.
3. Expand **Compare handlers**, select **KV · wait for all replicas** and run the comparison. Both handlers use the same scenario, seed, network, node count and invariant. The second handler waits 28 ms for the write. The early read now overlaps the write, so it can legally appear first in the operation order. Choose **Use this handler** to try it in the editor.
4. With the second handler, return to the first step. Drop one replication message under **Pending events**. The write times out at 100 ms even though A has already stored it. Inspect the request history and the individual disks. **Clear edits** restores the original schedule.

![A stale read, the two in-flight replication messages and the disk on B](protocol-replay.png)

These two teaching examples have no consensus, repair or leader election. Try two writers and a delayed message. A passing history only describes one execution.

### Program a machine

Every node runs the same synchronous JavaScript function in QuickJS. Its inputs describe one event. The handler can update its own memory and disk, schedule work and reply to a client. For a short example, load **Counter · crash and restart**. Move its counter from `disk` to `state` and rerun the recovery check.

| Handler input | Behavior |
| --- | --- |
| `id`, `peers` | The current letter, A through H, and the other node IDs |
| `event` | A `request`, `message`, `timer` or `restart` with `to`, simulation time `at` and an event serial. Client requests have an `id`, messages have a `from` and payloads use `data`. |
| `state`, `disk` | Mutable JSON objects unique to this machine. A crash or restart clears memory and timers while keeping the disk. |
| `now`, `random()` | Local milliseconds including clock skew, and a seeded pseudorandom number. Use these for repeatable runs. |
| `send(to, data)`, `timer(delayMs, data)` | Enqueue a message or a one-shot timer. Events at equal times run in insertion order. |
| `reply(requestId, value)`, `log(text)` | Complete a pending request once or log an event. A late or duplicate reply returns `false`. |

**Network & events** accepts a JSON array of actions. Add events through the form or edit the array directly. Requests arrive at the specified simulation time. Network delay, uniform extra jitter, loss and duplication apply to messages between machines. A cut blocks traffic in one direction, including packets in flight. Healing the link only helps future sends. A clock shift sets a local offset while timers continue on simulation time.

```json
[
  {"at":0,"type":"request","id":"w","to":"A","data":{"op":"put","key":"k","value":1}},
  {"at":1,"type":"cut","from":"A","to":"B"},
  {"at":2,"type":"crash","to":"C"},
  {"at":20,"type":"restart","to":"C"},
  {"at":30,"type":"skew","to":"C","ms":-15},
  {"at":40,"type":"heal","from":"A","to":"B"},
  {"at":60,"type":"request","id":"r","to":"B","data":{"op":"get","key":"k"}}
]
```

A link override such as `[{"from":"A","to":"B","latency":35,"loss":10}]` changes only the specified direction. Queue edits target event serials. Rewinding and editing an earlier event discards edits to messages that had yet to be created. Changing the handler, topology or schedule clears manual queue edits.

**Invariants** run after every event against a snapshot of `world`. Return `true` to continue or a message to flag a counterexample. The replay jumps to the first failure. For example, use this stricter availability requirement to flag any timeout.

```js
const expired = world.history.find(r => r.status === "timeout");
return expired ? "Timed out on " + expired.to + " / " + expired.id : true;
```

**Try 16 seeds** runs the same invariant with consecutive seeds starting at the current one. It opens the first failing seed and reports timeouts and incomplete runs separately. The sweep uses an unedited queue. Different programs can consume random draws in different orders.

The two KV examples use `checkKV()`. It checks each key independently for a legal order consistent with request and reply events, including events in the same millisecond. It accepts string keys, `put` and `get` operations, scalar values and an initial value of `null`. A timed-out write may have taken effect. Each result has a key and either an `ok` verdict with a possible `order` or an `unknown` flag above the search bound of 12 operations per key. Unsupported or truncated histories return an empty list. Replace this invariant for other data models.

### Reuse a tested component

**Modules → Save version** keeps a local copy of the code, network settings and test scenario for use across workspaces in the same browser. **Apply changes** saves the component to this project. **Apply + new API** also connects it to the active API server and creates a new POST endpoint with a sample request. Existing routes are preserved. A JavaScript endpoint can call the component directly.

```js
custom.request("A", { op: "put", key: "k", value: "v1" });
const early = custom.request("B", { op: "get", key: "k" });
sleep(50);
return { early, later: custom.request("B", { op: "get", key: "k" }) };
```

With the default asynchronous handler on a fresh service, the first read is `null` and the second is `"v1"`. Select **Machines** for per-node logs or **Live data & logs** for memory, disk and queued events. Live calls stop at the reply or deadline. The next call processes outstanding events in timestamp order, including any due during `sleep`. Changing the code, network, seed, event limit or machine count starts a fresh live world. Lab actions, manual queue edits and invariants stay in the lab.

**Limits and assumptions.** Each run supports 1–8 nodes, 256 scenario actions, 512 queued events and up to 2,000 processed events. Each payload has an 8 KiB limit and each node has 32 KiB for memory and disk together. The world has a 256 KB budget and retains up to 128 requests. Replay stops near 1.6 MB of snapshots. Reduce the workload if a trace is incomplete. The lab shares the isolated experiment runtime limits above. Load tests approximate one serial lane per custom machine with at least 0.25 ms of work per client call. Internal replication consumes simulated delay without separate CPU or network billing. The fictional monthly rates are $36 per machine and $0.025 per million calls.


## Unique ID generator

In **Sandbox**, open the project selector next to the flag and choose **Unique ID generator**. To start with an independent copy, enter a project name, choose **Unique ID generator** in the template list, and click **New project**. Reopen the editor with **ID lab** above the request console.

The [ByteByteGo design prompt](https://bytebytego.com/guides/unique-id-generator/) calls for compact, unique numeric IDs that roughly follow time. The lab measures uniqueness and ordering separately. A generator can satisfy one and fail the other.

### Design a 64-bit ID

![Editable bit fields, exact decimal IDs and the lifetime of a layout](id-layout.png)

1. Start with one reserved sign bit, 41 time bits, 5 region bits, 5 machine bits and 12 sequence bits. The layout has 1,024 distinct addresses. Each machine can issue 4,096 values during a 1 ms tick. These are encoding limits. CPU and storage can impose lower limits.
2. Change **Sequence** to 1 and click **Fill time bits**. The extra time bits extend the lifetime. With only two sequence values per tick, each worker now runs out after two IDs in the same millisecond. Try changing the tick length or the epoch and inspect the first unrepresentable instant.
3. Under **Machine logic**, leave four workers enabled and choose **Wrap sequence · unsafe**. Under **Load & verify**, set RPS to 20,000 and duration to 50 ms. Click **Compare designs**. The 1,000 arrivals produce only 400 distinct Snowflake IDs. Click either ID in the first duplicate pair to decode its timestamp, region, machine and sequence.
4. Change to **Wait for the next safe tick** and repeat. With the default 50 ms deadline the same run has zero repeats and 340 timeouts. Try more workers, more sequence bits or a different policy. The **Reject** template surfaces exhaustion immediately.

Use **Encode** and **Decode** for individual values. Choose unsigned and try `18446744073709551615`, the maximum unsigned 64-bit value. The ID crosses JSON boundaries as a decimal string so a JavaScript `Number` never rounds the bits.

### Test the machine logic

The JavaScript editor runs a synchronous generator in QuickJS. The same function runs inside the deployed JavaScript handler. Each call receives a zero-based `index`, numeric `region` and `machine`, a local `tick` relative to the epoch, a `BigInt` named `maxSequence`, and a per-worker JSON object named `state`. Store large integers in state as strings. A worker can save up to 8 KiB. Use `pack(tick, region, machine, sequence)` for bounds-checked encoding. Return a decimal string or `BigInt`. Use `waitUntil(t)` to charge a wait until local tick `t`.

Try the following experiments on the default layout.

| Fault | What to check |
| --- | --- |
| Copy worker 1's address onto worker 2 | Compare their first IDs. Independent counters with the same address and clock can collide. |
| Roll back clock 1 | Compare rejection, waiting and wrapping. Inspect the first failure, latency, and the affected worker. |
| Restart worker 1 | A restart near the midpoint can reuse a sequence in the current tick. Enable **Restore state after restart** and run again. |
| Take MySQL offline | Local IDs keep working. Workers can spend the rest of a reserved block before they need another SQL round trip. |

**Compare designs** starts each strategy from fresh state on the same uniformly spaced, round-robin arrivals, up to 100,000 per run. The local model assigns 0.05 ms plus virtual waits. Faults target only the indicated allocator. The verifier checks integer range, repeats, strictly increasing IDs per worker and order by request arrival. A smaller ID than any request older than **Order slack** counts as an inversion. A second check decodes the local generator's address and time fields independently of the player's code. A pass requires all checks, a valid ID for every request and a P99 within goal. P99 uses valid responses. Unique throughput includes the time to drain pending requests. **Export evidence** saves settings, code, measurements, sample events and first counterexamples.

### Find the MySQL bottleneck

![Comparison of per-ID SQL, block reservation and local IDs with the API scaling experiment](id-verification.png)

Expand **Does adding API machines help?** after a run. This experiment measures completions in the first healthy second, excluding the drain. With the default 0.5 ms row lock and 2 ms network round trip, a counter updated once per ID has a ceiling of 2,000 IDs/s. At 20,000 arrivals/s, one API worker and sixteen both complete 1,996 IDs in the first second. The remaining time at startup goes to network transit. With four workers and a block size of 100, the main comparison needs only 200 SQL calls for 20,000 IDs, but the independent ranges cause 11,100 ordering violations at 5 ms slack.

The SQL model queues updates on a single shared counter row. Network time is outside the lock. Requests may time out while queued, a lost reply can waste a committed range, and an interrupted write may never commit. See the [InnoDB counter example](https://dev.mysql.com/doc/refman/8.4/en/innodb-locking-reads.html). The simulated ceiling applies to this counter design. [InnoDB AUTO_INCREMENT](https://dev.mysql.com/doc/refman/8.4/en/innodb-auto-increment-handling.html) uses different locking modes.

### Use the selected design

Choose a strategy in the footer and click **Apply to API**. This saves the design and worker count. Send `POST /ids` with `{}` or repeat a batch. The starter handler returns `{ id: nextId() }`. The MySQL strategies use the connected `mysql` instance and its `id_counter` table. Inspect the high-water mark and API logs to see when a worker reserves a new range. Allocations run outside user transactions so a rollback cannot make an issued range available again. A disconnected counter cannot supply a new reservation.

The dedicated lab tests `nextId()`. Use **Tests** and the request console to check any surrounding endpoint logic. Manual requests run sequentially on the sandbox clock and use its normal service latency. The sandbox uses SQLite with a signed 64-bit counter and SQLite’s atomic `UPDATE … RETURNING` syntax. Changing the generator source, layout or time origin starts fresh local machine state. Resetting service data also clears reservations and the counter. Keep separate projects for experiments that use different ID namespaces. Passing a finite sample does not establish uniqueness across reconfigurations, prove correctness for all histories or predict production MySQL performance.


## Spanner lab

Choose **Sandbox → project menu → Spanner · Bank transfer**. The example has three accounts with 1,000 units each. It runs offline. **Tests** runs 15 checks on a separate copy, including aborts, ambiguous commits, failover, and conservation of the total balance.

### Send money and read an earlier balance

1. Send the default `POST /transfer` once. It moves 25 from account 1 to account 7001. Click the `spanner.commit` trace to inspect the participating splits, voting majority, commit timestamp, and timing.
2. Send `GET /balance` for account 1. The strong read returns 975. Immediately send `GET /balance/stale`. With 15,000 ms of staleness it returns the earlier 1,000. Advance the **virtual** clock by 60 seconds and repeat. Both now return 975. `GET /total` should always return 3,000.
3. Change the recipient to account 2 and compare commit traces. With the default key layout, accounts 1 and 2 share a split. The transfer to 7001 crosses splits and adds a prepare phase.

![Transfer request and transaction trace](spanner-transfer.png)

### Lose a region

Click Spanner on the canvas. Choose **nam3 + us-west1 RO**, set **Client region** to `us-west1`, and choose **Fail preferred region**. Watch the second read-write region take over. The two surviving read-write replicas and the witness supply three votes. The read-only replica can serve a sufficiently old snapshot locally. Click **Apply changes** to run API requests with this configuration.

Now disable the witness as well. Strong reads and writes fail without a majority. A historical read can still succeed if a surviving data replica can safely serve that timestamp. Choose **Restore replicas** and apply to resume. Try the same outage with **Regional**. Losing all three zones leaves no data replica.

![The Oregon read replica remains local while South Carolina leads after an outage](spanner-replication.png)

- **Compute & logs** changes the number of compute nodes independently of the replica set. One node represents 1,000 PU. Compare the monthly cost before applying. Prices, bandwidth, network delays, and election timing are game assumptions.
- **Data & logs** exposes the SQL console, schema, and current rows. Select **Service logs** to follow an election, snapshot, abort, rollback, or commit.
- In **Load & faults**, select the Spanner instance and schedule **Preferred region outage** or **Abort first commit**. Try repeated writes to one account. Extra compute cannot remove conflicts on the same key. The replay estimates lock queues from the sampled commits.
- In **Challenges**, replace a database with Spanner. Return `{key: req.slug, staleMs: 0}` in the URL shortener policy. Compare strong reads, stale reads, and a constant hot key. The challenge estimates freshness errors from the write rate. The sandbox reads actual historical values.

### Use Spanner in your own service

Choose **Services → Spanner** and connect it to an API. In **Edit logic**, choose **Spanner · Strong SQL read** for a generated JavaScript, Python, or Java handler. Each instance gets the project's sample table plus `Accounts` and `Receipts`. You can also connect Redis to Spanner as the origin for `getOrLoad`. Cached values obey the cache's TTL independently of Spanner's read consistency.

```js
const sql = "SELECT balance FROM Accounts WHERE id = ?";
const current = spanner.query(sql, [req.id]);
const earlier = spanner.query(sql, [req.id], 15000);
return { current, earlier };
```

- `query` returns one row or null. `all` returns up to 500 rows. The optional third argument specifies exact staleness in virtual milliseconds. `readAt(sql, params, timestampMs)` reads one row at an absolute virtual timestamp, including a version committed at that timestamp.
- `run` executes a single DML or schema statement. `begin`, `commit`, and `rollback` control a transaction on that instance. Reads inside it see prior writes. Unfinished transactions roll back at request end. A write commit returns `commitTs`, `splits`, and `twoPhase`.
- In a scenario, `"impair":{"service":"spanner","kind":"abort"}` aborts the first write commit of the request. Retry the **whole transaction**. An `ack` fault loses the reply **after** the commit. Try sending `{"from":1,"to":7001,"amount":25,"requestId":"demo-42"}` twice. The transfer handler records a receipt inside the transaction and rejects conflicting reuse of the same ID. The `region` fault takes the preferred region offline for the affected step.

### Model and references

The [Spanner paper](https://research.google/pubs/spanner-googles-globally-distributed-database/), [read and write paths](https://docs.cloud.google.com/spanner/docs/whitepapers/life-of-reads-and-writes), and [TrueTime overview](https://docs.cloud.google.com/spanner/docs/true-time-external-consistency) inform the commit model. The simulator overlaps commit wait with the last consensus round, adds a prepare round for multi-split transactions, and orders versions on the virtual clock. Acknowledged writes are visible to subsequent strong reads.

The three presets use [Spanner replica roles](https://docs.cloud.google.com/spanner/docs/replication) and [instance layouts](https://docs.cloud.google.com/spanner/docs/instance-configurations). The game models one representative leader placement across the splits. Each split in the real service can have its own leader. Review [compute capacity](https://docs.cloud.google.com/spanner/docs/compute-capacity), [key design](https://docs.cloud.google.com/spanner/docs/schema-design), and [transaction retry behavior](https://docs.cloud.google.com/spanner/docs/transactions) for production details.

**Simulation limits.** SQLite supplies the local SQL dialect, constraints, and atomic updates. Requests execute sequentially. The game estimates replication, contention, safe times, and election delays. It does not run independent Paxos processes, a real TrueTime clock, concurrent lock management, or the GoogleSQL optimizer. The eight representative ranges use the last bound SQL parameter as a key hint. Unbound SQL conservatively touches all ranges. Changing the key layout changes the routing model immediately. It does not rewrite table DDL or simulate automatic split movement. Each instance retains up to ten earlier database images within a 550,000-character encoded history budget. Expired snapshots return `OUT_OF_RANGE`. All project state still shares the 2 MB sandbox limit.


## Servers and traces

Click a component to see its servers. Select one to filter its logs. The URL shortener starts with three API machines and uses round robin by default. Add a [load balancer](#load-balancer) to change the policy. **Send request** in the server view executes the current payload and repeat count, so it can write data. The view selects the server that handled the final request. Try a batch of ten and inspect how work was distributed.

Use **Build cluster** to edit individual machines in a configured cluster. For services with a simple server count, change the count with **−**, **+**, or the selector and apply. Most components support 1–16 servers. etcd supports 3, 5, or 7 members. Scaling preserves per-server capacity. The component shares code and data across its servers. Changes persist and can be undone. Adding machines can redistribute keys, but a single hot key can still overload one machine.

[Server management](fleet.png) · [Service logs](service-logs.png) · [Request and response paths](duplex.png)

### Partition Redis keys

In **Sandbox → URL shortener**, click the red Redis component, then choose **Partitioning**. You can try a strategy before sending any requests. **192 sample keys** uses the example dataset. **Stored keys** uses unexpired entries in this Redis instance. During a replay or challenge, **Observed keys** comes from the selected time window. The bars count distinct keys. A single popular key can still overload a server with very few keys.

1. Select **Consistent hashing**, choose **4** servers, leave **128** virtual nodes per server, and click **Apply routing**.
2. Reopen **Partitioning**, choose **192 sample keys**, and change the server count to **5**. Enter `url:s2641` in **Locate a key**. It moves from M01 to M05. **Inspect keys → Moved keys only** shows all 42 keys that would change owners.
3. To compare strategies, first apply **Hash modulo** with **4** servers. Then preview **5** without changing the strategy. Now 162 of the same 192 keys would move. The comparison always starts from the applied configuration.
4. Run **Load & faults** and open Redis in the replay. Select a server to inspect its load, queue, and hot keys. Changing routing during a replay reruns the test.

![Redis routing preview for a resize from four to five servers](redis-partitioning.png)

| Strategy | How a server is selected |
| --- | --- |
| Hash modulo | `hash(key) % shards`. Existing projects start here. |
| Consistent hashing | Each server gets 1–256 virtual nodes. The next node clockwise owns the key. |
| Redis Cluster slots | [Redis slot hashing](https://redis.io/docs/latest/operate/oss_and_stack/reference/cluster-spec/) with 16,384 slots. `cart:{42}:items` and `user:{42}` both use slot 8000. With four servers, `[4096,8192,12288]` starts M02, M03, and M04 at those slots. |
| Key ranges | Supply ascending strings as a JSON array. With three servers and `["m","z"]`, `m` belongs to M02 and `z` to M03. String order applies, including to numeric suffixes. |
| Custom rule | Use restricted JavaScript with `key`, `prefix` (before the first colon), `tag` (hash tag or full key), `slot`, `shards`, and `hash()`. Return a zero-based integer. |

Try a custom rule that places all URL entries on M01 and spreads other keys across the cluster.

```js
if (prefix === "url") return 0;
return hash(key) % shards;
```

The editor checks the probe and preview keys before applying. If a later key produces an invalid result, the simulator falls back to hash modulo and records a routing warning in the manual service log. Ownership determines request logs, simulated queues, and load. The **Data & logs** table shows the current owner. The component keeps one logical store with shared eviction limits. Reassignment is instantaneous and preserves values and TTLs. In a configured cluster, the partition editor maps keys to shards. Use **Build cluster** to assign roles, simulate offline machines or promote a replica manually.


### Follow a hot key

1. In the default URL shortener, choose **Hot key drill**. The game sends 9,000 RPS to an isolated copy using the saved input. A connected Redis GET is prewarmed. The first connected Redis is isolated during seconds 1–4 and recovers at second 5.
2. Pause at **3s** and select the red database. The default short code concentrates work on MySQL M01. Compare load, reads, writes, queueing, and errors. Select a hot key to inspect the input and trace. Jump to **5s** to see recovery.
3. Click **Users** for per-client failure rates, failure streaks, and churn. Scale a server during replay to rerun the test and compare the same second.

Blue and orange parcels represent reads and writes. Green envelopes carry replies. Red envelopes indicate error responses. Lost packets, timeouts, and missing acknowledgments produce no reply on the affected hop. An API can still send a fallback response. The animation samples traffic and shows at most the last eight requests in a manual batch. Use the panel for counts.

[Replay with client churn](conveyor.png) · [Hot keys by server](machines.png)

### Logs and model assumptions

- Filter by severity, key, SQL, or request ID. Select a request ID to follow an operation across services in virtual-time order. API logs include input, console output, status, and errors. Service logs include calls, hits, results, expiry, eviction, rollbacks, manual SQL, and outages.
- Each instance keeps 250 recent entries in memory. Long values are truncated. Reloading or resetting clears logs. Isolated tests show their own traces. Challenge logs are per-second summaries of deployed nodes and clear on level changes.
- Gray means idle or offline. Green means healthy. Yellow indicates a failure, at least 75% load, or more than 50 ms average queueing. Red indicates at least 20% failures, at least 95% load, or a hotspot. A machine at 65% load or above also counts as hot if its load reaches 1.8 times the cluster mean. Demand can exceed 100%.
- Challenge SQL partitions map to simulated machines. Sandbox SQL defaults to four independent queues, each with a quarter of the reference pool. Routing hashes the business key, falling back to the last bound SQL value, `key`, `id`, or `table`. Data remains in one SQLite database per component. The simulator does not derive arbitrary SQL execution plans.
- Each client group starts with 1,000 users. After three consecutive windows at or above 20% failure, each affected window loses `round(active × failure rate × 0.10)` users. Recovery stops further losses. Lost users stay gone for the run.
- Challenges distribute normal traffic among Web, iOS, Android, and Desktop. Bot traffic does not count toward churn. Losses reduce the next second's demand. Sandbox clients use `client_id`, `clientId`, `client_key`, or `tenant_id`, then Web. Manual sends count 429 and 5xx responses per batch. Replay counts failures and timeouts per second and holds offered load constant. Seeking does not deduct users twice.


## Load tests and faults

In **Load & faults**, choose an endpoint and load profile. Try a Redis network partition from 2s to 4s and add a MySQL slowdown from 3s to 5s. Select the 3s bar to inspect the overlap. Compare queue time, database calls, errors, and timeouts. Pin the baseline, change the connection pool or handler, and run again. Baselines and detailed replay are session-only.

- Choose uniform access, hot keys, bursts, cold cache, mixed reads and writes, or repeated inputs. For custom key distributions, supply a JSON array. With one input, the sampler rotates the dataset's business key. Cold-cache runs clear Redis and CDN data in the isolated copy every second, even if it stores application data.
- Schedule up to five events. Start times are inclusive and recovery times exclusive. Options include network partitions, 180 ms extra latency, intermittent packet loss, lost write acknowledgments, cache flushes, and duplicate delivery. A flush runs once at the start of the event. Duplication repeats an adjacent request.
- A standard run executes 36 sequential handler samples in an isolated copy, recording calls, results, and bytes. It replays those paths across six simulated seconds with up to 1,200 weighted arrivals per second. Each API call costs 0.55 ms plus service, network, and queueing time. API, SQL, and Redis settings assume three, four, and one server respectively.
- Ordinary success means a 2xx or 3xx response within the timeout. Interview scoring also checks the expected result. Latency includes errors and timeouts. The replay weights calls for load calculations without repeating each write or running concurrent transactions. Use it to compare designs under common assumptions. Validate production sizing and concurrency separately.

[Load test and fault replay](workload.png)

## Cost and reliability

Open **Cost** in the header and choose **Pin estimate**. Add an API server, then compare that with adding a Redis cluster. The server panel previews the monthly change before you apply it. The budget triggers a warning and never blocks deployment.

The calculator uses illustrative USD rates. It bills provisioned servers and cluster management fees for the whole month, including idle, offline, and unconnected components. You set storage in GB. The model charges for operations, including failed attempts, and data transfer over active hours. Defaults are 100 GB and 730 hours per month. Adjust rates, budget, and traffic assumptions in the cost panel.

| Mode | Traffic estimate |
| --- | --- |
| Manual requests | Latest batch extrapolated at your chosen RPS |
| Load test | Average weighted demand over six seconds |
| Challenge | Current second of demand and storage-layer throughput |

After a design change the panel flags reused traffic samples. Repeat the test to refresh them. A short outage projected across a month can exaggerate costs. Compare scenarios at the same traffic level.

[Monthly cost breakdown](billing.png) · [Fault drill comparison](incident.png)

### Cache-aside and read-through

In **Cost → Fault drills**, choose **Create read-through example**. This opens a separate project. Send GET twice. On the first request the cache fetches a record from MySQL and fills Redis before replying to the API. The second request needs no SQL. Send PUT and try GET again to observe invalidation.

| Strategy | Who loads the missing value? |
| --- | --- |
| Cache-aside | API code calls Redis, queries SQL on a miss, then writes Redis. The default template can fall back to SQL when Redis is unavailable. |
| Read-through | The simulated cache layer follows the Redis → MySQL connection. The API only needs Redis for this read. Direct SQL writes still need an API → MySQL connection. |

In your own GET endpoint, choose the read-through template. Saving links the only available MySQL or Spanner database automatically. With multiple databases, connect Redis to one chosen origin first. Ordinary `get` never queries SQL.

```js
const key = "url:" + req.slug;
const value = await redis.getOrLoad(key, req.slug, "slug", "target_url", 60, 10, 2);
if (value === null) return notFound();
return value;
```

`getOrLoad` is a sandbox helper. Its arguments are the cache key, lookup value, lookup column, result column (or `*`), positive TTL, negative TTL, and breaker cooldown. Times are in virtual seconds. A missing result can be cached. Query errors never populate the cache. Two consecutive origin errors open the breaker. After cooldown, the next miss retries the origin. Set either protection to zero to disable it.

Compare a warm cache, repeated nonexistent keys, a cache flush during a DB partition, simultaneous expiry with slow SQL, and a fourfold burst on a cold cache. The missing-key drill treats a timely 404 as a correct response. Unmodified read-through templates also run a control with negative caching and the breaker disabled. Compare SQL calls, P95, success, and monthly cost. Inspect the replay at 2s before scaling.

[Read-through request path](read-through.png)

## Challenges

The three challenges use their own saved designs and a throughput model independent of sandbox handlers. In **URL shortener**, open **Metrics**, select the creation peak, and inspect the busiest partition. Select a partition to filter records, then click a row's RPS to trace its path.

1. In **Component code**, compare tenant routing, hashing the business key, and forcing all traffic onto one shard. Reads only have the slug. Tenant routing forces a broadcast.
2. In **Schema**, index `slug`. Compare read cost with index maintenance. Reverse a composite index to test the leading-column rule.
3. Select the API, project only the needed fields, and coalesce requests for the same slug. Watch transfer volume and API load.
4. Compare the draft and deployed design across all three scenarios. Deploy changes before starting. Closing the workbench discards undeployed edits. Wiring and component changes apply immediately and support undo.

[Dashboard](dashboard.png) · [Before and after comparison](benchmark.png) · [Service palette](services.png)

### Policy reference

Nodes of the same type share baseline capacity. Scale servers inside the component. Click a connection to insert a component or disconnect it. Replacing a compatible node preserves its position and wiring and installs the chosen service's default policy. Undo restores the previous design.

| Component | Example return value | Trade-off |
| --- | --- | --- |
| API | `{project: true, windowMs: 4}` | Projection saves bytes and serialization. Coalescing adds wait time to save downstream work. |
| Database | `hash(req.slug) % shards` | Routing determines skew and fan-out. A shard handles at most 2,600 work units/s within the shared capacity. |
| Cache or CDN | `{key: req.slug, ttl: 30}` | Wrong keys and stale reads count as failures. |
| Rate limiter | `req.rate > 40 ? 2 : 24` | Balance blocking bots against rejecting legitimate clients. |
| Load balancer | `hash(req.id) % targets` | The return value is a zero-based index in outgoing connection order. |
| Queue | `{batch: 32, wait: 10}` | Batching saves write work. Wait is in milliseconds. Arrival rate limits batch size. |

Challenge policies in JavaScript, Python, and Java compile to the same restricted expressions. They share numeric and hashing behavior. Use local variables, if/else, return, conditionals, arithmetic, logic, bit operations, structured results, and `hash`, `min`, `max`, `abs`, `floor`, `ceil`, and `round`. Policies cannot run loops, arbitrary functions, or browser and network calls.

Partition functions can use `shards` and row fields. Other components have request fields, `req.rate`, `req.write`, `targets`, `rps`, `wave`, `writes`, and `event`. The three lookup keys are `slug`, `client_key`, and `order_no`.

The schema editor accepts one business table, an inline `PRIMARY KEY`, and multiple `CREATE INDEX` statements. Keep the business columns. Change widths, types, primary key, and composite indexes. Validation checks sample values and primary-key uniqueness. Equality lookups use an index when the lookup column comes first. Including the returned column can cover a projected query.

### Service experiments

| Service | Experiment | Model and references |
| --- | --- | --- |
| Redis | Set the capacity to 16 keys and compare LFU with LRU. | LFU ranks this second's frequency. LRU approximates recency with deterministic sampling. [Eviction policies](https://redis.io/docs/latest/develop/reference/eviction/) |
| MySQL | Compare buffer pools, primary key widths, and covering indexes. | The model adds secondary-index key bytes, page costs, and row lookups. [InnoDB indexes](https://dev.mysql.com/doc/refman/8.4/en/innodb-index-types.html) |
| Kafka | Route by tenant or business key and compare hot partitions. | Writes model partitioning, batching, and acknowledgments. Reads bypass Kafka. Challenges omit durable offsets and replica loss. [Producer configuration](https://kafka.apache.org/41/configuration/producer-configs/) |
| etcd | Take one and then two members of a three-node cluster offline. Compare local and quorum reads. | Majority availability and stale-read probabilities approximate behavior. [API guarantees](https://etcd.io/docs/v3.6/learning/api_guarantees/) |
| S3 | Spread keys across prefixes. | The first path segment groups load. Autoscaling is simplified. [S3 performance](https://docs.aws.amazon.com/AmazonS3/latest/userguide/optimizing-performance.html) |
| CDN | Tune TTL and edge-region count ahead of the API. | Regions affect network delay and the spread of hot keys. |

To model a catalog dependency, replace the database with S3 and connect etcd as the S3 catalog. Each object access adds a metadata operation. Inspect the row trace to compare both costs. This path models the dependency without implementing atomic snapshot publication.

### What the score measures

Each level uses 192 deterministic synthetic records and weighted cohorts of reads, writes, and bots. A scenario runs for 20 seconds with an incident during seconds 7–12. The model recalculates contention, cache hits, expiry, batching, and latency each second. Query plans, index costs, row widths, and queueing are approximations. The challenge does not persist individual writes, maintain queue backlogs across seconds, or run real database processes. Reading non-lookup fields in a partition policy conservatively triggers broadcast reads.

Success counts normal requests. P95 weights successful requests. The score uses the average of the 20 per-second readings. Link and sale challenges also require write success. The limiter checks bot blocking. After passing, higher success and lower latency improve the score. Preview charts start with illustrative history. Live measurements replace it each second. Traffic sliders affect preview only. Comparison tests use the level's official scenarios.

## Interviews

Choose **Interviews → URL shortener** and start with free practice. Each attempt creates a project with starter routes, inputs, and connections. Implement the handlers and change the topology as needed. Grading matches method and path.

1. **Clarify** the requirements. Ask “How many writes per day?” or “What if Redis goes down?” The local interviewer matches keywords to five topics. You can select a topic directly.
2. **Estimate capacity** with numbers or formulas. For example, enter `10000000 * (100 + 1) * 4 / 86400` for the URL shortener's peak QPS. Estimates within 10% earn credit.
3. **Build & test** the endpoints. The sample run checks the first three steps. Expand failures for expected values and traces. Return to the canvas to edit wiring or inspect logs. Select the interview title to resume. Free practice can create a separate copy with a JavaScript reference solution.
4. **Compare peak tests.** Testing your estimate uses your traffic and resource assumptions. The grading preview uses the exercise's peak and standard successful path. KV and snapshot cases seed an initial version. Resource edits in the load-test dialog apply to that run. Set grading resources in the capacity tab.
5. **Discuss trade-offs.** Record assumptions, answer the multiple-choice question, and submit. The role determines the follow-up. Open-ended notes are for human review.
6. **Review** the report. Copy the full suite into the test editor for replay. Existing tests change only when you save steps. Practice again with your current design to compare scores. The question bank summarizes the latest independent attempt per exercise, excluding reference copies.

| Exercise | Checks | Main requirements |
| --- | ---: | --- |
| URL shortener | 9 | Creates, overwrites, cache consistency, and fallback |
| API rate limiter | 12 | Tenant isolation, 60-second windows, fail-closed behavior |
| Flash sale | 11 | Stock conservation, retries, and sold-out behavior |
| Notification deduplication | 7 | Kafka records and lost acknowledgments |
| Versioned KV | 9 | Conditional updates, conflicts, and partition recovery |
| Snapshot catalog | 7 | Independent versions, stale bases, and object store outages |

Timed attempts last 15, 30, 45, or 60 real minutes. Reloading, closing the page, and switching projects do not stop the clock. At expiry the game grades the saved handlers. If you left the project, it grades them when you return. Timed practice hides hints and reference code. All checks are local, so use this for self-assessment or paired practice.

The 100 points cover requirements (10), capacity (15), correctness (35), recovery (15), peak quality (15), and trade-offs (10). A broken critical invariant caps the score at 59. The success and latency targets are evaluated separately. Review exports contain notes, code, and detailed cases. Check them before sharing.

[Question bank](interview.png) · [Scored review](review.png)

## Replica lab

Try **Stale read**. Isolate C, have A write v1 with two acknowledgments, then read v0 from C with one vote. Move through the timeline to locate the acknowledged write and subsequent stale read. Try a majority read, then recovery and read repair. Pause after starting a request to interleave operations, network partitions, crashes, restarts, or disk loss.

The checker starts from v0 and searches for a legal ordering of up to 12 single-key operations consistent with real time. Timed-out writes may have taken effect. Timed-out reads do not count as successful reads. Finding one valid ordering only establishes linearizability for that history. The lab uses global version numbers and fixed message delays.

**Create KV project** generates editable JavaScript that calls three Redis instances sequentially. It carries over W, R, and repair settings. It does not copy in-flight events. Replay the scenario tests. W=2 and R=1 can return a stale value in step three. W=2 and R=2 can see the newer value in this scenario. The generated project assumes a single writer and a virtual clock.

Save a named shared module in the editor to reuse code across projects. Reusing the name adds a version. Append the module to another project in the same language, verify client aliases, resolve naming conflicts, and save. Imported copies are independent.

[Stale read](replica-lab.png) · [Quorum read](quorum.png)

## Development

Use Node.js 22 or newer. The repository includes the offline dependencies. No package install is required for the normal build.

```sh
node --test
node build.js
```

Edit the source files, then regenerate `StackRush.html` before committing. Open `index.html` to test the source version. Browser storage can be separate for the two file paths.

| Area | Files |
| --- | --- |
| Canvas, challenges, and sprites | `app.js`, `engine.js`, `policy.js`, `lab.js`, `art.js` |
| Sandbox load balancing, traffic preview and routing controls | `balancer.js`, `balancerui.js` |
| Endpoints, test scenarios, service state, and logs | `prototype.js`, `sandbox.js`, `journal.js`, `languages.js` |
| Endpoint language drafts and built-in implementations | `endpointlang.js`, `cachelab.js`, `machinehandlers.js`, `replicahandlers.js`, `ledgerlang.js`, `interviewlang.js` |
| Shared workloads, assertions and multi-design reports | `workbench.js`, `trials.js`, `experiment.js`, `comparison.js` |
| Cache comparisons, machine resources and protocol costs | `cachelab.js`, `hardware.js`, `hardwareui.js`, `workload.js` |
| Signal circuits, puzzles, pixel art and Redis starters | `signals.js`, `circuits.js`, `switchboard.js`, `bits.js`, `redisplay.js` |
| Custom service runtime, node editor and replay | `protocol.js`, `custom.js`, `protocolui.js`, `replay.js` |
| ID layout, generator, SQL contention and verification | `idcodec.js`, `idmachine.js`, `ticket.js`, `idaudit.js`, `idreport.js`, `idlab.js` |
| Spanner model, configuration, and transaction execution | `spanner.js`, `geography.js`, `sandbox.js` |
| Machine assembly, placement and failover | `cluster.js`, `machines.js` |
| Redis placement and partition editor | `redis.js`, `partition.js` |
| Load, client churn, traffic animation, and server views | `workload.js`, `traffic.js`, `conveyor.js`, `fleet.js` |
| Estimates and fault drills | `billing.js`, `economy.js` |
| Interviews and replicated KV experiments | `practice.js`, `arena.js`, `replicas.js` |
| Interface translations | `messages.js`, `locale.js` |

Translation rows use English, Simplified Chinese, and Japanese in that order. Keep keys stable. The static shell in `index.html` uses the English page labels. Dynamic views and worker messages use the selected dictionary. Keep request fields, status codes, route names, and other protocol values independent of the display language.

The parser uses Acorn 8.14.1 under the [MIT license](acorn.LICENSE). `grammars.js` bundles Skulpt and Lezer. `runtime.js` bundles QuickJS and sql.js WebAssembly. The bundles include their respective license notices.

Only when updating the runtime bundles, install the pinned dependencies and rebuild them.

```sh
npm install --no-save --no-package-lock quickjs-emscripten-core@0.32.0 @jitl/quickjs-singlefile-cjs-release-sync@0.32.0 sql.js@1.17.0 esbuild@0.28.2 skulpt@1.2.0 @lezer/java@1.2.4 @lezer/python@1.1.22
node bundle-runtime.cjs
node bundle-languages.cjs
node build.js
```
