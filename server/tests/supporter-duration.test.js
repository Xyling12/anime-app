'use strict';

// Контракт начисления по уже подтверждённой операции. Только объекты в памяти,
// без платёжного сервиса, вебхуков, файлов пользователей и сетевых запросов.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  MIN_DONATE_RUB, MIN_SUPPORTER_RUB, PLUS_PLANS, supporterDaysForAmount,
  parseDonateLabelMeta, buildYooMoneyQuickpayParams, applyVerifiedPayment,
  applyPlusGrant, applySupporterGrant, supporterPublicInfo, resolveDelayedPaidAt,
  moscowMonthBounds, resolveOperationTimestampMs,
} = require('../donate');

const DAY = 86_400_000;
const NOW = Date.parse('2024-01-31T12:34:56.789Z');
const plans = [
  // Метка, цена, минимум подтверждения, срок, месяцы, срок при недоплате одной копейки.
  ['plus1m', 199, 189, 30, 1, 28],
  ['plus3m', 499, 475, 90, 3, 85],
  ['plus6m', 899, 855, 180, 6, 170],
  ['plus1y', 1490, 1415, 365, 12, 342],
];

function payment(user, amountRub, suffix = 'don', nowMs = NOW) {
  const label = suffix ? 'ap_7_' + suffix : 'ap_7';
  return applyVerifiedPayment(user, { ...parseDonateLabelMeta(label), amountRub, nowMs });
}

test('Хранитель: минимальная поддержка, разовые суммы без статуса и потолок за операцию', () => {
  assert.equal(MIN_DONATE_RUB, 10);
  assert.equal(MIN_SUPPORTER_RUB, 50);
  const guest = buildYooMoneyQuickpayParams({ userId: 0, amountRub: 10, plan: 'don' });
  assert.equal(guest.get('sum'), '10');
  assert.equal(guest.has('label'), false);
  const small = {};
  for (const amount of [10, 25, 25, 49, 49.99]) {
    const result = payment(small, amount);
    assert.equal(result.applied, false);
    assert.equal(result.days, 0);
    assert.equal(supporterPublicInfo(small, NOW).active, false);
  }
  for (const [amount, expected] of [
    [50, 8], [56, 8], [57, 9], [100, 15], [199, 30], [201.49, 30], [201.50, 31],
    [250, 40], [349, 60], [500, 90], [502, 91], [699, 135], [799, 158],
    [1000, 212], [1194.49, 272], [1194.50, 273], [1488, 364], [1489, 365],
    [1490, 365], [1500, 365], [2000, 365], [50000, 365],
  ]) {
    assert.equal(supporterDaysForAmount(amount), expected, String(amount));
    const user = {};
    const grant = payment(user, amount);
    assert.equal(grant.days, expected);
    assert.equal(grant.until, NOW + expected * DAY);
    assert.equal(supporterPublicInfo(user, grant.until - 1).patronActive, true);
    assert.equal(supporterPublicInfo(user, grant.until).patronActive, false);
  }
});

test('Хранитель: платёжная метка, порог каждой цены, недоплата и историческое обозначение', () => {
  for (const [plan, nominal, minimum, days, months, fallback] of plans) {
    const p = PLUS_PLANS[plan];
    assert.deepEqual([p.rub, p.minRub, p.days, p.months], [nominal, minimum, days, months]);
    const checkout = buildYooMoneyQuickpayParams({ userId: 7, amountRub: 10, plan });
    assert.equal(Number(checkout.get('sum')), nominal);
    assert.equal(parseDonateLabelMeta(checkout.get('label')).planId, plan);
    for (const amount of [minimum, nominal]) {
      const user = {};
      const grant = payment(user, amount, plan);
      assert.equal(grant.planId, plan);
      assert.equal(grant.days, days);
      assert.equal(grant.until, NOW + days * DAY);
      assert.equal(supporterPublicInfo(user, NOW).plusMonths, months);
    }
    const short = payment({}, minimum - 0.01, plan);
    assert.equal(short.planId, null);
    assert.equal(short.days, fallback);
    assert.equal(payment({}, 49.99, plan).applied, false);
  }
  assert.equal(payment({}, 899, 'plus5m').days, 180);
  assert.equal(payment({}, 899, 'plus5m').planId, 'plus6m');
});

test('Хранитель: номинал даёт один срок независимо от метки, переплата не уменьшает начисление', () => {
  for (const [plan, nominal, minimum, planned] of plans) {
    assert.equal(payment({}, minimum, plan).days, planned);
    for (const suffix of ['', 'don', 'patron', 'web']) {
      assert.equal(payment({}, nominal, suffix).days, planned);
      assert.ok(payment({}, nominal + 1, suffix).days >= planned);
    }
    for (const amount of [nominal + 1, nominal + 100, 1490, 50000]) {
      assert.equal(payment({}, amount, plan).days, payment({}, amount, 'don').days);
    }
  }
  assert.equal(payment({}, 1490, 'plus5m').days, 365);
});

