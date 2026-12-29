
import { t as _t, tV } from "../../i18n.js";
import { icon } from "../../icons.js";
import { S, store } from "./store.js";
import { renderMarkdown, formatTime, splitSystemInfo, isFullyAtBottom, escapeHtml } from "./utils.js";
import { updateScrollBottomBtn, reportError, updateSessionStats } from "./ui.js";
import { scheduleMessageOutline } from "./session.js";
import { undoToRound, syncRoundUndoState } from "./undo.js";
import { log } from "./log.js";
import { appendDecisionCard, appendDecisionResult, buildDecisionRawBlock, decisionFromPart, decisionReplayFromText, getActiveDecisionMode, hasDecisionSyntax, parseDecisionResult, stripDecisionControlText, stripDecisionRequestText } from "./decision_mode.js";




function toolRetryHint(resultData) {
  var text = resultData && resultData.content ? String(resultData.content) : "";
  return text.indexOf("must_read:") === 0 || text.indexOf("stale_read:") === 0;
}

function toolStatusColor(retryable) {
  return retryable ? "#f0a020" : "#ff6b6b";
}

function toolStatusSuffix(finished, failed, retryable) {
  if (!finished) return _t(" (执行中)");
  if (!failed) return _t(" (已完成)");
  return retryable ? _t(" (需重试)") : _t(" (失败)");
}

function iconSummary(iconName, text) {
  return icon(iconName, 13) + " <span>" + escapeHtml(text) + "</span>";
}





var _msgRenderScheduled = false;
export function scheduleRenderMessages() {
  if (_msgRenderScheduled) return;
  _msgRenderScheduled = true;
  requestAnimationFrame(function() {
    _msgRenderScheduled = false;

    try {
      renderMessages();
    } catch (e) {
      reportError(e, { prefix: _t("消息渲染失败: ") });
    }
  });
}









var selectGuardActive = false;
var selectGuardPending = false;
var selectGuardTimer = 0;
var SELECT_GUARD_MAX_MS = 10000;
export function beginSelectGuard() {
  if (selectGuardActive) return;
  selectGuardActive = true;
  if (selectGuardTimer) clearTimeout(selectGuardTimer);
  selectGuardTimer = setTimeout(endSelectGuard, SELECT_GUARD_MAX_MS);
}
export function endSelectGuard() {
  if (!selectGuardActive) return;
  selectGuardActive = false;
  if (selectGuardTimer) { clearTimeout(selectGuardTimer); selectGuardTimer = 0; }
  if (selectGuardPending) {
    selectGuardPending = false;


    setTimeout(function() {
      try {
        renderMessages();
      } catch (e) {
        reportError(e, { prefix: _t("消息渲染失败: ") });
      }
    }, 0);
  }
}

export function resetSelectGuard() {
  selectGuardActive = false;
  selectGuardPending = false;
  if (selectGuardTimer) { clearTimeout(selectGuardTimer); selectGuardTimer = 0; }
}










var MD_MIN_INTERVAL_MS = 80;



var MD_PLAIN_RE = /^[^`*#\[\]|_~<>]*$/;
var MD_BLOCK_LINE_RE = /^[ \t]*(?:[-+]|\d{1,9}[.)])[ \t]+\S|^[ \t]*>|^[ \t]*-{3,}[ \t]*$/m;
function isPlainMarkdownText(text) {
  return MD_PLAIN_RE.test(text) && !MD_BLOCK_LINE_RE.test(text);
}



function endsInOpenFence(text) {
  var lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
  var openChar = "";
  var openLen = 0;
  for (var i = 0; i < lines.length; i++) {
    if (!openChar) {
      var m = /^ {0,3}(`{3,}|~{3,})[ \t]*(.*)$/.exec(lines[i]);
      if (m && !(m[1].charAt(0) === "`" && m[2].indexOf("`") >= 0)) {
        openChar = m[1].charAt(0);
        openLen = m[1].length;
      }
    } else {
      var closeRe = new RegExp("^ {0,3}" + (openChar === "`" ? "`" : "~") + "{" + openLen + ",}[ \\t]*$");
      if (closeRe.test(lines[i])) { openChar = ""; openLen = 0; }
    }
  }
  return openChar !== "";
}



var MD_PENDING_BLOCK_RE = /^ {0,3}(?:[-*+]|\d{1,9}[.)]|>|#{1,6})[ \t]*$/;
function endsWithPendingBlockMarker(text) {
  var nl = text.lastIndexOf("\n");
  var line = nl >= 0 ? text.slice(nl + 1) : text;
  return MD_PENDING_BLOCK_RE.test(line);
}




function appendStreamDelta(pe, delta, fenceOpen) {
  var hasNewline = delta.indexOf("\n") !== -1;
  var node = pe;
  for (;;) {
    var last = node.lastChild;
    if (!last) { node.appendChild(document.createTextNode(delta)); return true; }
    if (last.nodeType === 3) { last.nodeValue += delta; return true; }
    if (last.nodeType !== 1) return false;
    var tag = last.tagName;
    if (tag === "PRE") {
      if (!fenceOpen) return false;


      var codeEl = last.firstElementChild;
      if (codeEl && codeEl.tagName === "CODE" && !codeEl.firstChild) return false;
      node = last;
      continue;
    }
    if (tag === "UL" || tag === "OL" || tag === "LI" || tag === "BLOCKQUOTE") {
      if (hasNewline) return false;
      node = last;
      continue;
    }
    if (tag === "CODE" && last.parentNode && last.parentNode.tagName === "PRE") {
      node = last;
      continue;
    }
    return false;
  }
}
function scheduleMarkdownText(pe, text) {
  var ref =  (pe);
  if (ref._admMdText === text) return;
  var st = ref._admMdSched;
  if (!st) st = ref._admMdSched = { pending: null, timer: 0, ts: 0 };
  st.pending = text;
  var now = Date.now();
  if (!st.timer && now - st.ts >= MD_MIN_INTERVAL_MS) {
    flushMarkdownText(pe, st);
    return;
  }
  if (!st.timer) {
    st.timer = setTimeout(function() {
      st.timer = 0;
      flushMarkdownText(pe, st);
    }, Math.max(0, MD_MIN_INTERVAL_MS - (now - st.ts)));
  }
}


function cancelScheduledMarkdown(pe) {
  var ref =  (pe);
  var st = ref._admMdSched;
  if (!st) return;
  if (st.timer) { clearTimeout(st.timer); st.timer = 0; }
  st.pending = null;
}
function flushMarkdownText(pe, st) {
  var text = st.pending;
  st.pending = null;
  if (text === null) return;
  st.ts = Date.now();
  var ref =  (pe);
  if (ref._admMdText === text) return;
  var prev = ref._admMdText || "";
  if (ref._admMdPlain) {


    if (text.length > prev.length && text.slice(0, prev.length) === prev && pe.childNodes.length === 1) {
      var plainDelta = text.slice(prev.length);
      var plainLast = pe.lastChild;
      if (plainLast && plainLast.nodeType === 3) plainLast.nodeValue += plainDelta;
      else pe.appendChild(document.createTextNode(plainDelta));
      ref._admMdText = text;
      return;
    }
    pe.textContent = text;
    ref._admMdText = text;
    ref._admMdFence = false;
    return;
  }
  if (text.length > prev.length && text.slice(0, prev.length) === prev) {
    var delta = text.slice(prev.length);


    if (isPlainMarkdownText(delta) && delta.indexOf("\n\n") === -1 &&
        !endsWithPendingBlockMarker(prev) &&
        appendStreamDelta(pe, delta, !!ref._admMdFence)) {
      ref._admMdText = text;
      return;
    }
  }
  ref._admMdText = text;
  if (isPlainMarkdownText(text)) {
    pe.textContent = text;
    ref._admMdFence = false;
  } else {
    pe.innerHTML = renderMarkdown(text);
    ref._admMdFence = endsInOpenFence(text);
  }
}





