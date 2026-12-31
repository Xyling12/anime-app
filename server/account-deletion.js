'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const bugReportStore = require('./bug-report-store');

const DELETION_JOURNAL_SCHEMA_VERSION = 1;
const GENESIS_PREV_HASH = '0'.repeat(64);
const HASH_HEX_RE = /^[0-9a-f]{64}$/;
const TIP_RE = /^(\d+):([0-9a-f]{64})$/;
const ALLOWED_JOURNAL_KEYS = new Set([
  'v',
  'eventSeq',
  'prevHash',
  'userId',
  'deletedAt',
  'seqFloor',
  'source',
  'clearManualSubs',
  'botLinkRevision',
  'entryHash',
]);

/**
 * Разрешает путь append-only журнала удалений аккаунтов.
 * По умолчанию используется `${dataDir}/account-deletions.jsonl`, чтобы локальные тесты
 * на Windows/Linux никогда не писали в `/var/lib/anipulse` (в проде путь задаётся через
 * `Environment=ANIPULSE_DELETION_JOURNAL_FILE=/var/lib/anipulse/account-deletions.jsonl`).
 */
function resolveDeletionJournalFile(dataDir, env = process.env) {
  const fromEnv = env && typeof env.ANIPULSE_DELETION_JOURNAL_FILE === 'string'
    ? env.ANIPULSE_DELETION_JOURNAL_FILE.trim()
    : '';
  if (fromEnv) return path.resolve(fromEnv);
  if (!dataDir) throw new Error('dataDir is required to resolve deletion journal file');
  return path.join(path.resolve(String(dataDir)), 'account-deletions.jsonl');
}

function formatDeletionTip(tipSeq, tipHash) {
  const seq = Number(tipSeq);
  if (!Number.isSafeInteger(seq) || seq < 0) {
    throw new Error(`Invalid deletion tipSeq: ${tipSeq}`);
  }
  const hash = String(tipHash || '').toLowerCase();
  if (!HASH_HEX_RE.test(hash)) {
    throw new Error(`Invalid deletion tipHash: ${tipHash}`);
  }
  return `${seq}:${hash}`;
}

function parseDeletionTip(tipStr) {
  const text = String(tipStr || '').trim().toLowerCase();
  const m = text.match(TIP_RE);
  if (!m) {
    throw new Error(`Invalid expected deletion tip format (expected "<seq>:<64-hex>"): ${tipStr}`);
  }
  const tipSeq = Number(m[1]);
  if (!Number.isSafeInteger(tipSeq) || tipSeq < 0) {
    throw new Error(`Invalid expected deletion tip sequence: ${tipStr}`);
  }
  if (tipSeq === 0 && m[2] !== GENESIS_PREV_HASH) {
    throw new Error('Expected deletion tip with seq 0 must use genesis hash');
  }
  return { tipSeq, tipHash: m[2], tip: `${tipSeq}:${m[2]}` };
}

/**
 * Каноническая сериализация записи журнала удалений без `entryHash` (0 ПДн).
 * `entryHash` = SHA-256(canonicalDeletionEntryPayload(entry)).
 * Для `eventSeq === 1`: `prevHash === GENESIS_PREV_HASH` ("0".repeat(64)).
 * Для `eventSeq > 1`: `prevHash === prevEntry.entryHash`.
 */
function canonicalDeletionEntryPayload(entry) {
  return JSON.stringify({
    v: DELETION_JOURNAL_SCHEMA_VERSION,
    eventSeq: entry.eventSeq,
    prevHash: entry.prevHash,
    userId: entry.userId,
    deletedAt: entry.deletedAt,
    seqFloor: entry.seqFloor,
    source: entry.source,
    // У старых записей поля нет. Не меняем их каноническое представление.
    ...(entry.clearManualSubs === true ? { clearManualSubs: true } : {}),
    ...(entry.botLinkRevision ? { botLinkRevision: entry.botLinkRevision } : {}),
  });
}

function computeDeletionEntryHash(entry) {
  return crypto.createHash('sha256').update(canonicalDeletionEntryPayload(entry), 'utf8').digest('hex');
}

