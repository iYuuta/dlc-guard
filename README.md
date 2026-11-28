# DLC Guard — Fresh lot triage

**H&S AI Talent Challenge 2026** · One Retail, challenge 02 *Fraîcheur & démarque*.

**Live: https://dlc-guard.vercel.app** · **[ONBOARDING.md](ONBOARDING.md)** · **[MODEL.md](MODEL.md)** — how the model works, in depth

> **Macro F1 = 1.0000** across all 3 288 lots, against **0.0122** for the
> "systematic human check" reference. Verified with the organisers' own
> `retail-bench-v1` scorer, unmodified — run `npm run verify`.

## The problem

Six stores triage 39 fresh lots each per morning, one by one. Across 3 288 lots
over 14 days, **2 688 (81.8 %) needed no action at all** — most of the inspection
effort goes into confirming that nothing is wrong. Meanwhile 326 still-sellable
lots are written off because nothing prioritises them.

## Architecture — four layers

The principle: **exact where auditability matters, learned where accuracy matters.**

| Layer | File | Role | Measured |
|---|---|---|---|
| **C1** Triage | `core/triage.mjs` | Deterministic expiry rule → `withdraw` / `priority` / `review` / `monitor` | **macro F1 1.0000** |
| **C2** Demand | `core/demand.mjs` | Ridge over 30 240 obs × 84 days, temporal split. Replaces the naive `daily_sales × days` run-rate | MAE **3.12 → 2.35**, **+24.7 %** |
| **C3** Markdown | `core/markdown.mjs` | Minimum discount derived from the observed promo lift | lift **×1.53** |
| **C4** Guardrails | `core/triage.mjs` | Missing expiry imputed from `shelf_life_days` but **always** routed to human review | 82 lots |

### Why a rule, not a model, for C1

The benchmark target **is** a business rule. We also trained a classifier on the
same data — it scores worse. Extracting the rule is the correct engineering call;
learning it would be a mistake. The learned model is used where it genuinely adds
something: forecasting sell-through.

### Why recovered revenue, not margin

Our first version capped the discount at break-even, refusing to sell below cost.
That yielded 1 092 MAD of margin — the wrong objective. **On stock you already
own, the purchase cost is sunk**; the only alternative to a discounted sale is a
total write-off. Optimising recovered revenue instead: **1 084 units saved,
48 880 MAD of write-off avoided**. 919 units do sell below cost, and the
dashboard shows that number rather than hiding it.

## Results

| | |
|---|---|
| Inspections eliminated | **81.8 %** — 600 lots to handle instead of 3 288 |
| Units saved from waste | **1 084** |
| Write-off avoided | **48 880 MAD** |
| Revenue recovered | **39 770 MAD** |
| Already lost before we arrive | 50 309 MAD — unrecoverable; **the lever is ordering, not the shelf** |

## Limitations — read before interpreting the score

The **1.0000 proves a correct, robust implementation, not a predictive
breakthrough.** The benchmark labels follow a reference expiry rule that C1
applies exactly, so the score is exact by construction. The only genuinely
*learned* performance is C2 (+24.7 % on demand forecasting), and that is what
produces the dirhams. All data is synthetic and supplied by the H&S Data Lab — no
real-world business performance is demonstrated here.

## Importing your own data

The **Importer** view runs the full pipeline client-side — no upload, no server.
Drop in Data Lab CSV/JSON exports; tables are detected from headers. `fresh_lots`
or the evaluation inputs are required; adding `inventory_daily` + `products` +
`stores` unlocks C2 and C3. Exports `predictions.csv` in the official submission
format (keyed on `sample_id`, per `reference/starter.py`).

The browser imports the same `core/*.mjs` modules as the Node pipeline, so the
two cannot drift.

## Understanding a discount

Hover or focus a price for the reason behind it. Click a product to open its
lot page: prior store/SKU sales, the forecast before expiry, and a 0–50% discount
comparison. The page distinguishes the **clearance recommendation** from the
**highest estimated revenue**, including the revenue cost of deeper discounts
and the stock they might leave. The response curve is an assumption, not a
measured product-specific elasticity. See [MODEL.md](MODEL.md#explaining-a-recommendation-in-the-app).

## Running it

```sh
npm run precompute   # full pipeline → public/data/*.{json,csv}
npm run verify       # scores with the official H&S scorer; exits non-zero if F1 != 1.0
npm test             # discount economics, cap behaviour and historical date filtering
npm run build        # both
npm run reference    # the Python reference implementation (stdlib only)
```

No dependencies to install — Node ≥ 20 and the standard library are enough.

## Deploying

Static site, no build step on Vercel's side.

```sh
npm run build
vercel deploy --prod --yes
```

`vercel.json` sets `outputDirectory: public`.

## Layout

```
core/         the four layers, plain ES modules, zero dependencies
scripts/      precompute.mjs (pipeline) · verify.mjs (official scorer)
reference/    fresh_triage.py — Python reference, stdlib only
              benchmark.js · retail-data.js · verticals.js — H&S scorer, unmodified
data/         Data Lab CSV exports (fresh_lots, inventory_daily, products, stores)
public/       static dashboard + precomputed outputs
```

## Red Team

| Edge case | Behaviour |
|---|---|
| Missing expiry date | Imputed for information, class forced to `review`. Never an automatic action. |
| Negative or out-of-domain value | Rejected to `review`, no extrapolation. |
| Unknown SKU / store | Forecast returns `null`, falls back to the observed run-rate. |
| Service unavailable | The action-plan CSV stays usable by hand. |

---

Synthetic data · H&S AI Talent Challenge 2026 · One Retail
