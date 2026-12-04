"""Project paths and local device configuration."""

import json
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
FRONTEND_DIR = ROOT / "frontend"
CONFIG_FILE = ROOT / "config" / "config.json"
DATA_DIR = ROOT / "data"
ENERGY_FILE = DATA_DIR / "energy.json"
METER_ENERGY_FILE = DATA_DIR / "meter_energy.json"
PLUG_MANUAL_FILE = DATA_DIR / "plug_manual_history.json"
METER_MANUAL_FILE = DATA_DIR / "meter_manual_history.json"


def prepare_layout():
    """Move local files from older installations once, preserving existing destinations."""
    CONFIG_FILE.parent.mkdir(exist_ok=True)
    DATA_DIR.mkdir(exist_ok=True)
    for destination in (CONFIG_FILE, ENERGY_FILE, METER_ENERGY_FILE, PLUG_MANUAL_FILE, METER_MANUAL_FILE):
        previous = ROOT / destination.name
        if previous.is_file() and not destination.exists():
            try:
                previous.rename(destination)
            except FileNotFoundError:
                if not destination.is_file():
                    raise


prepare_layout()
try:
    with CONFIG_FILE.open(encoding="utf-8-sig") as file:
        CFG = json.load(file)
except FileNotFoundError:
    raise SystemExit("Copy config/config.example.json to config/config.json and enter your device settings.")
