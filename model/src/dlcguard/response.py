"""How much more sells at a given discount.

The history only contains 0% and 20% (every promo day is exactly 20% off), so the curve
is a constant-elasticity curve fitted through that one measured point:
    multiplier(d) = (1 - d) ** (-elasticity)
Anything above 20% is an extrapolation. It is kept outside the forecaster on purpose:
tree models cannot extrapolate beyond the discounts they have seen."""
from __future__ import annotations

import math

import numpy as np
import pandas as pd


def fit_elasticity(sales: pd.DataFrame, reference_discount: float = 0.20) -> dict:
    ok = sales[sales["stockout"] == 0]             # sell-out days understate demand
    on = ok.loc[ok["promo"] == 1, "units_sold"].mean()
    off = ok.loc[ok["promo"] == 0, "units_sold"].mean()
    raw = sales.loc[sales["promo"] == 1, "units_sold"].mean() / sales.loc[sales["promo"] == 0, "units_sold"].mean()
    lift = float(on / off)
    eps = math.log(lift) / -math.log(1 - reference_discount)
    return {"elasticity": eps, "lift": lift, "lift_with_stockout_days": float(raw),
            "reference_discount": reference_discount, "measured_up_to_pct": int(reference_discount * 100)}


def multiplier(discount_pct, eps: float):
    return (1 - np.asarray(discount_pct, float) / 100.0) ** (-eps)
