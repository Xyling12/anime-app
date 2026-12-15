'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');
const { spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..', '..');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-lb-'));
let gateway, baseUrl, tokenUser1, tokenUser2;

function hash(value) {
  const salt = 'lb-test-salt';
  return `${salt}:${crypto.scryptSync(value, salt, 32).toString('hex')}`;
}

async function port() {
  return new Promise((resolve, reject) => {
    const server = http.createServer(); server.on('error', reject);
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
    seq: 5,
    users: [
      { id: 1, nick: 'TopWatcher', email: 'top@test.local', pass: hash('Pass-1'), emailVerified: true, avatar: 2 },
      { id: 2, nick: 'CasualFan', email: 'fan@test.local', pass: hash('Pass-2'), emailVerified: true, avatar: 5 },
      { id: 3, nick: 'CustomUser', email: 'custom@test.local', pass: hash('Pass-3'), emailVerified: true, avatar: 2, customAvatar: true, customAvatarMime: 'image/jpeg', avatarRev: 3 },
      { id: 4, nick: 'BannedUser', email: 'banned@test.local', pass: hash('Pass-4'), emailVerified: true, avatar: 1, bannedUntil: Date.now() + 86400000 },
      { id: 5, nick: 'FreshViewer', email: 'fresh@test.local', pass: hash('Pass-5'), emailVerified: true, avatar: 1 },
    ],
  }));
  fs.writeFileSync(path.join(data, 'auth-secret'), 'e'.repeat(64));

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

  const login1 = await api('/alapi/auth/login', 'POST', { login: 'TopWatcher', password: 'Pass-1' });
  tokenUser1 = login1.json.token;
  const login2 = await api('/alapi/auth/login', 'POST', { login: 'CasualFan', password: 'Pass-2' });
  tokenUser2 = login2.json.token;
});

after(() => {
  if (gateway && !gateway.killed) gateway.kill();
  fs.rmSync(data, { recursive: true, force: true });
});

test('leaderboard returns sorted ranks and stats based on synced progress', async () => {
  const progressUser1 = [];
  for (let i = 1; i <= 15; i++) {
    progressUser1.push({
      animeId: 100 + i,
      episode: 1,
      positionMs: 1400000,
      durationMs: 1400000,
      watched: true,
      updatedAt: Date.now(),
    });
  }
  await api('/alapi/sync', 'POST', { progress: progressUser1, favorites: [{ animeId: 101, status: 'completed' }] }, tokenUser1);

  const progressUser2 = [];
  for (let i = 1; i <= 5; i++) {
    progressUser2.push({
      animeId: 200 + i,
      episode: 1,
      positionMs: 1400000,
      durationMs: 1400000,
      watched: true,
      updatedAt: Date.now(),
    });
  }
  await api('/alapi/sync', 'POST', { progress: progressUser2 }, tokenUser2);

  const lbRes = await api('/alapi/leaderboard', 'GET', null, tokenUser1);
  assert.equal(lbRes.status, 200);
  assert.equal(lbRes.json.leaderboard.length, 2);
  assert.equal(lbRes.json.leaderboard[0].nick, 'TopWatcher');
  assert.equal(lbRes.json.leaderboard[0].rank, 1);
  assert.equal(lbRes.json.leaderboard[0].episodesWatched, 15);
  assert.equal(lbRes.json.leaderboard[0].levelTitle, 'Любитель');
  assert.equal(lbRes.json.leaderboard[0].completedTitles, 1);

  assert.equal(lbRes.json.leaderboard[1].nick, 'CasualFan');
  assert.equal(lbRes.json.leaderboard[1].rank, 2);
  assert.equal(lbRes.json.leaderboard[1].episodesWatched, 5);
  assert.equal(lbRes.json.leaderboard[1].levelTitle, 'Новичок');

  assert.equal(lbRes.json.myRank.rank, 1);
  assert.equal(lbRes.json.myRank.nick, 'TopWatcher');
});

