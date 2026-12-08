"""Voltas Intelligence cloud backend for the dashboard's AC tab.

Uses Voltas Intelligence HTTP API for login + reading device state and
AWS IoT MQTT (Device Shadow) for sending commands.
Credentials live in config/config.json under "ac" (gitignored).
"""

import base64
import json
import os
import sys
import threading
import time

try:
    import requests
except ImportError:
    requests = None

from .settings import AC_STATE_FILE, CFG

API_BASE = "https://prod-intelligence.voltas.com"
MODEL = "4504075"
STATE_CACHE_TTL = 4.0  # seconds; avoids hammering the API on dashboard polls
TOKEN_MARGIN = 60      # refresh the access token this many seconds early

CAPABILITIES = {
    "power": True,
    "temp": list(range(16, 31)),
    "mode": ["Cool", "Dry", "Fan"],
    "fan": ["Low", "Mid", "High", "Auto", "Silent"],
}
DEFAULT_STATE = {
    "power": False,
    "temp": 24,
    "mode": "Cool",
    "fan": "Auto",
    "capacity": "Off",
    "ai": False,
    "lamp": False,
    "saver": False,
    "sleep": False,
    "turbo": False,
    "vertical": False,
    "horizontal": True,
    "on_timer": 0,
    "off_timer": 0,
}

DEFAULT_MODE_MAP = {"Cool": 0, "Dry": 2, "Fan": 3}
DEFAULT_FAN_MAP = {"Low": 0, "Mid": 1, "High": 2, "Auto": 3, "Silent": 4}

BOOL_CONTROL_MAP = {
    "lamp": "lamp",        # display light
    "saver": "eco",        # energy saver
    "sleep": "sleep",
    "turbo": "turbo",
    "vertical": "vswing",  # vertical swing
    "horizontal": "hswing",  # horizontal swing
}

CAPACITY_TO_ADJ = {"Off": 0, "1.6": 1, "1.3": 2, "1.2": 3, "1.0": 4, "0.7": 5}
ADJ_TO_CAPACITY = {v: k for k, v in CAPACITY_TO_ADJ.items()}


def _cfg():
    return CFG.get("ac") or {}


def configured():
    cfg = _cfg()
    return bool(cfg.get("phone") and cfg.get("password"))


