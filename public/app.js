// DLC Guard — operator worklist. No framework, no build step.
const $ = s => document.querySelector(s);
const fmt = n => new Intl.NumberFormat('fr-FR').format(Math.round(n));
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const CLS = {
  withdraw: { label: 'WITHDRAW',  icon: '✖', color: 'var(--cat-1)', n: 'Withdraw' },
  priority: { label: 'DISCOUNT',  icon: '▼', color: 'var(--cat-2)', n: 'Discount' },
  review:   { label: 'CHECK',     icon: '⚠', color: 'var(--cat-3)', n: 'Check' },
  monitor:  { label: 'IGNORE',    icon: '✓', color: 'var(--cat-4)', n: 'Ignore' },
};
const ORDER = ['withdraw', 'priority', 'review'];
const KEY = 'dlcguard.done.v1';

import { readFile, run as runPipeline } from '/import.mjs';

const REF = await fetch('/data/results.json').then(r => r.json());
let res = REF;
let M = res.metrics, ALL = res.actions;
const useDataset = d => { res = d; M = d.metrics; ALL = d.actions; done = new Set(); save(); };
let done = new Set(JSON.parse(localStorage.getItem(KEY) || '[]'));
let tab = 'all', openLot = null;

const save = () => localStorage.setItem(KEY, JSON.stringify([...done]));
const stores = [...new Set(ALL.map(a => a.store_id))].sort();
$('#f-store').innerHTML = `<option value="">All stores</option>` +
  stores.map(s => `<option value="${s}">${s}</option>`).join('');
$('#store-label').textContent = res.imported ? 'Imported data' : 'One Retail · fresh';

// ---------- filtering ----------
function pool() {
  const st = $('#f-store').value, q = $('#q').value.trim().toLowerCase();
  return ALL.filter(a =>
    (!st || a.store_id === st) &&
    (!q || `${a.sku} ${a.lot_id} ${a.name}`.toLowerCase().includes(q)));
}
function sorted(rows) {
  const by = $('#f-sort').value;
  const c = [...rows];
  if (by === 'urgency') c.sort((a, b) => (a.days_left ?? 99) - (b.days_left ?? 99) || b.value_at_stake_mad - a.value_at_stake_mad);
  else if (by === 'qty') c.sort((a, b) => b.quantity - a.quantity);
  else c.sort((a, b) => b.value_at_stake_mad - a.value_at_stake_mad);
  return c;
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
      discounted ? 'Recommended price per unit' : 'Forecast demand covers the stock. No discount recommended.'],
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
        ${Number.isFinite(a.naive_selloff) ? `<div class="kv"><span>At the current sales rate</span><b>${a.naive_selloff} units</b></div>` : ''}
        <div class="kv"><span>Forecast sales</span><b>${a.forecast_selloff} units</b></div>
        <div class="kv"><span>Estimated surplus</span><b>${a.excess_units} units</b></div>
      </section>` : ''}
    </div>
    <div class="act detail-actions">
      <button class="btn primary" data-do="${esc(a.lot_id)}">${done.has(a.lot_id) ? '↺ Reopen' : '✓ Mark done'}</button>
      <button class="btn" data-close="1">Close</button>
    </div>
  </div>`;
}

function priceCell(a) {
  if (a.cls !== 'priority' || !Number.isFinite(a.unit_price)) return '<span class="flat">—</span>';
  if (!a.markdown_pct) return `<b>${money(a.unit_price)}</b><span class="price-note">No discount</span>`;
  return `<b>${money(a.price_after)}</b><span class="price-note"><s>${a.unit_price.toFixed(2)}</s><span class="cut">−${a.markdown_pct}%</span></span>`;
}