test('stats/me returns detailed breakdown for current user', async () => {
  const statsRes = await api('/alapi/stats/me', 'GET', null, tokenUser2);
  assert.equal(statsRes.status, 200);
  assert.equal(statsRes.json.nick, 'CasualFan');
  assert.equal(statsRes.json.episodesWatched, 5);
  assert.equal(statsRes.json.rank, 2);
  assert.equal(statsRes.json.level, 1);
  assert.equal(statsRes.json.nextTarget, 10);
});

test('leaderboard excludes timed-banned users and exposes avatar -1 with avatarRev for custom avatars', async () => {
  const loginCustom = await api('/alapi/auth/login', 'POST', { login: 'CustomUser', password: 'Pass-3' });
  const tokenCustom = loginCustom.json.token;
  assert.ok(tokenCustom);

  await api('/alapi/sync', 'POST', {
    progress: [{
      animeId: 301,
      episode: 1,
      positionMs: 1200000,
      durationMs: 1400000,
      watched: true,
      updatedAt: Date.now(),
    }],
  }, tokenCustom);

  // Симулируем синхронизированные данные у временно забаненного пользователя.
  const syncPath = path.join(data, 'sync.json');
  const syncDb = JSON.parse(fs.readFileSync(syncPath, 'utf8'));
  syncDb.users['4'] = {
    progress: {
      '401:1': { animeId: 401, episode: 1, positionMs: 1400000, durationMs: 1400000, watched: true, updatedAt: Date.now() },
    },
    favorites: {},
  };
  fs.writeFileSync(syncPath, JSON.stringify(syncDb));

  // Инвалидируем кеш лидерборда через повторный /sync от CustomUser.
  await api('/alapi/sync', 'POST', { progress: [] }, tokenCustom);

  const lbRes = await api('/alapi/leaderboard', 'GET', null, tokenCustom);
  assert.equal(lbRes.status, 200);
  assert.equal(lbRes.json.leaderboard.some(x => x.nick === 'BannedUser'), false);

  const customRow = lbRes.json.leaderboard.find(x => x.nick === 'CustomUser');
  assert.ok(customRow);
  assert.equal(customRow.avatar, -1);
  assert.equal(customRow.avatarCustom, true);
  assert.equal(customRow.avatarRev, 3);
});

test('leaderboard supports week/month periods, daily spike cap, and rejects zero-progress watched spam', async () => {
  const now = Date.now();
  const oldTs = now - 45 * 86400_000;
  const recentProgress = [];
  // 50 серий в один день -> мягкий дневной лимит 40
  for (let i = 1; i <= 50; i++) {
    recentProgress.push({
      animeId: 900,
      episode: i,
      positionMs: 1300_000,
      durationMs: 1400_000,
      watched: true,
      updatedAt: now - 1000,
    });
  }
  // 10 спам-записей без реальной длительности/прогресса -> должны игнорироваться
  for (let i = 1; i <= 10; i++) {
    recentProgress.push({
      animeId: 901,
      episode: i,
      positionMs: 0,
      durationMs: 0,
      watched: true,
      updatedAt: now - 500,
    });
  }
  // 3 старые серии 45 дней назад -> попадают в all, но не в week/month
  for (let i = 1; i <= 3; i++) {
    recentProgress.push({
      animeId: 902,
      episode: i,
      positionMs: 1200_000,
      durationMs: 1400_000,
      watched: true,
      updatedAt: oldTs - i * 86400_000,
    });
  }
  await api('/alapi/sync', 'POST', { progress: recentProgress }, tokenUser2);

  const weekRes = await api('/alapi/leaderboard?period=week', 'GET', null, tokenUser2);
  assert.equal(weekRes.status, 200);
  assert.equal(weekRes.json.period, 'week');
  const u2Week = weekRes.json.leaderboard.find(x => x.nick === 'CasualFan');
  assert.ok(u2Week);
  // 5 из первого теста + 50 новых в тот же день = 55 -> cap 40 за сутки
  assert.equal(u2Week.episodesWatched, 40);

  const allRes = await api('/alapi/leaderboard?period=all', 'GET', null, tokenUser2);
  const u2All = allRes.json.leaderboard.find(x => x.nick === 'CasualFan');
  assert.ok(u2All);
  // 40 за сегодня + 3 старые серии в разные дни = 43
  assert.equal(u2All.episodesWatched, 43);
});

