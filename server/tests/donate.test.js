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

after(() => {
  if (gateway && !gateway.killed) gateway.kill();
  fs.rmSync(data, { recursive: true, force: true });
});

test('donate unit helpers validate labels, durations, signatures and monthly count threshold', () => {
  assert.equal(parseDonateLabel('ap_42'), 42);
  assert.equal(parseDonateLabel('ap_42_web123'), 42);
  assert.equal(parseDonateLabel('random_42'), null);
  assert.equal(parseDonateLabel('ap_0'), null);

  assert.equal(supporterDaysForAmount(20), 0);
  assert.equal(supporterDaysForAmount(50), 30);
  assert.equal(supporterDaysForAmount(100), 30);
  assert.equal(supporterDaysForAmount(250), 75);
  assert.equal(supporterDaysForAmount(1500), 365);

  const valid = {
    notification_type: 'card-incoming',
    operation_id: 'op-100',
    amount: '250.00',
    currency: '643',
    datetime: '2026-12-07T18:00:00Z',
    sender: '',
    codepro: 'false',
    label: 'ap_1',
  };
  valid.sha1_hash = signYooMoney(valid);
  assert.equal(verifyYooMoneyNotification(valid, fixtureKey).ok, true);
  assert.equal(verifyYooMoneyNotification({ ...valid, amount: '999.00' }, fixtureKey).ok, false);
  assert.equal(verifyYooMoneyNotification({ ...valid, codepro: 'true', sha1_hash: signYooMoney({ ...valid, codepro: 'true' }) }, fixtureKey).reason, 'codepro_protected');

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

  // 2. Битая подпись вебхука отклоняется
  const badRes = await fetch(baseUrl + '/alapi/donate/yoomoney-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ operation_id: 'bad', sha1_hash: '0'.repeat(40) }).toString(),
  });
  assert.equal(badRes.status, 403);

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
  testPayload.sha1_hash = signYooMoney(testPayload);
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
  realPayload.sha1_hash = signYooMoney(realPayload);
  const okRes = await fetch(baseUrl + '/alapi/donate/yoomoney-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(realPayload).toString(),
  });
  assert.equal(okRes.status, 200);
  const okJson = await okRes.json();
  assert.equal(okJson.grantedUserId, 1);
  assert.equal(okJson.days, 75);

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
  assert.equal(body.days, 75);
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
  // Старшие меценаты (legend, >= 1000 ₽) всегда идут первыми, без сумм в рублях у ников
  assert.equal(summary.supporters[0].nick, 'SeniorPatron');
  assert.equal(summary.supporters[0].tier, 'legend');
  assert.equal(summary.supporters[1].nick, 'RegularKeeper');
  assert.equal(summary.supporters[1].tier, 'keeper');
  assert.equal('supporterTotalRub' in summary.supporters[0], false);
  assert.equal('amount' in summary.supporters[0], false);
});
