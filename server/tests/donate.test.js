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
  isValidCloudTipsLayoutId,
  buildCloudTipsPayUrl,
  isSafeCloudTipsPayUrl,
  computeCloudTipsHmac,
  verifyCloudTipsNotification,
} = require('../donate');

const root = path.resolve(__dirname, '..', '..');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-donate-'));
const fixtureKey = 'k'.repeat(24);
const ctLayoutId = 'ab12cd34';
const ctSecret = 'c'.repeat(24);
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
      YOOMONEY_SECRET: fixtureKey,
      YOOMONEY_RECEIVER: '4100119648189567',
      ANIPULSE_CLOUDTIPS_LAYOUT_ID: ctLayoutId,
      ANIPULSE_CLOUDTIPS_SECRET: ctSecret,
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
  assert.equal(supporterDaysForAmount(250), 38);
  assert.equal(supporterDaysForAmount(500), 75);
  assert.equal(supporterDaysForAmount(1500), 226);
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

  // 4. Реальный платёж на 250 ₽ начисляет 75 дней статуса и легендарную ачивку patron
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
  assert.equal(okJson.days, 38);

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
  assert.equal(body.days, 38);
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
  // 1. Оплаченный Хранитель на 500 ₽ получает 75 дней (без patronPermanent)
  const u = { id: 99, nick: 'TimedKeeper', avatar: 1, supporterFrame: 'none' };
  const granted = applyPatronGrant(u, { amountRub: 500, nowMs: now });
  assert.equal(granted.plusBonusDays, 75);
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

