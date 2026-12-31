
import { t as _t, tV as _tV } from "../../i18n.js";
import { icon } from "../../icons.js";
import { S, invoke, store } from "./store.js";
import { api } from "./api.js";
import { escapeHtml, formatTokens, slugifyModelId, getRequestReasoningEffort, modelContextWindow } from "./utils.js";
import { reportError, showWarning, updateContextUsage } from "./ui.js";
import { log } from "./log.js";
import { patchSettings } from "../../settings.js";




export async function reloadAgentConfig() {
  var ws = "/v1/workspaces/" + S.serverInfo.workspace_id;
  try {
    await api("POST", ws + "/agent/update");
  } catch (e) {
    if (String(e).indexOf("agent configuration is missing") < 0) throw e;
    console.warn("[agent] coordinator 已失效，改用 /agent/init 重建");
    await api("POST", ws + "/agent/init");
  }
}



export function modelCompactionLimit(ctxLen, settings) {
  var cw = Number(ctxLen) || 0;
  if (cw <= 0) return 0;
  var cfg = settings || S.settings;
  var configured = cfg ? Number(cfg.agent_max_summarize_tokens) || 0 : 0;
  if (configured > 0) return configured;
  return Math.floor(cw * (cw <= 65536 ? 0.62 : 0.70));
}

function currentModelIdentity(settings, currentProviderKey) {
  if (currentProviderKey) return resolveAgentModel(currentProviderKey);
  if (S.agentInfo && S.agentInfo.model_cfg && S.agentInfo.model_cfg.model) {
    return {
      provider: S.agentInfo.model_cfg.provider || "",
      model: S.agentInfo.model_cfg.model || "",
    };
  }
  return resolveAgentModel((settings && settings.agent_default_provider) || (S.settings && S.settings.agent_default_provider) || "local");
}

export function checkModelSwitch(providerKey, displayName, ctxLen, opts) {
  opts = opts || {};
  if (!ctxLen) ctxLen = contextWindowForKey(providerKey);
  var target = resolveAgentModel(providerKey);
  var current = currentModelIdentity(opts.settings, opts.currentProviderKey);
  var sameModel = current && target && current.provider === target.provider && current.model === target.model;
  if (sameModel && !opts.force) return { ok: true };
  var limit = modelCompactionLimit(ctxLen, opts.settings);
  var used = opts.used !== undefined ? Number(opts.used) || 0 : Number(S.contextUsage.used) || 0;
  if (limit > 0 && used > limit) {
    var notice = _tV("当前对话上下文约 {used} tokens，超过目标模型 {model} 的压缩阈值 {limit} tokens，无法切换；请新建会话后再切换，或继续使用当前模型", {
      used: formatTokens(used),
      model: displayName || providerKey,
      limit: formatTokens(limit),
    });
    return {
      ok: false,
      notice: notice,
      from: current ? current.provider + "/" + current.model : "",
      to: target ? target.provider + "/" + target.model : "",
      used: used,
      limit: limit,
      ctx: ctxLen || 0,
    };
  }
  return { ok: true };
}

export function guardModelSwitch(providerKey, displayName, ctxLen, opts) {
  var check = checkModelSwitch(providerKey, displayName, ctxLen, opts);
  if (check.ok) return true;
  log.warn("ui.model", "ui.model.switch_rejected", "Model switch rejected", {
    from: check.from,
    to: check.to,
    used: check.used,
    limit: check.limit,
    ctx: check.ctx,
    notice: check.notice,
  }, { ws: S.serverInfo && S.serverInfo.workspace_id, session: S.currentConvId || undefined });
  showWarning(check.notice);
  return false;
}

