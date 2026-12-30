// Q2-A1…A3. Читаем только штатные сведения Android, без соединения по адресу и без запуска приложения.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const help = 'node scripts/qa-device-check.mjs [--list | [--transport N] [--expect tv|mobile]]';
const failure = (reason, extra = {}) => ({ ready: false, reason, ...extra });
const idPattern = /^[1-9]\d{0,8}$/;
const validName = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const validAbi = /^(?:arm64-v8a|armeabi-v7a|armeabi|x86_64|x86|riscv64)$/;

function options(args) {
  const parsed = {};
  for (let i = 0; i < args.length; i += 2) {
    const value = args[i + 1];
    if (args[i] === '--transport' && !parsed.id && idPattern.test(value)) parsed.id = value;
    else if (args[i] === '--expect' && !parsed.expect && ['tv', 'mobile'].includes(value)) parsed.expect = value;
    else return null;
  }
  return parsed;
}

function releaseTarget() {
  const gradle = readFileSync(new URL('../app/build.gradle.kts', import.meta.url), 'utf8');
  const block = gradle.match(/defaultConfig\s*\{([\s\S]*?)^\s*\}/m)?.[1] ?? '';
  const versionCode = Number(block.match(/^\s*versionCode\s*=\s*(\d+)\s*$/m)?.[1]);
  const versionName = block.match(/^\s*versionName\s*=\s*"([^"]+)"\s*$/m)?.[1];
  const minSdk = Number(block.match(/^\s*minSdk\s*=\s*(\d+)\s*$/m)?.[1]);
  const abis = block.match(/^\s*abiFilters\s*\+=\s*listOf\(([^)]+)\)/m)?.[1]
    ?.split(',').map(s => s.trim().replace(/^"([^"]+)"$/, '$1'));
  if (!/^\s*applicationId\s*=\s*"com\.anipulse\.app"\s*$/m.test(block) || !minSdk ||
      !versionCode || !validName.test(versionName) || !abis?.every(abi => validAbi.test(abi))) return null;
  return { versionCode, versionName, minSdk, abis };
}

