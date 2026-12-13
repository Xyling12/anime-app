'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const store = require('../bug-report-store');

test('bug-report-store classifies crashes vs user reports and groups identical stack traces', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-bugs-'));
  const file = path.join(dir, 'bug-reports.jsonl');
  const now = Date.parse('2026-12-13T18:00:00Z');

  const crash1 = store.buildBugReportRecord({
    text: '[CRASH] AniPulse v1.2.1 (37)\nВремя: 2026-12-13T17:10:00Z\njava.lang.IllegalStateException: Focus lost at 0x1234\n  at com.anipulse.app.ui.home.HomeScreenKt.Hero(HomeScreen.kt:120)\n  at androidx.compose.ui.focus.FocusOwner.move(FocusOwner.kt:44)',
    device: 'TECNO KL6',
    osVersion: 'Android 14',
    nowMs: now - 3600_000,
  });
  const crash2 = store.buildBugReportRecord({
    text: '[CRASH] AniPulse v1.2.1 (37)\nВремя: 2026-12-13T17:45:00Z\njava.lang.IllegalStateException: Focus lost at 0x9999\n  at com.anipulse.app.ui.home.HomeScreenKt.Hero(HomeScreen.kt:125)\n  at androidx.compose.ui.focus.FocusOwner.move(FocusOwner.kt:44)',
    device: 'M2101K6G',
    osVersion: 'Android 13',
    nowMs: now - 900_000,
  });
  const userMsg = store.buildBugReportRecord({
    text: 'я немогу создать акк на телике',
    device: 'YandexModule2-00001',
    osVersion: 'Android 9',
    appVersion: '1.2.1 (37)',
    userId: 42,
    nowMs: now - 60_000,
  });

  assert.equal(crash1.kind, 'crash');
  assert.equal(crash1.appVersion, '1.2.1 (37)');
  assert.equal(crash1.fingerprint, crash2.fingerprint);
  assert.equal(userMsg.kind, 'user');
  assert.equal(userMsg.appVersion, '1.2.1 (37)');

  store.recordBugReport(file, crash1);
  store.recordBugReport(file, crash2);
  store.recordBugReport(file, userMsg);

  const summary = store.summarizeBugReports(file, { sinceDays: 30, nowMs: now });
  assert.equal(summary.total, 3);
  assert.equal(summary.crashes, 2);
  assert.equal(summary.userReportsCount, 1);
  assert.equal(summary.topCrashes.length, 1);
  assert.equal(summary.topCrashes[0].count, 2);
  assert.equal(summary.recentUserReports[0].text, 'я немогу создать акк на телике');

  const formatted = store.formatSummaryText(summary);
  assert.match(formatted, /YandexModule2-00001/);
  assert.match(formatted, /x2/);

  fs.rmSync(dir, { recursive: true, force: true });
});
