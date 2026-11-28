"""Keeping the model honest: quality gate, daily bias correction, live monitoring,
automatic rollback trigger, drift and output sanity checks."""
from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd

from .features import Panel, design
from .forecast import Forecaster, evaluate
from .io import read_json, write_json


# ------------------------------------------------------------------------ quality gate
def gate(challenger: Forecaster, champion: Forecaster | None, p: Panel, settings: dict) -> dict:
    """Fair comparison: both models forecast from the same day, on days neither was trained
    on. The challenger is represented by its holdout model (same code and settings, trained
    before the holdout); the champion by itself. Promote only if demand MAE is no worse
    and no store degrades by more than the allowed margin."""
    if champion is None:
        return {"promote": True, "reasons": ["no champion yet"], "challenger": challenger.meta["holdout"], "champion": None}
    last = p.idx(challenger.meta["trained_through"])
    origin = max(p.idx(champion.meta["trained_through"]), p.idx(challenger.meta["holdout"]["origin"]))
    n = last - origin
    if n < 3:
        return {"promote": False, "reasons": [f"only {n} day(s) unseen by both models: keep the champion"],
                "challenger": None, "champion": None}
    days = range(1, n + 1)
    ch = evaluate(getattr(challenger, "holdout_model", challenger), p, origin, days)
    cp = evaluate(champion, p, origin, days)
    g = settings["gate"]
    reasons, ok = [], True
    if ch["mae_demand"] > cp["mae_demand"] * (1 + g["mae_tolerance"]):
        ok = False
        reasons.append(f"demand MAE {ch['mae_demand']:.3f} worse than champion {cp['mae_demand']:.3f}")
    worse = {s: (ch["mae_demand_fresh_by_store"][s] / v - 1)
             for s, v in cp["mae_demand_fresh_by_store"].items() if v > 0 and s in ch["mae_demand_fresh_by_store"]}
    bad = {s: r for s, r in worse.items() if r > g["max_store_degradation"]}
    if bad:
        ok = False
        reasons.append("stores degraded: " + ", ".join(f"{s} +{r:.0%}" for s, r in sorted(bad.items())))
    if ok:
        reasons.append(f"demand MAE {ch['mae_demand']:.3f} vs champion {cp['mae_demand']:.3f}; no store degraded")
    reasons.append(f"compared on {n} days unseen by both ({p.date_of(origin + 1).date()} to {p.date_of(last).date()})")
    return {"promote": ok, "reasons": reasons, "challenger": ch, "champion": cp}


# ------------------------------------------------------------------- bias correction
def bias_factors(fc: Forecaster, p: Panel, day: int, series, settings: dict) -> np.ndarray:
    """Per store/product multiplier from the last N days of 1-day-ahead errors, clipped and
    shrunk toward 1 when there are few days. The small daily 'adjust the weights' step."""
    b = settings["bias"]
    origins = np.arange(max(0, day - b["window_days"]), day)
    if len(origins) == 0:
        return np.ones(len(series))
    X, y, so, info = design(p, origins, [1], series=series)
    mu = fc.predict(X)
    ok = ~np.isnan(y) & ~so
    pos = {s: i for i, s in enumerate(series)}
    idx = np.array([pos[s] for s in info["s"]])
    sy = np.bincount(idx[ok], y[ok], len(series))
    sm = np.bincount(idx[ok], mu[ok], len(series))
    n = np.bincount(idx[ok], minlength=len(series))
    raw = np.where(sm > 0, sy / np.maximum(sm, 1e-9), 1.0)
    lo, hi = b["clip"]
    return 1 + n / (n + b["shrink_n0"]) * (np.clip(raw, lo, hi) - 1)


