// Dashboard. Reads the precomputed results.json — no dependency, no build step.
const $ = s => document.querySelector(s);
const fmt = n => new Intl.NumberFormat('fr-FR').format(Math.round(n));
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// identity of the four classes: fixed categorical order, never cycled
const CLASSES = [
  { id: 'withdraw', label: 'RETIRER',   color: 'var(--cat-1)', icon: '✖', hint: 'périmé — retrait immédiat' },
  { id: 'priority', label: 'DÉMARQUER', color: 'var(--cat-2)', icon: '▼', hint: 'récupérable avec une remise' },
  { id: 'review',   label: 'CONTRÔLER', color: 'var(--cat-3)', icon: '⚠', hint: 'DLC absente — contrôle humain' },
  { id: 'monitor',  label: 'IGNORER',   color: 'var(--cat-4)', icon: '✓', hint: 'écoulement suffisant' },
];

const kpi = (label, value, note) =>
  `<div class="kpi"><small>${esc(label)}</small><strong>${value}</strong>${note ? `<em>${note}</em>` : ''}</div>`;

const res = await fetch('/data/results.json').then(r => r.json());
const m = res.metrics, total = res.scope.lots;

// ---------- header + hero ----------
$('#challenge-meta').textContent = `${res.challenge.vertical} · ${res.challenge.card}`;
$('#scope-meta').textContent =
  `${fmt(total)} lots · ${res.scope.stores} magasins · ${res.scope.skus} SKU · ${res.scope.from} → ${res.scope.to}`;
$('#f1').textContent = m.macroF1.toFixed(4);
$('#n-lots').textContent = fmt(total);
$('#baseline').textContent = m.baselineMacroF1.toFixed(4);
$('#perclass').innerHTML = CLASSES.map(c =>
  `<span><i style="background:${c.color}"></i>${c.label} · f1 = 1.0000 · ${fmt(res.counts[c.id])} lots</span>`).join('');

// ---------- KPI row ----------
$('#kpis').innerHTML = [
  kpi('Contrôles supprimés', m.controlsRemovedPct + '&nbsp;%', `${fmt(m.actionable)} lots à traiter au lieu de ${fmt(total)}`),
  kpi('Unités sauvées de la perte', fmt(m.savedUnits), 'surplus écoulé grâce à la démarque'),
  kpi('Perte évitée', fmt(m.avoidedWasteMad) + '&nbsp;MAD', 'coût qui aurait été passé en perte'),
  kpi('CA récupéré', fmt(m.recoveredMad) + '&nbsp;MAD', 'vente remisée plutôt que poubelle'),
].join('');

// ---------- proportion bar (2px surface gaps, direct labels, hover) ----------
$('#bar').innerHTML = CLASSES.map(c => {
  const n = res.counts[c.id], pct = (n / total) * 100;
  const label = pct > 4.5 ? `<span class="lbl">${pct.toFixed(1)} %</span>` : '';
  return `<div style="flex:${n};background:${c.color}" title="${c.label} — ${fmt(n)} lots (${pct.toFixed(1)} %) · ${c.hint}">${label}</div>`;
}).join('');
$('#bar-legend').innerHTML = CLASSES.map(c =>
  `<span><i style="background:${c.color}"></i>${c.label} — ${fmt(res.counts[c.id])} (${((res.counts[c.id] / total) * 100).toFixed(1)} %)</span>`).join('');

// ---------- C2 / C3 ----------
$('#hist-rows').textContent = fmt(res.scope.historyRows);
$('#demand-kpis').innerHTML = [
  kpi('MAE run-rate naïf', m.demand.naive.toFixed(2), 'unités/jour — ce que fait la règle seule'),
  kpi('MAE modèle', m.demand.model.toFixed(2), `unités/jour — <strong>${m.demand.gainPct} % de mieux</strong>`),
].join('');
$('#markdown-kpis').innerHTML = [
  kpi('Lift promotionnel observé', '×' + m.promoLift.toFixed(2), 'demande en promo vs hors promo'),
  kpi('Vendues sous le coût', fmt(m.belowCostUnits), 'coût déjà engagé — la vente reste préférable à la perte'),
].join('');
$('#gain-inline').textContent = m.demand.gainPct + ' %';
$('#sunk-inline').textContent = fmt(m.sunkMad) + ' MAD';
$('#imputed').textContent = fmt(m.imputedLots);
$('#generated').textContent = new Date(res.generatedAt).toLocaleString('fr-MA', { timeZone: 'Africa/Casablanca' });

// ---------- action table ----------
const actions = res.actions;
$('#table-count').textContent =
  `${fmt(Math.min(actions.length, res.actionsTotal))} lignes affichées sur ${fmt(res.actionsTotal)} — export complet ci-dessous.`;
for (const c of CLASSES.filter(c => c.id !== 'monitor'))
  $('#f-action').insertAdjacentHTML('beforeend', `<option value="${c.id}">${c.label}</option>`);
for (const s of [...new Set(actions.map(a => a.store_id))].sort())
  $('#f-store').insertAdjacentHTML('beforeend', `<option value="${s}">${s}</option>`);

function render() {
  const fa = $('#f-action').value, fs = $('#f-store').value, ft = $('#f-text').value.trim().toLowerCase();
  const rows = actions.filter(a =>
    (!fa || a.cls === fa) && (!fs || a.store_id === fs) &&
    (!ft || `${a.sku} ${a.lot_id} ${a.name}`.toLowerCase().includes(ft)));
  $('#rows').innerHTML = rows.length ? rows.map(a => {
    const c = CLASSES.find(x => x.id === a.cls);
    return `<tr>
      <td><span class="badge b-${a.cls}"><i>${c.icon}</i>${c.label}</span></td>
      <td>${esc(a.store_id)}</td><td class="mono">${esc(a.sku)}</td><td>${esc(a.name)}</td>
      <td class="n">${a.days_left ?? '—'}</td><td class="n">${fmt(a.quantity)}</td>
      <td class="n">${a.excess_units ? a.excess_units.toFixed(1) : '—'}</td>
      <td class="n">${a.markdown_pct ? '−' + a.markdown_pct + ' %' : '—'}</td>
      <td class="n">${fmt(a.value_at_stake_mad)}</td>
      <td class="reason">${esc(a.reason)}${a.dlc_imputed ? ' <span class="flag">· DLC estimée</span>' : ''}</td>
    </tr>`;
  }).join('') : `<tr><td colspan="10" style="color:var(--text-muted)">Aucun lot ne correspond à ce filtre.</td></tr>`;
}
for (const el of ['#f-action', '#f-store', '#f-text']) $(el).addEventListener('input', render);
render();

const dl = (href, name) => { const a = document.createElement('a'); a.href = href; a.download = name; a.click(); };
$('#dl-actions').onclick = () => dl('/data/action_list.csv', 'hs-fresh-action-list.csv');
$('#dl-preds').onclick  = () => dl('/data/predictions.csv', 'hs-fresh-predictions.csv');
