"""Generate data/synthetic/telemetry.json for the Pre-Breakdown Alert feature.

Deterministic: random.Random(7). Run from anywhere:
    python scripts/make_telemetry.py

Signal shapes are inspired by two public reference styles. No real data is copied.
  * CWRU-style bearing test rig: vibration RMS of a healthy bearing sits at a low, stable
    level; a developing fault lifts and widens that level over time.
  * AI4I 2020-style predictive maintenance: process temperature, speed, torque and tool
    wear. Heat-driven failure shows as a temperature step that can recover.

Each machine carries an expected verdict (expect_alert, expect_draft) that the tests check
against the detector.
"""

from __future__ import annotations

import json
import random
from datetime import datetime, timedelta, timezone
from pathlib import Path

SEED = 7
N_READINGS = 260
INTERVAL = timedelta(minutes=5)
START = datetime(2026, 12, 1, 0, 0, tzinfo=timezone.utc)

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "data" / "synthetic" / "telemetry.json"

FACTORIES = [
    {"id": "F-001", "name": "Chakan Auto Parts Unit 4", "cluster_id": "C-001"},
    {"id": "F-002", "name": "Nagpur Textile Mill Line 2", "cluster_id": "C-002"},
]

# (machine_id, scenario, label)
MACHINES = [
    ("M-001", "stable", "Spindle bearing, healthy"),
    ("M-002", "sudden_drift", "Gearbox bearing, sudden fault"),
    ("M-003", "single_spike", "Conveyor motor, one bad sample"),
    ("M-004", "gradual_wear", "Pump bearing, slow wear"),
    ("M-005", "heat_step", "Press motor, heat step then recovery"),
    ("M-006", "intermittent_spike", "Fan motor, isolated spikes"),
    ("M-101", "stable", "Loom drive motor, healthy"),
    ("M-102", "double_spike", "Winder bearing, two-sample blip"),
    ("M-103", "gradual_wear", "Spinning frame bearing, slow wear"),
    ("M-104", "sudden_drift", "Compressor motor, sudden drift"),
]

# scenario -> (expect_alert, expect_draft)
EXPECTED = {
    "stable": (False, False),
    "sudden_drift": (True, True),
    "single_spike": (False, False),
    "gradual_wear": (True, True),
    "heat_step": (True, True),
    "intermittent_spike": (False, False),
    "double_spike": (False, False),
}


def _machine_params(rng: random.Random) -> dict:
    vib = rng.uniform(0.060, 0.095)           # RMS, g
    return {
        "vib": vib,
        "vib_sd": vib * 0.08,
        "temp": rng.uniform(38.0, 44.0),      # deg C
        "temp_sd": 0.6,
        "cur": rng.uniform(10.5, 13.5),       # A
        "cur_sd": 0.25,
    }


def _series(rng: random.Random, scenario: str, p: dict) -> list[dict]:
    rows = []
    for i in range(N_READINGS):
        vib = rng.gauss(p["vib"], p["vib_sd"])
        temp = rng.gauss(p["temp"], p["temp_sd"])
        cur = rng.gauss(p["cur"], p["cur_sd"])

        if scenario == "sudden_drift" and i >= 150:
            vib = rng.gauss(p["vib"] * 1.8, p["vib_sd"])          # fault level, persists
        elif scenario == "single_spike" and i == 180:
            vib, temp, cur = vib + 0.5, temp + 8.0, cur + 6.0      # one bad sample
        elif scenario == "gradual_wear" and i >= 120:
            k = i - 120
            vib += p["vib"] * 0.02 * k                             # ramp, never recovers
            temp += 0.05 * k
        elif scenario == "heat_step" and 200 <= i < 240:
            temp += 7.0                                            # 40 readings, then recovers
        elif scenario == "intermittent_spike" and i % 17 == 9:
            vib += 0.4                                             # isolated, never 3 in a row
        elif scenario == "double_spike" and i in (100, 101):
            vib += 0.4                                             # run of 2, below the 3 needed

        rows.append({
            "timestamp": (START + INTERVAL * i).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "vibration_rms": round(max(vib, 0.0), 4),
            "temperature_c": round(temp, 2),
            "current_a": round(max(cur, 0.0), 3),
        })
    return rows


def build() -> dict:
    rng = random.Random(SEED)
    machines = []
    for machine_id, scenario, label in MACHINES:
        factory_id = "F-001" if machine_id.startswith("M-0") else "F-002"
        params = _machine_params(rng)
        expect_alert, expect_draft = EXPECTED[scenario]
        machines.append({
            "factory_id": factory_id,
            "machine_id": machine_id,
            "label": label,
            "scenario": scenario,
            "expect_alert": expect_alert,
            "expect_draft": expect_draft,
            "readings": _series(rng, scenario, params),
        })
    return {
        "meta": {
            "seed": SEED,
            "generator": "scripts/make_telemetry.py",
            "channels": ["vibration_rms", "temperature_c", "current_a"],
            "units": {"vibration_rms": "g", "temperature_c": "degC", "current_a": "A"},
            "interval_minutes": 5,
            "readings_per_machine": N_READINGS,
            "inspired_by": [
                "CWRU-style bearing vibration RMS (healthy vs developing fault)",
                "AI4I 2020-style predictive maintenance (temperature step failures)",
            ],
            "note": "Synthetic. No real plant or dataset values are copied.",
        },
        "factories": FACTORIES,
        "machines": machines,
    }


def main() -> None:
    data = build()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=1)
        fh.write("\n")
    print(f"wrote {OUT} ({len(data['machines'])} machines)")


if __name__ == "__main__":
    main()
