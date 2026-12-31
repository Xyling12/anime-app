'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');

const { createBackup, backupAvatars, EXCLUDED_FILES } = require('../backup');
const { appendDeletionJournalEntry } = require('../account-deletion');

const DRILL_SCRIPT_PATH = path.resolve(__dirname, '..', '..', 'scripts', 'ops-backup-drill.mjs');
const DRILL_MODULE_URL = pathToFileURL(DRILL_SCRIPT_PATH).href;

let drillModPromise;
function loadDrillModule() {
  if (!drillModPromise) drillModPromise = import(DRILL_MODULE_URL);
  return drillModPromise;
}

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createSyntheticFixtureDir(nowMs) {
  const dataDir = mkTmp('anipulse-ops02-fixture-');
  const dayKeyToday = new Date(nowMs).toISOString().slice(0, 10);
  const dayKeyPrev = new Date(nowMs - 24 * 3600 * 1000).toISOString().slice(0, 10);
  const futureUntil = nowMs + 45 * 24 * 3600 * 1000;

  // Синтетические фикстуры без реальных ПДн и секретов
  fs.writeFileSync(
    path.join(dataDir, 'users.json'),
    JSON.stringify({
      seq: 3,
      users: [
        {
          id: 1,
          nick: 'SynthAdmin',
          email: 'admin@fixture.invalid',
          pass: 'scrypt2$16384$8$1$fixture$0000000000000000000000000000000000000000000000000000000000000000',
          emailVerified: true,
          admin: true,
          tv: 1,
          createdAt: nowMs - 30 * 24 * 3600 * 1000,
        },
        {
          id: 2,
          nick: 'SynthKeeper',
          email: 'keeper@fixture.invalid',
          pass: 'scrypt2$16384$8$1$fixture$0000000000000000000000000000000000000000000000000000000000000000',
          emailVerified: true,
          paidKeeper: true,
          plusUntil: futureUntil,
          plusMonthsStreak: 2,
          patronTotalRub: 499,
          supporterTotalRub: 499,
          supporterFrame: 'kitsune',
          tv: 0,
          createdAt: nowMs - 20 * 24 * 3600 * 1000,
        },
        {
          id: 3,
          nick: 'SynthHiddenKeeper',
          email: 'hidden@fixture.invalid',
          pass: 'scrypt2$16384$8$1$fixture$0000000000000000000000000000000000000000000000000000000000000000',
          emailVerified: false,
          paidKeeper: true,
          plusUntil: futureUntil,
          supporterHideName: true,
          patronTotalRub: 199,
          supporterTotalRub: 199,
          tv: 0,
          createdAt: nowMs - 10 * 24 * 3600 * 1000,
        },
      ],
    }),
  );

  fs.writeFileSync(
    path.join(dataDir, 'sync.json'),
    JSON.stringify({
      users: {
        '2': {
          progress: {
            '52991:1': {
              animeId: 52991,
              episode: 1,
              positionMs: 1400000,
              durationMs: 1440000,
              watched: true,
              dubId: 'anilibria',
              title: 'Fixture Anime One',
              updatedAt: nowMs - 3600 * 1000,
              deleted: false,
            },
            '52991:2': {
              animeId: 52991,
              episode: 2,
              positionMs: 500000,
              durationMs: 1440000,
              watched: false,
              dubId: 'anilibria',
              title: 'Fixture Anime One',
              updatedAt: nowMs - 1800 * 1000,
              deleted: false,
            },
          },
          favorites: {
            '52991': {
              animeId: 52991,
              title: 'Fixture Anime One',
              status: 'watching',
              score: '10',
              updatedAt: nowMs - 1800 * 1000,
              deleted: false,
            },
          },
          hiddenContinue: { '5114': nowMs - 7200 * 1000 },
          moments: [{ id: 'm1', animeId: 52991, episode: 1, timeSec: 120 }],
        },
      },
    }),
  );

  fs.writeFileSync(
    path.join(dataDir, 'donations.json'),
    JSON.stringify({
      operations: {
        op_fixture_1: { at: nowMs - 2 * 3600 * 1000, userId: 2, amount: 499, kind: 'keeper', provider: 'yoomoney' },
        op_fixture_2: { at: nowMs - 3 * 3600 * 1000, userId: 3, amount: 199, kind: 'keeper', provider: 'yoomoney' },
      },
      history: [
        { operationId: 'op_fixture_1', at: nowMs - 2 * 3600 * 1000, userId: 2, amount: 499, kind: 'keeper', provider: 'yoomoney' },
        { operationId: 'op_fixture_2', at: nowMs - 3 * 3600 * 1000, userId: 3, amount: 199, kind: 'keeper', provider: 'yoomoney' },
      ],
    }),
  );

  fs.writeFileSync(
    path.join(dataDir, 'analytics.json'),
    JSON.stringify({
      archivedInstalls: 4,
      totalDownloads: 17,
      lastWeeklyReport: null,
      installs: {
        '11111111-1111-1111-1111-111111111111': {
          firstSeen: nowMs - 48 * 3600 * 1000,
          lastSeen: nowMs - 120 * 1000,
          platform: 'android',
          version: '1.2.13',
          totalMs: 600000,
          online: true,
        },
        '22222222-2222-2222-2222-222222222222': {
          firstSeen: nowMs - 24 * 3600 * 1000,
          lastSeen: nowMs - 600 * 1000,
          platform: 'web',
          version: 'web',
          totalMs: 300000,
          online: false,
        },
      },
      days: {
        [dayKeyPrev]: {
          active: { '11111111-1111-1111-1111-111111111111': 'android' },
          firstOpens: 1,
          downloads: 2,
          sessionMs: 300000,
        },
        [dayKeyToday]: {
          active: {
            '11111111-1111-1111-1111-111111111111': 'android',
            '22222222-2222-2222-2222-222222222222': 'web',
          },
          firstOpens: 1,
          downloads: 3,
          sessionMs: 600000,
        },
      },
    }),
  );

  fs.writeFileSync(
    path.join(dataDir, 'bug-reports.jsonl'),
    [
      JSON.stringify({
        id: 'br1',
        ts: new Date(nowMs - 3600 * 1000).toISOString(),
        kind: 'crash',
        appVersion: '1.2.13 (49)',
        text: '[CRASH] AniPulse v1.2.13 (49)\njava.lang.IllegalStateException: synthetic\n\tat com.anipulse.Fixture.run(SourceFile:1)',
      }),
      JSON.stringify({
        id: 'br2',
        ts: new Date(nowMs - 7200 * 1000).toISOString(),
        kind: 'user',
        appVersion: '1.2.13 (49)',
        text: 'Синтетическое обращение пользователя для проверки агрегатов',
      }),
    ].join('\n') + '\n',
  );

  fs.writeFileSync(
    path.join(dataDir, 'ratings.json'),
    JSON.stringify({ '52991': { '1': 10, '2': 8 }, '5114': { '2': 9 } }),
  );

  fs.writeFileSync(
    path.join(dataDir, 'comments.json'),
    JSON.stringify({
      '52991': [
        { id: 1, userId: 2, nick: 'SynthKeeper', text: 'Синтетический комментарий', ts: nowMs - 1000 },
      ],
    }),
  );

  fs.writeFileSync(
    path.join(dataDir, 'feature-votes.json'),
    JSON.stringify({ byUser: { '2': ['watch_party_mobile'] } }),
  );

  fs.writeFileSync(
    path.join(dataDir, 'announcements.json'),
    JSON.stringify({
      active: {
        id: 'ann-fixture',
        title: 'Синтетическое объявление',
        body: 'Проверка восстановления',
        audience: 'all',
        createdAt: nowMs - 3600 * 1000,
        expiresAt: nowMs + 24 * 3600 * 1000,
      },
      history: [{ id: 'ann-fixture', title: 'Синтетическое объявление' }],
    }),
  );

  fs.writeFileSync(path.join(dataDir, 'reports.json'), JSON.stringify({ seq: 0, items: [] }));
  fs.writeFileSync(path.join(dataDir, 'notifications.json'), JSON.stringify({ seq: 0, byUser: {} }));
  fs.writeFileSync(path.join(dataDir, 'admin-audit.jsonl'), `${JSON.stringify({ ts: nowMs, actorId: 1, action: 'drill' })}\n`);
  fs.writeFileSync(path.join(dataDir, 'admin-audit.jsonl.1'), `${JSON.stringify({ ts: nowMs - 86400_000, actorId: 1, action: 'drill_old' })}\n`);

  // Секретные файлы рядом с данными — createBackup обязан их исключить, а песочница не должна их получить
  fs.writeFileSync(path.join(dataDir, 'smtp.json'), JSON.stringify({ host: 'smtp.invalid', user: 'u', pass: 'p' }));
  fs.writeFileSync(path.join(dataDir, 'yoomoney-secret'), 'fixture-secret-must-not-backup');
  fs.writeFileSync(path.join(dataDir, 'edge-proxy-secret'), 'fixture-edge-must-not-backup');

  return dataDir;
}

