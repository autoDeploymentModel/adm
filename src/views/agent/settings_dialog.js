


import { t as _t } from "../../i18n.js";
import { S } from "./store.js";
import { $input } from "./utils.js";



export const BUILTIN_VISION_KEY = "admAgent/auto-model";
const LEGACY_BUILTIN_VISION_KEYS = ["admAgent/admImage-model", "admAgent/adm-models"];

function normalizeVisionKey(value) {
  return LEGACY_BUILTIN_VISION_KEYS.indexOf(value) !== -1 ? BUILTIN_VISION_KEY : value;
}


export function showSettings() {
  updateSettingsUI();
  document.getElementById("agent-settings-overlay").classList.add("show");
}

export function hideSettings() {
  document.getElementById("agent-settings-overlay").classList.remove("show");
}

export function updateSettingsUI() {
  var tempInput = $input("settings-temperature");


  $input("settings-debug-logging").checked = !!S.settings.debug_logging;


  $input("settings-allow-all-tools").checked = !!S.settings.agent_allow_all_tools;


  $input("settings-lsp-enabled").checked = S.settings.agent_lsp_enabled === true;


  $input("settings-browser-enabled").checked = S.settings.agent_browser_enabled === true;


  $input("settings-browser-headless").checked = S.settings.agent_browser_headless !== false;


  $input("settings-live-reasoning").checked = S.settings.agent_live_reasoning === true;


  tempInput.value = S.settings.agent_temperature || "";






  if (S.settings.agent_vision_model) {
    S.settings.agent_vision_model = normalizeVisionKey(S.settings.agent_vision_model);
  }
  if (S.serverProvidersLoaded && S.settings.agent_vision_model) {
    var visionValid = S.serverProviders.some(function(sp) {
      return Array.isArray(sp.models) && sp.models.some(function(m) {
        return m.supports_images === true && S.settings.agent_vision_model === sp.id + "/" + m.id;
      });
    });
    if (!visionValid) {
      S.settings.agent_vision_model = BUILTIN_VISION_KEY;
    }
  }
  renderVisionModelSelect();
}



export function renderVisionModelSelect() {
  var sel = $input("settings-vision-model");
  if (!sel) return;
  var current = normalizeVisionKey(S.settings.agent_vision_model || BUILTIN_VISION_KEY);
  sel.innerHTML = "";
  var first = document.createElement("option");
  first.value = BUILTIN_VISION_KEY;
  first.textContent = _t("auto-model（内置 · 自动轮询）");
  sel.appendChild(first);
  var seen = {};
  seen[BUILTIN_VISION_KEY] = true;
  var entries = [];
  if (S.serverProvidersLoaded) {
    S.serverProviders.forEach(function(sp) {
      if (!sp || !Array.isArray(sp.models)) return;

      if (sp.id === "admAgent") return;
      sp.models.forEach(function(m) {
        if (!m || m.supports_images !== true) return;
        entries.push({ key: sp.id + "/" + m.id, name: m.name || m.id });
      });
    });
  } else {


    S.providers.forEach(function(p) {
      if (S.pendingProviderKeys[p.key]) return;
      if (p.supports_images === true && p.model_id) {
        entries.push({ key: p.key + "/" + p.model_id, name: p.name || p.model_id });
      }
    });
  }
  entries.forEach(function(e) {
    if (seen[e.key]) return;
    seen[e.key] = true;
    var opt = document.createElement("option");
    opt.value = e.key;
    opt.textContent = e.name;
    sel.appendChild(opt);
  });
  if (seen[current]) {
    sel.value = current;
  } else if (!S.serverProvidersLoaded && current !== BUILTIN_VISION_KEY) {

    var keep = document.createElement("option");
    keep.value = current;
    keep.textContent = current;
    sel.appendChild(keep);
    sel.value = current;
  } else {
    sel.value = BUILTIN_VISION_KEY;
    S.settings.agent_vision_model = BUILTIN_VISION_KEY;
  }
}
