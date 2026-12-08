import { byId, escapeHtml, finite, icon } from "./ui.js";

const AC_DEFAULTS = {
  name: "Voltas AC",
  configured: false,
  online: false,
  power: false,
  temp: 24,
  mode: "Cool",
  fan: "Auto",
  capacity: "Off",
  ai: false,
  room_temp: null,
  lamp: false,
  saver: false,
  sleep: false,
  turbo: false,
  vertical: false,
  horizontal: true,
  on_timer: 0,
  off_timer: 0,
};

const MODES = ["Cool", "Dry", "Fan"];
const FANS = ["Low", "Mid", "High", "Auto", "Silent"];
const CAPACITIES = ["1.6", "1.3", "1.2", "1.0", "0.7", "Off"];
const FUNCTIONS = [
  ["lamp", "Lamp"],
  ["saver", "Saver"],
  ["sleep", "Sleep"],
  ["turbo", "Turbo"],
  ["vertical", "Vertical swing"],
  ["horizontal", "Horizontal swing"],
];
const TIMER_PRESETS = [
  [0, "Off"],
  [30, "30m"],
  [60, "1h"],
  [120, "2h"],
  [240, "4h"],
  [360, "6h"],
  [480, "8h"],
];

let onControl = null;
let onToast = null;
let mounted = false;
let draggingGauge = false;
let lastRenderedAc = null;
let lastLink = "pending";
let lastPending = false;

function acArcPath(t) {
  const pt = (deg, r) => {
    const a = (deg * Math.PI) / 180;
    return [140 + r * Math.cos(a), 126 + r * Math.sin(a)];
  };
  const arc = (a, b, r) =>
    `M${pt(a, r).map((n) => n.toFixed(1)).join(",")} A${r},${r} 0 ${b - a > 180 ? 1 : 0} 1 ${pt(b, r).map((n) => n.toFixed(1)).join(",")}`;
  const end = 160 + ((t - 16) * 220) / 14;
  return {
    track: arc(160, 380, 102),
    prog: end > 160 ? arc(160, end, 102) : "",
    knob: pt(end, 102),
  };
}

function timerLabel(mins) {
  if (!mins) return "Off";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h ? (m ? `${h}h ${m}m` : `${h}h`) : `${m}m`;
}

function normalizeAc(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    ...AC_DEFAULTS,
    ...src,
    temp: Number.isInteger(src.temp) && src.temp >= 16 && src.temp <= 30 ? src.temp : AC_DEFAULTS.temp,
    mode: MODES.includes(src.mode) ? src.mode : AC_DEFAULTS.mode,
    fan: FANS.includes(src.fan) ? src.fan : AC_DEFAULTS.fan,
    capacity: CAPACITIES.includes(src.capacity) ? src.capacity : AC_DEFAULTS.capacity,
    on_timer: Number.isInteger(src.on_timer) && src.on_timer >= 0 ? src.on_timer : 0,
    off_timer: Number.isInteger(src.off_timer) && src.off_timer >= 0 ? src.off_timer : 0,
  };
}

function sendAc(action) {
  if (typeof onControl === "function") onControl("ac", action);
}

function paintGauge(t) {
  const g = acArcPath(t);
  const prog = byId("acProg");
  const knob = byId("acKnob");
  const val = byId("acTempVal");
  const svg = byId("acGaugeSvg");
  if (prog) prog.setAttribute("d", g.prog);
  if (knob) {
    knob.setAttribute("cx", g.knob[0].toFixed(1));
    knob.setAttribute("cy", g.knob[1].toFixed(1));
  }
  if (val) val.textContent = String(t);
  if (svg) svg.setAttribute("aria-valuenow", String(t));
}

