"""Local device control, telemetry, and background polling."""

import datetime as dt
import json
import logging
import socket
import threading
import time

from . import energy, notifications, voltas_cloud
from .settings import CFG, plug_configs
from .tuya_history import decode_phase_a, history_days

try:
    import tinytuya
except ImportError:
    tinytuya = None


DEFAULT_DPS = {"switch": "1", "countdown": "9", "current": "18", "power": "19", "voltage": "20", "fault": "26"}

lock = threading.Lock()  # guards device state and light command generations
STATE = {"lights": [], "plugs": [], "meter": {}, "ac": {}}
LIGHT_GEN = []  # bumped on every command so an in-flight poll can't overwrite newer state
_last_meter_phase = None
METER_PHASE_MAX_AGE = 60  # two full local status polls
_events_cond = threading.Condition()
_event_seq = 0


def notify_state_change():
    """Wake any SSE subscribers waiting on device state updates."""
    global _event_seq
    with _events_cond:
        _event_seq += 1
        _events_cond.notify_all()


def wait_for_change(last_seq, timeout=15):
    """Block until state sequence changes from last_seq or timeout elapses."""
    with _events_cond:
        if _event_seq == last_seq:
            _events_cond.wait(timeout)
        return _event_seq


def clamp(v, lo, hi):
    return max(lo, min(hi, int(v)))


# ---------------------------------------------------------------- WiZ (UDP 38899)
def wiz(ip, method, params=None, retries=3):
    msg = json.dumps({"method": method, "params": params or {}}).encode()
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.settimeout(0.7)
    try:
        for _ in range(retries):
            s.sendto(msg, (ip, 38899))
            try:
                while True:
                    data, addr = s.recvfrom(4096)
                    if addr[0] != ip:
                        continue
                    r = json.loads(data)
                    if "error" in r:
                        raise RuntimeError(r["error"].get("message", "device error"))
                    return r.get("result", {})
            except socket.timeout:
                continue
    finally:
        s.close()
    return None


def read_light(i):
    l = CFG["lights"][i]
    try:
        p = wiz(l["ip"], "getPilot", retries=2)
    except Exception:
        p = None
    return {"id": i, "name": l["name"], "ip": l["ip"], "online": p is not None, **(p or {})}


def set_light(i, a):
    ip = CFG["lights"][i]["ip"]
    if not {"state", "dimming", "temp", "sceneId"}.intersection(a):
        raise ValueError("Choose a light control.")
    if "state" in a and not isinstance(a["state"], bool):
        raise ValueError("Choose an on or off state for the light.")
    if a.get("state") is False:
        r = wiz(ip, "setState", {"state": False})
    else:
        p = {"state": True}
        if a.get("sceneId"):
            p["sceneId"] = int(a["sceneId"])
        elif "temp" in a:
            p["temp"] = clamp(a["temp"], 2700, 6500)
        if "dimming" in a:
            p["dimming"] = clamp(a["dimming"], 10, 100)
        r = wiz(ip, "setPilot", p)
    if r is None:
        raise RuntimeError(f"{CFG['lights'][i]['name']} is offline")
    if r.get("success") is False:
        raise RuntimeError(f"{CFG['lights'][i]['name']} did not accept the command")
    st = read_light(i)
    with lock:
        LIGHT_GEN[i] += 1
        STATE["lights"][i] = st
    notify_state_change()


