// Точное сопоставление тайтлов Shikimori с релизами AniLibria v1 (1080p HLS + таймкоды).
// Вынесено в отдельный модуль, чтобы покрыть логику подбора офлайн-тестами.

function normalizeTitle(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9]+/g, '');
}

/**
 * Формирует список поисковых запросов для AniLiberty из названий Shikimori:
 * сначала исходные варианты, затем укороченные базовые части до двоеточия/тире/года в скобках.
 * Длинные подзаголовки в Shikimori часто ломают полнотекстовый поиск AniLiberty.
 */
function buildAnilibriaSearchQueries(names, limit = 6) {
  const out = [];
  const seen = new Set();
  const push = (raw) => {
    const cleaned = String(raw || '').replace(/\s+/g, ' ').trim();
    if (cleaned.length < 2) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(cleaned);
  };
  const list = Array.isArray(names) ? names : [];
  for (const name of list) push(name);
  for (const name of list) {
    const s = String(name || '').trim();
    if (!s) continue;
    const noYear = s.replace(/\s*\(\d{4}\)\s*$/u, '').trim();
    if (noYear && noYear !== s) push(noYear);
    const beforeDelim = noYear.split(/[:—–]/)[0].trim();
    if (beforeDelim && beforeDelim.length >= 4 && beforeDelim !== noYear) push(beforeDelim);
  }
  return out.slice(0, limit);
}

/**
 * Строгое сравнение названий: точное совпадение либо длинное вхождение (>= 80% длины)
 * при обязательном совпадении цифр (номеров сезонов/частей).
 */
function strictSeasonNamesMatch(a, b) {
  const na = normalizeTitle(a);
  const nb = normalizeTitle(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const da = na.replace(/[^0-9]+/g, '');
  const db = nb.replace(/[^0-9]+/g, '');
  if (da !== db) return false;
  const [longStr, shortStr] = na.length >= nb.length ? [na, nb] : [nb, na];
  return shortStr.length >= 8 && longStr.includes(shortStr) && shortStr.length * 10 >= longStr.length * 8;
}

/**
 * Из списка кандидатов AniLibria выбирает релиз для конкретного shikimoriId.
 * Приоритет 1: точное совпадение shikimori.id или mal.id.
 * Приоритет 2 (только если у кандидата не заполнены ни shikimori.id, ни mal.id):
 * строгое совпадение названия с проверкой номера сезона.
 */
function pickAnilibriaRelease(candidates, shikimoriId, names = []) {
  if (!Array.isArray(candidates) || !candidates.length) return null;
  const targetId = Number(shikimoriId);
  if (Number.isInteger(targetId) && targetId > 0) {
    const exact = candidates.find(r =>
      r && (Number(r.shikimori?.id) === targetId || Number(r.mal?.id) === targetId),
    );
    if (exact) return exact;
  }

  const queries = (Array.isArray(names) ? names : [])
    .map(n => String(n || '').trim())
    .filter(Boolean);
  if (!queries.length) return null;

  for (const r of candidates) {
    if (!r) continue;
    // Если у релиза уже указан чужой shikimori/mal id — никогда не берём его по названию.
    const rShiki = Number(r.shikimori?.id || 0);
    const rMal = Number(r.mal?.id || 0);
    if ((rShiki > 0 && rShiki !== targetId) || (rMal > 0 && rMal !== targetId)) {
      continue;
    }
    const candNames = [r.name?.main, r.name?.english, r.name?.alternative].filter(Boolean);
    if (candNames.some(c => queries.some(q => strictSeasonNamesMatch(c, q)))) {
      return r;
    }
  }
  return null;
}

function cleanSkip(iv, kind = 'opening') {
  if (!iv || typeof iv !== 'object') return null;
  if (iv.start == null || iv.stop == null || iv.start === '' || iv.stop === '') return null;
  if (typeof iv.start === 'boolean' || typeof iv.stop === 'boolean') return null;
  const start = Number(iv.start);
  const stop = Number(iv.stop);
  if (!Number.isFinite(start) || !Number.isFinite(stop) || start < 0 || stop <= start) {
    return null;
  }
  const len = stop - start;
  if (kind === 'ending') {
    if (start <= 0 || len < 10 || len > 300) return null;
  } else {
    if (len < 25 || len > 240) return null;
  }
  return { start: Math.floor(start), stop: Math.floor(stop) };
}

function cleanHttpsUrl(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s.startsWith('https://')) return null;
  return s;
}

/** Компактное представление релиза AniLibria для клиентов (Web и Android/TV). */
function summarizeAnilibriaRelease(full) {
  if (!full || typeof full !== 'object' || !Number(full.id)) return null;
  const rawEps = Array.isArray(full.episodes) ? full.episodes : [];
  let has1080 = false;
  const episodes = [];
  for (const ep of rawEps) {
    if (!ep || typeof ep !== 'object') continue;
    const ordinal = Number(ep.ordinal);
    // Отбрасываем дробные рекапы/спешлы (6.5 и т.п.), чтобы они не сдвигали нумерацию
    // и не раздували episodesCount выше реального числа обычных серий.
    if (!Number.isInteger(ordinal) || ordinal <= 0) continue;
    const hls480 = cleanHttpsUrl(ep.hls_480);
    const hls720 = cleanHttpsUrl(ep.hls_720);
    const hls1080 = cleanHttpsUrl(ep.hls_1080);
    if (hls1080) has1080 = true;
    if (!hls480 && !hls720 && !hls1080) continue;
    const item = { ordinal };
    if (hls480) item.hls_480 = hls480;
    if (hls720) item.hls_720 = hls720;
    if (hls1080) item.hls_1080 = hls1080;
    const op = cleanSkip(ep.opening, 'opening');
    const ed = cleanSkip(ep.ending, 'ending');
    if (op) item.opening = op;
    if (ed) item.ending = ed;
    episodes.push(item);
  }
  episodes.sort((a, b) => a.ordinal - b.ordinal);
  const maxOrdinal = episodes.length ? episodes[episodes.length - 1].ordinal : 0;
  const episodesCount = Math.max(Number(full.episodes_total) || 0, maxOrdinal);
  return {
    found: episodes.length > 0,
    id: Number(full.id),
    alias: typeof full.alias === 'string' ? full.alias : '',
    episodesCount,
    has1080,
    episodes,
  };
}

module.exports = {
  normalizeTitle,
  buildAnilibriaSearchQueries,
  strictSeasonNamesMatch,
  pickAnilibriaRelease,
  summarizeAnilibriaRelease,
};
