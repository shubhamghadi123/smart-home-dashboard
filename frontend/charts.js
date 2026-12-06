import { api, byId, clockTime, escapeHtml, finite, icon, localDate, number } from "./ui.js";

let plugKeys = ["plug:0"];
const names = { "plug:0": "PC Socket", meter: "AC Meter" };
const history = {};
let weekDevice = "plug:0";
let weekDevicesKey = "";
let weekKey = "";
let historyBusy = false;
const statistics = {};
const trendState = {};
const domKey = (device) => String(device).replace(":", "-");
const allDevices = () => [...plugKeys, "meter"];
const dayLabel = (iso, options) => new Date(iso + "T12:00:00").toLocaleDateString(undefined, options);
const energyText = (wh) => (wh >= 1000 ? number(wh / 1000, 2) + " kWh" : number(wh) + " Wh");
const chartState = (text) => `<p class="chart-empty">${escapeHtml(text)}</p>`;

function showChartTip(container, text, xSvg, ySvg, widthSvg, heightSvg, offsetPx = 8) {
  const tip = container.querySelector(".chart-tip");
  if (!tip) return;
  const xPct = Math.max(0, Math.min(100, (xSvg / widthSvg) * 100));
  const yPct = Math.max(0, Math.min(100, (ySvg / heightSvg) * 100));
  tip.textContent = text;
  tip.style.left = xPct.toFixed(2) + "%";
  tip.style.top = yPct.toFixed(2) + "%";
  tip.style.transform = `translate(-${xPct.toFixed(2)}%, calc(-100% - ${offsetPx}px))`;
  tip.hidden = false;
}

function hideChartTip(container) {
  const tip = container?.querySelector(".chart-tip");
  if (tip) tip.hidden = true;
}

function scaleTop(max) {
  if (!(max > 0)) return 1;
  const step = 10 ** Math.floor(Math.log10(max));
  return ([1, 2, 5, 10].find((n) => n * step >= max) || 10) * step;
}

function setChartDevices(plugs, meterName) {
  const list = Array.isArray(plugs) ? plugs : [];
  const nextPlugKeys = list.map((_, i) => `plug:${i}`);
  const changed =
    nextPlugKeys.length !== plugKeys.length || nextPlugKeys.some((k, i) => k !== plugKeys[i]);
  plugKeys = nextPlugKeys;
  for (const key of Object.keys(names)) {
    if (key.startsWith("plug:") && !plugKeys.includes(key)) delete names[key];
  }
  list.forEach((plug, i) => {
    names[`plug:${i}`] = plug?.name || `Smart Plug ${i + 1}`;
  });
  names.meter = meterName || "AC Meter";

  const entries = [...plugKeys.map((k) => [k, names[k]]), ["meter", names.meter]];
  const sig = JSON.stringify(entries);
  const wrap = byId("weekDevices");
  if (weekDevicesKey !== sig) {
    weekDevicesKey = sig;
    wrap.innerHTML = entries
      .map(
        ([key, label]) =>
          `<button data-device="${escapeHtml(key)}" aria-pressed="${key === weekDevice}">${escapeHtml(label)}</button>`,
      )
      .join("");
  }
  if (!entries.some(([k]) => k === weekDevice)) {
    weekDevice = entries[0][0];
    renderWeek();
  }
  if (changed) {
    for (const key of Object.keys(statistics)) {
      if (key.startsWith("plug:") && !plugKeys.includes(key)) {
        delete statistics[key];
        delete trendState[key];
      }
    }
    for (const key of plugKeys) mountCharts(key);
    refreshHistory();
  }
}

