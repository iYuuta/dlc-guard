// DLC Guard — operator worklist. No framework, no build step.
const $ = s => document.querySelector(s);
const fmt = n => new Intl.NumberFormat('en-GB').format(Math.round(n));
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const CLS = {
  withdraw: { label: 'WITHDRAW',  icon: 'stop', color: 'var(--cat-1)', n: 'Withdraw' },
  priority: { label: 'DISCOUNT',  icon: 'tag', color: 'var(--cat-2)', n: 'Discount' },
  review:   { label: 'CHECK',     icon: 'date', color: 'var(--cat-3)', n: 'Check' },
  monitor:  { label: 'IGNORE',    icon: 'check', color: 'var(--cat-4)', n: 'Ignore' },
  keep:     { label: 'KEEP PRICE', icon: 'check', color: 'var(--cat-4)', n: 'Keep price' },
};
const ORDER = ['priority', 'keep', 'withdraw', 'review'];
const matchesTab = (a, key) => key === 'priority' ? a.cls === 'priority' && a.markdown_pct > 0
  : key === 'keep' ? a.cls === 'priority' && !a.markdown_pct : a.cls === key;
const KEY = 'dlcguard.done.v1';
const pendingCompletions = new Set(), completionTimers = new Map();
let toastTimer = null, undoAction = null;

import { readFile, run as runPipeline } from '/import.mjs';
import { explainDiscount, pricingSummary } from '/core/explanation.mjs';
import { lotPage, simulationResult, wholeUnitEstimate } from '/lot.mjs';
import { modelPage } from '/model.mjs';

const REF = await fetch('/data/results.json').then(r => r.json());
let res = REF;
let M = res.metrics, ALL = res.actions;
let explanationCache = new Map();
const explanationFor = a => {
  if (!explanationCache.has(a.lot_id)) explanationCache.set(a.lot_id, explainDiscount(a, res.decisionEvidence));
  return explanationCache.get(a.lot_id);
};
const useDataset = d => {
  explanationCache = new Map();
  for (const timer of completionTimers.values()) clearTimeout(timer);
  completionTimers.clear(); pendingCompletions.clear();
  clearTimeout(toastTimer); undoAction = null; $('#action-toast').hidden = true;
  res = d; M = d.metrics; ALL = d.actions; done = new Set(); openLot = null; tab = 'priority'; save();
  $('#q').value = '';
  $('#f-store').innerHTML = '<option value="">All stores</option>' + [...new Set(ALL.map(a => a.store_id))].sort()
    .map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
  $('#store-label').textContent = res.imported ? 'Imported dataset' : 'Reference dataset';
};
let done = new Set(JSON.parse(localStorage.getItem(KEY) || '[]'));
let tab = 'priority', openLot = null;
let sortKey = 'mad', sortDirection = 'desc';

const save = () => localStorage.setItem(KEY, JSON.stringify([...done]));
const stores = [...new Set(ALL.map(a => a.store_id))].sort();
$('#f-store').innerHTML = `<option value="">All stores</option>` +
  stores.map(s => `<option value="${s}">${s}</option>`).join('');
$('#store-label').textContent = res.imported ? 'Imported dataset' : 'Reference dataset';

// ---------- filtering ----------
function pool() {
  const st = $('#f-store').value, q = $('#q').value.trim().toLowerCase();
  return ALL.filter(a =>
    (!st || a.store_id === st) &&
    (!q || `${a.sku} ${a.lot_id} ${a.name}`.toLowerCase().includes(q)));
}
function sorted(rows) {
  const value = a => sortKey === 'urgency' ? (a.dlc_imputed ? null : a.days_left)
    : sortKey === 'qty' ? a.quantity
    : sortKey === 'surplus' ? (a.cls === 'priority' && Number.isFinite(a.excess_units)
      ? wholeUnitEstimate(a.quantity, a.forecast_base_units ?? a.quantity - a.excess_units).leftover : null)
    : sortKey === 'price' ? (a.cls === 'priority' && a.unit_price > 0 ? a.price_after : null)
    : a.value_at_stake_mad;
  return [...rows].sort((a, b) => {
    const av = value(a), bv = value(b), aValid = Number.isFinite(av), bValid = Number.isFinite(bv);
    if (aValid !== bValid) return aValid ? -1 : 1;
    return (aValid ? (av - bv) * (sortDirection === 'asc' ? 1 : -1) : 0)
      || a.lot_id.localeCompare(b.lot_id, 'en', { numeric: true });
  });
}

function renderSort() {
  $('#f-sort').value = sortKey;
  for (const button of document.querySelectorAll('[data-sort]')) {
    const active = button.dataset.sort === sortKey;
    const next = active && sortDirection === 'asc' ? 'descending' : active ? 'ascending'
      : button.dataset.sort === 'urgency' ? 'ascending' : 'descending';
    button.setAttribute('aria-pressed', String(active));
    button.setAttribute('aria-label', `${button.childNodes[0].textContent.trim()}: ${active ? sortDirection === 'asc' ? 'ascending' : 'descending' : 'not sorted'}. Sort ${next}`);
    button.title = `Sort ${next}`;
    button.querySelector('.sort-arrow').textContent = active ? sortDirection === 'asc' ? '↑' : '↓' : '↕';
  }
}

