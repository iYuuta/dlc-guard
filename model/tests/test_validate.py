import pandas as pd

from dlcguard.io import apply_data_faults, parse_fault
from dlcguard.validate import validate_day

DAY = pd.Timestamp("2026-11-12")


def test_clean_day_has_no_failures(tables, settings):
    r = validate_day(tables, DAY, settings)
    assert r["summary"]["fail"] == 0 and r["summary"]["missing"] == 0


def test_price_typo_is_quarantined(tables, settings):
    t = apply_data_faults(tables, [parse_fault("price_x100:S3:2026-11-12")])
    r = validate_day(t, DAY, settings)
    assert r["stores"]["S3"]["status"] == "fail"
    assert any(i["check"] == "price_out_of_range" for i in r["stores"]["S3"]["issues"])
    assert r["stores"]["S1"]["status"] != "fail"


def test_resent_file_is_rejected(tables, settings):
    t = apply_data_faults(tables, [parse_fault("duplicate:S2:2026-11-12")])
    issues = validate_day(t, DAY, settings)["stores"]["S2"]["issues"]
    assert any(i["check"] == "stale_batch" for i in issues)


def test_missing_store_is_flagged(tables, settings):
    t = apply_data_faults(tables, [parse_fault("missing:S4:2026-11-12")])
    assert validate_day(t, DAY, settings)["stores"]["S4"]["status"] == "missing"
