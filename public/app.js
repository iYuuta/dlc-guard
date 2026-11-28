// DLC Guard — operator worklist. No framework, no build step.
const $ = s => document.querySelector(s);
const fmt = n => new Intl.NumberFormat('fr-FR').format(Math.round(n));
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const CLS = {
  withdraw: { label: 'RETIRER',   icon: '✖', color: 'var(--cat-1)', n: 'À retirer' },
  priority: { label: 'DÉMARQUER', icon: '▼', color: 'var(--cat-2)', n: 'À démarquer' },
  review:   { label: 'CONTRÔLER', icon: '⚠', color: 'var(--cat-3)', n: 'À contrôler' },
  monitor:  { label: 'IGNORER',   icon: '✓', color: 'var(--cat-4)', n: 'Ignorés' },
};
const ORDER = ['withdraw', 'priority', 'review'];
const KEY = 'dlcguard.done.v1';

const res = await fetch('/data/results.json').then(r => r.json());
const M = res.metrics, ALL = res.actions;
let done = new Set(JSON.parse(localStorage.getItem(KEY) || '[]'));
let tab = 'all', openLot = null;

const save = () => localStorage.setItem(KEY, JSON.stringify([...done]));
const stores = [...new Set(ALL.map(a => a.store_id))].sort();
$('#f-store').innerHTML = `<option value="">Tous les magasins</option>` +
  stores.map(s => `<option value="${s}">${s}</option>`).join('');
$('#gen').textContent = new Date(res.generatedAt).toLocaleString('fr-MA', { timeZone: 'Africa/Casablanca' });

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
  if (a.days_left === null || a.days_left === undefined) return `<span class="pill">—</span>`;
  if (a.days_left < 0) return `<span class="pill hot">J${a.days_left}</span>`;
  if (a.days_left <= 2) return `<span class="pill warn">J+${a.days_left}</span>`;
  return `<span class="pill">J+${a.days_left}</span>`;
}

function detail(a) {
  const c = CLS[a.cls];
  const forecast = a.forecast_selloff !== null && a.forecast_selloff !== undefined;
  return `<div class="detail" data-stop="1">
    <div class="cols">
      <div>
        <h4>Décision — couche C1</h4>
        <div class="trace">${esc(a.reason)}${a.dlc_imputed ? ' · <em>DLC estimée, action humaine requise</em>' : ''}</div>
      </div>
      <div>
        <h4>Écoulement prévu — C2</h4>
        ${forecast ? `
          <div class="kv"><span>Run-rate naïf</span><b>${a.naive_selloff} u</b></div>
          <div class="kv"><span>Prévision modèle</span><b>${a.forecast_selloff} u</b></div>
          <div class="kv"><span>Surplus</span><b>${a.excess_units} u</b></div>`
        : `<div class="trace">Non applicable : ce lot ne passe pas par la démarque.</div>`}
      </div>
      <div>
        <h4>Valeur</h4>
        <div class="kv"><span>Stock</span><b>${fmt(a.quantity)} u</b></div>
        <div class="kv"><span>Remise retenue</span><b>${a.markdown_pct ? '−' + a.markdown_pct + ' %' : '—'}</b></div>
        <div class="kv"><span>MAD en jeu</span><b>${fmt(a.value_at_stake_mad)}</b></div>
      </div>
    </div>
    <div class="act">
      <button class="btn primary" data-do="${esc(a.lot_id)}">${done.has(a.lot_id) ? '↺ Rouvrir' : '✓ Marquer traité'}</button>
      <button class="btn" data-close="1">Fermer</button>
    </div>
  </div>`;
}

function row(a) {
  const c = CLS[a.cls], isDone = done.has(a.lot_id), isOpen = openLot === a.lot_id;
  return `<div class="row ${isDone ? 'done' : ''} ${isOpen ? 'open' : ''}" data-lot="${esc(a.lot_id)}">
    <span class="chk">${isDone ? '✓' : ''}</span>
    <span class="badge b-${a.cls}"><i>${c.icon}</i>${c.label}</span>
    <span class="title"><b>${esc(a.name)}</b><span>${esc(a.sku)} · ${esc(a.store_id)} · lot ${esc(a.lot_id)}</span></span>
    <span class="hide">${dlcPill(a)}</span>
    <span class="hide right">${fmt(a.quantity)}</span>
    <span class="hide right">${a.excess_units ? a.excess_units.toFixed(0) : '—'}</span>
    <span class="hide right">${a.markdown_pct ? '−' + a.markdown_pct + '%' : '—'}</span>
    <span class="mad">${fmt(a.value_at_stake_mad)}</span>
    <span class="chev">${isOpen ? '▾' : '›'}</span>
    ${isOpen ? detail(a) : ''}
  </div>`;
}

function renderTabs(rows) {
  const open = rows.filter(a => !done.has(a.lot_id));
  const counts = { all: open.length };
  for (const k of ORDER) counts[k] = open.filter(a => a.cls === k).length;
  $('#tabs').innerHTML =
    `<button class="tab ${tab === 'all' ? 'on' : ''}" data-tab="all">Tout <b>${counts.all}</b></button>` +
    ORDER.map(k => `<button class="tab ${tab === k ? 'on' : ''}" data-tab="${k}">
      <i style="background:${CLS[k].color}"></i>${CLS[k].n} <b>${counts[k]}</b></button>`).join('');
}

