
import { t as _t } from "../../i18n.js";
import { icon } from "../../icons.js";
import { S, invoke, store } from "./store.js";
import { api } from "./api.js";
import { updateContextUsage, exitManualScrollMode, clearErrorNotices, reportError, clearSendSafetyTimer, updateStatusBar, updateSendButton, showConfirm, showInitProgress, hideInitProgress } from "./ui.js";
import { log } from "./log.js";
import { renderMessages, renderTodos } from "./render.js";
import { loadConversations, renderConversationList, syncWxFollowSession } from "./session.js";
import { loadTools } from "./tools.js";
import { refreshAgentInfo, refreshServerProviders, refreshLLMPoolProvider, updateModelDropdown } from "./model.js";
import { resetPermissionState } from "./permission.js";
import { reconcilePdfBatching } from "./pdf_batch.js";
import { updateDecisionModeUI } from "./decision_mode.js";
import { listWorkdirs, addWorkdir, removeWorkdir, setDefaultWorkdir, validateWorkdirs } from "../../settings.js";






var autoCompactEnabledFor = new Set();

export async function enableAutoCompact() {
  if (!S.serverInfo || !S.serverInfo.workspace_id) return;
  var wsId = S.serverInfo.workspace_id;
  if (autoCompactEnabledFor.has(wsId)) return;
  try {
    await api("POST", "/v1/workspaces/" + wsId + "/config/compact", {
      scope: 0,
      enabled: true
    });
    autoCompactEnabledFor.add(wsId);
    console.log("[agent] 自动压缩（Compact 模式）已开启");
  } catch (e) {
    console.warn("[agent] 开启自动压缩失败:", e);
  }
}







function syncConvTitle() {
  var titleEl = document.getElementById("agent-conv-title");
  if (!titleEl) return;
  if (!S.currentConvId) {
    if ((S.conversations || []).length === 0) titleEl.textContent = _t("选择或创建一个会话");
    return;
  }
  var conv = null;
  var list = S.conversations || [];
  for (var i = 0; i < list.length; i++) {
    if (list[i] && list[i].id === S.currentConvId) { conv = list[i]; break; }
  }
  if (!conv) conv = S.currentConv;
  titleEl.textContent = (conv && conv.title) ? conv.title : _t("选择或创建一个会话");
}










export async function switchToWorkspace(wsId, wsPath) {
  if (!wsId) return;
  var switchStart = performance.now();
  log.debug("ui.workspace", "ui.workspace.switch", "Workspace switch started", {}, { ws: wsId });






  var isFirstVisit = !store.isAgentInitialized(wsId);


  store.setActive(wsId);
  S.workspaceInfo = { id: wsId, path: wsPath || "", name: wsPath ? wsPath.split(/[\\/]/).pop() : _t("默认工作区") };

  if (wsPath) S.wsIdByPath[wsPath] = wsId;



  updateWorkspaceSelector();
  updateDecisionModeUI();
  updateStatusBar(S.isSending ? "busy" : "ready", wsPath || null, S.contextUsage.used);
  updateSendButton();



  try { await invoke("switch_workspace", { workspaceId: wsId }); } catch (_) {}

  if (!isFirstVisit) {

    renderMessages();
    renderTodos(S.currentConv && Array.isArray(S.currentConv.todos) ? S.currentConv.todos : []);
    renderConversationList();
    updateContextUsage();


    syncConvTitle();

    reconcilePdfBatching();

    syncWxFollowSession();



    loadConversations().then(syncConvTitle).catch(function(e) {
      log.warn("ui.workspace", "ui.workspace.sessions_refresh_failed", "Failed to refresh conversations after switching back", { error: String(e) }, { ws: wsId });
    });
    refreshAgentInfo();
    loadTools();
    refreshProvidersOnSwitch(wsId).catch(function(e) {
      log.warn("ui.workspace", "ui.providers.refresh_failed", "Failed to refresh providers", { error: String(e) }, { ws: wsId });
    });

    log.debug("ui.workspace", "ui.workspace.switch_done", "Workspace switch finished", { mode: "warm", dur_ms: Math.round(performance.now() - switchStart) }, { ws: wsId });
    return;
  }


  showInitProgress(_t("正在初始化工作目录..."));
  try {
    clearSendSafetyTimer();
    resetPermissionState();
    exitManualScrollMode();
    clearErrorNotices();
    renderMessages();
    renderTodos(S.currentConv && Array.isArray(S.currentConv.todos) ? S.currentConv.todos : []);
    renderConversationList();
    document.getElementById("agent-conv-title").textContent = _t("选择或创建一个会话");



    try { await api("POST", "/v1/workspaces/" + wsId + "/agent/init"); } catch (_) {}




    await Promise.all([
      enableAutoCompact().catch(function(e) { console.warn("[agent] 开启自动压缩失败:", e); }),
      refreshAgentInfo().then(function(info) {
        if (!info) console.warn("[agent] 获取 agentInfo 失败");
      })
    ]);

    store.markAgentInitialized(wsId);



    await loadConversations();
    updateStatusBar("ready", wsPath || null, S.contextUsage.used);
    updateContextUsage();
    updateSendButton();
    reconcilePdfBatching();
    syncWxFollowSession();


    loadTools();
    refreshProvidersOnSwitch(wsId).catch(function(e) {
      log.warn("ui.workspace", "ui.providers.refresh_failed", "Failed to refresh providers", { error: String(e) }, { ws: wsId });
    });
  } finally {
    hideInitProgress();
    log.debug("ui.workspace", "ui.workspace.switch_done", "Workspace switch finished", { mode: "cold", dur_ms: Math.round(performance.now() - switchStart) }, { ws: wsId });
  }
}





