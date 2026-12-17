// 模型切换与 provider 列表
import { t as _t } from "../../i18n.js";
import { S, invoke, store } from "./store.js";
import { api } from "./api.js";
import { escapeHtml, formatTokens, slugifyModelId, getRequestReasoningEffort, normalizeReasoningEffort, modelContextWindow } from "./utils.js";
import { reportError, updateContextUsage } from "./ui.js";
import { log } from "./log.js";

// 重载服务端 Agent 配置。/agent/update 报 "agent configuration is missing" 说明 coordinator
// 已被一次失败的 /agent/init 置空（如曾切到服务端未加载的 provider），此时改调
// /agent/init 重建 coordinator（重建时会用当前 active model，配置已修复则成功）。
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

// 启动时处理待推送模型：只有明确 pending 时才覆盖服务端 model。
export async function reconcileAgentModelOnStartup() {
  if (!S.settings || S.settings.agent_model_sync_pending !== true) return;
  var target = resolveAgentModel(S.settings.agent_default_provider || "local");
  var modelCfg = { provider: target.provider, model: target.model };
  modelCfg.reasoning_effort = getRequestReasoningEffort(S.settings.agent_thinking_enabled, S.settings.agent_reasoning_effort);
  if (typeof S.settings.agent_temperature === "number") modelCfg.temperature = S.settings.agent_temperature;
  try {
    await api("PUT", "/v1/config/model", { model: modelCfg });
    await invoke("set_agent_model_sync_pending", { pending: false });
    S.settings.agent_model_sync_pending = false;
  } catch (e) {
    console.warn("[agent] 启动推送待同步模型失败:", e);
  }
}

// 服务端 model_cfg → ADM 设置；不调用 /config/model，避免回环。
export async function adoptServerModelFromInfo(info) {
  if (!S.settings || S.settings.agent_model_sync_pending === true) return false;
  var cfg = info && info.model_cfg;
  if (!cfg || !cfg.provider || !cfg.model) return false;
  var providerKey = cfg.provider === "local" ? "local" : null;
  if (!providerKey) {
    var hit = (S.providers || []).find(function(p) { return p && p.model_id === cfg.model; });
    providerKey = hit && hit.key ? hit.key : cfg.provider + "/" + cfg.model;
  }
  S.settings.agent_default_provider = providerKey;
  var effort = cfg.reasoning_effort || "";
  if (effort === "none" || effort === "off") {
    S.settings.agent_thinking_enabled = false;
  } else {
    S.settings.agent_thinking_enabled = true;
    if (effort) S.settings.agent_reasoning_effort = effort;
  }
  if (typeof cfg.temperature === "number") S.settings.agent_temperature = cfg.temperature;
  try {
    await invoke("adopt_agent_model_settings", { providerKey: providerKey, modelCfg: cfg });
  } catch (e) {
    console.warn("[agent] 采纳服务端模型设置失败:", e);
  }
  return true;
}

