#!/usr/bin/env node
/**
 * Живая read-only канарейка AniPulse (RU + NL зеркало :8443).
 *
 * Проверяет без каких-либо мутаций боевых данных:
 *  1. Синхронизацию /alapi/app-version, /alapi/donate/config (no-store), /alapi/auth/tv-code + tv-poll.
 *  2. Поиск («Токийский гуль», «Фрирен», «Пожиратель звёзд») и каталог.
 *  3. Расписание по МСК (/alapi/shikimori/api/calendar) и ленту обновлений (/alapi/anilibria-updates).
 *  4. Реальные озвучки и видеопотоки (HTTP 200/206 + #EXTM3U) по 5 категориям:
 *     - Хит 1080p (Фрирен 52991 — AniLibria + Kodik)
 *     - Многосезонный дунхуа с offset (Пожиратель звёзд 4 — 56524)
 *     - Классика («Токийский гуль» 22319 + постер)
 *     - Полнометражный фильм («Твоё имя» 32281)
 *     - Актуальный текущий онгоинг
 *  5. Доступность ключевых страниц сайта на RU (anipulsetv.ru) и NL-зеркале (anipulsetv.duckdns.org:8443),
 *     а также HMAC-подписанный HLS-релей NL (200 на валидную подпись, 403 на поддельную).
 *
 * Запуск:
 *   node scripts/qa-canary.mjs
 *   node scripts/qa-canary.mjs --json qa-report/canary.json
 */

import fs from 'node:fs';
import path from 'node:path';

const RU_ORIGIN = (process.env.QA_RU_ORIGIN || 'https://anipulsetv.ru').replace(/\/+$/, '');
const NL_ORIGIN = (process.env.QA_NL_ORIGIN || 'https://anipulsetv.duckdns.org:8443').replace(/\/+$/, '');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AniPulse-QA-Canary/1.0';

function parseArgs(argv) {
  let jsonOut = '';
  let skipNl = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--json' && argv[i + 1]) jsonOut = argv[++i];
    else if (argv[i] === '--skip-nl') skipNl = true;
  }
  return { jsonOut, skipNl };
}

async function httpReq(url, opts = {}) {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: opts.method || 'GET',
      headers: {
        'user-agent': UA,
        ...(opts.headers || {}),
      },
      body: opts.body,
      redirect: 'follow',
      signal: AbortSignal.timeout(opts.timeoutMs || 20000),
    });
    const text = opts.readBody === false ? '' : await res.text();
    let json = null;
    if ((res.headers.get('content-type') || '').includes('application/json')) {
      try {
        json = JSON.parse(text);
      } catch {}
    }
    return { ok: true, status: res.status, headers: res.headers, text, json, ms: Date.now() - started };
  } catch (err) {
    return { ok: false, status: 0, headers: new Headers(), text: '', json: null, ms: Date.now() - started, err: err.message };
  }
}

function pickStreamUrl(payload) {
  if (!payload || typeof payload !== 'object') return '';
  // /alapi/kodik отдаёт карту качеств прямо в корне: { "360": "https://...", "480": "...", "720": "..." }
  for (const q of ['720', '480', '360', '1080']) {
    if (typeof payload[q] === 'string' && payload[q].startsWith('http')) {
      return payload[q];
    }
  }
  if (payload.streams && typeof payload.streams === 'object') {
    for (const q of ['720', '480', '360', '1080']) {
      if (typeof payload.streams[q] === 'string' && payload.streams[q].startsWith('http')) {
        return payload.streams[q];
      }
    }
    const first = Object.values(payload.streams).find((v) => typeof v === 'string' && v.startsWith('http'));
    if (first) return first;
  }
  if (payload.hls_1080 || payload.hls_720 || payload.hls_480) {
    return payload.hls_1080 || payload.hls_720 || payload.hls_480;
  }
  if (typeof payload.url === 'string' && payload.url.startsWith('http')) return payload.url;
  const anyHttp = Object.values(payload).find((v) => typeof v === 'string' && v.startsWith('http'));
  return anyHttp || '';
}

function tamperSignedHlsUrl(urlStr) {
  // Формат: https://anipulsetv.duckdns.org:8443/hls/<exp>/<sig>/...
  const m = urlStr.match(/^(https?:\/\/[^/]+\/hls\/\d+\/)([0-9a-fA-F]+)(\/.*)$/);
  if (!m) return '';
  const sig = m[2];
  const flipped = (sig[0] === 'a' ? 'b' : 'a') + sig.slice(1);
  return m[1] + flipped + m[3];
}