function liveReasoningEnabled() {
  return !!(S.settings && S.settings.agent_live_reasoning === true);
}



function updateReasoningSummary(details) {
  var ref =  (details);
  var st = ref._admThink;
  var summary = ref._admSummary;
  if (!st || !summary) return;
  var kind = st.thinking ? "thinking" : (st.text ? "done" : "empty");

  if (st.summaryKind === kind && (kind === "thinking" || st.summaryLen === st.text.length)) return;
  st.summaryKind = kind;
  st.summaryLen = st.text.length;
  var text;
  if (kind === "thinking") text = _t("正在思考中…");
  else if (kind === "empty") text = _t("推理过程");
  else text = tV("思考过程 · {n} 字", { n: st.text.length.toLocaleString() });
  if (summary.dataset.label !== text) {
    summary.dataset.label = text;
    summary.innerHTML = icon("brain", 13) + " <span>" + escapeHtml(text) + "</span>";
  }
  details.classList.toggle("msg-reasoning-empty", kind === "empty");
}



function ensureReasoningBody(details) {
  var ref =  (details);
  var st = ref._admThink;
  if (!st || (st.built && !st.dirty)) return;
  var body = ref._admBody;
  if (!body) {
    body = document.createElement("div");
    body.className = "msg-reasoning-body";
    details.appendChild(body);
    ref._admBody = body;
  }
  var text = st.text || "";
  var bodyRef =  (body);
  if (st.thinking) {

    body.textContent = text;
    bodyRef._admMdPlain = true;
    bodyRef._admMdFence = false;
  } else {
    body.innerHTML = renderMarkdown(text);
    bodyRef._admMdPlain = false;
    bodyRef._admMdFence = endsInOpenFence(text);
  }
  bodyRef._admMdText = text;
  st.built = true;
  st.dirty = false;
}



export function applyLiveReasoningMode() {
  if (!liveReasoningEnabled()) return;
  var area = document.getElementById("agent-msg-area");
  if (!area) return;
  area.querySelectorAll("details.msg-reasoning").forEach(function(d) {
    var st =  (d)._admThink;
    if (!st || !st.thinking) return;
     (d).open = true;
    ensureReasoningBody(d);
  });
}
















function isPartRenderable(part, role, hiddenCallIds) {
  if (!part || !part.type) return false;
  if (part.type === "finish") return false;
  if (hiddenCallIds && hiddenCallIds.size) {
    var d = part.data || {};
    if (part.type === "tool_call" && d.id && hiddenCallIds.has(d.id)) return false;
    if (part.type === "tool_result" && d.tool_call_id && hiddenCallIds.has(d.tool_call_id)) return false;
  }
  return true;
}




function unavailableToolCallIds(parts) {
  var ids = new Set();
  if (!Array.isArray(parts)) return ids;
  parts.forEach(function(p) {
    if (!p || p.type !== "tool_result") return;
    var d = p.data || {};
    if (d.is_error && d.tool_call_id && /^Tool not found:/.test(String(d.content || ""))) {
      ids.add(d.tool_call_id);
    }
  });
  return ids;
}





function partSig(part) {
  var d = (part && part.data) || {};


  var decision = part && part.type === "decision" ? JSON.stringify(d)
    : (d.text && hasDecisionSyntax(d.text) ? JSON.stringify(textDecisionResult(d.text)) : "");
  return (part.type || "?") + ":" +
    ((d.text || "").length + (d.thinking || "").length + (d.input || "").length +
     String(d.content || d.data || "").length + (d.output || "").length + (d.url || "").length) +
     ":" + (d.finished === false ? "r" : "f") + (d.is_error ? "e" : "") +
     (d.finished_at ? ":" + d.finished_at : "") +
     ":" + (d.name || "") + (d.reason || "") + (d.exit_code !== undefined ? d.exit_code : "") + (d.path || "") +
     (decision ? ":" + decision : "");
}


function msgSignature(msg) {
  if (msg._streaming || !msg.parts || !Array.isArray(msg.parts) || msg.parts.length === 0) {
    return "c:" + (msg.content || "").length + ":" + (msg.model || "") + ":" + providerDisplayName(msg.provider);
  }
  return "p:" + msg.parts.map(partSig).join(";") + "|" + (msg.model || "") +
    ":" + providerDisplayName(msg.provider) + (msg.created_at || "");
}




function msgStructSig(msg, role, callResultMap) {
  if (msg._streaming || !msg.parts || !Array.isArray(msg.parts) || msg.parts.length === 0) return "plain";
  var hiddenCallIds = unavailableToolCallIds(msg.parts);
  var map = callResultMap || {};
  var types = [];
  msg.parts.forEach(function(p) {
    if (isPartRenderable(p, role, hiddenCallIds) &&
        !(p.type === "tool_result" && p.data && map[String(p.data.tool_call_id)] !== undefined)) types.push(p.type);
  });


  return types.join(",") + ((msg.model || msg.provider)
    ? "|meta:" + (msg.model || "") + ":" + providerDisplayName(msg.provider)
    : "");
}

