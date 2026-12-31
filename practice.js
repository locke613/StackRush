'use strict';
if (typeof module !== 'undefined') var ui = require('./messages').messagesFor('zh');
// Each exercise has an observable contract. Architecture choices remain open.
const exercises = [
  {
    title: ui.urlShortener,
    art: 'mysql',
    domain: 0,
    tier: ui.beginner,
    brief: ui.createUpdateAndResolveShortLinks,
    scale: [10000000, 100, 4, 500, 5, 3],
    target: 100,
    contract: ui.getLinksSlugReturnsTheTarget,
    data: ui.popularShortCodesContributeAbout80,
    failure: ui.correctlyReadCommittedLinksEvenIf,
    trade: [
      ui.theDatabaseWriteSucceedsButCache,
      [ui.extendTtlOnly, ui.coordinateReadsAndWritesViaVersion, ui.addReadOnlyReplicasToDb],
      1,
      ui.invalidationCanFailTooConsiderRetries,
    ],
    change: ui.aPopularLinkChangesRepeatedlyAs,
    routes: [
      ['GET', '/links/:slug', { slug: 's255s' }],
      ['PUT', '/links/:slug', { slug: 'launch', target_url: 'https://example.org/start' }],
    ],
    services: ['redis', 'mysql'],
  },
  {
    title: ui.apiRateLimiter,
    art: 'redis',
    domain: 1,
    tier: ui.beginner,
    brief: ui.limitTheRequestRateOfEach,
    scale: [40000000, 0, 5, 120, 1, 2],
    target: 50,
    contract: ui.postCheckInputClientKeyEach,
    data: ui.eachTenantSQuotaIsIndependent,
    failure: ui.inCaseOfRedisFailureAdopt,
    trade: [
      ui.howCanSeveralApiServersCheck,
      [ui.countAndSetExpirationTimeWithin, ui.getThenSet, ui.fiveAllowedPerServer],
      0,
      ui.anAtomicBoundaryIsRequiredBetween,
    ],
    change: ui.twoRegionsShareAQuotaOne,
    routes: [['POST', '/check', { client_key: 'client-A' }]],
    services: ['redis'],
  },
  {
    title: ui.flashSale2,
    art: 'db',
    domain: 2,
    tier: ui.intermediate,
    brief: ui.preventOversellingAndKeepRetriesFrom,
    scale: [2000000, 12, 20, 1200, 3, 3],
    target: 150,
    contract: ui.postReserveWithOrderNoEach,
    data: ui.onlyOneSkuOrderIdIs,
    failure: ui.onMysqlUnavailabilityDoNotFalsely,
    trade: [
      ui.whichApproachPreventsDuplicateOrdersAnd,
      [
        ui.checkStockBeforeAsyncDeduction,
        ui.disableButtonOnFrontendOnly,
        ui.uniqueOrderConstraintAndConditionalDeduction,
      ],
      2,
      ui.idempotencyKeysHandleDuplicatesConditionalWrites,
    ],
    change: ui.paymentCallbacksMayArriveRepeatedlyAnd,
    routes: [
      ['POST', '/reserve', { order_no: 'O-01' }],
      ['GET', '/stock', {}],
    ],
    services: ['mysql', 'redis'],
  },
  {
    title: ui.notificationDeduplication,
    art: 'kafka',
    domain: 0,
    tier: ui.intermediate,
    brief: ui.reliablyDeliverNotificationEventsToA,
    scale: [20000000, 1, 6, 600, 1, 3],
    target: 120,
    contract: ui.postNotifyWithIdAndText,
    data: ui.eachIdShouldBeDeliveredExactly,
    failure: ui.return503WhenKafkaIsUnavailable,
    trade: [
      ui.aPublishSucceededButTheProducer,
      [ui.changeEventId, ui.stableEventIdsAndConsumerSide, ui.ignoreFailures],
      1,
      ui.theSenderMayNotDistinguishBetween,
    ],
    change: ui.multipleConsumersProcessedNotificationsForThe,
    routes: [['POST', '/notify', { id: 'msg-1', text: 'Hello' }]],
    services: ['kafka', 'redis'],
  },
  {
    title: ui.versionedKv,
    art: 'etcd',
    domain: 0,
    tier: ui.advanced,
    brief: ui.buildALightweightConfigCenterSupporting,
    scale: [500000, 30, 8, 1024, 1, 3],
    target: 80,
    contract: ui.putKvSendsKeyExpectedAnd,
    data: ui.keysAreIsolatedTheLastSuccessful,
    failure: ui.withEtcdIsolationUncommittedWritesCannot,
    trade: [
      ui.inStandardTwoPhaseReadsWrites,
      [ui.useAtomicCasToVerifyThe, ui.readTheNearestReplica, ui.retrySetOnClient],
      0,
      ui.readWriteSplittingLeavesARace,
    ],
    change: ui.clientWriteSucceedsButAckIs,
    routes: [
      ['PUT', '/kv', { key: 'color', expected: null, next: 'blue' }],
      ['GET', '/kv', { key: 'color' }],
    ],
    services: ['etcd'],
  },
  {
    title: ui.snapshotCatalog,
    art: 's3',
    domain: 0,
    tier: ui.advanced,
    brief: ui.implementSnapshotPublishingWithConflictDetection,
    scale: [100000, 20, 12, 65000, 2, 3],
    target: 200,
    contract: ui.putSnapshotTakesTableIdBase,
    data: ui.eachVersionUsesIndependentObjectsFailed,
    failure: ui.whenS3IsolationIsEnabledVersions,
    trade: [
      ui.allConcurrentWritersAreBasedOn,
      [ui.overwriteSameNamedObjects, ui.selectByLocalTime, ui.afterWritingToAnIndependentObject],
      2,
      ui.combiningConditionalCommitsWithIndependentObjects,
    ],
    change: ui.aCommitWritesAFileAnd,
    routes: [
      ['PUT', '/snapshot', { table: 'sales', base: null, id: 'v1', rows: [{ n: 1 }] }],
      ['GET', '/snapshot', { table: 'sales' }],
    ],
    services: ['s3', 'etcd'],
  },
];
function interviewCases(id, d, salt) {
  const cases = [];
  const add = (name, r, input, status, body, options = {}) =>
    cases.push({ name, r, input, status, body, ...options });
  const fault = { fault: true, group: ui.resilience },
    critical = { critical: true };
  const a = 'alpha' + salt,
    b = 'beta' + salt,
    c = 'gamma' + salt;
  if (id === 0) {
    const row = d.rows[salt % d.rows.length],
      x = { slug: row.slug },
      v = 'https://example.org/' + salt;
    add(ui.readExistingMapping, 0, x, 200, row.target_url);
    add(ui.unknownShortCode, 0, { slug: a }, 404);
    add(ui.rejectEmptyWrites, 1, { slug: a }, 400);
    add(ui.newMapping, 1, { slug: a, target_url: v }, 200);
    add(ui.readableImmediatelyAfterCreation, 0, { slug: a }, 200, v, critical);
    add(ui.overwriteExistingMapping, 1, { ...x, target_url: v + '/v2' }, 200);
    add(ui.noStaleCacheHit, 0, x, 200, v + '/v2', critical);
    add(ui.cacheNetworkIsolation, 0, x, 200, v + '/v2', fault);
    add(ui.otherMappingIntactAfterRecovery, 0, { slug: a }, 200, v, {
      ...critical,
      group: ui.resilience,
      advance: 65,
    });
  } else if (id === 1) {
    add(ui.rejectAnonymousRequests, 0, {}, 400);
    for (let i = 1; i <= 6; i++)
      add(
        `${ui.sameClientRequest} ` + i + ` ${ui.fragment2}`,
        0,
        { client_key: a },
        i <= 5 ? 200 : 429,
        undefined,
        i === 6 ? critical : {}
      );
    add(ui.tenantIsolation, 0, { client_key: b }, 200);
    add(ui.rateLimitBeforeExpiry, 0, { client_key: a }, 429, undefined, { advance: 58, ...critical });
    add(ui.windowReset, 0, { client_key: a }, 200, undefined, { advance: 3 });
    add(ui.countServiceUnreachable, 0, { client_key: a }, [429, 503], undefined, {
      ...fault,
      critical: true,
    });
    add(ui.availableAfterRecovery, 0, { client_key: b }, 200, undefined, { group: ui.resilience });
  } else if (id === 2) {
    add(ui.initialInventory, 1, {}, 200, 3);
    add(ui.missingIdempotencyKey, 0, {}, 400);
    add(ui.placeOrder, 0, { order_no: a }, 200);
    add(ui.duplicateOrderReplay, 0, { order_no: a }, 200);
    add(ui.noDoubleDeduction, 1, {}, 200, 2, critical);
    add(ui.databaseIsolation, 0, { order_no: b }, [500, 503], undefined, { ...fault, critical: true });
    add(ui.retryAfterRestore, 0, { order_no: b }, 200, undefined, { group: ui.resilience });
    add(ui.lastItem, 0, { order_no: c }, 200);
    add(ui.rejectOverselling, 0, { order_no: 'last' }, 409, undefined, critical);
    add(ui.replayOldOrdersEvenIfSold, 0, { order_no: a }, 200);
    add(ui.inventoryConservation, 1, {}, 200, 0, critical);
  } else if (id === 3) {
    const msg = (id) => ({ id, text: 'hello ' + id });
    add(ui.parameterValidation, 0, { id: a }, 400);
    add(ui.firstSend, 0, msg(a), 202);
    add(ui.duplicateSend, 0, msg(a), 202, undefined, { messages: [msg(a)], ...critical });
    add(ui.messageQueueIsolation, 0, msg(b), 503, undefined, fault);
    add(ui.retryAfterRestore, 0, msg(b), 202, undefined, {
      messages: [msg(a), msg(b)],
      group: ui.resilience,
      ...critical,
    });
    add(ui.writeAckLost2, 0, msg(c), [202, 503], undefined, { ...fault, kind: 'ack' });
    add(ui.retryWithoutDuplicateDelivery, 0, msg(c), 202, undefined, {
      messages: [msg(a), msg(b), msg(c)],
      group: ui.resilience,
      ...critical,
    });
  } else if (id === 4) {
    add(ui.parameterValidation, 0, {}, 400);
    add(ui.emptyKey, 1, { key: a }, 404);
    add(ui.firstConditionalWrite, 0, { key: a, expected: null, next: b }, 200);
    add(ui.readCommittedValue, 1, { key: a }, 200, b, critical);
    add(ui.rejectOldBaseline, 0, { key: a, expected: null, next: a }, 409, undefined, critical);
    add(ui.writeAnotherKey, 0, { key: b, expected: null, next: a }, 200);
    add(ui.updateCurrentVersion, 0, { key: a, expected: b, next: c }, 200);
    add(
      ui.blockConfirmationDuringIsolation,
      0,
      { key: a, expected: c, next: b },
      [500, 503],
      undefined,
      {
        ...fault,
        ...critical,
      }
    );
    add(ui.valueDoesNotRollBackAfter, 1, { key: a }, 200, c, { ...critical, group: ui.resilience });
  } else {
    const table = 't' + salt,
      first = { id: a, base: null, rows: [{ n: salt }] },
      second = { ...first, id: b, base: a };
    add(ui.noPublishedSnapshot, 1, { table }, 404);
    add(ui.initialize, 0, { table, ...first }, 201);
    add(ui.submitNextVersion, 0, { table, ...second }, 201);
    add(ui.rejectConcurrentOldVersions, 0, { table, ...second, id: c }, 409, undefined, critical);
    add(ui.versionCorrectAfterConflict, 1, { table }, 200, second, critical);
    add(ui.objectServiceIsolation, 0, { table, id: 'lost', base: b, rows: [] }, [500, 503], undefined, {
      ...fault,
      ...critical,
    });
    add(ui.oldSnapshotStillReadable, 1, { table }, 200, second, { group: ui.resilience, ...critical });
  }
  return cases;
}
function capacityNumbers([daily, ratio, peak, bytes, years, copies]) {
  return [
    daily / 86400,
    (daily * (1 + ratio) * peak) / 86400,
    (daily * 365 * years * bytes * copies) / 1e12,
  ];
}
function calcEstimate(input) {
  const parser = typeof module === 'undefined' ? acorn : require('./acorn');
  if (!input.trim() || input.length > 200) throw Error(ui.enterNumberOrFormula);
  const tree = parser.parse(input, { ecmaVersion: 2022 });
  function calc(n) {
    if (n?.type === 'Literal' && typeof n.value === 'number') return n.value;
    if (n?.type === 'BinaryExpression') {
      const a = calc(n.left),
        b = calc(n.right);
      switch (n.operator) {
        case '+':
          return a + b;
        case '-':
          return a - b;
        case '*':
          return a * b;
        case '/':
          return a / b;
        case '**':
          return a ** b;
      }
    }
    throw Error(ui.supportsOnlyDigitsParenthesesAndArithmetic);
  }
  if (tree.body.length !== 1) throw Error(ui.enterOneFormulaAtATime);
  const result = calc(tree.body[0].expression);
  if (!Number.isFinite(result) || result < 0) throw Error(ui.theResultMustBeAFinite);
  return result;
}
// The benchmark uses the main success path, with a fresh, deterministic fixture.
function expectedPeak(id, input, d) {
  const seed = exercises[id].routes[0][2];
  switch (id) {
    case 0:
      return { status: 200, body: d.rows.find((r) => r.slug === input.slug)?.target_url };
    case 1:
      return { status: 200 };
    case 2:
      return { status: 200, body: 3 };
    case 3:
      return { status: 202 };
    case 4:
      return { status: 200, body: seed.next };
    case 5:
      return { status: 200, body: { id: seed.id, base: null, rows: seed.rows } };
  }
}
// The six rows have a stable order even in reports saved before localization.
// Keep the original scores and maxima when displaying a saved report.
function rubric(id, rows) {
  const categories = [
    [ui.requirements, ui.confirmTheEndpointScaleDataTarget],
    [ui.capacity2, ui.calculateWriteQpsTotalPeakAnd],
    [ui.apiCorrectness, ui.viewFailedRequestsAndActualReturn],
    [ui.recovery, ui.checkPartialWritesRecoveryPathsAnd],
    [ui.peakPerformance, ui.replayBasedOnTheProblemS],
    [ui.tradeOffs, exercises[id].trade[3]],
  ];
  return categories.map(([label, hint], i) => [label, rows[i][0], rows[i][1], hint]);
}
function localizedPoints(attempt) {
  const points = attempt.report.points;
  if (points.length !== 6) return points;
  return rubric(
    attempt.id,
    points.map(([, score, max]) => [score, max])
  );
}
function reviewStats(attempts) {
  const latest = new Map(),
    totals = new Map();
  const independent = attempts
    .filter((a) => a?.report && !a.usedExample)
    .sort((a, b) => b.report.completed - a.report.completed);
  for (const a of independent) if (!latest.has(a.id)) latest.set(a.id, a);
  for (const a of latest.values())
    for (const [key, score, max] of localizedPoints(a)) {
      const total = totals.get(key) || { key, score: 0, max: 0 };
      total.score += score;
      total.max += max;
      totals.set(key, total);
    }
  const areas = [...totals.values()].sort((a, b) => a.score / a.max - b.score / b.max);
  const priority = [...latest.values()].sort(
    (a, b) => Number(b.report.critical) - Number(a.report.critical) || a.report.score - b.report.score
  )[0];
  return { count: independent.length, covered: latest.size, areas, priority };
}
function gradeAttempt(attempt, results, load) {
  const ex = exercises[attempt.id],
    expected = capacityNumbers(ex.scale);
  const estimates = expected.map((v, i) => {
    try {
      return Math.abs(calcEstimate(attempt.estimates[i]) - v) <= v * 0.1;
    } catch {
      return false;
    }
  });
  const groups = (type) => results.filter((r) => (r.group || ui.functionality) === type);
  const fraction = (rs) => rs.filter((r) => r.ok).length / Math.max(1, rs.length);
  const points = rubric(attempt.id, [
    [attempt.asked.length * 2, 10],
    [estimates.filter(Boolean).length * 5, 15],
    [Math.round(35 * fraction(groups(ui.functionality))), 35],
    [Math.round(15 * fraction(groups(ui.resilience))), 15],
    [
      load ? (load.success >= 99 ? 8 : 0) + (load.success >= 95 && load.p95 <= ex.target ? 7 : 0) : 0,
      15,
    ],
    [attempt.answer === ex.trade[2] ? 10 : 0, 10],
  ]);
  const critical = results.some((r) => r.critical && !r.ok);
  const raw = points.reduce((total, r) => r[1] + total, 0);
  return { score: Math.min(raw, critical ? 59 : 100), raw, critical, points, estimates, expected };
}
if (typeof module !== 'undefined')
  module.exports = {
    interviewCases,
    expectedPeak,
    reviewStats,
    exercises,
    calcEstimate,
    capacityNumbers,
    gradeAttempt,
  };
