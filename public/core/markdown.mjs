// C3 — markdown rate from the observed promo elasticity.
//
// Objective: maximise RECOVERED REVENUE, not margin. On a lot already in stock
// the purchase cost is sunk; the only alternative to a discounted sale is a total
// write-off. Selling below cost is therefore still better than wasting the unit —
// we surface it rather than forbid it.
const num = (v, d = 0) => { const x = Number(v); return Number.isFinite(x) ? x : d; };
const isTrue = v => v === true || v === 'true' || v === '1' || v === 'True';
const REFERENCE_DISCOUNT = 0.20; // the observed lift is attributed to a ~20 % promo
export const MAX_MARKDOWN = 0.50;

export function promoLift(inventory) {
  let on = 0, off = 0, nOn = 0, nOff = 0;
  for (const r of inventory) {
    if (isTrue(r.promo)) { on += num(r.sold_units); nOn++; } else { off += num(r.sold_units); nOff++; }
  }
  if (!nOn || !nOff || !off) return 1;
  return (on / nOn) / (off / nOff);
}

export function markdownPct(excess, selloff, lift) {
  if (excess <= 0) return 0;
  if (selloff <= 0 || lift <= 1) return MAX_MARKDOWN; // expires today: clearance
  const needed = (excess + selloff) / selloff;
  if (needed <= 1) return 0;
  const pct = REFERENCE_DISCOUNT * (needed - 1) / (lift - 1);
  return Math.min(MAX_MARKDOWN, Math.round(pct * 100) / 100);
}
