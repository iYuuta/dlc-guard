import lightgbm as lgb
import numpy as np

from dlcguard.forecast import Forecaster
from dlcguard.registry import Registry


def tiny_model():
    X = np.random.default_rng(0).random((100, 3))
    b = lgb.train({"objective": "poisson", "verbose": -1}, lgb.Dataset(X, np.ones(100)), 2)
    return Forecaster(b, {"trained_through": "2026-11-01", "holdout": {"mae_demand": 2.0}})


def test_promote_then_rollback_moves_the_pointer_back(tmp_path):
    reg = Registry(tmp_path)
    v1 = reg.register(tiny_model(), "2026-11-01"); reg.promote(v1, "first", "2026-11-01")
    v2 = reg.register(tiny_model(), "2026-11-08"); reg.promote(v2, "better", "2026-11-08")
    assert reg.champion_version == v2
    assert reg.rollback("live error too high", "2026-11-10") == v1
    assert reg.champion_version == v1
    assert reg.state["versions"][str(v2)]["status"] == "rolled_back"
    assert Registry(tmp_path).champion_version == v1        # persisted