function renderWeek() {
  const item = history[weekDevice];
  const content = byId("weekContent");
  const selected = document.activeElement?.dataset.day;
  for (const b of byId("weekDevices").querySelectorAll("button"))
    b.setAttribute("aria-pressed", b.dataset.device === weekDevice);
  const key = JSON.stringify([weekDevice, item?.failed, item?.daily, item?.recorded_days]);
  if (weekKey === key) return;
  weekKey = key;
  byId("weekPeriod").textContent = "Past 7 days";
  if (!item || item.failed) {
    content.innerHTML = chartState(
      item?.failed ? "History is unavailable. It will retry automatically." : "Loading energy history…",
    );
    return;
  }
  const days = item.daily || [];
  const recorded = new Set(item.recorded_days ?? days.filter(([, v]) => v > 0).map(([d]) => d));
  if (days.length) {
    const fmt = { month: "short", day: "numeric" };
    byId("weekPeriod").textContent = dayLabel(days[0][0], fmt) + " – " + dayLabel(days.at(-1)[0], fmt);
  }
  const known = days.filter(([date]) => recorded.has(date));
  const sum = known.reduce((total, [, v]) => total + v, 0);
  const unit = sum > 0 && sum < 1000 ? "Wh" : "kWh";
  const value = known.length ? number(unit === "Wh" ? sum : sum / 1000, 2) : "—";
  let plot = chartState("No recorded energy for these seven days.");
  if (known.length) {
    const max = scaleTop(Math.max(...known.map(([, v]) => v)));
    const peakUnit = max >= 1000 ? "kWh" : "Wh";
    const tick = (n) => number(peakUnit === "kWh" ? n / 1000 : n, 2);
    const bars = days
      .map(([date, wh]) => {
        const has = recorded.has(date);
        const amount = has ? energyText(wh) : "No reading";
        return `<button type="button" class="week-column" data-day="${date}" aria-label="${escapeHtml(dayLabel(date, { weekday: "long", month: "short", day: "numeric" }) + ", " + amount)}">
        <span class="bar-slot"><i class="${has ? "known" : ""}" style="--height:${(Math.max(0, wh) / max) * 100}%"></i><span class="bar-tip">${escapeHtml(amount)}</span></span>
        <span class="day-label">${escapeHtml(dayLabel(date, { weekday: "short" }))}</span></button>`;
      })
      .join("");
    plot = `<div class="week-plot"><div class="y-labels" aria-hidden="true"><span>${tick(max)} ${peakUnit}</span><span>${tick(max / 2)}</span><span>0</span></div>
      <div class="week-bars" role="group" aria-label="Daily energy use">${bars}</div></div>`;
  }
  content.innerHTML = `<div class="week-total"><span class="muted">Past 7 days</span><strong>${value}<small>${unit}</small></strong></div>${plot}`;
  if (selected) content.querySelector(`[data-day="${selected}"]`)?.focus({ preventScroll: true });
}

function renderTrend(device) {
  const item = history[device];
  const prefix = domKey(device);
  const box = byId(prefix + "Trend");
  const peak = byId(prefix + "Peak");
  if (!box || !peak) return;
  peak.textContent = "";
  if (!item || item.failed) {
    delete trendState[device];
    box.innerHTML = chartState(
      item?.failed
        ? "Power history is unavailable. It will retry automatically."
        : "Loading power history…",
    );
    return;
  }
  const points = (item.minutes || []).filter(([ts, w]) => finite(ts) && finite(w));
  if (points.length < 2) {
    delete trendState[device];
    box.innerHTML = chartState(
      points.length
        ? "One reading recorded. The next reading will start the curve."
        : "No power readings recorded in the past 24 hours.",
    );
    return;
  }
  const [start, end] = item.window;
  const max = Math.max(...points.map((p) => p[1]));
  const top = scaleTop(max);
  const x = (t) => 42 + ((t - start) / Math.max(1, end - start)) * 540;
  const y = (v) => 133 - (v / top) * 107;
  let path = "",
    dots = "";
  const coords = [];
  points.forEach(([t, w], i) => {
    const gap = !i || t - points[i - 1][0] > 15 * 60;
    const cx = x(t),
      cy = y(w),
      px = cx.toFixed(1),
      py = cy.toFixed(1);
    coords.push({ t, w, x: cx, y: cy });
    path += `${gap ? "M" : "L"}${px} ${py} `;
    if (gap && (i + 1 === points.length || points[i + 1][0] - t > 15 * 60))
      dots += `<circle cx="${px}" cy="${py}" r="2.2"/>`;
  });
  trendState[device] = { box, points: coords };
  const axes = [0, 0.5, 1]
    .map((k, i) => {
      const time = new Date((start + k * (end - start)) * 1000);
      const label = clockTime(time.getHours(), time.getMinutes());
      return `<text x="${42 + 540 * k}" y="156" text-anchor="${["start", "middle", "end"][i]}">${label}</text>`;
    })
    .join("");
  const peakWatts = number(max);
  peak.textContent = "Peak " + peakWatts + " W";
  box.innerHTML = `<svg class="trend-graph" viewBox="0 0 600 165" role="img" aria-label="Recorded power over the last 24 hours. Peak ${peakWatts} watts.">
    <g class="grid-lines"><path d="M42 26H582M42 79.5H582M42 133H582"/></g><g class="axis-text"><text x="34" y="30" text-anchor="end">${number(top)}</text><text x="34" y="137" text-anchor="end">0 W</text>${axes}</g>
    <line class="trend-guide" x1="0" y1="26" x2="0" y2="133" hidden/><path class="power-line" d="${path}"/><g class="power-dots">${dots}</g>
    <circle class="trend-focus" cx="0" cy="0" r="4" hidden/></svg><span class="chart-tip" hidden></span>`;
}

