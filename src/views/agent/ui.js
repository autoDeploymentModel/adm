
import { t as _t, tV } from "../../i18n.js";
import { icon } from "../../icons.js";
import { S, store, invoke } from "./store.js";
import { api } from "./api.js";
import { formatTokens, formatDuration, isMsgAreaAtBottom, isFullyAtBottom, MIN_CONTEXT_WINDOW } from "./utils.js";
import { getErrorMessage, friendlyError } from "./error.js";
import { log } from "./log.js";

var todosNoticeEl = null;


export function exitManualScrollMode() {
  S.manualScrollMode = false;
  S.lastProgrammaticScroll = 0;
}









export function updateScrollBottomBtn(rounds) {
  var btn = document.getElementById("agent-scroll-bottom-btn");
  var area = document.getElementById("agent-msg-area");
  if (!btn || !area) return;
  if (isFullyAtBottom(area, rounds)) {
    btn.classList.remove("show");
  } else {
    btn.classList.add("show");
  }
}







export function startSendSafetyTimer() {
  clearSendSafetyTimer();
  var activeRun = S.activeRun;
  if (!activeRun) return;
  S.sendSafetyTimer = setTimeout(async function() {

    if (S.activeRun !== activeRun) return;
    try {
      var sess = await api("GET", "/v1/workspaces/" + activeRun.workspaceId + "/sessions/" + activeRun.sessionId);
      if (S.activeRun === activeRun && sess && sess.is_busy) {
        console.log("[agent] 安全超时检查：运行会话仍在执行，续期计时器");
        startSendSafetyTimer();
        return;
      }
    } catch (_) {}
    if (S.activeRun !== activeRun) return;
    console.warn("[agent] isSending 安全超时 (3min) 且运行会话已不在执行，自动重置");

    store.cancelRun(activeRun.workspaceId, activeRun.sessionId);
    updateSendButton();
    if (!S.isSending) updateStatusBar("ready", null, S.contextUsage.used);
    showError(_t("运行超时，已自动重置状态"));
  }, 180000);
}

export function clearSendSafetyTimer() {
  if (S.sendSafetyTimer) {
    clearTimeout(S.sendSafetyTimer);
    S.sendSafetyTimer = null;
  }
}







const CLIPBOARD_FALLBACK_MS = 800;







function clipboardWithFallback(primary, native) {
  return new Promise(function(resolve, reject) {
    var done = false;
    var timer = 0;
    var finish = function(fn, v) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      fn(v);
    };
    var toNative = function() {
      clearTimeout(timer);
      Promise.resolve().then(native).then(
        function(v) { finish(resolve, v); },
        function(e) { finish(reject, e); }
      );
    };
    var p = null;
    try { p = primary(); } catch (_) { p = null; }
    if (!p || typeof p.then !== "function") { toNative(); return; }
    p.then(function(v) { finish(resolve, v); }, function() { toNative(); });
    timer = setTimeout(toNative, CLIPBOARD_FALLBACK_MS);
  });
}


export function clipboardWriteText(text) {
  return clipboardWithFallback(
    function() {
      var c = navigator.clipboard;
      return c && c.writeText ? c.writeText(text) : null;
    },
    function() { return invoke("clipboard_write_text", { text: text }); }
  );
}


export function clipboardReadText() {
  return clipboardWithFallback(
    function() {
      var c = navigator.clipboard;
      return c && c.readText ? c.readText() : null;
    },
    function() { return invoke("clipboard_read_text"); }
  );
}