function row(a) {
  const c = CLS[a.cls], isDone = done.has(a.lot_id), isOpen = openLot === a.lot_id;
  return `<div class="row ${isDone ? 'done' : ''} ${isOpen ? 'open' : ''}" data-lot="${esc(a.lot_id)}">
    <button class="chk" aria-label="${isDone ? 'Reopen' : 'Mark done:'} ${esc(a.name)} lot ${esc(a.lot_id)}" aria-pressed="${isDone}">${isDone ? '✓' : ''}</button>
    <span class="badge b-${a.cls}"><i>${c.icon}</i>${c.label}</span>
    <span class="title"><b>${esc(a.name)}</b><span>${esc(a.sku)} <i>·</i> ${esc(a.store_id)} <i>·</i> Lot ${esc(a.lot_id)}</span></span>
    <span class="hide">${dlcPill(a)}</span>
    <span class="hide right">${fmt(a.quantity)}</span>
    <span class="hide right">${a.cls === 'priority' && Number.isFinite(a.excess_units) ? a.excess_units.toFixed(0) : '—'}</span>
    <span class="hide price">${priceCell(a)}</span>
    <span class="mad">${fmt(a.value_at_stake_mad)}</span>
    <button class="chev" aria-expanded="${isOpen}" aria-label="${isOpen ? 'Close' : 'View'} details for lot ${esc(a.lot_id)}">${isOpen ? '−' : '+'}</button>
    ${isOpen ? detail(a) : ''}
  </div>`;
}

function renderTabs(rows) {
  const open = rows.filter(a => !done.has(a.lot_id));
  const counts = { all: open.length };
  for (const k of ORDER) counts[k] = open.filter(a => a.cls === k).length;
  $('#tabs').innerHTML =
    `<button class="tab ${tab === 'all' ? 'on' : ''}" data-tab="all">All <b>${counts.all}</b></button>` +
    ORDER.map(k => `<button class="tab ${tab === k ? 'on' : ''}" data-tab="${k}">
      <i style="background:${CLS[k].color}"></i>${CLS[k].n} <b>${counts[k]}</b></button>`).join('');
}

function render() {
  const p = pool();
  renderTabs(p);
  const showDone = location.hash === '#/done';
  $('#tabs').hidden = showDone;
  $('#donebar').hidden = !showDone;
  $('#queue-title').textContent = showDone ? 'Completed lots' : 'Morning queue';
  $('#queue-subtitle').textContent = showDone ? 'Review completed actions or reopen a lot.' : 'Review the recommendation, then mark each lot done.';
  let rows = p.filter(a => showDone ? done.has(a.lot_id) : !done.has(a.lot_id));
  if (!showDone && tab !== 'all') rows = rows.filter(a => a.cls === tab);
  rows = sorted(rows);

  $('#rows').innerHTML = rows.length ? rows.map(row).join('')
    : `<div class="empty">${showDone ? 'Nothing marked done yet.'
        : 'Queue clear — every lot in this filter is handled.'}</div>`;

  const total = ALL.length, d = ALL.filter(a => done.has(a.lot_id)).length;
  $('#done-n').textContent = fmt(d);
  $('#queue-count').textContent = `${fmt(rows.length)} ${showDone ? 'completed' : 'to handle'}`;
  $('#prog-text').textContent = `${d} / ${total} done`;
  $('#prog-bar').style.width = (total ? (d / total) * 100 : 0) + '%';
  $('#n-work').textContent = total - d;
  $('#n-done').textContent = d;
}

// ---------- views ----------
function route() {
  const v = (location.hash.replace('#/', '') || 'dash');
  const view = ['model','done','import','dash'].includes(v) ? v : 'worklist';
  $('#v-worklist').hidden = ['model','import','dash'].includes(view);
  $('#v-dash').hidden = view !== 'dash';
  $('#v-model').hidden = view !== 'model';
  $('#v-import').hidden = view !== 'import';
  for (const a of document.querySelectorAll('nav.side a'))
    a.classList.toggle('on', a.dataset.v === view);
  if (view === 'model') renderModel();
  if (view === 'data') renderData();
  if (view === 'model') renderTraining();
  if (view === 'dash') renderDash();
  if (view === 'import') renderData();
  render();
}

