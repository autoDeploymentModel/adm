
import { t as _t } from "../../i18n.js";
import { S, invoke, listen, store } from "./store.js";
import { api } from "./api.js";
import { getErrorMessage, classifyError, friendlyError, ERROR_STEP_CAP, ERROR_NO_PROGRESS_GUARD, ERROR_REPETITION_GUARD, ERROR_JOB_WAIT_GUARD, ERROR_CANCEL } from "./error.js";
import { MIN_CONTEXT_WINDOW } from "./utils.js";
import { updateSendButton, updateStatusBar, startSendSafetyTimer, clearSendSafetyTimer, showError, showWarning, showInfo, showNotice, reportError, updateContextUsage, showTodosIncompleteNotice, clearTodosIncompleteNotice } from "./ui.js";
import { renderMessages, renderTodos, scheduleRenderMessages } from "./render.js";
import { loadConversations, refreshMessages, refreshConversationMeta, renderConversationList, selectConversation, syncWxFollowSession } from "./session.js";
import { ensureRoundLoaded } from "./rounds.js";
import { handlePermissionRequest, resetPermissionState } from "./permission.js";
import { loadTools } from "./tools.js";
import { onLspStateEvent } from "./lsp_fix.js";
import { refreshAgentInfo, reloadAgentConfig } from "./model.js";
import { log } from "./log.js";
import { onSessionUpdated } from "./compact.js";
import { onRunComplete as onPdfBatchRunComplete, reconcilePdfBatching } from "./pdf_batch.js";
import { parseDecisionResult, updateDecisionModeUI } from "./decision_mode.js";







var MSG_MISMATCH_LOG_EVERY = 200;
var mismatchDropCounts = {};
function tickMismatchDrop(key) {
  if (Object.keys(mismatchDropCounts).length > 200) mismatchDropCounts = {};
  var n = (mismatchDropCounts[key] = (mismatchDropCounts[key] || 0) + 1);
  return n === 1 || n % MSG_MISMATCH_LOG_EVERY === 0;
}

function sseTrace(wsId, sessionId, runId) {
  var tr = {};
  if (wsId) tr.ws = wsId;
  if (sessionId) tr.session = sessionId;
  if (runId) tr.run = runId;
  return tr;
}

var lastLspEventLogTs = 0;






var RUN_COMPLETE_FALLBACK_DELAY_MS = 15000;
var RUN_COMPLETE_FALLBACK_MAX_TRIES = 4;
var runCompleteFallbackTimer = null;
var runCompleteFallbackTries = 0;


var suppressedGuardNotices = {};
function rememberSuppressedGuardNotice(sessionId, runId, err) {
  if (!sessionId) return;
  suppressedGuardNotices[sessionId] = { runId: runId || "", err: err };
  if (Object.keys(suppressedGuardNotices).length > 20) suppressedGuardNotices = {};
}
function takeSuppressedGuardNotice(sessionId, runId) {
  var n = sessionId && suppressedGuardNotices[sessionId];
  if (!n) return null;
  if (runId && n.runId && n.runId !== runId) return null;
  delete suppressedGuardNotices[sessionId];
  return n.err;
}

function clearRunCompleteFallback() {
  if (runCompleteFallbackTimer) { clearTimeout(runCompleteFallbackTimer); runCompleteFallbackTimer = null; }
}

export function cancelRunCompleteFallback() { clearRunCompleteFallback(); }

function messageDecisionText(message) {
  if (!message) return "";
  if (message.content) return String(message.content);
  if (!Array.isArray(message.parts)) return "";
  return message.parts.filter(function(part) { return part && part.type === "text" && part.data; }).map(function(part) {
    return String(part.data.text || "");
  }).join("\n");
}

function hasCompletedDecisionResult(messages) {


  var start = -1;
  for (var i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      start = i;
      break;
    }
  }
  if (start < 0) return false;
  for (var j = start + 1; j < messages.length; j++) {
    var m = messages[j];
    if (m.role !== "assistant") continue;

    if (Array.isArray(m.parts) && m.parts.some(function(p) { return p && p.type === "decision"; })) return true;
    if (parseDecisionResult(messageDecisionText(m))) return true;
  }
  return false;
}

function verifyDecisionRun(sessionId, mode) {
  if (!S.currentConvId) return;
  if (!mode || mode === "text") return;
  var sameSession = sessionId === S.currentConvId;
  refreshMessages({ ensureLast: true }).then(function() {
    if (sameSession && S.currentConvId === sessionId && !hasCompletedDecisionResult(S.messages)) {
      showWarning(_t("模型未返回有效的 Choice / Bool / Score 决策结果，请重试或切换普通对话"));
    }
  });
}

