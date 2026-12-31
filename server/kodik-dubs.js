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

// Читаем теги последовательно, не ищем option внутри JS, комментариев и
// значений атрибутов. Разбор атрибута всегда начинается с текущей позиции.
function* playerTags(html) {
  const tag = /<!--|<(\/?)([a-z][\w:-]*)(?=[\s/>])/ig;
  const attr = /\s*(?:(\/?>)|([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?)/y;
  let match;
  while ((match = tag.exec(html))) {
    if (match[0] === '<!--') {
      const end = html.indexOf('-->', tag.lastIndex);
      if (end < 0) return;
      tag.lastIndex = end + 3;
      continue;
    }
    const name = match[2].toLowerCase();
    const attrs = Object.create(null);
    attr.lastIndex = tag.lastIndex;
    for (;;) {
      const part = attr.exec(html);
      if (!part) return;
      if (part[1]) break;
      const key = part[2].toLowerCase();
      if (key === 'value' && key in attrs) attrs.value = null;
      else if (['id', 'class', 'name', 'selected', 'value'].includes(key)) {
        attrs[key] = part[3] ?? part[4] ?? part[5] ?? '';
      }
    }
    tag.lastIndex = attr.lastIndex;
    if (!match[1] && /^(script|style|textarea|title|noscript|template)$/.test(name)) {
      const close = new RegExp('</' + name + '\\s*>', 'ig');
      close.lastIndex = tag.lastIndex;
      if (!close.exec(html)) return;
      tag.lastIndex = close.lastIndex;
      continue;
    }
    yield { name, closing: !!match[1], attrs };
  }
}

/**
 * На несуществующую серию Kodik может молча выбрать последнюю доступную.
 * Фильм без списка отличается от сериала с неясным или противоречивым выбором.
 */
function kodikEpisodeSelection(page) {
  const result = { present: false, selected: null, max: 0 };
  const containers = [];
  let reading = false;
  let choice = null;
  let ambiguous = false;
  for (const { name, closing, attrs } of playerTags(String(page || ''))) {
    if (closing) {
      if (name === 'select' && reading) {
        if (!choice || (result.selected !== null && result.selected !== choice)) ambiguous = true;
        result.selected = choice;
        reading = false;
      } else if (name === containers.at(-1)?.name) {
        containers.pop();
      }
      continue;
    }
    if (name === 'option') {
      if (!reading) continue;
      const n = /^\d+$/.test(attrs.value) ? Number(attrs.value) : 0;
      const episode = Number.isSafeInteger(n) && n > 0 ? n : null;
      if (episode) result.max = Math.max(result.max, episode);
      if ('selected' in attrs) {
        if (!episode || choice !== null) ambiguous = true;
        choice = episode;
      }
      continue;
    }
    const series = /(?:^|\s)serial-series-box(?:\s|$)/i.test(attrs.class);
    const other = /(?:^|[\s_-])(?:seasons?|translations?)(?:$|[\s_-])/i
      .test([attrs.class, attrs.id, attrs.name].join(' '));
    // У самого списка серий id может содержать season-episodes.
    const inSeries = series || (!other && containers.at(-1)?.inSeries);
    if (name === 'select') {
      if (reading) ambiguous = true;
      reading = !!inSeries;
      if (reading) result.present = true;
      choice = null;
    } else if (series || containers.length > 0) {
      if (/^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(name)) continue;
      if (containers.length >= 128) {
        ambiguous = true;
        break;
      }
      containers.push({ name, inSeries });
    }
  }
  if (reading || ambiguous) result.selected = null;
  return result;
}

function kodikSelectedEpisode(page) {
  return kodikEpisodeSelection(page).selected;
}

function kodikMaxEpisode(page) {
  return kodikEpisodeSelection(page).max;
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

const PREQUEL_KODIK_HIT_TTL_MS = 30 * 60 * 1000;
const PREQUEL_KODIK_EMPTY_TTL_MS = 60 * 1000;
const PREQUEL_KODIK_MAX_HOPS = 8;
const MERGED_PREQUEL_KINDS = new Set(['tv', 'ona', 'ova', 'tv_special']);

/**
 * TTL кэша фолбэка приквелов Kodik: непустой результат кэшируем на 30 мин,
 * пустой `[]` — только на 60 сек, чтобы временный сбой Shikimori не «замораживал»
 * донхуа и многосезонные тайтлы на полчаса.
 */
function prequelKodikCacheTtlMs(body, hitTtlMs = PREQUEL_KODIK_HIT_TTL_MS, emptyTtlMs = PREQUEL_KODIK_EMPTY_TTL_MS) {
  try {
    const parsed = JSON.parse(Buffer.isBuffer(body) ? body.toString('utf8') : String(body || ''));
    return Array.isArray(parsed) && parsed.length > 0 ? hitTtlMs : emptyTtlMs;
  } catch {
    return emptyTtlMs;
  }
}

/**
 * TTL кэша `/alapi/kodik-find`: найденный плеер кэшируем на `hitTtlMs` (5 мин),
 * пустой `{ found: false }` — на `emptyTtlMs` (60 сек), чтобы внешний кэш не
 * перекрывал короткий негативный TTL фолбэка приквелов.
 */
function kodikFindCacheTtlMs(body, hitTtlMs = 5 * 60 * 1000, emptyTtlMs = PREQUEL_KODIK_EMPTY_TTL_MS) {
  try {
    const parsed = JSON.parse(Buffer.isBuffer(body) ? body.toString('utf8') : String(body || ''));
    return parsed && parsed.found ? hitTtlMs : emptyTtlMs;
  } catch {
    return emptyTtlMs;
  }
}

/**
 * Фолбэк для многосезонных онгоингов/донхуа (например, «Пожиратель звёзд 3–4»),
 * у которых Kodik хранит последующие сезоны внутри одного сериала по shikimori_id приквела.
 * Проходит до `maxHops` (по умолчанию 8) звеньев Prequel с защитой от циклов и подхватывает
 * озвучки только если число серий в Kodik строго превышает суммарный сдвиг предыдущих сезонов.
 */
function createPrequelKodikResolver({
  runCached,
  shikiTurn,
  fetchAnimeMeta,
  fetchRelated,
  fetchDirectDubs,
  blockedIds = new Set(),
  hitTtlMs = PREQUEL_KODIK_HIT_TTL_MS,
  emptyTtlMs = PREQUEL_KODIK_EMPTY_TTL_MS,
  maxHops = PREQUEL_KODIK_MAX_HOPS,
}) {
  return async function resolveMergedPrequelKodikDubs(targetId) {
    const startId = Number(targetId);
    if (!Number.isSafeInteger(startId) || startId <= 0 || blockedIds.has(startId)) return [];
    try {
      const { body } = await runCached(
        `prequel-dubs:${startId}`,
        (buf) => prequelKodikCacheTtlMs(buf, hitTtlMs, emptyTtlMs),
        async () => {
          let targetEpisodes = 0;
          try {
            if (await shikiTurn()) {
              const meta = await fetchAnimeMeta(startId);
              if (meta && typeof meta === 'object') {
                const kind = String(meta.kind || '').toLowerCase();
                if (kind && !MERGED_PREQUEL_KINDS.has(kind)) {
                  return Buffer.from('[]');
                }
                const eps = Number(meta.episodes);
                if (Number.isInteger(eps) && eps > 0) targetEpisodes = eps;
              }
            }
          } catch {}

          const visited = new Set([startId]);
          let curId = startId;
          let offset = 0;

          for (let hop = 0; hop < maxHops; hop++) {
            if (!(await shikiTurn())) break;
            let related;
            try {
              related = await fetchRelated(curId);
            } catch {
              break;
            }
            if (!Array.isArray(related)) break;
            const prequelEntry = related.find((r) => {
              if (!r || String(r.relation || '').toLowerCase() !== 'prequel' || !r.anime) return false;
              const pid = Math.trunc(Number(r.anime.id));
              if (!Number.isSafeInteger(pid) || pid <= 0 || visited.has(pid) || blockedIds.has(pid)) return false;
              const pKind = String(r.anime.kind || '').toLowerCase();
              return !pKind || MERGED_PREQUEL_KINDS.has(pKind);
            });
            if (!prequelEntry || !prequelEntry.anime) break;

            const prev = prequelEntry.anime;
            const prevId = Math.trunc(Number(prev.id));
            const prevEpsRaw = Math.trunc(Number(prev.episodes));
            const prevEps = prevEpsRaw > 0 ? prevEpsRaw : Math.trunc(Number(prev.episodes_aired));
            if (!Number.isInteger(prevEps) || prevEps <= 0) break;

            visited.add(prevId);
            offset += prevEps;

            let prevDubs = [];
            try {
              prevDubs = await fetchDirectDubs(prevId);
            } catch {
              prevDubs = [];
            }

            const mapped = applyKodikEpisodeOffsetToDubs(prevDubs, offset, targetEpisodes);
            if (mapped.length > 0) {
              return Buffer.from(JSON.stringify(mapped));
            }
            // Если приквел есть в Kodik, но серий <= offset, значит сезоны не склеены — дальше не идём.
            if (prevDubs.length > 0) break;
            curId = prevId;
          }

          return Buffer.from('[]');
        },
      );
      const parsed = JSON.parse(body.toString('utf8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };
}

module.exports = {
  MAX_KODIK_EPISODE_OFFSET,
  PREQUEL_KODIK_HIT_TTL_MS,
  PREQUEL_KODIK_EMPTY_TTL_MS,
  PREQUEL_KODIK_MAX_HOPS,
  MERGED_PREQUEL_KINDS,
  decodeHtmlEntities,
  kodikEpisodeSelection,
  kodikSelectedEpisode,
  kodikMaxEpisode,
  parseKodikPlayerDubs,
  parseKodikSearchDubs,
  mergeKodikDubs,
  appendKodikEpisodeOffset,
  extractKodikEpisodeOffset,
  applyKodikEpisodeOffsetToDubs,
  prequelKodikCacheTtlMs,
  kodikFindCacheTtlMs,
  createPrequelKodikResolver,
};