test('stats/me, user card, and comments expose streaks, achievements, and author rank badge', async () => {
  const now = Date.now();
  // 3 дня подряд для TopWatcher (сегодня уже есть 15 серий -> добавляем вчера и позавчера)
  await api('/alapi/sync', 'POST', {
    progress: [
      { animeId: 777, episode: 1, positionMs: 1400_000, durationMs: 1400_000, watched: true, updatedAt: now - 86400_000 },
      { animeId: 777, episode: 2, positionMs: 1400_000, durationMs: 1400_000, watched: true, updatedAt: now - 2 * 86400_000 },
    ],
  }, tokenUser1);

  const cmPost = await api('/alapi/comments', 'POST', { animeId: '52991', text: 'Отличная серия!' }, tokenUser1);
  assert.equal(cmPost.status, 200);
  assert.equal(cmPost.json.levelTitle, 'Любитель');
  assert.equal(cmPost.json.badge, '🍿');

  const cmGet = await api('/alapi/comments?animeId=52991', 'GET');
  assert.equal(cmGet.status, 200);
  assert.equal(cmGet.json[0].levelTitle, 'Любитель');
  assert.equal(cmGet.json[0].badge, '🍿');

  const statsRes = await api('/alapi/stats/me', 'GET', null, tokenUser1);
  assert.equal(statsRes.status, 200);
  assert.equal(statsRes.json.streakDays, 3);
  assert.equal(statsRes.json.bestStreakDays, 3);
  assert.equal(statsRes.json.currentLevelMin, 10);
  assert.equal(statsRes.json.nextTarget, 50);
  assert.ok(Array.isArray(statsRes.json.achievements));
  assert.equal(statsRes.json.achievementsTotal, 17);
  const byId = Object.fromEntries(statsRes.json.achievements.map(a => [a.id, a]));
  assert.equal(byId.first_episode.unlocked, true);
  assert.equal(byId.marathon_day.unlocked, true);
  assert.equal(byId.streak_3.unlocked, true);
  assert.equal(byId.first_completed.unlocked, true);
  assert.equal(byId.first_comment.unlocked, true);
  assert.equal(byId.top_10.unlocked, true);

  const cardRes = await api('/alapi/user?nick=TopWatcher', 'GET', null, tokenUser2);
  assert.equal(cardRes.status, 200);
  assert.equal(cardRes.json.levelTitle, 'Любитель');
  assert.equal(cardRes.json.badge, '🍿');
  assert.equal(cardRes.json.streakDays, 3);
  assert.ok(cardRes.json.achievementsUnlocked >= 6);
  assert.equal(cardRes.json.achievementsTotal, 17);
});

