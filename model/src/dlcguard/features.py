"""Turn the sales history into model inputs.

Everything is computed as of the forecast origin (the last closed day). From the target
day the model only sees what is known in advance: the date, the calendar, the planned
promo and the list price. A unit test checks that changing data after the origin does not
change the features.
"""
from __future__ import annotations

import warnings
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from .calendar_ma import CAL_FEATURES, calendar_frame
from .config import load_holidays

FEATURES = ["store", "sku", "category", "base_demand", "traffic", "horizon", "dow", "fri_sat",
            "promo", "price_ratio", "y_0", "y_1", "y_6", "mean7", "mean14", "mean28",
            "same_dow4", "trend", "stockout_rate28"] + CAL_FEATURES
CATEGORICAL = ["store", "sku", "category"]
CAT_IDX = [FEATURES.index(c) for c in CATEGORICAL]


@dataclass
class Panel:
    dates: pd.DatetimeIndex
    keys: list                     # (store_id, sku) per series
    store: np.ndarray
    sku: np.ndarray
    category: np.ndarray
    base_demand: np.ndarray
    traffic: np.ndarray
    list_price: np.ndarray
    cost: np.ndarray
    is_fresh: np.ndarray
    y: np.ndarray                  # (S, T) units sold, NaN = no (valid) data
    stockout: np.ndarray           # (S, T) bool
    promo: np.ndarray              # (S, T)
    price_ratio: np.ndarray        # (S, T)
    _origin: dict = field(default_factory=dict, repr=False)

    @property
    def T(self) -> int:
        return len(self.dates)

    def idx(self, day) -> int:
        return int((pd.Timestamp(day) - self.dates[0]).days)

    def date_of(self, i: int) -> pd.Timestamp:
        return self.dates[0] + pd.Timedelta(days=int(i))

    def series_index(self) -> dict:
        return {k: i for i, k in enumerate(self.keys)}

    @property
    def clean(self) -> np.ndarray:
        """Demand estimate: sales on days that did not sell out (stock-outs hide demand)."""
        return np.where(self.stockout, np.nan, self.y)


def build_panel(tables: dict, end_day, quarantine_pairs=frozenset(), skus=None) -> Panel:
    sales = tables["sales"]
    sales = sales[sales["date"] <= pd.Timestamp(end_day)]
    products = tables["products"].set_index("sku").sort_index()
    stores = tables["stores"].set_index("store_id").sort_index()
    if skus is not None:
        products = products.loc[sorted(skus)]
    store_codes = {s: i for i, s in enumerate(sorted(tables["stores"]["store_id"]))}
    sku_codes = {s: i for i, s in enumerate(sorted(tables["products"]["sku"]))}
    cat_codes = {c: i for i, c in enumerate(sorted(tables["products"]["category"].unique()))}

    keys = [(st, sk) for st in stores.index for sk in products.index]
    kidx = {k: i for i, k in enumerate(keys)}
    dates = pd.date_range(sales["date"].min(), pd.Timestamp(end_day))
    S, T = len(keys), len(dates)
    y = np.full((S, T), np.nan)
    so = np.zeros((S, T), bool)
    promo = np.zeros((S, T))
    ratio = np.ones((S, T))

    s = sales[sales["sku"].isin(products.index)]
    if quarantine_pairs:
        dkey = s["date"].dt.strftime("%Y-%m-%d")
        bad = np.array([(d, st) in quarantine_pairs for d, st in zip(dkey, s["store_id"])])
        s = s[~bad]
    si = np.array([kidx[(a, b)] for a, b in zip(s["store_id"], s["sku"])], dtype=int)
    ti = ((s["date"] - dates[0]).dt.days).to_numpy()
    y[si, ti] = s["units_sold"].to_numpy(float)
    so[si, ti] = s["stockout"].to_numpy() == 1
    promo[si, ti] = s["promo"].to_numpy(float)
    lp = products["list_price_mad"]
    ratio[si, ti] = s["price_mad"].to_numpy() / lp.loc[s["sku"]].to_numpy()

    return Panel(
        dates=dates, keys=keys,
        store=np.array([store_codes[k[0]] for k in keys]),
        sku=np.array([sku_codes[k[1]] for k in keys]),
        category=np.array([cat_codes[products.loc[k[1], "category"]] for k in keys]),
        base_demand=np.array([products.loc[k[1], "base_demand"] for k in keys], float),
        traffic=np.array([stores.loc[k[0], "traffic_index"] for k in keys], float),
        list_price=np.array([products.loc[k[1], "list_price_mad"] for k in keys], float),
        cost=np.array([products.loc[k[1], "unit_cost_mad"] for k in keys], float),
        is_fresh=np.array([bool(products.loc[k[1], "is_fresh"]) for k in keys]),
        y=y, stockout=so, promo=promo, price_ratio=ratio)


# --------------------------------------------------------------------- origin features
def _shift(a: np.ndarray, n: int) -> np.ndarray:
    out = np.full_like(a, np.nan)
    out[:, n:] = a[:, :-n] if n else a
    return out


