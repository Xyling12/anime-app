// Локальная проверка трёх соседних репозиториев. Без выкладки и смены версии.
import { spawnSync } from "node:child_process";
import { checkTestEvents, networkSummary } from "./q1-verify.mjs";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(import.meta.url);
const app = resolve(dirname(script), "..");
const parent = dirname(app);
const web = join(parent, "anipulse-web");
const reports = join(app, "qa-report", "stabilization");

export function plan(mode, env = process.env) {
  if (!["check", "verify"].includes(mode)) throw new Error("Команда: node scripts/stabilize.mjs [check|verify]");
  const ps = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass"];
  const preflight = [...ps, "-File", join(app, "scripts/preflight.ps1")];
  const steps = [
    ["baseline", app, [...preflight, "-RunAuditBaseline"]],
    ["pipeline", app, [process.execPath, "--test", "scripts/stabilize.test.mjs"]],
  ];
  if (mode === "verify") steps.push(
    ["unit", app, [...preflight, "-RunTests"]],
    ["web-build", web, env.QA_OFFLINE === "1"
      ? [process.execPath, "scripts/qa-offline-build.mjs"]
      : [...ps, "-Command", "pnpm.cmd run build; exit $LASTEXITCODE"]],
    ["web-regression", web, [...ps, "-Command", "pnpm.cmd run test:regression; exit $LASTEXITCODE"]],
  );
  return steps;
}

function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  if (result.status !== 0) throw new Error("Ошибка Git: " + args[0]);
  return result.stdout.trimEnd();
}

function revision(name) {
  const cwd = join(parent, name);
  const changes = git(cwd, "status", "--porcelain=v1", "--untracked-files=all", "-z");
  return { name, head: git(cwd, "rev-parse", "HEAD"), dirty: changes.length > 0 };
}

export function execute(steps, run, save) {
  const results = steps.map(([name]) => ({ name, state: "SKIP" }));
  for (const [i, [name, cwd, [file, ...args]]] of steps.entries()) {
    const row = results[i];
    row.state = "RUNNING";
    save(results);
    const start = Date.now();
    const code = run(name, cwd, file, args, row);
    row.seconds = Math.round((Date.now() - start) / 1000);
    row.code = code;
    row.state = code === 0 ? "PASS" : "FAIL";
    save(results);
    if (code !== 0) return 1;
  }
  return 0;
}

// Те же ограничения, что в Q1. Журнал содержит только виды событий без адресов.
export function localTestEnv(base, dir) {
  if (base.QA_OFFLINE !== "1") return base;
  return {
    ...base,
    Q1_NETWORK_LOG: join(dir, "network.log"),
    NODE_OPTIONS: '--require="' + join(app, "scripts", "q1-local.cjs").replaceAll("\\", "/") + '"',
    PYTHONPATH: [join(app, "scripts", "q1-python"), base.PYTHONPATH].filter(Boolean).join(delimiter),
    PYTHONUTF8: "1",
    npm_config_offline: "true",
    COREPACK_ENABLE_NETWORK: "0",
  };
}

// Сохраняем только счётчики и место сбоя. Тексты ошибок и имена кейсов
// с параметрами не должны оставаться в отчёте после удаления временных файлов.
export function regressionEnv(env, file) {
  const reporter = new URL("./q1-events.mjs", import.meta.url).href;
  return { ...env, NODE_OPTIONS: [
    env.NODE_OPTIONS, "--test-reporter=spec", "--test-reporter-destination=stdout",
    '--test-reporter="' + reporter + '"',
    '--test-reporter-destination="' + file.replaceAll("\\", "/") + '"',
  ].filter(Boolean).join(" ") };
}

export function regressionSummary(file) {
  try {
    const events = readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).map(s => JSON.parse(s));
    if (events.some(e => !["pass", "fail", "skip"].includes(e.state) ||
        typeof e.name !== "string" || typeof e.fileOnly !== "boolean" ||
        !Number.isSafeInteger(e.depth) || e.depth < 0)) throw new Error();
    const { ok, counts } = checkTestEvents(events);
    const failed = events.filter(e => e.state !== "pass");
    const locations = failed.map(e => e.location).filter(loc => /^[\w.-]+\.test\.mjs:\d+$/.test(loc));
    return { ok: ok && counts.topLevel > 0 && !failed.length, counts, locations: [...new Set(locations)].slice(0, 12) };
  } catch {
    return { ok: false, reason: "missing_or_invalid_test_events" };
  }
}

export function offlineStep(log, offset, name) {
  const contents = existsSync(log) ? readFileSync(log, "utf8") : "";
  const counts = networkSummary(contents.slice(offset));
  // Предварительная проверка PowerShell может завершиться без запуска Node.
  const ok = contents.length >= offset && !counts.blocked && (name === "baseline" || counts.nodes > 0);
  return { ok, counts, offset: contents.length };
}

function main() {
  const mode = process.argv[2] ?? "check";
  const steps = plan(mode);
  if (process.argv.length > 3) throw new Error("Укажите один режим");
  const started = new Date().toISOString();
  const repos = ["anime-app", "anipulse-web", "AnimuPuls_TG"].map(revision);
  mkdirSync(reports, { recursive: true });
  const dir = mkdtempSync(join(reports, started.replace(/[:.]/g, "-") + "-" + mode + "-"));
  const file = join(dir, "result.json");
  const tmp = join(dir, "tmp");
  mkdirSync(tmp);
  const env = { ...localTestEnv(process.env, dir), TEMP: tmp, TMP: tmp, TMPDIR: tmp, NEXT_TELEMETRY_DISABLED: "1",
    PYTHONPYCACHEPREFIX: join(tmp, "pycache"), PYTEST_ADDOPTS: "-p no:cacheprovider" };
  let offset = 0;
  const save = results => writeFileSync(file, JSON.stringify({ started, mode, offline: env.QA_OFFLINE === "1", repos, results }, null, 2) + "\n");
  console.log("Отчёт:", file);
  try {
    return execute(steps, (name, cwd, cmd, args, row) => {
      console.log("---", name);
      const events = name === "web-regression" ? join(tmp, "web-events.jsonl") : null;
      const childEnv = events ? regressionEnv(env, events) : env;
      const child = spawnSync(cmd, args, { cwd, env: childEnv, stdio: "inherit", windowsHide: true });
      if (child.error) console.error(name, child.error.code);
      if (env.QA_OFFLINE === "1") {
        const network = offlineStep(env.Q1_NETWORK_LOG, offset, name);
        offset = network.offset;
        row.network = network.counts;
        if (!network.ok) {
          console.error("Не подтверждена изоляция шага", name, "отклонено обращений", network.counts.blocked);
          return child.status || 1;
        }
      }
      if (events) {
        row.tests = regressionSummary(events);
        if (!row.tests.ok) return child.status || 1;
      }
      return child.status ?? 1;
    }, save);
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  try { process.exitCode = main(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
