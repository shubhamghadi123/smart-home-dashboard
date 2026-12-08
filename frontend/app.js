import { api, byId, clockTime, escapeHtml, finite, icon, localDate, number } from "./ui.js";
import { setupCharts, setChartDevices, mountCharts, renderTrend, refreshHistory, loadStats } from "./charts.js";
import { setupAc, renderAc } from "./ac.js";

const scenes = {
  11: "Warm white",
  12: "Daylight",
  13: "Cool white",
  6: "Cozy",
  16: "Relax",
  15: "Focus",
  18: "TV time",
  14: "Night light",
  10: "Bedtime",
  9: "Wake up",
  29: "Candlelight",
  30: "Golden white",
  31: "Pulse",
  32: "Steampunk",
};
const sections = ["overview", "lights", "ac", "plug", "meter"];
const sectionTitles = {
  overview: "Home Overview",
  lights: "Lights",
  ac: "Voltas AC",
  plug: "PC Socket",
  meter: "AC Meter",
};
const faults = [
  "Overload",
  "Supply voltage too high",
  "Power exceeds the socket rating",
  "Socket reported a fault",
  "Socket reported a fault",
  "Socket reported a fault",
];
let state = null,
  link = "pending",
  pending = null,
  generation = 0,
  fetching = false,
  lightKey = null,
  plugKey = null,
  powerKey = null,
  confirmPlugIndex = 0,
  timerPlugIndex = 0,
  timerMode = "on_for",
  activeTab = "overview",
  toastTimer,
  spotlightTimer;

const plugTimerSync = new Map();

function remainingCountdown(plug, idx) {
  if (!ready(plug) || plug.on !== true || !(plug.countdown > 0)) return 0;
  const sync = plugTimerSync.get(idx);
  if (!sync) return Math.round(plug.countdown);
  return Math.max(0, Math.round(sync.seconds - (Date.now() - sync.syncedAt) / 1000));
}