function hoverTrend(device, clientX) {
  const st = trendState[device];
  if (!st?.points?.length) return;
  const svg = st.box.querySelector(".trend-graph");
  if (!svg) return;
  const bounds = svg.getBoundingClientRect();
  if (!bounds.width) return;
  const svgX = ((clientX - bounds.left) / bounds.width) * 600;
  if (svgX < 30 || svgX > 590) {
    clearTrendHover(device);
    return;
  }
  let best = st.points[0];
  let bestDist = Math.abs(best.x - svgX);
  for (let i = 1; i < st.points.length; i++) {
    const d = Math.abs(st.points[i].x - svgX);
    if (d < bestDist) {
      best = st.points[i];
      bestDist = d;
    }
  }
  const guide = svg.querySelector(".trend-guide");
  const focus = svg.querySelector(".trend-focus");
  if (guide) {
    guide.setAttribute("x1", best.x.toFixed(1));
    guide.setAttribute("x2", best.x.toFixed(1));
    guide.hidden = false;
  }
  if (focus) {
    focus.setAttribute("cx", best.x.toFixed(1));
    focus.setAttribute("cy", best.y.toFixed(1));
    focus.hidden = false;
  }
  const time = new Date(best.t * 1000);
  const label = `${clockTime(time.getHours(), time.getMinutes())} · ${number(best.w, 1)} W`;
  showChartTip(st.box, label, best.x, best.y, 600, 165, 10);
}

function clearTrendHover(device) {
  const st = trendState[device];
  if (!st) return;
  const guide = st.box.querySelector(".trend-guide");
  const focus = st.box.querySelector(".trend-focus");
  if (guide) guide.hidden = true;
  if (focus) focus.hidden = true;
  hideChartTip(st.box);
}

async function refreshHistory() {
  if (historyBusy) return;
  historyBusy = true;
  try {
    await Promise.all(
      allDevices().map(async (device) => {
        try {
          const url =
            device === "meter" ? "/api/meter/energy" : "/api/energy?device=" + encodeURIComponent(device);
          history[device] = await api(url);
        } catch {
          history[device] = { failed: true };
        }
        renderTrend(device);
        if (device === weekDevice) renderWeek();
      }),
    );
  } finally {
    historyBusy = false;
  }
}

function statIndexAt(st, clientX, clamp = false) {
  const barsEl = st?.box?.querySelector(".stat-bars");
  if (!barsEl || !st?.data?.bars?.length) return null;
  const bounds = barsEl.getBoundingClientRect();
  if (!bounds.width) return null;
  if (!clamp && (clientX < bounds.left || clientX > bounds.right)) return null;
  const ratio = Math.max(0, Math.min(0.999999, (clientX - bounds.left) / bounds.width));
  return Math.max(0, Math.min(st.data.bars.length - 1, Math.floor(ratio * st.data.bars.length)));
}

function showStatBar(st, idx) {
  if (!st?.data?.bars?.length || idx == null) return;
  const barsEl = st.box.querySelector(".stat-bars");
  if (!barsEl) return;
  const index = Math.max(0, Math.min(st.data.bars.length - 1, idx));
  const bar = st.data.bars[index];
  barsEl.querySelector(".stat-col.active")?.classList.remove("active");
  barsEl.querySelector(`.stat-col[data-index="${index}"]`)?.classList.add("active");
  st.activeIndex = index;
  const text = bar.label + " · " + (bar.recorded === false ? "No reading" : energyText(bar.wh));
  barsEl.setAttribute("aria-valuenow", index + 1);
  barsEl.setAttribute("aria-valuetext", text);
  const tip = barsEl.querySelector(".chart-tip");
  if (!tip) return;
  const xPct = ((index + 0.5) / st.data.bars.length) * 100;
  const pct = st.limit > 0 && bar.wh > 0 ? Math.min(100, (bar.wh / st.limit) * 100) : 0;
  const yPct = 100 - Math.max(6, pct);
  tip.textContent = text;
  tip.style.left = xPct.toFixed(2) + "%";
  tip.style.top = yPct.toFixed(2) + "%";
  tip.style.transform = `translate(-${xPct.toFixed(2)}%, calc(-100% - 8px))`;
  tip.hidden = false;
}

