'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');
const { spawn } = require('node:child_process');

const {
  parseDonateLabel,
  supporterDaysForAmount,
  computeYooMoneySign,
  verifyYooMoneyNotification,
  buildDonateSummary,
  buildYooMoneyQuickpayParams,
  isSafeYooMoneyCheckoutUrl,
} = require('../donate');

const root = path.resolve(__dirname, '..', '..');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-donate-'));
const fixtureKey = 'k'.repeat(24);
let gateway, baseUrl, tokenUser1, tokenAdmin;

function hash(value) {
  const salt = 'donate-test-salt';
  return `${salt}:${crypto.scryptSync(value, salt, 32).toString('hex')}`;
}

function signYooMoney(params, secret = fixtureKey) {
  const str = [
    params.notification_type ?? '',
    params.operation_id ?? '',
    params.amount ?? '',
    params.currency ?? '',
    params.datetime ?? '',
    params.sender ?? '',
    params.codepro ?? '',
    secret,
    params.label ?? '',
  ].join('&');
  return crypto.createHash('sha1').update(str, 'utf8').digest('hex');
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

async function api(route, method = 'GET', body, token) {
  const response = await fetch(baseUrl + route, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, json: await response.json() };
}

before(async () => {
  fs.writeFileSync(path.join(data, 'users.json'), JSON.stringify({
    seq: 2,
    users: [
      { id: 1, nick: 'SupporterFan', email: 'fan@test.local', pass: hash('Pass-1'), emailVerified: true, avatar: 3 },
      { id: 2, nick: 'SiteAdmin', email: 'admin@test.local', pass: hash('Pass-2'), emailVerified: true, avatar: 0, admin: true },
    ],
  }));
  fs.writeFileSync(path.join(data, 'auth-secret'), 'f'.repeat(64));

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
      ANIPULSE_SKIP_MX_CHECK: '1',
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

  tokenUser1 = (await api('/alapi/auth/login', 'POST', { login: 'SupporterFan', password: 'Pass-1' })).json.token;
  tokenAdmin = (await api('/alapi/auth/login', 'POST', { login: 'SiteAdmin', password: 'Pass-2' })).json.token;
});

after(async () => {
  await require('./_cleanup').stopChildAndCleanup(gateway, data);
});

test('donate unit helpers validate labels, durations, signatures and monthly count threshold', () => {
  assert.equal(parseDonateLabel('ap_42'), 42);
  assert.equal(parseDonateLabel('ap_42_web123'), 42);
  assert.equal(parseDonateLabel('random_42'), null);
  assert.equal(parseDonateLabel('ap_0'), null);

  assert.equal(supporterDaysForAmount(20), 0);
  assert.equal(supporterDaysForAmount(50), 8);
  assert.equal(supporterDaysForAmount(100), 15);
  assert.equal(supporterDaysForAmount(199), 30);
  assert.equal(supporterDaysForAmount(250), 40);
  assert.equal(supporterDaysForAmount(500), 90);
  assert.equal(supporterDaysForAmount(1500), 365);
  assert.equal(supporterDaysForAmount(2500), 365);

  const validLegacy = {
    notification_type: 'card-incoming',
    operation_id: 'op-100',
    amount: '250.00',
    currency: '643',
    datetime: '2026-12-07T18:00:00Z',
    sender: '',
    codepro: 'false',
    label: 'ap_1',
  };
  validLegacy.sha1_hash = signYooMoney(validLegacy);
  // По умолчанию устаревший SHA-1 без HMAC-SHA256 `sign` отклонён
  const defaultLegacyCheck = verifyYooMoneyNotification(validLegacy, fixtureKey);
  assert.equal(defaultLegacyCheck.ok, false);
  assert.equal(defaultLegacyCheck.reason, 'legacy_sha1_disabled');

  // При явном opt-in legacy SHA-1 проверяется и ограничивает withdrawAmount <= amount * 1.06
  assert.equal(verifyYooMoneyNotification(validLegacy, fixtureKey, { allowLegacySha1: true }).ok, true);
  assert.equal(verifyYooMoneyNotification({ ...validLegacy, amount: '999.00' }, fixtureKey, { allowLegacySha1: true }).ok, false);
  const inflatedLegacy = { ...validLegacy, amount: '100.00', withdraw_amount: '9999.00' };
  inflatedLegacy.sha1_hash = signYooMoney(inflatedLegacy);
  const boundedLegacy = verifyYooMoneyNotification(inflatedLegacy, fixtureKey, { allowLegacySha1: true });
  assert.equal(boundedLegacy.ok, true);
  assert.equal(boundedLegacy.withdrawAmount, 106);

  // `operation_id === 'test-notification'` считается тестом даже без `test_notification=true`
  const opTestPayload = { ...validLegacy, operation_id: 'test-notification' };
  delete opTestPayload.sha1_hash;
  opTestPayload.sign = computeYooMoneySign(opTestPayload, fixtureKey);
  const opTestRes = verifyYooMoneyNotification(opTestPayload, fixtureKey);
  assert.equal(opTestRes.ok, true);
  assert.equal(opTestRes.isTest, true);

  // Пустой operation_id на боевом вебхуке отклоняется
  const emptyOp = { ...validLegacy, operation_id: '' };
  delete emptyOp.sha1_hash;
  emptyOp.sign = computeYooMoneySign(emptyOp, fixtureKey);
  assert.equal(verifyYooMoneyNotification(emptyOp, fixtureKey).reason, 'missing_operation_id');

  const codeproSigned = { ...validLegacy, codepro: 'true' };
  delete codeproSigned.sha1_hash;
  codeproSigned.sign = computeYooMoneySign(codeproSigned, fixtureKey);
  assert.equal(verifyYooMoneyNotification(codeproSigned, fixtureKey).reason, 'codepro_protected');

  const now = Date.now();
  const sLow = buildDonateSummary([], { history: [{ operationId: '1', at: now }, { operationId: '2', at: now }] }, { nowMs: now });
  assert.equal(sLow.showMonthlyCount, false);
  const sHigh = buildDonateSummary([], {
    history: [1, 2, 3, 4, 5].map(i => ({ operationId: String(i), at: now })),
  }, { nowMs: now });
  assert.equal(sHigh.showMonthlyCount, true);
  assert.equal(sHigh.monthlySupporters, 5);

  const qp = buildYooMoneyQuickpayParams({
    receiver: '4100119648189567',
    amountRub: 250,
    paymentType: 'AC',
    userId: 42,
  });
  assert.equal(qp.get('receiver'), '4100119648189567');
  assert.equal(qp.get('quickpay-form'), 'button');
  assert.equal(qp.get('paymentType'), 'AC');
  assert.equal(qp.get('sum'), '250');
  assert.equal(qp.get('label'), 'ap_42');
  assert.equal(qp.has('targets'), false);
  assert.equal(isSafeYooMoneyCheckoutUrl('https://yoomoney.ru/transfer/quickpay?requestId=abc_123'), true);
  assert.equal(isSafeYooMoneyCheckoutUrl('https://yoomoney.ru/transfer/quickpay/error?reason=default'), false);
  assert.equal(isSafeYooMoneyCheckoutUrl('https://evil.example/transfer/quickpay?requestId=abc'), false);
});

test('YooMoney webhook grants supporter status, syncs across endpoints and stays idempotent', async () => {
  // 1. Неподдерживающий пользователь не может выбрать рамку
  const deniedFrame = await api('/alapi/profile/supporter', 'POST', { frame: 'sakura' }, tokenUser1);
  assert.equal(deniedFrame.status, 403);

  // 2. Битая подпись и неподписанный SHA-1 без opt-in отклоняются
  const badRes = await fetch(baseUrl + '/alapi/donate/yoomoney-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ operation_id: 'bad', sha1_hash: '0'.repeat(40) }).toString(),
  });
  assert.equal(badRes.status, 403);
  assert.equal((await badRes.json()).reason, 'legacy_sha1_disabled');

  const sha1OnlyPayload = {
    notification_type: 'card-incoming',
    operation_id: 'ym-sha1-blocked',
    amount: '250.00',
    currency: '643',
    datetime: '2026-12-07T18:00:30Z',
    sender: '',
    codepro: 'false',
    label: 'ap_1',
  };
  sha1OnlyPayload.sha1_hash = signYooMoney(sha1OnlyPayload);
  const sha1Blocked = await fetch(baseUrl + '/alapi/donate/yoomoney-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(sha1OnlyPayload).toString(),
  });
  assert.equal(sha1Blocked.status, 403);

  // 3. Тестовое уведомление ЮMoney возвращает 200 и не начисляет статус
  const testPayload = {
    notification_type: 'p2p-incoming',
    operation_id: 'test-notification',
    amount: '100.00',
    currency: '643',
    datetime: '2026-12-07T18:01:00Z',
    sender: '410010000',
    codepro: 'false',
    label: 'ap_1',
    test_notification: 'true',
  };
  testPayload.sign = computeYooMoneySign(testPayload, fixtureKey);
  const testRes = await fetch(baseUrl + '/alapi/donate/yoomoney-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(testPayload).toString(),
  });
  assert.equal(testRes.status, 200);
  const meBefore = await api('/alapi/auth/me', 'GET', null, tokenUser1);
  assert.equal(meBefore.json.supporter.active, false);

  // 4. Синтетический платёж на 250 ₽ начисляет 40 дней статуса и достижение patron.
  const realPayload = {
    notification_type: 'card-incoming',
    operation_id: 'ym-op-777',
    amount: '242.50',
    withdraw_amount: '250.00',
    currency: '643',
    datetime: '2026-12-07T18:05:00Z',
    sender: '',
    codepro: 'false',
    label: 'ap_1_web',
  };
  realPayload.sign = computeYooMoneySign(realPayload, fixtureKey);
  const okRes = await fetch(baseUrl + '/alapi/donate/yoomoney-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(realPayload).toString(),
  });
  assert.equal(okRes.status, 200);
  const okJson = await okRes.json();
  assert.equal(okJson.grantedUserId, 1);
  assert.equal(okJson.days, 40);

  const meAfter = await api('/alapi/auth/me', 'GET', null, tokenUser1);
  assert.equal(meAfter.json.supporter.active, true);
  assert.equal(meAfter.json.supporter.frame, 'kitsune');
  const firstUntil = meAfter.json.supporter.until;

  // 5. Повторный вебхук с тем же operation_id идемпотентен (срок не удваивается)
  const dupRes = await fetch(baseUrl + '/alapi/donate/yoomoney-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(realPayload).toString(),
  });
  assert.equal(dupRes.status, 200);
  assert.equal((await dupRes.json()).duplicate, true);
  const meAfterDup = await api('/alapi/auth/me', 'GET', null, tokenUser1);
  assert.equal(meAfterDup.json.supporter.until, firstUntil);

  // 6. Смена рамки синхронизируется в профиле, комментариях, лидерборде и /alapi/donate/config
  const frameRes = await api('/alapi/profile/supporter', 'POST', { frame: 'sakura', hideName: false }, tokenUser1);
  assert.equal(frameRes.status, 200);
  assert.equal(frameRes.json.supporter.frame, 'sakura');

  const statsRes = await api('/alapi/stats/me', 'GET', null, tokenUser1);
  assert.equal(statsRes.json.supporter.active, true);
  assert.equal(statsRes.json.supporter.frame, 'sakura');
  assert.equal(statsRes.json.achievements.find(a => a.id === 'patron')?.unlocked, true);

  const commentPost = await api('/alapi/comments', 'POST', { animeId: '52991', text: 'Отличная серия!' }, tokenUser1);
  assert.equal(commentPost.status, 200);
  assert.equal(commentPost.json.supporter.active, true);
  assert.equal(commentPost.json.supporter.frame, 'sakura');

  const commentList = await api('/alapi/comments?animeId=52991', 'GET');
  assert.equal(commentList.json[0].supporter.frame, 'sakura');

  const cfg = await api('/alapi/donate/config', 'GET');
  assert.equal(cfg.status, 200);
  assert.equal(cfg.json.yoomoneyReceiver, '4100119648189567');
  assert.equal(cfg.json.showMonthlyCount, false);
  assert.equal(cfg.json.supporters.some(s => s.nick === 'SupporterFan' && s.frame === 'sakura'), true);

  // 7. Админ может выдать и отозвать статус вручную (напр. при переводе без метки)
  const adminGrant = await api('/alapi/admin/supporter', 'POST', { nick: 'SupporterFan', days: 30 }, tokenAdmin);
  assert.equal(adminGrant.status, 200);
  assert.ok(adminGrant.json.supporter.until > firstUntil);
});

