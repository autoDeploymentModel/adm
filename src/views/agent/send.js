
import { t as _t, tV } from "../../i18n.js";
import { S, invoke, store } from "./store.js";
import { api } from "./api.js";
import { autoResize, generateRunId } from "./utils.js";
import { log } from "./log.js";
import { friendlyError } from "./error.js";
import { updateSendButton, updateStatusBar, startSendSafetyTimer, clearSendSafetyTimer, showError, showWarning, showInfo, showNotice, reportError, updateContextUsage, clearTodosIncompleteNotice, contextTooLowMessage } from "./ui.js";
import { renderMessages } from "./render.js";
import { newConversation, renderConversationList } from "./session.js";
import { refreshAgentInfo, reloadAgentConfig } from "./model.js";
import { clearPendingFiles } from "./attach.js";
import { clearAttachedSkillsAfterSend } from "./skill_selector.js";
import { splitPdfItems, buildPlans, confirmLargePlans, renderPlanBatch, registerPlans } from "./pdf_batch.js";
import { friendlyPdfError } from "./pdf.js";
import { isCompacting } from "./compact.js";
import { getActiveDecisionMode, decisionRequestPayload } from "./decision_mode.js";









function getModelReadiness() {
  var providerKey = S.settings.agent_default_provider || "local";
  var isLocal = providerKey === "local" || providerKey.indexOf("local:") === 0;

  if (S.agentInfo && S.agentInfo.model && S.agentInfo.model.id === "localModel") isLocal = true;

  if (isLocal) {
    var st = window.__adm_state;
    if (!st || !st.runningModelId) {
      return _t("当前使用本地模型，但没有本地模型在运行。请先到「模型列表」下载并启动一个本地模型，或点击顶部模型名称切换到已配置的云端模型。");
    }
    return null;
  }


  var p = S.providers.find(function(x) { return providerKey === x.key || providerKey.indexOf(x.key + "/") === 0; });
  if (!p) return null;
  if (!p.base_url) {
    return _t("云端模型「") + (p.name || p.key) + _t("」缺少接口地址（Base URL），请到「云端模型」页面修改。");
  }
  if (!p.api_key) {
    return _t("云端模型「") + (p.name || p.key) + _t("」缺少 API Key，请到「云端模型」页面填写。");
  }
  return null;
}



export async function cancelCurrentRun() {
  var activeRun = S.activeRun;
  if (!activeRun || activeRun.sessionId !== S.currentConvId) return;
  try {
    await api("POST", "/v1/workspaces/" + activeRun.workspaceId + "/agent/sessions/" + activeRun.sessionId + "/cancel");
  } catch (e) {
    reportError(e, { prefix: _t("取消失败: ") });
    return;
  }


  var foldTemps = S.messages.filter(function(m) { return m._fold; });
  foldTemps.forEach(function(m) { store.deleteMessage(activeRun.workspaceId, m.id); });


  store.cancelRun(activeRun.workspaceId, activeRun.sessionId);
  updateSendButton();

  updateStatusBar(S.isSending ? "busy" : "ready", null, S.contextUsage.used);
  if (!S.isSending) clearSendSafetyTimer();
  renderMessages();
  renderConversationList();
}


export async function sendMessage() {
  return sendText();
}


export async function sendMessageWithText(text) {
  return sendText(String(text || ""));
}





export async function sendMessageWithFiles(text, files, target) {
  return sendText(String(text || ""), Array.isArray(files) ? files : [], target || null);
}




