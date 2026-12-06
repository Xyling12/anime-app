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

module.exports = {
  decodeHtmlEntities,
  kodikSelectedEpisode,
  kodikMaxEpisode,
  parseKodikPlayerDubs,
  parseKodikSearchDubs,
  mergeKodikDubs,
};
