// Проверка старых сериализаторов с текущим шлюзом. Запускать отдельно от Gradle и Next.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomBytes, scryptSync } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import sandboxTools from '../server/tests/_gateway-sandbox.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const cache = path.join(process.env.GRADLE_USER_HOME || path.join(os.homedir(), '.gradle'), 'caches/modules-2/files-2.1');
const versions = [
  ['1.2.1', 'c18ee995a43ddf387005596142155ac2bc19acd7', false, false],
  ['1.2.7', '7dd68910f6aa9031c0749a121aa59decaa70eef8', true, false],
  ['1.2.8', '4f4d68e53485a741272f310ff0cb63350ca163ad', true, true],
  ['1.2.13', '67a80f5ea6a42edd987c4988e6e5da0e035e7035', true, true],
];
function jar(group, name, version) {
  const dir = path.join(cache, group, name, version);
  const target = name + '-' + version + '.jar';
  const hit = fs.readdirSync(dir).map(it => path.join(dir, it, target)).find(it => fs.existsSync(it));
  assert.ok(hit, 'Нужен кэш Gradle для ' + target);
  return hit;
}

function source(ref, file) {
  const result = spawnSync('git', ['show', ref + ':' + file], { cwd: root, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, 'Недоступна история Git для ' + ref.slice(0, 7));
  return result.stdout.replaceAll('\r', '');
}

function model(version, ref, family, split) {
  assert.ok(source(ref, 'app/build.gradle.kts').includes('versionName = "' + version + '"'));
  const api = source(ref, 'app/src/main/java/com/anipulse/app/data/' + (split ? 'gateway/SyncGatewayApi.kt' : 'GatewayApi.kt'));
  const types = ['SyncedProgress', 'SyncedFavorite', 'SyncPayload'];
  if (family) types.push('FamilyProfileDto', 'FamilyProfilesResponse');
  const declarations = types.map(type => {
    const start = api.indexOf('@Serializable\ndata class ' + type + '(');
    const end = api.indexOf('\n)', start);
    assert.ok(start >= 0 && end > start, type + ' отсутствует в ' + version);
    return api.slice(start, end + 2);
  });
  const result = [
    'package v' + version.replaceAll('.', '_'),
    'import kotlinx.serialization.*',
    'import kotlinx.serialization.json.Json',
    ...declarations,
    'fun main(args: Array<String>) {',
    '  val json = Json { ignoreUnknownKeys = true; coerceInputValues = true }',
    '  val profile = args[0]',
    '  val index = args[1].toLong()',
    '  val ts = args[2].toLong()',
    '  if (args[3] == "write") {',
    '    val payload = SyncPayload(',
    family ? '      profileId = profile,' : '',
    '      progress = listOf(SyncedProgress(animeId = index, episode = 2, positionMs = 32100, durationMs = 90000, updatedAt = ts)),',
    '      favorites = listOf(SyncedFavorite(animeId = index, title = "Fixture", status = "planned", updatedAt = ts)),',
    '      hiddenContinue = mapOf(index.toString() to ts))',
    '    println(json.encodeToString(payload))',
    '    return',
    '  }',
    '  val lines = System.`in`.bufferedReader()',
    family ? '  val profiles = json.decodeFromString<FamilyProfilesResponse>(lines.readLine()); check(profiles.profiles.any { it.id == profile })' : '',
    '  repeat(2) {',
    '    val payload = json.decodeFromString<SyncPayload>(lines.readLine())',
    family ? '    check(payload.profileId == profile)' : '',
    '    val row = payload.progress.single()',
    '    check(row.animeId == index && row.episode == 2 && row.positionMs == 32100L && !row.deleted)',
    '    check(payload.favorites.single().let { it.animeId == index && it.status == "planned" && !it.deleted })',
    '    check(payload.hiddenContinue[index.toString()] == ts)',
    '  }',
    '  println("OK")',
    '}',
  ];
  return result.join('\n');
}

function compile(dir) {
  const kotlin = name => jar('org.jetbrains.kotlin', 'kotlin-' + name, '2.0.21');
  const serialization = name => jar('org.jetbrains.kotlinx', 'kotlinx-serialization-' + name + '-jvm', '1.7.3');
  const runtime = [kotlin('stdlib'), serialization('core'), serialization('json')];
  const compiler = [kotlin('compiler-embeddable'), kotlin('script-runtime'), kotlin('daemon-embeddable'),
    jar('org.jetbrains.kotlin', 'kotlin-reflect', '1.6.10'), jar('org.jetbrains.intellij.deps', 'trove4j', '1.0.20200330'),
    jar('org.jetbrains.kotlinx', 'kotlinx-coroutines-core-jvm', '1.6.4'), jar('org.jetbrains', 'annotations', '13.0'), ...runtime];
  const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'java') : 'java';
  const execute = (args, input = '') => {
    const r = spawnSync(java, ['-Djava.io.tmpdir=' + dir, '-Xmx512m', ...args], {
      input, cwd: dir, windowsHide: true, encoding: 'utf8', timeout: 90000,
    });
    if (r.status !== 0) {
      const line = r.stderr?.match(/Client\.kt:\d+(?::\d+)?|[\w.]+(?:Error|Exception)\b/);
      throw new Error('Проверка Kotlin завершилась с ошибкой ' + (line?.[0] || r.error?.code || r.status));
    }
    return r.stdout.trim();
  };
  const files = versions.map(row => {
    const sub = path.join(dir, row[0]);
    fs.mkdirSync(sub);
    const name = path.join(sub, 'Client.kt');
    fs.writeFileSync(name, model(...row));
    return name;
  });
  const out = path.join(dir, 'classes');
  execute(['-cp', compiler.join(path.delimiter), 'org.jetbrains.kotlin.cli.jvm.K2JVMCompiler',
    '-no-stdlib', '-no-reflect', '-classpath', runtime.join(path.delimiter),
    '-Xplugin=' + kotlin('serialization-compiler-plugin-embeddable'), '-d', out, ...files]);
  return (version, profile, id, timestamp, action, values = []) =>
    execute(['-cp', [out, ...runtime].join(path.delimiter), 'v' + version.replaceAll('.', '_') + '.ClientKt',
      profile, String(id), String(timestamp), action], values.map(v => JSON.stringify(v)).join('\n') + '\n');
}

