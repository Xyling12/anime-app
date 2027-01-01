'use strict';

// Управляем порядком двух записей только в дочернем процессе одноразового теста.
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const dir = process.env.ANIPULSE_DATA_DIR;
if (!path.basename(dir).startsWith('anipulse-resilience-') ||
    !require.cache[require.resolve('../../scripts/q1-local.cjs')]) throw Error('sandbox required');
const write = fs.promises.writeFile;
let sequence = 0;
fs.promises.writeFile = async function (file, ...args) {
  const result = await write.call(this, file, ...args);
  if (file !== path.join(dir, 'sync.json.tmp.' + process.pid) || sequence >= 2) return result;
  const mark = path.join(dir, 'pending-' + ++sequence);
  fs.writeFileSync(mark, '');
  const end = Date.now() + 12000;
  while (fs.existsSync(mark)) {
    if (Date.now() > end) throw Error('write barrier timeout');
    await sleep(20);
  }
  return result;
};
