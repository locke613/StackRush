'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { check } = require('./idaudit');

const options = { workers: 2, durationMs: 100, signed: true, toleranceMs: 1 };
const issue = (at, worker, id, duration = 1, error = '') => ({
  at,
  worker,
  id,
  finish: at + duration,
  error,
});

test('ID width checks stay exact above the JavaScript safe integer range', () => {
  const ids = [
    '0',
    '9007199254740992',
    '9007199254740993',
    '9223372036854775807',
    '9223372036854775808',
    '18446744073709551615',
    '18446744073709551616',
  ];
  const events = ids.map((id, i) => issue(i, 0, id));
  const signed = check(events, options);
  assert.equal(signed.ok, 4);
  assert.equal(signed.invalid, 3);
  assert.equal(signed.examples.invalid[0], events[4]);
  const unsigned = check(events, { ...options, signed: false });
  assert.equal(unsigned.unique, 6);
  assert.equal(unsigned.invalid, 1);
  assert.equal(unsigned.examples.invalid[0], events[6]);
  assert.equal(unsigned.localBackwards, 0);
  assert.equal(unsigned.duplicates, 0);
});

test('Malformed IDs and transport failures are counted separately and skipped for order checks', () => {
  const bad = ['', '-1', ' 1', '+2', '1e4', '1.5', '0x10', null, 7, {}, '2'.repeat(5000)];
  const events = [
    issue(0, 0, '9'),
    ...bad.map((id) => issue(1, 1, id)),
    issue(2, 0, '9', 200, 'TIMEOUT'),
    issue(2, 1, null, 5, 'TIMEOUT'),
    issue(2, 1, null, 5, 'UNAVAILABLE'),
    issue(3, 0, '8'),
  ];
  const report = check(events, options);
  assert.equal(report.total, bad.length + 5);
  assert.equal(report.invalid, bad.length);
  assert.equal(report.errors, 3);
  assert.equal(report.duplicates, 0);
  assert.equal(report.ok, 2);
  assert.deepEqual(report.errorCodes, { TIMEOUT: 2, UNAVAILABLE: 1 });
  assert.equal(report.examples.errors[0].error, 'TIMEOUT');
  assert.equal(report.byWorker[1].invalid, bad.length);
  assert.equal(report.byWorker[1].errors, 2);
  assert.equal(report.byWorker[1].p99, 0);
  assert.equal(report.p99, 1);
  assert.equal(report.throughput, 2000 / 202);
  assert.deepEqual(report.examples.localBackwards, [events.at(-1), events[0]]);
  assert.deepEqual(report.examples.outOfOrder, [events.at(-1), events[0]]);
});

test('A duplicated ID can be globally invalid even when each worker increases locally', () => {
  const events = [issue(0, 0, '001'), issue(1, 1, '1'), issue(2, 0, '2'), issue(3, 1, '2')];
  const report = check(events, options);
  assert.equal(report.ok, 4);
  assert.equal(report.duplicates, 2);
  assert.equal(report.unique, 2);
  assert.equal(report.throughput, 20);
  assert.equal(report.localBackwards, 0);
  assert.deepEqual(report.examples.duplicates, [events[1], events[0]]);
  assert.equal(report.byWorker[1].duplicates, 2);
  assert.equal(report.byWorker[0].duplicates, 0);
  assert.equal(check([issue(0, 0, '0'), issue(0, 0, '0')], options).localBackwards, 1);
});

test('Ordering is based on arrivals with inclusive tolerance, including nonadjacent inversions', () => {
  const events = [
    issue(0, 0, '90', 30),
    issue(1, 1, '21'),
    issue(1, 1, '22'),
    issue(1.5, 1, '23'),
    issue(2, 0, '100'),
  ];
  const report = check(events, options);
  assert.equal(report.outOfOrder, 1);
  assert.equal(report.localBackwards, 0);
  assert.deepEqual(report.examples.outOfOrder, [events[3], events[0]]);
  assert.equal(check(events, { ...options, toleranceMs: 0 }).outOfOrder, 3);
  assert.equal(check(events, { ...options, toleranceMs: 1.5 }).outOfOrder, 0);
});

test('Nearest rank P99 uses only issued IDs, with a finite empty result', () => {
  const events = Array.from({ length: 100 }, (_, i) => issue(i, 0, String(i), 100 - i));
  const report = check(events, options);
  assert.equal(report.p99, 99);
  assert.equal(report.byWorker[0].p99, 99);
  const empty = check([], { ...options, durationMs: 0 });
  assert.equal(empty.throughput, 0);
  assert.equal(empty.p99, 0);
  assert.deepEqual(empty.examples, {});
});