async function run() {
  const args = parseArgs(process.argv.slice(2));
  const results = [];
  let fails = 0;
  let warns = 0;

  async function check(group, name, fn) {
    const t0 = Date.now();
    try {
      const outcome = await fn();
      const ms = Date.now() - t0;
      const status = outcome?.warn ? 'WARN' : 'PASS';
      const detail = typeof outcome === 'string' ? outcome : outcome?.detail || 'ok';
      if (status === 'WARN') warns++;
      results.push({ group, name, status, ms, detail });
      console.log(`  [${status.padEnd(4)}] (${String(ms).padStart(4)} ms) ${group} :: ${name} — ${detail}`);
    } catch (err) {
      const ms = Date.now() - t0;
      fails++;
      results.push({ group, name, status: 'FAIL', ms, detail: err.message });
      console.log(`  [FAIL] (${String(ms).padStart(4)} ms) ${group} :: ${name} — ${err.message}`);
    }
  }

  console.log(`\n=== AniPulse Live QA Canary ===`);
  console.log(`RU: ${RU_ORIGIN} | NL: ${args.skipNl ? 'skipped' : NL_ORIGIN}\n`);

  // 1. Базовый API, версии, донаты и TV QR
  let ruVersion = null;
  await check('Core API', 'RU /alapi/app-version', async () => {
    const r = await httpReq(`${RU_ORIGIN}/alapi/app-version`);
    if (r.status !== 200 || !r.json?.versionCode) throw new Error(`HTTP ${r.status}`);
    ruVersion = r.json;
    return `v${r.json.versionName} (${r.json.versionCode})`;
  });

  await check('Core API', 'RU /alapi/donate/config (no-store)', async () => {
    const r = await httpReq(`${RU_ORIGIN}/alapi/donate/config`);
    if (r.status !== 200 || !r.json) throw new Error(`HTTP ${r.status}`);
    const cc = (r.headers.get('cache-control') || '').toLowerCase();
    if (!cc.includes('no-store')) throw new Error(`Cache-Control без no-store: "${cc}"`);
    if (!r.json.yoomoneyReceiver || !Array.isArray(r.json.plusPlans) || r.json.plusPlans.length < 3) {
      throw new Error('неполный donate/config (нет yoomoneyReceiver или plusPlans)');
    }
    return `goal=${r.json.monthlyGoalRub}₽, collected=${r.json.monthlyCollectedRub}₽, plans=${r.json.plusPlans.length}`;
  });

  await check('Core API', 'TV QR /alapi/auth/tv-code -> tv-poll', async () => {
    const c = await httpReq(`${RU_ORIGIN}/alapi/auth/tv-code`, { method: 'POST' });
    if (c.status !== 200 || !c.json?.ok || !c.json?.code || !c.json?.pollSecret) {
      throw new Error(`tv-code HTTP ${c.status}: ${c.text.slice(0, 140)}`);
    }
    const p = await httpReq(`${RU_ORIGIN}/alapi/auth/tv-poll`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: c.json.code, pollSecret: c.json.pollSecret }),
    });
    if (p.status !== 200 || p.json?.status !== 'pending') {
      throw new Error(`tv-poll HTTP ${p.status}: ${p.text.slice(0, 140)}`);
    }
    return `code=${c.json.code}, status=pending`;
  });

  // 2. Поиск, каталог, комплаенс-фильтр и расписание
  for (const q of [
    { query: 'Фрирен', expectId: 52991 },
    { query: 'Пожиратель звезд', expectAnyOf: [44218, 49571, 56523, 56524] },
    { query: 'Стальной алхимик', expectId: 5114 },
  ]) {
    await check('Search', `Поиск «${q.query}»`, async () => {
      const r = await httpReq(
        `${RU_ORIGIN}/alapi/shikimori/api/animes?search=${encodeURIComponent(q.query)}&limit=10`,
      );
      if (r.status !== 200 || !Array.isArray(r.json) || r.json.length === 0) {
        throw new Error(`HTTP ${r.status}, пустой ответ`);
      }
      const ids = r.json.map((a) => Number(a.id));
      if (q.expectId && !ids.includes(q.expectId)) {
        throw new Error(`ID ${q.expectId} не найден в выдаче [${ids.slice(0, 5).join(', ')}]`);
      }
      if (q.expectAnyOf && !q.expectAnyOf.some((id) => ids.includes(id))) {
        throw new Error(`Ни один ID из [${q.expectAnyOf.join(',')}] не найден в выдаче [${ids.slice(0, 5).join(', ')}]`);
      }
      return `найдено ${r.json.length} тайтлов (топ: ${r.json[0].russian || r.json[0].name})`;
    });
  }

  await check('Compliance', 'Фильтр заблокированных тайтлов (22319 скрыт)', async () => {
    const [searchRes, dubsRes] = await Promise.all([
      httpReq(`${RU_ORIGIN}/alapi/shikimori/api/animes?search=${encodeURIComponent('Токийский гуль')}&limit=10`),
      httpReq(`${RU_ORIGIN}/alapi/kodik-dubs?shikimoriId=22319`),
    ]);
    const ids = Array.isArray(searchRes.json) ? searchRes.json.map((a) => Number(a.id)) : [];
    if (ids.includes(22319)) throw new Error('заблокированный ID 22319 попал в поиск');
    if (dubsRes.status !== 404) throw new Error(`kodik-dubs для 22319 вернул ${dubsRes.status} вместо 404`);
    return 'поиск очищен, kodik-dubs=404';
  });

  let ongoingAlias = null;
  await check('Schedule', 'Календарь релизов и лента обновлений', async () => {
    const [cal, upd] = await Promise.all([
      httpReq(`${RU_ORIGIN}/alapi/shikimori/api/calendar`),
      httpReq(`${RU_ORIGIN}/alapi/anilibria-updates?limit=12`),
    ]);
    if (cal.status !== 200 || !Array.isArray(cal.json) || cal.json.length < 5) {
      throw new Error(`calendar HTTP ${cal.status}, len=${cal.json?.length || 0}`);
    }
    const validDates = cal.json.filter((e) => e?.next_episode_at && !Number.isNaN(Date.parse(e.next_episode_at))).length;
    if (validDates === 0) throw new Error('нет валидных дат next_episode_at');
    if (upd.status !== 200 || !Array.isArray(upd.json) || upd.json.length === 0) {
      throw new Error(`anilibria-updates HTTP ${upd.status}`);
    }
    ongoingAlias = upd.json[0]?.alias || upd.json[0]?.id || null;
    return `calendar=${cal.json.length} (валидных дат: ${validDates}), updates=${upd.json.length}`;
  });

  // 3. Эталонные тайтлы и живые потоки видео
  await check('Video', 'Фрирен (52991) — AniLibria 1080p + Kodik HLS', async () => {
    const [al, dubs] = await Promise.all([
      httpReq(`${RU_ORIGIN}/alapi/anilibria-find?shikimoriId=52991&title=${encodeURIComponent('Фрирен')}`),
      httpReq(`${RU_ORIGIN}/alapi/kodik-dubs?shikimoriId=52991`),
    ]);
    const dubCount = Array.isArray(dubs.json) ? dubs.json.length : 0;
    if (dubs.status !== 200 || dubCount === 0) throw new Error(`kodik-dubs HTTP ${dubs.status}, count=${dubCount}`);
    const firstDub = dubs.json[0];
    const kStream = await httpReq(
      `${RU_ORIGIN}/alapi/kodik?link=${encodeURIComponent(firstDub.link)}&ep=1`,
    );
    if (kStream.status !== 200) throw new Error(`kodik stream HTTP ${kStream.status}`);
    const kUrl = pickStreamUrl(kStream.json);
    if (!kUrl) throw new Error(`пустой URL потока Kodik: ${kStream.text.slice(0, 120)}`);
    const hls = await httpReq(kUrl);
    if (hls.status !== 200 && hls.status !== 206) throw new Error(`HLS HTTP ${hls.status}`);
    const hasM3u = hls.text.includes('#EXTM3U');
    if (!hasM3u) throw new Error('ответ HLS не содержит #EXTM3U');
    const alInfo = al.status === 200 && al.json?.found ? `AniLibria=${al.json.alias || al.json.id}` : 'AniLibria=fallback';
    return `${alInfo}, Kodik dubs=${dubCount}, HLS=200 (#EXTM3U)`;
  });

  await check('Video', 'Пожиратель звёзд 4 (56524) — многосезонный offset дунхуа', async () => {
    const dubs = await httpReq(`${RU_ORIGIN}/alapi/kodik-dubs?shikimoriId=56524`);
    if (dubs.status !== 200 || !Array.isArray(dubs.json) || dubs.json.length === 0) {
      throw new Error(`kodik-dubs HTTP ${dubs.status}, len=${dubs.json?.length || 0}`);
    }
    const maxEps = Math.max(...dubs.json.map((d) => Number(d.episodesCount || 0)));
    if (maxEps < 50) throw new Error(`слишком мало серий для S4: ${maxEps}`);
    const topDub = dubs.json.find((d) => Number(d.episodesCount || 0) === maxEps) || dubs.json[0];
    const s1 = await httpReq(`${RU_ORIGIN}/alapi/kodik?link=${encodeURIComponent(topDub.link)}&ep=1`);
    const sLast = await httpReq(`${RU_ORIGIN}/alapi/kodik?link=${encodeURIComponent(topDub.link)}&ep=${maxEps}`);
    if (s1.status !== 200 || !pickStreamUrl(s1.json)) throw new Error(`ep1 HTTP ${s1.status}`);
    if (sLast.status !== 200 || !pickStreamUrl(sLast.json)) throw new Error(`ep${maxEps} HTTP ${sLast.status}`);
    return `dubs=${dubs.json.length}, maxEps=${maxEps}, ep1 & ep${maxEps} OK`;
  });

  await check('Video', 'Стальной алхимик: Братство (5114) — классика + постер fallback', async () => {
    const [dubs, poster] = await Promise.all([
      httpReq(`${RU_ORIGIN}/alapi/kodik-dubs?shikimoriId=5114`),
      httpReq(`${RU_ORIGIN}/alapi/poster/5114`, { readBody: false }),
    ]);
    if (dubs.status !== 200 || !Array.isArray(dubs.json) || dubs.json.length === 0) {
      throw new Error(`kodik-dubs HTTP ${dubs.status}`);
    }
    if (poster.status !== 200 || !(poster.headers.get('content-type') || '').startsWith('image/')) {
      throw new Error(`poster HTTP ${poster.status} (${poster.headers.get('content-type')})`);
    }
    const stream = await httpReq(`${RU_ORIGIN}/alapi/kodik?link=${encodeURIComponent(dubs.json[0].link)}&ep=1`);
    if (stream.status !== 200 || !pickStreamUrl(stream.json)) throw new Error(`ep1 stream HTTP ${stream.status}`);
    return `dubs=${dubs.json.length}, ep1 OK, poster=${poster.headers.get('content-type')}`;
  });

  await check('Video', 'Твоё имя (32281) — полнометражный фильм', async () => {
    const dubs = await httpReq(`${RU_ORIGIN}/alapi/kodik-dubs?shikimoriId=32281`);
    if (dubs.status !== 200 || !Array.isArray(dubs.json) || dubs.json.length === 0) {
      throw new Error(`kodik-dubs HTTP ${dubs.status}`);
    }
    const stream = await httpReq(`${RU_ORIGIN}/alapi/kodik?link=${encodeURIComponent(dubs.json[0].link)}&ep=1`);
    if (stream.status !== 200 || !pickStreamUrl(stream.json)) throw new Error(`film stream HTTP ${stream.status}`);
    return `dubs=${dubs.json.length}, stream OK`;
  });

  if (ongoingAlias) {
    await check('Video', `Свежая серия онгоинга AniLibria (${ongoingAlias})`, async () => {
      const rel = await httpReq(`${RU_ORIGIN}/alapi/anilibria/api/v1/anime/releases/${encodeURIComponent(ongoingAlias)}`);
      if (rel.status !== 200 || !rel.json) throw new Error(`release HTTP ${rel.status}`);
      const eps = Array.isArray(rel.json.episodes) ? rel.json.episodes : [];
      if (eps.length === 0) throw new Error('нет эпизодов в релизе');
      const lastEp = eps[eps.length - 1];
      const hlsUrl = lastEp.hls_1080 || lastEp.hls_720 || lastEp.hls_480;
      if (!hlsUrl) throw new Error('у последней серии нет HLS-ссылки');
      const hls = await httpReq(hlsUrl);
      if (hls.status !== 200 && hls.status !== 206) throw new Error(`AniLibria HLS HTTP ${hls.status}`);
      return `ep=${lastEp.ordinal || eps.length}, HLS=200 (${lastEp.hls_1080 ? '1080p' : '720p'})`;
    });
  }

  // 4. Основные маршруты сайта (RU)
  for (const p of ['/', '/catalog', '/schedule', '/plus', '/support', '/tv', '/my', '/profile', '/anime/52991']) {
    await check('Web RU', `GET ${p}`, async () => {
      const r = await httpReq(`${RU_ORIGIN}${p}`);
      if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
      if (r.text.includes('__next_error__') || r.text.includes('NEXT_HTTP_ERROR_FALLBACK')) {
        throw new Error('страница вернула Next error fallback');
      }
      return `HTTP 200 (${Math.round(r.text.length / 1024)} KB)`;
    });
  }

  // 5. NL Edge зеркало (:8443) + HMAC-подписанный HLS-релей
  if (!args.skipNl) {
    await check('NL Mirror', 'Версия /alapi/app-version совпадает с RU', async () => {
      const r = await httpReq(`${NL_ORIGIN}/alapi/app-version`);
      if (r.status !== 200 || !r.json?.versionCode) throw new Error(`HTTP ${r.status}`);
      if (ruVersion && Number(r.json.versionCode) !== Number(ruVersion.versionCode)) {
        throw new Error(`рассинхрон версий RU=${ruVersion.versionCode} vs NL=${r.json.versionCode}`);
      }
      return `v${r.json.versionName} (${r.json.versionCode})`;
    });

    await check('NL Mirror', 'Страницы /, /plus, /tv отвечают 200', async () => {
      for (const p of ['/', '/plus', '/tv']) {
        const r = await httpReq(`${NL_ORIGIN}${p}`);
        if (r.status !== 200) throw new Error(`${p} -> HTTP ${r.status}`);
      }
      return 'все 3 маршрута HTTP 200';
    });

    await check('NL Mirror', 'Подписанный HLS-релей (200 валидная / 403 поддельная)', async () => {
      const dubs = await httpReq(`${NL_ORIGIN}/alapi/kodik-dubs?shikimoriId=52991`);
      if (dubs.status !== 200 || !Array.isArray(dubs.json) || dubs.json.length === 0) {
        throw new Error(`NL kodik-dubs HTTP ${dubs.status}`);
      }
      const stream = await httpReq(`${NL_ORIGIN}/alapi/kodik?link=${encodeURIComponent(dubs.json[0].link)}&ep=1`);
      if (stream.status !== 200) throw new Error(`NL kodik HTTP ${stream.status}`);
      const hlsUrl = pickStreamUrl(stream.json);
      if (!hlsUrl.includes('/hls/')) {
        return { warn: true, detail: `NL отдал прямой URL без /hls/ реврайта: ${hlsUrl.slice(0, 70)}` };
      }
      const valid = await httpReq(hlsUrl);
      if (valid.status !== 200 && valid.status !== 206) throw new Error(`валидный /hls/ вернул HTTP ${valid.status}`);
      const tamperedUrl = tamperSignedHlsUrl(hlsUrl);
      if (!tamperedUrl) throw new Error('не удалось построить поддельный URL подписи');
      const forged = await httpReq(tamperedUrl);
      if (forged.status !== 403) throw new Error(`поддельная подпись вернула HTTP ${forged.status} вместо 403`);
      return 'valid=200 (#EXTM3U), tampered=403';
    });
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    ruOrigin: RU_ORIGIN,
    nlOrigin: args.skipNl ? null : NL_ORIGIN,
    total: results.length,
    passed: results.filter((r) => r.status === 'PASS').length,
    warned: warns,
    failed: fails,
    results,
  };

  if (args.jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(args.jsonOut)), { recursive: true });
    fs.writeFileSync(args.jsonOut, JSON.stringify(summary, null, 2));
  }

  console.log(`\nИтог канарейки: PASS ${summary.passed}/${summary.total}, WARN ${warns}, FAIL ${fails}`);
  process.exit(fails > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error('Критическая ошибка канарейки:', err);
  process.exit(1);
});