test('computeBackupAge and evaluateSla accurately evaluate RPO and RTO boundaries', async () => {
  const { computeBackupAge, evaluateSla, parseBackupFilenameTimestamp } = await loadDrillModule();

  const fixedNow = Date.UTC(2026, 11, 28, 19, 0, 0);
  const mtime15hAgo = fixedNow - (15 * 3600 + 18 * 60) * 1000;
  const age = computeBackupAge({
    mtimeMs: mtime15hAgo,
    filename: 'anipulse-backup-2026-12-28_03-40.json.gz.enc',
    nowMs: fixedNow,
  });

  assert.equal(age.ageHours, 15.33);
  assert.equal(age.ageMinutes, 920);
  assert.equal(age.futureSkewMs, 0);
  assert.equal(age.filenameTimestampIso, '2026-12-28T03:40:00.000Z');
  assert.equal(
    new Date(parseBackupFilenameTimestamp('anipulse-backup-2026-12-28_03-40-55.json.gz.enc')).toISOString(),
    '2026-12-28T03:40:55.000Z',
  );
  assert.equal(
    new Date(parseBackupFilenameTimestamp('anipulse-backup-2026-12-28_03-40-55-a1b2.json.gz.enc')).toISOString(),
    '2026-12-28T03:40:55.000Z',
  );
  assert.equal(parseBackupFilenameTimestamp('custom-name.json.gz'), null);
  assert.equal(parseBackupFilenameTimestamp('anipulse-backup-2026-02-31_03-40.json.gz.enc'), null);

  const okSla = evaluateSla({
    backupAgeMs: age.ageMs,
    restoreDurationMs: 1250,
    rpoHours: 24,
    rtoSeconds: 300,
  });
  assert.equal(okSla.rpoPassed, true);
  assert.equal(okSla.rtoPassed, true);
  assert.equal(okSla.passed, true);

  const staleRpo = evaluateSla({
    backupAgeMs: 25 * 3600 * 1000,
    restoreDurationMs: 1250,
    rpoHours: 24,
    rtoSeconds: 300,
  });
  assert.equal(staleRpo.rpoPassed, false);
  assert.equal(staleRpo.rtoPassed, true);
  assert.equal(staleRpo.passed, false);

  const slowRto = evaluateSla({
    backupAgeMs: 3600 * 1000,
    restoreDurationMs: 305_000,
    rpoHours: 24,
    rtoSeconds: 300,
  });
  assert.equal(slowRto.rpoPassed, true);
  assert.equal(slowRto.rtoPassed, false);
  assert.equal(slowRto.passed, false);
});