function mountAc() {
  if (mounted) return;
  const host = byId("acDetail");
  if (!host) return;
  mounted = true;

  host.innerHTML = `<section class="panel ac-primary">
      <div class="panel-head">
        <div>
          <h2 id="acCardTitle">183INV Vertis AI</h2>
          <span id="acStatusLabel" class="state-label" data-state="waiting">Waiting</span>
        </div>
        <button id="acPowerSwitch" class="switch" type="button" role="switch" aria-label="Voltas AC power" aria-checked="false" disabled><i></i></button>
      </div>
      <div id="acGaugeWrap" class="ac-gauge off">
        <svg id="acGaugeSvg" viewBox="0 0 280 174" role="slider" tabindex="0" aria-label="Set temperature" aria-valuemin="16" aria-valuemax="30" aria-valuenow="24">
          <path id="acTrack" d="${acArcPath(24).track}" fill="none" stroke="var(--line)" stroke-width="11" stroke-linecap="round"/>
          <path id="acProg" d="" fill="none" stroke="var(--leaf)" stroke-width="11" stroke-linecap="round"/>
          <circle id="acKnob" cx="0" cy="0" r="7.5" fill="var(--sheet)" stroke="var(--leaf)" stroke-width="3"/>
          <text x="44" y="170" fill="var(--mute)" font-size="11.5" text-anchor="middle">16°</text>
          <text x="236" y="170" fill="var(--mute)" font-size="11.5" text-anchor="middle">30°</text>
        </svg>
        <div class="ac-gauge-read">
          <span class="ac-sub-label">Set temperature</span>
          <div class="ac-temp-huge"><span id="acTempVal">24</span><small>°C</small></div>
          <span id="acRoomTemp" class="ac-sub-label" hidden></span>
        </div>
      </div>
      <div class="ac-stepper">
        <button type="button" id="acTempDown" aria-label="Decrease temperature" disabled>−</button>
        <span id="acTargetLabel">Standby target</span>
        <button type="button" id="acTempUp" aria-label="Increase temperature" disabled>+</button>
      </div>
      <div class="ac-row">
        <div><strong>AI Adaptive Cooling</strong><small>Auto-tunes setpoint · set in the Voltas app</small></div>
        <button id="acAiSwitch" type="button" class="switch" role="switch" aria-label="AI Adaptive Cooling status" aria-checked="false" data-known="true"><i></i></button>
      </div>
      <p id="acNote" class="device-note ac-note" hidden></p>
    </section>
    <section class="panel ac-secondary">
      <div class="ac-block">
        <h3>Mode</h3>
        <div class="segmented ac-seg" id="acModeGroup" role="group" aria-label="Mode">${MODES.map(
          (m) => `<button type="button" data-ac-mode="${m}" aria-pressed="false" disabled>${m}</button>`,
        ).join("")}</div>
      </div>
      <div class="ac-block">
        <h3>Fan speed</h3>
        <div class="segmented ac-seg" id="acFanGroup" role="group" aria-label="Fan speed">${FANS.map(
          (f) => `<button type="button" data-ac-fan="${f}" aria-pressed="false" disabled>${f}</button>`,
        ).join("")}</div>
      </div>
      <div class="ac-block">
        <h3>Adjustable capacity</h3>
        <div class="ac-cap" id="acCapGroup" role="group" aria-label="Adjustable capacity">${CAPACITIES.map(
          (c, i) =>
            `<button type="button" data-ac-cap="${c}" aria-pressed="false" disabled><strong>${c === "Off" ? "Off" : `${c} ton`}</strong><small>${c === "Off" ? "ADJ off" : `Step ${i + 1}`}</small></button>`,
        ).join("")}</div>
      </div>
      <div class="ac-block">
        <h3>Functions</h3>
        <div class="ac-funcs" id="acFnGroup">${FUNCTIONS.map(
          ([key, label]) =>
            `<button type="button" class="ac-fn" data-ac-fn="${key}" aria-pressed="false" disabled><b>${label}</b><span>Off</span></button>`,
        ).join("")}</div>
      </div>
      ${[
        ["on_timer", "On timer", "acOnTimerMin"],
        ["off_timer", "Off timer", "acOffTimerMin"],
      ]
        .map(
          ([field, title, inputId]) => `<div class="ac-block">
          <div class="ac-timer-head"><h3>${title}</h3><span id="acLabel-${field}" class="ac-timer-val">Off</span></div>
          <div class="segmented ac-seg" role="group" aria-label="${title}">${TIMER_PRESETS.map(
            ([mins, lbl]) =>
              `<button type="button" data-ac-timer="${field}" data-minutes="${mins}" aria-pressed="false" disabled>${lbl}</button>`,
          ).join("")}</div>
          <form class="ac-timer-manual" data-ac-timer-form="${field}">
            <input id="${inputId}" type="number" min="1" max="1440" inputmode="numeric" placeholder="Minutes" aria-label="${title} in minutes" disabled>
            <button type="submit" class="button" disabled>Set</button>
          </form>
        </div>`,
        )
        .join("")}
    </section>`;

  const svg = byId("acGaugeSvg");
  let dragTemp = 24;

  const tempFromEvent = (e) => {
    const r = svg.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * 280;
    const y = ((e.clientY - r.top) / r.height) * 174;
    let deg = (Math.atan2(y - 126, x - 140) * 180) / Math.PI;
    if (deg < 90) deg += 360;
    deg = Math.max(160, Math.min(380, deg));
    return Math.min(30, Math.max(16, Math.round(16 + ((deg - 160) / 220) * 14)));
  };

  svg.addEventListener("pointerdown", (e) => {
    if (!lastRenderedAc?.configured || lastLink !== "live" || lastPending) return;
    draggingGauge = true;
    svg.setPointerCapture(e.pointerId);
    dragTemp = tempFromEvent(e);
    paintGauge(dragTemp);
  });
  svg.addEventListener("pointermove", (e) => {
    if (!draggingGauge) return;
    dragTemp = tempFromEvent(e);
    paintGauge(dragTemp);
  });
  const endDrag = () => {
    if (!draggingGauge) return;
    draggingGauge = false;
    if (dragTemp !== lastRenderedAc?.temp) sendAc({ temp: dragTemp });
  };
  svg.addEventListener("pointerup", endDrag);
  svg.addEventListener("pointercancel", () => {
    draggingGauge = false;
    if (lastRenderedAc) paintGauge(lastRenderedAc.temp);
  });
  svg.addEventListener("keydown", (e) => {
    if (!lastRenderedAc?.configured || lastLink !== "live" || lastPending) return;
    const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
    const next =
      e.key === "Home"
        ? 16
        : e.key === "End"
          ? 30
          : step
            ? Math.min(30, Math.max(16, lastRenderedAc.temp + step))
            : null;
    if (next == null) return;
    e.preventDefault();
    if (next !== lastRenderedAc.temp) sendAc({ temp: next });
  });

  byId("acPowerSwitch").addEventListener("click", () => {
    if (lastRenderedAc) sendAc({ power: !lastRenderedAc.power });
  });
  byId("acTempDown").addEventListener("click", () => {
    if (lastRenderedAc && lastRenderedAc.temp > 16) sendAc({ temp: lastRenderedAc.temp - 1 });
  });
  byId("acTempUp").addEventListener("click", () => {
    if (lastRenderedAc && lastRenderedAc.temp < 30) sendAc({ temp: lastRenderedAc.temp + 1 });
  });
  byId("acAiSwitch").addEventListener("click", () => {
    if (typeof onToast === "function") {
      onToast("AI Adaptive Cooling is set in the Voltas app — this toggle shows its live status.");
    }
  });

  host.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn || btn.disabled) return;
    if (btn.dataset.acMode) sendAc({ mode: btn.dataset.acMode });
    else if (btn.dataset.acFan) sendAc({ fan: btn.dataset.acFan });
    else if (btn.dataset.acCap) sendAc({ capacity: btn.dataset.acCap });
    else if (btn.dataset.acFn && lastRenderedAc) {
      const k = btn.dataset.acFn;
      sendAc({ [k]: !lastRenderedAc[k] });
    } else if (btn.dataset.acTimer) {
      sendAc({ [btn.dataset.acTimer]: Number(btn.dataset.minutes) });
    }
  });

  host.addEventListener("submit", (e) => {
    const form = e.target.closest("[data-ac-timer-form]");
    if (!form) return;
    e.preventDefault();
    const field = form.dataset.acTimerForm;
    const input = form.querySelector("input");
    const mins = parseInt(input.value, 10);
    if (!Number.isFinite(mins) || mins < 1 || mins > 1440) {
      if (typeof onToast === "function") onToast("Enter a timer between 1 and 1440 minutes.");
      return;
    }
    input.value = "";
    sendAc({ [field]: mins });
  });
}

