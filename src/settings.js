// 服务端配置统一访问层：/v1/settings*（唯一配置权威；不再读写本地 config.json）。
// 所有请求统一经桌面壳转发（window.__adm_invoke("agent_http_request", ...)），
// 与 cloud_models.js / agent/api.js 同构，不新增桌面 IPC。

const invoke = window.__adm_invoke;

/** @typedef {{ path: string, is_default: boolean }} WorkdirEntry */
/** @typedef {{ revision: number, changed: boolean, reload_errors: string[] }} PatchSettingsResult */

/** @type {any | null} 最近一次 GET /v1/settings 快照 */
let cachedSettings = null;
/** @type {number} 快照 revision（0 = 未加载） */
let cachedRevision = 0;
/** @type {Promise<any> | null} 并发 loadSettings 去重（仅非 force） */
let loadingPromise = null;
/** @type {number} loadSettings 请求代数：只允许最新一次请求写缓存 */
let loadSeq = 0;
/** @type {Promise<any> | null} 并发 ensureServer 去重 */
let ensuringPromise = null;
/** @type {Set<(settings: any) => void>} 配置变更监听器 */
const listeners = new Set();

function settingsInvoke(method, path, body) {
  if (typeof invoke !== "function") {
    return Promise.reject(new Error("桌面桥不可用，无法访问 Agent 服务"));
  }
  return invoke("agent_http_request", { method, path, body: body == null ? null : body });
}