function runCompleteGapReason(sessionId, actualData, prevRunStats) {
  if (!sessionId || sessionId !== S.currentConvId) return "";
  var messageId = actualData && actualData.message_id;
  if (messageId && !S.messages.some(function(m) { return m && m.id === messageId; })) {
    return "missing_message";
  }
  if (prevRunStats && prevRunStats.sessionId === sessionId) {
    var seen = prevRunStats.seenMsgIds || {};
    if (Object.keys(seen).length === 0) return "no_messages_seen";
  }
  return "";
}

function refreshMessagesOnGap(sessionId, actualData, prevRunStats) {
  var reason = runCompleteGapReason(sessionId, actualData, prevRunStats);
  if (!reason) return;
  log.debug("ui.sse", "ui.sse.gap_refresh", "Refreshing messages after SSE gap", { reason: reason }, sseTrace(S.activeWsId, sessionId, actualData && actualData.run_id));
  refreshMessages({ ensureLast: true });
}




function armRunCompleteFallback(wsId, sessionId, runId) {
  if (!sessionId || sessionId.indexOf("$$") !== -1) return;
  if (!S.isSending || !S.activeRun || S.activeRun.sessionId !== sessionId) return;
  clearRunCompleteFallback();
  runCompleteFallbackTries = 0;
  log.debug("ui.sse", "ui.sse.fallback_arm", "run_complete fallback armed", {}, sseTrace(wsId, sessionId, runId));
  scheduleRunCompleteFallbackCheck(wsId, sessionId, runId);
}

function scheduleRunCompleteFallbackCheck(wsId, sessionId, runId) {
  runCompleteFallbackTimer = setTimeout(async function() {
    runCompleteFallbackTimer = null;
    var currentRun = S.activeRun;
    if (!S.isSending || !currentRun || currentRun.sessionId !== sessionId) return;
    var sess = null;
    try {


      sess = await api("GET", "/v1/workspaces/" + wsId + "/sessions/" + sessionId);
    } catch (_) {

      runCompleteFallbackTries++;
      if (runCompleteFallbackTries >= RUN_COMPLETE_FALLBACK_MAX_TRIES) {
        log.warn("ui.sse", "ui.sse.fallback_retry_exhausted", "run_complete fallback query retries exhausted; waiting for safety timer", { attempts: runCompleteFallbackTries }, sseTrace(wsId, sessionId, runId));
        return;
      }
      scheduleRunCompleteFallbackCheck(wsId, sessionId, runId);
      return;
    }
    if (sess && sess.is_busy) {

      runCompleteFallbackTries = 0;
      scheduleRunCompleteFallbackCheck(wsId, sessionId, runId);
      return;
    }
    if (!S.isSending || !S.activeRun || S.activeRun.sessionId !== sessionId) return;
    log.warn("ui.sse", "ui.sse.fallback_finish", "run_complete missing and server is idle; finishing run locally", { attempts: runCompleteFallbackTries }, sseTrace(wsId, sessionId, runId));
    var fallbackDecisionMode = S.runStats && S.runStats.sessionId === sessionId ? S.runStats.decisionMode : null;
    store.completeRun(wsId, sessionId);


    var guardErr = takeSuppressedGuardNotice(sessionId, runId);
    if (guardErr) showNotice(friendlyError(guardErr), "warn", true);

    reconcilePdfBatching();
    updateSendButton();

    if (!S.isSending) updateStatusBar("ready", null, S.contextUsage.used);

    refreshConversationMeta(sessionId);
    if (S.currentConvId === sessionId) {
      if (fallbackDecisionMode && fallbackDecisionMode !== "text") verifyDecisionRun(sessionId, fallbackDecisionMode);
      else refreshMessages({ ensureLast: true });
    } else {
      refreshMessages({ ensureLast: true });
    }
    refreshAgentInfo();
  }, RUN_COMPLETE_FALLBACK_DELAY_MS);
}





var TOOLS_REFRESH_THROTTLE_MS = 1000;
var toolsRefreshLast = 0;
var toolsRefreshPending = false;
var toolsRefreshTimer = null;

function scheduleLoadTools() {
  var now = Date.now();
  if (now - toolsRefreshLast >= TOOLS_REFRESH_THROTTLE_MS) {
    toolsRefreshLast = now;
    toolsRefreshPending = false;
    clearTimeout(toolsRefreshTimer);
    toolsRefreshTimer = null;
    loadTools();
  } else {
    toolsRefreshPending = true;
    if (!toolsRefreshTimer) {
      toolsRefreshTimer = setTimeout(function() {
        toolsRefreshTimer = null;
        if (toolsRefreshPending) {
          toolsRefreshPending = false;
          toolsRefreshLast = Date.now();
          loadTools();
        }
      }, TOOLS_REFRESH_THROTTLE_MS - (now - toolsRefreshLast));
    }
  }
}


export function cancelScheduledLoadTools() {
  if (toolsRefreshTimer) { clearTimeout(toolsRefreshTimer); toolsRefreshTimer = null; }
  toolsRefreshPending = false;
}

