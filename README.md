# StackRush

Design a service, send real requests through your handler, and see what fails under simulated load. StackRush is an offline, browser-based game for learning system design and rehearsing interviews.

**[Download the standalone game](https://github.com/locke613/StackRush/raw/refs/heads/main/StackRush.html)** and open `StackRush.html` in Chrome. From a checkout, you can also open `index.html` directly. Both versions run without a server, package installation, cloud account, or network connection.

Choose **English**, **Simplified Chinese**, or **Japanese** in the header. English is the default. Language selection is independent of the language you use to write code. Switching the interface language reloads the page, preserves saved projects, and clears temporary logs and replays. Save your changes first.

![The URL shortener with an API server connected to Redis and MySQL](preview.png)

| Start here | What to try |
| --- | --- |
| [Sandbox](#sandbox) | Write an endpoint in JavaScript, Python, or Java. Inspect each service call and its side effects. |
| [Servers and traces](#servers-and-traces) | [Partition Redis keys](#partition-redis-keys). Follow a hot key from a slow request to one overloaded shard. |
| [Load tests and faults](#load-tests-and-faults) | Partition Redis, slow down MySQL, and compare queueing and tail latency. |
| [Cost and reliability](#cost-and-reliability) | Compare monthly costs and replay a cache failure with and without protection. |
| [Challenges](#challenges) | Tune a URL shortener, rate limiter, or flash sale under changing traffic. |
| [Interviews](#interviews) | Clarify requirements, estimate capacity, implement a design, and review the results. |
| [Replica lab](#replica-lab) | Reproduce a stale read and test whether a single-key history is linearizable. |
| [Development](#development) | Run the tests, update translations, and rebuild the standalone game. |

## Sandbox

### Your first three minutes

1. In **URL shortener**, send the default GET twice. The first trace shows `redis.get`, `mysql.query`, and `redis.set`. The second only needs `redis.get`. Select a call to inspect its arguments, result, and duration.
2. Select Redis and open **Data & logs**. Inspect the value, data type, and remaining TTL of `url:s255s`. Advance the clock by 60 seconds and send GET again. Watch the expired entry reload. Take Redis offline to exercise the fallback path.
3. Switch to PUT, send an update, and repeat GET. Inspect the updated MySQL row, schema, and indexes. The SQL console accepts one query, DDL statement, or write at a time. Writes change this project's local database.
4. Open **Edit logic**. Change the key prefix, cached value, TTL, or fallback behavior. Try `Cache the full row by slug for 10 minutes, prefix v2:` in the rule form. Review the generated code and choose **Save & send**. Changing the value type leaves old entries in place. Use a new prefix, remove the old keys, or advance time.
5. Open **Tests** and run the seven default checks. Expand failures to compare expected and actual results. You can edit and save the test steps to match your own contract.

[Endpoint editor](prototype-editor.png) · [Python editor](python-editor.png)

### Connections and handlers

Connect users to an API, then connect that API to the services its code calls. Clicking a component adds it to the active API. Dragging it onto empty space lets you wire it manually. Each service instance has separate storage. You can select an instance in a template or route requests across several instances in code. Click a connected service in the editor to see its variable name and methods.

A connection gives an API access to a client. Calls in the handler determine what travels over the connection. Use **+** next to the endpoint selector to create a route. Its method and path identify it inside the sandbox. There is no HTTP listener. Supply path parameters in the JSON payload. An object sends one request. An array or a repeat count runs a sequential batch. The console shows the last result and retains up to 100 requests in memory.

Templates generate editable code. Once you edit it manually, form changes leave your code intact until you choose **Replace code with template**. The optional text form uses local keyword rules to infer templates, fields, prefixes, durations, and limits. Review the result before running it.

Try this input with `Store profile in Redis by userId for 1 minute, prefix profile:`. The expected Redis key is `profile:17` with a JSON object as its value.

```json
{"userId":17,"profile":{"name":"Tom"}}
```

Try `Rate limit by userId to 2 requests per 10 seconds` to observe 429 responses and window expiry.

### Handler languages

Choose a programming language above the code editor. Saving preserves separate hand-written variants for each endpoint and language. Switching to a language without a draft generates a template. The game runs the last saved variant of each endpoint. Different endpoints in one project can use different languages.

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
| Redis | `get`, `getOrLoad`, `set`, `del`, `incr`, `expire`, hashes, and sorted sets. Store JSON with `set(key, value, {ttl: 60, nx: true})`. TTLs use seconds. Misses return null. Choose LFU or LRU eviction. |
| MySQL | SQLite via sql.js. Use `?` placeholders and a parameter array. `query` returns one row or null, `all` returns an array, and `run` returns a changes object. Use `begin`, `commit`, and `rollback`. Open transactions roll back at the end of a request. |
| Kafka | `produce(topic, value, key)` appends to a topic and returns a zero-based offset. Read with `consume(topic, offset, limit)`. Consumer groups and replica synchronization are outside the model. |
| etcd | `get`, `put`, `delete`, and `compareAndSwap(key, expected, next)`. Missing keys use null. Conditional updates compare JSON serialization. Calls fail without a majority. |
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

JavaScript and Java requests have 16 MiB and about 280 ms of execution time. Python has 40 MiB and about 850 ms including interpreter startup. Limits include 150 host calls per request, 50 requests and 800 trace entries per batch, 64 KiB per stored item, and 2 MB for serialized project state. The worker times out after 6 seconds, or 18 seconds with Python. Handlers have no browser DOM or network access. A later error does not undo completed service writes. Use explicit SQL transactions where atomicity matters.

## Servers and traces

Click a component to see its servers. Select one to filter its logs. API servers start with three machines and use round robin. **Send request** in the server view executes the current payload and repeat count, so it can write data. The view selects the server that handled the final request. Try a batch of ten and inspect how work was distributed.

Change the count with **−**, **+**, or the selector and apply. Most components support 1–16 servers. etcd supports 3, 5, or 7 members. Scaling preserves per-server capacity. The component shares code and data across its servers. Changes persist and can be undone. Adding machines can redistribute keys, but a single hot key can still overload one machine.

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

The editor checks the probe and preview keys before applying. If a later key produces an invalid result, the simulator falls back to hash modulo and records a routing warning in the manual service log. Ownership determines request logs, simulated queues, and load. The **Data & logs** table shows the current owner. The component keeps one logical store with shared eviction limits. Reassignment is instantaneous and preserves values and TTLs. The simulator does not model migration traffic, independent replicas, or Redis Cluster failover.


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

In your own GET endpoint, choose the read-through template. Saving links the only available database automatically. With multiple databases, connect Redis to one chosen origin first. Ordinary `get` never queries SQL.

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
| Endpoints, test scenarios, service state, and logs | `prototype.js`, `sandbox.js`, `journal.js`, `languages.js` |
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