function setupAc(sendControlFn, toastFn) {
  onControl = sendControlFn;
  onToast = toastFn;
  mountAc();
}

function renderAc(rawAc, linkState, isPending) {
  mountAc();
  const ac = normalizeAc(rawAc);
  lastRenderedAc = ac;
  lastLink = linkState;
  lastPending = isPending;

  const title = ac.name || "Voltas AC";
  const pageTitle = byId("acName");
  if (pageTitle && pageTitle.textContent !== title) pageTitle.textContent = title;

  const configured = ac.configured !== false;
  const available = linkState === "live" && configured;
  const canControl = available && !isPending;

  const statusText = !configured
    ? "Setup needed"
    : linkState === "pending"
      ? "Waiting"
      : linkState === "lost"
        ? "Unavailable"
        : !ac.online
          ? "Offline"
          : ac.power
            ? `Online · ${ac.mode} · ${ac.fan}` + (ac.capacity !== "Off" ? ` · ${ac.capacity} ton` : "")
            : "Off";

  const statusEl = byId("acStatusLabel");
  if (statusEl) {
    statusEl.textContent = statusText;
    statusEl.dataset.state = !configured
      ? "setup-needed"
      : ac.online && ac.power && linkState === "live"
        ? "online"
        : statusText.toLowerCase().replaceAll(" ", "-");
  }

  const subtitle = byId("acSubtitle");
  if (subtitle) {
    subtitle.textContent = configured
      ? "183INV Vertis AI · Climate control"
      : "Add Voltas credentials under ac in config/config.json";
  }

  const pwr = byId("acPowerSwitch");
  if (pwr) {
    pwr.setAttribute("aria-checked", String(available && ac.power));
    pwr.dataset.known = String(available);
    pwr.disabled = !canControl;
  }

  const wrap = byId("acGaugeWrap");
  if (wrap) wrap.classList.toggle("off", !available || !ac.power);

  if (!draggingGauge) paintGauge(ac.temp);

  const roomEl = byId("acRoomTemp");
  if (roomEl) {
    if (available && finite(ac.room_temp)) {
      roomEl.textContent = `Room ${ac.room_temp}°C`;
      roomEl.hidden = false;
    } else {
      roomEl.hidden = true;
    }
  }

  byId("acTempDown").disabled = !canControl || ac.temp <= 16;
  byId("acTempUp").disabled = !canControl || ac.temp >= 30;
  byId("acTargetLabel").textContent = available && ac.power ? "Cooling target" : "Standby target";

  const aiBtn = byId("acAiSwitch");
  if (aiBtn) {
    aiBtn.setAttribute("aria-checked", String(available && ac.ai));
    aiBtn.disabled = !available;
  }

  const note = byId("acNote");
  let noteText = "";
  if (linkState === "live" && !configured) {
    noteText = "Add your Voltas phone and password under \"ac\" in config/config.json.";
  } else if (linkState === "live" && !ac.online) {
    noteText = "AC appears offline in Voltas Cloud. Commands may fail until it reconnects to Wi-Fi.";
  }
  note.hidden = !noteText;
  note.textContent = noteText;

  for (const btn of byId("acModeGroup").querySelectorAll("button")) {
    btn.disabled = !canControl;
    btn.setAttribute("aria-pressed", String(available && ac.mode === btn.dataset.acMode));
  }
  for (const btn of byId("acFanGroup").querySelectorAll("button")) {
    btn.disabled = !canControl;
    btn.setAttribute("aria-pressed", String(available && ac.fan === btn.dataset.acFan));
  }
  for (const btn of byId("acCapGroup").querySelectorAll("button")) {
    btn.disabled = !canControl;
    btn.setAttribute("aria-pressed", String(available && ac.capacity === btn.dataset.acCap));
  }
  for (const btn of byId("acFnGroup").querySelectorAll("button")) {
    const on = available && !!ac[btn.dataset.acFn];
    btn.disabled = !canControl;
    btn.setAttribute("aria-pressed", String(on));
    const span = btn.querySelector("span");
    if (span) span.textContent = on ? "On" : "Off";
  }

  for (const field of ["on_timer", "off_timer"]) {
    const cur = ac[field];
    const lbl = byId(`acLabel-${field}`);
    if (lbl) lbl.textContent = available ? timerLabel(cur) : "—";
    for (const btn of byId("acDetail").querySelectorAll(`[data-ac-timer="${field}"]`)) {
      btn.disabled = !canControl;
      btn.setAttribute("aria-pressed", String(available && cur === Number(btn.dataset.minutes)));
    }
    const form = byId("acDetail").querySelector(`[data-ac-timer-form="${field}"]`);
    if (form) {
      form.querySelector("input").disabled = !canControl;
      form.querySelector("button").disabled = !canControl;
    }
  }
}

export { setupAc, renderAc };
