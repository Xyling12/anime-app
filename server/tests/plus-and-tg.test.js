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
      ANIPULSE_SKIP_MX_CHECK: '1',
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

  const adminInbox = await api('/alapi/notifications', 'GET', null, tokenAdmin);
  assert.equal(adminInbox.status, 200);
  const payment = adminInbox.body.find(n => n.text.includes('Поддержка «Хранитель»'));
  assert.ok(payment);
  assert.ok(payment.text.includes('100 ₽') && payment.text.includes('15 дн.'));
  assert.ok(!/PlusViewer|ap_1|ym-plus-tamper|Операция:/.test(payment.text));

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

  // 7. Доп. поддержка 500 ₽ продлевает единый срочный статус «Хранитель» на 90 дней (единый тег `Хранитель`)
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
  assert.equal(dJson.days, 90);
  const meBoth = await api('/alapi/auth/me', 'GET', null, tokenFree);
  assert.equal(meBoth.body.supporter.plusActive, true);
  assert.equal(meBoth.body.supporter.patronActive, true);
  assert.equal(meBoth.body.supporter.tier, 'keeper');
  assert.equal(meBoth.body.supporter.until, beforeDonUntil + 90 * 24 * 3600 * 1000);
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
  const fullState = () => api('/alapi/internal/tg/sync-state', 'GET', null, null, { 'x-anipulse-edge-secret': edgeSecret });
  const syncState = await fullState();
  assert.equal(syncState.status, 200);
  assert.equal(syncState.body.linkedUsers.length, 1);
  assert.equal(syncState.body.linkedUsers[0].tag, 'Хранитель');

  const tgCard = await api('/alapi/internal/tg/user-card?telegramId=555777999', 'GET', null, null, { 'x-anipulse-edge-secret': edgeSecret });
  assert.equal(tgCard.status, 200);
  assert.equal(tgCard.body.nick, 'PlusViewer');
  assert.equal(tgCard.body.supporter.plusActive, true);

  const selected = { userId: 1, telegramId: syncState.body.linkedUsers[0].telegramId };
  const lookup = body => api('/alapi/internal/tg/sync-state', 'POST', body, null, { 'x-anipulse-edge-secret': edgeSecret });
  assert.equal((await api('/alapi/internal/tg/sync-state', 'POST', selected)).status, 403);
  assert.equal((await lookup({ ...selected, userId: '1' })).status, 400);
  assert.deepEqual((await lookup({ ...selected, userId: 2 })).body.linkedUsers, []);
  assert.deepEqual((await lookup({ ...selected, telegramId: 999 })).body.linkedUsers, []);
  const fresh = await lookup(selected);
  assert.equal(fresh.status, 200);
  assert.deepEqual(Object.keys(fresh.body).sort(), ['linkedUsers', 'ok']);
  assert.equal(fresh.body.linkedUsers.length, 1);
  assert.ok(!Object.hasOwn(fresh.body.linkedUsers[0], 'nick'));
  assert.ok(fresh.body.linkedUsers[0].linkRevision);
  assert.equal(fresh.body.linkedUsers[0].linkRevision, syncState.body.linkedUsers[0].linkRevision);
  assert.equal(fresh.body.linkedUsers[0].plusActive, true);

  // В сводке участвуют только те, кто оставил имя открытым. Для доставки имя не требуется.
  assert.ok(syncState.body.weeklyNewMembers.some(row => row.nick === 'PlusViewer'));
  assert.ok(!Object.hasOwn(syncState.body.linkedUsers[0], 'nick'));
  assert.deepEqual(syncState.body.linkedUsers[0], fresh.body.linkedUsers[0]);
  const visibility = hideName => api('/alapi/profile/supporter', 'POST', { hideName }, tokenFree);
  assert.equal((await visibility(true)).status, 200);
  const hidden = await fullState();
  assert.equal(hidden.status, 200);
  assert.ok(!JSON.stringify(hidden.body).includes('PlusViewer'));
  assert.deepEqual(hidden.body.linkedUsers, syncState.body.linkedUsers);
  assert.deepEqual((await lookup(selected)).body.linkedUsers, hidden.body.linkedUsers);
  assert.equal((await visibility(false)).status, 200);
  assert.ok((await fullState()).body.weeklyNewMembers.some(row => row.nick === 'PlusViewer'));

  const gate = path.join(data, 'bot-reconciliation-required.flag');
  fs.writeFileSync(gate, '{}');
  try { assert.equal((await lookup(selected)).status, 503); } finally { fs.unlinkSync(gate); }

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
  assert.equal((await lookup(selected)).body.linkedUsers[0].plusActive, false);

  // Отвязка Telegram очищает привязку и гарантированно добавляет запись в pendingRevocations (clearManualSubs: false)
  const unlinkRes = await api('/alapi/auth/tg-unlink', 'POST', {}, tokenFree);
  assert.equal(unlinkRes.status, 200);
  assert.equal(unlinkRes.body.supporter.tgLinked, false);
  assert.deepEqual((await lookup(selected)).body.linkedUsers, []);
  const syncAfterUnlink = await api('/alapi/internal/tg/sync-state', 'GET', null, null, { 'x-anipulse-edge-secret': edgeSecret });
  assert.equal(syncAfterUnlink.status, 200);
  const unlinkRev = syncAfterUnlink.body.pendingRevocations.find((r) => r.telegramId === 555777999);
  assert.ok(unlinkRev, 'tg-unlink must enqueue a pending revocation so tag removal survives DE relay outages');
  assert.equal(unlinkRev.userId, 1);
  assert.equal(unlinkRev.vkUserId, null);
  assert.equal(unlinkRev.clearManualSubs, false);
  const ackUnlink = await api('/alapi/internal/tg/ack-revocations', 'POST', { ids: [unlinkRev.id] }, null, { 'x-anipulse-edge-secret': edgeSecret });
  assert.equal(ackUnlink.status, 200);
  assert.equal(ackUnlink.body.remaining, 0);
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
  const marker = path.join(data, 'snapshot-revision.json');
  const completed = JSON.parse(fs.readFileSync(marker, 'utf8'));
  assert.equal(completed.pending, false);
  assert.ok(completed.revision);
  // При незавершённой записи ответ о повторе операции недостоверен.
  fs.writeFileSync(marker, JSON.stringify({ ...completed, pending: true }));
  try {
    const retry = await send();
    assert.ok(retry.status >= 500);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(data, 'donations.json'), 'utf8')), donationsDb);
  } finally {
    fs.writeFileSync(marker, JSON.stringify(completed));
  }
});

