import io
import json
import os
import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

if not (ROOT / "config" / "config.json").is_file() and not os.environ.get("SMARTHOME_CONFIG"):
    os.environ["SMARTHOME_CONFIG"] = str(ROOT / "config" / "config.example.json")

from backend import notifications


class _FakeClock:
    def __init__(self, start=100.0):
        self.t = start

    def __call__(self):
        return self.t

    def advance(self, seconds):
        self.t += seconds


class _FakeHttpResponse(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()


class NotificationsTests(unittest.TestCase):
    def test_tracker_sends_initial_and_repeats_every_five_minutes(self):
        clock = _FakeClock(1000.0)
        tracker = notifications.GeyserAlertTracker(repeat_seconds=300, now_fn=clock)

        # Offline or OFF emits nothing
        self.assertIsNone(tracker.evaluate({"name": "Geyser Socket", "online": False, "on": True}))
        self.assertIsNone(tracker.evaluate({"name": "Geyser Socket", "online": True, "on": False, "power": 0}))

        # Immediate alert when turned ON
        ev = tracker.evaluate({"name": "Geyser Socket", "online": True, "on": True, "power": 2045.4})
        self.assertEqual(ev, ("initial", "Geyser is ON", "Your geyser is ON (2045 W)."))

        # Before 5 minutes -> no duplicate alert
        clock.advance(299.0)
        self.assertIsNone(tracker.evaluate({"name": "Geyser Socket", "online": True, "on": True, "power": 2040}))

        # Transient offline flicker does not clear timer or fire duplicate initial alert
        self.assertIsNone(tracker.evaluate({"name": "Geyser Socket", "online": False, "on": True}))

        # At 5 minutes -> first reminder
        clock.advance(1.0)
        ev2 = tracker.evaluate({"name": "Geyser Socket", "online": True, "on": True, "power": 2030})
        self.assertEqual(ev2, ("reminder", "Geyser is still ON", "Your geyser has been ON for 5 min (2030 W)."))

        # At 10 minutes -> second reminder
        clock.advance(300.0)
        ev3 = tracker.evaluate({"name": "Geyser Socket", "online": True, "on": True, "power": 2010})
        self.assertEqual(ev3, ("reminder", "Geyser is still ON", "Your geyser has been ON for 10 min (2010 W)."))

        # Turning OFF resets state; next ON triggers fresh initial alert
        self.assertIsNone(tracker.evaluate({"name": "Geyser Socket", "online": True, "on": False, "power": 0}))
        clock.advance(30.0)
        ev4 = tracker.evaluate({"name": "Geyser Socket", "online": True, "on": True, "power": 1990})
        self.assertEqual(ev4, ("initial", "Geyser is ON", "Your geyser is ON (1990 W)."))

    def test_find_geyser_plug_prefers_exact_name_and_falls_back(self):
        plugs = [
            {"name": "PC Socket", "online": True, "on": False},
            {"name": "Geyser Socket", "online": True, "on": True},
        ]
        self.assertEqual(notifications.find_geyser_plug(plugs, "Geyser Socket")["name"], "Geyser Socket")
        self.assertEqual(notifications.find_geyser_plug(plugs, "Bathroom Geyser")["name"], "Geyser Socket")
        self.assertIsNone(notifications.find_geyser_plug([{"name": "PC Socket"}], "Geyser Socket"))

    def test_send_notification_posts_to_ntfy_and_telegram(self):
        captured = []

        def fake_urlopen(req, timeout=8):
            captured.append((req.full_url, dict(req.header_items()), req.data, timeout))
            return _FakeHttpResponse(b'{"ok":true}')

        cfg = {
            "notifications": {
                "ntfy_url": "https://ntfy.sh/",
                "ntfy_topic": "/smarthome-geyser",
                "ntfy_token": "tk_secret",
                "telegram_bot_token": "123:abc",
                "telegram_chat_id": "999",
            }
        }
        self.assertTrue(notifications.configured(cfg))

        with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
            sent = notifications.send_notification("Geyser is ON", "Your geyser is ON (2000 W).", cfg=cfg)

        self.assertEqual(sent, ["ntfy", "telegram"])
        self.assertEqual(len(captured), 2)
        self.assertEqual(captured[0][0], "https://ntfy.sh/smarthome-geyser")
        self.assertEqual(captured[0][1]["Authorization"], "Bearer tk_secret")
        self.assertEqual(captured[1][0], "https://api.telegram.org/bot123:abc/sendMessage")
        tg_body = json.loads(captured[1][2].decode("utf-8"))
        self.assertEqual(tg_body, {"chat_id": "999", "text": "Geyser is ON\nYour geyser is ON (2000 W)."})


if __name__ == "__main__":
    unittest.main()
