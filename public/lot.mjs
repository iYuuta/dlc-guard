import { explainDiscount, discountScenario, salesBeforeSnapshot } from '/core/explanation.mjs';
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const units = n => Number(n).toLocaleString('en-GB', { maximumFractionDigits: 1 });
const cash = n => Number.isFinite(n) ? n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
const date = d => d && Number.isFinite(Date.parse(d)) ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : 'Not supplied';

function historyChart(a, evidence) {
  const past = salesBeforeSnapshot(a, evidence);
  const future = evidence?.schedules?.[a.lot_id] || [];
  if (!past.length && !future.length) return `<div class="evidence-empty">No sales history was supplied for this store and product. Import inventory_daily, products and stores to see the learned forecast.</div>`;
  const peak = Math.max(1, ...past.map(r => r[1]), ...future.map(r => r.units));
  const avg = past.length ? past.reduce((s, r) => s + r[1], 0) / past.length : null;
  return `<p class="history-context">${past.length ? `${past.length} prior daily observations · ${units(avg)} units/day on average` : 'No prior store/product observations supplied.'}</p>
    <div class="sales-plot-wrap"><span class="sales-axis">${units(peak)} units</span><div class="sales-plot">
      ${past.map((r, i) => `<div class="sales-day" data-history-date="${esc(r[0])}"><div class="sales-column"><button style="height:${r[1] / peak * 100}%" title="${date(r[0])}: ${units(r[1])} units sold${r[2] ? ' · promotion' : ''}${r[3] !== null ? ' · ' + cash(r[3]) + ' MAD' : ''}" aria-label="${date(r[0])}: ${units(r[1])} units sold${r[2] ? ', promotion' : ''}"></button></div><span>${i === 0 || i === past.length - 1 ? r[0].slice(5).replace('-', '/') : ''}</span></div>`).join('')}
      ${future.map((r, i) => `<div class="sales-day future-day ${i === 0 ? 'forecast-start' : ''}" data-forecast-date="${esc(r.date)}"><div class="sales-column"><button style="height:${r.units / peak * 100}%" title="${date(r.date)}: ${units(r.units)} forecast units${r.fraction < 1 ? ' · half trading day assumed' : ''}" aria-label="${date(r.date)}: ${units(r.units)} forecast units"></button></div><span>${r.date.slice(5).replace('-', '/')}</span></div>`).join('')}
    </div></div><div class="sales-legend"><span><i></i>Recorded sales</span>${future.length ? '<span class="forecast-key"><i></i>Forecast without discount</span>' : ''}<span>Hover or focus a bar for the daily value</span></div>`;
}

export function simulationResult(a, evidence, percent) {
  const s = discountScenario(a, evidence, percent);
  if (!s) return '';
  const base = discountScenario(a, evidence, 0);
  return `<div class="simulation-metrics">
    <div><span>Unit price</span><strong>${cash(s.unitPrice)} <small>MAD</small></strong></div>
    <div><span>Expected sales</span><strong>${units(s.sold)} <small>/ ${units(a.quantity)} units</small></strong></div>
    <div><span>Expected leftovers</span><strong>${units(s.leftover)} <small>units</small></strong></div>
    <div><span>Expected revenue</span><strong>${cash(s.revenue)} <small>MAD</small></strong></div>
  </div><p class="simulation-note">${s.revenue !== null ? `${cash(Math.abs(s.revenue - base.revenue))} MAD ${s.revenue >= base.revenue ? 'above' : 'below'} the no-discount scenario. ` : ''}${s.clears ? 'Expected to clear the lot.' : 'Some stock is expected to remain.'} Fractional units are expected averages. Exploring a rate does not change the queue recommendation.</p>`;
}