test('rewatching legacy episodes preserves their completion dates, streak and awards', async () => {
  const syncPath = path.join(data, 'sync.json');
  const db = JSON.parse(fs.readFileSync(syncPath, 'utf8'));
  const progress = db.users['1'].progress;
  const middle = new Date(Date.now() - 15 * 86400_000);
  middle.setUTCHours(0, 0, 0, 0); // 03:00 МСК
  for (let episode = 1; episode <= 3; episode++) {
    progress['1000:' + episode] = {
      animeId: 1000, episode, positionMs: 1200_000, durationMs: 1200_000, watched: true,
      updatedAt: middle.getTime() + (episode - 2) * 86400_000,
    };
  }
  // Убираем серии из первого сценария со стриком, чтобы он не влиял на результат.
  delete progress['777:1'];
  delete progress['777:2'];
  db.users['1'].earnedAchievements = [];
  fs.writeFileSync(syncPath, JSON.stringify(db));

  const before = (await api('/alapi/stats/me', 'GET', null, tokenUser1)).json;
  const weekBefore = (await api('/alapi/leaderboard?period=week', 'GET', null, tokenUser1)).json.myRank;
  const replay = {
    ...progress['1000:2'], updatedAt: Date.now(), positionMs: 0, watched: false,
    ranking: { completedAt: Date.now(), watchMs: 999_999_999 },
  };
  const synced = await api('/alapi/sync', 'POST', { progress: [replay] }, tokenUser1);
  assert.equal(synced.status, 200);
  const syncedEpisode = synced.json.progress.find(p => p.animeId === 1000 && p.episode === 2);
  assert.equal(syncedEpisode.positionMs, 0);
  assert.equal(syncedEpisode.ranking, undefined);
  const after = (await api('/alapi/stats/me', 'GET', null, tokenUser1)).json;
  const weekAfter = (await api('/alapi/leaderboard?period=week', 'GET', null, tokenUser1)).json.myRank;
  assert.equal(before.bestStreakDays, 3);
  assert.equal(after.bestStreakDays, 3);
  assert.equal(after.episodesWatched, before.episodesWatched);
  assert.equal(after.watchMinutes, before.watchMinutes);
  assert.equal(weekAfter.episodesWatched, weekBefore.episodesWatched);
  assert.equal(weekAfter.watchMinutes, weekBefore.watchMinutes);
  for (const id of ['streak_3', 'night_owl']) {
    assert.equal(after.achievements.find(a => a.id === id).unlocked, true);
  }
});

test('period ratings include only newly recorded watch time and deduplicate sync retries', async () => {
  const now = Date.now();
  const weekBefore = (await api('/alapi/leaderboard?period=week', 'GET', null, tokenUser2)).json.myRank;
  const monthBefore = (await api('/alapi/leaderboard?period=month', 'GET', null, tokenUser2)).json.myRank;
  const partial = { animeId: 1001, episode: 1, durationMs: 1200_000, positionMs: 600_000, updatedAt: now - 14 * 86400_000 };
  const finished = { ...partial, positionMs: 1200_000, watched: true, updatedAt: now - 86400_000 };
  for (const item of [partial, finished, partial, finished, { ...finished, updatedAt: now, deleted: true }]) {
    assert.equal((await api('/alapi/sync', 'POST', { progress: [item] }, tokenUser2)).status, 200);
  }
  const week = (await api('/alapi/leaderboard?period=week', 'GET', null, tokenUser2)).json.myRank;
  const month = (await api('/alapi/leaderboard?period=month', 'GET', null, tokenUser2)).json.myRank;
  assert.equal(week.watchMinutes - weekBefore.watchMinutes, 10);
  assert.equal(month.watchMinutes - monthBefore.watchMinutes, 20);
  assert.equal(week.episodesWatched - weekBefore.episodesWatched, 1);
  assert.equal(month.episodesWatched - monthBefore.episodesWatched, 1);
});

test('earned collection achievement survives removing a title from the collection', async () => {
  await api('/alapi/sync', 'POST', {
    favorites: [{ animeId: 101, status: 'completed', deleted: true, updatedAt: Date.now() }],
  }, tokenUser1);
  const { json } = await api('/alapi/stats/me', 'GET', null, tokenUser1);
  assert.equal(json.completedTitles, 0);
  assert.equal(json.achievements.find(a => a.id === 'first_completed').unlocked, true);
});

