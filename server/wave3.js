// Волна 3 (единый статус «Хранитель»):
// 1) Семейные профили (до 3 профилей на аккаунт для ТВ, планшета и веба)
// 2) Глубокая аналитика (тепловая карта 365 дней, радар озвучек, итоги месяца для 9:16 сторис)
// 3) Пользовательские списки-подборки (до 10 списков + публичные ссылки + экспорт коллекции)
// 4) Голосование за новые фичи (Plus = вес 3 и до 3 голосов, обычный аккаунт = вес 1 и 1 голос)

const crypto = require('crypto');

const DAY_MS = 24 * 60 * 60 * 1000;
const MSK_OFFSET_MS = 3 * 60 * 60 * 1000;

const MAX_FAMILY_PROFILES = 3; // 1 основной + до 2 дополнительных
const PROFILE_AVATARS = Object.freeze(['star', 'fox', 'cat', 'moon', 'sakura', 'bolt', 'oni', 'wave']);
const PROFILE_COLORS = Object.freeze(['#ff4d8d', '#7c4dff', '#38bdf8', '#f59e0b', '#10b981', '#ef4444']);

const MAX_CUSTOM_LISTS = 10;
const MAX_ITEMS_PER_LIST = 100;

const RU_MONTHS = [
  'январь', 'февраль', 'март', 'апрель', 'май', 'июнь',
  'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь',
];

const FEATURE_VOTE_ITEMS = Object.freeze([
  Object.freeze({
    id: 'ass_subs',
    title: 'Стилизованные субтитры .ass в плеере',
    category: 'Плеер',
    description: 'Поддержка шрифтов, надписей на экране и позиционирования для фансаба.',
  }),
  Object.freeze({
    id: 'calendar_ical',
    title: 'Экспорт расписания в Google / Apple Calendar (.ics)',
    category: 'Расписание',
    description: 'Персональная ссылка на календарь выхода серий только из вашего списка «Смотрю».',
  }),
  Object.freeze({
    id: 'smart_recs',
    title: 'Умные рекомендации по вашим оценкам и студиям',
    category: 'Каталог',
    description: 'Подборка похожих тайтлов с учётом любимых озвучек, оценок и завершённых сериалов.',
  }),
  Object.freeze({
    id: 'tv_ambient',
    title: 'Амбиент-подсветка вокруг плеера',
    category: 'Интерфейс',
    description: 'Мягкое свечение по цветам кадра на десктопе и Android TV (с отключением на OLED).',
  }),
  Object.freeze({
    id: 'android_widget',
    title: 'Расширенный виджет онгоингов для Android',
    category: 'Android',
    description: 'Ближайшие серии на сегодня и быстрый запуск продолжения прямо с рабочего стола.',
  }),
  Object.freeze({
    id: 'mal_xml_import',
    title: 'Импорт и экспорт XML-файлов MyAnimeList',
    category: 'Коллекция',
    description: 'Перенос списков из MAL и резервный экспорт коллекции в формате совместимом с MAL.',
  }),
]);

function cleanStr(raw, maxLen) {
  return String(raw || '')
    .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

// ===== 1. Семейные профили =====

function normalizeProfileId(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s || s === 'main') return 'main';
  return /^p_[a-z0-9]{4,16}$/.test(s) ? s : 'main';
}

function listUserProfiles(user, plusActive) {
  const mainProfile = {
    id: 'main',
    name: cleanStr((user && user.nick) || 'Основной', 24) || 'Основной',
    avatar: 'star',
    color: '#ff4d8d',
    isDefault: true,
    createdAt: Number(user && user.createdAt) || 0,
  };
  const extras = Array.isArray(user && user.familyProfiles)
    ? user.familyProfiles
      .filter(p => p && typeof p.id === 'string' && /^p_[a-z0-9]{4,16}$/.test(p.id))
      .slice(0, MAX_FAMILY_PROFILES - 1)
      .map(p => ({
        id: p.id,
        name: cleanStr(p.name, 24) || 'Профиль',
        avatar: PROFILE_AVATARS.includes(p.avatar) ? p.avatar : 'fox',
        color: PROFILE_COLORS.includes(p.color) ? p.color : '#7c4dff',
        isDefault: false,
        createdAt: Number(p.createdAt) || 0,
      }))
    : [];
  return {
    maxProfiles: plusActive ? MAX_FAMILY_PROFILES : 1,
    plusActive: Boolean(plusActive),
    profiles: [mainProfile, ...extras],
  };
}

