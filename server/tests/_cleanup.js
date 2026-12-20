'use strict';

const fs = require('node:fs');

/**
 * Аккуратно останавливает дочерний процесс шлюза и дожидается его выхода
 * перед удалением временного каталога, исключая гонку ENOTEMPTY в CI на Linux.
 */
async function stopChildAndCleanup(child, dir) {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((resolve) => {
      const timer = setTimeout(resolve, 2500);
      if (typeof timer.unref === 'function') timer.unref();
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    try { child.kill(); } catch {}
    await exited;
  }
  if (dir) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

module.exports = { stopChildAndCleanup };
