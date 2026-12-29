'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');
const { spawn } = require('node:child_process');

const donateFunnel = require('../donate-funnel');
const { computeYooMoneySign } = require('../donate');

const root = path.resolve(__dirname, '..', '..');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-donate-funnel-'));
const fixtureKey = 'm'.repeat(24);
let gateway, baseUrl, tokenUser1, tokenAdmin;

function hash(value) {
  const salt = 'funnel-test-salt';
  return `${salt}:${crypto.scryptSync(value, salt, 32).toString('hex')}`;
}

async function port() {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const selected = server.address().port;
      server.close(() => resolve(selected));
    });
  });
}

async function api(route, method = 'GET', body, token, extraHeaders = {}) {
  const response = await fetch(baseUrl + route, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...extraHeaders,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  return { status: response.status, json, text };
}

before(async () => {
  fs.writeFileSync(path.join(data, 'users.json'), JSON.stringify({
    seq: 2,
    users: [
      { id: 1, nick: 'FunnelViewer', email: 'viewer@test.local', pass: hash('Pass-1'), emailVerified: true, avatar: 2 },
      { id: 2, nick: 'FunnelAdmin', email: 'admin@test.local', pass: hash('Pass-2'), emailVerified: true, avatar: 0, admin: true },
    ],
  }));
  fs.writeFileSync(path.join(data, 'auth-secret'), 'a'.repeat(64));

  const p = await port();
  baseUrl = `http://127.0.0.1:${p}`;
  gateway = spawn(process.execPath, [path.join(root, 'server', 'gateway.js')], {
    cwd: root,
    env: {
      ...process.env,
      ANIPULSE_DATA_DIR: data,
      ANIPULSE_PORT: String(p),
      KODIK_TOKEN: 'test',
      ANIPULSE_SYNC_WRITE_DELAY_MS: '0',
      ANIPULSE_DONATE_FUNNEL_WRITE_DELAY_MS: '0',
      YOOMONEY_SECRET: fixtureKey,
      YOOMONEY_RECEIVER: '4100119648189567',
    },
  });

  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('start timeout')), 10000);
    gateway.stdout.on('data', value => {
      if (String(value).includes('AniPulse gateway')) {
        clearTimeout(timeout);
        resolve();
      }
    });
    gateway.once('error', reject);
  });

  tokenUser1 = (await api('/alapi/auth/login', 'POST', { login: 'FunnelViewer', password: 'Pass-1' })).json.token;
  tokenAdmin = (await api('/alapi/auth/login', 'POST', { login: 'FunnelAdmin', password: 'Pass-2' })).json.token;
});

after(async () => {
  await require('./_cleanup').stopChildAndCleanup(gateway, data);
});

