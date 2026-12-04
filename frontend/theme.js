(() => {
  const key = "color-scheme";
  const system = matchMedia("(prefers-color-scheme: dark)");
  const root = document.documentElement;
  const themeColor = document.querySelector('meta[name="theme-color"]');
  let choice;

  function readChoice() {
    try {
      choice = localStorage.getItem(key);
    } catch {
      // The in-memory choice still works when storage is unavailable.
    }
  }

  function applyTheme() {
    const dark = choice === "dark" || (choice !== "light" && system.matches);
    root.dataset.theme = dark ? "dark" : "light";
    themeColor.content = dark ? "#191e1b" : "#f5f4ed";
    const toggle = document.getElementById("themeSwitch");
    if (toggle) {
      toggle.setAttribute("aria-checked", String(dark));
      toggle.querySelector("use").setAttribute("href", dark ? "#i-sun" : "#i-moon");
    }
  }

  readChoice();
  applyTheme();
  document.addEventListener("DOMContentLoaded", () => {
    applyTheme();
    document.getElementById("themeSwitch").addEventListener("click", () => {
      choice = root.dataset.theme === "dark" ? "light" : "dark";
      try {
        localStorage.setItem(key, choice);
      } catch {
        // Apply the choice to this tab even if persistence is blocked.
      }
      applyTheme();
    });
  });
  system.addEventListener("change", applyTheme);
  window.addEventListener("storage", (event) => {
    if (event.key === key || event.key === null) {
      readChoice();
      applyTheme();
    }
  });
})();
