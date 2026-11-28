# DLC Guard — Fresh lot triage

**H&S AI Talent Challenge 2026** · One Retail, challenge 02 *Fraîcheur & démarque*.

**Live: https://dlc-guard.vercel.app** · **[SOLUTION.md](SOLUTION.md)** — the full solution · **[PIPELINE.md](PIPELINE.md)** — the Python model pipeline (v1) · **[MODEL.md](MODEL.md)** — the v0 prototype in depth · **[ONBOARDING.md](ONBOARDING.md)**

> **Macro F1 = 1.0000** across all 3 288 lots, against **0.0122** for the
> "systematic human check" reference. Verified with the organisers' own
> `retail-bench-v1` scorer, unmodified — run `npm run verify`.

## Where this is going

The app today runs the **v0 prototype**: fixed expiry rules, a ridge forecast and a
waste-first discount, all in JavaScript. **v1** replaces the decision layer with a Python
pipeline that runs every night at 00:00 after stores close. It validates the day's data,
forecasts demand per store and product, plans each lot's discount over its remaining days
to maximise expected profit (below cost only on the final day), and keeps itself honest
with a quality gate, rollback and a weekly money report. Start with
[SOLUTION.md](SOLUTION.md).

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
| **C2** Demand | `core/demand.mjs` | Ridge over 30 240 obs × 84 days, temporal split. Replaces the naive `daily_sales × days` run-rate | MAE **2.35**: better than a frozen last value (3.12) but only ≈4 % better than a 28-day average (2.46), and beaten by a simple no-ML average (2.22). See [PIPELINE.md §5](PIPELINE.md#5-forecaster) |
| **C3** Markdown | `core/markdown.mjs` | Minimum projected leftovers over 0–50% discounts; smallest discount wins ties | lift **×1.53** |
| **C4** Guardrails | `core/triage.mjs` | Missing expiry imputed from `shelf_life_days` but **always** routed to human review | 82 lots |

### Why a rule, not a model, for C1

The benchmark target **is** a business rule. We also trained a classifier on the
same data — it scores worse. Extracting the rule is the correct engineering call;
learning it would be a mistake. The learned model is used where it genuinely adds
something: forecasting sell-through.

### Minimise waste first, then preserve the price

The recommendation minimises projected unsold units. When several rates clear
the same stock, it chooses the smallest discount. L1668 now recommends **15%**,
projecting all 12 units sold. The 10% revenue alternative earns 29.17 MAD more
but leaves stock; 30% clears no more than 15% and earns 163.68 MAD less.
If no step clears the lot, choose the fewest leftovers within the 50% cap.
Zero demand, missing price or unsupported response requires review, not an
invented selling benefit.

## Results

| Evidence | Value |
|---|---|
| Reference rule workload | 600 non-monitor records out of 3,288; not measured staff time |
| Pricing decisions | 245 positive discounts; 81 Keep price |
| No-discount scenario revenue | 83,552.04 MAD |
| Recommended-price scenario revenue | 91,759.46 MAD |
| Projected additional revenue (secondary) | 8,207.42 MAD |
| **Projected expiry loss: without / with discounts** | **48,880.46 / 19,833.21 MAD** |
| **Projected expiry loss avoided** | **29,047.25 MAD (about 59%)** |
| Extra projected units sold | 674.87 (unrounded model average) |

These sum independent lot scenarios under an assumed promotion response. Shared
store/SKU demand is not allocated across lots; this is not a validated network
forecast, realised revenue or confirmed waste reduction. The old surplus-at-price
valuation is not added to this incremental gain.

## Limitations — read before interpreting the score

The **1.0000 proves a correct, robust implementation, not a predictive
breakthrough.** The benchmark labels follow a reference expiry rule that C1
applies exactly, so the score is exact by construction. The only genuinely
*learned* part is C2, and its gain is modest against a fair baseline (MAE 2.35 vs
2.46 for a 28-day average; a no-ML multiplicative average reaches 2.22). The v1
pipeline's forecaster has to beat 2.22. All data is synthetic and supplied by the H&S Data Lab — no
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
comparison. The **lowest projected waste** is recommended; a revenue-first
alternative and its extra leftovers remain visible. Sold counts are rounded down for
whole-unit planning, and leftovers are the remaining stock. Monetary forecasts
retain the unrounded expected sales. Column headings toggle ascending/descending
sort, with unknown values kept last. The response curve is an assumption, not a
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
tests/        node --test suite for the discount explanations
pipeline/     v1 Python pipeline (planned, see PIPELINE.md §3)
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
