// Сверяем имена исходников по рабочему дереву и межрепозиторные Markdown-ссылки
// во всех актуальных правилах агентов, проектных навыках и документах Q1–Q8.
// Содержимое пользовательских хранилищ и секретов скрипт не читает.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(import.meta.url);
const root = resolve(dirname(script), '..');

export const INVENTORY_GROUPS = [
  ['API', 'app', /^server\/[^/]+\.(?:js|mjs|cjs)$/],
  ['systemd', 'app', /^server\/deploy\/[^/]+\.(?:timer|service)$/],
  ['botSystemd', 'bot', /^deploy\/[^/]+\.(?:timer|service)$/],
  ['Web', 'web', /^src\/app\/(?:.*\/)?(?:page|route)\.[jt]sx?$/],
  ['WebSpecial', 'web', /^(?:src\/proxy\.[jt]s|src\/app\/(?:robots|opengraph-image)\.[jt]sx?)$/],
];

const REPO_DIRS = {
  app: '.',
  web: '../anipulse-web',
  bot: '../AnimuPuls_TG',
};

const REQUIRED_SKILLS = {
  app: ['anipulse-full-audit', 'anipulse-qa-devices', 'anipulse-release-deploy', 'anipulse-security', 'anipulse-stabilization'],
  web: ['anipulse-parity'],
  bot: ['anipulse-tg-ops'],
};

const CORE_PROGRAM_DOCS = [
  'docs/QUALITY_PLAN.md',
  'docs/Q1_OWNER_DECISIONS.md',
  'docs/Q2_DATA_PROTECTION_MATRIX.md',
  'docs/Q2_DEVICE_CHECK.md',
  'docs/Q2_PERSONAL_DATA_REVIEW.md',
  'docs/INCIDENT_RESPONSE_RUNBOOK.md',
  'docs/PRODUCT_INVENTORY.md',
  'docs/STABILIZATION.md',
  'docs/ECOSYSTEM_AND_ROADMAP.md',
  'docs/FULL_AUDIT_PLAN.md',
  'docs/GLOBAL_QA_SPEC.md',
  'docs/BACKUP_RESTORE_RUNBOOK.md',
  'docs/ANDROID_SECURITY.md',
];

const EXTRA_DOCS_BY_REPO = {
  app: CORE_PROGRAM_DOCS,
  web: [],
  bot: ['docs/BOT_UX_SPEC.md', 'docs/VK_BOT_AND_COMMUNITY_SPEC.md'],
};