function toError(e) {
  if (e instanceof Error) return e;
  return new Error(typeof e === "string" ? e : (e && e.message) || String(e));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

/**
 * 确保 admAgent server 常驻并持有客户端租约（幂等）。
 * @param {{ retries?: number, timeoutMs?: number, retryDelayMs?: number }} [opts]
 * @returns {Promise<{ host: string, client_id: string }>}
 */
export async function ensureServer(opts) {
  const retries = opts && typeof opts.retries === "number" ? opts.retries : 2;
  const timeoutMs = opts && typeof opts.timeoutMs === "number" ? opts.timeoutMs : 20000;
  const retryDelayMs = opts && typeof opts.retryDelayMs === "number" ? opts.retryDelayMs : 600;
  if (ensuringPromise) return ensuringPromise;
  ensuringPromise = (async () => {
    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        if (typeof invoke !== "function") throw new Error("桌面桥不可用");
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

/**
 * 读取 /v1/settings 快照（内存缓存 + revision；并发去重）。
 * @param {{ force?: boolean }} [opts]
 * @returns {Promise<any>}
 */
export async function loadSettings(opts) {
  const force = !!(opts && opts.force);
  if (!force && cachedSettings) return cachedSettings;
  if (!force && loadingPromise) return loadingPromise;
  const seq = ++loadSeq;
  const request = (async () => {
    const view = await settingsInvoke("GET", "/v1/settings", null);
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

/** 当前内存快照（可能为 null，不触发请求）。 */
export function getCachedSettings() {
  return cachedSettings;
}

/** 当前快照 revision（0 = 未加载）。 */
export function getRevision() {
  return cachedRevision;
}

/** 丢弃内存快照（下次 loadSettings 重新拉取；在途旧响应不再写缓存）。 */
export function invalidateSettings() {
  cachedSettings = null;
  cachedRevision = 0;
  loadSeq++;
}

/**
 * 订阅配置快照更新（patchSettings 成功后触发）。
 * @param {(settings: any) => void} fn
 * @returns {() => void} 取消订阅
 */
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

/**
 * PATCH /v1/settings（字段级合并；成功后刷新缓存并返回 { revision, changed, reload_errors }）。
 * @param {any} patch
 * @returns {Promise<PatchSettingsResult>}
 */
export async function patchSettings(patch) {
  const res = await settingsInvoke("PATCH", "/v1/settings", patch || {});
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

/** 工作目录变更响应：把最新列表写回内存快照，避免其它页面读到旧 default workdir */
function cacheWorkdirs(res) {
  if (cachedSettings && res && Array.isArray(res.workdirs)) {
    cachedSettings.workdirs = res.workdirs;
  }
  return res && Array.isArray(res.workdirs) ? res.workdirs : [];
}

/**
 * GET /v1/settings/workdirs
 * @returns {Promise<WorkdirEntry[]>}
 */
export async function listWorkdirs() {
  const res = await settingsInvoke("GET", "/v1/settings/workdirs", null);
  return cacheWorkdirs(res);
}

/**
 * POST /v1/settings/workdirs
 * @param {string} path
 * @param {boolean} [makeDefault]
 * @returns {Promise<WorkdirEntry[]>}
 */
export async function addWorkdir(path, makeDefault) {
  const body = { path: path, make_default: !!makeDefault };
  const res = await settingsInvoke("POST", "/v1/settings/workdirs", body);
  return cacheWorkdirs(res);
}

/**
 * POST /v1/settings/workdirs/remove
 * @param {string} path
 * @returns {Promise<WorkdirEntry[]>}
 */
export async function removeWorkdir(path) {
  const res = await settingsInvoke("POST", "/v1/settings/workdirs/remove", { path: path });
  return cacheWorkdirs(res);
}

/**
 * POST /v1/settings/workdirs/default
 * @param {string} path
 * @returns {Promise<WorkdirEntry[]>}
 */
export async function setDefaultWorkdir(path) {
  const res = await settingsInvoke("POST", "/v1/settings/workdirs/default", { path: path });
  return cacheWorkdirs(res);
}

/**
 * POST /v1/settings/workdirs/validate：移除失效目录并返回被移除的路径列表。
 * @returns {Promise<string[]>}
 */
export async function validateWorkdirs() {
  const res = await settingsInvoke("POST", "/v1/settings/workdirs/validate", null);
  cacheWorkdirs(res);
  return Array.isArray(res && res.removed) ? res.removed : [];
}

/**
 * 把 /v1/settings 快照映射成旧桌面 Settings 兼容视图（供 Agent 页内部状态 S.settings 只读使用）。
 * 新代码请直接使用快照里的嵌套结构（ui.* / agent.* / launch_params / workdirs）。
 * @param {any} view
 */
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
    agent_lsp_enabled: ag.lsp_enabled !== false,
    agent_project_memory_sync: ag.project_memory_sync !== false,
    agent_browser_enabled: ag.browser_enabled === true,
    agent_browser_headless: ag.browser_headless !== false,
    agent_live_reasoning: ui.live_reasoning === true,
    agent_model_sync_pending: false,
  };
}

/**
 * 启动链路：缓存首屏 → ensureServer → loadSettings → 用服务端 ui 覆盖缓存并应用到 DOM。
 * 首次启动若服务端主题仍为默认且本地缓存有非默认主题 → 一次性 PATCH 迁移到服务端。
 * 失败时保留缓存主题/语言并返回错误（由壳层显示「Agent 服务不可用」横幅重试）。
 * @param {{ applyTheme?: (id: string) => void, syncLanguage?: (settings: any) => void, applyDom?: (root?: any) => void, root?: any, timeoutMs?: number, retries?: number }} [hooks]
 * @returns {Promise<{ ok: boolean, settings: any | null, error: Error | null, server: { host: string, client_id: string } | null }>}
 */
export async function bootSettings(hooks) {
  const h = hooks || {};
  try {
    const server = await ensureServer({ timeoutMs: h.timeoutMs, retries: h.retries });
    const settings = await loadSettings({ force: true });
    const ui = settings && settings.ui ? settings.ui : {};
    let effectiveTheme = ui.theme || "vscode";
    // 本地缓存主题（index.html 头部已同步应用）
    let cachedTheme = "";
    try { cachedTheme = localStorage.getItem("adm-theme") || ""; } catch (_) {}
    const w = /** @type {any} */ (typeof window !== "undefined" ? window : null);
    const known = (w && Array.isArray(w.__ADM_THEMES)) ? w.__ADM_THEMES.map((t) => t.id) : [];
    if ((!ui.theme || ui.theme === "vscode") && cachedTheme && cachedTheme !== ui.theme && known.indexOf(cachedTheme) >= 0) {
      // 一次性迁移：旧 localStorage 主题 → desktop.ui.theme（失败下次启动重试）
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