export function showCopyPasteMenu(e, targetInput) {
  e.preventDefault();
  e.stopPropagation();
  var old = document.getElementById("agent-ctx-menu");
  if (old) old.remove();
  var menu = document.createElement("div");
  menu.id = "agent-ctx-menu";
  menu.style.cssText = "position:fixed;background:var(--c-raise);border:1px solid var(--c-border);border-radius:8px;padding:4px 0;z-index:9999;box-shadow:0 4px 16px rgba(0,0,0,0.4);min-width:100px;";
  menu.style.left = e.clientX + "px";
  menu.style.top = e.clientY + "px";


  var selectedText = "";
  try { selectedText = window.getSelection().toString(); } catch (_) {}
  var hasSelection = selectedText.length > 0;

  var items = [];
  if (hasSelection) {
    items.push({ label: _t("复制"), action: function() {
      clipboardWriteText(selectedText).catch(function(err) {
        reportError(err, { prefix: _t("复制失败: ") });
      });
    }});
  }
  if (targetInput) {
    items.push({ label: _t("粘贴"), action: function() {
      clipboardReadText().then(function(text) {
        if (text) {
          var start = targetInput.selectionStart;
          var end = targetInput.selectionEnd;
          var val = targetInput.value;
          targetInput.value = val.substring(0, start) + text + val.substring(end);
          targetInput.selectionStart = targetInput.selectionEnd = start + text.length;
          targetInput.dispatchEvent(new Event("input", { bubbles: true }));
        }
      }).catch(function(err) {
        reportError(err, { prefix: _t("粘贴失败: ") });
      });
    }});
  }

  if (items.length === 0) return;

  items.forEach(function(it) {
    var mi = document.createElement("div");
    mi.textContent = it.label;
    mi.style.cssText = "padding:6px 16px;font-size:12px;cursor:pointer;color:var(--c-text-2);";
    mi.addEventListener("mouseenter", function() { mi.style.background = "var(--c-raise-2)"; });
    mi.addEventListener("mouseleave", function() { mi.style.background = "transparent"; });
    mi.addEventListener("click", function() {
      menu.remove();
      it.action();
    });
    menu.appendChild(mi);
  });

  document.body.appendChild(menu);
  setTimeout(function() {
    document.addEventListener("mousedown", function closeHandler(ev) {
      var target = ev.target;
      if (!(target instanceof Node) || !menu.contains(target)) {
        menu.remove();
        document.removeEventListener("mousedown", closeHandler);
      }
    });
  }, 0);
}

function activeContextWindow() {
  var max = Number(S.contextUsage.max) || 0;
  var providerKey = (S.settings && S.settings.agent_default_provider) || "local";
  var isLocal = providerKey === "local" || String(providerKey).indexOf("local:") === 0;
  if (S.agentInfo && S.agentInfo.model && S.agentInfo.model.id === "localModel") isLocal = true;
  if (isLocal) {
    var lp = S.settings && S.settings.launch_params;
    var configured = Number(lp && (lp.ctx_size || lp.ctxSize)) || 0;
    if (configured > 0) max = max > 0 ? Math.min(max, configured) : configured;
  }
  return max;
}

export function contextTooLowMessage() {
  var max = activeContextWindow();
  if (max <= 0 || max >= MIN_CONTEXT_WINDOW) return "";
  return tV("上下文设置过低，无法正常使用：当前模型上下文仅 {cur}，最低要求 128K。本地模型请到「设置 → 模型启动参数」选择 128K 或以上并重启模型；云端模型请在「云端模型」页调整。", { cur: formatTokens(max) });
}

function updateContextGate() {
  var el = document.getElementById("agent-ctx-warning");
  var msg = contextTooLowMessage();
  if (el) el.classList.toggle("show", !!msg);
  var text = document.getElementById("agent-ctx-warning-text");
  if (text) text.textContent = msg;
}