export async function switchModel(providerKey, displayName, ctxLen) {


  if (!ctxLen) ctxLen = contextWindowForKey(providerKey);
  log.info("ui.model", "ui.model.switch", "Model switch requested", { provider: providerKey, model: displayName, ctx_len: ctxLen || 0 }, { ws: S.serverInfo && S.serverInfo.workspace_id, session: S.currentConvId || undefined });
  var dropdown = document.getElementById("agent-model-dropdown");
  if (dropdown) dropdown.classList.remove("show");
  if (!guardModelSwitch(providerKey, displayName, ctxLen)) return false;
  var target = resolveAgentModel(providerKey);
  var prevProvider = S.settings.agent_default_provider;
  S.settings.agent_default_provider = providerKey;
  if (ctxLen && S.serverInfo && S.serverInfo.workspace_id) store.setContextUsage(S.serverInfo.workspace_id, S.contextUsage.used, ctxLen, S.contextUsage.estimated);

  var nameEl = document.getElementById("agent-model-name");
  if (nameEl) nameEl.textContent = displayName;
  updateContextUsage();

  try {
    var modelCfg = { provider: target.provider, model: target.model };
    modelCfg.reasoning_effort = getRequestReasoningEffort(S.settings.agent_thinking_enabled, S.settings.agent_reasoning_effort);
    if (typeof S.settings.agent_temperature === "number") modelCfg.temperature = S.settings.agent_temperature;
    await patchSettings({ agent: { model: modelCfg } });

    await refreshAgentInfo();
    return true;
  } catch (e) {
    S.settings.agent_default_provider = prevProvider;
    updateModelBtn();
    reportError(e, { prefix: _t("切换模型失败: ") });
    return false;
  }
}



export async function refreshAgentInfo() {
  if (!S.serverInfo || !S.serverInfo.workspace_id) return null;
  var wsId = S.serverInfo.workspace_id;
  var seq = ++S.agentInfoSeq;
  try {
    var info = await api("GET", "/v1/workspaces/" + wsId + "/agent");
    if (seq !== S.agentInfoSeq) return null;



    if (!info || info.is_ready === false || !(info.model && info.model.id)) {
      try { await api("POST", "/v1/workspaces/" + wsId + "/agent/init"); } catch (_) {}
      if (seq !== S.agentInfoSeq) return null;
      info = await api("GET", "/v1/workspaces/" + wsId + "/agent");
      if (seq !== S.agentInfoSeq) return null;
    }
    store.setAgentInfo(wsId, info);
    var wsState = store.workspaces.get(wsId);
    var usage = wsState ? wsState.contextUsage : { used: 0, estimated: false };
    var ctxLen = modelContextWindow(info && info.model);
    if (ctxLen) {
      store.setContextUsage(wsId, usage.used, ctxLen, usage.estimated);
    }

    if (S.serverInfo && S.serverInfo.workspace_id === wsId) {
      if (ctxLen) updateContextUsage();
      updateModelBtn();
    }
    return info;
  } catch (_) { return null; }
}



var LLMPOOL_REFRESH_THROTTLE_MS = 60000;
var llmpoolRefreshLastAt = 0;
var llmpoolRefreshInFlight = null;

export async function refreshLLMPoolProvider(opts) {
  var force = !!(opts && opts.force);
  if (!force && llmpoolRefreshInFlight) return llmpoolRefreshInFlight;
  if (!force && llmpoolRefreshLastAt && Date.now() - llmpoolRefreshLastAt < LLMPOOL_REFRESH_THROTTLE_MS) return false;
  var url = "/v1/config/llmpool/refresh" + (force ? "?force=1" : "");
  var request = (async function() {
    try {
      var res = await api("POST", url);
      llmpoolRefreshLastAt = Date.now();
      if (res && res.refresh_error) {
        console.warn("[agent] 刷新 llmPool 模型信息失败:", res.refresh_error);
        return false;
      }
      return !!(res && res.changed);
    } catch (e) {
      console.warn("[agent] 刷新 llmPool 模型信息失败:", e);
      return false;
    }
  })();
  llmpoolRefreshInFlight = request;
  try { return await request; } finally { if (llmpoolRefreshInFlight === request) llmpoolRefreshInFlight = null; }
}

export async function refreshCloudProvidersStore() {
  try {
    var list = await invoke("list_cloud_providers");
    if (Array.isArray(list)) S.providers = list;
  } catch (_) {}
}