async function sendText(overrideText, filesOverride, expectedTarget) {
  log.debug("ui.send", "ui.send.state", "sendMessage state", {
    is_sending: S.isSending,
    active_session: S.activeRun ? S.activeRun.sessionId : "",
    queued_session: S.queuedRun ? S.queuedRun.sessionId : "",
  }, { ws: S.serverInfo && S.serverInfo.workspace_id, session: S.currentConvId || undefined });


  if (expectedTarget && (S.currentConvId !== expectedTarget.sessionId ||
      !!(expectedTarget.workspaceId && S.serverInfo && S.serverInfo.workspace_id && S.serverInfo.workspace_id !== expectedTarget.workspaceId))) {
    log.debug("ui.send", "ui.send.aborted", "Programmatic send aborted because target session or workspace changed", { reason: "target_changed" }, { ws: expectedTarget && expectedTarget.workspaceId, session: expectedTarget && expectedTarget.sessionId });
    return { ok: false, reason: "target_changed" };
  }


  var isCurrentQueued = !!(S.queuedRun && S.queuedRun.sessionId === S.currentConvId);
  if (isCurrentQueued && filesOverride == null) {

    try {
      await api("POST", "/v1/workspaces/" + S.queuedRun.workspaceId + "/agent/sessions/" + S.queuedRun.sessionId + "/prompts/clear");
    } catch (e) {
      reportError(e, { prefix: _t("取消排队失败: ") });
      return;
    }
    var cancelWsId = S.queuedRun.workspaceId;
    var cancelSessionId = S.queuedRun.sessionId;
    store.clearQueuedRun(cancelWsId, cancelSessionId);

    if (!S.isSending) {
      clearSendSafetyTimer();
      updateStatusBar("ready", null, S.contextUsage.used);
    }
    updateSendButton();
    renderConversationList();
    return;
  }




  var sendTargetSessionId = expectedTarget ? expectedTarget.sessionId : S.currentConvId;
  if (isCompacting(sendTargetSessionId)) {
    showWarning(_t("正在压缩上下文，请稍候再发送"));
    return { ok: false, reason: "compacting" };
  }





  var decisionMode = filesOverride != null ? "text" : getActiveDecisionMode();
  if (!S.currentConvId) {
    var input =  (document.getElementById("agent-input"));
    var newConvText = (overrideText != null ? String(overrideText) : (input.value || "")).trim();
    if (!newConvText && S.pendingFiles.length === 0) return;
    try { await newConversation(); } catch (_) { return; }
    if (!S.currentConvId) return;
  }





  var workspaceId = S.serverInfo.workspace_id;
  var sessionId = S.currentConvId;
  var foldIn = decisionMode === "text" && !!(S.isSending && S.activeRun && S.activeRun.sessionId === sessionId);
  if (foldIn) log.debug("ui.send", "ui.send.fold", "Current session busy; folding prompt into active run", {}, { ws: workspaceId, session: sessionId });


  var sameSessionRunning = !foldIn && store.hasRun(workspaceId, sessionId);
  var otherRunning = !foldIn && !sameSessionRunning && store.isBusy(workspaceId);

  var input =  (document.getElementById("agent-input"));
  var text = (overrideText != null ? String(overrideText) : input.value).trim();
  if (!text && S.pendingFiles.length === 0) return;




  var ctxLowMsg = contextTooLowMessage();
  if (ctxLowMsg) {
    showError(ctxLowMsg);
    return { ok: false, reason: "context_too_low" };
  }

  var readinessMsg = getModelReadiness();
  if (readinessMsg) {
    showError(readinessMsg);
    return;
  }


  if (S.pendingModelReload && S.serverInfo && S.serverInfo.workspace_id) {
    try {
      await reloadAgentConfig();
      S.pendingModelReload = false;
      refreshAgentInfo();
    } catch (e) {
      console.warn("[agent] 发送前重载 Agent 配置失败:", e);
    }
  }










  var filesToSend = filesOverride != null ? filesOverride.slice() : (overrideText != null ? [] : S.pendingFiles.slice());




  var pdfSplit = splitPdfItems(filesToSend);
  var otherFiles = pdfSplit.others;
  var pdfPlans = [];
  var firstPdfBatch = null;
  if (pdfSplit.pdfs.length > 0 && decisionMode !== "text") {
    showWarning(_t("决策输出暂不支持 PDF 分批处理，请切换为普通对话后重试"));
    return { ok: false, error: "decision_pdf_unsupported" };
  }
  if (pdfSplit.pdfs.length > 0) {
    var otherImages = otherFiles.filter(function(f) { return f.type && f.type.indexOf("image/") === 0; }).length;
    pdfPlans = buildPlans(pdfSplit.pdfs, otherImages);
    if (!(await confirmLargePlans(pdfPlans))) {
      showInfo(_t("已取消 PDF 发送"));
      return { ok: false };
    }

    var convertingEl = showNotice(tV("正在转换 PDF《{name}》…", { name: pdfPlans[0].name }), "info", true);
    try {
      firstPdfBatch = await renderPlanBatch(pdfPlans[0]);
    } catch (e) {
      showError(_t("PDF 转换失败: ") + pdfPlans[0].name + " (" + friendlyPdfError(e) + ")");
      return { ok: false };
    } finally {
      if (convertingEl && convertingEl.parentNode) convertingEl.remove();
    }
    if (firstPdfBatch.items.length === 0) {
      showError(_t("PDF 转换失败: ") + pdfPlans[0].name);
      return { ok: false };
    }
  }

  var attachments = [];
  if (otherFiles.length > 0) {
    for (var i = 0; i < otherFiles.length; i++) {
      var f = otherFiles[i];
      var isImage = f.type && f.type.indexOf("image/") === 0;
      if (isImage) {
        attachments.push({ file_path: f.path || "", file_name: f.name, mime_type: f.type, content: f.base64 });
        continue;
      }
      var realPath = f.path || null;
      if (!realPath) {
        try {
          realPath = await invoke("save_attachment_file", { file_name: f.name, base64_content: f.base64 });
        } catch (e) {
          console.warn("[agent] 附件落盘失败:", e);
          showError(_t("附件保存失败，已取消发送: ") + f.name + " (" + friendlyError(e, { inline: true }) + ")");
          return { ok: false };
        }
      }
      attachments.push({ file_path: realPath, file_name: f.name, mime_type: f.type || "application/octet-stream", content: "" });
    }
  }
  if (firstPdfBatch) {

    firstPdfBatch.items.forEach(function(item) {
      attachments.push({ file_path: "", file_name: item.name, mime_type: item.type, content: item.base64 });
    });
  }


  var runId = foldIn ? null : generateRunId();

  if (runId) {
    if (sameSessionRunning) store.setQueuedRun(workspaceId, sessionId, runId);
    else store.startRun(workspaceId, sessionId, runId);
  }
  updateSendButton();






  var promptText = text || _t("（用户发来附件，请查看并处理）");
  if (firstPdfBatch) {
    promptText += "\n\n" + tV("（本次附带 PDF《{name}》第 1-{b} 页，共 {total} 页；其余页面将自动分批发送）", {
      name: pdfPlans[0].name, b: firstPdfBatch.lastPage, total: firstPdfBatch.totalPages,
    });
    if (pdfPlans.length > 1) {
      promptText += "\n" + tV("（另有 {n} 份 PDF 将随后分批发送）", { n: pdfPlans.length - 1 });
    }
  }
  var tempId = "temp-user-" + Date.now();
  store.appendMessage(workspaceId, { id: tempId, role: "user", content: promptText, _temp: true, _fold: foldIn || undefined, _sessionId: sessionId, _attachments: filesToSend.length > 0 ? filesToSend.map(function(f) { return f.name; }) : null });
  renderMessages();
  if (overrideText == null) {
    input.value = "";
    autoResize(input);
    clearPendingFiles();
  }


  if (!foldIn) updateStatusBar("busy", null, S.contextUsage.used);

  try {




    var body = {
      session_id: sessionId,
      prompt: promptText,
    };


    var decisionPayload = decisionRequestPayload(decisionMode);
    if (decisionPayload) body.decision = decisionPayload;

    if (!foldIn) body.run_id = runId;
    if (attachments.length > 0) body.attachments = attachments;
      var sendTrace = { ws: workspaceId, session: sessionId, run: runId || S.activeRun && S.activeRun.runId };
      log.info("ui.send", "ui.send", "User prompt submitted", { attachments: attachments.length, prompt_bytes: new TextEncoder().encode(body.prompt || "").length }, sendTrace);
      try {        await api("POST", "/v1/workspaces/" + workspaceId + "/agent", body);
      } catch (sendErr) {
        log.error("ui.send", "ui.send.error", "Prompt submission failed", { error_code: "ipc_error", error: String(sendErr) }, sendTrace);


      if (String(sendErr).indexOf("agent coordinator not initialized") < 0) throw sendErr;
      console.warn("[agent] coordinator 未初始化，尝试 /agent/init 后重发");
      await api("POST", "/v1/workspaces/" + workspaceId + "/agent/init");
      await api("POST", "/v1/workspaces/" + workspaceId + "/agent", body);
    }
    log.debug("ui.send", "ui.send.dispatched", "Prompt dispatched", { folded: !!foldIn }, sendTrace);
    clearTodosIncompleteNotice();


    if (!foldIn) {
      store.setRunStats(workspaceId, {
        sessionId: sessionId,
        prompt: promptText,
        decisionMode: decisionMode,
        toolCalls: 0,
        sideEffectCalls: 0,
        sideEffectSuccess: 0,
        seenMsgIds: {},
        startedAt: Date.now(),
      });
    } else {
      showInfo(_t("消息已发送，将在当前对话的下一步插入并继续处理"));
    }

    if (otherRunning) {
      showInfo(tV("已在同目录并行运行（本工作区当前 {n} 个会话同时工作）。注意多个会话修改同一文件时可能相互覆盖", { n: store.runningCount(workspaceId) }));
      renderConversationList();
    } else if (sameSessionRunning) {
      showInfo(_t("当前会话正在运行，本条消息已排队，将在本轮结束后自动执行"));
      renderConversationList();
    }
    startSendSafetyTimer();
    updateContextUsage();

    clearAttachedSkillsAfterSend();

    if (pdfPlans.length > 0) {
      registerPlans(pdfPlans, sessionId, workspaceId, foldIn ? null : runId);
    }
    return { ok: true, runId: foldIn ? null : runId, sessionId: sessionId };
  } catch (e) {
    if (foldIn) {

      store.deleteMessage(workspaceId, tempId);
      renderMessages();
      showError(friendlyError(e, { prefix: "消息发送失败（未影响当前运行）: " }));
    } else if (sameSessionRunning) {

      store.clearQueuedRun(workspaceId, sessionId);
      updateSendButton();
      renderConversationList();
    } else {

      store.cancelRun(workspaceId, sessionId);
      updateSendButton();
      if (!S.isSending) {
        clearSendSafetyTimer();
        updateStatusBar("ready", null, S.contextUsage.used);
      }
      renderConversationList();
    }
    if (!foldIn) {
      store.appendMessage(workspaceId, { role: "error", content: friendlyError(e, { prefix: "发送失败: " }), type: "error" });
      renderMessages();
    }
  }
  return { ok: false };
}
