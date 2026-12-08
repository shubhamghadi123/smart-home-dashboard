import os
import unittest
from pathlib import Path
from unittest import mock

_ROOT = Path(__file__).resolve().parent.parent
if not (_ROOT / "config" / "config.json").is_file():
    os.environ.setdefault("SMARTHOME_CONFIG", str(_ROOT / "config" / "config.example.json"))

from backend import devices, voltas_cloud


class VoltasAcTests(unittest.TestCase):
    def test_normalize_maps_shadow_fields_and_user_config(self):
        client = voltas_cloud.VoltasCloud({"phone": "9999999999", "password": "secret"})
        norm = client._normalize({
            "connected": True,
            "state": {
                "pow": 1,
                "stemp": 22,
                "mode": 0,
                "fspd": 3,
                "lamp": 1,
                "eco": 0,
                "sleep": 1,
                "turbo": 0,
                "vswing": 1,
                "hswing": 0,
                "adj": 4,
                "on_timer": 0,
                "off_timer": 45,
                "ctemp": 27.5,
            },
            "user_config": {"adaptive_cooling": True},
        })
        self.assertEqual(
            norm,
            {
                "power": True,
                "temp": 22,
                "mode": "Cool",
                "fan": "Auto",
                "online": True,
                "lamp": True,
                "saver": False,
                "sleep": True,
                "turbo": False,
                "vertical": True,
                "horizontal": False,
                "capacity": "1.0",
                "ai": True,
                "on_timer": 0,
                "off_timer": 45,
                "room_temp": 27.5,
            },
        )

    def test_command_fields_validates_controls_and_rejects_readonly_ai(self):
        client = voltas_cloud.VoltasCloud({"phone": "9999999999", "password": "secret"})
        self.assertEqual(client._command_fields("power", True), {"pow": 1})
        self.assertEqual(client._command_fields("temp", 25), {"stemp": 25})
        self.assertEqual(client._command_fields("mode", "Dry"), {"mode": 2})
        self.assertEqual(client._command_fields("fan", "Silent"), {"fspd": 4})
        self.assertEqual(client._command_fields("saver", True), {"eco": 1})
        self.assertEqual(client._command_fields("capacity", "1.3"), {"adj": 2})
        self.assertEqual(client._command_fields("off_timer", 90), {"off_timer": 90})

        for control, bad in (
            ("power", 1),
            ("temp", 15),
            ("temp", 31),
            ("temp", True),
            ("mode", "Heat"),
            ("fan", "Turbo"),
            ("capacity", "2.0"),
            ("on_timer", -1),
            ("off_timer", 1441),
            ("ai", True),
            ("unknown", 1),
        ):
            with self.assertRaises(ValueError):
                client._command_fields(control, bad)

    def test_devices_apply_ac_updates_state_and_requires_config(self):
        saved = dict(devices.STATE)
        try:
            devices.STATE["ac"] = {"name": "Voltas AC", "configured": False, "online": False}
            with mock.patch.object(voltas_cloud, "configured", return_value=False):
                with self.assertRaises(RuntimeError):
                    devices.apply("ac", {"power": True})

            with mock.patch.object(voltas_cloud, "configured", return_value=True), \
                 mock.patch.object(voltas_cloud, "ac_request", return_value={"state": {"power": True, "temp": 23, "online": True}}) as ac_req, \
                 mock.patch.object(devices, "notify_state_change") as notify:
                devices.apply("ac", {"power": True, "temp": 23})
                self.assertEqual(ac_req.call_count, 2)
                self.assertTrue(devices.STATE["ac"]["power"])
                self.assertEqual(devices.STATE["ac"]["temp"], 23)
                notify.assert_called_once()
        finally:
            devices.STATE.update(saved)