function clearStatBar(st) {
  const barsEl = st?.box?.querySelector(".stat-bars");
  if (!barsEl) return;
  barsEl.querySelector(".stat-col.active")?.classList.remove("active");
  st.activeIndex = null;
  barsEl.removeAttribute("aria-valuenow");
  barsEl.removeAttribute("aria-valuetext");
  const tip = barsEl.querySelector(".chart-tip");
  if (tip) tip.hidden = true;
}

function renderStats(device, data, changed) {
  const st = statistics[device],
    box = st.box;
  st.data = data;
  box.querySelector(".period").textContent = data.title;
  box.querySelector("[data-step='1']").disabled = !data.can_next;
  box.querySelector("[data-step='-1']").disabled = false;
  box.querySelector(".stats-nav").hidden = data.view === "range";
  box.querySelector(".date-range").hidden = data.view !== "range";
  if (data.view === "range") {
    for (const key of ["start", "end"]) {
      st[key] = data[key];
      const input = box.querySelector(`[data-range="${key}"]`);
      if (input !== document.activeElement || input.value !== data[key]) input.value = data[key];
      input.max = localDate();
    }
  }
  box.querySelector(".stats-total").textContent =
    data.has_data === false ? "—" : number(data.total_wh / 1000, 2);
  const plot = box.querySelector(".stats-plot"),
    bars = data.bars;
  const signature = JSON.stringify([data.view, data.title, bars, data.has_data]);
  if (!changed && st.signature === signature) return;
  st.signature = signature;
  st.activeIndex = null;
  const focused =
    document.activeElement?.classList.contains("stat-bars") && box.contains(document.activeElement);
  const hasBars = bars.some((b) => b.recorded ?? b.wh > 0);
  if (!hasBars) {
    plot.innerHTML = chartState(
      data.has_data && data.view === "day"
        ? "A daily total was recorded. Hourly readings are unavailable for this date."
        : "No recorded readings for this period.",
    );
    return;
  }
  const limit = scaleTop(Math.max(...bars.map((b) => b.wh)));
  const peakUnit = limit >= 1000 ? "kWh" : "Wh";
  const tick = (n) => number(peakUnit === "kWh" ? n / 1000 : n, 2);
  const barCols = bars
    .map((b, i) => {
      const known = b.recorded ?? b.wh > 0;
      const pct = b.wh > 0 ? Math.min(100, (b.wh / limit) * 100) : 0;
      return `<span class="stat-col" data-index="${i}"><i class="${known ? "known" : ""}" style="--height:${pct.toFixed(2)}%"></i></span>`;
    })
    .join("");
  const axisSpans = data.axis.map((label) => `<span>${escapeHtml(label)}</span>`).join("");
  const denseClass = bars.length > 40 ? " dense" : "";
  plot.innerHTML = `<div class="stat-plot">
    <div class="y-labels" aria-hidden="true"><span>${tick(limit)} ${peakUnit}</span><span>${tick(limit / 2)}</span><span>0</span></div>
    <div class="stat-bars-col">
      <div class="stat-bars${denseClass}" style="--cols:${bars.length}" role="slider" tabindex="0" aria-label="Explore energy readings" aria-valuemin="1" aria-valuemax="${bars.length}">
        ${barCols}
        <span class="chart-tip" hidden></span>
      </div>
      <div class="stat-axis" aria-hidden="true">${axisSpans}</div>
    </div>
  </div>`;
  st.limit = limit;
  if (focused) plot.querySelector(".stat-bars")?.focus({ preventScroll: true });
}