test('restricted public cards omit progress and achievements for guests and signed-in viewers', async () => {
  for (const token of [null, tokenUser1]) {
    const { status, json } = await api('/alapi/user?nick=BannedUser', 'GET', null, token);
    assert.equal(status, 200);
    assert.equal(json.restricted, true);
    assert.equal(json.stats, null);
    for (const field of [
      'rank', 'level', 'levelTitle', 'badge', 'streakDays', 'bestStreakDays',
      'achievements', 'achievementsUnlocked', 'achievementsTotal', 'commentsCount', 'ratingsCount',
    ]) {
      assert.equal(Object.hasOwn(json, field), false, field);
    }
  }
});

test('unranked user gets rank 0, watch time is capped against 24h spoofing, DELETE rating cleans empty key and sync preserves favorite score', async () => {
  // 1. Пользователь без просмотров -> rank должен быть 0 (а не totalParticipants + 1).
  const loginFresh = await api('/alapi/auth/login', 'POST', { login: 'FreshViewer', password: 'Pass-5' });
  assert.equal(loginFresh.status, 200);
  const freshToken = loginFresh.json.token;

  const lbFresh = await api('/alapi/leaderboard?period=week', 'GET', null, freshToken);
  assert.equal(lbFresh.status, 200);
  assert.equal(lbFresh.json.myRank.rank, 0);

  const statsFresh = await api('/alapi/stats/me', 'GET', null, freshToken);
  assert.equal(statsFresh.status, 200);
  assert.equal(statsFresh.json.rank, 0);

  // 2. Забаненный пользователь получает myRank = null в лидерборде.
  const loginBanned = await api('/alapi/auth/login', 'POST', { login: 'BannedUser', password: 'Pass-4' });
  const lbBanned = await api('/alapi/leaderboard?period=all', 'GET', null, loginBanned.json.token);
  assert.equal(lbBanned.status, 200);
  assert.equal(lbBanned.json.myRank, null);

  // 3. Антинакрутка времени просмотра: поддельный 24ч эпизод режется до 4ч, а 6 таких эпизодов за день — до 16ч (960 мин).
  const now = Date.now();
  const spoofed = [];
  for (let i = 1; i <= 6; i++) {
    spoofed.push({
      animeId: 8800,
      episode: i,
      durationMs: 24 * 60 * 60 * 1000,
      positionMs: 24 * 60 * 60 * 1000,
      watched: true,
      updatedAt: now,
    });
  }
  const syncSpoof = await api('/alapi/sync', 'POST', { progress: spoofed }, freshToken);
  assert.equal(syncSpoof.status, 200);
  const freshStatsAfter = await api('/alapi/stats/me', 'GET', null, freshToken);
  assert.equal(freshStatsAfter.json.watchMinutes, 960);

  // 4. DELETE /alapi/rating удаляет пустой объект тайтла из ratings.json.
  assert.equal((await api('/alapi/rating', 'POST', { animeId: 55555, score: 9 }, tokenUser1)).status, 200);
  const delRes = await api('/alapi/rating?animeId=55555', 'DELETE', null, tokenUser1);
  assert.equal(delRes.status, 200);
  assert.equal(delRes.json.avg, null);
  assert.equal(delRes.json.count, 0);
  assert.equal(delRes.json.my, null);
  const ratingsFile = JSON.parse(fs.readFileSync(path.join(data, 'ratings.json'), 'utf8'));
  assert.equal(Object.hasOwn(ratingsFile, '55555'), false);

  // 5. sync сохраняет Favorite.score, если веб-клиент присылает обновление без score.
  const t1 = Date.now();
  await api('/alapi/sync', 'POST', {
    favorites: [{ animeId: 77777, title: 'ScoreKeep', score: '8.95', status: 'watching', updatedAt: t1 }],
  }, freshToken);
  const resFav = await api('/alapi/sync', 'POST', {
    favorites: [{ animeId: 77777, title: 'ScoreKeep', score: null, status: 'completed', updatedAt: t1 + 1000 }],
  }, freshToken);
  const fav = resFav.json.favorites.find(f => f.animeId === 77777);
  assert.equal(fav.status, 'completed');
  assert.equal(fav.score, '8.95');
});
