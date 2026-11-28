// C2 — demand forecast. Ridge regression, normal equations + Gaussian pivot. No deps.
const num = (v, d = 0) => { const x = Number(v); return Number.isFinite(x) ? x : d; };
const isTrue = v => v === true || v === 'true' || v === '1' || v === 'True';

export function ridge(X, y, lam = 1.0) {
  const n = X[0].length;
  const A = Array.from({ length: n + 1 }, () => new Float64Array(n + 1));
  const b = new Float64Array(n + 1);
  for (let r = 0; r < X.length; r++) {
    const x = [...X[r], 1];
    for (let p = 0; p <= n; p++) { b[p] += x[p] * y[r]; for (let q = 0; q <= n; q++) A[p][q] += x[p] * x[q]; }
  }
  for (let p = 0; p <= n; p++) A[p][p] += lam;
  for (let col = 0; col <= n; col++) {
    let piv = col;
    for (let r = col + 1; r <= n; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    [A[col], A[piv]] = [A[piv], A[col]]; const t = b[col]; b[col] = b[piv]; b[piv] = t;
    if (Math.abs(A[col][col]) < 1e-12) continue;
    for (let r = col + 1; r <= n; r++) {
      const k = A[r][col] / A[col][col];
      for (let q = col; q <= n; q++) A[r][q] -= k * A[col][q];
      b[r] -= k * b[col];
    }
  }
  const w = new Float64Array(n + 1);
  for (let r = n; r >= 0; r--) {
    let s = b[r]; for (let q = r + 1; q <= n; q++) s -= A[r][q] * w[q];
    w[r] = Math.abs(A[r][r]) > 1e-12 ? s / A[r][r] : 0;
  }
  return Array.from(w);
}

const feats = (dow, promo, price, base, traffic) =>
  [...Array.from({ length: 7 }, (_, k) => (dow === k ? 1 : 0)), promo, price / 100, base, traffic];

/** Trains on inventory_daily. Returns {predict, weights, mae:{naive,model,gainPct}} */
export function fitDemand(inventory, products, stores) {
  const prod = Object.fromEntries(products.map(p => [p.sku, p]));
  const strg = Object.fromEntries(stores.map(s => [s.store_id, s]));
  const rows = [];
  for (const r of inventory) {
    const p = prod[r.sku], s = strg[r.store_id];
    if (!p || !s) continue;
    rows.push({
      date: r.date, key: r.store_id + '|' + r.sku, y: num(r.sold_units),
      f: feats(new Date(r.date + 'T00:00:00Z').getUTCDay(), isTrue(r.promo) ? 1 : 0,
               num(r.price_mad), num(p.base_demand), num(s.traffic_index)),
    });
  }
  rows.sort((a, b) => (a.date < b.date ? -1 : 1));
  // honest temporal split: train on the past, measure on the future
  const cut = rows[Math.floor(rows.length * 0.8)].date;
  const tr = rows.filter(r => r.date < cut), te = rows.filter(r => r.date >= cut);
  const w = ridge(tr.map(r => r.f), tr.map(r => r.y));
  const dot = f => Math.max(0, [...f, 1].reduce((s, v, k) => s + v * w[k], 0));
  const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
  const last = {}; for (const r of tr) last[r.key] = r.y;
  const fallback = mean(tr.map(r => r.y));
  const naive = mean(te.map(r => Math.abs((last[r.key] ?? fallback) - r.y)));
  const model = mean(te.map(r => Math.abs(dot(r.f) - r.y)));
  const predict = (dow, promo, price, sku, storeId) => {
    const p = prod[sku], s = strg[storeId];
    if (!p || !s) return null;
    return dot(feats(dow, promo, price, num(p.base_demand), num(s.traffic_index)));
  };
  // learning curve: retrain on growing prefixes of the (time-ordered) train set
  const curve = [];
  for (const frac of [0.05, 0.1, 0.25, 0.5, 0.75, 1]) {
    const n = Math.max(20, Math.floor(tr.length * frac));
    const sub = tr.slice(0, n);
    const wi = ridge(sub.map(r => r.f), sub.map(r => r.y));
    const fi = f => Math.max(0, [...f, 1].reduce((s, v, k) => s + v * wi[k], 0));
    curve.push({ frac, n,
      trainMae: +mean(sub.map(r => Math.abs(fi(r.f) - r.y))).toFixed(3),
      testMae:  +mean(te.map(r => Math.abs(fi(r.f) - r.y))).toFixed(3) });
  }
  // residuals on the held-out set, bucketed
  const resid = te.map(r => dot(r.f) - r.y);
  const edges = [-8, -5, -3, -1, 1, 3, 5, 8];
  const hist = edges.map((e, i) => ({
    lo: i === 0 ? -Infinity : edges[i - 1], hi: e,
    n: resid.filter(v => v < e && (i === 0 || v >= edges[i - 1])).length }));
  hist.push({ lo: 8, hi: Infinity, n: resid.filter(v => v >= 8).length });

  const FEATURES = ['lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim',
                    'promo', 'prix/100', 'demande_base', 'trafic_magasin'];
  return { predict, weights: w, trainRows: tr.length, testRows: te.length,
           cutDate: cut, features: FEATURES,
           coefficients: FEATURES.map((name, i) => ({ name, w: +w[i].toFixed(4) }))
                          .concat([{ name: 'intercept', w: +w[w.length - 1].toFixed(4) }]),
           curve, residuals: hist,
           mae: { naive: +naive.toFixed(3), model: +model.toFixed(3),
                  gainPct: +((1 - model / naive) * 100).toFixed(1) } };
}

/**
 * Cumulative expected sell-off over the remaining shelf life, day by day.
 *
 * The lot is sellable ON its expiry date too, so we count days
 * snapshot..expiry inclusive. Triage happens in the morning, so the expiry day
 * itself is worth only part of a trading day -- EXPIRY_DAY_FRACTION. Without
 * this, a lot expiring today forecasts zero sell-off, its whole stock counts as
 * surplus, and the discount pins to the cap for every such lot.
 */
export const EXPIRY_DAY_FRACTION = 0.5;

export function expectedSelloff(predict, lot, daysLeft) {
  const start = Date.parse(lot.snapshot_date);
  const days = Math.max(0, daysLeft);
  let total = 0;
  for (let k = 0; k <= days; k++) {
    const q = predict(new Date(start + k * 86400000).getUTCDay(), 0, num(lot.price_mad), lot.sku, lot.store_id);
    if (q === null) return null;
    total += (k === days ? EXPIRY_DAY_FRACTION : 1) * q;
  }
  return total;
}
