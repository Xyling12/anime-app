// Общие проверки видеопотоков. Ссылки с параметрами CDN в отчёт не выводим.
export function kodikUrl(origin, link, episode) {
  if (!link || !Number.isSafeInteger(episode) || episode < 1) throw new Error('Нет озвучки или номера серии');
  return `${origin}/alapi/kodik?link=${encodeURIComponent(link)}&episode=${episode}`;
}

export async function checkPlaylist(request, url) {
  if (!url) throw new Error('Нет ссылки на плейлист');
  const res = await request(url);
  if (![200, 206].includes(res.status) || !res.text.trimStart().startsWith('#EXTM3U')) {
    throw new Error(`Нет плейлиста HLS, HTTP ${res.status}`);
  }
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
