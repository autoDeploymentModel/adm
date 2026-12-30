


import { t as _t } from "../i18n.js";
import { icon } from "../icons.js";
import { ensureServer, loadSettings, loadDesktopSettings, toAgentSettingsView, patchSettings } from "../settings.js";
import { template } from "./agent/template.js";
import { S, invoke, listen, store } from "./agent/store.js";
import { log, setLogEnabled } from "./agent/log.js";
import { api } from "./agent/api.js";
import { generateUUID, isFullyAtBottom, autoResize, $input, modelContextWindow, getRequestReasoningEffort } from "./agent/utils.js";
import { updateStatusBar, updateContextUsage, updateSendButton, exitManualScrollMode, startSendSafetyTimer, clearSendSafetyTimer, showError, showWarning, showInfo, showConfirm, showCopyPasteMenu, updateScrollBottomBtn, reportError, showInitProgress, hideInitProgress } from "./agent/ui.js";
import { loadConversations, selectConversation, newConversation, clearAllConversations, toggleOutlinePanel, setOutlinePanelOpen, renderConversationList } from "./agent/session.js";
import { syncWorkingIndicator, onAreaScroll, scrollChatToBottom, beginSelectGuard, endSelectGuard, resetSelectGuard, renderMessages, applyLiveReasoningMode } from "./agent/render.js";
import { sendMessage, cancelCurrentRun, sendMessageWithFiles } from "./agent/send.js";
import { setupSSEListener, cancelScheduledLoadTools, cancelRunCompleteFallback, cancelDiscardFallback } from "./agent/sse.js";
import { loadTools, activateToolsTab } from "./agent/tools.js";
import { switchModel, refreshServerProviders, resolveAgentModel, updateModelDropdown, updateModelBtn, refreshAgentInfo, refreshLLMPoolProvider, refreshProvidersAfterLLMPoolChange, setAddCloudModelHandler } from "./agent/model.js";
import { enableAutoCompact, updateWorkspaceSelector, toggleWorkDirDropdown, closeWorkDirDropdown, validateWorkDirs } from "./agent/workspace.js";
import { showSettings, hideSettings, updateSettingsUI, renderVisionModelSelect } from "./agent/settings_dialog.js";
import { addPendingFiles, parseUriListPaths, addPastedPaths, looksLikeFilePath } from "./agent/attach.js";
import { bindSkillSelectorEvents, initSkillSelector, clearAttachedSkillsAfterSend } from "./agent/skill_selector.js";
import { bindCompactBtnEvents } from "./agent/compact.js";
import { initUndo } from "./agent/undo.js";
import { initMcpDialogUI } from "./agent/mcp_dialog.js";
import { initPdfBatching, reconcilePdfBatching } from "./agent/pdf_batch.js";
import { bindDecisionModeEvents, updateDecisionModeUI, applyDecisionModesFromSettings } from "./agent/decision_mode.js";
import { bindReasoningSelectorEvents, updateReasoningUI } from "./agent/reasoning.js";
import { initProjectMemoryUI } from "./agent/memory.js";


















async function init() {
  var seq = ++S.initSeq;
  console.log("[agent] init() 开始, seq:", seq);
  S.clientId = crypto.randomUUID ? crypto.randomUUID() : generateUUID();

  showInitProgress(_t("正在加载配置..."));

  try {
    await _doInit(seq);
  } catch (e) {



    console.error("[agent] init() 未捕获异常:", e);
    reportError(e, { prefix: _t("Agent 页面初始化失败: ") });
    updateStatusBar("error", null, 0);
  } finally {




    if (seq === S.initSeq) hideInitProgress();
  }
}


