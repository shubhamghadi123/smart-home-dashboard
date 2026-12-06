import datetime as dt
import io
import json
import os
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

_ROOT = Path(__file__).resolve().parent.parent
if not (_ROOT / "config" / "config.json").is_file():
    os.environ.setdefault("SMARTHOME_CONFIG", str(_ROOT / "config" / "config.example.json"))

from backend import devices, energy, server, settings


class MultiPlugTests(unittest.TestCase):
    def test_plug_configs_accepts_object_list_and_plugs_key(self):
        p1 = {"name": "PC Socket", "ip": "192.168.0.53", "id": "id1", "key": "k1"}
        p2 = {"name": "Desk Socket", "ip": "192.168.0.55", "id": "id2", "key": "k2"}
        self.assertEqual(settings.plug_configs({"plug": p1}), [p1])
        self.assertEqual(settings.plug_configs({"plug": [p1, p2]}), [p1, p2])
        self.assertEqual(settings.plug_configs({"plugs": [p1, p2]}), [p1, p2])
        self.assertEqual(settings.plug_configs({"plug": p1, "plugs": [p2]}), [p1, p2])
        self.assertEqual(settings.plug_configs({}), [])

    def test_plug_files_keep_index_zero_legacy_paths_and_isolate_others(self):
        self.assertEqual(settings.plug_energy_file(0, {"id": "abc"}), settings.ENERGY_FILE)
        self.assertEqual(settings.plug_manual_file(0, {"id": "abc"}), settings.PLUG_MANUAL_FILE)
        self.assertEqual(
            settings.plug_energy_file(1, {"id": "dev-2"}),
            settings.DATA_DIR / "plug_dev-2_energy.json",
        )
        self.assertEqual(
            settings.plug_energy_file(2, {"id": ""}),
            settings.DATA_DIR / "plug_idx_2_energy.json",
        )

    def test_parse_plug_index(self):
        self.assertEqual(energy.parse_plug_index("plug"), 0)
        self.assertEqual(energy.parse_plug_index("plug:0"), 0)
        self.assertEqual(energy.parse_plug_index("plug:2"), 2)
        self.assertIsNone(energy.parse_plug_index("meter"))
        self.assertIsNone(energy.parse_plug_index("plug:abc"))
        self.assertIsNone(energy.parse_plug_index("plug:-1"))

    def test_per_plug_energy_stores_remain_isolated(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            e0 = energy._new_plug_entry(root / "energy.json", root / "m0.json")
            e1 = energy._new_plug_entry(root / "plug_1.json", root / "m1.json")
            e0["store"]["daily"]["2026-12-06"] = 150.0
            e1["store"]["daily"]["2026-12-06"] = 420.0
            with mock.patch.object(energy, "PLUG_STORES", [e0, e1]), \
                 mock.patch.object(energy, "ENERGY", e0["store"]), \
                 mock.patch.object(energy, "_DEFAULT_PLUG_ENTRY", e0):
                p0 = energy.energy_payload("2026-12-06", index=0)
                p1 = energy.energy_payload("2026-12-06", index=1)
                s1 = energy.stats_payload("plug:1", "day", "2026-12-06")
                self.assertEqual(dict(p0["daily"]).get("2026-12-06"), 150.0)
                self.assertEqual(dict(p1["daily"]).get("2026-12-06"), 420.0)
                self.assertEqual(s1["total_wh"], 420.0)

    def test_snapshot_includes_legacy_plug_object_and_plugs_list(self):
        plug0 = {"id": 0, "name": "PC Socket", "ip": "192.168.0.53", "configured": True, "online": False}
        plug1 = {"id": 1, "name": "TV Socket", "ip": "192.168.0.55", "configured": True, "online": False}
        saved = dict(devices.STATE)
        try:
            devices.STATE["lights"] = []
            devices.STATE["plugs"] = [plug0, plug1]
            devices.STATE["meter"] = {}
            snap = devices.snapshot()
            self.assertEqual(snap["plug"], plug0)
            self.assertEqual(snap["plugs"], [plug0, plug1])
        finally:
            devices.STATE.update(saved)

    def test_plug_partial_dps_push_preserves_telemetry(self):
        plug = devices.Plug({"id": "x", "ip": "127.0.0.1", "key": "k"})
        full = plug._parse({"1": True, "18": 500, "19": 1200, "20": 2300}, reset=True)
        self.assertEqual(
            full,
            {"on": True, "power": 120.0, "voltage": 230.0, "current": 0.5, "fault": 0, "countdown": 0},
        )
        pushed = plug._parse({"1": False}, reset=False)
        self.assertEqual(pushed["on"], False)
        self.assertEqual(pushed["voltage"], 230.0)
        with_cd = plug._parse({"9": 900}, reset=False)
        self.assertEqual(with_cd["countdown"], 900)

    def test_notify_state_change_wakes_waiter_and_sse_streams_payload(self):
        seq0 = devices.wait_for_change(-1, timeout=0)
        woke = []

        def waiter():
            woke.append(devices.wait_for_change(seq0, timeout=2))

        t = threading.Thread(target=waiter)
        t.start()
        devices.notify_state_change()
        t.join(timeout=2)
        self.assertEqual(len(woke), 1)
        self.assertGreater(woke[0], seq0)

        out = io.BytesIO()
        handler = type(
            "H",
            (server.DashboardHandler,),
            {
                "__init__": lambda s: [
                    setattr(s, k, v)
                    for k, v in (
                        ("path", "/api/events"),
                        ("rfile", io.BytesIO()),
                        ("wfile", out),
                        ("headers", {}),
                        ("request_version", "HTTP/1.1"),
                        ("requestline", "GET /api/events"),
                        ("client_address", ("127.0.0.1", 0)),
                    )
                ]
                and None
            },
        )()

        orig_wait = devices.wait_for_change

        def wait_once(last_seq, timeout=15):
            if last_seq != -1:
                server._stop_event.set()
                return last_seq
            return orig_wait(last_seq, timeout=0)

        server._stop_event.clear()
        try:
            with mock.patch.object(devices, "wait_for_change", side_effect=wait_once):
                handler.do_GET()
        finally:
            server._stop_event.clear()

        raw = out.getvalue().decode("utf-8")
        self.assertIn("Content-Type: text/event-stream", raw)
        data_line = next(line for line in raw.splitlines() if line.startswith("data: "))
        payload = json.loads(data_line.removeprefix("data: "))
        self.assertIn("plugs", payload)
        self.assertIn("plug", payload)

    def test_record_meter_ignores_missing_or_stale_baseline(self):
        fake_meter = {"daily": {}, "hourly": {}, "minutes": [], "last_kwh": 24.78}
        now = time.time()
        today = dt.datetime.fromtimestamp(now).date().isoformat()
        hour = dt.datetime.fromtimestamp(now).strftime("%Y-%m-%dT%H")
        with mock.patch.object(energy, "METER_ENERGY", fake_meter), \
             mock.patch.object(energy, "_meter_min_bucket", None), \
             mock.patch.object(energy.time, "time", return_value=now):
            # Missing last_kwh_ts: sets baseline without dumping (26.65 - 24.78) * 1000.
            energy.record_meter({"energy_kwh": 26.65})
            self.assertEqual(fake_meter["daily"], {})
            self.assertEqual(fake_meter["hourly"], {})
            self.assertEqual(fake_meter["last_kwh"], 26.65)
            self.assertEqual(fake_meter["last_kwh_ts"], now)

            # Stale last_kwh_ts (> 15m old): resets baseline without dumping spike.
            fake_meter["last_kwh_ts"] = now - energy.METER_MAX_GAP_SECS - 60
            energy.record_meter({"energy_kwh": 28.00})
            self.assertEqual(fake_meter["daily"], {})
            self.assertEqual(fake_meter["last_kwh"], 28.00)

            # Fresh last_kwh_ts (<= 15m): records rounded delta accurately.
            fake_meter["last_kwh_ts"] = now - 30
            energy.record_meter({"energy_kwh": 28.12})
            self.assertEqual(fake_meter["daily"][today], 120.0)
            self.assertEqual(fake_meter["hourly"][hour], 120.0)

    def test_record_meter_ignores_out_of_range_power(self):
        fake_meter = {"daily": {}, "hourly": {}, "minutes": [], "last_kwh": None, "last_kwh_ts": None}
        now = 1_700_000_000
        with mock.patch.object(energy, "METER_ENERGY", fake_meter), \
             mock.patch.object(energy, "_meter_min_bucket", None), \
             mock.patch.object(energy.time, "time", return_value=now):
            energy.record_meter({"power": 16_777_215})
            self.assertIsNone(energy._meter_min_bucket)
            energy.record_meter({"power": 320})
            self.assertEqual(energy._meter_min_bucket, [now // 60 * 60, 320, 1])

    def test_sanitize_minutes_strips_spikes_on_load(self):
        store = {"minutes": [[1_700_000_000, 310.5], [1_700_000_060, 1_170_024.5], [1_700_000_120, 420.0]]}
        energy._sanitize_minutes(store)
        self.assertEqual(store["minutes"], [[1_700_000_000, 310.5], [1_700_000_120, 420.0]])

    def test_plug_countdown_apply_and_validation(self):
        plug0 = devices.Plug({"id": "id0", "ip": "127.0.0.1", "key": "k0"})
        plug1 = devices.Plug({"id": "id1", "ip": "127.0.0.2", "key": "k1"})
        saved = dict(devices.STATE)
        try:
            devices.STATE["plugs"] = [{"on": False}, {"on": False}]
            with mock.patch.object(devices, "PLUGS", [plug0, plug1]), \
                 mock.patch.object(plug1, "configured", return_value=True), \
                 mock.patch.object(plug1, "set_countdown") as set_cd, \
                 mock.patch.object(devices, "poll_plug") as poll:
                devices.apply("plug:1", {"state": True, "countdown": 900})
                set_cd.assert_called_once_with(900, turn_on=True)
                poll.assert_called_once_with(1)

                # "Off after" while socket is off is rejected so firmware won't schedule turn-on.
                with self.assertRaises(ValueError):
                    devices.apply("plug:1", {"countdown": 900})

                # "Off after" succeeds once socket is on.
                set_cd.reset_mock()
                poll.reset_mock()
                devices.STATE["plugs"][1]["on"] = True
                devices.apply("plug:1", {"countdown": 900})
                set_cd.assert_called_once_with(900, turn_on=False)
                poll.assert_called_once_with(1)

                set_cd.reset_mock()
                poll.reset_mock()
                devices.apply("plug:1", {"countdown": 0})
                set_cd.assert_called_once_with(0, turn_on=False)
                poll.assert_called_once_with(1)

                for bad in ({"countdown": -1}, {"countdown": 86401}, {"countdown": True}, {"countdown": "60"}):
                    with self.assertRaises(ValueError):
                        devices.apply("plug:1", bad)
        finally:
            devices.STATE.update(saved)
