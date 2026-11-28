"""File-based model registry. Every trained model is kept as a numbered version
(LightGBM model file + metadata). `champion` is a pointer: promotion and rollback move the
pointer, nothing is ever overwritten. Every move is logged as an event."""
from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path

import lightgbm as lgb

from .forecast import Forecaster
from .io import read_json, write_json


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class Registry:
    def __init__(self, root: Path):
        self.root = Path(root)
        self.file = self.root / "registry.json"
        self.state = read_json(self.file, default={"champion": None, "versions": {}, "events": []})

    def _save(self) -> None:
        write_json(self.file, self.state)

    # ------------------------------------------------------------------ versions
    def register(self, fc: Forecaster, business_date: str, status: str = "candidate") -> int:
        v = max((int(k) for k in self.state["versions"]), default=0) + 1
        d = self.root / "versions" / f"v{v}"
        d.mkdir(parents=True, exist_ok=True)
        fc.booster.save_model(str(d / "model.txt"))
        fc.meta["version"] = v
        write_json(d / "meta.json", fc.meta)
        h = fc.meta.get("holdout", {})
        self.state["versions"][str(v)] = {
            "registered_at": _now(), "business_date": business_date,
            "trained_through": fc.meta.get("trained_through"),
            "holdout_mae_demand": h.get("mae_demand"), "holdout_mae_demand_fresh": h.get("mae_demand_fresh"),
            "status": status, "note": fc.meta.get("note", "")}
        self._log("register", v, None, f"trained through {fc.meta.get('trained_through')}", business_date)
        return v

    def load(self, v: int) -> Forecaster:
        d = self.root / "versions" / f"v{v}"
        return Forecaster(lgb.Booster(model_file=str(d / "model.txt")), read_json(d / "meta.json"))

    @property
    def champion_version(self) -> int | None:
        return self.state["champion"]

    def champion(self) -> Forecaster | None:
        v = self.champion_version
        return self.load(v) if v else None

    # ------------------------------------------------------------------ pointer moves
    def promote(self, v: int, reason: str, business_date: str) -> None:
        prev = self.state["champion"]
        if prev:
            self.state["versions"][str(prev)]["status"] = "retired"
        self.state["champion"] = v
        self.state["versions"][str(v)]["status"] = "champion"
        self._log("promote", v, prev, reason, business_date)

    def reject(self, v: int, reason: str, business_date: str) -> None:
        self.state["versions"][str(v)]["status"] = "rejected"
        self._log("reject", v, self.state["champion"], reason, business_date)

    def rollback(self, reason: str, business_date: str, to: int | None = None) -> int:
        cur = self.state["champion"]
        if to is None:            # the champion that was in place before the current one
            to = next((e["previous"] for e in reversed(self.state["events"])
                       if e["event"] in ("promote", "rollback") and e["version"] == cur and e["previous"]),
                      None)
        if not to:
            raise RuntimeError("No previous champion to roll back to.")
        self.state["versions"][str(cur)]["status"] = "rolled_back"
        self.state["versions"][str(to)]["status"] = "champion"
        self.state["champion"] = to
        self._log("rollback", to, cur, reason, business_date)
        return to

    def _log(self, event, version, previous, reason, business_date) -> None:
        self.state["events"].append({"at": _now(), "business_date": business_date, "event": event,
                                     "version": version, "previous": previous, "reason": reason})
        self._save()

    def events(self, kinds=("promote", "reject", "rollback")) -> list[dict]:
        return [e for e in self.state["events"] if e["event"] in kinds]