async function _doInit(seq) {


  var [bootRes, admAgentRes, cloudProvidersRes] =
    await Promise.allSettled([
      (async function() {
        await ensureServer();
        var results = await Promise.all([
          loadSettings({ force: true }),
          loadDesktopSettings({ force: true }).catch(function(e) {
            console.warn("[agent] 加载桌面配置失败:", e);
            return {};
          }),
        ]);
        var snapshot = results[0];
        var desktop = results[1];
        return { snapshot: snapshot, settings: toAgentSettingsView(snapshot, desktop) };
      })(),
      invoke("check_adm_agent"),
      invoke("list_cloud_providers"),
    ]);

  if (seq !== S.initSeq) return;


  if (admAgentRes.status !== "fulfilled" || !admAgentRes.value || !admAgentRes.value.exists) {
    hideInitProgress();
    showError(_t("未找到 admAgent 组件（应随安装包内置），请重新安装 ADM"));
    updateStatusBar("error", null, 0);
    return;
  }

  if (bootRes.status !== "fulfilled" || !bootRes.value) {
    hideInitProgress();
    reportError(bootRes.status === "rejected" ? bootRes.reason : new Error("Agent 服务未就绪"), { prefix: _t("启动 Agent 服务失败: ") });
    updateStatusBar("error", null, 0);
    return;
  }


  S.settings = bootRes.value.settings || {};
  S.serverInfo = { host: "", workspace_id: "" };
  await applyDecisionModesFromSettings(bootRes.value.snapshot);
  if (seq !== S.initSeq) return;
  setLogEnabled(!!S.settings.debug_logging);
  updateStatusBar("ready", null, 0);


  var workdir = S.settings.agent_workdir || "";
  S.providers = (cloudProvidersRes.status === "fulfilled" && Array.isArray(cloudProvidersRes.value)) ? cloudProvidersRes.value : [];


  validateWorkDirs().catch(function(e) { console.warn("[agent] validateWorkDirs 失败:", e); });




  showInitProgress(_t("正在加载工作区..."));
  await setupWorkspace(workdir).catch(function(e) {
    console.warn("[agent] setupWorkspace 失败:", e);
  });
  if (seq !== S.initSeq) return;
  await refreshServerProviders().catch(function(e) {
    console.warn("[agent] refreshServerProviders 失败:", e);
  });
  if (seq !== S.initSeq) return;


  if (S.serverInfo.workspace_id) {
    showInitProgress(_t("正在初始化 Agent..."));
    try {
      await api("POST", "/v1/workspaces/" + S.serverInfo.workspace_id + "/agent/init");
    } catch (e) {



      console.warn("[agent] /agent/init 失败:", e);
      showWarning(_t("Agent 初始化失败，对话可能暂时无法进行（发送时会自动重试）"));
    }



    await Promise.all([
      (async function() {
        try {
          var info = await api("GET", "/v1/workspaces/" + S.serverInfo.workspace_id + "/agent");
          store.setAgentInfo(S.serverInfo.workspace_id, info);
          var ctxLen = modelContextWindow(info && info.model);
          if (ctxLen) {
            store.setContextUsage(S.serverInfo.workspace_id, S.contextUsage.used, ctxLen, S.contextUsage.estimated);
          }
          updateContextUsage();

          updateModelBtn();
          updateReasoningUI();
          updateSettingsUI();
        } catch (e) {
          console.warn("[agent] 获取 agentInfo 失败:", e);
        }
      })(),

      enableAutoCompact().catch(function(e) { console.warn("[agent] enableAutoCompact 失败:", e); }),
    ]);

    store.markAgentInitialized(S.serverInfo.workspace_id);
  }
  if (seq !== S.initSeq) return;


  showInitProgress(_t("正在加载会话与工具..."));

  S.toolsTab = "skill";



  await setupSSEListener();
  if (seq !== S.initSeq) return;

  await Promise.all([
    loadConversations(true),
    loadTools(),
  ]);
  if (seq !== S.initSeq) return;



  var toolsTabs = document.getElementById("agent-tools-tabs");
  if (toolsTabs) {
    toolsTabs.addEventListener("click", function(e) {
      var target =  (e.target);
      var tab = target.closest ? target.closest(".tools-tab") : null;
      if (!tab) return;
      var mode =  (tab.getAttribute("data-tab"));
      if (!mode || mode === S.toolsTab) return;
      activateToolsTab(mode);
    });
  }

  updateModelDropdown();
  updateSettingsUI();
  updateDecisionModeUI();
  updateReasoningUI();
  if (seq !== S.initSeq) return;

  refreshLLMPoolProvider().then(function(changed) {
    if (!changed || seq !== S.initSeq) return;
    return refreshProvidersAfterLLMPoolChange().then(function() {
      if (seq !== S.initSeq) return;
      renderVisionModelSelect();
    });
  });


  initSkillSelector().catch(function(e) { console.warn("[agent] initSkillSelector 失败:", e); });




  await reconcileSendingState();



  await reconcilePdfBatching();



  checkProjectInit().catch(function(e) { console.warn("[agent] checkProjectInit 异常:", e); });

}




