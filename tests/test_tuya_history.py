import base64
import datetime as dt
import unittest

from backend.tuya_history import decode_phase_a, history_days


def timestamp(day, hour=0):
    return int(dt.datetime(2026, 1, day, hour).timestamp() * 1000)


def report(stamp, code, value):
    return {"event_time": stamp, "code": code, "value": value}


class DeviceLogs:
    server_time_offset = 0

    def __init__(self, rows, fail_after_first_page=False):
        self.rows = sorted(rows, key=lambda row: row["event_time"], reverse=True)
        self.fail_after_first_page = fail_after_first_page
        self.requests = []

    def getdevicelog(self, device_id, *, start, end, evtype, size, max_fetches, start_row_key, params):
        self.requests.append((start, end, start_row_key))
        if self.fail_after_first_page and start_row_key:
            return {"success": False, "code": 429}
        codes = params["codes"].split(",")
        rows = [row for row in self.rows if start <= row["event_time"] <= end and row["code"] in codes]
        offset = int(start_row_key or 0)
        page = rows[offset:offset + size]
        more = offset + len(page) < len(rows)
        return {"success": True, "result": {
            "logs": page, "has_next": more,
            "next_row_key": str(offset + len(page)) if more else None,
        }}


class TuyaHistoryTests(unittest.TestCase):
    def test_empty_store_reads_all_seven_days_and_more_than_fifty_pages(self):
        rows = [report(timestamp(day, 1), "add_ele", 12) for day in range(6, 13)]
        rows.extend(report(timestamp(11, 2) + i, "add_ele", 1) for i in range(5100))
        rows.append(rows[-1])  # Duplicate report returned by the provider.
        rows.extend([report(timestamp(11, 3), "cur_power", 100), report(timestamp(11, 3) + 1000, "cur_power", 200)])
        rows.append(report(timestamp(5, 12) - 1, "add_ele", 999))  # Outside the rolling week.
        cloud = DeviceLogs(rows)
        days = list(history_days(cloud, "plug", "test-plug", {}, timestamp(12, 12)))
        totals = {key: wh for daily, _, _, _ in days for key, wh in daily.items()}
        self.assertEqual(totals, {f"2026-01-{day:02}": 5112 if day == 11 else 12 for day in range(6, 13)})
        _, hourly, minutes, checkpoint = days[-2]
        self.assertEqual(hourly["2026-01-11T02"], 5100)
        self.assertEqual(minutes[timestamp(11, 3) // 1000], [30, 2])
        self.assertEqual(checkpoint["until_ms"], timestamp(12))
        self.assertIsNone(days[-1][3])
        self.assertGreater(sum(start == timestamp(11) for start, _, _ in cloud.requests), 50)

    def test_meter_keeps_counter_across_midnight_retry_and_counter_reset(self):
        phase = base64.b64encode(bytes(5) + (40).to_bytes(3, "big")).decode()
        cloud = DeviceLogs([
            report(timestamp(10, 23), "forward_energy_total", 100),
            report(timestamp(11), "forward_energy_total", 104),
            report(timestamp(11, 3), "forward_energy_total", 2),  # Meter reset.
            report(timestamp(11, 4), "forward_energy_total", 5),
            report(timestamp(11, 4), "phase_a", phase),
            report(timestamp(12, 8), "forward_energy_total", 5),
        ])
        days = list(history_days(cloud, "meter", "test-meter", {}, timestamp(12, 12)))
        daily, hourly, minutes, progress = days[-2]
        self.assertEqual(daily, {"2026-01-11": 70})
        self.assertEqual(hourly["2026-01-11T00"], 40)
        self.assertEqual(minutes[timestamp(11, 4) // 1000], [40, 1])
        self.assertEqual(days[-1][0], {"2026-01-12": 0})
        cloud.requests.clear()
        self.assertEqual(list(history_days(cloud, "meter", "test-meter", progress, timestamp(12, 12))), days[-1:])
        self.assertEqual(cloud.requests[0][0], timestamp(12))

    def test_failed_page_does_not_checkpoint_partial_day(self):
        cloud = DeviceLogs([report(timestamp(11, 5) + i, "add_ele", 1) for i in range(101)], True)
        done = []
        with self.assertRaisesRegex(RuntimeError, "429"):
            done.extend(history_days(cloud, "plug", "test-plug", {}, timestamp(12, 12)))
        checkpoint = done[-1][3]
        self.assertEqual(checkpoint["until_ms"], timestamp(11))
        cloud.fail_after_first_page = False
        retried = list(history_days(cloud, "plug", "test-plug", checkpoint, timestamp(12, 12)))
        self.assertEqual(retried[0][0], {"2026-01-11": 101})
        self.assertEqual(retried[1][0], {})

    def test_decode_phase_a_rejects_corrupted_telemetry_spikes(self):
        valid_raw = (2300).to_bytes(2, "big") + (1500).to_bytes(3, "big") + (345).to_bytes(3, "big")
        self.assertEqual(
            decode_phase_a(base64.b64encode(valid_raw).decode()),
            {"voltage": 230.0, "current": 1.5, "power": 345},
        )
        corrupt_power = (2300).to_bytes(2, "big") + (1500).to_bytes(3, "big") + bytes([0xFF, 0xFF, 0xFF])
        self.assertEqual(decode_phase_a(base64.b64encode(corrupt_power).decode()), {})
        corrupt_voltage = (9999).to_bytes(2, "big") + (1500).to_bytes(3, "big") + (345).to_bytes(3, "big")
        self.assertEqual(decode_phase_a(base64.b64encode(corrupt_voltage).decode()), {})
        corrupt_current = (2300).to_bytes(2, "big") + (200000).to_bytes(3, "big") + (345).to_bytes(3, "big")
        self.assertEqual(decode_phase_a(base64.b64encode(corrupt_current).decode()), {})
