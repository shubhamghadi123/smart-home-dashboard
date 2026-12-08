"""Project paths and local device configuration."""

import json
import os
import re
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
FRONTEND_DIR = ROOT / "frontend"
CONFIG_FILE = Path(os.environ.get("SMARTHOME_CONFIG") or (ROOT / "config" / "config.json"))
DATA_DIR = ROOT / "data"
ENERGY_FILE = DATA_DIR / "energy.json"
METER_ENERGY_FILE = DATA_DIR / "meter_energy.json"
PLUG_MANUAL_FILE = DATA_DIR / "plug_manual_history.json"
METER_MANUAL_FILE = DATA_DIR / "meter_manual_history.json"
AC_STATE_FILE = DATA_DIR / "ac_state.json"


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


def plug_configs(cfg=None):
    """Return configured plugs as a list, accepting 'plug' (dict or list) and 'plugs' (list)."""
    source = CFG if cfg is None else cfg
    raw = source.get("plug")
    items = list(raw) if isinstance(raw, list) else ([raw] if isinstance(raw, dict) else [])
    extra = source.get("plugs")
    if isinstance(extra, list):
        items.extend(extra)
    return [item for item in items if isinstance(item, dict)]


def _plug_slug(index, cfg_item):
    raw_id = cfg_item.get("id") if isinstance(cfg_item, dict) else None
    slug = re.sub(r"[^A-Za-z0-9_-]+", "_", str(raw_id or "")).strip("_")
    return slug or f"idx_{index}"


def plug_energy_file(index, cfg_item=None):
    if index == 0:
        return ENERGY_FILE
    return DATA_DIR / f"plug_{_plug_slug(index, cfg_item)}_energy.json"


def plug_manual_file(index, cfg_item=None):
    if index == 0:
        return PLUG_MANUAL_FILE
    return DATA_DIR / f"plug_{_plug_slug(index, cfg_item)}_manual_history.json"