async function setupWorkspace(workdir) {
  try {
    if (workdir) {


      try {
        const wsInfo = await invoke("create_workspace", { path: workdir, clientId: S.clientId });
        if (!wsInfo || !wsInfo.workspace_id) throw new Error("server returned no workspace id");

        if (wsInfo.client_id) S.clientId = wsInfo.client_id;
        S.workspaceInfo = { id: wsInfo.workspace_id, path: workdir, name: workdir.split(/[\\/]/).pop() };

        S.serverInfo.workspace_id = wsInfo.workspace_id;
        if (wsInfo.host) S.serverInfo.host = wsInfo.host;


        try { await invoke("switch_workspace", { workspaceId: wsInfo.workspace_id }); } catch (_) {}




        store.setActive(S.workspaceInfo.id);
      } catch (_) {
        S.workspaceInfo = { path: workdir, name: workdir.split(/[\\/]/).pop() };



        if (S.serverInfo && S.serverInfo.workspace_id) {
          store.setActive(S.serverInfo.workspace_id);
        }
      }
    } else {
      S.workspaceInfo = { path: "默认", name: _t("默认工作区") };

      if (S.serverInfo && S.serverInfo.workspace_id) {
        store.setActive(S.serverInfo.workspace_id);
      }
    }

    if (S.workspaceInfo && S.workspaceInfo.id && S.workspaceInfo.path && S.workspaceInfo.path !== "默认") {
      S.wsIdByPath[S.workspaceInfo.path] = S.workspaceInfo.id;
    }
    updateWorkspaceSelector();
    updateStatusBar("ready", workdir, S.contextUsage.used);
  } catch (_) {
    S.workspaceInfo = { path: "默认", name: _t("默认工作区") };
    if (S.serverInfo && S.serverInfo.workspace_id) {
      store.setActive(S.serverInfo.workspace_id);
    }
  }
}










async function reconcileSendingState() {
  if (!S.isSending) return;
  var run = S.activeRun;
  if (!run) {


    if (S.currentConvId && store.isQueued(store.activeWsId, S.currentConvId)) {
      updateSendButton();
      renderConversationList();
      return;
    }



    if (S.currentConvId) store.cancelRun(store.activeWsId, S.currentConvId);
    else store.cancelRun(store.activeWsId);
    updateSendButton();
    renderConversationList();
    if (!S.isSending) updateStatusBar("ready", null, S.contextUsage.used);
    return;
  }


  updateSendButton();
  syncWorkingIndicator();
  startSendSafetyTimer();

  var busy = true;
  try {
    var sess = await api("GET", "/v1/workspaces/" + run.workspaceId + "/sessions/" + run.sessionId);
    busy = !!(sess && sess.is_busy);
  } catch (_) {}
  if (S.activeRun !== run) return;
  console.log("[agent] reconcile 对账: is_busy=" + busy + " lastFinished=" + lastAssistantTurnFinished());




  if (!busy && lastAssistantTurnFinished()) {
    console.warn("[agent] 挂载对账：运行会话已结束，重置发送态");
    store.cancelRun(run.workspaceId, run.sessionId);
    if (!S.isSending) {
      clearSendSafetyTimer();
      updateStatusBar("ready", null, S.contextUsage.used);
    }
    updateSendButton();
    renderConversationList();
  }
}



function lastAssistantTurnFinished() {
  var msgs = S.messages;
  if (!Array.isArray(msgs) || msgs.length === 0) return false;
  var last = msgs[msgs.length - 1];
  if (!last || last.role !== "assistant") return false;
  return Array.isArray(last.parts) && last.parts.some(function(p) { return p && p.type === "finish"; });
}




var serverRestarting = false;



export async function restartAgentService() {
  if (serverRestarting) return;
  serverRestarting = true;
  try {

    store.cancelRun(store.activeWsId);
    updateSendButton();
    clearSendSafetyTimer();

    await invoke("stop_agent_server").catch(function() {});

    showInitProgress(_t("正在重启 Agent 服务..."));
    await init();
  } finally {
    serverRestarting = false;
  }
}

async function handleServerDied() {
  if (serverRestarting) return;
  console.warn("[agent] admAgent server 意外退出，自动重启中...");
  showError(_t("admAgent 服务异常退出，正在自动重启..."));
  updateStatusBar("error", null, S.contextUsage.used);
  try {
    await restartAgentService();
  } catch (e) {
    console.error("[agent] admAgent 自动重启失败:", e);
    reportError(e, { prefix: _t("admAgent 自动重启失败: ") });
  }
}






var configRestoreHandling = false;
async function handleConfigRestored(ev) {
  if (configRestoreHandling) return;
  configRestoreHandling = true;
  try {
    var payload = (ev && ev.payload) || {};
    if (!payload.ok) {
      showError(_t("admAgent 配置文件恢复失败: ") + (payload.error || ""));
      return;
    }
    showInfo(_t("admAgent 配置文件已从备份恢复，服务配置已重新加载"));
    if (!S.serverInfo || !S.serverInfo.workspace_id) {
      await init();
    } else {
      refreshAgentInfo().catch(function() {});
    }
  } catch (e) {
    console.error("[agent] 配置恢复后的自愈失败:", e);
  } finally {
    configRestoreHandling = false;
  }
}


