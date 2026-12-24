



import { api } from "./views/agent/api.js";
import { sleep } from "./views/agent/utils.js";

const invoke = window.__adm_invoke;





let cachedSettings = null;

let cachedRevision = 0;

let loadingPromise = null;

let loadSeq = 0;

let ensuringPromise = null;

let cachedDesktopSettings = null;

let desktopLoadingPromise = null;

let desktopLoadSeq = 0;

let desktopSaveChain = Promise.resolve();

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

export async function loadDesktopSettings(opts) {
  const force = !!(opts && opts.force);
  if (!force && cachedDesktopSettings) return cachedDesktopSettings;
  if (!force && desktopLoadingPromise) return desktopLoadingPromise;
  const seq = ++desktopLoadSeq;
  const request = (async () => {
    const raw = await invoke("load_settings");
    const snap = raw && typeof raw === "object" ? raw : {};
    if (seq === desktopLoadSeq) cachedDesktopSettings = snap;
    return snap;
  })();
  if (force) return request;
  const tracked = request.finally(() => {
    if (desktopLoadingPromise === tracked) desktopLoadingPromise = null;
  });
  desktopLoadingPromise = tracked;
  return tracked;
}

export async function patchDesktopSettings(patch) {
  const task = desktopSaveChain.then(async () => {
    const base = await loadDesktopSettings({ force: true });
    const next = Object.assign({}, base, patch || {});
    const saved = await invoke("save_settings", { settings: next });
    const snap = saved && typeof saved === "object" ? saved : next;
    desktopLoadSeq++;
    cachedDesktopSettings = snap;
    return snap;
  });
  desktopSaveChain = task.catch(() => {});
  return task;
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






export function toAgentSettingsView(view, desktop) {
  const v = view || {};
  const d = desktop && typeof desktop === "object" ? desktop : {};
  const lp = d.launch_params && typeof d.launch_params === "object" ? d.launch_params : {};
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
    language: typeof d.language === "string" && d.language ? d.language : "zh",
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
  let configError = null;
  let settings = null;
  try {
    settings = await loadDesktopSettings({ force: true });
  } catch (e) {
    configError = toError(e);
  }
  const effective = settings || { theme: "", language: "" };
  let effectiveTheme = effective.theme || "vscode";
  let cachedTheme = "";
  try { cachedTheme = localStorage.getItem("adm-theme") || ""; } catch (_) {}
  const w = (typeof window !== "undefined" ? window : null);
  const known = (w && Array.isArray(w.__ADM_THEMES)) ? w.__ADM_THEMES.map((t) => t.id) : [];
  if (settings && (!effective.theme || effective.theme === "vscode") && cachedTheme && cachedTheme !== effective.theme && known.indexOf(cachedTheme) >= 0) {
    try {
      const saved = await patchDesktopSettings({ theme: cachedTheme });
      settings.theme = saved.theme || cachedTheme;
      effectiveTheme = settings.theme;
    } catch (e) {
      console.warn("[settings] 迁移本地主题到 config.json 失败，下次启动重试:", e);
      effectiveTheme = cachedTheme;
    }
  } else if (!settings && cachedTheme && known.indexOf(cachedTheme) >= 0) {
    effectiveTheme = cachedTheme;
  }
  if (effectiveTheme && typeof h.applyTheme === "function") {
    try { h.applyTheme(effectiveTheme); } catch (_) {}
  }
  const lang = (settings && settings.language) || (() => {
    try { return localStorage.getItem("adm_lang") || ""; } catch (_) { return ""; }
  })();
  if (lang) {
    try { localStorage.setItem("adm_lang", lang === "en" ? "en" : "zh"); } catch (_) {}
    if (typeof h.syncLanguage === "function") h.syncLanguage({ language: lang });
  }
  if (typeof h.applyDom === "function") h.applyDom(h.root);
  let server = null;
  let serverError = null;
  try {
    server = await ensureServer({ timeoutMs: h.timeoutMs, retries: h.retries });
  } catch (e) {
    serverError = toError(e);
  }
  if (configError) {
    console.warn("[settings] 读取桌面配置失败，使用缓存主题/语言:", configError);
  }
  return { ok: !serverError, settings, error: serverError, server };
}

export default {
  ensureServer,
  loadSettings,
  getCachedSettings,
  getRevision,
  invalidateSettings,
  onSettingsChanged,
  patchSettings,
  loadDesktopSettings,
  patchDesktopSettings,
  listWorkdirs,
  addWorkdir,
  removeWorkdir,
  setDefaultWorkdir,
  validateWorkdirs,
  toAgentSettingsView,
  bootSettings,
};
