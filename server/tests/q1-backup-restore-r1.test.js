'use strict';

/**
 * Q1 / R1: Воспроизводимый локальный тест двух синтетических снимков (A и B)
 * резервного копирования и восстановления API-шлюза.
 *
 * Все операции выполняются строго в изолированном временном каталоге в qa-report/ на диске E: с отключёнными
 * внешними каналами (SMTP, OAuth, Telegram, VK, реальный ЮMoney).
 * Не изменяет рабочий механизм backup.js и боевые каталоги.
 */

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');

const {
  createBackup,
  verifyBackup,
  restoreBackup,
  EXCLUDED_FILES,
} = require('../backup');
const { computeYooMoneySign, moscowMonthBounds, resolveOperationTimestampMs } = require('../donate');
const { readAndVerifyDeletionJournal } = require('../account-deletion');
const { stopChildAndCleanup } = require('./_cleanup');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const QA_TMP_BASE = path.join(PROJECT_ROOT, 'qa-report');
const GATEWAY_PATH = path.join(PROJECT_ROOT, 'server', 'gateway.js');
const DRILL_MODULE_URL = pathToFileURL(path.join(PROJECT_ROOT, 'scripts', 'ops-backup-drill.mjs')).href;

const SYNTH_PASS_ALPHA = 'SynthAlphaPass-2026!'; // gitleaks:allow — синтетическая фикстура теста R1
const SYNTH_PASS_BETA = 'SynthBetaPass-2026!'; // gitleaks:allow — синтетическая фикстура теста R1
const SYNTH_YM_SECRET = 'synth-r1-yoomoney-secret-only-local'; // gitleaks:allow — синтетический секрет теста R1

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

async function startIsolatedGateway(dataDir, { yoomoneySecret = '' } = {}) {
  const { buildIsolatedGatewayEnv, verifyOutboundIsolation } = await import(DRILL_MODULE_URL);
  const port = await freePort();
  const env = buildIsolatedGatewayEnv(dataDir, port, process.env);
  env.ANIPULSE_SYNC_WRITE_DELAY_MS = '0';
  env.ANIPULSE_ANALYTICS_WRITE_DELAY_MS = '0';
  env.ANIPULSE_DONATE_FUNNEL_WRITE_DELAY_MS = '0';
  env.ANIPULSE_PLAYBACK_WRITE_DELAY_MS = '0';
  if (yoomoneySecret) {
    env.YOOMONEY_SECRET = yoomoneySecret;
  } else {
    const iso = verifyOutboundIsolation(dataDir, env, EXCLUDED_FILES);
    assert.equal(iso.ok, true, `Нарушение изоляции песочницы: ${iso.violations.join('; ')}`);
  }

  // У каждого запуска собственное состояние службы за пределами каталога данных.
  env.ANIPULSE_DELETION_JOURNAL_FILE = dataDir + '.journal.jsonl';
  if (!fs.existsSync(env.ANIPULSE_DELETION_JOURNAL_FILE)) {
    fs.writeFileSync(env.ANIPULSE_DELETION_JOURNAL_FILE, '', { flag: 'wx', mode: 0o600 });
  }
  const child = spawn(process.execPath, [GATEWAY_PATH], {
    cwd: PROJECT_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Таймаут старта шлюза: ${stderr}`)), 12_000);
    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Шлюз завершился до старта (code=${code}): ${stderr}`));
    });
    child.stdout.on('data', (chunk) => {
      if (String(chunk).includes('AniPulse gateway')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
  });

  return {
    child,
    baseUrl: `http://127.0.0.1:${port}`,
    async stop() {
      await stopChildAndCleanup(child, null);
    },
  };
}

async function apiJson(baseUrl, route, { method = 'GET', body, token } = {}) {
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, json, text };
}