export function renderMessages() {
  const area = document.getElementById("agent-msg-area");
  if (!area) return;

  if (selectGuardActive) { selectGuardPending = true; return; }
  var perfT0 = performance.now();
  var prevScrollTop = area.scrollTop;

  if (S.messages.length === 0) {



    if (!area.querySelector(".empty-state")) {
      area.innerHTML = '<div class="empty-state"><span class="empty-state-icon">' + icon("bot", 48) + '</span><span class="empty-state-text">' + _t("开始一个新的对话") + '</span></div>';
    }
    syncWorkingIndicator(area);
    updateScrollBottomBtn();

    scheduleMessageOutline();

    document.dispatchEvent(new CustomEvent("agent-messages-changed"));
    updateSessionStats();
    logRenderPerf(perfT0, 0);
    return;
  }
  if (area.querySelector(".empty-state")) area.innerHTML = "";



  if (lastOpenRoundConv !== S.currentConvId) {
    lastOpenRoundConv = S.currentConvId;
    lastOpenRoundKey = "";
    roundTitleCache.clear();
  }



  var rounds = groupMessagesByRound(S.messages);


  var existingRounds = {};
  Array.prototype.slice.call(area.children).forEach(function(c) {
    if (c.id === "agent-working-indicator") return;


    if (c.classList && (c.classList.contains("warn") || c.classList.contains("info") ||
        (c.classList.contains("error") && !c.hasAttribute("data-adm-local-error")))) return;
    if (c.classList && c.classList.contains("msg-round")) {
      var rk = c.getAttribute("data-roundkey");
      if (rk) existingRounds[rk] = c;
      else c.remove();
      return;
    }

    c.remove();
  });


  var pos = 0;
  rounds.forEach(function(round, roundIdx) {
    var el = existingRounds[round.roundKey];
    if (el) delete existingRounds[round.roundKey];
    if (!el) el = buildRoundNode(round);
    applyRoundState(el, round, roundIdx === rounds.length - 1);


    if (!el.classList.contains("msg-round-collapsed")) {
      var decisionRequest = roundHasDecisionRequest(round);



      var decisionCardKey = null;
      if (decisionRequest) {
        var lastCardKey = roundLastDecisionResultKey(round);
        var roundRunning = roundIdx === rounds.length - 1 && !!S.activeRun && S.activeRun.sessionId === S.currentConvId;
        decisionCardKey = lastCardKey || (roundRunning ? DECISION_PENDING_KEY : null);
      }
      alignMessagesInContainer(getRoundBody(el), round.items, decisionRequest, decisionCardKey);
    }
    var expected = area.children[pos];
    if (expected !== el) area.insertBefore(el, expected || null);
    pos++;
  });


  Object.keys(existingRounds).forEach(function(k) {
    existingRounds[k].remove();
  });



  syncWorkingIndicator(area);



  if (S.manualScrollMode) {
    S.programmaticScroll = true;
    S.lastProgrammaticScroll = Date.now();
    area.scrollTop = prevScrollTop;
    S.programmaticScroll = false;

    updateScrollBottomBtn();
  } else {
    scrollChatToBottom(area);
  }

  scheduleMessageOutline();

  document.dispatchEvent(new CustomEvent("agent-messages-changed"));

  updateSessionStats();
  logRenderPerf(perfT0, S.messages.length);
}




function logRenderPerf(t0, msgCount) {
  var dur = performance.now() - t0;
  if (dur > 50) log.warn("ui.perf", "ui.perf.render_slow", "Message render slow", { ms: Number(dur.toFixed(1)), messages: msgCount });
}















export function onAreaScroll(scroller) {
  var area =  (scroller.closest(".msg-area") || scroller);
  if (S.programmaticScroll) { updateScrollBottomBtn(); return; }
  if (Date.now() - S.lastProgrammaticScroll < 100 && isFullyAtBottom(area)) {
    updateScrollBottomBtn(); return;
  }
  if (isFullyAtBottom(area)) S.manualScrollMode = false;
  else S.manualScrollMode = true;
  updateScrollBottomBtn();
}




export function scrollChatToBottom(area) {
  if (!area) return null;

  if (selectGuardActive) return null;
  S.programmaticScroll = true;
  S.lastProgrammaticScroll = Date.now();
  area.scrollTop = area.scrollHeight;


  var rounds = area.querySelectorAll(".msg-round:not(.msg-round-collapsed)");
  for (var i = 0; i < rounds.length; i++) rounds[i].scrollTop = rounds[i].scrollHeight;
  S.programmaticScroll = false;
  updateScrollBottomBtn(rounds);
  return rounds;
}









export function syncWorkingIndicator(area) {
  area = area || document.getElementById("agent-msg-area");
  if (!area) return;
  var indicator = document.getElementById("agent-working-indicator");
  if (S.activeRun || S.queuedRun) {
    if (!indicator) {
      indicator = document.createElement("div");
      indicator.className = "msg assistant working-indicator";
      indicator.id = "agent-working-indicator";
      indicator.innerHTML =
        '<span class="working-indicator-dot"></span>' +
        '<span class="working-indicator-text">' + _t("正在工作") +
          '<span class="working-indicator-dots"><span></span><span></span><span></span>' +
        '</span></span>';
    }

    if (S.queuedRun && S.queuedRun.sessionId === S.currentConvId) {
      var textEl = indicator.querySelector(".working-indicator-text");
      if (textEl && textEl.firstChild && textEl.firstChild.nodeValue !== _t("排队中")) {
        textEl.firstChild.nodeValue = _t("排队中");
      }
    } else {
      var textEl2 = indicator.querySelector(".working-indicator-text");
      if (textEl2 && textEl2.firstChild && textEl2.firstChild.nodeValue !== _t("正在工作")) {
        textEl2.firstChild.nodeValue = _t("正在工作");
      }
    }


    var host = area.closest ? area.closest(".msg-area-wrap") : null;
    if (!host) host = area.parentElement || area;
    if (indicator.parentNode !== host) host.appendChild(indicator);
    if (area.classList) area.classList.add("has-working-indicator");
  } else if (indicator) {
    indicator.remove();
    if (area.classList) area.classList.remove("has-working-indicator");
  } else if (area.classList) {
    area.classList.remove("has-working-indicator");
  }
}






function buildCallResultMap(items) {
  var map = {};
  var callIds = {};
  if (!Array.isArray(items)) return map;
  for (var i = 0; i < items.length; i++) {
    var m = items[i];
    if (!m || !Array.isArray(m.parts)) continue;
    for (var j = 0; j < m.parts.length; j++) {
      var p = m.parts[j];
      if (p && p.type === "tool_call" && p.data && p.data.id) callIds[String(p.data.id)] = true;
    }
  }
  for (var i2 = 0; i2 < items.length; i2++) {
    var m2 = items[i2];
    if (!m2 || !Array.isArray(m2.parts)) continue;
    for (var j2 = 0; j2 < m2.parts.length; j2++) {
      var p2 = m2.parts[j2];
      if (p2 && p2.type === "tool_result" && p2.data && p2.data.tool_call_id && callIds[String(p2.data.tool_call_id)]) {
        map[String(p2.data.tool_call_id)] = p2;
      }
    }
  }
  return map;
}


function buildToolResultSection(d) {
  var div = document.createElement("div");
  div.className = "msg-tool-result-content";
  div.style.cssText = "padding:8px;font-family:monospace;font-size:11px;color:var(--c-text-2);white-space:pre-wrap;background:var(--c-bg-deep);border-radius:4px;margin-top:4px;max-height:300px;overflow-y:auto;" + (d.is_error ? "color:#ff6b6b;" : "");
  div.textContent = d.content || d.data || "";
  return div;
}




function groupMessagesByRound(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return [];
  var rounds = [];
  var current = null;
  for (var i = 0; i < messages.length; i++) {
    var m = messages[i];
    if (m && m.role === "user") {
      if (current) rounds.push(current);
      var uid = m.id != null ? String(m.id) : ("u" + i);
      current = { roundKey: "r:" + uid, firstUserMsg: m, items: [m] };
    } else {
      if (!current) {
        current = { roundKey: "r:preamble", firstUserMsg: null, items: [] };
      }
      current.items.push(m);
    }
  }
  if (current) rounds.push(current);
  return rounds;
}