const tile = (l, v, e) => `<div class="tile"><small>${l}</small><strong>${v}</strong>${e ? `<em>${e}</em>` : ''}</div>`;

async function renderModel() {
  const exact = M.macroF1 === 1;
  $('#m-c1').innerHTML = [
    tile('Lots classified exactly', exact ? `${fmt(res.scope.lots)} / ${fmt(res.scope.lots)}`
         : (M.macroF1 === null ? '—' : '—'),
         M.macroF1 === null ? 'imported data has no labels' : 'every class, no error'),
    tile('Macro F1', M.macroF1 === null ? '—' : M.macroF1.toFixed(4), 'rule conformance, not prediction'),
    tile('Baseline', M.baselineMacroF1.toFixed(4), 'systematic human check'),
    tile('Lots with no expiry', fmt(M.imputedLots), 'forced to human check'),
  ].join('');
  const pc = $('#m-perclass');
  if (res.imported) {
    pc.innerHTML = `<p class="sub" style="margin:0">Imported data has no labels, so the official score does not apply.</p>`;
  } else try {
    const rep = await fetch('/data/benchmark-report.json').then(r => r.json());
    const worst = Math.min(...rep.metrics.perClass.map(c => Math.min(c.f1, c.precision, c.recall)));
    pc.innerHTML = `<div class="classrow">` + rep.metrics.perClass.map(c =>
      `<span><i style="background:${CLS[c.label].color}"></i>${CLS[c.label].label}
         <b>${fmt(c.support)}</b></span>`).join('') +
      `</div><p class="sub" style="margin:8px 0 0">F1, precision and recall are
       ${worst === 1 ? '<strong>1.0000 on every class</strong>' : `as low as ${worst.toFixed(4)}`} —
       full report at <a href="/data/benchmark-report.json">/data/benchmark-report.json</a>.</p>`;
  } catch { pc.innerHTML = ''; }
  $('#m-c2').innerHTML = [
    tile('MAE naive run-rate', M.demand ? M.demand.naive.toFixed(2) : '—', 'units/day · the rule alone'),
    tile('MAE model', M.demand ? M.demand.model.toFixed(2) : '—',
         M.demand ? `units/day · <b>+${M.demand.gainPct} %</b>` : 'import inventory_daily + products + stores'),
    tile('Observed promo lift', '×' + M.promoLift.toFixed(2), 'promo vs non-promo'),
    tile('Sold below cost', fmt(M.belowCostUnits), 'cost is sunk · selling beats wasting'),
  ].join('');
  $('#m-note').innerHTML = `<strong>Read this before quoting the score.</strong> The benchmark labels
    are generated by a reference expiry rule, and C1 implements that rule exactly — so a perfect score
    is conformance, not prediction. The only genuinely learned number here is C2's
    ${M.demand ? `+${M.demand.gainPct} %` : 'forecast gain'}.`;
}

function renderData() {
  const t = $('#d-tables'); if (!t) return;
  t.innerHTML = (res.tables || []).map(([n, rows, use]) =>
    `<tr><td class="mono">${esc(n)}</td><td class="n">${fmt(rows)}</td><td>${esc(use)}</td></tr>`).join('')
    || `<tr><td colspan="3" style="color:var(--ink-3)">Imported dataset.</td></tr>`;
}


