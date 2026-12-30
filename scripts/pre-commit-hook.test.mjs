// Автономные регрессионные тесты локального хука .githooks/pre-commit в anime-app.
// Все временные репозитории создаются внутри единственного каталога прогона в qa-report/
// и гарантированно удаляются после завершения (в том числе при ошибке).
// Рабочий индекс проекта не затрагивается; все маркеры синтетические и собираются в рантайме.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(import.meta.url);
const appRoot = resolve(dirname(scriptPath), '..');
const targetRepoRoot = resolve(process.env.ANIPULSE_HOOK_REPO || appRoot);
const hookDir = resolve(targetRepoRoot, '.githooks');
const hookFile = join(hookDir, 'pre-commit');
const reportsRoot = join(appRoot, 'qa-report');

let runDir = null;
let caseSeq = 0;

function ensureRunDir() {
  if (!runDir) {
    mkdirSync(reportsRoot, { recursive: true });
    runDir = mkdtempSync(join(reportsRoot, 'q2-h1-precommit-'));
  }
  return runDir;
}

function cleanupRunDir() {
  if (runDir) {
    const dirToRemove = runDir;
    runDir = null;
    rmSync(dirToRemove, { recursive: true, force: true });
  }
}

after(cleanupRunDir);
process.on('exit', cleanupRunDir);

function isolatedGitEnv() {
  const env = { ...process.env };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) {
    delete env[key];
  }
  return env;
}

function toPosixPath(p) {
  return p.replace(/\\/g, '/');
}

function gitRun(cwd, args) {
  return spawnSync('git', args, {
    cwd,
    env: isolatedGitEnv(),
    encoding: 'utf8',
    windowsHide: true,
  });
}

function gitMust(cwd, args) {
  const res = gitRun(cwd, args);
  assert.equal(res.status, 0, `git ${args.join(' ')} завершился с кодом ${res.status}`);
  return (res.stdout || '').trim();
}