test('donate-funnel unit: separates stages, deduplicates repeated confirmations, computes unknown share, rub/1000 impressions and 199/499 sample guard', () => {
  const unitFile = path.join(data, 'unit-funnel.json');
  const now = Date.UTC(2026, 11, 29, 12, 0, 0);

  for (let i = 0; i < 200; i += 1) {
    donateFunnel.recordEvent(unitFile, { event: 'form_impression', channel: 'web', placement: 'support_page' }, now);
  }
  donateFunnel.recordEvent(unitFile, { event: 'cta_click', channel: 'web', placement: 'home' }, now);
  donateFunnel.recordEvent(unitFile, { event: 'amount_select', channel: 'web', placement: 'support_page', amountRub: 199 }, now);

  // Переход в чекаут из web для userId=10
  donateFunnel.recordCheckout(unitFile, { channel: 'web', placement: 'support_page', userId: 10, amountRub: 199, nowMs: now + 1000 });

  // Первое подтверждение оплаты для userId=10 (канал коррелируется как web)
  const c1 = donateFunnel.recordConfirmation(unitFile, {
    operationId: 'op-u-1',
    userId: 10,
    amountRub: 199,
    statusGranted: true,
    isRepeat: false,
    nowMs: now + 5000,
  });
  assert.equal(c1.ok, true);
  assert.equal(c1.duplicate, false);
  assert.equal(c1.channel, 'web');

  // Повтор того же operationId НЕ должен удваивать сумму или счётчики
  const c1Dup = donateFunnel.recordConfirmation(unitFile, {
    operationId: 'op-u-1',
    userId: 10,
    amountRub: 199,
    statusGranted: true,
    isRepeat: false,
    nowMs: now + 6000,
  });
  assert.equal(c1Dup.ok, true);
  assert.equal(c1Dup.duplicate, true);

  // Гостевой платёж без предварительного checkout intent -> канал 'unknown'
  const c2 = donateFunnel.recordConfirmation(unitFile, {
    operationId: 'op-u-2',
    userId: null,
    amountRub: 301,
    statusGranted: false,
    isRepeat: false,
    nowMs: now + 7000,
  });
  assert.equal(c2.channel, 'unknown');

  const s = donateFunnel.summary(unitFile, { nowMs: now + 10_000, windowDays: 30 });
  assert.equal(s.funnel.formImpressions, 200);
  assert.equal(s.funnel.ctaClicks, 1);
  assert.equal(s.funnel.checkoutStarts, 1);
  assert.equal(s.funnel.confirmedPayments, 2);
  assert.equal(s.funnel.statusGrants, 1);
  assert.equal(s.funnel.guestPayments, 1);
  assert.equal(s.funnel.confirmedRub, 500); // 199 + 301, без удвоения!
  // Согласованная измеряемая когорта (только web, у которого 200 показов формы и 199 ₽; unknown 301 ₽ не делится на показы web)
  assert.equal(s.confirmedRubPer1000Impressions, 995); // (199 / 200) * 1000
  assert.equal(s.byChannel.web.confirmedRubPer1000Impressions, 995);
  assert.equal(s.byChannel.unknown.confirmedRubPer1000Impressions, null);
  assert.equal(s.matchedCohort.confirmedRub, 199);
  assert.equal(s.matchedCohort.unmatchedConfirmedRub, 301);
  assert.equal(s.unknownChannelPayments, 1);
  assert.equal(s.unknownChannelRub, 301);
  assert.equal(s.unknownChannelSharePct, 50);

  // До 4 000 показов и 60 оплат эксперимент 199/499 закрыт
  assert.equal(s.experiment199vs499Readiness.ready, false);
  assert.equal(s.experiment199vs499Readiness.active, false);

  // Проверка порога готовности эксперимента напрямую
  assert.equal(donateFunnel.evaluateExperiment199vs499(3999, 60).ready, false);
  assert.equal(donateFunnel.evaluateExperiment199vs499(4000, 59).ready, false);
  assert.equal(donateFunnel.evaluateExperiment199vs499(4000, 60).ready, true);
});

