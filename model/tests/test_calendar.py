from datetime import date

from dlcguard.calendar_ma import hijri_to_gregorian, holiday_events
from dlcguard.config import load_holidays


def close(a, b, days=2):
    return abs((a - b).days) <= days


def test_islamic_dates_within_two_days_of_2026_announcements():
    assert close(hijri_to_gregorian(1447, 9, 1), date(2026, 2, 18))     # Ramadan
    assert close(hijri_to_gregorian(1447, 10, 1), date(2026, 3, 20))    # Eid al-Fitr
    assert close(hijri_to_gregorian(1447, 12, 10), date(2026, 5, 27))   # Eid al-Adha
    assert close(hijri_to_gregorian(1448, 9, 1), date(2027, 2, 8))      # next Ramadan, ~11 days earlier


def test_fixed_holidays_in_the_data_period():
    names = {e["date"]: e["name"] for e in holiday_events(date(2026, 8, 30), date(2026, 11, 21), load_holidays())}
    assert names[date(2026, 11, 6)] == "Green March" and names[date(2026, 11, 18)] == "Independence Day"


def test_official_override_replaces_computed_date():
    cfg = {**load_holidays(), "overrides": [{"name": "Eid al-Fitr", "hijri_year": 1447, "date": "2026-03-21"}]}
    eid = [e for e in holiday_events(date(2026, 3, 1), date(2026, 3, 31), cfg) if e["name"] == "Eid al-Fitr"]
    assert eid[0]["date"] == date(2026, 3, 21) and eid[0]["confirmed"]
