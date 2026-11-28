"""dlcguard command line. Run `uv run dlcguard --help` from model/."""
from __future__ import annotations

import argparse
import copy
import time

import numpy as np
import pandas as pd

from .config import load_settings
from .io import apply_data_faults, load_tables, parse_fault, read_json, write_json

DEMO_FAULTS = ["price_x100:S3:2026-11-10", "duplicate:S2:2026-11-12", "missing:S4:2026-11-13",
               "bad_model:2026-11-16"]


def _ctx(s, fresh=False):
    from .nightly import make_context
    return make_context(s, fresh=fresh)


def cmd_backtest(s, a):
    from .baselines import evaluate_baselines
    from .features import build_panel
    from .forecast import evaluate, train
    t = load_tables(s["data_dir"])
    p = build_panel(t, t["sales"]["date"].max())
    cut = p.idx(a.cut)
    res = {"split": {"train_before": a.cut, "test_from": a.cut, "test_to": str(p.dates[-1].date()),
                     "note": "frozen origin: every test day forecast from the last training day"}}
    res["baselines"] = evaluate_baselines(p, cut)
    for name, lags in (("lightgbm", s["forecast"]["lag_features"]), ("lightgbm_other_lag_setting", not s["forecast"]["lag_features"])):
        s2 = copy.deepcopy(s)
        s2["forecast"]["lag_features"] = lags
        fc = train(p, cut - 1, s2)
        e = evaluate(fc, p, cut - 1, range(1, p.T - cut + 1))
        res[name] = {"lag_features": lags, "best_iteration": fc.meta["best_iteration"],
                     **{k: e[k] for k in ("mae_demand", "mae_demand_fresh", "mae_sales", "mae_sales_fresh",
                                          "mae_demand_by_horizon", "mae_demand_fresh_by_store")}}
    # rolling origins: retrain at each origin, score the next 14 days
    roll = []
    for o in a.rolling:
        oi = p.idx(o)
        fc = train(p, oi, s)
        e = evaluate(fc, p, oi, range(1, 15))
        b = evaluate_baselines(_cut_panel(p, oi + 15), oi + 1)
        roll.append({"origin": o, "lightgbm_mae_demand": e["mae_demand"],
                     "baseline_mae_demand": b["mean_x_weekday_x_promo"]["mae_demand"],
                     "oracle_mae_demand": b["oracle_true_formula"]["mae_demand"]})
    res["rolling_origin"] = roll
    path = write_json(s["results_dir"] / "backtest.json", res)
    print(f"{'method':<34}{'demand days':>12}{'all days':>10}")
    rows = [(k, v) for k, v in res["baselines"].items() if not k.startswith("_")]
    rows += [("lightgbm (lags " + ("on" if res[k]["lag_features"] else "off") + ")", res[k])
             for k in ("lightgbm", "lightgbm_other_lag_setting")]
    for k, v in rows:
        print(f"{k:<34}{v['mae_demand']:>12.3f}{v['mae_sales']:>10.3f}")
    for r in roll:
        print(f"rolling origin {r['origin']}: lightgbm {r['lightgbm_mae_demand']:.3f}  "
              f"no-ML {r['baseline_mae_demand']:.3f}  oracle {r['oracle_mae_demand']:.3f}")
    print(f"-> {path}")


def _cut_panel(p, upto):
    import dataclasses
    q = dataclasses.replace(p, y=p.y[:, :upto], stockout=p.stockout[:, :upto], promo=p.promo[:, :upto],
                            price_ratio=p.price_ratio[:, :upto], dates=p.dates[:upto], _origin={})
    return q


def cmd_train(s, a):
    from .features import build_panel
    from .forecast import train
    t = load_tables(s["data_dir"])
    day = pd.Timestamp(a.date) if a.date else t["sales"]["date"].max()
    ctx = _ctx(s)
    p = build_panel(t, day, quarantine_pairs=ctx.quarantine.pairs())
    fc = train(p, p.idx(day), s, note=a.note)
    v = ctx.registry.register(fc, str(day.date()))
    print(f"registered v{v}: holdout demand MAE {fc.meta['holdout']['mae_demand']:.3f}")
    if a.promote:
        ctx.registry.promote(v, "manual promote", str(day.date()))
        print(f"v{v} is now champion")


def cmd_nightly(s, a):
    from .nightly import run_night
    t = load_tables(s["data_dir"])
    run_night(a.date, t, _ctx(s), publish=a.publish, force_retrain=a.retrain)