test('donate-funnel gateway integration: tracks impression -> checkout -> confirmation -> repeat without doubling and exposes summary in /alapi/admin/analytics', async () => {
  // 1. Бот-UA игнорируется, валидные события принимаются, неизвестное событие -> 400
  const botEv = await api('/alapi/donate/event', 'POST', { event: 'form_impression', channel: 'web', placement: 'support_page' }, null, {
    'user-agent': 'Googlebot/2.1',
  });
  assert.equal(botEv.status, 200);
  assert.equal(botEv.json.ignored, 'bot');

  const badEv = await api('/alapi/donate/event', 'POST', { event: 'arbitrary_event' });
  assert.equal(badEv.status, 400);

  const okClick = await api('/alapi/donate/event', 'POST', { event: 'cta_click', channel: 'web', placement: 'home' }, null, {
    'user-agent': 'Mozilla/5.0 Chrome/131.0',
  });
  assert.equal(okClick.status, 200);

  const okImpr = await api('/alapi/donate/event', 'POST', { event: 'form_impression', channel: 'web', placement: 'support_page' }, null, {
    'user-agent': 'Mozilla/5.0 Chrome/131.0',
  });
  assert.equal(okImpr.status, 200);

  // 2. Переход в чекаут фиксируется на сервере
  const payPage = await api('/alapi/donate/pay?sum=199&plan=plus1m&src=web&pl=support_page', 'GET', null, tokenUser1);
  assert.equal(payPage.status, 200);
  assert.match(payPage.text, /yoomoney\.ru\/quickpay\/confirm/);

  // 3. Первое подтверждение оплаты через вебхук + повторная отправка того же вебхука
  const nowIso = new Date().toISOString();
  const p1 = {
    notification_type: 'card-incoming',
    operation_id: 'op-fn-1',
    amount: '199.00',
    currency: '643',
    datetime: nowIso,
    sender: '',
    codepro: 'false',
    label: 'ap_1_plus1m',
  };
  p1.sign = computeYooMoneySign(p1, fixtureKey);

  const w1 = await fetch(baseUrl + '/alapi/donate/yoomoney-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(p1).toString(),
  });
  assert.equal(w1.status, 200);

  const w1Dup = await fetch(baseUrl + '/alapi/donate/yoomoney-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(p1).toString(),
  });
  assert.equal(w1Dup.status, 200);
  assert.equal((await w1Dup.json()).duplicate, true);

  // 4. Повторная поддержка тем же пользователем (без checkout intent -> unknown канал, но repeatPayments = 1!)
  const p2 = {
    notification_type: 'card-incoming',
    operation_id: 'op-fn-2',
    amount: '50.00',
    currency: '643',
    datetime: nowIso,
    sender: '',
    codepro: 'false',
    label: 'ap_1_don',
  };
  p2.sign = computeYooMoneySign(p2, fixtureKey);
  const w2 = await fetch(baseUrl + '/alapi/donate/yoomoney-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(p2).toString(),
  });
  assert.equal(w2.status, 200);

  // 5. Проверка админ-сводки
  const adminStats = await api('/alapi/admin/analytics', 'GET', null, tokenAdmin);
  assert.equal(adminStats.status, 200);
  const df = adminStats.json.donateFunnel;
  assert.ok(df);
  assert.equal(df.funnel.ctaClicks, 1);
  assert.equal(df.funnel.formImpressions, 1);
  assert.equal(df.funnel.checkoutStarts, 1);
  assert.equal(df.funnel.confirmedPayments, 2);
  assert.equal(df.funnel.statusGrants, 2);
  assert.equal(df.funnel.repeatPayments, 1);
  assert.equal(df.funnel.confirmedRub, 249); // 199 + 50, без удвоения!
  assert.equal(df.confirmedRubPer1000Impressions, 199000); // только согласованный web (199 / 1 * 1000), unknown 50 ₽ не подмешивается
  assert.equal(df.matchedCohort.confirmedRub, 199);
  assert.equal(df.matchedCohort.unmatchedConfirmedRub, 50);
  assert.equal(df.unknownChannelPayments, 1);
  assert.equal(df.unknownChannelSharePct, 50);
  assert.equal(df.byChannel.web.confirmedRub, 199);
  assert.equal(df.byChannel.unknown.confirmedRub, 50);
  assert.equal(df.experiment199vs499Readiness.ready, false);

  // В файле воронки нет ПДн (ни почты, ни ника)
  donateFunnel.flushAll();
  const rawDisk = fs.readFileSync(path.join(data, 'donate-funnel.json'), 'utf8');
  assert.doesNotMatch(rawDisk, /viewer@test\.local|FunnelViewer/i);
});