export function updateSendButton() {
  var btn = document.getElementById("agent-send-btn");
  if (!btn) return;




  var isCurrentRun = S.isSending && S.activeRun && S.activeRun.sessionId === S.currentConvId;
  var isCurrentQueued = !!(S.queuedRun && S.queuedRun.sessionId === S.currentConvId);
  if (isCurrentQueued) {
    btn.innerHTML = icon("square", 14) + " <span>" + _t("取消排队") + "</span>";
    btn.classList.add("cancel");
    btn.title = _t("取消当前会话已排队、尚未开始的消息");
  } else if (isCurrentRun) {
    btn.innerHTML = icon("send", 14) + " <span>" + _t("发送") + "</span>";
    btn.classList.remove("cancel");
    btn.title = _t("当前会话正在运行：发送的消息将插入当前对话继续处理（可用独立停止按钮中断运行）");
  } else {
    btn.innerHTML = icon("send", 14) + " <span>" + _t("发送") + "</span>";
    btn.classList.remove("cancel");

    var others = (S.runs || []).filter(function(r) { return r.sessionId !== S.currentConvId && !r.queued; }).length;
    if (others > 0) {
      btn.title = tV("同工作区另有 {n} 个会话在运行：本条消息将与之并行执行（同目录并行，注意多个会话改同一文件可能相互覆盖）", { n: others });
    } else {
      btn.title = "";
    }




    var indicator = document.getElementById("agent-working-indicator");
    if (indicator) indicator.remove();
    var msgAreaEl = document.getElementById("agent-msg-area");
    if (msgAreaEl) msgAreaEl.classList.remove("has-working-indicator");
  }

  var ctxLowMsg = contextTooLowMessage();
  if (ctxLowMsg && !isCurrentQueued) {
    btn.disabled = true;
    btn.title = ctxLowMsg;
  } else {
    btn.disabled = false;
  }

  var stopBtn = document.getElementById("agent-stop-btn");
  if (stopBtn) stopBtn.style.display = isCurrentRun ? "" : "none";




  document.dispatchEvent(new CustomEvent("agent-toolbar-state-changed"));
}


export function updateContextUsage() {
  var el = document.getElementById("agent-context-usage");
  if (!el) return;
  var currentEl = el.querySelector(".usage-current");
  var maxEl = el.querySelector(".usage-max");

  var used = S.contextUsage.used || 0;
  var max = S.contextUsage.max || 0;

  if (max > 0) {
    var usedStr = (S.contextUsage.estimated && used > 0 ? "~" : "") + formatTokens(used);
    var maxStr = formatTokens(max);
    if (currentEl) currentEl.textContent = usedStr;
    if (maxEl) maxEl.textContent = maxStr;


    var pct = used / max;
    el.classList.remove("warning", "danger");
    if (pct >= 0.95) {
      el.classList.add("danger");
    } else if (pct >= 0.8) {
      el.classList.add("warning");
    }
  } else {
    if (currentEl) currentEl.textContent = "0";
    if (maxEl) maxEl.textContent = "0";
  }


  var tokenEl = document.getElementById("agent-status-tokens");
  if (tokenEl) {
    tokenEl.textContent = "Token: " + (S.contextUsage.estimated && used > 0 ? "~" : "") + formatTokens(used) + (max > 0 ? " / " + formatTokens(max) : "");
  }

  updateContextGate();
  updateSendButton();
}








var statMsgCache = typeof WeakMap === "function" ? new WeakMap() : null;
function msgStatOf(m) {
  var cached = statMsgCache ? statMsgCache.get(m) : null;
  if (cached) return cached;
  var toolCalls = 0;
  var created = Number(m.created_at) || 0;
  var finishTs = created;
  var parts = Array.isArray(m.parts) ? m.parts : [];
  for (var j = 0; j < parts.length; j++) {
    var p = parts[j];
    if (!p) continue;
    if (p.type === "tool_call") toolCalls++;
    else if (p.type === "finish" && p.data) {
      var t = Number(p.data.time) || 0;
      if (t > finishTs) finishTs = t;
    }
  }
  var st = { toolCalls: toolCalls, created: created, finishTs: finishTs, assistant: m.role === "assistant", user: m.role === "user" };
  if (statMsgCache) statMsgCache.set(m, st);
  return st;
}

