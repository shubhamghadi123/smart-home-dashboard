---
name: "SmartHome"
description: "An illustrated home guide for room lighting and household power."
colors:
  paper: "#f5f4ed"
  sheet: "#fffef9"
  ink: "#262c27"
  mute: "#59645b"
  line: "#d7dbce"
  soft: "#eeefe5"
  rail: "#262e28"
  rail-text: "#f2f3e9"
  rail-muted: "#bec9bc"
  sun: "#f3d47c"
  power: "#f3d47c"
  power-ink: "#302c1f"
  power-muted: "#5c502e"
  power-rule: "#d3b661"
  leaf: "#45664f"
  leaf-soft: "#e1eadc"
  bar: "#869d88"
  chart-accent: "#365b43"
  focus: "#426988"
  danger: "#923425"
  danger-soft: "#fbe8df"
  paper-dark: "#191e1b"
  sheet-dark: "#222923"
  ink-dark: "#eff1e7"
  mute-dark: "#b4c1b3"
  line-dark: "#414c41"
  soft-dark: "#303a31"
  rail-dark: "#151c17"
  rail-text-dark: "#f1f3e9"
  rail-muted-dark: "#b4c1b4"
  power-dark: "#debf72"
  power-muted-dark: "#54492b"
  power-rule-dark: "#b59a53"
  leaf-dark: "#a7c6a8"
  leaf-soft-dark: "#354538"
  bar-dark: "#789c80"
  chart-accent-dark: "#e9cb79"
  focus-dark: "#9dc7eb"
  danger-dark: "#f3a699"
  danger-soft-dark: "#49312c"
  confirm: "#963b2a"
  confirm-hover: "#7e3022"
  on-track: "#455f49"
  on-thumb: "#f8dc89"
typography:
  display:
    fontFamily: "\"Instrument Sans\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "clamp(2.2rem, 18cqi, 4.65rem)"
    fontWeight: 560
    lineHeight: 0.98
    letterSpacing: "-0.04em"
  headline:
    fontFamily: "\"Instrument Sans\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "3rem"
    fontWeight: 620
    lineHeight: 1.05
    letterSpacing: "-0.04em"
  title:
    fontFamily: "\"Instrument Sans\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "1.47rem"
    fontWeight: 620
    lineHeight: 1.16
    letterSpacing: "-0.035em"
  body:
    fontFamily: "\"Instrument Sans\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: "\"Instrument Sans\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "0.99rem"
    fontWeight: 620
    lineHeight: 1.45
  caption:
    fontFamily: "\"Instrument Sans\", \"Segoe UI\", system-ui, sans-serif"
    fontSize: "0.81rem"
    fontWeight: 400
    lineHeight: 1.45
rounded:
  panel: "15px"
  phone-panel: "12px"
  tab: "8px"
  control: "7px"
  segment: "6px"
  switch: "30px"
spacing:
  tight: "5px"
  icon-gap: "10px"
  row-gap: "13px"
  panel-gap: "20px"
  panel-inset: "23px"
components:
  room-switch-on:
    backgroundColor: "{colors.on-track}"
    width: "46px"
    height: "29px"
    rounded: "{rounded.switch}"
    padding: "3px"
  action:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.ink}"
    padding: "6px 13px"
    rounded: "{rounded.control}"
  confirm-off:
    backgroundColor: "{colors.confirm}"
    textColor: "white"
    rounded: "{rounded.control}"
    padding: "6px 13px"
  text-action:
    textColor: "{colors.leaf}"
    padding: "2px 0"
  nav-selected:
    backgroundColor: "{colors.sun}"
    textColor: "#282d24"
    rounded: "{rounded.tab}"
    padding: "9px 14px"
  date-input:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.ink}"
    rounded: "{rounded.segment}"
    padding: "6px"
  period-selected:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.ink}"
    rounded: "{rounded.segment}"
    padding: "5px 12px"
  power-panel:
    backgroundColor: "{colors.power}"
    textColor: "{colors.power-ink}"
    rounded: "{rounded.panel}"
    padding: "20px 25px 9px"
  scene-selected:
    backgroundColor: "{colors.leaf-soft}"
    textColor: "{colors.ink}"
    rounded: "{rounded.segment}"
    padding: "7px 10px"
---

# Design System: SmartHome

## Overview

**Creative North Star: "The Illustrated Home Guide"**

SmartHome pairs a graphite-outlined room illustration with the switches for the living room and bedroom. Each switch has a device name and a plain-language state.

The yellow power panel gathers the current readings in one place. Large figures carry the units on the same baseline. Smaller text identifies each device and says how many are reporting, so the household can tell what a total includes.