# ---------------------------------------------------------------- Tuya plug (TCP 6668)
class Plug:
    def __init__(self, c):
        self.c = c
        self.dps = DEFAULT_DPS
        self.io = threading.Lock()
        self.dev = None
        self._dps = {}

    def configured(self):
        return bool(tinytuya and self.c.get("id") and self.c.get("key"))

    def _dev(self):
        if self.dev is None:
            d = tinytuya.OutletDevice(self.c["id"], self.c["ip"], self.c["key"],
                                      version=float(self.c.get("version", 3.3)))
            d.set_socketPersistent(True)
            d.set_socketTimeout(2)
            d.set_socketRetryLimit(1)
            self.dev = d
        return self.dev

    def _close(self):
        if self.dev is not None:
            try:
                self.dev.close()
            except Exception:
                pass
            self.dev = None
        self._dps = {}

    def _parse(self, incoming, reset=False):
        if reset:
            self._dps = dict(incoming)
        else:
            self._dps.update(incoming)
        d = self._dps
        k = self.dps

        def scaled(name, divisor):
            value = d.get(k[name])
            return value / divisor if isinstance(value, (int, float)) else None

        switch_state = d.get(k["switch"])
        raw_cd = d.get(k["countdown"])
        countdown = int(raw_cd) if isinstance(raw_cd, (int, float)) and not isinstance(raw_cd, bool) and raw_cd > 0 else 0
        return {
            "on": bool(switch_state) if switch_state in (True, False) else None,
            "power": scaled("power", 10),
            "voltage": scaled("voltage", 10),
            "current": scaled("current", 1000),
            "fault": int(d.get(k["fault"]) or 0),     # bitmap: ov_cr, ov_vol, ov_pwr, ls_cr, ls_vol, ls_pow
            "countdown": countdown,
        }

    def status(self):
        with self.io:
            d = self._dev()
            d.set_socketTimeout(2)
            d.updatedps([18, 19, 20])
            r = d.status()
            if not r or "dps" not in r:
                self._close()
                raise RuntimeError((r or {}).get("Error", "no response"))
            return self._parse(r["dps"], reset=True)

    def receive(self):
        with self.io:
            if self.dev is None:
                return None
            self.dev.set_socketTimeout(0.35)
            try:
                msg = self.dev.receive()
            finally:
                if self.dev is not None:
                    self.dev.set_socketTimeout(2)
            if not msg:
                return None
            if "Error" in msg:
                self._close()
                raise RuntimeError(msg["Error"])
            if "dps" in msg and isinstance(msg["dps"], dict):
                return self._parse(msg["dps"], reset=False)
            return None

    def heartbeat(self):
        with self.io:
            if self.dev is not None:
                self.dev.heartbeat(nowait=True)

    def switch(self, on):
        with self.io:
            d = self._dev()
            d.set_socketTimeout(2)
            r = d.set_value(self.dps["switch"], bool(on))
            if r and "Error" in r:
                self._close()
                raise RuntimeError(r["Error"])
            if r and isinstance(r.get("dps"), dict):
                return self._parse(r["dps"], reset=False)
            return None

    def set_countdown(self, seconds, turn_on=False):
        with self.io:
            d = self._dev()
            d.set_socketTimeout(2)
            if turn_on and seconds > 0:
                r = d.set_value(self.dps["switch"], True)
                if r and "Error" in r:
                    self._close()
                    raise RuntimeError(r["Error"])
            r = d.set_value(self.dps["countdown"], int(seconds))
            if r and "Error" in r:
                self._close()
                raise RuntimeError(r["Error"])
            if r and isinstance(r.get("dps"), dict):
                return self._parse(r["dps"], reset=False)
            return None


PLUG_CONFIGS = plug_configs()
PLUGS = [Plug(c) for c in PLUG_CONFIGS]
PLUG = PLUGS[0] if PLUGS else Plug({})


def plug_base(index=0):
    c = PLUG_CONFIGS[index] if 0 <= index < len(PLUG_CONFIGS) else {}
    configured = PLUGS[index].configured() if 0 <= index < len(PLUGS) else False
    return {
        "id": index,
        "name": c.get("name", f"Smart Plug {index + 1}"),
        "ip": c.get("ip", ""),
        "configured": configured,
        "online": False,
    }


# ---------------------------------------------------------------- Tuya energy meter (TCP 6668)
class Meter:
    def __init__(self, c):
        self.c = c

    def configured(self):
        return bool(tinytuya and self.c.get("id") and self.c.get("key"))

    def parse_dps(self, d):
        out = {
            "energy_kwh": round(d["1"] / 100, 2) if "1" in d else None,
            "frequency": round(d["32"] / 10, 1) if "32" in d else None,
            "power_factor": round(d["50"] / 100, 2) if "50" in d else None,
            "voltage": None,
            "current": None,
            "power": None,
        }
        if "6" in d and d["6"]:
            try:
                out.update(decode_phase_a(d["6"]))
            except Exception:
                pass
        return out


METER = Meter(CFG.get("meter") or {})


def meter_base():
    c = CFG.get("meter") or {}
    return {
        "name": c.get("name", "AC Meter"),
        "ip": c.get("ip", ""),
        "configured": METER.configured(),
        "online": False,
    }


