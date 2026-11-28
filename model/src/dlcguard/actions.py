"""Actions beyond the discount: transfer to a store that sells faster, and buy less next time."""
from __future__ import annotations

import math

import numpy as np
import pandas as pd


def suggest_transfers(recs: list[dict], mu_by_key: dict, stock_by_key: dict, stores: pd.DataFrame,
                      list_price: dict, settings: dict) -> int:
    """If a lot is expected to leave units unsold and another store in the same city has
    spare demand for that product before the expiry date, suggest moving the surplus.
    The goods arrive the next day, so only days 2..T count at the receiving store."""
    t = settings["transfer"]
    city = stores.set_index("store_id")["city"].to_dict()
    n = 0
    for r in recs:
        if r["action"] not in ("discount", "keep") or "expected" not in r:
            continue
        left, T = r["expected"]["units_left"], r["selling_days"]
        if left < t["min_units"] or T < 2:
            continue
        best = None
        for other in (s for s in city if s != r["store_id"] and city[s] == city[r["store_id"]]):
            mu = mu_by_key.get((other, r["sku"]))
            if mu is None:
                continue
            spare = float(mu[1:T].sum()) - stock_by_key.get((other, r["sku"]), 0.0)
            units = int(min(math.floor(left), math.floor(spare)))
            if units < t["min_units"]:
                continue
            value = units * (list_price[r["sku"]] - t["transport_cost_per_unit_mad"])
            if best is None or value > best["estimated_value_mad"]:
                best = {"to_store": other, "units": units, "estimated_value_mad": value,
                        "reason": f"{other} ({city[other]}) is expected to have demand for "
                                  f"{spare:.1f} more units before this lot expires."}
        if best:
            r["transfer"] = best
            n += 1
    return n


def restock_advice(sales: pd.DataFrame, day: pd.Timestamp, recs: list[dict], products: pd.DataFrame,
                   settings: dict) -> list[dict]:
    """Waste history plus tonight's expected leftovers become 'order less' advice."""
    rs = settings["restock"]
    fresh = set(products.loc[products["is_fresh"], "sku"])
    w = sales[(sales["date"] > day - pd.Timedelta(days=rs["lookback_days"])) & (sales["date"] <= day)
              & sales["sku"].isin(fresh)]
    agg = w.groupby(["store_id", "sku"])[["received_units", "waste_units", "units_sold"]].sum()
    left = {}
    for r in recs:
        if "expected" in r:
            left[(r["store_id"], r["sku"])] = left.get((r["store_id"], r["sku"]), 0.0) + r["expected"]["units_left"]
    names = products.set_index("sku")["name"].to_dict()
    out = []
    for (store, sku), row in agg.iterrows():
        if row["received_units"] <= 0:
            continue
        share = row["waste_units"] / row["received_units"]
        if share <= rs["waste_share_alert"]:
            continue
        cut = int(min(rs["max_cut_pct"], math.ceil(share * 100 / 5) * 5))
        out.append({"store_id": store, "sku": sku, "product_name": names.get(sku, sku),
                    "suggested_change_pct": -cut,
                    "waste_share": float(share),
                    "expected_leftover_units_current_lots": float(left.get((store, sku), 0.0)),
                    "reason": f"{int(row['waste_units'])} of {int(row['received_units'])} units received in the last "
                              f"{rs['lookback_days']} days were thrown away ({share:.0%}). Order about {cut}% less."})
    return sorted(out, key=lambda r: r["waste_share"], reverse=True)