test('OPS-04: время повторной доставки не омолаживает старый снимок и не меняет выбор последнего', async t => {
  const { computeBackupAge, resolveBackupSource } = await loadDrillModule();
  const folder = mkTmp('anipulse-rpo-');
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const nowMs = Date.UTC(2026, 11, 30, 8);
  const old = 'anipulse-backup-2026-12-27_03-40-02.json.gz.enc';
  const recent = 'anipulse-backup-2026-12-30_03-40-02.json.gz.enc';
  for (const [file, delay] of [[recent, 600], [old, 0]]) {
    const ts = nowMs / 1000 - delay;
    fs.writeFileSync(path.join(folder, file), 'sample');
    fs.utimesSync(path.join(folder, file), ts, ts);
  }
  assert.equal(resolveBackupSource(folder).archiveName, recent);
  const second = recent.replace('.json', '-abcd.json');
  const secondPath = path.join(folder, second);
  fs.writeFileSync(secondPath, 'new');
  const tick = nowMs / 1000 - 600;
  fs.utimesSync(secondPath, tick, tick);
  assert.throws(() => resolveBackupSource(folder), /Неоднозначная/);
  fs.utimesSync(secondPath, tick + 0.4, tick + 0.4);
  assert.equal(resolveBackupSource(folder).archiveName, second);
  const age = computeBackupAge({ filename: old, mtimeMs: nowMs, nowMs });
  assert.ok(age.ageHours > 72);
});