export function updateSessionStats() {
  var toolEl = document.getElementById("agent-status-toolcalls");
  var roundEl = document.getElementById("agent-status-rounds");
  var workEl = document.getElementById("agent-status-worktime");
  if (!toolEl && !roundEl && !workEl) return;
  var toolCalls = 0;
  var rounds = 0;
  var activeSeconds = 0;
  var roundStart = 0;
  var roundEnd = 0;
  var inRound = false;
  var msgs = S.messages || [];
  var partialLoaded = false;
  for (var i = 0; i < msgs.length; i++) {
    var m = msgs[i];
    if (m && m._lazyRound) {
      partialLoaded = false;
      if (inRound && roundEnd > roundStart) activeSeconds += roundEnd - roundStart;
      inRound = false;
      roundStart = 0;
      roundEnd = 0;
      var meta = m._roundMeta || {};
      rounds += Number(meta.assistant_count) || 0;
      toolCalls += Number(meta.tool_calls) || 0;
      activeSeconds += Number(meta.active_seconds) || 0;
      continue;
    }
    if (partialLoaded) {
      if (m && m.role === "user") partialLoaded = false;
      else continue;
    }
    if (m && m._roundAnchor) {
      if (inRound && roundEnd > roundStart) activeSeconds += roundEnd - roundStart;
      inRound = false;
      roundStart = 0;
      roundEnd = 0;
      var anchorMeta = m._roundMeta || {};
      rounds += Number(anchorMeta.assistant_count) || 0;
      toolCalls += Number(anchorMeta.tool_calls) || 0;
      activeSeconds += Number(anchorMeta.active_seconds) || 0;
      partialLoaded = true;
      continue;
    }
    if (!m || !Array.isArray(m.parts)) continue;
    var st = msgStatOf(m);
    if (st.assistant) rounds++;
    toolCalls += st.toolCalls;
    if (st.created <= 0) continue;
    if (st.user) {
      if (inRound && roundEnd > roundStart) activeSeconds += roundEnd - roundStart;
      inRound = true;
      roundStart = st.created;
      roundEnd = st.created;
    } else if (inRound && st.finishTs > roundEnd) {
      roundEnd = st.finishTs;
    }
  }
  if (inRound && roundEnd > roundStart) activeSeconds += roundEnd - roundStart;
  var toolText = _t("工具调用: ") + toolCalls;
  var roundText = _t("交互轮次: ") + rounds;
  var workText = _t("工作时长: ") + formatDuration(activeSeconds);
  if (toolEl && toolEl.textContent !== toolText) toolEl.textContent = toolText;
  if (roundEl && roundEl.textContent !== roundText) roundEl.textContent = roundText;
  if (workEl) {
    if (workEl.textContent !== workText) workEl.textContent = workText;
    workEl.title = _t("各轮耗时之和，不含轮间闲置");
  }
}


export function updateStatusBar(state, workdir, tokens) {
  var stateEl = document.getElementById("agent-status-state");
  var workdirEl = document.getElementById("agent-status-workdir");
  var tokenEl = document.getElementById("agent-status-tokens");

  if (stateEl) {
    var dotClass = "ready";
    var stateText = _t("就绪");
    if (state === "busy") { dotClass = "busy"; stateText = _t("运行中"); }
    else if (state === "error") { dotClass = "error"; stateText = _t("错误"); }
    stateEl.innerHTML = '<span class="status-state-dot ' + dotClass + '"></span>' + stateText;
  }

  if (workdir !== null && workdirEl) {
    workdirEl.textContent = _t("工作区: ") + (workdir || _t("默认"));
    workdirEl.title = workdir || "";
  }

  if (tokenEl && tokens !== null) {
    tokenEl.textContent = "Token: " + formatTokens(tokens);
  }


  var headerStatus = document.getElementById("agent-header-status");
  if (headerStatus) {
    headerStatus.className = "chat-header-status " + (state === "busy" ? "busy" : state === "error" ? "error" : "");
  }
}










export function showInitProgress(text) {
  var bar = document.getElementById("agent-init-progress");
  var label = document.getElementById("agent-init-progress-text");
  if (!bar || !label) return;
  if (text) label.textContent = text;
  bar.classList.add("show");
}

export function hideInitProgress() {
  var bar = document.getElementById("agent-init-progress");
  if (bar) bar.classList.remove("show");



  var msgArea = document.getElementById("agent-msg-area");
  if (msgArea && msgArea.querySelector(".agent-loading")) {
    msgArea.innerHTML = '<div class="empty-state"><span class="empty-state-icon">' + icon("bot", 48) + '</span><span class="empty-state-text">' + _t("开始一个新的对话") + '</span></div>';
  }
  var convList = document.getElementById("agent-conv-list");
  if (convList && convList.querySelector(".skeleton-conv-item")) {
    convList.innerHTML = '<div style="padding:12px 14px;color:var(--c-text-4);font-size:12px;">' + _t("暂无会话") + '</div>';
  }
  var toolsList = document.getElementById("agent-tools-list");
  if (toolsList && toolsList.querySelector(".skeleton-tool-item")) {
    toolsList.innerHTML = '<div class="tool-item"><span class="tool-dot gray"></span><span class="tool-name" style="color:var(--c-text-4);">' + _t("暂无工具") + '</span></div>';
  }
}









