// Общие проверки видеопотоков. Ссылки с параметрами CDN в отчёт не выводим.
import { isAllowedHlsHost } from '../server/hls-sign.js';

export function kodikUrl(origin, link, episode) {
  if (!link || !Number.isSafeInteger(episode) || episode < 1) throw new Error('Нет озвучки или номера серии');
  return `${origin}/alapi/kodik?link=${encodeURIComponent(link)}&episode=${episode}`;
}

export async function checkPlaylist(request, url) {
  if (!url) throw new Error('Нет ссылки на плейлист');
  const res = await request(url);
  const lines = (res.text || '').trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  // Проверяем только структуру манифеста. Варианты и сегменты не запрашиваем.
  let pending = false;
  const hasEntry = lines.some(line => {
    if (/^(?:#EXTINF:\d|#EXT-X-STREAM-INF:\S)/.test(line)) pending = true;
    return pending && !line.startsWith('#');
  });
  if (![200, 206].includes(res.status) || lines[0] !== '#EXTM3U' || !hasEntry) {
    throw new Error(`Нет плейлиста HLS, HTTP ${res.status}`);
  }
}

// Доступность может измениться. Пустая выдача двух источников отличается от сбоя проверки.
export async function checkTitleVideo(request, origin, id) {
  async function probePlaylist(url) {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || !isAllowedHlsHost(parsed.hostname) ||
        parsed.username || parsed.password || parsed.port || !/\.m3u8$/i.test(parsed.pathname)) return 'error';
    await checkPlaylist(request, url);
    return 'ok';
  }
  const kodik = async () => {
    const { status, json } = await request(`${origin}/alapi/kodik-dubs?shikimoriId=${id}`);
    if (status !== 200 || !Array.isArray(json)) return 'error';
    if (!json.length) return 'empty';
    const stream = await request(kodikUrl(origin, json[0]?.link, 1));
    if (stream.status !== 200) return 'error';
    return probePlaylist(pickStreamUrl(stream.json));
  };
  const anilibria = async () => {
    const { status, json } = await request(`${origin}/alapi/anilibria-find?shikimoriId=${id}`);
    if (status !== 200) return 'error';
    if (json?.found === false) return 'empty';
    if (json?.found !== true || !Array.isArray(json.episodes)) return 'error';
    const ep = json.episodes.find(item => Number(item?.ordinal) > 0);
    return probePlaylist(ep?.hls_1080 || ep?.hls_720 || ep?.hls_480);
  };
  const results = await Promise.allSettled([kodik(), anilibria()]);
  const states = results.map(r => r.status === 'fulfilled' ? r.value : 'error');
  const warn = states.includes('error');
  const availability = states.includes('ok') ? 'available' : warn ? 'unknown' : 'unavailable';
  const label = { available: 'Есть HLS', unknown: 'Проверить не удалось', unavailable: 'Оба источника пусты' };
  return { availability, warn, detail: `${label[availability]} (Kodik ${states[0]}, AniLibria ${states[1]})` };
}

export function freshEpisode(updates) {
  return updates.find(item => item?.source === 'anilibria' &&
    Number.isSafeInteger(item.shikimoriId) && item.shikimoriId > 0 &&
    Number.isSafeInteger(item.episode) && item.episode > 0);
}

export async function checkAnilibria(request, origin, item, require1080 = false) {
  const { shikimoriId, episode, title, titleEn } = item;
  const names = [title, titleEn].filter(Boolean).join('|');
  const res = await request(`${origin}/alapi/anilibria-find?shikimoriId=${shikimoriId}&names=${encodeURIComponent(names)}`);
  if (res.status !== 200 || !res.json?.found || !Array.isArray(res.json.episodes)) {
    throw new Error(`Релиз ${shikimoriId} не найден, HTTP ${res.status}`);
  }
  const ep = res.json.episodes.find(e => Number(e.ordinal) === episode);
  if (!ep) throw new Error(`В релизе ${shikimoriId} отсутствует серия ${episode}`);
  const quality = (require1080 ? [1080] : [1080, 720, 480]).find(q => ep['hls_' + q]);
  if (!quality) throw new Error(require1080 ? 'Нет потока 1080p' : 'Нет HLS у выбранной серии');
  await checkPlaylist(request, ep['hls_' + quality]);
  return `тайтл ${shikimoriId}, серия ${episode}, ${quality}p, #EXTM3U`;
}

export function pickStreamUrl(payload) {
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