test('SUP-02 unit: independent intents (two tabs, two channels, cross-device, abandon, duplicate, ambiguous), mixed-channel denominator, and unique viewers', () => {
  const now = Date.UTC(2026, 11, 29, 12, 0, 0);

  // 1. Два канала, разные суммы: web 199 + android_direct 499, подтверждение 199 -> web (не android_direct!), затем 499 -> android_direct
  const f1 = path.join(data, 'sup02-two-channels.json');
  donateFunnel.recordCheckout(f1, { userId: 1, channel: 'web', placement: 'support_page', amountRub: 199, nowMs: now });
  donateFunnel.recordCheckout(f1, { userId: 1, channel: 'android_direct', placement: 'dialog', amountRub: 499, nowMs: now + 1000 });

  const r199 = donateFunnel.recordConfirmation(f1, { operationId: 'op-199', userId: 1, amountRub: 199, statusGranted: true, nowMs: now + 2000 });
  const r199Dup = donateFunnel.recordConfirmation(f1, { operationId: 'op-199', userId: 1, amountRub: 199, statusGranted: true, nowMs: now + 2500 });
  assert.equal(r199.channel, 'web');
  assert.equal(r199.ambiguous, false);
  assert.equal(r199Dup.duplicate, true);

  const sMid = donateFunnel.summary(f1, { nowMs: now + 3000 });
  assert.equal(sMid.funnel.confirmedRub, 199);
  assert.equal(sMid.byChannel.web.confirmedRub, 199);
  assert.equal(sMid.byChannel.android_direct.confirmedRub, 0);

  // Второе намерение (499 в android_direct) сохранилось и сопоставляется точно
  const r499 = donateFunnel.recordConfirmation(f1, { operationId: 'op-499', userId: 1, amountRub: 499, statusGranted: true, nowMs: now + 4000 });
  assert.equal(r499.channel, 'android_direct');
  assert.equal(donateFunnel.summary(f1, { nowMs: now + 5000 }).byChannel.android_direct.confirmedRub, 499);

  // 2. Две вкладки одного канала с одной суммой: оба подтверждения атрибутируются в web
  const f2 = path.join(data, 'sup02-two-tabs.json');
  donateFunnel.recordCheckout(f2, { userId: 2, channel: 'web', placement: 'support_page', amountRub: 199, nowMs: now });
  donateFunnel.recordCheckout(f2, { userId: 2, channel: 'web', placement: 'support_page', amountRub: 199, nowMs: now + 1000 });
  const tab1 = donateFunnel.recordConfirmation(f2, { operationId: 'op-tab-1', userId: 2, amountRub: 199, nowMs: now + 2000 });
  const tab2 = donateFunnel.recordConfirmation(f2, { operationId: 'op-tab-2', userId: 2, amountRub: 199, nowMs: now + 3000 });
  assert.equal(tab1.channel, 'web');
  assert.equal(tab1.placement, 'support_page');
  assert.equal(tab2.channel, 'web');
  assert.equal(donateFunnel.summary(f2, { nowMs: now + 4000 }).byChannel.web.confirmedRub, 398);

  // 3. Неоднозначное подтверждение (разные каналы / кросс-устройство с одинаковой суммой) -> строго unknown
  const f3 = path.join(data, 'sup02-ambiguous.json');
  donateFunnel.recordCheckout(f3, { userId: 3, channel: 'web', amountRub: 199, nowMs: now });
  donateFunnel.recordCheckout(f3, { userId: 3, channel: 'android_tv', amountRub: 199, nowMs: now + 1000 });
  const rAmb = donateFunnel.recordConfirmation(f3, { operationId: 'op-amb', userId: 3, amountRub: 199, nowMs: now + 2000 });
  assert.equal(rAmb.channel, 'unknown');
  assert.equal(rAmb.ambiguous, true);
  const sAmb = donateFunnel.summary(f3, { nowMs: now + 3000 });
  assert.equal(sAmb.byChannel.web.confirmedRub, 0);
  assert.equal(sAmb.byChannel.android_tv.confirmedRub, 0);
  assert.equal(sAmb.byChannel.unknown.confirmedRub, 199);
  assert.equal(sAmb.ambiguousAttributions, 1);

  // 4. Отказ (abandon): просроченный intent (> INTENT_TTL_MS) не сопоставляется с поздней оплатой
  const f4 = path.join(data, 'sup02-abandon.json');
  donateFunnel.recordCheckout(f4, { userId: 4, channel: 'web', amountRub: 499, nowMs: now });
  const rLate = donateFunnel.recordConfirmation(f4, {
    operationId: 'op-after-ttl',
    userId: 4,
    amountRub: 499,
    nowMs: now + donateFunnel.INTENT_TTL_MS + 60_000,
  });
  assert.equal(rLate.channel, 'unknown');

  // 5. Кросс-устройство с авторизацией: ТВ QR (499) + веб (199) -> разводятся без коллизий
  const f5 = path.join(data, 'sup02-cross-device.json');
  donateFunnel.recordCheckout(f5, { userId: 5, channel: 'tv', placement: 'tv_qr', amountRub: 499, nowMs: now });
  donateFunnel.recordCheckout(f5, { userId: 5, channel: 'web', placement: 'support_page', amountRub: 199, nowMs: now + 500 });
  const rTv = donateFunnel.recordConfirmation(f5, { operationId: 'op-tv-5', userId: 5, amountRub: 499, nowMs: now + 2000 });
  assert.equal(rTv.channel, 'android_tv');
  assert.equal(rTv.placement, 'tv_qr');

  // 6. Смешанный знаменатель: показ на web + оплата в android_direct без показов формы -> 0 ₽ на 1000 показов
  const fMixed = path.join(data, 'sup02-mixed.json');
  donateFunnel.recordEvent(fMixed, { event: 'form_impression', channel: 'web', placement: 'support_page', viewerId: 'viewer-alpha' }, now);
  donateFunnel.recordConfirmation(fMixed, { operationId: 'op-mixed-direct', channel: 'android_direct', amountRub: 499, nowMs: now + 1000 });
  const sMixed = donateFunnel.summary(fMixed, { nowMs: now + 2000 });
  assert.equal(sMixed.confirmedRubPer1000Impressions, 0);
  assert.equal(sMixed.confirmedRubPer1000UniqueViewers, 0);
  assert.equal(sMixed.byChannel.web.confirmedRubPer1000Impressions, 0);
  assert.equal(sMixed.byChannel.android_direct.confirmedRubPer1000Impressions, null);
  assert.equal(sMixed.byChannel.android_direct.measurable, false);
  assert.equal(sMixed.matchedCohort.unmatchedConfirmedRub, 499);

  // 7. Раздельные общие показы и уникальные зрители + selectionSource, без сырого viewerId на диске
  const fViewers = path.join(data, 'sup02-viewers.json');
  donateFunnel.recordEvent(fViewers, { event: 'cta_impression', channel: 'web', placement: 'home', viewerId: 'raw-secret-viewer-1' }, now);
  donateFunnel.recordEvent(fViewers, { event: 'cta_impression', channel: 'web', placement: 'hero', viewerId: 'raw-secret-viewer-1' }, now + 100);
  donateFunnel.recordEvent(fViewers, { event: 'form_impression', channel: 'web', placement: 'support_page', viewerId: 'raw-secret-viewer-1' }, now + 200);
  donateFunnel.recordEvent(fViewers, { event: 'form_impression', channel: 'web', placement: 'support_page', viewerId: 'raw-secret-viewer-1' }, now + 300);
  donateFunnel.recordEvent(fViewers, { event: 'form_impression', channel: 'web', placement: 'support_page', viewerId: 'raw-secret-viewer-2' }, now + 400);
  donateFunnel.recordEvent(fViewers, { event: 'amount_select', channel: 'web', placement: 'support_page', amountRub: 499, selectionSource: 'default' }, now + 500);
  donateFunnel.recordEvent(fViewers, { event: 'amount_select', channel: 'web', placement: 'support_page', amountRub: 120, selectionSource: 'custom' }, now + 600);
  const sViewers = donateFunnel.summary(fViewers, { nowMs: now + 1000 });
  assert.equal(sViewers.funnel.ctaImpressions, 2);
  assert.equal(sViewers.funnel.uniqueCtaViewers, 1);
  assert.equal(sViewers.funnel.formImpressions, 3);
  assert.equal(sViewers.funnel.uniqueFormViewers, 2);
  assert.equal(sViewers.byChannel.web.formImpressions, 3);
  assert.equal(sViewers.byChannel.web.uniqueFormViewers, 2);
  assert.equal(sViewers.bySelectionSource.default, 1);
  assert.equal(sViewers.bySelectionSource.custom, 1);
  donateFunnel.flushAll();
  const rawViewers = fs.readFileSync(fViewers, 'utf8');
  assert.equal(rawViewers.includes('raw-secret-viewer-1'), false);
});