// ===== 模型切换 =====
// 切换模型：保存设置 → 通知服务端重新加载 → 刷新 agentInfo → 更新 UI
export async function switchModel(providerKey, displayName, ctxLen) {
  // 调用方没带窗口时自行反查（设置项即时生效等入口只有 providerKey）：服务端
  // ModelInfo 用 ctx_size，旧键 context_window 仅历史配置才有，见 modelContextWindow
  if (!ctxLen) ctxLen = contextWindowForKey(providerKey);
  log.info("MODEL", "switchModel provider=" + providerKey + " name=" + displayName + " ctxLen=" + (ctxLen || "?"));
  S.settings.agent_default_provider = providerKey;
  S.settings.agent_model_sync_pending = true;
  if (ctxLen && S.serverInfo && S.serverInfo.workspace_id) store.setContextUsage(S.serverInfo.workspace_id, S.contextUsage.used, ctxLen, S.contextUsage.estimated);

  var dropdown = document.getElementById("agent-model-dropdown");
  if (dropdown) dropdown.classList.remove("show");

  // 立即更新按钮文字（用户选择的名称）
  var nameEl = document.getElementById("agent-model-name");
  if (nameEl) nameEl.textContent = displayName;
  updateContextUsage();

  // 轻量级保存：只写 agent_default_provider 等字段到 config.json，不依赖设置弹窗 DOM
  try {
    var s = await invoke("load_settings");
    s.agent_default_provider = S.settings.agent_default_provider || "local";
    s.agent_thinking_enabled = S.settings.agent_thinking_enabled !== false;
    s.agent_reasoning_effort = normalizeReasoningEffort(S.settings.agent_reasoning_effort);
    s.agent_temperature = S.settings.agent_temperature || null;
    s.agent_model_sync_pending = true;
    await invoke("save_settings", { settings: s });
  } catch (e) {
    reportError(e, { prefix: _t("保存设置失败: ") });
  }

  // 通知服务端 Agent 切换模型并重新加载配置（关键！）
  // 必须先调 /config/model 把首选模型写进 admAgent 的配置（agent_default_provider
  // 只存在 ADM 自己的 config.json 里，admAgent 服务端不读它），再调 /agent/update 重载，
  // 否则服务端会一直用 admAgent.json 里旧的 model 字段。
  if (S.serverInfo && S.serverInfo.workspace_id) {
    try {
      var target = resolveAgentModel(providerKey);
      var modelCfg = { provider: target.provider, model: target.model };
      modelCfg.reasoning_effort = getRequestReasoningEffort(S.settings.agent_thinking_enabled, S.settings.agent_reasoning_effort);
      if (typeof S.settings.agent_temperature === "number") modelCfg.temperature = S.settings.agent_temperature;
      await api("PUT", "/v1/config/model", { model: modelCfg });
      try {
        await reloadAgentConfig();
        S.pendingModelReload = false;
        S.settings.agent_model_sync_pending = false;
        await invoke("set_agent_model_sync_pending", { pending: false });
        // 刷新 agentInfo 以获取服务端确认后的实际模型（updateModelBtn 优先显示 agentInfo.model.id）
        await refreshAgentInfo();
      } catch (updErr) {
        // 会话繁忙等原因 reload 失败：config/model 已写入，挂起到 run_complete / 下次发消息前重试，
        // 否则服务端会继续用旧模型（表现为对话中途切换模型不生效）
        S.pendingModelReload = true;
        console.warn("[agent] /agent/update 失败，挂起待重试:", updErr);
      }
    } catch (e) {
      reportError(e, { prefix: _t("通知 Agent 切换模型失败: ") });
    }
  }
}

// 刷新 agentInfo（带序号竞态保护：并发请求只应用最后一次发起的结果，
// 避免 run_complete 的旧响应把切换模型后的 agentInfo 覆盖回旧模型）
export async function refreshAgentInfo() {
  if (!S.serverInfo || !S.serverInfo.workspace_id) return null;
  var wsId = S.serverInfo.workspace_id;
  var seq = ++S.agentInfoSeq;
  try {
    var info = await api("GET", "/v1/workspaces/" + wsId + "/agent");
    if (seq !== S.agentInfoSeq) return null; // 已有更新的请求，丢弃旧响应
    // 服务端 workspace 没有 coordinator 时 /agent 返回 is_ready=false、model 为空
    // （服务端创建工作区走延迟初始化）。此时 model.ctx_size 读成 0，上下文用量 max
    // 保持 0（顶部显示 0 / 0）。/agent/init 幂等，缺 coordinator 时补齐后再取一次。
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
    // 等待期间可能已切到其它工作区：状态池按 wsId 写入即可，UI 只能刷仍激活的工作区
    if (S.serverInfo && S.serverInfo.workspace_id === wsId) {
      if (ctxLen) updateContextUsage();
      updateModelBtn();
    }
    return info;
  } catch (_) { return null; }
}

