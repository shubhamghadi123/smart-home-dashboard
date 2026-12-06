"""Local energy history, consumption totals, and chart data."""

import calendar
import datetime as dt
import json
import os
import threading
import time

from .settings import (
    ENERGY_FILE,
    METER_ENERGY_FILE,
    METER_MANUAL_FILE,
    PLUG_MANUAL_FILE,
    plug_configs,
    plug_energy_file,
    plug_manual_file,
)


lock = threading.Lock()
_manual_mtimes = {}


def load_json(path, default):
    try:
        with open(path, encoding="utf-8") as file:
            return json.load(file)
    except Exception:
        return default


HISTORY_SECS = 30 * 86400
METER_MAX_GAP_SECS = 900  # skip stale catch-up deltas after >15m downtime; cloud history fills missed hours
MAX_POWER_WATTS = 25_000


def _sanitize_minutes(store):
    """Discard malformed or out-of-range minute power readings."""
    store["minutes"] = [
        m
        for m in store.get("minutes", [])
        if isinstance(m, list)
        and len(m) == 2
        and isinstance(m[1], (int, float))
        and 0 <= m[1] <= MAX_POWER_WATTS
    ]


def _new_plug_entry(energy_file, manual_file):
    store = load_json(energy_file, {"daily": {}, "hourly": {}, "minutes": []})
    store.setdefault("daily", {})
    store.setdefault("hourly", {})
    store.setdefault("minutes", [])
    _sanitize_minutes(store)
    return {
        "store": store,
        "file": energy_file,
        "manual_file": manual_file,
        "last_sample": None,
        "min_bucket": None,
    }


PLUG_STORES = [
    _new_plug_entry(plug_energy_file(i, cfg_item), plug_manual_file(i, cfg_item))
    for i, cfg_item in enumerate(plug_configs())
]
_DEFAULT_PLUG_ENTRY = PLUG_STORES[0] if PLUG_STORES else _new_plug_entry(ENERGY_FILE, PLUG_MANUAL_FILE)
ENERGY = _DEFAULT_PLUG_ENTRY["store"]

METER_ENERGY = load_json(
    METER_ENERGY_FILE,
    {"daily": {}, "hourly": {}, "minutes": [], "last_kwh": None, "last_kwh_ts": None},
)
METER_ENERGY.setdefault("hourly", {})
METER_ENERGY.setdefault("minutes", [])
_sanitize_minutes(METER_ENERGY)
_meter_min_bucket = None  # [minute_ts, sum, n]


