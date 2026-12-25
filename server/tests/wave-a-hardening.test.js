'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');
const { spawn } = require('node:child_process');

const analyticsStore = require('../analytics-store');
const bugReportStore = require('../bug-report-store');
const { createWatchPartyHub } = require('../watch-party');
const { resolveBlockedFront } = require('../kodik-redirect');
const { normalizeRateLimitIp } = require('../proxy-security');
const { isValidRangeHeader, isSafeRedirectTarget, rewriteHlsPlaylist } = require('../hls-relay');
const { verifySignedRelayPath } = require('../hls-sign');
const { BLOCKED_ANIME_IDS } = require('../upstream-http');
const {
  validateUserEmail,
  checkEmailDomainMx,
  clearMxCache,
  sweepUserDailyKeys,
} = require('../moderation-filters');
const {
  DAY_MS,
  mskDayStartMs,
  mergeEpisodeRanking,
  calculateUserStats,
  compactAllSyncUsers,
} = require('../stats-and-ranking');

const root = path.resolve(__dirname, '..', '..');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-wave-a-'));
const AUTH_SECRET = 'c'.repeat(64);
const EDGE_SECRET = 'e'.repeat(32);
const TG_BRIDGE_SECRET = 't'.repeat(32);
let gateway, baseUrl, tokenAlice, tokenTrial, tokenBanned, tokenAdmin;

function hash(value) {
  const salt = 'wave-a-test-salt';
  return `${salt}:${crypto.scryptSync(value, salt, 32).toString('hex')}`;
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const s = http.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

async function req(route, { method = 'GET', body, headers = {}, token } = {}) {
  const res = await fetch(baseUrl + route, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  return { status: res.status, headers: res.headers, text, json };
}

const ALICE_PWD = `A-${crypto.randomBytes(8).toString('hex')}`;
const TRIAL_PWD = `T-${crypto.randomBytes(8).toString('hex')}`;
const BANNED_PWD = `B-${crypto.randomBytes(8).toString('hex')}`;
const ADMIN_PWD = `D-${crypto.randomBytes(8).toString('hex')}`;
const SOCIAL_PWD = `S-${crypto.randomBytes(8).toString('hex')}`;
const TYPO_PWD = `R-${crypto.randomBytes(8).toString('hex')}`;

before(async () => {
  const now = Date.now();
  const future = now + 3 * 24 * 3600_000;
  fs.writeFileSync(path.join(data, 'users.json'), JSON.stringify({
    seq: 5,
    users: [
      {
        id: 1, nick: 'AliceHost', email: 'alice@anipulse-fixture.org', pass: hash(ALICE_PWD),
        emailVerified: true, plusUntil: now + 30 * 24 * 3600_000, paidKeeper: true,
        familyProfiles: [{ id: 'p_aaaa1111', name: 'Гостиная', avatar: 'cat', color: '#38bdf8', createdAt: now }],
        customBanner: true, bannerPreset: 'custom', bannerRev: 1, telegramId: 777001,
      },
      {
        id: 2, nick: 'TrialViewer', email: 'trial@anipulse-fixture.org', pass: hash(TRIAL_PWD),
        emailVerified: true, plusUntil: future, plusTrialUsed: true, lastGrantIsTrial: true,
      },
      {
        id: 3, nick: 'BannedGuy', email: 'vk_3@social.anipulse', pass: hash(BANNED_PWD),
        emailVerified: true, bannedUntil: now + 86400_000, linked: { vk: '3' },
      },
      {
        id: 4, nick: 'WaveAdmin', email: 'admin@anipulse-fixture.org', pass: hash(ADMIN_PWD),
        emailVerified: true, admin: true,
      },
      {
        id: 5, nick: 'SocialForgot', email: 'yandex_5@social.anipulse', pass: hash(SOCIAL_PWD),
        emailVerified: true, linked: { yandex: '5' },
      },
    ],
  }));
  fs.writeFileSync(path.join(data, 'auth-secret'), AUTH_SECRET);
  fs.mkdirSync(path.join(data, 'avatars'), { recursive: true });
  fs.writeFileSync(path.join(data, 'avatars', 'banner_1.img'), 'banner-bytes');
  fs.writeFileSync(path.join(data, 'sync.json'), JSON.stringify({
    users: {
      '1': { progress: {}, favorites: {} },
      '1::p_aaaa1111': { progress: { '10:1': { animeId: 10, episode: 1, updatedAt: now } }, favorites: {} },
    },
  }));
  fs.writeFileSync(path.join(data, 'feature-votes.json'), JSON.stringify({
    byUser: { '1': { picks: ['ass_subs'], weight: 3, updatedAt: now } },
  }));
  fs.writeFileSync(path.join(data, 'oauth-state.json'), JSON.stringify({
    pkce: {}, yandex: {}, codes: {},
    tgLink: { deadbeef12345678: { userId: 1, exp: now + 600_000 } },
  }));
  bugReportStore.recordBugReport(
    path.join(data, 'bug-reports.jsonl'),
    bugReportStore.buildBugReportRecord({ text: 'bug from alice', contact: 'alice@mail.ru', userId: 1 }),
  );

  const p = await freePort();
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
      ANIPULSE_EDGE_SECRET: EDGE_SECRET,
      ANIPULSE_TG_BRIDGE_SECRET: TG_BRIDGE_SECRET,
    },
  });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('start timeout')), 10_000);
    gateway.stdout.on('data', (d) => {
      if (String(d).includes('AniPulse gateway')) { clearTimeout(t); resolve(); }
    });
    gateway.once('error', reject);
  });

  tokenAlice = (await req('/alapi/auth/login', { method: 'POST', body: { login: 'AliceHost', password: ALICE_PWD } })).json.token;
  tokenTrial = (await req('/alapi/auth/login', { method: 'POST', body: { login: 'TrialViewer', password: TRIAL_PWD } })).json.token;
  tokenBanned = (await req('/alapi/auth/login', { method: 'POST', body: { login: 'BannedGuy', password: BANNED_PWD } })).json.token;
  tokenAdmin = (await req('/alapi/auth/login', { method: 'POST', body: { login: 'WaveAdmin', password: ADMIN_PWD } })).json.token;
});

