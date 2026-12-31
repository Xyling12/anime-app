'use strict';

// Только в изолированном дочернем процессе. Проверяем зарегистрированный
// суточный таймер шлюза, не ускоряя остальные задачи и не меняя часы ОС.
const dayMs = 86_400_000;
const schedule = global.setInterval;
global.setInterval = function (callback, delay, ...args) {
  const timer = schedule(callback, delay, ...args);
  if (delay === dayMs) {
    setImmediate(() => {
      const current = Date.now;
      const tomorrow = current() + dayMs;
      try {
        Date.now = () => tomorrow;
        callback.apply(timer, args);
      } finally {
        Date.now = current;
      }
    });
  }
  return timer;
};