function onSSEEventReceived(event) {
  var payload = event.payload;
  var eventWsId = payload && payload.workspace_id;
  var rawData0 = payload.data || payload;
  var evType0 = rawData0.type || payload.type || "";
  var sseInner = (rawData0.payload || {}).payload || {};
  var eventTrace = { ws: eventWsId, session: sseInner.session_id, run: sseInner.run_id };
  var skipLog = false;
  if (evType0 === "lsp_event") {
    skipLog = Date.now() - lastLspEventLogTs < 5000;
    if (!skipLog) lastLspEventLogTs = Date.now();
  }
  var logSseEvent = evType0 && evType0 !== "message" && evType0 !== "message_delta" && evType0 !== "agent_event" && evType0 !== "file";
  if (!skipLog && logSseEvent) {
    log.debug("ui.sse", "ui.sse.event", "SSE event received", { type: evType0, bytes: JSON.stringify(rawData0).length }, eventTrace);
  }
  if (evType0 === "run_complete") {
    var doneInner = (rawData0.payload || {}).payload || {};
    var runCancelled = !!(doneInner.cancelled || (doneInner.error && classifyError(doneInner.error) === ERROR_CANCEL));
    var runErrorCode = "";
    if (runCancelled) runErrorCode = "cancelled";
    else if (doneInner.error) runErrorCode = classifyError(doneInner.error);
    log.info("ui.run", "ui.run_complete", "Agent run completed", { ok: !runCancelled && !doneInner.error, error_code: runErrorCode, incomplete_todos: doneInner.incomplete_todos || 0 }, { ws: eventWsId, session: doneInner.session_id, run: doneInner.run_id });
  }








  var prevRunStats = S.runStats;
  var prevCurrentConvId = S.currentConvId;
  var prevRuns = (S.runs || []).slice();
  var storeRes = store.handleSSEEvent(eventWsId, payload);


  if (eventWsId !== S.activeWsId) {
    notifyBackgroundRunError(payload, eventWsId);



    notifyBackgroundCompactFinished(payload);


    if (evType0 === "permission_request") {
      handlePermissionRequest(normalizeSSEPayload(payload).actualData, eventWsId);
    }
  }


  if (eventWsId === S.activeWsId) {
    handleSSEEvent(payload, {
      prevRunStats: prevRunStats,
      prevCurrentConvId: prevCurrentConvId,
      prevRuns: prevRuns,
      storeRes: storeRes,
    });
  }
}

function notifyBackgroundRunError(payload, eventWsId) {
  var bgRaw = payload.data || payload;
  var bgType = bgRaw.type || payload.type || "";
  if (bgType !== "run_complete") return;
  var bgInner = (bgRaw.payload || {}).payload || bgRaw.payload || {};
  if (!bgInner.error) return;


  if (classifyError(bgInner.error) === ERROR_STEP_CAP) {
    appendErrorBubble(bgInner.error, { prefix: _t("后台工作区步数触顶: "), wsId: eventWsId, sessionId: bgInner.session_id });
  } else if (bgInner.cancelled || classifyError(bgInner.error) === ERROR_CANCEL) {

    console.log("[agent] 后台工作区运行取消，跳过错误气泡:", bgInner.session_id || "");
  } else if (classifyError(bgInner.error) === ERROR_NO_PROGRESS_GUARD ||
    classifyError(bgInner.error) === ERROR_REPETITION_GUARD ||
    classifyError(bgInner.error) === ERROR_JOB_WAIT_GUARD) {

    appendErrorBubble(bgInner.error, { prefix: _t("后台工作区已暂停: "), wsId: eventWsId, sessionId: bgInner.session_id });
  } else {
    appendErrorBubble(bgInner.error, { prefix: _t("后台工作区运行出错: "), wsId: eventWsId, sessionId: bgInner.session_id });
  }
}



function notifyBackgroundCompactFinished(payload) {
  var ev = normalizeSSEPayload(payload);
  if (ev.eventType !== "session" || ev.innerType !== "updated") return;
  onSessionUpdated(ev.actualData);
}

export async function setupSSEListener() {
  console.log("[agent] setupSSEListener() workspace:", S.serverInfo ? S.serverInfo.workspace_id : "unknown");
  clearRunCompleteFallback();
  if (S.sseListener) { try { S.sseListener(); } catch (_) {} S.sseListener = null; }
  if (typeof listen !== "function") { console.warn("[agent] listen 不是函数"); return; }


  try {
    await invoke("agent_subscribe_events", {
      workspaceId: S.serverInfo.workspace_id,
      clientId: S.clientId
    });
    console.log("[agent] agent_subscribe_events 完成");
  } catch (e) {
    console.warn("[agent] agent_subscribe_events 失败:", e);
  }

  try {


    S.sseListener = await listen("agent-sse-event", function(event) {
      try {
        onSSEEventReceived(event);
      } catch (e) {
        reportError(e, { prefix: _t("SSE 事件转发失败: ") });
      }
    });


    if (S.sseErrorUnlisten) { try { S.sseErrorUnlisten(); } catch (_) {} S.sseErrorUnlisten = null; }
    S.sseErrorUnlisten = await listen("agent-sse-error", function() {
      reconnectSSE();
    });
  } catch (_) {}
}


