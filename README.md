# DLC Guard — fresh stock, less waste

**H&S AI Talent Challenge 2026** · One Retail, challenge 02 *Fraîcheur & démarque*.

**Live: https://dlc-guard.vercel.app** · **[SOLUTION.md](SOLUTION.md)** — the full solution · **[PIPELINE.md](PIPELINE.md)** — the Python model pipeline · **[MODEL.md](MODEL.md)** — the v0 app logic in depth · **[ONBOARDING.md](ONBOARDING.md)**

Every night at midnight, after the stores close, DLC Guard checks each store's day,
forecasts demand, and tells every store what to do with each fresh lot tomorrow:
keep the price, discount it (and by how much), move it to another store, or
withdraw it. It picks whatever loses the least money, and it tells the buyer to
order less when a product keeps expiring.

## Two parts

| Folder | What | Language | Owner |
|---|---|---|---|
| `app/` | The store-facing web app (queue, lot pages, import) and the v0 rules | JavaScript, no build step | app side |
| `model/` | The nightly model pipeline: data checks, demand forecast, markdown planner, MLOps | Python 3.12 | model side |
| `data/` | H&S Data Lab exports, shared by both | CSV | — |
| `reference/` | The organisers' scorer and data generator, unmodified | JS / Python | — |

The pipeline writes `app/public/data/recommendations.json`, `model_status.json` and
`data_quality.json`, which the app serves next to its own `results.json`.

## Model pipeline results (synthetic data)

**Forecast**, demand days, train before Nov 5, test Nov 5–21 (MAE, units/day, lower is better):

