












import { t as _t } from "../../i18n.js";
import { S, invoke } from "./store.js";
import { api } from "./api.js";
import { log } from "./log.js";
import { showConfirm, showInfo, showWarning, reportError } from "./ui.js";



var undoInFlight = false;



var refreshConversation = null;

export function initUndo(opts) {
  if (opts && typeof opts.refreshConversation === "function") {
    refreshConversation = opts.refreshConversation;
  }
}




function undoBlockReason() {
  if (!S.currentConvId) return _t("请先选择一个会话");
  if (undoInFlight) return _t("正在撤销，请稍候");
  if (S.activeRun || S.queuedRun) return _t("本会话正在运行，请先停止本轮后再撤销");
  var others = (S.runs || []).filter(function(r) { return r.sessionId !== S.currentConvId; });
  if (others.length > 0) return _t("同工作区其它会话正在运行，撤销会连带回滚它们的改动，请等其结束后再撤销");
  return "";
}







export function syncRoundUndoState(roundEl) {
  if (!roundEl) return;
  var btn =  (roundEl.querySelector(":scope > .msg-round-header > .msg-round-undo"));
  if (!btn) return;
  var reason = undoBlockReason();
  btn.classList.toggle("msg-round-undo-blocked", reason !== "");
  var tip = reason || _t("撤销这一轮对话");
  if (btn.title !== tip) btn.title = tip;
}


export function syncAllRoundUndoStates() {
  var area = document.getElementById("agent-msg-area");
  if (!area) return;
  var rounds = area.querySelectorAll(":scope > .msg-round");
  for (var i = 0; i < rounds.length; i++) syncRoundUndoState(rounds[i]);
}



function turnsFrom(anchorId) {
  var msgs = Array.isArray(S.messages) ? S.messages : [];
  var start = -1;
  for (var i = 0; i < msgs.length; i++) {
    var m = msgs[i];
    if (m && m.role === "user" && String(m.id) === String(anchorId)) { start = i; break; }
  }
  if (start < 0) return 0;
  var count = 0;
  for (var j = start; j < msgs.length; j++) {
    if (msgs[j] && msgs[j].role === "user") count++;
  }
  return count;
}

function undoUrl(convId) {
  return "/v1/workspaces/" + S.serverInfo.workspace_id + "/agent/sessions/" + convId + "/undo";
}



var gitCapabilityCache = {};

async function undoCapability() {
  var path = (S.workspaceInfo && S.workspaceInfo.path) || "";
  if (!path) path = (S.settings && S.settings.agent_workdir) || "";
  if (!path) return null;
  if (gitCapabilityCache[path]) return gitCapabilityCache[path];
  try {
    var info = await invoke("check_git_repo", { path: path });
    if (info) {
      gitCapabilityCache[path] = info;
      return info;
    }
  } catch (e) {
    log.warn("ui.undo", "ui.undo.capability_check_failed", "Failed to detect git capability", { error: String(e) }, { ws: S.serverInfo && S.serverInfo.workspace_id });
  }
  return null;
}


export function undoToRound(anchorId) {
  if (!S.serverInfo || !S.currentConvId) return;
  var blocked = undoBlockReason();
  if (blocked) {
    showWarning(blocked);
    return;
  }
  var turns = turnsFrom(anchorId);
  if (turns <= 0) {
    showWarning(_t("没有找到这一轮对话，请刷新后重试"));
    return;
  }
  var convId = S.currentConvId;
  undoCapability().then(function(cap) {
    var msg = turns === 1
      ? _t("确定撤销这一轮对话？本轮的消息会被删除，文件回退到本轮开始前。")
      : _t("确定撤销该轮及其之后的 ") + turns + _t(" 轮对话？这些消息会被删除，文件回退到该轮开始前。");
    if (turns > 1) {
      msg += "\n\n" + _t("注意：跨轮撤销的文件回退依赖服务端保留的每轮快照（默认最近 10 轮），更早轮次只能回退对话记录。");
    }
    if (cap && cap.git_installed === false) {
      msg += "\n\n" + _t("当前工作目录未安装 git：只能回退对话记录，文件修改不会被回退。");
    } else if (cap && !cap.is_repo) {
      msg += "\n\n" + _t("当前工作目录不是 git 仓库：只能回退对话记录，文件修改不会被回退。");
    }
    showConfirm(msg, function() { runUndo(convId, anchorId, turns); });
  });
}

async function runUndo(convId, anchorId, turns) {
  undoInFlight = true;
  syncAllRoundUndoStates();
  var ok = false;
  try {

    await api("POST", undoUrl(convId), { anchor: anchorId });
    ok = true;
  } catch (e) {
    reportError(e, { prefix: _t("撤销失败: ") });
  } finally {
    undoInFlight = false;


    if (refreshConversation && convId && S.currentConvId === convId) {
      try {
        await refreshConversation(convId);
      } catch (e) {
        log.warn("ui.undo", "ui.undo.refresh_failed", "Failed to refresh conversation after undo", { error: String(e) }, { ws: S.serverInfo && S.serverInfo.workspace_id, session: convId });
      }
    } else {
      syncAllRoundUndoStates();
    }
    if (ok) {
      showInfo(turns === 1 ? _t("已撤销这一轮对话") : _t("已撤销 ") + turns + _t(" 轮对话"));
    }
  }
}
