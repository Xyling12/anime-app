// Проверяем документы после рендера, без сборки Next и сетевых запросов.
import assert from 'node:assert/strict';
import test from 'node:test';
import { consents, gatewayInfo, gatewayPage, legal, policies, terms, webPage, webSource } from './q2-legal-fixture.mjs';

const pairs = [['privacy', 'handlePrivacyPage'], ['personal-data-consent', 'handleConsentPage']];
const allPages = [...pairs, ['terms', 'handleTermsPage']];

test('Q2-L · при сбое API сайт берёт те же реквизиты и дату, что шлюз и Яндекс ТВ', async () => {
  const info = gatewayInfo();
  const source = webSource(() => new Response(null, { status: 503 }));
  const fallback = await source.getLegalInfo();
  for (const key of Object.keys(info)) assert.ok(info[key] === fallback[key], key);
  for (const html of [policies.tv, terms.tvTerms, ...await Promise.all(allPages.map(([route]) => webPage(route, source)))]) {
    assert.ok(html.includes(info.updated));
    assert.ok(html.includes('mailto:' + info.contact));
    assert.ok(html.includes(info.operatorName));
  }
});

test('Q2-L · пустые и повреждённые реквизиты не прерывают вывод документов', () => {
  const defaults = gatewayInfo();
  assert.equal(gatewayInfo({ operatorInn: 1234567890 }).operatorInn, '1234567890');
  for (const cfg of [null, {}, { operatorName: '  ', serverCountry: ' ', contact: '  ' },
    { operatorName: {}, operatorInn: [], contact: true, serverCountry: [], operatorAddress: {} }]) {
    const info = gatewayInfo(cfg);
    for (const key of Object.keys(defaults)) assert.ok(info[key] === defaults[key], key);
    for (const [, name] of allPages) {
      const html = gatewayPage(name, cfg);
      assert.ok(html.includes('mailto:' + defaults.contact) && html.includes(defaults.operatorName), name);
      assert.ok(!html.includes('[object Object]') && !html.includes('НЕ ЗАПОЛНЕНО'), name);
    }
  }
});

test('Q2-L · ИНН и адрес показываются независимо, пробелы не ломают ссылку для отзыва', async () => {
  for (const [operatorAddress, operatorInn] of [['  НЕ ЗАПОЛНЕНО ', ' 1234567890 '], [' <QA-адрес> ', '']]) {
    const cfg = { ...legal, operatorAddress, operatorInn, contact: ' ' + legal.contact + ' ', extra: 'unexpected' };
    const info = gatewayInfo(cfg);
    assert.ok(!Object.hasOwn(info, 'extra'));
    assert.equal(info.operatorAddress, operatorInn ? '' : '<QA-адрес>');
    assert.equal(info.operatorInn, operatorInn.trim());
    assert.equal(info.contact, legal.contact);
    for (const [route, name] of pairs) {
      const html = await webPage(route, webSource(() => Response.json(info)));
      for (const page of [html, gatewayPage(name, cfg)]) {
        assert.ok(page.includes('mailto:' + legal.contact + '"'), name);
        assert.equal(page.includes('1234567890'), !!operatorInn, name);
        assert.equal(page.includes('&lt;QA-адрес&gt;'), !operatorInn, name);
        assert.ok(!page.includes('НЕ ЗАПОЛНЕНО'), name);
      }
    }
  }
});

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
    if (name.endsWith('Consent')) {
      assert.ok(html.includes('href="/privacy"'), name);
      assert.ok(/мини-чата комнат «Смотреть вместе».*в памяти на время жизни комнаты/.test(text), name);
    }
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
