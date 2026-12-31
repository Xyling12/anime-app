import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { execute, plan, localTestEnv } from "./stabilize.mjs";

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
  const code = execute(plan("verify"), (_name, _cwd, file, args) => {
    commands.push([file, ...args].join(" "));
    return 0;
  }, () => {});
  assert.equal(code, 0);
  assert.match(commands[2], /-RunTests/);
  assert.match(commands[3], /pnpm.cmd run build/);
  assert.match(commands[4], /pnpm.cmd run test:regression/);
  assert.doesNotMatch(commands.join(" "), /deploy|publish|--remote|global-qa|qa-canary/i);
});