const solutions = [
  [
    `if (!req.slug) return reply(400, "slug required");
const key = "url:" + req.slug;
try {
  const hit = redis.get(key);
  if (hit !== null) return hit;
} catch (e) { console.warn(e.message); }
const row = mysql.query("SELECT target_url FROM links WHERE slug = ?", [req.slug]);
if (!row) return notFound();
try { redis.set(key, row.target_url, {ttl:60}); } catch (e) { console.warn(e.message); }
return row.target_url;`,
    `if (!req.slug || !req.target_url) return reply(400, "missing fields");
mysql.begin();
const result = mysql.run("UPDATE links SET target_url = ? WHERE slug = ?",[req.target_url, req.slug]);
if (!result.changes) {
  mysql.run("INSERT INTO links SELECT max(id)+1,1,?,?,? FROM links", [req.slug, req.target_url, now()]);
}
mysql.commit();
redis.del("url:" + req.slug);
return {ok:true};`,
  ],
  [
    `if (!req.client_key) return reply(400, "missing key");
try {
  const key = "limit:" + req.client_key;
  const n = redis.incr(key);
  if (n === 1) redis.expire(key,60);
  return reply(n > 5 ? 429 : 200, {count:n});
} catch (e) { return reply(503, e.message); }`,
  ],
  [
    `if (!req.order_no) return reply(400, "missing order");
mysql.run("CREATE TABLE IF NOT EXISTS reservations (id TEXT PRIMARY KEY)");
mysql.begin();
if (mysql.query("SELECT id FROM reservations WHERE id=?", [req.order_no])) {
  mysql.commit();
  return {reserved:true};
}
const result = mysql.run("INSERT INTO reservations SELECT ? WHERE (SELECT COUNT(*) FROM reservations)<3", [req.order_no]);
mysql.commit();
return reply(result.changes ? 200 : 409, {reserved:!!result.changes});`,
    `mysql.run("CREATE TABLE IF NOT EXISTS reservations (id TEXT PRIMARY KEY)");
return 3 - mysql.query("SELECT COUNT(*) AS n FROM reservations").n;`,
  ],
  [
    `if (!req.id || !req.text) return reply(400, "missing fields");
try {
  // For small samples only. Consider indexing events and making consumption idempotent.
  const seen = kafka.consume("notifications",0,500).some(m => m.key === req.id);
  if (!seen) kafka.produce("notifications",req,req.id);
  return reply(202,{accepted:true});
} catch (e) { return reply(503,e.message); }`,
  ],
  [
    `if (!req.key || req.next == null) return reply(400,"missing key or value");
const ok = etcd.compareAndSwap(req.key,req.expected ?? null,req.next);
return reply(ok ? 200 : 409, {ok});`,
    `if (!req.key) return reply(400,"missing key");
return etcd.get(req.key) ?? notFound();`,
  ],
  [
    `const {table,id,base,rows} = req;
const path = table + "/" + id;
if (s3.getObject(path)) return reply(409,"id exists");
s3.putObject(path,{id,base,rows});
const prev = base == null ? null : table + "/" + base;
return reply(etcd.compareAndSwap("head/"+table,prev,path) ? 201 : 409,{id});`,
    `const head = etcd.get("head/" + req.table);
return head === null ? notFound() : s3.getObject(head);`,
  ],
];
if (typeof module !== 'undefined') module.exports.solutions = solutions;