export async function refreshProvidersAfterLLMPoolChange() {
  await refreshCloudProvidersStore();
  await refreshServerProviders();
  updateModelDropdown();
  await refreshAgentInfo();
}

export async function refreshServerProviders() {
  if (!S.serverInfo || !S.serverInfo.workspace_id) return false;
  var url = "/v1/workspaces/" + S.serverInfo.workspace_id + "/providers";
  try {
    var list = await api("GET", url);
    if (!Array.isArray(list)) return false;




    if (await cleanupDuplicatedProviderModels(list)) {
      var relist = await api("GET", url);
      if (Array.isArray(relist)) list = relist;
    }
    S.serverProviders = list;
    S.serverProvidersLoaded = true;

    Object.keys(S.pendingProviderKeys).forEach(function(key) {
      if (list.some(function(sp) { return sp && sp.id === key; })) delete S.pendingProviderKeys[key];
    });
    return true;
  } catch (_) {
    return false;
  }
}



async function cleanupDuplicatedProviderModels(list) {
  var cleaned = false;
  for (var i = 0; i < list.length; i++) {
    var sp = list[i];
    if (!sp || !Array.isArray(sp.models)) continue;
    if (!S.providers.some(function(p) { return p.key === sp.id; })) continue;
    var seen = {};
    var hasDup = sp.models.some(function(m) {
      if (!m || !m.id) return false;
      if (seen[m.id]) return true;
      seen[m.id] = true;
      return false;
    });
    if (!hasDup) continue;
    try {
      await api("POST", "/v1/workspaces/" + S.serverInfo.workspace_id + "/config/remove", {
        scope: 0, key: "providers." + sp.id + ".models"
      });
      cleaned = true;
    } catch (e) {
      console.warn("[agent] 清理重复 provider models 失败:", sp.id, e);
    }
  }
  return cleaned;
}



export function resolveAgentModel(providerKey) {
  if (providerKey === "local" || providerKey.startsWith("local:")) {

    return { provider: "local", model: "localModel" };
  }

  var slash = providerKey.indexOf("/");
  if (slash > 0) {
    return { provider: providerKey.slice(0, slash), model: providerKey.slice(slash + 1) };
  }
  var p = S.providers.find(function(x) { return x.key === providerKey; });
  if (p && p.model_id) return { provider: providerKey, model: p.model_id };

  return { provider: providerKey, model: slugifyModelId(p ? p.name : providerKey) };
}




export function contextWindowForKey(providerKey) {
  if (!providerKey) return 0;
  var slash = providerKey.indexOf("/");
  var providerId = slash > 0 ? providerKey.slice(0, slash) : providerKey;
  var modelId = slash > 0 ? providerKey.slice(slash + 1) : "";
  if (S.serverProvidersLoaded) {
    var sp = S.serverProviders.find(function(x) { return x && x.id === providerId; });
    if (sp) {
      var models = Array.isArray(sp.models) ? sp.models : [];
      var hit = modelId
        ? models.find(function(m) { return m && m.id === modelId; })
        : models[0];
      if (hit) return modelContextWindow(hit);
    }
  }
  var disk = S.providers.find(function(x) { return x.key === providerId; });
  return disk && disk.context_window ? Number(disk.context_window) || 0 : 0;
}




var HIDDEN_BUILTIN_MODELS = ["ghost"];

function isHiddenBuiltinModel(a, b, c) {
  var vals = [a, b, c];
  for (var i = 0; i < vals.length; i++) {
    if (!vals[i]) continue;
    if (HIDDEN_BUILTIN_MODELS.indexOf(String(vals[i]).toLowerCase()) !== -1) return true;
  }
  return false;
}



var addCloudModelHandler = null;

export function setAddCloudModelHandler(fn) {
  addCloudModelHandler = fn;
}