def _push_minute(store, bucket, watts):
    """Append completed 1-minute average to store['minutes'] and prune readings older than 30 days. Call with `lock` held."""
    now = time.time()
    minute = int(now // 60 * 60)
    if bucket and bucket[0] != minute:
        store["minutes"].append([bucket[0], round(bucket[1] / bucket[2], 1)])
        store["minutes"] = [m for m in store["minutes"] if m[0] > now - HISTORY_SECS]
        bucket = None
    if not bucket:
        bucket = [minute, 0, 0]
    bucket[1] += watts
    bucket[2] += 1
    return bucket


def parse_plug_index(device):
    """Return the plug index for 'plug' or 'plug:<n>', or None for other devices."""
    if device == "plug":
        return 0
    if isinstance(device, str) and device.startswith("plug:"):
        suffix = device.removeprefix("plug:")
        if suffix.isdigit():
            return int(suffix)
    return None


def _plug_entry(index=0):
    if 0 <= index < len(PLUG_STORES):
        return PLUG_STORES[index]
    return _DEFAULT_PLUG_ENTRY


def record_power(watts, index=0):
    """Integrate power into Wh per day and hour; keep 30d of per-minute averages."""
    if watts is None or not (0 <= watts <= MAX_POWER_WATTS):
        return
    entry = _plug_entry(index)
    store = entry["store"]
    now = time.time()
    with lock:
        last_sample = entry["last_sample"]
        if last_sample and 0 < now - last_sample[0] < 120:
            wh = (watts + last_sample[1]) / 2 * (now - last_sample[0]) / 3600
            now_dt = dt.datetime.now()
            day = now_dt.date().isoformat()
            hk = now_dt.strftime("%Y-%m-%dT%H")
            store["daily"][day] = store["daily"].get(day, 0) + wh
            store["hourly"][hk] = store["hourly"].get(hk, 0) + wh
        entry["last_sample"] = (now, watts)
        entry["min_bucket"] = _push_minute(store, entry["min_bucket"], watts)


def record_meter(parsed):
    """Record energy deltas and freshly measured power from a meter report."""
    global _meter_min_bucket
    now = time.time()
    with lock:
        kwh = parsed.get("energy_kwh")
        if kwh is not None:
            prev = METER_ENERGY.get("last_kwh")
            prev_ts = METER_ENERGY.get("last_kwh_ts")
            if prev is not None and prev_ts is not None and 0 <= now - prev_ts <= METER_MAX_GAP_SECS and kwh >= prev:
                delta = round((kwh - prev) * 1000, 1)
                if delta > 0:
                    now_dt = dt.datetime.fromtimestamp(now)
                    day = now_dt.date().isoformat()
                    hk = now_dt.strftime("%Y-%m-%dT%H")
                    METER_ENERGY["daily"][day] = round(METER_ENERGY["daily"].get(day, 0) + delta, 1)
                    METER_ENERGY["hourly"][hk] = round(METER_ENERGY["hourly"].get(hk, 0) + delta, 1)
            METER_ENERGY["last_kwh"] = kwh
            METER_ENERGY["last_kwh_ts"] = now
        power = parsed.get("power")
        if power is not None and 0 <= power <= MAX_POWER_WATTS:
            _meter_min_bucket = _push_minute(METER_ENERGY, _meter_min_bucket, power)


def _save_store(store, path, checkpoint=None):
    with lock:
        daily_cutoff = (dt.date.today() - dt.timedelta(days=1825)).isoformat()
        hourly_cutoff = (dt.date.today() - dt.timedelta(days=365)).isoformat()
        store["daily"] = {d: v for d, v in store["daily"].items() if d >= daily_cutoff}
        store["hourly"] = {h: v for h, v in store.get("hourly", {}).items() if h[:10] >= hourly_cutoff}
        tmp = path.with_suffix(".json.tmp")
        with tmp.open("w", encoding="utf-8") as file:
            json.dump(store if checkpoint is None else {**store, "cloud_history": checkpoint}, file)
        os.replace(tmp, path)
        if checkpoint is not None:
            store["cloud_history"] = checkpoint


def save_energy(checkpoint=None, index=0):
    entry = _plug_entry(index)
    _save_store(entry["store"], entry["file"], checkpoint)


def save_all_plug_energy():
    if not PLUG_STORES:
        _save_store(_DEFAULT_PLUG_ENTRY["store"], _DEFAULT_PLUG_ENTRY["file"])
        return
    for entry in PLUG_STORES:
        _save_store(entry["store"], entry["file"])


def save_meter_energy(checkpoint=None):
    _save_store(METER_ENERGY, METER_ENERGY_FILE, checkpoint)


def plug_store(index=0):
    """Return (store, save_fn) for a plug index."""
    entry = _plug_entry(index)
    return entry["store"], (lambda checkpoint=None, i=index: save_energy(checkpoint, index=i))


def sync_manual_history(path, store, save_fn):
    """Load non-zero daily kWh entries from a manual history JSON file when modified."""
    try:
        mtime = os.path.getmtime(path)
    except OSError:
        return
    if mtime == _manual_mtimes.get(path):
        return
    try:
        with open(path, encoding="utf-8") as file:
            data = json.load(file)
        changed = False
        with lock:
            for d, kwh in data.items():
                if d.startswith("_"):
                    continue
                try:
                    dt.date.fromisoformat(d)
                    val = float(kwh)
                except Exception:
                    continue
                if val > 0:
                    store["daily"][d] = round(val * 1000, 1)
                    changed = True
            _manual_mtimes[path] = mtime
        if changed:
            save_fn()
    except Exception:
        pass


def sync_all_manual_history():
    sync_manual_history(METER_MANUAL_FILE, METER_ENERGY, save_meter_energy)
    if not PLUG_STORES:
        sync_manual_history(PLUG_MANUAL_FILE, ENERGY, save_energy)
        return
    for i, entry in enumerate(PLUG_STORES):
        sync_manual_history(
            entry["manual_file"],
            entry["store"],
            lambda checkpoint=None, idx=i: save_energy(checkpoint, index=idx),
        )


def _merge_minutes(store, minute_buckets):
    """Merge {minute_ts: [sum, count]} into store['minutes'], sorted and pruned to 30 days. Call with `lock` held."""
    cutoff = time.time() - HISTORY_SECS
    merged = {m[0]: m[1] for m in store["minutes"] if m[0] > cutoff and 0 <= m[1] <= MAX_POWER_WATTS}
    for mts, (total, cnt) in minute_buckets.items():
        if mts > cutoff and cnt > 0:
            avg = round(total / cnt, 1)
            if 0 <= avg <= MAX_POWER_WATTS:
                merged[mts] = avg
    store["minutes"] = [[t, merged[t]] for t in sorted(merged)]


def merge_cloud_history(store, daily, hourly, minute_buckets, hour_at_cutoff):
    with lock:
        for hour, wh in hourly.items():
            existing = store["hourly"].get(hour, 0)
            if hour == hour_at_cutoff[0]:
                # Live polling continues while the historical pages are downloaded.
                wh += max(0, existing - hour_at_cutoff[1])
            store["hourly"][hour] = max(existing, wh)
        for day, wh in daily.items():
            known_hours = sum(store["hourly"].get(f"{day}T{h:02d}", 0) for h in range(24))
            store["daily"][day] = max(store["daily"].get(day, 0), wh, known_hours)
        _merge_minutes(store, minute_buckets)


def usage(store=ENERGY):
    """Energy totals from the dashboard's own log. Call with `lock` held."""
    today = dt.date.today()
    end = today.isoformat()
    daily = {d: wh for d, wh in store["daily"].items() if d <= end}
    summary = {"since": min(daily, default=None), "coverage": {}}
    for period, days in (("today", 1), ("week", 7), ("month", 30)):
        start = (today - dt.timedelta(days=days - 1)).isoformat()
        readings = [wh for d, wh in daily.items() if d >= start]
        summary[period] = round(sum(readings), 1)
        summary["coverage"][period] = len(readings)
    return summary


def _energy_payload(store, bucket, day=None):
    with lock:
        today = dt.date.today()
        days = [(today - dt.timedelta(days=n)).isoformat() for n in range(6, -1, -1)]
        by_minute = dict(store["minutes"])
        if bucket:
            by_minute[bucket[0]] = round(bucket[1] / bucket[2], 1)
        if day:
            d0 = dt.date.fromisoformat(day)
            x0 = dt.datetime(d0.year, d0.month, d0.day).timestamp()
            x1 = (dt.datetime.combine(d0, dt.time.min) + dt.timedelta(days=1)).timestamp()
        else:
            x1 = time.time()
            x0 = x1 - 86400
        mins = [
            [ts, by_minute[ts]]
            for ts in sorted(by_minute)
            if x0 <= ts < x1 and 0 <= by_minute[ts] <= MAX_POWER_WATTS
        ]
        return {
            "daily": [[d, round(store["daily"].get(d, 0), 1)] for d in days],
            "recorded_days": [d for d in days if d in store["daily"]],
            "minutes": mins,
            "window": [x0, x1],
            "day": day,
        }


def energy_payload(day=None, index=0):
    entry = _plug_entry(index)
    return _energy_payload(entry["store"], entry["min_bucket"], day)


def meter_energy_payload(day=None):
    return _energy_payload(METER_ENERGY, _meter_min_bucket, day)


def _hour_label(hour):
    hour %= 24
    return f"{hour % 12 or 12}:00 {'AM' if hour < 12 else 'PM'}"


def stats_payload(device="plug", view="day", date_str=None, start_str=None, end_str=None):
    sync_all_manual_history()
    if device == "meter":
        store = METER_ENERGY
    else:
        plug_index = parse_plug_index(device)
        store = _plug_entry(0 if plug_index is None else plug_index)["store"]
    today = dt.date.today()
    with lock:
        daily = {d: wh for d, wh in store["daily"].items() if d <= today.isoformat()}
        hourly = store.get("hourly", {})
        if view == "range":
            try:
                d2 = dt.date.fromisoformat(end_str) if end_str else today
            except Exception:
                d2 = today
            default_start = dt.date.fromordinal(max(1, d2.toordinal() - 6))
            try:
                d1 = dt.date.fromisoformat(start_str) if start_str else default_start
            except ValueError:
                d1 = default_start
            if d1 > d2:
                d1, d2 = d2, d1
            d2 = min(d2, today)
            d1 = min(d1, d2)
            if (d2 - d1).days > 365:
                d1 = d2 - dt.timedelta(days=365)
            bars = []
            cur = d1
            while cur <= d2:
                ds = cur.isoformat()
                bars.append({
                    "key": ds,
                    "label": cur.strftime("%b %d").replace(" 0", " "),
                    "wh": round(daily.get(ds, 0), 1),
                    "recorded": ds in daily,
                })
                cur += dt.timedelta(days=1)
            mid = d1 + dt.timedelta(days=(d2 - d1).days // 2)
            fmt = lambda d: d.strftime("%b %d").replace(" 0", " ")
            return {
                "view": "range",
                "start": d1.isoformat(),
                "end": d2.isoformat(),
                "title": f"{fmt(d1)} – {fmt(d2)}",
                "total_wh": round(sum(b["wh"] for b in bars), 1),
                "has_data": any(b["key"] in daily for b in bars),
                "bars": bars,
                "axis": [fmt(d1), fmt(mid), fmt(d2)],
                "can_next": False,
            }
        if view == "month":
            try:
                y, m = map(int, (date_str or "").split("-"))
                if not (1 <= y <= 9999 and 1 <= m <= 12):
                    raise ValueError
            except Exception:
                y, m = today.year, today.month
            ndays = calendar.monthrange(y, m)[1]
            bars = []
            for dn in range(1, ndays + 1):
                ds = f"{y:04d}-{m:02d}-{dn:02d}"
                bars.append({
                    "key": ds,
                    "label": dt.date(y, m, dn).strftime("%b %d").replace(" 0", " "),
                    "wh": round(daily.get(ds, 0), 1),
                    "recorded": ds in daily,
                })
            return {
                "view": "month",
                "date": f"{y:04d}-{m:02d}",
                "title": dt.date(y, m, 1).strftime("%b %Y"),
                "has_data": any(b["key"] in daily for b in bars),
                "total_wh": round(sum(b["wh"] for b in bars), 1),
                "bars": bars,
                "axis": ["1", str(ndays // 2), str(ndays)],
                "can_next": (y, m) < (today.year, today.month),
            }
        if view == "year":
            try:
                y = int(date_str)
                if not 1 <= y <= 9999:
                    raise ValueError("Invalid year")
            except Exception:
                y = today.year
            bars = []
            for m in range(1, 13):
                prefix = f"{y:04d}-{m:02d}-"
                wh = round(sum(v for k, v in daily.items() if k.startswith(prefix)), 1)
                bars.append({
                    "key": f"{y:04d}-{m:02d}",
                    "label": dt.date(y, m, 1).strftime("%b %Y"),
                    "wh": wh,
                    "recorded": any(key.startswith(prefix) for key in daily),
                })
            return {
                "view": "year",
                "date": f"{y:04d}",
                "title": f"{y:04d}",
                "has_data": any(key.startswith(f"{y:04d}-") for key in daily),
                "total_wh": round(sum(b["wh"] for b in bars), 1),
                "bars": bars,
                "axis": ["Jan", "Jun", "Dec"],
                "can_next": y < today.year,
            }
        try:
            d = dt.date.fromisoformat(date_str) if date_str else today
        except Exception:
            d = today
        ds = d.isoformat()
        bars = []
        for h in range(24):
            hk = f"{ds}T{h:02d}"
            bars.append({
                "key": f"{h:02d}",
                "label": f"{_hour_label(h)} – {_hour_label(h + 1)}",
                "wh": round(hourly.get(hk, 0), 1),
                "recorded": hk in hourly,
            })
        hourly_sum = round(sum(b["wh"] for b in bars), 1)
        total_wh = round(daily.get(ds, hourly_sum), 1)
        return {
            "view": "day",
            "date": ds,
            "title": d.strftime("%b %d").replace(" 0", " "),
            "total_wh": total_wh,
            "has_data": ds in daily or any(key.startswith(ds + "T") for key in hourly),
            "bars": bars,
            "axis": [_hour_label(h) for h in (0, 12, 24)],
            "can_next": d < today,
        }


def usage_summary():
    sync_all_manual_history()
    with lock:
        plug_usages = [usage(entry["store"]) for entry in PLUG_STORES]
        first_store = PLUG_STORES[0]["store"] if PLUG_STORES else ENERGY
        return {
            "today_wh": round(first_store["daily"].get(dt.date.today().isoformat(), 0), 1),
            "usage": plug_usages[0] if plug_usages else usage(ENERGY),
            "plug_usages": plug_usages,
            "meter_usage": usage(METER_ENERGY),
        }