// 从 admAgent 服务端拉取完整 provider 列表（含编译内置的 provider，
// admAgent.json 里没有、仅 CLI 能看到的内置模型也在其中）
export async function refreshServerProviders() {
  if (!S.serverInfo || !S.serverInfo.workspace_id) return false;
  var url = "/v1/workspaces/" + S.serverInfo.workspace_id + "/providers";
  try {
    var list = await api("GET", url);
    if (!Array.isArray(list)) return false;
    // 自愈历史脏数据：旧版添加云端模型时把完整 provider（含 models 数组）同时写进了
    // 服务端数据配置与 admAgent.json，两文件合并时数组被拼接，同一模型出现两次。
    // 检测到 ADM 管理的 provider 存在重复 model id 时，从服务端数据配置移除该
    // models 数组（模型定义以 admAgent.json 为准，/config/remove 会自动重载），再重取一次快照。
    if (await cleanupDuplicatedProviderModels(list)) {
      var relist = await api("GET", url);
      if (Array.isArray(relist)) list = relist;
    }
    S.serverProviders = list;
    S.serverProvidersLoaded = true;
    // 服务端快照中已出现的 provider 已完成确认，可解除待同步状态
    Object.keys(S.pendingProviderKeys).forEach(function(key) {
      if (list.some(function(sp) { return sp && sp.id === key; })) delete S.pendingProviderKeys[key];
    });
    return true;
  } catch (_) {
    return false; // 拉取失败时保留最后一次已确认快照
  }
}

// 检测并清理 /providers 快照里同一 provider 下重复的 model id（仅限 ADM 管理的
// 云端 provider，避免误动内置 provider）。返回是否执行过清理。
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

// 把前端 providerKey（"local" / "local:xxx" / "provider/model" / 云端 provider key）解析成
// admAgent /config/model 接口需要的 { provider, model }
export function resolveAgentModel(providerKey) {
  if (providerKey === "local" || providerKey.startsWith("local:")) {
    // 本地模型统一走 admAgent.json 里自动维护的 local provider（唯一 model id 为 localModel）
    return { provider: "local", model: "localModel" };
  }
  // "provider/model" 复合 key（服务端 provider 列表条目，含内置模型）
  var slash = providerKey.indexOf("/");
  if (slash > 0) {
    return { provider: providerKey.slice(0, slash), model: providerKey.slice(slash + 1) };
  }
  var p = S.providers.find(function(x) { return x.key === providerKey; });
  if (p && p.model_id) return { provider: providerKey, model: p.model_id };
  // 回退：与后端 slugify_model_id 一致的派生规则
  return { provider: providerKey, model: slugifyModelId(p ? p.name : providerKey) };
}

// 按 providerKey（"local" / "provider/model" / 云端 provider key）反查上下文窗口：
// 运行中优先用 /providers 已确认快照（含内置 admAgent/adm-models），离线态回退
// 磁盘 provider 列表（Rust list_cloud_providers 返回的 context_window）。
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

// 内置隐藏模型名单：不再展示在 Agent 模型下拉中
// 用数组 + indexOf 逐项精确匹配，避免对象属性查找命中 Object 原型链成员（constructor/toString 等）；
// 任一项参数（model id / name / provider key）命中即隐藏。
var HIDDEN_BUILTIN_MODELS = ["ghost"];

function isHiddenBuiltinModel(a, b, c) {
  var vals = [a, b, c];
  for (var i = 0; i < vals.length; i++) {
    if (!vals[i]) continue;
    if (HIDDEN_BUILTIN_MODELS.indexOf(String(vals[i]).toLowerCase()) !== -1) return true;
  }
  return false;
}

// 下拉底部「添加云端模型」入口的回调：由 agent.js 注入（云端模型管理已独立成页，
// 回调里跳转 #/cloud?add=1；用注入而不是直接 import 可避免 model.js ↔ 视图入口循环依赖）
var addCloudModelHandler = null;

export function setAddCloudModelHandler(fn) {
  addCloudModelHandler = fn;
}

