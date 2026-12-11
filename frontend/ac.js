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

let onControl = null;
let onToast = null;
let mounted = false;
let draggingGauge = false;
let lastRenderedAc = null;
let lastLink = "pending";
let lastPending = false;
let acTimerMode = "off_timer";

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
  const knobHit = byId("acKnobHit");
  const val = byId("acTempVal");
  const svg = byId("acGaugeSvg");
  if (prog) prog.setAttribute("d", g.prog);
  const cx = g.knob[0].toFixed(1);
  const cy = g.knob[1].toFixed(1);
  if (knob) {
    knob.setAttribute("cx", cx);
    knob.setAttribute("cy", cy);
  }
  if (knobHit) {
    knobHit.setAttribute("cx", cx);
    knobHit.setAttribute("cy", cy);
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
        <svg id="acGaugeSvg" viewBox="0 0 280 192" role="slider" tabindex="0" aria-label="Set temperature" aria-valuemin="16" aria-valuemax="30" aria-valuenow="24">
          <path id="acTrack" d="${acArcPath(24).track}" fill="none" stroke="var(--line)" stroke-width="14" stroke-linecap="round"/>
          <path id="acProg" d="" fill="none" stroke="var(--leaf)" stroke-width="14" stroke-linecap="round"/>
          <path id="acHitTrack" d="${acArcPath(24).track}" fill="none" stroke="transparent" stroke-width="46" stroke-linecap="round"/>
          <circle id="acKnob" cx="0" cy="0" r="13" fill="var(--sheet)" stroke="var(--leaf)" stroke-width="3.5"/>
          <circle id="acKnobHit" cx="0" cy="0" r="26" fill="transparent"/>
          <text x="44" y="186" fill="var(--mute)" font-size="12.5" font-weight="600" text-anchor="middle">16°</text>
          <text x="236" y="186" fill="var(--mute)" font-size="12.5" font-weight="600" text-anchor="middle">30°</text>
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
      <div id="acTimerActive" class="ac-timer-active" hidden></div>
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
    </section>`;

  const svg = byId("acGaugeSvg");
  let dragTemp = 24;

  const tempFromEvent = (e) => {
    const r = svg.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * 280;
    const y = ((e.clientY - r.top) / r.height) * 192;
    let deg = (Math.atan2(y - 126, x - 140) * 180) / Math.PI;
    if (deg < 90) deg += 360;
    deg = Math.max(160, Math.min(380, deg));
    return Math.min(30, Math.max(16, Math.round(16 + ((deg - 160) / 220) * 14)));
  };

  svg.addEventListener("pointerdown", (e) => {
    if (!lastRenderedAc?.configured || lastLink !== "live" || lastPending) return;
    e.preventDefault();
    draggingGauge = true;
    byId("acGaugeWrap")?.classList.add("dragging");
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
    byId("acGaugeWrap")?.classList.remove("dragging");
    if (dragTemp !== lastRenderedAc?.temp) sendAc({ temp: dragTemp });
  };
  svg.addEventListener("pointerup", endDrag);
  svg.addEventListener("pointercancel", () => {
    draggingGauge = false;
    byId("acGaugeWrap")?.classList.remove("dragging");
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
    } else if (btn.dataset.acClearTimer) {
      sendAc({ [btn.dataset.acClearTimer]: 0 });
    }
  });

  byId("openAcTimerDialog").addEventListener("click", openAcTimerDialog);
  byId("acTimerModes").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-ac-timer-mode]");
    if (!btn) return;
    acTimerMode = btn.dataset.acTimerMode;
    renderAcTimerDialog();
  });
  byId("acTimerForm").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-ac-timer-preset]");
    if (!btn) return;
    byId("acTimerMinutes").value = btn.dataset.acTimerPreset;
    renderAcTimerDialog();
  });
  byId("acTimerMinutes").addEventListener("input", renderAcTimerDialog);
  byId("acTimerCancel").addEventListener("click", () => byId("acTimerDialog").close());
  byId("acTimerClear").addEventListener("click", () => {
    byId("acTimerDialog").close();
    sendAc({ [acTimerMode]: 0 });
  });
  byId("acTimerForm").addEventListener("submit", (e) => {
    e.preventDefault();
    if (!lastRenderedAc?.configured || lastLink !== "live" || lastPending) return;
    const raw = Number(byId("acTimerMinutes").value);
    if (!Number.isFinite(raw) || raw < 1 || raw > 1440) {
      renderAcTimerDialog();
      return;
    }
    byId("acTimerDialog").close();
    sendAc({ [acTimerMode]: Math.round(raw) });
  });
}

function renderAcTimerDialog() {
  const ac = lastRenderedAc || AC_DEFAULTS;
  const acName = ac.name || "Voltas AC";
  for (const btn of byId("acTimerModes").querySelectorAll("[data-ac-timer-mode]")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.acTimerMode === acTimerMode));
  }
  const activeMins = ac[acTimerMode] || 0;
  const clearBtn = byId("acTimerClear");
  clearBtn.hidden = activeMins <= 0;
  clearBtn.disabled = lastPending;

  const raw = Number(byId("acTimerMinutes").value);
  const valid = Number.isFinite(raw) && raw >= 1 && raw <= 1440;
  const mins = valid ? Math.round(raw) : 0;
  const verb = acTimerMode === "on_timer" ? "on" : "off";
  byId("acTimerSummary").textContent = valid
    ? `Turns ${acName} ${verb} after ${timerLabel(mins)}.`
    : "Enter a duration between 1 and 1440 minutes.";
  byId("acTimerApply").disabled = !valid || lastPending;
}

function openAcTimerDialog() {
  if (!lastRenderedAc?.configured || lastLink !== "live" || lastPending) return;
  if (lastRenderedAc.on_timer > 0 && lastRenderedAc.off_timer === 0) {
    acTimerMode = "on_timer";
  } else if (lastRenderedAc.off_timer > 0 && lastRenderedAc.on_timer === 0) {
    acTimerMode = "off_timer";
  } else {
    acTimerMode = lastRenderedAc.power ? "off_timer" : "on_timer";
  }
  renderAcTimerDialog();
  const dialog = byId("acTimerDialog");
  if (typeof dialog.showModal === "function") dialog.showModal();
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

  byId("openAcTimerDialog").disabled = !canControl;

  const activeRows = [];
  if (available) {
    if (ac.on_timer > 0) activeRows.push(["on_timer", `Turns on in ${timerLabel(ac.on_timer)}`]);
    if (ac.off_timer > 0) activeRows.push(["off_timer", `Turns off in ${timerLabel(ac.off_timer)}`]);
  }
  const timerActiveEl = byId("acTimerActive");
  if (timerActiveEl) {
    timerActiveEl.hidden = activeRows.length === 0;
    timerActiveEl.innerHTML = activeRows
      .map(
        ([field, text]) =>
          `<div class="ac-timer-active-row"><span class="timer-status" data-active="true">${escapeHtml(text)}</span><button type="button" class="text-btn timer-cancel" data-ac-clear-timer="${field}"${canControl ? "" : " disabled"}>Cancel</button></div>`,
      )
      .join("");
  }
  if (byId("acTimerDialog")?.open) renderAcTimerDialog();
}

export { setupAc, renderAc };
