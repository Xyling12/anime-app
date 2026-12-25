'use strict';

// Статистика просмотров, ранги, достижения, дневная компакция watchSamples и очистка sync.json.

const MAX_DAILY_RANK_EPISODES = 40;
const MAX_EPISODE_WATCH_MS = 4 * 60 * 60 * 1000;
const MAX_DAILY_WATCH_MS = 16 * 60 * 60 * 1000;
const DAY_MS = 86400_000;
const RANKING_WINDOW_MS = 30 * DAY_MS;
const TOMBSTONE_RETENTION_MS = 90 * DAY_MS;
const MSK_OFFSET_MS = 3 * 60 * 60 * 1000;

function getLevelInfo(episodesCount) {
  if (episodesCount >= 500) return { level: 6, title: 'Легенда', badge: '⚡💎', minTarget: 500, nextTarget: null };
  if (episodesCount >= 300) return { level: 5, title: 'Сенсей', badge: '👑', minTarget: 300, nextTarget: 500 };
  if (episodesCount >= 150) return { level: 4, title: 'Отаку', badge: '⭐', minTarget: 150, nextTarget: 300 };
  if (episodesCount >= 50)  return { level: 3, title: 'Анимешник', badge: '🔥', minTarget: 50, nextTarget: 150 };
  if (episodesCount >= 10)  return { level: 2, title: 'Любитель', badge: '🍿', minTarget: 10, nextTarget: 50 };
  return { level: 1, title: 'Новичок', badge: '🌱', minTarget: 0, nextTarget: 10 };
}

