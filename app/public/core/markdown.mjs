// C3 — markdown rate from the observed promo elasticity.
//
// Policy: smallest 5% discount step projected to clear stock, capped at 50%.
// This prioritises clearance, not maximum revenue. The explanation layer compares
// it with a revenue-first alternative without changing this recommendation.
// Purchase cost is sunk; below-cost prices are surfaced rather than forbidden.
const num = (v, d = 0) => { const x = Number(v); return Number.isFinite(x) ? x : d; };
const isTrue = v => v === true || v === 'true' || v === '1' || v === 'True';
export const REFERENCE_DISCOUNT = 0.20; // assumed depth of the observed promo flag
export const MAX_MARKDOWN = 0.50;

export function promoLift(inventory) {
  let on = 0, off = 0, nOn = 0, nOff = 0;
  for (const r of inventory) {
    if (isTrue(r.promo)) { on += num(r.sold_units); nOn++; } else { off += num(r.sold_units); nOff++; }
  }
  if (!nOn || !nOff || !off) return 1;
  return (on / nOn) / (off / nOff);
}

/** Retailers price in round steps, not basis points. */
const STEP = 0.05;

export function markdownPct(excess, selloff, lift) {
  if (excess <= 0) return 0;
  if (selloff <= 0 || lift <= 1) return MAX_MARKDOWN;   // nothing will move at full price
  const needed = (excess + selloff) / selloff;          // demand multiplier required
  if (needed <= 1) return 0;
  const pct = REFERENCE_DISCOUNT * (needed - 1) / (lift - 1);
  const snapped = Math.ceil(pct / STEP) * STEP;         // round UP to the next retail step
  return Math.min(MAX_MARKDOWN, Math.round(snapped * 100) / 100);
}
