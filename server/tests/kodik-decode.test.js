'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { kodikDecode, shift, parseKodikPlayer } = require('../kodik-decode');

test('Kodik: игнорируем комментарии, строки и продолжения выражений в данных плеера', () => {
  const head = "urlParams='{}';vInfo.type='t';vInfo.hash='h';";
  const page = head + "vInfo.id='123'";
  assert.equal(parseKodikPlayer('<!-- <script>' + page + ';</script> -->'), null);
  assert.equal(parseKodikPlayer('/* ' + page + '; */'), null);
  assert.equal(parseKodikPlayer('const text = "' + page + ';"'), null);
  assert.equal(parseKodikPlayer(page + " // comment\n").id, '123');
  assert.equal(parseKodikPlayer(page + "; /* vInfo.id='0'; */").id, '123');
  assert.equal(parseKodikPlayer(page + "\n+ '45';"), null);
  assert.equal(parseKodikPlayer(page + " // comment\n+ '45';"), null);
  assert.equal(parseKodikPlayer(head + 'vInfo.id=123 /* x */ + 5;'), null);
  assert.equal(parseKodikPlayer('<script>' + page + '</script>').id, '123');
});

test('Kodik: длинный пробел не превращает выражение в готовый идентификатор', () => {
  const page = "urlParams='{}';vInfo.type='t';vInfo.hash='h';vInfo.id=123" + ' '.repeat(80);
  assert.equal(parseKodikPlayer(page + ';').id, '123');
  assert.equal(parseKodikPlayer(page + '+ suffix;'), null);
});

const URL = '//cloud.solodcdn.com/useruploads/5bb9bc73-c81/abc:2026100420/720.mp4:hls:manifest.m3u8';

function encode(url, s) {
  // Обратный сдвиг: kodikDecode сдвигает на s вперёд, значит кодируем на 26 - s.
  return shift(Buffer.from(url).toString('base64'), (26 - s) % 26);
}

test('decodes a stream link for every Caesar shift, including zero', () => {
  for (let s = 0; s < 26; s++) assert.equal(kodikDecode(encode(URL, s)), URL, `shift ${s}`);
});

test('never returns non-URL garbage, even if it contains //', () => {
  const garbage = Buffer.from('b_p\u0001?u0//ÿf i"101').toString('base64');
  assert.equal(kodikDecode(garbage), null);
  assert.equal(kodikDecode(''), null);
  assert.equal(kodikDecode(null), null);
});
