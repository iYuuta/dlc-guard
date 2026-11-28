import numpy as np

from dlcguard.features import build_panel, design


def test_no_future_data_leaks_into_features(tables):
    p = build_panel(tables, "2026-11-21")
    origin = p.idx("2026-11-01")
    X1, *_ = design(p, [origin], range(1, 8))
    p.y[:, origin + 1:] = 999.0                      # change everything after the origin
    p.stockout[:, origin + 1:] = True
    p._origin = {}
    X2, *_ = design(p, [origin], range(1, 8))
    assert np.allclose(np.nan_to_num(X1), np.nan_to_num(X2))
