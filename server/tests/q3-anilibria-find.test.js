'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const { buildAnilibriaSearchQueries, pickAnilibriaRelease, summarizeAnilibriaRelease } = require('../anilibria-match');
const { rewriteAnilibriaForEdge } = require('../hls-sign');

// Выполняем три реальные функции шлюза с отдельным кешем и подменой транспорта.
// Не запускаем остальной шлюз, фоновые обновления или HTTP-сервер.
const gateway = fs.readFileSync(path.join(__dirname, '..', 'gateway.js'), 'utf8');
const start = gateway.indexOf('async function fetchAnilibriaReleaseSummary(');
const handler = gateway.indexOf('async function handleAnilibriaFind(', start);
const end = gateway.indexOf('\n}', handler);
if (start < 0 || handler < 0 || end < 0) throw new Error('anilibria-find handler missing');
const program = new vm.Script(gateway.slice(start, end + 2) + '\nhandleAnilibriaFind');
const empty = { found: false, id: 0, alias: '', episodesCount: 0, has1080: false, episodes: [] };
const release = { id: 77, episodes: [{ ordinal: 1, hls_720: 'https://example.invalid/video.m3u8' }] };
const match = [{ id: 77, shikimori: { id: 42 } }];

function fixture(replies, indexed = false) {
  const cache = new Map();
  let calls = 0;
  const handle = program.runInNewContext({
    URL, Buffer, buildAnilibriaSearchQueries, pickAnilibriaRelease, summarizeAnilibriaRelease,
    isTrustedEdgeProxy: req => req.edge, rewriteAnilibriaForEdge,
    anilibriaFindCache: cache, anilibriaFindInflight: new Map(), BLOCKED_ANIME_IDS: new Set(),
    ANILIBRIA_INDEX_TTL_MS: 60000,
    anilibriaCatalogIndex: { updatedAt: Date.now(), byId: new Map(indexed ? [[42, 77]] : []) },
    UPSTREAMS: { anilibria: 'https://example.invalid' },
    fetchJsonUpstream: async () => {
      const [status, value] = replies[calls++];
      return { status, body: Buffer.from(JSON.stringify(value)) };
    },
  });
  return {
    calls: () => calls,
    read: async (edge = false) => {
      let output;
      const req = { url: '/alapi/anilibria-find?shikimoriId=42&names=Test', edge };
      await handle(req, {
        writeHead(status, headers) { output = { status, hit: headers['X-Cache'] }; },
        end(body) { output.body = JSON.parse(body.toString()); },
      });
      assert.equal(output.status, 200);
      return output;
    },
  };
}

test('Обычное отсутствие совпадений и релиз без серий сохраняют прежний ответ', async () => {
  for (const replies of [[[200, []]], [[200, match], [200, { id: 77, episodes: [] }]]]) {
    const f = fixture(replies);
    assert.deepEqual((await f.read()).body, empty);
    assert.equal(f.calls(), replies.length);
  }
});

test('Сбой поиска виден обоим ожидающим клиентам и в кеше зеркала', async () => {
  const f = fixture([[503, {}]]);
  const [a, b] = await Promise.all([f.read(), f.read(true)]);
  const cached = await f.read(true);
  for (const answer of [a, b, cached]) assert.deepEqual(answer.body, { ...empty, upstreamError: true });
  assert.equal(cached.hit, 'HIT');
  assert.equal(f.calls(), 1);
});

test('Сбой загрузки найденного релиза и некорректный ответ поиска не означают отсутствие серий', async () => {
  for (const replies of [[[200, match], [429, {}]], [[200, match], [200, {}]], [[200, {}]]]) {
    const f = fixture(replies);
    assert.deepEqual((await f.read()).body, { ...empty, upstreamError: true });
    assert.equal(f.calls(), replies.length);
  }
});

test('Успех резервного поиска снимает ошибку первого источника', async () => {
  const f = fixture([[503, {}], [200, match], [200, release]], true);
  assert.deepEqual((await f.read()).body, summarizeAnilibriaRelease(release));
  assert.equal(f.calls(), 3);
});
