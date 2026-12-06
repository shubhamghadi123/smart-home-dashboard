"""Read Tuya energy and power reports, one calendar day at a time."""

import base64
import datetime as dt


MAX_METER_VOLTAGE = 500.0
MAX_METER_CURRENT = 150.0
MAX_METER_POWER = 25_000


def decode_phase_a(b64):
    raw = base64.b64decode(b64)
    if len(raw) < 8:
        return {}
    voltage = round(int.from_bytes(raw[0:2], "big") / 10, 1)
    current = round(int.from_bytes(raw[2:5], "big") / 1000, 3)
    power = int.from_bytes(raw[5:8], "big")
    if voltage > MAX_METER_VOLTAGE or current > MAX_METER_CURRENT or power > MAX_METER_POWER:
        return {}
    return {
        "voltage": voltage,
        "current": current,
        "power": power,
    }


def _history_reports(cloud, device_id, codes, start_ms, end_ms):
    """Yield all matching reports in a fixed, half-open interval."""
    cursor = None
    seen_cursors = set()
    while True:
        response = cloud.getdevicelog(
            device_id, start=start_ms, end=end_ms - 1, evtype=7, size=100,
            max_fetches=1, start_row_key=cursor, params={"codes": codes},
        ) or {}
        page = response.get("result")
        if response.get("success") is not True or not isinstance(page, dict):
            code = response.get("code") or response.get("Err") or "unknown"
            raise RuntimeError(f"Tuya log request failed (code {code})")
        if not isinstance(page.get("logs"), list) or not isinstance(page.get("has_next"), bool):
            raise RuntimeError("Tuya returned an incomplete log page")
        yield from page["logs"]
        if not page["has_next"]:
            return
        cursor = page.get("next_row_key")
        if not cursor or cursor in seen_cursors:
            raise RuntimeError("Tuya returned a missing or repeated log cursor")
        seen_cursors.add(cursor)


def _history_day(cloud, device_id, meter, start_ms, end_ms, previous_counter):
    energy_code, power_code = ("forward_energy_total", "phase_a") if meter else ("add_ele", "cur_power")
    reports = set()
    for row in _history_reports(cloud, device_id, f"{energy_code},{power_code}", start_ms, end_ms):
        try:
            stamp = int(row["event_time"])
            code = row["code"]
            if not start_ms <= stamp < end_ms or code not in (energy_code, power_code):
                continue
            if code == "phase_a":
                value = decode_phase_a(row["value"]).get("power")
            else:
                value = int(row["value"])
            if value is not None and value >= 0:
                reports.add((stamp, code, value))
        except (KeyError, TypeError, ValueError, OverflowError):
            continue

    hourly = {}
    minutes = {}
    # Pages arrive newest first and can overlap. Differences need chronological counters.
    for stamp, code, value in sorted(reports):
        if code == energy_code:
            wh = value
            if meter:
                baseline, previous_counter = previous_counter, value
                if baseline is None or value < baseline:
                    continue
                wh = (value - baseline) * 10
            hour = dt.datetime.fromtimestamp(stamp / 1000).strftime("%Y-%m-%dT%H")
            hourly[hour] = hourly.get(hour, 0) + wh
        else:
            minute = stamp // 60000 * 60
            bucket = minutes.setdefault(minute, [0, 0])
            bucket[0] += value if meter else value / 10
            bucket[1] += 1
    return hourly, minutes, previous_counter


def history_days(cloud, device, device_id, checkpoint, end_ms):
    """Yield daily Wh, hourly Wh, minute power buckets and a completed-day checkpoint."""
    meter = device == "meter"
    start_ms = end_ms - 7 * 86400 * 1000
    previous_counter = None
    until_ms = checkpoint.get("until_ms", 0)
    if checkpoint.get("device_id") == device_id and start_ms <= until_ms <= end_ms:
        start_ms = until_ms
        previous_counter = checkpoint.get("meter_counter")

    while start_ms < end_ms:
        day = dt.date.fromtimestamp(start_ms / 1000)
        midnight = dt.datetime.combine(day + dt.timedelta(days=1), dt.time.min)
        midnight_ms = int(midnight.timestamp() * 1000)
        stop_ms = min(midnight_ms, end_ms)
        hourly, minutes, previous_counter = _history_day(
            cloud, device_id, meter, start_ms, stop_ms, previous_counter,
        )
        daily = {day.isoformat(): sum(hourly.values())} if hourly else {}
        # Re-read the current day on refresh so partial totals are never added twice.
        checkpoint = None
        if stop_ms == midnight_ms:
            checkpoint = {"device_id": device_id, "until_ms": stop_ms}
            if meter:
                checkpoint["meter_counter"] = previous_counter
        yield daily, hourly, minutes, checkpoint
        start_ms = stop_ms