async function sendSignedYooMoneyWebhook(baseUrl, { operationId, amount, label }) {
  const params = {
    notification_type: 'card-incoming',
    operation_id: operationId,
    amount: String(amount),
    withdraw_amount: String(amount),
    currency: '643',
    datetime: new Date().toISOString(),
    sender: '',
    codepro: 'false',
    unaccepted: 'false',
    label,
  };
  params.sign = computeYooMoneySign(params, SYNTH_YM_SECRET);
  const res = await fetch(`${baseUrl}/alapi/donate/yoomoney-webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  });
  const json = await res.json();
  return { status: res.status, json };
}

function readJson(dir, file) {
  return JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
}

function readJsonl(dir, file) {
  const p = path.join(dir, file);
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function registerExtra(gw, nick) {
  const res = await apiJson(gw.baseUrl, '/alapi/auth/register', {
    method: 'POST',
    body: {
      nick, email: nick.toLowerCase() + '@anipulse-fixture.org',
      password: crypto.randomBytes(20).toString('hex'), acceptTerms: true, privacyConsent: true,
    },
  });
  assert.equal(res.status, 200);
  const me = await apiJson(gw.baseUrl, '/alapi/auth/me', { token: res.json.token });
  assert.equal(me.status, 200);
  return me.json.userId;
}

async function withSnapshotPair(verify, { extraIds = false } = {}) {
  fs.mkdirSync(QA_TMP_BASE, { recursive: true });
  const workRoot = fs.mkdtempSync(path.join(QA_TMP_BASE, '.tmp-q1-r1-'));
  const liveDir = path.join(workRoot, 'live');
  const backupsADir = path.join(workRoot, 'backups-a');
  const backupsBDir = path.join(workRoot, 'backups-b');
  const restoreADir = path.join(workRoot, 'restore-a');
  const restoreBDir = path.join(workRoot, 'restore-b');
  const keyFile = path.join(workRoot, 'r1-test-backup.key');

  fs.mkdirSync(liveDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(liveDir, 'avatars'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(keyFile, crypto.randomBytes(32), { mode: 0o600 });
  fs.writeFileSync(path.join(liveDir, 'auth-secret'), 'r1-auth-secret-'.padEnd(64, '0'), { mode: 0o600 });

  let gwLive = null;

  try {
    gwLive = await startIsolatedGateway(liveDir, { yoomoneySecret: SYNTH_YM_SECRET });
    const now = Date.now();

    // 1. Создаём двух синтетических пользователей
    const regAlpha = await apiJson(gwLive.baseUrl, '/alapi/auth/register', {
      method: 'POST',
      body: {
        nick: 'SynthAlpha',
        email: 'alpha@anipulse-fixture.org',
        password: SYNTH_PASS_ALPHA,
        acceptTerms: true,
        privacyConsent: true,
      },
    });
    assert.equal(regAlpha.status, 200);
    const alphaToken = regAlpha.json.token;

    const regBeta = await apiJson(gwLive.baseUrl, '/alapi/auth/register', {
      method: 'POST',
      body: {
        nick: 'SynthBeta',
        email: 'beta@anipulse-fixture.org',
        password: SYNTH_PASS_BETA,
        acceptTerms: true,
        privacyConsent: true,
      },
    });
    assert.equal(regBeta.status, 200);
    const betaToken = regBeta.json.token;

    const meAlpha = await apiJson(gwLive.baseUrl, '/alapi/auth/me', { token: alphaToken });
    const meBeta = await apiJson(gwLive.baseUrl, '/alapi/auth/me', { token: betaToken });
    assert.equal(meAlpha.json.userId, 1);
    assert.equal(meBeta.json.userId, 2);

    // Подтверждаем синтетическую почту кодом из локального users.json (без SMTP) для комментариев/жалоб
    const usersBeforeVerify = readJson(liveDir, 'users.json');
    const alphaCode = usersBeforeVerify.users.find((u) => u.id === 1)?.verifyCode;
    const betaCode = usersBeforeVerify.users.find((u) => u.id === 2)?.verifyCode;
    assert.ok(alphaCode && betaCode, 'После регистрации должны быть сгенерированы коды подтверждения');
    assert.equal((await apiJson(gwLive.baseUrl, '/alapi/auth/verify', {
      method: 'POST', token: alphaToken, body: { code: alphaCode },
    })).status, 200);
    assert.equal((await apiJson(gwLive.baseUrl, '/alapi/auth/verify', {
      method: 'POST', token: betaToken, body: { code: betaCode },
    })).status, 200);

    // 2. Синтетические операции поддержки проекта (локальный подписанный вебхук, без сети и реальных платежей)
    const donAlpha = await sendSignedYooMoneyWebhook(gwLive.baseUrl, {
      operationId: 'synth_r1_op_alpha_199',
      amount: 199,
      label: 'ap_1_plus1m',
    });
    assert.equal(donAlpha.status, 200);
    assert.equal(donAlpha.json.grantedUserId, 1);

    const donBeta = await sendSignedYooMoneyWebhook(gwLive.baseUrl, {
      operationId: 'synth_r1_op_beta_499',
      amount: 499,
      label: 'ap_2_plus3m',
    });
    assert.equal(donBeta.status, 200);
    assert.equal(donBeta.json.grantedUserId, 2);

    // 3. Создаём семейные профили у обоих пользователей
    const famAlpha = await apiJson(gwLive.baseUrl, '/alapi/profiles', {
      method: 'POST',
      token: alphaToken,
      body: { action: 'create', name: 'AlphaKid', avatar: 'fox', color: '#7c4dff' },
    });
    assert.equal(famAlpha.status, 200);
    const alphaFamId = famAlpha.json.profile.id;

    const famBeta = await apiJson(gwLive.baseUrl, '/alapi/profiles', {
      method: 'POST',
      token: betaToken,
      body: { action: 'create', name: 'BetaKid', avatar: 'cat', color: '#38bdf8' },
    });
    assert.equal(famBeta.status, 200);
    const betaFamId = famBeta.json.profile.id;

    // 4. Раздельная история просмотра и избранное для всех 4 слотов (main + family)
    const syncAlphaMain = await apiJson(gwLive.baseUrl, '/alapi/sync', {
      method: 'POST',
      token: alphaToken,
      body: {
        profileId: 'main',
        progress: [{
          animeId: 52991, episode: 1, positionMs: 1_400_000, durationMs: 1_440_000,
          watched: true, dubId: 'AniLibria', title: 'Alpha Main Title', updatedAt: now - 50_000,
        }],
        favorites: [{
          animeId: 52991, title: 'Alpha Main Title', status: 'watching', score: '9', updatedAt: now - 50_000,
        }],
        hiddenContinue: { '11061': now - 50_000 },
      },
    });
    assert.equal(syncAlphaMain.status, 200);

    const syncAlphaFam = await apiJson(gwLive.baseUrl, '/alapi/sync', {
      method: 'POST',
      token: alphaToken,
      body: {
        profileId: alphaFamId,
        progress: [{
          animeId: 5114, episode: 3, positionMs: 420_000, durationMs: 1_440_000,
          watched: false, dubId: 'AniDUB', title: 'Alpha Family Title', updatedAt: now - 45_000,
        }],
        favorites: [{
          animeId: 5114, title: 'Alpha Family Title', status: 'planned', score: null, updatedAt: now - 45_000,
        }],
      },
    });
    assert.equal(syncAlphaFam.status, 200);

    const syncBetaMain = await apiJson(gwLive.baseUrl, '/alapi/sync', {
      method: 'POST',
      token: betaToken,
      body: {
        profileId: 'main',
        progress: [{
          animeId: 16498, episode: 1, positionMs: 300_000, durationMs: 1_440_000,
          watched: false, dubId: 'AniLibria', title: 'Beta Main Title', updatedAt: now - 40_000,
        }],
        favorites: [{
          animeId: 16498, title: 'Beta Main Title', status: 'watching', score: '8', updatedAt: now - 40_000,
        }],
        hiddenContinue: { '30276': now - 40_000 },
      },
    });
    assert.equal(syncBetaMain.status, 200);

    const syncBetaFam = await apiJson(gwLive.baseUrl, '/alapi/sync', {
      method: 'POST',
      token: betaToken,
      body: {
        profileId: betaFamId,
        progress: [{
          animeId: 38000, episode: 2, positionMs: 1_400_000, durationMs: 1_440_000,
          watched: true, dubId: 'Studio Band', title: 'Beta Family Title', updatedAt: now - 35_000,
        }],
        favorites: [{
          animeId: 38000, title: 'Beta Family Title', status: 'completed', score: '10', updatedAt: now - 35_000,
        }],
      },
    });
    assert.equal(syncBetaFam.status, 200);

    // 5. Оценки, комментарии, голос, аналитика, баг-репорт, жалоба, телеметрия, воронка и кастомный аватар
    assert.equal((await apiJson(gwLive.baseUrl, '/alapi/rating', {
      method: 'POST', token: alphaToken, body: { animeId: 52991, score: 10 },
    })).status, 200);
    assert.equal((await apiJson(gwLive.baseUrl, '/alapi/rating', {
      method: 'POST', token: betaToken, body: { animeId: 52991, score: 8 },
    })).status, 200);

    const commentAlpha = await apiJson(gwLive.baseUrl, '/alapi/comments', {
      method: 'POST', token: alphaToken, body: { animeId: 52991, text: 'Синтетический комментарий Alpha' },
    });
    assert.equal(commentAlpha.status, 200);
    const commentBeta = await apiJson(gwLive.baseUrl, '/alapi/comments', {
      method: 'POST', token: betaToken, body: { animeId: 52991, text: 'Синтетический комментарий Beta' },
    });
    assert.equal(commentBeta.status, 200);

    // Жалоба Beta на комментарий Alpha (должна обезличиться, сохранив доказательство)
    const reportRes = await apiJson(gwLive.baseUrl, '/alapi/reports', {
      method: 'POST',
      token: betaToken,
      body: { type: 'comment', targetId: commentAlpha.json.id, animeId: '52991', reason: 'Синтетическая жалоба R1' },
    });
    assert.equal(reportRes.status, 200);

    assert.equal((await apiJson(gwLive.baseUrl, '/alapi/votes', {
      method: 'POST', token: alphaToken, body: { featureId: 'ass_subs' },
    })).status, 200);
    assert.equal((await apiJson(gwLive.baseUrl, '/alapi/votes', {
      method: 'POST', token: betaToken, body: { featureId: 'smart_recs' },
    })).status, 200);

    assert.equal((await apiJson(gwLive.baseUrl, '/alapi/analytics/heartbeat', {
      method: 'POST',
      token: alphaToken,
      body: { installId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', platform: 'web', version: 'web', event: 'start' },
    })).status, 200);
    assert.equal((await apiJson(gwLive.baseUrl, '/alapi/analytics/heartbeat', {
      method: 'POST',
      token: betaToken,
      body: { installId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', platform: 'android', version: '1.2.13', event: 'start' },
    })).status, 200);

    assert.equal((await apiJson(gwLive.baseUrl, '/alapi/bugreport', {
      method: 'POST',
      token: alphaToken,
      body: { text: 'Синтетический баг-репорт от Alpha', contact: 'alpha-contact@anipulse-fixture.org', appVersion: '1.2.13' },
    })).status, 200);
    assert.equal((await apiJson(gwLive.baseUrl, '/alapi/bugreport', {
      method: 'POST',
      token: betaToken,
      body: { text: 'Синтетический баг-репорт от Beta', contact: 'beta-contact@anipulse-fixture.org', appVersion: '1.2.13' },
    })).status, 200);

    // Исключённые из бэкапа хранилища: телеметрия воспроизведения, воронка донатов, бинарные аватары
    assert.equal((await apiJson(gwLive.baseUrl, '/alapi/analytics/playback', {
      method: 'POST',
      body: {
        attemptId: 'r1_synth_attempt_001',
        animeId: 16498,
        episode: 1,
        source: 'anilibria',
        quality: '1080',
        playerType: 'hls',
        deviceType: 'web_desktop',
        action: 'first_frame',
        ttffMs: 950,
      },
    })).status, 200);
    assert.equal((await apiJson(gwLive.baseUrl, '/alapi/donate/event', {
      method: 'POST',
      body: { event: 'form_impression', channel: 'web', placement: 'support_page', viewerId: 'synth_viewer_001' },
    })).status, 200);
    fs.writeFileSync(path.join(liveDir, 'avatars', '1.img'), 'synthetic-avatar-alpha');
    fs.writeFileSync(path.join(liveDir, 'avatars', '2.img'), 'synthetic-avatar-beta');

    // 6. Создаём Снимок A (до удаления Alpha и до обновления прогресса Beta)
    const deletionJournalFile = liveDir + '.journal.jsonl';
    const tipA = readAndVerifyDeletionJournal(deletionJournalFile).tip;
    const snapshotA = await createBackup({ dataDir: liveDir, backupDir: backupsADir, keyFile, deletionJournalFile });
    assert.ok(snapshotA && snapshotA.endsWith('.json.gz.enc'));
    const verifyA = verifyBackup(snapshotA, { keyFile });
    assert.equal(verifyA.ok, true);
    assert.equal(verifyA.files.includes('playback-telemetry.json'), false);
    assert.equal(verifyA.files.includes('donate-funnel.json'), false);
    const syncA = readJson(liveDir, 'sync.json').users;
    const betaAtA = new Map();
    if (extraIds) {
      for (const profile of ['main', betaFamId]) {
        const before = await apiJson(gwLive.baseUrl, '/alapi/sync?profileId=' + encodeURIComponent(profile), {
          token: betaToken,
        });
        assert.equal(before.status, 200);
        assert.equal(before.json.profileId, profile);
        assert.equal(before.json.progress.length, 1);
        assert.equal(before.json.favorites.length, 1);
        betaAtA.set(profile, before.json);
      }
      assert.equal(await registerExtra(gwLive, 'BeforeDeletion'), 3);
    }

    // 7. Штатное удаление первого пользователя (SynthAlpha)
    const delAlpha = await apiJson(gwLive.baseUrl, '/alapi/auth/delete-account', {
      method: 'POST',
      token: alphaToken,
      body: { confirm: 'DELETE', password: SYNTH_PASS_ALPHA },
    });
    assert.equal(delAlpha.status, 200);
    assert.equal(delAlpha.json.ok, true);

    const alphaAfterDel = await apiJson(gwLive.baseUrl, '/alapi/auth/me', { token: alphaToken });
    assert.equal(alphaAfterDel.status, 401);
    assert.equal(fs.existsSync(path.join(liveDir, 'avatars', '1.img')), false);
    assert.equal(fs.existsSync(path.join(liveDir, 'avatars', '2.img')), true);

    // 8. Изменяем прогресс второго пользователя (SynthBeta) в основном и семейном профилях
    const afterMutationTs = Date.now();
    const syncBetaMainV2 = await apiJson(gwLive.baseUrl, '/alapi/sync', {
      method: 'POST',
      token: betaToken,
      body: {
        profileId: 'main',
        progress: [
          {
            animeId: 16498, episode: 1, positionMs: 900_000, durationMs: 1_440_000,
            watched: false, dubId: 'AniLibria', title: 'Beta Main Title', updatedAt: afterMutationTs,
          },
          {
            animeId: 16498, episode: 2, positionMs: 1_410_000, durationMs: 1_440_000,
            watched: true, dubId: 'AniLibria', title: 'Beta Main Title', updatedAt: afterMutationTs + 1000,
          },
        ],
        favorites: [
          {
            animeId: 30276, title: 'Beta New Favorite', status: 'planned', score: '9', updatedAt: afterMutationTs + 1000,
          },
        ],
      },
    });
    assert.equal(syncBetaMainV2.status, 200);

    const syncBetaFamV2 = await apiJson(gwLive.baseUrl, '/alapi/sync', {
      method: 'POST',
      token: betaToken,
      body: {
        profileId: betaFamId,
        progress: [{
          animeId: 38000, episode: 3, positionMs: 1_420_000, durationMs: 1_440_000,
          watched: true, dubId: 'Studio Band', title: 'Beta Family Title', updatedAt: afterMutationTs + 2000,
        }],
      },
    });
    assert.equal(syncBetaFamV2.status, 200);
    if (extraIds) assert.equal(await registerExtra(gwLive, 'AfterDeletion'), 4);

    // 9. Создаём Снимок B (после удаления Alpha и обновления Beta)
    const tipB = readAndVerifyDeletionJournal(deletionJournalFile).tip;
    const snapshotB = await createBackup({ dataDir: liveDir, backupDir: backupsBDir, keyFile, deletionJournalFile });
    assert.ok(snapshotB && snapshotB.endsWith('.json.gz.enc'));
    assert.equal(verifyBackup(snapshotB, { keyFile }).ok, true);

    await gwLive.stop();
    gwLive = null;

    await verify({
      workRoot, liveDir, snapshotA, snapshotB, keyFile, tipA, tipB, backupsADir, backupsBDir,
      restoreADir, restoreBDir, alphaFamId, betaFamId, syncA, betaAtA,
    });
  } finally {
    if (gwLive) await gwLive.stop();
    fs.rmSync(workRoot, { recursive: true, force: true });
    assert.equal(fs.existsSync(workRoot), false, 'Временный каталог проверки должен быть полностью удалён');
  }
}

test('R1 [интеграционный]: два синтетических снимка A и B — удаление пользователя 1, обновление пользователя 2, раздельное восстановление и фиксация границ', () => withSnapshotPair(async ({
  snapshotA, snapshotB, keyFile, tipA, tipB, backupsADir, backupsBDir, restoreADir, restoreBDir,
  alphaFamId, betaFamId,
}) => {
  let gwA = null;
  let gwB = null;
  try {
    // 10. R1 сравнивает два исторических состояния. Для каждого берём журнал на момент своего снимка.
    const restoreAtSnapshot = (archive, dir, outDir, expectedDeletionTip) => restoreBackup(archive, {
      outDir, keyFile, expectedDeletionTip, confirmSeq: 2,
      deletionJournalFile: path.join(dir, fs.readdirSync(dir).find(f => f.startsWith('anipulse-deletions-'))),
      outDeletionJournalFile: outDir + '.journal.jsonl',
    });
    const resA = restoreAtSnapshot(snapshotA, backupsADir, restoreADir, tipA);
    const resB = restoreAtSnapshot(snapshotB, backupsBDir, restoreBDir, tipB);
    assert.deepEqual(resA.replayedUserIds, []);
    assert.deepEqual(resB.replayedUserIds, [1]);
    assert.equal(resA.ok, true);
    assert.equal(resB.ok, true);

    // Подтверждаем, что секреты и исключённые файлы не попали ни в один восстановленный каталог
    for (const dir of [restoreADir, restoreBDir]) {
      assert.equal(fs.existsSync(path.join(dir, 'auth-secret')), false);
      assert.equal(fs.existsSync(path.join(dir, 'playback-telemetry.json')), false);
      assert.equal(fs.existsSync(path.join(dir, 'donate-funnel.json')), false);
      assert.equal(fs.existsSync(path.join(dir, 'avatars', '2.img')), false);
    }

    // Поднимаем два независимых изолированных шлюза поверх восстановленных каталогов A и B
    gwA = await startIsolatedGateway(restoreADir);
    gwB = await startIsolatedGateway(restoreBDir);

    // ===== Проверки Снимка B (целевое состояние после удаления Alpha и обновления Beta) =====
    const usersB = readJson(restoreBDir, 'users.json');
    assert.equal(usersB.users.some((u) => u.id === 1), false, 'В снимке B пользователь 1 должен отсутствовать');
    assert.equal(usersB.users.some((u) => u.id === 2), true, 'В снимке B пользователь 2 обязан сохраниться');

    const syncB = readJson(restoreBDir, 'sync.json');
    assert.equal(syncB.users['1'], undefined, 'Основной слот пользователя 1 удалён в B');
    assert.equal(syncB.users[`1::${alphaFamId}`], undefined, 'Семейный слот пользователя 1 удалён в B');
    assert.ok(syncB.users['2'], 'Основной слот пользователя 2 сохранён в B');
    assert.ok(syncB.users[`2::${betaFamId}`], 'Семейный слот пользователя 2 сохранён в B');

    // Поведение связанных записей после удаления в B
    const ratingsB = readJson(restoreBDir, 'ratings.json');
    assert.equal(Object.hasOwn(ratingsB['52991'], '1'), false);
    assert.equal(ratingsB['52991']['2'], 8);

    const commentsB = readJson(restoreBDir, 'comments.json');
    assert.equal(commentsB['52991'].some((c) => c.userId === 1), false);
    assert.equal(commentsB['52991'].some((c) => c.userId === 2), true);

    const votesB = readJson(restoreBDir, 'feature-votes.json');
    assert.equal(Object.hasOwn(votesB.byUser, '1'), false);
    assert.deepEqual(votesB.byUser['2'].picks, ['smart_recs']);

    const analyticsB = readJson(restoreBDir, 'analytics.json');
    assert.equal(analyticsB.installs['aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'].userId, null);
    assert.equal(analyticsB.installs['bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'].userId, 2);

    const bugsB = readJsonl(restoreBDir, 'bug-reports.jsonl');
    const alphaBugB = bugsB.find((b) => b.text.includes('Alpha'));
    const betaBugB = bugsB.find((b) => b.text.includes('Beta'));
    assert.ok(alphaBugB && alphaBugB.userId === null && alphaBugB.contact === '');
    assert.ok(betaBugB && betaBugB.userId === 2 && betaBugB.contact === 'beta-contact@anipulse-fixture.org');

    const reportsB = readJson(restoreBDir, 'reports.json');
    assert.equal(reportsB.items.length, 1);
    assert.equal(reportsB.items[0].targetUserId, null);
    assert.equal(reportsB.items[0].targetNick, 'Удалённый аккаунт');
    assert.equal(reportsB.items[0].snapshot.userId, null);
    assert.equal(reportsB.items[0].snapshot.nick, 'Удалённый аккаунт');

    // Q2-B5 (Вариант A): при удалении аккаунта платежи в donations.json отвязываются в обоих контейнерах с unlinkedGroup
    const donationsB = readJson(restoreBDir, 'donations.json');
    const alphaOp = donationsB.operations.synth_r1_op_alpha_199;
    assert.equal(alphaOp.userId, null);
    assert.equal(alphaOp.grantedUserId, null);
    assert.equal(alphaOp.unlinkedAccount, true);
    assert.match(alphaOp.unlinkedGroup, /^del_[0-9a-f]{16}$/);
    const alphaHist = donationsB.history.find((h) => h.operationId === 'synth_r1_op_alpha_199');
    assert.ok(alphaHist);
    assert.equal(alphaHist.userId, null);
    assert.equal(alphaHist.grantedUserId, null);
    assert.equal(alphaHist.unlinkedAccount, true);
    assert.equal(alphaHist.unlinkedGroup, alphaOp.unlinkedGroup);
    assert.equal(fs.existsSync(path.join(restoreBDir, 'admin-audit.jsonl')), false, 'Самоудаление аккаунта не пишется в admin-audit.jsonl');

    // HTTP-проверка на восстановленном шлюзе B
    const alphaLoginB = await apiJson(gwB.baseUrl, '/alapi/auth/login', {
      method: 'POST',
      body: { login: 'SynthAlpha', password: SYNTH_PASS_ALPHA },
    });
    assert.equal(alphaLoginB.status, 401);

    const betaLoginB = await apiJson(gwB.baseUrl, '/alapi/auth/login', {
      method: 'POST',
      body: { login: 'SynthBeta', password: SYNTH_PASS_BETA },
    });
    assert.equal(betaLoginB.status, 200);
    const betaTokenB = betaLoginB.json.token;

    const betaProfilesB = await apiJson(gwB.baseUrl, '/alapi/profiles', { token: betaTokenB });
    assert.equal(betaProfilesB.status, 200);
    assert.deepEqual(betaProfilesB.json.profiles.map((p) => p.id), ['main', betaFamId]);

    const betaMainSyncB = await apiJson(gwB.baseUrl, '/alapi/sync', { token: betaTokenB });
    assert.equal(betaMainSyncB.status, 200);
    const ep1B = betaMainSyncB.json.progress.find((p) => p.animeId === 16498 && p.episode === 1);
    const ep2B = betaMainSyncB.json.progress.find((p) => p.animeId === 16498 && p.episode === 2);
    assert.equal(ep1B.positionMs, 900_000);
    assert.equal(ep2B.watched, true);
    assert.equal(betaMainSyncB.json.favorites.some((f) => f.animeId === 30276 && f.status === 'planned'), true);
    assert.equal(betaMainSyncB.json.progress.some((p) => p.animeId === 52991 || p.animeId === 5114), false);

    const betaFamSyncB = await apiJson(gwB.baseUrl, `/alapi/sync?profileId=${encodeURIComponent(betaFamId)}`, { token: betaTokenB });
    assert.equal(betaFamSyncB.status, 200);
    assert.equal(betaFamSyncB.json.profileId, betaFamId);
    assert.equal(betaFamSyncB.json.progress.some((p) => p.animeId === 38000 && p.episode === 2), true);
    assert.equal(betaFamSyncB.json.progress.some((p) => p.animeId === 38000 && p.episode === 3 && p.watched), true);
    assert.equal(betaFamSyncB.json.progress.some((p) => p.animeId === 16498), false, 'Основной и семейный профили Beta не смешиваются');

    const donateCfgB = await apiJson(gwB.baseUrl, '/alapi/donate/config');
    assert.equal(donateCfgB.status, 200);
    assert.equal(donateCfgB.json.activeKeepersCount, 1);
    assert.deepEqual(donateCfgB.json.supporters.map((s) => s.nick), ['SynthBeta']);
    // Календарно-независимая проверка операций поддержки в donations.json (не зависит от полуночи/границы месяца)
    assert.equal(donationsB.history.length, 2);
    const totalHistoryRub = donationsB.history.reduce((sum, h) => sum + Number(h.amount || 0), 0);
    assert.equal(totalHistoryRub, 698);
    // Сверка месячных счётчиков с тем же окном moscowMonthBounds, что использует donate.js
    const mskBoundsNow = moscowMonthBounds(Date.now());
    const expectedMonthOps = donationsB.history.filter((h) => {
      const ts = resolveOperationTimestampMs(h);
      return ts >= mskBoundsNow.startMs && ts < mskBoundsNow.endMs;
    });
    const expectedMonthRub = expectedMonthOps.reduce((sum, h) => sum + Number(h.amount || 0), 0);
    const expectedMonthAccounts = new Set(
      expectedMonthOps.map((h) => Number(h.userId)).filter((id) => Number.isSafeInteger(id) && id > 0),
    ).size;
    assert.equal(donateCfgB.json.monthlyCollectedRub, expectedMonthRub);
    assert.equal(donateCfgB.json.operationsThisMonth, expectedMonthOps.length);
    assert.equal(donateCfgB.json.accountsThisMonth, expectedMonthAccounts);
    assert.equal(donateCfgB.json.guestOperationsThisMonth, 0);

    // ===== Проверки Снимка A и различий A vs B =====
    // Ожидаемое свойство старого снимка A без повторного применения удалений:
    // пользователь 1 и его слоты присутствуют в снимке A, а более поздние изменения пользователя 2 отсутствуют.
    // Восстановление этого снимка с более поздним журналом проверяется отдельно в Q2.
    const alphaLoginA = await apiJson(gwA.baseUrl, '/alapi/auth/login', {
      method: 'POST',
      body: { login: 'SynthAlpha', password: SYNTH_PASS_ALPHA },
    });
    assert.equal(alphaLoginA.status, 200, 'В снимке A без повторного применения удалений пользователь 1 присутствует');
    const alphaSyncMainA = await apiJson(gwA.baseUrl, '/alapi/sync', { token: alphaLoginA.json.token });
    const alphaSyncFamA = await apiJson(gwA.baseUrl, `/alapi/sync?profileId=${encodeURIComponent(alphaFamId)}`, { token: alphaLoginA.json.token });
    assert.equal(alphaSyncMainA.json.progress.some((p) => p.animeId === 52991 && p.episode === 1), true);
    assert.equal(alphaSyncFamA.json.progress.some((p) => p.animeId === 5114 && p.episode === 3), true);

    const betaLoginA = await apiJson(gwA.baseUrl, '/alapi/auth/login', {
      method: 'POST',
      body: { login: 'SynthBeta', password: SYNTH_PASS_BETA },
    });
    assert.equal(betaLoginA.status, 200);
    const betaMainSyncA = await apiJson(gwA.baseUrl, '/alapi/sync', { token: betaLoginA.json.token });
    const betaFamSyncA = await apiJson(gwA.baseUrl, `/alapi/sync?profileId=${encodeURIComponent(betaFamId)}`, { token: betaLoginA.json.token });
    assert.equal(betaMainSyncA.json.progress.find((p) => p.animeId === 16498 && p.episode === 1).positionMs, 300_000);
    assert.equal(betaMainSyncA.json.progress.some((p) => p.animeId === 16498 && p.episode === 2), false);
    assert.equal(betaMainSyncA.json.favorites.some((f) => f.animeId === 30276), false);
    assert.equal(betaFamSyncA.json.progress.some((p) => p.animeId === 38000 && p.episode === 3), false);

    const donateCfgA = await apiJson(gwA.baseUrl, '/alapi/donate/config');
    assert.equal(donateCfgA.json.activeKeepersCount, 2);
    assert.equal(donateCfgA.json.supporters.length, 2);

    // Независимость восстановленных каталогов A и B: остановка gwA не влияет на gwB
    await gwA.stop();
    gwA = null;
    const betaHealthB = await apiJson(gwB.baseUrl, '/alapi/auth/me', { token: betaTokenB });
    assert.equal(betaHealthB.status, 200);
    assert.equal(betaHealthB.json.nick, 'SynthBeta');
  } finally {
    if (gwA) await gwA.stop();
    if (gwB) await gwB.stop();
  }
}));

test('Q2: снимок A с журналом B исключает удалённого, сохраняет оба профиля соседа и не повторяет ID', () => withSnapshotPair(async ({
  workRoot, snapshotA, snapshotB, keyFile, tipB, backupsADir, backupsBDir,
  restoreADir, restoreBDir, alphaFamId, betaFamId, syncA, betaAtA,
}) => {
  const alphaFamily = '1::' + alphaFamId;
  const betaFamily = '2::' + betaFamId;
  for (const [slot, id] of [['1', 52991], [alphaFamily, 5114], ['2', 16498], [betaFamily, 38000]]) {
    assert.ok(Object.values(syncA[slot].progress).some(p => p.animeId === id));
    assert.ok(Object.values(syncA[slot].favorites).some(f => f.animeId === id));
  }
  function recover(archive, from, outDir) {
    const files = fs.readdirSync(from).filter(f => /^anipulse-deletions-.*\.jsonl\.gz\.enc$/.test(f));
    assert.equal(files.length, 1);
    return restoreBackup(archive, {
      keyFile, outDir, requireCore: true, expectedDeletionTip: tipB,
      deletionJournalFile: path.join(from, files[0]), outDeletionJournalFile: outDir + '.journal.jsonl',
    });
  }
  const rejected = path.join(workRoot, 'rejected');
  assert.throws(() => recover(snapshotA, backupsADir, rejected), /Deletion journal completeness mismatch/);
  assert.equal(fs.existsSync(rejected), false);
  assert.equal(fs.existsSync(rejected + '.journal.jsonl'), false);

  // Третий номер успел попасть в журнал, четвёртый выдан уже после последнего удаления.
  assert.equal(recover(snapshotB, backupsBDir, restoreBDir).ok, true);
  const highWater = readJson(restoreBDir, 'users.json').seq;
  assert.equal(highWater, 4);
  const syncB = readJson(restoreBDir, 'sync.json').users;
  assert.equal(Object.values(syncB['2'].progress).find(p => p.episode === 1).positionMs, 900_000);
  assert.ok(Object.values(syncB[betaFamily].progress).some(p => p.episode === 3));

  const result = recover(snapshotA, backupsBDir, restoreADir);
  assert.deepEqual(result.replayedUserIds, [1]);
  assert.equal(result.registrationPaused, true);
  assert.equal(result.withdrawalReviewRequired, true);
  const journal = restoreADir + '.journal.jsonl';
  const recovered = readAndVerifyDeletionJournal(journal);
  assert.equal(recovered.tip, tipB);
  assert.equal(recovered.maxSeqFloor, 3);
  const users = readJson(restoreADir, 'users.json');
  assert.deepEqual(users.users.map(u => u.id), [2]);
  assert.equal(users.seq, 3);
  const slots = readJson(restoreADir, 'sync.json').users;
  assert.deepEqual(Object.keys(slots).sort(), ['2', betaFamily]);
  assert.deepEqual(slots['2'], syncA['2']);
  assert.deepEqual(slots[betaFamily], syncA[betaFamily]);

  // В этой фикстуре письменных обращений нет. Только после сверки подтверждаем верхнюю границу из B.
  require('./_withdrawal-review.cjs')(restoreADir, highWater, journal);
  assert.equal(readJson(restoreADir, 'users.json').seq, highWater);
  const gw = await startIsolatedGateway(restoreADir);
  try {
    const login = (login, password) => apiJson(gw.baseUrl, '/alapi/auth/login', {
      method: 'POST', body: { login, password },
    });
    assert.equal((await login('SynthAlpha', SYNTH_PASS_ALPHA)).status, 401);
    const beta = await login('SynthBeta', SYNTH_PASS_BETA);
    assert.equal(beta.status, 200);
    for (const profile of ['main', betaFamId]) {
      const response = await apiJson(gw.baseUrl, '/alapi/sync?profileId=' + encodeURIComponent(profile), {
        token: beta.json.token,
      });
      assert.equal(response.status, 200);
      assert.equal(response.json.profileId, profile);
      assert.deepEqual(response.json.progress, betaAtA.get(profile).progress);
      assert.deepEqual(response.json.favorites, betaAtA.get(profile).favorites);
    }
    assert.equal(await registerExtra(gw, 'AfterRecovery'), highWater + 1);
  } finally {
    await gw.stop();
  }
}, { extraIds: true }));
