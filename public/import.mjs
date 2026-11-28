// In-browser import. Runs the SAME core modules as the Node pipeline.
import { parseCsv, toCsv } from '/core/csv.mjs';
import { triage } from '/core/triage.mjs';
import { fitDemand, expectedSelloff } from '/core/demand.mjs';
import { promoLift, markdownPct } from '/core/markdown.mjs';
import { buildDecisionEvidence, pricingSummary } from '/core/explanation.mjs';

const num = (v, d = 0) => { const x = Number(v); return Number.isFinite(x) ? x : d; };

/** Detects which H&S table a parsed file is, from its headers. */
export function detect(rows) {
  if (!rows.length) return null;
  const h = new Set(Object.keys(rows[0]));
  const has = (...k) => k.every(x => h.has(x));
  if (has('sample_id', 'expiry_date', 'quantity', 'daily_sales')) return 'evaluation_inputs';
  if (has('lot_id', 'expiry_date', 'quantity', 'daily_sales'))    return 'fresh_lots';
  if (has('date', 'sold_units', 'closing_stock'))                 return 'inventory_daily';
  if (has('sku', 'shelf_life_days'))                              return 'products';
  if (has('store_id', 'traffic_index'))                           return 'stores';
  if (has('sample_id', 'prediction'))                             return 'predictions_template';
  if (has('audit_id', 'expected_facings'))                        return 'shelf_audits';
  return 'unknown';
}

export function readFile(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(new Error('Lecture impossible : ' + file.name));
    r.onload = () => {
      const text = String(r.result || '').replace(/^﻿/, '').trim();
      try {
        let rows;
        if (text.startsWith('[')) {
          rows = JSON.parse(text);
          if (!Array.isArray(rows)) throw new Error('Tableau JSON attendu.');
          rows = rows.map(o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v === null ? '' : String(v)])));
        } else {
          rows = parseCsv(text);
        }
        resolve({ name: file.name, rows, kind: detect(rows) });
      } catch (e) { reject(new Error(`${file.name} : ${e.message}`)); }
    };
    r.readAsText(file);
  });
}

/**
 * Runs the pipeline over imported tables.
 * fresh_lots (or evaluation_inputs) is required; the rest unlock C2/C3.
 */