def _trailing_mean(a: np.ndarray, w: int) -> np.ndarray:
    valid = ~np.isnan(a)
    cs = np.concatenate([np.zeros((a.shape[0], 1)), np.cumsum(np.where(valid, a, 0.0), 1)], 1)
    cn = np.concatenate([np.zeros((a.shape[0], 1)), np.cumsum(valid, 1)], 1)
    t = np.arange(a.shape[1])
    lo = np.maximum(0, t + 1 - w)
    tot, cnt = cs[:, t + 1] - cs[:, lo], cn[:, t + 1] - cn[:, lo]
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(cnt > 0, tot / cnt, np.nan)


def origin_features(p: Panel) -> dict:
    if not p._origin:
        clean = p.clean
        valid = (~np.isnan(p.y)).astype(float)
        so = np.where(np.isnan(p.y), np.nan, p.stockout.astype(float))
        m7, m28 = _trailing_mean(clean, 7), _trailing_mean(clean, 28)
        with np.errstate(invalid="ignore", divide="ignore"):
            trend = m7 / (m28 + 0.5)
        p._origin = {"y_0": p.y, "y_1": _shift(p.y, 1), "y_6": _shift(p.y, 6),
                     "mean7": m7, "mean14": _trailing_mean(clean, 14), "mean28": m28,
                     "trend": trend, "stockout_rate28": _trailing_mean(so, 28),
                     "_valid": valid}
    return p._origin


_CAL_CACHE: dict = {}


def calendar_for(p: Panel, extra_days: int = 40) -> pd.DataFrame:
    start, end = p.dates[0].date(), (p.dates[-1] + pd.Timedelta(days=extra_days)).date()
    key = (start, end)
    if key not in _CAL_CACHE:
        _CAL_CACHE[key] = calendar_frame(start, end, load_holidays())
    return _CAL_CACHE[key]


def design(p: Panel, origins, horizons, series=None, full_price: bool = False):
    """Rows for every (series, origin, horizon). Returns X (N, F) float32, y (N,) with NaN
    where unknown, stockout flag at target, and the index arrays."""
    origins = np.asarray(origins, int)
    series = np.arange(len(p.keys)) if series is None else np.asarray(series, int)
    of = origin_features(p)
    cal = calendar_for(p, extra_days=max(horizons) + 5)
    cal_arr = cal[CAL_FEATURES].to_numpy(float)
    cal_off = int((p.dates[0] - cal.index[0]).days)
    dow0 = p.dates[0].day_of_week
    clean = p.clean
    S, nO = len(series), len(origins)

    Xs, ys, sos, info = [], [], [], {"s": [], "o": [], "k": [], "t": []}
    for k in horizons:
        t = origins + k
        inside = t < p.T
        tc = np.minimum(t, p.T - 1)
        cols = {
            "store": np.repeat(p.store[series][:, None], nO, 1),
            "sku": np.repeat(p.sku[series][:, None], nO, 1),
            "category": np.repeat(p.category[series][:, None], nO, 1),
            "base_demand": np.repeat(p.base_demand[series][:, None], nO, 1),
            "traffic": np.repeat(p.traffic[series][:, None], nO, 1),
            "horizon": np.full((S, nO), k, float),
        }
        dow = (dow0 + t) % 7
        cols["dow"] = np.broadcast_to(dow, (S, nO))
        cols["fri_sat"] = np.broadcast_to(np.isin(dow, (4, 5)).astype(float), (S, nO))
        if full_price:
            cols["promo"] = np.zeros((S, nO))
            cols["price_ratio"] = np.ones((S, nO))
        else:
            cols["promo"] = np.where(inside, p.promo[series][:, tc], 0.0)
            cols["price_ratio"] = np.where(inside, p.price_ratio[series][:, tc], 1.0)
        for name in ("y_0", "y_1", "y_6", "mean7", "mean14", "mean28", "trend", "stockout_rate28"):
            cols[name] = of[name][series][:, origins]
        j0 = -(-k // 7)
        same = np.stack([np.where((t - 7 * j) >= 0, clean[series][:, np.maximum(t - 7 * j, 0)], np.nan)
                         for j in range(j0, j0 + 4)])
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)       # all-NaN slices -> NaN
            cols["same_dow4"] = np.nanmean(same, axis=0)
        crow = cal_arr[t + cal_off]                                    # (nO, C)
        for ci, name in enumerate(CAL_FEATURES):
            cols[name] = np.broadcast_to(crow[:, ci], (S, nO))
        X = np.stack([np.asarray(cols[f], float) for f in FEATURES], axis=-1).reshape(S * nO, -1)
        Xs.append(X.astype(np.float32))
        ys.append(np.where(inside, p.y[series][:, tc], np.nan).reshape(-1))
        sos.append(np.where(inside, p.stockout[series][:, tc], False).reshape(-1))
        info["s"].append(np.repeat(series, nO))
        info["o"].append(np.tile(origins, S))
        info["k"].append(np.full(S * nO, k))
        info["t"].append(np.tile(t, S))
    info = {key: np.concatenate(v) for key, v in info.items()}
    return np.concatenate(Xs), np.concatenate(ys), np.concatenate(sos), info