class VoltasCloud:
    """Session holder: HTTP auth + state reads, AWS IoT MQTT commands. Thread-safe."""

    def __init__(self, cfg):
        self.cfg = cfg
        self.phone = str(cfg.get("phone") or "").strip()
        self.password = str(cfg.get("password") or "")
        self.country_code = str(cfg.get("country_code") or "91").strip()
        self.region_cfg = cfg.get("region")
        self.thing_id = cfg.get("thing_id")      # auto-discovered if missing
        self.home_id = cfg.get("home_id")        # auto-discovered if missing
        self.client_id = cfg.get("client_id")    # AWS IoT MQTT client id (optional)

        self.mode_to_int = {**DEFAULT_MODE_MAP, **(cfg.get("mode_map") or {})}
        self.fan_to_int = {**DEFAULT_FAN_MAP, **(cfg.get("fan_map") or {})}
        self.int_to_mode = {v: k for k, v in self.mode_to_int.items()}
        self.int_to_fan = {v: k for k, v in self.fan_to_int.items()}

        self._lock = threading.RLock()
        self._http = requests.Session() if requests is not None else None
        if self._http is not None:
            self._http.headers["User-Agent"] = "voltas-dashboard/1.0"

        self._access_token = None
        self._token_exp = 0.0
        self._user_id = None
        self._aws = None            # (endpoint, access_key, secret, region)

        self._mqtt = None           # awscrt mqtt connection
        self._mqtt_aws = None       # creds the current mqtt conn was built with

        self._state_cache = None    # (ts, normalized_state)

    # ---------------------------------------------------------------- auth / http
    def _login(self):
        if requests is None or self._http is None:
            raise RuntimeError("requests is not installed. Run: pip install -r backend/requirements.txt")
        if not self.phone or not self.password:
            raise RuntimeError(
                "Voltas account not configured. Set ac.phone and ac.password in config/config.json."
            )
        body = {
            "auth_id": self.phone,
            "auth_type": 0,
            "country_code": self.country_code,
            "data": {"value": self.password, "via": 0},
        }
        try:
            r = self._http.post(f"{API_BASE}/mobile/auth/login", json=body, timeout=15)
        except requests.RequestException as exc:
            raise RuntimeError(f"Voltas login request failed: {exc}") from exc
        if r.status_code == 401:
            raise RuntimeError("Voltas login rejected: check ac.phone / ac.password.")
        if not r.ok:
            raise RuntimeError(f"Voltas login failed (HTTP {r.status_code}).")
        data = r.json()
        self._access_token = data.get("access_token")
        if not self._access_token:
            raise RuntimeError("Voltas login returned no access token.")
        self._token_exp = time.time() + int(data.get("expires_in", 900)) - TOKEN_MARGIN
        self._user_id = (data.get("user") or {}).get("id")
        aws = self._parse_connection(data.get("connection"))
        if aws != self._aws:
            self._aws = aws
            self._teardown_mqtt()  # creds changed -> force reconnect

    def _parse_connection(self, blob):
        if not blob:
            raise RuntimeError("Voltas login returned no AWS IoT connection details.")
        try:
            dec = base64.b64decode(blob).decode("utf-8", "replace")
        except Exception as exc:
            raise RuntimeError(f"Could not decode AWS IoT connection blob: {exc}") from exc
        parts = dec.split("::")
        if len(parts) < 3:
            raise RuntimeError("Unexpected AWS IoT connection format.")
        endpoint, access_key, secret = parts[0], parts[1], parts[2]
        region = self.region_cfg or self._region_from_endpoint(endpoint) or "ap-south-1"
        return (endpoint, access_key, secret, region)

    @staticmethod
    def _region_from_endpoint(endpoint):
        segs = endpoint.split(".")
        if "iot" in segs:
            i = segs.index("iot")
            if i + 1 < len(segs):
                return segs[i + 1]
        return None

    def _ensure_auth(self):
        if not self._access_token or time.time() >= self._token_exp:
            self._login()

    def _get(self, path, **kw):
        """Authenticated GET with a single re-login retry on 401."""
        self._ensure_auth()
        url = f"{API_BASE}{path}"
        hdr = {"Authorization": f"Bearer {self._access_token}"}
        try:
            r = self._http.get(url, headers=hdr, timeout=15, **kw)
            if r.status_code == 401:
                self._login()
                hdr = {"Authorization": f"Bearer {self._access_token}"}
                r = self._http.get(url, headers=hdr, timeout=15, **kw)
        except requests.RequestException as exc:
            raise RuntimeError(f"Voltas API request failed: {exc}") from exc
        if not r.ok:
            raise RuntimeError(f"Voltas API error on {path} (HTTP {r.status_code}).")
        return r.json()

    # ---------------------------------------------------------------- discovery
    def _resolve_home_id(self):
        if self.home_id:
            return self.home_id
        homes = (self._get("/mobile/user/homes") or {}).get("homes") or []
        if not homes:
            raise RuntimeError("No homes found on the Voltas account.")
        self.home_id = homes[0]["id"]
        return self.home_id

    def _fetch_thing(self):
        """Return the raw 'thing' dict for the AC from /mobile/things."""
        home_id = self._resolve_home_id()
        things = (self._get("/mobile/things", params={"home_id": home_id}) or {}).get("things") or []
        if not things:
            raise RuntimeError("No devices found for this home.")
        if self.thing_id:
            for t in things:
                if t.get("id") == self.thing_id:
                    return t
            raise RuntimeError(f"Configured thing_id {self.thing_id} not found.")
        thing = things[0]
        self.thing_id = thing.get("id")
        return thing

    # ---------------------------------------------------------------- state
    def _normalize(self, thing):
        st = (thing or {}).get("state") or {}
        temp = st.get("stemp")
        try:
            temp = int(temp)
        except (TypeError, ValueError):
            temp = DEFAULT_STATE["temp"]
        out = {
            "power": bool(st.get("pow")),
            "temp": temp,
            "mode": self.int_to_mode.get(st.get("mode"), DEFAULT_STATE["mode"]),
            "fan": self.int_to_fan.get(st.get("fspd"), DEFAULT_STATE["fan"]),
            "online": bool(thing.get("connected")),
        }
        for control, field in BOOL_CONTROL_MAP.items():
            out[control] = bool(st.get(field))
        out["capacity"] = ADJ_TO_CAPACITY.get(st.get("adj"), "Off")
        # AI Adaptive Cooling lives in user_config (cloud feature), not device state.
        out["ai"] = bool((thing.get("user_config") or {}).get("adaptive_cooling"))
        out["on_timer"] = int(st.get("on_timer") or 0)
        out["off_timer"] = int(st.get("off_timer") or 0)
        rt = st.get("ctemp")
        if isinstance(rt, (int, float)):
            out["room_temp"] = rt
        return out

    def get_state(self, force=False):
        with self._lock:
            now = time.time()
            if not force and self._state_cache and now - self._state_cache[0] < STATE_CACHE_TTL:
                return dict(self._state_cache[1])
            thing = self._fetch_thing()
            norm = self._normalize(thing)
            self._state_cache = (now, dict(norm))
            _save_state_file(norm)
            return dict(norm)

    # ---------------------------------------------------------------- mqtt
    def _ensure_mqtt(self):
        if self._mqtt is not None and self._mqtt_aws == self._aws:
            return
        self._teardown_mqtt()
        endpoint, key, secret, region = self._aws
        try:
            from awscrt import auth, mqtt  # noqa: F401
            from awsiot import mqtt_connection_builder
        except ImportError as exc:
            raise RuntimeError(
                "awsiotsdk is not installed. Run: pip install -r backend/requirements.txt"
            ) from exc
        creds = auth.AwsCredentialsProvider.new_static(
            access_key_id=key, secret_access_key=secret
        )
        client_id = self.client_id or (self._user_id and f"voltas-dash-{self._user_id}") or "voltas-dash"
        conn = mqtt_connection_builder.websockets_with_default_aws_signing(
            endpoint=endpoint,
            region=region,
            credentials_provider=creds,
            client_id=client_id,
            keep_alive_secs=30,
            clean_session=True,
        )
        try:
            conn.connect().result(timeout=15)
        except Exception as exc:
            raise RuntimeError(f"AWS IoT MQTT connect failed: {exc}") from exc
        self._mqtt = conn
        self._mqtt_aws = self._aws

    def _teardown_mqtt(self):
        if self._mqtt is not None:
            try:
                self._mqtt.disconnect().result(timeout=5)
            except Exception:
                pass
        self._mqtt = None
        self._mqtt_aws = None

    def publish_desired(self, fields):
        """Publish one shadow 'desired' update with the given raw cloud fields."""
        self._ensure_auth()
        if not self.thing_id:
            self._fetch_thing()
        self._ensure_mqtt()
        from awscrt import mqtt
        payload = {"state": {"desired": dict(fields)}}
        payload["state"]["desired"]["ts"] = int(time.time() * 1000)
        payload["state"]["desired"]["src"] = "anmq"
        topic = f"$aws/things/{self.thing_id}/shadow/update"
        try:
            fut, _ = self._mqtt.publish(
                topic=topic,
                payload=json.dumps(payload).encode("utf-8"),
                qos=mqtt.QoS.AT_LEAST_ONCE,
            )
            fut.result(timeout=10)
        except Exception:
            # one reconnect retry
            self._teardown_mqtt()
            try:
                self._ensure_mqtt()
                fut, _ = self._mqtt.publish(
                    topic=topic,
                    payload=json.dumps(payload).encode("utf-8"),
                    qos=mqtt.QoS.AT_LEAST_ONCE,
                )
                fut.result(timeout=10)
            except Exception as exc2:
                raise RuntimeError(f"Failed to send AC command over MQTT: {exc2}") from exc2
        return topic, payload

    # ---------------------------------------------------------------- commands
    def _command_fields(self, control, value):
        """Validate a dashboard control/value and map to raw cloud shadow fields."""
        if control == "power":
            if type(value) is not bool:
                raise ValueError("Power value must be true or false.")
            return {"pow": 1 if value else 0}
        if control == "temp":
            if type(value) is not int or isinstance(value, bool) or not (16 <= value <= 30):
                raise ValueError("Temperature must be an integer between 16 and 30.")
            return {"stemp": value}
        if control == "mode":
            if value not in self.mode_to_int:
                raise ValueError(f"Unsupported mode: {value!r}")
            return {"mode": self.mode_to_int[value]}
        if control == "fan":
            if value not in self.fan_to_int:
                raise ValueError(f"Unsupported fan speed: {value!r}")
            return {"fspd": self.fan_to_int[value]}
        if control in BOOL_CONTROL_MAP:
            if type(value) is not bool:
                raise ValueError(f"{control} value must be true or false.")
            return {BOOL_CONTROL_MAP[control]: 1 if value else 0}
        if control == "capacity":
            if value not in CAPACITY_TO_ADJ:
                raise ValueError(f"Unsupported capacity step: {value!r}")
            return {"adj": CAPACITY_TO_ADJ[value]}
        if control in ("on_timer", "off_timer"):
            if type(value) is not int or isinstance(value, bool) or not (0 <= value <= 1440):
                raise ValueError(f"{control} must be an integer 0-1440 (minutes).")
            return {control: value}
        if control == "ai":
            raise ValueError(
                "AI Adaptive Cooling is read-only: it's a cloud user_config "
                "setting, not a device-shadow field. Toggle it in the Voltas app."
            )
        raise ValueError(f"Unsupported AC control: {control!r}")

    def command(self, control, value):
        with self._lock:
            fields = self._command_fields(control, value)
            self.publish_desired(fields)
            state = dict(self._state_cache[1]) if self._state_cache else dict(DEFAULT_STATE)
            state[control] = value
            self._state_cache = (time.time(), dict(state))
            _save_state_file(state)
            return state