def cmd_replay(s, a):
    from .nightly import run_night
    faults = [parse_fault(f) for f in (DEMO_FAULTS if a.demo_faults else []) + (a.inject or [])]
    t = apply_data_faults(load_tables(s["data_dir"]), faults)
    ctx = _ctx(s, fresh=not a.keep_state)
    nights = []
    t0 = time.time()
    for day in pd.date_range(a.start, a.end):
        tonight = [f for f in faults if f["kind"] == "bad_model" and f["date"] == day]
        nights.append(run_night(day, t, ctx, faults_tonight=tonight, publish=(a.publish and day == pd.Timestamp(a.end))))
    write_json(s["results_dir"] / "replay_summary.json",
               {"start": a.start, "end": a.end, "faults": [{**f, "date": str(f["date"].date())} for f in faults],
                "nights": nights, "registry_events": ctx.registry.events(), "quarantine": ctx.quarantine.items,
                "seconds": round(time.time() - t0, 1)})
    print(f"replayed {len(nights)} nights in {time.time() - t0:.0f}s -> {s['results_dir'] / 'replay_summary.json'}")


def cmd_simulate(s, a):
    from .features import build_panel
    from .forecast import train
    from .response import fit_elasticity
    from .simulate import NoDiscount, PlannerPolicy, V0Rule, run_policy
    t = load_tables(s["data_dir"])
    start = pd.Timestamp(a.start)
    hist = t["sales"][t["sales"]["date"] < start]
    p = build_panel(t, start - pd.Timedelta(days=1))
    fc = train(p, p.idx(start - pd.Timedelta(days=1)), s, note="simulation model (trained before the simulated period)")
    eps = s["response"]["elasticity"] or fit_elasticity(hist)["elasticity"]
    runs = []
    t0 = time.time()
    for seed in a.seeds:
        plan = [(NoDiscount(), eps)]
        for e_true in a.eps_true:
            plan.append((V0Rule(), e_true))
            plan.append((PlannerPolicy(fc, s, eps, "final_day_clearance", "planner_final_day_clearance"), e_true))
            if abs(e_true - eps) < 0.05 or abs(e_true - 2.0) < 1e-9:
                plan.append((PlannerPolicy(fc, s, eps, "strict", "planner_strict_floor"), e_true))
                plan.append((PlannerPolicy(fc, s, eps, "none", "planner_no_floor"), e_true))
        for pol, e_true in plan:
            r = run_policy(t, pol, start, a.days, e_true, seed)
            r["seed"] = seed
            runs.append(r)
            print(f"seed {seed}  e_true {e_true:.2f}  {r['policy']:<30} profit {r['profit']:>10,.0f}  "
                  f"waste {r['waste_units']:>4} u / {r['waste_cost']:>7,.0f} MAD  ({time.time() - t0:.0f}s)")
    df = pd.DataFrame(runs)
    base = df[df["policy"] == "no_discount"].set_index("seed")["profit"]
    v0 = df[df["policy"] == "v0_rule"].set_index(["seed", "eps_true"])["profit"]
    df["saved_vs_no_discount_mad"] = df["profit"] - df["seed"].map(base)
    df["saved_vs_v0_mad"] = [r.profit - v0.get((r.seed, r.eps_true), np.nan) for r in df.itertuples()]
    summary = (df.groupby(["policy", "eps_true"])
                 .agg(profit=("profit", "mean"), revenue=("revenue", "mean"), waste_units=("waste_units", "mean"),
                      waste_cost_mad=("waste_cost", "mean"), below_cost_units=("below_cost_units", "mean"),
                      discounted_units=("discounted_units", "mean"),
                      saved_vs_no_discount_mad=("saved_vs_no_discount_mad", "mean"),
                      saved_vs_no_discount_min=("saved_vs_no_discount_mad", "min"),
                      saved_vs_v0_mad=("saved_vs_v0_mad", "mean"))
                 .reset_index().sort_values(["eps_true", "profit"], ascending=[True, False]))
    summary["policy"] = [pol if pol == "no_discount" else f"{pol} (e_true {e:.1f})"
                         for pol, e in zip(summary["policy"], summary["eps_true"])]
    out = {"start": a.start, "days": a.days, "seeds": a.seeds, "planner_assumed_elasticity": eps,
           "stores": 6, "fresh_products": 10, "runs": runs,
           "summary": summary.drop(columns=["eps_true"]).to_dict("records")}
    write_json(s["results_dir"] / "simulation.json", out)
    summary.drop(columns=["eps_true"]).round(1).to_csv(s["results_dir"] / "simulation.csv", index=False)
    print(summary.drop(columns=["eps_true"]).round(0).to_string(index=False))