def ac_base():
    c = CFG.get("ac") or {}
    return {
        "name": c.get("name", "Voltas AC"),
        "configured": voltas_cloud.configured(),
        "online": False,
    }


def apply(target, action):
    plug_index = energy.parse_plug_index(target)
    if plug_index is not None:
        if not 0 <= plug_index < len(PLUGS):
            raise ValueError("Unknown plug.")
        plug = PLUGS[plug_index]
        if not plug.configured():
            raise RuntimeError("The socket is not set up yet (missing id/key in config/config.json)")
        if "countdown" in action:
            raw = action["countdown"]
            if isinstance(raw, bool) or not isinstance(raw, (int, float)):
                raise ValueError("Choose a countdown duration in seconds.")
            seconds = int(raw)
            if not 0 <= seconds <= 86400:
                raise ValueError("Timer must be between 0 and 24 hours.")
            turn_on = action.get("state") is True
            if seconds > 0 and not turn_on:
                with lock:
                    is_on = STATE["plugs"][plug_index].get("on") if plug_index < len(STATE["plugs"]) else None
                if is_on is not True:
                    raise ValueError("Turn the socket on or use 'On for' to start a timer.")
            plug.set_countdown(seconds, turn_on=turn_on)
            poll_plug(plug_index)
        elif isinstance(action.get("state"), bool):
            plug.switch(action["state"])
            poll_plug(plug_index)
        else:
            raise ValueError("Choose an on or off state for the socket.")
    elif target == "ac":
        if not voltas_cloud.configured():
            raise RuntimeError("Voltas AC is not set up yet (missing phone/password under ac in config/config.json)")
        items = [(k, v) for k, v in action.items() if k != "target"]
        if not items:
            raise ValueError("Choose an AC control.")
        name = ac_base()["name"]
        st = None
        for control_key, value in items:
            res = voltas_cloud.ac_request({"control": control_key, "value": value}, device_name=name)
            st = res.get("state")
        if isinstance(st, dict):
            with lock:
                STATE["ac"] = {**ac_base(), **st}
            notify_state_change()
    elif target == "lights":
        errors = []
        threads = []
        for i in range(len(CFG["lights"])):
            def run(i=i):
                try:
                    set_light(i, action)
                except Exception as e:
                    errors.append(str(e))
            t = threading.Thread(target=run)
            t.start()
            threads.append(t)
        for t in threads:
            t.join()
        if not threads:
            raise ValueError("No lights are configured.")
        if len(errors) == len(CFG["lights"]):
            raise RuntimeError("; ".join(errors))
        if errors:
            return errors
    elif target.startswith("light:"):
        index = int(target.removeprefix("light:"))
        if not 0 <= index < len(CFG["lights"]):
            raise ValueError("Unknown light.")
        set_light(index, action)
    else:
        raise ValueError("unknown target")


# ---------------------------------------------------------------- pollers
def poll_lights_loop():
    while True:
        results = [None] * len(CFG["lights"])
        with lock:
            gens = list(LIGHT_GEN)

        def run(i):
            results[i] = read_light(i)
        ts = [threading.Thread(target=run, args=(i,)) for i in range(len(CFG["lights"]))]
        for t in ts:
            t.start()
        for t in ts:
            t.join()
        changed = False
        with lock:
            for i, r in enumerate(results):
                if LIGHT_GEN[i] == gens[i]:  # skip lights changed by a command during this poll
                    if STATE["lights"][i] != r:
                        STATE["lights"][i] = r
                        changed = True
        if changed:
            notify_state_change()
        time.sleep(2)


def _publish_plug(index, parsed=None, error=None):
    st = plug_base(index)
    if parsed is not None:
        st.update(parsed, online=True)
        if st.get("power") is not None:
            energy.record_power(st["power"], index=index)
    elif error is not None:
        st["error"] = error
    with lock:
        changed = STATE["plugs"][index] != st
        STATE["plugs"][index] = st
    if changed:
        notify_state_change()


def poll_plug(index=0):
    if not 0 <= index < len(PLUGS):
        return
    plug = PLUGS[index]
    if not plug.configured():
        _publish_plug(index)
        return
    try:
        _publish_plug(index, plug.status())
    except Exception as e:
        _publish_plug(index, error=str(e))