function buildRoundNode(round) {
  var div = document.createElement("div");
  div.className = "msg-round";
  div.setAttribute("data-roundkey", round.roundKey);
  if (round.firstUserMsg && round.firstUserMsg.id != null) {
    div.setAttribute("data-user-msgid", String(round.firstUserMsg.id));
  }
  var header = document.createElement("div");
  header.className = "msg-round-header";
  var chevron = document.createElement("span");
  chevron.className = "msg-round-chevron";
  chevron.innerHTML = icon("chevron-right", 14);
  var title = document.createElement("span");
  title.className = "msg-round-title";
  header.appendChild(chevron);
  header.appendChild(title);





  if (round.firstUserMsg && round.firstUserMsg.id != null) {
    var undoBtn = document.createElement("button");
    undoBtn.type = "button";
    undoBtn.className = "msg-round-undo";
    undoBtn.innerHTML = icon("rotate-ccw", 13);
    undoBtn.title = _t("撤销这一轮对话");
    undoBtn.addEventListener("click", function(e) {
      e.stopPropagation();
      undoToRound(div.getAttribute("data-user-msgid") || "");
    });
    header.appendChild(undoBtn);
  }
  var body = document.createElement("div");
  body.className = "msg-round-body";
  header.addEventListener("click", function() {


    var willOpen = div.classList.contains("msg-round-collapsed");
    var ref =  (div);
    ref._admRoundOpen = willOpen;
    div.classList.toggle("msg-round-collapsed", !willOpen);


    if (willOpen) {
      S.manualScrollMode = true;
      renderMessages();
    }
  });


  div.addEventListener("contextmenu", function(e) {
    var t = e.target;
    if (t !== div && t !== body) return;
    if (div.classList.contains("msg-round-collapsed")) return;
    e.preventDefault();
     (div)._admRoundOpen = false;
    div.classList.add("msg-round-collapsed");
  });



  div.addEventListener("scroll", function() { onAreaScroll(div); }, { passive: true });
  div.appendChild(header);
  div.appendChild(body);
  return div;
}


function getRoundBody(roundEl) {
  var body = roundEl.querySelector(":scope > .msg-round-body");
  return body || roundEl;
}






var roundTitleCache = new Map();
var ROUND_TITLE_CACHE_LIMIT = 300;

function roundTitleSig(round) {
  var m = round && round.firstUserMsg;
  if (!m) return "none";
  var len = typeof m.content === "string" ? m.content.length : 0;
  if (!len && Array.isArray(m.parts)) {
    for (var i = 0; i < m.parts.length; i++) {
      var p = m.parts[i];
      if (p && p.type === "text" && p.data) { len = String(p.data.text || "").length; break; }
    }
  }
  return String(m.id == null ? "" : m.id) + ":" + len + ":" + (m.updated_at || 0) + ":" + (m.created_at || 0);
}

function computeRoundTitleText(round) {
  var m = round.firstUserMsg;
  var text = "";
  if (m) {
    if (typeof m.content === "string" && m.content) text = m.content;
    else if (Array.isArray(m.parts)) {
      for (var i = 0; i < m.parts.length; i++) {
        var p = m.parts[i];
        if (p && p.type === "text" && p.data && p.data.text) { text = p.data.text; break; }
      }
    }
    text = stripDecisionControlText(text);
    var info = splitSystemInfo(text);
    if (info) text = info.text || "";
  }
  text = String(text).replace(/\s+/g, " ").trim();
  return text || (m ? "" : _t("系统消息"));
}

function roundTitleText(round) {
  var key = (round && round.roundKey) || "";
  var sig = roundTitleSig(round);
  var hit = roundTitleCache.get(key);
  if (hit && hit.sig === sig) return hit.text;
  var text = computeRoundTitleText(round);
  if (roundTitleCache.size >= ROUND_TITLE_CACHE_LIMIT) roundTitleCache.clear();
  roundTitleCache.set(key, { sig: sig, text: text });
  return text;
}






export function roundOutlineEntries(messages) {
  var rounds = groupMessagesByRound(messages);
  var out = [];
  for (var i = 0; i < rounds.length; i++) {
    var r = rounds[i];
    if (!r.firstUserMsg) continue;
    var user = r.firstUserMsg;
    out.push({
      key: r.roundKey,
      title: roundTitleText(r) || _t("（无文字内容）"),
      createdAt: user.created_at || user.updated_at || "",
    });
  }
  return out;
}

function roundHasDecisionRequest(round) {
  var items = round.items || (round.firstUserMsg ? [round.firstUserMsg] : []);
  for (var i = 0; i < items.length; i++) {
    var m = items[i];
    if (!m) continue;

    if (m.role === "user" && messageHasDecisionRequest(m)) return true;

    if (m.role !== "user" && messageHasDecisionResult(m)) return true;
  }


  return getActiveDecisionMode() !== "text";
}

function messageHasDecisionRequest(msg) {
  var text = "";
  if (typeof msg.content === "string" && msg.content) text = msg.content;
  else if (Array.isArray(msg.parts)) {
    for (var i = 0; i < msg.parts.length; i++) {
      var p = msg.parts[i];
      if (p && p.type === "text" && p.data && p.data.text) { text = p.data.text; break; }
    }
  }
  return /<adm_decision_request>/i.test(text);
}


function messageHasDecisionResult(msg) {
  if (!msg || msg.role === "user") return false;
  if (typeof msg.content === "string" && msg.content && parseDecisionResult(msg.content)) return true;
  return lastDecisionResultPartIdx(msg.parts) >= 0;
}



function lastDecisionResultPartIdx(parts) {
  if (!Array.isArray(parts)) return -1;
  var found = -1;
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i];
    if (!p) continue;
    if (p.type === "decision") { found = i; continue; }
    if (p.type === "text" && p.data && parseDecisionResult(p.data.text || "")) found = i;
  }
  return found;
}



function roundLastDecisionResultKey(round) {
  var items = round.items || (round.firstUserMsg ? [round.firstUserMsg] : []);
  var found = null;
  for (var i = 0; i < items.length; i++) {
    if (messageHasDecisionResult(items[i])) found = String(items[i].id || ("idx" + i));
  }
  return found;
}



var DECISION_HIDDEN_PART_TYPES = ["text", "reasoning", "tool_call", "tool_result", "shell_command"];



var DECISION_PENDING_KEY = "\u0000adm-decision-pending";




var lastOpenRoundKey = "";
var lastOpenRoundConv = "";




function applyRoundState(el, round, isLastRound) {
  var active = isLastRound &&
    ((S.activeRun && S.activeRun.sessionId === S.currentConvId) ||
     (S.queuedRun && S.queuedRun.sessionId === S.currentConvId));
  if (active) lastOpenRoundKey = round.roundKey;
  var ref =  (el);
  var open = (ref._admRoundOpen !== undefined) ? ref._admRoundOpen : (round.roundKey === lastOpenRoundKey);
  el.classList.toggle("msg-round-collapsed", !open);
  var header = el.querySelector(":scope > .msg-round-header");
  var titleEl = header ? header.querySelector(".msg-round-title") : null;
  if (titleEl) {
    var t = roundTitleText(round);
    if (titleEl.textContent !== t) titleEl.textContent = t;
  }


  syncRoundUndoState(el);
}