function reconnectSSE() {
  if (S.sseReconnectTimer) return;

  clearSendSafetyTimer();
  updateStatusBar("error", null, S.contextUsage.used);
  showError(_t("SSE 连接断开，3 秒后重连..."));
  S.sseReconnectTimer = setTimeout(async function() {
    S.sseReconnectTimer = null;
    try {


      if (!S.serverInfo || !S.serverInfo.workspace_id) {
        console.warn("[agent] 重连中止：serverInfo/workspace_id 缺失，状态退回就绪");
        store.cancelRun(store.activeWsId);
        clearSendSafetyTimer();
        updateStatusBar("ready", null, S.contextUsage.used);
        return;
      }

      await setupSSEListener();

      await loadConversations();

      if (S.currentConvId) {
        var reconnectRunning = !!(S.activeRun && S.activeRun.sessionId === S.currentConvId) ||
          !!(S.queuedRun && S.queuedRun.sessionId === S.currentConvId);
        await refreshMessages({ ensureLast: reconnectRunning });

        var reconnectedConv = await api("GET", "/v1/workspaces/" + S.serverInfo.workspace_id + "/sessions/" + S.currentConvId);
        store.setCurrentConv(store.activeWsId, reconnectedConv);
        renderTodos(S.currentConv.todos);
      }
      if (S.isSending && S.activeRun) startSendSafetyTimer();
      updateStatusBar(S.isSending ? "busy" : "ready", null, S.contextUsage.used);
    } catch (e) {
      reportError(e, { prefix: _t("重连失败: ") });
    }
  }, 3000);
}









var lastErrorBubble = null;

function appendErrorBubble(err, opts) {
  opts = opts || {};
  var wsId = opts.wsId || S.serverInfo.workspace_id;
  var sid = opts.sessionId || S.currentConvId;
  var base = getErrorMessage(err);
  if (!base) return;
  var text = friendlyError(err, { prefix: opts.prefix, hint: opts.hint });
  if (!text) return;
  var now = Date.now();


  if (lastErrorBubble && lastErrorBubble.wsId === wsId && lastErrorBubble.sid === sid && lastErrorBubble.base === base && now - lastErrorBubble.ts < 3000) return;
  lastErrorBubble = { wsId: wsId, sid: sid, base: base, ts: now };
  store.appendMessage(wsId, {
    id: "local-error-" + now,
    role: "error",
    content: text,
    _temp: true,
    _error: true,
    _sessionId: sid,
  });

  if (wsId === S.activeWsId) renderMessages();
}


function showStepCapDialog(sessionId) {
  if (!sessionId) return;
  showInfo(_t("模型已用完本轮预算，您可手动发送“继续”让它继续干活，或先查看中间结果再决定"));
}

function normalizeSSEPayload(payload) {


  var rawData = payload.data || payload;
  var eventType = rawData.type || payload.type || "";
  var eventPayload = rawData.payload || {};
  var innerType = eventPayload.type || "";
  var actualData = eventPayload.payload || eventPayload || {};
  return { eventType: eventType, innerType: innerType, actualData: actualData };
}

function handleSSEEvent(payload, ctx) {
  ctx = ctx || {};
  if (!payload) return;
  console.log("[agent] SSE 事件:", payload.type || payload?.data?.type, "数据:", JSON.stringify(payload).substring(0, 150));
  var ev = normalizeSSEPayload(payload);
  var handler = sseEventHandlers.get(ev.eventType) || onUnknownSSEEvent;
  try {
    handler(ev, ctx);
  } catch (e) {
    reportError(e, { prefix: _t("SSE 事件处理失败: ") + (ev.eventType || "unknown") });
  }
}

