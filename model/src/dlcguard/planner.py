"""Markdown planner.

For each lot, choose tomorrow's discount by planning over all its remaining selling days
(dynamic programming) to maximise expected money back. Because the purchase cost is
already paid, that is the same as minimising loss = quantity x cost - money back.

    state    (units left n, current discount j)      the price only steps down
    action   discount a >= j from the ladder
    floor    below cost only on the final selling day (final_day_clearance),
             never (strict) or always allowed (none)
    demand   the forecaster's distribution of daily demand, mean mu_t x multiplier(a)

The decision therefore depends on units left, days left and sales speed together.
Lots of the same product in a store share their customers: they are planned oldest first,
and each newer lot only gets the demand left over after the older ones.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

from .response import multiplier


@dataclass
class PlanConfig:
    ladder: np.ndarray            # discount steps in %
    elasticity: float
    floor: str = "final_day_clearance"
    disposal: float = 0.0


def lump(pmf: np.ndarray, n: int) -> np.ndarray:
    """Truncate a demand pmf at n units (anything >= n means 'sells out')."""
    out = np.zeros(n + 1)
    m = min(len(pmf), n + 1)
    out[:m] = pmf[:m]
    out[n] += pmf[n + 1:].sum()
    return out


def sales_matrix(pmf: np.ndarray, n0: int) -> np.ndarray:
    """P[n, s] = probability of selling s units when n are on the shelf."""
    p = np.zeros(n0 + 1)
    m = min(len(pmf), n0 + 1)
    p[:m] = pmf[:m]
    below = np.concatenate([[0.0], np.cumsum(p)[:-1]])            # P(demand < n)
    P = np.tril(np.broadcast_to(p, (n0 + 1, n0 + 1)), k=-1).copy()
    P[np.arange(n0 + 1), np.arange(n0 + 1)] = np.maximum(0.0, 1.0 - below)
    return P


@dataclass
class Solution:
    pol: np.ndarray        # (T, n0+1, L) action index
    mats: list             # [t][a] sales matrices
    prices: np.ndarray
    value: np.ndarray      # (n0+1, L) expected money back from tomorrow on


class LotPlanner:
    def __init__(self, pmf_full, cfg: PlanConfig):
        self.pmf_full, self.cfg = pmf_full, cfg
        self.ladder = np.asarray(cfg.ladder, int)
        self.mult = multiplier(self.ladder, cfg.elasticity)
        self._P: dict = {}

    def _matrix(self, m: float, n0: int) -> np.ndarray:
        key = (round(float(m), 2), n0)
        P = self._P.get(key)
        if P is None:
            if len(self._P) > 200_000:
                self._P.clear()
            P = self._P[key] = sales_matrix(self.pmf_full(key[0]), n0)
        return P

    def allowed(self, prices: np.ndarray, cost: float, final: bool) -> np.ndarray:
        if self.cfg.floor == "none":
            ok = np.ones(len(prices), bool)
        elif self.cfg.floor == "strict":
            ok = prices >= cost
        else:
            ok = (prices >= cost) | final
        ok[0] = True                       # the full price is always allowed
        return ok

    def solve(self, n0: int, mu: np.ndarray, price: float, cost: float) -> Solution:
        L, T = len(self.ladder), len(mu)
        sv = np.arange(n0 + 1)
        nm = np.clip(sv[:, None] - sv[None, :], 0, None)
        prices = np.round(price * (1 - self.ladder / 100.0), 2)
        V = np.repeat((-self.cfg.disposal * sv)[:, None], L, 1)       # leftover at expiry
        pol = np.zeros((T, n0 + 1, L), np.int8)
        mats = [[None] * L for _ in range(T)]
        for t in range(T - 1, -1, -1):
            ok = self.allowed(prices, cost, final=(t == T - 1))
            Q = np.empty((n0 + 1, L))
            for a in range(L):
                P = self._matrix(mu[t] * self.mult[a], n0)
                mats[t][a] = P
                Q[:, a] = prices[a] * (P @ sv) + (P * V[nm, a]).sum(1)
            newV = np.empty_like(V)
            for j in range(L):
                cand = [a for a in range(j, L) if ok[a]] or [j]
                sub = Q[:, cand]
                best = sub.argmax(1)                  # ties -> the smaller discount
                newV[:, j] = sub[sv, best]
                pol[t, :, j] = np.asarray(cand)[best]
            V = newV
        return Solution(pol, mats, prices, V)

    def tomorrow(self, n0: int, mu: np.ndarray, price: float, cost: float, j0: int = 0) -> int:
        """Index of tomorrow's discount (fast path, used by the simulator)."""
        if n0 <= 0:
            return j0
        return int(self.solve(n0, mu, price, cost).pol[0, n0, j0])

    def expected_path(self, sol: Solution, n0: int, j0: int) -> dict:
        """Follow the policy forward on the demand distribution: expected sales per day and
        the most likely discount each day (re-planned every night in practice)."""
        T, L = sol.pol.shape[0], len(self.ladder)
        dist = np.zeros((n0 + 1, L))
        dist[n0, j0] = 1.0
        days, revenue = [], 0.0
        for t in range(T):
            new = np.zeros_like(dist)
            weight = np.zeros(L)
            sold_t = rev_t = 0.0
            for n, j in zip(*np.nonzero(dist > 1e-12)):
                pr = dist[n, j]
                a = int(sol.pol[t, n, j])
                row = sol.mats[t][a][n, : n + 1]
                es = float(row @ np.arange(n + 1))
                sold_t += pr * es
                rev_t += pr * es * sol.prices[a]
                np.add.at(new, (n - np.arange(n + 1), np.full(n + 1, a)), pr * row)
                if n > 0:
                    weight[a] += pr
            mode = int(weight.argmax()) if weight.sum() > 0 else (days[-1]["a"] if days else j0)
            days.append({"a": mode, "discount_pct": int(self.ladder[mode]),
                         "expected_units_sold": sold_t,
                         "expected_units_left_after": float(new.sum(1) @ np.arange(n0 + 1)),
                         "revenue": rev_t})
            revenue += rev_t
            dist = new
        left = dist.sum(1)
        sold_dist = left[::-1]                                     # sold = n0 - left
        return {"days": days, "revenue": revenue, "units_left": float(left @ np.arange(n0 + 1)),
                "units_sold": float(n0 - left @ np.arange(n0 + 1)),
                "p10": _quantile(sold_dist, 0.1), "p90": _quantile(sold_dist, 0.9)}

    def hold_scenario(self, n0: int, mu: np.ndarray, a: int) -> dict:
        """Hold discount `a` from tomorrow until expiry."""
        dist = np.zeros(n0 + 1)
        dist[0] = 1.0
        for t in range(len(mu)):
            c = np.convolve(dist, lump(self.pmf_full(round(float(mu[t] * self.mult[a]), 2)), n0))
            dist = c[: n0 + 1].copy()
            dist[n0] += c[n0 + 1:].sum()
        es = float(dist @ np.arange(n0 + 1))
        return {"units_sold": es, "p10": _quantile(dist, 0.1), "p90": _quantile(dist, 0.9),
                "units_left": n0 - es}


