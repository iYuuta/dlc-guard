import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildDecisionEvidence, salesBeforeSnapshot, discountScenario, explainDiscount, pricingSummary } from '../core/explanation.mjs';
import { markdownPct } from '../core/markdown.mjs';

const reference = JSON.parse(fs.readFileSync(new URL('../public/data/results.json', import.meta.url)));
const evidence = reference.decisionEvidence;
const lot = id => reference.actions.find(a => a.lot_id === id);
const close = (actual, expected, tolerance = 0.01) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} ≠ ${expected}`);

test('waste-first pricing recommends 15% to clear the real lot without a deeper discount', () => {
  const e = explainDiscount(lot('L1668'), evidence);
  assert.equal(e.recommended.percent, 15);
  assert.equal(e.recommended.leftover, 0);
  close(e.recommended.revenue, 927.24);
  assert.equal(e.minimumClearance.percent, 15);
  assert.equal(e.minimumClearance.sold, 12);
  assert.equal(e.stronger.percent, 30);
  assert.equal(e.stronger.sold, 12);
  close(e.minimumClearance.revenue - e.stronger.revenue, 163.68);
});

test('the revenue-first alternative can leave stock; marginal revenue reconciles', () => {
  const e = explainDiscount(lot('L1668'), evidence);
  assert.equal(e.bestRevenue.percent, 10);
  close(e.bestRevenue.leftover, 0.309409, 0.00001);
  close(e.bestRevenue.revenue - e.recommended.revenue, 29.17);
  assert.equal(e.revenueTradeoff.from, 10);
  assert.equal(e.revenueTradeoff.to, 15);
  close(e.revenueTradeoff.extraSalesRevenue - e.revenueTradeoff.priceReductionCost, e.revenueTradeoff.netRevenueChange, 1e-8);
  assert.ok(e.revenueTradeoff.priceReductionCost > e.revenueTradeoff.extraSalesRevenue);
});

test('a 50% cap is never presented as guaranteed clearance', () => {
  const e = explainDiscount(lot('L2665'), evidence);
  assert.equal(e.minimumClearance, null);
  assert.equal(e.recommended.percent, 50);
  assert.ok(e.recommended.leftover > 8);
  const cap = e.scenarios.find(s => s.percent === 50);
  assert.ok(cap.leftover > 8);
  assert.equal(e.recommended.leftover, cap.leftover);
  assert.ok(e.bestRevenue.revenue > e.recommended.revenue);
  assert.ok(e.bestRevenue.leftover > e.recommended.leftover);
  assert.match(e.summary, /not guaranteed/);
  assert.match(e.tradeoff, /prioritises reducing waste/);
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

test('every published recommendation minimises leftovers and chooses the smallest equally effective discount', () => {
  for (const a of reference.actions.filter(a => a.cls === 'priority')) {
    const e = explainDiscount(a, evidence);
    const minimumLeft = Math.min(...e.scenarios.map(s => s.leftover));
    const firstMinimum = e.scenarios.find(s => s.leftover <= minimumLeft + 1e-7);
    close(e.recommended.leftover, minimumLeft, 1e-7);
    assert.equal(e.recommended.percent, firstMinimum.percent, a.lot_id);
    const rate = markdownPct(Math.max(0, a.quantity - a.forecast_base_units), a.forecast_base_units, evidence.lift, a.unit_price);
    close(rate * 100, a.markdown_pct, 1e-7);
  }
});

test('zero demand, missing price, and non-positive lift never trigger an unjustified discount', () => {
  assert.equal(markdownPct(12, 0, 1.53, 100), 0);
  assert.equal(markdownPct(12, 2, 1.53, 0), 0);
  assert.equal(markdownPct(12, 2, 1, 100), 0);
  assert.equal(markdownPct(0, 12, 1.53, 100), 0);
});

test('dashboard gain is demand-capped incremental revenue, not all surplus valued as sold', () => {
  const summary = pricingSummary(reference.actions, evidence);
  close(summary.incrementalRevenue, summary.recommendedRevenue - summary.baselineRevenue, 1e-7);
  close(summary.incrementalRevenue, 8207.42);
  close(summary.extraUnits, summary.recommendedSold - summary.baselineSold, 1e-7);
  assert.equal(summary.comparedLots, 326);
  assert.notEqual(Math.round(summary.incrementalRevenue), reference.metrics.recoveredMad);
});

test('stock-at-risk comparison values only projected leftovers at purchase cost', () => {
  const summary = pricingSummary(reference.actions, evidence);
  close(summary.baselineStockCost, 48880.46);
  close(summary.recommendedStockCost, 19833.21);
  close(summary.stockCostReduction, 29047.25);
  close(summary.stockCostReduction, summary.baselineStockCost - summary.recommendedStockCost, 1e-7);
  assert.equal(summary.costedLots, 326);
  const e = explainDiscount(lot('L1668'), evidence);
  const one = pricingSummary([lot('L1668')], evidence);
  close(one.recommendedStockCost, e.recommended.leftover * lot('L1668').unit_cost, 1e-7);
});

test('unknown unit costs and unrelated actions do not invent a stock-risk valuation', () => {
  const summary = pricingSummary([
    { ...lot('L1668'), unit_cost: null },
    { ...lot('L1668'), unit_cost: undefined },
    { ...lot('L1668'), unit_cost: -1 },
    reference.actions.find(a => a.cls === 'withdraw'),
    reference.actions.find(a => a.cls === 'review'),
  ], evidence);
  assert.equal(summary.costedLots, 0);
  assert.equal(summary.baselineStockCost, 0);
  assert.equal(summary.recommendedStockCost, 0);
  assert.equal(summary.stockCostReduction, 0);
});