function resolveSyncSlotKey(user, requestedProfileId) {
  const pid = normalizeProfileId(requestedProfileId);
  if (pid === 'main' || !user) return { profileId: 'main', slotKey: user ? String(user.id) : '' };
  const extras = Array.isArray(user.familyProfiles) ? user.familyProfiles : [];
  if (extras.some(p => p && p.id === pid)) {
    return { profileId: pid, slotKey: `${user.id}::${pid}` };
  }
  return { profileId: 'main', slotKey: String(user.id) };
}

function applyProfileMutation(user, body, plusActive, nowMs = Date.now()) {
  const action = String(body && body.action || '').trim().toLowerCase();
  user.familyProfiles = Array.isArray(user.familyProfiles)
    ? user.familyProfiles.filter(p => p && /^p_[a-z0-9]{4,16}$/.test(p.id)).slice(0, MAX_FAMILY_PROFILES - 1)
    : [];

  if (action === 'create') {
    if (!plusActive) {
      return { status: 403, error: 'Дополнительные профили доступны со статусом «Хранитель»' };
    }
    if (user.familyProfiles.length >= MAX_FAMILY_PROFILES - 1) {
      return { status: 400, error: `Можно создать максимум ${MAX_FAMILY_PROFILES} профиля на аккаунт` };
    }
    const name = cleanStr(body && body.name, 24);
    if (!name) return { status: 400, error: 'Введите имя профиля' };
    const avatar = PROFILE_AVATARS.includes(body && body.avatar) ? body.avatar : PROFILE_AVATARS[(user.familyProfiles.length + 1) % PROFILE_AVATARS.length];
    const color = PROFILE_COLORS.includes(body && body.color) ? body.color : PROFILE_COLORS[(user.familyProfiles.length + 1) % PROFILE_COLORS.length];
    const profile = {
      id: 'p_' + crypto.randomBytes(4).toString('hex'),
      name,
      avatar,
      color,
      createdAt: nowMs,
    };
    user.familyProfiles.push(profile);
    return { status: 200, ok: true, profile, ...listUserProfiles(user, plusActive) };
  }

  if (action === 'rename' || action === 'update') {
    const pid = normalizeProfileId(body && body.id);
    if (pid === 'main') {
      return { status: 400, error: 'Имя основного профиля меняется через ник аккаунта' };
    }
    const target = user.familyProfiles.find(p => p.id === pid);
    if (!target) return { status: 404, error: 'Профиль не найден' };
    const name = cleanStr(body && body.name, 24);
    if (name) target.name = name;
    if (body && PROFILE_AVATARS.includes(body.avatar)) target.avatar = body.avatar;
    if (body && PROFILE_COLORS.includes(body.color)) target.color = body.color;
    return { status: 200, ok: true, profile: target, ...listUserProfiles(user, plusActive) };
  }

  if (action === 'delete') {
    const pid = normalizeProfileId(body && body.id);
    if (pid === 'main') {
      return { status: 400, error: 'Основной профиль нельзя удалить' };
    }
    const before = user.familyProfiles.length;
    user.familyProfiles = user.familyProfiles.filter(p => p.id !== pid);
    if (user.familyProfiles.length === before) {
      return { status: 404, error: 'Профиль не найден' };
    }
    return { status: 200, ok: true, deletedId: pid, ...listUserProfiles(user, plusActive) };
  }

  return { status: 400, error: 'Неизвестное действие с профилем' };
}

// ===== 2. Глубокая аналитика (365-дневная тепловая карта + радар озвучек + итоги месяца) =====