function onMessageSSEEvent(ev) {
  var innerType = ev.innerType;
  var actualData = ev.actualData;

  if (S.isSending && S.activeRun && (!actualData.session_id || actualData.session_id === S.activeRun.sessionId)) {
    startSendSafetyTimer();
  }

  if (S.queuedRun && actualData.session_id && actualData.session_id === S.queuedRun.sessionId) {
    console.log("[agent] 排队轮次开始产出，接管运行:", actualData.session_id);
    store.promoteQueuedRun(S.queuedRun.workspaceId, S.queuedRun.sessionId);
    renderConversationList();
  }

  if (!S.currentConvId && actualData.session_id) {
    selectConversation(actualData.session_id);
    return;
  }

  if (actualData.session_id && actualData.session_id !== S.currentConvId) {
    var mismatchKey = actualData.session_id + " vs " + S.currentConvId;
    if (tickMismatchDrop(mismatchKey)) {
      log.debug("ui.sse", "ui.sse.mismatch_drop", "Message dropped for non-current session", {
        source_session: actualData.session_id,
        current_session: S.currentConvId,
        action: innerType,
        role: actualData.role || "",
        dropped: mismatchDropCounts[mismatchKey] || 1,
      }, sseTrace(S.activeWsId, actualData.session_id, ""));
    }
    return;
  }
  handleMessageSSEEvent(innerType, actualData);
}

function onSessionSSEEvent(ev, ctx) {
  handleSessionSSEEvent(ev.innerType, ev.actualData, ctx);
}

function onRunCompleteSSEEvent(ev, ctx) {
  var actualData = ev.actualData;
  if (isChildAgentRunComplete(actualData)) return;


  var completedRun = findCompletedRun(ctx, actualData);
  var sid = (completedRun && completedRun.sessionId) || actualData.session_id || "";
  var belongsToCurrent = completedRun
    ? completedRun.sessionId === S.currentConvId
    : (!sid || sid === S.currentConvId);


  if (ctx.storeRes && ctx.storeRes.ignored) {
    console.log("[agent] 忽略迟到的 run_complete:", actualData.run_id || sid);
    return;
  }

  takeSuppressedGuardNotice(sid, actualData.run_id || "");



  if (belongsToCurrent) clearRunCompleteFallback();
  if (!belongsToCurrent) {


    console.log("[agent] 其它会话运行完成，仅刷新列表: session=" + (sid || "").slice(0, 8));
    onPdfBatchRunComplete(sid, classifyRunComplete(actualData, false).kind, actualData.run_id || "", false);
    renderConversationList();

    refreshConversationMeta(sid);
    updateSendButton();

    if (!S.isSending) {
      clearSendSafetyTimer();
      updateStatusBar("ready", null, S.contextUsage.used);
    }
    maybeReloadPendingModel();
    return;
  }

  var tookOverQueued = !!(ctx.storeRes && ctx.storeRes.tookOver);
  if (tookOverQueued) {
    console.log("[agent] 本轮完成，同会话排队轮次接管: " + sid);
  }


  if (tookOverQueued) startSendSafetyTimer();
  else clearSendSafetyTimer();
  updateSendButton();
  console.log("[agent] run_complete 收尾发送态: run_id=" + (actualData.run_id || "") + " session=" + (actualData.session_id || "") + " error=" + getErrorMessage(actualData.error) + " cancelled=" + !!actualData.cancelled);


  if (actualData && actualData.error) {
    console.warn("[agent] run_complete 携带错误:", JSON.stringify(actualData));
  }
  var action = classifyRunComplete(actualData, tookOverQueued);


  onPdfBatchRunComplete(sid, action.kind, actualData.run_id || "", tookOverQueued);
  if (action.kind === "step_cap") {

    setReadyIfIdle();
    showStepCapDialog(sid);
  } else if (action.kind === "cancelled") {


    showError(_t("本轮对话已取消"));

    if (action.status === "ready") setReadyIfIdle();
  } else if (action.kind === "no_progress_guard" || action.kind === "repetition_guard" || action.kind === "job_wait_guard") {


    setReadyIfIdle();
    showNotice(friendlyError(actualData.error), "warn", true);
  } else if (action.kind === "error") {
    var ctxHint = (S.contextUsage.max > 0 && S.contextUsage.used >= S.contextUsage.max * 0.9)
      ? _t("（上下文已接近上限 ") + S.contextUsage.used + "/" + S.contextUsage.max + _t("，建议新建会话继续）") : "";


    appendErrorBubble(actualData.error, { prefix: _t("本轮对话中断: "), hint: ctxHint });
    updateStatusBar("error", null, S.contextUsage.used);
  } else if (action.kind === "empty_output") {



    console.warn("[agent] run_complete empty_output:", JSON.stringify(actualData));
    showNotice(emptyOutputHint(), "warn", true);
    updateStatusBar("error", null, S.contextUsage.used);
  } else if (action.status === "ready") {


    setReadyIfIdle();
  }




  if (action.kind === "ok" && actualData && actualData.incomplete_todos > 0) {
    console.warn("[agent] run_complete 任务清单仍有未完成项: " + actualData.incomplete_todos);
    showTodosIncompleteNotice(actualData.incomplete_todos);
  } else {
    clearTodosIncompleteNotice();
  }
  maybeReloadPendingModel();


  refreshConversationMeta(sid || (S.currentConvId || ""));
  if (S.currentConvId) {
    var completedStats = ctx.prevRunStats;
    var completedDecisionSession = sid || (completedStats && completedStats.sessionId) || "";
    var completedDecisionMode = completedStats && completedStats.sessionId === completedDecisionSession ? completedStats.decisionMode : null;
    if (action.kind !== "ok") {
      refreshMessages({ ensureLast: true });
    } else if (completedDecisionMode && completedDecisionMode !== "text") {
      verifyDecisionRun(completedDecisionSession, completedDecisionMode);
    } else {
      refreshMessagesOnGap(completedDecisionSession, actualData, completedStats);
    }
  }
}



