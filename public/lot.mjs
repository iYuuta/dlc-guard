import { explainDiscount, discountScenario, salesBeforeSnapshot } from '/core/explanation.mjs';
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const units = n => Number.isFinite(n) ? n.toLocaleString('en-GB', { maximumFractionDigits: 0 }) : '—';
const cash = n => Number.isFinite(n) ? n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
const date = d => d && Number.isFinite(Date.parse(d)) ? new Date(d).toLocaleDateString('en-GB', {day:'numeric',month:'short',timeZone:'UTC'}) : 'Unknown';

// Conservative whole-unit planning counts; pricing keeps the unrounded mean.
export function wholeUnitEstimate(quantity, forecast) {
  if (!Number.isFinite(quantity) || !Number.isFinite(forecast)) return { sold: null, leftover: null };
  const stock = Math.max(0, Math.round(quantity));
  const sold = Math.min(stock, Math.floor(Math.max(0, forecast) + 1e-7));
  return { sold, leftover: stock - sold };
}

function historyChart(a, evidence) {
  const past = salesBeforeSnapshot(a,evidence,14), future = evidence?.schedules?.[a.lot_id] || [];
  if (!past.length && !future.length) return '<p class="scope">No sales history supplied for this store and product.</p>';
  const peak = Math.max(1,...past.map(r=>r[1]),...future.map(r=>r.units));
  return `<div class="mini-history">${past.map(r=>`<span class="mini-day"><i style="height:${r[1]/peak*100}%" title="${date(r[0])}: ${units(r[1])} sold"></i></span>`).join('')}${future.map(r=>`<span class="mini-day future"><i style="height:${r.units/peak*100}%" title="${date(r.date)}: ${units(r.units)} forecast"></i></span>`).join('')}</div><div class="mini-history-labels"><span>${date(past[0]?.[0])}</span><span>Past sales <i>·</i> <b>Forecast</b></span><span>${date(future.at(-1)?.date || past.at(-1)?.[0])}</span></div>`;
}

export function simulationResult(a,evidence,percent) {
  const s = discountScenario(a,evidence,percent);
  if (!s) return '<p class="scope">A discount comparison is unavailable for this lot.</p>';
  const estimate = wholeUnitEstimate(a.quantity, s.sold);
  const sold = a.quantity ? estimate.sold/Math.round(a.quantity)*100 : 0;
  return `<div class="preview-heading"><h3>${percent}% discount</h3><span>${percent===a.markdown_pct ? 'Current recommendation' : 'Preview only'}</span></div><div class="stock-visual" role="img" aria-label="${units(estimate.sold)} expected sold, ${units(estimate.leftover)} expected left over"><span class="stock-sold" style="width:${sold}%"></span><span class="stock-left" style="width:${100-sold}%"></span></div><div class="stock-outcomes"><div><i></i><strong>${units(estimate.sold)}</strong><span>expected to sell</span></div><div class="leftover-outcome"><i></i><strong>${units(estimate.leftover)}</strong><span>left over</span></div></div><div class="preview-money"><div><span>Unit price</span><strong>${cash(s.unitPrice)} <small>MAD</small></strong></div><div><span>Sales revenue</span><strong>${cash(s.revenue)} <small>MAD</small></strong></div></div>`;
}