export function run(tables, fallbackLift = 1.53) {
  const lots = tables.evaluation_inputs || tables.fresh_lots;
  if (!lots) throw new Error('Aucune table de lots : importez fresh_lots ou les entrées d’évaluation.');

  // the official contract keys on sample_id; fresh_lots keys on lot_id
  const idOf = r => r.sample_id || r.lot_id;
  const seen = new Set();
  for (const r of lots) {
    const id = idOf(r);
    if (!id) throw new Error('sample_id vide détecté — fichier invalide.');
    if (seen.has(id)) throw new Error('sample_id dupliqué : ' + id);
    seen.add(id);
  }

  const products = Object.fromEntries((tables.products || []).map(p => [p.sku, p]));
  const inventory = tables.inventory_daily || null;
  const stores = tables.stores || null;

  let demand = null, lift = fallbackLift, layers = ['C1', 'C4'];
  if (inventory && tables.products && stores) {
    demand = fitDemand(inventory, tables.products, stores);
    lift = promoLift(inventory);
    layers = ['C1', 'C2', 'C3', 'C4'];
  } else if (inventory) {
    lift = promoLift(inventory);
    layers = ['C1', 'C3', 'C4'];
  }

  const counts = { review: 0, withdraw: 0, priority: 0, monitor: 0 };
  const predictions = [], actions = [];
  let savedUnits = 0, recovered = 0, avoidedWaste = 0, belowCost = 0, sunk = 0, imputed = 0;

  for (const lot of lots) {
    const id = idOf(lot);
    const { cls, daysLeft, imputed: imp, reason } = triage(lot, products);
    counts[cls]++; if (imp) imputed++;
    predictions.push({ sample_id: id, prediction: cls });

    const qty = num(lot.quantity), price = num(lot.price_mad), cost = num(lot.cost_mad);
    let md = 0, excess = 0, forecast = null, naive = null;
    if (cls === 'withdraw') sunk += qty * cost;
    if (cls === 'priority') {
      naive = Math.max(0, num(lot.daily_sales)) * Math.max(0, daysLeft);
      forecast = demand ? expectedSelloff(demand.predict, lot, daysLeft) : null;
      const selloff = forecast ?? naive;
      excess = Math.max(0, qty - selloff);
      md = markdownPct(excess, selloff, lift, price);
      savedUnits += excess; recovered += excess * price * (1 - md); avoidedWaste += excess * cost;
      if (price * (1 - md) < cost) belowCost += excess;
    }
    if (cls !== 'monitor') actions.push({
      lot_id: id, store_id: lot.store_id || '—', sku: lot.sku || '—',
      snapshot_date: lot.snapshot_date || null, expiry_date: lot.expiry_date || null,
      daily_sales: num(lot.daily_sales),
      forecast_base_units: cls === 'priority' ? (forecast ?? naive) : null,
      selloff_basis: cls === 'priority' ? (forecast === null ? 'run_rate' : 'model') : null,
      name: products[lot.sku]?.name || lot.sku || id,
      action: { withdraw: 'RETIRER', priority: 'DISCOUNT', review: 'CONTRÔLER' }[cls],
      cls, days_left: daysLeft, quantity: qty,
      excess_units: +excess.toFixed(1),
      naive_selloff: naive === null ? null : +naive.toFixed(1),
      forecast_selloff: forecast === null ? null : +forecast.toFixed(1),
      markdown_pct: Math.round(md * 100),
      unit_price: +price.toFixed(2),
      price_after: +(price * (1 - md)).toFixed(2),
      unit_cost: +cost.toFixed(2),
      value_at_stake_mad: +((cls === 'priority' ? excess : qty) * cost).toFixed(2),
      dlc_imputed: imp, reason,
    });
  }
  actions.sort((a, b) => b.value_at_stake_mad - a.value_at_stake_mad);

  const decisionEvidence = buildDecisionEvidence(inventory, actions, { lift, source: inventory ? 'observed_promo_means' : 'reference_lift', cutDate: demand?.cutDate, predict: demand?.predict });
  return {
    imported: true, layers, generatedAt: new Date().toISOString(),
    challenge: { vertical: 'Import', card: 'Données importées', title: 'Tri des lots' },
    scope: {
      lots: lots.length,
      stores: new Set(lots.map(l => l.store_id).filter(Boolean)).size,
      skus: new Set(lots.map(l => l.sku).filter(Boolean)).size,
      from: lots.reduce((a, l) => (l.snapshot_date && l.snapshot_date < a ? l.snapshot_date : a), '9999'),
      to: lots.reduce((a, l) => (l.snapshot_date && l.snapshot_date > a ? l.snapshot_date : a), '0000'),
      historyRows: inventory ? inventory.length : 0,
    },
    counts,
    metrics: {
      pricing: pricingSummary(actions, decisionEvidence),
      macroF1: null, baselineMacroF1: 0.0122,
      actionable: actions.length,
      controlsRemovedPct: +((1 - actions.length / lots.length) * 100).toFixed(1),
      savedUnits: Math.round(savedUnits), recoveredMad: Math.round(recovered),
      avoidedWasteMad: Math.round(avoidedWaste), belowCostUnits: Math.round(belowCost),
      sunkMad: Math.round(sunk), imputedLots: imputed,
      demand: demand ? demand.mae : null, promoLift: +lift.toFixed(2),
      training: demand ? { rows: inventory.length, trainRows: demand.trainRows, testRows: demand.testRows,
        cutDate: demand.cutDate } : null,
    },
    actions, actionsTotal: actions.length,
    decisionEvidence,
    predictionsCsv: toCsv(predictions),
  };
}
