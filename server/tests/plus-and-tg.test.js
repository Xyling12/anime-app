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
  parseDonateLabelMeta,
  computeYooMoneySign,
  buildDonateSummary,
  buildYooMoneyQuickpayParams,
  telegramTagForStatus,
} = require('../donate');

const root = path.resolve(__dirname, '..', '..');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-plus-'));
const fixtureKey = 'p'.repeat(24);
const edgeSecret = 'e'.repeat(32);
let gateway, baseUrl, tokenFree, tokenAdmin;

function hash(value) {
  const salt = 'plus-test-salt';
  return `${salt}:${crypto.scryptSync(value, salt, 32).toString('hex')}`;
}

/** Минимальный валидный JPEG с SOF0-заголовком заданных размеров. */
function makeMinimalJpeg(width, height) {
  return Buffer.from([
    0xFF, 0xD8, // SOI
    0xFF, 0xC0, // SOF0
    0x00, 0x11, // length 17
    0x08, // precision
    (height >> 8) & 0xFF, height & 0xFF,
    (width >> 8) & 0xFF, width & 0xFF,
    0x03, // components
    0x01, 0x11, 0x00,
    0x02, 0x11, 0x01,
    0x03, 0x11, 0x01,
    0xFF, 0xD9, // EOI
  ]);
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
  const ct = response.headers.get('content-type') || '';
  const dataOut = ct.includes('application/json') ? await response.json() : await response.text();
  return { status: response.status, headers: response.headers, body: dataOut };
}

