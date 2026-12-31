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

test('матрица Q2 и регламент инцидентов Q2.4 обязательны в составе документов, дают отказ при отсутствии и участвуют в проверке ссылок', () => {
  const virtualAppRoot = resolve('/ws/q2-fixture/anime-app');
  const matrixPath = resolve(virtualAppRoot, 'docs/Q2_DATA_PROTECTION_MATRIX.md');
  const incidentPath = resolve(virtualAppRoot, 'docs/INCIDENT_RESPONSE_RUNBOOK.md');
  const inventoryPath = resolve(virtualAppRoot, 'docs/PRODUCT_INVENTORY.md');
  const stabilizationPath = resolve(virtualAppRoot, 'docs/STABILIZATION.md');
  const extraSkill = resolve(virtualAppRoot, '.agents/skills/q2-fixture-skill/SKILL.md');
  const appSkills = resolve(virtualAppRoot, '.agents/skills');
  const readDirectory = dir => dir === appSkills
    ? [{ name: 'q2-fixture-skill', isDirectory: () => true }]
    : [];

  // Изолированная модель в памяти: не читает реальные файлы на диске и не переименовывает их.
  const collected = collectEcosystemMarkdownPaths(virtualAppRoot, { checkExists: () => true, readDirectory });
  assert.ok(collected.includes(matrixPath));
  const privacyPath = resolve(virtualAppRoot, 'docs/Q2_PERSONAL_DATA_REVIEW.md');
  const devicePath = resolve(virtualAppRoot, 'docs/Q2_DEVICE_CHECK.md');
  assert.ok(collected.includes(devicePath));
  assert.throws(
    () => collectEcosystemMarkdownPaths(virtualAppRoot, { checkExists: p => p !== devicePath, readDirectory }),
    /Нет обязательного документа.*Q2_DEVICE_CHECK\.md/,
  );
  assert.ok(collected.includes(privacyPath));
  assert.throws(
    () => collectEcosystemMarkdownPaths(virtualAppRoot, { checkExists: p => p !== privacyPath, readDirectory }),
    /Нет обязательного документа.*Q2_PERSONAL_DATA_REVIEW\.md/,
  );
  assert.ok(collected.includes(incidentPath));
  assert.ok(collected.includes(extraSkill));

  // Отрицательный контроль отсутствия именно матрицы Q2 и регламента Q2.4 при наличии остальных документов.
  assert.throws(
    () => collectEcosystemMarkdownPaths(virtualAppRoot, { checkExists: p => p !== matrixPath, readDirectory }),
    /Нет обязательного документа.*Q2_DATA_PROTECTION_MATRIX\.md/,
  );
  assert.throws(
    () => collectEcosystemMarkdownPaths(virtualAppRoot, { checkExists: p => p !== incidentPath, readDirectory }),
    /Нет обязательного документа.*INCIDENT_RESPONSE_RUNBOOK\.md/,
  );

  // Проверка участия матрицы и регламента в разборе ссылок и разделов на полностью изолированной модели в памяти.
  const existing = new Set(collected);
  const docsMap = Object.fromEntries(collected.map(p => [p, '']));
  docsMap[inventoryPath] = '# Карта\n\n## R1\n';
  docsMap[matrixPath] = '# Матрица Q2\n\n<a id="d01"></a>\n\n### D01\n\nСм. [R1](PRODUCT_INVENTORY.md#r1).\n';
  docsMap[incidentPath] = '# Инциденты Q2.4\n\nСм. [матрицу](Q2_DATA_PROTECTION_MATRIX.md#d01).\n';
  docsMap[stabilizationPath] = '# Очередь\n\nСм. [регламент](INCIDENT_RESPONSE_RUNBOOK.md).\n';

  const baseline = inspectDocLinks(docsMap, p => existing.has(p));
  assert.equal(baseline.docFiles, collected.length);
  assert.equal(baseline.docLinks, 3);
  assert.equal(baseline.fragments, 2);
  assert.deepEqual(baseline.errors, []);

  const brokenDocs = {
    ...docsMap,
    [matrixPath]: docsMap[matrixPath]
      + '\nПроверка [битой ссылки](NON_EXISTENT_Q2_MATRIX_TARGET.md) и [битого раздела](PRODUCT_INVENTORY.md#no-such-q2-anchor).\n',
    [incidentPath]: docsMap[incidentPath]
      + '\nПроверка [битой ссылки инцидента](NON_EXISTENT_Q24_TARGET.md).\n',
  };
  const negativeLinks = inspectDocLinks(brokenDocs, p => existing.has(p));
  assert.equal(negativeLinks.errors.length, 3);
  assert.ok(negativeLinks.errors.some(e => e.includes('Q2_DATA_PROTECTION_MATRIX.md') && e.includes('NON_EXISTENT_Q2_MATRIX_TARGET.md')));
  assert.ok(negativeLinks.errors.some(e => e.includes('Q2_DATA_PROTECTION_MATRIX.md') && e.includes('#no-such-q2-anchor')));
  assert.ok(negativeLinks.errors.some(e => e.includes('INCIDENT_RESPONSE_RUNBOOK.md') && e.includes('NON_EXISTENT_Q24_TARGET.md')));
});
