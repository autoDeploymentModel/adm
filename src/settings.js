



import { api } from "./views/agent/api.js";
import { sleep } from "./views/agent/utils.js";

const invoke = window.__adm_invoke;





let cachedSettings = null;

let cachedRevision = 0;

let loadingPromise = null;

let loadSeq = 0;

let ensuringPromise = null;

const listeners = new Set();

function toError(e) {
  if (e instanceof Error) return e;
  return new Error(typeof e === "string" ? e : (e && e.message) || String(e));
}

function withTimeout(promise, timeoutMs, label) {
  if (!timeoutMs || timeoutMs <= 0) return promise;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}超时`)), timeoutMs);
    Promise.resolve(promise).then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); }
    );
  });
}






export async function ensureServer(opts) {
  const retries = opts && typeof opts.retries === "number" ? opts.retries : 2;
  const timeoutMs = opts && typeof opts.timeoutMs === "number" ? opts.timeoutMs : 20000;
  const retryDelayMs = opts && typeof opts.retryDelayMs === "number" ? opts.retryDelayMs : 600;
  if (ensuringPromise) return ensuringPromise;
  ensuringPromise = (async () => {
    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        if (typeof window.__adm_invoke !== "function") throw new Error("桌面桥不可用");
        const info = await withTimeout(invoke("ensure_agent_server"), timeoutMs, "启动 Agent 服务");
        const host = info && info.host ? String(info.host) : "";
        const clientId = info && (info.client_id || info.clientId) ? String(info.client_id || info.clientId) : "";
        return { host, client_id: clientId };
      } catch (e) {
        lastErr = toError(e);
        if (attempt < retries) await sleep(retryDelayMs * (attempt + 1));
      }
    }
    throw lastErr || new Error("Agent 服务不可用");
  })().finally(() => {
    ensuringPromise = null;
  });
  return ensuringPromise;
}






export async function loadSettings(opts) {
  const force = !!(opts && opts.force);
  if (!force && cachedSettings) return cachedSettings;
  if (!force && loadingPromise) return loadingPromise;
  const seq = ++loadSeq;
  const request = (async () => {
    const view = await api("GET", "/v1/settings", null);
    const snap = view && typeof view === "object" ? view : {};
    if (seq === loadSeq) {
      cachedSettings = snap;
      cachedRevision = Number(snap.revision) || 0;
    }
    return snap;
  })();
  if (force) return request;
  const tracked = request.finally(() => {
    if (loadingPromise === tracked) loadingPromise = null;
  });
  loadingPromise = tracked;
  return tracked;
}


export function getCachedSettings() {
  return cachedSettings;
}


export function getRevision() {
  return cachedRevision;
}


export function invalidateSettings() {
  cachedSettings = null;
  cachedRevision = 0;
  loadSeq++;
}






export function onSettingsChanged(fn) {
  if (typeof fn !== "function") return () => {};
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notifyListeners() {
  if (!cachedSettings) return;
  listeners.forEach((fn) => {
    try { fn(cachedSettings); } catch (e) { console.error("[settings] listener 失败:", e); }
  });
}






export async function patchSettings(patch) {
  const res = await api("PATCH", "/v1/settings", patch || {});
  const result = {
    revision: res && typeof res.revision === "number" ? res.revision : cachedRevision,
    changed: !!(res && res.changed),
    reload_errors: res && Array.isArray(res.reload_errors) ? res.reload_errors : [],
  };
  cachedRevision = result.revision;
  if (result.changed) {
    invalidateSettings();
    try {
      await loadSettings({ force: true });
    } catch (e) {
      console.warn("[settings] PATCH 后刷新快照失败:", e);
    }
  }
  notifyListeners();
  return result;
}


function cacheWorkdirs(res) {
  if (cachedSettings && res && Array.isArray(res.workdirs)) {
    cachedSettings.workdirs = res.workdirs;
  }
  return res && Array.isArray(res.workdirs) ? res.workdirs : [];
}





export async function listWorkdirs() {
  const res = await api("GET", "/v1/settings/workdirs", null);
  return cacheWorkdirs(res);
}







export async function addWorkdir(path, makeDefault) {
  const body = { path: path, make_default: !!makeDefault };
  const res = await api("POST", "/v1/settings/workdirs", body);
  return cacheWorkdirs(res);
}






export async function removeWorkdir(path) {
  const res = await api("POST", "/v1/settings/workdirs/remove", { path: path });
  return cacheWorkdirs(res);
}






export async function setDefaultWorkdir(path) {
  const res = await api("POST", "/v1/settings/workdirs/default", { path: path });
  return cacheWorkdirs(res);
}





export async function validateWorkdirs() {
  const res = await api("POST", "/v1/settings/workdirs/validate", null);
  cacheWorkdirs(res);
  return Array.isArray(res && res.removed) ? res.removed : [];
}






export function toAgentSettingsView(view) {
  const v = view || {};
  const lp = v.launch_params && typeof v.launch_params === "object" ? v.launch_params : {};
  const workdirs = Array.isArray(v.workdirs) ? v.workdirs : [];
  let defaultWorkdir = "";
  for (const d of workdirs) {
    if (d && d.is_default) { defaultWorkdir = d.path || ""; break; }
  }
  if (!defaultWorkdir && workdirs.length > 0) defaultWorkdir = workdirs[0].path || "";
  const ui = v.ui && typeof v.ui === "object" ? v.ui : {};
  const dbg = v.debug && typeof v.debug === "object" ? v.debug : {};
  const ag = v.agent && typeof v.agent === "object" ? v.agent : {};
  const model = ag.model && typeof ag.model === "object" ? ag.model : {};
  const provider = typeof model.provider === "string" ? model.provider : "";
  const modelId = typeof model.model === "string" ? model.model : "";
  let providerKey = "";
  if (provider) {
    if (provider === "local") providerKey = "local";
    else if (modelId) providerKey = provider + "/" + modelId;
    else providerKey = provider;
  }
  const effort = typeof model.reasoning_effort === "string" ? model.reasoning_effort : "";
  const thinking = effort !== "none" && effort !== "off";
  const proxy = ag.proxy && typeof ag.proxy === "object" ? ag.proxy : {};
  return {
    launch_params: lp,
    agent_workdir: defaultWorkdir,
    agent_workdirs: workdirs,
    agent_default_provider: providerKey,
    agent_thinking_enabled: thinking,
    agent_reasoning_effort: thinking ? effort : "",
    agent_temperature: typeof model.temperature === "number" ? model.temperature : null,
    debug_logging: dbg.logging === true,
    language: typeof ui.language === "string" && ui.language ? ui.language : "zh",
    agent_vision_model: typeof ag.vision_model === "string" ? ag.vision_model : "",
    agent_proxy: { enabled: !!proxy.enabled, url: typeof proxy.url === "string" ? proxy.url : "" },
    agent_allow_all_tools: ag.allow_all_tools === true,
    agent_lsp_enabled: ag.lsp_enabled === true,
    agent_project_memory_sync: ag.project_memory_sync !== false,
    agent_browser_enabled: ag.browser_enabled === true,
    agent_browser_headless: ag.browser_headless !== false,
    agent_max_summarize_tokens: Number(ag.max_summarize_tokens) || 0,
    agent_live_reasoning: ui.live_reasoning === true,
    agent_model_sync_pending: false,
  };
}








export async function bootSettings(hooks) {
  const h = hooks || {};
  try {
    const server = await ensureServer({ timeoutMs: h.timeoutMs, retries: h.retries });
    const settings = await loadSettings({ force: true });
    const ui = settings && settings.ui ? settings.ui : {};
    let effectiveTheme = ui.theme || "vscode";

    let cachedTheme = "";
    try { cachedTheme = localStorage.getItem("adm-theme") || ""; } catch (_) {}
    const w =  (typeof window !== "undefined" ? window : null);
    const known = (w && Array.isArray(w.__ADM_THEMES)) ? w.__ADM_THEMES.map((t) => t.id) : [];
    if ((!ui.theme || ui.theme === "vscode") && cachedTheme && cachedTheme !== ui.theme && known.indexOf(cachedTheme) >= 0) {

      try {
        await patchSettings({ ui: { theme: cachedTheme } });
        if (settings && settings.ui) settings.ui.theme = cachedTheme;
        effectiveTheme = cachedTheme;
      } catch (e) {
        console.warn("[settings] 迁移本地主题到服务端失败，下次启动重试:", e);
        effectiveTheme = cachedTheme;
      }
    }
    if (effectiveTheme && typeof h.applyTheme === "function") {
      try { h.applyTheme(effectiveTheme); } catch (_) {}
    }
    if (ui.language) {
      try { localStorage.setItem("adm_lang", ui.language === "en" ? "en" : "zh"); } catch (_) {}
      if (typeof h.syncLanguage === "function") h.syncLanguage({ language: ui.language });
    }
    if (typeof h.applyDom === "function") h.applyDom(h.root);
    return { ok: true, settings, error: null, server };
  } catch (e) {
    return { ok: false, settings: cachedSettings, error: toError(e), server: null };
  }
}

export default {
  ensureServer,
  loadSettings,
  getCachedSettings,
  getRevision,
  invalidateSettings,
  onSettingsChanged,
  patchSettings,
  listWorkdirs,
  addWorkdir,
  removeWorkdir,
  setDefaultWorkdir,
  validateWorkdirs,
  toAgentSettingsView,
  bootSettings,
};