async function refreshProvidersOnSwitch(wsId) {
  var llmpoolChanged = await refreshLLMPoolProvider();
  try {
    S.providers = await invoke("list_cloud_providers");
  } catch (_) {
    S.providers = [];
  }






  try {
    await api("POST", "/v1/workspaces/" + wsId + "/config/reload");
  } catch (e) {
    log.warn("ui.workspace", "ui.workspace.config_reload_failed", "config/reload failed; trying legacy writeback", { error: String(e) }, { ws: wsId });

    if (S.providers.length > 0) {
      var trigger = S.providers[0];
      try {
        await api("POST", "/v1/workspaces/" + wsId + "/config/set", {
          scope: 0,
          key: "providers." + trigger.key + ".api_key",
          value: trigger.api_key || ""
        });
      } catch (_) {}
    }
  }


  S.serverProviders = [];
  S.serverProvidersLoaded = false;
  await refreshServerProviders();
  updateModelDropdown();
  if (llmpoolChanged) await refreshAgentInfo();
}




var dropdownOpen = false;

var docCloseHandler = null;


export function closeWorkDirDropdown() {
  dropdownOpen = false;
  var dd = document.getElementById("workdir-dropdown");
  if (dd) dd.remove();
  if (docCloseHandler) {
    document.removeEventListener("click", docCloseHandler);
    docCloseHandler = null;
  }

  window.removeEventListener("resize", closeWorkDirDropdown);
}


export async function toggleWorkDirDropdown() {
  if (dropdownOpen) {
    closeWorkDirDropdown();
    return;
  }
  dropdownOpen = true;
  await renderWorkDirDropdown();
}