// ---------- rendering ----------
function dlcPill(a) {
  if (a.dlc_imputed || a.days_left === null || a.days_left === undefined)
    return `<span class="pill warn">Check date</span>`;
  if (a.days_left < 0) return `<span class="pill hot">${-a.days_left}d overdue</span>`;
  if (a.days_left === 0) return `<span class="pill warn">Today</span>`;
  return `<span class="pill ${a.days_left <= 2 ? 'warn' : ''}">${a.days_left}d left</span>`;
}

const money = v => typeof v === 'number' && Number.isFinite(v)
  ? `${v.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} <small>MAD</small>` : '—';

function detail(a) {
  const forecast = a.cls === 'priority' && Number.isFinite(a.forecast_selloff);
  const discounted = a.cls === 'priority' && a.markdown_pct > 0;
  const action = {
    withdraw: ['Withdraw from sale', 'This lot is past its expiry date.'],
    priority: [discounted ? `Apply a ${a.markdown_pct}% discount` : 'Keep the current price',
      discounted ? 'Price chosen to minimise projected waste' : 'No stock-clearing benefit is forecast from a discount.'],
    review: ['Check this lot', 'Confirm the expiry and stock details before taking action.'],
    monitor: ['Keep on sale', 'No action required.'],
  }[a.cls];
  const valueLabel = a.cls === 'priority' ? 'Estimated surplus value' : 'Stock value at cost';
  return `<div class="detail" data-stop="1">
    <div class="detail-grid">
      <section class="recommendation recommendation-${a.cls}">
        <h4>Recommended action</h4>
        <h3>${action[0]}</h3>
        ${discounted ? `<div class="recommended-price">${money(a.price_after)}<s>${money(a.unit_price)}</s></div>` : ''}
        <p>${action[1]}</p>
        <details class="decision-reason"><summary>Why this action?</summary><p>${esc(a.reason)}</p></details>
      </section>
      <section class="lot-facts">
        <h4>Lot details</h4>
        <div class="kv"><span>Stock on hand</span><b>${fmt(a.quantity)} units</b></div>
        <div class="kv"><span>Expiry</span><b>${dlcPill(a)}</b></div>
        <div class="kv"><span>Unit cost</span><b>${money(a.unit_cost)}</b></div>
        <div class="kv"><span>${valueLabel}</span><b>${money(a.value_at_stake_mad)}</b></div>
      </section>
      ${forecast ? `<section class="forecast-facts">
        <h4>Demand before expiry</h4>
        ${Number.isFinite(a.naive_selloff) ? `<div class="kv"><span>At the current sales rate</span><b>${wholeUnitEstimate(a.quantity, a.naive_selloff).sold} units</b></div>` : ''}
        <div class="kv"><span>Forecast sales, no discount</span><b>${wholeUnitEstimate(a.quantity, a.forecast_base_units ?? a.forecast_selloff).sold} units</b></div>
        <div class="kv"><span>Estimated surplus</span><b>${wholeUnitEstimate(a.quantity, a.forecast_base_units ?? a.forecast_selloff).leftover} units</b></div>
      </section>` : ''}
    </div>
    <div class="act detail-actions">
      <button class="btn primary" data-do="${esc(a.lot_id)}">${done.has(a.lot_id) ? '↺ Reopen' : '✓ Mark done'}</button>
      <a class="btn" href="#/lot/${encodeURIComponent(a.lot_id)}" data-lot-link>View sales &amp; decision</a>
      <button class="btn" data-close="1">Close</button>
    </div>
  </div>`;
}

function priceCell(a) {
  if (a.cls !== 'priority' || !Number.isFinite(a.unit_price)) return '<span class="flat">—</span>';
  const price = !a.markdown_pct ? `<b>${money(a.unit_price)}</b><span class="price-note">No discount</span>`
    : `<b>${money(a.price_after)}</b><span class="price-note"><s>${a.unit_price.toFixed(2)}</s><span class="cut">−${a.markdown_pct}%</span></span>`;
  return `<a class="discount-link" href="#/lot/${encodeURIComponent(a.lot_id)}" data-lot-link data-discount-help="${esc(a.lot_id)}" aria-describedby="discount-tooltip">${price}<span class="discount-help-label">${a.markdown_pct ? 'Why ' + a.markdown_pct + '%' : 'Why no discount'}?</span></a>`;
}

