'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { messagesFor, pageMessages, gameMessages } = require('./messages');
const { datasets } = require('./policy');
const { reviewStats } = require('./practice');

const read = (file) => readFileSync(join(__dirname, file), 'utf8');
const html = read('index.html');
const locales = ['en', 'zh', 'ja'];

test('All interface messages have three translations and unknown locales fall back to English', () => {
  const english = messagesFor('en');
  assert.deepEqual(messagesFor('unknown'), english);
  assert.equal(
    Object.keys(english).length,
    Object.keys(pageMessages).length + Object.keys(gameMessages).length
  );
  for (const locale of locales) {
    const messages = messagesFor(locale);
    assert.ok(Object.isFrozen(messages));
    for (const [key, text] of Object.entries(messages)) {
      assert.ok(text?.trim(), locale + ' ' + key);
      if (locale === 'en')
        assert.doesNotMatch(text, /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}]/u, key);
    }
  }
});

test('The static shell and dynamic views reference the bundled catalog', () => {
  const english = messagesFor('en');
  const labels = Object.values(pageMessages).map((row) => row[0]);
  assert.equal(new Set(labels).size, labels.length);
  for (const label of labels) assert.ok(html.replaceAll('&amp;', '&').includes(label), label);
  for (const [, file] of html.matchAll(/<script src="(\w+\.js)"/g)) {
    if (['acorn.js', 'runtime.js', 'grammars.js'].includes(file)) continue;
    for (const [, key] of read(file).matchAll(/\bui\.(\w+)/g))
      assert.ok(Object.hasOwn(english, key), file + ' ' + key);
  }
});

test('Interview grading and saved progress agree across languages', () => {
  const attempts = locales.map((locale, id) => {
    const ui = messagesFor(locale);
    const { interviewCases, gradeAttempt, exercises, capacityNumbers } = runInNewContext(
      read('practice.js') + '\n;({interviewCases,gradeAttempt,exercises,capacityNumbers})',
      { ui, acorn: require('./acorn') }
    );
    const ex = exercises[id];
    const cases = interviewCases(id, datasets[ex.domain], 5).map((c) => ({ ...c, ok: true }));
    const attempt = {
      id,
      asked: [0, 1, 2, 3, 4],
      answer: ex.trade[2],
      estimates: capacityNumbers(ex.scale).map(String),
    };
    const report = gradeAttempt(attempt, cases, { success: 100, p95: 1 });
    assert.equal(report.score, 100, locale);
    return { id, report: { ...report, completed: id + 1 } };
  });
  const { areas } = reviewStats(attempts);
  assert.equal(areas.length, 6);
  assert.equal(
    areas.reduce((total, area) => total + area.score, 0),
    300
  );
});