test('OPS-02: три зашифрованных потока, повтор удалений и контроль старого архива изображений', async t => {
  const { runBackupRestoreDrill, formatDrillReportText } = await loadDrillModule();
  const dataDir = createSyntheticFixtureDir(Date.now());
  const backupDir = mkTmp('anipulse-dr-streams-');
  const tmpRoot = mkTmp('anipulse-dr-isolated-');
  t.after(() => {
    for (const dir of [dataDir, backupDir, tmpRoot]) fs.rmSync(dir, { recursive: true, force: true });
  });
  const keyFile = path.join(backupDir, 'fixture.key');
  fs.writeFileSync(keyFile, crypto.randomBytes(32));
  const journal = path.join(dataDir, 'account-deletions.jsonl');
  fs.writeFileSync(journal, '');
  const usersFile = path.join(dataDir, 'users.json');
  const users = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
  users.users[0].customAvatar = true;
  users.users[0].customBanner = true;
  fs.writeFileSync(usersFile, JSON.stringify(users));
  const source = await createBackup({ dataDir, backupDir, keyFile, deletionJournalFile: journal });
  fs.mkdirSync(path.join(dataDir, 'avatars'));
  for (const file of ['2.img', 'banner_2.img', '1.img', 'banner_1.img']) {
    fs.writeFileSync(path.join(dataDir, 'avatars', file), 'fixture');
  }
  const avatarsArchive = await backupAvatars({ dataDir, backupDir, keyFile });
  const { tip } = appendDeletionJournalEntry(journal, { userId: 2, seqFloor: 7 });
  await createBackup({ dataDir, backupDir, keyFile, deletionJournalFile: journal });
  const journals = fs.readdirSync(backupDir).filter(name => name.startsWith('anipulse-deletions-'));
  const deletionJournalFile = journals.map(name => path.join(backupDir, name))
    .sort((a, b) => fs.statSync(b).size - fs.statSync(a).size)[0];
  const options = { source, keyFile, tmpRoot, deletionJournalFile, avatarsArchive, expectedDeletionTip: tip };
  const report = await runBackupRestoreDrill(options);
  assert.equal(report.ok, true);
  assert.equal(report.recovery.mode, 'restore');
  assert.equal(report.recovery.accountsReplayed, 1);
  assert.equal(report.recovery.avatarsRestored, 2);
  assert.equal(report.recovery.avatarsExcluded, 2);
  assert.equal(report.recovery.registrationPaused, true);
  assert.equal(report.recovery.withdrawalReviewRequired, true);
  assert.equal(report.recovery.sessionsInvalidated, true);
  assert.equal(report.fileAggregates.users.total, 2);
  const output = JSON.stringify(report) + formatDrillReportText(report);
  for (const privateValue of [tip, 'banner_2.img', 'fixture.invalid', 'SynthKeeper', keyFile]) {
    assert.equal(output.includes(privateValue), false);
  }
  const cli = spawnSync(process.execPath, [
    DRILL_SCRIPT_PATH, '--source', source, '--key-file', keyFile, '--tmp-dir', tmpRoot, '--json',
    '--deletion-journal', deletionJournalFile, '--avatars-archive', avatarsArchive, '--expected-deletion-tip', tip,
  ], { encoding: 'utf8' });
  assert.equal(cli.status, 0);
  assert.equal(JSON.parse(cli.stdout).recovery.mode, 'restore');
  assert.equal(cli.stdout.includes(tip), false);
  await assert.rejects(runBackupRestoreDrill({ ...options, expectedDeletionTip: undefined }), /expected-deletion-tip/);
  await assert.rejects(runBackupRestoreDrill({ ...options, avatarsArchive: undefined }), /avatars-archive/);
  await assert.rejects(runBackupRestoreDrill({ ...options, expectedDeletionTip: '1:' + '0'.repeat(64) }), /completeness mismatch/);
  const stale = path.join(backupDir, 'anipulse-avatars-2020-01-01_00-00-00.tar.gz.enc');
  fs.copyFileSync(avatarsArchive, stale);
  await assert.rejects(runBackupRestoreDrill({ ...options, avatarsArchive: stale }), /старше основного/);
  const olderJournal = path.join(backupDir, 'anipulse-deletions-2020-01-01_00-00-00.jsonl.gz.enc');
  fs.copyFileSync(deletionJournalFile, olderJournal);
  await assert.rejects(runBackupRestoreDrill({ ...options, deletionJournalFile: olderJournal }), /старше основного/);
  const olderMain = path.join(backupDir, 'anipulse-backup-2020-01-01_00-00-00.json.gz.enc');
  fs.copyFileSync(source, olderMain);
  const expired = await runBackupRestoreDrill({ ...options, source: olderMain });
  assert.equal(expired.ok, false);
  assert.equal(expired.sla.rpoPassed, false);
  await assert.rejects(runBackupRestoreDrill({ ...options, nowMs: Date.UTC(2020, 0, 1) }), /будущем/);
  for (const missing of ['sync.json', 'donations.json']) {
    const file = path.join(dataDir, missing);
    const saved = fs.readFileSync(file);
    fs.unlinkSync(file);
    const incompleteDir = fs.mkdtempSync(path.join(backupDir, 'incomplete-'));
    const incomplete = await createBackup({ dataDir, backupDir: incompleteDir, keyFile, deletionJournalFile: journal });
    const fixture = path.join(incompleteDir, path.basename(source));
    if (fixture !== incomplete) fs.renameSync(incomplete, fixture);
    await assert.rejects(runBackupRestoreDrill({ ...options, source: fixture }), /Отсутствуют обязательные данные/);
    fs.writeFileSync(file, saved);
  }
  for (const image of ['1.img', 'banner_1.img']) {
    const file = path.join(dataDir, 'avatars', image);
    if (image === '1.img') fs.unlinkSync(file);
    else fs.writeFileSync(file, '');
    const incomplete = await backupAvatars({ dataDir, backupDir, keyFile });
    await assert.rejects(runBackupRestoreDrill({ ...options, avatarsArchive: incomplete }), /аватары или баннеры/);
    fs.writeFileSync(file, 'fixture');
  }
  fs.writeFileSync(avatarsArchive, 'broken');
  await assert.rejects(runBackupRestoreDrill(options));
  assert.deepEqual(fs.readdirSync(tmpRoot), []);
});

