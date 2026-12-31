// Локальная вычитка текстов. Ответы сервера, учётные записи и рабочий legal.json не нужны.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { consents, gatewayInfo, legal, policies, terms } from './q2-legal-fixture.mjs';

const defaults = gatewayInfo();
const groups = [
  ['Согласие на обработку данных', [consents.webConsent, consents.gatewayConsent]],
  ['Политика конфиденциальности', [policies.web, policies.gateway, policies.tv]],
  ['Пользовательское соглашение', [terms.webTerms, terms.gatewayTerms, terms.tvTerms]],
];
const channels = ['Сайт', 'Шлюз', 'Яндекс ТВ'];

function documentBody(html) {
  const body = html.match(/<body>([\s\S]*?)<\/body>/i)?.[1] ?? html;
  // Сохраняем структуру, удаляем атрибуты, ссылки и реквизиты до записи файла.
  const clean = body.replace(/<\/?([a-z0-9]+)\b[^>]*>/gi, (tag, name) => {
    assert.ok(/^(h1|h2|section|div|p|b|strong|code|a|ul|li)$/.test(name));
    if (name === 'a') return '';
    return '<' + (tag.startsWith('</') ? '/' : '') + (name.startsWith('h') ? 'h3' : name) + '>';
  }).replaceAll(defaults.operatorName, '[оператор]').replaceAll('Оператор &lt;QA&gt;', '[оператор]')
    .replaceAll(defaults.contact, '[почта оператора]').replaceAll(legal.contact, '[почта оператора]');
  assert.ok(clean.includes('[оператор]') && clean.includes('[почта оператора]'));
  // Не допускаем маскировку контактов числовыми или именованными HTML-сущностями.
  assert.ok(!/&#|&(?!(?:amp|lt|gt|quot|apos|nbsp);)[a-z]+;/i.test(clean));
  const visible = clean.replace(/<[^>]*>/g, '').replace(/&nbsp;|\s/g, '');
  assert.ok(!/[\w.+-]+@[\w.-]+|\d{10}/.test(visible));
  assert.ok(!visible.includes(defaults.operatorName.replace(/\s/g, '')));
  assert.ok(!/<[^>]*\s[^>]*>/.test(clean));
  return clean;
}

const menu = [];
const articles = [];
for (const [title, pages] of groups) {
  const links = [];
  for (const [index, html] of pages.entries()) {
    const id = 'doc-' + (articles.length + 1);
    links.push(`<a href="#${id}">${channels[index]}</a>`);
    articles.push(`<article id="${id}"><a href="#top">К списку ↑</a>
      <h2>${title} · ${channels[index]}</h2>${documentBody(html)}</article>`);
  }
  menu.push(`<li><b>${title}</b><div>${links.join(' · ')}</div></li>`);
}

const output = `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AniPulse · Сверка документов Q2</title>
<style>
body{margin:auto;max-width:48rem;padding:2rem 5%;font:17px/1.6 system-ui;color:#162739;background:#f7f9fc;overflow-wrap:anywhere}
h1,h2,h3{line-height:1.24}h1{font-size:2rem}h2{font-size:1.5rem}h3{font-size:1.15rem;margin-top:1.7em}
nav,article{background:white;border:1px solid #dfe6ee;border-radius:1rem;margin:1.4rem 0;padding:1.4rem}
nav ul{margin:0;padding:0;list-style:none}li+li{margin-top:.7rem}a{color:#145aa8;text-underline-offset:.2em}
article:target{border-color:#145aa8}code{font-size:.92em}strong{color:#135f62}
@media print{body{font-size:11pt;padding:0;background:white}article{break-before:page;border:0;padding:0}article>a{display:none}h2,h3{break-after:avoid}}
</style></head><body id="top">
<strong>AniPulse · Q2 · Локальный проект для согласования</strong>
<h1>Какие документы видит пользователь</h1>
<p>Тексты получены из локального кода. Реквизиты скрыты, переходы на внешние страницы отключены.
Оформление упрощено. Опубликованные экземпляры нужно сверить отдельно.</p>
<p>Общая дата на страницах — <b>${defaults.updated}</b>. При локальной проверке 31 декабря 2026 года шлюз записывал
<b>2026-07-22</b> для обоих подтверждений. Эта запись сама по себе не определяет показанный текст.</p>
<nav><ul>${menu.join('')}</ul></nav>
<h2>Что решить перед публикацией</h2>
<ol><li>Сопоставить две отметки с конкретными редакциями соглашения и согласия. Определить дату вступления и порядок для старых клиентов и записей без версии.</li>
<li>Сверить состав данных, получателей, размещение, сроки, работу мини-чата, отзыв согласия и удаление аккаунта. Проверить отличия редакций по каналам.</li>
<li>Проверить реальные реквизиты отдельно и назначить ответственного за обращения. Проверить доставку тестового обращения.</li></ol>
${articles.join('\n')}</body></html>`;
const dir = new URL('../qa-report/', import.meta.url);
mkdirSync(dir, { recursive: true });
writeFileSync(new URL('q2-legal-review.html', dir), output);
console.log('qa-report/q2-legal-review.html · документов ' + articles.length);