function row(a) {
  const status = a.cls === 'priority' && !a.markdown_pct ? 'keep' : a.cls;
  const c = CLS[status], isDone = done.has(a.lot_id), isOpen = openLot === a.lot_id;
  const completing = pendingCompletions.has(a.lot_id);
  return `<div class="row ${isDone ? 'done' : ''} ${completing ? 'just-completed' : ''} ${isOpen ? 'open' : ''}" data-lot="${esc(a.lot_id)}">
    <button class="chk" aria-label="${isDone ? 'Reopen' : 'Mark done:'} ${esc(a.name)} lot ${esc(a.lot_id)}" aria-pressed="${isDone}">${isDone ? '✓' : ''}</button>
    <span class="badge b-${completing ? 'completed' : status}"><svg class="icon"><use href="#i-${completing ? 'check' : c.icon}"/></svg>${completing ? 'COMPLETED' : c.label}</span>
    <span class="title"><a class="product-link" data-lot-link href="#/lot/${encodeURIComponent(a.lot_id)}">${esc(a.name)}</a><span>${esc(a.sku)} <i>·</i> ${esc(a.store_id)} <i>·</i> Lot ${esc(a.lot_id)}</span></span>
    <span class="hide">${dlcPill(a)}</span>
    <span class="hide right">${fmt(a.quantity)}</span>
    <span class="hide right">${a.cls === 'priority' && Number.isFinite(a.excess_units) ? wholeUnitEstimate(a.quantity, a.forecast_base_units ?? a.quantity - a.excess_units).leftover : '—'}</span>
    <span class="hide price">${priceCell(a)}</span>
    <span class="mad">${fmt(a.value_at_stake_mad)}</span>
    <button class="chev" aria-expanded="${isOpen}" aria-label="${isOpen ? 'Close' : 'View'} details for lot ${esc(a.lot_id)}">${isOpen ? '−' : '+'}</button>
    ${isOpen ? detail(a) : ''}
  </div>`;
}

function renderTabs(rows) {
  const open = rows.filter(a => !done.has(a.lot_id));
  const counts = { all: open.length };
  for (const k of ORDER) counts[k] = open.filter(a => matchesTab(a, k)).length;
  $('#tabs').innerHTML = ORDER.map(k => `<button class="tab ${tab === k ? 'on' : ''}" data-tab="${k}">
      <i style="background:${CLS[k].color}"></i>${CLS[k].n} <b>${counts[k]}</b></button>`).join('') +
    `<button class="tab ${tab === 'all' ? 'on' : ''}" data-tab="all">All <b>${counts.all}</b></button>`;
}

function render() {
  renderSort();
  const p = pool();
  renderTabs(p);
  const showDone = location.hash === '#/done';
  $('#tabs').hidden = showDone;
  $('#donebar').hidden = !showDone;
  $('#queue-title').textContent = showDone ? 'Completed lots' : tab === 'priority' ? 'Discount queue' : tab === 'keep' ? 'Keep-price reviews' : 'Action queue';
  $('#queue-subtitle').textContent = showDone ? 'Review completed actions or reopen a lot.' : 'Review the recommendation, then mark each lot done.';
  let rows = p.filter(a => showDone ? done.has(a.lot_id) : !done.has(a.lot_id) || pendingCompletions.has(a.lot_id));
  if (!showDone && tab !== 'all') rows = rows.filter(a => matchesTab(a, tab));
  rows = sorted(rows);

  $('#rows').innerHTML = rows.length ? rows.map(row).join('')
    : `<div class="empty">${showDone ? 'Nothing marked done yet.'
        : 'Queue clear — every lot in this filter is handled.'}</div>`;

  const total = ALL.length, d = ALL.filter(a => done.has(a.lot_id)).length;
  $('#done-n').textContent = fmt(d);
  $('#queue-count').textContent = `${fmt(showDone ? rows.length : rows.filter(a => !done.has(a.lot_id)).length)} ${showDone ? 'completed' : 'to handle'}`;
  $('#prog-text').innerHTML = `${d} / ${total}<span class="completion-word"> completed</span>`;
  $('#prog-text').setAttribute('aria-label', `${d} of ${total} actions completed`);
  $('#prog-bar').style.width = (total ? (d / total) * 100 : 0) + '%';
  $('#n-work').textContent = total - d;
  $('#n-done').textContent = d;
}

function setCompletion(id, completed, announce = true) {
  const a = ALL.find(a => a.lot_id === id);
  if (!a) return;
  if (completionTimers.has(id)) clearTimeout(completionTimers.get(id));
  completionTimers.delete(id);
  completed ? done.add(id) : done.delete(id);
  pendingCompletions.delete(id);
  if (completed && location.hash === '#/worklist') {
    pendingCompletions.add(id);
    completionTimers.set(id, setTimeout(() => {
      pendingCompletions.delete(id); completionTimers.delete(id); render();
    }, 1500));
  }
  save(); openLot = null; render();
  const lotButton = $('#v-lot [data-lot-done]');
  if (lotButton?.dataset.lotDone === id) lotButton.textContent = completed ? 'Reopen this lot' : '✓ Mark completed';
  if (announce) {
    clearTimeout(toastTimer);
    undoAction = () => setCompletion(id, !completed, false);
    $('#action-toast').innerHTML = `<svg class="icon"><use href="#i-check"/></svg><div><strong>${esc(a.name)} ${completed ? 'completed' : 'reopened'}</strong><span>Lot ${esc(id)} · ${completed ? 'Saved in Completed' : 'Returned to the queue'}</span></div><button data-undo>Undo</button><button data-dismiss-toast aria-label="Dismiss notification">×</button>`;
    $('#action-toast').hidden = false;
    toastTimer = setTimeout(() => { $('#action-toast').hidden = true; }, 8000);
  } else $('#action-toast').hidden = true;
}

