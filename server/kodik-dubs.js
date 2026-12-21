'use strict';

/**
 * Разбор списка озвучек Kodik, числа доступных серий по каждой студии и
 * определение фактически выбранного эпизода на странице плеера.
 */

function decodeHtmlEntities(text) {
  return String(text || '')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function normalizeTranslationType(raw) {
  const t = String(raw || '').trim().toLowerCase();
  if (t === 'subtitles' || t === 'sub') return 'subtitles';
  return 'voice';
}

function normalizeKodikLink(link) {
  const s = String(link || '').trim();
  if (!s) return '';
  if (s.startsWith('https://')) return '//' + s.slice('https://'.length);
  if (s.startsWith('http://')) return '//' + s.slice('http://'.length);
  return s;
}

function extractMediaKey(link) {
  const m = String(link || '').match(/\/(?:serial|video)\/(\d+)\/([0-9a-f]+)/i);
  return m ? `${m[1]}:${m[2].toLowerCase()}` : '';
}

function positiveInt(val) {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/**
 * Какая серия реально выбрана на странице сериала Kodik.
 * На несуществующую серию Kodik молча выбирает последнюю доступную.
 */
function kodikSelectedEpisode(page) {
  const html = String(page || '');
  const start = html.indexOf('class="serial-series-box"');
  if (start < 0) return null;
  const end = html.indexOf('</select>', start);
  const block = html.slice(start, end < 0 ? undefined : end);
  for (const m of block.matchAll(/<option\b([^>]*)>/g)) {
    if (!/\bselected\b/.test(m[1])) continue;
    const v = m[1].match(/\bvalue="(\d+)"/);
    return v ? Number(v[1]) : null;
  }
  return null;
}

/**
 * Максимальный номер серии в списке `<select class="serial-series-box">`
 * для текущей открытой озвучки на странице плеера Kodik.
 */
function kodikMaxEpisode(page) {
  const html = String(page || '');
  const start = html.indexOf('class="serial-series-box"');
  if (start < 0) return 0;
  const end = html.indexOf('</select>', start);
  const block = html.slice(start, end < 0 ? undefined : end);
  let maxEp = 0;
  for (const m of block.matchAll(/<option\b[^>]*\bvalue="(\d+)"/g)) {
    const n = Number(m[1]);
    if (Number.isInteger(n) && n > maxEp) maxEp = n;
  }
  return maxEp;
}

/**
 * Извлекает список озвучек из HTML-страницы плеера Kodik.
 * Если у активной озвучки есть селект серий, проставляет ей `episodesCount`.
 */
function parseKodikPlayerDubs(page, fallback = null) {
  const html = String(page || '');
  const activeMaxEp = kodikMaxEpisode(html);
  const opts = [
    ...html.matchAll(
      /<option\b([^>]*?data-media-id="(\d+)"[^>]*?data-media-hash="([0-9a-f]+)"[^>]*?data-media-type="(serial|video)"[^>]*?data-title="([^"]*)"[^>]*)>/gi,
    ),
  ];
  const typeMatch = (v) => {
    const m = html.match(new RegExp('data-id="' + v + '"[^>]*data-translation-type="([a-z]+)"', 'i'));
    return m ? normalizeTranslationType(m[1]) : 'voice';
  };
  const seen = new Set();
  const out = [];
  for (const o of opts) {
    const [fullTag, attrs, mid, mhash, mtype, rawTitle] = o;
    const key = `${mid}:${mhash.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const vm = fullTag.match(/\bvalue="(\d+)"/);
    const attrEp =
      attrs.match(/\bdata-(?:last-episode|episodes?-count)="(\d+)"/i) ||
      fullTag.match(/\bdata-(?:last-episode|episodes?-count)="(\d+)"/i);
    const isSelected = /\bselected\b/i.test(attrs);
    const episodesCount = Math.max(
      attrEp ? positiveInt(attrEp[1]) : 0,
      isSelected ? activeMaxEp : 0,
    );

    out.push({
      title: decodeHtmlEntities(rawTitle).trim() || 'Kodik',
      type: vm ? typeMatch(vm[1]) : 'voice',
      link: `//kodikplayer.com/${mtype.toLowerCase()}/${mid}/${mhash}/720p`,
      episodesCount,
    });
  }

  if (out.length === 0 && fallback && fallback.link) {
    out.push({
      title: decodeHtmlEntities(fallback.translation || 'Kodik').trim() || 'Kodik',
      type: normalizeTranslationType(fallback.type),
      link: normalizeKodikLink(fallback.link),
      episodesCount: Math.max(positiveInt(fallback.episodesCount), activeMaxEp),
    });
  }
  return out;
}

/**
 * Извлекает озвучки и число доступных серий из ответа `kodik-api.com/search`.
 */
function parseKodikSearchDubs(payload) {
  const results = Array.isArray(payload && payload.results) ? payload.results : [];
  const seen = new Set();
  const out = [];
  for (const item of results) {
    if (!item || typeof item !== 'object' || !item.link) continue;
    const link = normalizeKodikLink(item.link);
    const key = extractMediaKey(link) || link;
    if (seen.has(key)) continue;
    seen.add(key);

    const tr = item.translation && typeof item.translation === 'object' ? item.translation : {};
    const title = decodeHtmlEntities(tr.title || item.translation || 'Kodik').trim() || 'Kodik';
    const type = normalizeTranslationType(tr.type);
    const episodesCount = Math.max(
      positiveInt(item.last_episode),
      positiveInt(item.episodes_count),
    );
    out.push({ title, type, link, episodesCount });
  }
  return out;
}