def cmd_rollback(s, a):
    ctx = _ctx(s)
    to = ctx.registry.rollback("manual rollback", str(pd.Timestamp.now().date()), to=a.to)
    print(f"champion is now v{to}")


def cmd_promote(s, a):
    ctx = _ctx(s)
    ctx.registry.promote(a.version, "manual promote", str(pd.Timestamp.now().date()))
    print(f"champion is now v{a.version}")


def cmd_status(s, a):
    ctx = _ctx(s)
    st = ctx.registry.state
    print(f"champion: v{st['champion']}")
    for v, m in st["versions"].items():
        print(f"  v{v:<3} {m['status']:<12} trained through {m['trained_through']}  "
              f"holdout demand MAE {m['holdout_mae_demand'] or 0:.3f}  {m['note']}")
    for e in ctx.registry.events()[-8:]:
        print(f"  {e['business_date']}  {e['event']:<8} v{e['version']}  {e['reason']}")


def cmd_report(s, a):
    from .report import weekly_report, write_report
    ctx = _ctx(s)
    runs = sorted((ctx.out / "runs").glob("*"))
    end = a.end or (runs[-1].name if runs else None)
    rep = weekly_report(ctx.out, s["results_dir"], end, a.days)
    path = write_report(rep, ctx.out, s["results_dir"])
    print(path.read_text())


def cmd_validate(s, a):
    from .validate import validate_day
    faults = [parse_fault(f) for f in (a.inject or [])]
    t = apply_data_faults(load_tables(s["data_dir"]), faults)
    r = validate_day(t, pd.Timestamp(a.date), s)
    for st, v in r["stores"].items():
        print(f"{st}: {v['status']}" + "".join(f"\n   {i['severity']:<4} {i['check']}: {i['detail']}" for i in v["issues"]))


def main(argv=None):
    ap = argparse.ArgumentParser(prog="dlcguard", description="DLC Guard model pipeline")
    ap.add_argument("--settings", help="path to settings.yaml")
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("backtest", help="forecaster vs baselines on a time-based split")
    b.add_argument("--cut", default="2026-11-05")
    b.add_argument("--rolling", nargs="*", default=["2026-10-17", "2026-10-24", "2026-10-31", "2026-11-07"])
    tr = sub.add_parser("train", help="train a model on data up to a date and register it")
    tr.add_argument("--date"); tr.add_argument("--promote", action="store_true"); tr.add_argument("--note", default="manual")
    n = sub.add_parser("nightly", help="the 00:00 run for one closed day")
    n.add_argument("--date", required=True); n.add_argument("--publish", action="store_true")
    n.add_argument("--retrain", action="store_true")
    r = sub.add_parser("replay", help="run the nightly job over a date range (fresh state)")
    r.add_argument("--start", default="2026-11-08"); r.add_argument("--end", default="2026-11-21")
    r.add_argument("--demo-faults", action="store_true", help="inject the demo faults: " + ", ".join(DEMO_FAULTS))
    r.add_argument("--inject", nargs="*"); r.add_argument("--publish", action="store_true")
    r.add_argument("--keep-state", action="store_true")
    si = sub.add_parser("simulate", help="money saved per policy in a simulated world")
    si.add_argument("--start", default="2026-11-08"); si.add_argument("--days", type=int, default=28)
    si.add_argument("--seeds", type=int, nargs="*", default=[11, 12, 13])
    si.add_argument("--eps-true", type=float, nargs="*", default=[1.5, 2.0, 2.5])
    rb = sub.add_parser("rollback", help="move the champion pointer back"); rb.add_argument("--to", type=int)
    pr = sub.add_parser("promote", help="make a version champion"); pr.add_argument("version", type=int)
    sub.add_parser("status", help="registry state")
    rp = sub.add_parser("report", help="weekly report"); rp.add_argument("--end"); rp.add_argument("--days", type=int, default=7)
    v = sub.add_parser("validate", help="check one day's batches"); v.add_argument("--date", required=True)
    v.add_argument("--inject", nargs="*")
    a = ap.parse_args(argv)
    s = load_settings(a.settings)
    globals()[f"cmd_{a.cmd}"](s, a)


if __name__ == "__main__":
    main()