export function lotPage(a, res, isDone) {
  const evidence = res.decisionEvidence;
  const explanation = explainDiscount(a, evidence);
  const siblings = a.sku && a.sku !== '—' ? res.actions.filter(l => l.sku === a.sku && l.store_id === a.store_id) : [a];
  const model = a.selloff_basis === 'model';
  const intro = a.cls === 'priority' ? 'Discount decision' : a.cls === 'withdraw' ? 'Withdrawal decision' : 'Human check required';
  const label = a.cls === 'priority' ? (a.markdown_pct ? `Clearance recommendation: ${a.markdown_pct}%` : 'No discount needed')
    : a.cls === 'withdraw' ? 'Withdraw this lot from sale' : 'Verify this lot before taking action';
  const recommended = explanation.recommended;
  const best = explanation.bestRevenue;
  const history = salesBeforeSnapshot(a, evidence);
  let comparison = '';
  if (explanation.available) {
    const rows = [...new Set([0, a.markdown_pct, best?.percent, explanation.stronger?.percent].filter(v => v !== undefined))].sort((a,b) => a-b).map(p => discountScenario(a,evidence,p));
    const revenueAvailable = recommended.revenue !== null;
    const peak = Math.max(1, ...explanation.scenarios.map(s => revenueAvailable ? s.revenue : s.sold));
    comparison = `<section class="lot-section comparison-section" aria-labelledby="comparison-title">
      <div class="section-heading"><div><p class="eyebrow">Explore the trade-off</p><h2 id="comparison-title">${revenueAvailable ? 'Clear more stock or preserve more revenue?' : 'How much stock could each discount clear?'}</h2></div></div>
      <div class="pricing-rationale"><p>${esc(explanation.summary)}</p><p>${esc(explanation.tradeoff)}</p></div>
      ${explanation.revenueTradeoff ? `<div class="revenue-tradeoff"><p>What changes from ${explanation.revenueTradeoff.from}% to ${explanation.revenueTradeoff.to}%?</p><div class="revenue-bridge"><div><strong>+${cash(explanation.revenueTradeoff.extraSalesRevenue)} <small>MAD</small></strong><span>From ${units(explanation.revenueTradeoff.addedUnits)} extra units sold</span></div><div><strong>−${cash(explanation.revenueTradeoff.priceReductionCost)} <small>MAD</small></strong><span>Lower price on the other sales</span></div><div><strong>${cash(explanation.revenueTradeoff.netRevenueChange)} <small>MAD</small></strong><span>Net change in revenue</span></div></div></div>` : ''}
      <div class="discount-explorer"><label for="discount-slider">Try a discount <output id="discount-output" for="discount-slider">${a.markdown_pct}%</output></label><input id="discount-slider" type="range" min="0" max="50" step="5" value="${a.markdown_pct}"><div class="slider-labels"><span>No discount</span><span>50% policy cap</span></div></div>
      <div id="discount-result" aria-live="polite">${simulationResult(a,evidence,a.markdown_pct)}</div>
      <div class="scenario-chart-heading"><h3>${revenueAvailable ? 'Estimated revenue by discount' : 'Estimated units sold by discount'}</h3><span>${revenueAvailable ? 'MAD' : 'Units'} · click a column to compare</span></div>
      <div class="scenario-chart">${explanation.scenarios.map(s => `<button class="scenario-bar ${s.percent === a.markdown_pct ? 'selected' : ''}" data-scenario="${s.percent}" aria-pressed="${s.percent === a.markdown_pct}" aria-label="Try ${s.percent}% discount: ${revenueAvailable ? cash(s.revenue) + ' MAD revenue' : units(s.sold) + ' units sold'}"><span class="scenario-column"><i style="height:${(revenueAvailable ? s.revenue : s.sold) / peak * 100}%"></i></span><span>${s.percent}%</span></button>`).join('')}</div>
      <div class="comparison-scroll"><table class="comparison-table"><thead><tr><th>Discount</th><th>Unit price · MAD</th><th>Expected sales</th><th>Leftovers</th><th>Revenue · MAD</th></tr></thead><tbody>${rows.map(s => `<tr class="${s.percent === a.markdown_pct ? 'recommended-row' : ''}"><th>${s.percent}%<span class="scenario-label">${s.percent === a.markdown_pct ? 'Clearance policy' : ''}${best && s.percent === best.percent ? (s.percent === a.markdown_pct ? ' · ' : '') + 'Highest revenue*' : ''}</span></th><td>${cash(s.unitPrice)}</td><td>${units(s.sold)}</td><td>${units(s.leftover)}</td><td>${cash(s.revenue)}</td></tr>`).join('')}</tbody></table></div>
      <p class="comparison-caption">*Among 5% steps from 0–50%, under the assumed response curve. Revenue is for this whole lot, not profit or incremental surplus revenue. These are scenarios, not measured discount experiments.</p>
    </section>`;
  }
  return `<div class="lot-content">
    <a class="lot-back" href="#/worklist">← Action queue</a>
    <div class="lot-heading"><div><p class="eyebrow">${intro}</p><h1>${esc(a.name)}</h1><p class="scope">${esc(a.sku)} · Store ${esc(a.store_id)}</p></div><label class="lot-selector-label">Lot snapshot<select class="ctl" id="lot-selector">${siblings.map(l => `<option value="${esc(l.lot_id)}" ${l.lot_id === a.lot_id ? 'selected' : ''}>${esc(l.lot_id)} · ${date(l.snapshot_date)}</option>`).join('')}</select></label></div>
    <section class="lot-summary">
      <div class="lot-recommendation"><p class="eyebrow">${label}</p>${a.cls === 'priority' && a.unit_price > 0 ? `<p class="lot-recommended-price">${cash(a.price_after)} <span>MAD / unit</span>${a.markdown_pct ? `<s>${cash(a.unit_price)} MAD</s>` : ''}</p>` : `<h2>${a.cls === 'priority' ? 'Price not supplied' : 'Staff action required'}</h2>`}<p>${esc(a.cls === 'priority' && recommended ? recommended.clears ? 'Expected to clear the lot under the current assumptions.' : 'The policy cap is reached. Stock is still expected to remain.' : a.cls === 'priority' ? explanation.summary : a.reason)}</p><button class="btn primary" data-lot-done="${esc(a.lot_id)}">${isDone ? 'Reopen this lot' : 'Mark action completed'}</button></div>
      <dl class="lot-summary-facts"><div><dt>Stock on hand</dt><dd>${units(a.quantity)} units</dd></div><div><dt>Snapshot</dt><dd>${date(a.snapshot_date)}</dd></div><div><dt>Expiry</dt><dd>${a.dlc_imputed ? 'Unknown · human check required' : date(a.expiry_date)}</dd></div>${a.cls === 'priority' && Number.isFinite(a.forecast_base_units) ? `<div><dt>${model ? 'Forecast sales' : 'Sales-rate estimate'} before expiry</dt><dd>${units(a.forecast_base_units)} units</dd></div>` : ''}</dl>
    </section>
    <section class="lot-section" aria-labelledby="sales-history-title"><div class="section-heading"><div><p class="eyebrow">The evidence behind the forecast</p><h2 id="sales-history-title">Sales at this store, for this product</h2></div></div>${historyChart(a,evidence)}
      ${a.cls === 'priority' ? `<p class="history-method">${model ? `Ridge demand forecast: weekday, price, promotion, base demand and store traffic. Training observations are before ${date(evidence?.cutDate)}.` : 'The learned model was unavailable for this lot. This estimate uses its supplied daily sales rate.'} ${history.length ? 'Observed bars stop before this lot’s snapshot date.' : ''}${model && a.snapshot_date && evidence?.cutDate > a.snapshot_date ? ' The model training cutoff is later than this snapshot; this is not an as-of backtest.' : ''}</p>` : ''}
    </section>
    ${comparison}
    <details class="lot-method" id="lot-method"><summary>How the recommendation is calculated</summary><div>
      <p>The existing policy selects the smallest discount in 5% steps expected to clear the lot, up to a 50% cap. It does not solve for maximum revenue. When the cap still leaves stock, the recommendation is a clearance attempt. The revenue-first comparison does not assign a financial penalty to leftovers or include disposal costs.</p>
      ${a.cls === 'priority' ? `<p>Base sales before expiry: <strong>${units(a.forecast_base_units)}</strong> units${model ? ', including half a trading day on the expiry date' : ', using daily_sales × days_left'}. ${evidence?.source === 'reference_lift' ? 'This dataset uses the reference promo lift because no observed history was supplied.' : 'The promo lift is the ratio of mean sales on promo and non-promo observations across the supplied history.'}</p>
      <p><strong>Assumption:</strong> a ×${Number(evidence?.lift).toFixed(2)} lift is attributed to a 20% reference discount. The history has no actual discount depth, so this is not a measured product-specific price elasticity. The lift uses the supplied history as a whole; it is not calibrated as of each lot snapshot.</p><pre>Expected demand = base sales × (1 + (lift − 1) × discount / 0.20)
Expected sales = min(stock, expected demand)
Leftovers = stock − expected sales
Revenue = expected sales × rounded discounted unit price</pre>` : `<p>${esc(a.reason)}. Discount scenarios are not shown for withdrawn lots or lots requiring a human check.</p>`}
      <p>The dashboard values all surplus stock at the recommended prices as an opportunity, assuming it can all be sold. The scenarios on this page instead cap sales by the projected demand at each discount and show revenue for the whole lot. They are different quantities.</p>
      <p>The sales history is descriptive context. Forecast errors and the assumed response can change the outcome; none of these scenarios is a confirmed sale. Each lot/date is an independent snapshot.</p>
    </div></details>
  </div>`;
}