after(async () => {
  await require('./_cleanup').stopChildAndCleanup(gateway, data);
});

test('P0-1: /alapi/internal/tg/* blocks forwarded X-Anipulse-Client-IP and enforces ANIPULSE_TG_BRIDGE_SECRET', async () => {
  // Даже с правильным внутренним секретом наличие X-Anipulse-Client-IP всегда даёт 403
  const forwarded = await req('/alapi/internal/tg/sync-state', {
    headers: {
      'x-anipulse-internal-secret': TG_BRIDGE_SECRET,
      'x-anipulse-client-ip': '203.0.113.10',
    },
  });
  assert.equal(forwarded.status, 403);

  // Когда задан выделенный ANIPULSE_TG_BRIDGE_SECRET, обычный X-Anipulse-Edge-Secret не принимается
  const edgeOnly = await req('/alapi/internal/tg/sync-state', {
    headers: { 'x-anipulse-edge-secret': EDGE_SECRET },
  });
  assert.equal(edgeOnly.status, 403);

  // Прямой запрос с выделенным X-Anipulse-Internal-Secret и без X-Anipulse-Client-IP проходит и получает Cache-Control: no-store
  const ok = await req('/alapi/internal/tg/sync-state', {
    headers: { 'x-anipulse-internal-secret': TG_BRIDGE_SECRET },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.ok, true);
  assert.equal(ok.headers.get('cache-control'), 'no-store');

  // Сверка Caddyfiles: NL edge блокирует /alapi/internal/* до /alapi/* и проксирует SSE с flush_interval -1
  const nlCaddy = fs.readFileSync(path.join(root, 'server/deploy/nl-edge.Caddyfile'), 'utf8');
  const idxInternal = nlCaddy.indexOf('handle /alapi/internal/*');
  const idxRooms = nlCaddy.indexOf('handle /alapi/rooms/*/stream');
  const idxAlapi = nlCaddy.indexOf('handle /alapi/*');
  assert.ok(idxInternal > 0 && idxRooms > idxInternal && idxAlapi > idxRooms);
  assert.match(nlCaddy.slice(idxRooms, idxAlapi), /flush_interval -1/);

  const mskCaddy = fs.readFileSync(path.join(root, 'server/deploy/Caddyfile'), 'utf8');
  assert.match(mskCaddy, /@not_sse not path \/alapi\/rooms\/\*\/stream/);
  assert.match(mskCaddy, /handle \/alapi\/rooms\/\*\/stream[\s\S]*?flush_interval -1/);
  const sslipPart = mskCaddy.slice(mskCaddy.indexOf('<SERVER_IP_DASHED>.sslip.io'));
  assert.match(sslipPart, /header_up -X-Anipulse-Edge-Secret/);
  assert.match(sslipPart, /header_up -X-Anipulse-Client-IP/);
});

test('P0-2: watchSamples collapse into 1 MSK daily bucket per episode and compactAllSyncUsers cleans old samples & tombstones', () => {
  const now = Date.UTC(2026, 11, 25, 12, 0, 0); // 15:00 MSK
  let prev = null;
  for (let i = 1; i <= 150; i++) {
    const item = {
      animeId: 42,
      episode: 1,
      durationMs: 1_500_000,
      positionMs: i * 10_000,
      watched: i === 150,
      updatedAt: now - (150 - i) * 5_000,
    };
    const ranking = mergeEpisodeRanking(prev, item, now);
    prev = { ...item, ranking };
  }
  assert.equal(prev.ranking.watchSamples.length, 1);
  assert.equal(prev.ranking.watchSamples[0][0], mskDayStartMs(now));
  assert.equal(prev.ranking.watchSamples[0][1], 1_500_000);

  const statsWeek = calculateUserStats(1, { progress: { '42:1': prev }, favorites: {} }, { period: 'week', nowMs: now });
  assert.equal(statsWeek.watchMinutes, 25);
  assert.equal(statsWeek.episodesWatched, 1);

  const syncDb = {
    users: {
      '1': {
        progress: {
          '10:1': {
            animeId: 10, episode: 1, durationMs: 1_200_000, positionMs: 1_200_000, watched: true, updatedAt: now,
            ranking: {
              completedAt: now,
              watchMs: 1_200_000,
              watchSamples: [
                [now - 40 * DAY_MS, 300_000], // > 30 дн -> удалить
                [now - 60_000, 100_000],
                [now - 30_000, 200_000],
                [now - 10_000, 300_000],
              ],
            },
          },
          '10:2': {
            animeId: 10, episode: 2, durationMs: 1_200_000, positionMs: 1_200_000, watched: true, deleted: true,
            updatedAt: now - 100 * DAY_MS, // tombstone > 90 дн -> удалить и перенести в archivedStats
            ranking: { completedAt: now - 100 * DAY_MS, watchMs: 1_200_000, watchSamples: [] },
          },
        },
        favorites: {
          '10': { animeId: 10, status: 'none', deleted: true, updatedAt: now - 100 * DAY_MS },
          '11': { animeId: 11, status: 'none', deleted: true, updatedAt: now - 10 * DAY_MS },
        },
      },
    },
  };
  const res = compactAllSyncUsers(syncDb, now);
  assert.equal(res.changed, true);
  assert.equal(res.tombstonesRemoved, 2);
  assert.equal(syncDb.users['1'].progress['10:1'].ranking.watchSamples.length, 1);
  assert.equal(syncDb.users['1'].progress['10:1'].ranking.watchSamples[0][1], 600_000);
  assert.equal(syncDb.users['1'].progress['10:2'], undefined);
  assert.equal(syncDb.users['1'].archivedStats.episodesWatched, 1);
  assert.equal(syncDb.users['1'].archivedStats.watchMs, 1_200_000);
  assert.equal(syncDb.users['1'].favorites['10'], undefined);
  assert.ok(syncDb.users['1'].favorites['11']);
});

test('P0-3: analytics folds days >31d, prunes old web bounces, drops bot UAs with 204, and caps new installIds/IP', async () => {
  const now = Date.UTC(2026, 11, 25, 12, 0, 0);
  const oldDay = analyticsStore.dayKey(now - 40 * DAY_MS);
  const freshDay = analyticsStore.dayKey(now - 5 * DAY_MS);
  const store = {
    installs: {
      bounceOld: { platform: 'web', userId: null, totalMs: 30_000, lastSeen: now - 40 * DAY_MS },
      authOld: { platform: 'web', userId: 7, totalMs: 10_000, lastSeen: now - 40 * DAY_MS },
      engagedOld: { platform: 'web', userId: null, totalMs: 120_000, lastSeen: now - 40 * DAY_MS },
      androidOld: { platform: 'android', userId: null, totalMs: 0, lastSeen: now - 40 * DAY_MS },
    },
    archivedInstalls: 0,
    days: {
      [oldDay]: { active: { a: 'android', b: 'web', c: 'web' }, firstOpens: 3, downloads: 1, sessionMs: 60_000 },
      [freshDay]: { active: { d: 'android' }, firstOpens: 1, downloads: 0, sessionMs: 60_000 },
    },
  };
  analyticsStore.prune(store, now);
  assert.equal(store.days[oldDay].active, undefined);
  assert.equal(store.days[oldDay].activeCount, 3);
  assert.equal(store.days[oldDay].androidCount, 1);
  assert.equal(store.days[oldDay].webCount, 2);
  assert.ok(store.days[freshDay].active);
  assert.equal(store.installs.bounceOld, undefined);
  assert.ok(store.installs.authOld && store.installs.engagedOld && store.installs.androidOld);
  assert.equal(store.archivedInstalls, 1);

  // Bot UA -> 204
  const botRes = await req('/alapi/analytics/heartbeat', {
    method: 'POST',
    headers: { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' },
    body: { installId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', platform: 'web' },
  });
  assert.equal(botRes.status, 204);

  // Кап 10 новых installId в час на IP, но повторный heartbeat для уже известного ID проходит
  const floodIp = '198.51.100.88';
  const firstId = '11111111-1111-1111-1111-000000000001';
  for (let i = 1; i <= 10; i++) {
    const id = `11111111-1111-1111-1111-${String(i).padStart(12, '0')}`;
    const r = await req('/alapi/analytics/heartbeat', {
      method: 'POST',
      headers: { 'x-forwarded-for': floodIp, 'user-agent': 'Mozilla/5.0 Chrome/124' },
      body: { installId: id, platform: 'web', event: 'start' },
    });
    assert.equal(r.status, 200);
  }
  const eleventh = await req('/alapi/analytics/heartbeat', {
    method: 'POST',
    headers: { 'x-forwarded-for': floodIp, 'user-agent': 'Mozilla/5.0 Chrome/124' },
    body: { installId: '11111111-1111-1111-1111-000000000011', platform: 'web', event: 'start' },
  });
  assert.equal(eleventh.status, 429);
  const existingAgain = await req('/alapi/analytics/heartbeat', {
    method: 'POST',
    headers: { 'x-forwarded-for': floodIp, 'user-agent': 'Mozilla/5.0 Chrome/124' },
    body: { installId: firstId, platform: 'web', event: 'heartbeat' },
  });
  assert.equal(existingAgain.status, 200);
});

test('P1 email validation, MX check, forgot @social.anipulse skip, and banned bind-email guard', async () => {
  assert.equal(validateUserEmail('user@yandex.ru').ok, true);
  assert.equal(validateUserEmail('a@social.anipulse').ok, false);
  assert.equal(validateUserEmail('a..b@gmail.com').ok, false);
  assert.equal(validateUserEmail('a,b@gmail.com').ok, false);
  assert.equal(validateUserEmail('u@foo.test').ok, false);
  assert.equal(validateUserEmail('u@foo.local').ok, false);
  assert.equal(validateUserEmail('u@foo.invalid').ok, false);
  assert.equal(validateUserEmail('u@foo.example').ok, false);
  const typo = validateUserEmail('u@gmsil.com');
  assert.equal(typo.ok, false);
  assert.match(typo.error, /gmail\.com/);

  clearMxCache();
  const okMx = await checkEmailDomainMx('good-mx.example.org', {
    force: true,
    dnsPromises: { resolveMx: async () => [{ exchange: 'mx.good.org', priority: 10 }] },
  });
  assert.equal(okMx.ok, true);

  const nullMx = await checkEmailDomainMx('null-mx.example.org', {
    force: true,
    dnsPromises: { resolveMx: async () => [{ exchange: '.', priority: 0 }] },
  });
  assert.equal(nullMx.ok, false);

  const fallbackA = await checkEmailDomainMx('only-a.example.org', {
    force: true,
    dnsPromises: {
      resolveMx: async () => { const e = new Error('no mx'); e.code = 'ENODATA'; throw e; },
      resolve4: async () => ['93.184.216.34'],
      resolve6: async () => { const e = new Error('no aaaa'); e.code = 'ENODATA'; throw e; },
    },
  });
  assert.equal(fallbackA.ok, true);

  const transientFailOpen = await checkEmailDomainMx('timeout.example.org', {
    force: true,
    dnsPromises: { resolveMx: async () => { const e = new Error('timeout'); e.code = 'ETIMEOUT'; throw e; } },
  });
  assert.equal(transientFailOpen.ok, true);

  // Регистрация с опечаткой или reserved TLD отклоняется
  const regTypo = await req('/alapi/auth/register', {
    method: 'POST',
    body: { nick: 'TypoMailUser', email: 'u@yandes.ru', password: TYPO_PWD, acceptTerms: true, privacyConsent: true },
  });
  assert.equal(regTypo.status, 400);
  assert.match(regTypo.json.error, /yandex\.ru/);

  // forgot на @social.anipulse не создаёт resetCode
  const fgSocial = await req('/alapi/auth/forgot', {
    method: 'POST',
    body: { email: 'yandex_5@social.anipulse' },
  });
  assert.equal(fgSocial.status, 200);
  const u5 = JSON.parse(fs.readFileSync(path.join(data, 'users.json'), 'utf8')).users.find(u => u.id === 5);
  assert.equal(u5.resetCode, undefined);

  // Забаненный social-пользователь получает 403 на bind-email-request
  const bannedBind = await req('/alapi/auth/bind-email-request', {
    method: 'POST',
    token: tokenBanned,
    body: { email: 'clean@anipulse-fixture.org' },
  });
  assert.equal(bannedBind.status, 403);
});

test('P1 __Host- cookie enforcement over HTTPS for session and oauth_bind + no-store & CORP headers', async () => {
  // На HTTPS plain cookie без __Host- НЕ принимается
  const rejectedPlain = await req('/alapi/auth/me', {
    headers: { 'x-forwarded-proto': 'https', cookie: `anipulse_session=${tokenAlice}` },
  });
  assert.equal(rejectedPlain.status, 401);

  const acceptedHost = await req('/alapi/auth/me', {
    headers: { 'x-forwarded-proto': 'https', cookie: `__Host-anipulse_session=${tokenAlice}` },
  });
  assert.equal(acceptedHost.status, 200);
  assert.equal(acceptedHost.headers.get('cache-control'), 'no-store');
  assert.equal(acceptedHost.headers.get('cross-origin-resource-policy'), 'same-origin');

  // Проверка CORP и no-store на moments и notifications
  const momRes = await req('/alapi/moments', { token: tokenAlice });
  assert.equal(momRes.status, 200);
  assert.equal(momRes.headers.get('cache-control'), 'no-store');
  assert.equal(momRes.headers.get('cross-origin-resource-policy'), 'same-origin');

  const notifRes = await req('/alapi/notifications', { token: tokenAlice });
  assert.equal(notifRes.status, 200);
  assert.equal(notifRes.headers.get('cache-control'), 'no-store');
  assert.equal(notifRes.headers.get('cross-origin-resource-policy'), 'same-origin');

  // HTTPS oauth_bind: plain cookie отклоняется, __Host-oauth_bind принимается
  const rawCode1 = crypto.randomBytes(32).toString('base64url');
  const rawCode2 = crypto.randomBytes(32).toString('base64url');
  const bindSecret = crypto.randomBytes(24).toString('base64url');
  const bindHash = crypto.createHash('sha256').update(bindSecret).digest('hex');
  const statePath = path.join(data, 'oauth-state.json');
  const st = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  st.codes[crypto.createHash('sha256').update(rawCode1).digest('hex')] = { type: 'login', userId: 1, bindHash, exp: Date.now() + 60_000 };
  st.codes[crypto.createHash('sha256').update(rawCode2).digest('hex')] = { type: 'login', userId: 1, bindHash, exp: Date.now() + 60_000 };
  fs.writeFileSync(statePath, JSON.stringify(st));

  const badBind = await req('/alapi/auth/exchange', {
    method: 'POST',
    headers: { 'x-forwarded-proto': 'https', cookie: `oauth_bind=${bindSecret}` },
    body: { code: rawCode1 },
  });
  assert.equal(badBind.status, 400);

  const okBind = await req('/alapi/auth/exchange', {
    method: 'POST',
    headers: { 'x-forwarded-proto': 'https', cookie: `__Host-oauth_bind=${bindSecret}` },
    body: { code: rawCode2 },
  });
  assert.equal(okBind.status, 200);
  assert.equal(okBind.json.nick, 'AliceHost');
});

test('P1 trial does not unlock patron badge or keepers announcements, and /alapi/donate/pay hides unauthenticated nick', async () => {
  const trialStats = await req('/alapi/stats/me', { token: tokenTrial });
  assert.equal(trialStats.status, 200);
  assert.equal(trialStats.json.achievements.find(a => a.id === 'patron').unlocked, false);

  const trialCard = await req('/alapi/user?nick=TrialViewer');
  assert.equal(trialCard.status, 200);
  assert.equal(trialCard.json.achievements.find(a => a.id === 'patron').unlocked, false);

  // Объявление для keepers не видно триальному пользователю, но видно оплаченному Хранителю
  await req('/alapi/admin/announcement', {
    method: 'POST',
    token: tokenAdmin,
    body: { title: 'Только оплаченным', body: 'Тест', audience: 'keepers', action: 'none' },
  });
  assert.equal((await req('/alapi/announcements', { token: tokenTrial })).json.announcement, null);
  assert.equal((await req('/alapi/announcements', { token: tokenAlice })).json.announcement.title, 'Только оплаченным');

  // Unauthenticated /alapi/donate/pay?uid=1 не раскрывает ник AliceHost
  const unauthPay = await req('/alapi/donate/pay?sum=250&uid=1');
  assert.equal(unauthPay.status, 200);
  assert.equal(unauthPay.text.includes('AliceHost'), false);
  const authPay = await req('/alapi/donate/pay?sum=250&uid=1', { token: tokenAlice });
  assert.equal(authPay.status, 200);
  assert.equal(authPay.text.includes('AliceHost'), true);
});

test('P1 Watch Party TTL, profanity/violence chat filter, banned /sync & /stream, and TV auth approvedTv invalidation', async () => {
  // Unit-тест истечения TTL и отключения backpressured SSE-клиента
  const hub = createWatchPartyHub();
  const t0 = 1_700_000_000_000;
  const created = hub.createRoom({ hostUserId: 10, hostNick: 'Host', animeId: 52991, nowMs: t0 });
  const expiredAt = t0 + 3 * 3600_000;
  assert.equal(hub.syncRoom(created.code, 10, { playing: true }, expiredAt).status, 404);

  const created2 = hub.createRoom({ hostUserId: 10, hostNick: 'Host', animeId: 52991, nowMs: t0 });
  let ended = false;
  let destroyed = false;
  const fakeReq = { on() {} };
  const fakeRes = {
    writableEnded: false,
    destroyed: false,
    writableLength: 0,
    writeHead() {},
    write() {},
    end() { ended = true; },
    destroy() { destroyed = true; this.destroyed = true; },
    on() {},
  };
  assert.equal(hub.attachSse(created2.code, fakeReq, fakeRes, { ip: '1.2.3.4', nick: 'Slow' }, t0).ok, true);
  fakeRes.writableLength = 100_000;
  hub.addChatMessage(created2.code, { nick: 'A', text: 'ping' }, t0 + 1000);
  assert.equal(destroyed, true);
  assert.equal(ended, false);
  assert.equal(hub.stats().totalSse, 0);

  // HTTP Watch Party: модерация чата + 404 на несуществующую комнату + 403 забаненному + блок BLOCKED_ANIME_IDS в /sync
  const roomRes = await req('/alapi/rooms', { method: 'POST', token: tokenAlice, body: { animeId: 52991, episode: 1 } });
  assert.equal(roomRes.status, 200);
  const code = roomRes.json.room.code;
  const blockedId = Array.from(BLOCKED_ANIME_IDS)[0];
  assert.equal(
    (await req(`/alapi/rooms/${code}/sync`, { method: 'POST', token: tokenAlice, body: { animeId: blockedId } })).status,
    400,
  );

  assert.equal((await req('/alapi/rooms/ZZZZZZ/chat', { method: 'POST', body: { text: 'hi' } })).status, 404);
  const violent = await req(`/alapi/rooms/${code}/chat`, { method: 'POST', body: { text: 'убей себя сейчас' } });
  assert.equal(violent.status, 400);
  const profane = await req(`/alapi/rooms/${code}/chat`, { method: 'POST', body: { text: 'ну и хуйня вышла' } });
  assert.equal(profane.status, 200);
  assert.equal(profane.json.message.text.includes('хуй'), false);
  assert.equal((await req(`/alapi/rooms/${code}/stream`, { token: tokenBanned })).status, 403);
  assert.equal((await req(`/alapi/rooms/${code}/sync`, { method: 'POST', token: tokenBanned, body: { playing: false } })).status, 403);

  // TV auth: logoutall после approve отзывает незабранный TV-код (approvedTv mismatch)
  const tvIssued = await req('/alapi/auth/tv-code', { method: 'POST', body: {} });
  assert.equal((await req('/alapi/auth/tv-approve', { method: 'POST', token: tokenTrial, body: { code: tvIssued.json.code } })).status, 200);
  assert.equal((await req('/alapi/auth/logoutall', { method: 'POST', token: tokenTrial })).status, 200);
  const tvPoll = await req('/alapi/auth/tv-poll', {
    method: 'POST',
    body: { code: tvIssued.json.code, pollSecret: tvIssued.json.pollSecret },
  });
  assert.equal(tvPoll.status, 403);
  assert.equal(tvPoll.json.status, 'denied');
});

test('P1 complete deleteAccountData cleans family slots, custom banner, feature votes, tgLink, watch room, and bug reports', async () => {
  // Создаём комнату от AliceHost, затем удаляем аккаунт AliceHost
  const room = await req('/alapi/rooms', { method: 'POST', token: tokenAlice, body: { animeId: 52991, episode: 1 } });
  assert.equal(room.status, 200);
  const code = room.json.room.code;

  const del = await req('/alapi/auth/delete-account', {
    method: 'POST',
    token: tokenAlice,
    body: { confirm: 'DELETE', password: ALICE_PWD },
  });
  assert.equal(del.status, 200);

  const syncAfter = JSON.parse(fs.readFileSync(path.join(data, 'sync.json'), 'utf8'));
  assert.equal(syncAfter.users['1'], undefined);
  assert.equal(syncAfter.users['1::p_aaaa1111'], undefined);
  assert.equal(fs.existsSync(path.join(data, 'avatars', 'banner_1.img')), false);
  const votesAfter = JSON.parse(fs.readFileSync(path.join(data, 'feature-votes.json'), 'utf8'));
  assert.equal(votesAfter.byUser['1'], undefined);
  const oauthAfter = JSON.parse(fs.readFileSync(path.join(data, 'oauth-state.json'), 'utf8'));
  assert.equal(oauthAfter.tgLink.deadbeef12345678, undefined);
  // Хост-комната Watch Party закрыта
  assert.equal((await req(`/alapi/rooms/${code}`)).status, 404);
  // Баг-репорты пользователя обезличены
  const bugs = bugReportStore.loadBugReports(path.join(data, 'bug-reports.jsonl'), { sinceDays: 0 });
  assert.equal(bugs[0].userId, null);
  assert.equal(bugs[0].contact, '');
});

test('P1 kodik-redirect port/userinfo guards, proxy-security IPv6 /64, bug-report 4MB rotation, and hls-relay playlist rewrite', async () => {
  // kodik-redirect: запрет нестандартного порта и userinfo в Location
  const front = 'https://cloud2.solodcdn.com/u/1/720.mp4:hls:manifest.m3u8';
  for (const badLoc of [
    'https://magnesium.cloud2.solodcdn.com:8443/u/1/720.m3u8',
    'https://user:pass@magnesium.cloud2.solodcdn.com/u/1/720.m3u8', // gitleaks:allow
  ]) {
    assert.equal(await resolveBlockedFront(front, '', async () => ({ status: 302, location: badLoc })), front);
  }

  // proxy-security: IPv6 /64 и IPv4-mapped
  assert.equal(normalizeRateLimitIp('::ffff:203.0.113.5'), '203.0.113.5');
  assert.equal(normalizeRateLimitIp('2001:db8:1:2::1'), normalizeRateLimitIp('2001:db8:1:2::ffff'));

  // hls-relay: валидация Range, редиректов и перезапись .m3u8
  assert.equal(isValidRangeHeader('bytes=0-1023'), true);
  assert.equal(isValidRangeHeader('bytes=0-100, 200-300'), true);
  assert.equal(isValidRangeHeader('items=0-5'), false);
  assert.equal(isValidRangeHeader('bytes=0-1\r\nX-Injected: 1'), false);

  assert.ok(isSafeRedirectTarget('https://wasp.cloud2.solodcdn.com/x/a.m3u8', front));
  assert.equal(isSafeRedirectTarget('https://wasp.cloud2.solodcdn.com:8443/x/a.m3u8', front), null);
  assert.equal(isSafeRedirectTarget('https://evil.example/x/a.m3u8', front), null);

  const hlsKey = crypto.randomBytes(16).toString('hex');
  const nowSec = 1_800_000_000;
  const playlist = [
    '#EXTM3U',
    '#EXT-X-KEY:METHOD=AES-128,URI="enc.key"',
    'seg-1.ts',
    'https://wasp.cloud2.solodcdn.com/other/seg-2.ts',
    'https://evil.example/leak.ts',
  ].join('\n');
  const rewritten = rewriteHlsPlaylist(playlist, 'https://magnesium.cloud2.solodcdn.com/u/1/720.m3u8', { secret: hlsKey, ttlSec: 3600, nowSec });
  const lines = rewritten.split('\n');
  const keyMatch = lines[1].match(/URI="([^"]+)"/);
  assert.ok(keyMatch && keyMatch[1].startsWith('/hls/'));
  assert.equal(verifySignedRelayPath(keyMatch[1], hlsKey, nowSec + 10).ok, true);
  assert.equal(verifySignedRelayPath(lines[2], hlsKey, nowSec + 10).ok, true);
  assert.equal(verifySignedRelayPath(lines[3], hlsKey, nowSec + 10).ok, true);
  assert.equal(lines[4], 'https://evil.example/leak.ts');

  // bug-report-store: принудительная ротация при > 4 МБ
  const tmpBugDir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-bugrot-'));
  try {
    const f = path.join(tmpBugDir, 'bugs.jsonl');
    const bigLine = JSON.stringify({ id: 'x', ts: new Date().toISOString(), text: 'A'.repeat(20_000) }) + '\n';
    fs.writeFileSync(f, bigLine.repeat(220)); // ~4.4 МБ при 220 строках
    assert.ok(fs.statSync(f).size > 4 * 1024 * 1024);
    bugReportStore.recordBugReport(f, bugReportStore.buildBugReportRecord({ text: 'newest report' }), { maxEntries: 2000 });
    assert.ok(fs.statSync(f).size <= 4 * 1024 * 1024);
  } finally {
    fs.rmSync(tmpBugDir, { recursive: true, force: true });
  }

  // sweepUserDailyKeys чистит устаревшие ключи
  assert.equal(typeof sweepUserDailyKeys(Date.now() + 2 * DAY_MS), 'number');
});

test('Re-audit regressions: boundary-day watchSamples, tombstone achievement preservation, HLS colon URIs, Watch Party immediate detach, analytics stale-rename, and MX ENOTFOUND', async () => {
  // 1. Boundary-day watchSamples in week & month leaderboards (mskDayStartMs(cutoffMs) instead of raw cutoffMs)
  const now = Date.UTC(2026, 11, 25, 12, 0, 0); // 15:00 MSK
  const weekBoundaryAt = now - 7 * DAY_MS + 3 * 3600_000;   // 18:00 MSK 7 дней назад -> dayStart = 00:00 MSK (до сырого cutoffMs)
  const monthBoundaryAt = now - 30 * DAY_MS + 3 * 3600_000; // 18:00 MSK 30 дней назад -> dayStart = 00:00 MSK
  const oldAt = now - 31 * DAY_MS;

  const epWeek = { animeId: 501, episode: 1, durationMs: 1_200_000, positionMs: 1_200_000, watched: true, updatedAt: weekBoundaryAt };
  const epMonth = { animeId: 502, episode: 1, durationMs: 1_200_000, positionMs: 1_200_000, watched: true, updatedAt: monthBoundaryAt };
  const epOld = { animeId: 503, episode: 1, durationMs: 1_200_000, positionMs: 1_200_000, watched: true, updatedAt: oldAt };
  const boundaryEntry = {
    progress: {
      '501:1': { ...epWeek, ranking: mergeEpisodeRanking(null, epWeek, now) },
      '502:1': { ...epMonth, ranking: mergeEpisodeRanking(null, epMonth, now) },
      '503:1': { ...epOld, ranking: mergeEpisodeRanking(null, epOld, now) },
    },
    favorites: {},
  };
  const statsWeek = calculateUserStats(1, boundaryEntry, { period: 'week', nowMs: now });
  const statsMonth = calculateUserStats(1, boundaryEntry, { period: 'month', nowMs: now });
  assert.equal(statsWeek.watchMinutes, 20);
  assert.equal(statsMonth.watchMinutes, 40);

  // 2. compactSyncUserEntry remembers achievements BEFORE deleting >90d deleted progress tombstones
  const oldNightTs = Date.UTC(2026, 5, 10, 0, 0, 0); // 03:00 MSK (>90 дней назад)
  const legacyUserEntry = {
    progress: {},
    favorites: {},
  };
  for (let i = 1; i <= 5; i++) {
    legacyUserEntry.progress[`900:${i}`] = {
      animeId: 900,
      episode: i,
      durationMs: 1_200_000,
      positionMs: 1_200_000,
      watched: true,
      deleted: true,
      updatedAt: oldNightTs + i * 60_000,
      ranking: { completedAt: oldNightTs + i * 60_000, watchMs: 1_200_000, watchSamples: [] },
    };
  }
  const compacted = compactAllSyncUsers({ users: { '77': legacyUserEntry } }, now);
  assert.equal(compacted.tombstonesRemoved, 5);
  assert.equal(Object.keys(legacyUserEntry.progress).length, 0);
  assert.equal(legacyUserEntry.archivedStats.episodesWatched, 5);
  assert.ok(Array.isArray(legacyUserEntry.earnedAchievements));
  assert.equal(legacyUserEntry.earnedAchievements.includes('first_episode'), true);
  assert.equal(legacyUserEntry.earnedAchievements.includes('night_owl'), true);
  assert.equal(legacyUserEntry.earnedAchievements.includes('marathon_day'), true);

  // 3. hls-relay rewriteHlsPlaylist resolves Kodik colon-in-filename relative URIs (e.g. video.mp4:hls:seg-1.ts)
  const colonHlsKey = crypto.randomBytes(16).toString('hex');
  const nowSec = 1_800_000_000;
  const kodikPlaylist = [
    '#EXTM3U',
    '#EXT-X-KEY:METHOD=AES-128,URI="video.mp4:hls:enc.key"',
    'video.mp4:hls:seg-1-v1-a1.ts',
    '720.mp4:hls:seg-2.ts?hash=abc',
    '/u/1/video.mp4:hls:seg-3.ts',
    'https://evil.example/video.mp4:hls:bad.ts',
  ].join('\n');
  const rewritten = rewriteHlsPlaylist(
    kodikPlaylist,
    'https://magnesium.cloud2.solodcdn.com/u/1/720.mp4:hls:manifest.m3u8',
    { secret: colonHlsKey, ttlSec: 3600, nowSec },
  );
  const lines = rewritten.split('\n');
  const keyUri = lines[1].match(/URI="([^"]+)"/)?.[1] || '';
  const keyCheck = verifySignedRelayPath(keyUri, colonHlsKey, nowSec + 10);
  assert.equal(keyCheck.ok, true);
  assert.equal(keyCheck.upstreamUrl, 'https://magnesium.cloud2.solodcdn.com/u/1/video.mp4:hls:enc.key');
  const seg1Check = verifySignedRelayPath(lines[2], colonHlsKey, nowSec + 10);
  assert.equal(seg1Check.ok, true);
  assert.equal(seg1Check.upstreamUrl, 'https://magnesium.cloud2.solodcdn.com/u/1/video.mp4:hls:seg-1-v1-a1.ts');
  const seg2Check = verifySignedRelayPath(lines[3], colonHlsKey, nowSec + 10);
  assert.equal(seg2Check.ok, true);
  assert.equal(lines[3].endsWith('/u/1/720.mp4:hls:seg-2.ts?hash=abc'), true);
  assert.equal(seg2Check.upstreamUrl, 'https://magnesium.cloud2.solodcdn.com/u/1/720.mp4:hls:seg-2.ts');
  const seg3Check = verifySignedRelayPath(lines[4], colonHlsKey, nowSec + 10);
  assert.equal(seg3Check.ok, true);
  assert.equal(seg3Check.upstreamUrl, 'https://magnesium.cloud2.solodcdn.com/u/1/video.mp4:hls:seg-3.ts');
  assert.equal(lines[5], 'https://evil.example/video.mp4:hls:bad.ts');

  // 4. watch-party attachSse skips starting pingTimer if client detaches during initial members broadcast
  const hub = createWatchPartyHub();
  const t0 = 1_700_000_000_000;
  const room = hub.createRoom({ hostUserId: 99, hostNick: 'Host', animeId: 52991, nowMs: t0 });
  const origSetInterval = global.setInterval;
  let intervalsStarted = 0;
  global.setInterval = (...args) => {
    intervalsStarted += 1;
    return origSetInterval(...args);
  };
  try {
    let writes = 0;
    const immediateDetachRes = {
      writableEnded: false,
      destroyed: false,
      writableLength: 0,
      writeHead() {},
      write() {
        writes += 1;
        // 1st write is initial 'state', 2nd write is 'members' broadcast -> throws and detaches client
        if (writes >= 2) throw new Error('socket closed during members broadcast');
      },
      end() {},
      destroy() { this.destroyed = true; },
      on() {},
    };
    const attached = hub.attachSse(room.code, { on() {} }, immediateDetachRes, { ip: '198.51.100.7', nick: 'Drop' }, t0);
    assert.equal(attached.ok, true);
    assert.equal(intervalsStarted, 0);
    assert.equal(hub.stats().totalSse, 0);
  } finally {
    global.setInterval = origSetInterval;
  }

  // 5. analytics-store flushAsync refuses stale rename when synchronous flush() already persisted a newer generation
  const tmpAnalyticsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-analytics-race-'));
  const analyticsFile = path.join(tmpAnalyticsDir, 'analytics.json');
  const origDelay = process.env.ANIPULSE_ANALYTICS_WRITE_DELAY_MS;
  const origWriteFile = fs.promises.writeFile;
  process.env.ANIPULSE_ANALYTICS_WRITE_DELAY_MS = '60000';
  try {
    const idA = 'aaaaaaaa-1111-2222-3333-444444444444';
    const idB = 'bbbbbbbb-1111-2222-3333-444444444444';
    analyticsStore.recordHeartbeat(analyticsFile, { installId: idA, platform: 'web', event: 'start' }, null, now);

    let intercepted = false;
    let capturedTmp = '';
    fs.promises.writeFile = async function patchedWriteFile(filePath, content, opts) {
      if (!intercepted && String(filePath).startsWith(`${analyticsFile}.tmp.`)) {
        intercepted = true;
        capturedTmp = String(filePath);
        await origWriteFile.call(this, filePath, content, opts);
        // Пока async writeFile писал поколение 1, приходит поколение 2 и синхронно флашится на диск
        analyticsStore.recordHeartbeat(analyticsFile, { installId: idB, platform: 'android', event: 'start' }, null, now + 1000);
        assert.equal(analyticsStore.flush(analyticsFile), true);
        return;
      }
      return origWriteFile.call(this, filePath, content, opts);
    };

    await analyticsStore.flushAsync(analyticsFile);
    assert.equal(intercepted, true);
    assert.equal(fs.existsSync(capturedTmp), false, 'stale temporary file must be unlinked');
    const persisted = JSON.parse(fs.readFileSync(analyticsFile, 'utf8'));
    assert.ok(persisted.installs[idA], 'install A must be preserved');
    assert.ok(persisted.installs[idB], 'newer install B must NOT be overwritten by stale async rename');
  } finally {
    fs.promises.writeFile = origWriteFile;
    if (origDelay === undefined) delete process.env.ANIPULSE_ANALYTICS_WRITE_DELAY_MS;
    else process.env.ANIPULSE_ANALYTICS_WRITE_DELAY_MS = origDelay;
    fs.rmSync(tmpAnalyticsDir, { recursive: true, force: true });
  }

  // 6. checkEmailDomainMx returns false immediately on ENOTFOUND without A/AAAA fallback, and treats unknown fallback errors as transient
  clearMxCache();
  let fallbackCalls = 0;
  const nxRes = await checkEmailDomainMx('nonexistent-domain.example.org', {
    force: true,
    dnsPromises: {
      resolveMx: async () => { const e = new Error('nxdomain'); e.code = 'ENOTFOUND'; throw e; },
      resolve4: async () => { fallbackCalls += 1; return ['93.184.216.34']; },
      resolve6: async () => { fallbackCalls += 1; return ['2001:db8::1']; },
    },
  });
  assert.equal(nxRes.ok, false);
  assert.equal(fallbackCalls, 0);

  const unknownFallbackErr = await checkEmailDomainMx('weird-fallback.example.org', {
    force: true,
    dnsPromises: {
      resolveMx: async () => { const e = new Error('no mx'); e.code = 'ENODATA'; throw e; },
      resolve4: async () => { const e = new Error('bad resp'); e.code = 'EBADRESP'; throw e; },
      resolve6: async () => { const e = new Error('no aaaa'); e.code = 'ENODATA'; throw e; },
    },
  });
  assert.equal(unknownFallbackErr.ok, true);
  assert.equal(unknownFallbackErr.transient, true);
});
