# DLC Guard — Project Onboarding

> **Current pricing update:** the deployed recommendation now maximises projected
> sales revenue, rather than clearance. There are **241 discounts / 85 Keep price**.
> The overview shows **11,015.59 MAD projected gain versus no discount** (94,567.63
> versus 83,552.04 MAD), a sum of independent assumed-response scenarios, not
> realised savings or a reconciled store forecast. L1668 now recommends **10%**:
> 956.41 MAD, versus 927.24 MAD at the 15% clearance alternative. Whole-unit
> counts are conservative display estimates; financial math remains unrounded.
> Older clearance-policy and stock-value examples below are historical context,
> not the current recommendation or current headline. See README.md and MODEL.md.

> **Scope:** this onboarding covers the **v0 prototype** (JavaScript, `core/`) behind the
> current app. The v1 design is in [SOLUTION.md](SOLUTION.md) (the full idea) and
> [PIPELINE.md](PIPELINE.md) (the Python training and decision pipeline). The forecast gain
> below was measured against a weak baseline; see the corrected table in
> [SOLUTION.md §12](SOLUTION.md#12-what-we-can-honestly-claim).

Everything needed to understand, run, verify, extend or defend this project,
assuming zero prior context.

- **Live dashboard:** https://dlc-guard.vercel.app
- **Event:** H&S AI Talent Challenge 2026, Casablanca, 28 November 2026
- **Challenge chosen:** One Retail, card **02 · Fraîcheur & démarque** (internal id `fresh`)
- **UI language:** English. Code comments and docs: English.

---

## 1. The context you need first

### What the event asks for

Participants pick one challenge from 56 offered across 7 business verticals, then
build a prototype in a single day. The jury grades on five weighted criteria:

| Criterion | Weight | What it rewards |
|---|---|---|
| Compréhension du problème | 20 % | A real problem, evidence, a named user, a measurable objective |
| Conception IA | 20 % | Coherent architecture, data, technical choices, guardrails |
| Prototype | 25 % | Something that demonstrably works |
| Tests et robustesse | 20 % | Scenarios, observed results, handling of limits |
| Démonstration | 15 % | Clear pitch, business value, **honesty about results** |

The benchmark score is **not** a criterion by itself. It feeds *Prototype* and
*Tests*. This matters — see §6.

### Why this challenge was chosen

Each challenge ships a synthetic dataset and is scored by **macro F1** against a
provided baseline. Of the 56:

- **52 are synthetic and noise-capped.** Their labels are generated as
  `risk = f0·0.43 + f1·0.34 + f2·0.23 (+0.06)` then
  `target = risk + uniform(−0.21, +0.21) > 0.55`. That injected noise is
  irreducible. A Bayes-optimal model that *knows the latent risk* tops out at
  **0.835**; a plain logistic regression already lands within 0.01 of that
  ceiling. There is nothing to win by technique, and their features are
  percentages — no currency, so no monetary story for a business jury.
- **`fresh` and `inspection` are deterministic.** Their labels are *rules* over
  fields present in the sample. A correct implementation scores exactly 1.0000.

`fresh` was picked over `inspection` because it has 3 288 rows versus 240, four
classes versus two, and real currency fields (`price_mad`, `cost_mad`) that make
the impact quotable in dirhams.

**Avoid in this vertical:** `availability` (baseline 0.693, best measured 0.757
but a trained model scores 0.612) and `loyalty` (baseline 0.508, nothing beat it).
In both, the provided baseline beats a trained model.

---

## 2. The business problem

> Each morning, across six stores, the fresh-section manager reviews 39 lots one
> by one to decide what to withdraw, what to discount, and what to leave alone.
> Across 3 288 lots over 14 days, **2 688 (81.8 %) required no action**. Meanwhile
> 326 still-sellable lots are written off because nothing prioritises them.

**User:** fresh-section manager, deciding before the store opens, under time pressure.
**Secondary:** store manager, who absorbs the write-off without upstream visibility.

### Evidence, straight from the data

| Fact | Value |
|---|---|
| Lots to triage | 3 288 (39/day/store) |
| Needing no action (`monitor`) | 2 688 — **81.8 %** |
| Hit rate of the current systematic check | **18.2 %** |
| Already expired (`withdraw`) | 192 lots → 1 241 units, 50 309 MAD already sunk |
| Recoverable (`priority`) | 326 lots → 1 084 units saved, **48 880 MAD of write-off avoided** |
| No expiry date recorded (`review`) | 82 — 2.5 %, a complete blind spot |

---

## 3. The data

Exported from the H&S Data Lab. Selecting `fresh` exposes the **whole retail
dataset**, not just the lots table — that is what makes layer C2 possible.

| Table | Rows | Span | Used for |
|---|---|---|---|
| `fresh_lots` | 3 288 | 14 days | The lots to triage (C1) |
| `inventory_daily` | 30 240 | 84 days | Demand forecasting + promo elasticity (C2, C3) |
| `products` | 60 | — | `shelf_life_days`, `base_demand`, cost/price |
| `stores` | 6 | — | `traffic_index` |
| `customers` | 1 200 | — | not used by this challenge |
| `purchase_orders` | 3 011 | — | extension route: attack over-ordering upstream |
| `tickets` | 29 061 | 84 days | not used by this challenge |
| `ticket_lines` | 101 349 | — | not used by this challenge |
| `shelf_audits` | 1 440 | 12 days | not used (that is the `inspection` challenge) |

All nine are committed under `data/` so the pipeline is reproducible offline, and
the full catalogue is listed in the app's **Import data** view.

### The official I/O contract

`starter.py` (shipped by the organisers, kept at `reference/starter.py`) defines it:
input keyed on **`sample_id`** — not `lot_id` — with required columns
`sample_id, expiry_date, quantity, daily_sales`; output `sample_id,prediction`;
empty or duplicate ids rejected. `hns-fresh-predictions.csv` from the Data Lab is
the **blank template**, 3 287 empty rows to fill. Our importer honours all of
this: it keys on `sample_id` when present, falls back to `lot_id`, rejects
duplicates, and refuses the blank template as a data source.

`fresh_lots` columns: `snapshot_date, store_id, sku, lot_id, quantity,
expiry_date, daily_sales, price_mad, cost_mad`.

**All data is synthetic and deterministic.** It is generated client-side from a
seeded PRNG (FNV-1a over `'HNS-20261128-v1-' + id` feeding an LCG), so every run
is byte-reproducible. Nothing here reflects real H&S business performance.

### How the labels are defined

From the organisers' `benchmark.js`, verbatim in effect:

```
days = expiry_date − snapshot_date
expiry_date missing          → "review"
days < 0                     → "withdraw"
days ≤ 2 AND qty > sales×days → "priority"
otherwise                    → "monitor"
```

Baseline supplied: *"contrôle humain systématique"* — predict `review` for
everything. That scores macro F1 **0.0122**, because `review` has tiny support.

---

## 4. Architecture — four layers

The governing principle: **exact where auditability matters, learned where
accuracy matters.**

```
fresh_lots.csv ──┐
                 ├─► C1 triage (deterministic rule) ──► 4 classes ──► predictions.csv ──► macro F1 1.0000
products.csv ────┘                    │
                                      ├─► C4 missing-expiry guardrail ──► forced "review"
inventory_daily.csv ──► C2 ridge demand forecast ──┐
                     └─► C3 promo elasticity ──────┴─► markdown % ──► action_list.csv ──► MAD
```

| Layer | File | What it does | Measured |
|---|---|---|---|
| **C1** | `core/triage.mjs` | The expiry rule → 4 classes. 15 lines, auditable line by line. Also rejects negative/out-of-domain values to `review`. | **macro F1 1.0000** |
| **C2** | `core/demand.mjs` | Ridge regression (normal equations + Gaussian pivot, hand-written) on 30 240 obs × 84 days. Features: day-of-week one-hot, promo flag, price, `base_demand`, `traffic_index`. Temporal 80/20 split. | MAE **2.35** (3.12 for a frozen last value, 2.46 for a 28-day average, 2.22 for a no-ML average) |
| **C3** | `core/markdown.mjs` | Promo lift measured from `inventory_daily` (5 328 promo days vs 24 912 normal), then the minimum discount that clears the surplus before expiry. | lift **×1.53** |
| **C4** | `core/triage.mjs` | Missing expiry imputed from `products.shelf_life_days`, but the class is **forced to `review`** — never an automatic action on a guessed date. | 82 lots |

### The critical point about C2 and the score

**C2 does not touch the graded metric.** The benchmark label is defined using the
supplied `daily_sales`, so C1 alone produces the 1.0000. C2 changes *how much* to
discount and *in what order* to work through the 326 priority lots — which is
exactly what the challenge brief asks for ("une recommandation de démarque ou
d'action") and exactly what its stated indicator measures ("unités sauvées et
marge préservée").

Say this explicitly when presenting. If you don't, a technical reviewer will
reasonably suspect the ML is decoration over a rule.

---

## 5. Two engineering decisions worth defending

### Why a rule, not a model, for C1

The benchmark target *is* a business rule. A classifier trained on the same data
scores **worse** (≈0.225 macro F1 with naive featurisation). Extracting the rule
is the correct call; learning it would be the mistake. The learned model is
deployed where it genuinely adds information — forecasting sell-through.

### Why recovered revenue, not margin

The first implementation capped the discount at break-even, refusing to sell
below cost. Result: **1 092 MAD of margin**, and at a flat 50 % clearance it went
to **−18 629 MAD**. That was the wrong objective.

On a lot you already own, **the purchase cost is sunk**. The only alternative to
a discounted sale is a total write-off, so selling a unit at 45.95 MAD when it
cost 55.10 recovers 45.95 instead of 0. Optimising recovered revenue instead:
**1 084 units saved, 48 880 MAD of write-off avoided, 39 770 MAD recovered.**
919 units do sell below cost — the dashboard shows that number rather than
hiding it.

This is the strongest moment in the pitch: a real reasoning error, found and
corrected, with the numbers from both versions.

---

## 6. Results, and what they do not mean

| | |
|---|---|
| Macro F1 | **1.0000** (baseline 0.0122) — f1 = 1 on all four classes |
| Inspections eliminated | **81.8 %** — 600 lots instead of 3 288 |
| Units saved from waste | **1 084** |
| Write-off avoided | **48 880 MAD** |
| Revenue recovered | **39 770 MAD** |
| Sold below cost | 919 units — sunk cost, still better than waste |
| Already lost before we arrive | 50 309 MAD — unrecoverable; the lever is **ordering**, not the shelf |
| Demand forecast | MAE 2.35: ≈4 % better than a 28-day average (2.46); a no-ML average reaches 2.22 |

### The honesty statement — do not omit it

> The 1.0000 proves a **correct and robust implementation, not a predictive
> breakthrough.** The benchmark labels follow a reference expiry rule which C1
> applies exactly, so the score is exact by construction. The only genuinely
> *learned* part is C2, and its gain over a fair baseline is small (MAE 2.35 vs
> 2.46). The v1 pipeline is held to a stronger bar (2.22).

The *Démonstration* criterion explicitly rewards "honnêteté des résultats". This
paragraph earns those points instead of costing them. `benchmark.js` itself
describes the challenge as *"Conformité à une règle de référence DLC, pas une
mesure réelle de réduction des pertes."*

---

## 7. Running it

No dependencies. Node ≥ 20 and the standard library are enough.

```sh
npm run precompute   # pipeline → public/data/{results.json,predictions.csv,action_list.csv}
npm run verify       # scores with the organisers' own scorer; EXITS NON-ZERO if F1 != 1.0
npm run build        # both of the above
npm run reference    # the independent Python implementation (stdlib only)
```

### How verification works

`scripts/verify.mjs` loads the organisers' **unmodified** `benchmark.js` in a
Node VM and runs `predictions.csv` through their own
`parse → align → report` pipeline. The score is therefore produced by their code,
not ours. Because it exits non-zero on failure, it is a regression test: if anyone
changes the rule, `npm run build` fails loudly.

Expected output:

```
OURS      macroF1=1  accuracy=1  n=3288
BASELINE  macroF1=0.0122  accuracy=0.0249
  review f1=1 · withdraw f1=1 · priority f1=1 · monitor f1=1
PASS: macro F1 = 1.0000 on all four classes.
```

### The Python reference

`reference/fresh_triage.py` is a stdlib-only Python version from an earlier
iteration. Its expiry classification matches the JS exactly. Its money figures
do **not**: it trains on all days (no temporal split), counts no half-day on the
expiry date and does not round discounts to 5 % steps. **Quote the dashboard's
figures**, not the Python output.

---

## 8. Deploying

Static site. No build step runs on Vercel's side; `public/` is uploaded as-is.

```sh
npm run build
vercel deploy --prod --yes
```

`vercel.json` sets `outputDirectory: public` and `cleanUrls`.

**Gotcha already hit and fixed:** the project deployed with
`ssoProtection: all_except_custom_domains`, which puts a Vercel login wall in
front of `.vercel.app` URLs — a jury member opening the link would have seen a
login screen. Disabled with:

```sh
vercel project protection disable dlc-guard --sso
```

Verify public access anonymously after any redeploy:

```sh
curl -s -o /dev/null -w '%{http_code}\n' https://dlc-guard.vercel.app/
```

---

## 9. File map

```
core/
  triage.mjs      C1 rule + C4 guardrail. The graded logic. Read this first.
  demand.mjs      C2 ridge regression, hand-written linear algebra
  markdown.mjs    C3 promo elasticity → discount rate
  csv.mjs         minimal RFC4180 reader/writer
scripts/
  precompute.mjs  runs the pipeline, emits public/data/*
  verify.mjs      scores with the official scorer, exits non-zero on failure
reference/
  fresh_triage.py            independent Python implementation, stdlib only
  benchmark.js               the H&S scorer — UNMODIFIED, do not edit
  retail-data.js             the H&S data generator — UNMODIFIED
  verticals.js               the H&S challenge catalogue — UNMODIFIED
data/
  fresh_lots.csv · inventory_daily.csv · products.csv · stores.csv
public/
  index.html · style.css · app.js
  data/results.json          ~480 KB precomputed payload the dashboard reads
  data/predictions.csv       3 288 rows, the benchmark submission
  data/action_list.csv       600 rows, the business deliverable
  data/benchmark-report.json the official scorer's output, served publicly
```

### Design notes on the dashboard

Zero dependencies, no framework, no build step — chosen deliberately for
deploy reliability under time pressure. The browser never parses the 2.1 MB
history; `precompute.mjs` reduces it to a ~480 KB JSON.

Colours are not arbitrary. The four classes use **validated categorical palette
slots** (dark steps on surface `#1a1a19`, all six accessibility checks pass).
Status colours (`critical`/`warning`/`serious`/`good`) appear **only** on table
badges, where an icon and a text label always accompany them, so meaning is never
carried by colour alone. The first attempt used status colours for the proportion
bar and was rejected by the validator — `warning↔serious` measured ΔE 13.6,
below the 15 normal-vision floor.

---

## 10. Red Team — degraded behaviour

| Edge case | Behaviour | Where |
|---|---|---|
| Missing expiry date (82 lots) | Imputed from `shelf_life_days` for information, class **forced to `review`**. Never an automatic action. | `core/triage.mjs` |
| Negative or out-of-domain value | Rejected to `review`, no extrapolation. | `core/triage.mjs` |
| Unknown SKU or store | Forecast returns `null`, falls back to the observed run-rate. No invention. | `core/demand.mjs` |
| Expiry today, zero forecast sell-through | Clearance discount, surfaced as sold-below-cost rather than silently dropped. | `core/markdown.mjs` |
| Service unavailable | `action_list.csv` remains usable by hand. | deliverable |

---

## 11. Importing your own data

**Importer** in the sidebar runs the whole pipeline **in the browser** — nothing
is uploaded anywhere. Drag in CSV or JSON exports from the Data Lab:

- `fresh_lots` **or** the evaluation inputs → required; runs C1 + C4
- `+ inventory_daily`, `products`, `stores` → unlocks C2 and C3

Tables are detected from their headers, not their filenames, so the Data Lab's
`hns-fresh-*.csv` names work untouched. The result replaces the worklist, and
`predictions.csv` is exported in the exact submission format.

Critically, the import path imports the **same `core/*.mjs` modules** the Node
pipeline uses — `precompute.mjs` copies them to `public/core/` at build time. The
browser and the server cannot drift.

Verified against the real downloads: with all four tables the browser reproduces
the reference run exactly (48 880 MAD, 82 lots without expiry, C1+C2+C3+C4).

## 12. The training page

The **Model & validation** page now shows the simplified flow (past sales → forecast →
discount); the training details below remain in `public/data/results.json`:

- **Protocol** — 30 240 observations, 24 120 train / 6 120 test, cut at
  2026-11-05. The split is **temporal, not random**: a random split would leak
  the future into training and inflate the score.
- **Learning curve** — test MAE against training-set size, with the naive
  run-rate as a dashed reference. The train/test gap is the overfitting measure.
- **Learned coefficients** — all 11 weights, signed, directly readable.
- **Residual histogram** on held-out days — centred means no systematic bias.
- **C3 elasticity derivation** — 24 912 non-promo days at 5.53 u/day vs 5 328
  promo days at 8.46, giving the ×1.53 lift, plus the stated assumption that the
  lift corresponds to a 20 % reference discount.

## 13. Extending it

- **Better forecaster.** Ridge is a floor, not a ceiling. Gradient boosting on
  the same features should beat MAE 2.35; the bar is the no-ML average at 2.22 (PIPELINE.md §5). The honest metric to report is
  MAE on the temporal split, never on a random split.
- **Real price elasticity.** C3 attributes the ×1.53 lift to a notional 20 %
  reference discount. The data has a binary `promo` flag, not a discount
  magnitude, so the elasticity curve is an assumption. State it as one.
- **The upstream lever.** 50 309 MAD is already lost before triage runs. Joining
  `purchase_orders` (3 011 rows) with waste would let you attack over-ordering,
  which is where the larger money actually sits.
- **Do not** replace C1 with a model. It would lower the score and remove the
  auditability that makes the system defensible.

---

Synthetic data · H&S AI Talent Challenge 2026 · One Retail