function platformAdb() {
  const roots = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT,
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Android', 'Sdk'),
    join(homedir(), 'Android', 'Sdk'), join(homedir(), 'Library', 'Android', 'sdk')];
  const exe = roots.filter(root => root && isAbsolute(root))
    .map(root => join(root, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb'))
    .find(path => existsSync(path));
  if (!exe) return null;
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(ADB_SERVER_SOCKET|ANDROID_ADB_SERVER_ADDRESS|ANDROID_ADB_SERVER_PORT|ANDROID_SERIAL|ADB_TRACE)$/i.test(key)) delete env[key];
  }
  return args => {
    const child = spawnSync(exe, args, {
      env, encoding: 'utf8', windowsHide: true, shell: false, timeout: 8000, maxBuffer: 512 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (child.error || child.status !== 0) throw new Error('adb');
    return child.stdout.trim();
  };
}

function devices(run) {
  const lines = run(['devices', '-l']).trim().split(/\r?\n/);
  if (lines.shift()?.trim() !== 'List of devices attached') throw new Error('devices');
  return lines.filter(line => line.trim()).map(line => {
    const [serial, status] = line.trim().split(/\s+/);
    const id = line.match(/(?:^|\s)transport_id:([1-9]\d{0,8})(?:\s|$)/)?.[1] ?? null;
    const state = ['device', 'offline', 'unauthorized', 'recovery', 'bootloader'].includes(status) ? status : 'unknown';
    return { serial, id, state };
  });
}

function installerHint(value) {
  const name = value?.toLowerCase() ?? '';
  if (name === 'ru.vk.store' || name.includes('rustore')) return 'rustore';
  if (/browser|chrome|firefox|opera|vivaldi/.test(name)) return 'browser';
  if (name.includes('yandex')) return 'yandex_possible';
  if (/telegram|nekogram|ayugram/.test(name)) return 'telegram';
  if (name === 'com.android.vending') return 'google_play';
  if (name.includes('4pda')) return '4pda';
  return 'unknown';
}

function inspect(run, device, target, expect) {
  const shell = (...args) => run(['-t', device.id, 'shell', ...args]);
  const prop = name => shell('getprop', name).trim();
  if (prop('sys.boot_completed') !== '1') return failure('Загрузка Android не завершена.');
  const sdkValue = prop('ro.build.version.sdk');
  const sdk = /^\d{1,3}$/.test(sdkValue) ? Number(sdkValue) : null;
  const abis = (prop('ro.product.cpu.abilist') || prop('ro.product.cpu.abi')).split(',').filter(abi => validAbi.test(abi));
  const virtual = /^(emulator-|localhost:|127\.|\[::1\]:)/i.test(device.serial) ||
    (abis[0]?.startsWith('x86') && abis.some(abi => abi.startsWith('arm'))) ||
    prop('ro.kernel.qemu') === '1' || prop('ro.boot.qemu') === '1' ||
    /goldfish|ranchu|vbox|bluestacks/i.test(prop('ro.hardware'));
  const features = shell('pm', 'list', 'features');
  const config = shell('am', 'get-config').match(/^config:\s*(\S+)/m)?.[1] ?? '';
  const sw = Number(config.match(/\bsw(\d+)dp\b/)?.[1]);
  const tv = /^feature:android\.(?:software\.leanback(?:_only)?|hardware\.type\.television)(?:=|\s|$)/m.test(features) ||
    /\btelevision\b/.test(config);
  const touch = /^feature:android\.hardware\.touchscreen(?:=|\s|$)/m.test(features);
  const other = /^feature:android\.hardware\.type\.(?:automotive|watch|pc)(?:=|\s|$)/m.test(features);
  const type = tv ? 'tv' : !touch || other ? 'unknown' : !sw ? 'mobile' : sw >= 600 ? 'tablet' : 'phone';
  const result = { type, sdk, abis, virtualSuspected: virtual, target, signature: 'unverified' };
  if (virtual) return failure('Есть признаки эмулятора или локального перенаправления.', result);
  if (type === 'unknown' || (expect && (expect === 'tv') !== tv)) return failure('Тип устройства не подтверждён.', result);
  if (!(sdk >= target.minSdk) || !abis.some(abi => target.abis.includes(abi))) {
    return failure('Не подтверждены минимальный SDK или ABI релиза.', result);
  }
  const packages = shell('pm', 'list', 'packages', '-i', '--user', 'current', 'com.anipulse.app');
  const installed = packages.split(/\r?\n/).find(line => /^package:com\.anipulse\.app(?:\s|$)/.test(line));
  if (!installed) return failure('Установка AniPulse для текущего пользователя не подтверждена.', result);
  const installer = installerHint(installed.match(/\binstaller=(\S+)/)?.[1]);
  // Отбираем строки на устройстве. Имена пользователей, пути и сведения о подписи не нужны.
  const details = shell("dumpsys package com.anipulse.app | grep -E '^[[:space:]]*(Package \\[|versionCode=|versionName=)'");
  const record = details.split(/^\s*Package \[/m).slice(1).find(part => part.startsWith('com.anipulse.app]'));
  const code = record?.match(/^\s*versionCode=(\d{1,10})\b/m)?.[1];
  const name = record?.match(/^\s*versionName=(\S+)/m)?.[1];
  if (!Number(code) || !validName.test(name)) return failure('Версия пакета не подтверждена.', result);
  const versionCode = Number(code);
  const relation = versionCode > target.versionCode ? 'newer' : versionCode < target.versionCode ? 'older'
    : name === target.versionName ? 'same' : 'conflict';
  const info = { ...result, installed: { versionCode, versionName: name, installer }, relation };
  if (relation === 'newer' || relation === 'conflict') return failure('Локальная версия ниже установленной или расходится с ней.', info);
  return { ready: true, ...info };
}

export function checkDevice(args, run) {
  if (args.length === 1 && args[0] === '--help') return { help };
  const listing = args.length === 1 && args[0] === '--list';
  const selection = listing ? {} : options(args);
  if (!selection) return failure(help);
  try {
    const target = releaseTarget();
    if (!target) return failure('Не удалось сверить параметры релиза в Gradle.');
    run ??= platformAdb();
    if (!run) return failure('Не найден SDK Platform-Tools. Укажите ANDROID_HOME.');
    const all = devices(run);
    const transports = all.map(({ id, state }) => ({ id, state }));
    if (listing) return { transports };
    if (!all.length) return failure('Устройств в ADB нет.');
    if (all.length > 1 && !selection.id) return failure('Выберите устройство через --transport N.', { transports });
    const matches = all.filter(device => !selection.id || selection.id === device.id);
    const device = matches[0];
    if (matches.length !== 1 || !device?.id || device.state !== 'device') {
      return failure('Выбранный транспорт недоступен или не авторизован.', { transports });
    }
    const report = inspect(run, device, target, selection.expect);
    const current = devices(run).filter(candidate => candidate.id === device.id);
    if (current.length !== 1 || current[0].serial !== device.serial || current[0].state !== 'device') {
      return failure('Устройство изменилось во время проверки.');
    }
    return report;
  } catch {
    return failure('Не удалось получить сведения. Проверьте SDK и доступность ADB.');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = checkDevice(process.argv.slice(2));
  console.log(JSON.stringify(result, null, 2));
  if (result.ready === false) process.exitCode = 1;
}