function alignMessagesInContainer(container, items, allowDecision, decisionCardKey) {


  var callResultMap = buildCallResultMap(items);
  var keySet = {};
  items.forEach(function(m, i) { keySet[String(m.id || ("idx" + i))] = true; });

  var existing = {};
  Array.prototype.slice.call(container.children).forEach(function(c) {


    if (c.id === "agent-working-indicator") return;
    if (c.classList && (c.classList.contains("warn") || c.classList.contains("info") ||
        (c.classList.contains("error") && !c.hasAttribute("data-adm-local-error")))) return;
    var mid = c.getAttribute ? c.getAttribute("data-msgid") : null;
    if (mid && keySet[mid] && !existing[mid]) existing[mid] = c;
    else c.remove();
  });

  var pos = 0;
  items.forEach(function(msg, msgIdx) {
    var key = String(msg.id || ("idx" + msgIdx));
    var el = existing[key];
    if (el) delete existing[key];
    var decisionState = decisionCardKey || null;
    if (!(el && el._admMsgRef === msg && el._admDecisionKey === decisionState)) {
      var sig = msgSignature(msg);
      if (el && el._admSig === sig && el._admDecisionKey === decisionState) {

      } else if (el && tryAppendMessageParts(el, msg, callResultMap, allowDecision, decisionCardKey) &&
                 updateMessageNode(el, msg, callResultMap, allowDecision, decisionCardKey)) {


        el._admSig = sig;
        el._admDecisionKey = decisionState;
      } else if (el && updateMessageNode(el, msg, callResultMap, allowDecision, decisionCardKey)) {
        el._admSig = sig;
        el._admDecisionKey = decisionState;
      } else {
        var fresh = buildMessageNode(msg, key, callResultMap, allowDecision, decisionCardKey);
        if (!fresh) { if (el) el.remove(); return; }
         (fresh)._admSig = sig;
         (fresh)._admDecisionKey = decisionState;
        if (el) {


          var openKeys = {};
          el.querySelectorAll("details[data-key][open]").forEach(function(d) {
            if (!d.classList.contains("msg-reasoning")) {
              openKeys[d.getAttribute("data-key")] = true;
            }
          });

           (fresh)._admDetailsState =  (el)._admDetailsState;
          if ( (el)._admDetailsState) {
            fresh.querySelectorAll("details.msg-reasoning[data-key]").forEach(function(d) {
              var us =  (el)._admDetailsState[d.getAttribute("data-key")];
              if (us !== undefined) {
                 (d).open = us;

                if (us) ensureReasoningBody(d);
              }
            });
          }
          fresh.querySelectorAll("details[data-key]").forEach(function(d) { if (openKeys[d.getAttribute("data-key")])  (d).open = true; });
          el.replaceWith(fresh);
        }
        el = fresh;
      }
      var refEl = (el);
      refEl._admMsgRef = msg;
    }
    var expected = container.children[pos];
    if (expected !== el) container.insertBefore(el, expected || null);
    pos++;
  });




  container.querySelectorAll("details.msg-tool-call[data-call-id]").forEach(function(det) {
    var rp = callResultMap[det.getAttribute("data-call-id")] || null;
    if (det._admResultRef === rp) return;
    det._admResultRef = rp;
    var sec = det.querySelector(":scope > .msg-tool-result-content");
    var summary = det.firstElementChild;
    if (rp && rp.data) {
      var rTxt = rp.data.content || rp.data.data || "";
      if (!sec) det.appendChild(buildToolResultSection(rp.data));
      else if (sec.textContent !== rTxt) sec.textContent = rTxt;
      if (summary) {
        var failed = !!rp.data.is_error;
        var retryable = failed && toolRetryHint(rp.data);
        summary.innerHTML = iconSummary("wrench", (det.getAttribute("data-tool-name") || "tool") + toolStatusSuffix(true, failed, retryable));
        if (failed) summary.style.color = toolStatusColor(retryable);
      }
    } else {
      if (sec) sec.remove();

      if (summary && (summary.style.color === "rgb(255, 107, 107)" || summary.style.color === "rgb(240, 160, 32)")) summary.style.color = "";
    }
  });
}






function tryAppendMessageParts(el, msg, callResultMap, allowDecision, decisionCardKey) {
  if (!Array.isArray(msg.parts) || msg.parts.length === 0) return false;
  var role = msg.role || "assistant";
  if (decisionCardKey && role !== "user") return false;
  var hiddenCallIds = unavailableToolCallIds(msg.parts);
  var map = callResultMap || {};
  var wanted = [];
  for (var i = 0; i < msg.parts.length; i++) {
    var part = msg.parts[i];
    if (!isPartRenderable(part, role, hiddenCallIds)) continue;
    if (part.type === "tool_result" && part.data && map[String(part.data.tool_call_id)] !== undefined) continue;
    wanted.push({ part: part, idx: i });
  }
  var existing = el.querySelectorAll(":scope > [data-pk]");
  if (!existing.length || existing.length >= wanted.length) return false;
  for (var k = 0; k < existing.length; k++) {
    if (existing[k].getAttribute("data-ptype") !== wanted[k].part.type) return false;
    if (existing[k].getAttribute("data-pk") !== String(wanted[k].idx)) return false;
  }


  var struct = msgStructSig(msg, role, map);
  var prevStruct = el._admStruct || "";
  var metaAt = struct.indexOf("|meta:");
  var prevMetaAt = prevStruct.indexOf("|meta:");
  if ((metaAt >= 0 ? struct.slice(metaAt) : "") !== (prevMetaAt >= 0 ? prevStruct.slice(prevMetaAt) : "")) return false;

  var anchor = el.querySelector(":scope > .msg-fold-badge");
  var thinkingOpen = msgThinkingOpen(msg.parts);
  for (var j = existing.length; j < wanted.length; j++) {
    var w = wanted[j];
    var resultPart = null;
    if (w.part.type === "tool_call" && w.part.data && w.part.data.id) {
      resultPart = map[String(w.part.data.id)] || null;
    }
    var partEl = buildPartElement(w.part, w.idx, role, el.getAttribute("data-msgid"), el, thinkingOpen, resultPart, allowDecision);
    if (!partEl) return false;
    partEl.setAttribute("data-pk", String(w.idx));
    partEl.setAttribute("data-ptype", w.part.type);
    el.insertBefore(partEl, anchor || null);
  }
  el._admStruct = struct;
  return true;
}






function msgThinkingOpen(parts) {
  if (!Array.isArray(parts)) return false;
  var hasThinking = false, hasText = false, hasFinish = false;
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i];
    if (!p || !p.type) continue;
    if (p.type === "reasoning") hasThinking = true;
    else if (p.type === "text" && ((p.data && (p.data.text || "")) || "") !== "") hasText = true;
    else if (p.type === "finish") hasFinish = true;
  }
  return hasThinking && !hasText && !hasFinish;
}





function providerDisplayName(key) {
  if (!key) return "";
  var disk =  (S.providers || []);
  var snap =  (S.serverProviders || []);
  var d = disk.find(function(p) { return p && p.key === key && p.name; });
  if (d) return d.name;
  var s = snap.find(function(sp) { return sp && sp.id === key && sp.name; });
  if (s) return s.name;
  return key;
}




