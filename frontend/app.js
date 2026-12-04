import { api, byId, clockTime, escapeHtml, finite, icon, localDate, number } from "./ui.js";
import { setupCharts, setChartNames, refreshHistory, loadStats } from "./charts.js";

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
const sections = ["overview", "lights", "plug", "meter"];
const sectionTitles = {
  overview: "Home Overview",
  lights: "Lights",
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
  activeTab = "overview",
  toastTimer;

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
function showTab(name, focus = false) {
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
  if (activeTab === "plug" || activeTab === "meter") loadStats(activeTab);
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
      <span class="room-icon">${icon(roomIcon(l.name))}</span><div class="room-name"><strong>${escapeHtml(l.name)}</strong><span data-status></span></div>${lightSwitch(l)}</div>`,
      )
      .join("") || '<p class="empty-inline">No lights configured.</p>';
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
function mountDevice(device) {
  const outlet = device === "plug";
  byId(device + "Detail").innerHTML = `<div class="device-summary"><section class="panel telemetry" aria-describedby="${device}Note">
    <div class="panel-head"><h2>Power now</h2>${outlet ? '<button id="plugSwitch" class="switch" type="button" role="switch" aria-label="PC Socket power" aria-checked="false" disabled><i></i></button>' : `<span class="tile-icon">${icon("meter")}</span>`}</div>
    <div class="telemetry-read"><strong data-watts>—</strong><small>W</small><span data-status class="state-label">Waiting</span></div>
    <dl class="metrics">${metricFields[device].map(([field, label, unit]) => `<div><dt>${label}</dt><dd><span data-value="${field}">—</span> <small>${unit}</small></dd></div>`).join("")}</dl>
    </section>
    <section class="panel usage-panel"><div class="panel-head"><h2>Energy use</h2>${icon("history")}</div><dl class="usage-list">${[
      ["today", "Today"],
      ["week", "Last 7 days"],
      ["month", "Last 30 days"],
    ]
      .map(([key, label]) => `<div><dt>${label}</dt><dd data-usage="${key}">—</dd></div>`)
      .join("")}</dl><p class="since" data-since></p></section></div>
    <p class="device-note" id="${device}Note" data-note hidden></p><p class="device-fault" data-fault role="alert" hidden></p>
    <div id="${device}Charts" class="device-charts"></div>`;
}
function renderDevice(device) {
  const d = state?.[device],
    available = ready(d),
    name = d?.name || sectionTitles[device],
    box = byId(device + "Detail");
  sectionTitles[device] = name;
  setText(byId(device + "Name"), name);
  setText(
    byId(device + "Subtitle"),
    device === "plug"
      ? "Smart socket · Switching and energy monitoring"
      : "Blackt BT710FM · Electricity meter",
  );
  setText(box.querySelector("[data-watts]"), available ? number(d.power) : "—");
  const status = deviceStatus(d, device === "plug" ? "on" : null);
  setStateLabel(box.querySelector("[data-status]"), status);
  if (device === "plug") {
    const toggle = byId("plugSwitch");
    setText(byId("tab-plug").querySelector("span"), name);
    toggle.setAttribute("aria-label", name + " power");
    setupSwitch(toggle, available ? d.on : null, available);
  }
  for (const [field, , , digits] of metricFields[device])
    setText(box.querySelector(`[data-value="${field}"]`), available ? number(d[field], digits) : "—");
  const note = box.querySelector("[data-note]");
  let text = "";
  if (status === "Setup needed") text = "Add the device ID and local key in config/config.json.";
  else if (status === "Offline")
    text =
      device === "plug"
        ? "Check that the socket has power and is connected to Wi-Fi."
        : "Check the meter’s power and Wi-Fi connection.";
  else if (available && !finite(d.power)) text = "Waiting for a power reading from the device.";
  note.hidden = !text;
  setText(note, text);
  const fault = box.querySelector("[data-fault]");
  const issues =
    device === "plug" && available ? [...new Set(faults.filter((_, i) => (d.fault >> i) & 1))] : [];
  fault.hidden = !issues.length;
  setText(fault, issues.join(" · "));
  const usage = device === "plug" ? state?.usage : state?.meter_usage;
  for (const key of ["today", "week", "month"]) {
    const wh = usage?.[key];
    const known = usage?.coverage ? usage.coverage[key] > 0 : !!usage?.since;
    setText(
      box.querySelector(`[data-usage="${key}"]`),
      known && finite(wh) ? (wh >= 1000 ? number(wh / 1000, 2) + " kWh" : number(wh) + " Wh") : "—",
    );
  }
  setText(
    box.querySelector("[data-since]"),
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
function mountPower() {
  byId("powerSources").innerHTML = ["plug", "meter"]
    .map(
      (key) =>
        `<button class="source-row" type="button" data-open="${key}"><span class="source-icon">${icon(key)}</span><span class="source-name"><b></b><small></small></span><strong>— W</strong>${icon("right")}</button>`,
    )
    .join("");
}
function renderOverview() {
  const values = [];
  for (const key of ["plug", "meter"]) {
    const d = state?.[key],
      row = byId("powerSources").querySelector(`[data-open="${key}"]`);
    setText(row.querySelector("b"), d?.name || sectionTitles[key]);
    setText(row.querySelector("small"), deviceStatus(d, key === "plug" ? "on" : null));
    const value = ready(d) && finite(d.power) ? d.power : null;
    values.push(value);
    setText(row.querySelector("strong"), number(value) + " W");
  }
  const known = values.filter(finite),
    total = known.reduce((sum, value) => sum + value, 0);
  setText(byId("totalWatts"), known.length ? number(total) : "—");
  setText(
    byId("powerCoverage"),
    link === "live" ? `${known.length} of 2 devices reporting` : "Waiting for readings",
  );
  const all = state ? [...state.lights, state.plug, state.meter].filter(Boolean) : [];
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
  for (const k of ["plug", "meter"]) renderDevice(k);
  renderOverview();
  setChartNames(state?.plug?.name, state?.meter?.name);
  document.title = sectionTitles[activeTab] + " · SmartHome";
}
async function refresh(force = false) {
  if ((fetching || pending) && !force) return;
  const id = ++generation;
  fetching = true;
  try {
    const next = await api("/api/state");
    if (id !== generation) return;
    // Older running servers can still report the socket's previous default name.
    if (next.plug?.name === "Wipro Plug") next.plug.name = "PC Socket";
    state = next;
    link = "live";
  } catch {
    if (id !== generation) return;
    link = "lost";
  } finally {
    if (id === generation) {
      fetching = false;
      render();
    }
  }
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
    if (target === "plug" && !ready(state.plug)) return;
    await sendControl(target, action);
  } finally {
    await refresh(true);
    pending = null;
    render();
  }
}
function askPlug() {
  const plug = state?.plug;
  if (!ready(plug) || typeof plug.on !== "boolean" || pending) return;
  if (!plug.on) {
    control("plug", { state: true });
    return;
  }
  byId("plugConfirmTitle").textContent = "Turn off " + plug.name + "?";
  const dialog = byId("plugConfirm");
  if (typeof dialog.showModal === "function") {
    dialog.showModal();
    byId("plugCancel").focus();
  } else if (window.confirm("Turn off " + plug.name + "? Anything connected will lose power."))
    control("plug", { state: false });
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
for (const key of ["plug", "meter"]) mountDevice(key);
mountPower();
setupCharts(showTab);
for (const [index, key] of sections.entries()) {
  const tab = byId("tab-" + key);
  tab.addEventListener("click", () => showTab(key));
  tab.addEventListener("keydown", (e) => {
    const dest = {
      ArrowRight: (index + 1) % 4,
      ArrowDown: (index + 1) % 4,
      ArrowLeft: (index + 3) % 4,
      ArrowUp: (index + 3) % 4,
      Home: 0,
      End: 3,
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
  if (button.dataset.open) showTab(button.dataset.open, true);
});
byId("plugSwitch").addEventListener("click", askPlug);
byId("plugCancel").addEventListener("click", () => byId("plugConfirm").close());
byId("plugConfirmOff").addEventListener("click", () => {
  byId("plugConfirm").close();
  control("plug", { state: false });
});
byId("toastClose").addEventListener("click", () => {
  clearTimeout(toastTimer);
  byId("toast").hidden = true;
});
for (const button of [byId("retryState"), byId("overviewRetry")]) {
  button.addEventListener("click", () => refresh(true));
}
window.addEventListener("hashchange", () => showTab(location.hash.slice(1)));
function refreshCharts() {
  refreshHistory();
  if (activeTab === "plug" || activeTab === "meter") loadStats(activeTab, true);
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    updateClock();
    refresh();
    refreshCharts();
  }
});
showTab(location.hash.slice(1));
render();
refresh();
refreshHistory();
setInterval(updateClock, 1000);
setInterval(() => {
  if (!document.hidden) refresh();
}, 2500);
setInterval(() => {
  if (!document.hidden) refreshCharts();
}, 30000);
