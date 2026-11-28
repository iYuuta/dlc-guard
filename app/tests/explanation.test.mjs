import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildDecisionEvidence, salesBeforeSnapshot, discountScenario, explainDiscount } from '../core/explanation.mjs';

const reference = JSON.parse(fs.readFileSync(new URL('../public/data/results.json', import.meta.url)));
const evidence = reference.decisionEvidence;
const lot = id => reference.actions.find(a => a.lot_id === id);
const close = (actual, expected, tolerance = 0.01) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} ≠ ${expected}`);

test('15% clears the real 12-unit lot; 30% lowers revenue without extra sales', () => {
  const e = explainDiscount(lot('L1668'), evidence);
  assert.equal(e.minimumClearance.percent, 15);
  assert.equal(e.recommended.sold, 12);
  assert.equal(e.stronger.percent, 30);
  assert.equal(e.stronger.sold, 12);
  close(e.recommended.revenue - e.stronger.revenue, 163.68);
});

test('the revenue-first alternative can leave stock; marginal revenue reconciles', () => {
  const e = explainDiscount(lot('L1668'), evidence);
  assert.equal(e.bestRevenue.percent, 10);
  close(e.bestRevenue.leftover, 0.309409, 0.00001);
  close(e.bestRevenue.revenue - e.recommended.revenue, 29.17);
  close(e.revenueTradeoff.extraSalesRevenue - e.revenueTradeoff.priceReductionCost, e.revenueTradeoff.netRevenueChange, 1e-8);
  assert.ok(e.revenueTradeoff.priceReductionCost > e.revenueTradeoff.extraSalesRevenue);
});

test('a 50% cap is never presented as guaranteed clearance', () => {
  const e = explainDiscount(lot('L2665'), evidence);
  assert.equal(e.minimumClearance, null);
  assert.ok(e.recommended.leftover > 8);
  assert.match(e.summary, /not a guarantee/);
  assert.ok(e.bestRevenue.revenue > e.recommended.revenue);
});

test('no discount sells no more than the available stock', () => {
  const a = lot('L45'), e = explainDiscount(a, evidence);
  assert.equal(e.recommended.percent, 0);
  assert.equal(e.recommended.sold, a.quantity);
  assert.equal(e.recommended.leftover, 0);
  assert.equal(e.bestRevenue.percent, 0);
});

test('missing prices or demand response do not generate financial claims', () => {
  const a = { ...lot('L1668'), unit_price: 0 };
  const e = explainDiscount(a, evidence);
  assert.equal(e.bestRevenue, null);
  assert.equal(e.recommended.revenue, null);
  assert.equal(explainDiscount(a, { lift: 1 }).available, false);
  assert.equal(discountScenario(a, evidence, NaN), null);
});

test('zero predicted demand does not become sales just because a discount is applied', () => {
  const e = explainDiscount({ ...lot('L2665'), forecast_base_units: 0 }, evidence);
  assert.equal(e.bestRevenue, null);
  assert.equal(e.recommended.sold, 0);
  assert.match(e.summary, /staff review/);
});

test('each snapshot excludes same-day and future sales, even when later lots share a history', () => {
  const actions = [
    { store_id: 'S1', sku: 'P1', snapshot_date: '2026-11-08' },
    { store_id: 'S1', sku: 'P1', snapshot_date: '2026-11-10' },
  ];
  const inventory = ['2026-11-07','2026-11-08','2026-11-09','2026-11-10'].map(date =>
    ({ date, store_id: 'S1', sku: 'P1', sold_units: '2', promo: '0' }));
  const e = buildDecisionEvidence(inventory, actions, { lift: 1.5, source: 'observed_promo_means' });
  assert.deepEqual(salesBeforeSnapshot(actions[0], e).map(r => r[0]), ['2026-11-07']);
  assert.deepEqual(salesBeforeSnapshot(actions[1], e).map(r => r[0]), ['2026-11-07','2026-11-08','2026-11-09']);
  assert.deepEqual(salesBeforeSnapshot({ ...actions[0], snapshot_date: null }, e), []);
});

test('discount scenarios preserve stock bounds and reconcile revenue for every priority lot', () => {
  for (const a of reference.actions.filter(a => a.cls === 'priority')) {
    const e = explainDiscount(a, evidence);
    assert.ok(e.available, a.lot_id);
    for (const s of e.scenarios) {
      assert.ok(s.sold >= 0 && s.sold <= a.quantity);
      close(s.sold + s.leftover, a.quantity, 1e-8);
      close(s.revenue, s.sold * s.unitPrice, 1e-8);
    }
    const schedule = evidence.schedules[a.lot_id];
    close(schedule.reduce((sum, d) => sum + d.units, 0), a.forecast_base_units, 1e-8);
  }
});
