"""Demand forecaster: LightGBM with a Poisson objective, one model for all stores,
products and horizons (1 to 20 days ahead, direct multi-horizon).

`train()` is honest by construction: it first trains on data before a 14-day holdout and
scores that holdout (those are the numbers reported and used by the quality gate), then
refits on everything with the number of trees the holdout chose.

The planner needs a full distribution of daily demand, not just the mean. It is taken
from the holdout itself: the spread of actual / predicted, per demand level. That handles
both over- and under-dispersed demand without assuming a distribution.
"""
from __future__ import annotations

from datetime import datetime, timezone

import lightgbm as lgb
import numpy as np

from .features import CATEGORICAL, FEATURES, Panel, design

LAG_FEATURES = ["y_0", "y_1", "y_6", "mean7", "mean14", "mean28", "same_dow4", "trend",
                "stockout_rate28"]


def feature_columns(settings: dict) -> list[str]:
    use_lags = settings["forecast"].get("lag_features", True)
    return [f for f in FEATURES if use_lags or f not in LAG_FEATURES]

RATIO_BINS = [0.0, 2.0, 5.0, 10.0, np.inf]
QUANTILES = np.linspace(0.0025, 0.9975, 200)


class Forecaster:
    def __init__(self, booster: lgb.Booster, meta: dict):
        self.booster, self.meta = booster, meta
        self._pmf_cache: dict = {}

    @property
    def version(self):
        return self.meta.get("version")

    @property
    def cols(self) -> list[int]:
        return [FEATURES.index(f) for f in self.meta["features"]]

    def predict(self, X: np.ndarray) -> np.ndarray:
        """X has every column of features.FEATURES; the model uses its own subset."""
        return np.maximum(self.booster.predict(X[:, self.cols]), 0.0) * float(self.meta.get("scale", 1.0))

    def predict_paths(self, p: Panel, origin: int, horizon: int, series) -> np.ndarray:
        """Expected daily demand at full price for days origin+1 .. origin+horizon."""
        X, _, _, info = design(p, [origin], range(1, horizon + 1), series=series, full_price=True)
        mu = self.predict(X)
        out = np.zeros((len(series), horizon))
        pos = {s: i for i, s in enumerate(series)}
        out[[pos[s] for s in info["s"]], info["k"] - 1] = mu
        return out

    def pmf_full(self, m: float) -> np.ndarray:
        """P(daily demand = k) for k = 0..K when the expected demand is m."""
        key = round(float(m), 2)
        if key not in self._pmf_cache:
            q = self._quantiles_for(key)
            vals = np.rint(key * q).astype(int)
            self._pmf_cache[key] = np.bincount(np.maximum(vals, 0)) / len(vals)
        return self._pmf_cache[key]

    def _quantiles_for(self, m: float) -> np.ndarray:
        for b in self.meta["ratio_bins"]:
            if b["lo"] <= m < (b["hi"] if b["hi"] is not None else np.inf):
                return np.asarray(b["q"])
        return np.asarray(self.meta["ratio_bins"][-1]["q"])


def _params(settings: dict) -> dict:
    f = settings["forecast"]
    return {"objective": "poisson", "metric": "l1", "learning_rate": f["learning_rate"],
            "num_leaves": f["num_leaves"], "min_data_in_leaf": f["min_data_in_leaf"],
            "feature_fraction": f["feature_fraction"], "bagging_fraction": 0.9, "bagging_freq": 1,
            "lambda_l2": 1.0, "seed": f["seed"], "deterministic": True, "force_row_wise": True,
            "verbose": -1}


def _metrics(p: Panel, info: dict, y: np.ndarray, mu: np.ndarray, so: np.ndarray) -> dict:
    """`mae_demand` is the main metric: days that did not sell out, where sales = demand.
    On sell-out days sales are capped by stock, which rewards under-forecasting (even a
    forecast that knows the true demand formula scores worse there than a raw average)."""
    err = np.abs(mu - y)
    d = ~so
    fresh = p.is_fresh[info["s"]]
    stores = np.array([p.keys[s][0] for s in info["s"]])
    by_store = {st: float(err[d & fresh & (stores == st)].mean()) for st in sorted(set(stores[fresh]))}
    by_h = {int(k): float(err[d & (info["k"] == k)].mean()) for k in sorted(set(info["k"]))}
    return {"mae_demand": float(err[d].mean()), "mae_demand_fresh": float(err[d & fresh].mean()),
            "mae_sales": float(err.mean()), "mae_sales_fresh": float(err[fresh].mean()),
            "mae_demand_fresh_by_store": by_store, "mae_demand_by_horizon": by_h,
            "rows": int(len(y)), "rows_demand": int(d.sum())}


