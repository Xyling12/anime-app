import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execute, plan, localTestEnv, offlineStep, regressionEnv, regressionSummary } from "./stabilize.mjs";

test("в отчёте регрессии остаются только счётчики и файл со строкой сбоя", t => {
  const dir = mkdtempSync(join(tmpdir(), "q2-regression-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "events with space.jsonl");
  const fixture = join(dir, "synthetic.test.mjs");
  const run = body => {
    writeFileSync(fixture, 'import test from "node:test";\n' + body);
    const env = regressionEnv(process.env, file);
    // Вложенный раннер должен запустить фикстуру как самостоятельный набор.
    delete env.NODE_TEST_CONTEXT;
    const child = spawnSync(process.execPath, ["--test", fixture], {
      env, windowsHide: true, encoding: "utf8",
    });
    return { status: child.status, summary: regressionSummary(file) };
  };
  assert.equal(regressionSummary(file).ok, false);
  writeFileSync(file, "broken");
  assert.equal(regressionSummary(file).ok, false);
  writeFileSync(file, JSON.stringify({ state: "pass" }));
  assert.equal(regressionSummary(file).ok, false);
  assert.equal(run("").summary.ok, false);
  const passed = run('test("one", () => {});');
  assert.equal(passed.status, 0);
  assert.equal(passed.summary.ok, true);
  assert.equal(passed.summary.counts.pass, 1);
  const failed = run('test("PRIVATE_CASE", () => { throw Error("PRIVATE_DETAIL") });');
  assert.equal(failed.status, 1);
  assert.equal(failed.summary.ok, false);
  assert.equal(failed.summary.counts.fail, 1);
  assert.deepEqual(failed.summary.locations, ["synthetic.test.mjs:2"]);
  assert.ok(!JSON.stringify(failed.summary).includes("PRIVATE"));
  const skip = run('test("one", () => {}); test.skip("two", () => {});');
  assert.equal(skip.status, 0);
  assert.equal(skip.summary.ok, false);
  assert.equal(skip.summary.counts.skip, 1);
});

test("офлайн-режим подключает ограничения Node и Python только для дочерних проверок", () => {
  const base = { QA_OFFLINE: "1", PYTHONPATH: "extra" };
  const env = localTestEnv(base, "run");
  assert.equal(base.NODE_OPTIONS, undefined);
  assert.match(env.NODE_OPTIONS, /--require=".*q1-local\.cjs"/);
  assert.match(env.PYTHONPATH, /q1-python[;:]extra$/);
  assert.match(env.Q1_NETWORK_LOG, /network\.log$/);
  assert.equal(env.COREPACK_ENABLE_NETWORK, "0");
  assert.equal(env.npm_config_offline, "true");
  assert.deepEqual(localTestEnv({}, "run"), {});
});

test("проверка синтаксиса шлюза не запускает его и не требует базы", () => {
  const gateway = fileURLToPath(new URL("../server/gateway.js", import.meta.url));
  const guard = fileURLToPath(new URL("./q1-local.cjs", import.meta.url));
  const env = { ...process.env, ANIPULSE_DATA_DIR: "" };
  const result = spawnSync(process.execPath, ["--check", gateway], {
    windowsHide: true, env: { ...env, NODE_OPTIONS: '--require="' + guard.replaceAll("\\", "/") + '"' },
  });
  assert.equal(result.status, 0);
});

test("пустой запуск global-qa не выдаёт успех по старым артефактам", { skip: process.platform !== "win32" }, () => {
  const file = fileURLToPath(new URL("./global-qa.ps1", import.meta.url));
  const result = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file,
    "-SkipWeb", "-SkipCanary", "-SkipAndroid", "-SkipUnit"], { windowsHide: true });
  assert.equal(result.status, 2);
});

test("быстрый режим не запускает сборки, неизвестный режим отклоняется", () => {
  assert.deepEqual(plan("check").map(([name]) => name), ["baseline", "pipeline"]);
  assert.throws(() => plan("release"));
});

test("после сбоя сборки веб-регрессия не запускается на старом кеше", () => {
  let final;
  const ran = [];
  const code = execute(plan("verify"), name => {
    ran.push(name);
    return name === "web-build" ? 7 : 0;
  }, results => { final = structuredClone(results); });
  assert.equal(code, 1);
  assert.deepEqual(ran, ["baseline", "pipeline", "unit", "web-build"]);
  assert.deepEqual(final.map(r => r.state), ["PASS", "PASS", "PASS", "FAIL", "SKIP"]);
  assert.equal(final[3].code, 7);
});

test("последовательно выполняются проверки, сборка сайта и тесты готовой сборки", () => {
  const commands = [];
  const code = execute(plan("verify", {}), (_name, _cwd, file, args) => {
    commands.push([file, ...args].join(" "));
    return 0;
  }, () => {});
  assert.equal(code, 0);
  assert.match(commands[2], /-RunTests/);
  assert.match(commands[3], /pnpm.cmd run build/);
  assert.match(commands[4], /pnpm.cmd run test:regression/);
  assert.doesNotMatch(commands.join(" "), /deploy|publish|--remote|global-qa|qa-canary/i);
});

test("автономная сборка использует тестовый каталог, блокировка сети останавливает прогон", t => {
  const steps = plan("verify", { QA_OFFLINE: "1" });
  assert.deepEqual(steps[3][2], [process.execPath, "scripts/qa-offline-build.mjs"]);
  const dir = mkdtempSync(join(tmpdir(), "q2-offline-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, "network.log");
  assert.equal(offlineStep(log, 0, "web-build").ok, false);
  writeFileSync(log, "node\ngateway\n");
  const unit = offlineStep(log, 0, "unit");
  assert.equal(unit.ok, true);
  assert.equal(offlineStep(log, unit.offset, "web-build").ok, false);
  writeFileSync(log, "node\ngateway\nnode\nblocked-tcp\n");
  const build = offlineStep(log, unit.offset, "web-build");
  assert.equal(build.counts.nodes, 1);
  assert.equal(build.counts.gateways, 0);
  assert.equal(build.counts.blocked, 1);
  assert.equal(build.ok, false);
});
