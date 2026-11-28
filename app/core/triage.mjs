// C1 — deterministic DLC rule (the graded decision) + C4 — missing-date guardrail.
// Mirrors reference/fresh_triage.py exactly. Auditable line by line.
export const LABELS = ['review', 'withdraw', 'priority', 'monitor'];
const DAY = 86400000;
const num = v => { const x = Number(v); return Number.isFinite(x) ? x : NaN; };
export const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);

/**
 * @returns {{cls:string, daysLeft:number|null, imputed:boolean, reason:string}}
 */
export function triage(lot, products) {
  // C4 — no expiry date: impute for information, but ALWAYS route to a human.
  if (!lot.expiry_date) {
    const shelf = num(products[lot.sku]?.shelf_life_days);
    const imputed = Number.isFinite(shelf) && shelf > 0;
    return {
      cls: 'review',
      daysLeft: imputed ? shelf : null,
      imputed,
      reason: 'No expiry date — human check required'
            + (imputed ? ` (estimated J+${shelf} from shelf life, indicative)` : ''),
    };
  }
  const qty = num(lot.quantity), sales = num(lot.daily_sales);
  if (!Number.isFinite(qty) || !Number.isFinite(sales) || qty < 0 || sales < 0) {
    return { cls: 'review', daysLeft: null, imputed: false,
             reason: 'Missing or out-of-domain value — sent to check' };
  }
  const days = daysBetween(lot.snapshot_date, lot.expiry_date);
  if (days < 0) {
    return { cls: 'withdraw', daysLeft: days, imputed: false,
             reason: `Expired ${-days} day(s) ago — withdraw now` };
  }
  const selloff = Math.max(0, sales) * Math.max(0, days);
  if (days <= 2 && qty > selloff) {
    return { cls: 'priority', daysLeft: days, imputed: false,
             reason: `Expires J+${days} · stock ${qty} exceeds expected sell-off ${selloff}` };
  }
  return { cls: 'monitor', daysLeft: days, imputed: false,
           reason: `Expires J+${days} · sell-off covers the stock` };
}
