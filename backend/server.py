"""Serve the dashboard and its JSON API."""

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from . import devices, energy
from .settings import CFG, FRONTEND_DIR


_stop_event = threading.Event()


class _DashboardServer(ThreadingHTTPServer):
    daemon_threads = True


FRONTEND_FILES = {
    "index.html": "text/html; charset=utf-8",
    "manifest.json": "application/manifest+json; charset=utf-8",
    "styles.css": "text/css; charset=utf-8",
    "app.js": "text/javascript; charset=utf-8",
    "ac.js": "text/javascript; charset=utf-8",
    "theme.js": "text/javascript; charset=utf-8",
    "charts.js": "text/javascript; charset=utf-8",
    "ui.js": "text/javascript; charset=utf-8",
    "assets/instrument-sans.woff2": "font/woff2",
    "assets/rooms.webp": "image/webp",
    "assets/apple-touch-icon.png": "image/png",
    "assets/icon-192.png": "image/png",
    "assets/icon-512.png": "image/png",
    "assets/FONT-LICENSE.txt": "text/plain; charset=utf-8",
}


class DashboardHandler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, code, obj=None, body=None, ctype="application/json"):
        data = body if body is not None else json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > 100_000:
            raise ValueError("body too large")
        return json.loads(self.rfile.read(n) or b"{}")

    def do_GET(self):
        url = urlparse(self.path)
        path = url.path
        asset = "index.html" if path == "/" else path.removeprefix("/")
        if asset in FRONTEND_FILES:
            try:
                content = (FRONTEND_DIR / asset).read_bytes()
            except FileNotFoundError:
                return self.send(404, {"error": "not found"})
            return self.send(200, body=content, ctype=FRONTEND_FILES[asset])

        qs = parse_qs(url.query)
        if path == "/api/state":
            return self.send(200, {**devices.snapshot(), **energy.usage_summary()})
        if path == "/api/events":
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Accel-Buffering", "no")
            self.end_headers()
            seq = -1
            try:
                while not _stop_event.is_set():
                    next_seq = devices.wait_for_change(seq, timeout=15)
                    if _stop_event.is_set():
                        break
                    if next_seq != seq:
                        seq = next_seq
                        payload = json.dumps({**devices.snapshot(), **energy.usage_summary()}).encode()
                        self.wfile.write(b"data: " + payload + b"\n\n")
                    else:
                        self.wfile.write(b": keepalive\n\n")
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass
            return
        if path in ("/api/energy", "/api/meter/energy"):
            energy.sync_all_manual_history()
            day = qs.get("day", [None])[0]
            if path == "/api/energy":
                plug_index = energy.parse_plug_index(qs.get("device", ["plug"])[0])
                if plug_index is None:
                    return self.send(400, {"error": "Unknown plug device."})
                payload = lambda d: energy.energy_payload(d, index=plug_index)
            else:
                payload = energy.meter_energy_payload
            try:
                result = payload(day)
            except (ValueError, OverflowError, OSError):
                return self.send(400, {"error": "Use a calendar date in YYYY-MM-DD format."})
            return self.send(200, result)
        if path == "/api/stats":
            return self.send(200, energy.stats_payload(
                qs.get("device", ["plug"])[0],
                qs.get("view", ["day"])[0],
                qs.get("date", [None])[0],
                qs.get("start", [None])[0],
                qs.get("end", [None])[0],
            ))
        self.send(404, {"error": "not found"})

    def do_POST(self):
        if urlparse(self.path).path != "/api/control":
            return self.send(404, {"error": "not found"})
        try:
            body = self.body()
            warnings = devices.apply(str(body["target"]), dict(body.get("action", {})))
        except Exception as exc:
            return self.send(400, {"error": str(exc)})
        self.send(200, {"ok": True, **({"warnings": warnings} if warnings else {})})


def main():
    _stop_event.clear()
    port = int(CFG.get("port", 8080))
    with _DashboardServer(("0.0.0.0", port), DashboardHandler) as server:
        energy.sync_all_manual_history()
        devices.start_polling()
        print(f"Dashboard running on http://localhost:{server.server_port}  (Ctrl+C to stop)", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            _stop_event.set()
            devices.notify_state_change()
            energy.save_all_plug_energy()
            energy.save_meter_energy()


if __name__ == "__main__":
    main()