function render() {
  const p = pool();
  renderTabs(p);
  const showDone = location.hash === '#/done';
  let rows = p.filter(a => showDone ? done.has(a.lot_id) : !done.has(a.lot_id));
  if (!showDone && tab !== 'all') rows = rows.filter(a => a.cls === tab);
  rows = sorted(rows);

  $('#rows').innerHTML = rows.length ? rows.map(row).join('')
    : `<div class="empty">${showDone ? 'Aucun lot traité pour l’instant.'
        : 'File vide — tous les lots de ce filtre sont traités. 🎉'}</div>`;

  const total = ALL.length, d = ALL.filter(a => done.has(a.lot_id)).length;
  $('#prog-text').textContent = `${d} / ${total} traités`;
  $('#prog-bar').style.width = (total ? (d / total) * 100 : 0) + '%';
  $('#n-work').textContent = total - d;
  $('#n-done').textContent = d;
}

// ---------- views ----------
function route() {
  const v = (location.hash.replace('#/', '') || 'worklist');
  const view = ['model', 'data', 'done'].includes(v) ? v : 'worklist';
  $('#v-worklist').hidden = (view === 'model' || view === 'data');
  $('#v-model').hidden = view !== 'model';
  $('#v-data').hidden = view !== 'data';
  for (const a of document.querySelectorAll('nav.side a'))
    a.classList.toggle('on', a.dataset.v === view);
  if (view === 'model') renderModel();
  if (view === 'data') renderData();
  render();
}

const tile = (l, v, e) => `<div class="tile"><small>${l}</small><strong>${v}</strong>${e ? `<em>${e}</em>` : ''}</div>`;

async function renderModel() {
  $('#m-c1').innerHTML = [
    tile('Macro F1', M.macroF1.toFixed(4), 'sur ' + fmt(res.scope.lots) + ' lots'),
    tile('Référence', M.baselineMacroF1.toFixed(4), 'contrôle systématique'),
    tile('Contrôles supprimés', M.controlsRemovedPct + ' %', fmt(M.actionable) + ' lots à traiter'),
    tile('Lots sans DLC', fmt(M.imputedLots), 'forcés en contrôle humain'),
  ].join('');
  try {
    const rep = await fetch('/data/benchmark-report.json').then(r => r.json());
    $('#m-perclass').innerHTML = rep.metrics.perClass.map(c => `<tr>
      <td><span class="badge b-${c.label}"><i>${CLS[c.label].icon}</i>${CLS[c.label].label}</span></td>
      <td class="n">${c.f1.toFixed(4)}</td><td class="n">${c.precision.toFixed(4)}</td>
      <td class="n">${c.recall.toFixed(4)}</td><td class="n">${fmt(c.support)}</td></tr>`).join('');
  } catch { $('#m-perclass').innerHTML = ''; }
  $('#m-c2').innerHTML = [
    tile('MAE run-rate naïf', M.demand.naive.toFixed(2), 'unités/jour · la règle seule'),
    tile('MAE modèle', M.demand.model.toFixed(2), `unités/jour · <b>+${M.demand.gainPct} %</b>`),
    tile('Lift promo observé', '×' + M.promoLift.toFixed(2), 'promo vs hors promo'),
    tile('Vendues sous le coût', fmt(M.belowCostUnits), 'coût engagé · vendre > jeter'),
  ].join('');
  $('#m-note').innerHTML = `<strong>Le 1.0000 prouve une implémentation correcte, pas une percée prédictive.</strong>
    Les étiquettes suivent une règle DLC de référence que C1 applique exactement.
    La seule performance apprise est C2 (+${M.demand.gainPct} %), et c’est elle qui produit les dirhams.
    <strong>${fmt(M.sunkMad)} MAD</strong> sont déjà perdus avant le tri : le levier est à la commande.`;
}

function renderData() {
  $('#d-tiles').innerHTML = [
    tile('Lots analysés', fmt(res.scope.lots), `${res.scope.from} → ${res.scope.to}`),
    tile('Magasins', res.scope.stores, res.scope.skus + ' SKU frais'),
    tile('Historique', fmt(res.scope.historyRows), 'observations · 84 jours'),
    tile('Perte évitée', fmt(M.avoidedWasteMad) + ' MAD', fmt(M.savedUnits) + ' unités sauvées'),
  ].join('');
  const total = res.scope.lots;
  const keys = ['withdraw', 'priority', 'review', 'monitor'];
  $('#d-bar').innerHTML = keys.map(k => {
    const n = res.counts[k], pct = (n / total) * 100;
    return `<div style="flex:${n};background:${CLS[k].color}" title="${CLS[k].label} — ${fmt(n)} (${pct.toFixed(1)} %)"></div>`;
  }).join('');
  $('#d-legend').innerHTML = keys.map(k =>
    `<span><i style="background:${CLS[k].color}"></i>${CLS[k].label} — ${fmt(res.counts[k])} (${((res.counts[k] / total) * 100).toFixed(1)} %)</span>`).join('');
  $('#d-tables').innerHTML = [
    ['fresh_lots', res.scope.lots, 'Les lots à trier (C1)'],
    ['inventory_daily', res.scope.historyRows, 'Prévision de demande + élasticité (C2, C3)'],
    ['products', 60, 'Durée de vie, demande de base, coût/prix'],
    ['stores', res.scope.stores, 'Indice de trafic'],
  ].map(([t, n, u]) => `<tr><td class="mono">${t}</td><td class="n">${fmt(n)}</td><td>${u}</td></tr>`).join('');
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
$('#reset').onclick = () => {
  if (confirm('Réinitialiser la journée ? Tous les lots repassent en « à traiter ».')) {
    done = new Set(); save(); render();
  }
};
$('#dl').onclick = () => {
  const a = document.createElement('a');
  a.href = '/data/action_list.csv'; a.download = 'dlc-guard-plan.csv'; a.click();
};
document.addEventListener('keydown', e => {
  if (e.key === '/' && document.activeElement !== $('#q')) { e.preventDefault(); $('#q').focus(); }
  if (e.key === 'Escape') { openLot = null; render(); }
});
window.addEventListener('hashchange', route);
route();