/**
 * Объединяет озвучки со страницы плеера и из Kodik `/search`,
 * чтобы у каждой студии сохранилось актуальное число серий (`episodesCount`).
 */
function mergeKodikDubs(playerDubs, searchDubs) {
  const byKey = new Map();
  const byTitleType = new Map();

  for (const s of Array.isArray(searchDubs) ? searchDubs : []) {
    const key = extractMediaKey(s.link);
    if (key) byKey.set(key, s);
    const tt = `${s.title.toLowerCase()}|${normalizeTranslationType(s.type)}`;
    const prev = byTitleType.get(tt);
    if (!prev || positiveInt(s.episodesCount) > positiveInt(prev.episodesCount)) {
      byTitleType.set(tt, s);
    }
  }

  const seen = new Set();
  const merged = [];

  for (const p of Array.isArray(playerDubs) ? playerDubs : []) {
    const key = extractMediaKey(p.link);
    const tt = `${p.title.toLowerCase()}|${normalizeTranslationType(p.type)}`;
    const match = (key && byKey.get(key)) || byTitleType.get(tt);
    const episodesCount = Math.max(
      positiveInt(p.episodesCount),
      positiveInt(match && match.episodesCount),
    );
    if (key) seen.add(key);
    seen.add(tt);
    merged.push({
      title: p.title,
      type: normalizeTranslationType(p.type),
      link: normalizeKodikLink(p.link),
      episodesCount,
    });
  }

  // Если playerDubs пуст (например, get-player не вернул HTML-опции), берём searchDubs целиком.
  if (merged.length === 0 && Array.isArray(searchDubs)) {
    for (const s of searchDubs) {
      const key = extractMediaKey(s.link) || `${s.title.toLowerCase()}|${normalizeTranslationType(s.type)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push({
        title: s.title,
        type: normalizeTranslationType(s.type),
        link: normalizeKodikLink(s.link),
        episodesCount: positiveInt(s.episodesCount),
      });
    }
  }

  return merged;
}

const MAX_KODIK_EPISODE_OFFSET = 5000;

/**
 * Добавляет служебный сдвиг серии (`ap_ep_offset`) в ссылку Kodik для склеенных
 * многосезонных релизов (например, онгоинг-донхуа, где Kodik держит 2–4 сезоны в одном сериале).
 */
function appendKodikEpisodeOffset(link, offset) {
  const clean = normalizeKodikLink(link);
  const off = positiveInt(offset);
  if (!clean || !off || off > MAX_KODIK_EPISODE_OFFSET) return clean;
  const { cleanLink } = extractKodikEpisodeOffset(clean);
  const sep = cleanLink.includes('?') ? '&' : '?';
  return `${cleanLink}${sep}ap_ep_offset=${off}`;
}

/**
 * Извлекает и вырезает служебный параметр `ap_ep_offset` перед запросом к kodikplayer.com,
 * чтобы внешний сервер получал только чистый URL.
 */
function extractKodikEpisodeOffset(link) {
  const raw = String(link || '').trim();
  if (!raw) return { cleanLink: '', episodeOffset: 0 };
  const isProtoRelative = raw.startsWith('//');
  const parseTarget = isProtoRelative ? 'https:' + raw : raw;
  try {
    const u = new URL(parseTarget);
    const rawOff = u.searchParams.get('ap_ep_offset');
    let episodeOffset = 0;
    if (rawOff !== null) {
      const n = Number(rawOff);
      if (Number.isInteger(n) && n > 0 && n <= MAX_KODIK_EPISODE_OFFSET) {
        episodeOffset = n;
      }
      u.searchParams.delete('ap_ep_offset');
    }
    const cleanFull = u.toString();
    const cleanLink = isProtoRelative && cleanFull.startsWith('https://')
      ? '//' + cleanFull.slice('https://'.length)
      : cleanFull;
    return { cleanLink, episodeOffset };
  } catch {
    return { cleanLink: raw, episodeOffset: 0 };
  }
}

/**
 * Проецирует озвучки приквела (со сквозной нумерацией серий в Kodik) на целевой сезон.
 * Отбирает только озвучки, у которых серий строго больше `offset` — исключает ложные совпадения
 * на обычных сиквелах, которые ещё не озвучены.
 */
function applyKodikEpisodeOffsetToDubs(dubs, offset, targetEpisodes = 0) {
  const off = positiveInt(offset);
  if (!off || off > MAX_KODIK_EPISODE_OFFSET || !Array.isArray(dubs)) return [];
  const cap = positiveInt(targetEpisodes);
  const out = [];
  for (const d of dubs) {
    if (!d || !d.link) continue;
    const total = positiveInt(d.episodesCount);
    if (total <= off) continue;
    const rem = total - off;
    out.push({
      title: d.title,
      type: normalizeTranslationType(d.type),
      link: appendKodikEpisodeOffset(d.link, off),
      episodesCount: cap > 0 ? Math.min(cap, rem) : rem,
    });
  }
  return out;
}

module.exports = {
  MAX_KODIK_EPISODE_OFFSET,
  decodeHtmlEntities,
  kodikSelectedEpisode,
  kodikMaxEpisode,
  parseKodikPlayerDubs,
  parseKodikSearchDubs,
  mergeKodikDubs,
  appendKodikEpisodeOffset,
  extractKodikEpisodeOffset,
  applyKodikEpisodeOffsetToDubs,
};
