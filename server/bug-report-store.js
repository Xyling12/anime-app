'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const VERSION_RE = /AniPulse\s+v?([0-9]+\.[0-9]+\.[0-9]+(?:\s*\(\d+\))?)/i;

function extractAppVersion(explicitVersion, text) {
  const clean = String(explicitVersion || '').trim().slice(0, 40);
  if (clean) return clean;
  const m = String(text || '').match(VERSION_RE);
  return m ? m[1].trim() : '';
}

function detectKind(text) {
  const s = String(text || '').trim();
  if (s.startsWith('[CRASH]')) return 'crash';
  if (/(?:Exception|Error|Fatal|ANR)\b/.test(s) && /\n\s*at\s+[a-zA-Z0-9_.$]+/.test(s)) return 'crash';
  return 'user';
}

function computeFingerprint(kind, text) {
  const s = String(text || '').trim();
  if (kind !== 'crash') {
    const norm = s.toLowerCase().replace(/\s+/g, ' ').slice(0, 120);
    return 'user:' + crypto.createHash('sha256').update(norm).digest('hex').slice(0, 10);
  }
  const lines = s.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const excLine = lines.find(l => /(?:Exception|Error|Throwable)/.test(l) && !l.startsWith('[CRASH]')) || lines[0] || '';
  const frames = lines
    .filter(l => l.startsWith('at '))
    .slice(0, 4)
    .map(l => l.replace(/:\d+\)/g, ')'));
  const basis = [excLine.replace(/\b0x[0-9a-f]+\b/gi, '0x?').replace(/\b\d+\b/g, '#'), ...frames].join('\n');
  return 'crash:' + crypto.createHash('sha256').update(basis).digest('hex').slice(0, 12);
}

function buildBugReportRecord({ text, contact = '', device = '', osVersion = '', appVersion = '', userId = null, nowMs = Date.now() }) {
  const cleanText = String(text || '').trim();
  const kind = detectKind(cleanText);
  const version = extractAppVersion(appVersion, cleanText);
  const fingerprint = computeFingerprint(kind, cleanText);
  return {
    id: crypto.randomBytes(6).toString('hex'),
    ts: new Date(nowMs).toISOString(),
    kind,
    appVersion: version,
    userId: userId ? Number(userId) : null,
    device: String(device || '').trim(),
    osVersion: String(osVersion || '').trim(),
    contact: String(contact || '').trim(),
    fingerprint,
    text: cleanText,
  };
}

const MAX_FILE_BYTES = 4 * 1024 * 1024;

function recordBugReport(filePath, entry, { maxEntries = 2000 } = {}) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const line = JSON.stringify(entry) + '\n';
  fs.appendFileSync(filePath, line, { encoding: 'utf8', mode: 0o600 });

  // Периодическая авторотация и жёсткий лимит размера файла (4 МБ)
  try {
    const stat = fs.statSync(filePath);
    if (stat.size > MAX_FILE_BYTES || stat.size > maxEntries * 1024) {
      const lines = fs.readFileSync(filePath, 'utf8').split('\n').filter(Boolean);
      if (stat.size > MAX_FILE_BYTES || lines.length > maxEntries + 200) {
        const keptLines = lines.slice(-maxEntries);
        let kept = keptLines.join('\n') + (keptLines.length ? '\n' : '');
        while (Buffer.byteLength(kept, 'utf8') > MAX_FILE_BYTES && keptLines.length > 1) {
          keptLines.shift();
          kept = keptLines.join('\n') + '\n';
        }
        const tmp = filePath + '.tmp.' + process.pid;
        fs.writeFileSync(tmp, kept, { encoding: 'utf8', mode: 0o600 });
        fs.renameSync(tmp, filePath);
      }
    }
  } catch (_) {}
  return entry;
}

function anonymizeUser(filePath, userId) {
  const uid = Number(userId);
  if (!Number.isSafeInteger(uid) || uid <= 0 || !fs.existsSync(filePath)) return 0;
  const raw = fs.readFileSync(filePath, 'utf8');
  let changed = 0;
  const outLines = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (Number(obj.userId) === uid) {
        obj.userId = null;
        obj.contact = '';
        changed += 1;
        outLines.push(JSON.stringify(obj));
      } else {
        outLines.push(trimmed);
      }
    } catch (_) {
      outLines.push(trimmed);
    }
  }
  if (changed > 0) {
    const tmp = filePath + '.tmp.' + process.pid;
    fs.writeFileSync(tmp, outLines.join('\n') + '\n', { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, filePath);
  }
  return changed;
}

function loadBugReports(filePath, { sinceDays = 30, nowMs = Date.now() } = {}) {
  if (!fs.existsSync(filePath)) return [];
  const cutoff = sinceDays > 0 ? nowMs - sinceDays * 24 * 60 * 60 * 1000 : 0;
  const raw = fs.readFileSync(filePath, 'utf8');
  const out = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      const t = Date.parse(obj.ts || '');
      if (cutoff && Number.isFinite(t) && t < cutoff) continue;
      out.push(obj);
    } catch (_) {}
  }
  return out;
}

