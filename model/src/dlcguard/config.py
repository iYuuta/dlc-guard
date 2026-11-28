"""Settings and paths."""
from __future__ import annotations

from pathlib import Path

import yaml

MODEL_DIR = Path(__file__).resolve().parents[2]     # model/
REPO_DIR = MODEL_DIR.parent
CONFIG_DIR = MODEL_DIR / "config"


def load_settings(path: str | Path | None = None) -> dict:
    path = Path(path) if path else CONFIG_DIR / "settings.yaml"
    s = yaml.safe_load(path.read_text())
    for key in ("data_dir", "out_dir", "app_data_dir", "results_dir"):
        s[key] = (MODEL_DIR / s[key]).resolve()
    return s


def load_holidays(path: str | Path | None = None) -> dict:
    path = Path(path) if path else CONFIG_DIR / "holidays_ma.yaml"
    return yaml.safe_load(path.read_text())