function formatCountdown(secs) {
  const s = Math.max(0, Math.round(secs));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(rem)}` : `${m}:${pad(rem)}`;
}

function formatCountdownShort(secs) {
  const s = Math.max(0, Math.round(secs));
  if (s < 60) return "<1m";
  const h = Math.floor(s / 3600);
  const m = Math.ceil((s % 3600) / 60);
  if (m === 60) return `${h + 1}h`;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function spotlight(el) {
  if (!el) return;
  clearTimeout(spotlightTimer);
  document.querySelectorAll(".spotlight").forEach((node) => node.classList.remove("spotlight"));
  void el.offsetWidth;
  el.classList.add("spotlight");
  spotlightTimer = setTimeout(() => el.classList.remove("spotlight"), 1200);
}

function plugsList() {
  if (!state) return [{ id: 0, name: "PC Socket", configured: true, online: false }];
  if (Array.isArray(state.plugs)) return state.plugs;
  return state.plug ? [state.plug] : [];
}

const lightUpdateInterval = 100;
const lightDrafts = new Map();
const queuedLightChanges = new Map();
let sendingLightChanges = null;

let displayedDay;

function message(text) {
  const toast = byId("toast");
  byId("toastText").textContent = text;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    if (!toast.contains(document.activeElement)) toast.hidden = true;
  }, 6000);
}
function loadActiveTabStats(background = false) {
  if (activeTab === "meter") loadStats("meter", background);
  else if (activeTab === "plug") {
    plugsList().forEach((_, i) => loadStats("plug:" + i, background));
  }
}
function showTab(name, focus = false, targetDevice = null) {
  const previous = activeTab;
  activeTab = sections.includes(name) ? name : "overview";
  for (const key of sections) {
    const button = byId("tab-" + key),
      on = key === activeTab;
    button.setAttribute("aria-selected", String(on));
    button.tabIndex = on ? 0 : -1;
    byId("p-" + key).hidden = !on;
  }
  if (focus) byId("tab-" + activeTab).focus({ preventScroll: true });
  if (location.hash !== "#" + activeTab) {
    if (sections.includes(location.hash.slice(1))) history.pushState(null, "", "#" + activeTab);
    else history.replaceState(null, "", "#" + activeTab);
  }
  if (previous !== activeTab) window.scrollTo(0, 0);
  document.title = sectionTitles[activeTab] + " · SmartHome";
  if (activeTab === "overview") updateClock();
  loadActiveTabStats();
  if (activeTab === "lights" && targetDevice?.startsWith("light:")) {
    const el = byId("light-" + targetDevice.slice(6));
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      spotlight(el);
    }
  }
  if (activeTab === "plug" && targetDevice?.startsWith("plug:") && plugsList().length > 1) {
    const el = byId("plug-section-" + targetDevice.slice(5));
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      spotlight(el);
    }
  }
}
function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}
function deviceStatus(device, powerKey) {
  if (link === "pending") return "Waiting";
  if (link === "lost") return "Unavailable";
  if (!device || device.configured === false) return "Setup needed";
  if (!device.online) return "Offline";
  if (!powerKey) return "Online";
  const power = device[powerKey];
  return typeof power === "boolean" ? (power ? "Online" : "Off") : "Waiting";
}
function ready(device) {
  return link === "live" && !!device?.online && device.configured !== false;
}
function setStateLabel(el, text) {
  setText(el, text);
  el.dataset.state = text.toLowerCase().replaceAll(" ", "-");
}
function setupSwitch(button, value, enabled) {
  const known = typeof value === "boolean";
  if (known) {
    button.setAttribute("role", "switch");
    button.setAttribute("aria-checked", String(value));
  } else {
    button.removeAttribute("role");
    button.removeAttribute("aria-checked");
  }
  button.dataset.known = String(known);
  button.disabled = !enabled || !known || !!pending;
}
function roomIcon(name) {
  if (/bedroom/i.test(name)) return "bed";
  if (/living/i.test(name)) return "sofa";
  return "bulb";
}
function currentLight(id) {
  return state?.lights.find((light) => light.id === id);
}
function roomText(light) {
  const status = deviceStatus(light, "state");
  if (status !== "Online") return status;
  const detail = [];
  if (finite(light.dimming)) detail.push(number(light.dimming) + "%");
  if (light.sceneId && scenes[light.sceneId]) detail.push(scenes[light.sceneId]);
  else if (finite(light.temp)) detail.push(number(light.temp) + " K");
  return [status, ...detail].join(" · ");
}
function lightSwitch(light) {
  return `<button type="button" class="switch" data-light="${light.id}" role="switch" aria-checked="false" aria-label="${escapeHtml(light.name)} power" disabled><i></i></button>`;
}
function buildLightCard(light) {
  const id = light.id,
    name = escapeHtml(light.name);
  return `<article class="panel light-card" id="light-${id}">
    <div class="light-head"><span class="room-icon">${icon(roomIcon(light.name))}</span><div><h2>${name}</h2><span class="state-label" data-status>Waiting</span></div>${lightSwitch(light)}</div>
    <div class="light-body"><div class="control-line"><label for="dim-${id}">Brightness</label><label class="percent" data-percent-label hidden><input id="pct-${id}" type="number" inputmode="numeric" aria-label="${name} brightness in percent" min="10" max="100" step="1">%</label></div>
    <input class="range brightness" id="dim-${id}" type="range" min="10" max="100" step="1" aria-label="${name} brightness" disabled>
    <div class="scale"><span>Dim</span><span>Bright</span></div>
    <div class="control-line"><label for="temp-${id}">White temperature</label><output for="temp-${id}" id="kelvin-${id}">—</output></div>
    <input class="range temperature" id="temp-${id}" type="range" min="2700" max="6500" step="100" aria-label="${name} white temperature" disabled>
    <div class="scale"><span>Warm</span><span>Cool</span></div></div>
    <details class="scene-list"><summary>${icon("sliders")} Light scenes <span data-scene-name></span>${icon("down")}</summary>
    <div class="scene-options" role="group" aria-label="${name} scenes">${Object.entries(scenes)
      .map(([n, label]) => `<button data-scene="${n}" aria-pressed="false" disabled>${label}</button>`)
      .join("")}</div></details></article>`;
}
function wireLight(light) {
  const id = light.id,
    card = byId("light-" + id),
    target = "light:" + id;
  const dim = byId("dim-" + id),
    pct = byId("pct-" + id),
    temp = byId("temp-" + id);
  function previewDim(value) {
    dim.value = value;
    dim.style.setProperty("--fill", ((value - 10) / 90) * 100 + "%");
    if (document.activeElement !== pct) pct.value = value;
    dim.setAttribute("aria-valuetext", value + " percent");
  }
  function wireRange(input, field, preview) {
    function update() {
      const value = Number(input.value);
      preview(value);
      adjustLight(id, field, value);
    }
    input.addEventListener("input", () => {
      input.dataset.edit = input.value;
      update();
    });
    input.addEventListener("change", () => {
      if (input.dataset.edit !== input.value) update();
      delete input.dataset.edit;
      if (!lightDrafts.has(id)) renderLights();
    });
    input.addEventListener("blur", () => {
      delete input.dataset.edit;
    });
    input.addEventListener("pointercancel", () => {
      delete input.dataset.edit;
    });
  }
  wireRange(dim, "dimming", previewDim);
  wireRange(temp, "temp", (value) => setText(byId("kelvin-" + id), number(value) + " K"));
  pct.addEventListener("focus", () => pct.select());
  pct.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      pct.value = lightDrafts.get(id)?.dimming ?? currentLight(id)?.dimming ?? "";
      pct.blur();
    }
    if (e.key === "Enter") pct.blur();
  });
  pct.addEventListener("change", () => {
    const level = lightDrafts.get(id)?.dimming ?? currentLight(id)?.dimming;
    if (pct.value === "" || !finite(pct.valueAsNumber)) {
      pct.value = level ?? "";
      return;
    }
    const value = Math.min(100, Math.max(10, Math.round(pct.valueAsNumber)));
    pct.value = value;
    if (value !== level) {
      previewDim(value);
      adjustLight(id, "dimming", value);
    }
  });
  card.addEventListener("click", (e) => {
    const button = e.target.closest("[data-scene]");
    if (button && !button.disabled) control(target, { sceneId: Number(button.dataset.scene) });
  });
}
function buildRooms(lights) {
  const key = JSON.stringify(lights.map((l) => [l.id, l.name]));
  if (lightKey === key) return;
  lightKey = key;
  byId("roomList").innerHTML =
    lights
      .map(
        (l) => `<div class="room-row" id="room-${l.id}">
      <button class="room-link" type="button" data-open="lights" data-light-open="${l.id}">
        <span class="room-icon">${icon(roomIcon(l.name))}</span>
        <span class="room-name"><strong>${escapeHtml(l.name)}</strong><span data-status></span></span>
        ${icon("right")}
      </button>${lightSwitch(l)}</div>`,
      )
      .join("") || '<p class="empty-inline">No lights configured.</p>';
  const hotspots = byId("roomHotspots");
  if (hotspots) {
    const living = lights.find((l) => /living/i.test(l.name)) ?? lights[0];
    const bedroom = lights.find((l) => /bedroom/i.test(l.name)) ?? lights[1];
    const rooms = [
      living && ["living", living],
      bedroom && bedroom !== living && ["bedroom", bedroom],
    ].filter(Boolean);
    hotspots.innerHTML = rooms
      .map(
        ([room, light]) =>
          `<button class="room-hotspot" type="button" data-room="${room}" data-open="lights" data-light-open="${light.id}" aria-label="Open ${escapeHtml(light.name)}"><span>${escapeHtml(light.name)}</span></button>`,
      )
      .join("");
  }
  byId("lightCards").innerHTML =
    lights.map(buildLightCard).join("") || '<p class="empty-inline">No lights configured.</p>';
  lights.forEach(wireLight);
}
function renderLights() {
  const lights = state?.lights || [];
  if (state) buildRooms(lights);
  const enabled = lights.some((l) => ready(l));
  for (const button of document.querySelectorAll("[data-all]")) button.disabled = !enabled || !!pending;
  for (const light of lights) {
    const id = light.id,
      row = byId("room-" + id),
      card = byId("light-" + id);
    const available = ready(light),
      on = available && light.state === true;
    const status = deviceStatus(light, "state");
    row.dataset.lit = String(on);
    card.dataset.lit = String(on);
    setText(row.querySelector("[data-status]"), roomText(light));
    setStateLabel(card.querySelector("[data-status]"), status);
    for (const box of [row, card])
      setupSwitch(box.querySelector(".switch"), available ? light.state : null, available);
    const pct = byId("pct-" + id),
      dim = byId("dim-" + id),
      temp = byId("temp-" + id);
    card.querySelector("[data-percent-label]").hidden = !on || !finite(light.dimming);
    for (const input of [pct, dim, temp]) input.disabled = !available || !!pending;
    const draft = lightDrafts.get(id);
    if (!available || (!dim.dataset.edit && draft?.dimming === undefined)) {
      const level = finite(light.dimming) ? light.dimming : 10;
      dim.value = level;
      dim.style.setProperty("--fill", ((level - 10) / 90) * 100 + "%");
      dim.setAttribute(
        "aria-valuetext",
        available && finite(light.dimming) ? level + " percent" : "Unknown",
      );
      if (document.activeElement !== pct) pct.value = light.dimming ?? "";
    }
    if (!available || (!temp.dataset.edit && draft?.temp === undefined)) {
      if (finite(light.temp)) temp.value = light.temp;
      setText(
        byId("kelvin-" + id),
        available && finite(light.temp)
          ? number(light.temp) + " K"
          : available && light.sceneId
            ? "Scene controlled"
            : "—",
      );
    }
    setText(card.querySelector("[data-scene-name]"), on ? scenes[light.sceneId] || "" : "");
    for (const b of card.querySelectorAll("[data-scene]")) {
      b.disabled = !available || !!pending;
      b.setAttribute("aria-pressed", String(on && Number(b.dataset.scene) === light.sceneId));
    }
  }
  const powered = lights.filter((light) => ready(light) && light.state === true).length;
  const connected = lights.filter(ready).length;
  setText(
    byId("lightsSummary"),
    link === "live" ? `${powered} online · ${connected} of ${lights.length} connected` : "Waiting for room states",
  );
}
const metricFields = {
  plug: [
    ["voltage", "Voltage", "V", 1],
    ["current", "Current", "A", 3],
  ],
  meter: [
    ["voltage", "Voltage", "V", 1],
    ["current", "Current", "A", 3],
    ["frequency", "Frequency", "Hz", 1],
    ["power_factor", "Power factor", "", 2],
    ["energy_kwh", "Meter total", "kWh", 2],
  ],
};
function deviceMarkup(device, domPrefix, switchIndex = null, showHeading = false) {
  const outlet = device === "plug";
  const head = showHeading
    ? `<div class="plug-section-head"><h2></h2><span class="plug-ip" data-ip></span></div>`
    : "";
  const controlEl = outlet
    ? `<button class="switch" type="button" data-plug-switch="${switchIndex}" role="switch" aria-label="Socket power" aria-checked="false" disabled><i></i></button>`
    : `<span class="tile-icon">${icon("meter")}</span>`;
  const telemetry = `<section class="panel telemetry" aria-describedby="${domPrefix}Note">
    <div class="panel-head"><h2>Power now</h2>${controlEl}</div>
    <div class="telemetry-read"><strong data-watts>—</strong><small>W</small><span data-status class="state-label">Waiting</span></div>
    <dl class="metrics">${metricFields[device].map(([field, label, unit]) => `<div><dt>${label}</dt><dd><span data-value="${field}">—</span> <small>${unit}</small></dd></div>`).join("")}</dl>${
      outlet
        ? `<div class="plug-timer-active" data-timer-banner hidden>
      <span class="timer-status" data-active="true" data-timer-status></span>
      <button type="button" class="text-btn timer-cancel" data-timer-cancel="${switchIndex}">Cancel</button>
    </div>`
        : ""
    }
    </section>`;
  if (outlet) {
    return `${head}${telemetry}
      <p class="device-note" id="${domPrefix}Note" data-note hidden></p><p class="device-fault" data-fault role="alert" hidden></p>
      <div id="${domPrefix}Charts" class="plug-charts"></div>
      <details class="panel plug-more">
        <summary>${icon("history")} Energy use &amp; Power history${icon("down")}</summary>
        <div class="plug-more-body">
          <section class="plug-more-section">
            <h3>Energy use</h3>
            <dl class="usage-list">${[
              ["today", "Today"],
              ["week", "Last 7 days"],
              ["month", "Last 30 days"],
            ]
              .map(([key, label]) => `<div><dt>${label}</dt><dd data-usage="${key}">—</dd></div>`)
              .join("")}</dl>
            <p class="since" data-since></p>
          </section>
          <section class="plug-more-section">
            <h3>Power history</h3>
            <div class="trend-read"><span>Last 24 hours</span><span id="${domPrefix}Peak"></span></div>
            <div class="trend" id="${domPrefix}Trend"><p class="chart-empty">Loading readings…</p></div>
          </section>
        </div>
      </details>`;
  }
  return `${head}<div class="device-summary">${telemetry}
    <section class="panel usage-panel"><div class="panel-head"><h2>Energy use</h2>${icon("history")}</div><dl class="usage-list">${[
      ["today", "Today"],
      ["week", "Last 7 days"],
      ["month", "Last 30 days"],
    ]
      .map(([key, label]) => `<div><dt>${label}</dt><dd data-usage="${key}">—</dd></div>`)
      .join("")}</dl><p class="since" data-since></p></section></div>
    <p class="device-note" id="${domPrefix}Note" data-note hidden></p><p class="device-fault" data-fault role="alert" hidden></p>
    <div id="${domPrefix}Charts" class="device-charts"></div>`;
}
function mountPlugs(plugs) {
  const count = plugs.length;
  if (plugKey === count) return;
  plugKey = count;
  const detail = byId("plugDetail");
  detail.classList.toggle("plug-grid", count > 0);
  if (!count) {
    detail.innerHTML = '<p class="empty-inline">No smart sockets configured in config/config.json.</p>';
    return;
  }
  const multi = count > 1;
  detail.innerHTML = plugs
    .map((_, i) => `<section class="plug-section" id="plug-section-${i}">${deviceMarkup("plug", "plug-" + i, i, multi)}</section>`)
    .join("");
  plugs.forEach((_, i) => {
    const key = "plug:" + i;
    mountCharts(key);
    renderTrend(key);
    if (activeTab === "plug") loadStats(key);
  });
}
function mountMeter() {
  byId("meterDetail").innerHTML = deviceMarkup("meter", "meter");
}
function updatePlugTimerBox(box, plug, idx) {
  if (!box) return;
  const banner = box.querySelector("[data-timer-banner]");
  if (!banner) return;
  const available = ready(plug);
  const secs = remainingCountdown(plug, idx);
  banner.hidden = !(secs > 0);
  if (secs > 0) {
    setText(banner.querySelector("[data-timer-status]"), `Turns off in ${formatCountdown(secs)}`);
    const cancelBtn = banner.querySelector("[data-timer-cancel]");
    if (cancelBtn) cancelBtn.disabled = !available || !!pending;
  }
}
function renderDeviceBox(device, box, d, usage, plugIndex = 0) {
  if (!box) return;
  const available = ready(d),
    name = d?.name || (device === "plug" ? "Smart Socket" : sectionTitles.meter);
  const heading = box.querySelector(".plug-section-head h2");
  if (heading) setText(heading, name);
  const ipEl = box.querySelector("[data-ip]");
  if (ipEl) setText(ipEl, d?.ip || "");
  setText(box.querySelector("[data-watts]"), available ? number(d.power) : "—");
  const status = deviceStatus(d, device === "plug" ? "on" : null);
  setStateLabel(box.querySelector("[data-status]"), status);
  if (device === "plug") {
    const toggle = box.querySelector("[data-plug-switch]");
    if (toggle) {
      toggle.setAttribute("aria-label", name + " power");
      setupSwitch(toggle, available ? d.on : null, available);
    }
  }
  for (const [field, , , digits] of metricFields[device])
    setText(box.querySelector(`[data-value="${field}"]`), available ? number(d[field], digits) : "—");
  if (device === "plug") updatePlugTimerBox(box, d, plugIndex);
  const note = box.querySelector("[data-note]");
  let text = "";
  if (status === "Setup needed") text = "Add the device ID and local key in config/config.json.";
  else if (status === "Offline" && device !== "plug")
    text = "Check the meter’s power and Wi-Fi connection.";
  else if (available && !finite(d.power)) text = "Waiting for a power reading from the device.";
  note.hidden = !text;
  setText(note, text);
  const fault = box.querySelector("[data-fault]");
  const issues =
    device === "plug" && available ? [...new Set(faults.filter((_, i) => (d.fault >> i) & 1))] : [];
  fault.hidden = !issues.length;
  setText(fault, issues.join(" · "));
  for (const key of ["today", "week", "month"]) {
    const usageEl = box.querySelector(`[data-usage="${key}"]`);
    if (!usageEl) continue;
    const wh = usage?.[key];
    const known = usage?.coverage ? usage.coverage[key] > 0 : !!usage?.since;
    setText(
      usageEl,
      known && finite(wh) ? (wh >= 1000 ? number(wh / 1000, 2) + " kWh" : number(wh) + " Wh") : "—",
    );
  }
  const sinceEl = box.querySelector("[data-since]");
  if (sinceEl) {
    setText(
      sinceEl,
      usage?.since
        ? "Records since " +
            new Date(usage.since + "T12:00:00").toLocaleDateString(undefined, {
              day: "numeric",
              month: "short",
              year: "numeric",
            })
        : "Waiting for recorded usage.",
    );
  }
}
function renderPlugs() {
  const plugs = plugsList();
  mountPlugs(plugs);
  const single = plugs.length === 1;
  const tabLabel = single ? plugs[0]?.name || "PC Socket" : "Sockets";
  sectionTitles.plug = tabLabel;
  setText(byId("tab-plug").querySelector("span"), tabLabel);
  setText(byId("plugName"), tabLabel);
  if (!plugs.length) {
    setText(byId("plugSubtitle"), "No sockets configured");
    return;
  }
  if (single) {
    setText(byId("plugSubtitle"), "Smart socket · Switching and energy monitoring");
  } else {
    const powered = plugs.filter((p) => ready(p) && p.on === true).length;
    const connected = plugs.filter(ready).length;
    setText(
      byId("plugSubtitle"),
      link === "live"
        ? `${powered} online · ${connected} of ${plugs.length} connected`
        : "Smart sockets · Switching and energy monitoring",
    );
  }
  plugs.forEach((plug, i) => {
    const usage = state?.plug_usages?.[i] ?? (i === 0 ? state?.usage : null);
    renderDeviceBox("plug", byId("plug-section-" + i), plug, usage, i);
  });
  const timerBtn = byId("openTimerDialog");
  if (timerBtn) timerBtn.disabled = !plugs.some(ready) || !!pending;
  if (byId("plugTimerDialog")?.open) renderTimerDialog();
}
function renderMeter() {
  const d = state?.meter;
  const name = d?.name || sectionTitles.meter;
  sectionTitles.meter = name;
  setText(byId("meterName"), name);
  setText(byId("meterSubtitle"), "Blackt BT710FM · Electricity meter");
  renderDeviceBox("meter", byId("meterDetail"), d, state?.meter_usage);
}
function mountPower(plugs = plugsList()) {
  const count = plugs.length;
  if (powerKey === count) return;
  powerKey = count;
  const rows = [
    ...plugs.map(
      (_, i) =>
        `<button class="source-row" type="button" data-open="plug" data-plug="${i}"><span class="source-icon">${icon("plug")}</span><span class="source-name"><b></b><small></small></span><strong>— W</strong>${icon("right")}</button>`,
    ),
    `<button class="source-row" type="button" data-open="meter"><span class="source-icon">${icon("meter")}</span><span class="source-name"><b></b><small></small></span><strong>— W</strong>${icon("right")}</button>`,
  ];
  byId("powerSources").innerHTML = rows.join("");
}
function renderOverview() {
  const plugs = plugsList();
  mountPower(plugs);
  const values = [];
  const entries = [
    ...plugs.map((d, i) => ({
      d,
      row: byId("powerSources").querySelector(`[data-open="plug"][data-plug="${i}"]`),
      fallback: d?.name || `Smart Plug ${i + 1}`,
      powerKey: "on",
      plugIndex: i,
    })),
    {
      d: state?.meter,
      row: byId("powerSources").querySelector('[data-open="meter"]'),
      fallback: sectionTitles.meter,
      powerKey: null,
    },
  ];
  for (const { d, row, fallback, powerKey: pk, plugIndex } of entries) {
    if (!row) continue;
    setText(row.querySelector("b"), d?.name || fallback);
    const baseStatus = deviceStatus(d, pk);
    const secs = plugIndex !== undefined ? remainingCountdown(d, plugIndex) : 0;
    setText(row.querySelector("small"), secs > 0 ? `${baseStatus} · ${formatCountdownShort(secs)} left` : baseStatus);
    const value = ready(d) && finite(d.power) ? d.power : null;
    values.push(value);
    setText(row.querySelector("strong"), number(value) + " W");
  }
  const known = values.filter(finite),
    total = known.reduce((sum, value) => sum + value, 0);
  setText(byId("totalWatts"), known.length ? number(total) : "—");
  setText(
    byId("powerCoverage"),
    link === "live" ? `${known.length} of ${entries.length} devices reporting` : "Waiting for readings",
  );
  const all = state
    ? [...state.lights, ...plugs, state.meter, ...(state.ac?.configured ? [state.ac] : [])].filter(Boolean)
    : [];
  const lit = state?.lights.filter((l) => ready(l) && l.state === true).length ?? 0;
  setText(
    byId("overviewSummary"),
    link === "live"
      ? `${all.filter(ready).length} of ${all.length} connected · ${lit} ${lit === 1 ? "light" : "lights"} online`
      : link === "lost"
        ? "Live readings unavailable"
        : "Connecting to your devices…",
  );
}
function render() {
  const indicator = byId("connection");
  indicator.dataset.state = link;
  setText(
    indicator.querySelector("[data-full]"),
    { pending: "Connecting", live: "Connected locally", lost: "Reconnecting" }[link],
  );
  setText(indicator.querySelector("[data-short]"), { pending: "Connecting", live: "Connected", lost: "Retrying" }[link]);
  byId("connectionNotice").hidden = link !== "lost";
  byId("overviewRetry").hidden = link !== "lost";
  renderLights();
  if (state?.ac?.name) sectionTitles.ac = state.ac.name;
  renderAc(state?.ac, link, !!pending);
  renderPlugs();
  renderMeter();
  renderOverview();
  if (state) setChartDevices(plugsList(), state?.meter?.name);
  document.title = sectionTitles[activeTab] + " · SmartHome";
}
function applyState(next) {
  // Older running servers can still report the socket's previous default name.
  if (next.plug?.name === "Wipro Plug") next.plug.name = "PC Socket";
  state = next;
  link = "live";
  const now = Date.now();
  const plugs = Array.isArray(next.plugs) ? next.plugs : next.plug ? [next.plug] : [];
  plugs.forEach((p, i) => {
    const secs = ready(p) && p.on === true && finite(p.countdown) && p.countdown > 0 ? Math.round(p.countdown) : 0;
    plugTimerSync.set(i, { seconds: secs, syncedAt: now });
  });
  render();
}
async function refresh(force = false) {
  if ((fetching || pending) && !force) return;
  const id = ++generation;
  fetching = true;
  try {
    const next = await api("/api/state");
    if (id !== generation) return;
    applyState(next);
  } catch {
    if (id !== generation) return;
    link = "lost";
    render();
  } finally {
    if (id === generation) fetching = false;
  }
}
let eventSource = null;
function connectEvents() {
  if (typeof EventSource !== "function") return;
  if (eventSource) eventSource.close();
  const es = new EventSource("/api/events");
  eventSource = es;
  es.onmessage = (event) => {
    if (pending) return;
    try {
      const next = JSON.parse(event.data);
      generation++;
      fetching = false;
      applyState(next);
    } catch {
      // Ignore malformed payloads; polling fallback remains active.
    }
  };
}
async function sendControl(target, action) {
  try {
    const response = await api("/api/control", { target, action });
    if (response.warnings?.length)
      message("Some lights didn’t respond. " + response.warnings.join(" · "));
    return true;
  } catch (err) {
    message(
      err.name === "AbortError"
        ? "No confirmation from the server. Checking the device state."
        : err.message || "The command could not be completed.",
    );
    return false;
  }
}
function adjustLight(id, field, value) {
  if (pending || !ready(currentLight(id))) return;
  const draft = lightDrafts.get(id);
  if (draft?.[field] === value) return;
  lightDrafts.set(id, { ...draft, [field]: value });
  queuedLightChanges.set(id, { ...queuedLightChanges.get(id), [field]: value });
  if (!sendingLightChanges) sendingLightChanges = flushLightChanges();
}
async function flushLightChanges() {
  try {
    do {
      while (queuedLightChanges.size) {
        const [id, action] = queuedLightChanges.entries().next().value;
        queuedLightChanges.delete(id);
        if (!ready(currentLight(id))) continue;
        // Send the first position immediately, then pick up the latest position at each interval.
        const [sent] = await Promise.all([
          sendControl("light:" + id, action),
          new Promise((resolve) => setTimeout(resolve, lightUpdateInterval)),
        ]);
        if (!sent && queuedLightChanges.size) await refresh(true);
      }
      await refresh(true);
    } while (queuedLightChanges.size);
  } finally {
    lightDrafts.clear();
    sendingLightChanges = null;
    renderLights();
  }
}
async function control(target, action) {
  if (pending || link !== "live") return;
  pending = target;
  generation++;
  fetching = false;
  render();
  try {
    // A later switch or scene must take effect after the last slider position.
    if (sendingLightChanges) await sendingLightChanges;
    if (link !== "live") return;
    if (target.startsWith("light:") && !ready(currentLight(Number(target.slice(6))))) return;
    if (target.startsWith("plug:")) {
      const idx = Number(target.slice(5));
      if (!ready(plugsList()[idx])) return;
    } else if (target === "plug" && !ready(plugsList()[0])) return;
    await sendControl(target, action);
  } finally {
    await refresh(true);
    pending = null;
    render();
  }
}
function askPlug(index = 0) {
  const plug = plugsList()[index];
  if (!ready(plug) || typeof plug.on !== "boolean" || pending) return;
  if (!plug.on) {
    control("plug:" + index, { state: true });
    return;
  }
  confirmPlugIndex = index;
  byId("plugConfirmTitle").textContent = "Turn off " + plug.name + "?";
  const dialog = byId("plugConfirm");
  if (typeof dialog.showModal === "function") {
    dialog.showModal();
    byId("plugCancel").focus();
  } else if (window.confirm("Turn off " + plug.name + "? Anything connected will lose power."))
    control("plug:" + index, { state: false });
}
function updateClock() {
  if (document.hidden || activeTab !== "overview") return;
  const now = new Date();
  byId("today").dateTime = now.toISOString();
  const day = localDate(now);
  if (day !== displayedDay) {
    displayedDay = day;
    byId("todayDate").textContent = now.toLocaleDateString(undefined, {
      weekday: "short", month: "short", day: "numeric",
    });
  }
  setText(byId("todayClock"), clockTime(now.getHours(), now.getMinutes(), now.getSeconds()));
}
mountPlugs(plugsList());
mountMeter();
mountPower();
setupAc(control, message);
setupCharts(showTab);
for (const [index, key] of sections.entries()) {
  const tab = byId("tab-" + key);
  tab.addEventListener("click", () => showTab(key));
  tab.addEventListener("keydown", (e) => {
    const n = sections.length;
    const dest = {
      ArrowRight: (index + 1) % n,
      ArrowDown: (index + 1) % n,
      ArrowLeft: (index + n - 1) % n,
      ArrowUp: (index + n - 1) % n,
      Home: 0,
      End: n - 1,
    }[e.key];
    if (dest !== undefined) {
      e.preventDefault();
      showTab(sections[dest], true);
    }
  });
}
const mobile = matchMedia("(max-width: 760px)");
function navOrientation() {
  document
    .querySelector(".tabs")
    .setAttribute("aria-orientation", mobile.matches ? "horizontal" : "vertical");
}
navOrientation();
mobile.addEventListener("change", navOrientation);
document.addEventListener("click", (e) => {
  const button = e.target.closest("button");
  if (!button || button.disabled) return;
  if (button.dataset.all) control("lights", { state: button.dataset.all === "on" });
  if (button.dataset.light !== undefined) {
    const l = currentLight(Number(button.dataset.light));
    if (ready(l) && typeof l.state === "boolean") control("light:" + l.id, { state: !l.state });
  }
  if (button.dataset.open) {
    const targetDevice =
      button.dataset.plug !== undefined
        ? "plug:" + button.dataset.plug
        : button.dataset.lightOpen !== undefined
          ? "light:" + button.dataset.lightOpen
          : null;
    showTab(button.dataset.open, true, targetDevice);
  }
  if (button.dataset.plugSwitch !== undefined) askPlug(Number(button.dataset.plugSwitch));
  if (button.dataset.timerCancel !== undefined) {
    control("plug:" + button.dataset.timerCancel, { countdown: 0 });
  }
});
function renderTimerDialog() {
  const plugs = plugsList();
  if (!plugs.length) return;
  if (timerPlugIndex < 0 || timerPlugIndex >= plugs.length) timerPlugIndex = 0;
  byId("timerSockets").innerHTML = plugs
    .map(
      (p, i) =>
        `<button type="button" data-timer-plug="${i}" aria-pressed="${i === timerPlugIndex}">${escapeHtml(p?.name || `Smart Plug ${i + 1}`)}</button>`,
    )
    .join("");
  for (const btn of byId("timerModes").querySelectorAll("[data-timer-mode]")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.timerMode === timerMode));
  }
  const plug = plugs[timerPlugIndex];
  const name = plug?.name || `Smart Plug ${timerPlugIndex + 1}`;
  const available = ready(plug);
  const mins = Number(byId("timerMinutes").value);
  const activeSecs = remainingCountdown(plug, timerPlugIndex);
  const clearBtn = byId("timerClear");
  clearBtn.hidden = !(activeSecs > 0);
  clearBtn.disabled = !available || !!pending;
  let summary = "";
  let canApply = false;
  if (!available) {
    summary = `${name} is offline.`;
  } else if (timerMode === "off_after" && plug.on !== true) {
    summary = `${name} is currently off. Switch to “On for” to turn it on with a timer.`;
  } else if (!Number.isFinite(mins) || mins < 1 || mins > 1440) {
    summary = "Enter a duration between 1 and 1,440 minutes.";
  } else if (timerMode === "on_for") {
    summary = `${name} will turn on now and shut off after ${Math.round(mins)} min.`;
    canApply = !pending;
  } else {
    summary = `${name} will shut off after ${Math.round(mins)} min.`;
    canApply = !pending;
  }
  setText(byId("timerSummary"), summary);
  byId("timerApply").disabled = !canApply;
}
function openTimerDialog() {
  const plugs = plugsList();
  if (!plugs.some(ready) || pending) return;
  if (!ready(plugs[timerPlugIndex])) {
    const idx = plugs.findIndex(ready);
    if (idx !== -1) timerPlugIndex = idx;
  }
  timerMode = "on_for";
  renderTimerDialog();
  const dialog = byId("plugTimerDialog");
  if (typeof dialog.showModal === "function") dialog.showModal();
}
byId("openTimerDialog").addEventListener("click", openTimerDialog);
byId("timerSockets").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-timer-plug]");
  if (!btn) return;
  timerPlugIndex = Number(btn.dataset.timerPlug);
  renderTimerDialog();
});
byId("timerModes").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-timer-mode]");
  if (!btn) return;
  timerMode = btn.dataset.timerMode;
  renderTimerDialog();
});
byId("plugTimerForm").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-timer-preset]");
  if (!btn) return;
  byId("timerMinutes").value = btn.dataset.timerPreset;
  renderTimerDialog();
});
byId("timerMinutes").addEventListener("input", renderTimerDialog);
byId("timerCancel").addEventListener("click", () => byId("plugTimerDialog").close());
byId("timerClear").addEventListener("click", () => {
  byId("plugTimerDialog").close();
  control("plug:" + timerPlugIndex, { countdown: 0 });
});
byId("plugTimerForm").addEventListener("submit", (e) => {
  e.preventDefault();
  if (pending || link !== "live") return;
  const raw = Number(byId("timerMinutes").value);
  if (!Number.isFinite(raw) || raw < 1 || raw > 1440) {
    renderTimerDialog();
    return;
  }
  const mins = Math.round(raw);
  byId("plugTimerDialog").close();
  control(
    "plug:" + timerPlugIndex,
    timerMode === "on_for" ? { state: true, countdown: mins * 60 } : { countdown: mins * 60 },
  );
});
byId("plugCancel").addEventListener("click", () => byId("plugConfirm").close());
byId("plugConfirmOff").addEventListener("click", () => {
  byId("plugConfirm").close();
  control("plug:" + confirmPlugIndex, { state: false });
});
byId("toastClose").addEventListener("click", () => {
  clearTimeout(toastTimer);
  byId("toast").hidden = true;
});
for (const button of [byId("retryState"), byId("overviewRetry")]) {
  button.addEventListener("click", () => {
    refresh(true);
    if (eventSource?.readyState === EventSource.CLOSED) connectEvents();
  });
}
window.addEventListener("hashchange", () => showTab(location.hash.slice(1)));
function refreshCharts() {
  refreshHistory();
  loadActiveTabStats(true);
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    updateClock();
    refresh();
    refreshCharts();
    if (eventSource?.readyState === EventSource.CLOSED) connectEvents();
  }
});
showTab(location.hash.slice(1));
render();
refresh();
connectEvents();
refreshHistory();
function tickPlugTimers() {
  if (document.hidden) return;
  if (activeTab === "plug") {
    plugsList().forEach((plug, i) => updatePlugTimerBox(byId("plug-section-" + i), plug, i));
  } else if (activeTab === "overview") {
    plugsList().forEach((plug, i) => {
      const row = byId("powerSources").querySelector(`[data-open="plug"][data-plug="${i}"]`);
      if (!row) return;
      const secs = remainingCountdown(plug, i);
      const base = deviceStatus(plug, "on");
      setText(row.querySelector("small"), secs > 0 ? `${base} · ${formatCountdownShort(secs)} left` : base);
    });
  }
}
setInterval(() => {
  updateClock();
  tickPlugTimers();
}, 1000);
setInterval(() => {
  if (!document.hidden && eventSource?.readyState !== EventSource.OPEN) refresh();
}, 2500);
setInterval(() => {
  if (!document.hidden) refreshCharts();
}, 30000);