test('Хранитель: каждый шаг по копейке между тарифами округляется вверх на половине дня без снижения', () => {
  // Независимая проверка по взвешенной сумме соседних сроков в целых копейках.
  let prev = 0;
  for (const [a, b, d0, d1] of [
    [0, 19900, 0, 30], [19900, 49900, 30, 90], [49900, 89900, 90, 180], [89900, 149000, 180, 365],
  ]) {
    for (let c = Math.max(a, 5000); c <= b; c++) {
      const expected = Math.floor(((b - c) * d0 + (c - a) * d1 + (b - a) / 2) / (b - a));
      const actual = supporterDaysForAmount(c / 100);
      assert.equal(actual, expected, 'Неверное округление при ' + c + ' коп.');
      assert.ok(actual >= prev);
      prev = actual;
    }
  }
  for (const amount of [NaN, Infinity, -Infinity, -10]) {
    assert.equal(supporterDaysForAmount(amount), 0);
    assert.equal(payment({}, amount, 'plus1m').applied, false);
  }
});

test('Хранитель: фиксированные сутки на границах месяцев и високосного года', () => {
  const expected = [
    '2024-03-01T12:34:56.789Z', '2024-04-30T12:34:56.789Z',
    '2024-07-29T12:34:56.789Z', '2025-01-30T12:34:56.789Z',
  ];
  for (const [i, [plan, amount]] of plans.entries()) {
    const granted = payment({}, amount, plan);
    assert.equal(new Date(granted.until).toISOString(), expected[i]);
  }
  const leap = Date.parse('2024-02-29T21:00:00Z');
  assert.equal(new Date(payment({}, 1490, 'plus1y', leap).until).toISOString(), '2025-02-28T21:00:00.000Z');
});

test('Хранитель: остаток прежнего срока сохраняется, после истечения даются полные сутки с момента подтверждения', () => {
  for (const gap of [-DAY, -1, 0, 1, 5 * DAY, 5 * DAY + 1]) {
    const user = {};
    const first = payment(user, 199, 'plus1m');
    const renewedAt = first.until + gap;
    const info = supporterPublicInfo(user, renewedAt);
    assert.equal(info.active, gap < 0);
    assert.equal(info.plusGrace, gap >= 0 && gap <= 5 * DAY);
    assert.equal(info.until, gap < 0 ? first.until : null);
    const renewal = payment(user, 499, 'plus3m', renewedAt);
    assert.equal(renewal.until, first.until + Math.max(0, gap) + 90 * DAY);
    assert.equal(supporterPublicInfo(user, renewedAt).plusMonths, gap <= 5 * DAY ? 4 : 3);
    assert.equal(user.plusSince, gap <= 5 * DAY ? NOW : renewedAt);
  }
  const legacy = { plusUntil: NOW + 2 * DAY, supporterUntil: NOW + 9 * DAY };
  assert.equal(payment(legacy, 50).until, NOW + 17 * DAY);
  const year = {};
  payment(year, 1490, 'plus1y');
  assert.equal(payment(year, 1490, 'plus1y').until, NOW + 730 * DAY);
});

test('Хранитель: пробный период, короткие продления и ручное начисление не теряют остаток', () => {
  const trial = {};
  applyPlusGrant(trial, { days: 3, isTrial: true, nowMs: NOW });
  const trialInfo = supporterPublicInfo(trial, NOW);
  assert.equal(trialInfo.plusActive, true);
  assert.equal(trialInfo.patronActive, false);
  assert.equal(payment(trial, 199, 'plus1m', NOW + DAY).until, NOW + 33 * DAY);
  assert.equal(supporterPublicInfo(trial, NOW + DAY).patronActive, true);
  const user = {};
  payment(user, 50);
  payment(user, 50);
  assert.equal(user.plusUntil, NOW + 16 * DAY);
  // Счётчик периодов не равен числу фактически прошедших месяцев.
  assert.equal(supporterPublicInfo(user, NOW).plusMonths, 2);
  const manual = applySupporterGrant(user, { days: 5, amountRub: 0, nowMs: NOW });
  assert.equal(manual.until, NOW + 21 * DAY);
});

test('Хранитель: задержка подтверждения меняет отчётный месяц, но не сокращает срок', () => {
  const paidAt = Date.parse('2026-01-31T20:59:59.999Z');
  const confirmedAt = paidAt + 2 * DAY;
  const effective = resolveDelayedPaidAt(paidAt, confirmedAt);
  const ts = resolveOperationTimestampMs({ at: confirmedAt, paidAt: effective });
  assert.equal(moscowMonthBounds(ts).monthKey, '2026-01');
  assert.equal(moscowMonthBounds(paidAt + 1).monthKey, '2026-02');
  assert.equal(payment({}, 50, 'don', confirmedAt).until, confirmedAt + 8 * DAY);
  assert.equal(resolveDelayedPaidAt(paidAt, paidAt + 7 * DAY), paidAt);
  assert.equal(resolveDelayedPaidAt(paidAt, paidAt + 7 * DAY + 1), paidAt + 7 * DAY + 1);
});