// 合并本地模型 + 云端模型渲染下拉列表
export function updateModelDropdown() {
  var dropdown = document.getElementById("agent-model-dropdown");
  if (!dropdown) return;

  dropdown.innerHTML = "";

  var currentProvider = S.settings.agent_default_provider || "local";

  // 本地模型 - 统一显示一条入口（同时只能启动 1 个模型，所以不显示数量前缀）
  var localItem = document.createElement("div");
  var isLocalSelected = currentProvider === "local" || currentProvider.startsWith("local:");
  localItem.className = "model-item" + (isLocalSelected ? " selected" : "");
  localItem.innerHTML = '<span class="model-item-name">🏠 Local Models</span><span class="model-item-ctx">' + _t("本地") + '</span>';
  localItem.addEventListener("click", function() {
    switchModel("local", "Local Model", 0);
  });
  dropdown.appendChild(localItem);

  // 云端模型：运行中服务只信任 /providers 已确认快照（含 admAgent 内置模型，一个 provider 可能多个 model）；
  // 仅在没有 serverInfo 的离线状态下回退 admAgent.json 列表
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
        // 兼容尚未自愈的历史重复数据：同一 provider/model 只展示一条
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
    // 成功取得服务端快照后只展示服务端已确认条目；磁盘存在但热同步失败的 provider
    // 仍可在设置列表中管理，但不得进入模型下拉触发不可用配置。
  } else if (!S.serverInfo) {
    // 仅在没有运行中服务时回退磁盘配置；服务存在但快照请求失败时不展示未经确认的云端模型。
    S.providers.forEach(function(p) {
      if (S.pendingProviderKeys[p.key]) return;
      // 磁盘配置下 model_id 取的是 providers.<key>.models[0]（见 list_cloud_providers），
      // 离线态只能启动该模型，故命中即隐藏整个 provider 行；快照路径按单模型粒度过滤。
      if (isHiddenBuiltinModel(p.key, p.model_id || "", p.name || "")) return;
      cloudEntries.push({ key: p.key, providerId: p.key, name: p.name, ctx: p.context_window || 0, supports_images: p.supports_images === true });
    });
  }

  // 同一 provider 下模型数（用于旧格式选中态兼容：旧设置只存 provider key）
  var providerModelCount = {};
  cloudEntries.forEach(function(c) {
    providerModelCount[c.providerId] = (providerModelCount[c.providerId] || 0) + 1;
  });

  // 按名称排序，避免服务端 provider 遍历顺序不稳定导致列表位置每次刷新都变化
  cloudEntries.sort(function(a, b) { return a.name.localeCompare(b.name); });

  cloudEntries.forEach(function(p) {
    var item = document.createElement("div");
    var isSelected = currentProvider === p.key ||
      (currentProvider === p.providerId && providerModelCount[p.providerId] === 1);
    item.className = "model-item" + (isSelected ? " selected" : "");
    var ctxStr = p.ctx ? formatTokens(p.ctx) : "";
    item.innerHTML = '<span class="model-item-name">☁ ' + escapeHtml(p.name) + (p.supports_images ? ' 📷' : '') + '</span>' +
      (ctxStr ? '<span class="model-item-ctx">' + ctxStr + '</span>' : '');
    item.addEventListener("click", function() {
      switchModel(p.key, p.name, p.ctx);
    });
    dropdown.appendChild(item);
  });

  // 固定在列表最底部：打开「添加云端模型」弹窗（与设置里的「+ 添加云端模型」同一逻辑）
  var addItem = document.createElement("div");
  addItem.className = "model-item model-add";
  addItem.id = "agent-model-add-cloud";
  addItem.innerHTML = '<span class="model-item-name">+ ' + _t("添加云端模型") + '</span>';
  addItem.addEventListener("click", function() {
    if (addCloudModelHandler) addCloudModelHandler();
  });
  dropdown.appendChild(addItem);

  updateModelBtn();
}

export function updateModelBtn() {
  var nameEl = document.getElementById("agent-model-name");
  if (!nameEl) return;

  // 优先使用 agentInfo（服务端实际运行的模型），保持与消息元信息一致
  if (S.agentInfo && S.agentInfo.model && S.agentInfo.model.id) {
    // 本地模型内部 id 为 localModel，统一显示可读名称（与 switchModel 保持一致）
    if (S.agentInfo.model.id === "localModel") {
      nameEl.textContent = "Local Model";
    } else {
      // 优先用可读名称，无名称时回退 id
      nameEl.textContent = S.agentInfo.model.name || S.agentInfo.model.id;
    }
    return;
  }

  // 回退到设置中的默认 provider（初始加载或 agentInfo 不可用时）
  var provider = S.settings.agent_default_provider || "local";

  // 检查是否是本地模型
  if (provider === "local" || provider.startsWith("local:")) {
    nameEl.textContent = "Local Model";
  } else if (provider.indexOf("/") > 0) {
    // "provider/model" 复合 key（服务端列表条目）：显示 model 部分
    nameEl.textContent = provider.slice(provider.indexOf("/") + 1);
  } else {
    var p = S.providers.find(function(x) { return x.key === provider; });
    nameEl.textContent = p ? p.name : provider;
  }
}