async function loadStats(device, background = false) {
  const st = statistics[device];
  if (!st) return;
  if (background && st.pending) return;
  const version = ++st.version,
    query = new URLSearchParams({ device, view: st.view });
  if (st.view === "range") {
    if (st.start) query.set("start", st.start);
    if (st.end) query.set("end", st.end);
  } else if (st.date) query.set("date", st.date);
  const id = query.toString();
  st.pending = true;
  if (!background && id !== st.query) {
    st.signature = null;
    st.activeIndex = null;
    st.box.querySelector(".stats-total").textContent = "—";
    st.box.querySelector(".period").textContent = "Loading…";
    st.box.querySelector(".stats-plot").innerHTML = chartState("Loading readings…");
    st.box.querySelectorAll("[data-step]").forEach((b) => (b.disabled = true));
  }
  try {
    const data = await api("/api/stats?" + query);
    if (version !== st.version) return;
    // An already-running server may still supply the old hourly display labels.
    if (data.view === "day" && data.axis[0] === "00:00") {
      const hours = Array.from({ length: 25 }, (_, hour) => clockTime(hour));
      data.axis = [hours[0], hours[12], hours[24]];
      for (const bar of data.bars) {
        const hour = Number(bar.key);
        bar.label = hours[hour] + " – " + hours[hour + 1];
      }
    }
    renderStats(device, data, id !== st.query);
    st.query = id;
  } catch {
    if (version !== st.version) return;
    st.box.querySelector(".stats-plot").innerHTML = chartState(
      "Couldn’t load this period. Select a period to retry.",
    );
    st.box.querySelector(".stats-total").textContent = "—";
    st.box.querySelector(".period").textContent = "Unavailable";
    st.box.querySelectorAll("[data-step]").forEach((button) => (button.disabled = true));
    st.data = null;
    st.signature = null;
    st.activeIndex = null;
  } finally {
    if (version === st.version) st.pending = false;
  }
}

function chooseView(device, view) {
  const st = statistics[device];
  st.view = view;
  st.date = null;
  st.activeIndex = null;
  for (const b of st.box.querySelectorAll("[data-view]"))
    b.setAttribute("aria-pressed", b.dataset.view === view);
  st.box.querySelector(".stats-nav").hidden = view === "range";
  st.box.querySelector(".date-range").hidden = view !== "range";
  loadStats(device);
}

function stepPeriod(device, delta) {
  const st = statistics[device],
    value = st.data?.date;
  if (!value || st.view !== st.data.view) return;
  if (st.view === "year") st.date = String(Number(value) + delta);
  else if (st.view === "month") {
    const [year, month] = value.split("-").map(Number);
    st.date = localDate(new Date(year, month - 1 + delta, 1)).slice(0, 7);
  } else {
    const date = new Date(value + "T12:00:00");
    date.setDate(date.getDate() + delta);
    st.date = localDate(date);
  }
  loadStats(device);
}