test('Q2: старые модели Kotlin и локальный gateway', async t => {
  const temp = path.join(root, 'qa-report');
  fs.mkdirSync(temp, { recursive: true });
  const dir = fs.mkdtempSync(path.join(temp, 'legacy-sync-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  for (const key of ['TEMP', 'TMP', 'TMPDIR']) process.env[key] = dir;
  const client = compile(dir);
  for (const [version, , family] of versions) {
    await t.test(version, async sub => {
      const salt = randomBytes(12).toString('hex');
      const password = randomBytes(18).toString('hex');
      const login = 'LegacyFixture';
      const { api } = await sandboxTools.sandbox(sub, { users: [{
        id: 1, nick: login, email: 'legacy@test.local', emailVerified: true,
        pass: salt + ':' + scryptSync(password, salt, 32).toString('hex'),
        plusUntil: Date.now() + 86400000, paidKeeper: true,
      }] });
      const { token } = await api('auth/login', null, { login, password });
      const profile = (await api('profiles', token, { action: 'create', name: 'Зал' })).profile.id;
      const second = 'sync?profileId=' + profile;
      for (const slot of family ? ['main', profile] : ['main']) {
        const id = slot === 'main' ? 111 : 222;
        const timestamp = Date.now() - 1500;
        const payload = JSON.parse(client(version, slot, id, timestamp, 'write'));
        if (!family) assert.equal(Object.hasOwn(payload, 'profileId'), false);
        const saved = await api('sync', token, payload);
        const loaded = await api(slot === 'main' ? 'sync' : second, token);
        const list = family ? [await api('profiles', token)] : [];
        assert.equal(client(version, slot, id, timestamp, 'read', [...list, saved, loaded]), 'OK');
      }
      assert.equal((await api('sync', token)).progress[0].animeId, 111);
      assert.equal((await api(second, token)).progress.length, family ? 1 : 0);
      await api('profiles', token, { action: 'delete', id: profile });
      await api(second, token, undefined, 409);
      assert.equal((await api('sync', token)).progress[0].animeId, 111);
    });
  }
});
