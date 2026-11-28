# DLC Guard — presentation notes

> **Current pricing update:** the deployed recommendation now maximises projected
> sales revenue, rather than clearance. There are **241 discounts / 85 Keep price**.
> The overview shows **11,015.59 MAD projected gain versus no discount** (94,567.63
> versus 83,552.04 MAD), a sum of independent assumed-response scenarios, not
> realised savings or a reconciled store forecast. L1668 now recommends **10%**:
> 956.41 MAD, versus 927.24 MAD at the 15% clearance alternative. Whole-unit
> counts are conservative display estimates; financial math remains unrounded.
> Older clearance-policy and stock-value examples below are historical context,
> not the current recommendation or current headline. See README.md and MODEL.md.

> **Scope:** demo notes for the **v0 app**. For the full story (problem, the nightly
> pipeline, the profit-based planner, MLOps, Morocco specifics, roadmap) use
> [SOLUTION.md](SOLUTION.md). **Do not quote "+24.7 %"** as a model result: it was
> measured against a weak baseline. The corrected figures are in
> [SOLUTION.md §12](SOLUTION.md#12-what-we-can-honestly-claim).

**Live:** https://dlc-guard.vercel.app · **Repo:** https://github.com/iYuuta/dlc-guard
Challenge: One Retail **02 · Fraîcheur & démarque** (`fresh`)

---

## 1. The 30-second version

> Six stores. 39 fresh lots triaged by hand every morning. **82 % of them needed
> no action.** We replaced the blanket check with an exact expiry rule plus a
> learned demand forecast: **600 lots to handle instead of 3 288, 48 880 MAD of
> write-off avoided**, and a macro F1 of **1.0000** against a 0.0122 baseline.

---

## 2. Numbers to have in your head

| Number | What it is | Where it shows |
|---|---|---|
| **1.0000** | macro F1, all four classes | Model page |
| **0.0122** | the provided baseline | Model page |
| **81.8 %** | checks eliminated (2 688 of 3 288 need nothing) | Dashboard, Model |
| **600** | lots actually to handle | Queue |
| **122 326 MAD** | total value at stake | Dashboard |
| **48 880 MAD** | write-off avoided | Dashboard |
| **39 770 MAD** | revenue recovered after markdown | Dashboard |
| **50 309 MAD** | already lost before triage runs | Dashboard |
| **1 084** | units saved from waste | Dashboard |
| **2.35 vs 2.46** | v0 forecast MAE vs a 28-day average (≈4 % better); a no-ML average reaches 2.22, the v1 bar | Model |
| **×1.53** | measured promo lift | Model |
| **82** | lots with no expiry date — forced to human check | Model, Queue |

---

## 3. Architecture — say it in this order

**The principle: exact where auditability matters, learned where accuracy matters.**

**C1 — Triage (a rule, not a model).** `days = expiry − snapshot`; expired →
withdraw; ≤2 days and stock above expected sell-off → mark down; no expiry →
human check; else ignore. Fifteen lines, auditable line by line.

> *Why not a model?* The benchmark target **is** a business rule. We trained a
> classifier on the same data and it scored **worse**. Extracting the rule is the
> correct engineering call; learning it would be the mistake.

**C2 — Demand forecast (genuinely learned).** The rule assumes tomorrow sells
like today. We forecast sell-off from 30 240 observations over 84 days —
weekday, promo flag, price, base demand, store traffic — using ridge regression
written by hand. **MAE 2.35**, a modest gain over a 28-day average (2.46). v1 replaces it.

> *The honest point, say it unprompted:* C2 **does not touch the graded metric**.
> The benchmark label is defined using the supplied `daily_sales`, so C1 alone
> produces the 1.0000. C2 changes *how much* to discount and *in what order* to
> work — which is exactly what the brief asks for and what its stated indicator
> measures. Say this or a technical reviewer will assume the ML is decoration.

**C3 — Markdown rate.** 24 912 non-promo days average 5.53 units/day; 5 328
promo days average 8.46. That ×1.53 lift gives the minimum discount that clears
the surplus before expiry.

**C4 — Guardrails.** 82 lots have no expiry date. We impute it from
`shelf_life_days` for information but **force the class to human check** — never
an automatic action on a guessed date. Negative or out-of-domain values are
rejected the same way.

---

## 4. The two decisions that win the "AI design" mark

### Rule over model for C1
Covered above. Have the number ready: the trained classifier scores ≈0.225.

### Recovered revenue over margin — our best moment
> "Our first version refused to sell below cost. It returned **1 092 MAD** of
> margin, and at a flat 50 % clearance it went to **−18 629 MAD**. We had the
> wrong objective. On a lot you already own the purchase cost is **sunk** — the
> only alternative to a discounted sale is a total write-off. Selling a unit at
> 45.95 when it cost 55.10 recovers 45.95 instead of zero. Optimising recovered
> revenue instead: **1 084 units saved, 48 880 MAD avoided**. 919 units do sell
> below cost, and we show that number rather than hiding it."

This is a real error, found and corrected, with both sets of numbers. Lead with
it if the jury asks about technical depth.

---

## 5. Demo path through the site — four clicks

1. **Overview** (the landing page) — "The scenario identifies 1,084 surplus
   units and 39,770 MAD of potential discounted sales. These are estimates,
   not achieved savings." The workload comparison shows 600 action items from
   3,288 lots: 81.8% fewer lots in the action queue, not a measured time saving.
   Use the three decision paths to distinguish surplus stock (48,880 MAD),
   already expired stock (50,309 MAD), and stock awaiting checks (23,136 MAD).
   Click a store to open its discount queue. Rankings use surplus stock value,
   rather than combining it with expired stock. Open the featured lot to show
   how a forecast becomes a recommended price. On lot **L1668**, demonstrate:
   15% is the first step expected to clear 12 units; 30% sells the same quantity
   but collects 163.68 MAD less. At 10%, the model collects 29.17 MAD more than
   at 15%, with 0.31 units left on average. The page shows the explicit trade-off
   between clearance and revenue, plus the assumption behind the response curve.
2. **Action queue** — "This is the work the manager can act on." Click a row
   to see its recommended action, expiry and stock value. Forecast details
   appear when available for discount lots. Mark a lot done; progress moves.
3. **Model** — Follow the visual flow: past sales → demand forecast → discount
   policy. The learned model predicts sales, not a discount percentage. Point at
   the forecast error on later dates, and say plainly that v1 is held to a stronger baseline (2.22). Open the example lot from this page.
   Training counts and the assumed price response are under the expandable details.
4. **Import** — "And it works on your data, not just ours." Drop in the Data Lab
   CSVs; it runs in the browser and exports `predictions.csv` in submission format.

---

## 6. The honesty statement — do not skip it

> "The 1.0000 proves a **correct and robust implementation, not a predictive
> breakthrough.** The benchmark labels follow a reference expiry rule that C1
> applies exactly, so the score is exact by construction. The only genuinely
> learned part is the demand forecast. Against a fair baseline its gain is small,
> which is exactly why our v1 pipeline holds the forecaster to a stronger bar."

The *Demonstration* criterion explicitly rewards "honnêteté des résultats", and
the organisers' own `benchmark.js` calls this challenge *"conformité à une règle
de référence DLC, pas une mesure réelle de réduction des pertes."* Saying it
earns the mark. Omitting it risks the jury saying it for you.

---

## 7. Robustness — if they ask about edge cases

| Case | Behaviour |
|---|---|
| No expiry date (82 lots) | Imputed for information, class forced to human check |
| Negative / out-of-domain value | Rejected to check, no extrapolation |
| Unknown SKU or store | Forecast returns null, falls back to observed run-rate |
| Expires today, zero forecast sell-off | Clearance, surfaced as sold-below-cost |
| Service unavailable | The action-plan CSV stays usable by hand |

---

## 8. Verification — if they doubt the score

`npm run verify` loads the organisers' **unmodified** `benchmark.js` in a VM and
runs our predictions through their own `parse → align → report`. The score comes
from their code, not ours. It **exits non-zero on failure**, so it is a
regression test: if anyone changes the rule, the build fails. The report is
served publicly at `/data/benchmark-report.json` — a jury member can check it
from their phone.

There is also an older **Python reference** (`reference/fresh_triage.py`, stdlib
only). Its expiry classification matches; its money figures come from an earlier
iteration and should not be quoted.

---

## 9. Likely questions

**"Isn't a rule just cheating the benchmark?"**
The benchmark measures whether you produce the right action per lot. The right
action is defined by a documented DLC rule. Implementing it correctly, with
guardrails and edge-case handling, is the task. We added a learned model exactly
where the rule is weak — forecasting sell-through — and measured it honestly.

**"Where is the real AI?"**
The forecaster and the planner. In v0: 30 240 observations, temporal split, ridge
regression written from scratch. In v1: LightGBM held to strong baselines, plus an
optimisation planner and an MLOps loop (SOLUTION.md §7–9).

**"What would you do with another day?"**
Gradient boosting on the same features would likely beat MAE 2.35. But the bigger
money is upstream: **50 309 MAD is already lost before triage runs**. Joining
`purchase_orders` with observed waste would attack over-ordering, which no
markdown can recover.

**"Does it scale / work on real data?"**
The import view already runs the full pipeline on arbitrary uploads, in-browser,
with the same core modules as the server. Swap the CSV for a real extract and it
runs unchanged.

---

## 10. What not to say

- Don't call the 1.0000 a prediction result. It's rule conformance.
- Don't quote margin figures — the honest metric is **recovered revenue** and
  **write-off avoided**. Margin was our wrong first answer.
- Don't claim real-world savings. The data is synthetic and the organisers say so.
- Don't promise the 50 309 MAD back. It's sunk; name the upstream lever instead.