export function updateModelDropdown() {
  var dropdown = document.getElementById("agent-model-dropdown");
  if (!dropdown) return;

  dropdown.innerHTML = "";

  var currentProvider = S.settings.agent_default_provider || "local";


  var localItem = document.createElement("div");
  var isLocalSelected = currentProvider === "local" || currentProvider.startsWith("local:");
  localItem.className = "model-item" + (isLocalSelected ? " selected" : "");
  localItem.innerHTML = '<span class="model-item-name">' + icon("hard-drive", 14) + ' Local Models</span><span class="model-item-ctx">' + _t("本地") + '</span>';
  localItem.addEventListener("click", function() {
    switchModel("local", "Local Model", 0);
  });
  dropdown.appendChild(localItem);



  var cloudEntries = [];
  if (S.serverProvidersLoaded) {
    var seenKeys = {};
    S.serverProviders.forEach(function(sp) {
      if (!sp || sp.id === "local") return;
      if (isHiddenBuiltinModel(sp.id, sp.name)) return;
      (Array.isArray(sp.models) ? sp.models : []).forEach(function(m) {
        if (!m || !m.id) return;
        if (isHiddenBuiltinModel(m.id, m.name)) return;
        var key = sp.id + "/" + m.id;

        if (seenKeys[key]) return;
        seenKeys[key] = true;
        cloudEntries.push({
          key: key,
          providerId: sp.id,
          name: m.name || m.id,
          ctx: modelContextWindow(m),
          supports_images: m.supports_images === true,
        });
      });
    });


  } else if (!S.serverInfo) {

    S.providers.forEach(function(p) {
      if (S.pendingProviderKeys[p.key]) return;


      if (isHiddenBuiltinModel(p.key, p.model_id || "", p.name || "")) return;
      cloudEntries.push({ key: p.key, providerId: p.key, name: p.name, ctx: p.context_window || 0, supports_images: p.supports_images === true });
    });
  }


  var providerModelCount = {};
  cloudEntries.forEach(function(c) {
    providerModelCount[c.providerId] = (providerModelCount[c.providerId] || 0) + 1;
  });


  cloudEntries.sort(function(a, b) { return a.name.localeCompare(b.name); });

  cloudEntries.forEach(function(p) {
    var item = document.createElement("div");
    var isSelected = currentProvider === p.key ||
      (currentProvider === p.providerId && providerModelCount[p.providerId] === 1);
    item.className = "model-item" + (isSelected ? " selected" : "");
    var ctxStr = p.ctx ? formatTokens(p.ctx) : "";
    item.innerHTML = '<span class="model-item-name">' + icon("cloud", 14) + ' ' + escapeHtml(p.name) + (p.supports_images ? ' ' + icon("image", 13) : '') + '</span>' +
      (ctxStr ? '<span class="model-item-ctx">' + ctxStr + '</span>' : '');
    item.addEventListener("click", function() {
      switchModel(p.key, p.name, p.ctx);
    });
    dropdown.appendChild(item);
  });


  var addItem = document.createElement("div");
  addItem.className = "model-item model-add";
  addItem.id = "agent-model-add-cloud";
  addItem.innerHTML = '<span class="model-item-name">' + icon("plus", 13) + ' ' + _t("添加云端模型") + '</span>';
  addItem.addEventListener("click", function() {
    if (addCloudModelHandler) addCloudModelHandler();
  });
  dropdown.appendChild(addItem);

  updateModelBtn();
}

export function updateModelBtn() {
  var nameEl = document.getElementById("agent-model-name");
  if (!nameEl) return;


  if (S.agentInfo && S.agentInfo.model && S.agentInfo.model.id) {

    if (S.agentInfo.model.id === "localModel") {
      nameEl.textContent = "Local Model";
    } else {

      nameEl.textContent = S.agentInfo.model.name || S.agentInfo.model.id;
    }
    return;
  }


  var provider = S.settings.agent_default_provider || "local";


  if (provider === "local" || provider.startsWith("local:")) {
    nameEl.textContent = "Local Model";
  } else if (provider.indexOf("/") > 0) {

    nameEl.textContent = provider.slice(provider.indexOf("/") + 1);
  } else {
    var p = S.providers.find(function(x) { return x.key === provider; });
    nameEl.textContent = p ? p.name : provider;
  }
}
