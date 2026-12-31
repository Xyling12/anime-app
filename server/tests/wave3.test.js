'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');
const { spawn } = require('node:child_process');

const { isValidRoomCode } = require('../watch-party');
const { slugifyListTitle, normalizeDubLabel } = require('../wave3');

const root = path.resolve(__dirname, '..', '..');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-wave3-'));
let gateway, baseUrl, tokenFree, tokenPlus;

function hash(value) {
  const salt = 'wave3-test-salt';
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

async function api(route, method = 'GET', body, token) {
  const response = await fetch(baseUrl + route, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const ct = response.headers.get('content-type') || '';
  const dataOut = ct.includes('application/json') ? await response.json() : await response.text();
  return { status: response.status, headers: response.headers, body: dataOut };
}

before(async () => {
  const futurePlus = Date.now() + 60 * 24 * 3600 * 1000;
  fs.writeFileSync(path.join(data, 'users.json'), JSON.stringify({
    seq: 2,
    users: [
      { id: 1, nick: 'FreeViewer', email: 'free@test.local', pass: hash('Pass-1'), emailVerified: true, avatar: 1 },
      { id: 2, nick: 'PlusHost', email: 'plus@test.local', pass: hash('Pass-2'), emailVerified: true, avatar: 3, plusUntil: futurePlus, paidKeeper: true, plusMonthsStreak: 2 },
    ],
  }));
  fs.writeFileSync(path.join(data, 'auth-secret'), 'b'.repeat(64));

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

  tokenFree = (await api('/alapi/auth/login', 'POST', { login: 'FreeViewer', password: 'Pass-1' })).body.token;
  tokenPlus = (await api('/alapi/auth/login', 'POST', { login: 'PlusHost', password: 'Pass-2' })).body.token;
});

after(async () => {
  await require('./_cleanup').stopChildAndCleanup(gateway, data);
});

test('Q2: запрет кеширования профилей, личных подборок, голосов и карточки зрителя', async () => {
  for (const route of ['/alapi/profiles', '/alapi/lists', '/alapi/votes', '/alapi/user?nick=FreeViewer']) {
    const response = await api(route, 'GET', null, tokenPlus);
    assert.equal(response.status, 200, route);
    assert.equal(response.headers.get('cache-control'), 'no-store', route);
  }
});

test('wave3 unit helpers normalize dubs and transliterate Russian list slugs', () => {
  assert.equal(normalizeDubLabel('anilibria'), 'AniLibria');
  assert.equal(normalizeDubLabel('kodik:610:AniDUB'), 'AniDUB');
  assert.equal(normalizeDubLabel('kodik:609:Студийная Банда'), 'Студийная Банда');
  assert.equal(slugifyListTitle('Любимые киберпанк аниме!', 'lst_1'), 'lyubimye-kiberpank-anime');
});

test('Watch Party: Plus creates room, guests join & chat free, only host syncs & closes', async () => {
  // Обычный аккаунт не может создавать комнату
  const denied = await api('/alapi/rooms', 'POST', { animeId: 52991, episode: 1 }, tokenFree);
  assert.equal(denied.status, 403);

  // Заблокированный тайтл отклоняется
  const blocked = await api('/alapi/rooms', 'POST', { animeId: 1535, episode: 1 }, tokenPlus);
  assert.equal(blocked.status, 400);

  // Plus создаёт комнату
  const created = await api('/alapi/rooms', 'POST', {
    animeId: 52991,
    animeTitle: 'Провожающая в последний путь Фрирен',
    episode: 2,
    dub: 'AniLibria',
    positionSec: 120,
    playing: true,
  }, tokenPlus);
  assert.equal(created.status, 200);
  assert.equal(created.body.ok, true);
  const code = created.body.room.code;
  assert.equal(isValidRoomCode(code), true);
  assert.match(created.body.shareUrl, new RegExp(`watch/52991/2\\?room=${code}$`));

  // Гость без авторизации читает комнату и пишет в мини-чат бесплатно
  const guestRead = await api(`/alapi/rooms/${code}`, 'GET');
  assert.equal(guestRead.headers.get('cache-control'), 'no-store');
  assert.equal(guestRead.status, 200);
  assert.equal(guestRead.body.room.episode, 2);
  assert.equal(guestRead.body.room.hostNick, 'PlusHost');

  const guestChat = await api(`/alapi/rooms/${code}/chat`, 'POST', { nick: 'Гость-Алиса', text: 'Го смотреть!' });
  assert.equal(guestChat.status, 200);
  assert.equal(guestChat.body.message.nick, 'Гость-Алиса');
  assert.equal(guestChat.body.message.isHost, false);

  // Гость и чужой пользователь не могут управлять таймкодом или закрыть комнату
  const guestSync = await api(`/alapi/rooms/${code}/sync`, 'POST', { playing: false, positionSec: 0 });
  assert.equal(guestSync.status, 401);
  const otherSync = await api(`/alapi/rooms/${code}/sync`, 'POST', { playing: false, positionSec: 0 }, tokenFree);
  assert.equal(otherSync.status, 403);
  const otherClose = await api(`/alapi/rooms/${code}/close`, 'POST', {}, tokenFree);
  assert.equal(otherClose.status, 403);

  // Хост обновляет серию и таймкод
  const synced = await api(`/alapi/rooms/${code}/sync`, 'POST', {
    playing: false,
    positionSec: 345.5,
    episode: 3,
    dub: 'Студийная Банда',
  }, tokenPlus);
  assert.equal(synced.status, 200);
  assert.equal(synced.body.room.episode, 3);
  assert.equal(synced.body.room.positionSec, 345.5);
  assert.equal(synced.body.room.dub, 'Студийная Банда');

  // Хост закрывает комнату
  const closed = await api(`/alapi/rooms/${code}/close`, 'POST', {}, tokenPlus);
  assert.equal(closed.status, 200);
  const afterClose = await api(`/alapi/rooms/${code}`, 'GET');
  assert.equal(afterClose.status, 404);
});

test('Family profiles isolate sync progress & favorites up to 3 profiles for Plus', async () => {
  const freeList = await api('/alapi/profiles', 'GET', null, tokenFree);
  assert.equal(freeList.status, 200);
  assert.equal(freeList.body.maxProfiles, 1);
  assert.equal(freeList.body.profiles.length, 1);

  const freeCreate = await api('/alapi/profiles', 'POST', { action: 'create', name: 'Второй' }, tokenFree);
  assert.equal(freeCreate.status, 403);

  const p2 = await api('/alapi/profiles', 'POST', { action: 'create', name: 'Жена', avatar: 'sakura', color: '#ff4d8d' }, tokenPlus);
  assert.equal(p2.status, 200);
  const p2Id = p2.body.profile.id;
  assert.match(p2Id, /^p_[a-f0-9]+$/);

  const p3 = await api('/alapi/profiles', 'POST', { action: 'create', name: 'Гостиная ТВ', avatar: 'moon', color: '#38bdf8' }, tokenPlus);
  assert.equal(p3.status, 200);
  assert.equal(p3.body.profiles.length, 3);

  // 4-й профиль запрещён
  const p4 = await api('/alapi/profiles', 'POST', { action: 'create', name: 'Лишний' }, tokenPlus);
  assert.equal(p4.status, 400);

  const now = Date.now();
  // Записываем разные тайтлы в main и во 2-й профиль
  await api('/alapi/sync', 'POST', {
    profileId: 'main',
    progress: [{ animeId: 52991, episode: 1, positionMs: 1200000, durationMs: 1440000, watched: true, dubId: 'anilibria', title: 'Фрирен', updatedAt: now }],
    favorites: [{ animeId: 52991, title: 'Фрирен', status: 'watching', score: 10, updatedAt: now }],
  }, tokenPlus);

  await api('/alapi/sync', 'POST', {
    profileId: p2Id,
    progress: [{ animeId: 16498, episode: 4, positionMs: 900000, durationMs: 1440000, watched: true, dubId: 'kodik:610:AniDUB', title: 'Атака титанов', updatedAt: now }],
    favorites: [{ animeId: 16498, title: 'Атака титанов', status: 'completed', score: 9, updatedAt: now }],
  }, tokenPlus);

  const mainSync = await api('/alapi/sync?profileId=main', 'GET', null, tokenPlus);
  const p2Sync = await api(`/alapi/sync?profileId=${p2Id}`, 'GET', null, tokenPlus);
  assert.equal(mainSync.body.favorites.some(f => f.animeId === 52991), true);
  assert.equal(mainSync.body.favorites.some(f => f.animeId === 16498), false);
  assert.equal(p2Sync.body.favorites.some(f => f.animeId === 16498), true);
  assert.equal(p2Sync.body.favorites.some(f => f.animeId === 52991), false);

  // Нельзя удалить main, можно удалить p3
  const delMain = await api('/alapi/profiles', 'POST', { action: 'delete', id: 'main' }, tokenPlus);
  assert.equal(delMain.status, 400);
  const delP3 = await api('/alapi/profiles', 'POST', { action: 'delete', id: p3.body.profile.id }, tokenPlus);
  assert.equal(delP3.status, 200);
  assert.equal(delP3.body.profiles.length, 2);
});

test('Deep analytics returns 365d heatmap & dub radar for Plus, real teaser for Free, plus export', async () => {
  const now = Date.now();
  await api('/alapi/sync', 'POST', {
    progress: [
      { animeId: 52991, episode: 2, positionMs: 1400000, durationMs: 1440000, watched: true, dubId: 'anilibria', title: 'Фрирен', updatedAt: now - 3600_000 },
      { animeId: 52991, episode: 3, positionMs: 1400000, durationMs: 1440000, watched: true, dubId: 'kodik:610:AniDUB', title: 'Фрирен', updatedAt: now - 100 * 24 * 3600_000 },
    ],
    favorites: [{ animeId: 52991, title: 'Фрирен', status: 'watching', score: 9, updatedAt: now }],
  }, tokenFree);

  const freeAn = await api('/alapi/profile/analytics', 'GET', null, tokenFree);
  assert.equal(freeAn.status, 200);
  assert.equal(freeAn.body.locked, true);
  assert.equal(freeAn.body.thisMonth.episodes, 1);
  // Для free-пользователя тепловая карта ограничена 30-дневным превью
  assert.equal(freeAn.body.heatmap365.length, 1);

  const plusAn = await api('/alapi/profile/analytics', 'GET', null, tokenPlus);
  assert.equal(plusAn.status, 200);
  assert.equal(plusAn.body.locked, false);
  assert.equal(plusAn.body.topDubs[0].name, 'AniLibria');
  assert.equal(plusAn.body.thisMonth.topAnime[0].animeId, 52991);

  const exp = await api('/alapi/profile/export', 'GET', null, tokenPlus);
  assert.equal(exp.status, 200);
  assert.equal(exp.body.ok, true);
  assert.equal(Array.isArray(exp.body.favorites), true);
  assert.equal(Array.isArray(exp.body.progress), true);
});

test('Custom lists support Plus CRUD and public share URLs while hiding private lists', async () => {
  const freeDeny = await api('/alapi/lists', 'POST', { action: 'create', title: 'Моё' }, tokenFree);
  assert.equal(freeDeny.status, 403);

  const pubCreated = await api('/alapi/lists', 'POST', {
    action: 'create',
    title: 'Топ зимы',
    description: 'Лучшее за сезон',
    isPublic: true,
  }, tokenPlus);
  assert.equal(pubCreated.status, 200);
  const pubList = pubCreated.body.list;
  assert.equal(pubList.slug, 'top-zimy');

  const added = await api('/alapi/lists', 'POST', {
    action: 'add_item',
    id: pubList.id,
    item: { animeId: 52991, title: 'Фрирен', score: 10 },
  }, tokenPlus);
  assert.equal(added.status, 200);
  assert.equal(added.body.list.items.length, 1);

  const privCreated = await api('/alapi/lists', 'POST', {
    action: 'create',
    title: 'Секретный',
    isPublic: false,
  }, tokenPlus);
  assert.equal(privCreated.status, 200);

  // Гость видит публичную подборку, но получает 404 на приватную
  const pubRead = await api(`/alapi/lists/public?nick=PlusHost&slug=${pubList.slug}`, 'GET');
  assert.equal(pubRead.status, 200);
  assert.equal(pubRead.body.list.items[0].animeId, 52991);

  const privRead = await api(`/alapi/lists/public?nick=PlusHost&slug=${privCreated.body.list.slug}`, 'GET');
  assert.equal(privRead.status, 404);
});

test('Feature voting enforces weights (x3 / 3 votes for Plus, x1 / 1 vote for Free)', async () => {
  const guestVotes = await api('/alapi/votes', 'GET');
  assert.equal(guestVotes.status, 200);
  assert.ok(guestVotes.body.items.length >= 6);

  const guestPost = await api('/alapi/votes', 'POST', { featureId: 'ass_subs' });
  assert.equal(guestPost.status, 401);

  // Free пользователь: 1 голос с весом 1
  const vFree1 = await api('/alapi/votes', 'POST', { featureId: 'ass_subs' }, tokenFree);
  assert.equal(vFree1.status, 200);
  assert.equal(vFree1.body.voteWeight, 1);
  assert.equal(vFree1.body.items.find(x => x.id === 'ass_subs').score, 1);

  const vFree2 = await api('/alapi/votes', 'POST', { featureId: 'calendar_ical' }, tokenFree);
  assert.equal(vFree2.status, 400);

  // Plus пользователь: вес 3 и до 3 голосов
  const vPlus1 = await api('/alapi/votes', 'POST', { featureId: 'ass_subs' }, tokenPlus);
  assert.equal(vPlus1.status, 200);
  assert.equal(vPlus1.body.voteWeight, 3);
  assert.equal(vPlus1.body.items.find(x => x.id === 'ass_subs').score, 4); // 1 + 3

  const vPlus2 = await api('/alapi/votes', 'POST', { featureId: 'calendar_ical' }, tokenPlus);
  const vPlus3 = await api('/alapi/votes', 'POST', { featureId: 'smart_recs' }, tokenPlus);
  assert.equal(vPlus2.status, 200);
  assert.equal(vPlus3.status, 200);

  // 4-й голос отклоняется, снятие одного голоса работает
  const vPlus4 = await api('/alapi/votes', 'POST', { featureId: 'tv_ambient' }, tokenPlus);
  assert.equal(vPlus4.status, 400);
  const unvote = await api('/alapi/votes', 'POST', { featureId: 'smart_recs' }, tokenPlus);
  assert.equal(unvote.status, 200);
  assert.equal(unvote.body.myVotes.length, 2);
});

test('Saved moments isolate cleanly per family profile and export matches active slot', async () => {
  const listRes = await api('/alapi/profiles', 'GET', undefined, tokenPlus);
  assert.equal(listRes.status, 200);
  let kidsProfile = (listRes.body.profiles || []).find(p => !p.isDefault);
  if (!kidsProfile) {
    const cr = await api('/alapi/profiles', 'POST', { action: 'create', name: 'Гостиная', avatar: 'cat', color: '#38bdf8' }, tokenPlus);
    assert.equal(cr.status, 200);
    kidsProfile = cr.body.profile;
  }

  // Сохраняем момент в основной профиль и отдельный момент в семейный профиль
  const mMain = await api('/alapi/moments', 'POST', {
    animeId: 52991,
    animeTitle: 'Фрирен',
    episode: 3,
    timeSec: 420,
    note: 'Основной',
  }, tokenPlus);
  assert.equal(mMain.status, 200);
  assert.equal(mMain.body.profileId, 'main');

  const mKids = await api('/alapi/moments', 'POST', {
    profileId: kidsProfile.id,
    animeId: 56524,
    animeTitle: 'Пожиратель звёзд 4',
    episode: 10,
    timeSec: 777,
    note: 'Гостиная',
  }, tokenPlus);
  assert.equal(mKids.status, 200);
  assert.equal(mKids.body.profileId, kidsProfile.id);

  const gotMain = await api('/alapi/moments', 'GET', undefined, tokenPlus);
  assert.equal(gotMain.status, 200);
  assert.equal(gotMain.body.moments.some(m => m.id === mMain.body.moment.id), true);
  assert.equal(gotMain.body.moments.some(m => m.id === mKids.body.moment.id), false);

  const gotKids = await api(`/alapi/moments?profileId=${encodeURIComponent(kidsProfile.id)}`, 'GET', undefined, tokenPlus);
  assert.equal(gotKids.status, 200);
  assert.equal(gotKids.body.moments.some(m => m.id === mKids.body.moment.id), true);
  assert.equal(gotKids.body.moments.some(m => m.id === mMain.body.moment.id), false);

  const expKids = await api(`/alapi/profile/export?profileId=${encodeURIComponent(kidsProfile.id)}`, 'GET', undefined, tokenPlus);
  assert.equal(expKids.status, 200);
  assert.equal(expKids.body.moments.some(m => m.id === mKids.body.moment.id), true);

  // Удаление по profileId чистит только нужный профиль
  const delKids = await api(`/alapi/moments?id=${encodeURIComponent(mKids.body.moment.id)}&profileId=${encodeURIComponent(kidsProfile.id)}`, 'DELETE', undefined, tokenPlus);
  assert.equal(delKids.status, 200);
  const gotKidsAfter = await api(`/alapi/moments?profileId=${encodeURIComponent(kidsProfile.id)}`, 'GET', undefined, tokenPlus);
  assert.equal(gotKidsAfter.body.moments.length, 0);
});

test('TV QR login: device code issue -> poll pending -> authenticated approve -> single-use token exchange', async () => {
  const issued = await api('/alapi/auth/tv-code', 'POST', {});
  assert.equal(issued.status, 200);
  assert.equal(issued.body.ok, true);
  assert.match(issued.body.code, /^[A-Z0-9]{6}$/);
  assert.match(issued.body.pollSecret, /^[a-f0-9]{64}$/);
  assert.ok(issued.body.verifyUrl.includes(`/tv?code=${issued.body.code}`));

  // Чужой pollSecret отклоняется
  const badPoll = await api('/alapi/auth/tv-poll', 'POST', {
    code: issued.body.code,
    pollSecret: '0'.repeat(64),
  });
  assert.equal(badPoll.status, 403);

  // До подтверждения — pending
  const pending = await api('/alapi/auth/tv-poll', 'POST', {
    code: issued.body.code,
    pollSecret: issued.body.pollSecret,
  });
  assert.equal(pending.status, 200);
  assert.equal(pending.body.status, 'pending');

  // Без авторизации подтвердить нельзя
  const guestApprove = await api('/alapi/auth/tv-approve', 'POST', { code: issued.body.code });
  assert.equal(guestApprove.status, 401);

  // Авторизованный пользователь подтверждает код
  const approved = await api('/alapi/auth/tv-approve', 'POST', { code: issued.body.code }, tokenPlus);
  assert.equal(approved.status, 200);
  assert.equal(approved.body.nick, 'PlusHost');

  // ТВ получает рабочий токен (одноразово)
  const exchanged = await api('/alapi/auth/tv-poll', 'POST', {
    code: issued.body.code,
    pollSecret: issued.body.pollSecret,
  });
  assert.equal(exchanged.status, 200);
  assert.equal(exchanged.body.status, 'approved');
  assert.equal(exchanged.body.nick, 'PlusHost');
  assert.ok(exchanged.body.token);

  // Повторный опрос — код уже удалён (410 expired)
  const replay = await api('/alapi/auth/tv-poll', 'POST', {
    code: issued.body.code,
    pollSecret: issued.body.pollSecret,
  });
  assert.equal(replay.status, 410);

  // Выданный ТВ-токен реально работает для /alapi/auth/me
  const me = await api('/alapi/auth/me', 'GET', undefined, exchanged.body.token);
  assert.equal(me.status, 200);
  assert.equal(me.body.nick, 'PlusHost');
});