def evaluate(fc: Forecaster, p: Panel, origin: int, horizons, upto: int | None = None) -> dict:
    """Frozen-origin score: forecast every series from `origin`, compare with actual sales
    (stock-out days included, like the baselines)."""
    upto = p.T - 1 if upto is None else upto
    X, y, so, info = design(p, [origin], horizons)
    keep = (info["t"] <= upto) & ~np.isnan(y)
    info = {k: v[keep] for k, v in info.items()}
    return _metrics(p, info, y[keep], fc.predict(X[keep]), so[keep])


def train(p: Panel, last: int, settings: dict, refit: bool = True, note: str = "") -> Forecaster:
    f, H = settings["forecast"], settings["horizon_days"]
    hold = f["holdout_days"]
    first_origin = f["min_history_days"] - 1
    split = last - hold
    params = _params(settings)
    names = feature_columns(settings)
    cols = [FEATURES.index(f) for f in names]
    cat = [names.index(c) for c in CATEGORICAL if c in names]

    X, y, so, info = design(p, np.arange(first_origin, split), range(1, H + 1))
    keep = (info["t"] <= split) & ~np.isnan(y) & ~so
    Xv, yv, sov, iv = design(p, [split], range(1, hold + 1))
    vkeep = (iv["t"] <= last) & ~np.isnan(yv)
    es = vkeep & ~sov

    dtr = lgb.Dataset(X[keep][:, cols], y[keep], categorical_feature=cat, free_raw_data=True)
    dva = lgb.Dataset(Xv[es][:, cols], yv[es], categorical_feature=cat, reference=dtr)
    booster = lgb.train(params, dtr, num_boost_round=f["num_boost_round"], valid_sets=[dva],
                        callbacks=[lgb.early_stopping(f["early_stopping_rounds"], verbose=False)])
    best = booster.best_iteration or f["num_boost_round"]
    mu_v = np.maximum(booster.predict(Xv[vkeep][:, cols], num_iteration=best), 0.0)
    iv_k = {k: v[vkeep] for k, v in iv.items()}
    holdout = _metrics(p, iv_k, yv[vkeep], mu_v, sov[vkeep])

    # demand spread around the forecast, from the holdout (honest), per demand level
    clean = ~sov[vkeep] & (mu_v >= 0.3)
    ratio = yv[vkeep][clean] / mu_v[clean]
    lvl = mu_v[clean]
    bins = []
    for lo, hi in zip(RATIO_BINS[:-1], RATIO_BINS[1:]):
        r = ratio[(lvl >= lo) & (lvl < hi)]
        r = r if len(r) >= 200 else ratio
        bins.append({"lo": lo, "hi": None if np.isinf(hi) else hi,
                     "q": np.quantile(r, QUANTILES).round(4).tolist(), "n": int(len(r))})

    fresh_hist = p.y[p.is_fresh, : split + 1]
    drift_ref = np.nanquantile(fresh_hist, np.linspace(0.1, 0.9, 9)).tolist()

    holdout_booster = booster
    rows_final = int(keep.sum())
    if refit:
        Xa, ya, soa, ia = design(p, np.arange(first_origin, last), range(1, H + 1))
        ka = (ia["t"] <= last) & ~np.isnan(ya) & ~soa
        rows_final = int(ka.sum())
        booster = lgb.train(params, lgb.Dataset(Xa[ka][:, cols], ya[ka], categorical_feature=cat),
                            num_boost_round=int(best * 1.1) + 1)

    meta = {
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "trained_through": str(p.date_of(last).date()),
        "holdout": {"origin": str(p.date_of(split).date()), "days": hold, **holdout},
        "best_iteration": int(best), "train_rows": rows_final, "refit": refit,
        "features": names, "params": params, "ratio_bins": bins,
        "drift_reference_quantiles": drift_ref, "scale": 1.0, "note": note,
    }
    fc = Forecaster(booster, meta)
    fc.holdout_model = Forecaster(holdout_booster, {**meta, "note": "holdout model (trained before the holdout)"})
    return fc