test('YooMoney 2026 HMAC-SHA256 sign verification matches official vector and grants supporter without sha1_hash', async () => {
  // Официальный вектор из yoomoney.ru/docs/wallet/using-api/notification-p2p-incoming
  const docParams = {
    notification_type: 'p2p-incoming',
    operation_id: '904035776918098009',
    amount: '0.99',
    withdraw_amount: '1.00',
    currency: '643',
    datetime: '2014-04-28T16:31:28Z',
    sender: '41003188981230',
    codepro: 'false',
    label: 'YM.label.12345',
    test_notification: 'false',
    unaccepted: 'false',
    sha1_hash: '8693ddf402fe5dcc4c4744d466cabada2628148c',
  };
  assert.equal(
    computeYooMoneySign(docParams, 'secret123'),
    '4bedafb2449a' + 'c38785e806398b87af91926322e64835692ebadd9b22c2edea41',
  );

  // Реальный формат 2026 года: без sha1_hash, только HMAC-SHA256 `sign`
  const modernPayload = {
    notification_type: 'card-incoming',
    operation_id: 'op-modern-sign-1',
    amount: '242.50',
    withdraw_amount: '250.00',
    currency: '643',
    datetime: '2026-12-13T17:41:00Z',
    sender: '',
    codepro: 'false',
    label: 'ap_1',
    operation_label: '30f1',
    bill_id: '',
  };
  modernPayload.sign = computeYooMoneySign(modernPayload, fixtureKey);

  const verified = verifyYooMoneyNotification(modernPayload, fixtureKey);
  assert.equal(verified.ok, true);
  assert.equal(verified.userId, 1);

  const badVerified = verifyYooMoneyNotification({ ...modernPayload, amount: '999.00' }, fixtureKey);
  assert.equal(badVerified.ok, false);
  assert.equal(badVerified.reason, 'sign_mismatch');

  const res = await fetch(baseUrl + '/alapi/donate/yoomoney-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(modernPayload).toString(),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.grantedUserId, 1);
  assert.equal(body.days, 40);
});

test('buildDonateSummary computes aggregate monthly goal progress and legend tier without leaking personal amounts', () => {
  const now = Date.UTC(2026, 11, 14, 17, 0, 0); // 14 декабря 2026 UTC
  const users = [
    {
      id: 10,
      nick: 'RegularKeeper',
      avatar: 1,
      supporterUntil: now + 30 * 86400 * 1000,
      supporterSince: now - 1000,
      supporterTotalRub: 250,
      supporterFrame: 'neon',
    },
    {
      id: 20,
      nick: 'SeniorPatron',
      avatar: 2,
      supporterUntil: now + 300 * 86400 * 1000,
      supporterSince: now - 5000,
      supporterTotalRub: 1000,
      supporterFrame: 'sakura',
    },
  ];
  const donationsDb = {
    history: [
      { operationId: 'op-old', amount: 900, at: Date.UTC(2026, 10, 20, 12, 0, 0) }, // ноябрь — не входит
      { operationId: 'op-1', userId: 10, amount: 242.5, withdrawAmount: 250, at: now - 3600 * 1000 },
      { operationId: 'op-2', userId: 20, amount: 1000, at: now - 1800 * 1000 },
    ],
  };

  const summary = buildDonateSummary(users, donationsDb, { nowMs: now, monthlyGoalRub: 3000 });
  assert.equal(summary.monthlyCollectedRub, 1250);
  assert.equal(summary.monthlyGoalRub, 3000);
  assert.equal(summary.monthlyPercent, 42);
  assert.equal(summary.monthlyLabel, 'декабрь');
  // Без вечного ранга legend: при равном стаже (1 мес.) сверху идёт более свежий Хранитель, без сумм у ников
  assert.equal(summary.supporters[0].nick, 'RegularKeeper');
  assert.equal(summary.supporters[0].tier, 'keeper');
  assert.equal(summary.supporters[1].nick, 'SeniorPatron');
  assert.equal(summary.supporters[1].tier, 'keeper');
  assert.equal('supporterTotalRub' in summary.supporters[0], false);
  assert.equal('amount' in summary.supporters[0], false);
});

test('unified timed Keeper revokes status, theme, banner, board and TG tag immediately on expiry while keeping streak in grace window', () => {
  const {
    DAY_MS,
    GRACE_MS,
    applyPatronGrant,
    applyPlusGrant,
    supporterPublicInfo,
    telegramTagForStatus,
  } = require('../donate');

  const now = Date.UTC(2026, 11, 21, 12, 0, 0);
  // 1. Оплаченный Хранитель на 500 ₽ получает 90 дней (без patronPermanent)
  const u = { id: 99, nick: 'TimedKeeper', avatar: 1, supporterFrame: 'none' };
  const granted = applyPatronGrant(u, { amountRub: 500, nowMs: now });
  assert.equal(granted.plusBonusDays, 90);
  assert.equal(granted.patronActive, true);
  assert.equal(u.patronPermanent, false);

  const activeInfo = supporterPublicInfo(u, now + 1000);
  assert.equal(activeInfo.active, true);
  assert.equal(activeInfo.plusActive, true);
  assert.equal(activeInfo.patronActive, true);
  assert.equal(activeInfo.tier, 'keeper');
  assert.equal(activeInfo.patronTier, 'keeper');
  assert.equal(activeInfo.tgTag, 'Хранитель');

  // Пользователь включает OLED-тему и обложку
  u.supporterFrame = 'frost';
  u.accentTheme = 'oled';
  u.bannerPreset = 'cyber';
  const styled = supporterPublicInfo(u, now + 1000);
  assert.equal(styled.frame, 'frost');
  assert.equal(styled.accentTheme, 'oled');
  assert.equal(styled.banner, 'cyber');

  // 2. Ровно в момент истечения срока (nowMs === until) снимается ВСЁ сразу — даже если patronPermanent был true в старой записи
  u.patronPermanent = true;
  const expiredAt = granted.until;
  const expiredInfo = supporterPublicInfo(u, expiredAt);
  assert.equal(expiredInfo.active, false);
  assert.equal(expiredInfo.plusActive, false);
  assert.equal(expiredInfo.patronActive, false);
  assert.equal(expiredInfo.tier, null);
  assert.equal(expiredInfo.patronTier, null);
  assert.equal(expiredInfo.until, null);
  assert.equal(expiredInfo.plusUntil, null);
  assert.equal(expiredInfo.frame, 'none');
  assert.equal(expiredInfo.accentTheme, 'default');
  assert.equal(expiredInfo.banner, 'none');
  assert.equal(expiredInfo.bannerRev, 0);
  assert.equal(expiredInfo.tgTag, '');
  assert.equal(expiredInfo.plusGrace, true); // только для стажа при продлении

  // На доске Главной после истечения срока пользователя нет
  const boardAfter = buildDonateSummary([u], { history: [] }, { nowMs: expiredAt });
  assert.equal(boardAfter.supporters.length, 0);

  // 3. Продление внутри 5-дневного GRACE_MS сохраняет стаж, но возвращает доступ только после оплаты
  const prevStreak = u.plusMonthsStreak;
  applyPatronGrant(u, { amountRub: 100, nowMs: expiredAt + GRACE_MS - 1000 });
  assert.equal(u.plusMonthsStreak, prevStreak + 1);
  assert.equal(supporterPublicInfo(u, expiredAt + GRACE_MS).patronActive, true);

  // 4. Бесплатный 3-дневный авто-триал даёт оформление, но БЕЗ доски и БЕЗ тега в ТГ
  const trialUser = { id: 100, nick: 'TrialUser', avatar: 2 };
  applyPlusGrant(trialUser, { days: 3, nowMs: now, isTrial: true });
  const tInfo = supporterPublicInfo(trialUser, now + 1000);
  assert.equal(tInfo.active, true);
  assert.equal(tInfo.plusActive, true);
  assert.equal(tInfo.patronActive, false);
  assert.equal(tInfo.tgTag, '');
  assert.equal(telegramTagForStatus({ plusActive: true, patronActive: false }), '');
  const boardTrial = buildDonateSummary([trialUser], { history: [] }, { nowMs: now + 1000 });
  assert.equal(boardTrial.supporters.length, 0);
});

test('SUP-01 separates operations, accounts, guests, active Keepers, handles 10/49/50/199 thresholds and Moscow month rollover with delayed confirmation', async () => {
  const {
    MIN_DONATE_RUB,
    MIN_SUPPORTER_RUB,
    moscowMonthBounds,
    resolveDelayedPaidAt,
    applyVerifiedPayment,
  } = require('../donate');

  assert.equal(MIN_DONATE_RUB, 10);
  assert.equal(MIN_SUPPORTER_RUB, 50);
  assert.equal(supporterDaysForAmount(10), 0);
  assert.equal(supporterDaysForAmount(49), 0);
  assert.equal(supporterDaysForAmount(50), 8);
  assert.equal(supporterDaysForAmount(199), 30);

  // 10 ₽ и 49 ₽ на авторизованном аккаунте НЕ начисляют статус Хранителя
  const u10 = { id: 501, nick: 'SmallDonor' };
  const r10 = applyVerifiedPayment(u10, { kind: 'patron', amountRub: 10, nowMs: Date.UTC(2026, 11, 20) });
  assert.equal(r10.applied, false);
  assert.equal(r10.days, 0);
  const r49 = applyVerifiedPayment(u10, { kind: 'patron', amountRub: 49, nowMs: Date.UTC(2026, 11, 20) });
  assert.equal(r49.applied, false);
  assert.equal(r49.days, 0);
  const r50 = applyVerifiedPayment(u10, { kind: 'patron', amountRub: 50, nowMs: Date.UTC(2026, 11, 20) });
  assert.equal(r50.applied, true);
  assert.equal(r50.days, 8);

  // Граница месяца по Europe/Moscow:
  // 2026-12-31T20:55:00Z == 2026-12-31 23:55 МСК (декабрь)
  // 2026-12-31T21:05:00Z == 2027-01-01 00:05 МСК (январь)
  const decLatePaidAt = Date.UTC(2026, 11, 31, 20, 55, 0);
  const janEarlyWebhookAt = Date.UTC(2026, 11, 31, 21, 5, 0);
  const janMidNow = Date.UTC(2027, 0, 10, 12, 0, 0);
  assert.equal(moscowMonthBounds(decLatePaidAt).monthKey, '2026-12');
  assert.equal(moscowMonthBounds(janEarlyWebhookAt).monthKey, '2027-01');
  // Отложенный вебхук (10 минут задержки) сохраняет исходный paidAt декабря
  assert.equal(resolveDelayedPaidAt(decLatePaidAt, janEarlyWebhookAt), decLatePaidAt);

  const users = [
    { id: 10, nick: 'VisibleKeeper', avatar: 1, supporterUntil: janMidNow + 20 * 86400_000, paidKeeper: true, supporterTotalRub: 199 },
    { id: 11, nick: 'HiddenKeeper', avatar: 2, supporterUntil: janMidNow + 20 * 86400_000, paidKeeper: true, supporterTotalRub: 499, supporterHideName: true },
    { id: 12, nick: 'FreeTrial', avatar: 3, plusUntil: janMidNow + 2 * 86400_000, lastGrantIsTrial: true },
  ];
  const donationsDb = {
    history: [
      // Отложенное подтверждение декабрьского платежа, пришедшее в январе — должно остаться в 2026-12
      { operationId: 'op-dec-delayed', userId: 10, amount: 199, paidAt: decLatePaidAt, at: janEarlyWebhookAt },
      // Две операции одного аккаунта в январе (49 ₽ + 199 ₽) + одна гостевая операция (10 ₽)
      { operationId: 'op-jan-acc-49', userId: 10, amount: 49, paidAt: Date.UTC(2027, 0, 2, 10, 0, 0), at: Date.UTC(2027, 0, 2, 10, 0, 0) },
      { operationId: 'op-jan-acc-199', userId: 10, amount: 199, paidAt: Date.UTC(2027, 0, 5, 10, 0, 0), at: Date.UTC(2027, 0, 5, 10, 0, 0) },
      { operationId: 'op-jan-guest-10', userId: null, amount: 10, paidAt: Date.UTC(2027, 0, 6, 10, 0, 0), at: Date.UTC(2027, 0, 6, 10, 0, 0) },
    ],
  };

  const decSummary = buildDonateSummary(users, donationsDb, { nowMs: decLatePaidAt + 60_000 });
  assert.equal(decSummary.monthKey, '2026-12');
  assert.equal(decSummary.monthlyCollectedRub, 199);
  assert.equal(decSummary.operationsThisMonth, 1);
  assert.equal(decSummary.accountsThisMonth, 1);
  assert.equal(decSummary.guestOperationsThisMonth, 0);

  const janSummary = buildDonateSummary(users, donationsDb, { nowMs: janMidNow });
  assert.equal(janSummary.monthKey, '2027-01');
  assert.equal(janSummary.monthlyCollectedRub, 258); // 49 + 199 + 10 (без отложенного декабрьского 199!)
  assert.equal(janSummary.operationsThisMonth, 3);
  assert.equal(janSummary.accountsThisMonth, 1);
  assert.equal(janSummary.guestOperationsThisMonth, 1);
  assert.equal(janSummary.activeKeepersCount, 2); // VisibleKeeper + HiddenKeeper (без FreeTrial)
  assert.equal(janSummary.publicKeepersCount, 1); // только VisibleKeeper на доске
  assert.equal(janSummary.minDonateRub, 10);
  assert.equal(janSummary.keeperThresholdRub, 50);
  assert.equal(janSummary.allMonthlyStagesReached, false);

  // Проверка состояния «все этапы закрыты» (>= 10 000 ₽)
  const fullSummary = buildDonateSummary(users, {
    history: [{ operationId: 'op-big', userId: 10, amount: 10500, paidAt: janMidNow - 1000, at: janMidNow }],
  }, { nowMs: janMidNow });
  assert.equal(fullSummary.allMonthlyStagesReached, true);

  // Интеграционная проверка через живой шлюз: гость (10 ₽) и авторизованный (49 ₽) без статуса Хранителя
  const nowIso = new Date().toISOString();
  const guestPayload = {
    notification_type: 'card-incoming',
    operation_id: 'op-sup01-guest-10',
    amount: '10.00',
    currency: '643',
    datetime: nowIso,
    sender: '',
    codepro: 'false',
    label: '',
  };
  guestPayload.sign = computeYooMoneySign(guestPayload, fixtureKey);
  const gRes = await fetch(baseUrl + '/alapi/donate/yoomoney-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(guestPayload).toString(),
  });
  assert.equal(gRes.status, 200);
  const gJson = await gRes.json();
  assert.equal(gJson.grantedUserId, null);
  assert.equal(gJson.days, 0);

  const lowAuthPayload = {
    notification_type: 'card-incoming',
    operation_id: 'op-sup01-auth-49',
    amount: '49.00',
    currency: '643',
    datetime: nowIso,
    sender: '',
    codepro: 'false',
    label: 'ap_2_don',
  };
  lowAuthPayload.sign = computeYooMoneySign(lowAuthPayload, fixtureKey);
  const aRes = await fetch(baseUrl + '/alapi/donate/yoomoney-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(lowAuthPayload).toString(),
  });
  assert.equal(aRes.status, 200);
  const aJson = await aRes.json();
  assert.equal(aJson.grantedUserId, null);
  assert.equal(aJson.days, 0);

  const cfgAfter = await api('/alapi/donate/config', 'GET');
  assert.equal(cfgAfter.status, 200);
  assert.equal(cfgAfter.json.minDonateRub, 10);
  assert.equal(cfgAfter.json.keeperThresholdRub, 50);
  assert.ok(cfgAfter.json.guestOperationsThisMonth >= 1);
  assert.ok(cfgAfter.json.accountsThisMonth >= 1);
  assert.ok(cfgAfter.json.operationsThisMonth >= 2);
});

