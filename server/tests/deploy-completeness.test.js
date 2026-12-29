'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..', '..');
const serverDir = path.join(root, 'server');
const deployDocPath = path.join(serverDir, 'deploy', 'DEPLOY.md');
const driftScriptPath = path.join(serverDir, 'deploy', 'check-deploy-drift.sh');
const securityConfPath = path.join(serverDir, 'deploy', 'anipulse-gateway.security.conf');

function parseDeployModules(markdown) {
  const m = markdown.match(/^MODULES="([^"]+)"/m);
  assert.ok(m, 'DEPLOY.md must define MODULES="..."');
  return m[1].trim().split(/\s+/).filter(Boolean);
}

function collectRelativeRequires(sourceText) {
  const specs = [];
  for (const match of sourceText.matchAll(/require\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
    specs.push(match[1]);
  }
  return specs;
}

function verifyCleanStageRecursive(entryFile, moduleNames) {
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'anipulse-deploy-stage-'));
  try {
    for (const mod of moduleNames) {
      const src = path.join(serverDir, mod);
      assert.equal(fs.existsSync(src), true, `missing source module server/${mod}`);
      fs.copyFileSync(src, path.join(stageDir, mod));
    }

    const visited = new Set();
    const queue = [path.join(stageDir, entryFile)];
    const missing = [];

    while (queue.length > 0) {
      const curFile = queue.shift();
      if (visited.has(curFile)) continue;
      visited.add(curFile);

      const syntax = spawnSync(process.execPath, ['--check', curFile], { encoding: 'utf8' });
      assert.equal(syntax.status, 0, `node --check failed for ${path.basename(curFile)}: ${syntax.stderr}`);

      const req = createRequire(curFile);
      const src = fs.readFileSync(curFile, 'utf8');
      for (const spec of collectRelativeRequires(src)) {
        assert.equal(
          spec.startsWith('./'),
          true,
          `${path.basename(curFile)} must not require parent-directory relative module: ${spec}`,
        );
        let resolved;
        try {
          resolved = req.resolve(spec);
        } catch (_) {
          missing.push(`${path.basename(curFile)} -> ${spec}`);
          continue;
        }
        assert.equal(
          path.dirname(resolved),
          stageDir,
          `resolved module ${resolved} escaped clean staging dir ${stageDir}`,
        );
        if (!visited.has(resolved)) {
          queue.push(resolved);
        }
      }
    }

    return { missing, visitedCount: visited.size };
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

test('DEPLOY.md MODULES stages cleanly into an empty directory and resolves every recursive gateway.js require', () => {
  const deployDoc = fs.readFileSync(deployDocPath, 'utf8');
  const modules = parseDeployModules(deployDoc);
  const uniqueModules = new Set(modules);
  assert.equal(uniqueModules.size, modules.length, 'DEPLOY.md MODULES must not contain duplicate entries');
  assert.equal(uniqueModules.has('gateway.js'), true);
  assert.equal(uniqueModules.has('playback-telemetry.js'), true);
  assert.equal(uniqueModules.has('donate-funnel.js'), true);

  const stageResult = verifyCleanStageRecursive('gateway.js', modules);
  assert.deepEqual(stageResult.missing, [], `unresolved recursive requires in clean stage: ${stageResult.missing.join(', ')}`);
  assert.ok(stageResult.visitedCount >= 15, `expected gateway dependency graph >= 15 modules, got ${stageResult.visitedCount}`);

  // Отдельно проверяем NL HLS-ретранслятор из раздела 4 DEPLOY.md
  const relayMatch = deployDoc.match(/scp\s+((?:server\/[a-z0-9._-]+\.js\s+)+)/i);
  assert.ok(relayMatch, 'DEPLOY.md must list NL relay scp modules');
  const relayModules = relayMatch[1]
    .trim()
    .split(/\s+/)
    .map((p) => p.replace(/^server\//, ''));
  const relayStage = verifyCleanStageRecursive('hls-relay.js', relayModules);
  assert.deepEqual(relayStage.missing, [], `unresolved NL relay requires: ${relayStage.missing.join(', ')}`);
});

test('all server/*.js gateway modules stay synchronized across DEPLOY.md, check-deploy-drift.sh, and ReadOnlyPaths', () => {
  const deployDoc = fs.readFileSync(deployDocPath, 'utf8');
  const driftScript = fs.readFileSync(driftScriptPath, 'utf8');
  const securityConf = fs.readFileSync(securityConfPath, 'utf8');

  const deployModules = new Set(parseDeployModules(deployDoc));
  const diskModules = fs.readdirSync(serverDir)
    .filter((f) => f.endsWith('.js') && f !== 'hls-relay.js')
    .sort();

  const missingInDeploy = diskModules.filter((f) => !deployModules.has(f));
  const missingInDrift = diskModules.filter((f) => !driftScript.includes(`server/${f}`));
  const missingInReadOnly = diskModules.filter((f) => !securityConf.includes(`/opt/anipulse/${f}`));

  assert.deepEqual(missingInDeploy, [], `missing in DEPLOY.md MODULES: ${missingInDeploy.join(', ')}`);
  assert.deepEqual(missingInDrift, [], `missing in check-deploy-drift.sh: ${missingInDrift.join(', ')}`);
  assert.deepEqual(missingInReadOnly, [], `missing in anipulse-gateway.security.conf ReadOnlyPaths: ${missingInReadOnly.join(', ')}`);

  // Проверяем, что в DEPLOY.md MODULES нет удалённых/несуществующих файлов
  const extraInDeploy = [...deployModules].filter((f) => !diskModules.includes(f));
  assert.deepEqual(extraInDeploy, [], `DEPLOY.md MODULES references missing files: ${extraInDeploy.join(', ')}`);

  // LF-окончания на Linux deploy-скриптах и конфигах
  assert.equal(driftScript.includes('\r\n'), false, 'check-deploy-drift.sh must use LF line endings');
  assert.equal(securityConf.includes('\r\n'), false, 'anipulse-gateway.security.conf must use LF line endings');
});