before(async () => {
  fs.writeFileSync(path.join(data, 'users.json'), JSON.stringify({
    seq: 2,
    users: [
      { id: 1, nick: 'PlusViewer', email: 'plus@test.local', pass: hash('Pass-1'), emailVerified: true, avatar: 2 },
      { id: 2, nick: 'AdminUser', email: 'adm@test.local', pass: hash('Pass-2'), emailVerified: true, avatar: 0, admin: true },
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
      YOOMONEY_SECRET: fixtureKey,
      YOOMONEY_RECEIVER: '4100119648189567',
      ANIPULSE_EDGE_SECRET: edgeSecret,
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

  tokenFree = (await api('/alapi/auth/login', 'POST', { login: 'PlusViewer', password: 'Pass-1' })).body.token;
  tokenAdmin = (await api('/alapi/auth/login', 'POST', { login: 'AdminUser', password: 'Pass-2' })).body.token;
});

after(async () => {
  await require('./_cleanup').stopChildAndCleanup(gateway, data);
});

test('donate helpers handle unified Keeper plans (199/499/899/1490), legacy alias plus5m, stretch goals and single TG tag', () => {
  assert.deepEqual(parseDonateLabelMeta('ap_7_plus1m'), { userId: 7, kind: 'plus', planId: 'plus1m' });
  assert.deepEqual(parseDonateLabelMeta('ap_7_plus3m'), { userId: 7, kind: 'plus', planId: 'plus3m' });
  assert.deepEqual(parseDonateLabelMeta('ap_7_plus6m'), { userId: 7, kind: 'plus', planId: 'plus6m' });
  assert.deepEqual(parseDonateLabelMeta('ap_7_plus5m'), { userId: 7, kind: 'plus', planId: 'plus6m' });
  assert.deepEqual(parseDonateLabelMeta('ap_7_plus1y'), { userId: 7, kind: 'plus', planId: 'plus1y' });
  assert.deepEqual(parseDonateLabelMeta('ap_7_don'), { userId: 7, kind: 'patron', planId: null });
  assert.deepEqual(parseDonateLabelMeta('ap_7'), { userId: 7, kind: 'legacy', planId: null });

  // Единый тег «Хранитель» только для оплаченного активного статуса; для триала и истёкшего — пусто
  assert.equal(telegramTagForStatus({ plusActive: true, patronActive: false }), '');
  assert.equal(telegramTagForStatus({ plusActive: false, patronActive: true }), 'Хранитель');
  const paidTag = telegramTagForStatus({ plusActive: true, patronActive: true });
  assert.equal(paidTag, 'Хранитель');
  assert.ok(paidTag.length <= 16);

  const qpPlus = buildYooMoneyQuickpayParams({ receiver: '4100119648189567', amountRub: 10, userId: 7, plan: 'plus3m' });
  assert.equal(qpPlus.get('sum'), '499');
  assert.equal(qpPlus.get('label'), 'ap_7_plus3m');

  const qp6m = buildYooMoneyQuickpayParams({ receiver: '4100119648189567', amountRub: 10, userId: 7, plan: 'plus6m' });
  assert.equal(qp6m.get('sum'), '899');
  assert.equal(qp6m.get('label'), 'ap_7_plus6m');

  const qpLegacy5m = buildYooMoneyQuickpayParams({ receiver: '4100119648189567', amountRub: 10, userId: 7, plan: 'plus5m' });
  assert.equal(qpLegacy5m.get('sum'), '899');
  assert.equal(qpLegacy5m.get('label'), 'ap_7_plus6m');

  const now = Date.now();
  const stage2 = buildDonateSummary([], { history: [{ operationId: '1', at: now, amount: 3250 }] }, { nowMs: now });
  assert.equal(stage2.monthlyStage, 2);
  assert.equal(stage2.monthlyGoalRub, 6000);
  assert.equal(stage2.monthlyStages[0].reached, true);
  assert.equal(stage2.monthlyStages[1].reached, false);
});

test('Plus subscription payment, anti-tamper sum, themes, banner upload, moments and TG link lifecycle', async () => {
  // 1. Бесплатному пользователю закрыты Plus-темы, баннеры и создание моментов
  assert.equal((await api('/alapi/profile/supporter', 'POST', { accentTheme: 'oled' }, tokenFree)).status, 403);
  assert.equal((await api('/alapi/profile/supporter', 'POST', { bannerPreset: 'tokyo' }, tokenFree)).status, 403);
  assert.equal((await api('/alapi/moments', 'POST', { animeId: 52991, episode: 1, timeSec: 120 }, tokenFree)).status, 403);

  // 2. Заниженная сумма для plus1y (100 ₽ вместо 1490 ₽) НЕ даёт год — фолбэк на 15 дней
  const tampered = {
    notification_type: 'card-incoming',
    operation_id: 'ym-plus-tamper',
    amount: '97.00',
    withdraw_amount: '100.00',
    currency: '643',
    datetime: '2026-12-20T12:00:00Z',
    sender: '',
    codepro: 'false',
    label: 'ap_1_plus1y',
  };
  tampered.sign = computeYooMoneySign(tampered, fixtureKey);
  const tRes = await fetch(baseUrl + '/alapi/donate/yoomoney-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(tampered).toString(),
  });
  const tJson = await tRes.json();
  assert.equal(tRes.status, 200);
  assert.equal(tJson.days, 15);

  // 3. Честная оплата plus3m (499 ₽) включает единый срочный статус «Хранитель» на 90 дней
  const plus3m = {
    notification_type: 'card-incoming',
    operation_id: 'ym-plus-3m',
    amount: '484.03',
    withdraw_amount: '499.00',
    currency: '643',
    datetime: '2026-12-20T12:05:00Z',
    sender: '',
    codepro: 'false',
    label: 'ap_1_plus3m',
  };
  plus3m.sign = computeYooMoneySign(plus3m, fixtureKey);
  const pRes = await fetch(baseUrl + '/alapi/donate/yoomoney-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(plus3m).toString(),
  });
  const pJson = await pRes.json();
  assert.equal(pRes.status, 200);
  assert.equal(pJson.days, 90);
  assert.equal(pJson.kind, 'keeper');

  const mePlus = await api('/alapi/auth/me', 'GET', null, tokenFree);
  assert.equal(mePlus.body.supporter.plusActive, true);
  assert.equal(mePlus.body.supporter.patronActive, true);
  assert.equal(mePlus.body.supporter.tier, 'keeper');
  assert.equal(mePlus.body.supporter.tgTag, 'Хранитель');

  // 4. Настройка OLED-темы, баннера и рамки frost работает для Plus
  const setRes = await api('/alapi/profile/supporter', 'POST', {
    frame: 'frost',
    accentTheme: 'oled',
    bannerPreset: 'cyber',
    tgDubFilter: 'AniLibria',
  }, tokenFree);
  assert.equal(setRes.status, 200);
  assert.equal(setRes.body.supporter.accentTheme, 'oled');
  assert.equal(setRes.body.supporter.banner, 'cyber');
  assert.equal(setRes.body.supporter.frame, 'frost');
  assert.equal(setRes.body.supporter.tgDubFilter, 'AniLibria');

  // 5. Загрузка кастомного JPEG-баннера и отдача с CSP: sandbox
  const badBanner = await api('/alapi/banner-upload', 'POST', { image: makeMinimalJpeg(100, 50).toString('base64') }, tokenFree);
  assert.equal(badBanner.status, 400);
  const okBanner = await api('/alapi/banner-upload', 'POST', { image: makeMinimalJpeg(960, 320).toString('base64') }, tokenFree);
  assert.equal(okBanner.status, 200);
  assert.equal(okBanner.body.supporter.banner, 'custom');
  assert.ok(okBanner.body.supporter.bannerRev >= 1);

  const imgRes = await api('/alapi/banner-img?nick=PlusViewer');
  assert.equal(imgRes.status, 200);
  assert.equal(imgRes.headers.get('content-type'), 'image/jpeg');
  assert.match(imgRes.headers.get('content-security-policy') || '', /sandbox/);

  // 6. Закладки моментов по таймкоду (CRUD)
  const mCreate = await api('/alapi/moments', 'POST', {
    animeId: 52991,
    animeTitle: 'Фрирен',
    episode: 10,
    timeSec: 842,
    dub: 'AniLibria',
    note: 'Сильная сцена',
  }, tokenFree);
  assert.equal(mCreate.status, 200);
  const momentId = mCreate.body.moment.id;
  const mList = await api('/alapi/moments?animeId=52991', 'GET', null, tokenFree);
  assert.equal(mList.body.moments.length, 1);
  assert.equal(mList.body.moments[0].timeSec, 842);
  const mDel = await api(`/alapi/moments?id=${momentId}`, 'DELETE', null, tokenFree);
  assert.equal(mDel.status, 200);
  assert.equal((await api('/alapi/moments', 'GET', null, tokenFree)).body.moments.length, 0);

  // 7. Доп. поддержка 500 ₽ продлевает единый срочный статус «Хранитель» на 75 дней (единый тег `Хранитель`)
  const beforeDonUntil = mePlus.body.supporter.until;
  const donPayload = {
    notification_type: 'card-incoming',
    operation_id: 'ym-patron-500',
    amount: '485.00',
    withdraw_amount: '500.00',
    currency: '643',
    datetime: '2026-12-20T12:10:00Z',
    sender: '',
    codepro: 'false',
    label: 'ap_1_don',
  };
  donPayload.sign = computeYooMoneySign(donPayload, fixtureKey);
  const dRes = await fetch(baseUrl + '/alapi/donate/yoomoney-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(donPayload).toString(),
  });
  assert.equal(dRes.status, 200);
  const dJson = await dRes.json();
  assert.equal(dJson.days, 75);
  const meBoth = await api('/alapi/auth/me', 'GET', null, tokenFree);
  assert.equal(meBoth.body.supporter.plusActive, true);
  assert.equal(meBoth.body.supporter.patronActive, true);
  assert.equal(meBoth.body.supporter.tier, 'keeper');
  assert.ok(meBoth.body.supporter.until >= beforeDonUntil + 74 * 24 * 3600 * 1000);
  assert.equal(meBoth.body.supporter.tgTag, 'Хранитель');

  // 8. Привязка Telegram: внутренние эндпоинты требуют X-Anipulse-Edge-Secret
  assert.equal((await api('/alapi/internal/tg/sync-state')).status, 403);
  const linkCodeRes = await api('/alapi/auth/tg-link-code', 'POST', {}, tokenFree);
  assert.equal(linkCodeRes.status, 200);
  assert.match(linkCodeRes.body.deepLink, /^https:\/\/t\.me\/anipulsetv_bot\?start=link_[a-f0-9]+$/);

  const completeRes = await api('/alapi/internal/tg/link-complete', 'POST', {
    code: linkCodeRes.body.code,
    telegramId: 555777999,
    username: 'anime_fan',
  }, null, { 'x-anipulse-edge-secret': edgeSecret });
  assert.equal(completeRes.status, 200);
  assert.equal(completeRes.body.tag, 'Хранитель');

  // Повторное использование одноразового кода отклоняется
  const replayRes = await api('/alapi/internal/tg/link-complete', 'POST', {
    code: linkCodeRes.body.code,
    telegramId: 555777999,
    username: 'anime_fan',
  }, null, { 'x-anipulse-edge-secret': edgeSecret });
  assert.equal(replayRes.status, 410);

  // sync-state и user-card возвращают привязанного пользователя
  const syncState = await api('/alapi/internal/tg/sync-state', 'GET', null, null, { 'x-anipulse-edge-secret': edgeSecret });
  assert.equal(syncState.status, 200);
  assert.equal(syncState.body.linkedUsers.length, 1);
  assert.equal(syncState.body.linkedUsers[0].tag, 'Хранитель');

  const tgCard = await api('/alapi/internal/tg/user-card?telegramId=555777999', 'GET', null, null, { 'x-anipulse-edge-secret': edgeSecret });
  assert.equal(tgCard.status, 200);
  assert.equal(tgCard.body.nick, 'PlusViewer');
  assert.equal(tgCard.body.supporter.plusActive, true);

  // Отзыв статуса админом немедленно снимает статус, рамку, тему, обложку и тег в sync-state
  const revRes = await api('/alapi/admin/supporter', 'POST', { nick: 'PlusViewer', revoke: true }, tokenAdmin);
  assert.equal(revRes.status, 200);
  assert.equal(revRes.body.supporter.active, false);
  assert.equal(revRes.body.supporter.frame, 'none');
  assert.equal(revRes.body.supporter.accentTheme, 'default');
  assert.equal(revRes.body.supporter.banner, 'none');
  assert.equal(revRes.body.supporter.tgTag, '');
  const syncRev = await api('/alapi/internal/tg/sync-state', 'GET', null, null, { 'x-anipulse-edge-secret': edgeSecret });
  assert.equal(syncRev.body.linkedUsers[0].tag, '');
  assert.deepEqual(syncRev.body.linkedUsers[0].watchingAnimeIds, []);

  // Отвязка Telegram очищает привязку
  const unlinkRes = await api('/alapi/auth/tg-unlink', 'POST', {}, tokenFree);
  assert.equal(unlinkRes.status, 200);
  assert.equal(unlinkRes.body.supporter.tgLinked, false);
});

test('backdated 7-day sync cannot forge streak_7 or free Keeper trial', async () => {
  const now = Date.now();
  const dayMs = 24 * 3600 * 1000;
  const progress = [];
  for (let d = 0; d < 7; d++) {
    progress.push({
      animeId: 52991,
      episode: d + 1,
      positionMs: 1_200_000,
      durationMs: 1_440_000,
      watched: true,
      updatedAt: now - d * dayMs,
    });
  }
  const sync1 = await api('/alapi/sync', 'POST', { progress, favorites: [] }, tokenAdmin);
  assert.equal(sync1.status, 200);
  assert.equal(sync1.body.trialJustGranted, undefined);

  const meAfter = await api('/alapi/auth/me', 'GET', null, tokenAdmin);
  assert.equal(meAfter.body.supporter.plusActive, false);
  assert.equal(meAfter.body.supporter.plusTrialUsed, false);
});

test('concurrent duplicate YooMoney webhooks credit Keeper days strictly once', async () => {
  const dup = {
    notification_type: 'card-incoming',
    operation_id: 'ym-race-check-001',
    amount: '193.03',
    withdraw_amount: '199.00',
    currency: '643',
    datetime: '2026-12-22T12:00:00Z',
    sender: '',
    codepro: 'false',
    label: 'ap_2_plus1m',
  };
  dup.sign = computeYooMoneySign(dup, fixtureKey);
  const body = new URLSearchParams(dup).toString();
  const send = () => fetch(baseUrl + '/alapi/donate/yoomoney-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  }).then(async r => ({ status: r.status, json: await r.json() }));

  const results = await Promise.all([send(), send(), send()]);
  for (const r of results) assert.equal(r.status, 200);
  const applied = results.filter(r => !r.json.duplicate);
  const duplicates = results.filter(r => r.json.duplicate === true);
  assert.equal(applied.length, 1);
  assert.equal(duplicates.length, 2);
  assert.equal(applied[0].json.days, 30);

  const donationsDb = JSON.parse(fs.readFileSync(path.join(data, 'donations.json'), 'utf8'));
  const matchingHistory = donationsDb.history.filter(h => h.operationId === 'ym-race-check-001');
  assert.equal(matchingHistory.length, 1);
});