// ---------- views ----------
function route() {
  const v = (location.hash.replace('#/', '') || 'dash');
  const view = v.startsWith('lot/') ? 'lot' : ['model','done','import','dash'].includes(v) ? v : 'worklist';
  $('#discount-tooltip').hidden = true;
  $('#v-worklist').hidden = ['model','import','dash','lot'].includes(view);
  $('#v-lot').hidden = view !== 'lot';
  $('#v-dash').hidden = view !== 'dash';
  $('#v-model').hidden = view !== 'model';
  $('#v-import').hidden = view !== 'import';
  for (const a of document.querySelectorAll('nav.side a')) {
    const active = a.dataset.v === (view === 'lot' ? 'worklist' : view);
    a.classList.toggle('on', active);
    if (active) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  if (view === 'model') renderModel();
  if (view === 'data') renderData();
  if (view === 'dash') renderDash();
  if (view === 'import') renderData();
  if (view === 'lot') {
    let id;
    try { id = decodeURIComponent(v.slice(4)); } catch { id = null; }
    const a = ALL.find(a => a.lot_id === id);
    $('#v-lot').innerHTML = a ? lotPage(a, res, done.has(a.lot_id))
      : '<div class="lot-content"><h1>Lot not found</h1><p>This lot is not in the selected dataset.</p><a href="#/worklist">Back to action queue</a></div>';
    $('#v-lot').scrollTop = 0;
  }
  render();
}

const tile = (l, v, e) => `<div class="tile"><small>${l}</small><strong>${v}</strong>${e ? `<em>${e}</em>` : ''}</div>`;

function renderModel() { $('#v-model').innerHTML = modelPage(res); }

function renderData() {
  const t = $('#d-tables'); if (!t) return;
  t.innerHTML = (res.tables || []).map(([n, rows, use]) =>
    `<tr><td class="mono">${esc(n)}</td><td class="n">${fmt(rows)}</td><td>${esc(use)}</td></tr>`).join('')
    || `<tr><td colspan="3" style="color:var(--ink-3)">Imported dataset.</td></tr>`;
}


function renderDash() {
  const total = res.scope.lots;
  const pricing = M.pricing?.baselineStockCost !== undefined ? M.pricing : pricingSummary(ALL, res.decisionEvidence);
  const priority = ALL.filter(a => a.cls === 'priority');
  const priced = ALL.some(a => a.unit_price > 0 || a.unit_cost > 0);
  const date = value => {
    if (!value) return null;
    const d = new Date(value);
    return Number.isFinite(d.getTime()) ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : null;
  };
  const from = date(res.scope.from), to = date(res.scope.to);
  $('#dh-scope').textContent = [from && to ? `${from} – ${to}` : 'Selected dataset',
    `${res.scope.stores} stores`, `${fmt(total)} lots reviewed`].join(' · ');
  $('#dh-loss').innerHTML = !priority.length ? 'No surplus flagged'
    : pricing.costedLots ? `${pricing.baselineStockCost > 0 ? '−' : ''}${fmt(pricing.baselineStockCost)} <span>MAD</span>` : 'Add unit costs';
  $('#dh-loss-caption').textContent = !priority.length ? 'No near-expiry surplus is flagged in this dataset.'
    : pricing.costedLots ? 'Purchase cost of stock expected to expire unsold if prices stay unchanged.'
    : 'Import purchase costs to estimate the projected expiry loss.';
  $('#dh-units').innerHTML = `<strong>${fmt(M.savedUnits)}</strong> units expected to remain unsold without discounts`;
  $('#dh-estimate').textContent = 'Illustrative scenario. Demand is estimated per lot and may overlap across lots; actual expiry losses may differ.';
  const riskMax = Math.max(pricing.baselineStockCost, pricing.recommendedStockCost, 1);
  const displayedLossReduction = Math.round(pricing.baselineStockCost) - Math.round(pricing.recommendedStockCost);
  const reductionPct = pricing.baselineStockCost > 0 ? Math.round(pricing.stockCostReduction / pricing.baselineStockCost * 100) : 0;
  $('#dh-risk').innerHTML = pricing.costedLots ? `
    <p class="risk-gain ${displayedLossReduction < 0 ? 'worse' : ''}">${displayedLossReduction >= 0 ? '+' : '−'}${fmt(Math.abs(displayedLossReduction))} <span>MAD</span></p>
    <p class="risk-gain-caption">${Math.abs(reductionPct)}% ${reductionPct >= 0 ? 'lower' : 'higher'} projected expiry loss</p>
    <div class="loss-breakdown" role="img" aria-label="${Math.max(0, reductionPct)}% of the original projected loss avoided; ${Math.max(0, 100-reductionPct)}% remains"><i style="width:${Math.max(0, Math.min(100, pricing.stockCostReduction / riskMax * 100))}%"></i></div>
    <div class="risk-remaining"><span>Remaining projected loss</span><strong>${pricing.recommendedStockCost > 0 ? '−' : ''}${fmt(pricing.recommendedStockCost)} <small>MAD</small></strong></div>`
    : '<p class="scope">Add unit costs and a valid forecast to compare projected expiry loss.</p>';
  const actionable = M.actionable;
  $('#dh-workload-summary').textContent = `${fmt(actionable)} of ${fmt(total)} reference lots flagged`;
  $('#dh-focus').innerHTML = `
    <div class="focus-comparison"><div><span>Without triage</span><b>${fmt(total)} <small>lots</small></b></div><div class="focus-track"><i style="width:100%"></i></div></div>
    <div class="focus-comparison focused"><div><span>With DLC Guard</span><b>${fmt(actionable)} <small>to act on</small></b></div><div class="focus-track"><i style="width:${total ? actionable / total * 100 : 0}%"></i></div></div>
    <div class="focus-result"><strong>${M.controlsRemovedPct}%</strong><span>fewer lots in the action queue</span></div>`;
  const sumFor = cls => ALL.filter(a => a.cls === cls).reduce((sum, a) => sum + (a.value_at_stake_mad || 0), 0);
  const paths = [
    { cls: 'priority', icon: 'tag', title: 'Reduce expiry losses', value: displayedLossReduction, label: 'projected expiry loss reduction', text: 'Review discounts for stock expected to remain unsold.', link: 'Review discounts' },
    { cls: 'withdraw', icon: 'stop', title: 'Withdraw expired lots', value: M.sunkMad, label: 'stock already expired', text: 'Remove from sale. This value cannot be recovered.', link: 'Review withdrawals' },
    { cls: 'review', icon: 'date', title: 'Check uncertain lots', value: sumFor('review'), label: 'stock awaiting a check', text: 'Verify dates and data before making a decision.', link: 'Check these lots' },
  ];
  $('#dh-action-count').textContent = `${fmt(actionable)} lots need attention`;
  $('#dh-decisions').innerHTML = paths.map((p, i) => `<article class="decision-path ${p.cls === 'priority' ? 'decision-opportunity' : ''}">
    <div class="decision-top"><svg class="icon"><use href="#i-${p.icon}"/></svg><span>${String(i + 1).padStart(2, '0')}</span></div>
    <h3>${p.title}</h3><p class="decision-count">${fmt(p.cls === 'priority' ? priority.filter(a => a.markdown_pct > 0).length : res.counts[p.cls] || 0)} lots</p>
    <p class="decision-value">${(p.cls === 'priority' ? pricing.costedLots : priced) ? fmt(p.value) : '—'} <span>MAD</span></p><span class="decision-value-label">${p.label}</span>
    <p class="decision-description">${p.text}</p><button class="text-link" data-queue="${p.cls}">${p.link}<svg class="icon"><use href="#i-arrow"/></svg></button>
  </article>`).join('');

  // Rank the stores by the actionable surplus, rather than money already lost.
  const stores = new Map();
  for (const a of priority) {
    const r = stores.get(a.store_id) || { store: a.store_id, count: 0, value: 0 };
    r.count++; r.value += a.value_at_stake_mad || 0; stores.set(a.store_id, r);
  }
  const ranked = [...stores.values()].sort((a, b) => b.value - a.value || b.count - a.count);
  const max = ranked[0]?.value || 1;
  $('#dh-stores').innerHTML = ranked.map((r, i) => `<button class="store-ranking" data-queue="priority" data-store="${esc(r.store)}">
    <span class="store-number">${String(i + 1).padStart(2, '0')}</span><span class="store-description"><strong>Store ${esc(r.store)}</strong><small>${r.count} lots to review</small></span>
    <span class="store-measure"><b>${priced ? fmt(r.value) : '—'}</b><span class="store-track"><i style="width:${Math.max(0, r.value / max * 100)}%"></i></span></span>
    <svg class="icon"><use href="#i-arrow"/></svg></button>`).join('') || '<p class="empty">No discount lots in this dataset.</p>';

  const sample = priority.find(a => a.markdown_pct === 15 && a.unit_price > 0) || priority.find(a => a.markdown_pct > 0 && a.unit_price > 0) || priority[0];
  $('#dh-spotlight').innerHTML = sample ? `
    <div class="section-heading"><div><p class="eyebrow">From insight to shelf</p><h2>A recommendation in practice</h2></div><svg class="icon"><use href="#i-tag"/></svg></div>
    <div class="spotlight-product"><div><h3>${esc(sample.name)}</h3><p>${esc(sample.sku)} · Store ${esc(sample.store_id)} · Lot ${esc(sample.lot_id)}</p></div>${dlcPill(sample)}</div>
    <div class="spotlight-price"><div><small>Recommended unit price</small><strong>${sample.unit_price > 0 ? money(sample.price_after) : 'Price not supplied'}</strong></div>
      ${sample.markdown_pct > 0 && sample.unit_price > 0 ? `<a class="spotlight-discount" data-lot-link data-discount-help="${esc(sample.lot_id)}" aria-describedby="discount-tooltip" href="#/lot/${encodeURIComponent(sample.lot_id)}">−${sample.markdown_pct}%<s>${sample.unit_price.toFixed(2)} MAD</s><small>Why this discount?</small></a>` : ''}</div>
    <div class="spotlight-facts"><div><strong>${fmt(sample.quantity)}</strong><span>in stock</span></div>
      ${Number.isFinite(sample.forecast_selloff) ? `<div><strong>${wholeUnitEstimate(sample.quantity, sample.forecast_base_units ?? sample.forecast_selloff).sold}</strong><span>forecast sales*</span></div>` : ''}
      <div><strong>${wholeUnitEstimate(sample.quantity, sample.forecast_base_units ?? sample.quantity-sample.excess_units).leftover}</strong><span>surplus units</span></div></div>
    <p class="spotlight-note">${Number.isFinite(sample.forecast_selloff) ? '*Before expiry, without the discount.' : 'Based on the current sales rate.'} Recommendation awaits staff action.</p>
    <a class="text-link" href="#/lot/${encodeURIComponent(sample.lot_id)}" data-lot-link>See forecast &amp; discount reasoning<svg class="icon"><use href="#i-arrow"/></svg></a>`
    : `<h2>No discounts to review.</h2><p class="sub">Open the action queue for withdrawals and checks.</p><button class="text-link" data-queue="all">Open action queue<svg class="icon"><use href="#i-arrow"/></svg></button>`;

  const days = res.analytics?.byDay || [];
  $('#dh-history').hidden = !days.length;
  const peak = Math.max(1, ...days.map(d => d.avoided));
  $('#dh-trend').innerHTML = `<div class="trend-bars">` + days.map(d => `<div class="trend-day"><span>${fmt(d.avoided)}</span><div class="trend-column"><i style="height:${d.avoided / peak * 100}%"></i></div><small>${esc(date(d.day))}</small></div>`).join('') + '</div><p class="scope">Estimated surplus stock value in MAD. Each date is an independent snapshot.</p>';
}

// Dashboard links open the relevant work, with the same filters as the queue.
document.addEventListener('click', e => {
  const lotLink = e.target.closest('[data-lot-link], [data-open-lot], [data-focus-lot]');
  if (lotLink) {
    e.preventDefault();
    const encoded = lotLink.getAttribute('href')?.split('#/lot/')[1];
    let id = lotLink.dataset.openLot || lotLink.dataset.focusLot;
    if (!id && encoded) { try { id = decodeURIComponent(encoded); } catch { id = null; } }
    if (id) {
      const hash = '#/lot/' + encodeURIComponent(id);
      if (location.hash === hash) route(); else location.hash = hash;
    }
    return;
  }
  const link = e.target.closest('[data-queue]');
  if (!link) return;
  e.preventDefault();
  tab = link.dataset.queue;
  $('#f-store').value = link.dataset.store || '';
  $('#q').value = link.dataset.focusLot || '';
  openLot = link.dataset.focusLot || null;
  if (location.hash === '#/worklist') route();
  else location.hash = '#/worklist';
});

// ---------- events ----------
let helpTrigger = null;
const hideDiscountHelp = () => { $('#discount-tooltip').hidden = true; helpTrigger = null; };
const showDiscountHelp = trigger => {
  if (helpTrigger === trigger) return;
  const a = ALL.find(a => a.lot_id === trigger.dataset.discountHelp);
  if (!a) return;
  const e = explanationFor(a), tooltip = $('#discount-tooltip');
  tooltip.textContent = e.summary + ' Open the lot to compare discounts.';
  tooltip.hidden = false;
  const rect = trigger.getBoundingClientRect(), box = tooltip.getBoundingClientRect();
  tooltip.style.left = Math.max(12, Math.min(rect.right - box.width, innerWidth - box.width - 12)) + 'px';
  const top = rect.bottom + 10 + box.height <= innerHeight - 12 ? rect.bottom + 10 : rect.top - box.height - 10;
  tooltip.style.top = Math.max(12, top) + 'px';
  helpTrigger = trigger;
};
document.addEventListener('pointerover', e => {
  const trigger = e.target.closest('[data-discount-help]');
  if (trigger) showDiscountHelp(trigger);
});
document.addEventListener('pointerout', e => {
  const trigger = e.target.closest('[data-discount-help]');
  if (trigger && !trigger.contains(e.relatedTarget)) hideDiscountHelp();
});
document.addEventListener('focusin', e => {
  const trigger = e.target.closest('[data-discount-help]');
  if (trigger) showDiscountHelp(trigger); else hideDiscountHelp();
});
window.addEventListener('scroll', () => {
  if (!helpTrigger) return;
  const trigger = helpTrigger, rect = trigger.getBoundingClientRect();
  if (!trigger.isConnected || !rect.width || rect.bottom < 72 || rect.top > innerHeight) return hideDiscountHelp();
  helpTrigger = null;
  showDiscountHelp(trigger);
}, true);
window.addEventListener('resize', hideDiscountHelp);

function updateDiscountScenario(percent) {
  const id = decodeURIComponent(location.hash.slice('#/lot/'.length));
  const a = ALL.find(a => a.lot_id === id);
  if (!a) return;
  $('#discount-slider').value = percent;
  $('#discount-output').textContent = percent + '%';
  $('#discount-result').innerHTML = simulationResult(a, res.decisionEvidence, percent);
  for (const b of document.querySelectorAll('[data-scenario]')) {
    const active = Number(b.dataset.scenario) === percent;
    b.classList.toggle('selected', active); b.setAttribute('aria-pressed', active);
  }
}
$('#v-lot').addEventListener('input', e => {
  if (e.target.id === 'discount-slider') updateDiscountScenario(Number(e.target.value));
});
$('#v-lot').addEventListener('change', e => {
  if (e.target.id === 'lot-selector') location.hash = '#/lot/' + encodeURIComponent(e.target.value);
});
$('#v-lot').addEventListener('click', e => {
  const scenario = e.target.closest('[data-scenario]');
  if (scenario) updateDiscountScenario(Number(scenario.dataset.scenario));
  const completion = e.target.closest('[data-lot-done]');
  if (completion) {
    const id = completion.dataset.lotDone;
    setCompletion(id, !done.has(id));
  }
});
$('#rows').addEventListener('click', e => {
  if (e.target.closest('[data-lot-link]')) return;
  const doBtn = e.target.closest('[data-do]');
  if (doBtn) {
    const id = doBtn.dataset.do;
    setCompletion(id, !done.has(id)); return;
  }
  if (e.target.closest('[data-close]')) { openLot = null; render(); return; }
  if (e.target.closest('[data-stop]')) return;
  const r = e.target.closest('.row');
  if (!r) return;
  if (e.target.closest('.chk')) {
    const id = r.dataset.lot;
    setCompletion(id, !done.has(id)); return;
  }
  openLot = openLot === r.dataset.lot ? null : r.dataset.lot;
  render();
});
$('#tabs').addEventListener('click', e => {
  const t = e.target.closest('[data-tab]');
  if (t) { tab = t.dataset.tab; openLot = null; render(); }
});
for (const id of ['#f-store', '#q']) $(id).addEventListener('input', () => { openLot = null; render(); });
$('#f-sort').addEventListener('input', () => {
  sortKey = $('#f-sort').value; sortDirection = sortKey === 'urgency' ? 'asc' : 'desc';
  openLot = null; render();
});
$('.head').addEventListener('click', e => {
  const button = e.target.closest('[data-sort]');
  if (!button) return;
  const key = button.dataset.sort;
  sortDirection = key === sortKey ? sortDirection === 'asc' ? 'desc' : 'asc' : key === 'urgency' ? 'asc' : 'desc';
  sortKey = key; openLot = null; hideDiscountHelp(); render();
});
function clearCompletedActions() {
  for (const timer of completionTimers.values()) clearTimeout(timer);
  completionTimers.clear(); pendingCompletions.clear();
  clearTimeout(toastTimer); $('#action-toast').hidden = true; undoAction = null;
  done = new Set(); save(); render();
}
$('#done-reset').onclick = clearCompletedActions;
$('#action-toast').addEventListener('click', e => {
  if (e.target.closest('[data-undo]')) { clearTimeout(toastTimer); undoAction?.(); }
  if (e.target.closest('[data-dismiss-toast]')) { clearTimeout(toastTimer); $('#action-toast').hidden = true; }
});
$('#reset').onclick = () => {
  if (confirm('Clear completed actions? All marked lots return to the queue.')) {
    clearCompletedActions();
  }
};
function download(content, name, type = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
$('#dl').onclick = () => {
  if (res.imported) return download(toCsvRows(ALL), 'dlc-guard-plan.csv');
  const a = document.createElement('a');
  a.href = '/data/action_list.csv'; a.download = 'dlc-guard-plan.csv'; a.click();
};
function toCsvRows(rows) {
  if (!rows.length) return '';
  const h = Object.keys(rows[0]);
  const e = v => /[",\n]/.test(String(v ?? '')) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v ?? '');
  return [h.join(','), ...rows.map(r => h.map(k => e(r[k])).join(','))].join('\n') + '\n';
}

// ---------- import view ----------
const staged = new Map();          // kind -> {name, rows}
let lastRun = null;
const KINDS = { evaluation_inputs: 'evaluation inputs', fresh_lots: 'fresh_lots',
  inventory_daily: 'inventory_daily', products: 'products', stores: 'stores',
  predictions_template: 'blank predictions template', shelf_audits: 'shelf_audits', unknown: 'unrecognised' };

function drawStaged() {
  const out = [...staged.entries()].map(([kind, f]) => {
    const usable = !['unknown', 'predictions_template'].includes(kind);
    return `<div class="file"><span class="k ${usable ? 'ok' : 'no'}">${esc(KINDS[kind] || kind)}</span>
      <span class="nm">${esc(f.name)}</span><span class="rc">${fmt(f.rows.length)} rows</span></div>`;
  });
  $('#imp-files').innerHTML = out.length ? `<div class="filelist">${out.join('')}</div>` : '';
  $('#imp-actions').hidden = !out.length;
  $('#n-imp').textContent = staged.size || '';
  const haveLots = staged.has('fresh_lots') || staged.has('evaluation_inputs');
  $('#imp-run').disabled = !haveLots;
  $('#imp-run').style.opacity = haveLots ? 1 : .45;
}
const say = (html, cls) => { $('#imp-msg').innerHTML = html ? `<div class="msg ${cls}">${html}</div>` : ''; };

async function ingest(fileList) {
  const errs = [];
  for (const f of fileList) {
    try {
      const parsed = await readFile(f);
      if (parsed.kind === 'unknown') errs.push(`${esc(f.name)}: unrecognised format.`);
      else if (parsed.kind === 'predictions_template')
        errs.push(`${esc(f.name)}: that is the blank predictions template, not a data source.`);
      staged.set(parsed.kind, parsed);
    } catch (e) { errs.push(esc(e.message)); }
  }
  drawStaged();
  say(errs.length ? errs.join('<br>') : '', 'err');
  if (!errs.length && staged.size) say(`${staged.size} table(s) ready.`, 'ok');
}

const drop = $('#drop');
['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', e => ingest(e.dataTransfer.files));
$('#pick').onclick = () => $('#files').click();
$('#files').onchange = e => ingest(e.target.files);
$('#imp-clear').onclick = () => { staged.clear(); drawStaged(); say('', ''); $('#imp-result').hidden = true; };

$('#imp-run').onclick = () => {
  try {
    const tables = Object.fromEntries([...staged.entries()].map(([k, v]) => [k, v.rows]));
    lastRun = runPipeline(tables, REF.metrics.promoLift);
    useDataset(lastRun);
    $('#imp-result').hidden = false;
    $('#imp-reset').hidden = false;
    $('#imp-tiles').innerHTML = [
      tile('Lots triaged', fmt(lastRun.scope.lots), 'layers: ' + lastRun.layers.join(' + ')),
      tile('To handle', fmt(M.actionable), M.controlsRemovedPct + ' % of checks eliminated'),
      tile('Projected extra revenue', fmt(M.pricing.incrementalRevenue) + ' MAD', 'compared with no discount'),
      tile('No expiry', fmt(M.imputedLots), 'forced to human check'),
    ].join('');
    const full = lastRun.layers.includes('C2');
    $('#imp-note').innerHTML = full
      ? `All four layers ran, forecast and elasticity included.`
      : `<strong>C2 did not run.</strong> Without <span class="mono">inventory_daily</span> +
         <span class="mono">products</span> + <span class="mono">stores</span>, sell-off falls back to the
         observed run-rate and elasticity uses the reference lift (×${REF.metrics.promoLift}). C1 stays exact.`;
    say(`Triage complete: ${fmt(lastRun.scope.lots)} lots.`, 'ok');
  } catch (e) { say(esc(e.message), 'err'); $('#imp-result').hidden = true; }
};
$('#imp-go').onclick = () => { location.hash = '#/worklist'; };
$('#imp-dl').onclick = () => download(lastRun.predictionsCsv, 'hns-fresh-predictions.csv');
$('#imp-dl-plan').onclick = () => download(toCsvRows(lastRun.actions), 'dlc-guard-plan.csv');
$('#imp-reset').onclick = () => {
  useDataset(REF); $('#imp-result').hidden = true; $('#imp-reset').hidden = true;
  staged.clear(); drawStaged(); say('Reference dataset restored.', 'ok'); route();
};
document.addEventListener('keydown', e => {
  if (e.key === '/' && document.activeElement !== $('#q')) { e.preventDefault(); $('#q').focus(); }
  if (e.key === 'Escape') {
    hideDiscountHelp();
    if (openLot !== null) { openLot = null; render(); }
  }
});
window.addEventListener('hashchange', route);
route();
