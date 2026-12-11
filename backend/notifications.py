"""Push notifications for prolonged geyser runtime (ntfy and Telegram)."""

import json
import logging
import time
import urllib.request

from .settings import CFG


def notification_config(cfg=None):
    """Return normalized notification settings from config."""
    source = CFG if cfg is None else cfg
    raw = source.get("notifications")
    if not isinstance(raw, dict):
        raw = {}
    try:
        repeat_minutes = max(1, int(raw.get("repeat_minutes") or 5))
    except (TypeError, ValueError):
        repeat_minutes = 5
    return {
        "geyser_plug": str(raw.get("geyser_plug") or "Geyser Socket").strip(),
        "repeat_minutes": repeat_minutes,
        "ntfy_url": str(raw.get("ntfy_url") or "https://ntfy.sh").strip().rstrip("/"),
        "ntfy_topic": str(raw.get("ntfy_topic") or "").strip().lstrip("/"),
        "ntfy_token": str(raw.get("ntfy_token") or "").strip(),
        "telegram_bot_token": str(raw.get("telegram_bot_token") or "").strip(),
        "telegram_chat_id": str(raw.get("telegram_chat_id") or "").strip(),
    }


def configured(cfg=None):
    """Return True when at least one push notification target is configured."""
    ncfg = notification_config(cfg)
    has_ntfy = bool(ncfg["ntfy_topic"])
    has_telegram = bool(ncfg["telegram_bot_token"] and ncfg["telegram_chat_id"])
    return has_ntfy or has_telegram


def find_geyser_plug(plugs, target_name="Geyser Socket"):
    """Find the geyser plug by exact name first, then substring fallback."""
    items = [p for p in (plugs or []) if isinstance(p, dict)]
    target = (target_name or "").strip().casefold()
    if target:
        for plug in items:
            if str(plug.get("name") or "").strip().casefold() == target:
                return plug
    for plug in items:
        if "geyser" in str(plug.get("name") or "").casefold():
            return plug
    return None


class GeyserAlertTracker:
    """Emit an immediate alert when ON and repeat every repeat_seconds until OFF."""

    def __init__(self, repeat_seconds=300, now_fn=time.monotonic):
        self.repeat_seconds = max(1, int(repeat_seconds))
        self.now_fn = now_fn
        self.on_since = None
        self.last_notified = None

    def evaluate(self, plug):
        if not isinstance(plug, dict) or plug.get("online") is not True:
            return None
        if plug.get("on") is not True:
            self.on_since = None
            self.last_notified = None
            return None

        now = self.now_fn()
        power = plug.get("power")
        watts = f" ({round(power)} W)" if isinstance(power, (int, float)) and not isinstance(power, bool) else ""

        if self.on_since is None:
            self.on_since = now
            self.last_notified = now
            return ("initial", "Geyser is ON", f"Your geyser is ON{watts}.")

        if now - self.last_notified >= self.repeat_seconds:
            self.last_notified = now
            elapsed_min = max(1, int(round((now - self.on_since) / 60)))
            return ("reminder", "Geyser is still ON", f"Your geyser has been ON for {elapsed_min} min{watts}.")

        return None


def send_notification(title, message, cfg=None):
    """Send alert via configured providers and return succeeded provider names."""
    ncfg = notification_config(cfg)
    sent = []

    if ncfg["ntfy_topic"]:
        headers = {
            "Title": title,
            "Priority": "high",
            "Tags": "warning,zap",
        }
        if ncfg["ntfy_token"]:
            headers["Authorization"] = f"Bearer {ncfg['ntfy_token']}"
        req = urllib.request.Request(
            f"{ncfg['ntfy_url']}/{ncfg['ntfy_topic']}",
            data=message.encode("utf-8"),
            headers=headers,
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=8) as resp:
                resp.read()
            sent.append("ntfy")
        except Exception as exc:
            logging.warning("ntfy notification failed: %s", exc)

    if ncfg["telegram_bot_token"] and ncfg["telegram_chat_id"]:
        payload = json.dumps({
            "chat_id": ncfg["telegram_chat_id"],
            "text": f"{title}\n{message}",
        }).encode("utf-8")
        req = urllib.request.Request(
            f"https://api.telegram.org/bot{ncfg['telegram_bot_token']}/sendMessage",
            data=payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=8) as resp:
                resp.read()
            sent.append("telegram")
        except Exception as exc:
            logging.warning("Telegram notification failed: %s", exc)

    return sent
