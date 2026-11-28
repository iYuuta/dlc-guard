"""Weekly / monthly report: what the system did, what it was worth, what to adjust."""
from __future__ import annotations

from pathlib import Path

import pandas as pd

from .io import read_json, write_json


def weekly_report(out_dir: Path, results_dir: Path, end_day, days: int = 7) -> dict:
    end = pd.Timestamp(end_day)
    start = end - pd.Timedelta(days=days - 1)
    runs = Path(out_dir) / "runs"
    nights = [read_json(d / "night.json") for d in sorted(runs.glob("*"))
              if start <= pd.Timestamp(d.name) <= end and (d / "night.json").exists()]
    if not nights:
        raise SystemExit(f"No nightly runs between {start.date()} and {end.date()}.")
    tot = lambda k: sum(n["totals"][k] for n in nights)
    reg = read_json(Path(out_dir) / "registry" / "registry.json", {"events": [], "champion": None})
    events = [e for e in reg["events"] if e["event"] in ("promote", "reject", "rollback")
              and start <= pd.Timestamp(e["business_date"]) <= end]
    quarantine = [q for q in read_json(Path(out_dir) / "quarantine.json", [])
                  if start <= pd.Timestamp(q["date"]) <= end]
    live = [n["live_mae_demand"] for n in nights if n.get("live_mae_demand") is not None]
    ratios = [n["live_error_ratio"] for n in nights if n.get("live_error_ratio") is not None]
    sim = read_json(Path(results_dir) / "simulation.json")
    last = read_json(runs / nights[-1]["date"] / "recommendations.json")
    rep = {
        "period": {"from": str(start.date()), "to": str(end.date()), "nights": len(nights)},
        "decisions": {"lots_planned": tot("lots_on_shelf"), "discounts": tot("discounts"),
                      "withdrawals": tot("withdrawals"), "checks": tot("checks"),
                      "transfers_suggested": sum(n["transfers"] for n in nights)},
        "money_expected": {
            "waste_units_no_action": tot("expected_waste_units_no_action"),
            "waste_units_with_plan": tot("expected_waste_units_with_plan"),
            "waste_cost_no_action_mad": tot("expected_waste_cost_no_action_mad"),
            "waste_cost_with_plan_mad": tot("expected_waste_cost_with_plan_mad"),
            "gain_vs_no_discount_mad": tot("expected_gain_vs_no_discount_mad"),
            "already_expired_cost_mad": tot("already_expired_cost_mad"),
            "note": "Model expectations on each night's lots (independent snapshots), not measured sales."},
        "model": {"champion_now": reg["champion"], "events": events,
                  "live_mae_demand": {"mean": sum(live) / len(live) if live else None,
                                      "max": max(live) if live else None},
                  "live_error_ratio": {"mean": sum(ratios) / len(ratios) if ratios else None,
                                       "max": max(ratios) if ratios else None},
                  "drift_alerts": [n["date"] for n in nights if n["drift_psi"] > 0.2],
                  "output_flags": [{"date": n["date"], "flags": n["sanity"]["flags"]} for n in nights if n["sanity"]["flags"]]},
        "data_quality": {"quarantined_batches": quarantine,
                         "missing_or_degraded": [{"date": n["date"], "stores": n["degraded"]} for n in nights if n["degraded"]]},
        "restock_advice": last.get("restock", [])[:10],
        "simulation_money_saved": sim["summary"] if sim else None,
    }
    rep["to_adjust"] = _adjustments(rep)
    return rep


def _adjustments(rep: dict) -> list[str]:
    out = []
    if rep["model"]["events"] and any(e["event"] == "rollback" for e in rep["model"]["events"]):
        out.append("A model was rolled back this week: review the deploy that caused it before the next retrain.")
    if rep["data_quality"]["quarantined_batches"]:
        stores = sorted({q["store_id"] for q in rep["data_quality"]["quarantined_batches"]})
        out.append(f"Stores with quarantined batches ({', '.join(stores)}): check their data entry and re-send.")
    if rep["restock_advice"]:
        top = rep["restock_advice"][0]
        out.append(f"Biggest waste: {top['product_name']} in {top['store_id']} ({top['waste_share']:.0%} of deliveries "
                   f"thrown away): {top['suggested_change_pct']}% on the next orders.")
    if rep["model"]["drift_alerts"]:
        out.append("Sales distribution drifted from training: schedule a retrain.")
    if not out:
        out.append("Nothing to adjust: data clean, model stable.")
    return out


def render_text(rep: dict) -> str:
    m, d, mo = rep["money_expected"], rep["decisions"], rep["model"]
    lines = [f"DLC Guard weekly report  {rep['period']['from']} -> {rep['period']['to']}  ({rep['period']['nights']} nights)",
             "",
             f"Decisions: {d['lots_planned']} lot-nights planned, {d['discounts']} discounts, {d['withdrawals']} withdrawals, "
             f"{d['checks']} checks, {d['transfers_suggested']} transfers suggested",
             f"Expected waste: {m['waste_units_no_action']:.0f} -> {m['waste_units_with_plan']:.0f} units "
             f"({m['waste_cost_no_action_mad']:,.0f} -> {m['waste_cost_with_plan_mad']:,.0f} MAD at cost)",
             f"Expected extra money vs no discount: {m['gain_vs_no_discount_mad']:,.0f} MAD",
             f"Already expired before any decision: {m['already_expired_cost_mad']:,.0f} MAD (the ordering lever)",
             "",
             f"Model: champion v{mo['champion_now']}, live demand MAE mean {mo['live_mae_demand']['mean'] or 0:.2f}, "
             f"error vs expected mean {mo['live_error_ratio']['mean'] or 0:.2f}x (max {mo['live_error_ratio']['max'] or 0:.2f}x)"]
    for e in mo["events"]:
        lines.append(f"  {e['business_date']}  {e['event'].upper():<8} v{e['version']}  {e['reason']}")
    for q in rep["data_quality"]["quarantined_batches"]:
        lines.append(f"  {q['date']}  QUARANTINE {q['store_id']}: {', '.join(q['reasons'])}")
    if rep.get("simulation_money_saved"):
        lines += ["", "Simulated money saved (same customers, 28 days):"]
        fmt = lambda v: f"{v:>7,.0f}" if v is not None else "      —"
        for r in rep["simulation_money_saved"]:
            lines.append(f"  {r['policy']:<42} saves {fmt(r['saved_vs_no_discount_mad'])} MAD vs no discount, "
                         f"{fmt(r['saved_vs_v0_mad'])} vs v0; waste {r['waste_units']:.0f} u / {r['waste_cost_mad']:,.0f} MAD")
    lines += ["", "To adjust:"] + [f"  - {a}" for a in rep["to_adjust"]]
    return "\n".join(lines)


def write_report(rep: dict, out_dir: Path, results_dir: Path) -> Path:
    name = f"weekly_{rep['period']['to']}"
    write_json(Path(out_dir) / "reports" / f"{name}.json", rep)
    txt = Path(out_dir) / "reports" / f"{name}.txt"
    txt.write_text(render_text(rep))
    write_json(Path(results_dir) / "weekly_report.json", rep)
    (Path(results_dir) / "weekly_report.txt").write_text(render_text(rep))
    return txt
