// Холодный запуск только тестового пакета на Android TV с локальным стендом.
// Заранее перевести QA в фон и остановить. Скрипт не останавливает приложения.
import { execFileSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';

const [transport, episode, ...extra] = process.argv.slice(2);
const pkg = 'com.anipulse.app.qa';
function adb(...args) {
  try {
    return execFileSync(process.env.ADB || 'adb', ['-t', transport, ...args], {
      encoding: 'utf8', windowsHide: true, timeout: 35000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    throw new Error('Не удалось выполнить команду на ТВ');
  }
}
function shell(command) { return adb('shell', command); }
function pid() { return shell(`pidof ${pkg} || true`); }
function guard(processId) {
  if (pid() !== processId || !shell('dumpsys window | grep mCurrentFocus').includes(pkg + '/')) {
    throw new Error('Процесс или активное окно QA изменилось');
  }
}

try {
  if (!/^[1-9]\d*$/.test(transport) || !/^[1-9]\d?$/.test(episode) || Number(episode) > 28 || extra.length) {
    throw new Error('Укажите числовой transport_id ТВ и номер тестовой серии от 1 до 28');
  }
  if (!shell('pm list features').includes('android.software.leanback')) throw new Error('Нужен Android TV');
  if (!shell('pm path ' + pkg).startsWith('package:')) throw new Error('Нет пакета QA');
  if (!/\btcp:18443\s+tcp:18443\s*$/m.test(adb('reverse', '--list'))) throw new Error('Нет проброса на стенд');
  if (pid()) throw new Error('Для холодного запуска нужен остановленный QA');

  // Intent адресован конкретной Activity QA. Время на ТВ и в ExoPlayer отсчитывается от загрузки ОС.
  const result = shell('cat /proc/uptime; am start -W -a android.intent.action.VIEW ' +
    `-d https://anipulsetv.ru/watch/56524/${episode} -n ${pkg}/com.anipulse.app.MainActivity`);
  const start = Math.round(Number(result.split(/\s/)[0]) * 1000);
  const totalTimeMs = Number(result.match(/TotalTime:\s*(\d+)/)?.[1]);
  const processId = pid();
  if (!Number.isFinite(start) || !(totalTimeMs > 0) || !/^\d+$/.test(processId) ||
      !result.includes('Status: ok') || !/LaunchState:\s*COLD/.test(result)) {
    throw new Error('Не подтверждён холодный запуск');
  }
  for (let attempt = 0; ; attempt++) {
    guard(processId);
    const markers = shell(`logcat -d --pid=${processId} -s AniPulseQA:I`);
    const first = [...markers.matchAll(/frameMs=(\d+)/g)].map(m => Number(m[1])).find(t => t >= start);
    if (first != null) {
      console.log(JSON.stringify({ totalTimeMs, firstFrameMs: first - start }));
      break;
    }
    if (attempt >= 45) throw new Error('Таймаут первого кадра QA');
    await wait(500);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