function buildMessageMeta(msg) {
  if (!msg.model && !msg.provider) return null;
  var meta = document.createElement("div");
  meta.className = "msg-meta";
  var metaParts = [];
  if (msg.model) metaParts.push(msg.model);
  var providerLabel = providerDisplayName(msg.provider);
  if (providerLabel && providerLabel.toLowerCase() !== String(msg.model || "").toLowerCase()) {
    metaParts.push(providerLabel);
  }
  if (msg.created_at) metaParts.push(formatTime(msg.created_at));
  meta.textContent = metaParts.join(" · ");
  return meta;
}


function buildMessageNode(msg, key, callResultMap, allowDecision, decisionCardKey) {
  var role = msg.role || "assistant";

  var decisionHide = !!decisionCardKey && role !== "user";
  var decisionCardHere = decisionCardKey === key;
  var div = document.createElement("div");
  div.className = "msg " + role;
  div.setAttribute("data-msgid", key);


  var meta = buildMessageMeta(msg);
  if (meta) div.appendChild(meta);

  if (msg._streaming && msg.content) {

    if (decisionHide) {

      if (!decisionCardHere || !parseDecisionResult(msg.content)) return null;
      appendDecisionResult(div, msg.content);
    } else {
      renderTextBody(div, msg.content, role, allowDecision);
    }
  } else if (msg.parts && Array.isArray(msg.parts) && msg.parts.length > 0) {
    renderMessageParts(div, msg.parts, role, key, div, callResultMap, allowDecision, decisionCardKey);
  } else if (msg.content) {

    if (decisionHide) {
      if (!decisionCardHere || !parseDecisionResult(msg.content)) return null;
      appendDecisionResult(div, msg.content);
    } else {
      renderTextBody(div, msg.content, role, allowDecision);
    }
  } else {
    return null;
  }



  if (div.childNodes.length === 0 || (meta && div.childNodes.length === 1)) return null;


  if (msg._fold) {
    var foldBadge = document.createElement("span");
    foldBadge.className = "msg-fold-badge";
    foldBadge.textContent = _t("插入中");
    div.appendChild(foldBadge);
  }



  if (msg._error) div.setAttribute("data-adm-local-error", "1");

   (div)._admStruct = msgStructSig(msg, role, callResultMap);
  return div;
}


function updateMessageNode(el, msg, callResultMap, allowDecision, decisionCardKey) {
  var role = msg.role || "assistant";


  if (decisionCardKey && role !== "user") return false;
  var struct = msgStructSig(msg, role, callResultMap);
  if (struct === "plain" || el._admStruct !== struct) return false;
  var partEls = el.querySelectorAll(":scope > [data-pk]");
  var hiddenCallIds = unavailableToolCallIds(msg.parts);
  var map = callResultMap || {};
  var pi = 0;
  for (var i = 0; i < msg.parts.length; i++) {
    var part = msg.parts[i];
    if (!isPartRenderable(part, role, hiddenCallIds)) continue;

    if (part.type === "tool_result" && part.data && map[String(part.data.tool_call_id)] !== undefined) continue;
    var pe = partEls[pi++];
    if (!pe || pe.getAttribute("data-ptype") !== part.type) return false;
    var d = part.data || {};
    switch (part.type) {
      case "text":
        if (hasDecisionSyntax(d.text || "")) {
          var decisionPart = buildPartElement(part, i, role, el.getAttribute("data-msgid"), el, msgThinkingOpen(msg.parts), null, allowDecision);
          if (!decisionPart) return false;
          decisionPart.setAttribute("data-pk", String(i));
          decisionPart.setAttribute("data-ptype", part.type);
          pe.replaceWith(decisionPart);
          break;
        }
        if (role === "user" && splitSystemInfo(d.text || "")) {


          var wasOpen = pe.querySelector("details[data-key][open]");
          var np = buildPartElement(part, i, role, el.getAttribute("data-msgid"), el, msgThinkingOpen(msg.parts), null, allowDecision);
          if (!np) return false;
          np.setAttribute("data-pk", String(i));
          np.setAttribute("data-ptype", part.type);
          pe.replaceWith(np);
          if (wasOpen) {
            var nd = np.querySelector("details[data-key]");
            if (nd)  (nd).open = true;
          }
          break;
        }

        scheduleMarkdownText(pe, d.text || "");
        break;
      case "reasoning":




        var thinkingNow = msgThinkingOpen(msg.parts);
        var peRef =  (pe);
        var think = peRef._admThink;
        if (!think) return false;
        think.text = d.thinking || "";
        think.thinking = thinkingNow;
        updateReasoningSummary(pe);
        var rKey = el.getAttribute("data-msgid") + ":" + i;
        var rState = el._admDetailsState ? el._admDetailsState[rKey] : undefined;
        if (liveReasoningEnabled()) {
          if (!think.built) ensureReasoningBody(pe);
          if (rState === undefined) pe.open = thinkingNow;
        }
        if (!think.built) { think.dirty = true; break; }
        if (!pe.open) { think.dirty = true; break; }
        var rcEl = peRef._admBody;
        if (!rcEl) { think.dirty = true; break; }
        var rcRef =  (rcEl);
        if (rcRef._admMdPlain && !thinkingNow) {

          cancelScheduledMarkdown(rcEl);
          rcRef._admMdPlain = false;
          rcRef._admMdText = think.text;
          rcRef._admMdFence = endsInOpenFence(think.text);
          rcEl.innerHTML = renderMarkdown(think.text);
        } else {


          var plainDom = rcEl.childNodes.length === 0 ||
            (rcEl.childNodes.length === 1 && rcEl.firstChild && rcEl.firstChild.nodeType === 3);
          rcRef._admMdPlain = thinkingNow && plainDom;
          scheduleMarkdownText(rcEl, think.text);
        }
        break;
      case "tool_call":
        var ts = pe.firstElementChild;
        var rp = map[String(d.id)] || null;
        var peRef = (pe);
        if (ts) {
          var failed = !!(rp && rp.data && rp.data.is_error);
          var retryable = failed && toolRetryHint(rp.data);
          var summaryHtml = iconSummary("wrench", (d.name || "tool") + toolStatusSuffix(d.finished !== false || !!rp, failed, retryable));
          if (peRef._admSummaryHtml !== summaryHtml) {
            ts.innerHTML = summaryHtml;
            peRef._admSummaryHtml = summaryHtml;
          }
          if (failed) ts.style.color = toolStatusColor(retryable);
        }

        var ti = pe.querySelector(":scope > .msg-tool-input");
        if (ti) {
          var tiRef = (ti);
          var rawInput = d.input || "";
          if (tiRef._admInputRaw !== rawInput) {
            tiRef._admInputRaw = rawInput;
            try { ti.textContent = _t("输入: ") + JSON.stringify(JSON.parse(rawInput || "{}"), null, 2); }
            catch (_) { ti.textContent = _t("输入: ") + rawInput; }
          }
        }

        var sec = pe.querySelector(":scope > .msg-tool-result-content");
        if (rp && rp.data) {
          var rTxt = rp.data.content || rp.data.data || "";
          if (!sec) {
            pe.appendChild(buildToolResultSection(rp.data));
          } else if (sec.textContent !== rTxt) {
            sec.textContent = rTxt;
          }
        } else if (sec) {
          sec.remove();
        }
        break;
      case "tool_result":
        var rs = pe.firstElementChild;
        if (rs) {
          rs.innerHTML = iconSummary(d.is_error ? "x-circle" : "check-circle", (d.name || "tool") + " " + _t("结果"));
          rs.style.color = d.is_error ? "#ff6b6b" : "#43a047";
        }
        var rc = pe.lastElementChild;
        if (rc && rc.tagName !== "SUMMARY") rc.textContent = d.content || d.data || "";
        break;
      case "finish":
        pe.textContent = "── " + (d.reason || _t("完成")) + " ──";
        break;
      case "image_url":
        if (pe.getAttribute("src") !== (d.url || "")) pe.setAttribute("src", d.url || "");
        break;
      case "binary":
        pe.innerHTML = icon("paperclip", 12) + " " + escapeHtml(_t("附件: ") + (d.path || d.Path || "file") + " (" + (d.mime_type || d.MIMEType || "unknown") + ")");
        break;
      default:

        var np = buildPartElement(part, i, role, el.getAttribute("data-msgid"), el, msgThinkingOpen(msg.parts));
        if (!np) return false;
        np.setAttribute("data-pk", String(i));
        np.setAttribute("data-ptype", part.type);
        pe.replaceWith(np);
    }
  }
  return true;
}



