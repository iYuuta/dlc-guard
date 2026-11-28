"""Data checks at the door. Every store's batch for a business day is checked before the
pipeline trains on it or plans from it. A failing batch is quarantined: never trained on,
and that store is planned from its last good data (recommendations marked degraded)."""
from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd

from .io import DAY, read_json, write_json

QTY_COLS = ["opening_stock", "received_units", "units_sold", "waste_units"]


def validate_day(tables: dict, day: pd.Timestamp, settings: dict) -> dict:
    v = settings["validation"]
    sales, lots, products, stores = (tables[k] for k in ("sales", "lots", "products", "stores"))
    list_price = products.set_index("sku")["list_price_mad"]
    s_day = sales[sales["date"] == day]
    l_day = lots[lots["date"] == day]
    s_prev = sales[sales["date"] == day - DAY]
    hist = sales[(sales["date"] < day) & (sales["date"] >= day - 28 * DAY)]
    med = hist.groupby(["store_id", "sku"])["units_sold"].median()
    mad = hist.groupby(["store_id", "sku"])["units_sold"].agg(lambda x: (x - x.median()).abs().median())

    report = {"business_date": str(day.date()), "stores": {}}
    for store in stores.loc[stores["active"], "store_id"]:
        issues = []

        def add(check, severity, detail, count=None):
            issues.append({"check": check, "severity": severity, "detail": detail,
                           **({"count": int(count)} if count is not None else {})})

        ss = s_day[s_day["store_id"] == store]
        ll = l_day[l_day["store_id"] == store]
        if ss.empty:
            add("batch_missing", "fail", "No sales rows for this store and day.")
            report["stores"][store] = {"status": "missing", "issues": issues}
            continue

        # keys and references
        if (n := int(ss.duplicated(["sku"]).sum())):
            add("duplicate_keys", "fail", "Duplicate store/product rows.", n)
        if (n := int((~ss["sku"].isin(list_price.index)).sum())):
            add("unknown_product", "fail", "Products not in the catalogue.", n)
        known = ss[ss["sku"].isin(list_price.index)]

        # impossible values
        neg = int((known[QTY_COLS] < 0).any(axis=1).sum() + (known["closing_stock"] < 0).sum())
        if neg:
            add("negative_quantity", "fail", "Negative quantities.", neg)
        if (n := int((known["price_mad"] <= 0).sum())):
            add("non_positive_price", "fail", "Price is zero or negative.", n)
        ratio = known["price_mad"].to_numpy() / list_price.loc[known["sku"]].to_numpy()
        r = v["price_ratio_max"]
        bad = (ratio > r) | (ratio < 1 / r)
        if bad.any():
            add("price_out_of_range", "fail",
                f"Price more than {r:g}x away from the list price "
                f"(e.g. {known['sku'].to_numpy()[bad][0]}: x{ratio[bad][0]:.1f}).", bad.sum())

        # stock must balance
        has_close = known["closing_stock"].notna()
        diff = (known["opening_stock"] + known["received_units"] - known["units_sold"]
                - known["waste_units"] - known["closing_stock"]).abs()
        if (n := int((has_close & (diff > v["stock_balance_tolerance_units"])).sum())):
            add("stock_balance", "fail", "opening + received - sold - waste != closing.", n)
        if (n := int((~has_close).sum())):
            add("closing_not_recorded", "warn", "Closing stock not recorded.", n)

        # stale resend: identical to the previous day
        prev = s_prev[s_prev["store_id"] == store]
        if not prev.empty and len(prev) == len(ss):
            cols = ["sku", "units_sold", "opening_stock", "closing_stock", "price_mad"]
            a = ss[cols].sort_values("sku").reset_index(drop=True)
            b = prev[cols].sort_values("sku").reset_index(drop=True)
            if a.fillna(-1).equals(b.fillna(-1)):
                add("stale_batch", "fail", "Batch identical to the previous day (re-sent file?).")

        # unusual sales: warn only
        key = list(zip(known["store_id"], known["sku"]))
        m = np.array([med.get(k, np.nan) for k in key], dtype=float)
        d = np.array([mad.get(k, np.nan) for k in key], dtype=float)
        z = (known["units_sold"].to_numpy() - m) / (1.4826 * np.nan_to_num(d) + 1.0)
        if (n := int(np.nansum(np.abs(z) > v["sales_robust_z_warn"]))):
            add("unusual_sales", "warn", "Sales far from this store's usual level.", n)

        # lots
        if not ll.empty:
            if (n := int(ll["lot_id"].duplicated().sum())):
                add("duplicate_lot", "fail", "Duplicate lot IDs.", n)
            if (n := int((ll["quantity"] < 0).sum())):
                add("negative_lot_quantity", "fail", "Negative lot quantities.", n)
            if (n := int(((ll["price_mad"] <= 0) | (ll["cost_mad"] <= 0)).sum())):
                add("non_positive_lot_price", "fail", "Lot price or cost <= 0.", n)
            lr = ll["price_mad"].to_numpy() / list_price.reindex(ll["sku"]).to_numpy()
            if (n := int(np.nansum((lr > r) | (lr < 1 / r)))):
                add("lot_price_out_of_range", "fail", f"Lot price more than {r:g}x from list.", n)
            if (n := int(ll["expiry_date"].isna().sum())):
                add("missing_expiry", "warn", "Lots without an expiry date (sent to a human check).", n)
            sums = ll.groupby("sku")["quantity"].sum()
            close = known.set_index("sku")["closing_stock"]
            both = pd.concat([sums.rename("lots"), close.rename("close")], axis=1).dropna()
            if (n := int(((both["lots"] - both["close"]).abs() > v["lot_sum_tolerance_units"]).sum())):
                add("lot_sum_mismatch", "fail", "Lot quantities do not add up to closing stock.", n)

        status = ("fail" if any(i["severity"] == "fail" for i in issues)
                  else "warn" if issues else "pass")
        report["stores"][store] = {"status": status, "issues": issues}

    statuses = [s["status"] for s in report["stores"].values()]
    report["summary"] = {k: statuses.count(k) for k in ("pass", "warn", "fail", "missing")}
    return report


class Quarantine:
    """Persistent list of (business date, store) batches excluded from training/planning."""

    def __init__(self, path: Path):
        self.path = Path(path)
        self.items = read_json(self.path, default=[])

    def add(self, day: pd.Timestamp, store: str, reasons: list[str]) -> None:
        if not self.contains(day, store):
            self.items.append({"date": str(day.date()), "store_id": store, "reasons": reasons})
            write_json(self.path, self.items)

    def contains(self, day: pd.Timestamp, store: str) -> bool:
        d = str(pd.Timestamp(day).date())
        return any(i["date"] == d and i["store_id"] == store for i in self.items)

    def pairs(self) -> set[tuple[str, str]]:
        return {(i["date"], i["store_id"]) for i in self.items}