function setReadyIfIdle() {
  if (!S.isSending) updateStatusBar("ready", null, S.contextUsage.used);
}




function maybeReloadPendingModel() {
  if (S.pendingModelReload && !S.isSending) {
    S.pendingModelReload = false;
    reloadAgentConfig()
      .then(function() { refreshAgentInfo(); })
      .catch(function() { S.pendingModelReload = true; });
    return;
  }

  refreshAgentInfo();
}



function findCompletedRun(ctx, actualData) {
  var prev = (ctx && ctx.prevRuns) || [];
  var sid = actualData.session_id || "";
  var i;
  if (sid) {
    for (i = 0; i < prev.length; i++) {
      if (prev[i].sessionId === sid && !prev[i].queued) return prev[i];
    }
    for (i = 0; i < prev.length; i++) {
      if (prev[i].sessionId === sid) return prev[i];
    }
  }
  if (actualData.run_id) {
    for (i = 0; i < prev.length; i++) {
      if (prev[i].runId === actualData.run_id) return prev[i];
    }
  }
  return null;
}





var EMPTY_OUTPUT_MIN_CTX = MIN_CONTEXT_WINDOW;


function emptyOutputHint() {
  var max = S.contextUsage.max || 0;
  var providerKey = S.settings.agent_default_provider || "local";
  var isLocal = providerKey === "local" || providerKey.indexOf("local:") === 0;

  if (S.agentInfo && S.agentInfo.model && S.agentInfo.model.id === "localModel") isLocal = true;
  if (isLocal && max > 0 && max < EMPTY_OUTPUT_MIN_CTX) {
    return _t("模型未产生有效输出，本轮已结束：当前本地模型上下文只有 ") + max +
      _t("，最低要求 128K。请到「设置 → 模型启动参数」把上下文大小（-c）调到 128K 或以上，重启模型后重试");
  }
  return _t("模型未产生有效输出，本轮已结束：输出可能全部消耗在思考中。请到「设置 → 模型启动参数」把思考模式（--reasoning）设为 off，或新建会话后重试");
}


function classifyRunComplete(actualData, tookOverQueued) {
  var ad = actualData || {};
  if (ad.error) {
    if (ad.cancelled || classifyError(ad.error) === ERROR_CANCEL) {
      return { kind: "cancelled", status: tookOverQueued ? "none" : "ready" };
    }
    if (classifyError(ad.error) === ERROR_STEP_CAP) {
      return { kind: "step_cap", status: "ready" };
    }
    if (classifyError(ad.error) === ERROR_NO_PROGRESS_GUARD) {
      return { kind: "no_progress_guard", status: "ready" };
    }
    if (classifyError(ad.error) === ERROR_REPETITION_GUARD) {
      return { kind: "repetition_guard", status: "ready" };
    }
    if (classifyError(ad.error) === ERROR_JOB_WAIT_GUARD) {
      return { kind: "job_wait_guard", status: "ready" };
    }
    return { kind: "error", status: "error" };
  }
  if (ad.empty_output) {
    return { kind: "empty_output", status: "error" };
  }
  if (ad.cancelled) {
    return { kind: "cancelled", status: tookOverQueued ? "none" : "ready" };
  }
  return { kind: "ok", status: tookOverQueued ? "none" : "ready" };
}





function isChildAgentRunComplete(actualData) {
  if (typeof actualData.session_id === "string" && actualData.session_id.indexOf("$$") !== -1) {
    console.log("[agent] 忽略子 Agent 的 run_complete:", actualData.session_id);
    return true;
  }
  return false;
}

function onPermissionRequestSSEEvent(ev) {

  handlePermissionRequest(ev.actualData);
}

function onPermissionNotificationSSEEvent() {

}

function onConfigChangedSSEEvent() {

}








var DISCARD_NOTICE_TEXT = {
  discard_reasoning_overrun: "模型思考量超出本轮上限，已丢弃该段思考并重新生成",
  discard_reasoning_timeout: "模型思考超过 300 秒仍无输出，已丢弃该段思考并重新生成",
  discard_stream_interrupted: "生成流被中断，已丢弃该段内容并重试",
  discard_repetition: "检测到模型重复输出相同内容，已丢弃该段并尝试纠正",
};

var lastDiscardNoticeAt = 0;