async function renderWorkDirDropdown() {
  var selector = document.getElementById("agent-workspace-selector");
  if (!selector) return;


  var old = document.getElementById("workdir-dropdown");
  if (old) old.remove();

  var dirs = [];
  try {
    dirs = await listWorkdirs();
  } catch (e) {
    console.warn("[agent] 加载工作目录列表失败:", e);
  }

  var dd = document.createElement("div");
  dd.id = "workdir-dropdown";
  dd.className = "workdir-dropdown";


  dirs.forEach(function(d) {
    var item = document.createElement("div");
    item.className = "workdir-dropdown-item" + (d.is_default ? " active" : "");
    var label = document.createElement("span");
    label.className = "workdir-dropdown-label";
    if (d.is_default) label.innerHTML = icon("check", 12) + " ";
    label.appendChild(document.createTextNode(d.path));
    label.title = d.path;
    label.style.flex = "1";
    label.style.overflow = "hidden";
    label.style.textOverflow = "ellipsis";
    item.appendChild(label);
    item.style.display = "flex";
    item.style.alignItems = "center";
    item.style.gap = "4px";


    if (!d.is_default) {
      var delBtn = document.createElement("span");
      delBtn.innerHTML = icon("x", 13);
      delBtn.className = "workdir-dropdown-del";
      delBtn.title = _t("移除");
      delBtn.addEventListener("click", function(e) {
        e.stopPropagation();

        showConfirm(_t("确定要移除工作目录「") + d.path + _t("」吗？"), async function() {
          try {
            await removeWorkdir(d.path);


            var removedWsId = S.wsIdByPath[d.path];
            if (removedWsId) {
              store.removeWorkspace(removedWsId);
              delete S.wsIdByPath[d.path];
            }
            closeWorkDirDropdown();
          } catch (err) {
            reportError(err, { prefix: _t("移除工作目录失败: ") });
          }
        });
      });
      item.appendChild(delBtn);
    }


    item.addEventListener("click", async function(e) {
      if (e.target instanceof Element && e.target.classList.contains("workdir-dropdown-del")) return;
      e.stopPropagation();
      closeWorkDirDropdown();
      if (!d.is_default) {
        await doSwitchWorkDir(d.path);
      }
    });
    dd.appendChild(item);
  });


  if (dirs.length > 0) {
    var sep = document.createElement("div");
    sep.className = "workdir-dropdown-sep";
    dd.appendChild(sep);
  }


  var addBtn = document.createElement("div");
  addBtn.className = "workdir-dropdown-item add";
  addBtn.innerHTML = icon("plus", 12) + " " + _t("添加工作目录");
  addBtn.addEventListener("click", async function(e) {
    e.stopPropagation();
    closeWorkDirDropdown();
    try {
      var dir = await invoke("pick_workdir_folder");
      if (dir) {
        await addWorkdir(dir);
        await doSwitchWorkDir(dir);
      }
    } catch (err) {
      reportError(err, { prefix: _t("添加工作目录失败: ") });
    }
  });
  dd.appendChild(addBtn);

  selector.appendChild(dd);


  docCloseHandler = function() { closeWorkDirDropdown(); };
  setTimeout(function() {
    document.addEventListener("click", docCloseHandler);

    window.addEventListener("resize", closeWorkDirDropdown);
  }, 0);
}


async function doSwitchWorkDir(path) {
  try {
    if (!S.serverInfo || !S.serverInfo.workspace_id) {
      reportError(new Error("server not ready"), { prefix: _t("切换工作目录失败: ") });
      return;
    }


    showInitProgress(_t("正在打开工作目录..."));

    var wsInfo = await invoke("create_workspace", { path: path, clientId: S.clientId });
    if (!wsInfo || !wsInfo.workspace_id) {
      hideInitProgress();
      reportError(new Error("server returned no workspace id"), { prefix: _t("切换工作目录失败: ") });
      return;
    }

    if (wsInfo.client_id) S.clientId = wsInfo.client_id;

    await setDefaultWorkdir(path);

    await switchToWorkspace(wsInfo.workspace_id, path);
  } catch (e) {
    hideInitProgress();
    reportError(e, { prefix: _t("切换工作目录失败: ") });
  } finally {
    hideInitProgress();
  }
}


export async function validateWorkDirs() {
  try {
    var removed = await validateWorkdirs();
    if (removed && removed.length > 0) {
      removed.forEach(function(path) {

        var staleWsId = S.wsIdByPath[path];
        if (staleWsId) {
          store.removeWorkspace(staleWsId);
          delete S.wsIdByPath[path];
        }
        console.warn("[agent] 工作目录不存在，已从配置移除:", path);
      });
    }
  } catch (e) {
    console.warn("[agent] 验证工作目录失败:", e);
  }
}


export function updateWorkspaceSelector() {
  var nameEl = document.getElementById("agent-workspace-name");
  if (!nameEl) return;

  var name = S.workspaceInfo ? S.workspaceInfo.name || _t("默认工作区") : _t("默认工作区");
  nameEl.textContent = name;
  nameEl.insertAdjacentHTML("beforeend", " " + icon("chevron-down", 12));
  nameEl.title = S.workspaceInfo ? S.workspaceInfo.path || "" : "";
}
