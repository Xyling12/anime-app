'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createRateLimiter } = require('../upstream-throttle');

const shikimoriLimits = [
  { windowMs: 1000, max: 5 },
  { windowMs: 60_000, max: 85 },
];

/** Сколько стартов попадает в любое окно windowMs — проверка, что лимит не превышен. */
function maxInWindow(starts, windowMs) {
  let best = 0;
  for (let i = 0; i < starts.length; i++) {
    const inWindow = starts.filter((s) => s >= starts[i] && s < starts[i] + windowMs).length;
    best = Math.max(best, inWindow);
  }
  return best;
}

test('rate limiter lets 5 through at once and queues the rest by the second', () => {
  const clock = 0;
  const limiter = createRateLimiter({ limits: shikimoriLimits, maxWaitMs: 6000, now: () => clock });
  const waits = Array.from({ length: 12 }, () => limiter.take());
  assert.deepEqual(waits, [0, 0, 0, 0, 0, 1000, 1000, 1000, 1000, 1000, 2000, 2000]);
});

test('rate limiter refuses instead of queueing longer than maxWaitMs', () => {
  const clock = 0;
  const limiter = createRateLimiter({ limits: shikimoriLimits, maxWaitMs: 6000, now: () => clock });
  const waits = Array.from({ length: 40 }, () => limiter.take());
  // 5 в секунду на 0…6 с = 35 запросов, остальным — отказ, чтобы отдать копию.
  assert.equal(waits.filter((w) => w !== null).length, 35);
  assert.ok(waits.slice(35).every((w) => w === null));
});

test('rate limiter never exceeds 5 per second or 85 per minute over a long crawl', () => {
  let clock = 0;
  const limiter = createRateLimiter({ limits: shikimoriLimits, maxWaitMs: 6000, now: () => clock });
  const starts = [];
  // Робот стучится 10 раз в секунду три минуты подряд.
  for (let i = 0; i < 1800; i++) {
    clock = i * 100;
    const wait = limiter.take();
    if (wait !== null) starts.push(clock + wait);
  }
  starts.sort((a, b) => a - b);
  assert.ok(maxInWindow(starts, 1000) <= 5, 'per-second limit');
  assert.ok(maxInWindow(starts, 60_000) <= 85, 'per-minute limit');
  assert.ok(starts.length >= 85 * 3 - 5, `throughput ${starts.length}`);
});

test('retryAfterMs returns default 2000ms when not saturated and clamps 1000..5000ms when saturated', () => {
  let clock = 0;
  const limiter = createRateLimiter({ limits: shikimoriLimits, maxWaitMs: 6000, now: () => clock });
  assert.equal(limiter.retryAfterMs(), 2000);

  // Забиваем очередь на 0..6 с (35 слотов): 36-й запрос упирается в 7000 мс (превышение 1000 мс).
  for (let i = 0; i < 35; i++) assert.notEqual(limiter.take(), null);
  assert.equal(limiter.take(), null);
  assert.equal(limiter.retryAfterMs(), 1000);

  // При насыщении минутного окна (85 запросов) оценка зажимается сверху на 5000 мс.
  let minuteClock = 0;
  const minuteLimiter = createRateLimiter({ limits: shikimoriLimits, maxWaitMs: 6000, now: () => minuteClock });
  let admitted = 0;
  for (let i = 0; i < 85; i++) {
    minuteClock = i * 200; // 0..16800 мс, 5/сек
    assert.notEqual(minuteLimiter.take(), null);
    admitted++;
  }
  assert.equal(admitted, 85);
  assert.equal(minuteLimiter.take(), null);
  assert.equal(minuteLimiter.retryAfterMs(), 5000);

  // Заголовок Retry-After в секундах (как в gateway.js) всегда в диапазоне 1..5.
  const retryHeader = String(Math.max(1, Math.min(5, Math.ceil(minuteLimiter.retryAfterMs() / 1000))));
  assert.equal(retryHeader, '5');
});

test('createUpstreamHttp exposes shikiTurn.retryAfterMs helper in 1000..5000ms range', () => {
  const { createUpstreamHttp } = require('../upstream-http');
  const { shikiTurn } = createUpstreamHttp();
  assert.equal(typeof shikiTurn.retryAfterMs, 'function');
  const ms = shikiTurn.retryAfterMs();
  assert.ok(ms >= 1000 && ms <= 5000, `retryAfterMs=${ms}`);
});
