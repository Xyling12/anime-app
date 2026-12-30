// Межрепозиторная проверка от прогноза в браузере до начисления. Без сетевых вызовов.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import gateway from '../server/donate.js';
import * as web from '../../anipulse-web/src/lib/donate-policy.ts';

test('Хранитель: точность округления Web и шлюза на каждом шаге в копейку', () => {
  for (let cents = 5000; cents <= 149000; cents++) {
    const rub = cents / 100;
    assert.equal(web.supporterDaysForAmount(rub), gateway.supporterDaysForAmount(rub), String(rub));
  }
});

test('Хранитель: сумма, метка, дни и дата продления для всех целых сумм формы', () => {
  const nowMs = Date.UTC(2028, 1, 28, 12, 3, 5);
  const until = nowMs + 123456789;
  for (let rub = 10; rub <= 50000; rub++) {
    const plan = web.PLUS_PLANS.find(p => p.rub === rub)?.id || 'don';
    const checkout = web.buildDonatePayUrlForBase('/alapi', rub, 'AC', 7, plan);
    const query = new URL(checkout, 'https://local.invalid').searchParams;
    const form = gateway.buildYooMoneyQuickpayParams({
      amountRub: Number(query.get('sum')), plan: query.get('plan'), userId: Number(query.get('uid')),
    });
    const meta = gateway.parseDonateLabelMeta(form.get('label'));
    assert.equal(meta.userId, 7);
    const amountRub = Number(form.get('sum'));
    assert.equal(amountRub, rub);
    const result = gateway.applyVerifiedPayment({ plusUntil: until }, { ...meta, amountRub, nowMs });
    assert.equal(result.days, web.supporterDaysForAmount(rub), String(rub));
    assert.equal(result.applied ? result.until : null, web.previewKeeperUntil(rub, until, nowMs), String(rub));
  }
});
