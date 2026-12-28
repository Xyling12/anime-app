import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { execute, plan } from "./stabilize.mjs";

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