def poll_plug_loop(index=0):
    if not 0 <= index < len(PLUGS):
        return
    plug = PLUGS[index]
    if not plug.configured():
        _publish_plug(index)
        return
    last_save = time.time()
    while True:
        try:
            _publish_plug(index, plug.status())
            last_poll = time.time()
            last_hb = last_poll
            while True:
                pushed = plug.receive()
                now = time.time()
                if pushed is not None:
                    with lock:
                        prev_on = STATE["plugs"][index].get("on")
                    if pushed.get("on") != prev_on:
                        _publish_plug(index, plug.status())
                        last_poll = time.time()
                    else:
                        _publish_plug(index, pushed)
                if now - last_poll >= 3:
                    _publish_plug(index, plug.status())
                    last_poll = time.time()
                if now - last_hb >= 10:
                    plug.heartbeat()
                    last_hb = now
                if now - last_save > 300:
                    energy.save_energy(index=index)
                    last_save = now
                time.sleep(0.05)
        except Exception as e:
            _publish_plug(index, error=str(e))
            time.sleep(3)


def _publish_meter(dps):
    global _last_meter_phase
    parsed = METER.parse_dps(dps)
    with lock:
        energy.record_meter(parsed)
        previous = STATE["meter"] if STATE["meter"].get("online") else {}
        now = time.monotonic()
        if parsed["power"] is not None:
            _last_meter_phase = now
        elif _last_meter_phase is not None and now - _last_meter_phase <= METER_PHASE_MAX_AGE:
            for key in ("voltage", "current", "power"):
                parsed[key] = previous.get(key)
        for key in ("energy_kwh", "frequency", "power_factor"):
            if parsed[key] is None:
                parsed[key] = previous.get(key)
        next_state = {**meter_base(), **parsed, "online": True}
        changed = STATE["meter"] != next_state
        STATE["meter"] = next_state
    if changed:
        notify_state_change()


def poll_meter_loop():
    if not METER.configured():
        return
    last_save = time.time()
    while True:
        dev = None
        try:
            dev = tinytuya.Device(
                METER.c["id"], METER.c["ip"], METER.c["key"],
                version=float(METER.c.get("version", 3.5)),
            )
            dev.set_socketPersistent(True)
            dev.set_socketTimeout(1)
            r = dev.status()
            if not r or "dps" not in r:
                raise RuntimeError((r or {}).get("Error", "no response"))
            _publish_meter(r["dps"])
            dev.set_value("35", "online", nowait=True)
            last_poke = time.time()
            last_hb = time.time()
            last_poll = time.time()
            while True:
                msg = dev.receive()
                if msg:
                    if "Error" in msg:
                        raise RuntimeError(msg["Error"])
                    if "dps" in msg:
                        _publish_meter(msg["dps"])
                now = time.time()
                if now - last_poke >= 3:
                    dev.set_value("35", "online", nowait=True)
                    last_poke = now
                if now - last_hb >= 10:
                    dev.heartbeat(nowait=True)
                    last_hb = now
                if now - last_poll >= 30:
                    r = dev.status()
                    if not r or "dps" not in r:
                        raise RuntimeError((r or {}).get("Error", "no response"))
                    _publish_meter(r["dps"])
                    last_poll = now
                if now - last_save > 300:
                    energy.save_meter_energy()
                    last_save = now
        except Exception as e:
            next_state = {**meter_base(), "error": str(e)}
            with lock:
                changed = STATE["meter"] != next_state
                STATE["meter"] = next_state
            if changed:
                notify_state_change()
        finally:
            if dev is not None:
                try:
                    dev.close()
                except Exception:
                    pass
        time.sleep(5)


def make_cloud():
    c = CFG.get("tuya_cloud") or {}
    if not (tinytuya and c.get("api_key") and c.get("api_secret")):
        return None
    return tinytuya.Cloud(
        apiRegion=c.get("region", "in"),
        apiKey=c["api_key"],
        apiSecret=c["api_secret"],
    )


def _cloud_device_target(device):
    if device == "meter":
        device_id = (CFG.get("meter") or {}).get("id")
        return device_id, energy.METER_ENERGY, energy.save_meter_energy
    plug_index = energy.parse_plug_index(device)
    idx = 0 if plug_index is None else plug_index
    device_id = PLUG_CONFIGS[idx].get("id") if 0 <= idx < len(PLUG_CONFIGS) else None
    store, save = energy.plug_store(idx)
    return device_id, store, save