function verifyDeletionJournalText(rawText, label = 'deletion journal') {
  if (typeof rawText !== 'string') {
    throw new Error(`${label}: expected string content`);
  }
  const cleaned = rawText.replace(/^\uFEFF/, '');
  const rawLines = cleaned.split('\n');
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  const entries = [];
  let expectedPrevHash = GENESIS_PREV_HASH;
  let maxUserId = 0;
  let maxSeqFloor = 0;

  for (let i = 0; i < rawLines.length; i++) {
    const lineNo = i + 1;
    const line = rawLines[i].replace(/\r$/, '');
    if (!line.trim()) {
      throw new Error(`${label}: unexpected empty line at line ${lineNo}`);
    }
    let obj;
    try {
      obj = JSON.parse(line);
    } catch (err) {
      throw new Error(`${label}: invalid JSON at line ${lineNo}: ${err.message}`);
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      throw new Error(`${label}: entry at line ${lineNo} must be a JSON object`);
    }
    for (const k of Object.keys(obj)) {
      if (!ALLOWED_JOURNAL_KEYS.has(k)) {
        throw new Error(`${label}: unexpected field "${k}" at line ${lineNo}`);
      }
    }
    if (obj.v !== DELETION_JOURNAL_SCHEMA_VERSION) {
      throw new Error(`${label}: unsupported schema version at line ${lineNo}: ${obj.v}`);
    }
    if (!Number.isSafeInteger(obj.eventSeq) || obj.eventSeq !== lineNo) {
      throw new Error(`${label}: eventSeq mismatch at line ${lineNo} (got ${obj.eventSeq}, expected ${lineNo})`);
    }
    if (typeof obj.prevHash !== 'string' || !HASH_HEX_RE.test(obj.prevHash)) {
      throw new Error(`${label}: invalid prevHash format at line ${lineNo}`);
    }
    if (obj.prevHash !== expectedPrevHash) {
      throw new Error(`${label}: prevHash chain broken at eventSeq ${lineNo}`);
    }
    if (!Number.isSafeInteger(obj.userId) || obj.userId <= 0) {
      throw new Error(`${label}: invalid userId at line ${lineNo}`);
    }
    if (!Number.isSafeInteger(obj.deletedAt) || obj.deletedAt <= 0) {
      throw new Error(`${label}: invalid deletedAt at line ${lineNo}`);
    }
    if (!Number.isSafeInteger(obj.seqFloor) || obj.seqFloor < obj.userId) {
      throw new Error(`${label}: invalid seqFloor at line ${lineNo}`);
    }
    if (typeof obj.source !== 'string' || obj.source.length === 0 || obj.source.length > 64) {
      throw new Error(`${label}: invalid source at line ${lineNo}`);
    }
    if (typeof obj.entryHash !== 'string' || !HASH_HEX_RE.test(obj.entryHash)) {
      throw new Error(`${label}: invalid entryHash format at line ${lineNo}`);
    }
    if (Object.hasOwn(obj, 'clearManualSubs') && obj.clearManualSubs !== true) {
      throw new Error(`${label}: invalid subscription choice at line ${lineNo}`);
    }
    if (Object.hasOwn(obj, 'botLinkRevision') &&
        (typeof obj.botLinkRevision !== 'string' || !/^[a-f0-9]{32}$/.test(obj.botLinkRevision))) {
      throw new Error(`${label}: invalid binding revision at line ${lineNo}`);
    }
    const computedHash = computeDeletionEntryHash(obj);
    if (obj.entryHash !== computedHash) {
      throw new Error(`${label}: entryHash mismatch at eventSeq ${lineNo}`);
    }

    expectedPrevHash = computedHash;
    if (obj.userId > maxUserId) maxUserId = obj.userId;
    if (obj.seqFloor > maxSeqFloor) maxSeqFloor = obj.seqFloor;
    entries.push(obj);
  }

  const tipSeq = entries.length;
  const tipHash = expectedPrevHash;
  return {
    entries,
    count: entries.length,
    tipSeq,
    tipHash,
    tip: formatDeletionTip(tipSeq, tipHash),
    maxUserId,
    maxSeqFloor,
  };
}

function readAndVerifyDeletionJournal(journalFile) {
  if (!journalFile) throw new Error('journalFile path is required');
  const resolved = path.resolve(String(journalFile));
  const raw = fs.readFileSync(resolved, 'utf8');
  return verifyDeletionJournalText(raw, path.basename(resolved));
}

