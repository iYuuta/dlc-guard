// Revenue-first recommendations, clearance comparisons and historical evidence.
import { EXPIRY_DAY_FRACTION } from './demand.mjs';
import { REFERENCE_DISCOUNT, MAX_MARKDOWN } from './markdown.mjs';
export { REFERENCE_DISCOUNT };
export const MAX_DISCOUNT = MAX_MARKDOWN;
const validNumber = v => v !== '' && v !== null && v !== undefined && Number.isFinite(Number(v));
const isPromo = v => v === true || v === 'true' || v === 'True' || v === '1';
const n = v => Number(v).toLocaleString('en-GB', { maximumFractionDigits: 1 });
const mad = v => Number(v).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pairKey = a => JSON.stringify([a.store_id, a.sku]);

/** Keep only the relevant store/SKU histories, strictly before their last lot snapshot. */
export function buildDecisionEvidence(inventory, actions, { lift, source, cutDate = null, predict = null }) {
  const cutoffs = new Map();
  for (const a of actions) if (a.snapshot_date) {
    const key = pairKey(a);
    if (!cutoffs.has(key) || a.snapshot_date > cutoffs.get(key)) cutoffs.set(key, a.snapshot_date);
  }
  const history = {};
  for (const r of inventory || []) {
    const key = pairKey(r), cutoff = cutoffs.get(key);
    if (!cutoff || !r.date || r.date >= cutoff || !validNumber(r.sold_units) || Number(r.sold_units) < 0) continue;
    (history[key] ||= []).push([r.date, Number(r.sold_units), isPromo(r.promo), validNumber(r.price_mad) ? Number(r.price_mad) : null]);
  }
  for (const rows of Object.values(history)) rows.sort((a, b) => a[0].localeCompare(b[0]));
  const schedules = {};
  for (const a of actions) {
    if (!predict || a.selloff_basis !== 'model' || !a.snapshot_date || a.cls !== 'priority') continue;
    const rows = [], days = a.days_left;
    for (let k = 0; k <= days; k++) {
      const date = new Date(Date.parse(a.snapshot_date) + k * 86400000);
      const daily = predict(date.getUTCDay(), 0, a.unit_price, a.sku, a.store_id);
      if (daily === null) break;
      const fraction = k === days ? EXPIRY_DAY_FRACTION : 1;
      rows.push({ date: date.toISOString().slice(0, 10), units: daily * fraction, fraction });
    }
    if (rows.length === days + 1) schedules[a.lot_id] = rows;
  }
  return { history, schedules, lift, source, cutDate, referenceDiscount: REFERENCE_DISCOUNT, maxDiscount: MAX_DISCOUNT };
}

/** Do not include the lot's snapshot day or any future sales in its evidence. */
export function salesBeforeSnapshot(a, evidence, limit = 21) {
  if (!a.snapshot_date) return [];
  return (evidence?.history?.[pairKey(a)] || []).filter(r => r[0] < a.snapshot_date).slice(-limit);
}

export function discountScenario(a, evidence, percent) {
  if (!validNumber(percent)) return null;
  if (a.cls !== 'priority' || !validNumber(a.forecast_base_units) || a.forecast_base_units < 0 || !validNumber(a.quantity) || a.quantity < 0) return null;
  const lift = evidence?.lift;
  if (!validNumber(lift) || lift <= 1) return null;
  const rate = Math.max(0, Math.min(MAX_DISCOUNT * 100, Number(percent))) / 100;
  const demand = a.forecast_base_units * (1 + (lift - 1) * rate / REFERENCE_DISCOUNT);
  const sold = Math.min(a.quantity, Math.max(0, demand));
  const unitPrice = a.unit_price > 0 ? Number((a.unit_price * (1 - rate)).toFixed(2)) : null;
  return { percent: rate * 100, sold, leftover: Math.max(0, a.quantity - sold), unitPrice,
    revenue: unitPrice === null ? null : sold * unitPrice, clears: sold >= a.quantity - 1e-7 };
}