**Key Characteristics**

- An illustrated room panel with named light controls.
- Named readings with units and reporting status.
- Four labeled destinations in both desktop and phone navigation.

## Colors

### Primary

Butter yellow marks the current destination and the SmartHome mark on the graphite rail. The power panel uses its own yellow surface, which softens in dark mode. Dark brown ink and a warm divider keep its wattages, labels and source rows legible in both themes.

### Secondary

Leaf green identifies active state text, brightness and the power trend. Sage bars describe recorded energy. The highlighted bar uses deep green in the light theme and pale gold in the dark theme. A blue outline identifies keyboard focus. Brick red marks a device fault or the action that confirms a plug shutdown.

### Neutral

Warm paper surrounds ivory panels. Graphite carries names and values, muted ink carries status and units, and thin grey-green rules divide rows. Dark mode uses deep green-grey surfaces and pale lettering. The room drawing keeps its original colors at reduced brightness and saturation. The theme follows the device setting until someone selects a preference.

## Typography

Self-hosted Instrument Sans supplies headings, controls, readings and chart labels. Tabular figures keep digits aligned as values change.

- **Display** scales the wattage to the width of its panel. The smaller W shares the figure’s baseline.
- **Headline and title** use the same medium-heavy weight. Beside the Overview heading, the local date sits above a 12-hour clock with tabular digits, seconds and an AM or PM suffix. Chart times use the same format to the minute.
- **Body, label and caption** distinguish everyday instructions, device names and the status beneath each name. Use sentence case for controls and preserve device names and unit capitalization.

**The Reporting Rule.** Keep the number of reporting devices beside the combined watts, and show the reading for each named source.

## Layout

A 212px left rail sits beside a workspace capped at 1500px. The room and power panels have equal widths when they share a row. The history chart and drawing adapt to the viewport height so both room switches, both device readings and all seven days fit on the Overview. PC Socket and AC Meter share the same telemetry dimensions and display power in whole watts. Their metrics use one row on wide cards and two rows on narrow cards.

The rail narrows to 180px at 1100px and 150px from 761px through 920px. Phones normally place four tabs above the bottom safe area. At heights of 600px or less, the tabs share the top bar. Short portrait layouts put the room illustration beside the switches. Short, wide layouts put history beside the room and power panels. The date and clock stay visible.

## Elevation & Depth

**The Flat Panel Rule.** Use a surface fill and a single fine border to define an ordinary panel. Thin rules keep related readings on the same surface. The selected history segment and the switch thumb have small shadows. A larger shadow and a dim backdrop bring the plug confirmation forward. A raised toast sits above the phone navigation.

## Shapes

Panels have soft corners (15px on desktop, 12px on phones). Device icons sit in small rounded squares. Line icons use rounded strokes. Switches have pill tracks and circular thumbs. The room drawing fits its available space and uses a close crop beside the switches on short phones.

## Components

- **Room controls.** Place the device icon, name and state before the switch. A confirmed on state moves a yellow thumb to the right on a green track. A confirmed off state shows a pale thumb on a grey-green track. An unknown state shows a dashed track. Its control becomes a disabled button so a screen reader does not announce a guessed on or off state. A lit room also gains a warm icon tile.
- **Actions.** All on and All off use small outlined buttons. Ordinary buttons gain a soft fill on hover. Text actions use leaf ink and underline on hover. In the plug confirmation, Cancel starts with focus and Turn off uses a filled brick-red button.
- **Inputs and choices.** Brightness has a green filled track, a circular thumb and a percentage field. White temperature has a warm-to-cool track. The selected scene uses pale leaf fill and a leaf border. History periods share a recessed strip with a raised selected segment. From and To dates use labeled sheet-colored fields.
- **Navigation.** Pair each destination with its icon. A selected tab has a yellow fill and dark lettering. On phones, place the label below the icon. Keep the order Overview, Lights, PC Socket, AC Meter.
- **Power and history.** Follow the combined reading with reporting status and the two source readings. Each source opens its device detail. Give recorded energy bars day labels and reveal the selected value on focus or interaction. Use a written empty state when history is unavailable.
- **Focus and motion.** Keyboard focus uses a 3px outline offset by 3px. Switch thumbs travel over 200ms. With reduced motion enabled, state changes appear immediately.

## Do's and Don'ts

- Do keep the full room or device name beside its state.
- Do leave room for four-digit watt readings and their units.
- Do keep focus visible on switches, navigation, chart controls and fields.

- Don't count a missing measurement as zero.
- Don't use the fault color for a light that is offline at the wall switch.
- Don't show a switch as on before the device reports it.