function renderMessageParts(container, parts, role, msgKey, msgEl, callResultMap, allowDecision, decisionCardKey) {
  var hiddenCallIds = unavailableToolCallIds(parts);
  var decisionHide = !!decisionCardKey && role !== "user";

  var cardPartIdx = decisionHide && decisionCardKey === msgKey ? lastDecisionResultPartIdx(parts) : -1;
  var thinkingOpen = msgThinkingOpen(parts);
  var map = callResultMap || {};
  parts.forEach(function(part, partIdx) {
    if (!isPartRenderable(part, role, hiddenCallIds)) return;

    if (part.type === "tool_result" && part.data && map[String(part.data.tool_call_id)] !== undefined) return;

    if (decisionHide && DECISION_HIDDEN_PART_TYPES.indexOf(part.type) >= 0 && partIdx !== cardPartIdx) return;
    var resultPart = null;
    if (part.type === "tool_call" && part.data && part.data.id) {
      resultPart = map[String(part.data.id)] || null;
    }
    var el = buildPartElement(part, partIdx, role, msgKey, msgEl, thinkingOpen, resultPart, allowDecision);
    if (!el) return;
    el.setAttribute("data-pk", String(partIdx));
    el.setAttribute("data-ptype", part.type);
    container.appendChild(el);
  });
}


function buildSystemInfoEl(info, partKey) {
  var details = document.createElement("details");
  details.className = "msg-attach-info";
  details.setAttribute("data-key", partKey);
  var summary = document.createElement("summary");
  summary.innerHTML = icon("paperclip", 12) + " " + escapeHtml(_t("附件: ") + (info.names.length > 0 ? info.names.join(", ") : "?"));
  summary.style.cssText = "cursor:pointer;font-size:12px;color:var(--c-text-3);";
  details.appendChild(summary);
  var body = document.createElement("div");
  body.style.cssText = "padding:8px;font-size:12px;color:var(--c-text-2);white-space:pre-wrap;background:var(--c-bg-deep);border-radius:4px;margin-top:4px;";
  body.textContent = info.hints.join("\n");
  details.appendChild(body);
  return details;
}


function textDecisionResult(text) {
  return parseDecisionResult(text);
}


function textDecisionState(text, role) {
  if (!text || role === "user") return { decision: null, replay: null };
  return { decision: parseDecisionResult(text), replay: decisionReplayFromText(text) };
}



function stripLegacyDecisionReplay(replay) {
  var text = replay.before + replay.after;
  for (var next = decisionReplayFromText(text); next; next = decisionReplayFromText(text)) {
    text = next.before + next.after;
  }
  return text.replace(/\n{3,}/g, "\n\n").trim();
}




function renderTextBody(container, text, role, allowDecision) {
  var st = textDecisionState(text, role);
  var body = st.replay ? stripLegacyDecisionReplay(st.replay)
    : (allowDecision ? stripDecisionControlText(text) : stripDecisionRequestText(text));
  if (st.decision) body = "";
  if (body) container.innerHTML = renderMarkdown(body);
  if (st.decision) appendDecisionCard(container, st.decision);
  return body;
}




