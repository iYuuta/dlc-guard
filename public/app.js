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

import { readFile, run as runPipeline } from '/import.mjs';

const REF = await fetch('/data/results.json').then(r => r.json());
let res = REF;
let M = res.metrics, ALL = res.actions;
const useDataset = d => { res = d; M = d.metrics; ALL = d.actions; done = new Set(); save(); };
let done = new Set(JSON.parse(localStorage.getItem(KEY) || '[]'));
let tab = 'all', openLot = null;

const save = () => localStorage.setItem(KEY, JSON.stringify([...done]));
const stores = [...new Set(ALL.map(a => a.store_id))].sort();
$('#f-store').innerHTML = `<option value="">Tous les magasins</option>` +
  stores.map(s => `<option value="${s}">${s}</option>`).join('');
$('#store-label').textContent = res.imported ? 'Données importées' : 'One Retail · frais';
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
  const view = ['model', 'data', 'done', 'import', 'training'].includes(v) ? v : 'worklist';
  $('#v-worklist').hidden = ['model', 'data', 'import', 'training'].includes(view);
  $('#v-training').hidden = view !== 'training';
  $('#v-model').hidden = view !== 'model';
  $('#v-data').hidden = view !== 'data';
  $('#v-import').hidden = view !== 'import';
  for (const a of document.querySelectorAll('nav.side a'))
    a.classList.toggle('on', a.dataset.v === view);
  if (view === 'model') renderModel();
  if (view === 'data') renderData();
  if (view === 'training') renderTraining();
  render();
}

const tile = (l, v, e) => `<div class="tile"><small>${l}</small><strong>${v}</strong>${e ? `<em>${e}</em>` : ''}</div>`;