export function showNotice(msg, level, keep = false) {
  var area = document.getElementById("agent-msg-area");
  if (!area || !msg) return null;
  var cls = level === "warn" ? "warn" : level === "info" ? "info" : "error";
  var div = document.createElement("div");
  div.className = "msg " + cls;
  div.textContent = msg;
  area.appendChild(div);

  S.programmaticScroll = true;
  S.lastProgrammaticScroll = Date.now();
  if (!S.manualScrollMode) area.scrollTop = area.scrollHeight;
  S.programmaticScroll = false;
  updateScrollBottomBtn();


  if (!keep) {
    setTimeout(function() { if (div.parentNode) div.remove(); }, 3000);
  }
  return div;
}








export function reportError(err, opts) {
  opts = opts || {};
  var text = friendlyError(err, opts);
  if (!text) return;

  console.warn("[agent] reportError 原始错误:", getErrorMessage(err));
  log.error("ui", "ui.error", getErrorMessage(err), { source: "reportError", component: "agent", stack: err && err.stack ? String(err.stack).slice(0, 32768) : "" });
  showNotice(text, opts.level || "error");
}

export function showError(msg) {
  showNotice(msg, "error");
}


export function showWarning(msg) {
  showNotice(msg, "warn");
}


export function showInfo(msg) {
  showNotice(msg, "info");
}


export function showTodosIncompleteNotice(count) {
  if (!count) return;
  var msg = _t("任务清单还有 ") + count + _t(" 项未完成，本轮已结束；可发送“继续”让模型收尾");
  if (todosNoticeEl && todosNoticeEl.parentNode) todosNoticeEl.textContent = msg;
  else todosNoticeEl = showNotice(msg, "warn", true);
}

export function clearTodosIncompleteNotice() {
  if (todosNoticeEl && todosNoticeEl.parentNode) todosNoticeEl.remove();
  todosNoticeEl = null;
}

export function clearErrorNotices() {
  clearTodosIncompleteNotice();
  var area = document.getElementById("agent-msg-area");
  if (!area) return;
  area.querySelectorAll(".msg.error, .msg.warn, .msg.info").forEach(function(e) { e.remove(); });
}







export function showChoice(opts) {
  opts = opts || {};
  var overlay = document.createElement("div");
  overlay.className = "permission-overlay show";
  overlay.innerHTML =
    '<div class="permission-modal">' +
      '<div class="permission-header">' +
        '<span class="permission-icon">' + icon("alert-triangle", 20, "warn") + '</span>' +
        '<span class="permission-title"></span>' +
      '</div>' +
      '<div class="permission-body"></div>' +
      '<div class="permission-footer">' +
        '<button class="settings-btn settings-btn-secondary" data-act="cancel"></button>' +
        '<button class="settings-btn settings-btn-primary" data-act="ok"></button>' +
      '</div>' +
    '</div>';
  overlay.querySelector(".permission-title").textContent = opts.title || _t("确认操作");
  overlay.querySelector(".permission-body").textContent = opts.message || "";
  overlay.querySelector('[data-act="cancel"]').textContent = opts.cancelText || _t("取消");
  overlay.querySelector('[data-act="ok"]').textContent = opts.okText || _t("确定");
  function close() { overlay.remove(); }
  overlay.querySelector('[data-act="cancel"]').addEventListener("click", function() {
    close();
    if (opts.onCancel) opts.onCancel();
  });
  overlay.querySelector('[data-act="ok"]').addEventListener("click", function() {
    close();
    if (opts.onOk) opts.onOk();
  });


  overlay.addEventListener("click", function(e) {
    e.stopPropagation();
    if (e.target === overlay) close();
  });

  (document.querySelector(".agent-root") || document.body).appendChild(overlay);
}

export function showConfirm(message, onOk) {
  showChoice({ message: message, onOk: onOk });
}