function appendDeletionJournalEntry(journalFile, {
  userId, deletedAt = Date.now(), seqFloor, source = 'self_delete', clearManualSubs = false, botLinkRevision,
}) {
  if (botLinkRevision !== undefined &&
      (typeof botLinkRevision !== 'string' || !/^[a-f0-9]{32}$/.test(botLinkRevision))) {
    throw new Error('Invalid binding revision');
  }
  if (!journalFile) throw new Error('journalFile path is required');
  const uid = Number(userId);
  if (!Number.isSafeInteger(uid) || uid <= 0) {
    throw new Error(`Invalid userId for deletion journal: ${userId}`);
  }
  const ts = Math.trunc(Number(deletedAt) || Date.now());
  if (!Number.isSafeInteger(ts) || ts <= 0) {
    throw new Error(`Invalid deletedAt for deletion journal: ${deletedAt}`);
  }
  const floor = Math.max(uid, Math.trunc(Number(seqFloor) || uid));
  const cleanSource = String(source || 'self_delete').trim().slice(0, 64) || 'self_delete';

  const resolved = path.resolve(String(journalFile));
  const parentDir = path.dirname(resolved);
  if (!fs.existsSync(parentDir)) {
    fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  }

  let prevSeq = 0;
  let prevHash = GENESIS_PREV_HASH;
  if (fs.existsSync(resolved)) {
    const verified = readAndVerifyDeletionJournal(resolved);
    prevSeq = verified.tipSeq;
    prevHash = verified.tipHash;
  }

  const baseEntry = {
    v: DELETION_JOURNAL_SCHEMA_VERSION,
    eventSeq: prevSeq + 1,
    prevHash,
    userId: uid,
    deletedAt: ts,
    seqFloor: floor,
    source: cleanSource,
    ...(clearManualSubs === true ? { clearManualSubs: true } : {}),
    ...(botLinkRevision ? { botLinkRevision } : {}),
  };
  const entry = {
    ...baseEntry,
    entryHash: computeDeletionEntryHash(baseEntry),
  };

  const line = JSON.stringify(entry) + '\n';
  const fd = fs.openSync(resolved, 'a', 0o600);
  try {
    fs.writeSync(fd, line, null, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try { fs.chmodSync(resolved, 0o600); } catch (_) {}

  return {
    entry,
    tipSeq: entry.eventSeq,
    tipHash: entry.entryHash,
    tip: formatDeletionTip(entry.eventSeq, entry.entryHash),
  };
}

// ===== Чистые функции-мутаторы хранилищ (используются и live gateway.js, и offline replay) =====

function normalizeNickLower(nick) {
  return typeof nick === 'string' ? nick.trim().toLowerCase() : '';
}

function removeUserFromUsersDb(db, userId) {
  const uid = Number(userId);
  if (!db || !Array.isArray(db.users)) return { changed: false, removedUser: null };
  let removedUser = null;
  let maxId = Number(db.seq) || 0;
  const kept = [];
  for (const u of db.users) {
    const id = Number(u && u.id) || 0;
    if (id > maxId) maxId = id;
    if (id === uid) {
      removedUser = u;
    } else {
      kept.push(u);
    }
  }
  if (uid > maxId) maxId = uid;
  const changed = removedUser !== null || db.seq !== maxId;
  db.users = kept;
  db.seq = maxId;
  return { changed, removedUser };
}

// Ник мог перейти к другому владельцу. Для старых записей без ID сохраняем поиск по нику.
function matchesDeletedAccount(id, nick, uid, nickLower) {
  const author = Number(id);
  if (Number.isSafeInteger(author) && author > 0) return author === uid;
  return Boolean(nickLower && normalizeNickLower(nick) === nickLower);
}

function anonymizeQuote(quote, uid, nickLower) {
  if (!quote || typeof quote !== 'object' || !matchesDeletedAccount(quote.userId, quote.nick, uid, nickLower)) return false;
  quote.userId = null;
  quote.nick = 'Удалённый аккаунт';
  quote.text = 'Сообщение удалено';
  return true;
}

function purgeUserFromChatDb(chat, userId, nick = '') {
  const uid = Number(userId);
  const nickLower = normalizeNickLower(nick);
  if (!chat || !Array.isArray(chat.messages)) return false;
  let changed = false;
  const nextMessages = [];
  for (const message of chat.messages) {
    if (Number(message && message.userId) === uid) {
      changed = true;
      continue;
    }
    if (anonymizeQuote(message?.replyTo, uid, nickLower)) changed = true;
    nextMessages.push(message);
  }
  chat.messages = nextMessages;
  return changed;
}

function purgeUserFromCommentsDb(comments, userId) {
  const uid = Number(userId);
  if (!comments || typeof comments !== 'object') return false;
  let changed = false;
  for (const key of Object.keys(comments)) {
    if (!Array.isArray(comments[key])) continue;
    const before = comments[key].length;
    comments[key] = comments[key].filter((c) => Number(c && c.userId) !== uid);
    if (comments[key].length !== before) changed = true;
  }
  return changed;
}

function purgeUserFromRatingsDb(ratings, userId) {
  const uid = Number(userId);
  if (!ratings || typeof ratings !== 'object') return false;
  let changed = false;
  for (const votes of Object.values(ratings)) {
    if (!votes || typeof votes !== 'object') continue;
    if (Object.prototype.hasOwnProperty.call(votes, String(uid))) {
      delete votes[String(uid)];
      changed = true;
    }
    if (Object.prototype.hasOwnProperty.call(votes, uid)) {
      delete votes[uid];
      changed = true;
    }
  }
  return changed;
}

function purgeUserFromDmsDb(dms, userId) {
  const uid = Number(userId);
  if (!dms || typeof dms !== 'object') return false;
  let changed = false;
  // Метка прочтения может пережить удаление последнего сообщения диалога.
  for (const store of [dms.threads, dms.lastRead]) {
    for (const key of Object.keys(store || {})) {
      if (!key.split(':').map(Number).includes(uid)) continue;
      delete store[key];
      changed = true;
    }
  }
  return changed;
}

function purgeUserFromFriendsDb(friends, userId) {
  const uid = Number(userId);
  if (!friends || typeof friends !== 'object') return false;
  let changed = false;
  if (Object.prototype.hasOwnProperty.call(friends, String(uid))) {
    delete friends[String(uid)];
    changed = true;
  }
  for (const value of Object.values(friends)) {
    if (!value || typeof value !== 'object') continue;
    const prevFriends = (value.friends || []).length;
    const prevIncoming = (value.incoming || []).length;
    value.friends = (value.friends || []).filter((id) => Number(id) !== uid);
    value.incoming = (value.incoming || []).filter((id) => Number(id) !== uid);
    if (value.friends.length !== prevFriends || value.incoming.length !== prevIncoming) {
      changed = true;
    }
  }
  return changed;
}

// Старый формат оповещения администратора. Удаляем только строку привязки
// с точным номером. Произвольный текст и одноимённые аккаунты не затрагиваем.
function anonymizePaymentNotice(notice, uid) {
  if (notice?.type !== 'system' || notice.from !== 'AniPulse' || typeof notice.text !== 'string') return false;
  const lines = notice.text.split('\n');
  if (lines.length !== 4 ||
      !/^Поддержка «Хранитель» \([^)]+\): \+\d+(?:\.\d+)? ₽(?: \(на счёт \d+(?:\.\d+)? ₽\))?$/.test(lines[0]) ||
      /^Аккаунт: .+ \(ap_([1-9]\d*)\)$/.exec(lines[1])?.[1] !== String(uid) ||
      !/^(?:Хранитель: \+\d+ дн\.|Без статуса «Хранитель» \(сумма ниже 50 ₽\))$/.test(lines[2]) ||
      !/^Операция: \S+$/.test(lines[3])) return false;
  lines[1] = 'Аккаунт: удалён';
  notice.text = lines.join('\n');
  return true;
}

function purgeUserFromNotificationsDb(notifications, userId, nick = '') {
  const uid = Number(userId);
  const nickLower = normalizeNickLower(nick);
  if (!notifications || !notifications.byUser || typeof notifications.byUser !== 'object') return false;
  let changed = false;
  if (Object.prototype.hasOwnProperty.call(notifications.byUser, String(uid))) {
    delete notifications.byUser[String(uid)];
    changed = true;
  }
  for (const ownerId of Object.keys(notifications.byUser)) {
    const list = notifications.byUser[ownerId] || [];
    const filtered = list.filter((n) => {
      if (n?.type !== 'system') return !matchesDeletedAccount(n?.fromUserId, n?.from, uid, nickLower);
      if (anonymizePaymentNotice(n, uid)) changed = true;
      return true;
    });
    if (filtered.length !== list.length) {
      notifications.byUser[ownerId] = filtered;
      changed = true;
    }
  }
  return changed;
}

function purgeUserFromBlocksDb(blocks, userId) {
  const uid = Number(userId);
  if (!blocks || typeof blocks !== 'object') return false;
  let changed = false;
  if (Object.prototype.hasOwnProperty.call(blocks, String(uid))) {
    delete blocks[String(uid)];
    changed = true;
  }
  for (const key of Object.keys(blocks)) {
    const prev = (blocks[key] || []).map(Number);
    const next = prev.filter((id) => id !== uid);
    if (next.length !== prev.length) {
      changed = true;
    }
    blocks[key] = next;
  }
  return changed;
}

function purgeUserFromFeatureVotesDb(votes, userId) {
  const uid = Number(userId);
  if (!votes || !votes.byUser || typeof votes.byUser !== 'object') return false;
  if (Object.prototype.hasOwnProperty.call(votes.byUser, String(uid))) {
    delete votes.byUser[String(uid)];
    return true;
  }
  return false;
}

function purgeUserFromSyncDb(sync, userId) {
  const uid = Number(userId);
  if (!sync || !sync.users || typeof sync.users !== 'object') return false;
  let changed = false;
  if (Object.prototype.hasOwnProperty.call(sync.users, String(uid))) {
    delete sync.users[String(uid)];
    changed = true;
  }
  const familyPrefix = `${uid}::`;
  for (const key of Object.keys(sync.users)) {
    if (key.startsWith(familyPrefix)) {
      delete sync.users[key];
      changed = true;
    }
  }
  return changed;
}

function anonymizeUserInReportsDb(reports, userId, nick = '') {
  const uid = Number(userId);
  const nickLower = normalizeNickLower(nick);
  if (!reports || !Array.isArray(reports.items)) return false;
  let changed = false;
  for (const r of reports.items) {
    if (!r || typeof r !== 'object') continue;
    const isReporter = Number(r.reporterId) === uid;
    if (isReporter) {
      r.reporterId = null;
      r.reporterNick = 'Удалённый аккаунт';
      changed = true;
    }
    const explicitId = Number(r.targetUserId);
    const snapshotId = Number(r.snapshot?.userId);
    const hasSnapshotId = Number.isSafeInteger(snapshotId) && snapshotId > 0;
    const targetId = Number.isSafeInteger(explicitId) && explicitId > 0 ? explicitId : snapshotId;
    const targetsUser = matchesDeletedAccount(targetId, r.targetNick, uid, nickLower);
    if (targetsUser) {
      r.targetUserId = null;
      r.targetNick = 'Удалённый аккаунт';
      // Только у жалобы на профиль targetId содержит ник, в остальных — номер сообщения.
      if (r.type === 'profile' && Object.hasOwn(r, 'targetId')) {
        r.targetId = 'Удалённый аккаунт';
      }
      changed = true;
    }
    const snapshot = r.snapshot;
    if (snapshot && typeof snapshot === 'object') {
      // В копии сообщения автор, адресат и автор цитаты могут быть разными людьми.
      const authorId = hasSnapshotId ? snapshotId : targetId;
      if (hasSnapshotId ? snapshotId === uid : targetsUser) {
        snapshot.userId = null;
        if (Object.hasOwn(snapshot, 'nick')) snapshot.nick = 'Удалённый аккаунт';
        if (Object.hasOwn(snapshot, 'from')) snapshot.from = 'Удалённый аккаунт';
        changed = true;
      }
      if (r.type === 'dm' && isReporter && Number.isSafeInteger(authorId) && authorId > 0 &&
          authorId !== uid && Object.hasOwn(snapshot, 'to')) {
        snapshot.to = 'Удалённый аккаунт';
        changed = true;
      }
      if (anonymizeQuote(snapshot.replyTo, uid, nickLower)) changed = true;
    }
    if (nickLower && String(r.resolvedBy || '').toLowerCase() === nickLower) {
      r.resolvedBy = 'Удалённый аккаунт';
      changed = true;
    }
  }
  return changed;
}

function anonymizeUserInAnalyticsDb(analytics, userId) {
  const uid = Number(userId);
  if (!analytics || !analytics.installs || typeof analytics.installs !== 'object') return false;
  let changed = false;
  for (const install of Object.values(analytics.installs)) {
    if (install && Number(install.userId) === uid) {
      install.userId = null;
      changed = true;
    }
  }
  return changed;
}

/**
 * Отвязка платежей удалённого аккаунта по Варианту A (КП-3):
 * в ОБОИХ контейнерах (`donations.operations[opId]` и `donations.history[]`)
 * обнуляются `userId` и `grantedUserId`, выставляется `unlinkedAccount: true`
 * и общий случайный необратимый групповой маркер `unlinkedGroup: "del_<16-hex>"`
 * для всех платежей одного удалённого пользователя (без хранения исходного `userId`).
 * Идемпотентность вебхуков ЮMoney (`operationId`, суммы, даты, провайдер) сохраняется.
 */
function unlinkDonationsForUser(donationsDb, userId, { unlinkedGroup } = {}) {
  const uid = Number(userId);
  if (!Number.isSafeInteger(uid) || uid <= 0 || !donationsDb || typeof donationsDb !== 'object') {
    return { changed: false, count: 0, unlinkedGroup: null };
  }
  const groupId = (typeof unlinkedGroup === 'string' && /^del_[0-9a-f]{16}$/.test(unlinkedGroup))
    ? unlinkedGroup
    : `del_${crypto.randomBytes(8).toString('hex')}`;

  let changed = false;
  let count = 0;

  if (donationsDb.operations && typeof donationsDb.operations === 'object') {
    for (const op of Object.values(donationsDb.operations)) {
      if (!op || typeof op !== 'object') continue;
      if (Number(op.userId) === uid || Number(op.grantedUserId) === uid) {
        op.userId = null;
        op.grantedUserId = null;
        op.unlinkedAccount = true;
        op.unlinkedGroup = groupId;
        changed = true;
        count += 1;
      }
    }
  }

  if (Array.isArray(donationsDb.history)) {
    for (const item of donationsDb.history) {
      if (!item || typeof item !== 'object') continue;
      if (Number(item.userId) === uid || Number(item.grantedUserId) === uid) {
        item.userId = null;
        item.grantedUserId = null;
        item.unlinkedAccount = true;
        item.unlinkedGroup = groupId;
        changed = true;
        count += 1;
      }
    }
  }

  return { changed, count, unlinkedGroup: changed ? groupId : null };
}

function purgeUserFromOAuthState(oauth, userId) {
  const uid = Number(userId);
  if (!oauth || typeof oauth !== 'object') return false;
  let changed = false;
  for (const key of Object.keys(oauth.codes || {})) {
    if (Number(oauth.codes[key] && oauth.codes[key].userId) === uid) {
      delete oauth.codes[key];
      changed = true;
    }
  }
  for (const key of Object.keys(oauth.tgLink || {})) {
    if (Number(oauth.tgLink[key] && oauth.tgLink[key].userId) === uid) {
      delete oauth.tgLink[key];
      changed = true;
    }
  }
  return changed;
}

// В журнале нет идентификаторов мессенджеров. Используем привязки из снимка
// только при наличии соответствующего пользователя и одного и того же события.
function revocationFromDeletion(user, entry) {
  if (!user || !entry || Number(user.id) !== entry.userId) return null;
  const validId = n => Number.isSafeInteger(Number(n)) && Number(n) > 0 ? Number(n) : null;
  const telegramId = validId(user.telegramId);
  const vkUserId = validId(user.linked?.vk);
  if (!telegramId && !vkUserId) return null;
  return {
    id: entry.entryHash.slice(0, 24),
    createdAt: entry.deletedAt,
    userId: entry.userId,
    telegramId,
    vkUserId,
    clearManualSubs: entry.clearManualSubs === true,
  };
}

function removeUserAvatarFiles(avatarsDir, userId) {
  const uid = Number(userId);
  if (!avatarsDir || !Number.isSafeInteger(uid) || uid <= 0) return { removed: [] };
  const removed = [];
  for (const name of [`${uid}.img`, `banner_${uid}.img`]) {
    const filePath = path.join(avatarsDir, name);
    try {
      fs.unlinkSync(filePath);
      removed.push(name);
    } catch (err) {
      if (!err || err.code !== 'ENOENT') throw err;
    }
  }
  return { removed };
}

function writeJsonAtomicSync(filePath, obj) {
  const tmp = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(obj), { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(tmp, 0o600); } catch (_) {}
  fs.renameSync(tmp, filePath);
  try { fs.chmodSync(filePath, 0o600); } catch (_) {}
}

function readJsonIfExistsSync(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

// Подтверждение доставки относится к конкретному префиксу журнала. После
// перезапуска отправляем его новую вершину, в том числе после временного сбоя.
function createDeletionNotifier({ journalFile, receiptFile, send }) {
  let running;
  return function notify() {
    if (running) return running;
    running = Promise.resolve().then(async () => {
      if (!fs.existsSync(journalFile)) {
        if (fs.existsSync(receiptFile)) throw new Error('Deletion journal unavailable');
        return false;
      }
      const current = readAndVerifyDeletionJournal(journalFile);
      const receipt = readJsonIfExistsSync(receiptFile);
      if (receipt) {
        const { tipSeq, tipHash } = parseDeletionTip(receipt.tip);
        if (current.entries[tipSeq - 1]?.entryHash !== tipHash) {
          throw new Error('Deletion journal diverged from delivery receipt');
        }
        if (receipt.tip === current.tip) return true;
      }
      if (!current.tipSeq || !await send(current.tip)) return false;
      writeJsonAtomicSync(receiptFile, { tip: current.tip });
      return true;
    }).finally(() => { running = undefined; });
    return running;
  };
}

/**
 * Синхронное идемпотентное повторное применение удаления аккаунта к каталогу данных
 * (для offline replay в `backup.js --restore`).
 * Пишет все изменённые файлы прямо и синхронно (включая `analytics.json` и `bug-reports.jsonl`),
 * НЕ создаёт пустые `chat.json` / `dms.json` / `friends.json`, если их нет на диске.
 */
function applyAccountDeletionToDir(dataDir, userId, { nick = '', unlinkDonations = true, deletionEntry = null } = {}) {
  const uid = Number(userId);
  if (!Number.isSafeInteger(uid) || uid <= 0) {
    throw new Error(`Invalid userId for applyAccountDeletionToDir: ${userId}`);
  }
  const resolvedDir = path.resolve(String(dataDir));
  const fp = (name) => path.join(resolvedDir, name);
  const mutatedFiles = [];

  // 1. Читаем users.json, извлекаем nick (если ещё был в старом снимке) для полной чистки ссылок.
  let resolvedNick = String(nick || '').trim();
  const usersFile = fp('users.json');
  const usersDb = readJsonIfExistsSync(usersFile);
  if (usersDb) {
    const { changed, removedUser } = removeUserFromUsersDb(usersDb, uid);
    const revocation = revocationFromDeletion(removedUser, deletionEntry);
    const alreadyApplied = !removedUser && Number.isSafeInteger(usersDb.lastDeletionEventSeq) &&
      usersDb.lastDeletionEventSeq >= deletionEntry?.eventSeq;
    const sameBinding = revocation && deletionEntry.botLinkRevision &&
      removedUser.botLinkRevision === deletionEntry.botLinkRevision;
    if (deletionEntry && !alreadyApplied && !sameBinding &&
        (revocation || deletionEntry.botLinkRevision || deletionEntry.clearManualSubs)) {
      // Привязка могла смениться после снимка. Не отправляем старому адресату.
      writeJsonAtomicSync(fp('bot-reconciliation-required.flag'), { required: true });
    } else if (sameBinding) {
      const queueFile = fp('tg-revocations.json');
      const pending = readJsonIfExistsSync(queueFile) ?? [];
      if (!Array.isArray(pending)) throw new Error('Invalid revocation queue');
      if (!pending.some(item => item.id === revocation.id)) {
        writeJsonAtomicSync(queueFile, [...pending, revocation]);
        mutatedFiles.push('tg-revocations.json');
      }
    }
    if (!resolvedNick && removedUser && removedUser.nick) {
      resolvedNick = String(removedUser.nick);
    }
    if (changed) {
      writeJsonAtomicSync(usersFile, usersDb);
      mutatedFiles.push('users.json');
    }
  }

  // 2. Социальные архивные файлы: изменяем и записываем ТОЛЬКО при fs.existsSync.
  const chatFile = fp('chat.json');
  if (fs.existsSync(chatFile)) {
    const chat = JSON.parse(fs.readFileSync(chatFile, 'utf8'));
    if (purgeUserFromChatDb(chat, uid, resolvedNick)) {
      writeJsonAtomicSync(chatFile, chat);
      mutatedFiles.push('chat.json');
    }
  }

  const dmsFile = fp('dms.json');
  if (fs.existsSync(dmsFile)) {
    const dms = JSON.parse(fs.readFileSync(dmsFile, 'utf8'));
    if (purgeUserFromDmsDb(dms, uid)) {
      writeJsonAtomicSync(dmsFile, dms);
      mutatedFiles.push('dms.json');
    }
  }

  const friendsFile = fp('friends.json');
  if (fs.existsSync(friendsFile)) {
    const friends = JSON.parse(fs.readFileSync(friendsFile, 'utf8'));
    if (purgeUserFromFriendsDb(friends, uid)) {
      writeJsonAtomicSync(friendsFile, friends);
      mutatedFiles.push('friends.json');
    }
  }

  // 3. Остальные JSON-хранилища (только если существуют в каталоге).
  const commentsFile = fp('comments.json');
  if (fs.existsSync(commentsFile)) {
    const comments = JSON.parse(fs.readFileSync(commentsFile, 'utf8'));
    if (purgeUserFromCommentsDb(comments, uid)) {
      writeJsonAtomicSync(commentsFile, comments);
      mutatedFiles.push('comments.json');
    }
  }

  const ratingsFile = fp('ratings.json');
  if (fs.existsSync(ratingsFile)) {
    const ratings = JSON.parse(fs.readFileSync(ratingsFile, 'utf8'));
    if (purgeUserFromRatingsDb(ratings, uid)) {
      writeJsonAtomicSync(ratingsFile, ratings);
      mutatedFiles.push('ratings.json');
    }
  }

  const notifFile = fp('notifications.json');
  if (fs.existsSync(notifFile)) {
    const notifications = JSON.parse(fs.readFileSync(notifFile, 'utf8'));
    if (purgeUserFromNotificationsDb(notifications, uid, resolvedNick)) {
      writeJsonAtomicSync(notifFile, notifications);
      mutatedFiles.push('notifications.json');
    }
  }

  const blocksFile = fp('blocks.json');
  if (fs.existsSync(blocksFile)) {
    const blocks = JSON.parse(fs.readFileSync(blocksFile, 'utf8'));
    if (purgeUserFromBlocksDb(blocks, uid)) {
      writeJsonAtomicSync(blocksFile, blocks);
      mutatedFiles.push('blocks.json');
    }
  }

  const votesFile = fp('feature-votes.json');
  if (fs.existsSync(votesFile)) {
    const votes = JSON.parse(fs.readFileSync(votesFile, 'utf8'));
    if (purgeUserFromFeatureVotesDb(votes, uid)) {
      writeJsonAtomicSync(votesFile, votes);
      mutatedFiles.push('feature-votes.json');
    }
  }

  const syncFile = fp('sync.json');
  if (fs.existsSync(syncFile)) {
    const sync = JSON.parse(fs.readFileSync(syncFile, 'utf8'));
    if (purgeUserFromSyncDb(sync, uid)) {
      writeJsonAtomicSync(syncFile, sync);
      mutatedFiles.push('sync.json');
    }
  }

  const reportsFile = fp('reports.json');
  if (fs.existsSync(reportsFile)) {
    const reports = JSON.parse(fs.readFileSync(reportsFile, 'utf8'));
    if (anonymizeUserInReportsDb(reports, uid, resolvedNick)) {
      writeJsonAtomicSync(reportsFile, reports);
      mutatedFiles.push('reports.json');
    }
  }

  // Прямая синхронная запись analytics.json (без зависимости от асинхронного кэша analyticsStore).
  const analyticsFile = fp('analytics.json');
  if (fs.existsSync(analyticsFile)) {
    const analytics = JSON.parse(fs.readFileSync(analyticsFile, 'utf8'));
    if (anonymizeUserInAnalyticsDb(analytics, uid)) {
      writeJsonAtomicSync(analyticsFile, analytics);
      mutatedFiles.push('analytics.json');
    }
  }

  // Прямая синхронная анонимизация bug-reports.jsonl.
  const bugReportsFile = fp('bug-reports.jsonl');
  if (fs.existsSync(bugReportsFile)) {
    if (bugReportStore.anonymizeUser(bugReportsFile, uid) > 0) {
      mutatedFiles.push('bug-reports.jsonl');
    }
  }

  // Отвязка платежей в donations.json (Вариант A, КП-3).
  if (unlinkDonations) {
    const donationsFile = fp('donations.json');
    if (fs.existsSync(donationsFile)) {
      const donations = JSON.parse(fs.readFileSync(donationsFile, 'utf8'));
      const res = unlinkDonationsForUser(donations, uid);
      if (res.changed) {
        writeJsonAtomicSync(donationsFile, donations);
        mutatedFiles.push('donations.json');
      }
    }
  }

  const oauthFile = fp('oauth-state.json');
  if (fs.existsSync(oauthFile)) {
    const oauth = JSON.parse(fs.readFileSync(oauthFile, 'utf8'));
    if (purgeUserFromOAuthState(oauth, uid)) {
      writeJsonAtomicSync(oauthFile, oauth);
      mutatedFiles.push('oauth-state.json');
    }
  }

  const avatarsDir = fp('avatars');
  const { removed: removedAvatars } = removeUserAvatarFiles(avatarsDir, uid);

  return {
    userId: uid,
    mutatedFiles,
    removedAvatars,
  };
}

module.exports = {
  DELETION_JOURNAL_SCHEMA_VERSION,
  GENESIS_PREV_HASH,
  resolveDeletionJournalFile,
  formatDeletionTip,
  parseDeletionTip,
  canonicalDeletionEntryPayload,
  computeDeletionEntryHash,
  verifyDeletionJournalText,
  readAndVerifyDeletionJournal,
  appendDeletionJournalEntry,
  removeUserFromUsersDb,
  purgeUserFromChatDb,
  purgeUserFromCommentsDb,
  purgeUserFromRatingsDb,
  purgeUserFromDmsDb,
  purgeUserFromFriendsDb,
  purgeUserFromNotificationsDb,
  purgeUserFromBlocksDb,
  purgeUserFromFeatureVotesDb,
  purgeUserFromSyncDb,
  anonymizeUserInReportsDb,
  anonymizeUserInAnalyticsDb,
  unlinkDonationsForUser,
  purgeUserFromOAuthState,
  removeUserAvatarFiles,
  revocationFromDeletion,
  createDeletionNotifier,
  applyAccountDeletionToDir,
};