function writeRepoFile(repoDir, relPath, content) {
  const full = join(repoDir, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
  return full;
}

function withTempRepo(fn) {
  const parent = ensureRunDir();
  const repoDir = join(parent, `case-${++caseSeq}`);
  mkdirSync(repoDir, { recursive: true });
  try {
    gitMust(repoDir, ['init', '-q']);
    gitMust(repoDir, ['config', 'user.name', 'Synthetic QA']);
    gitMust(repoDir, ['config', 'user.email', 'qa@example.invalid']);
    gitMust(repoDir, ['config', 'commit.gpgsign', 'false']);
    gitMust(repoDir, ['config', 'core.autocrlf', 'false']);
    gitMust(repoDir, ['config', 'core.hooksPath', toPosixPath(hookDir)]);
    return fn(repoDir);
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
}

function commitWithHook(repoDir, message = 'synthetic commit') {
  const res = gitRun(repoDir, ['commit', '--no-gpg-sign', '-m', message]);
  return {
    status: res.status,
    output: `${res.stdout || ''}\n${res.stderr || ''}`,
  };
}

function extractCategories(output) {
  return [...output.matchAll(/^\s+\[([^\]]+)\]\s*$/gm)].map(m => m[1]);
}

function resolvePosixSh() {
  if (process.platform !== 'win32') return 'sh';
  const gitExe = execFileSync('where', ['git'], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/)[0].trim();
  return resolve(dirname(gitExe), '..', 'bin', 'sh.exe');
}

// Синтетические маркеры для всех 26 категорий содержимого .githooks/pre-commit (28 кейсов).
// Собираются из фрагментов в рантайме, чтобы сам тест не содержал литеральных секретов
// и проходил через pre-commit без маркерных исключений и --no-verify.
function buildSyntheticMarkers() {
  const hex32 = '0123456789abcdef'.repeat(2);
  const alnum24 = 'AbCdEf0123456789GhIjKlMn';
  const tgSynthetic = ['123456789', ':AA', '0123456789abcdefghijklmnopqrstuv'].join('');
  return [
    {
      label: 'приватный ключ',
      val: ['-----BEGIN ', 'RSA PRIVATE KEY-----'].join(''),
      line: v => `${v}\n`,
    },
    {
      label: 'AWS access key',
      val: ['AK', 'IA', '0123456789ABCDEF'].join(''),
      line: v => `const k = "${v}";\n`,
    },
    {
      label: 'Google AI / Maps key',
      val: ['AI', 'za', '0123456789abcdefghijklmnopqrstuvwxy'].join(''),
      line: v => `MAPS_KEY=${v}\n`,
    },
    {
      label: 'Yandex Cloud key',
      val: ['YCA', 'J', '0123456789abcdefghij12'].join(''),
      line: v => `const cfg = "${v}";\n`,
    },
    {
      label: 'Yandex Cloud key',
      val: ['AQV', 'N', '0123456789abcdefghij12'].join(''),
      line: v => `CLOUD_KEY=${v}\n`,
    },
    {
      label: 'Google service account',
      val: ['service', '_account'].join(''),
      line: v => `{${['"ty', 'pe": '].join('')}"${v}"}\n`,
    },
    {
      label: 'GitHub token',
      val: ['gh', 'p_', alnum24].join(''),
      line: v => `AUTH=${v}\n`,
    },
    {
      label: 'GitLab token',
      val: ['gl', 'pat-', alnum24].join(''),
      line: v => `GL=${v}\n`,
    },
    {
      label: 'npm token',
      val: ['np', 'm_', 'a1b2c3d4e5f6'.repeat(3)].join(''),
      line: v => `NPM=${v}\n`,
    },
    {
      label: 'Slack token',
      val: ['xo', 'xb-', '1234567890-abcdef'].join(''),
      line: v => `SLACK=${v}\n`,
    },
    {
      label: 'Telegram bot token',
      val: tgSynthetic,
      line: v => `TG=${v}\n`,
    },
    {
      label: 'Telegram bot token',
      val: tgSynthetic,
      line: v => `URL=${['ht', 'tps://api.telegram.org/bot'].join('')}${v}/sendMessage\n`,
    },
    {
      label: 'VK access token',
      val: ['vk1', '.a.', '0123456789abcdef'.repeat(4)].join(''),
      line: v => `VK=${v}\n`,
    },
    {
      label: 'Discord bot token',
      val: [['M', 'TIzNDU2Nzg5MDEyMzQ1Njc4O'].join(''), 'AbCdEf', '0123456789abcdef0123456789a'].join('.'),
      line: v => `DC=${v}\n`,
    },
    {
      label: 'OpenAI API key',
      val: ['sk', '-proj-', alnum24].join(''),
      line: v => `AI=${v}\n`,
    },
    {
      label: 'Anthropic Claude key',
      val: ['sk', '-ant-', alnum24].join(''),
      line: v => `CLAUDE=${v}\n`,
    },
    {
      label: 'Stripe secret key',
      val: ['sk', '_live_', alnum24].join(''),
      line: v => `STRIPE=${v}\n`,
    },
    {
      label: 'SendGrid API key',
      val: ['SG', '.', 'a'.repeat(22), '.', 'b'.repeat(22)].join(''),
      line: v => `MAIL=${v}\n`,
    },
    {
      label: 'Twilio account SID',
      val: ['AC', hex32].join(''),
      line: v => `SID="${v}"\n`,
    },
    {
      label: 'Mailgun API key',
      val: ['key', '-', hex32].join(''),
      line: v => `MG=${v}\n`,
    },
    {
      label: 'YooKassa / Robokassa',
      val: 'synthpaysecret1',
      line: v => `${['shop', '_id'].join('')}=123456; ${['sec', 'ret'].join('')}=${v}\n`,
    },
    {
      label: 'JWT токен в коде',
      val: [['eyJ', 'hbGciOiJIUzI1NiJ9'].join(''), ['eyJ', 'zdWIiOiJzeW50aCJ9'].join(''), 'abcdefghijklm01234'].join('.'),
      line: v => `Bearer ${v}\n`,
    },
    {
      label: 'пароль/секрет в коде',
      val: ['synth', '_val_', '0123456789'].join(''),
      line: v => `${['api', '_key'].join('')} = "${v}"\n`,
    },
    {
      label: 'строка подключения',
      val: 'synthpass99',
      line: v => `${['post', 'gres://'].join('')}synthuser:${v}@db.example.invalid/app\n`,
    },
    {
      label: 'учётные данные в URL',
      val: 'synthpwd7',
      line: v => `${['ht', 'tps://'].join('')}synthuser:${v}@host.example.invalid/api\n`,
    },
    {
      label: 'SSH-пароль в тексте',
      val: 'synthssh99',
      line: v => `${['s', 'sh ', 'Пароль: '].join('')}${v}\n`,
    },
    {
      label: 'пароль в .properties',
      val: 'synthprop1',
      line: v => `${['store', 'Password'].join('')}=${v}\n`,
    },
    {
      label: 'приватный ключ в одну строку',
      val: ['BEG', 'IN RSA ', 'PRIVATE KEY'].join(''),
      line: v => `inlineHeader=${v}\n`,
    },
  ];
}

test('хук pre-commit хранит LF, shebang, исполняемый режим в POSIX sh и не содержит исключений для Kotlin-файла или имени теста', () => {
  const raw = readFileSync(hookFile);
  assert.equal(raw.includes(0x0d), false, 'в .githooks/pre-commit не должно быть CRLF');
  const text = raw.toString('utf8');
  assert.ok(text.startsWith('#!/bin/sh\n'), 'хук должен начинаться с #!/bin/sh и LF');
  assert.ok(text.endsWith('\n'), 'хук должен завершаться LF');

  // Проверяем, что причина устранена на уровне правил, а не исключением файла/имени/каталога.
  assert.equal(text.includes('TvStabilityAuditTest'), false);
  assert.equal(text.includes('selectEglConfigSafely'), false);

  const sh = resolvePosixSh();
  const execCheck = spawnSync(sh, ['-c', 'test -x "$1"', '--', toPosixPath(hookFile)], {
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(execCheck.status, 0, 'хук должен быть исполняемым в POSIX sh');
});

test('обычный Kotlin-код (включая TvStabilityAuditTest.kt и границу верхнего регистра), шаблоны, допустимые исключения и сам файл теста принимаются', () => {
  withTempRepo(repoDir => {
    const allowTag = ['git', 'leaks:allow'].join('');
    const allowedSynthetic = ['YCA', 'J', '0123456789abcdefghij12'].join('');
    const ktContent = [
      'package synthetic.tv',
      '',
      'class SampleTvAuditTest {',
      '    fun selectEglConfigSafelyCatchesMissingConfigAndDriverExceptions() {',
      '        val ycaConfigHelperVeryLongIdentifier = 1',
      '        val testYCAHandlerForLegacyConfigMode = 2',
      '        val aqvnLikeCamelCaseHelperMethodName = 3',
      '        val akiaLowercaseIdentifier1234567890 = 4',
      '        val sha256Digest = "9b71d224bd62f3785d96d46ad3ea3d73319bfbc2890caadae2dff72519673ca7"',
      '        val eyjPrefixLowercase = "eyj1234567890.eyj1234567890.1234567890"',
      `        val fixture = "${allowedSynthetic}" // ${allowTag}`,
      '    }',
      '}',
      '',
    ].join('\n');

    const lockfileSnippet = [
      'packages:',
      `  pkg-a@1.0.0: { resolution: { integrity: sha512-${'YCAJ0123456789abcdefghij'.repeat(3)}== } }`,
      `  pkg-b@1.0.0: { resolution: { integrity: sha1-${'AQVN0123456789abcdefghij'.repeat(2)}= } }`,
      '',
    ].join('\n');

    writeRepoFile(repoDir, 'app/src/test/SampleTvAuditTest.kt', ktContent);
    writeRepoFile(repoDir, 'sample-lock.yaml', lockfileSnippet);
    writeRepoFile(repoDir, '.env.example', 'PUBLIC_ORIGIN=https://example.invalid\n');
    writeRepoFile(repoDir, 'keystore.properties.example', '# placeholder only\n');
    writeRepoFile(repoDir, 'sync.json.sample', '{"sample":true}\n');
    writeRepoFile(repoDir, 'scripts/pre-commit-hook.test.mjs', readFileSync(scriptPath, 'utf8'));

    gitMust(repoDir, ['add', '.']);
    const res = commitWithHook(repoDir, 'allow clean kotlin, allowlist and templates');
    assert.equal(res.status, 0, `чистый Kotlin-код и тест заблокированы категориями: ${extractCategories(res.output).join(', ')}`);
    assert.match(gitMust(repoDir, ['rev-parse', '--verify', 'HEAD']), /^[0-9a-f]{40}$/);
  });
});

test('синтетические маркеры всех 26 категорий содержимого блокируются без вывода совпавших значений', () => {
  const markers = buildSyntheticMarkers();
  const uniqueCategories = new Set(markers.map(m => m.label));
  assert.equal(uniqueCategories.size, 26, 'набор синтетических фикстур должен покрывать все 26 категорий содержимого');

  withTempRepo(repoDir => {
    writeRepoFile(repoDir, 'README.md', 'synthetic baseline\n');
    gitMust(repoDir, ['add', 'README.md']);
    assert.equal(commitWithHook(repoDir, 'init').status, 0);
    const baseHead = gitMust(repoDir, ['rev-parse', 'HEAD']);

    // 1) Единый прогон всех 28 синтетических фикстур (все 26 категорий) через настоящий git commit.
    writeRepoFile(repoDir, 'src/all-markers.txt', markers.map(item => item.line(item.val)).join(''));
    gitMust(repoDir, ['add', 'src/all-markers.txt']);
    const allRes = commitWithHook(repoDir, 'block all 26 categories');
    assert.equal(allRes.status, 1, 'ожидалась блокировка всех 26 категорий');
    for (const item of markers) {
      assert.ok(allRes.output.includes(`[${item.label}]`), `вывод должен содержать категорию [${item.label}]`);
      assert.equal(allRes.output.includes(item.val), false, `вывод хука не должен раскрывать совпавшее значение (${item.label})`);
    }
    assert.equal(gitMust(repoDir, ['rev-parse', 'HEAD']), baseHead);
    gitMust(repoDir, ['rm', '-q', '--cached', 'src/all-markers.txt']);
    rmSync(join(repoDir, 'src/all-markers.txt'), { force: true });

    // 2) Индивидуальная проверка ключевых изменённых правил (YCA, AQVN, Telegram standalone + URL /bot,
    // Discord, кириллический SSH-пароль и однострочный приватный ключ без дефисов).
    const soloIndices = [3, 4, 10, 11, 13, 25, 27];
    for (const idx of soloIndices) {
      const item = markers[idx];
      writeRepoFile(repoDir, 'src/solo.txt', item.line(item.val));
      gitMust(repoDir, ['add', 'src/solo.txt']);
      const res = commitWithHook(repoDir, `solo ${item.label}`);
      assert.equal(res.status, 1, `одиночный кейс [${item.label}] обязан блокироваться`);
      assert.ok(res.output.includes(`[${item.label}]`), `одиночный вывод должен содержать [${item.label}]`);
      assert.equal(res.output.includes(item.val), false, `одиночный вывод не должен раскрывать значение (${item.label})`);
    }
    assert.equal(gitMust(repoDir, ['rev-parse', 'HEAD']), baseHead);
  });
});

test('запрещённые файлы, служебные данные anime-app, кириллические пути и переименование с маркером блокируются', () => {
  const forbiddenPaths = [
    'tg-bridge-secret',
    'server/data/account-deletions.jsonl',
    'server/data/tg-revocations.json',
    'data/.gateway-flush.token',
    'data/registration-paused.flag',
    'backups/anipulse-backup-2026-12-29_03-40-00.json.gz.enc',
    'data/sync.json',
    'data/donations.json',
    'каталог/данные/donations.json',
    'data/admin-audit.jsonl.1',
    'data/oauth-state.json',
    'data/revoked-tokens.json',
    '.env',
    '.env.local',
    'SECRETS.local.md',
    'SECURITY_AUDIT_2026-12-29.md',
    'users.json',
    'oauth.json',
    'smtp.json',
    'auth-secret',
    'keystore.properties',
    'local.properties',
    'backup.key',
    'token.dpapi',
    '.claude/settings.json',
  ];

  withTempRepo(repoDir => {
    writeRepoFile(repoDir, 'README.md', 'synthetic baseline\n');
    gitMust(repoDir, ['add', 'README.md']);
    assert.equal(commitWithHook(repoDir, 'init').status, 0);
    const baseHead = gitMust(repoDir, ['rev-parse', 'HEAD']);

    // Все 25 запрещённых путей проверяются одним настоящим git commit:
    // хук обязан перечислить в отчёте КАЖДЫЙ из 25 путей (включая кириллический).
    for (const relPath of forbiddenPaths) {
      writeRepoFile(repoDir, relPath, 'synthetic placeholder\n');
    }
    gitMust(repoDir, ['add', '-f', '--', ...forbiddenPaths]);
    const res = commitWithHook(repoDir, 'block all forbidden paths');
    assert.equal(res.status, 1, 'запрещённые пути должны блокироваться');
    assert.ok(res.output.includes('[запрещённый файл в индексе]'));
    for (const relPath of forbiddenPaths) {
      assert.ok(res.output.includes(relPath), `отчёт хука должен явно указать запрещённый путь ${relPath}`);
    }
    assert.equal(gitMust(repoDir, ['rev-parse', 'HEAD']), baseHead);
  });

  // Переименование (R) с добавлением синтетического маркера.
  withTempRepo(repoDir => {
    writeRepoFile(repoDir, 'notes/old.txt', 'clean initial line\n');
    gitMust(repoDir, ['add', 'notes/old.txt']);
    assert.equal(commitWithHook(repoDir, 'initial').status, 0);

    gitMust(repoDir, ['mv', 'notes/old.txt', 'notes/renamed.txt']);
    const marker = ['YCA', 'J', '0123456789abcdefghij12'].join('');
    writeRepoFile(repoDir, 'notes/renamed.txt', `clean initial line\nval x = "${marker}"\n`);
    gitMust(repoDir, ['add', 'notes/renamed.txt']);

    const res = commitWithHook(repoDir, 'rename with marker');
    assert.equal(res.status, 1, 'переименование с добавленным маркером должно блокироваться');
    assert.ok(res.output.includes('[Yandex Cloud key]'));
    assert.equal(res.output.includes(marker), false);
  });
});

test('смешанный набор допустимых и запрещённых изменений блокируется до снятия запрещённой части с индекса', () => {
  // 1) Допустимый Kotlin + синтетический маркер в другом файле.
  withTempRepo(repoDir => {
    writeRepoFile(repoDir, 'README.md', 'baseline\n');
    gitMust(repoDir, ['add', 'README.md']);
    assert.equal(commitWithHook(repoDir, 'init').status, 0);

    const marker = ['AQV', 'N', '0123456789abcdefghij12'].join('');
    writeRepoFile(repoDir, 'Sample.kt', 'fun selectEglConfigSafelyCatchesMissingConfigAndDriverExceptions() {}\n');
    writeRepoFile(repoDir, 'bad.txt', `KEY=${marker}\n`);
    gitMust(repoDir, ['add', 'Sample.kt', 'bad.txt']);

    const blocked = commitWithHook(repoDir, 'mixed marker');
    assert.equal(blocked.status, 1);
    assert.ok(blocked.output.includes('[Yandex Cloud key]'));
    assert.equal(blocked.output.includes(marker), false);

    gitMust(repoDir, ['restore', '--staged', 'bad.txt']);
    const allowed = commitWithHook(repoDir, 'clean after unstage');
    assert.equal(allowed.status, 0);
  });

  // 2) Допустимый Kotlin + запрещённый служебный файл.
  withTempRepo(repoDir => {
    writeRepoFile(repoDir, 'README.md', 'baseline\n');
    gitMust(repoDir, ['add', 'README.md']);
    assert.equal(commitWithHook(repoDir, 'init').status, 0);

    writeRepoFile(repoDir, 'Sample.kt', 'fun selectEglConfigSafelyCatchesMissingConfigAndDriverExceptions() {}\n');
    writeRepoFile(repoDir, 'data/account-deletions.jsonl', '{"synthetic":true}\n');
    gitMust(repoDir, ['add', 'Sample.kt', 'data/account-deletions.jsonl']);

    const blocked = commitWithHook(repoDir, 'mixed forbidden file');
    assert.equal(blocked.status, 1);
    assert.ok(blocked.output.includes('[запрещённый файл в индексе]'));

    gitMust(repoDir, ['restore', '--staged', 'data/account-deletions.jsonl']);
    const allowed = commitWithHook(repoDir, 'clean kotlin only');
    assert.equal(allowed.status, 0);
  });
});

test('проверяются строго подготовленные (staged) изменения индекса, а не рабочее дерево, включая крупные бинарники', () => {
  withTempRepo(repoDir => {
    writeRepoFile(repoDir, 'tracked.txt', 'baseline\n');
    gitMust(repoDir, ['add', 'tracked.txt']);
    assert.equal(commitWithHook(repoDir, 'init').status, 0);

    const marker = ['YCA', 'J', '0123456789abcdefghij12'].join('');

    // Неподготовленный секрет в рабочем дереве и неотслеживаемые запрещённые файлы
    // не должны мешать чистому подготовленному коммиту.
    writeRepoFile(repoDir, 'tracked.txt', `baseline\nKEY=${marker}\n`);
    writeRepoFile(repoDir, '.env', 'SYNTH=1\n');
    writeRepoFile(repoDir, 'data/donations.json', '{}\n');
    writeRepoFile(repoDir, 'Clean.kt', 'fun selectEglConfigSafelyCatchesMissingConfigAndDriverExceptions() {}\n');
    gitMust(repoDir, ['add', 'Clean.kt']);

    const headBefore = gitMust(repoDir, ['rev-parse', 'HEAD']);
    const cleanCommit = commitWithHook(repoDir, 'stage only clean file');
    assert.equal(cleanCommit.status, 0, 'неподготовленные файлы рабочего дерева не должны блокировать чистый индекс');
    const headAfterClean = gitMust(repoDir, ['rev-parse', 'HEAD']);
    assert.notEqual(headAfterClean, headBefore);

    // После добавления tracked.txt в индекс коммит обязан остановиться.
    gitMust(repoDir, ['add', 'tracked.txt']);
    const stagedBad = commitWithHook(repoDir, 'stage bad file');
    assert.equal(stagedBad.status, 1);
    assert.ok(stagedBad.output.includes('[Yandex Cloud key]'));
    assert.equal(stagedBad.output.includes(marker), false);
    assert.equal(gitMust(repoDir, ['rev-parse', 'HEAD']), headAfterClean);

    // Перезапись файла в рабочем дереве чистым текстом без повторного git add
    // НЕ снимает блокировку, потому что в индексе остаётся версия с маркером.
    writeRepoFile(repoDir, 'tracked.txt', 'baseline\nclean working tree only\n');
    const stillStagedBad = commitWithHook(repoDir, 'index still has marker');
    assert.equal(stillStagedBad.status, 1, 'хук обязан проверять индекс даже при чистом рабочем дереве');
    assert.ok(stillStagedBad.output.includes('[Yandex Cloud key]'));
    assert.equal(gitMust(repoDir, ['rev-parse', 'HEAD']), headAfterClean);

    // После обновления индекса коммит проходит.
    gitMust(repoDir, ['add', 'tracked.txt']);
    const fixedCommit = commitWithHook(repoDir, 'index cleaned');
    assert.equal(fixedCommit.status, 0);

    // Крупный бинарный файл (> 10 МБ) в индексе блокируется даже после удаления с диска.
    const blobPath = writeRepoFile(repoDir, 'blob.bin', Buffer.alloc(10 * 1024 * 1024 + 1024, 0));
    gitMust(repoDir, ['add', 'blob.bin']);
    rmSync(blobPath, { force: true });
    const bigBlocked = commitWithHook(repoDir, 'block large staged binary');
    assert.equal(bigBlocked.status, 1);
    assert.ok(bigBlocked.output.includes('[файл больше 10 МБ'));
  });
});

test('хуки соседних репозиториев (anipulse-web и AnimuPuls_TG) также принимают Kotlin-идентификатор и блокируют секреты и служебные файлы', () => {
  if (process.env.ANIPULSE_HOOK_REPO) return;
  const workspaceRoot = dirname(appRoot);
  const sh = resolvePosixSh();
  const ycaMarker = ['YCA', 'J', '0123456789abcdefghij12'].join('');
  const tgMarker = ['123456789', ':AA', '0123456789abcdefghijklmnopqrstuv'].join('');
  const tgUrl = `${['ht', 'tps://api.telegram.org/bot'].join('')}${tgMarker}/sendMessage`;

  const targets = [
    {
      name: 'anipulse-web',
      hookDir: resolve(workspaceRoot, 'anipulse-web', '.githooks'),
      forbidden: ['tg-bridge-secret', 'data/account-deletions.jsonl', 'data/donations.json', 'backups/snap.json.gz.enc'],
    },
    {
      name: 'AnimuPuls_TG',
      hookDir: resolve(workspaceRoot, 'AnimuPuls_TG', '.githooks'),
      forbidden: ['vk-community-token.json', 'tg-bridge-secret', 'data/plus_push_state.json', 'data/bot-unsub-tombstones.jsonl', 'backups/bots.tar.gz.enc'],
    },
  ];

  for (const target of targets) {
    const file = join(target.hookDir, 'pre-commit');
    const raw = readFileSync(file);
    assert.equal(raw.includes(0x0d), false, `${target.name}: .githooks/pre-commit не должен содержать CRLF`);
    assert.ok(raw.toString('utf8').startsWith('#!/bin/sh\n'), `${target.name}: ожидается #!/bin/sh и LF`);
    const execCheck = spawnSync(sh, ['-c', 'test -x "$1"', '--', toPosixPath(file)], { encoding: 'utf8', windowsHide: true });
    assert.equal(execCheck.status, 0, `${target.name}: хук должен быть исполняемым в POSIX sh`);

    withTempRepo(repoDir => {
      gitMust(repoDir, ['config', 'core.hooksPath', toPosixPath(target.hookDir)]);
      writeRepoFile(repoDir, 'Clean.kt', 'fun selectEglConfigSafelyCatchesMissingConfigAndDriverExceptions() {}\n');
      gitMust(repoDir, ['add', 'Clean.kt']);
      assert.equal(commitWithHook(repoDir, `${target.name} clean`).status, 0);

      writeRepoFile(repoDir, 'bad-yca.txt', `KEY=${ycaMarker}\n`);
      gitMust(repoDir, ['add', 'bad-yca.txt']);
      const ycaRes = commitWithHook(repoDir, `${target.name} yca`);
      assert.equal(ycaRes.status, 1);
      assert.ok(ycaRes.output.includes('[Yandex Cloud key]'));
      assert.equal(ycaRes.output.includes(ycaMarker), false);
      gitMust(repoDir, ['rm', '-q', '--cached', 'bad-yca.txt']);
      rmSync(join(repoDir, 'bad-yca.txt'), { force: true });

      writeRepoFile(repoDir, 'bad-tg.txt', `URL=${tgUrl}\n`);
      gitMust(repoDir, ['add', 'bad-tg.txt']);
      const tgRes = commitWithHook(repoDir, `${target.name} tg url`);
      assert.equal(tgRes.status, 1);
      assert.ok(tgRes.output.includes('[Telegram bot token]'));
      assert.equal(tgRes.output.includes(tgMarker), false);
      gitMust(repoDir, ['rm', '-q', '--cached', 'bad-tg.txt']);
      rmSync(join(repoDir, 'bad-tg.txt'), { force: true });

      for (const rel of target.forbidden) {
        writeRepoFile(repoDir, rel, 'synthetic\n');
      }
      gitMust(repoDir, ['add', '-f', '--', ...target.forbidden]);
      const fRes = commitWithHook(repoDir, `${target.name} forbidden`);
      assert.equal(fRes.status, 1, `${target.name}: запрещённые файлы должны блокироваться`);
      assert.ok(fRes.output.includes('[запрещённый файл в индексе]'));
      for (const rel of target.forbidden) {
        assert.ok(fRes.output.includes(rel), `${target.name}: отчёт должен указать запрещённый файл ${rel}`);
      }
    });
  }
});