test('buildIsolatedGatewayEnv strips outbound secrets and verifyOutboundIsolation catches secret leaks', async () => {
  const {
    buildIsolatedGatewayEnv,
    verifyOutboundIsolation,
    ISOLATED_YOOMONEY_RECEIVER,
    ISOLATED_EDGE_RELAY_ORIGIN,
  } = await loadDrillModule();

  const sandboxDir = mkTmp('anipulse-ops02-iso-');
  try {
    const poisonedParentEnv = {
      PATH: process.env.PATH,
      YOOMONEY_SECRET: 'real-secret-must-not-pass', // gitleaks:allow
      YOOMONEY_RECEIVER: '410019999999999',
      ANIPULSE_EDGE_SECRET: 'edge-secret-must-not-pass', // gitleaks:allow
      ANIPULSE_TG_BRIDGE_SECRET: 'tg-secret-must-not-pass', // gitleaks:allow
      TELEGRAM_BOT_TOKEN: 'tg-token-must-not-pass', // gitleaks:allow
      VK_COMMUNITY_TOKEN: 'vk-token-must-not-pass', // gitleaks:allow
      SMTP_PASS: 'smtp-pass-must-not-pass', // gitleaks:allow
      KODIK_TOKEN: 'kodik-must-not-pass', // gitleaks:allow
    };

    const isoEnv = buildIsolatedGatewayEnv(sandboxDir, 18999, poisonedParentEnv);
    assert.equal(isoEnv.ANIPULSE_DATA_DIR, path.resolve(sandboxDir));
    assert.equal(isoEnv.ANIPULSE_DELETION_JOURNAL_FILE, path.join(path.resolve(sandboxDir), 'account-deletions.jsonl'));
    assert.equal(isoEnv.ANIPULSE_PORT, '18999');
    assert.equal(isoEnv.YOOMONEY_SECRET, '');
    assert.equal(isoEnv.YOOMONEY_RECEIVER, ISOLATED_YOOMONEY_RECEIVER);
    assert.equal(isoEnv.ANIPULSE_EDGE_SECRET, '');
    assert.equal(isoEnv.ANIPULSE_TG_BRIDGE_SECRET, '');
    assert.equal(isoEnv.ANIPULSE_EDGE_RELAY_ORIGIN, ISOLATED_EDGE_RELAY_ORIGIN);
    assert.equal(isoEnv.KODIK_TOKEN, '');
    assert.equal(isoEnv.TELEGRAM_BOT_TOKEN, undefined);
    assert.equal(isoEnv.VK_COMMUNITY_TOKEN, undefined);
    assert.equal(isoEnv.SMTP_PASS, undefined);

    const cleanCheck = verifyOutboundIsolation(sandboxDir, isoEnv, EXCLUDED_FILES);
    assert.equal(cleanCheck.ok, true);
    assert.equal(cleanCheck.violations.length, 0);
    assert.equal(cleanCheck.outboundDisabled.smtp, true);
    assert.equal(cleanCheck.outboundDisabled.telegramRelay, true);
    assert.equal(cleanCheck.outboundDisabled.yoomoneyWebhook, true);
    assert.equal(cleanCheck.outboundDisabled.yoomoneyReceiverStubbed, true);
    assert.equal(cleanCheck.outboundDisabled.vk, true);

    // Если в песочницу случайно попал smtp.json или служебный флаг/токен из EXCLUDED_FILES, проверка обязана завершиться отказом
    for (const leakedFile of ['smtp.json', '.gateway-flush.token', 'account-deletions.jsonl', 'registration-paused.flag']) {
      fs.writeFileSync(path.join(sandboxDir, leakedFile), '{}');
      const leakedFileCheck = verifyOutboundIsolation(sandboxDir, isoEnv, EXCLUDED_FILES);
      assert.equal(leakedFileCheck.ok, false, `expected violation for ${leakedFile}`);
      assert.ok(leakedFileCheck.violations.some((v) => v.includes(leakedFile)));
      fs.unlinkSync(path.join(sandboxDir, leakedFile));
    }
  } finally {
    fs.rmSync(sandboxDir, { recursive: true, force: true });
  }
});