function refreshLLMPoolOnFocus() {
  if (!S.serverInfo || !S.serverInfo.workspace_id) return;
  var seq = S.initSeq;
  refreshLLMPoolProvider().then(function(changed) {
    if (!changed || seq !== S.initSeq) return;
    return refreshProvidersAfterLLMPoolChange().then(function() {
      if (seq !== S.initSeq) return;
      renderVisionModelSelect();
    });
  });
}

function bindEvents() {

  initPdfBatching(sendMessageWithFiles);

  document.getElementById("agent-new-chat").addEventListener("click", newConversation);

  document.getElementById("agent-conv-clear-all").addEventListener("click", clearAllConversations);



  (function() {
    var wxBtn = document.getElementById("agent-wx-follow-btn");
    if (!wxBtn) return;

    invoke("get_ilink_status").then(function(st) {
      wxBtn.classList.toggle("on", !!(st && st.follow && st.state === "running"));
    }).catch(function() {});
    wxBtn.addEventListener("click", async function() {
      var turningOn = !wxBtn.classList.contains("on");
      if (turningOn) {

        var st = null;
        try { st = await invoke("get_ilink_status"); } catch (_) {}
        if (!st || !st.bound || st.state !== "running") {
          showConfirm(_t("微信 Bot 服务未启动。请先到「设置 → 微信 Bot」扫码绑定并启动服务，再开启微信消息接收。"), function() {});
          return;
        }
      }
      wxBtn.classList.toggle("on", turningOn);
      try {
        await invoke("set_ilink_follow", { enabled: turningOn });
      } catch (e) {
        wxBtn.classList.toggle("on", !turningOn);
        reportError(e, { prefix: _t("切换微信消息开关失败: ") });
      }
    });
  })();


  var outlineFab = document.getElementById("agent-outline-fab");
  if (outlineFab) {
    outlineFab.addEventListener("click", function(e) {
      e.stopPropagation();
      toggleOutlinePanel();
    });
  }
  var outlineClose = document.getElementById("agent-outline-close");
  if (outlineClose) {
    outlineClose.addEventListener("click", function(e) {
      e.stopPropagation();
      setOutlinePanelOpen(false);
    });
  }



  function onDocClickForOutline(e) {
    var panel = document.getElementById("agent-outline-panel");
    var fab = document.getElementById("agent-outline-fab");
    if (!panel || !fab || !panel.classList.contains("show")) return;
    if (panel.contains(e.target) || fab.contains(e.target)) return;
    setOutlinePanelOpen(false);
  }
  function onDocKeydownForOutline(e) {
    if (e.key === "Escape") setOutlinePanelOpen(false);
  }
  document.addEventListener("click", onDocClickForOutline);
  document.addEventListener("keydown", onDocKeydownForOutline);
  S.unlisteners.push(function() {
    document.removeEventListener("click", onDocClickForOutline);
    document.removeEventListener("keydown", onDocKeydownForOutline);
  });


  document.getElementById("agent-settings-btn").addEventListener("click", showSettings);
  document.getElementById("agent-settings-close").addEventListener("click", hideSettings);

  initProjectMemoryUI();


  var wsSelector = document.getElementById("agent-workspace-selector");
  if (wsSelector) {
    wsSelector.style.cursor = "pointer";
    wsSelector.addEventListener("click", function(e) {
      e.stopPropagation();
      toggleWorkDirDropdown();
    });
  }



  ["settings-debug-logging", "settings-temperature", "settings-vision-model", "settings-allow-all-tools", "settings-lsp-enabled", "settings-browser-enabled", "settings-browser-headless", "settings-live-reasoning"].forEach(function(id) {
    $input(id).addEventListener("change", applySettings);
  });



  document.getElementById("settings-open-desktop-log").addEventListener("click", async function() {
    try {
      await invoke("open_desktop_log_dir");
    } catch (e) {
      reportError(e, { prefix: _t("打开桌面日志目录失败: ") });
    }
  });
  document.getElementById("settings-open-server-log").addEventListener("click", async function() {
    try {
      await invoke("open_server_log_dir");
    } catch (e) {
      reportError(e, { prefix: _t("打开服务端日志失败: ") });
    }
  });
  document.getElementById("settings-clear-logs").addEventListener("click", function() {
    showConfirm(_t("确定清空所有日志？桌面端与服务端日志（含轮转备份）将被删除，不可恢复"), async function() {
      try {
        await invoke("clear_all_logs");
        showInfo(_t("已清空所有日志"));
      } catch (e) {
        reportError(e, { prefix: _t("清空日志失败: ") });
      }
    });
  });


  async function applySettings() {
    var tempRaw = $input("settings-temperature").value;
    var tempVal = tempRaw === "" ? null : parseFloat(tempRaw);
    if (tempVal !== null && (!Number.isFinite(tempVal) || tempVal < 0 || tempVal > 1)) {
      tempVal = typeof S.settings.agent_temperature === "number" ? S.settings.agent_temperature : null;
    }
    var vision = $input("settings-vision-model").value || "";
    var allowAll = $input("settings-allow-all-tools").checked;
    var lsp = $input("settings-lsp-enabled").checked;
    var browserEnabled = $input("settings-browser-enabled").checked;
    var browserHeadless = $input("settings-browser-headless").checked;
    var liveReasoning = $input("settings-live-reasoning").checked;
    var debugLogging = $input("settings-debug-logging").checked;

    var agentPatch = {};
    var prevVision = S.settings.agent_vision_model || "";
    if (vision !== prevVision) agentPatch.vision_model = vision === "" ? null : vision;
    if (allowAll !== (S.settings.agent_allow_all_tools === true)) agentPatch.allow_all_tools = allowAll;
    if (lsp !== (S.settings.agent_lsp_enabled === true)) agentPatch.lsp_enabled = lsp;
    if (browserEnabled !== (S.settings.agent_browser_enabled === true)) agentPatch.browser_enabled = browserEnabled;
    if (browserHeadless !== (S.settings.agent_browser_headless !== false)) agentPatch.browser_headless = browserHeadless;

    var prevTemp = typeof S.settings.agent_temperature === "number" ? S.settings.agent_temperature : null;
    var tempChanged = tempVal !== prevTemp && !(tempVal === null && prevTemp === null);
    if (tempChanged) {

      var selectedKey = S.settings.agent_default_provider || "local";
      var resolved = resolveAgentModel(selectedKey);
      var modelCfg = { provider: resolved.provider, model: resolved.model };
      modelCfg.reasoning_effort = getRequestReasoningEffort(S.settings.agent_thinking_enabled, S.settings.agent_reasoning_effort);

      modelCfg.temperature = tempVal;
      agentPatch.model = modelCfg;
    }

    var patch = {};
    if (Object.keys(agentPatch).length > 0) patch.agent = agentPatch;
    var liveReasoningChanged = liveReasoning !== (S.settings.agent_live_reasoning === true);
    if (liveReasoningChanged) patch.ui = { live_reasoning: liveReasoning };
    var debugChanged = debugLogging !== (S.settings.debug_logging === true);
    if (debugChanged) patch.debug = { logging: debugLogging };
    if (Object.keys(patch).length === 0) return;

    try {
      await patchSettings(patch);
    } catch (e) {
      reportError(e, { prefix: _t("保存设置失败: ") });
      updateSettingsUI();
      return;
    }


    if (agentPatch.vision_model !== undefined) S.settings.agent_vision_model = vision;
    if (agentPatch.allow_all_tools !== undefined) S.settings.agent_allow_all_tools = allowAll;
    if (agentPatch.lsp_enabled !== undefined) S.settings.agent_lsp_enabled = lsp;
    if (agentPatch.browser_enabled !== undefined) S.settings.agent_browser_enabled = browserEnabled;
    if (agentPatch.browser_headless !== undefined) S.settings.agent_browser_headless = browserHeadless;
    if (tempChanged) S.settings.agent_temperature = tempVal;

    if (liveReasoningChanged) {
      S.settings.agent_live_reasoning = liveReasoning;
      renderMessages();
      applyLiveReasoningMode();
    }
    if (debugChanged) {

      try {
        await invoke("set_debug_logging", { enabled: debugLogging });
        setLogEnabled(debugLogging);
        S.settings.debug_logging = debugLogging;
      } catch (e) {
        console.warn("[agent] 切换本机调试日志失败:", e);
        reportError(e, { prefix: _t("开启调试日志失败: ") });
      }
    }
    updateModelBtn();
  }



  setAddCloudModelHandler(function() {
    location.hash = "#/cloud?add=1";
  });


  document.getElementById("agent-model-btn").addEventListener("click", function(e) {
    e.stopPropagation();
    updateModelDropdown();

    refreshLLMPoolProvider().then(function(changed) {
      if (changed) {
        return refreshProvidersAfterLLMPoolChange().then(function() {
          renderVisionModelSelect();
        });
      }
      return refreshServerProviders().then(function() {
        updateModelDropdown();
        renderVisionModelSelect();
      });
    });

    var skillDd = document.getElementById("agent-skill-dropdown");
    if (skillDd) skillDd.classList.remove("show");
    var decisionDd = document.getElementById("agent-decision-mode-dropdown");
    if (decisionDd) decisionDd.classList.remove("show");
    var reasoningDd = document.getElementById("agent-reasoning-dropdown");
    if (reasoningDd) reasoningDd.classList.remove("show");
    document.getElementById("agent-model-dropdown").classList.toggle("show");
  });
  var closeToolbarDropdowns = function() {
    var dd = document.getElementById("agent-model-dropdown");
    var decisionDd = document.getElementById("agent-decision-mode-dropdown");
    var reasoningDd = document.getElementById("agent-reasoning-dropdown");
    if (dd) dd.classList.remove("show");
    if (decisionDd) decisionDd.classList.remove("show");
    if (reasoningDd) reasoningDd.classList.remove("show");
  };
  document.addEventListener("click", closeToolbarDropdowns);
  S.unlisteners.push(function() {
    document.removeEventListener("click", closeToolbarDropdowns);
  });
  window.addEventListener("focus", refreshLLMPoolOnFocus);
  S.unlisteners.push(function() {
    window.removeEventListener("focus", refreshLLMPoolOnFocus);
  });

  bindDecisionModeEvents();
  bindReasoningSelectorEvents();


  bindSkillSelectorEvents();


  initMcpDialogUI();


  document.getElementById("agent-attach-btn").addEventListener("click", function() {
    var input = document.createElement("input");
    input.type = "file";
    input.multiple = true;

    input.accept = "image/*,.pdf,.txt,.log,.md,.markdown,.json,.csv,.xml,.yaml,.yml,.ini,.conf,.env,.sql,.js,.mjs,.ts,.py,.go,.rs,.java,.c,.h,.cpp,.hpp,.cs,.php,.rb,.sh,.bat,.ps1,.html,.css,.scss";

    input.style.display = "none";
    document.body.appendChild(input);
    var done = false;
    function cleanup() {
      if (done) return;
      done = true;
      document.body.removeChild(input);
    }
    input.onchange = function() {
      var files = input.files;
      if (files && files.length > 0) {
        addPendingFiles(files);
      }
      cleanup();
    };

    input.addEventListener("blur", cleanup);
    input.click();
  });


  var inputArea = document.querySelector(".input-area");
  if (inputArea) {
    inputArea.addEventListener("dragover", function(e) {
      e.preventDefault();
      e.stopPropagation();
      inputArea.classList.add("drag-over");
    });
    inputArea.addEventListener("dragleave", function(e) {
      e.preventDefault();
      e.stopPropagation();
      inputArea.classList.remove("drag-over");
    });
    inputArea.addEventListener("drop", function(e) {
      e.preventDefault();
      e.stopPropagation();
      inputArea.classList.remove("drag-over");
      var dt =  (e).dataTransfer;
      var files = dt && dt.files;
      if (files && files.length > 0) {
        addPendingFiles(files);
      }
    });
  }


  var inputEl = document.getElementById("agent-input");
  inputEl.addEventListener("paste", function(e) {
    var cd = e.clipboardData;
    if (!cd) return;
    var clipItems = cd.items;
    var imageFiles = [];
    for (var i = 0; i < clipItems.length; i++) {
      if (clipItems[i].type.indexOf("image/") === 0) {
        var f = clipItems[i].getAsFile();
        if (f) imageFiles.push(f);
      }
    }
    if (imageFiles.length > 0) {
      e.preventDefault();
      addPendingFiles(imageFiles);
      return;
    }


    var uriList = cd.getData("text/uri-list");
    var paths = parseUriListPaths(uriList);
    if (paths.length === 0) {



      var plain = (cd.getData("text/plain") || "").trim();
      if (plain && looksLikeFilePath(plain)) {

        if (plain.indexOf("\n") >= 0 || plain.indexOf("\r") >= 0) {
          var lines = plain.split(/\r?\n/).map(function(l) { return l.trim(); }).filter(Boolean);


          paths = lines.filter(function(l) { return looksLikeFilePath(l); });
          if (paths.length === 0) paths = [];
        } else {
          paths = [plain];
        }
      }
    }
    if (paths.length === 0 && cd.files && cd.files.length > 0) {

      for (var fi = 0; fi < cd.files.length; fi++) {
        var pf = cd.files[fi];
        if (pf && typeof pf["path"] === "string" && pf["path"]) paths.push(pf["path"]);
      }
    }
    if (paths.length > 0) {
      e.preventDefault();
      addPastedPaths(paths);
      return;
    }






    var hasFileItem = false;
    for (var fi2 = 0; fi2 < clipItems.length; fi2++) {
      if (clipItems[fi2].kind === "file" && clipItems[fi2].type.indexOf("image/") !== 0) {
        hasFileItem = true;
        break;
      }
    }
    if (hasFileItem) e.preventDefault();
    try {
      invoke("read_clipboard_files").then(function(files) {
        if (files && files.length > 0) addPastedPaths(files);
      }).catch(function(err) {


        reportError(err, { prefix: _t("读取剪贴板文件失败: ") });
      });
    } catch (_) {}
  });



  initUndo({ refreshConversation: selectConversation });


  document.getElementById("agent-todos-header").addEventListener("click", function() {
    S.todosCollapsed = !S.todosCollapsed;
    document.getElementById("agent-todos-panel").classList.toggle("collapsed", S.todosCollapsed);
  });


  var input = document.getElementById("agent-input");
  input.addEventListener("keydown", function(e) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  });
  input.addEventListener("input", function() { autoResize(input); });


  document.getElementById("agent-send-btn").addEventListener("click", sendMessage);

  document.getElementById("agent-stop-btn").addEventListener("click", function() { cancelCurrentRun(); });


  bindCompactBtnEvents();


  var msgArea = document.getElementById("agent-msg-area");
  if (msgArea) {
    msgArea.addEventListener("contextmenu", function(e) {
      showCopyPasteMenu(e, null);
    });



    msgArea.addEventListener("mousedown", function(e) {
      if (e.button === 0) beginSelectGuard();
    });



    msgArea.addEventListener("dragstart", function(e) {
      var t =  (e.target);
      if (t && t.tagName === "IMG") return;



      if (t && t.closest && t.closest("a")) { e.preventDefault(); return; }
      var sel = null;
      try { sel = window.getSelection(); } catch (_) {}
      if (sel && !sel.isCollapsed) e.preventDefault();
    });






    msgArea.addEventListener("mouseenter", function() {
      S.manualScrollMode = !isFullyAtBottom(msgArea);
    });





    msgArea.addEventListener("wheel", function(e) {
      if (e.deltaY < 0) S.manualScrollMode = true;
    }, { passive: true });










    msgArea.addEventListener("scroll", function() { onAreaScroll(msgArea); });


    var scrollBottomBtn = document.getElementById("agent-scroll-bottom-btn");
    if (scrollBottomBtn) {
      scrollBottomBtn.addEventListener("click", function() {
        S.manualScrollMode = false;
        scrollChatToBottom(msgArea);
      });
    }
  }


  var endSelGuard = function() { endSelectGuard(); };
  window.addEventListener("mouseup", endSelGuard, true);
  window.addEventListener("blur", endSelGuard);
  S.unlisteners.push(function() {
    window.removeEventListener("mouseup", endSelGuard, true);
    window.removeEventListener("blur", endSelGuard);
  });


  var inputForCtx = document.getElementById("agent-input");
  if (inputForCtx) {
    inputForCtx.addEventListener("contextmenu", function(e) {
      showCopyPasteMenu(e, inputForCtx);
    });
  }



  var agentRoot = document.querySelector(".agent-root");
  if (agentRoot) {
    agentRoot.addEventListener("contextmenu", function(e) {
      e.preventDefault();
    });
  }
}


