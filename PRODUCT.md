# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

The household. Several family members open the dashboard from their own phones, and from the Windows PC that runs the server. Everyone is on the home Wi-Fi when they use it.

## Product Purpose

One page for the home's two Philips WiZ 24 W tunable-white LED battens, Wipro 16 A smart plug, and Blackt BT710FM electricity meter.

Light control and energy monitoring matter equally. Success means anyone in the family can switch or dim a light, and see what the plug is drawing, within a few seconds of opening the page.

## Positioning

The dashboard controls the lights and plug directly over the home network and reads the meter locally. Optional Tuya Cloud credentials enable energy history backfill and a fallback for meter readings.

## Operating Context

- Family members open `http://192.168.0.102:9001` when the home PC runs the dashboard with Docker Compose. Running `server.py` directly uses `http://192.168.0.102:8080` by default.
- The router assigns fixed addresses to the Living Room Light (`192.168.0.51`), Bedroom Light (`192.168.0.52`), PC Socket (`192.168.0.53`), and AC Meter (`192.168.0.54`).
- The battens drop off the network when their wall switch is off, so "offline" is a normal, everyday state for a light, not a fault.
- People may still use the WiZ app at the same time. The dashboard has to show changes made elsewhere within a few seconds.

## Capabilities and Constraints

**Lights (working)**
- On/off per light, plus all lights on and all lights off.
- Brightness from 10 to 100%, set by dragging or by typing a number. The percentage is hidden when a light is off.
- White temperature from 2700 to 6500 K. Both brightness and white temperature update the light as you drag.
- 14 WiZ scenes. "True colors" is excluded because the battens are white-only and ignore it. There is no RGB colour control.

**PC Socket (working)**
- On/off, live watts, volts and amps, energy used today, a 24-hour power graph and a 7-day energy chart. The device page and Overview round power readings to the nearest watt.
- Turning the plug off asks for confirmation first. Turning it on doesn't.
- The plug connects locally using Tuya protocol 3.5. Its local key lives in the git-ignored `config/config.json`.

**Electricity meter**

- The AC Meter reports watts, volts, amps, frequency, power factor, and its cumulative energy counter.
- The plug and meter each have a 24-hour power graph and consumption charts for a day, month, year, or selected date range.

**Product decisions**
- Timers and schedules were removed on purpose. Don't add them back unless asked.
- The page offers both light and dark mode, with a manual switch. Without a saved choice, it follows the device setting.
- The Overview shows the viewer’s local date and time down to the second. The clock and chart times use 12-hour time with AM or PM. A plug or light that reports power on reads “Online”. A reachable device with power off reads “Off”, and an unreachable device reads “Offline”.
- The sidebar opens on Overview and has dedicated Lights, PC Socket, and AC Meter tabs.

**Technical**
- `frontend/` contains the HTML page, stylesheet, JavaScript modules, and local artwork and font. The Python HTTP server serves them directly.
- `backend/` contains the HTTP API, device communication, energy calculations, and WiZ discovery utility. Lights use UDP port 38899. The plug and meter use TinyTuya.
- `config/` holds the example and private settings. On a fresh installation, copy `config/config.example.json` to `config/config.json` and enter the device settings.
- `data/` holds the plug and meter history files, including manually entered daily kWh totals. On upgrade, the server moves existing root-level settings and history to their new locations when the destination file is absent.
- From the project root, install the device dependency with `python -m pip install -r backend/requirements.txt`. On Windows, double-click `start_server.bat`. From a terminal, run `python server.py` or `python -m backend.server`.

## Brand Commitments

- The devices are named "Living Room Light", "Bedroom Light", "PC Socket", and "AC Meter".
- The dashboard's visual system is documented in `DESIGN.md`.

## Evidence on Hand

- The dashboard reads stored energy history from `data/energy.json` and `data/meter_energy.json`. Show the empty state when a device has no readings.

## Product Principles

1. A device's real state wins. The page never shows a light or the plug as on or off unless the device itself reported it.
2. Nothing switches off by surprise. Turning the plug off needs a deliberate confirmation, and nothing runs in the background without someone asking for it.
3. Everyday states read as normal. A light whose wall switch is off is "offline", explained in plain words, not an error.
4. Works for every family member on any screen, from a phone to the PC, without setup or an account.