test('SUP-01: /alapi/donate/pay promises «Хранитель» only when amount >= 50 RUB and recipient username is present', async () => {
  const fetchPayHtml = async (query, token) => {
    const res = await fetch(`${baseUrl}/alapi/donate/pay?${query}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    assert.equal(res.status, 200);
    return res.text();
  };

  // С авторизованным пользователем (username = SupporterFan):
  // 10 ₽ и 49 ₽ НЕ обещают «Хранитель», но указывают аккаунт и порог 50 ₽.
  for (const smallSum of [10, 49]) {
    const html = await fetchPayHtml(`sum=${smallSum}&plan=don`, tokenUser1);
    assert.match(html, /SupporterFan/);
    assert.doesNotMatch(html, /Хранитель/, `sum=${smallSum} must not promise Хранитель`);
    assert.match(html, /50(?:&nbsp;|\s)₽/);
  }

  // 50 ₽ (своя сумма на границе порога) и 199 ₽ (тариф и своя сумма) обещают «Хранитель».
  const html50 = await fetchPayHtml('sum=50&plan=don', tokenUser1);
  assert.match(html50, /SupporterFan/);
  assert.match(html50, /Хранитель/);

  const html199Custom = await fetchPayHtml('sum=199&plan=don', tokenUser1);
  assert.match(html199Custom, /SupporterFan/);
  assert.match(html199Custom, /Хранитель/);

  const html199Plan = await fetchPayHtml('sum=199&plan=plus1m', tokenUser1);
  assert.match(html199Plan, /SupporterFan/);
  assert.match(html199Plan, /Хранитель.*1 месяц/);
  assert.match(html199Plan, /30 дн\./);
  for (const [amount, days] of [[50, 8], [499, 90], [500, 90], [699, 135], [900, 180], [1491, 365]]) {
    const html = await fetchPayHtml(`sum=${amount}&plan=don`, tokenUser1);
    assert.ok(html.includes(`>${days} дн.</strong>`), `Срок до оплаты при сумме ${amount}`);
  }

  // Без авторизации (гость): для 10, 49, 50 и 199 ₽ нет ни имени получателя, ни обещания «Хранитель».
  for (const sum of [10, 49, 50, 199]) {
    const html = await fetchPayHtml(`sum=${sum}&plan=don`, null);
    assert.doesNotMatch(html, /SupporterFan/);
    assert.doesNotMatch(html, /Хранитель/, `guest sum=${sum} must not promise Хранитель`);
  }
});

test('Хранитель: подписанная сумма до комиссии, допуск тарифа и повтор уведомления', async () => {
  for (const [net, gross, label, expectedDays] of [
    ['48.50', '50.00', 'don', 8],
    ['49.99', null, 'don', 0],
    ['475.00', null, 'don', 85],
    ['475.00', null, 'plus3m', 90],
    ['474.99', null, 'plus3m', 85],
    ['970.00', '1000.00', 'plus3m', 212],
    ['1415.00', null, 'plus1y', 365],
  ]) {
    const payload = {
      notification_type: 'card-incoming',
      operation_id: 'local-duration-' + label + '-' + net,
      amount: net,
      ...(gross === null ? {} : { withdraw_amount: gross }),
      currency: '643',
      datetime: new Date().toISOString(),
      sender: '',
      codepro: 'false',
      label: 'ap_1_' + label,
    };
    payload.sign = computeYooMoneySign(payload, fixtureKey);
    async function notify() {
      const response = await fetch(baseUrl + '/alapi/donate/yoomoney-webhook', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(payload).toString(),
      });
      assert.equal(response.status, 200);
      return response.json();
    }
    const result = await notify();
    assert.equal(result.ok, true);
    assert.equal(result.days, expectedDays, label + ' ' + net);
    assert.equal((await notify()).duplicate, true);
  }
});

test('Q2-B5 (КП-3): unlinking deleted user donations preserves monthlyCollectedRub, operationsThisMonth, and monthlySupporters without flipping showMonthlyCount or counting guests', async () => {
  const { unlinkDonationsForUser } = require('../account-deletion');
  const now = Date.UTC(2026, 11, 15, 12, 0, 0);

  // Сценарий 1: 4 человека, 5 платежей, первый платил дважды ([1, 1, 2, 3, 4] по 100 ₽, без активных Хранителей)
  const db5 = {
    operations: {
      op1: { operationId: 'op1', userId: 1, grantedUserId: 1, amount: 100, withdrawAmount: 100, at: now - 5000, paidAt: now - 5000, provider: 'yoomoney' },
      op2: { operationId: 'op2', userId: 1, grantedUserId: 1, amount: 100, withdrawAmount: 100, at: now - 4000, paidAt: now - 4000, provider: 'yoomoney' },
      op3: { operationId: 'op3', userId: 2, grantedUserId: 2, amount: 100, withdrawAmount: 100, at: now - 3000, paidAt: now - 3000, provider: 'yoomoney' },
      op4: { operationId: 'op4', userId: 3, grantedUserId: 3, amount: 100, withdrawAmount: 100, at: now - 2000, paidAt: now - 2000, provider: 'yoomoney' },
      op5: { operationId: 'op5', userId: 4, grantedUserId: 4, amount: 100, withdrawAmount: 100, at: now - 1000, paidAt: now - 1000, provider: 'yoomoney' },
    },
    history: [
      { operationId: 'op1', userId: 1, grantedUserId: 1, amount: 100, withdrawAmount: 100, at: now - 5000, paidAt: now - 5000, provider: 'yoomoney' },
      { operationId: 'op2', userId: 1, grantedUserId: 1, amount: 100, withdrawAmount: 100, at: now - 4000, paidAt: now - 4000, provider: 'yoomoney' },
      { operationId: 'op3', userId: 2, grantedUserId: 2, amount: 100, withdrawAmount: 100, at: now - 3000, paidAt: now - 3000, provider: 'yoomoney' },
      { operationId: 'op4', userId: 3, grantedUserId: 3, amount: 100, withdrawAmount: 100, at: now - 2000, paidAt: now - 2000, provider: 'yoomoney' },
      { operationId: 'op5', userId: 4, grantedUserId: 4, amount: 100, withdrawAmount: 100, at: now - 1000, paidAt: now - 1000, provider: 'yoomoney' },
    ],
  };

  const before5 = buildDonateSummary([], db5, { nowMs: now });
  assert.equal(before5.monthlyCollectedRub, 500);
  assert.equal(before5.operationsThisMonth, 5);
  assert.equal(before5.monthlySupporters, 4);
  assert.equal(before5.showMonthlyCount, false);
  assert.equal(before5.guestOperationsThisMonth, 0);
  assert.equal(before5.accountsThisMonth, 4);
  assert.equal(before5.activeKeepersCount, 0);

  const unlinkRes = unlinkDonationsForUser(db5, 1);
  assert.equal(unlinkRes.changed, true);
  assert.match(unlinkRes.unlinkedGroup, /^del_[0-9a-f]{16}$/);

  // Оба контейнера (operations и history) отвязаны синхронно с одним unlinkedGroup
  for (const opId of ['op1', 'op2']) {
    assert.equal(db5.operations[opId].userId, null);
    assert.equal(db5.operations[opId].grantedUserId, null);
    assert.equal(db5.operations[opId].unlinkedAccount, true);
    assert.equal(db5.operations[opId].unlinkedGroup, unlinkRes.unlinkedGroup);
    const h = db5.history.find((item) => item.operationId === opId);
    assert.equal(h.userId, null);
    assert.equal(h.grantedUserId, null);
    assert.equal(h.unlinkedAccount, true);
    assert.equal(h.unlinkedGroup, unlinkRes.unlinkedGroup);
  }
  // Платежи других пользователей не затронуты
  assert.equal(db5.operations.op3.userId, 2);
  assert.equal(db5.operations.op4.userId, 3);
  assert.equal(db5.operations.op5.userId, 4);

  const after5 = buildDonateSummary([], db5, { nowMs: now });
  assert.equal(after5.monthlyCollectedRub, 500);
  assert.equal(after5.operationsThisMonth, 5);
  assert.equal(after5.monthlySupporters, 4, 'monthlySupporters must NOT grow 4 -> 5 after unlinking');
  assert.equal(after5.showMonthlyCount, false, 'showMonthlyCount must NOT flip false -> true');
  assert.equal(after5.guestOperationsThisMonth, 0, 'unlinked account payments must NOT become guest operations');
  assert.equal(after5.accountsThisMonth, 3);
  assert.equal(after5.activeKeepersCount, 0);

  // Повторный вызов идемпотентен
  const replayRes = unlinkDonationsForUser(db5, 1);
  assert.equal(replayRes.changed, false);

  // Сценарий 2: один человек платил дважды ([1, 1] по 100 ₽)
  const db2 = {
    operations: {
      s1: { operationId: 's1', userId: 1, grantedUserId: 1, amount: 100, at: now - 2000, paidAt: now - 2000, provider: 'yoomoney' },
      s2: { operationId: 's2', userId: 1, grantedUserId: 1, amount: 100, at: now - 1000, paidAt: now - 1000, provider: 'yoomoney' },
    },
    history: [
      { operationId: 's1', userId: 1, grantedUserId: 1, amount: 100, at: now - 2000, paidAt: now - 2000, provider: 'yoomoney' },
      { operationId: 's2', userId: 1, grantedUserId: 1, amount: 100, at: now - 1000, paidAt: now - 1000, provider: 'yoomoney' },
    ],
  };
  unlinkDonationsForUser(db2, 1);
  const after2 = buildDonateSummary([], db2, { nowMs: now });
  assert.equal(after2.monthlyCollectedRub, 200);
  assert.equal(after2.operationsThisMonth, 2);
  assert.equal(after2.monthlySupporters, 1);
  assert.equal(after2.showMonthlyCount, false);
  assert.equal(after2.guestOperationsThisMonth, 0);
  assert.equal(after2.accountsThisMonth, 0);

  // Отрицательный контроль: запись с unlinkedAccount: true БЕЗ unlinkedGroup НЕ падает в op:${operationId}
  const legacyUnlinked = buildDonateSummary([], {
    history: [
      { operationId: 'leg-1', userId: null, unlinkedAccount: true, amount: 100, at: now - 2000 },
      { operationId: 'leg-2', userId: null, unlinkedAccount: true, amount: 100, at: now - 1000 },
    ],
  }, { nowMs: now });
  assert.equal(legacyUnlinked.monthlySupporters, 1);
  assert.equal(legacyUnlinked.guestOperationsThisMonth, 0);
  assert.equal(legacyUnlinked.accountsThisMonth, 0);

  // Живая проверка идемпотентности вебхука ЮMoney после удаления аккаунта
  const delPass = 'Kp3DeletePass-2026!'; // gitleaks:allow
  const regKp3 = await api('/alapi/auth/register', 'POST', {
    nick: 'Kp3Donor',
    email: 'kp3donor@anipulse-fixture.org',
    password: delPass,
    acceptTerms: true,
    privacyConsent: true,
  });
  assert.equal(regKp3.status, 200);
  const kp3Uid = regKp3.json.userId;
  const kp3Token = regKp3.json.token;

  const ops = ['ym-kp3-op-1', 'ym-kp3-op-2'];
  const payloads = ops.map((opId) => {
    const p = {
      notification_type: 'card-incoming',
      operation_id: opId,
      amount: '100.00',
      withdraw_amount: '100.00',
      currency: '643',
      datetime: new Date().toISOString(),
      sender: '',
      codepro: 'false',
      label: `ap_${kp3Uid}_don`,
    };
    p.sign = computeYooMoneySign(p, fixtureKey);
    return p;
  });
  for (const p of payloads) {
    const r = await fetch(baseUrl + '/alapi/donate/yoomoney-webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(p).toString(),
    });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).grantedUserId, kp3Uid);
  }

  const delRes = await api('/alapi/auth/delete-account', 'POST', { confirm: 'DELETE', password: delPass }, kp3Token);
  assert.equal(delRes.status, 200);

  // Повторный вебхук по любому из двух operation_id удалённого пользователя обязан отклоняться как дубль
  for (const p of payloads) {
    const dup = await fetch(baseUrl + '/alapi/donate/yoomoney-webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(p).toString(),
    });
    assert.equal(dup.status, 200);
    const dupJson = await dup.json();
    assert.equal(dupJson.duplicate, true);
  }
});