# ---------------------------------------------------------------- module singleton
_client = None
_client_lock = threading.Lock()


def _get_client():
    global _client
    with _client_lock:
        if _client is None:
            _client = VoltasCloud(_cfg())
        return _client


def _save_state_file(state):
    try:
        tmp = AC_STATE_FILE.with_suffix(".json.tmp")
        with tmp.open("w", encoding="utf-8") as fh:
            json.dump(state, fh, indent=2)
        os.replace(tmp, AC_STATE_FILE)
    except OSError:
        pass


def _last_known_state():
    state = dict(DEFAULT_STATE)
    try:
        with AC_STATE_FILE.open(encoding="utf-8") as fh:
            raw = json.load(fh)
        if isinstance(raw, dict):
            for k in (
                "power", "temp", "mode", "fan", "room_temp", "online",
                "capacity", "ai", "on_timer", "off_timer",
                *BOOL_CONTROL_MAP.keys(),
            ):
                if k in raw:
                    state[k] = raw[k]
    except (OSError, ValueError):
        pass
    return state


def get_ac_state():
    """Live AC state, falling back to last-known cached state with online=False if unreachable."""
    try:
        return _get_client().get_state()
    except Exception:
        s = _last_known_state()
        s["online"] = False
        return s


def ac_request(action=None, device_name=None):
    """Read or update the AC."""
    client = _get_client()
    if action is None:
        return {"model": MODEL, "state": get_ac_state(), "capabilities": CAPABILITIES}
    if not isinstance(action, dict) or set(action) != {"control", "value"}:
        raise ValueError("Expected an AC command with 'control' and 'value'.")
    state = client.command(action["control"], action["value"])
    return {
        "model": MODEL,
        "state": state,
        "capabilities": CAPABILITIES,
        "reply": f"Sent {action['control']} = {action['value']}",
    }


def _main(argv):
    if not argv:
        print(__doc__)
        return 1
    cmd = argv[0]
    client = _get_client()
    try:
        if cmd == "login":
            client._login()
            print("Login OK. AWS IoT endpoint:", client._aws[0], "region:", client._aws[3])
            return 0
        if cmd == "state":
            print(json.dumps(client.get_state(force=True), indent=2))
            return 0
        if cmd == "raw":
            print(json.dumps(client._fetch_thing(), indent=2))
            return 0
        if cmd == "set" and len(argv) == 3:
            field, raw = argv[1], argv[2]
            try:
                val = int(raw)
            except ValueError:
                val = raw
            topic, payload = client.publish_desired({field: val})
            print("published to", topic)
            print(json.dumps(payload, indent=2))
            return 0
    except (RuntimeError, ValueError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    print("usage: login | state | raw | set <field> <value>")
    return 1


if __name__ == "__main__":
    raise SystemExit(_main(sys.argv[1:]))
