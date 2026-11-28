"""The nightly run (00:00, after stores close): check the day's data, keep the model honest,
forecast, plan every lot, write tomorrow's recommendations."""
from __future__ import annotations

import shutil
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pandas as pd

from . import actions
from .features import build_panel
from .forecast import Forecaster, train
from .io import DAY, as_of, read_json, write_json
from .mlops import Monitor, bias_factors, expected_abs_error, gate, output_sanity, psi
from .planner import LotPlanner, PlanConfig, plan_store_product
from .registry import Registry
from .response import fit_elasticity
from .validate import Quarantine, validate_day

REASONS = {
    "SELLS_IN_TIME": "At full price, {full:.1f} of {qty} units are expected to sell in the {T} selling day(s) left.",
    "WAIT_THEN_DISCOUNT": "No discount tomorrow: {full:.1f} of {qty} units are expected to sell at full price; "
                          "the plan steps in later only if sales lag.",
    "SURPLUS_BEFORE_EXPIRY": "At full price, {full:.1f} of {qty} units are expected to sell before expiry. "
                             "With this plan, {plan:.1f}.",
    "FINAL_DAY_CLEARANCE": "Last selling day: {pct}% off clears more stock. It is below cost, but the cost "
                           "is already paid and the alternative is the bin.",
    "EXPIRED": "Expired {ago} day(s) ago. Withdraw it and record the disposal.",
    "NO_EXPIRY_DATE": "No expiry date recorded. Check the label before any price change{est}.",
    "INVALID_DATA": "Stock value missing or impossible. Check the lot before any price change.",
}


@dataclass
class Context:
    settings: dict
    out: Path
    registry: Registry
    quarantine: Quarantine
    monitor: Monitor


def make_context(settings: dict, fresh: bool = False) -> Context:
    out = Path(settings["out_dir"])
    if fresh:
        for sub in ("registry", "monitor", "runs"):
            shutil.rmtree(out / sub, ignore_errors=True)
        (out / "quarantine.json").unlink(missing_ok=True)
    return Context(settings, out, Registry(out / "registry"), Quarantine(out / "quarantine.json"),
                   Monitor(out / "monitor"))


def _confidence(rec: dict) -> str:
    e = rec.get("expected")
    if not e or rec["quantity"] == 0:
        return "low"
    width = (e["units_sold_p90"] - e["units_sold_p10"]) / rec["quantity"]
    return "high" if width <= 0.25 else "medium" if width <= 0.5 else "low"


