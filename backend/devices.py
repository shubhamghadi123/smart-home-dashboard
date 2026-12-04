"""Local device control, telemetry, and background polling."""

import base64
import datetime as dt
import json
import socket
import threading
import time

from . import energy
from .settings import CFG

try:
    import tinytuya
except ImportError:
    tinytuya = None


DEFAULT_DPS = {"switch": "1", "current": "18", "power": "19", "voltage": "20", "fault": "26"}

lock = threading.Lock()  # guards device state and light command generations
STATE = {"lights": [], "plug": {}, "meter": {}}
LIGHT_GEN = []  # bumped on every command so an in-flight poll can't overwrite newer state
_last_meter_phase = None
METER_PHASE_MAX_AGE = 60  # two full local status polls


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


# ---------------------------------------------------------------- Tuya plug (TCP 6668)
class Plug:
    def __init__(self, c):
        self.c = c
        self.dps = DEFAULT_DPS
        self.io = threading.Lock()
        self.dev = None

    def configured(self):
        return bool(tinytuya and self.c.get("id") and self.c.get("key"))

    def _dev(self):
        if self.dev is None:
            d = tinytuya.OutletDevice(self.c["id"], self.c["ip"], self.c["key"],
                                      version=float(self.c.get("version", 3.3)))
            d.set_socketTimeout(3)
            d.set_socketRetryLimit(1)
            self.dev = d
        return self.dev

    def status(self):
        with self.io:
            d = self._dev()
            d.updatedps([18, 19, 20])
            r = d.status()
        if not r or "dps" not in r:
            self.dev = None
            raise RuntimeError((r or {}).get("Error", "no response"))
        d = r["dps"]
        k = self.dps

        def scaled(name, divisor):
            value = d.get(k[name])
            return value / divisor if isinstance(value, (int, float)) else None

        switch_state = d.get(k["switch"])
        return {
            "on": bool(switch_state) if switch_state in (True, False) else None,
            "power": scaled("power", 10),
            "voltage": scaled("voltage", 10),
            "current": scaled("current", 1000),
            "fault": int(d.get(k["fault"]) or 0),     # bitmap: ov_cr, ov_vol, ov_pwr, ls_cr, ls_vol, ls_pow
        }

    def switch(self, on):
        with self.io:
            r = self._dev().set_value(self.dps["switch"], bool(on))
        if r and "Error" in r:
            self.dev = None
            raise RuntimeError(r["Error"])


PLUG = Plug(CFG["plug"])


def plug_base():
    c = CFG["plug"]
    return {"name": c["name"], "ip": c["ip"], "configured": PLUG.configured(), "online": False}


# ---------------------------------------------------------------- Tuya energy meter (TCP 6668)
def decode_phase_a(b64):
    raw = base64.b64decode(b64)
    if len(raw) < 8:
        return {}
    return {
        "voltage": round(int.from_bytes(raw[0:2], "big") / 10, 1),
        "current": round(int.from_bytes(raw[2:5], "big") / 1000, 3),
        "power": int.from_bytes(raw[5:8], "big"),
    }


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


def apply(target, action):
    if target == "plug":
        if not PLUG.configured():
            raise RuntimeError("The socket is not set up yet (missing id/key in config/config.json)")
        if not isinstance(action.get("state"), bool):
            raise ValueError("Choose an on or off state for the socket.")
        PLUG.switch(action["state"])
        poll_plug()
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
        with lock:
            for i, r in enumerate(results):
                if LIGHT_GEN[i] == gens[i]:  # skip lights changed by a command during this poll
                    STATE["lights"][i] = r
        time.sleep(2)


def poll_plug():
    st = plug_base()
    if PLUG.configured():
        try:
            st.update(PLUG.status(), online=True)
            if st["power"] is not None:
                energy.record_power(st["power"])
        except Exception as e:
            st["error"] = str(e)
    with lock:
        STATE["plug"] = st