function summarizeBugReports(filePath, { sinceDays = 30, maxCrashes = 15, maxUsers = 25, nowMs = Date.now() } = {}) {
  const items = loadBugReports(filePath, { sinceDays, nowMs });
  const byVersionMap = new Map();
  const crashGroups = new Map();
  const userReports = [];

  for (const it of items) {
    const v = it.appVersion || 'unknown';
    if (v !== '__proto__' && v !== 'constructor' && v !== 'prototype') {
      byVersionMap.set(v, (byVersionMap.get(v) || 0) + 1);
    }

    if (it.kind === 'crash') {
      const key = it.fingerprint || 'crash:unknown';
      let g = crashGroups.get(key);
      if (!g) {
        g = {
          fingerprint: key,
          count: 0,
          versions: new Set(),
          devices: new Set(),
          latestTs: it.ts,
          sample: String(it.text || '').split(/\r?\n/).slice(0, 6).join('\n'),
        };
        crashGroups.set(key, g);
      }
      g.count += 1;
      if (it.appVersion) g.versions.add(it.appVersion);
      if (it.device) g.devices.add(`${it.device}${it.osVersion ? ' (' + it.osVersion + ')' : ''}`);
      if (it.ts > g.latestTs) {
        g.latestTs = it.ts;
        g.sample = String(it.text || '').split(/\r?\n/).slice(0, 6).join('\n');
      }
    } else {
      userReports.push({
        id: it.id,
        ts: it.ts,
        appVersion: it.appVersion || '',
        userId: it.userId,
        device: it.device || '',
        osVersion: it.osVersion || '',
        contact: it.contact || '',
        text: it.text || '',
      });
    }
  }

  const topCrashes = Array.from(crashGroups.values())
    .sort((a, b) => b.count - a.count || String(b.latestTs).localeCompare(String(a.latestTs)))
    .slice(0, maxCrashes)
    .map(g => ({
      fingerprint: g.fingerprint,
      count: g.count,
      versions: Array.from(g.versions),
      devices: Array.from(g.devices).slice(0, 6),
      latestTs: g.latestTs,
      sample: g.sample,
    }));

  const recentUserReports = userReports
    .sort((a, b) => String(b.ts).localeCompare(String(a.ts)))
    .slice(0, maxUsers);

  return {
    total: items.length,
    crashes: items.filter(i => i.kind === 'crash').length,
    userReportsCount: userReports.length,
    byVersion: Object.fromEntries(byVersionMap),
    topCrashes,
    recentUserReports,
  };
}

function formatSummaryText(summary) {
  const lines = [
    `=== AniPulse Bug Reports Summary ===`,
    `Всего: ${summary.total} (крашей: ${summary.crashes}, жалоб пользователей: ${summary.userReportsCount})`,
    `По версиям: ${Object.entries(summary.byVersion).map(([k, v]) => `${k}: ${v}`).join(', ') || 'нет данных'}`,
  ];
  if (summary.recentUserReports.length) {
    lines.push('', '--- Сообщения пользователей ---');
    for (const r of summary.recentUserReports) {
      const who = r.userId ? `ID:${r.userId}` : 'гость';
      const meta = [r.ts.slice(0, 16), who, r.device, r.osVersion, r.appVersion].filter(Boolean).join(' | ');
      lines.push(`• [${meta}] ${r.text.replace(/\s+/g, ' ').slice(0, 300)}`);
    }
  }
  if (summary.topCrashes.length) {
    lines.push('', '--- Топ крашей ---');
    for (const c of summary.topCrashes) {
      lines.push(`• x${c.count} [${c.fingerprint}] верс: ${c.versions.join(', ') || '?'} | посл: ${c.latestTs.slice(0, 16)} | устр: ${c.devices.join(', ')}`);
      for (const sl of c.sample.split('\n').slice(0, 4)) {
        lines.push('    ' + sl.slice(0, 180));
      }
    }
  }
  return lines.join('\n');
}

if (require.main === module) {
  const args = process.argv.slice(2);
  let days = 30;
  let file = process.env.ANIPULSE_BUG_REPORTS_FILE || path.join(__dirname, 'bug-reports.jsonl');
  let asJson = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--days' && args[i + 1]) { days = Number(args[++i]) || 0; }
    else if (args[i] === '--all') { days = 0; }
    else if (args[i] === '--file' && args[i + 1]) { file = args[++i]; }
    else if (args[i] === '--json') { asJson = true; }
  }
  const summary = summarizeBugReports(file, { sinceDays: days });
  console.log(asJson ? JSON.stringify(summary, null, 2) : formatSummaryText(summary));
}

module.exports = {
  MAX_FILE_BYTES,
  extractAppVersion,
  detectKind,
  computeFingerprint,
  buildBugReportRecord,
  recordBugReport,
  anonymizeUser,
  loadBugReports,
  summarizeBugReports,
  formatSummaryText,
};