async function checkProjectInit() {
  if (!S.serverInfo || !S.serverInfo.workspace_id) return;
  try {
    var resp = await api("GET", "/v1/workspaces/" + S.serverInfo.workspace_id + "/project/needs-init");
    if (resp && resp.needs_init) {
      showProjectInitDialog();
    }
  } catch (_) {

  }
}

function showProjectInitDialog() {
  var overlay = document.getElementById("agent-settings-overlay");
  var body = overlay ? overlay.querySelector(".settings-body") : null;
  if (!body) return;


  var initDiv = document.createElement("div");
  initDiv.style.cssText = "background:rgba(var(--c-accent-rgb),0.1);border:1px solid var(--c-accent);border-radius:8px;padding:12px;margin-bottom:16px;";
  initDiv.innerHTML = "<strong>" + icon("settings", 14) + " " + _t("项目初始化") + "</strong><p style='margin-top:4px;font-size:12px;color:var(--c-text-2);'>" + _t("检测到项目需要初始化，建议运行初始化流程以启用完整功能。") + "</p>";
  body.insertBefore(initDiv, body.firstChild);
}





function updateRoundMaxHeight() {
  var wrap = document.querySelector(".msg-area-wrap");
  if (!wrap) return;
  var h = wrap.clientHeight;
  if (h > 0) document.documentElement.style.setProperty("--round-max-h", h + "px");
}
var roundMaxHeightRafId = 0;




