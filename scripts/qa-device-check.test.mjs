import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkDevice } from './qa-device-check.mjs';

const release = JSON.parse(readFileSync(new URL('../server/app-version.json', import.meta.url), 'utf8'));
const serial = 'private-serial';
const address = [192, 0, 2, 1].join('.') + ':5555';
const first = serial + ' device model:private-model transport_id:7';
const second = address + ' device transport_id:9';
const list = (...rows) => ['List of devices attached', ...rows].join('\r\n');
const details = "dumpsys package com.anipulse.app | grep -E '^[[:space:]]*(Package \\[|versionCode=|versionName=)'";
const packages = 'pm list packages -i --user current com.anipulse.app';
const base = {
  'getprop sys.boot_completed': '1',
  'getprop ro.build.version.sdk': '30',
  'getprop ro.product.cpu.abilist': 'arm64-v8a,armeabi-v7a',
  'getprop ro.kernel.qemu': '',
  'getprop ro.boot.qemu': '',
  'getprop ro.hardware': 'private-hardware',
  'pm list features': 'feature:android.hardware.touchscreen\r\nfeature:private-data',
  'am get-config': 'config: private-locale-sw411dp-normal-portrait',
  [packages]: 'package:com.anipulse.app.qa installer=private-test\npackage:com.anipulse.app installer=ru.vk.store',
  [details]: '  Package [com.anipulse.app.qa] (private-test):\n    versionCode=9999\n    versionName=debug\n' +
    '  Package [com.anipulse.app] (private-data):\n    versionCode=' + release.versionCode +
    ' minSdk=26\n    versionName=' + release.versionName,
};

function fixture(args, overrides = {}, devices = list(first), after = devices) {
  const calls = [];
  let firstList = true;
  const data = { ...base, ...overrides };
  const report = checkDevice(args, command => {
    calls.push(command);
    if (command.join(' ') === 'devices -l') {
      const current = firstList ? devices : after;
      firstList = false;
      return current;
    }
    return data[command.slice(3).join(' ')];
  });
  const output = JSON.stringify(report);
  for (const sensitive of ['private-', address, 'com.anipulse.app', 'ru.vk.store']) assert.ok(!output.includes(sensitive));
  for (const command of calls) {
    if (command[0] === 'devices') assert.deepEqual(command, ['devices', '-l']);
    else {
      assert.deepEqual(command.slice(0, 3), ['-t', args.includes('9') ? '9' : '7', 'shell']);
      assert.ok(Object.hasOwn(data, command.slice(3).join(' ')));
    }
  }
  return { report, calls };
}

test('Обычный телефон и актуальный релиз. Только разрешённое чтение с проверкой транспорта в конце', () => {
  const { report, calls } = fixture(['--expect', 'mobile']);
  assert.equal(report.ready, true);
  assert.equal(report.signature, 'unverified');
  assert.equal(report.type, 'phone');
  assert.equal(report.relation, 'same');
  assert.equal(report.installed.installer, 'rustore');
  assert.equal(report.target.versionCode, release.versionCode);
  assert.equal(report.target.versionName, release.versionName);
  assert.deepEqual(calls.at(-1), ['devices', '-l']);
});

test('Несколько устройств, автономный список и явный выбор телевизора с более ранней версией', () => {
  const all = list(first, second);
  for (const args of [[], ['--list'], ['--transport', '8']]) {
    const { report, calls } = fixture(args, {}, all);
    assert.equal(calls.length, 1);
    assert.ok(!report.ready);
    assert.deepEqual(report.transports.map(row => row.id), ['7', '9']);
  }
  const { report } = fixture(['--transport', '9', '--expect', 'tv'], {
    'pm list features': 'feature:android.software.leanback',
    [details]: 'Package [com.anipulse.app]\nversionCode=' + (release.versionCode - 1) + '\nversionName=1.0.0',
    [packages]: 'package:com.anipulse.app installer=private-yandex',
  }, all);
  assert.equal(report.ready, true);
  assert.equal(report.type, 'tv');
  assert.equal(report.relation, 'older');
  assert.equal(report.installed.installer, 'yandex_possible');
});

test('Нет доступного транспорта или изменился серийный номер под тем же номером транспорта', () => {
  for (const row of ['', serial + ' offline transport_id:7', serial + ' unauthorized transport_id:7', serial + ' device']) {
    const { report, calls } = fixture([], {}, list(row));
    assert.equal(report.ready, false);
    assert.equal(calls.length, 1);
  }
  assert.equal(fixture([], {}, list(first), list(second.replace(':9', ':7'))).report.ready, false);
});

test('Фильтр не допускает адресов, произвольных команд и неоднозначных флагов', () => {
  for (const args of [['--transport', address], ['--transport', '1 -s'], ['--transport', '7', '--transport', '9'],
    ['--list', '--expect', 'tv'], ['--expect', 'other'], ['connect'], ['install']]) {
    const { report, calls } = fixture(args);
    assert.equal(report.ready, false);
    assert.equal(calls.length, 0);
  }
});

test('Неготовность, эмулятор, неподдерживаемая среда и отсутствие обычного пакета', () => {
  for (const override of [
    { 'getprop sys.boot_completed': '0' }, { 'getprop ro.build.version.sdk': '25' },
    { 'getprop ro.product.cpu.abilist': 'x86_64' }, { 'getprop ro.product.cpu.abilist': 'x86,armeabi-v7a' },
    { 'getprop ro.boot.qemu': '1' }, { 'pm list features': 'feature:android.hardware.type.watch' },
    { [packages]: 'package:com.anipulse.app.qa installer=private-test' },
    { [details]: 'Package [com.anipulse.app.qa]\nversionCode=1\nversionName=1.2.3' },
    { [details]: base[details].replace(release.versionName, 'private-version') },
  ]) assert.equal(fixture([], override).report.ready, false);
  assert.equal(fixture(['--expect', 'tv']).report.ready, false);
  assert.equal(fixture([], {}, list(first.replace(serial, 'emulator-5554'))).report.ready, false);
});

test('Планшет, неизвестный установщик, более новая версия или конфликт имени при том же коде', () => {
  const { report } = fixture([], {
    'am get-config': 'config: sw600dp-large',
    [packages]: 'package:com.anipulse.app installer=private-installer',
  });
  assert.equal(report.type, 'tablet');
  assert.equal(report.installed.installer, 'unknown');
  for (const [relation, code] of [['newer', release.versionCode + 1], ['conflict', release.versionCode]]) {
    const check = fixture([], { [details]: 'Package [com.anipulse.app]\nversionCode=' + code + '\nversionName=9.9.9' });
    assert.equal(check.report.ready, false);
    assert.equal(check.report.relation, relation);
  }
});

test('Текст исключений ADB не попадает в отчёт', () => {
  const report = checkDevice([], () => { throw new Error(serial + address); });
  assert.equal(report.ready, false);
  assert.ok(!JSON.stringify(report).includes(serial));
  assert.ok(!JSON.stringify(report).includes(address));
});