def sync_cloud_history(cloud, device):
    device_id, store, save = _cloud_device_target(device)
    if not device_id:
        return
    with energy.lock:
        checkpoint = store.get("cloud_history") or {}
        end_ms = int((time.time() + cloud.server_time_offset) * 1000)
        hour = dt.datetime.fromtimestamp(end_ms / 1000).strftime("%Y-%m-%dT%H")
        hour_at_cutoff = (hour, store["hourly"].get(hour, 0))
    for daily, hourly, minutes, progress in history_days(cloud, device, device_id, checkpoint, end_ms):
        energy.merge_cloud_history(store, daily, hourly, minutes, hour_at_cutoff)
        save(progress)


def poll_cloud_history(device):
    device_id, _, _ = _cloud_device_target(device)
    if not device_id:
        return
    while True:
        try:
            cloud = make_cloud()
            if cloud is None:
                return
            sync_cloud_history(cloud, device)
        except Exception as exc:
            logging.warning("%s energy history sync failed (%s); retrying in 5 minutes", device, exc)
            time.sleep(300)
        else:
            print(f"Tuya energy history refreshed for {device}", flush=True)
            time.sleep(6 * 3600)


def poll_meter_cloud_loop():
    if not METER.configured():
        return
    cloud = make_cloud()
    if cloud is None:
        return
    last_cloud = 0
    last_save = time.time()
    while True:
        try:
            now = time.time()
            with lock:
                need_fallback = STATE["meter"].get("voltage") is None
            if need_fallback or now - last_cloud >= 300:
                r = cloud.cloudrequest(f"/v2.0/cloud/thing/{METER.c['id']}/shadow/properties")
                props = (r or {}).get("result", {}).get("properties") or []
                dps = {str(p["dp_id"]): p["value"] for p in props if "dp_id" in p and "value" in p}
                if dps:
                    _publish_meter(dps)
                    last_cloud = now
                    if now - last_save > 300:
                        energy.save_meter_energy()
                        last_save = now
        except Exception:
            pass
        time.sleep(15)


def poll_ac_loop():
    if not voltas_cloud.configured():
        return
    while True:
        try:
            st = voltas_cloud.get_ac_state()
            next_state = {**ac_base(), **st}
            with lock:
                changed = STATE["ac"] != next_state
                STATE["ac"] = next_state
            if changed:
                notify_state_change()
        except Exception:
            pass
        time.sleep(5)


def poll_notifications_loop():
    if not notifications.configured():
        return
    ncfg = notifications.notification_config()
    tracker = notifications.GeyserAlertTracker(repeat_seconds=ncfg["repeat_minutes"] * 60)
    with _events_cond:
        last_seq = _event_seq
    while True:
        try:
            with lock:
                plugs = [dict(p) for p in STATE["plugs"]]
            geyser = notifications.find_geyser_plug(plugs, ncfg["geyser_plug"])
            event = tracker.evaluate(geyser)
            if event:
                notifications.send_notification(event[1], event[2])
        except Exception:
            pass
        last_seq = wait_for_change(last_seq, timeout=5)


def snapshot():
    with lock:
        plugs = list(STATE["plugs"])
        return {
            "lights": list(STATE["lights"]),
            "plug": plugs[0] if plugs else {},
            "plugs": plugs,
            "meter": STATE["meter"],
            "ac": STATE["ac"],
        }


def start_polling():
    STATE["lights"] = [{"id": i, "name": l["name"], "ip": l["ip"], "online": False}
                       for i, l in enumerate(CFG["lights"])]
    LIGHT_GEN[:] = [0] * len(CFG["lights"])
    STATE["plugs"] = [plug_base(i) for i in range(len(PLUGS))]
    STATE["meter"] = meter_base()
    STATE["ac"] = ac_base()
    for poll in (poll_lights_loop, poll_meter_loop, poll_meter_cloud_loop, poll_ac_loop, poll_notifications_loop):
        threading.Thread(target=poll, daemon=True).start()
    for i in range(len(PLUGS)):
        threading.Thread(target=poll_plug_loop, args=(i,), daemon=True).start()
        threading.Thread(target=poll_cloud_history, args=(f"plug:{i}",), daemon=True).start()
    threading.Thread(target=poll_cloud_history, args=("meter",), daemon=True).start()
