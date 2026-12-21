











import { t as _t } from "../../i18n.js";
import { S } from "./store.js";
import { api } from "./api.js";
import { showInfo, showWarning, reportError, showConfirm, showNotice, updateSendButton } from "./ui.js";
import { getErrorMessage, classifyError, ERROR_CANCEL } from "./error.js";
import { loadConversations, refreshMessages } from "./session.js";
import { refreshAgentInfo } from "./model.js";
import { memoryAutoExtractEnabled } from "./memory.js";





var compactingSessionId = null;

var compactingPrevSummaryId = null;
var compactTimer = null;
var COMPACT_TIMEOUT_MS = 5 * 60 * 1000;



var compactedCounts = {};


var compactNoticeEl = null;


function showCompactNotice(msg, level) {
  clearCompactNotice();
  compactNoticeEl = showNotice(msg, level, true);
}
function clearCompactNotice() {
  if (compactNoticeEl) {
    if (compactNoticeEl.parentNode) compactNoticeEl.remove();
    compactNoticeEl = null;
  }
}

function clearCompactTimer() {
  if (compactTimer) { clearTimeout(compactTimer); compactTimer = null; }
}

export function bindCompactBtnEvents() {
  var btn = document.getElementById("agent-compact-btn");
  if (!btn) return;



  if (compactingSessionId && compactingSessionId !== S.currentConvId) {
    clearCompactTimer();
    compactingSessionId = null;
    compactingPrevSummaryId = null;
  }

  btn.addEventListener("click", function() {


    var msg = _t("确定压缩当前会话的上下文吗？旧消息将被摘要替换，无法撤销。");
    if (!memoryAutoExtractEnabled()) {
      msg += "\n\n" + _t("已关闭「压缩时自动提取记忆规则」：本次压缩不会把约束与决策沉淀到项目记忆。");
    }
    showConfirm(msg, function() {
      triggerManualCompact();
    });
  });


  document.addEventListener("agent-toolbar-state-changed", updateCompactBtn);

  document.addEventListener("agent-conversation-changed", updateCompactBtn);
  document.addEventListener("agent-messages-changed", updateCompactBtn);

  if (S.unlisteners && S.unlisteners.push) {
    S.unlisteners.push(function() {
      document.removeEventListener("agent-toolbar-state-changed", updateCompactBtn);
      document.removeEventListener("agent-conversation-changed", updateCompactBtn);
      document.removeEventListener("agent-messages-changed", updateCompactBtn);


    });
  }

  updateCompactBtn();
}

export function updateCompactBtn() {


  syncCompactingSendAffordance();
  var btn =  (document.getElementById("agent-compact-btn"));
  if (!btn) return;
  if (compactingSessionId) {
    btn.classList.add("compacting");
    btn.disabled = true;
    btn.title = _t("正在压缩上下文…");
    return;
  }




  var hasConv = !!S.currentConvId;
  var isBusy = !!(S.isSending && S.activeRun && S.activeRun.sessionId === S.currentConvId);
  var hasContent = Array.isArray(S.messages) && S.messages.length > 0;
  var compactedCount = hasConv ? compactedCounts[S.currentConvId] : undefined;
  var hasNewSinceCompact = compactedCount === undefined
    || (Array.isArray(S.messages) && S.messages.length > compactedCount);
  var enabled = hasConv && !isBusy && hasContent && hasNewSinceCompact;
  btn.disabled = !enabled;
  btn.classList.remove("compacting");
  btn.title = enabled
    ? _t("手动压缩上下文：将当前会话的历史消息生成摘要以释放上下文窗口")
    : (isBusy
        ? _t("当前会话正在运行，无法压缩")
        : (!hasNewSinceCompact
            ? _t("压缩后暂无新内容，产生新消息后可再次压缩")
            : (hasConv ? _t("当前会话为空，无需压缩") : _t("请先选择会话"))));
}



export function isCompacting(sessionId) {
  var sid = sessionId === undefined ? S.currentConvId : sessionId;
  return !!(compactingSessionId && sid && compactingSessionId === sid);
}