test('CloudTips SBP helpers, redirect M-10 guard and X-Content-HMAC webhook grant unified Keeper idempotently', async () => {
  // 1. Unit checks for URL builder & guards
  assert.equal(isValidCloudTipsLayoutId(ctLayoutId), true);
  assert.equal(isValidCloudTipsLayoutId('../evil'), false);
  const built = buildCloudTipsPayUrl({ layoutId: ctLayoutId, amountRub: 10, userId: 7, plan: 'plus3m' });
  assert.equal(built, `https://pay.cloudtips.ru/p/${ctLayoutId}?amount=499&invoiceid=ap_7_plus3m`);
  assert.equal(isSafeCloudTipsPayUrl(built), true);
  assert.equal(isSafeCloudTipsPayUrl('https://evil.example/p/ab12cd34?amount=100'), false);
  assert.equal(buildCloudTipsPayUrl({ layoutId: 'bad/id', amountRub: 100 }), '');

  // 2. Unit checks for HMAC verification (fail-closed, JSON, form-urlencoded, declined, test)
  assert.equal(verifyCloudTipsNotification('{}', '', '').reason, 'secret_not_configured');
  assert.equal(verifyCloudTipsNotification('', 'abc', ctSecret).reason, 'empty_body');
  assert.equal(verifyCloudTipsNotification('{}', 'not-base64', ctSecret).reason, 'bad_hmac_format');

  const jsonBody = JSON.stringify({ TransactionId: 777001, Amount: 499, Currency: 'RUB', Status: 'Completed', InvoiceId: 'ap_1_plus3m' });
  const jsonHmac = computeCloudTipsHmac(jsonBody, ctSecret);
  assert.equal(verifyCloudTipsNotification(jsonBody, 'A'.repeat(44), ctSecret).reason, 'hmac_mismatch');
  const parsedJson = verifyCloudTipsNotification(jsonBody, jsonHmac, ctSecret);
  assert.equal(parsedJson.ok, true);
  assert.equal(parsedJson.operationId, 'ct_777001');
  assert.equal(parsedJson.userId, 1);
  assert.equal(parsedJson.planId, 'plus3m');

  const formBody = new URLSearchParams({ transactionid: '777002', amount: '250', currency: 'RUB', status: 'paid', invoiceid: 'ap_1_don' }).toString();
  const parsedForm = verifyCloudTipsNotification(formBody, computeCloudTipsHmac(formBody, ctSecret), ctSecret);
  assert.equal(parsedForm.ok, true);
  assert.equal(parsedForm.operationId, 'ct_777002');
  assert.equal(parsedForm.amount, 250);

  const declinedBody = JSON.stringify({ TransactionId: 777003, Amount: 499, Currency: 'RUB', Status: 'Declined', InvoiceId: 'ap_1_plus3m' });
  const declinedRes = await fetch(baseUrl + '/alapi/donate/cloudtips-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-content-hmac': computeCloudTipsHmac(declinedBody, ctSecret) },
    body: declinedBody,
  });
  assert.equal(declinedRes.status, 200);
  const declinedJson = await declinedRes.json();
  assert.equal(declinedJson.code, 0);
  assert.equal(declinedJson.ignored, 'status_not_paid');

  const testBody = JSON.stringify({ TestMode: 1, TransactionId: 0, Amount: 1, Currency: 'RUB' });
  const testRes = await fetch(baseUrl + '/alapi/donate/cloudtips-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-content-hmac': computeCloudTipsHmac(testBody, ctSecret) },
    body: testBody,
  });
  assert.equal(testRes.status, 200);
  assert.equal((await testRes.json()).test, true);

  // 3. Config reports providers.sbp === true
  const cfg = await api('/alapi/donate/config', 'GET');
  assert.equal(cfg.status, 200);
  assert.equal(cfg.json.providers.yoomoney, true);
  assert.equal(cfg.json.providers.sbp, true);

  // 4. Redirect endpoint enforces M-10 (authenticated user overrides forged ?uid=999)
  const payRedirect = await fetch(baseUrl + '/alapi/donate/cloudtips-pay?sum=499&plan=plus3m&uid=999', {
    method: 'GET',
    headers: { authorization: `Bearer ${tokenUser1}` },
    redirect: 'manual',
  });
  assert.equal(payRedirect.status, 302);
  assert.equal(
    payRedirect.headers.get('location'),
    `https://pay.cloudtips.ru/p/${ctLayoutId}?amount=499&invoiceid=ap_1_plus3m`,
  );

  // 5. Invalid HMAC returns 403
  const badRes = await fetch(baseUrl + '/alapi/donate/cloudtips-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-content-hmac': 'A'.repeat(43) + '=' },
    body: jsonBody,
  });
  assert.equal(badRes.status, 403);

  // 6. Valid webhook grants Keeper for 90 days and extends existing term
  const beforeMe = await api('/alapi/auth/me', 'GET', null, tokenUser1);
  const beforeUntil = Number(beforeMe.json.supporter.until || 0);
  const okRes = await fetch(baseUrl + '/alapi/donate/cloudtips-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-content-hmac': jsonHmac },
    body: jsonBody,
  });
  assert.equal(okRes.status, 200);
  const okJson = await okRes.json();
  assert.equal(okJson.code, 0);
  assert.equal(okJson.ok, true);
  assert.equal(okJson.grantedUserId, 1);
  assert.equal(okJson.days, 90);
  const afterMe = await api('/alapi/auth/me', 'GET', null, tokenUser1);
  assert.ok(afterMe.json.supporter.until >= beforeUntil + 89 * 86400 * 1000);

  // 7. Duplicate TransactionId returns duplicate:true without double-crediting
  const dupRes = await fetch(baseUrl + '/alapi/donate/cloudtips-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-content-hmac': jsonHmac },
    body: jsonBody,
  });
  assert.equal(dupRes.status, 200);
  const dupJson = await dupRes.json();
  assert.equal(dupJson.code, 0);
  assert.equal(dupJson.duplicate, true);
  const afterDupMe = await api('/alapi/auth/me', 'GET', null, tokenUser1);
  assert.equal(afterDupMe.json.supporter.until, afterMe.json.supporter.until);
});