test('SUP-02 gateway integration: guest TV QR checkout propagates gi_<intentId> label and attributes webhook to android_tv', async () => {
  const payRes = await api('/alapi/donate/pay?sum=499&plan=plus3m&channel=tv&pl=tv_qr', 'GET');
  assert.equal(payRes.status, 200);
  const labelMatch = payRes.text.match(/name="label"\s+value="(gi_[a-zA-Z0-9_-]+)"/);
  assert.ok(labelMatch, 'guest TV QR checkout must embed anonymized gi_<intentId> label');
  const guestLabel = labelMatch[1];

  const payload = {
    notification_type: 'card-incoming',
    operation_id: 'op-guest-tv-qr-1',
    amount: '499.00',
    currency: '643',
    datetime: new Date().toISOString(),
    sender: '',
    codepro: 'false',
    label: guestLabel,
  };
  payload.sign = computeYooMoneySign(payload, fixtureKey);
  const hookRes = await fetch(baseUrl + '/alapi/donate/yoomoney-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(payload).toString(),
  });
  assert.equal(hookRes.status, 200);
  const hookJson = await hookRes.json();
  assert.equal(hookJson.grantedUserId, null);

  const adminStats = await api('/alapi/admin/analytics', 'GET', null, tokenAdmin);
  assert.equal(adminStats.status, 200);
  const tvBucket = adminStats.json.donateFunnel.byChannel.android_tv;
  assert.ok(tvBucket);
  assert.equal(tvBucket.checkoutStarts, 1);
  assert.equal(tvBucket.confirmedPayments, 1);
  assert.equal(tvBucket.guestPayments, 1);
  assert.equal(tvBucket.confirmedRub, 499);
});