var discardFallbackTimer = null;

function onAgentEventSSEEvent(ev) {
  var actualData = ev.actualData;


  if (actualData && actualData.type === "agent_finished") {
    armRunCompleteFallback((S.activeRun && S.activeRun.workspaceId) || S.activeWsId, actualData.session_id || "", actualData.run_id || "");
  }
  if (actualData && actualData.error) {
    var agentErrCls = classifyError(actualData.error);
    if (agentErrCls === ERROR_STEP_CAP) {


      return;
    }
    if (agentErrCls === ERROR_NO_PROGRESS_GUARD || agentErrCls === ERROR_REPETITION_GUARD ||
      agentErrCls === ERROR_JOB_WAIT_GUARD) {

      if (S.isSending && S.activeRun && S.activeRun.sessionId === actualData.session_id) {
        rememberSuppressedGuardNotice(actualData.session_id, actualData.run_id, actualData.error);
      }
      return;
    }
    console.warn("[agent] agent_event 错误:", JSON.stringify(actualData).substring(0, 500));
    appendErrorBubble(actualData.error, { prefix: _t("Agent 错误: ") });
  } else if (actualData && actualData.type === "thinking" && actualData.progress) {

    if (!actualData.session_id || actualData.session_id === S.currentConvId) {
      log.debug("ui.agent", "ui.agent.thinking", "Agent progress notice", { progress: actualData.progress }, { ws: S.activeWsId, session: actualData.session_id || S.currentConvId, run: actualData.run_id });
      var discardText = Object.prototype.hasOwnProperty.call(DISCARD_NOTICE_TEXT, actualData.progress)
        ? DISCARD_NOTICE_TEXT[actualData.progress]
        : "";
      if (discardText) {

        lastDiscardNoticeAt = Date.now();
        showInfo(_t(discardText));
      } else {
        showInfo(actualData.progress);
      }
    }
  }
}

function onFileSSEEvent() {

}

function onToolStatusSSEEvent(ev) {


  if (ev.eventType === "lsp_event") {
    var d = ev.actualData || {};
    if (d.type === "diagnostics_changed") return;
    if (d.type === "state_changed") onLspStateEvent(d.name, d.state, d.error, d.error_type, d.reason, d.fix, d.guide);
  }
  scheduleLoadTools();
}

function onUnknownSSEEvent(ev) {
  log.warn("ui.sse", "ui.sse.unknown_event", "Unknown SSE event type", { type: ev.eventType || "", inner_type: ev.innerType || "" }, { ws: S.activeWsId });
}


var deltaRefreshTimer = null;

function scheduleDeltaRefresh() {
  if (deltaRefreshTimer) return;
  deltaRefreshTimer = setTimeout(function() {
    deltaRefreshTimer = null;
    refreshMessages();
  }, 120);
}

function onMessageDeltaSSEEvent(ev, ctx) {
  var delta = ev.actualData || {};
  var res = (ctx && ctx.storeRes) || { status: "ignored" };
  if (res.status === "missing") {
    if (delta.session_id && delta.session_id === S.currentConvId) {
      var wsId = S.serverInfo && S.serverInfo.workspace_id;
      if (wsId && store.isRoundMode(wsId) && store.getRoundConvId(wsId) === delta.session_id) {
        var lastMeta = store.getLastRoundMeta(wsId);
        if (lastMeta) {
          var lastState = store.getRoundState(wsId, lastMeta.key);
          if (!lastState || !lastState.loaded) {
            ensureRoundLoaded(lastMeta.key).then(function() { scheduleRenderMessages(); });
            scheduleRenderMessages();
            return;
          }
        }
      }
      scheduleDeltaRefresh();
    }
    return;
  }
  if (res.status !== "applied") {
    if (!S.currentConvId && delta.session_id) {
      selectConversation(delta.session_id);
      scheduleDeltaRefresh();
    }
    return;
  }
  var msgData = res.message || delta;
  if (S.isSending && S.activeRun && (!msgData.session_id || msgData.session_id === S.activeRun.sessionId)) {
    startSendSafetyTimer();
  }
  if (S.queuedRun && msgData.session_id && msgData.session_id === S.queuedRun.sessionId) {
    store.promoteQueuedRun(S.queuedRun.workspaceId, S.queuedRun.sessionId);
    renderConversationList();
  }
  if (!S.currentConvId && msgData.session_id) {
    selectConversation(msgData.session_id);
    return;
  }
  if (msgData.session_id && msgData.session_id !== S.currentConvId) {
    var mismatchKey = msgData.session_id + " vs " + S.currentConvId;
    if (tickMismatchDrop(mismatchKey)) {
      log.debug("ui.sse", "ui.sse.mismatch_drop", "Message delta dropped for non-current session", {
        source_session: msgData.session_id,
        current_session: S.currentConvId,
        dropped: mismatchDropCounts[mismatchKey] || 1,
      }, sseTrace(S.activeWsId, msgData.session_id, ""));
    }
    return;
  }
  collectRunStats(msgData);
  scheduleRenderMessages();
}