| Method | Error |
|---|---:|
| Last known value, frozen | 2.93 |
| 28-day average | 2.23 |
| v0 ridge (the app today) | 2.10 |
| Store/product average × weekday × promo, no ML | 1.98 |
| **LightGBM (the pipeline)** | **1.95** |
| Perfect forecast (knows the generator's formula) | 1.93 |

It beats the no-ML average at all 4 rolling retrain dates and stays within about 1% of
the perfect forecast. "Demand days" means days that did not sell out: on sell-out days
sales are capped by stock, which rewards under-forecasting (even the perfect forecast
loses to the raw average there).

**Money**, simulated 28 days, 6 stores, 10 fresh products, same customers for every
policy, mean of 3 seeds:

| Policy | Profit (MAD) | Waste | Saved vs no discount | Saved vs v0 |
|---|---:|---:|---:|---:|
| No discount | 160,935 | 590 u · 26,116 MAD | — | — |
| v0 rule (the app today) | 167,340 | 202 u · 9,353 MAD | +6,405 | — |
| **Planner, below cost only on the final day** | **173,913** | **120 u · 5,186 MAD** | **+12,978** | **+6,573** |
| Planner, no floor | 174,114 | 101 u · 4,428 MAD | +13,179 | +6,773 |
| Planner, never below cost | 172,827 | 189 u · 7,974 MAD | +11,892 | +5,487 |

Waste cost falls by 80%. If the real discount response is weaker than assumed
(elasticity 1.5 instead of 2.0), the planner still saves 6,329 MAD (v0: 2,297).

**MLOps**, 14 nights replayed with injected faults: a ×100 price typo and a re-sent file
are quarantined, a missing store is planned from its last good data, a retrained model
that is not better is rejected by the gate, and a broken model deployed without the gate
is rolled back automatically after 3 nights (error 1.50–1.56× what it should be, against
0.93–1.06× for the healthy model).

Details and limits: [PIPELINE.md](PIPELINE.md). Raw numbers: `model/results/`.

## Running it

**Model pipeline** (from `model/`, needs [uv](https://docs.astral.sh/uv/); it installs Python 3.12 and the packages):

```sh
uv run dlcguard backtest                      # forecaster vs baselines -> results/backtest.json
uv run dlcguard replay --demo-faults --publish   # 14 nights with faults; publishes to the app
uv run dlcguard simulate                      # money saved per policy -> results/simulation.json
uv run dlcguard report                        # weekly report -> results/weekly_report.txt
uv run dlcguard nightly --date 2026-11-21 --publish   # one night, the production entry point
uv run dlcguard status | rollback | promote N | validate --date D
uv run pytest                                 # 16 tests
```

**App** (from `app/`, Node ≥ 20, no dependencies):

```sh
npm run precompute   # v0 pipeline → public/data/{results.json,predictions.csv,action_list.csv}
npm run verify       # scores with the official H&S scorer; exits non-zero if F1 != 1.0
npm test             # discount economics, cap behaviour and historical date filtering
npm run build        # precompute + verify
```

## Deploying

Static site, no build step on Vercel's side. `vercel.json` at the repository root sets
`outputDirectory: app/public`; `.vercelignore` keeps `model/` out of the upload.

```sh
(cd app && npm run build)
vercel deploy --prod --yes
```

## Layout

```
app/
  core/         v0 layers, plain ES modules, zero dependencies (shared with the browser)
  scripts/      precompute.mjs (v0 pipeline) · verify.mjs (official scorer)
  public/       static app + precomputed outputs + the model pipeline's JSON
  tests/        node --test suite for the discount explanations
model/
  config/       settings.yaml (floor policy, gate, rollback...) · holidays_ma.yaml
  src/dlcguard/ validate · features · calendar_ma · forecast · baselines · response
                planner · actions · registry · mlops · nightly · simulate · report · cli
  tests/        pytest suite
  results/      backtest, simulation, replay and weekly report outputs
data/           Data Lab CSV exports
reference/      benchmark.js · retail-data.js · verticals.js — H&S scorer, unmodified
                fresh_triage.py — older Python reference, stdlib only
```

## The v0 app logic (what the site runs today)

The principle: **exact where auditability matters, learned where accuracy matters.**

| Layer | File | Role | Measured |
|---|---|---|---|
| **C1** Triage | `app/core/triage.mjs` | Deterministic expiry rule → `withdraw` / `priority` / `review` / `monitor` | **macro F1 1.0000** (official scorer) |
| **C2** Demand | `app/core/demand.mjs` | Ridge over 30 240 obs × 84 days, temporal split | MAE 2.35 on all days; beaten by a no-ML average (2.22). The pipeline replaces it |
| **C3** Markdown | `app/core/markdown.mjs` | Minimum discount derived from the observed promo lift | lift **×1.53** |
| **C4** Guardrails | `app/core/triage.mjs` | Missing expiry imputed from `shelf_life_days` but **always** routed to human review | 82 lots |

The **1.0000 proves a correct implementation, not a predictive breakthrough**: the
benchmark labels follow a reference expiry rule that C1 applies exactly. All data is
synthetic and supplied by the H&S Data Lab; no real-world business performance is
demonstrated here.

**Importing your own data.** The Import view runs the v0 pipeline in the browser (no
upload). Tables are detected from headers; `fresh_lots` or the evaluation inputs are
required, `inventory_daily` + `products` + `stores` unlock C2 and C3. It exports
`predictions.csv` in the official submission format.

**Understanding a discount.** Hover a price for the reason behind it; click a product
for its lot page: prior sales, the forecast before expiry, and a 0–50% discount
comparison. See [MODEL.md](MODEL.md#explaining-a-recommendation-in-the-app).

## Red Team

| Edge case | Behaviour |
|---|---|
| Missing expiry date | Sent to a human check. Never priced automatically. |
| Negative, impossible or ×100 values | Batch quarantined, store planned from its last good data. |
| Store batch missing or re-sent | Missing: planned from last good data, marked degraded. Re-sent: rejected as stale. |
| A worse retrained model | Rejected by the gate (compared on days neither model has seen). |
| A broken model in production | Rolled back automatically after 3 nights of abnormal error. |
| Service unavailable | The action-plan CSV stays usable by hand. |

---

Synthetic data · H&S AI Talent Challenge 2026 · One Retail