function mountCharts(device) {
  const prefix = domKey(device);
  const container = byId(prefix + "Charts");
  if (!container) return;
  if (statistics[device] && container.contains(statistics[device].box)) return;
  const showTrend = device === "meter";
  container.innerHTML = `<section class="panel stats-card"><div class="panel-head"><h2>Energy consumption</h2></div>
    <div class="stats-body"><div class="period-options segmented" role="group" aria-label="Energy period">${["day", "month", "year", "range"].map((v) => `<button data-view="${v}" aria-pressed="${v === "day"}">${v[0].toUpperCase() + v.slice(1)}</button>`).join("")}</div>
    <div class="stats-nav"><button class="icon-btn" data-step="-1" aria-label="Previous period" disabled>${icon("left")}</button><span class="period">Loading…</span><button class="icon-btn" data-step="1" aria-label="Next period" disabled>${icon("right")}</button></div>
    <div class="date-range" hidden><label>From<input type="date" data-range="start"></label><label>To<input type="date" data-range="end"></label></div>
    <div class="stat-summary"><strong><span class="stats-total">—</span><small>kWh</small></strong></div>
    <div class="stats-plot">${chartState("Loading readings…")}</div></div></section>${
      showTrend
        ? `<section class="panel trend-card"><div class="panel-head"><h2>Power history</h2></div><div class="trend-body"><div class="trend-read"><span>Last 24 hours</span><span id="${prefix}Peak"></span></div><div class="trend" id="${prefix}Trend">${chartState("Loading readings…")}</div></div></section>`
        : ""
    }`;
  const box = container.querySelector(".stats-card");
  const st = (statistics[device] = {
    box,
    view: "day",
    version: 0,
    activeIndex: null,
    touchDragging: false,
    touchStartIdx: null,
    touchWasActive: false,
    touchMoved: false,
  });
  const plot = box.querySelector(".stats-plot");
  plot.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch" || !e.target.closest(".stat-bars")) return;
    const idx = statIndexAt(st, e.clientX);
    if (idx === null) return;
    st.touchDragging = true;
    st.touchStartIdx = idx;
    st.touchWasActive = st.activeIndex === idx;
    st.touchMoved = false;
    showStatBar(st, idx);
  });
  plot.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch") {
      if (!st.touchDragging) return;
      const idx = statIndexAt(st, e.clientX, true);
      if (idx === null) return;
      if (idx !== st.touchStartIdx) st.touchMoved = true;
      showStatBar(st, idx);
      return;
    }
    const idx = statIndexAt(st, e.clientX);
    if (idx === null) clearStatBar(st);
    else showStatBar(st, idx);
  });
  plot.addEventListener("pointerup", (e) => {
    if (e.pointerType !== "touch" || !st.touchDragging) return;
    st.touchDragging = false;
    if (!st.touchMoved && st.touchWasActive) clearStatBar(st);
  });
  plot.addEventListener("pointercancel", () => {
    st.touchDragging = false;
  });
  plot.addEventListener("pointerleave", (e) => {
    if (e.pointerType !== "touch") clearStatBar(st);
  });
  plot.addEventListener("focusout", (e) => {
    if (e.target.matches(".stat-bars")) clearStatBar(st);
  });
  const trendBox = byId(prefix + "Trend");
  if (trendBox) {
    trendBox.addEventListener("pointermove", (e) => hoverTrend(device, e.clientX));
    trendBox.addEventListener("click", (e) => hoverTrend(device, e.clientX));
    trendBox.addEventListener("pointerleave", () => clearTrendHover(device));
  }
  box.addEventListener("click", (e) => {
    const button = e.target.closest("button");
    if (button?.dataset.view) chooseView(device, button.dataset.view);
    else if (button?.dataset.step) stepPeriod(device, Number(button.dataset.step));
  });
  box.addEventListener("keydown", (e) => {
    if (!e.target.matches(".stat-bars") || !st.data?.bars?.length) return;
    if (e.key === "Escape") {
      clearStatBar(st);
      return;
    }
    const cur = st.activeIndex ?? 0;
    const key = {
      Home: 0,
      End: st.data.bars.length - 1,
      ArrowLeft: cur - 1,
      ArrowDown: cur - 1,
      ArrowRight: cur + 1,
      ArrowUp: cur + 1,
    }[e.key];
    if (key !== undefined) {
      e.preventDefault();
      showStatBar(st, key);
    }
  });
  box.addEventListener("change", (e) => {
    const field = e.target.dataset.range;
    if (!field || !e.target.value) return;
    const today = localDate();
    st[field] = e.target.value > today ? today : e.target.value;
    if (st.start && st.end && st.start > st.end) st[field === "start" ? "end" : "start"] = st[field];
    loadStats(device);
  });
}

function setupCharts(openTab) {
  for (const device of allDevices()) mountCharts(device);
  const choose = byId("weekDevices");
  choose.addEventListener("click", (e) => {
    const device = e.target.closest("button")?.dataset.device;
    if (!device) return;
    weekDevice = device;
    renderWeek();
  });
  byId("weekOpen").addEventListener("click", () => {
    if (weekDevice === "meter") openTab("meter", true);
    else openTab("plug", true, weekDevice);
  });
  const week = byId("weekContent");
  week.addEventListener("click", (e) => {
    const b = e.target.closest("[data-day]");
    if (!b) return;
    const was = b.classList.contains("chosen");
    week.querySelector(".chosen")?.classList.remove("chosen");
    if (!was) b.classList.add("chosen");
  });
  document.addEventListener("pointerdown", (e) => {
    for (const st of Object.values(statistics)) {
      if (st.activeIndex == null) continue;
      const barsEl = st.box.querySelector(".stat-bars");
      if (!barsEl || !barsEl.contains(e.target)) clearStatBar(st);
    }
  });
}

export { setupCharts, setChartDevices, mountCharts, renderTrend, refreshHistory, loadStats };