# ------------------------------------------------------------------------ monitoring
class Monitor:
    def __init__(self, root: Path):
        self.root = Path(root)
        self.errors_file = self.root / "live_errors.csv"

    def record_forecasts(self, day: pd.Timestamp, keys, mu_tomorrow: np.ndarray, version: int,
                         expected_abs_error: np.ndarray) -> None:
        """Store tomorrow's forecast for every series, with the absolute error the model itself
        expects for it (from its own demand distribution)."""
        df = pd.DataFrame({"store_id": [k[0] for k in keys], "sku": [k[1] for k in keys],
                           "target_date": str((day + pd.Timedelta(days=1)).date()),
                           "forecast": mu_tomorrow, "expected_abs_error": expected_abs_error,
                           "version": version})
        path = self.root / "forecasts" / f"{day.date()}.csv"
        path.parent.mkdir(parents=True, exist_ok=True)
        df.to_csv(path, index=False)

    def score(self, day: pd.Timestamp, p: Panel) -> dict | None:
        """Compare what was forecast last night for `day` with what actually sold.

        `error_ratio` = actual absolute error / the error the model expected for those exact
        products on that day. A calibrated model sits near 1.0 whatever the weekday or demand
        level; comparing raw MAE with an average would raise false alarms on busy days."""
        path = self.root / "forecasts" / f"{(day - pd.Timedelta(days=1)).date()}.csv"
        if not path.exists() or day > p.dates[-1]:
            return None
        f = pd.read_csv(path, dtype={"store_id": "string", "sku": "string"})
        si = p.series_index()
        t = p.idx(day)
        s = np.array([si[(a, b)] for a, b in zip(f["store_id"], f["sku"])])
        y, so = p.y[s, t], p.stockout[s, t]
        # like with like: the nightly forecast is a full-price forecast (what the planner needs),
        # so promo days and sell-out days are left out of the comparison
        ok = ~np.isnan(y) & ~so & (p.promo[s, t] == 0)
        if not ok.any():
            return None
        err = np.abs(f["forecast"].to_numpy() - y)[ok]
        expected = f["expected_abs_error"].to_numpy()[ok]
        fresh = p.is_fresh[s][ok]
        stores = np.array([p.keys[i][0] for i in s])[ok]
        res = {"date": str(day.date()), "version": int(f["version"].iloc[0]),
               "error_ratio": float(err.sum() / max(expected.sum(), 1e-9)),
               "mae_demand": float(err.mean()), "mae_demand_fresh": float(err[fresh].mean()),
               "rows": int(ok.sum()),
               "by_store": {st: float(err[fresh & (stores == st)].mean()) for st in sorted(set(stores[fresh]))}}
        line = pd.DataFrame([{k: v for k, v in res.items() if k != "by_store"}])
        line.to_csv(self.errors_file, mode="a", header=not self.errors_file.exists(), index=False)
        return res

    def history(self) -> pd.DataFrame:
        if not self.errors_file.exists():
            return pd.DataFrame(columns=["date", "version", "error_ratio", "mae_demand", "mae_demand_fresh", "rows"])
        return pd.read_csv(self.errors_file)

    def rollback_due(self, champion: Forecaster, settings: dict) -> tuple[bool, str]:
        r = settings["rollback"]
        h = self.history()
        h = h[h["version"] == champion.version].tail(r["consecutive_nights"])
        if len(h) < r["consecutive_nights"]:
            return False, ""
        if (h["error_ratio"] > r["error_ratio"]).all():
            return True, (f"live error {', '.join(f'{x:.2f}' for x in h['error_ratio'])}x what the model "
                          f"expects (limit {r['error_ratio']}x) for {len(h)} nights")
        return False, ""


def expected_abs_error(fc: Forecaster, mu: np.ndarray) -> np.ndarray:
    """E|demand - forecast| under the model's own demand distribution."""
    out = np.empty(len(mu))
    for i, m in enumerate(mu):
        pmf = fc.pmf_full(m)
        out[i] = float(pmf @ np.abs(np.arange(len(pmf)) - round(float(m), 2)))
    return out


def psi(reference_quantiles, sample) -> float:
    """Population stability index of `sample` against the training distribution (deciles)."""
    sample = np.asarray(sample, float)
    sample = sample[~np.isnan(sample)]
    if len(sample) == 0:
        return 0.0
    edges = np.unique(np.asarray(reference_quantiles, float))
    expected = np.diff(np.concatenate([[0.0], np.linspace(0.1, 0.9, 9)[: len(edges)], [1.0]]))
    counts = np.bincount(np.searchsorted(edges, sample, side="right"), minlength=len(edges) + 1)
    actual = counts / counts.sum()
    e, a = np.clip(expected, 1e-4, None), np.clip(actual, 1e-4, None)
    return float(np.sum((a - e) * np.log(a / e)))


def output_sanity(lots: list[dict], settings: dict, history: list[dict] | None = None) -> dict:
    priced = [r for r in lots if r["action"] in ("discount", "keep")]
    if not priced:
        return {"share_at_40_plus": 0.0, "mean_discount_pct": 0.0, "flags": []}
    pct = np.array([r["discount_pct"] for r in priced])
    share = float((pct >= 40).mean())
    out = {"share_at_40_plus": share, "mean_discount_pct": float(pct.mean()), "flags": []}
    if share > settings["monitoring"]["max_share_at_40_plus"]:
        out["flags"].append(f"{share:.0%} of lots at 40%+ discount")
    if history:
        prev = np.mean([h["mean_discount_pct"] for h in history[-7:]])
        if out["mean_discount_pct"] > prev + 15:
            out["flags"].append(f"average discount jumped from {prev:.1f}% to {out['mean_discount_pct']:.1f}%")
    return out
