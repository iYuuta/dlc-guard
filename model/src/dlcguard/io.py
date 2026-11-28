"""Load the shared data/ tables (the stand-in database) and inject demo faults.

Column names follow the data contract: inventory_daily becomes `sales`, fresh_lots
becomes `lots` (its snapshot_date is the business date `date`: the lot quantities are
that day's closing stock).
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd

DAY = pd.Timedelta(days=1)


def load_tables(data_dir: Path) -> dict[str, pd.DataFrame]:
    d = Path(data_dir)
    stores = pd.read_csv(d / "stores.csv", dtype={"store_id": "string"})
    stores["active"] = True

    products = pd.read_csv(d / "products.csv", dtype={"sku": "string"})
    products = products.rename(columns={"price_mad": "list_price_mad", "cost_mad": "unit_cost_mad"})
    products["is_fresh"] = products["category"].eq("Frais")

    sales = pd.read_csv(d / "inventory_daily.csv", dtype={"store_id": "string", "sku": "string"})
    sales = sales.rename(columns={"sold_units": "units_sold"})
    sales["date"] = pd.to_datetime(sales["date"])
    sales["closing_stock"] = sales["closing_stock"].astype(float)

    lots = pd.read_csv(d / "fresh_lots.csv",
                       dtype={"store_id": "string", "sku": "string", "lot_id": "string"})
    lots = lots.rename(columns={"snapshot_date": "date"})
    lots["date"] = pd.to_datetime(lots["date"])
    lots["expiry_date"] = pd.to_datetime(lots["expiry_date"])        # NaT when missing

    po = pd.read_csv(d / "purchase_orders.csv", dtype={"store_id": "string", "sku": "string"})
    return {"stores": stores, "products": products, "sales": sales, "lots": lots,
            "purchase_orders": po}


def as_of(tables: dict, day: pd.Timestamp) -> dict:
    """The database as it looks at midnight after `day` closed."""
    out = dict(tables)
    out["sales"] = tables["sales"][tables["sales"]["date"] <= day]
    out["lots"] = tables["lots"][tables["lots"]["date"] <= day]
    return out


# ----------------------------------------------------------------------------- faults
def parse_fault(spec: str) -> dict:
    """`price_x100:S3:2026-11-10`, `duplicate:S2:2026-11-12`, `missing:S4:2026-11-13`,
    `bad_model:2026-11-16`."""
    parts = spec.split(":")
    kind = parts[0]
    if kind == "bad_model":
        return {"kind": kind, "date": pd.Timestamp(parts[1])}
    if kind in ("price_x100", "duplicate", "missing") and len(parts) == 3:
        return {"kind": kind, "store": parts[1], "date": pd.Timestamp(parts[2])}
    raise ValueError(f"unknown fault spec: {spec}")


def apply_data_faults(tables: dict, faults: list[dict]) -> dict:
    """Corrupt the stored data the way a bad store batch would. Persistent: once a bad
    batch is in the database it stays there; only quarantine keeps it out of training."""
    sales, lots = tables["sales"].copy(), tables["lots"].copy()
    for f in faults:
        if f["kind"] == "bad_model":
            continue
        day, store = f["date"], f["store"]
        s_mask = (sales["date"] == day) & (sales["store_id"] == store)
        l_mask = (lots["date"] == day) & (lots["store_id"] == store)
        if f["kind"] == "price_x100":
            sales.loc[s_mask, "price_mad"] *= 100
            lots.loc[l_mask, "price_mad"] *= 100
        elif f["kind"] == "missing":
            sales, lots = sales[~s_mask], lots[~l_mask]
        elif f["kind"] == "duplicate":          # the store re-sent yesterday's file
            prev_s = sales[(sales["date"] == day - DAY) & (sales["store_id"] == store)].copy()
            prev_l = lots[(lots["date"] == day - DAY) & (lots["store_id"] == store)].copy()
            prev_s["date"], prev_l["date"] = day, day
            sales = pd.concat([sales[~s_mask], prev_s], ignore_index=True)
            lots = pd.concat([lots[~l_mask], prev_l], ignore_index=True)
    out = dict(tables)
    out["sales"] = sales.sort_values(["date", "store_id", "sku"], ignore_index=True)
    out["lots"] = lots.sort_values(["date", "store_id", "sku", "lot_id"], ignore_index=True)
    return out


# ----------------------------------------------------------------------------- output
def _clean(o, nd: int = 4):
    if isinstance(o, dict):
        return {str(k): _clean(v, nd) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_clean(v, nd) for v in o]
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, (np.floating, float)):
        return None if not np.isfinite(o) else round(float(o), nd)
    if isinstance(o, (np.bool_,)):
        return bool(o)
    if isinstance(o, (pd.Timestamp,)):
        return str(o.date())
    return o


def write_json(path: Path, obj, compact: bool = False) -> Path:
    """compact=True: files served to the app (no indentation, 2-decimal floats)."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    if compact:
        path.write_text(json.dumps(_clean(obj, 2), ensure_ascii=False, separators=(",", ":")))
    else:
        path.write_text(json.dumps(_clean(obj), ensure_ascii=False, indent=1))
    return path


def read_json(path: Path, default=None):
    path = Path(path)
    return json.loads(path.read_text()) if path.exists() else default