test('runBackupRestoreDrill runs end-to-end against encrypted synthetic backup, reconciles aggregates, and leaves 0 temp files', async () => {
  const { runBackupRestoreDrill, formatDrillReportText } = await loadDrillModule();
  const nowMs = Date.now();
  const fixtureDataDir = createSyntheticFixtureDir(nowMs);
  const backupDir = mkTmp('anipulse-ops02-bkout-');
  const drillTmpRoot = mkTmp('anipulse-ops02-tmproot-');

  try {
    const keyFile = path.join(backupDir, 'fixture-backup.key');
    fs.writeFileSync(keyFile, crypto.randomBytes(32));

    const archivePath = await createBackup({
      dataDir: fixtureDataDir,
      backupDir,
      keyFile,
    });
    assert.ok(archivePath && archivePath.endsWith('.json.gz.enc'));

    const result = await runBackupRestoreDrill({
      source: backupDir,
      keyFile,
      rpoHours: 24,
      rtoSeconds: 300,
      tmpRoot: drillTmpRoot,
      nowMs: Date.now(),
    });

    assert.equal(result.ok, true, `Drill failed: ${JSON.stringify(result, null, 2)}`);
    assert.equal(result.source.mode, 'archive');
    assert.equal(result.recovery.mode, 'inspect');
    assert.equal(result.source.encrypted, true);
    assert.equal(result.isolation.ok, true);
    assert.equal(result.sla.passed, true);
    assert.equal(result.reconciliation.ok, true);
    assert.equal(result.reconciliation.failedChecks, 0);
    assert.equal(result.httpErrors.length, 0);

    // Проверка точной сверки обезличенных агрегатов
    assert.equal(result.fileAggregates.users.total, 3);
    assert.equal(result.fileAggregates.users.admins, 1);
    assert.equal(result.fileAggregates.users.activeKeepers, 2);
    assert.equal(result.fileAggregates.users.publicSupporters, 1);
    assert.equal(result.fileAggregates.sync.userSlots, 1);
    assert.equal(result.fileAggregates.sync.progressEntries, 2);
    assert.equal(result.fileAggregates.sync.favoritesEntries, 1);
    assert.equal(result.fileAggregates.analytics.activeInstalls, 2);
    assert.equal(result.fileAggregates.analytics.archivedInstalls, 4);
    assert.equal(result.fileAggregates.analytics.totalInstalls, 6);
    assert.equal(result.fileAggregates.analytics.daysCount, 2);
    assert.equal(result.fileAggregates.donations.operationsCount, 2);
    assert.equal(result.fileAggregates.donations.historyTotalRub, 698);
    assert.equal(result.fileAggregates.donations.monthlyCollectedRub, 698);
    assert.equal(result.fileAggregates.bugReports.total, 2);
    assert.equal(result.fileAggregates.bugReports.crashes, 1);
    assert.equal(result.fileAggregates.bugReports.userReports, 1);
    assert.equal(result.fileAggregates.community.adminAuditEntries, 1);
    assert.equal(result.fileAggregates.community.adminAuditRotatedEntries, 1);
    assert.equal(result.fileAggregates.community.adminAuditInvalidLines, 0);

    // Проверка HTTP-сверки (в т.ч. admin analytics, sync, ratings, comments)
    assert.equal(result.gatewaySummary.httpMethodUsed, 'GET_ONLY');
    assert.equal(result.gatewaySummary.adminAnalytics.checked, true);
    assert.equal(result.gatewaySummary.adminAnalytics.registeredUsers, 3);
    assert.equal(result.gatewaySummary.adminAnalytics.totalInstalls, 6);
    assert.equal(result.gatewaySummary.syncSample.checked, true);
    assert.equal(result.gatewaySummary.syncSample.actualActiveProgress, 2);
    assert.equal(result.gatewaySummary.syncSample.actualActiveFavorites, 1);
    assert.equal(result.gatewaySummary.ratingsSample.checked, true);
    assert.equal(result.gatewaySummary.ratingsSample.matchedCount, 2);
    assert.equal(result.gatewaySummary.commentsSample.checked, true);
    assert.equal(result.gatewaySummary.commentsSample.actualVisibleCount, 1);

    // Гарантия отсутствия ПДн в сериализованном отчёте и текстовой сводке
    const serialized = JSON.stringify(result) + '\n' + formatDrillReportText(result);
    assert.equal(serialized.includes('fixture.invalid'), false);
    assert.equal(serialized.includes('SynthAdmin'), false);
    assert.equal(serialized.includes('SynthKeeper'), false);
    assert.equal(serialized.includes('fixture-secret'), false);

    // Гарантия полной очистки песочницы (0 остаточных временных файлов)
    assert.equal(result.cleanup.ok, true);
    assert.equal(result.cleanup.sandboxRemoved, true);
    assert.equal(result.cleanup.remainingTempFiles, 0);
    assert.deepEqual(fs.readdirSync(drillTmpRoot), []);
  } finally {
    fs.rmSync(fixtureDataDir, { recursive: true, force: true });
    fs.rmSync(backupDir, { recursive: true, force: true });
    fs.rmSync(drillTmpRoot, { recursive: true, force: true });
  }
});