export function inspectInventory(markdown, files) {
  const anchors = new Set([...markdown.matchAll(/`((?:app|web|bot):[^`\r\n]+)`/g)].map(m => m[1]));
  const errors = [];
  const counts = {};
  for (const repo of ['app', 'web', 'bot']) {
    if (![...anchors].some(key => key.startsWith(repo + ':'))) errors.push(repo + ' — нет ссылок');
  }
  for (const key of anchors) {
    const [repo, relPath] = key.split(/:(.*)/s);
    if (!files[repo].has(relPath)) errors.push('Нет файла в рабочем дереве — ' + key);
  }
  for (const [label, repo, pattern] of INVENTORY_GROUPS) {
    const paths = [...files[repo]].filter(relPath => pattern.test(relPath));
    counts[label] = paths.length;
    if (!paths.length) errors.push(label + ' — пустая группа');
    for (const relPath of paths) {
      if (!anchors.has(repo + ':' + relPath)) errors.push('Пропущен исходник — ' + repo + ':' + relPath);
    }
  }
  return { counts, references: anchors.size, errors };
}

function parseMarkdown(texts) {
  try {
    return JSON.parse(execFileSync(process.env.Q1_PYTHON || 'python',
      ['-B', join(root, 'scripts', 'q1-markdown.py')], {
        input: JSON.stringify(texts), encoding: 'utf8', windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024,
      }));
  } catch {
    throw new Error('Для проверки Markdown нужен Python с markdown-it-py. Проверьте Q1_PYTHON и установку парсера.');
  }
}

export function inspectDocLinks(docs, checkExists) {
  const paths = Object.keys(docs).map(p => resolve(p));
  const parsed = parseMarkdown(Object.values(docs));
  const byPath = new Map(paths.map((path, i) => [path, parsed[i]]));
  const errors = [];
  let checked = 0;
  let fragments = 0;
  for (const [file, { links }] of byPath) {
    for (const [target, fragment] of links) {
      const dest = target ? resolve(dirname(file), target) : file;
      if (target) checked += 1;
      if (target && !checkExists(dest)) {
        errors.push('Битая ссылка в ' + file + ' — ' + target);
        continue;
      }
      if (!fragment) continue;
      fragments += 1;
      // Не читаем произвольные файлы по ссылке. Целевой документ включаем в проверяемый список.
      if (!byPath.has(dest)) errors.push('Добавьте документ для проверки раздела — ' + target);
      else if (!byPath.get(dest).anchors.includes(fragment)) {
        errors.push('Нет раздела в ' + file + ' — ' + target + '#' + fragment);
      }
    }
  }
  return { docFiles: paths.length, docLinks: checked, fragments, errors };
}

export function collectEcosystemMarkdownPaths(
  appRoot = root,
  { checkExists = existsSync, readDirectory = readdirSync } = {},
) {
  const paths = [];
  const seen = new Set();
  const addRequired = (absPath) => {
    const norm = resolve(absPath);
    if (!checkExists(norm)) throw new Error('Нет обязательного документа — ' + norm);
    if (!seen.has(norm)) {
      seen.add(norm);
      paths.push(norm);
    }
  };

  for (const [repoKey, relDir] of Object.entries(REPO_DIRS)) {
    const repoAbs = resolve(appRoot, relDir);
    for (const topDoc of ['AGENTS.md', 'CLAUDE.md']) {
      addRequired(join(repoAbs, topDoc));
    }
    const skillsRoot = join(repoAbs, '.agents', 'skills');
    for (const name of REQUIRED_SKILLS[repoKey]) addRequired(join(skillsRoot, name, 'SKILL.md'));
    if (checkExists(skillsRoot)) {
      for (const entry of readDirectory(skillsRoot, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          const skill = join(skillsRoot, entry.name, 'SKILL.md');
          if (checkExists(skill)) addRequired(skill);
        }
      }
    }
    for (const docRel of EXTRA_DOCS_BY_REPO[repoKey] || []) {
      addRequired(join(repoAbs, docRel));
    }
  }
  return paths;
}

function workingTreeFiles(directory) {
  const cwd = resolve(root, directory);
  const paths = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
  });
  const set = new Set();
  for (const rel of paths.split('\0')) {
    if (!rel) continue;
    if (existsSync(resolve(cwd, rel))) set.add(rel);
  }
  return set;
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  try {
    const inventoryPath = resolve(root, 'docs/PRODUCT_INVENTORY.md');
    const inv = inspectInventory(readFileSync(inventoryPath, 'utf8'), {
      app: workingTreeFiles(REPO_DIRS.app),
      web: workingTreeFiles(REPO_DIRS.web),
      bot: workingTreeFiles(REPO_DIRS.bot),
    });
    const docsMap = {};
    for (const abs of collectEcosystemMarkdownPaths(root)) {
      docsMap[abs] = readFileSync(abs, 'utf8');
    }
    const links = inspectDocLinks(docsMap, existsSync);
    const result = {
      counts: inv.counts,
      references: inv.references,
      docFiles: links.docFiles,
      docLinks: links.docLinks,
      fragments: links.fragments,
      errors: [...inv.errors, ...links.errors],
    };
    console.log(JSON.stringify(result, null, 2));
    if (result.errors.length) process.exitCode = 1;
  } catch (error) {
    console.error(/^(Нет обязательного|Для проверки Markdown)/.test(error.message)
      ? error.message : 'Проверьте доступность карты, Git и трёх соседних репозиториев.');
    process.exitCode = 2;
  }
}