var roundMaxHeightObserver = null;
function onResizeUpdateRoundMaxHeight() {

  if (roundMaxHeightRafId) return;
  roundMaxHeightRafId = requestAnimationFrame(function() {
    roundMaxHeightRafId = 0;
    updateRoundMaxHeight();
  });
}





var stallWatchdogTimer = 0;
var stallWatchdogCleanup = null;
function isThrottledWatchdogDrift(drift) {
  if (drift < 5000) return false;
  var rem = drift % 60000;
  return rem <= 2000 || rem >= 58000;
}
function startStallWatchdog() {
  stopStallWatchdog();
  try { log.info("ui.perf", "ui.perf.environment", "WebView environment", { user_agent: navigator.userAgent }); } catch (_) {}
  var last = Date.now();
  function resetBaseline() { last = Date.now(); }
  function onVisibilityChange() { resetBaseline(); }
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("focus", resetBaseline);
  window.addEventListener("blur", resetBaseline);
  stallWatchdogCleanup = function() {
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("focus", resetBaseline);
    window.removeEventListener("blur", resetBaseline);
  };
  stallWatchdogTimer = setInterval(function() {
    var now = Date.now();
    var drift = now - last - 1000;
    last = now;
    if (document.hidden || document.visibilityState !== "visible") return;
    if (typeof document.hasFocus === "function" && !document.hasFocus()) return;
    if (drift > 60000 || isThrottledWatchdogDrift(drift)) return;
    if (drift > 2000) {
      log.warn("ui.perf", "ui.perf.long_task", "UI main thread stalled", { ms: Math.round(drift) });
    }
  }, 1000);
}
function stopStallWatchdog() {
  if (stallWatchdogTimer) { clearInterval(stallWatchdogTimer); stallWatchdogTimer = 0; }
  if (stallWatchdogCleanup) { stallWatchdogCleanup(); stallWatchdogCleanup = null; }
}