export function explainDiscount(a, evidence) {
  if (a.cls !== 'priority') return { available: false, summary: 'Discounting is not recommended for this lot.' };
  const rates = [...new Set([0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, a.markdown_pct])].sort((a, b) => a - b);
  const scenarios = rates.map(p => discountScenario(a, evidence, p)).filter(Boolean);
  if (!scenarios.length) return { available: false, summary: 'There is not enough positive demand-response evidence to justify the discount. Review this recommendation manually.' };
  const recommended = scenarios.find(s => Math.abs(s.percent - a.markdown_pct) < 1e-7);
  if (!recommended) return { available: false, summary: 'The recommended rate is outside the supported 0–50% policy range. Review it manually.' };
  const minimumClearance = scenarios.find(s => s.clears) || null;
  const bestRevenue = a.forecast_base_units > 0 && a.unit_price > 0
    ? scenarios.reduce((best, s) => s.revenue > best.revenue + 1e-7 ? s : best, scenarios[0]) : null;
  const stronger = scenarios.find(s => s.percent >= Math.max(30, a.markdown_pct + 15));
  let summary;
  if (a.forecast_base_units === 0) summary = 'No sales are forecast before expiry. A discount cannot create modelled demand; a staff review is needed.';
  else if (!bestRevenue) summary = 'Add a valid unit price to compare projected revenue. Review this recommendation manually.';
  else if (recommended.percent === 0 && recommended.clears) summary = `The forecast already covers the stock. Keeping the current price gives the highest projected revenue.`;
  else summary = `${n(recommended.percent)}% gives the highest projected sales revenue among 0–50% discounts in 5% steps.`;
  const clearanceAlternative = minimumClearance && minimumClearance.percent > recommended.percent ? minimumClearance : null;
  const comparison = clearanceAlternative || stronger;
  const tradeoff = clearanceAlternative && recommended.revenue !== null
    ? `Clearing the whole lot at ${n(clearanceAlternative.percent)}% would bring ${mad(recommended.revenue - clearanceAlternative.revenue)} MAD less. The recommendation favours revenue and may leave stock.`
    : bestRevenue ? 'Deeper discounts do not improve projected revenue. Any remaining stock still needs a staff decision.'
    : 'A revenue comparison needs a positive sales forecast and a supplied unit price.';
  const revenueTradeoff = comparison && bestRevenue && comparison.percent > recommended.percent
      && comparison.revenue < recommended.revenue - 0.01
    ? { from: recommended.percent, to: comparison.percent,
        addedUnits: comparison.sold - recommended.sold,
        extraSalesRevenue: (comparison.sold - recommended.sold) * comparison.unitPrice,
        priceReductionCost: recommended.sold * (recommended.unitPrice - comparison.unitPrice),
        netRevenueChange: comparison.revenue - recommended.revenue } : null;
  return { available: true, scenarios, recommended, minimumClearance, bestRevenue, stronger, summary, tradeoff, revenueTradeoff };
}

/** Sum independent lot scenarios; shared store/SKU demand is not reconciled. */
export function pricingSummary(actions, evidence) {
  const totals = { baselineRevenue: 0, recommendedRevenue: 0, incrementalRevenue: 0,
    baselineSold: 0, recommendedSold: 0, extraUnits: 0, leftoverUnits: 0, comparedLots: 0,
    baselineStockCost: 0, recommendedStockCost: 0, stockCostReduction: 0, costedLots: 0 };
  for (const a of actions) {
    const e = explainDiscount(a, evidence);
    if (!e.available) continue;
    const baseline = e.scenarios.find(s => s.percent === 0), recommended = e.recommended;
    if (Number.isFinite(a.unit_cost) && a.unit_cost > 0) {
      totals.baselineStockCost += baseline.leftover * a.unit_cost;
      totals.recommendedStockCost += recommended.leftover * a.unit_cost;
      totals.costedLots++;
    }
    if (recommended.revenue === null) continue;
    totals.comparedLots++;
    totals.baselineRevenue += baseline.revenue;
    totals.recommendedRevenue += recommended.revenue;
    totals.baselineSold += baseline.sold;
    totals.recommendedSold += recommended.sold;
    totals.leftoverUnits += recommended.leftover;
  }
  totals.incrementalRevenue = totals.recommendedRevenue - totals.baselineRevenue;
  totals.extraUnits = totals.recommendedSold - totals.baselineSold;
  totals.stockCostReduction = totals.baselineStockCost - totals.recommendedStockCost;
  return totals;
}