def _quantile(dist: np.ndarray, q: float) -> int:
    return int(np.searchsorted(np.cumsum(dist), q - 1e-9))


# --------------------------------------------------------------------------- a night
def _scale(d: dict, share: float, ints=("units_sold_p10", "units_sold_p90")) -> dict:
    out = {}
    for k, v in d.items():
        if k in ints:
            out[k] = int(round(v * share))
        elif isinstance(v, float) and not k.startswith(("unit_price", "discount")):
            out[k] = v * share
        else:
            out[k] = v
    return out


def plan_pool(planner: LotPlanner, n0: int, T: int, mu: np.ndarray, price: float, cost: float,
              j0: int, detail: bool) -> dict:
    """Plan a pool of identical units (same product, store and expiry date)."""
    ladder = planner.ladder
    sol = planner.solve(n0, mu, price, cost)
    a = int(sol.pol[0, n0, j0])
    rec = {"selling_days": T, "discount_pct": int(ladder[a]), "new_price_mad": float(sol.prices[a]),
           "action": "discount" if ladder[a] > 0 else "keep"}
    if not detail:
        return rec
    path = planner.expected_path(sol, n0, j0)
    disp = planner.cfg.disposal
    final = planner.allowed(sol.prices, cost, final=(T == 1))
    scen = []
    for k in range(len(ladder)):
        h = planner.hold_scenario(n0, mu, k)
        rev = h["units_sold"] * sol.prices[k]
        scen.append({"discount_pct": int(ladder[k]), "unit_price_mad": float(sol.prices[k]),
                     "units_sold": h["units_sold"], "units_sold_p10": h["p10"], "units_sold_p90": h["p90"],
                     "units_left": h["units_left"], "revenue_mad": rev,
                     "profit_vs_cost_mad": rev - n0 * cost - disp * h["units_left"],
                     "waste_cost_mad": h["units_left"] * cost, "below_cost": bool(sol.prices[k] < cost),
                     "allowed": bool(final[k]), "recommended": k == a})
    base_value = scen[0]["revenue_mad"] - disp * scen[0]["units_left"]
    for x in scen:
        x["gain_vs_no_discount_mad"] = x["revenue_mad"] - disp * x["units_left"] - base_value
    plan_value = path["revenue"] - disp * path["units_left"]
    rec.update({
        "plan": [{"day_offset": t + 1, "discount_pct": d["discount_pct"], "unit_price_mad": float(sol.prices[d["a"]]),
                  "expected_units_sold": d["expected_units_sold"],
                  "expected_units_left_after": d["expected_units_left_after"]} for t, d in enumerate(path["days"])],
        "expected": {"units_sold": path["units_sold"], "units_sold_p10": path["p10"], "units_sold_p90": path["p90"],
                     "units_left": path["units_left"], "revenue_mad": path["revenue"],
                     "profit_vs_cost_mad": plan_value - n0 * cost, "waste_cost_mad": path["units_left"] * cost,
                     "gain_vs_no_discount_mad": plan_value - base_value},
        "scenarios": scen, "expected_sales_full_price": scen[0]["units_sold"]})
    return rec