function mskParts(ts) {
  const d = new Date(Number(ts) + MSK_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth(), // 0..11
    day: d.getUTCDate(),
    weekday: (d.getUTCDay() + 6) % 7, // 0=Пн .. 6=Вс
    key: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`,
  };
}

function normalizeDubLabel(rawDub) {
  const s = String(rawDub || '').trim();
  if (!s) return 'Без указания';
  const low = s.toLowerCase();
  if (low === 'anilibria' || low.startsWith('anilibria:') || low.includes('aniliberty')) return 'AniLibria';
  // Формат kodik:610:AniDUB или anilibria:sub
  const parts = s.split(':').map(x => x.trim()).filter(Boolean);
  if (parts.length >= 3 && parts[0].toLowerCase() === 'kodik') {
    return cleanStr(parts.slice(2).join(':'), 40) || 'Kodik';
  }
  if (parts.length === 2 && parts[0].toLowerCase() === 'kodik') {
    return /^\d+$/.test(parts[1]) ? 'Kodik' : cleanStr(parts[1], 40);
  }
  return cleanStr(s, 40) || 'Другая';
}

function buildUserAnalytics(user, syncEntry, { nowMs = Date.now(), plusActive = false, streakDays = 0, level = null } = {}) {
  const progressItems = Object.values((syncEntry && syncEntry.progress) || {}).filter(p => p && !p.deleted);
  const favoriteItems = Object.values((syncEntry && syncEntry.favorites) || {}).filter(f => f && !f.deleted && f.status !== 'none');

  const cutoff365 = nowMs - 365 * DAY_MS;
  const cutoff30 = nowMs - 30 * DAY_MS;
  const nowMsk = mskParts(nowMs);

  const dayMap = new Map(); // YYYY-MM-DD -> { episodes, watchMs }
  const weekdayCounts = [0, 0, 0, 0, 0, 0, 0];
  const dubCounts = new Map();
  const monthAnimeMap = new Map();
  const monthDubCounts = new Map();

  let totalEpisodes = 0;
  let totalWatchMs = 0;
  let thisMonthEpisodes = 0;
  let thisMonthWatchMs = 0;

  for (const p of progressItems) {
    const pos = Math.max(0, Number(p.positionMs) || 0);
    const dur = Math.max(0, Number(p.durationMs) || 0);
    const watchMs = Math.min(
      p.watched && pos === 0 && dur >= 60_000 ? dur : Math.max(pos, p.watched ? (dur || 24 * 60_000) : 0),
      4 * 60 * 60 * 1000,
    );
    totalWatchMs += watchMs;

    const ts = Math.min(nowMs, Math.max(0, Number(p.ranking && p.ranking.completedAt) || Number(p.updatedAt) || 0));
    const countedEp = p.watched || (dur > 0 && pos >= dur * 0.7) || pos >= 12 * 60_000;
    if (countedEp) totalEpisodes++;

    if (p.dubId) {
      const dubName = normalizeDubLabel(p.dubId);
      dubCounts.set(dubName, (dubCounts.get(dubName) || 0) + 1);
    }

    if (ts > 0 && ts >= cutoff365) {
      const parts = mskParts(ts);
      const prev = dayMap.get(parts.key) || { episodes: 0, watchMs: 0, ts };
      prev.episodes += countedEp ? 1 : 0;
      if (!countedEp && prev.episodes === 0 && watchMs >= 60_000) prev.episodes = 1;
      prev.watchMs += watchMs;
      dayMap.set(parts.key, prev);
      if (countedEp) weekdayCounts[parts.weekday]++;

      if (parts.year === nowMsk.year && parts.month === nowMsk.month) {
        if (countedEp) thisMonthEpisodes++;
        thisMonthWatchMs += watchMs;
        if (p.dubId) {
          const dName = normalizeDubLabel(p.dubId);
          monthDubCounts.set(dName, (monthDubCounts.get(dName) || 0) + 1);
        }
        const aid = Number(p.animeId) || 0;
        if (aid > 0) {
          const cur = monthAnimeMap.get(aid) || {
            animeId: aid,
            title: cleanStr(p.title, 80) || `Аниме #${aid}`,
            posterId: p.posterId || null,
            episodes: 0,
            watchMs: 0,
          };
          cur.episodes += countedEp ? 1 : 0;
          cur.watchMs += watchMs;
          if (!cur.posterId && p.posterId) cur.posterId = p.posterId;
          monthAnimeMap.set(aid, cur);
        }
      }
    }
  }

  const allHeatmap = Array.from(dayMap.entries())
    .map(([date, info]) => ({
      date,
      episodes: info.episodes,
      minutes: Math.round(info.watchMs / 60_000),
      ts: info.ts,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const visibleHeatmap = (plusActive
    ? allHeatmap
    : allHeatmap.filter(d => d.ts >= cutoff30)
  ).map(({ date, episodes, minutes }) => ({ date, episodes, minutes }));

  const maxDailyEpisodes = allHeatmap.reduce((m, d) => Math.max(m, d.episodes), 0);
  let peakWeekday = 0;
  for (let i = 1; i < 7; i++) {
    if (weekdayCounts[i] > weekdayCounts[peakWeekday]) peakWeekday = i;
  }

  const totalDubOps = Array.from(dubCounts.values()).reduce((a, b) => a + b, 0) || 1;
  const topDubs = Array.from(dubCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([name, episodes]) => ({
      name,
      episodes,
      sharePct: Math.round((episodes / totalDubOps) * 100),
    }));

  const statusBreakdown = { watching: 0, completed: 0, planned: 0, dropped: 0, total: 0, ratedCount: 0, avgScore: 0 };
  let scoreSum = 0;
  for (const f of favoriteItems) {
    statusBreakdown.total++;
    if (f.status === 'watching') statusBreakdown.watching++;
    else if (f.status === 'completed') statusBreakdown.completed++;
    else if (f.status === 'planned') statusBreakdown.planned++;
    else if (f.status === 'dropped') statusBreakdown.dropped++;
    const sc = Number(f.score) || 0;
    if (sc >= 1 && sc <= 10) {
      statusBreakdown.ratedCount++;
      scoreSum += sc;
    }
  }
  statusBreakdown.avgScore = statusBreakdown.ratedCount > 0
    ? Math.round((scoreSum / statusBreakdown.ratedCount) * 10) / 10
    : 0;

  const topAnimeThisMonth = Array.from(monthAnimeMap.values())
    .sort((a, b) => (b.episodes - a.episodes) || (b.watchMs - a.watchMs))
    .slice(0, 3)
    .map(({ animeId, title, posterId, episodes }) => ({ animeId, title, posterId, episodes }));

  const topMonthDubEntry = Array.from(monthDubCounts.entries()).sort((a, b) => b[1] - a[1])[0];

  return {
    locked: !plusActive,
    nick: cleanStr((user && user.nick) || '', 32),
    streakDays: Number(streakDays) || 0,
    level: level || null,
    totalEpisodes,
    totalHours: Math.round((totalWatchMs / 3600_000) * 10) / 10,
    activeDays365: allHeatmap.length,
    maxDailyEpisodes,
    peakWeekday,
    weekdayCounts: plusActive ? weekdayCounts : weekdayCounts.map(() => 0),
    heatmap365: visibleHeatmap,
    topDubs: plusActive ? topDubs : topDubs.slice(0, 2),
    statusBreakdown,
    thisMonth: {
      label: `${RU_MONTHS[nowMsk.month]} ${nowMsk.year}`,
      episodes: thisMonthEpisodes,
      minutes: Math.round(thisMonthWatchMs / 60_000),
      hours: Math.round((thisMonthWatchMs / 3600_000) * 10) / 10,
      titlesCount: monthAnimeMap.size,
      topAnime: topAnimeThisMonth,
      topDub: topMonthDubEntry ? topMonthDubEntry[0] : (topDubs[0] ? topDubs[0].name : null),
    },
  };
}

// ===== 3. Пользовательские списки-подборки и экспорт =====

const RU_TRANSLIT = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

function slugifyListTitle(title, fallbackId) {
  const low = String(title || '').toLowerCase();
  let out = '';
  for (const ch of low) {
    if (RU_TRANSLIT[ch] !== undefined) out += RU_TRANSLIT[ch];
    else if (/[a-z0-9]/.test(ch)) out += ch;
    else out += '-';
  }
  out = out.replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 36);
  return out || String(fallbackId || 'list');
}

function sanitizeListItem(raw, nowMs = Date.now()) {
  const animeId = Math.floor(Number(raw && raw.animeId));
  if (!Number.isFinite(animeId) || animeId <= 0 || animeId > 99_999_999) return null;
  const scoreRaw = Number(raw && raw.score);
  const score = Number.isFinite(scoreRaw) && scoreRaw >= 1 && scoreRaw <= 10 ? Math.round(scoreRaw) : null;
  return {
    animeId,
    title: cleanStr(raw && raw.title, 100) || `Аниме #${animeId}`,
    posterId: cleanStr(raw && raw.posterId, 60) || null,
    score,
    addedAt: Number(raw && raw.addedAt) || nowMs,
  };
}

function publicCustomLists(user) {
  const raw = Array.isArray(user && user.customLists) ? user.customLists : [];
  return raw.slice(0, MAX_CUSTOM_LISTS).map(l => ({
    id: String(l.id || ''),
    slug: String(l.slug || l.id || ''),
    title: cleanStr(l.title, 48) || 'Подборка',
    description: cleanStr(l.description, 160),
    isPublic: Boolean(l.isPublic),
    items: Array.isArray(l.items) ? l.items.slice(0, MAX_ITEMS_PER_LIST) : [],
    createdAt: Number(l.createdAt) || 0,
    updatedAt: Number(l.updatedAt) || 0,
  }));
}

function applyCustomListMutation(user, body, plusActive, nowMs = Date.now()) {
  const action = String(body && body.action || '').trim().toLowerCase();
  user.customLists = Array.isArray(user.customLists) ? user.customLists.slice(0, MAX_CUSTOM_LISTS) : [];

  if (action === 'create') {
    if (!plusActive) return { status: 403, error: 'Свои списки-подборки доступны со статусом «Хранитель»' };
    if (user.customLists.length >= MAX_CUSTOM_LISTS) {
      return { status: 400, error: `Можно создать максимум ${MAX_CUSTOM_LISTS} подборок` };
    }
    const title = cleanStr(body && body.title, 48);
    if (!title) return { status: 400, error: 'Введите название подборки' };
    const id = 'lst_' + crypto.randomBytes(4).toString('hex');
    let slug = slugifyListTitle(title, id);
    if (user.customLists.some(l => l.slug === slug)) slug = `${slug}-${id.slice(-4)}`;
    const list = {
      id,
      slug,
      title,
      description: cleanStr(body && body.description, 160),
      isPublic: Boolean(body && body.isPublic),
      items: [],
      createdAt: nowMs,
      updatedAt: nowMs,
    };
    user.customLists.push(list);
    return { status: 200, ok: true, list, lists: publicCustomLists(user) };
  }

  if (action === 'update') {
    if (!plusActive) return { status: 403, error: 'Редактирование подборок доступно со статусом «Хранитель»' };
    const id = String(body && body.id || '').trim();
    const list = user.customLists.find(l => l.id === id);
    if (!list) return { status: 404, error: 'Подборка не найдена' };
    if (body.title !== undefined) {
      const t = cleanStr(body.title, 48);
      if (!t) return { status: 400, error: 'Название не может быть пустым' };
      list.title = t;
    }
    if (body.description !== undefined) list.description = cleanStr(body.description, 160);
    if (body.isPublic !== undefined) list.isPublic = Boolean(body.isPublic);
    list.updatedAt = nowMs;
    return { status: 200, ok: true, list, lists: publicCustomLists(user) };
  }

  if (action === 'delete') {
    const id = String(body && body.id || '').trim();
    const before = user.customLists.length;
    user.customLists = user.customLists.filter(l => l.id !== id);
    if (user.customLists.length === before) return { status: 404, error: 'Подборка не найдена' };
    return { status: 200, ok: true, lists: publicCustomLists(user) };
  }

  if (action === 'add_item') {
    if (!plusActive) return { status: 403, error: 'Добавление в свои подборки доступно со статусом «Хранитель»' };
    const id = String(body && body.id || '').trim();
    const list = user.customLists.find(l => l.id === id);
    if (!list) return { status: 404, error: 'Подборка не найдена' };
    const item = sanitizeListItem(body && body.item, nowMs);
    if (!item) return { status: 400, error: 'Некорректный тайтл' };
    list.items = Array.isArray(list.items) ? list.items : [];
    const existingIdx = list.items.findIndex(x => Number(x.animeId) === item.animeId);
    if (existingIdx >= 0) {
      list.items[existingIdx] = item;
    } else {
      if (list.items.length >= MAX_ITEMS_PER_LIST) {
        return { status: 400, error: `В одной подборке максимум ${MAX_ITEMS_PER_LIST} тайтлов` };
      }
      list.items.push(item);
    }
    list.updatedAt = nowMs;
    return { status: 200, ok: true, list, lists: publicCustomLists(user) };
  }

  if (action === 'remove_item') {
    const id = String(body && body.id || '').trim();
    const animeId = Math.floor(Number(body && body.animeId));
    const list = user.customLists.find(l => l.id === id);
    if (!list) return { status: 404, error: 'Подборка не найдена' };
    list.items = (Array.isArray(list.items) ? list.items : []).filter(x => Number(x.animeId) !== animeId);
    list.updatedAt = nowMs;
    return { status: 200, ok: true, list, lists: publicCustomLists(user) };
  }

  return { status: 400, error: 'Неизвестное действие со списком' };
}

// ===== 4. Голосование за фичи =====

function buildVotesView(votesStore, userId, plusActive) {
  const byUser = (votesStore && votesStore.byUser) || {};
  const counts = new Map();
  const scores = new Map();
  for (const item of FEATURE_VOTE_ITEMS) {
    counts.set(item.id, 0);
    scores.set(item.id, 0);
  }
  for (const entry of Object.values(byUser)) {
    if (!entry || !Array.isArray(entry.picks)) continue;
    const weight = entry.weight === 3 ? 3 : 1;
    for (const fid of entry.picks) {
      if (!counts.has(fid)) continue;
      counts.set(fid, counts.get(fid) + 1);
      scores.set(fid, scores.get(fid) + weight);
    }
  }
  const myEntry = userId && byUser[userId] ? byUser[userId] : { picks: [] };
  const myVotes = Array.isArray(myEntry.picks) ? myEntry.picks.filter(id => counts.has(id)) : [];
  const items = FEATURE_VOTE_ITEMS.map(item => ({
    ...item,
    votesCount: counts.get(item.id) || 0,
    score: scores.get(item.id) || 0,
    voted: myVotes.includes(item.id),
  })).sort((a, b) => (b.score - a.score) || (b.votesCount - a.votesCount));

  return {
    items,
    myVotes,
    maxVotes: plusActive ? 3 : 1,
    voteWeight: plusActive ? 3 : 1,
  };
}

function toggleFeatureVote(votesStore, userId, featureId, plusActive, nowMs = Date.now()) {
  const fid = String(featureId || '').trim();
  if (!FEATURE_VOTE_ITEMS.some(x => x.id === fid)) {
    return { status: 400, error: 'Неизвестная функция для голосования' };
  }
  votesStore.byUser = votesStore.byUser || {};
  const weight = plusActive ? 3 : 1;
  const maxVotes = plusActive ? 3 : 1;
  const prev = votesStore.byUser[userId];
  let picks = Array.isArray(prev && prev.picks) ? prev.picks.filter(id => FEATURE_VOTE_ITEMS.some(x => x.id === id)) : [];

  if (picks.includes(fid)) {
    picks = picks.filter(id => id !== fid);
  } else {
    if (picks.length >= maxVotes) {
      return {
        status: 400,
        error: plusActive
          ? `Можно выбрать максимум ${maxVotes} функции — снимите один голос, чтобы выбрать другую`
          : 'Обычный аккаунт голосует за 1 функцию (со статусом «Хранитель» — до 3 функций с весом ×3)',
      };
    }
    picks.push(fid);
  }
  votesStore.byUser[userId] = { picks, weight, updatedAt: nowMs };
  return { status: 200, ok: true, ...buildVotesView(votesStore, userId, plusActive) };
}

module.exports = {
  MAX_FAMILY_PROFILES,
  PROFILE_AVATARS,
  PROFILE_COLORS,
  MAX_CUSTOM_LISTS,
  MAX_ITEMS_PER_LIST,
  FEATURE_VOTE_ITEMS,
  normalizeProfileId,
  listUserProfiles,
  resolveSyncSlotKey,
  applyProfileMutation,
  normalizeDubLabel,
  buildUserAnalytics,
  slugifyListTitle,
  publicCustomLists,
  applyCustomListMutation,
  buildVotesView,
  toggleFeatureVote,
};
