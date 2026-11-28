"""Simple forecasts the model must beat, all evaluated on the same frozen-origin split:
train strictly before `cut`, forecast every later day from the last training day."""
from __future__ import annotations

import numpy as np

from .features import Panel


def _rows(p: Panel, cut: int):
    s, t = np.nonzero(~np.isnan(p.y[:, cut:]))
    return s, t + cut


def evaluate_baselines(p: Panel, cut: int) -> dict:
    s, t = _rows(p, cut)
    y = p.y[s, t]
    train = p.y[:, :cut]
    preds = {}

    # 1. last known value, frozen (the v0 "naive")
    last = np.array([row[~np.isnan(row)][-1] for row in train])
    preds["last_value_frozen"] = last[s]
    # 2-3. frozen moving averages (raw sales, as in the first comparison)
    preds["mean_7d_frozen"] = np.array([np.mean(row[~np.isnan(row)][-7:]) for row in train])[s]
    preds["mean_28d_frozen"] = np.array([np.mean(row[~np.isnan(row)][-28:]) for row in train])[s]

    # 4. v0 ridge: weekday one-hot, promo, price/100, base demand, traffic, intercept, lambda=1
    dow0 = p.dates[0].day_of_week

    def ridge_x(si, ti):
        oh = np.eye(7)[(dow0 + ti) % 7]
        price = p.price_ratio[si, ti] * p.list_price[si]
        return np.column_stack([oh, p.promo[si, ti], price / 100, p.base_demand[si],
                                p.traffic[si], np.ones(len(si))])
    ts, tt = np.nonzero(~np.isnan(train))
    Xr = ridge_x(ts, tt)
    w = np.linalg.solve(Xr.T @ Xr + np.eye(Xr.shape[1]), Xr.T @ train[ts, tt])
    preds["ridge_v0"] = np.maximum(0, ridge_x(s, t) @ w)

    # 5. store/product mean x weekday factor x promo factor (no ML)
    promo_tr = p.promo[:, :cut] == 1
    off = np.where(~promo_tr & ~np.isnan(train), train, np.nan)
    base = np.nanmean(off, axis=1)
    dow_tr = (dow0 + np.arange(cut)) % 7
    ratio = off / np.where(base > 0, base, np.nan)[:, None]
    wk = np.array([np.nanmean(ratio[:, dow_tr == d]) for d in range(7)])
    lift = np.nanmean(np.where(promo_tr, train, np.nan)) / np.nanmean(off)
    preds["mean_x_weekday_x_promo"] = base[s] * wk[(dow0 + t) % 7] * np.where(p.promo[s, t] == 1, lift, 1.0)

    # reference: a forecast that knows the generator's true demand formula (mean of U = 1.05)
    dow = (dow0 + t) % 7
    true_mu = p.base_demand[s] * p.traffic[s] * np.where(np.isin(dow, (4, 5)), 1.35, 1.0) \
        * np.where(p.promo[s, t] == 1, 1.6, 1.0)
    preds["oracle_true_formula"] = 1.05 * true_mu

    fresh, d = p.is_fresh[s], ~p.stockout[s, t]
    out = {}
    for name, pr in preds.items():
        err = np.abs(pr - y)
        out[name] = {"mae_demand": float(err[d].mean()), "mae_demand_fresh": float(err[d & fresh].mean()),
                     "mae_sales": float(err.mean()), "mae_sales_fresh": float(err[fresh].mean())}
    out["_rows"] = {"all": int(len(y)), "demand_days": int(d.sum())}
    return out


def noise_floor(p: Panel, cut: int) -> float:
    """Best achievable MAE in the synthetic data: demand = mean x U(0.45, 1.65), so the
    optimal forecast still misses by 0.3 x mean on average (before rounding and stock caps)."""
    s, t = _rows(p, cut)
    dow = (p.dates[0].day_of_week + t) % 7
    mu = p.base_demand[s] * p.traffic[s] * np.where(np.isin(dow, (4, 5)), 1.35, 1.0) \
        * np.where(p.promo[s, t] == 1, 1.6, 1.0)
    return float(np.mean(0.3 * mu))