function renderDash() {
  const A = res.analytics;
  if (!A) {
    $('#dh-kpi').innerHTML = `<div class="tile"><small>Unavailable</small><strong>—</strong>
      <em>Aggregates are not computed for imported data.</em></div>`;
    for (const i of ['#dh-split','#dh-split-legend','#dh-store','#dh-sku','#dh-day','#dh-day-legend','#dh-table'])
      $(i).innerHTML = '';
    $('#dh-split-lede').textContent = '';
    return;
  }
  const total = res.scope.lots;
  const byCls0 = Object.fromEntries(A.byClass.map(c => [c.cls, c]));
  const atStake = ['priority', 'withdraw', 'review'].reduce((s, k) => s + byCls0[k].mad, 0);
  const months = { '11': 'November', '10': 'October', '12': 'December' };
  const d = x => `${+x.slice(8)} ${months[x.slice(5, 7)] || x.slice(5, 7)}`;
  $('#dh-scope').textContent =
    `${res.scope.stores} stores · ${res.scope.skus} fresh products · ${fmt(total)} lots · ${d(res.scope.from)} to ${d(res.scope.to)}`;

  $('#dh-kpi').innerHTML = [
    `<div class="tile kpi-hero"><small>Checks eliminated</small><strong>${M.controlsRemovedPct} %</strong>
      <em>${fmt(M.actionable)} lots need action, ${fmt(total - M.actionable)} do not</em></div>`,
    tile('Value at stake', fmt(atStake) + ' MAD', 'across the lots needing action'),
    tile('Recoverable', fmt(M.avoidedWasteMad) + ' MAD', `${fmt(M.savedUnits)} units, if marked down today`),
    tile('Already lost', fmt(M.sunkMad) + ' MAD', 'expired before triage — sunk'),
  ].join('');

  // one split, three parts — they sum to the value at stake
  const parts = ['priority', 'withdraw', 'review'].map(k => ({ k, ...byCls0[k] }));
  const sum = parts.reduce((s, p) => s + p.mad, 0) || 1;
  const WORD = { priority: 'recoverable by discounting', withdraw: 'already expired',
                 review: 'waiting on a manual check' };
  $('#dh-split-lede').innerHTML =
    `Of the <strong>${fmt(sum)} MAD</strong> at stake, ` +
    parts.map(p => `<strong>${fmt(p.mad)}</strong> is ${WORD[p.k]}`).join(', ') + '.';
  $('#dh-split').innerHTML = parts.map(p => {
    const pct = (p.mad / sum) * 100;
    return `<div style="flex:${p.mad};background:${CLS[p.k].color}"
      title="${CLS[p.k].label} — ${fmt(p.mad)} MAD across ${fmt(p.lots)} lots">
      ${pct > 9 ? `<span class="lbl">${pct.toFixed(0)} %</span>` : ''}</div>`;
  }).join('');
  $('#dh-split-legend').innerHTML = parts.map(p =>
    `<span><i style="background:${CLS[p.k].color}"></i>${CLS[p.k].label} — ${fmt(p.mad)} MAD · ${fmt(p.lots)} lots</span>`).join('');

  const hbars = (rows, labelOf, subOf, valueOf, color) => {
    const mx = Math.max(...rows.map(valueOf)) || 1;
    return `<div class="hbars">` + rows.map(r => `
      <div class="hbar"><span class="lab">${esc(labelOf(r))}${subOf ? `<small>${esc(subOf(r))}</small>` : ''}</span>
        <span class="tr"><i style="width:${(valueOf(r) / mx) * 100}%;background:${color}"
          title="${esc(labelOf(r))} — ${fmt(valueOf(r))} MAD"></i></span>
        <span class="vv">${fmt(valueOf(r))}</span></div>`).join('') + `</div>`;
  };
  $('#dh-store').innerHTML = hbars(A.byStore, r => r.store, r => `${r.actionable} lots`, r => r.mad, 'var(--cat-1)');
  $('#dh-sku').innerHTML   = hbars(A.bySku.slice(0, 10), r => r.name, r => r.sku, r => r.mad, 'var(--cat-3)');

  // stacked columns with a real value axis
  const keys = ['withdraw', 'priority', 'review'];
  const raw = Math.max(...A.byDay.map(x => x.mad)) || 1;
  const step = Math.pow(10, Math.floor(Math.log10(raw / 4)));
  const top = Math.ceil(raw / step) * step;
  const ticks = [1, 0.75, 0.5, 0.25, 0].map(f => top * f);
  $('#dh-day').innerHTML = `
    <div class="cols-wrap">
      <div class="cols-axis">${ticks.map(t => `<span>${fmt(t)}</span>`).join('')}</div>
      <div class="cols-plot">
        ${ticks.map((t, i) => `<div class="gl" style="top:${(i / (ticks.length - 1)) * 100}%"></div>`).join('')}
        <div class="cols-chart">${A.byDay.map(x => {
          const h = (x.mad / top) * 100, tot = keys.reduce((s, k) => s + x[k], 0) || 1;
          return `<div class="col" title="${d(x.day)} — ${fmt(x.mad)} MAD across ${x.actionable} lots">` +
            keys.map(k => `<i style="height:${h * (x[k] / tot)}%;background:${CLS[k].color}"></i>`).join('') + `</div>`;
        }).join('')}</div>
      </div>
    </div>
    <div class="cols-x">${A.byDay.map(x => `<span>${+x.day.slice(8)}</span>`).join('')}</div>`;
  $('#dh-day-legend').innerHTML = keys.map(k =>
    `<span><i style="background:${CLS[k].color}"></i>${CLS[k].label}</span>`).join('') +
    `<span style="color:var(--ink-3)">MAD at stake · day of ${months[res.scope.to.slice(5, 7)] || ''}</span>`;

  $('#dh-table').innerHTML = A.byStore.map(r => `<tr><td>${esc(r.store)}</td>
    <td class="n">${fmt(r.lots)}</td><td class="n">${fmt(r.actionable)}</td>
    <td class="n">${fmt(r.excess)}</td><td class="n">${fmt(r.avoided)}</td>
    <td class="n">${fmt(r.mad)}</td></tr>`).join('');
}