test('runBackupRestoreDrill cleans up temporary sandbox even when decryption fails', async () => {
  const { runBackupRestoreDrill } = await loadDrillModule();
  const nowMs = Date.now();
  const fixtureDataDir = createSyntheticFixtureDir(nowMs);
  const backupDir = mkTmp('anipulse-ops02-fail-bk-');
  const drillTmpRoot = mkTmp('anipulse-ops02-fail-tmp-');

  try {
    const goodKey = path.join(backupDir, 'good.key');
    const wrongKey = path.join(backupDir, 'wrong.key');
    fs.writeFileSync(goodKey, crypto.randomBytes(32));
    fs.writeFileSync(wrongKey, crypto.randomBytes(32));

    const archivePath = await createBackup({
      dataDir: fixtureDataDir,
      backupDir,
      keyFile: goodKey,
    });

    await assert.rejects(
      runBackupRestoreDrill({
        source: archivePath,
        keyFile: wrongKey,
        tmpRoot: drillTmpRoot,
      }),
    );

    // Даже при отказе расшифровки во временном корне не должно остаться каталогов песочницы
    assert.deepEqual(fs.readdirSync(drillTmpRoot), []);
  } finally {
    fs.rmSync(fixtureDataDir, { recursive: true, force: true });
    fs.rmSync(backupDir, { recursive: true, force: true });
    fs.rmSync(drillTmpRoot, { recursive: true, force: true });
  }
});