def run_night(day, tables: dict, ctx: Context, faults_tonight=(), publish: bool = False,
              force_retrain: bool = False, log=print) -> dict:
    s = ctx.settings
    D = pd.Timestamp(day)
    ds = str(D.date())
    biz = D + DAY
    db = as_of(tables, D)
    events: list[str] = []

    # 1. data checks at the door
    report = validate_day(db, D, s)
    for store, r in report["stores"].items():
        if r["status"] == "fail":
            ctx.quarantine.add(D, store, [i["check"] for i in r["issues"] if i["severity"] == "fail"])
            events.append(f"quarantined {store}: " + ", ".join(i["check"] for i in r["issues"] if i["severity"] == "fail"))
        elif r["status"] == "missing":
            events.append(f"{store} batch missing: planned from its last good data")
    degraded = {st for st, r in report["stores"].items() if r["status"] in ("fail", "missing")}
    inputs_ok = not degraded

    p = build_panel(db, D, quarantine_pairs=ctx.quarantine.pairs())
    di = p.idx(D)
    reg = ctx.registry

    # 2. first night: train and promote a first model
    trained_tonight = False
    if reg.champion_version is None:
        fc = train(p, di, s, note="bootstrap")
        v = reg.register(fc, ds)
        reg.promote(v, "first model", ds)
        events.append(f"trained and promoted v{v} (first model)")
        trained_tonight = True

    # 3. score last night's forecasts against today's sales; roll back if the champion keeps failing
    champ = reg.champion()
    live = ctx.monitor.score(D, p)
    due, why = ctx.monitor.rollback_due(champ, s)
    if due and inputs_ok:
        try:
            to = reg.rollback(why, ds)
            events.append(f"AUTO ROLLBACK v{champ.version} -> v{to}: {why}")
            champ = reg.champion()
        except RuntimeError:
            events.append(f"ALERT: rollback due but no previous version to return to ({why})")

    # 4. weekly retrain behind the quality gate
    if (D.day_of_week == s["retrain_weekday"] or force_retrain) and not trained_tonight:
        ch = train(p, di, s, note="weekly retrain")
        g = gate(ch, champ, p, s)
        v = reg.register(ch, ds)
        if g["promote"]:
            reg.promote(v, "; ".join(g["reasons"]), ds)
            events.append(f"retrained v{v}: PROMOTED ({'; '.join(g['reasons'])})")
        else:
            reg.reject(v, "; ".join(g["reasons"]), ds)
            events.append(f"retrained v{v}: REJECTED ({'; '.join(g['reasons'])})")
        champ = reg.champion()

    # demo only: a faulty model is deployed without going through the gate
    for f in faults_tonight:
        if f["kind"] == "bad_model":
            bad = Forecaster(champ.booster, {**champ.meta, "scale": 1.8,
                                             "note": "INJECTED FAULT: forecasts 1.8x too high, gate bypassed"})
            v = reg.register(bad, ds)
            reg.promote(v, "forced deploy without the gate (fault injection)", ds)
            events.append(f"FAULT INJECTED: v{v} deployed without the gate")
            champ = reg.champion()

    # 5. discount response, forecast, daily bias correction
    resp = fit_elasticity(db["sales"], s["response"]["reference_discount"])
    eps = s["response"]["elasticity"] or resp["elasticity"]
    H = s["horizon_days"]
    fresh = np.nonzero(p.is_fresh)[0]
    mu = champ.predict_paths(p, di, H, fresh)
    bias = bias_factors(champ, p, di, fresh, s)
    mu = mu * bias[:, None]
    keys = [p.keys[i] for i in fresh]
    every = np.arange(len(p.keys))                  # monitor every series, not just fresh
    mu1 = champ.predict_paths(p, di, 1, every)[:, 0]
    ctx.monitor.record_forecasts(D, p.keys, mu1, champ.version, expected_abs_error(champ, mu1))
    mu_by_key = dict(zip(keys, mu))

    # 6. lots to plan (degraded stores: last good day's lots)
    lots_all = db["lots"]
    lots = lots_all[(lots_all["date"] == D) & ~lots_all["store_id"].isin(degraded)]
    for st in degraded:
        prev = lots_all[(lots_all["store_id"] == st) & (lots_all["date"] < D)]
        good_days = [d for d in sorted(prev["date"].unique(), reverse=True) if not ctx.quarantine.contains(d, st)]
        if good_days:
            lots = pd.concat([lots, prev[prev["date"] == good_days[0]]])
    products = db["products"].set_index("sku")
    planner = LotPlanner(champ.pmf_full, PlanConfig(np.array(s["discount_ladder"]), eps,
                                                    s["floor_policy"], s["disposal_cost_per_unit_mad"]))
    recs = []
    for (st, sku), g in lots.groupby(["store_id", "sku"]):
        price = float(products.loc[sku, "list_price_mad"])
        cost = float(g["cost_mad"].iloc[0]) if g["cost_mad"].iloc[0] > 0 else float(products.loc[sku, "unit_cost_mad"])
        m = mu_by_key.get((st, sku), np.zeros(H))
        for r in plan_store_product(planner, g, m, D, price, cost, detail=True):
            r.update({"store_id": st, "sku": sku, "product_name": products.loc[sku, "name"],
                      "unit_price_mad": price, "unit_cost_mad": cost, "degraded": st in degraded})
            recs.append(r)

    # 7. reasons and display fields
    for r in recs:
        exp = r["expiry_date"]
        r["days_left"] = None if pd.isna(exp) else int((exp - biz).days)
        r["expiry_date"] = None if pd.isna(exp) else str(exp.date())
        code = r.get("reason_code")
        if r["action"] in ("discount", "keep"):
            future = any(d["discount_pct"] > 0 for d in r["plan"][1:])
            if r["action"] == "keep":
                code = "WAIT_THEN_DISCOUNT" if future else "SELLS_IN_TIME"
            elif r["selling_days"] == 1 and r["new_price_mad"] < r["unit_cost_mad"]:
                code = "FINAL_DAY_CLEARANCE"
            else:
                code = "SURPLUS_BEFORE_EXPIRY"
            r["reason_params"] = {"expected_sales_full_price": r["expected_sales_full_price"],
                                  "expected_sales_with_plan": r["expected"]["units_sold"], "quantity": r["quantity"]}
            r["reason"] = REASONS[code].format(full=r["expected_sales_full_price"], qty=r["quantity"],
                                               T=r["selling_days"], plan=r["expected"]["units_sold"],
                                               pct=r["discount_pct"])
        elif code == "EXPIRED":
            r["reason"] = REASONS[code].format(ago=-r["days_left"])
        elif code == "NO_EXPIRY_DATE":
            shelf = int(products.loc[r["sku"], "shelf_life_days"])
            r["reason"] = REASONS[code].format(est=f" (estimated from shelf life: around {(D + pd.Timedelta(days=shelf)).date()}, indicative only)")
        else:
            r["reason"] = REASONS[code]
        r["reason_code"] = code
        r["confidence"] = "low" if r.get("degraded") else _confidence(r)
        r.setdefault("transfer", None)
        r.setdefault("plan", [])
        r.setdefault("scenarios", [])
        for k in ("discount_index", "current_pct", "expected_sales_full_price"):
            r.pop(k, None)
        if r["plan"]:
            for i, d in enumerate(r["plan"]):
                d["date"] = str((D + pd.Timedelta(days=i + 1)).date())

    # 8. transfers and restock advice
    stock = (lots[lots["expiry_date"] >= D + 2 * DAY].groupby(["store_id", "sku"])["quantity"].sum().to_dict())
    n_transfers = actions.suggest_transfers(recs, mu_by_key, stock, db["stores"],
                                            products["list_price_mad"].to_dict(), s)
    restock = actions.restock_advice(db["sales"], D, recs, db["products"], s)

    # 9. summaries, monitoring, outputs
    stores_summary = []
    for st in sorted(db["stores"]["store_id"]):
        rr = [r for r in recs if r["store_id"] == st]
        priced = [r for r in rr if "expected" in r]
        stores_summary.append({
            "store_id": st, "lots_on_shelf": len(rr),
            "lots_needing_action": sum(r["action"] != "keep" for r in rr),
            "discounts": sum(r["action"] == "discount" for r in rr),
            "withdrawals": sum(r["action"] == "withdraw" for r in rr),
            "checks": sum(r["action"] == "check" for r in rr),
            "expected_waste_units_no_action": sum(r["scenarios"][0]["units_left"] for r in priced),
            "expected_waste_units_with_plan": sum(r["expected"]["units_left"] for r in priced),
            "expected_waste_cost_no_action_mad": sum(r["scenarios"][0]["waste_cost_mad"] for r in priced),
            "expected_waste_cost_with_plan_mad": sum(r["expected"]["waste_cost_mad"] for r in priced),
            "expected_profit_no_action_mad": sum(r["scenarios"][0]["profit_vs_cost_mad"] for r in priced),
            "expected_profit_with_plan_mad": sum(r["expected"]["profit_vs_cost_mad"] for r in priced),
            "expected_revenue_mad": sum(r["expected"]["revenue_mad"] for r in priced),
            "expected_gain_vs_no_discount_mad": sum(r["expected"]["gain_vs_no_discount_mad"] for r in priced),
            "already_expired_cost_mad": sum(r["quantity"] * r["unit_cost_mad"] for r in rr if r["action"] == "withdraw"),
            "degraded": st in degraded})
    totals = {k: sum(x[k] for x in stores_summary) for k in stores_summary[0] if k not in ("store_id", "degraded")}

    run_dir = ctx.out / "runs" / ds
    past = [read_json(d / "night.json") for d in sorted((ctx.out / "runs").glob("*")) if d.name < ds and (d / "night.json").exists()]
    sanity = output_sanity(recs, s, [x["sanity"] for x in past if x and "sanity" in x])
    recent = p.y[p.is_fresh, max(0, di - 6): di + 1]
    drift = psi(champ.meta["drift_reference_quantiles"], recent.ravel())
    run = {"run_id": f"{biz.date()}#v{champ.version}", "business_date": str(biz.date()), "data_through": ds,
           "status": "degraded" if degraded else "ok",
           "model": {"name": "dlcguard-demand", "version": champ.version, "trained_through": champ.meta["trained_through"]},
           "response_curve": {"type": "constant_elasticity", "elasticity": eps, "lift_at_20pct": resp["lift"],
                              "measured_up_to_pct": resp["measured_up_to_pct"],
                              "note": "Response above 20% is assumed (history only has 0% and 20%)"},
           "floor_policy": s["floor_policy"], "degraded_stores": sorted(degraded), "warnings": sanity["flags"]}
    order = {"withdraw": 0, "discount": 1, "check": 2, "keep": 3}
    recs.sort(key=lambda r: (order[r["action"]], -(r["expected"]["waste_cost_mad"] if "expected" in r else r["quantity"] * r["unit_cost_mad"])))
    recommendations = {"run": run, "summary": totals, "stores": stores_summary, "lots": recs,
                       "forecast_daily": {f"{k[0]}|{k[1]}": [{"date": str((D + pd.Timedelta(days=i + 1)).date()),
                                                              "mean": float(v[i])} for i in range(H)]
                                          for k, v in mu_by_key.items()},
                       "restock": restock}
    h = champ.meta["holdout"]
    status = {"business_date": str(biz.date()), "champion": champ.version, "trained_through": champ.meta["trained_through"],
              "note": champ.meta.get("note", ""), "holdout": {k: h[k] for k in ("origin", "days", "mae_demand",
                                                                                "mae_demand_fresh", "mae_sales")},
              "live_error_last_night": live, "drift_psi_sales": drift,
              "drift_alert": drift > s["monitoring"]["psi_alert"],
              "bias_factor_range": [float(bias.min()), float(bias.max())],
              "events": reg.events()[-10:], "versions": reg.state["versions"]}
    write_json(run_dir / "recommendations.json", recommendations)
    write_json(run_dir / "data_quality.json", report)
    write_json(run_dir / "model_status.json", status)
    night = {"date": ds, "validation": report["summary"], "degraded": sorted(degraded), "champion": champ.version,
             "events": events, "live_mae_demand": live["mae_demand"] if live else None,
             "live_error_ratio": live["error_ratio"] if live else None,
             "sanity": sanity, "drift_psi": drift, "transfers": n_transfers, "restock_items": len(restock),
             "totals": totals}
    write_json(run_dir / "night.json", night)
    if publish:
        for name, obj in (("recommendations.json", recommendations), ("model_status.json", status),
                          ("data_quality.json", report)):
            write_json(Path(s["app_data_dir"]) / name, obj, compact=True)
    mae = f"{live['mae_demand']:.2f} ({live['error_ratio']:.2f}x expected)" if live else "  — "
    log(f"{ds}  v{champ.version}  lots {len(recs):>3}  discounts {totals['discounts']:>3}  "
        f"waste {totals['expected_waste_units_no_action']:6.1f} -> {totals['expected_waste_units_with_plan']:5.1f} u  "
        f"live MAE {mae}  " + " | ".join(events))
    return night
