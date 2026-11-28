import numpy as np
import pandas as pd

from conftest import poisson_pmf
from dlcguard.planner import LotPlanner, PlanConfig, plan_store_product

LADDER = np.array([0, 10, 20, 30, 40, 50])
YOGURT = dict(price=91.90, cost=55.10)          # cost floor sits at 40% off


def planner(floor="final_day_clearance"):
    return LotPlanner(poisson_pmf, PlanConfig(LADDER, 2.0, floor))


def test_more_units_never_smaller_discount_and_more_days_never_larger():
    pl = planner()
    grid = {(q, T): pl.tomorrow(q, np.full(T, 3.0), **YOGURT) for q in (2, 5, 10, 20, 30, 40) for T in (1, 2, 3, 5, 7, 10)}
    for T in (1, 2, 3, 5, 7, 10):
        col = [grid[(q, T)] for q in (2, 5, 10, 20, 30, 40)]
        assert col == sorted(col), f"discount must not fall as units grow (T={T}): {col}"
    for q in (2, 5, 10, 20, 30, 40):
        row = [grid[(q, T)] for T in (1, 2, 3, 5, 7, 10)]
        assert row == sorted(row, reverse=True), f"discount must not grow with more days (q={q}): {row}"


def test_documented_yogurt_cases():
    pl = planner()
    assert LADDER[pl.tomorrow(20, np.full(10, 3.0), **YOGURT)] == 0     # 30 sales expected for 20 units
    assert LADDER[pl.tomorrow(20, np.full(3, 3.0), **YOGURT)] == 30
    assert LADDER[pl.tomorrow(2, np.full(1, 3.0), **YOGURT)] == 0


def test_below_cost_only_on_final_day():
    pl = planner("final_day_clearance")
    sol = pl.solve(40, np.full(5, 1.0), **YOGURT)
    below = sol.prices < YOGURT["cost"]
    reachable = np.nonzero(~below)[0]          # a lot can only already sit at a price that was allowed
    for t in range(4):                         # every day but the last
        assert not below[sol.pol[t][:, reachable]].any()
    assert below[sol.pol[4][:, reachable]].any()          # the final day may clear below cost


def test_strict_floor_never_below_cost():
    pl = planner("strict")
    sol = pl.solve(40, np.full(5, 1.0), **YOGURT)
    reachable = np.nonzero(sol.prices >= YOGURT["cost"])[0]
    assert not (sol.prices[sol.pol[:, :, reachable]] < YOGURT["cost"]).any()


def test_scenarios_stay_within_stock():
    pl = planner()
    for a in range(len(LADDER)):
        h = pl.hold_scenario(12, np.full(4, 5.0), a)
        assert 0 <= h["units_sold"] <= 12 and abs(h["units_sold"] + h["units_left"] - 12) < 1e-9
        assert h["p10"] <= h["p90"]


def test_store_product_rules_and_pooling():
    day = pd.Timestamp("2026-11-21")
    lots = pd.DataFrame({"lot_id": ["a", "b", "c", "d"], "quantity": [6, 5, 4, 3],
                         "expiry_date": pd.to_datetime(["2026-11-22", "2026-11-22", "2026-11-20", None])})
    recs = {r["lot_id"]: r for r in plan_store_product(planner(), lots, np.full(20, 2.0), day, **YOGURT)}
    assert recs["c"]["action"] == "withdraw"                      # expired
    assert recs["d"]["action"] == "check"                         # no expiry date: never auto-priced
    assert recs["a"]["discount_pct"] == recs["b"]["discount_pct"]  # same expiry = one pool, one price
    assert recs["a"]["pool_units"] == 11


def test_transfer_suggested_when_a_same_city_store_has_spare_demand():
    from dlcguard.actions import suggest_transfers
    recs = [{"action": "keep", "store_id": "S1", "sku": "X", "selling_days": 5, "expected": {"units_left": 6.0}}]
    stores = pd.DataFrame({"store_id": ["S1", "S2", "S3"], "city": ["Casablanca", "Casablanca", "Rabat"]})
    cfg = {"transfer": {"min_units": 2, "transport_cost_per_unit_mad": 1.0}}
    mu = {("S2", "X"): np.full(20, 4.0), ("S3", "X"): np.full(20, 9.0)}
    suggest_transfers(recs, mu, {("S2", "X"): 3.0}, stores, {"X": 50.0}, cfg)
    assert recs[0]["transfer"]["to_store"] == "S2"           # S3 sells more but is in another city
    assert recs[0]["transfer"]["units"] == 6