export default {
  template,
  mount(root, params) {
    console.log("[agent] mount() params:", params);
    root.innerHTML = template;
    bindEvents();
    updateRoundMaxHeight();
    startStallWatchdog();
    window.addEventListener("resize", onResizeUpdateRoundMaxHeight);


    if (typeof ResizeObserver === "function") {
      var wrapEl = document.querySelector(".msg-area-wrap");
      if (wrapEl) {
        roundMaxHeightObserver = new ResizeObserver(function() { onResizeUpdateRoundMaxHeight(); });
        roundMaxHeightObserver.observe(wrapEl);
      }
    }

    if (typeof listen === "function") {
      listen("agent-server-died", handleServerDied)
        .then(function(u) { S.unlisteners.push(u); })
        .catch(function() {});

      listen("agent-config-restored", handleConfigRestored)
        .then(function(u) { S.unlisteners.push(u); })
        .catch(function() {});
    }




    init().catch(function(e) {
      console.error("[agent] init() 兜底异常（init 内部 catch 未接住）:", e);
      hideInitProgress();
    });
  },
  unmount() {

    window.removeEventListener("resize", onResizeUpdateRoundMaxHeight);
    if (roundMaxHeightObserver) {
      roundMaxHeightObserver.disconnect();
      roundMaxHeightObserver = null;
    }
    if (roundMaxHeightRafId) {
      cancelAnimationFrame(roundMaxHeightRafId);
      roundMaxHeightRafId = 0;
    }
    stopStallWatchdog();
    resetSelectGuard();
    document.documentElement.style.removeProperty("--round-max-h");
    console.log("[agent] unmount() isSending=" + S.isSending + " activeRun=" + JSON.stringify(S.activeRun));

    S.initSeq++;

    hideInitProgress();
    S.pendingFiles = [];

    closeWorkDirDropdown();

    exitManualScrollMode();
    clearSendSafetyTimer();

    if (S.sseListener) { try { S.sseListener(); } catch (_) {} S.sseListener = null; }
    if (S.sseErrorUnlisten) { try { S.sseErrorUnlisten(); } catch (_) {} S.sseErrorUnlisten = null; }

    cancelScheduledLoadTools();

    cancelRunCompleteFallback();

    cancelDiscardFallback();

    if (S.sseReconnectTimer) { clearTimeout(S.sseReconnectTimer); S.sseReconnectTimer = null; }





    S.unlisteners.forEach(function(u) { try { if (typeof u === "function") u(); } catch (_) {} });
    S.unlisteners = [];
  }
};

