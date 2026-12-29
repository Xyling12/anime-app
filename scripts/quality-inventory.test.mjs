import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { inspectDocLinks, inspectInventory, collectEcosystemMarkdownPaths } from './quality-inventory.mjs';

function fixture() {
  const files = {
    app: new Set(['server/main.js', 'server/deploy/a.service', 'server/deploy/b.timer', 'server/tests/a.test.js']),
    web: new Set(['src/app/page.tsx', 'src/app/[id]/route.ts', 'src/app/layout.tsx', 'src/proxy.ts', 'src/app/robots.ts']),
    bot: new Set(['bot/db.py', 'deploy/bot.service', 'deploy/anipulse-vk-post.timer']),
  };
  const doc = [
    '`app:server/main.js`', '`app:server/deploy/a.service`', '`app:server/deploy/b.timer`',
    '`web:src/app/page.tsx`', '`web:src/app/[id]/route.ts`', '`web:src/proxy.ts`', '`web:src/app/robots.ts`',
    '`bot:bot/db.py`', '`bot:deploy/bot.service`', '`bot:deploy/anipulse-vk-post.timer`',
  ].join(' ');
  return { files, doc };
}

test('корневая страница, спецфайлы Web, службы обоих узлов и ссылка на бота', () => {
  const { files, doc } = fixture();
  assert.deepEqual(inspectInventory(doc + ' ' + doc, files), {
    counts: { API: 1, systemd: 2, botSystemd: 2, Web: 2, WebSpecial: 2 },
    references: 10,
    errors: [],
  });
});

test('новые точки входа обнаруживаются во всех пяти обязательных группах', () => {
  const { files, doc } = fixture();
  files.app.add('server/another.mjs').add('server/deploy/test.timer');
  files.bot.add('deploy/new-worker.service');
  files.web.add('src/app/(root)/sub/page.jsx').add('src/app/opengraph-image.tsx');
  const { errors } = inspectInventory(doc, files);
  assert.equal(errors.length, 5);
  assert.ok(errors.every(error => error.startsWith('Пропущен исходник')));
});

test('удалённая ссылка, пустая группа и пропущенный репозиторий не дают успешный результат', () => {
  const { files, doc } = fixture();
  files.web.clear();
  const { errors } = inspectInventory(
    doc.replace('`bot:bot/db.py`', '').replace('`bot:deploy/bot.service`', '').replace('`bot:deploy/anipulse-vk-post.timer`', ''),
    files,
  );
  assert.ok(errors.includes('bot — нет ссылок'));
  assert.ok(errors.includes('Web — пустая группа'));
  assert.ok(errors.includes('WebSpecial — пустая группа'));
  assert.ok(errors.includes('Нет файла в рабочем дереве — web:src/app/[id]/route.ts'));
});

test('проверка относительных и межрепозиторных ссылок учитывает якоря, игнорирует код-блоки и ловит битые пути', () => {
  const appDocs = resolve('/ws/anime-app/docs');
  const botSkill = resolve('/ws/AnimuPuls_TG/.agents/skills/anipulse-tg-ops/SKILL.md');
  const docA = resolve(appDocs, 'QUALITY_PLAN.md');
  const docB = resolve(appDocs, 'PRODUCT_INVENTORY.md');
  const existing = new Set([docA, docB, resolve('/ws/anime-app/AGENTS.md')]);
  const docs = {
    [docB]: '# R1\n\n## Top',
    [docA]: [
      '# Section',
      'Смотри [карту](PRODUCT_INVENTORY.md#r1) и [правила](../AGENTS.md).',
      'Внешний [сайт](https://anipulsetv.ru), [почта](mailto:test@example.org) и [якорь](#section) не проверяются.',
      'Пример в инлайн-коде `[пример](missing-inline.md)` не является ссылкой.',
      '```md\n[игнор](missing-in-code.md)\n```',
      'Сломанная [ссылка](NON_EXISTENT.md).',
    ].join('\n'),
    [botSkill]: [
      'Верная межрепозиторная [карта](../../../../anime-app/docs/PRODUCT_INVENTORY.md#top).',
      'Неверная на один уровень [ошибка](../../../anime-app/docs/PRODUCT_INVENTORY.md).',
    ].join('\n'),
  };
  const res = inspectDocLinks(docs, (p) => existing.has(p));
  assert.equal(res.docFiles, 3);
  assert.equal(res.fragments, 3);
  assert.equal(res.docLinks, 5);
  assert.equal(res.errors.length, 2);
  assert.ok(res.errors.some((e) => e.includes('NON_EXISTENT.md')));
  assert.ok(res.errors.some((e) => e.includes('../../../anime-app/docs/PRODUCT_INVENTORY.md')));
});

test('подписи с кодом, таблицы, повторяющиеся заголовки и отсутствующие разделы', () => {
  const docs = {
    'a.md': [
      '# Обзор Q1', '# Обзор Q1', '[копия](#обзор-q1-1)', '[ошибка](#нет)',
      '| Файл |', '|---|', '| [`путь`](b.md#правила) |', '| [`нет`](missing.md) |',
      '[`раздел`](b.md#пусто)', '[текст][ref]', '', '[ref]: b.md#extra',
      '~~~', '[код](absent.md)', '~~~', '`[код](skipped.md)`',
    ].join('\n'),
    'b.md': '# Правила\n\n<a id="extra"></a>',
  };
  const res = inspectDocLinks(docs, p => p === resolve('b.md'));
  assert.equal(res.docLinks, 4);
  assert.equal(res.fragments, 5);
  assert.equal(res.errors.length, 3);
  for (const part of ['missing.md', '#нет', 'b.md#пусто']) assert.ok(res.errors.some(e => e.includes(part)));
});

test('отсутствие обязательного документа останавливает проверку', () => {
  assert.throws(() => collectEcosystemMarkdownPaths(resolve('no-such-q1-workspace')), /Нет обязательного/);
});
