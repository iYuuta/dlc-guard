// C3 — maximise projected whole-lot revenue under the assumed promo response.
// Evaluate 0–50% in 5% steps, using stock-capped demand and rounded unit prices.
// Equal revenues favour the smaller discount. Leftovers have no invented penalty.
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

export function markdownPct(excess, selloff, lift, price) {
  if (![excess, selloff, lift, price].every(Number.isFinite)
      || excess <= 0 || selloff <= 0 || lift <= 1 || price <= 0) return 0;
  const quantity = excess + selloff;
  let bestRate = 0, bestRevenue = selloff * Number(price.toFixed(2));
  for (let percent = 5; percent <= MAX_MARKDOWN * 100; percent += 5) {
    const rate = percent / 100;
    const sold = Math.min(quantity, selloff * (1 + (lift - 1) * rate / REFERENCE_DISCOUNT));
    const unitPrice = Number((price * (1 - rate)).toFixed(2));
    const revenue = sold * unitPrice;
    if (revenue > bestRevenue + 1e-7) { bestRevenue = revenue; bestRate = rate; }
  }
  return bestRate;
}
