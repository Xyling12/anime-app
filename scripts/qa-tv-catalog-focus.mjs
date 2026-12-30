// На ТВ вручную выберите постер в «Каталоге». Запуск: node scripts/qa-tv-catalog-focus.mjs <transport_id> [--qa]
// Не записываем дерево экрана, названия, адрес устройства или вывод adb.
import { execFileSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';

const [transport, flag, ...rest] = process.argv.slice(2);
const pkg = flag === '--qa' ? 'com.anipulse.app.qa' : 'com.anipulse.app';
function adb(...args) {
  try {
    return execFileSync(process.env.ADB || 'adb', ['-t', transport, ...args], {
      encoding: 'utf8', windowsHide: true, timeout: 16000, maxBuffer: 6_000_000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    throw new Error('Не удалось прочитать состояние ТВ или передать команду');
  }
}
function guard() {
  const focus = adb('shell', 'dumpsys', 'window').split('\n').find(line => line.includes('mCurrentFocus='));
  if (!focus?.includes(pkg + '/')) throw new Error('На переднем плане другое окно');
}
function read() {
  guard();
  const xml = adb('exec-out', 'uiautomator', 'dump', '/dev/tty');
  return Array.from(xml.matchAll(/<node ([^>]+)>/g), m =>
    Object.fromEntries(Array.from(m[1].matchAll(/([\w-]+)="([^"]*)"/g), a => [a[1], a[2]]))
  ).filter(node => node.package === pkg);
}
function poster(rows) {
  if (rows.filter(v => v.text === 'Каталог').length < 2) return;
  const card = rows.find(v => v.focused === 'true' && v.clickable === 'true');
  if (!card) return;
  const [l, t, r, b] = card.bounds.match(/\d+/g).map(Number);
  if (b - t < r - l) return;
  const children = rows.filter(v => {
    const [x, y, u, z] = v.bounds.match(/\d+/g).map(Number);
    return x >= l && u <= r && y >= t && z <= b;
  });
  // Сопоставляем подпись и описание постера внутри фокуса. Координаты после возврата могут измениться.
  return children.find(v => v.text && children.some(c => c['content-desc'] === v.text))?.text;
}

try {
  if (!/^\d+$/.test(transport) || (flag && flag !== '--qa') || rest.length) throw new Error('Укажите transport_id и при необходимости --qa');
  if (!adb('shell', 'pm', 'list', 'features').includes('android.software.leanback')) throw new Error('Нужен Android TV');
  const before = poster(read());
  if (!before) throw new Error('Выберите видимую карточку в каталоге');
  guard();
  adb('shell', 'input', 'keyevent', 'KEYCODE_DPAD_CENTER');
  await wait(1600);
  const detail = read();
  if (!detail.some(v => [v.text, v['content-desc']].includes('Назад')) || poster(detail)) {
    throw new Error('Экран описания не подтверждён');
  }
  guard();
  adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
  await wait(1400);
  if (poster(read()) !== before) throw new Error('Фокус не вернулся на исходный постер');
  console.log('TV-FOCUS-01 PASS');
} catch (error) {
  console.error('TV-FOCUS-01 FAIL', error.message);
  process.exitCode = 1;
}
