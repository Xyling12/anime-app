'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const bash = process.platform === 'win32'
  ? path.join(process.env.ProgramFiles || 'C:/Program Files', 'Git/bin/bash.exe')
  : '/bin/bash';
const driftScript = path.resolve(__dirname, '../deploy/check-deploy-drift.sh');
const files = [
  'requirements.txt',
  'bot/main.py', 'bot/db.py', 'bot/history_keys.py', 'bot/unsub_journal.py', 'bot/plus_bridge.py',
  'bot/handlers/callbacks.py', 'bot/handlers/subscriptions.py',
  'vk_bot/main.py', 'vk_bot/client.py', 'vk_bot/handlers.py', 'vk_bot/keyboards.py',
  'vk_bot/store.py', 'vk_bot/offline_check.py',
  'shorts/content.py', 'scripts/flush_pending_comments.py',
  'scripts/local_bot_check.py', 'scripts/local_vk_check.py',
  'scripts/backup_bot_data.py', 'deploy/anipulse-bot-backup-sync.sh',
];

test('Q2: сверка файлов ботов обнаруживает расхождения и неполный ответ без соединения с VPS', {
  skip: !fs.existsSync(bash) && 'Требуется Bash или Git for Windows',
}, t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-drift-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));
  fs.copyFileSync(driftScript, path.join(tmp, 'check.sh'));
  fs.mkdirSync(path.join(tmp, 'anime-app'));
  for (const dir of ['AnimuPuls_TG', 'remote']) {
    for (const file of files) {
      const dest = path.join(tmp, dir, file);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, file + (dir === 'remote' ? '\n' : '\r\n'));
    }
  }
  // Выполняем тот же обработчик входного списка в одноразовой папке. SSH не нужен.
  const script = `
    set -uo pipefail
    ssh() { exit 97; }
    source ./check.sh
    REPO_DIR="$PWD/anime-app"
    TMP_DIR="$PWD"
    NL_HOST=fixture
    ssh_run_on() {
      [[ "$1" == fixture ]] || return 98
      case "$case_id" in
        interrupted) return 1 ;;
        truncated) return 0 ;;
        missing) return 44 ;;
        partial) printf 'requirements.txt\\n'; return 255 ;;
      esac
      bash --noprofile --norc -c 'cd() { [[ "$1" == /opt/anipulse/AnimuPuls_TG ]] && builtin cd remote; }
      '"$2"
    }
    for case_id in clean changed interrupted truncated; do
      if [[ "$case_id" == changed ]]; then
        printf 'changed\\n' > remote/bot/history_keys.py
        mv remote/vk_bot/store.py remote/vk_bot/not-installed.py
        printf 'changed\\n' > remote/shorts/content.py
      fi
      checked=0 drift=0 unverified=0
      compare_bot_sources
      echo "$case_id $checked $drift $unverified"
    done
    for case_id in missing partial; do
      checked=0 drift=0 unverified=0
      compare_host fixture /fixture/requirements.txt ../AnimuPuls_TG/requirements.txt fixture
      echo "$case_id $checked $drift $unverified"
    done
  `;
  const result = spawnSync(bash, ['--noprofile', '--norc', '-c', script], {
    cwd: tmp, encoding: 'utf8', windowsHide: true, timeout: 30000,
    env: { ...process.env, BASH_ENV: '', ENV: '' },
  });
  assert.equal(result.status, 0, result.stderr);
  const summaries = result.stdout.split(/\r?\n/).filter(line => /^[a-z]+ \d/.test(line));
  assert.deepEqual(summaries, [
    `clean ${files.length} 0 0`, `changed ${files.length} 3 0`, 'interrupted 0 0 1', 'truncated 1 0 1',
    'missing 1 1 0', 'partial 1 0 1',
  ]);
});
