// Личное учение владельца. Не запускаем шлюз и не подтверждаем регистрацию.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const backup = require('../server/backup.js');
const { parseDeletionTip, readAndVerifyDeletionJournal } = require('../server/account-deletion.js');

function checkPath(file, directory = false) {
  if (!file || !path.isAbsolute(file) || file.split(/[\\/]/).includes('..') ||
      /^(?:[\\/]{2})/.test(file) || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(file))) {
    throw new Error('path');
  }
  const resolved = path.resolve(file);
  const root = path.parse(resolved).root;
  if (root === resolved) throw new Error('root');
  let current = root;
  for (const part of resolved.slice(root.length).split(path.sep)) {
    current = path.join(current, part);
    if (fs.lstatSync(current).isSymbolicLink()) throw new Error('link');
  }
  if (path.relative(resolved, fs.realpathSync.native(resolved))) throw new Error('redirect');
  const stat = fs.lstatSync(resolved);
  if (!directory) {
    if (!stat.isFile() || !stat.size) throw new Error('input');
  } else if (!stat.isDirectory() || fs.readdirSync(resolved).length ||
      (process.geteuid && (stat.uid !== process.geteuid() || (stat.mode & 0o077)))) {
    throw new Error('workspace');
  }
  return resolved;
}

// Для старых снимков сверяем независимо записанные суммы именно тех двух
// зашифрованных копий, которые пойдут на восстановление в закрытом каталоге.
function stagePair(dir, main, avatars, proof) {
  const hashes = fs.readFileSync(checkPath(proof), 'utf8').trim().split(/\r?\n/);
  if (hashes.length !== 2 || hashes.some(h => !/^[a-f0-9]{64}$/i.test(h))) throw new Error('proof');
  return [main, avatars].map((source, i) => {
    const target = path.join(dir, i ? 'images.tar.gz.enc' : 'main.json.gz.enc');
    const bytes = fs.readFileSync(source);
    if (createHash('sha256').update(bytes).digest('hex') !== hashes[i].toLowerCase()) {
      throw new Error('pair');
    }
    fs.writeFileSync(target, bytes, { flag: 'wx', mode: 0o600 });
    return target;
  });
}

function rehearse() {
  const fields = ['source', 'deletion-journal', 'avatars-archive', 'key-file', 'tip-file', 'work-dir'];
  const { values, tokens } = parseArgs({
    options: Object.fromEntries([...fields, 'legacy-pair-file'].map(name => [name, { type: 'string' }])),
    tokens: true, allowPositionals: false, strict: true,
  });
  if (tokens.length !== Object.keys(values).length || fields.some(name => !values[name])) throw new Error('arguments');
  const proof = values['legacy-pair-file'];
  const [main, events, avatars, keyFile, tipFile, work] =
    fields.map(name => checkPath(values[name], name === 'work-dir'));
  if (!main.endsWith('.json.gz.enc') || !events.endsWith('.jsonl.gz.enc') ||
      !avatars.endsWith('.tar.gz.enc')) throw new Error('encrypted streams');
  const { tip } = parseDeletionTip(fs.readFileSync(tipFile, 'utf8'));

  const dir = fs.mkdtempSync(path.join(work, 'gateway-check-'));
  try {
    const [snapshot, images] = proof === undefined ? [main, avatars] : stagePair(dir, main, avatars, proof);
    const journal = path.join(dir, 'account-deletions.jsonl');
    const options = {
      requireCore: true, keyFile, outDir: dir, deletionJournalFile: events,
      expectedDeletionTip: tip, outDeletionJournalFile: journal, quietLegacy: true,
    };
    const result = backup.restoreBackup(snapshot, options);
    const before = JSON.parse(fs.readFileSync(path.join(dir, 'registration-paused.flag'), 'utf8'));
    if (!before.expectedImages && !proof) throw new Error('unconfirmed images');
    backup.restoreAvatars(images, options);
    const paused = JSON.parse(fs.readFileSync(path.join(dir, 'registration-paused.flag'), 'utf8'));
    const replay = readAndVerifyDeletionJournal(journal);
    const db = backup.validateUsers(fs.readFileSync(path.join(dir, 'users.json'), 'utf8'));
    const owners = new Set(db.users.map(u => u.id));
    if (!result.registrationPaused || !result.sessionsInvalidated || !result.withdrawalReviewRequired ||
        paused.restoring || !paused.withdrawalReviewId || !paused.avatarReceipt || !paused.restoreReceipt ||
        paused.journalTip !== tip || replay.tip !== tip || replay.tipSeq !== db.lastDeletionEventSeq ||
        db.seq < paused.seqFloor || replay.entries.some(e => owners.has(e.userId))) throw new Error('replay');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
  if (fs.readdirSync(work).length) throw new Error('cleanup');
}

let ok = false;
try {
  rehearse();
  ok = true;
} catch {
  // Исключения могут содержать пути, фрагменты JSON или метку журнала.
  process.exitCode = 1;
}
console.log(JSON.stringify({ ok, operation: 'rehearse' }));