var sseEventHandlers = new Map([
  ["message", onMessageSSEEvent],
  ["message_delta", onMessageDeltaSSEEvent],
  ["session", onSessionSSEEvent],
  ["run_complete", onRunCompleteSSEEvent],
  ["permission_request", onPermissionRequestSSEEvent],
  ["permission_notification", onPermissionNotificationSSEEvent],
  ["config_changed", onConfigChangedSSEEvent],
  ["agent_event", onAgentEventSSEEvent],
  ["file", onFileSSEEvent],
  ["skills_event", onToolStatusSSEEvent],
  ["mcp_event", onToolStatusSSEEvent],
  ["lsp_event", onToolStatusSSEEvent],
]);


function handleMessageSSEEvent(action, msgData) {

  if (action !== "deleted") collectRunStats(msgData);
  else notifyDiscardedThinking(msgData);



  scheduleRenderMessages();
}










function notifyDiscardedThinking(msgData) {
  if (!msgData || msgData.role !== "assistant") return;
  var parts = Array.isArray(msgData.parts) ? msgData.parts : [];
  var hasThinking = false;
  var hasVisible = false;
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i];
    if (!p || !p.data) continue;
    if (p.type === "reasoning") hasThinking = hasThinking || !!p.data.thinking;
    else if (p.type === "text" || p.type === "tool_call" || p.type === "shell_command") hasVisible = true;
  }
  if (!hasThinking || hasVisible) return;


  var fallbackSessionId = msgData.session_id || "";
  if (discardFallbackTimer) clearTimeout(discardFallbackTimer);
  discardFallbackTimer = setTimeout(function() {
    discardFallbackTimer = null;
    if (Date.now() - lastDiscardNoticeAt < 2000) return;

    if (fallbackSessionId && S.currentConvId !== fallbackSessionId) return;
    log.debug("ui.sse", "ui.sse.discard_fallback", "Thinking notice shown without server token", { message_id: msgData.id || "" }, sseTrace(S.activeWsId, fallbackSessionId, ""));
    showInfo(_t("模型思考过长（超时或超量），已丢弃该段思考并重新生成"));
  }, 500);
}


export function cancelDiscardFallback() {
  if (discardFallbackTimer) {
    clearTimeout(discardFallbackTimer);
    discardFallbackTimer = null;
  }
}



var SIDE_EFFECT_TOOLS = ["edit", "write", "multiedit", "bash", "lsp_replace_symbol", "lsp_rename", "download", "agent"];


function collectRunStats(msgData) {
  var rs = S.runStats;
  if (!rs || !msgData || !Array.isArray(msgData.parts)) return;


  if (msgData.session_id && rs.sessionId && msgData.session_id !== rs.sessionId) return;
  var msgId = msgData.id || "";
  if (!msgId) return;
  var seenParts = rs.seenMsgIds[msgId] || 0;
  var parts = msgData.parts;
  if (parts.length <= seenParts) return;
  for (var i = seenParts; i < parts.length; i++) {
    var p = parts[i];
    if (!p || !p.data) continue;
    var d = p.data;
    if (p.type === "tool_call" && typeof d.name === "string") {
      rs.toolCalls++;
      if (SIDE_EFFECT_TOOLS.indexOf(d.name) >= 0) rs.sideEffectCalls++;
    } else if (p.type === "tool_result" && typeof d.name === "string") {
      if (SIDE_EFFECT_TOOLS.indexOf(d.name) >= 0 && !d.is_error) rs.sideEffectSuccess++;
    }
  }
  rs.seenMsgIds[msgId] = parts.length;
}


function handleSessionSSEEvent(action, sessData, ctx) {





  if (action === "created") {
    renderConversationList();
  } else if (action === "updated") {
    renderConversationList();


    onSessionUpdated(sessData);

    if (S.currentConvId === sessData.id) {
      document.getElementById("agent-conv-title").textContent = sessData.title || _t("会话");

      renderTodos(Array.isArray(sessData.todos) ? sessData.todos : []);
      if (!Array.isArray(sessData.todos) || !sessData.todos.some(function(t) { return t && t.status !== "completed"; })) {
        clearTodosIncompleteNotice();
      }

      if (sessData.context_tokens) {
        updateContextUsage();
      }
    }
  } else if (action === "deleted") {
    renderConversationList();
    if ((ctx && ctx.prevCurrentConvId) === sessData.id) {
      updateDecisionModeUI();
      resetPermissionState();
      syncWxFollowSession();
      renderMessages();
      renderTodos([]);
      document.getElementById("agent-conv-title").textContent = _t("选择或创建一个会话");
    }
  }
}
