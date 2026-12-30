'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const analytics = require('../analytics-store');
const reports = require('../bug-report-store');
const { paymentAdminNotice } = require('../donate');

for (const platform of ['web', 'android']) {
  test(platform + ': гостевая активность после выхода не наследует владельца установки', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-q2-privacy-'));
    const file = path.join(dir, 'analytics.json');
    t.after(() => { analytics.flush(file); fs.rmSync(dir, { recursive: true, force: true }); });
    const installId = 'aaaabbbb-cccc-dddd-eeee-ffffffffffff';
    let time = Date.now();
    function event(kind, owner) {
      analytics.recordHeartbeat(file, { platform, installId, event: kind, userId: 99 }, owner, time += 1000);
      analytics.flush(file);
      return JSON.parse(fs.readFileSync(file, 'utf8')).installs[installId];
    }
    const original = event('start', 7);
    assert.equal(original.userId, 7);
    assert.equal(event('heartbeat', null).userId, null);
    assert.equal(event('heartbeat', 8).userId, 8);
    assert.equal(event('stop', 8).userId, null);
    const duplicate = event('stop', null);
    assert.equal(duplicate.userId, null);
    assert.equal(duplicate.firstSeen, original.firstSeen);
    assert.equal(duplicate.online, false);
    assert.equal(event('start', null).userId, null);
  });
}

test('Внешние уведомления об обращениях не содержат полей пользователя', () => {
  const personal = 'qa-private-marker';
  const fields = Object.fromEntries(['text', 'appVersion', 'osVersion', 'device', 'contact', 'userId', 'nick', 'id']
    .map(field => [field, personal]));
  for (const kind of ['crash', 'user', personal]) {
    for (const isPlus of [false, true]) {
      const alert = reports.reportAdminNotice({ ...fields, kind, isPlus });
      assert.equal(JSON.stringify(alert).includes(personal), false);
      assert.deepEqual(alert, reports.reportAdminNotice({ kind, isPlus }));
      assert.equal(Boolean(alert.telegram), isPlus && kind !== 'crash');
      assert.ok(alert.subject && alert.message);
    }
  }
});

test('Платёжные сигналы для Telegram содержат только исход и число повторов', () => {
  const sample = 'qa-private-marker';
  const data = { amount: sample, operationId: sample, nick: sample, label: sample, reason: sample };
  for (const accepted of [true, false]) {
    const result = paymentAdminNotice({ accepted, ...data, suppressed: sample });
    assert.equal(result, paymentAdminNotice({ accepted }));
    assert.equal(result.includes(sample), false);
  }
  assert.notEqual(paymentAdminNotice({ accepted: true }), paymentAdminNotice({ accepted: false }));
  assert.match(paymentAdminNotice({ accepted: false, suppressed: 17 }), /17/);
});

test('Сброс владельца сохраняет сроки коротких визитов Web и установок Android без повторного первого запуска', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-q2-ttl-'));
  const file = path.join(dir, 'analytics.json');
  t.after(() => { analytics.flush(file); fs.rmSync(dir, { recursive: true, force: true }); });
  const day = 86400000;
  const now = Date.now();
  const [guest, member, android, legacy, returning, signedAtStop] =
    Array.from({ length: 6 }, (_, index) => String(index + 1).repeat(16));
  fs.writeFileSync(file, JSON.stringify({
    days: {},
    installs: { [legacy]: { platform: 'web', firstSeen: now, lastSeen: now, totalMs: 20000, userId: 7, online: false } },
  }));
  function event(installId, kind, owner, at) {
    const platform = installId === android ? 'android' : 'web';
    return analytics.recordHeartbeat(file, {
      installId, event: kind, platform, userId: 99, hadAuthenticatedVisit: true,
    }, owner, at);
  }
  event(legacy, 'stop', null, now);
  for (const id of [guest, member, android, returning, signedAtStop]) {
    event(id, 'start', id === member || id === returning ? 7 : null, now);
    if (id === returning) event(id, 'heartbeat', null, now + 10000);
    event(id, 'stop', id === signedAtStop ? 8 : null, now + 20000);
  }
  analytics.flush(file);
  const records = JSON.parse(fs.readFileSync(file, 'utf8')).installs;
  for (const record of Object.values(records)) assert.equal(record.userId, null);
  analytics.recordDownload(file, now + 35 * day);
  assert.equal(analytics.hasInstall(file, guest), true);
  analytics.recordDownload(file, now + 36 * day);
  assert.equal(analytics.hasInstall(file, guest), false);
  for (const id of [member, android, legacy, returning, signedAtStop]) assert.equal(analytics.hasInstall(file, id), true);
  assert.equal(event(returning, 'start', null, now + 36 * day).firstOpen, false);
  analytics.recordDownload(file, now + 180 * day);
  assert.equal(analytics.hasInstall(file, member), true);
  analytics.recordDownload(file, now + 181 * day);
  for (const id of [member, android, legacy, signedAtStop]) assert.equal(analytics.hasInstall(file, id), false);
  assert.equal(analytics.hasInstall(file, returning), true);
});