test('Q2-T1: delete-account records tg-revocations.json (with deleteBotSubscriptions default false / opt-in true), sync-state exposes pendingRevocations, and ack-revocations enforces internal auth', async () => {
  const delPwd = 'TgRevokePass-2026!'; // gitleaks:allow
  // Пользователь A (TG + VK), удаляется БЕЗ deleteBotSubscriptions -> безопасный дефолт clearManualSubs === false (старые APK)
  const regA = await api('/alapi/auth/register', 'POST', {
    nick: 'RevokeUserA',
    email: 'revoke-a@anipulse-fixture.org',
    password: delPwd,
    acceptTerms: true,
    privacyConsent: true,
  });
  assert.equal(regA.status, 200);
  const uidA = regA.body.userId;
  const tokA = regA.body.token;

  // Пользователь B (TG), удаляется с deleteBotSubscriptions: true
  const regB = await api('/alapi/auth/register', 'POST', {
    nick: 'RevokeUserB',
    email: 'revoke-b@anipulse-fixture.org',
    password: delPwd,
    acceptTerms: true,
    privacyConsent: true,
  });
  assert.equal(regB.status, 200);
  const uidB = regB.body.userId;
  const tokB = regB.body.token;

  // Привязываем TG к обоим пользователям через штатный tg-link-code + link-complete и добавляем VK ID пользователю A
  const lcA = await api('/alapi/auth/tg-link-code', 'POST', {}, tokA);
  assert.equal(lcA.status, 200);
  assert.equal((await api('/alapi/internal/tg/link-complete', 'POST', {
    code: lcA.body.code, telegramId: 888111001, username: 'rev_a',
  }, null, { 'x-anipulse-edge-secret': edgeSecret })).status, 200);

  const lcB = await api('/alapi/auth/tg-link-code', 'POST', {}, tokB);
  assert.equal(lcB.status, 200);
  assert.equal((await api('/alapi/internal/tg/link-complete', 'POST', {
    code: lcB.body.code, telegramId: 888111002, username: 'rev_b',
  }, null, { 'x-anipulse-edge-secret': edgeSecret })).status, 200);

  // Прописываем linked.vk пользователю A (симуляция VK ID)
  const usersPath = path.join(data, 'users.json');
  const usersDb = JSON.parse(fs.readFileSync(usersPath, 'utf8'));
  const uA = usersDb.users.find((u) => u.id === uidA);
  uA.linked = { vk: '99123456' };
  uA.emailVerified = true;
  fs.writeFileSync(usersPath + '.tmp', JSON.stringify(usersDb));
  fs.renameSync(usersPath + '.tmp', usersPath);

  // Клиент начал загрузку, затем удалил аккаунт до получения последнего байта.
  const image = JSON.stringify({ image: makeMinimalJpeg(96, 96).toString('base64') });
  const ready = await api('/alapi/avatar-upload', 'POST', JSON.parse(image), tokA);
  assert.equal(ready.status, 200);
  const upload = http.request(baseUrl + '/alapi/avatar-upload', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + tokA, 'content-type': 'application/json', 'content-length': Buffer.byteLength(image) },
  });
  const finished = new Promise((resolve, reject) => {
    upload.on('response', response => { response.resume(); resolve(response.statusCode); });
    upload.on('error', reject);
  });
  upload.setTimeout(8000, () => upload.destroy());
  await new Promise(resolve => upload.write(image.slice(0, -1), resolve));
  // Удаление A без deleteBotSubscriptions (дефолт false)
  const delA = await api('/alapi/auth/delete-account', 'POST', { confirm: 'DELETE', password: delPwd }, tokA);
  upload.end(image.slice(-1));
  assert.equal(delA.status, 200);
  assert.equal(await finished, 401);
  assert.equal(fs.existsSync(path.join(data, 'avatars', uidA + '.img')), false);

  // Удаление B с deleteBotSubscriptions: true
  const delB = await api('/alapi/auth/delete-account', 'POST', {
    confirm: 'DELETE',
    password: delPwd,
    deleteBotSubscriptions: true,
  }, tokB);
  assert.equal(delB.status, 200);

  // GET /alapi/internal/tg/sync-state возвращает оба отзыва в pendingRevocations
  const st1 = await api('/alapi/internal/tg/sync-state', 'GET', null, null, { 'x-anipulse-edge-secret': edgeSecret });
  assert.equal(st1.status, 200);
  assert.ok(Array.isArray(st1.body.pendingRevocations));
  const revA = st1.body.pendingRevocations.find((r) => r.userId === uidA);
  const revB = st1.body.pendingRevocations.find((r) => r.userId === uidB);
  assert.ok(revA, 'revocation for user A must be present');
  assert.equal(revA.telegramId, 888111001);
  assert.equal(revA.vkUserId, 99123456);
  assert.equal(revA.clearManualSubs, false);
  assert.ok(revB, 'revocation for user B must be present');
  assert.equal(revB.telegramId, 888111002);
  assert.equal(revB.vkUserId, null);
  assert.equal(revB.clearManualSubs, true);

  // Снимок до удаления, журнал после, очередь на момент снимка пуста.
  const replayDir = fs.mkdtempSync(path.join(data, 'replay-'));
  fs.writeFileSync(path.join(replayDir, 'users.json'), JSON.stringify(usersDb));
  const dr = require('../account-deletion');
  const journal = dr.readAndVerifyDeletionJournal(path.join(data, 'account-deletions.jsonl'));
  const chosen = journal.entries.find(entry => entry.userId === uidB);
  assert.equal(chosen.clearManualSubs, true);
  assert.equal('telegramId' in chosen || 'vkUserId' in chosen, false);
  const altered = { ...chosen };
  delete altered.clearManualSubs;
  assert.throws(() => dr.verifyDeletionJournalText(journal.entries.map(entry =>
    JSON.stringify(entry === chosen ? altered : entry)).join('\n') + '\n'), /hash/i);
  for (let replay = 0; replay < 2; replay++) {
    for (const entry of journal.entries) {
      dr.applyAccountDeletionToDir(replayDir, entry.userId, { deletionEntry: entry });
    }
    const queue = JSON.parse(fs.readFileSync(path.join(replayDir, 'tg-revocations.json'), 'utf8'));
    assert.deepEqual(queue, [revA, revB]);
  }

  // ack-revocations отклоняет без секрета (403), с X-Anipulse-Client-IP (403) и с неверным телом (400)
  assert.equal((await api('/alapi/internal/tg/ack-revocations', 'POST', { ids: [revA.id] })).status, 403);
  assert.equal((await api('/alapi/internal/tg/ack-revocations', 'POST', { ids: [revA.id] }, null, {
    'x-anipulse-edge-secret': edgeSecret,
    'x-anipulse-client-ip': '203.0.113.55',
  })).status, 403);
  assert.equal((await api('/alapi/internal/tg/ack-revocations', 'POST', { ids: 'not-array' }, null, {
    'x-anipulse-edge-secret': edgeSecret,
  })).status, 400);

  // Подтверждаем только revA -> остаётся revB
  const ack1 = await api('/alapi/internal/tg/ack-revocations', 'POST', { ids: [revA.id] }, null, {
    'x-anipulse-edge-secret': edgeSecret,
  });
  assert.equal(ack1.status, 200);
  assert.equal(ack1.body.ok, true);
  assert.equal(ack1.body.remaining, 1);

  const st2 = await api('/alapi/internal/tg/sync-state', 'GET', null, null, { 'x-anipulse-edge-secret': edgeSecret });
  assert.equal(st2.body.pendingRevocations.some((r) => r.id === revA.id), false);
  assert.equal(st2.body.pendingRevocations.some((r) => r.id === revB.id), true);

  // Подтверждаем revB -> очередь пуста
  const ack2 = await api('/alapi/internal/tg/ack-revocations', 'POST', { ids: [revB.id] }, null, {
    'x-anipulse-edge-secret': edgeSecret,
  });
  assert.equal(ack2.status, 200);
  assert.equal(ack2.body.remaining, 0);
});

