// Межрепозиторная проверка пяти пользовательских текстов без сборки Next и сетевых запросов.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { createLegalHandlers, LEGAL_UPDATED } from '../server/legal-pages.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const web = path.resolve(root, '../anipulse-web');
const webRequire = createRequire(path.join(web, 'package.json'));
const ts = webRequire('typescript');
const { renderToStaticMarkup } = webRequire('react-dom/server');
const legal = {
  operatorName: 'Оператор <QA>', operatorAddress: '', operatorInn: '',
  serverCountry: 'Российская Федерация', contact: 'qa@example.invalid', updated: LEGAL_UPDATED,
};

// Отрисовываем сами страницы и Layout. Подменяем только зависимости Next и поставщика реквизитов.
function renderModule(file, bindings) {
  const fileName = path.join(web, 'src', file);
  const compiled = ts.transpileModule(readFileSync(fileName, 'utf8'), {
    fileName, reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS, esModuleInterop: true,
    },
  });
  assert.equal(compiled.diagnostics.length, 0, file);
  const exports = {};
  runInNewContext(compiled.outputText, {
    exports,
    require(name) {
      if (name === 'react/jsx-runtime') return webRequire(name);
      if (name === 'next/link') return 'a';
      if (name === '@/lib/meta') return { SITE_URL: 'https://example.invalid', pageMeta: x => x };
      if (name === '@/lib/app-meta') return { safeJsonLd: JSON.stringify };
      if (name === '@/lib/legal') return { getLegalInfo: async () => ({ ...legal }) };
      assert.ok(Object.hasOwn(bindings, name), 'Неожиданная зависимость ' + name);
      return bindings[name];
    },
  }, { filename: fileName });
  return exports;
}

const layout = renderModule('components/LegalLayout.tsx', {});
async function webDocument(route) {
  const page = renderModule('app/' + route + '/page.tsx', { '@/components/LegalLayout': layout });
  const html = renderToStaticMarkup(await page.default());
  assert.ok(html.includes('Оператор &lt;QA&gt;') && html.includes('mailto:' + legal.contact), route);
  const body = html.match(/<article\b[^>]*>([\s\S]+?)<\/article>/)?.[1];
  assert.ok(body, route);
  return body;
}

function gatewayDocument(name) {
  const handlers = createLegalHandlers({ loadJson: () => ({ ...legal }) });
  let body;
  handlers[name]({
    writeHead(status, headers) {
      assert.equal(status, 200);
      assert.match(headers['Content-Type'], /^text\/html/);
    },
    end(html) { body = html; },
  });
  assert.ok(body.includes('Оператор &lt;QA&gt;') && body.includes('mailto:' + legal.contact), name);
  return body;
}

const policies = {
  web: await webDocument('privacy'),
  gateway: gatewayDocument('handlePrivacyPage'),
  tv: readFileSync(path.join(root, 'store-assets/yandex-tv/privacy.html'), 'utf8'),
};
const consents = {
  webConsent: await webDocument('personal-data-consent'),
  gatewayConsent: gatewayDocument('handleConsentPage'),
};

const visible = html => html.replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
  .replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

for (const [name, html] of Object.entries({ ...policies, ...consents })) {
  test('Q2-L · ' + name + ' · размещение, получатели, выбор аналитики и подписки', () => {
    const text = visible(html);
    for (const required of [
      /приложение для Android узнает об этом при следующей проверке сеанса через интернет/,
      /На общем устройстве уберите уже показанные уведомления с экрана/,
      /Основная база аккаунтов и истории просмотра находится в России, в Москве/,
      /Резервный узел в Германии .*anipulsetv\.duckdns\.org:8443.*ретранслирует видео/,
      /зашифрованные резервные копии из России и отдельные данные ботов Telegram и VK/,
      /installId.*(?:После входа он может быть связан с аккаунтом|может связываться с аккаунтом после входа)/,
      /Яндекс\.Метрика работает только на сайте и включается после отдельного согласия в этом браузере/,
      /События плеера могут включать идентификатор тайтла и номер серии/,
      /Изменить выбор можно в профиле в разделе «Аналитика и приватность»/,
      /Shikimori указанный вами ник/, /Kodik, AniLibria.*получают IP-адрес/,
      /VK ID или Яндекс OAuth/, /почтовый провайдер/i,
      /не включаем текст обращения, контакты, ник, ID аккаунта, сумму или номер операции/,
      /Самостоятельные подписки сохраняются, если вы не выбрали их удаление/,
    ]) assert.ok(required.test(text), name + ' · ' + required);
    assert.ok(!/узел[^.]{0,100}Нидерланд|без привязки к личности|не хранит персональн|без долговременного хранения базы|полностью удалить аккаунт и связанные данные/i.test(text), name);
    assert.match(text, /Чтобы отозвать согласие на обработку данных, напишите на/);
    assert.ok(html.includes('mailto:'), name);
    assert.doesNotMatch(text, /отозвать согласие, нажать|отозвать согласие или удалить аккаунт/);
    if (name.endsWith('Consent')) assert.ok(html.includes('href="/privacy"'), name);
  });
}

function retention(name, html) {
  const section = html.match(/<h2[^>]*>5\.[^<]+<\/h2>[\s\S]*?<ul[^>]*>([\s\S]*?)<\/ul>/)?.[1];
  assert.ok(section, name);
  return [...section.matchAll(/<li[^>]*>([\s\S]+?)<\/li>/g)].map(entry => visible(entry[1]));
}

test('Q2-L · сроки и границы удаления совпадают у всех трёх политик', () => {
  const expected = retention('web', policies.web);
  for (const [name, html] of Object.entries(policies)) {
    const lines = retention(name, html);
    assert.deepEqual(lines, expected, name);
    const text = lines.join(' ');
    for (const required of [
      /Сроки проверяем ежедневно.*при очередной успешной очистке/,
      /Журнал действий администраторов храним до 30 дней с момента события/,
      /Отчёты об ошибках храним до 90 дней с момента получения\. Через 30 дней удаляем контакт для ответа и связь отчёта с аккаунтом/,
      /Жалобы храним до 1 095 дней с момента создания/,
      /до 180 дней после последней активности.*до 35 дней.*до 120 дней.*плеера — до 35 дней/,
      /статистику обращений без идентификаторов храним не более 12 месяцев/,
      /историю ботов храним до 90 дней.*новых анонсах.*до 180 дней/,
      /\/unsub all/, /Прямую связь операции с удалённым аккаунтом убираем/,
      /При восстановлении учитываем журнал удалений/, /собственные правила хранения/,
    ]) assert.ok(required.test(text), name + ' · ' + required);
    assert.ok(!/2 000 записей|3 лет после|платеж[^.]{0,80}(?:3 год|тр[её]х лет)/i.test(visible(html)), name);
  }
});

test('Q2-L · магазинная версия без предложения оплаты, QR и внешней ссылки на оплату', () => {
  assert.ok(!/ЮMoney|yoomoney|QR|href=["'][^"']*(?:support|donate|pay)/i.test(policies.tv));
  for (const html of [policies.web, policies.gateway]) {
    assert.ok(/на сайте и в прямой версии приложения обрабатывает ЮMoney/.test(visible(html)));
  }
});