test('runBackupRestoreDrill supports plain directory source while stripping secrets and flags stale RPO', async () => {
  const { runBackupRestoreDrill } = await loadDrillModule();
  const nowMs = Date.now();
  const fixtureDataDir = createSyntheticFixtureDir(nowMs);
  const drillTmpRoot = mkTmp('anipulse-ops02-dirmode-tmp-');

  try {
    // Имитируем устаревший бэкап (+30 ч от mtime при пороге RPO 24 ч)
    const staleResult = await runBackupRestoreDrill({
      source: fixtureDataDir,
      rpoHours: 24,
      rtoSeconds: 300,
      tmpRoot: drillTmpRoot,
      nowMs: nowMs + 30 * 3600 * 1000,
    });

    assert.equal(staleResult.source.mode, 'directory');
    assert.equal(staleResult.isolation.ok, true);
    assert.equal(staleResult.reconciliation.ok, true);
    assert.equal(staleResult.sla.rpoPassed, false);
    assert.equal(staleResult.sla.rtoPassed, true);
    assert.equal(staleResult.ok, false);
    assert.equal(staleResult.cleanup.ok, true);
    assert.equal(staleResult.cleanup.remainingTempFiles, 0);
    fs.unlinkSync(path.join(fixtureDataDir, 'users.json'));
    await assert.rejects(runBackupRestoreDrill({ source: fixtureDataDir, tmpRoot: drillTmpRoot }), /users.json/);
    assert.deepEqual(fs.readdirSync(drillTmpRoot), []);
  } finally {
    fs.rmSync(fixtureDataDir, { recursive: true, force: true });
    fs.rmSync(drillTmpRoot, { recursive: true, force: true });
  }
});

test('ops-backup-drill.mjs CLI outputs anonymized JSON report and exits cleanly', async () => {
  const nowMs = Date.now();
  const fixtureDataDir = createSyntheticFixtureDir(nowMs);
  const backupDir = mkTmp('anipulse-ops02-cli-bk-');
  const drillTmpRoot = mkTmp('anipulse-ops02-cli-tmp-');

  try {
    const keyFile = path.join(backupDir, 'cli.key');
    fs.writeFileSync(keyFile, crypto.randomBytes(32));
    const archivePath = await createBackup({ dataDir: fixtureDataDir, backupDir, keyFile });

    const run = spawnSync(
      process.execPath,
      [DRILL_SCRIPT_PATH, '--source', archivePath, '--key-file', keyFile, '--tmp-dir', drillTmpRoot, '--json'],
      { encoding: 'utf8' },
    );
    assert.equal(run.status, 0, `CLI exited ${run.status}: ${run.stderr}`);
    const parsed = JSON.parse(run.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.cleanup.remainingTempFiles, 0);
    assert.equal(run.stdout.includes('fixture.invalid'), false);
    assert.deepEqual(fs.readdirSync(drillTmpRoot), []);

    // Без --source CLI должен вернуть код 1
    const bad = spawnSync(process.execPath, [DRILL_SCRIPT_PATH], { encoding: 'utf8' });
    assert.equal(bad.status, 1);
  } finally {
    fs.rmSync(fixtureDataDir, { recursive: true, force: true });
    fs.rmSync(backupDir, { recursive: true, force: true });
    fs.rmSync(drillTmpRoot, { recursive: true, force: true });
  }
});

test('ops-backup-drill rejects corrupt lines in admin-audit.jsonl.1', async () => {
  const { runBackupRestoreDrill } = await loadDrillModule();
  const nowMs = Date.now();
  const fixtureDataDir = createSyntheticFixtureDir(nowMs);
  const drillTmpRoot = mkTmp('anipulse-ops02-badjsonl1-');
  try {
    fs.writeFileSync(path.join(fixtureDataDir, 'admin-audit.jsonl.1'), '{"ok":true}\n{not-json\n');
    await assert.rejects(
      runBackupRestoreDrill({
        source: fixtureDataDir,
        tmpRoot: drillTmpRoot,
        nowMs,
      }),
    );
    assert.deepEqual(fs.readdirSync(drillTmpRoot), []);
  } finally {
    fs.rmSync(fixtureDataDir, { recursive: true, force: true });
    fs.rmSync(drillTmpRoot, { recursive: true, force: true });
  }
});