async function renderModel() {
  $('#m-c1').innerHTML = [
    tile('Macro F1', M.macroF1 === null ? '—' : M.macroF1.toFixed(4),
         M.macroF1 === null ? 'données importées · pas de labels' : 'sur ' + fmt(res.scope.lots) + ' lots'),
    tile('Référence', M.baselineMacroF1.toFixed(4), 'contrôle systématique'),
    tile('Contrôles supprimés', M.controlsRemovedPct + ' %', fmt(M.actionable) + ' lots à traiter'),
    tile('Lots sans DLC', fmt(M.imputedLots), 'forcés en contrôle humain'),
  ].join('');
  if (res.imported) { $('#m-perclass').innerHTML =
      `<tr><td colspan="5" style="color:var(--ink-3)">Jeu importé : aucune cible fournie, le score officiel ne s’applique pas.</td></tr>`;
  } else try {
    const rep = await fetch('/data/benchmark-report.json').then(r => r.json());
    $('#m-perclass').innerHTML = rep.metrics.perClass.map(c => `<tr>
      <td><span class="badge b-${c.label}"><i>${CLS[c.label].icon}</i>${CLS[c.label].label}</span></td>
      <td class="n">${c.f1.toFixed(4)}</td><td class="n">${c.precision.toFixed(4)}</td>
      <td class="n">${c.recall.toFixed(4)}</td><td class="n">${fmt(c.support)}</td></tr>`).join('');
  } catch { $('#m-perclass').innerHTML = ''; }
  $('#m-c2').innerHTML = [
    tile('MAE run-rate naïf', M.demand ? M.demand.naive.toFixed(2) : '—', 'unités/jour · la règle seule'),
    tile('MAE modèle', M.demand ? M.demand.model.toFixed(2) : '—',
         M.demand ? `unités/jour · <b>+${M.demand.gainPct} %</b>` : 'importez inventory_daily + products + stores'),
    tile('Lift promo observé', '×' + M.promoLift.toFixed(2), 'promo vs hors promo'),
    tile('Vendues sous le coût', fmt(M.belowCostUnits), 'coût engagé · vendre > jeter'),
  ].join('');
  $('#m-note').innerHTML = `<strong>Le 1.0000 prouve une implémentation correcte, pas une percée prédictive.</strong>
    Les étiquettes suivent une règle DLC de référence que C1 applique exactement.
    La seule performance apprise est C2${M.demand ? ` (+${M.demand.gainPct} %)` : ''}, et c’est elle qui produit les dirhams.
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
  $('#d-tables').innerHTML = (res.tables || []).map(([t, n, u]) =>
    `<tr><td class="mono">${esc(t)}</td><td class="n">${fmt(n)}</td><td>${esc(u)}</td></tr>`).join('')
    || `<tr><td colspan="3" style="color:var(--ink-3)">Jeu importé.</td></tr>`;
}

function renderTraining() {
  const T = M.training;
  if (!T) {
    $('#tr-setup').innerHTML = `<div class="tile"><small>Indisponible</small><strong>—</strong>
      <em>Importez inventory_daily + products + stores pour entraîner C2.</em></div>`;
    for (const id of ['#tr-curve', '#tr-coef', '#tr-resid', '#tr-promo']) $(id).innerHTML = '';
    $('#tr-note').innerHTML = ''; return;
  }
  $('#tr-setup').innerHTML = [
    tile('Observations', fmt(T.rows), '84 jours · 6 magasins · 60 SKU'),
    tile('Entraînement', fmt(T.trainRows), 'jours < ' + T.cutDate),
    tile('Test', fmt(T.testRows), 'jours ≥ ' + T.cutDate + ' · jamais vus'),
    tile('Variables', T.features.length, 'jour, promo, prix, demande, trafic'),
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
    tile('Jours hors promo', fmt(T.promo.offDays), T.promo.offMean + ' unités/jour'),
    tile('Jours en promo', fmt(T.promo.onDays), T.promo.onMean + ' unités/jour'),
    tile('Lift mesuré', '×' + M.promoLift.toFixed(2), 'rapport des deux moyennes'),
  ].join('');
  $('#tr-note').innerHTML = `<strong>Limite assumée.</strong> Le flag
    <span class="mono">promo</span> est binaire : l’historique ne dit pas de combien était la remise.
    Nous attribuons le lift ×${M.promoLift.toFixed(2)} à une remise de référence de 20 % et
    interpolons linéairement. C’est une hypothèse, pas une courbe d’élasticité mesurée.`;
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
const KINDS = { evaluation_inputs: 'entrées d’évaluation', fresh_lots: 'fresh_lots',
  inventory_daily: 'inventory_daily', products: 'products', stores: 'stores',
  predictions_template: 'modèle de prédictions (vide)', shelf_audits: 'shelf_audits', unknown: 'non reconnu' };

function drawStaged() {
  const out = [...staged.entries()].map(([kind, f]) => {
    const usable = !['unknown', 'predictions_template'].includes(kind);
    return `<div class="file"><span class="k ${usable ? 'ok' : 'no'}">${esc(KINDS[kind] || kind)}</span>
      <span class="nm">${esc(f.name)}</span><span class="rc">${fmt(f.rows.length)} lignes</span></div>`;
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
      if (parsed.kind === 'unknown') errs.push(`${esc(f.name)} : format non reconnu.`);
      else if (parsed.kind === 'predictions_template')
        errs.push(`${esc(f.name)} : c’est le modèle de prédictions vide, pas une source de données.`);
      staged.set(parsed.kind, parsed);
    } catch (e) { errs.push(esc(e.message)); }
  }
  drawStaged();
  say(errs.length ? errs.join('<br>') : '', 'err');
  if (!errs.length && staged.size) say(`${staged.size} table(s) prête(s).`, 'ok');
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
      tile('Lots triés', fmt(lastRun.scope.lots), 'couches : ' + lastRun.layers.join(' + ')),
      tile('À traiter', fmt(M.actionable), M.controlsRemovedPct + ' % de contrôles supprimés'),
      tile('Perte évitée', fmt(M.avoidedWasteMad) + ' MAD', fmt(M.savedUnits) + ' unités sauvées'),
      tile('Sans DLC', fmt(M.imputedLots), 'forcés en contrôle humain'),
    ].join('');
    const full = lastRun.layers.includes('C2');
    $('#imp-note').innerHTML = full
      ? `Les quatre couches ont tourné : prévision de demande et élasticité incluses.`
      : `<strong>C2 non exécutée.</strong> Sans <span class="mono">inventory_daily</span> +
         <span class="mono">products</span> + <span class="mono">stores</span>, l’écoulement retombe sur le
         run-rate observé et l’élasticité utilise le lift de référence (×${REF.metrics.promoLift}). Le tri C1 reste exact.`;
    say(`Tri terminé : ${fmt(lastRun.scope.lots)} lots.`, 'ok');
  } catch (e) { say(esc(e.message), 'err'); $('#imp-result').hidden = true; }
};
$('#imp-go').onclick = () => { location.hash = '#/worklist'; };
$('#imp-dl').onclick = () => download(lastRun.predictionsCsv, 'hns-fresh-predictions.csv');
$('#imp-dl-plan').onclick = () => download(toCsvRows(lastRun.actions), 'dlc-guard-plan.csv');
$('#imp-reset').onclick = () => {
  useDataset(REF); $('#imp-result').hidden = true; $('#imp-reset').hidden = true;
  staged.clear(); drawStaged(); say('Jeu de référence rétabli.', 'ok'); route();
};
document.addEventListener('keydown', e => {
  if (e.key === '/' && document.activeElement !== $('#q')) { e.preventDefault(); $('#q').focus(); }
  if (e.key === 'Escape') { openLot = null; render(); }
});
window.addEventListener('hashchange', route);
route();
