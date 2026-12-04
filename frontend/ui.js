export const byId = (id) => document.getElementById(id);

export function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch],
  );
}

export function icon(name) {
  return '<svg class="icon" aria-hidden="true"><use href="#i-' + name + '"></use></svg>';
}

export const finite = (value) => typeof value === "number" && Number.isFinite(value);

export function number(value, digits = 0) {
  return finite(value) ? value.toLocaleString(undefined, { maximumFractionDigits: digits }) : "—";
}

const twoDigits = (value) => String(value).padStart(2, "0");

export function clockTime(hour, minute = 0, second) {
  const hourOfDay = hour % 24;
  const seconds = second === undefined ? "" : ":" + twoDigits(second);
  return `${hourOfDay % 12 || 12}:${twoDigits(minute)}${seconds} ${hourOfDay < 12 ? "AM" : "PM"}`;
}

export function localDate(date = new Date()) {
  return date.getFullYear() + "-" + twoDigits(date.getMonth() + 1) + "-" + twoDigits(date.getDate());
}

export async function api(path, body) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const options = { signal: controller.signal, cache: "no-store" };
    if (body !== undefined) {
      options.method = "POST";
      options.headers = { "Content-Type": "application/json" };
      options.body = JSON.stringify(body);
    }
    const response = await fetch(path, options);
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error || "Server returned " + response.status + ".");
    }
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}