function renderTraining() {
  const T = M.training;
  if (!T) {
    $('#tr-setup').innerHTML = `<div class="tile"><small>Indisponible</small><strong>—</strong>
      <em>Import inventory_daily + products + stores to train C2.</em></div>`;
    for (const id of ['#tr-curve', '#tr-coef', '#tr-resid', '#tr-promo']) $(id).innerHTML = '';
    $('#tr-note').innerHTML = ''; return;
  }
  $('#tr-setup').innerHTML = [
    tile('Observations', fmt(T.rows), '84 days · 6 stores · 60 SKU'),
    tile('Train', fmt(T.trainRows), 'days before ' + T.cutDate),
    tile('Test', fmt(T.testRows), 'days from ' + T.cutDate + ' · never seen'),
    tile('Features', T.features.length, 'weekday, promo, price, demand, traffic'),
  ].join('');

  // learning curve
  const c = T.curve, naive = M.demand.naive;
  const W = 640, H = 170;
  const maxY = Math.max(naive, ...c.flatMap(p => [p.trainMae, p.testMae])) * 1.12;
  const x = i => (i / (c.length - 1)) * W;
  const y = v => H - (v / maxY) * H;
  const line = (key, col) => `<polyline fill="none" stroke="${col}" stroke-width="2"
     vector-effect="non-scaling-stroke" stroke-linejoin="round" points="${c.map((p, i) => `${x(i)},${y(p[key])}`).join(' ')}"/>` +
     c.map((p, i) => `<circle cx="${x(i)}" cy="${y(p[key])}" r="4" fill="${col}"
       vector-effect="non-scaling-size"><title>n=${fmt(p.n)} obs · MAE ${p[key]}</title></circle>`).join('');
  const grid = [0, 0.25, 0.5, 0.75, 1].map(f => {
    const v = maxY * (1 - f);
    return `<div class="gl" style="top:${f * H}px"><span>${v.toFixed(1)}</span></div>`;
  }).join('');
  $('#tr-curve').innerHTML = `
    <div class="chart" style="height:${H}px">${grid}
      <div class="plot">
        <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
          <line x1="0" y1="${y(naive)}" x2="${W}" y2="${y(naive)}" stroke="var(--ink-3)"
                stroke-width="1.5" stroke-dasharray="5 4" vector-effect="non-scaling-stroke"/>
          ${line('trainMae', 'var(--cat-1)')}${line('testMae', 'var(--cat-2)')}
        </svg>
      </div>
    </div>
    <div class="chart-x">${c.map(p => `<span>${fmt(p.n)}</span>`).join('')}</div>`;

  // coefficients
  const co = T.coefficients.filter(k => k.name !== 'intercept');
  const mx = Math.max(...co.map(k => Math.abs(k.w))) || 1;
  $('#tr-coef').innerHTML = `<div class="coef">` + co.map(k => {
    const pct = (Math.abs(k.w) / mx) * 50, pos = k.w >= 0;
    return `<div class="r"><span>${esc(k.name)}</span>
      <span class="track"><span class="zero" style="left:50%"></span>
        <i style="${pos ? `left:50%;width:${pct}%` : `right:50%;width:${pct}%`};
           background:${pos ? 'var(--cat-3)' : 'var(--cat-2)'}"></i></span>
      <span class="v">${k.w > 0 ? '+' : ''}${k.w.toFixed(3)}</span></div>`;
  }).join('') + `</div>`;

  // residuals
  const hmax = Math.max(...T.residuals.map(b => b.n)) || 1;
  const lbl = b => (b.lo === null || b.lo === -Infinity || b.lo === undefined) ? `< ${b.hi}`
    : (b.hi === null || b.hi === Infinity || b.hi === undefined) ? `≥ ${b.lo}` : `${b.lo} à ${b.hi}`;
  $('#tr-resid').innerHTML =
    `<div class="hist">${T.residuals.map(b =>
      `<div style="height:${(b.n / hmax) * 100}%" title="${lbl(b)} : ${fmt(b.n)}"><b>${b.n ? fmt(b.n) : ''}</b></div>`).join('')}</div>
     <div class="hist-x">${T.residuals.map(b => `<span>${lbl(b)}</span>`).join('')}</div>`;

  $('#tr-promo').innerHTML = [
    tile('Non-promo days', fmt(T.promo.offDays), T.promo.offMean + ' units/day'),
    tile('Promo days', fmt(T.promo.onDays), T.promo.onMean + ' units/day'),
    tile('Measured lift', '×' + M.promoLift.toFixed(2), 'ratio of the two means'),
  ].join('');
  $('#tr-note').innerHTML = `<strong>Assumption.</strong> The <span class="mono">promo</span> flag is
    binary — the history never says how deep the discount was. We attribute the lift to a 20 %
    reference discount and interpolate linearly.`;
}

