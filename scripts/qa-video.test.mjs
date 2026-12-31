import test from 'node:test';
import assert from 'node:assert/strict';
import { checkPlaylist, checkTitleVideo } from './qa-video.mjs';

test('HLS требует вариант или сегмент с адресом, переходить по ним нельзя', async () => {
  for (const body of ['#EXTM3U', '#EXTM3U\n#EXTINF:8,', '#EXTM3U\n#EXT-X-ENDLIST', '#EXTM3U\nvideo.ts']) {
    await assert.rejects(checkPlaylist(async () => ({ status: 200, text: body }), 'playlist'));
  }
  for (const body of ['#EXTINF:5.2,\nsegment.ts', '#EXT-X-STREAM-INF:BANDWIDTH=200000\r\nvariant.m3u8']) {
    const calls = [];
    await checkPlaylist(async url => {
      calls.push(url);
      return { status: 206, text: '#EXTM3U\r\n' + body };
    }, 'playlist');
    assert.deepEqual(calls, ['playlist']);
  }
});

test('62844 различает отсутствие, недоступность проверки и появление видео без раскрытия ответов', async () => {
  const ok = json => ({ status: 200, json });
  const missing = ok({ found: false });
  const dub = ok([{ link: '//kodikplayer.com/PRIVATE' }]);
  const playlist = 'https://mock.solodcdn.com/PRIVATE.m3u8';
  const al = ok({ found: true, episodes: [{ ordinal: 1, hls_720: playlist }] });
  for (const [kodik, ani, stream, status, warn] of [
    [ok([]), missing, null, 'unavailable', false],
    [ok([]), { status: 502 }, null, 'unknown', true],
    [ok({}), missing, null, 'unknown', true],
    [ok([]), ok({}), null, 'unknown', true],
    [dub, missing, ok({}), 'unknown', true],
    [dub, missing, ok({ 720: 'https://mock.solodcdn.com/segment.ts' }), 'unknown', true],
    [dub, missing, ok({ 720: playlist }), 'available', false],
    [ok([]), al, null, 'available', false],
    [{ status: 503 }, al, null, 'available', true],
  ]) {
    const requests = [];
    const request = async url => {
      requests.push(url);
      if (url.endsWith('kodik-dubs?shikimoriId=62844')) return kodik;
      if (url.endsWith('anilibria-find?shikimoriId=62844')) return ani;
      if (url.includes('/alapi/kodik?')) return stream;
      if (url === playlist) return { status: 200, text: '#EXTM3U\n#EXTINF:6,\nsegment.ts' };
      throw new Error('PRIVATE');
    };
    const result = await checkTitleVideo(request, 'https://example.invalid', 62844);
    assert.equal(result.availability, status);
    assert.equal(result.warn, warn);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE|https?:/);
    assert.equal(requests.some(url => url.includes('segment.ts')), false);
  }
});
