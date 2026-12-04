---
version: 1
slug: "frontend-index-html"
primary_target: "frontend/index.html"
related_targets: ["frontend/styles.css","frontend/app.js"]
---

# SmartHome dashboard

## Direction contract

**Thesis.** Give household members the room switches and the power readings in one glance.

**Own-world.** The illustrated home guide uses warm paper, graphite outlines, sage furnishings, and a yellow power panel. The dark theme keeps the drawing readable and softens the surrounding surfaces.

**Story.** Check which lights are on, switch a room, then compare the plug and meter or inspect their energy history. Unavailable readings have an explicit state.

**First viewport.** Home overview shows the local date and clock, the named light switches, both power readings and seven-day history. The room and power panels share the row equally on large screens. The drawing and chart adapt to the space available on a phone.

**Form.** The selected illustrated furniture-guide composition is represented by `.impeccable/mocks/decision/home-guide.html`. Operate mode, code-led, seed:18bbf14876233c29.

**Interaction.** A room switch changes its state mark after device confirmation. Small value and switch transitions respect reduced motion. On phones the rail becomes four thumb-accessible tabs and both operational summaries remain near the top.
