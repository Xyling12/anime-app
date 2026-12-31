'use strict';

const { assertSafeHttpsUrl } = require('./proxy-security');

// Ссылки на поток Kodik приходят как base64 после сдвига Цезаря с неизвестным
// шагом. Раньше шлюз перебирал шаги 1..25 и брал первый результат, в котором
// встречается «//». Мусор после неверного шага тоже иногда содержит «//», и
// клиент получал битую ссылку: у «Фрирен» так ломалась 5-я серия из 28 —
// человек жал на серию и видел ошибку воспроизведения. Теперь результат
// принимается, только если это действительно URL, и проверяется шаг 0.

const URL_RE = /^(?:https?:)?\/\/[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?\/[\x21-\x7e]*$/i;

function shift(src, s) {
  let out = '';
  for (const c of src) {
    const code = c.charCodeAt(0);
    if (code >= 97 && code <= 122) out += String.fromCharCode((code - 97 + s) % 26 + 97);
    else if (code >= 65 && code <= 90) out += String.fromCharCode((code - 65 + s) % 26 + 65);
    else out += c;
  }
  return out;
}

function kodikDecode(src) {
  if (typeof src !== 'string' || !src) return null;
  for (let s = 0; s < 26; s++) {
    let decoded;
    try { decoded = Buffer.from(shift(src, s), 'base64').toString('utf8'); } catch (_) { continue; }
    if (URL_RE.test(decoded)) return decoded;
  }
  return null;
}

// На страницах urlParams и три поля vInfo находятся в разных элементах script.
// Не читаем старые фрагменты разметки внутри HTML-комментариев.
function* playerScripts(page) {
  const html = page.replace(/<!--[\s\S]*?(?:-->|$)/g, ' ');
  const start = /<script\b[^<>]*>/ig;
  const end = /<\/script\s*>/ig;
  if (!/<script\b/i.test(html)) {
    yield html;
    return;
  }
  while (start.exec(html)) {
    end.lastIndex = start.lastIndex;
    const close = end.exec(html);
    if (!close) return;
    yield html.slice(start.lastIndex, close.index);
    start.lastIndex = end.lastIndex;
  }
}

// Пропускаем комментарии и посторонние строки. Принимаем только готовые
// литералы, без исполнения JS и без чтения начала составного выражения.
function readPlayerFields(script, fields) {
  const assignment = /\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|(['"\x60])(?:\\[\s\S]|(?!\1)[^\\])*(?:\1|$)|\b(vInfo\.(?:type|hash|id)|urlParams)\s*=\s*/g;
  const trivia = /\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//y;
  const literal = /'((?:[^'\\\r\n]|\\.)*)'|"((?:[^"\\\r\n]|\\.)*)"|(\d+)/y;
  let match;
  while ((match = assignment.exec(script))) {
    const key = match[2];
    if (!key) continue;
    literal.lastIndex = assignment.lastIndex;
    const val = literal.exec(script);
    if (!val || (val[3] && key !== 'vInfo.id')) continue;
    let pos = literal.lastIndex;
    trivia.lastIndex = pos;
    while (trivia.test(script)) pos = trivia.lastIndex;
    assignment.lastIndex = pos;
    if (pos < script.length && !/^[;,]$/.test(script[pos]) &&
        !(/[a-z_$}]/i.test(script[pos]) && /[\r\n]/.test(script.slice(literal.lastIndex, pos)))) continue;
    const value = val[1] !== undefined ? val[1].replace(/\\'/g, "'") :
      val[2] !== undefined ? JSON.parse(val[0]) : val[3];
    if (!value || fields.has(key) && fields.get(key) !== value) return false;
    fields.set(key, value);
  }
  return true;
}

function parseKodikPlayer(page) {
  const fields = new Map();
  for (const script of playerScripts(page)) {
    if (!readPlayerFields(script, fields)) return null;
  }
  if (fields.size !== 4) return null;
  const params = JSON.parse(fields.get('urlParams'));
  if (!params || Array.isArray(params) || typeof params !== 'object') return null;
  return { type: fields.get('vInfo.type'), hash: fields.get('vInfo.hash'), id: fields.get('vInfo.id'), params };
}

function parseKodikStreams(text) {
  const links = JSON.parse(text.trim())?.links;
  const out = {};
  if (!links || typeof links !== 'object' || Array.isArray(links)) return out;
  for (const [quality, variants] of Object.entries(links)) {
    if (!/^[1-9]\d{1,3}$/.test(quality) || !Array.isArray(variants)) continue;
    for (const item of variants) {
      const src = item?.src;
      if (typeof src !== 'string' || !src || src.length > 16384) continue;
      const raw = /^(?:https?:)?\/\//i.test(src) ? src : kodikDecode(src);
      if (!raw || !/^(?:https:)?\/\/[^/\\\s]+\/[^\s\\]+$/i.test(raw)) continue;
      const url = raw.startsWith('//') ? 'https:' + raw : raw;
      try {
        assertSafeHttpsUrl(url);
      } catch {
        continue;
      }
      out[quality] = url;
      break;
    }
  }
  return out;
}

module.exports = { kodikDecode, shift, parseKodikPlayer, parseKodikStreams };