// ---------- events ----------
$('#rows').addEventListener('click', e => {
  const doBtn = e.target.closest('[data-do]');
  if (doBtn) {
    const id = doBtn.dataset.do;
    done.has(id) ? done.delete(id) : done.add(id);
    save(); openLot = null; render(); return;
  }
  if (e.target.closest('[data-close]')) { openLot = null; render(); return; }
  if (e.target.closest('[data-stop]')) return;
  const r = e.target.closest('.row');
  if (!r) return;
  if (e.target.classList.contains('chk')) {
    const id = r.dataset.lot;
    done.has(id) ? done.delete(id) : done.add(id);
    save(); render(); return;
  }
  openLot = openLot === r.dataset.lot ? null : r.dataset.lot;
  render();
});
$('#tabs').addEventListener('click', e => {
  const t = e.target.closest('[data-tab]');
  if (t) { tab = t.dataset.tab; openLot = null; render(); }
});
for (const id of ['#f-store', '#f-sort', '#q']) $(id).addEventListener('input', () => { openLot = null; render(); });
$('#done-reset').onclick = () => { done = new Set(); save(); render(); };
$('#reset').onclick = () => {
  if (confirm('Reset the day? Every lot goes back to the queue.')) {
    done = new Set(); save(); render();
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
      tile('Loss avoided', fmt(M.avoidedWasteMad) + ' MAD', fmt(M.savedUnits) + ' units saved'),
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
  if (e.key === 'Escape') { openLot = null; render(); }
});
window.addEventListener('hashchange', route);
route();
