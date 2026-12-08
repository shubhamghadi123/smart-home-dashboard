# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

The household. Several family members open the dashboard from their own phones, and from the Windows PC that runs the server. Everyone is on the home Wi-Fi when they use it.

## Product Purpose

One page for the home's two Philips WiZ 24 W tunable-white LED battens, two 16 A Tuya smart sockets (PC Socket and Geyser Socket), and Blackt BT710FM electricity meter.

Light control and energy monitoring matter equally. Success means anyone in the family can switch or dim a light, and see what the plug is drawing, within a few seconds of opening the page.

## Positioning

The dashboard controls the lights and plug directly over the home network and reads the meter locally. Optional Tuya Cloud credentials enable energy history backfill and a fallback for meter readings.

## Operating Context

- Family members open `http://192.168.0.102:9001` when the home PC runs the dashboard with Docker Compose. Running `server.py` directly uses `http://192.168.0.102:8080` by default.
- The router assigns fixed addresses to the Living Room Light (`192.168.0.51`), Bedroom Light (`192.168.0.52`), PC Socket (`192.168.0.53`), AC Meter (`192.168.0.54`), and Geyser Socket (`192.168.0.55`).
- The battens drop off the network when their wall switch is off, so "offline" is a normal, everyday state for a light, not a fault.
- People may still use the WiZ app at the same time. The dashboard has to show changes made elsewhere within a few seconds.

## Capabilities and Constraints

**Lights (working)**
- On/off per light, plus all lights on and all lights off.
- Brightness from 10 to 100%, set by dragging or by typing a number. The percentage is hidden when a light is off.
- White temperature from 2700 to 6500 K. Both brightness and white temperature update the light as you drag.
- 14 WiZ scenes. "True colors" is excluded because the battens are white-only and ignore it. There is no RGB colour control.

**Sockets (PC Socket & Geyser Socket)**
- On/off, live watts, volts and amps, a unified "Set timer" dialog on the Sockets tab (choosing the target socket, "On for" vs "Off after", and minutes, persisted in the plug's firmware with an active countdown banner only while running), and energy consumption charts for a day, month, year, or selected date range per socket, displayed side-by-side in a two-column layout like Lights (with Energy use and 24-hour Power history collapsed by default under a per-socket drawer). The device page and Overview round power readings to the nearest watt.
- Turning either socket off asks for confirmation first. Turning one on doesn't.
- Each socket connects locally using Tuya protocol 3.5. Their local keys live in the git-ignored `config/config.json` (which accepts either a single `plug` object or a list under `plug`/`plugs`).

**Electricity meter**

- The AC Meter reports watts, volts, amps, frequency, power factor, and its cumulative energy counter.
- The AC Meter keeps Energy use totals, a 24-hour power graph, and consumption charts for a day, month, year, or selected date range.

**Air conditioner (Voltas AC)**
- Dedicated **AC** tab directly under **Lights** controlling a Voltas Intelligence AC (183INV Vertis AI) via Voltas Cloud HTTP + AWS IoT MQTT.
- Power toggle, interactive `16–30 °C` setpoint arc & stepper, live room temperature readout, read-only AI Adaptive Cooling status, Mode (`Cool`, `Dry`, `Fan`), Fan speed (`Low`, `Mid`, `High`, `Auto`, `Silent`), Adjustable capacity (`1.6`–`0.7 ton` / `Off`), Functions (`Lamp`, `Saver`, `Sleep`, `Turbo`, `Vertical swing`, `Horizontal swing`), and device-side `On` / `Off` timers.

**Product decisions**
- Lights schedules remain intentionally omitted; sockets support manual on-device hardware countdown timers (`countdown_1`) and the Voltas AC supports device-side `on_timer`/`off_timer` minutes.
- The page offers both light and dark mode, with a manual switch. Without a saved choice, it follows the device setting.
- The Overview shows the viewer’s local date and time down to the second. The clock and chart times use 12-hour time with AM or PM. A plug or light that reports power on reads “Online”. A reachable device with power off reads “Off”, and an unreachable device reads “Offline”.
- The sidebar opens on Overview and has dedicated Lights, AC, Sockets (PC Socket and Geyser Socket, or single-plug view when only one socket is configured), and AC Meter tabs.

**Technical**
- `frontend/` contains the HTML page, stylesheet, JavaScript modules, and local artwork and font. The Python HTTP server serves them directly.
- `backend/` contains the HTTP API, device communication, energy calculations, Voltas AC cloud client, and WiZ discovery utility. Lights use UDP port 38899. The plug and meter use TinyTuya. Voltas AC uses `requests` and `awsiotsdk`.
- `config/` holds the example and private settings. On a fresh installation, copy `config/config.example.json` to `config/config.json` and enter the device settings.
- `data/` holds the plug and meter history files (including manually entered daily kWh totals) and cached AC state (`ac_state.json`). On upgrade, the server moves existing root-level settings and history to their new locations when the destination file is absent.
- From the project root, install the dependencies inside `.venv` with `python -m pip install -r backend/requirements.txt`. On Windows, double-click `start_server.bat`. From a terminal, run `python server.py` or `python -m backend.server`.

## Brand Commitments

- The devices are named "Living Room Light", "Bedroom Light", "PC Socket", "Geyser Socket", and "AC Meter".
- The dashboard's visual system is documented in `DESIGN.md`.

## Evidence on Hand

- The dashboard reads stored energy history from `data/energy.json` and `data/meter_energy.json`. Show the empty state when a device has no readings.

## Product Principles

1. A device's real state wins. The page never shows a light or the plug as on or off unless the device itself reported it.
2. Nothing switches off by surprise. Turning the plug off needs a deliberate confirmation, and nothing runs in the background without someone asking for it.
3. Everyday states read as normal. A light whose wall switch is off is "offline", explained in plain words, not an error.
4. Works for every family member on any screen, from a phone to the PC, without setup or an account.