def poll_plug_loop():
    last_save = time.time()
    while True:
        poll_plug()
        if time.time() - last_save > 300:
            energy.save_energy()
            last_save = time.time()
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
        STATE["meter"] = {**meter_base(), **parsed, "online": True}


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
            with lock:
                STATE["meter"] = {**meter_base(), "error": str(e)}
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


def sync_cloud_history(cloud):
    now = time.time()
    cutoff = now - energy.HISTORY_SECS
    if METER.configured():
        try:
            res = cloud.getdevicelog(METER.c["id"], start=-7, end=0, evtype="7")
            logs = sorted((res or {}).get("result", {}).get("logs") or [], key=lambda x: x.get("event_time", 0))
            daily = {}
            hourly = {}
            min_b = {}
            prev_kwh_raw = None
            latest_kwh_raw = None
            for l in logs:
                code = l.get("code")
                ts = (l.get("event_time") or 0) / 1000
                if code == "forward_energy_total":
                    val = int(l["value"])
                    if prev_kwh_raw is not None and val > prev_kwh_raw:
                        delta = (val - prev_kwh_raw) * 10
                        ldt = dt.datetime.fromtimestamp(ts)
                        day = ldt.date().isoformat()
                        hk = ldt.strftime("%Y-%m-%dT%H")
                        daily[day] = daily.get(day, 0) + delta
                        hourly[hk] = hourly.get(hk, 0) + delta
                    prev_kwh_raw = val
                    latest_kwh_raw = val
                elif code == "phase_a" and ts > cutoff:
                    p = decode_phase_a(l["value"]).get("power")
                    if p is not None:
                        mts = int(ts // 60 * 60)
                        b = min_b.setdefault(mts, [0, 0])
                        b[0] += p
                        b[1] += 1
            last_kwh = latest_kwh_raw / 100 if latest_kwh_raw is not None else None
            energy.merge_cloud_history(energy.METER_ENERGY, daily, hourly, min_b, last_kwh)
            energy.save_meter_energy()
        except Exception:
            pass

    if PLUG.configured():
        try:
            res = cloud.getdevicelog(CFG["plug"]["id"], start=-7, end=0, evtype="7")
            logs = sorted((res or {}).get("result", {}).get("logs") or [], key=lambda x: x.get("event_time", 0))
            daily = {}
            hourly = {}
            min_b = {}
            for l in logs:
                code = l.get("code")
                ts = (l.get("event_time") or 0) / 1000
                if code == "add_ele":
                    ldt = dt.datetime.fromtimestamp(ts)
                    day = ldt.date().isoformat()
                    hk = ldt.strftime("%Y-%m-%dT%H")
                    val = int(l["value"])
                    daily[day] = daily.get(day, 0) + val
                    hourly[hk] = hourly.get(hk, 0) + val
                elif code == "cur_power" and ts > cutoff:
                    mts = int(ts // 60 * 60)
                    b = min_b.setdefault(mts, [0, 0])
                    b[0] += int(l["value"]) / 10
                    b[1] += 1
            energy.merge_cloud_history(energy.ENERGY, daily, hourly, min_b)
            energy.save_energy()
        except Exception:
            pass


def poll_meter_cloud_loop():
    cloud = make_cloud()
    if cloud is None or not METER.configured():
        return
    sync_cloud_history(cloud)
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


def snapshot():
    with lock:
        return {"lights": list(STATE["lights"]), "plug": STATE["plug"], "meter": STATE["meter"]}


def start_polling():
    STATE["lights"] = [{"id": i, "name": l["name"], "ip": l["ip"], "online": False}
                       for i, l in enumerate(CFG["lights"])]
    LIGHT_GEN[:] = [0] * len(CFG["lights"])
    STATE["plug"] = plug_base()
    STATE["meter"] = meter_base()
    for poll in (poll_lights_loop, poll_plug_loop, poll_meter_loop, poll_meter_cloud_loop):
        threading.Thread(target=poll, daemon=True).start()