function mskDayKey(ts) {
  const d = new Date(Number(ts) + MSK_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function mskDayStartMs(ts) {
  const d = new Date(Number(ts) + MSK_OFFSET_MS);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0, 0) - MSK_OFFSET_MS;
}

function mskHour(ts) {
  return new Date(Number(ts) + MSK_OFFSET_MS).getUTCHours();
}

function dayKeyToEpochDays(dayKey) {
  const [y, m, d] = dayKey.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
}

function computeStreaks(dayKeys, nowMs = Date.now()) {
  if (!dayKeys || dayKeys.length === 0) return { streakDays: 0, bestStreakDays: 0 };
  const sortedEpochDays = Array.from(new Set(dayKeys.map(dayKeyToEpochDays))).sort((a, b) => a - b);
  let best = 1;
  let run = 1;
  for (let i = 1; i < sortedEpochDays.length; i++) {
    if (sortedEpochDays[i] === sortedEpochDays[i - 1] + 1) {
      run++;
      if (run > best) best = run;
    } else {
      run = 1;
    }
  }
  const todayEpoch = dayKeyToEpochDays(mskDayKey(nowMs));
  const lastEpoch = sortedEpochDays[sortedEpochDays.length - 1];
  let current = 0;
  if (lastEpoch >= todayEpoch - 1) {
    current = 1;
    for (let i = sortedEpochDays.length - 2; i >= 0; i--) {
      if (sortedEpochDays[i] === sortedEpochDays[i + 1] - 1) current++;
      else break;
    }
  }
  return { streakDays: current, bestStreakDays: best };
}

/**
 * Мягкая антинакрутка: серия засчитывается, если у неё есть реальный прогресс или длительность
 * (>= 1 мин и >= 80% просмотра, либо watched=true при positionMs >= 60с / durationMs >= 60с).
 */
function isCredibleWatchedEpisode(p) {
  if (!p || p.deleted) return false;
  const pos = Number(p.positionMs) || 0;
  const dur = Number(p.durationMs) || 0;
  if (dur > 0 && dur < 60_000) return false;
  if (dur >= 60_000 && pos >= 0.8 * dur) return true;
  if (p.watched === true) {
    return pos >= 60_000 || dur >= 60_000;
  }
  return false;
}

function episodeWatchMs(progress) {
  if (!progress || progress.deleted) return 0;
  const position = Math.max(0, Number(progress.positionMs) || 0);
  const duration = Math.max(0, Number(progress.durationMs) || 0);
  const cappedDur = duration > 0 ? Math.min(duration, MAX_EPISODE_WATCH_MS) : 7200_000;
  const effectivePos = (progress.watched === true && position === 0 && duration >= 60_000) ? cappedDur : position;
  return Math.min(effectivePos, cappedDur, MAX_EPISODE_WATCH_MS);
}

/**
 * Сворачивает сырые тики `watchSamples` в суточные корзины по МСК (`[dayStartMs, dayDeltaMs]`):
 * максимум 1 кортеж на серию в сутки вместо 100–200 тиков, с отсечением старше 30 дней.
 */
function compactWatchSamples(samples, nowMs) {
  if (!Array.isArray(samples) || samples.length === 0) return [];
  const minDayStart = mskDayStartMs(nowMs - RANKING_WINDOW_MS);
  const buckets = new Map();
  for (const pair of samples) {
    if (!Array.isArray(pair) || pair.length < 2) continue;
    const rawAt = Number(pair[0]);
    const rawDelta = Number(pair[1]);
    if (!Number.isFinite(rawAt) || rawAt <= 0 || !Number.isFinite(rawDelta) || rawDelta <= 0) continue;
    const clampedAt = Math.min(nowMs, rawAt);
    const dayStart = mskDayStartMs(clampedAt);
    if (dayStart < minDayStart) continue;
    const prev = buckets.get(dayStart) || 0;
    buckets.set(dayStart, Math.min(MAX_EPISODE_WATCH_MS, prev + rawDelta));
  }
  return Array.from(buckets.entries()).sort((a, b) => a[0] - b[0]);
}

function episodeRanking(progress, nowMs = Date.now()) {
  if (progress?.ranking) return progress.ranking;
  const rawAt = Math.max(0, Number(progress?.updatedAt) || 0);
  const at = rawAt > 0 ? Math.min(nowMs, rawAt) : 0;
  const watchMs = episodeWatchMs(progress);
  const out = {
    completedAt: isCredibleWatchedEpisode(progress) ? at : null,
    watchMs,
  };
  if (watchMs && at > 0) out.watchSamples = [[mskDayStartMs(at), watchMs]];
  return out;
}

function recentWatchSamples(ranking, nowMs) {
  return compactWatchSamples(ranking && ranking.watchSamples, nowMs);
}

function mergeEpisodeRanking(previous, progress, nowMs) {
  const ranking = episodeRanking(previous, nowMs);
  const at = Math.min(nowMs, progress.updatedAt);
  const watchMs = Math.max(ranking.watchMs, episodeWatchMs(progress));
  const samples = compactWatchSamples(ranking.watchSamples, nowMs);
  const minDayStart = mskDayStartMs(nowMs - RANKING_WINDOW_MS);
  if (watchMs > ranking.watchMs) {
    const dayStart = mskDayStartMs(at);
    if (dayStart >= minDayStart) {
      const delta = watchMs - ranking.watchMs;
      const existing = samples.find(([stamp]) => stamp === dayStart);
      if (existing) {
        existing[1] = Math.min(MAX_EPISODE_WATCH_MS, existing[1] + delta);
      } else {
        samples.push([dayStart, Math.min(MAX_EPISODE_WATCH_MS, delta)]);
        samples.sort((a, b) => a[0] - b[0]);
      }
    }
  }
  const out = {
    completedAt: ranking.completedAt ?? (isCredibleWatchedEpisode(progress) ? at : null),
    watchMs,
  };
  if (samples.length > 0) out.watchSamples = samples;
  return out;
}

function pruneObjectByTimestamp(obj, maxKeys, getTs) {
  const keys = Object.keys(obj);
  if (keys.length <= maxKeys) return;
  keys.sort((a, b) => getTs(obj[a]) - getTs(obj[b]));
  for (let i = 0; i < keys.length - maxKeys; i++) {
    delete obj[keys[i]];
  }
}

/** Перед удалением старых серий сверх лимита 5000 сохраняет их вклад в archivedStats. */
function pruneProgressWithArchive(entry, maxKeys, nowMs) {
  const obj = entry.progress || {};
  const keys = Object.keys(obj);
  if (keys.length <= maxKeys) return;
  keys.sort((a, b) => (Number(obj[a]?.updatedAt) || 0) - (Number(obj[b]?.updatedAt) || 0));
  const archived = entry.archivedStats || { episodesWatched: 0, watchMs: 0 };
  for (let i = 0; i < keys.length - maxKeys; i++) {
    const item = obj[keys[i]];
    if (item) {
      const r = episodeRanking(item, nowMs);
      if (r.completedAt != null) archived.episodesWatched += 1;
      archived.watchMs += r.watchMs;
    }
    delete obj[keys[i]];
  }
  entry.archivedStats = archived;
}

/**
 * Компактирует одну запись пользователя в `sync.users`:
 * - сворачивает все `ranking.watchSamples` в суточные корзины МСК и режет старше 30 дней;
 * - удаляет tombstones (`deleted: true`) старше 90 дней в progress и favorites
 *   (сохраняя вклад удалённых просмотренных серий в `archivedStats`).
 */
function compactSyncUserEntry(entry, nowMs = Date.now()) {
  if (!entry || typeof entry !== 'object') {
    return { changed: false, samplesBefore: 0, samplesAfter: 0, tombstonesRemoved: 0 };
  }
  let changed = false;
  let samplesBefore = 0;
  let samplesAfter = 0;
  let tombstonesRemoved = 0;
  const tombstoneCutoff = nowMs - TOMBSTONE_RETENTION_MS;

  if (entry.progress && typeof entry.progress === 'object') {
    const hasExpiredProgressTombstone = Object.values(entry.progress).some(
      (item) => item && typeof item === 'object' && item.deleted === true
        && (Number(item.updatedAt) || 0) > 0 && Number(item.updatedAt) < tombstoneCutoff,
    );
    if (hasExpiredProgressTombstone) {
      rememberAchievements(entry, calculateUserStats(null, entry, { nowMs }));
    }
    for (const [k, item] of Object.entries(entry.progress)) {
      if (!item || typeof item !== 'object') {
        delete entry.progress[k];
        changed = true;
        continue;
      }
      const updatedAt = Number(item.updatedAt) || 0;
      if (item.deleted === true && updatedAt > 0 && updatedAt < tombstoneCutoff) {
        const r = episodeRanking(item, nowMs);
        if (r.completedAt != null || r.watchMs > 0) {
          const archived = entry.archivedStats || { episodesWatched: 0, watchMs: 0 };
          if (r.completedAt != null) archived.episodesWatched += 1;
          archived.watchMs += r.watchMs;
          entry.archivedStats = archived;
        }
        delete entry.progress[k];
        tombstonesRemoved += 1;
        changed = true;
        continue;
      }
      if (item.ranking && Array.isArray(item.ranking.watchSamples)) {
        const prev = item.ranking.watchSamples;
        samplesBefore += prev.length;
        const compacted = compactWatchSamples(prev, nowMs);
        samplesAfter += compacted.length;
        if (compacted.length === 0) {
          delete item.ranking.watchSamples;
          changed = true;
        } else {
          const same = prev.length === compacted.length
            && prev.every((pair, idx) => Array.isArray(pair) && pair[0] === compacted[idx][0] && pair[1] === compacted[idx][1]);
          if (!same) {
            item.ranking.watchSamples = compacted;
            changed = true;
          }
        }
      }
    }
  }

  if (entry.favorites && typeof entry.favorites === 'object') {
    for (const [k, fav] of Object.entries(entry.favorites)) {
      if (!fav || typeof fav !== 'object') {
        delete entry.favorites[k];
        changed = true;
        continue;
      }
      const updatedAt = Number(fav.updatedAt) || 0;
      if (fav.deleted === true && updatedAt > 0 && updatedAt < tombstoneCutoff) {
        delete entry.favorites[k];
        tombstonesRemoved += 1;
        changed = true;
      }
    }
  }

  if (changed) {
    entry.rankingSamplesPrunedAt = nowMs;
  }
  return { changed, samplesBefore, samplesAfter, tombstonesRemoved };
}

function compactAllSyncUsers(syncDb, nowMs = Date.now()) {
  const stats = {
    changed: false,
    usersCompacted: 0,
    samplesBefore: 0,
    samplesAfter: 0,
    tombstonesRemoved: 0,
  };
  if (!syncDb || typeof syncDb !== 'object' || !syncDb.users || typeof syncDb.users !== 'object') {
    return stats;
  }
  for (const entry of Object.values(syncDb.users)) {
    const res = compactSyncUserEntry(entry, nowMs);
    stats.samplesBefore += res.samplesBefore;
    stats.samplesAfter += res.samplesAfter;
    stats.tombstonesRemoved += res.tombstonesRemoved;
    if (res.changed) {
      stats.changed = true;
      stats.usersCompacted += 1;
    }
  }
  return stats;
}

function normalizeLeaderboardPeriod(raw) {
  if (raw === 'week' || raw === 'month') return raw;
  return 'all';
}

function calculateUserStats(userId, syncEntry, options = {}) {
  const period = normalizeLeaderboardPeriod(options.period);
  const nowMs = options.nowMs || Date.now();
  const cutoffMs = period === 'week'
    ? nowMs - 7 * DAY_MS
    : period === 'month'
      ? nowMs - RANKING_WINDOW_MS
      : 0;
  const sampleCutoffMs = cutoffMs ? mskDayStartMs(cutoffMs) : 0;

  const progressItems = Object.values((syncEntry && syncEntry.progress) || {});
  const favoriteItems = Object.values((syncEntry && syncEntry.favorites) || {});
  const archived = (syncEntry && syncEntry.archivedStats) || null;

  let legacyWatchMs = Math.max(0, Number(archived?.watchMs) || 0);
  const startedSet = new Set();
  const dailyCounts = new Map();
  const periodDailyCounts = new Map();
  const dailyWatchMs = new Map();
  const periodDailyWatchMs = new Map();
  let nightEpisodesCount = 0;

  for (const p of progressItems) {
    if (!p) continue;
    if (!p.deleted) startedSet.add(p.animeId);
    const { completedAt, watchMs, watchSamples } = episodeRanking(p, nowMs);
    const cappedWatchMs = Math.min(Math.max(0, Number(watchMs) || 0), MAX_EPISODE_WATCH_MS);
    const watchAt = completedAt && completedAt > 0
      ? Math.min(nowMs, completedAt)
      : Math.min(nowMs, Math.max(0, Number(p.updatedAt) || 0));
    if (watchAt > 0) {
      const wDay = mskDayKey(watchAt);
      dailyWatchMs.set(wDay, (dailyWatchMs.get(wDay) || 0) + cappedWatchMs);
    } else {
      legacyWatchMs += cappedWatchMs;
    }
    if (cutoffMs && Array.isArray(watchSamples)) {
      for (const [at, delta] of watchSamples) {
        const clampedAt = Math.min(nowMs, at);
        if (clampedAt >= sampleCutoffMs && clampedAt <= nowMs) {
          const dKey = mskDayKey(clampedAt);
          periodDailyWatchMs.set(
            dKey,
            (periodDailyWatchMs.get(dKey) || 0) + Math.min(Math.max(0, Number(delta) || 0), MAX_EPISODE_WATCH_MS),
          );
        }
      }
    }
    if (completedAt != null) {
      const safeCompleted = completedAt > 0 ? Math.min(nowMs, completedAt) : 0;
      const dayKey = safeCompleted > 0 ? mskDayKey(safeCompleted) : 'legacy';
      dailyCounts.set(dayKey, (dailyCounts.get(dayKey) || 0) + 1);
      if (safeCompleted > 0) {
        const hour = mskHour(safeCompleted);
        if (hour >= 1 && hour < 5) nightEpisodesCount++;
      }
      if (cutoffMs && safeCompleted >= cutoffMs && safeCompleted <= nowMs) {
        periodDailyCounts.set(dayKey, (periodDailyCounts.get(dayKey) || 0) + 1);
      }
    }
  }

  // Суточный лимит против массовой накрутки (не больше 40 серий и 16 часов в зачёт за одни сутки).
  let allTimeEpisodesWatched = Math.max(0, Number(archived?.episodesWatched) || 0);
  let maxEpisodesInSingleDay = 0;
  const realDayKeys = [];
  for (const [dayKey, count] of dailyCounts.entries()) {
    const capped = dayKey === 'legacy' ? count : Math.min(count, MAX_DAILY_RANK_EPISODES);
    allTimeEpisodesWatched += capped;
    if (dayKey !== 'legacy') {
      realDayKeys.push(dayKey);
      if (capped > maxEpisodesInSingleDay) maxEpisodesInSingleDay = capped;
    }
  }

  let totalWatchMs = legacyWatchMs;
  for (const ms of dailyWatchMs.values()) {
    totalWatchMs += Math.min(ms, MAX_DAILY_WATCH_MS);
  }
  let periodWatchMs = 0;
  for (const ms of periodDailyWatchMs.values()) {
    periodWatchMs += Math.min(ms, MAX_DAILY_WATCH_MS);
  }

  let periodEpisodesWatched = 0;
  for (const count of periodDailyCounts.values()) {
    periodEpisodesWatched += Math.min(count, MAX_DAILY_RANK_EPISODES);
  }

  const episodesWatched = period === 'all' ? allTimeEpisodesWatched : periodEpisodesWatched;
  const effectiveWatchMs = period === 'all' ? totalWatchMs : periodWatchMs;

  let completedTitlesCount = 0;
  let favoritesCount = 0;
  for (const f of favoriteItems) {
    if (f && !f.deleted) {
      favoritesCount++;
      if (f.status === 'completed') {
        completedTitlesCount++;
      }
    }
  }

  const watchMinutes = Math.round(effectiveWatchMs / 60000);
  const watchHours = +(watchMinutes / 60).toFixed(1);
  const allTimeWatchHours = +(Math.round(totalWatchMs / 60000) / 60).toFixed(1);
  const levelInfo = getLevelInfo(allTimeEpisodesWatched);
  const { streakDays, bestStreakDays } = computeStreaks(realDayKeys, nowMs);

  return {
    episodesWatched,
    allTimeEpisodesWatched,
    watchMinutes,
    watchHours,
    allTimeWatchHours,
    allTimeWatchMs: totalWatchMs,
    startedTitles: startedSet.size,
    completedTitles: completedTitlesCount,
    favoritesCount,
    level: levelInfo.level,
    levelTitle: levelInfo.title,
    badge: levelInfo.badge,
    currentLevelMin: levelInfo.minTarget,
    nextTarget: levelInfo.nextTarget,
    streakDays,
    bestStreakDays,
    maxEpisodesInSingleDay,
    nightEpisodesCount,
  };
}

function computeUserAchievements(stats, extras = {}, earned = []) {
  const ep = stats.allTimeEpisodesWatched != null ? stats.allTimeEpisodesWatched : (stats.episodesWatched || 0);
  const hours = Math.floor(Math.round((stats.allTimeWatchMs || 0) / 60000) / 60);
  const completed = stats.completedTitles || 0;
  const favs = stats.favoritesCount || 0;
  const bestStreak = stats.bestStreakDays || 0;
  const maxDay = stats.maxEpisodesInSingleDay || 0;
  const night = stats.nightEpisodesCount || 0;
  const commentsCount = extras.commentsCount || 0;
  const ratingsCount = extras.ratingsCount || 0;
  const allTimeRank = extras.allTimeRank || 0;
  const isPatron = !!extras.isPatron;

  const defs = [
    { id: 'first_episode', title: 'Первая серия', description: 'Досмотреть первую серию до конца', category: 'watch', rarity: 'common', icon: 'play', value: ep, target: 1 },
    { id: 'episodes_25', title: 'Втянулся', description: 'Посмотреть 25 серий аниме', category: 'watch', rarity: 'common', icon: 'flame', value: ep, target: 25 },
    { id: 'episodes_100', title: 'Сотня серий', description: 'Посмотреть 100 серий аниме', category: 'watch', rarity: 'rare', icon: 'star', value: ep, target: 100 },
    { id: 'episodes_500', title: 'Живая легенда', description: 'Посмотреть 500 серий аниме', category: 'watch', rarity: 'legendary', icon: 'crown', value: ep, target: 500 },
    { id: 'watch_hours_50', title: '50 часов в эфире', description: 'Набрать 50 часов просмотра', category: 'watch', rarity: 'rare', icon: 'clock', value: hours, target: 50 },
    { id: 'marathon_day', title: 'Марафонец', description: 'Посмотреть 5+ серий за один день', category: 'watch', rarity: 'rare', icon: 'bolt', value: maxDay, target: 5 },
    { id: 'night_owl', title: 'Ночной дозор', description: 'Досмотреть серию ночью (01:00–05:00 МСК)', category: 'watch', rarity: 'rare', icon: 'moon', value: night, target: 1 },
    { id: 'streak_3', title: 'В ритме', description: 'Смотреть аниме 3 дня подряд', category: 'watch', rarity: 'common', icon: 'streak', value: bestStreak, target: 3 },
    { id: 'streak_7', title: 'Неделя без пауз', description: 'Смотреть аниме 7 дней подряд', category: 'watch', rarity: 'epic', icon: 'streak', value: bestStreak, target: 7 },
    { id: 'streak_30', title: 'Железный ритм', description: 'Смотреть аниме 30 дней подряд', category: 'watch', rarity: 'legendary', icon: 'streak', value: bestStreak, target: 30 },
    { id: 'first_completed', title: 'Первый финал', description: 'Завершить первый тайтл в «Моё»', category: 'collection', rarity: 'common', icon: 'check', value: completed, target: 1 },
    { id: 'completed_10', title: 'Мастер финалов', description: 'Завершить 10 тайтлов', category: 'collection', rarity: 'epic', icon: 'trophy', value: completed, target: 10 },
    { id: 'collector_25', title: 'Коллекционер', description: 'Собрать 25 тайтлов в «Моё»', category: 'collection', rarity: 'rare', icon: 'bookmark', value: favs, target: 25 },
    { id: 'first_comment', title: 'Голос зала', description: 'Оставить первый комментарий', category: 'social', rarity: 'common', icon: 'chat', value: commentsCount, target: 1 },
    { id: 'critic_10', title: 'Критик', description: 'Оценить 10 разных тайтлов', category: 'social', rarity: 'rare', icon: 'heart', value: ratingsCount, target: 10 },
    { id: 'top_10', title: 'Элита AniPulse', description: 'Войти в Топ-10 зрителей (от 10 серий)', category: 'loyalty', rarity: 'epic', icon: 'medal', value: (allTimeRank > 0 && allTimeRank <= 10 && ep >= 10) ? 1 : 0, target: 1 },
    { id: 'patron', title: 'Хранитель AniPulse', description: 'Поддержать проект и помочь оплатить серверы', category: 'loyalty', rarity: 'legendary', icon: 'patron', value: isPatron ? 1 : 0, target: 1 },
  ];

  const achievements = defs.map(d => ({
    id: d.id,
    title: d.title,
    description: d.description,
    category: d.category,
    rarity: d.rarity,
    icon: d.icon,
    progress: earned.includes(d.id) ? d.target : Math.min(d.value, d.target),
    target: d.target,
    unlocked: earned.includes(d.id) || d.value >= d.target,
  }));
  const achievementsUnlocked = achievements.filter(a => a.unlocked).length;
  return { achievements, achievementsUnlocked, achievementsTotal: achievements.length };
}

function rememberAchievements(entry, stats, extras) {
  const earned = entry.earnedAchievements || [];
  const result = computeUserAchievements(stats, extras, earned);
  entry.earnedAchievements = result.achievements.filter(a => a.unlocked).map(a => a.id);
  return result;
}

module.exports = {
  MAX_DAILY_RANK_EPISODES,
  MAX_EPISODE_WATCH_MS,
  MAX_DAILY_WATCH_MS,
  DAY_MS,
  RANKING_WINDOW_MS,
  TOMBSTONE_RETENTION_MS,
  MSK_OFFSET_MS,
  getLevelInfo,
  mskDayKey,
  mskDayStartMs,
  mskHour,
  dayKeyToEpochDays,
  computeStreaks,
  isCredibleWatchedEpisode,
  episodeWatchMs,
  compactWatchSamples,
  episodeRanking,
  recentWatchSamples,
  mergeEpisodeRanking,
  pruneObjectByTimestamp,
  pruneProgressWithArchive,
  compactSyncUserEntry,
  compactAllSyncUsers,
  normalizeLeaderboardPeriod,
  calculateUserStats,
  computeUserAchievements,
  rememberAchievements,
};