test('Q2-T1: ack-revocations enforces dedicated ANIPULSE_TG_BRIDGE_SECRET (x-anipulse-internal-secret) and blocks edge-only fallback or forwarded client IP', async () => {
  const bridgeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-tg-bridge-'));
  const bridgeSecret = 'b'.repeat(32);
  const otherEdgeSecret = 'x'.repeat(32);
  const bridgePass = crypto.randomBytes(18).toString('hex');
  let gw = null;
  try {
    fs.writeFileSync(path.join(bridgeDir, 'users.json'), JSON.stringify({
      seq: 1,
      users: [
        { id: 1, nick: 'BridgeUser', email: 'bridge@anipulse-fixture.org', pass: hash(bridgePass), emailVerified: true, telegramId: 444555666 },
      ],
    }));
    fs.writeFileSync(path.join(bridgeDir, 'auth-secret'), 's'.repeat(64));

    const p = await port();
    const url = `http://127.0.0.1:${p}`;
    gw = spawn(process.execPath, [path.join(root, 'server', 'gateway.js')], {
      cwd: root,
      env: {
        ...process.env,
        ANIPULSE_DATA_DIR: bridgeDir,
        ANIPULSE_PORT: String(p),
        ANIPULSE_SYNC_WRITE_DELAY_MS: '0',
        ANIPULSE_SKIP_MX_CHECK: '1',
        ANIPULSE_EDGE_SECRET: otherEdgeSecret,
        ANIPULSE_TG_BRIDGE_SECRET: bridgeSecret,
      },
    });
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('bridge gw start timeout')), 10_000);
      gw.stdout.on('data', (d) => {
        if (String(d).includes(`AniPulse gateway on 127.0.0.1:${p}`)) { clearTimeout(t); resolve(); }
      });
      gw.once('error', reject);
    });

    const reqBridge = async (route, method = 'GET', body, headers = {}) => {
      const r = await fetch(url + route, {
        method,
        headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: r.status, body: await r.json() };
    };

    const login = await reqBridge('/alapi/auth/login', 'POST', { login: 'BridgeUser', password: bridgePass });
    assert.equal(login.status, 200);
    const tok = login.body.token;

    // Отвязка Telegram создаёт запись в pendingRevocations с clearManualSubs: false
    const unlink = await reqBridge('/alapi/auth/tg-unlink', 'POST', {}, { authorization: `Bearer ${tok}` });
    assert.equal(unlink.status, 200);

    // Обычный edge-секрет отклонён (403) при заданном ANIPULSE_TG_BRIDGE_SECRET
    assert.equal((await reqBridge('/alapi/internal/tg/sync-state', 'GET', null, { 'x-anipulse-edge-secret': otherEdgeSecret })).status, 403);

    const state = await reqBridge('/alapi/internal/tg/sync-state', 'GET', null, { 'x-anipulse-internal-secret': bridgeSecret });
    assert.equal(state.status, 200);
    assert.equal(state.body.pendingRevocations.length, 1);
    const rev = state.body.pendingRevocations[0];
    assert.equal(rev.telegramId, 444555666);
    assert.equal(rev.clearManualSubs, false);

    // ack-revocations отклоняет edge-only (403) и forwarded X-Anipulse-Client-IP (403)
    assert.equal((await reqBridge('/alapi/internal/tg/ack-revocations', 'POST', { ids: [rev.id] }, {
      'x-anipulse-edge-secret': otherEdgeSecret,
    })).status, 403);
    assert.equal((await reqBridge('/alapi/internal/tg/ack-revocations', 'POST', { ids: [rev.id] }, {
      'x-anipulse-internal-secret': bridgeSecret,
      'x-anipulse-client-ip': '203.0.113.77',
    })).status, 403);

    // С выделенным x-anipulse-internal-secret без X-Anipulse-Client-IP проходит -> remaining: 0
    const ack = await reqBridge('/alapi/internal/tg/ack-revocations', 'POST', { ids: [rev.id] }, {
      'x-anipulse-internal-secret': bridgeSecret,
    });
    assert.equal(ack.status, 200);
    assert.equal(ack.body.ok, true);
    assert.equal(ack.body.remaining, 0);
  } finally {
    await require('./_cleanup').stopChildAndCleanup(gw, bridgeDir);
  }
});
