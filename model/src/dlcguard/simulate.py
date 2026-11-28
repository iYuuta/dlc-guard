"""Policy simulator: how much money does each discount policy save?

The H&S data cannot follow a lot from day to day, so savings are measured in a simulated
world that follows the generator's own rules (reference/retail-data.js):
- demand = base_demand x store traffic x 1.35 on Fri/Sat x U(0.45, 1.65), at full price
- deliveries create real lots, expiring after the product's shelf life
- customers take discounted lots first, then the oldest
- the generator's reorder rule (order when stock < base x (lead + 1))
- anything left on its expiry date is thrown away
A discount d multiplies a lot's demand by (1 - d)^-e_true. e_true is a setting, so we can
test what happens when the planner's assumed curve is wrong.

Every policy faces exactly the same customers (same random numbers), so differences in
money are caused by the policy alone. Scheduled promos are switched off: markdowns are the
only discounts.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
import pandas as pd

from .features import build_panel
from .forecast import Forecaster
from .planner import LotPlanner, PlanConfig, plan_store_product
from .response import multiplier

DAY = pd.Timedelta(days=1)


@dataclass
class SimLot:
    lot_id: str
    store_id: str
    sku: str
    quantity: int
    expiry_date: pd.Timestamp
    current_pct: int = 0


class World:
    def __init__(self, tables: dict, start, days: int, eps_true: float, seed: int = 11):
        self.start, self.days, self.eps = pd.Timestamp(start), days, eps_true
        prods = tables["products"]
        self.all_products = prods                      # full catalogue: keeps model codes stable
        self.products = prods[prods["is_fresh"]].set_index("sku")
        self.stores = tables["stores"].set_index("store_id")
        self.series = [(st, sk) for st in self.stores.index for sk in self.products.index]
        S = len(self.series)
        rng = np.random.default_rng(seed)
        self.noise = rng.uniform(0.45, 1.65, size=(days, S))
        self.delay = np.where(rng.random((days, S)) < 0.16, rng.integers(1, 4, (days, S)), 0)
        self.age = rng.integers(0, 3, size=(days, S))
        hist = tables["sales"]
        self.history = hist[(hist["date"] < self.start) & hist["sku"].isin(self.products.index)].copy()
        self.history["promo"] = 0
        last = self.history[self.history["date"] == self.start - DAY].set_index(["store_id", "sku"])
        r0 = np.random.default_rng(seed + 1)
        self.lots: list[SimLot] = []
        self._n = 0
        for (st, sk) in self.series:
            left = int(last.loc[(st, sk), "closing_stock"]) if (st, sk) in last.index and \
                not np.isnan(last.loc[(st, sk), "closing_stock"]) else 0
            shelf = int(self.products.loc[sk, "shelf_life_days"])
            while left > 0:
                q = int(min(left, r0.integers(3, 13)))
                left -= q
                self._add(st, sk, q, self.start + int(r0.integers(0, shelf)) * DAY)
        self.pending: dict = {}
        self.m = {"revenue": 0.0, "purchases": 0.0, "units_sold": 0, "waste_units": 0, "waste_cost": 0.0,
                  "discounted_units": 0, "below_cost_units": 0, "discount_revenue_given": 0.0}
        self.start_value = self.stock_value()

    def _add(self, st, sk, q, expiry):
        self._n += 1
        self.lots.append(SimLot(f"S{self._n}", st, sk, q, expiry))

    def stock_value(self) -> float:
        return sum(l.quantity * float(self.products.loc[l.sku, "unit_cost_mad"]) for l in self.lots)

    def step(self, i: int, discounts: dict) -> None:
        day = self.start + i * DAY
        fri_sat = day.day_of_week in (4, 5)
        rows = []
        for si, (st, sk) in enumerate(self.series):
            p = self.products.loc[sk]
            price, cost = float(p["list_price_mad"]), float(p["unit_cost_mad"])
            mine = [l for l in self.lots if l.store_id == st and l.sku == sk]
            opening = sum(l.quantity for l in mine)
            received = 0
            if self.pending.get((st, sk), (None,))[0] == i:
                received = self.pending.pop((st, sk))[1]
                expiry = day + (int(p["shelf_life_days"]) - 1 - int(self.age[i, si])) * DAY
                self._add(st, sk, received, expiry)
                self.m["purchases"] += received * cost
                mine = [l for l in self.lots if l.store_id == st and l.sku == sk]
            for l in mine:
                l.current_pct = int(discounts.get(l.lot_id, l.current_pct))
            demand = float(p["base_demand"]) * float(self.stores.loc[st, "traffic_index"]) \
                * (1.35 if fri_sat else 1.0) * self.noise[i, si]
            sold_total = 0
            for l in sorted(mine, key=lambda l: (-l.current_pct, l.expiry_date, l.lot_id)):
                if demand <= 1e-9:
                    break
                m = float(multiplier(l.current_pct, self.eps))
                sold = int(min(l.quantity, round(demand * m)))
                if sold <= 0:
                    continue
                unit = round(price * (1 - l.current_pct / 100), 2)
                l.quantity -= sold
                demand = max(0.0, demand - sold / m)
                sold_total += sold
                self.m["revenue"] += sold * unit
                if l.current_pct > 0:
                    self.m["discounted_units"] += sold
                    self.m["discount_revenue_given"] += sold * (price - unit)
                if unit < cost:
                    self.m["below_cost_units"] += sold
            waste = 0
            for l in mine:
                if l.expiry_date <= day and l.quantity > 0:
                    waste += l.quantity
                    l.quantity = 0
            self.m["units_sold"] += sold_total
            self.m["waste_units"] += waste
            self.m["waste_cost"] += waste * cost
            closing = opening + received - sold_total - waste
            if (st, sk) not in self.pending and closing < p["base_demand"] * (p["lead_days"] + 1):
                qty = math.ceil(p["base_demand"] * (p["lead_days"] + 7) / p["pack_size"]) * p["pack_size"]
                self.pending[(st, sk)] = (i + int(p["lead_days"]) + int(self.delay[i, si]), int(qty))
            rows.append({"date": day, "store_id": st, "sku": sk, "opening_stock": opening,
                         "received_units": received, "units_sold": sold_total, "waste_units": waste,
                         "closing_stock": float(closing), "price_mad": price, "promo": 0,
                         "stockout": int(closing == 0), "split": "sim"})
        self.lots = [l for l in self.lots if l.quantity > 0]
        self.history = pd.concat([self.history, pd.DataFrame(rows)], ignore_index=True)

    def result(self) -> dict:
        end = self.stock_value()
        m = dict(self.m)
        m["stock_value_start"], m["stock_value_end"] = self.start_value, end
        m["profit"] = m["revenue"] - m["purchases"] + end - self.start_value
        return m


# ------------------------------------------------------------------------------ policies
class NoDiscount:
    name = "no_discount"

    def decide(self, w: World, i: int) -> dict:
        return {}


class V0Rule:
    """The app's v0 logic: discount lots with <= 2 days left whose quantity exceeds
    daily_sales x days (each lot compared with the whole product's sales), smallest 5% step
    that clears under a linear response with the x1.53 lift, capped at 50%."""
    name = "v0_rule"

    def __init__(self, lift: float = 1.53):
        self.lift = lift

    def decide(self, w: World, i: int) -> dict:
        D = w.start + (i - 1) * DAY
        last = w.history[w.history["date"] == D].set_index(["store_id", "sku"])["units_sold"]
        out = {}
        for l in w.lots:
            days = int((l.expiry_date - D).days)
            rate = float(last.get((l.store_id, l.sku), 0))
            sell = rate * days
            if days <= 2 and l.quantity > sell:
                if sell <= 0:
                    pct = 50
                else:
                    raw = 0.20 * (l.quantity / sell - 1) / (self.lift - 1)
                    pct = min(50, math.ceil(raw / 0.05 - 1e-9) * 5)
                out[l.lot_id] = pct
        return out


class PlannerPolicy:
    def __init__(self, fc: Forecaster, settings: dict, eps_assumed: float, floor: str, name: str):
        self.fc, self.s, self.name = fc, settings, name
        self.planner = LotPlanner(fc.pmf_full, PlanConfig(np.array(settings["discount_ladder"]), eps_assumed,
                                                          floor, settings["disposal_cost_per_unit_mad"]))

    def decide(self, w: World, i: int) -> dict:
        D = w.start + (i - 1) * DAY
        tables = {"sales": w.history, "products": w.all_products, "stores": w.stores.reset_index()}
        p = build_panel(tables, D, skus=list(w.products.index))
        H = self.s["horizon_days"]
        series = np.arange(len(p.keys))
        mu = self.fc.predict_paths(p, p.idx(D), H, series)
        by_key = dict(zip(p.keys, mu))
        lots = pd.DataFrame([vars(l) for l in w.lots])
        out = {}
        if lots.empty:
            return out
        for (st, sk), g in lots.groupby(["store_id", "sku"]):
            price = float(w.products.loc[sk, "list_price_mad"])
            cost = float(w.products.loc[sk, "unit_cost_mad"])
            for r in plan_store_product(self.planner, g, by_key[(st, sk)], D, price, cost, detail=False):
                if r["action"] in ("discount", "keep"):
                    out[r["lot_id"]] = r["discount_pct"]
        return out


def run_policy(tables: dict, policy, start, days: int, eps_true: float, seed: int = 11) -> dict:
    w = World(tables, start, days, eps_true, seed)
    for i in range(days):
        w.step(i, policy.decide(w, i))
    return {"policy": policy.name, "eps_true": eps_true, **w.result()}
