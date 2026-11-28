"""Moroccan calendar features: fixed holidays from YAML, Islamic dates computed from the
Hijri calendar (arithmetic / tabular version) and replaced by official dates when given.

The tabular Hijri calendar can be a day or two away from the moon-sighting date announced
by the Ministry of Habous, which is why `overrides` exist. The model only needs the
position in the year (is it Ramadan, which day, days to Eid), not the exact name of the day.
"""
from __future__ import annotations

import math
from datetime import date, timedelta

import numpy as np
import pandas as pd

_EPOCH = 1948439.5          # Julian day of 1 Muharram 1 AH (civil epoch)
_JD_ORDINAL = 1721424.5     # julian_day = date.toordinal() + this


def _islamic_to_jd(y: int, m: int, d: int) -> float:
    return (d + math.ceil(29.5 * (m - 1)) + (y - 1) * 354
            + math.floor((3 + 11 * y) / 30) + _EPOCH - 1)


def hijri_to_gregorian(y: int, m: int, d: int) -> date:
    return date.fromordinal(int(round(_islamic_to_jd(y, m, d) - _JD_ORDINAL)))


def gregorian_to_hijri(g: date) -> tuple[int, int, int]:
    jd = math.floor(g.toordinal() + _JD_ORDINAL) + 0.5
    y = math.floor((30 * (jd - _EPOCH) + 10646) / 10631)
    m = min(12, math.ceil((jd - (29 + _islamic_to_jd(y, 1, 1))) / 29.5) + 1)
    d = int(jd - _islamic_to_jd(y, m, 1) + 1)
    return y, m, d


def holiday_events(start: date, end: date, cfg: dict) -> list[dict]:
    """Every holiday day in [start, end], with kind 'fixed' or 'islamic'."""
    out = []
    overrides = {(o["name"], int(o["hijri_year"])): date.fromisoformat(str(o["date"]))
                 for o in (cfg.get("overrides") or [])}
    for year in range(start.year, end.year + 1):
        for h in cfg.get("fixed", []):
            d = date(year, h["month"], h["day"])
            if start <= d <= end:
                out.append({"date": d, "name": h["name"], "kind": "fixed",
                            "confirmed": h.get("confirmed", True)})
    hy0, hy1 = gregorian_to_hijri(start)[0] - 1, gregorian_to_hijri(end)[0] + 1
    for hy in range(hy0, hy1 + 1):
        for h in cfg.get("islamic", []):
            first = overrides.get((h["name"], hy)) or hijri_to_gregorian(hy, h["month"], h["day"])
            for i in range(h.get("days", 1)):
                d = first + timedelta(days=i)
                if start <= d <= end:
                    out.append({"date": d, "name": h["name"], "kind": "islamic",
                                "confirmed": (h["name"], hy) in overrides})
    return sorted(out, key=lambda e: e["date"])


def ramadan_periods(start: date, end: date, cfg: dict) -> list[tuple[date, date]]:
    overrides = {(o["name"], int(o["hijri_year"])): date.fromisoformat(str(o["date"]))
                 for o in (cfg.get("overrides") or [])}
    out = []
    for hy in range(gregorian_to_hijri(start)[0] - 1, gregorian_to_hijri(end)[0] + 2):
        first = overrides.get(("Ramadan", hy)) or hijri_to_gregorian(hy, 9, 1)
        eid = overrides.get(("Eid al-Fitr", hy)) or hijri_to_gregorian(hy, 10, 1)
        out.append((first, eid - timedelta(days=1)))
    return out


CAL_FEATURES = ["is_holiday", "holiday_kind", "days_to_holiday", "is_ramadan", "ramadan_day",
                "ramadan_last10", "days_to_eid", "month_edge"]


def calendar_frame(start: date, end: date, cfg: dict) -> pd.DataFrame:
    """One row per day with the calendar features (index = Timestamp)."""
    pad_end = end + timedelta(days=60)                       # look-ahead for "days to"
    days = pd.date_range(start, end)
    events = holiday_events(start, pad_end, cfg)
    kind_of = {}
    for e in events:
        kind_of.setdefault(e["date"], 1 if e["kind"] == "fixed" else 2)
    hol_dates = np.array(sorted(kind_of), dtype="datetime64[D]")
    eid_dates = np.array(sorted({e["date"] for e in events if e["name"].startswith("Eid")}),
                         dtype="datetime64[D]")
    ram = ramadan_periods(start, pad_end, cfg)

    rows = []
    for ts in days:
        d = ts.date()
        d64 = np.datetime64(d, "D")
        nxt = hol_dates[hol_dates >= d64]
        to_hol = int((nxt[0] - d64).astype(int)) if len(nxt) else 99
        nxt_eid = eid_dates[eid_dates >= d64]
        to_eid = int((nxt_eid[0] - d64).astype(int)) if len(nxt_eid) else 99
        r_day, r_len = 0, 0
        for a, b in ram:
            if a <= d <= b:
                r_day, r_len = (d - a).days + 1, (b - a).days + 1
        rows.append({
            "is_holiday": int(d in kind_of),
            "holiday_kind": kind_of.get(d, 0),
            "days_to_holiday": min(to_hol, 15),
            "is_ramadan": int(r_day > 0),
            "ramadan_day": r_day,
            "ramadan_last10": int(r_day > 0 and r_day > r_len - 10),
            "days_to_eid": min(to_eid, 30),
            "month_edge": int(d.day <= 3 or d.day >= 28),        # salary days
        })
    return pd.DataFrame(rows, index=days)
