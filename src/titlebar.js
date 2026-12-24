import { icon } from "./icons.js";

function detectPlatform() {
  const ua = String(navigator.userAgent || "");
  if (/Macintosh|Mac OS X/i.test(ua)) return "macos";
  if (/Linux/i.test(ua) && !/Android/i.test(ua)) return "linux";
  return "windows";
}

function formatVersion(raw) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s) return "";
  return /^v/i.test(s) ? "v" + s.slice(1) : "v" + s;
}

function ignoreRejection(value) {
  if (value && typeof value.catch === "function") value.catch(function () {});
  return value;
}

export function initTitlebar(opts) {
  const options = opts || {};
  const invoke = typeof options.invoke === "function" ? options.invoke : window.__adm_invoke;
  const isWails = window.__adm_runtimeName === "Wails" || !!window.wails;
  document.documentElement.dataset.platform = detectPlatform();

  const titleEl = document.getElementById("titlebar-title");
  if (titleEl) titleEl.textContent = isWails ? "ADM-GO" : "ADM";

  const versionEl = document.getElementById("titlebar-version");
  if (versionEl && typeof invoke === "function") {
    ignoreRejection(Promise.resolve().then(function () {
      return invoke("get_app_version");
    }).then(function (version) {
      const text = formatVersion(version);
      if (text) versionEl.textContent = text;
    }).catch(function () {}));
  }

  const minBtn = document.getElementById("titlebar-min");
  const maxBtn = document.getElementById("titlebar-max");
  const closeBtn = document.getElementById("titlebar-close");
  const maxIcon = document.getElementById("titlebar-max-icon");
  const bar = document.getElementById("titlebar");
  const tauriWindow = window.__TAURI__?.window?.getCurrentWindow
    ? window.__TAURI__.window.getCurrentWindow()
    : null;

  function wailsWindow() {
    return isWails && window.wails && window.wails.Window ? window.wails.Window : null;
  }

  let refreshTimer = 0;

  async function refreshMaximizeIcon() {
    let maximized = false;
    try {
      const ww = wailsWindow();
      if (ww && typeof ww.IsMaximised === "function") {
        maximized = await ww.IsMaximised();
      } else if (tauriWindow && typeof tauriWindow.isMaximized === "function") {
        maximized = await tauriWindow.isMaximized();
      }
    } catch (_) {}
    if (!maxIcon) return;
    const nextIcon = maximized ? "window-restore" : "window-maximize";
    if (maxIcon.dataset.iconName === nextIcon) return;
    maxIcon.dataset.iconName = nextIcon;
    maxIcon.innerHTML = icon(nextIcon, 12);
  }

  function scheduleRefresh() {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refreshMaximizeIcon, 60);
  }

  function minimise() {
    const ww = wailsWindow();
    if (ww) ignoreRejection(ww.Minimise());
    else if (tauriWindow) ignoreRejection(tauriWindow.minimize());
  }

  function toggleMaximise() {
    const ww = wailsWindow();
    if (ww) ignoreRejection(ww.ToggleMaximise());
    else if (tauriWindow) ignoreRejection(tauriWindow.toggleMaximize());
    scheduleRefresh();
  }

  function close() {
    const ww = wailsWindow();
    if (ww) ignoreRejection(ww.Close());
    else if (tauriWindow) ignoreRejection(tauriWindow.close());
  }

  if (minBtn) minBtn.addEventListener("click", minimise);
  if (maxBtn) maxBtn.addEventListener("click", toggleMaximise);
  if (closeBtn) closeBtn.addEventListener("click", close);
  window.addEventListener("resize", scheduleRefresh);

  if (isWails && bar) {
    bar.addEventListener("dblclick", function (event) {
      const target = event.target;
      if (target instanceof Element && target.closest("#titlebar-controls")) return;
      toggleMaximise();
    });
  }

  scheduleRefresh();
}