function syncCompactingSendAffordance() {
  var btn =  (document.getElementById("agent-send-btn"));
  if (!btn) return;
  if (isCompacting()) {
    btn.disabled = true;
    btn.classList.add("compacting");
    btn.title = _t("正在压缩上下文，请稍候…");
    return;
  }
  if (btn.classList.contains("compacting")) {
    btn.disabled = false;
    btn.classList.remove("compacting");
    updateSendButton();
  }
}


function triggerManualCompact() {
  if (!S.serverInfo || !S.serverInfo.workspace_id || !S.currentConvId) return;
  if (compactingSessionId) return;
  if (S.isSending && S.activeRun && S.activeRun.sessionId === S.currentConvId) {
    showWarning(_t("当前会话正在运行，无法压缩"));
    return;
  }


  var compactedCount = compactedCounts[S.currentConvId];
  if (compactedCount !== undefined
    && (!Array.isArray(S.messages) || S.messages.length <= compactedCount)) {
    showInfo(_t("压缩后暂无新内容，产生新消息后可再次压缩"));
    return;
  }
  compactingSessionId = S.currentConvId;
  compactingPrevSummaryId = (S.currentConv && S.currentConv.summary_message_id) || "";


  var requestSessionId = compactingSessionId;
  var requestWsId = S.serverInfo.workspace_id;
  clearCompactTimer();
  compactTimer = setTimeout(function() {

    if (!compactingSessionId) return;
    compactTimer = null;
    compactingSessionId = null;
    compactingPrevSummaryId = null;
    clearCompactNotice();
    updateCompactBtn();
    showWarning(_t("压缩状态超时未确认，已恢复；请检查会话是否已压缩"));
  }, COMPACT_TIMEOUT_MS);
  updateCompactBtn();

  showCompactNotice(_t("正在压缩上下文…"), "info");
  api("POST", "/v1/workspaces/" + requestWsId + "/agent/sessions/" + requestSessionId + "/summarize")
    .then(function() {



      if (compactingSessionId !== requestSessionId) return;
      api("GET", "/v1/workspaces/" + requestWsId + "/sessions/" + requestSessionId)
        .then(function(conv) {
          var changed = compactingPrevSummaryId
            ? (!!conv && conv.summary_message_id !== compactingPrevSummaryId)
            : (!!conv && !!conv.summary_message_id);
          finishCompacting(requestSessionId, changed);
        })
        .catch(function() {
          finishCompacting(requestSessionId, true);
        });
    })
    .catch(function(e) {


      if (compactingSessionId !== requestSessionId) return;


      if (/超时|timed\s*out|timeout/i.test(getErrorMessage(e))) {

        showCompactNotice(_t("压缩仍在进行，完成后将自动刷新…"), "warn");
        return;
      }
      clearCompactTimer();
      compactingSessionId = null;
      compactingPrevSummaryId = null;
      clearCompactNotice();
      updateCompactBtn();

      if (classifyError(e) === ERROR_CANCEL) {
        showInfo(_t("压缩已取消"));
        return;
      }
      reportError(e, { prefix: _t("触发压缩失败: ") });
    });
}


function finishCompacting(sid, changed) {
  if (!compactingSessionId || (sid && sid !== compactingSessionId)) return;
  clearCompactTimer();
  compactingSessionId = null;
  compactingPrevSummaryId = null;

  clearCompactNotice();
  if (changed) {





    compactedCounts[sid] = ((S.messages && S.messages.length) || 0) + 1;
    refreshMessages().then(function() {



      if (S.currentConvId !== sid) return;
      compactedCounts[sid] = (S.messages && S.messages.length) || 0;
      updateCompactBtn();
    }).catch(function() {

    });
  } else {
    refreshMessages().catch(function() {});
  }
  updateCompactBtn();
  if (sid === S.currentConvId) {
    refreshAgentInfo().catch(function() {});
    showInfo(changed ? _t("上下文已压缩") : _t("没有可压缩的历史"));
  }
  loadConversations();
}



export function onSessionUpdated(sessData) {
  if (!compactingSessionId || !sessData || sessData.id !== compactingSessionId) return;
  if (!sessData.summary_message_id) return;
  if (sessData.summary_message_id === compactingPrevSummaryId) return;
  finishCompacting(sessData.id, true);
}