export function lotPage(a,res,isDone) {
  const evidence=res.decisionEvidence,e=explainDiscount(a,evidence),priority=a.cls==='priority';
  const siblings=a.sku && a.sku!=='—' ? res.actions.filter(l=>l.sku===a.sku&&l.store_id===a.store_id) : [a];
  const rec=e.recommended,best=e.bestRevenue;
  const rates=e.available ? [...new Set([a.markdown_pct,e.minimumClearance?.percent,e.stronger?.percent,0].filter(v=>v!==undefined))].sort((a,b)=>a-b) : [];
  const title=priority ? a.markdown_pct>0 ? 'Recommended discount' : 'Keep the current price' : a.cls==='withdraw' ? 'Withdraw from sale' : 'Check the expiry date';
  const expiry=a.dlc_imputed||a.days_left===null ? 'Date needs checking' : a.days_left<0 ? `${-a.days_left}d overdue` : a.days_left===0 ? 'Expires today' : `${a.days_left}d to expiry`;
  let reason='';
  if (e.available) {
    if (e.minimumClearance && e.minimumClearance.percent > rec.percent && rec.revenue !== null)
      reason=`${e.minimumClearance.percent}% would clear the lot, but return ${cash(rec.revenue-e.minimumClearance.revenue)} MAD less. This recommendation favours revenue.`;
    else reason=e.summary;
  }
  return `<div class="lot-content compact-lot"><a class="lot-back" href="#/worklist">← Discount queue</a><div class="lot-heading"><div><p class="eyebrow">${esc(a.sku)} · Store ${esc(a.store_id)}</p><h1>${esc(a.name)}</h1><p class="scope">${units(a.quantity)} units in stock · <span class="expiry-inline">${expiry}</span></p></div><label class="lot-selector-label">Lot<select class="ctl" id="lot-selector">${siblings.map(l=>`<option value="${esc(l.lot_id)}" ${l.lot_id===a.lot_id?'selected':''}>${esc(l.lot_id)} · ${date(l.snapshot_date)}</option>`).join('')}</select></label></div>
    <section class="price-decision"><div><p class="eyebrow">${title}</p><div class="price-decision-value">${priority ? `<strong>${a.markdown_pct}%</strong><div><b>${cash(a.price_after)} <small>MAD / unit</small></b>${a.markdown_pct ? `<s>${cash(a.unit_price)} MAD</s>`:''}</div>` : `<h2>${a.cls==='withdraw'?'Remove this lot from sale':'Staff review required'}</h2>`}</div>${reason?`<p class="price-reason">${esc(reason)}</p>`:!priority?`<p class="price-reason">${esc(a.reason)}</p>`:''}</div><button class="btn primary" data-lot-done="${esc(a.lot_id)}">${isDone?'Reopen this lot':'✓ Mark completed'}</button></section>
    ${e.available ? `<div class="pricing-workspace"><section class="lot-section stock-preview"><p class="eyebrow">Before expiry · ${units(a.quantity)} units available</p><div id="discount-result" aria-live="polite">${simulationResult(a,evidence,a.markdown_pct)}</div><p class="scope preview-caption">Sold units rounded down for planning. Revenue uses the full forecast.</p></section><section class="lot-section discount-options"><div class="section-heading"><h2>Compare discounts</h2><span>Choose a preview</span></div><div class="scenario-options">${rates.map(p=>{const s=discountScenario(a,evidence,p),estimate=wholeUnitEstimate(a.quantity,s.sold);return `<button class="scenario-option ${p===a.markdown_pct?'selected':''}" data-scenario="${p}" aria-pressed="${p===a.markdown_pct}"><div><strong>${p}%</strong><span>${p===a.markdown_pct?'Recommended':p===0?'No discount':e.minimumClearance&&p===e.minimumClearance.percent?'Clearance option':'Deeper discount'}</span></div><b>${cash(s.revenue)} <small>MAD</small></b><span class="option-stock"><i style="width:${a.quantity?estimate.sold/Math.round(a.quantity)*100:0}%"></i></span><small>${units(estimate.sold)} sold <i>·</i> ${units(estimate.leftover)} left</small></button>`;}).join('')}</div><details class="custom-discount"><summary>Try another discount</summary><label for="discount-slider">Discount <output id="discount-output">${a.markdown_pct}%</output></label><input id="discount-slider" type="range" min="0" max="50" step="5" value="${a.markdown_pct}"></details><p class="scope preview-caption">Whole-lot sales revenue, not profit. Previewing does not change the recommendation.</p></section></div>` : priority?'<div class="evidence-empty">There is not enough information for a discount comparison.</div>':''}
    <details class="lot-disclosure"><summary>Sales history &amp; forecast</summary><div>${historyChart(a,evidence)}<p class="scope">${a.selloff_basis==='model'?`Historical demand model · trained before ${date(evidence?.cutDate)}`:priority?'Estimate uses the supplied daily sales rate.':''} · ${date(a.snapshot_date)} snapshot</p></div></details>
    ${e.revenueTradeoff?`<details class="lot-disclosure"><summary>Why leave some stock?</summary><div><p class="scope">${e.revenueTradeoff.from}% → ${e.revenueTradeoff.to}%</p><div class="revenue-bridge"><div><strong>+${cash(e.revenueTradeoff.extraSalesRevenue)} <small>MAD</small></strong><span>Extra units sold</span></div><div><strong>−${cash(e.revenueTradeoff.priceReductionCost)} <small>MAD</small></strong><span>Lower price on other sales</span></div><div><strong>${cash(e.revenueTradeoff.netRevenueChange)} <small>MAD</small></strong><span>Net revenue change</span></div></div></div></details>`:''}
    <details class="lot-disclosure"><summary>Pricing assumptions</summary><div><p class="scope">The demand model forecasts sales. The pricing rule assumes a ×${Number(evidence?.lift||1).toFixed(2)} lift at a 20% discount and uses 5% steps up to 50%. This response is not a learned product-specific elasticity. The recommendation maximises projected sales revenue on this grid, even when some stock remains. The clearance option is shown separately; disposal costs are not included.</p><p class="scope">History stops before this snapshot. Each lot is an independent snapshot. Outcomes are estimates, not confirmed sales. The dashboard values all surplus as an opportunity; these previews limit sales to estimated demand.</p></div></details></div>`;
}