def plan_store_product(planner: LotPlanner, lots: pd.DataFrame, mu: np.ndarray, day: pd.Timestamp,
                       price: float, cost: float, detail: bool = True) -> list[dict]:
    """Plan every lot of one product in one store. `day` is the last closed day D;
    recommendations are for D+1.

    Lots with the same expiry date are identical to a customer, so they are planned as one
    pool and get the same price. Pools are planned oldest first; each newer pool only gets
    the demand left after the older ones (expected, at full price)."""
    H = len(mu)
    consumed = np.zeros(H)
    ladder = planner.ladder
    out = []
    lots = lots.sort_values(["expiry_date", "lot_id"], na_position="last")
    sellable = []
    for lot in lots.itertuples(index=False):
        base = {"lot_id": lot.lot_id, "quantity": int(lot.quantity) if np.isfinite(lot.quantity) else 0,
                "expiry_date": lot.expiry_date}
        if pd.isna(lot.expiry_date):
            out.append({**base, "action": "check", "reason_code": "NO_EXPIRY_DATE"})
        elif not np.isfinite(lot.quantity) or lot.quantity < 0:
            out.append({**base, "action": "check", "reason_code": "INVALID_DATA"})
        elif (lot.expiry_date - day).days <= 0:
            out.append({**base, "action": "withdraw", "reason_code": "EXPIRED",
                        "selling_days": int((lot.expiry_date - day).days)})
        elif lot.quantity > 0:
            sellable.append((lot, base))
    pools: dict = {}
    for lot, base in sellable:
        pools.setdefault(lot.expiry_date, []).append((lot, base))
    for expiry in sorted(pools):
        members = pools[expiry]
        n0 = sum(b["quantity"] for _, b in members)
        T = min(int((expiry - day).days), H)
        cur = max(int(getattr(l, "current_pct", 0) or 0) for l, _ in members)
        j0 = int(np.searchsorted(ladder, cur, side="right") - 1)
        mu_pool = np.maximum(mu[:T] - consumed[:T], 0.0)
        rec = plan_pool(planner, n0, T, mu_pool, price, cost, j0, detail)
        for lot, base in members:
            share = base["quantity"] / n0
            r = {**base, **rec, "pool_units": n0, "pool_lots": len(members)}
            if detail:
                r["expected"] = _scale(rec["expected"], share)
                r["scenarios"] = [_scale(x, share) for x in rec["scenarios"]]
                r["plan"] = [_scale(x, share) for x in rec["plan"]]
                r["expected_sales_full_price"] = rec["expected_sales_full_price"] * share
            out.append(r)
        remaining = float(n0)
        for t in range(T):
            take = min(remaining, mu_pool[t])
            consumed[t] += take
            remaining -= take
    return out
