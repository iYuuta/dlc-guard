import math

import numpy as np
import pytest

from dlcguard.config import load_settings
from dlcguard.io import load_tables


@pytest.fixture(scope="session")
def settings():
    return load_settings()


@pytest.fixture(scope="session")
def tables(settings):
    return load_tables(settings["data_dir"])


def poisson_pmf(m):
    k = np.arange(int(m * 4 + 25))
    return np.exp(-m + k * np.log(max(m, 1e-12)) - np.array([math.lgamma(x + 1) for x in k]))