function buildPartElement(part, partIdx, role, msgKey, msgEl, thinkingOpen, resultPart, allowDecision) {
  var partType = part.type;
  var partData = part.data || {};
  var partKey = (msgKey || "") + ":" + partIdx;

  switch (partType) {
    case "decision":

      var decisionWrap = document.createElement("div");
      decisionWrap.className = "msg-decision";
      if (appendDecisionCard(decisionWrap, decisionFromPart(partData))) return decisionWrap;

      decisionWrap.appendChild(buildDecisionRawBlock(partData.raw || JSON.stringify(partData, null, 2)));
      return decisionWrap;

    case "text":
      var textDiv = document.createElement("div");
      textDiv.className = "msg-text";
      var rawText = partData.text || "";
      if (role === "user") {


        var userText = allowDecision ? stripDecisionControlText(rawText) : stripDecisionRequestText(rawText);
        var info = splitSystemInfo(userText);
        if (info) {
          var mdDiv = document.createElement("div");
          mdDiv.innerHTML = renderMarkdown(info.text || "");
          textDiv.appendChild(mdDiv);
          textDiv.appendChild(buildSystemInfoEl(info, partKey + ":sys"));
          if (allowDecision) appendDecisionResult(textDiv, rawText);
           (textDiv)._admMdText = rawText;
          return textDiv;
        }
      }


      var renderedBody = renderTextBody(textDiv, rawText, role, allowDecision);
      var textRef =  (textDiv);
      textRef._admMdText = renderedBody;
      textRef._admMdFence = endsInOpenFence(renderedBody);
      return textDiv;

    case "reasoning":
      var details = document.createElement("details");
      details.className = "msg-reasoning";
      details.setAttribute("data-key", partKey);


      var userState = msgEl && msgEl._admDetailsState ? msgEl._admDetailsState[partKey] : undefined;
      var liveReasoning = liveReasoningEnabled();
      details.open = (userState !== undefined) ? userState : (liveReasoning && !!thinkingOpen);
      var detailsRef =  (details);
      detailsRef._admThink = {
        text: partData.thinking || "",
        thinking: !!thinkingOpen,
        built: false,
        dirty: true,
        summaryKind: "",
        summaryLen: -1
      };
      detailsRef._admSummary = document.createElement("summary");
      detailsRef._admSummary.className = "msg-reasoning-summary";
      details.appendChild(detailsRef._admSummary);
      updateReasoningSummary(details);
      (function(d, key, mEl) {
        d.addEventListener("toggle", function() {
          if (mEl) {
            if (!mEl._admDetailsState) mEl._admDetailsState = {};
            mEl._admDetailsState[key] = d.open;
          }
          if (d.open) ensureReasoningBody(d);
        });
      })(details, partKey, msgEl);

      if (liveReasoning || details.open) ensureReasoningBody(details);
      return details;

    case "tool_call":
      var toolDetails = document.createElement("details");
      toolDetails.className = "msg-tool-call";
      toolDetails.setAttribute("data-key", partKey);
      if (partData.id) toolDetails.setAttribute("data-call-id", String(partData.id));
      toolDetails.setAttribute("data-tool-name", partData.name || "tool");
      var toolSummary = document.createElement("summary");
      var finished = partData.finished !== false;
      var failed = !!(resultPart && resultPart.data && resultPart.data.is_error);
      var retryable = failed && toolRetryHint(resultPart.data);
      toolSummary.innerHTML = iconSummary("wrench", (partData.name || "tool") + toolStatusSuffix(finished, failed, retryable));
      toolSummary.style.cssText = "cursor:pointer;font-size:12px;color:var(--c-text-3);";

      if (failed) toolSummary.style.color = toolStatusColor(retryable);
      toolDetails.appendChild(toolSummary);
      var toolInput = document.createElement("div");
      toolInput.className = "msg-tool-input";
      toolInput.style.cssText = "padding:8px;font-family:monospace;font-size:11px;color:var(--c-text-2);white-space:pre-wrap;background:var(--c-bg-deep);border-radius:4px;margin-top:4px;";
      try {
        toolInput.textContent = _t("输入: ") + JSON.stringify(JSON.parse(partData.input || "{}"), null, 2);
      } catch (_) {
        toolInput.textContent = _t("输入: ") + (partData.input || "");
      }
      toolDetails.appendChild(toolInput);

      if (resultPart && resultPart.data) {
        toolDetails.appendChild(buildToolResultSection(resultPart.data));
      }
      return toolDetails;

    case "tool_result":
      var resultDetails = document.createElement("details");
      resultDetails.className = "msg-tool-result";
      resultDetails.setAttribute("data-key", partKey);
      var resultSummary = document.createElement("summary");
      var isError = partData.is_error;
      resultSummary.innerHTML = iconSummary(isError ? "x-circle" : "check-circle", (partData.name || "tool") + " " + _t("结果"));
      resultSummary.style.cssText = "cursor:pointer;font-size:12px;color:" + (isError ? "#ff6b6b" : "#43a047") + ";";
      resultDetails.appendChild(resultSummary);
      var resultContent = document.createElement("div");
      resultContent.style.cssText = "padding:8px;font-family:monospace;font-size:11px;color:var(--c-text-2);white-space:pre-wrap;background:var(--c-bg-deep);border-radius:4px;margin-top:4px;max-height:300px;overflow-y:auto;";
      resultContent.textContent = partData.content || partData.data || "";
      resultDetails.appendChild(resultContent);
      return resultDetails;

    case "finish":

      var finishDiv = document.createElement("div");
      finishDiv.className = "msg-finish";
      finishDiv.style.cssText = "border-top:1px solid var(--c-border);padding-top:4px;margin-top:4px;font-size:11px;color:var(--c-text-4);";
      var reasonMap = {
        end_turn: "本轮执行完成",
        max_tokens: "达到 Token 上限",
        tool_use: "工具调用",
        canceled: "已取消",
        error: "执行出错",
        unknown: "未知状态"
      };
      var reasonKey = reasonMap[partData.reason] || "本轮执行完成";
      finishDiv.textContent = "── " + _t(reasonKey) + " ──";
      return finishDiv;

    case "shell_command":
      var shellDiv = document.createElement("div");
      shellDiv.className = "msg-shell-command";
      shellDiv.style.cssText = "font-family:monospace;font-size:11px;background:var(--c-bg-deep);border-radius:4px;padding:8px;margin-top:4px;";
      var cmdDiv = document.createElement("div");
      cmdDiv.style.cssText = "color:var(--c-accent);";
      cmdDiv.textContent = "$ " + (partData.command || "");
      shellDiv.appendChild(cmdDiv);
      if (partData.output) {
        var outDiv = document.createElement("div");
        outDiv.style.cssText = "color:var(--c-text-2);white-space:pre-wrap;margin-top:4px;";
        outDiv.textContent = partData.output;
        shellDiv.appendChild(outDiv);
      }
      if (partData.exit_code !== undefined) {
        var exitDiv = document.createElement("div");
        exitDiv.style.cssText = "color:var(--c-text-4);margin-top:4px;";
        exitDiv.textContent = _t("退出码: ") + partData.exit_code;
        shellDiv.appendChild(exitDiv);
      }
      return shellDiv;

    case "image_url":
      var img = document.createElement("img");
      img.src = partData.url || "";
      img.style.cssText = "max-width:300px;border-radius:8px;margin-top:4px;";
      return img;

    case "binary":
      var binDiv = document.createElement("div");
      binDiv.style.cssText = "font-size:12px;color:var(--c-text-3);padding:4px 0;";
      binDiv.innerHTML = icon("paperclip", 12) + " " + escapeHtml(_t("附件: ") + (partData.path || partData.Path || "file") + " (" + (partData.mime_type || partData.MIMEType || "unknown") + ")");
      return binDiv;

    default:

      var unknownDiv = document.createElement("div");
      unknownDiv.style.cssText = "font-size:11px;color:var(--c-text-4);";
      unknownDiv.textContent = JSON.stringify(part);
      return unknownDiv;
  }
}




export function renderTodos(todos) {
  if (S.currentConv) {
    store.setCurrentConv(store.activeWsId, Object.assign({}, S.currentConv, { todos: todos || [] }));
  }
  var panel = document.getElementById("agent-todos-panel");
  var listEl = document.getElementById("agent-todos-list");
  var progressEl = document.getElementById("agent-todos-progress");
  if (!panel || !listEl || !progressEl) return;

  if (!Array.isArray(todos) || todos.length === 0) {
    panel.style.display = "none";
    listEl.innerHTML = "";
    return;
  }

  var done = todos.filter(function(t) { return t.status === "completed"; }).length;
  progressEl.textContent = " " + done + "/" + todos.length;
  panel.style.display = "";
  panel.classList.toggle("collapsed", !!S.todosCollapsed);

  listEl.innerHTML = "";
  todos.forEach(function(t) {
    var status = t.status === "completed" || t.status === "in_progress" ? t.status : "pending";
    var iconHtml = status === "completed" ? icon("check", 13) : (status === "in_progress" ? icon("circle-dot", 13) : icon("circle", 13));

    var text = status === "in_progress" && t.active_form ? t.active_form : (t.content || "");
    var item = document.createElement("div");
    item.className = "todo-item " + status;
    item.innerHTML = '<span class="todo-item-icon">' + iconHtml + '</span><span class="todo-item-text"></span>';
    item.querySelector(".todo-item-text").textContent = text;
    listEl.appendChild(item);
  });
}
