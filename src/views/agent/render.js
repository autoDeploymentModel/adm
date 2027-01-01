
import { t as _t, tV } from "../../i18n.js";
import { icon } from "../../icons.js";
import { S, store } from "./store.js";
import { renderMarkdown, formatTime, splitSystemInfo, isFullyAtBottom, escapeHtml } from "./utils.js";
import { updateScrollBottomBtn, reportError, updateSessionStats } from "./ui.js";
import { scheduleMessageOutline } from "./session.js";
import { undoToRound, syncRoundUndoState } from "./undo.js";
import { ensureRoundLoaded, loadEarlierRound } from "./rounds.js";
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

var MSG_GAP = 16;
var ROUND_GAP = 12;
var ROUND_AREA_PAD_TOP = 12;
var EST_MSG_HEIGHT = 72;
var ROUND_OVERSCAN_MIN = 600;
var collapsedRoundDefaultH = 42;
var roundModel = { convId: null, msgsArray: null, refs: [], rounds: [], indexByKey: {} };
var roundStateOpen = new Map();
var roundHeights = new Map();
var roundScrollTops = new Map();
var roundPlaceholders = new Map();
var mountedRounds = new Map();
var pinnedRounds = new Map();
var msgHeights = new Map();
var detailsStateByMsg = new Map();
var roundResizeObserver = null;
var lastDecisionMode = "";
var areaScrollSyncRaf = 0;
var roundScrollSyncRaf = 0;
var pendingRoundScrollEls = [];
var scrollSyncSuppressUntil = 0;

function roundItems(round) {
  if (!round) return [];
  if (Array.isArray(round.items)) return round.items;
  var msgs = S.messages || [];
  var start = round.start || 0;
  var end = round.end == null ? msgs.length : round.end;
  return msgs.slice(start, end);
}

function msgKeyOf(items, idx) {
  var m = items[idx] || {};
  return String(m.id || ("idx" + idx));
}

function detailsStateValue(msgKey, partKey) {
  if (!msgKey) return undefined;
  var st = detailsStateByMsg.get(String(msgKey));
  return st ? st[partKey] : undefined;
}

function setDetailsState(msgKey, partKey, open) {
  if (!msgKey) return;
  var k = String(msgKey);
  var st = detailsStateByMsg.get(k);
  if (!st) { st = {}; detailsStateByMsg.set(k, st); }
  st[partKey] = !!open;
}

function rebuildRoundModel(msgs) {
  roundModel.convId = S.currentConvId || "";
  roundModel.msgsArray = msgs;
  roundModel.refs = msgs.slice();
  var rounds = [];
  var indexByKey = {};
  var current = null;
  for (var i = 0; i < msgs.length; i++) {
    var m = msgs[i];
    if (m && m.role === "user") {
      var uid = m.id != null ? String(m.id) : ("u" + i);
      current = { roundKey: "r:" + uid, firstUserMsg: m, start: i, end: i + 1 };
      rounds.push(current);
      indexByKey[current.roundKey] = current;
    } else {
      if (!current) {
        current = { roundKey: "r:preamble", firstUserMsg: null, start: i, end: i };
        rounds.push(current);
        indexByKey[current.roundKey] = current;
      }
      current.end = i + 1;
    }
  }
  roundModel.rounds = rounds;
  roundModel.indexByKey = indexByKey;
}

function findRoundForIndex(idx) {
  var rounds = roundModel.rounds;
  var lo = 0;
  var hi = rounds.length - 1;
  while (lo <= hi) {
    var mid = (lo + hi) >> 1;
    var r = rounds[mid];
    if (idx < r.start) hi = mid - 1;
    else if (idx >= r.end) lo = mid + 1;
    else return r;
  }
  return null;
}

function syncRoundModel() {
  var msgs = S.messages || [];
  var convId = S.currentConvId || "";
  if (roundModel.convId !== convId || !roundModel.msgsArray || msgs.length < roundModel.refs.length) {
    rebuildRoundModel(msgs);
    return { full: true, dirty: null, struct: true };
  }
  if (msgs === roundModel.msgsArray) return { full: false, dirty: null, struct: false };
  var oldLen = roundModel.refs.length;
  var newLen = msgs.length;
  var minLen = Math.min(oldLen, newLen);
  var changed = [];
  for (var i = 0; i < minLen; i++) {
    if (msgs[i] !== roundModel.refs[i]) {
      var prev = roundModel.refs[i];
      var next = msgs[i];
      if (prev && prev.role === "user" && (!next || next.role !== "user" || next.id !== prev.id)) {
        rebuildRoundModel(msgs);
        return { full: true, dirty: null, struct: true };
      }
      changed.push(i);
      if (changed.length > 64) {
        rebuildRoundModel(msgs);
        return { full: true, dirty: null, struct: true };
      }
    }
  }
  var dirty = new Set();
  if (newLen > oldLen && changed.length > 0) {
    rebuildRoundModel(msgs);
    return { full: true, dirty: null, struct: true };
  }
  for (var c = 0; c < changed.length; c++) {
    var r = findRoundForIndex(changed[c]);
    if (!r) {
      rebuildRoundModel(msgs);
      return { full: true, dirty: null, struct: true };
    }
    dirty.add(r.roundKey);
  }
  var struct = false;
  var rounds = roundModel.rounds;
  for (var a = oldLen; a < newLen; a++) {
    var m = msgs[a];
    var cur = rounds.length ? rounds[rounds.length - 1] : null;
    if (m && m.role === "user") {
      var uid = m.id != null ? String(m.id) : ("u" + a);
      cur = { roundKey: "r:" + uid, firstUserMsg: m, start: a, end: a + 1 };
      rounds.push(cur);
      roundModel.indexByKey[cur.roundKey] = cur;
      struct = true;
    } else {
      if (!cur) {
        cur = { roundKey: "r:preamble", firstUserMsg: null, start: a, end: a };
        rounds.push(cur);
        roundModel.indexByKey[cur.roundKey] = cur;
        struct = true;
      }
      cur.end = a + 1;
    }
    dirty.add(cur.roundKey);
  }
  roundModel.refs = msgs.slice();
  roundModel.msgsArray = msgs;
  return { full: false, dirty: dirty, struct: struct };
}

function isRoundOpenNow(roundKey) {
  if (roundStateOpen.has(roundKey)) return roundStateOpen.get(roundKey);
  return roundKey === lastOpenRoundKey;
}

function refreshLastOpenRound() {
  var rounds = roundModel.rounds;
  if (!rounds.length) return;
  var running = (S.activeRun && S.activeRun.sessionId === S.currentConvId) ||
    (S.queuedRun && S.queuedRun.sessionId === S.currentConvId);
  if (running) lastOpenRoundKey = rounds[rounds.length - 1].roundKey;
}

function defaultOpenRoundHeight() {
  var area = document.getElementById("agent-msg-area");
  var viewH = (area && area.clientHeight) || 600;
  return Math.round(Math.min(viewH, 640));
}

function roundDisplayHeight(round) {
  var h = roundHeights.get(round.roundKey);
  if (h > 0) return h;
  return isRoundOpenNow(round.roundKey) ? defaultOpenRoundHeight() : collapsedRoundDefaultH;
}

function msgHeightCached(roundKey, msgKey) {
  var h = msgHeights.get(roundKey + "|" + msgKey);
  return h === undefined ? EST_MSG_HEIGHT : h;
}

function msgSlot(h) {
  return h > 0 ? h + MSG_GAP : 0;
}

function isMessageHidden(msg, callResultMap, decisionCardKey, key) {
  if (!msg) return true;
  var role = msg.role || "assistant";
  var decisionHide = !!decisionCardKey && role !== "user";
  if (decisionHide) {
    if (decisionCardKey !== key) return true;
    if (msg._streaming && msg.content) return !parseDecisionResult(msg.content);
    if (!Array.isArray(msg.parts) || msg.parts.length === 0) return !msg.content || !parseDecisionResult(msg.content);
    if (lastDecisionResultPartIdx(msg.parts) >= 0) return false;
    var cardHiddenCallIds = unavailableToolCallIds(msg.parts);
    for (var d = 0; d < msg.parts.length; d++) {
      var dp = msg.parts[d];
      if (!isPartRenderable(dp, role, cardHiddenCallIds)) continue;
      if (DECISION_HIDDEN_PART_TYPES.indexOf(dp.type) >= 0) continue;
      return false;
    }
    return true;
  }
  if (msg._streaming && msg.content) return false;
  if (!Array.isArray(msg.parts) || msg.parts.length === 0) return !msg.content;
  var hiddenCallIds = unavailableToolCallIds(msg.parts);
  var map = callResultMap || {};
  for (var i = 0; i < msg.parts.length; i++) {
    var p = msg.parts[i];
    if (!isPartRenderable(p, role, hiddenCallIds)) continue;
    if (p.type === "tool_result" && p.data && map[String(p.data.tool_call_id)] !== undefined) continue;
    return false;
  }
  return true;
}

function computeBodyWindow(hs, n, st, viewH, overscan, toBottom) {
  var lo = 0;
  var hi = n;
  if (toBottom) {
    var acc = 0;
    var limit = viewH + overscan;
    lo = n;
    for (var i = n - 1; i >= 0; i--) {
      lo = i;
      acc += msgSlot(hs[i]);
      if (acc >= limit) break;
    }
  } else {
    var topPx = st - overscan;
    var bottomPx = st + viewH + overscan;
    var y = 0;
    lo = -1;
    hi = 0;
    for (var j = 0; j < n; j++) {
      var h = hs[j];
      if (lo < 0 && y + h >= topPx) lo = j;
      if (y <= bottomPx) hi = j + 1;
      y += msgSlot(h);
      if (y > bottomPx && lo >= 0) break;
    }
    if (lo < 0) lo = n - 1;
    if (hi < lo + 1) hi = lo + 1;
    if (hi > n) hi = n;
  }
  return { lo: lo, hi: hi };
}

function ensureRoundResizeObserver() {
  if (roundResizeObserver || typeof ResizeObserver !== "function") return roundResizeObserver;
  roundResizeObserver = new ResizeObserver(function(entries) {
    for (var i = 0; i < entries.length; i++) {
      var el = entries[i].target;
      if (!el || !el.getAttribute) continue;
      var key = el.getAttribute("data-roundkey");
      if (!key || mountedRounds.get(key) !== el) continue;
      var h = el.offsetHeight;
      if (h > 0) roundHeights.set(key, h);
    }
  });
  return roundResizeObserver;
}

function releaseImages(root) {
  if (!root || !root.querySelectorAll) return;
  var imgs = root.querySelectorAll("img");
  for (var i = 0; i < imgs.length; i++) {
    try { imgs[i].removeAttribute("src"); } catch (_) {}
  }
}

function clearRoundBodyDom(body) {
  if (!body) return;
  releaseImages(body);
  while (body.firstChild) body.removeChild(body.firstChild);
  body.style.paddingTop = "";
  body.style.paddingBottom = "";
}

function ensureRoundPlaceholder(key) {
  var ph = roundPlaceholders.get(key);
  if (!ph) {
    ph = document.createElement("div");
    ph.className = "msg-round-placeholder";
    ph.setAttribute("data-roundkey", key);
    roundPlaceholders.set(key, ph);
  }
  return ph;
}

function unmountRoundElement(key) {
  var el = mountedRounds.get(key);
  if (!el) return;
  mountedRounds.delete(key);
  var h = el.offsetHeight;
  if (h > 0) roundHeights.set(key, h);
  roundScrollTops.set(key, el.scrollTop);
  var ph = ensureRoundPlaceholder(key);
  var phh = (h > 0 ? h : collapsedRoundDefaultH) + "px";
  if (ph._admHeight !== phh) { ph.style.height = phh; ph._admHeight = phh; }
  if (el.parentNode) el.parentNode.insertBefore(ph, el);
  if (roundResizeObserver) {
    try { roundResizeObserver.unobserve(el); } catch (_) {}
  }
  el.remove();
  clearRoundBodyDom(getRoundBody(el));
  el._admBodyReady = false;
}

function cleanupStaleRoundDom(area) {
  var children = Array.prototype.slice.call(area.children);
  var removed = false;
  for (var i = 0; i < children.length; i++) {
    var c = children[i];
    if (c.id === "agent-working-indicator") continue;
    if (c.classList && (c.classList.contains("warn") || c.classList.contains("info") ||
        (c.classList.contains("error") && !c.hasAttribute("data-adm-local-error")))) continue;
    if (!c.classList) { c.remove(); removed = true; continue; }
    var isRound = c.classList.contains("msg-round");
    var isPh = c.classList.contains("msg-round-placeholder");
    if (!isRound && !isPh) { c.remove(); removed = true; continue; }
    var rk = c.getAttribute("data-roundkey");
    var known = rk && roundModel.indexByKey[rk];
    if (!known) {
      if (isRound) {
        mountedRounds.delete(rk);
        if (roundResizeObserver) {
          try { roundResizeObserver.unobserve(c); } catch (_) {}
        }
      }
      roundPlaceholders.delete(rk);
      roundHeights.delete(rk);
      roundStateOpen.delete(rk);
      roundScrollTops.delete(rk);
      c.remove();
      removed = true;
      continue;
    }
    if (isRound && mountedRounds.get(rk) !== c) { c.remove(); removed = true; continue; }
    if (isPh && roundPlaceholders.get(rk) !== c) { c.remove(); removed = true; continue; }
  }
  return removed;
}

function resetConversationView(area) {
  if (roundResizeObserver) {
    mountedRounds.forEach(function(el) { try { roundResizeObserver.unobserve(el); } catch (_) {} });
  }
  mountedRounds.clear();
  roundPlaceholders.clear();
  roundHeights.clear();
  roundScrollTops.clear();
  roundStateOpen.clear();
  pinnedRounds.clear();
  msgHeights.clear();
  detailsStateByMsg.clear();
  roundTitleCache.clear();
  lastOpenRoundKey = "";
  lastDecisionMode = getActiveDecisionMode();
  roundModel.convId = null;
  roundModel.msgsArray = null;
  roundModel.refs = [];
  roundModel.rounds = [];
  roundModel.indexByKey = {};
  pendingEarlierAnchor = null;
  if (area) {
    Array.prototype.slice.call(area.children).forEach(function(c) {
      if (!c.classList) return;
      if (c.classList.contains("msg-round") || c.classList.contains("msg-round-placeholder")) c.remove();
    });
  }
}

function computeRoundRange(area, toBottom) {
  var rounds = roundModel.rounds;
  var n = rounds.length;
  if (n === 0) return { first: 0, last: -1, anchorIndex: -1, anchorAbove: 0 };
  var viewH = area.clientHeight || 600;
  var scrollTop = area.scrollTop;
  var overscan = Math.max(viewH, ROUND_OVERSCAN_MIN);
  var first = n;
  var last = -1;
  var anchorIndex = -1;
  var anchorAbove = 0;
  if (toBottom) {
    var acc = 0;
    var limit = viewH + overscan;
    for (var i = n - 1; i >= 0; i--) {
      first = i;
      last = n - 1;
      acc += roundDisplayHeight(rounds[i]) + ROUND_GAP;
      if (acc >= limit) break;
    }
    return { first: first, last: last, anchorIndex: -1, anchorAbove: 0 };
  }
  var top = scrollTop - overscan;
  var bottom = scrollTop + viewH + overscan;
  var y = ROUND_AREA_PAD_TOP;
  for (var j = 0; j < n; j++) {
    var h = roundDisplayHeight(rounds[j]);
    if (anchorIndex < 0 && y + h > scrollTop) { anchorIndex = j; anchorAbove = y; }
    if (y + h >= top && y <= bottom) {
      if (j < first) first = j;
      if (j > last) last = j;
    }
    y += h + ROUND_GAP;
    if (y > bottom && last >= 0) break;
  }
  if (last < 0) { first = n - 1; last = n - 1; }
  if (anchorIndex < 0) { anchorIndex = n - 1; anchorAbove = y - roundDisplayHeight(rounds[n - 1]) - ROUND_GAP; }
  return { first: first, last: last, anchorIndex: anchorIndex, anchorAbove: anchorAbove };
}

function updateViewport(area, opts) {
  opts = opts || {};
  var toBottom = !!opts.toBottom;
  var forceBodies = !!opts.forceBodies;
  var dirty = opts.dirty || null;
  var rounds = roundModel.rounds;
  var n = rounds.length;
  var now = Date.now();
  pinnedRounds.forEach(function(exp, key) { if (exp <= now) pinnedRounds.delete(key); });
  if (n === 0) return { delta: 0 };
  ensureRoundResizeObserver();

  var range = computeRoundRange(area, toBottom);
  var wanted = new Set();
  for (var w = range.first; w <= range.last; w++) {
    if (rounds[w]) wanted.add(rounds[w].roundKey);
  }
  pinnedRounds.forEach(function(_, key) { if (roundModel.indexByKey[key]) wanted.add(key); });

  var toUnmount = [];
  mountedRounds.forEach(function(el, key) { if (!wanted.has(key)) toUnmount.push(key); });
  for (var u = 0; u < toUnmount.length; u++) unmountRoundElement(toUnmount[u]);

  var removedStale = cleanupStaleRoundDom(area);

  var newly = new Set();
  wanted.forEach(function(key) {
    if (mountedRounds.has(key)) return;
    var round = roundModel.indexByKey[key];
    if (!round) return;
    var el = buildRoundNode(round);
    mountedRounds.set(key, el);
    if (roundResizeObserver) roundResizeObserver.observe(el);
    newly.add(key);
  });

  roundPlaceholders.forEach(function(ph, key) {
    if (mountedRounds.has(key) && ph.parentNode) ph.remove();
  });

  if (opts.struct || newly.size > 0 || toUnmount.length > 0 || removedStale) {
    for (var r = 0; r < n; r++) {
      var rk = rounds[r].roundKey;
      var node = mountedRounds.get(rk);
      if (!node) {
        node = roundPlaceholders.get(rk);
        if (!node) {
          node = document.createElement("div");
          node.className = "msg-round-placeholder";
          node.setAttribute("data-roundkey", rk);
          roundPlaceholders.set(rk, node);
        }
        var phh = roundDisplayHeight(rounds[r]) + "px";
        if (node._admHeight !== phh) { node.style.height = phh; node._admHeight = phh; }
      }
      var expected = area.children[r];
      if (expected !== node) area.insertBefore(node, expected || null);
    }
  }

  var lastRound = rounds[n - 1];
  mountedRounds.forEach(function(mel, key3) {
    var rd = roundModel.indexByKey[key3];
    if (!rd) return;
    var isNew = newly.has(key3);
    var isDirty = !!(dirty && dirty.has(key3));
    if (opts.light && !isNew && !isDirty) return;
    var open = applyRoundState(mel, rd, rd === lastRound);
    if (!open) {
      if (mel._admBodyReady) {
        roundScrollTops.set(key3, mel.scrollTop);
        clearRoundBodyDom(getRoundBody(mel));
        mel._admBodyReady = false;
        mel._admBodyToBottom = false;
      }
      return;
    }
    if (toBottom) {
      if (isNew || !mel._admBodyReady || isDirty || forceBodies || !mel._admBodyToBottom) {
        renderRoundBody(mel, rd, { toBottom: true });
        mel._admBodyReady = true;
        mel._admBodyToBottom = true;
      }
    } else if (isNew || !mel._admBodyReady || isDirty) {
      if (isNew || !mel._admBodyReady) renderRoundBody(mel, rd, { toBottom: false, scrollTopOverride: roundScrollTops.get(key3) || 0 });
      else renderRoundBody(mel, rd, { toBottom: false });
      mel._admBodyReady = true;
      mel._admBodyToBottom = false;
    }
  });

  var heightDirty = false;
  mountedRounds.forEach(function(mel2, key4) {
    if (opts.light && !newly.has(key4)) return;
    var h2 = mel2.offsetHeight;
    if (h2 > 0) {
      if (roundHeights.get(key4) !== h2) {
        roundHeights.set(key4, h2);
        heightDirty = true;
      }
      if (newly.has(key4) && mel2.classList.contains("msg-round-collapsed") && collapsedRoundDefaultH !== h2) {
        collapsedRoundDefaultH = h2;
        heightDirty = true;
      }
    }
  });
  if (heightDirty) refreshPlaceholderHeights();

  if (!toBottom && range.anchorIndex >= 0) {
    var aboveAfter = ROUND_AREA_PAD_TOP;
    for (var a = 0; a < range.anchorIndex; a++) aboveAfter += roundDisplayHeight(rounds[a]) + ROUND_GAP;
    return { delta: aboveAfter - range.anchorAbove };
  }
  return { delta: 0 };
}

function refreshPlaceholderHeights() {
  var rounds = roundModel.rounds;
  for (var i = 0; i < rounds.length; i++) {
    var rd = rounds[i];
    if (mountedRounds.has(rd.roundKey)) continue;
    var ph = roundPlaceholders.get(rd.roundKey);
    if (!ph) continue;
    var phh = roundDisplayHeight(rd) + "px";
    if (ph._admHeight !== phh) {
      ph.style.height = phh;
      ph._admHeight = phh;
    }
  }
}

function roundDecisionOpts(round) {
  var decisionRequest = roundHasDecisionRequest(round);
  var decisionCardKey = null;
  if (decisionRequest) {
    var lastCardKey = roundLastDecisionResultKey(round);
    var rounds = roundModel.rounds;
    var isLast = rounds.length > 0 && round === rounds[rounds.length - 1];
    var roundRunning = isLast && !!S.activeRun && S.activeRun.sessionId === S.currentConvId;
    decisionCardKey = lastCardKey || (roundRunning ? DECISION_PENDING_KEY : null);
  }
  return { allowDecision: decisionRequest, decisionCardKey: decisionCardKey };
}

function findBodyAnchor(hs, n, st) {
  var y = 0;
  for (var i = 0; i < n; i++) {
    var slot = msgSlot(hs[i]);
    if (slot <= 0) continue;
    if (y + slot > st) return { idx: i, off: st - y };
    y += slot;
  }
  for (var k = n - 1; k >= 0; k--) {
    if (msgSlot(hs[k]) > 0) return { idx: k, off: 0 };
  }
  return { idx: 0, off: 0 };
}

var pendingEarlierAnchor = null;

function isRoundLazyContext() {
  var wsId = S.serverInfo && S.serverInfo.workspace_id;
  return !!(wsId && store.isRoundMode(wsId) && store.getRoundConvId(wsId) === S.currentConvId);
}

function isRoundUnloaded(roundKey) {
  var wsId = S.serverInfo && S.serverInfo.workspace_id;
  if (!wsId || !store.isRoundMode(wsId) || store.getRoundConvId(wsId) !== S.currentConvId) return false;
  if (!store.getRoundMeta(wsId, roundKey)) return false;
  return !store.isRoundLoaded(wsId, roundKey);
}

function triggerRoundLoad(roundKey) {
  var wsId = S.serverInfo && S.serverInfo.workspace_id;
  if (!wsId || !roundKey) return;
  var st = store.getRoundState(wsId, roundKey);
  if (st && st.loading) return;
  ensureRoundLoaded(roundKey).then(function() {
    if (!S.serverInfo || S.serverInfo.workspace_id !== wsId) return;
    if (store.getRoundConvId(wsId) !== S.currentConvId) return;
    renderMessages();
  });
}

function renderLazyRoundState(el, round, state, items) {
  var body = getRoundBody(el);
  clearRoundBodyDom(body);
  var box = document.createElement("div");
  box.className = "msg-round-lazy-state";
  if (state && state.loading) {
    var spinner = document.createElement("span");
    spinner.className = "msg-round-lazy-spinner";
    box.appendChild(spinner);
    var loadingText = document.createElement("span");
    loadingText.textContent = _t("正在加载消息…");
    box.appendChild(loadingText);
  } else if (state && state.error) {
    var err = document.createElement("span");
    err.className = "msg-round-lazy-error";
    err.textContent = _t("加载失败：") + state.error;
    box.appendChild(err);
    var retry = document.createElement("button");
    retry.type = "button";
    retry.className = "msg-round-lazy-btn";
    retry.textContent = _t("重试");
    retry.addEventListener("click", function(e) {
      e.stopPropagation();
      triggerRoundLoad(round.roundKey);
      renderMessages();
    });
    box.appendChild(retry);
  } else {
    var hint = document.createElement("span");
    hint.className = "msg-round-lazy-hint";
    hint.textContent = _t("该轮消息尚未加载");
    box.appendChild(hint);
    var loadBtn = document.createElement("button");
    loadBtn.type = "button";
    loadBtn.className = "msg-round-lazy-btn";
    loadBtn.textContent = _t("加载消息");
    loadBtn.addEventListener("click", function(e) {
      e.stopPropagation();
      triggerRoundLoad(round.roundKey);
      renderMessages();
    });
    box.appendChild(loadBtn);
  }
  body.appendChild(box);
  if (Array.isArray(items)) {
    for (var i = 0; i < items.length; i++) {
      var m = items[i];
      if (!m || m._lazyRound) continue;
      var extra = buildMessageNode(m, msgKeyOf(items, i), {}, false, null);
      if (extra) body.appendChild(extra);
    }
  }
}

function loadEarlierForRound(roundKey, roundEl) {
  var wsId = S.serverInfo && S.serverInfo.workspace_id;
  if (!wsId || !roundEl) return;
  var btn = roundEl.querySelector(":scope > .msg-round-header .msg-round-load-earlier");
  if (btn && btn.disabled) return;
  var body = getRoundBody(roundEl);
  var elRect = roundEl.getBoundingClientRect();
  var anchorEl = null;
  var nodes = body.querySelectorAll(".msg[data-msgid]");
  for (var i = 0; i < nodes.length; i++) {
    var r = nodes[i].getBoundingClientRect();
    if (r.bottom > elRect.top + 1) { anchorEl = nodes[i]; break; }
  }
  if (!anchorEl && nodes.length > 0) anchorEl = nodes[0];
  var anchorInfo = null;
  if (anchorEl) {
    var bodyRect = body.getBoundingClientRect();
    anchorInfo = {
      roundKey: roundKey,
      msgId: anchorEl.getAttribute("data-msgid"),
      scrollTop: roundEl.scrollTop,
      bodyOffset: anchorEl.getBoundingClientRect().top - bodyRect.top,
    };
  }
  S.manualScrollMode = true;
  if (btn) {
    btn.disabled = true;
    btn.textContent = _t("加载中...");
  }
  loadEarlierRound(roundKey).then(function(ok) {
    if (!S.serverInfo || S.serverInfo.workspace_id !== wsId) return;
    if (store.getRoundConvId(wsId) !== S.currentConvId) return;
    if (ok && anchorInfo && isRoundOpenNow(roundKey)) pendingEarlierAnchor = anchorInfo;
    renderMessages();
  });
}

function syncRoundLoadEarlierButton(el, round, state) {
  var header = el.querySelector(":scope > .msg-round-header");
  if (!header) return;
  var existing = header.querySelector(".msg-round-load-earlier");
  var need = !!(state && state.loaded && state.hasMore);
  if (!need) {
    if (existing) existing.remove();
    return;
  }
  var btn = existing;
  if (!btn) {
    btn = document.createElement("button");
    btn.type = "button";
    btn.className = "msg-round-load-earlier";
    btn.addEventListener("click", function(e) {
      e.stopPropagation();
      loadEarlierForRound(round.roundKey, el);
    });
    var undoBtn = header.querySelector(".msg-round-undo");
    header.insertBefore(btn, undoBtn || null);
  }
  btn.disabled = !!state.loadingMore;
  btn.textContent = state.loadingMore ? _t("加载中...") : (state.moreError ? _t("加载失败，重试") : _t("加载更早消息"));
  btn.title = state.moreError ? state.moreError : "";
}

function autoEnsureRunningRound() {
  var wsId = S.serverInfo && S.serverInfo.workspace_id;
  if (!wsId || !store.isRoundMode(wsId) || store.getRoundConvId(wsId) !== S.currentConvId) return;
  var activeForConv = !!(S.activeRun && S.activeRun.sessionId === S.currentConvId) ||
    !!(S.queuedRun && S.queuedRun.sessionId === S.currentConvId);
  if (!activeForConv) return;
  var rounds = roundModel.rounds;
  if (!rounds.length) return;
  var lastKey = rounds[rounds.length - 1].roundKey;
  if (!store.getRoundMeta(wsId, lastKey)) return;
  var st = store.getRoundState(wsId, lastKey);
  if (st && (st.loaded || st.loading || st.error)) return;
  triggerRoundLoad(lastKey);
}

function renderRoundBody(el, round, opts) {
  opts = opts || {};
  var body = getRoundBody(el);
  var items = roundItems(round);
  var lazyHere = isRoundLazyContext();
  var wsId = S.serverInfo && S.serverInfo.workspace_id;
  var roundMeta = lazyHere ? store.getRoundMeta(wsId, round.roundKey) : null;
  var roundState = roundMeta ? store.getRoundState(wsId, round.roundKey) : null;
  var lazyStub = false;
  for (var li = 0; li < items.length; li++) {
    if (items[li] && items[li]._lazyRound) { lazyStub = true; break; }
  }
  syncRoundLoadEarlierButton(el, round, lazyHere && roundState && roundState.loaded ? roundState : null);
  if (lazyHere && roundMeta && ((!roundState || !roundState.loaded) || lazyStub)) {
    renderLazyRoundState(el, round, roundState, items);
    return;
  }
  var n = items.length;
  if (n === 0) {
    clearRoundBodyDom(body);
    return;
  }
  var anchorReq = (!opts.toBottom && pendingEarlierAnchor && pendingEarlierAnchor.roundKey === round.roundKey) ? pendingEarlierAnchor : null;
  var anchorIdx = -1;
  if (anchorReq) {
    for (var ai = 0; ai < n; ai++) {
      if (items[ai] && String(items[ai].id) === String(anchorReq.msgId)) { anchorIdx = ai; break; }
    }
  }
  var areaEl = document.getElementById("agent-msg-area");
  var viewH = (areaEl && areaEl.clientHeight) || 600;
  var overscan = Math.max(400, Math.round(viewH * 0.8));
  var dec = roundDecisionOpts(round);
  var callResultMap = buildCallResultMap(items);
  var hs = new Array(n);
  for (var i = 0; i < n; i++) {
    var key0 = msgKeyOf(items, i);
    if (isMessageHidden(items[i], callResultMap, dec.decisionCardKey, key0)) {
      msgHeights.set(round.roundKey + "|" + key0, 0);
      hs[i] = 0;
    } else {
      hs[i] = msgHeightCached(round.roundKey, key0);
    }
  }
  var toBottom = !!opts.toBottom;
  var st = toBottom ? 0 : (opts.scrollTopOverride != null ? opts.scrollTopOverride : el.scrollTop);
  if (anchorIdx >= 0) {
    var aboveAnchor = 0;
    for (var ha = 0; ha < anchorIdx; ha++) aboveAnchor += msgSlot(hs[ha]);
    if (anchorReq.bodyOffset != null) {
      st = (Number(anchorReq.scrollTop) || 0) + (aboveAnchor - Number(anchorReq.bodyOffset));
      if (st < 0) st = 0;
    } else {
      st = aboveAnchor;
    }
  }
  var anchor = toBottom ? null : findBodyAnchor(hs, n, st);
  var lo = 0;
  var hi = n;
  for (var pass = 0; pass < 4; pass++) {
    var win = computeBodyWindow(hs, n, st, viewH, overscan, toBottom);
    lo = win.lo;
    hi = win.hi;
    var mounted = alignMessagesInContainer(body, items, dec.allowDecision, dec.decisionCardKey, lo, hi);
    var seen = {};
    var changed = false;
    for (var m = 0; m < mounted.length; m++) {
      var mel = mounted[m].el;
      var hh = mel.offsetHeight;
      seen[mounted[m].key] = true;
      if (hh > 0) {
        var mk = round.roundKey + "|" + mounted[m].key;
        if (msgHeights.get(mk) !== hh) {
          msgHeights.set(mk, hh);
          hs[mounted[m].idx] = hh;
          changed = true;
        }
      }
    }
    for (var z = lo; z < hi; z++) {
      var zk = msgKeyOf(items, z);
      if (seen[zk]) continue;
      if (hs[z] !== 0) {
        msgHeights.set(round.roundKey + "|" + zk, 0);
        hs[z] = 0;
        changed = true;
      }
    }
    if (!changed) break;
  }
  var above = 0;
  for (var a = 0; a < lo; a++) above += msgSlot(hs[a]);
  var below = 0;
  for (var c = hi; c < n; c++) below += msgSlot(hs[c]);
  body.style.paddingTop = above + "px";
  body.style.paddingBottom = below + "px";
  if (!toBottom) {
    var targetSt = above;
    if (anchor && anchor.idx >= lo) {
      for (var q = lo; q < anchor.idx; q++) targetSt += msgSlot(hs[q]);
      targetSt += anchor.off;
    }
    var maxSt = Math.max(0, el.scrollHeight - el.clientHeight);
    if (targetSt > maxSt) targetSt = maxSt;
    if (targetSt < 0) targetSt = 0;
    if (Math.abs(el.scrollTop - targetSt) > 0.5) {
      scrollSyncSuppressUntil = Date.now() + 150;
      S.programmaticScroll = true;
      S.lastProgrammaticScroll = Date.now();
      el.scrollTop = targetSt;
      S.programmaticScroll = false;
    }
  }
  if (anchorReq) pendingEarlierAnchor = null;
}

function scheduleAreaWindowSync(area) {
  if (areaScrollSyncRaf) return;
  areaScrollSyncRaf = requestAnimationFrame(function() {
    areaScrollSyncRaf = 0;
    if (selectGuardActive) return;
    if (!area || !S.messages || S.messages.length === 0) return;
    if (roundModel.convId !== (S.currentConvId || "")) return;
    if (S.messages !== roundModel.msgsArray) { renderMessages(); return; }
    if (!S.manualScrollMode && isFullyAtBottom(area)) return;
    var anchor = area.scrollTop;
    var res = updateViewport(area, { toBottom: false, dirty: null, light: true });
    if (!S.manualScrollMode) {
      if (isFullyAtBottom(area)) scrollToBottomNow(area);
      return;
    }
    if (res && res.delta) {
      scrollSyncSuppressUntil = Date.now() + 150;
      S.programmaticScroll = true;
      S.lastProgrammaticScroll = Date.now();
      area.scrollTop = anchor + res.delta;
      S.programmaticScroll = false;
    }
  });
}

function scheduleRoundWindowSync(el) {
  if (!el || pendingRoundScrollEls.indexOf(el) >= 0) return;
  pendingRoundScrollEls.push(el);
  if (roundScrollSyncRaf) return;
  roundScrollSyncRaf = requestAnimationFrame(function() {
    roundScrollSyncRaf = 0;
    var list = pendingRoundScrollEls;
    pendingRoundScrollEls = [];
    if (selectGuardActive) return;
    for (var i = 0; i < list.length; i++) {
      var rEl = list[i];
      if (!rEl.isConnected) continue;
      var rk = rEl.getAttribute("data-roundkey");
      if (!rk) continue;
      var round = roundModel.indexByKey[rk];
      if (!round || mountedRounds.get(rk) !== rEl) continue;
      if (rEl.classList.contains("msg-round-collapsed")) continue;
      if (!rEl._admBodyReady) continue;
      if (!S.manualScrollMode && !S.programmaticScroll) {
        if (rEl.scrollHeight - rEl.scrollTop - rEl.clientHeight <= 4) continue;
        renderRoundBody(rEl, round, { toBottom: true });
        rEl._admBodyReady = true;
        rEl._admBodyToBottom = true;
        var areaEl = document.getElementById("agent-msg-area");
        if (areaEl) scrollToBottomNow(areaEl);
        continue;
      }
      renderRoundBody(rEl, round, { toBottom: false });
    }
  });
}

function scrollToBottomNow(area) {
  if (!area) return null;
  if (selectGuardActive) return null;
  S.programmaticScroll = true;
  S.lastProgrammaticScroll = Date.now();
  area.scrollTop = area.scrollHeight;
  var openEls = [];
  mountedRounds.forEach(function(el) {
    if (!el.classList.contains("msg-round-collapsed")) openEls.push(el);
  });
  for (var i = 0; i < openEls.length; i++) openEls[i].scrollTop = openEls[i].scrollHeight;
  S.programmaticScroll = false;
  updateScrollBottomBtn(openEls);
  return openEls;
}

export function revealRound(roundKey) {
  if (!roundKey) return null;
  if (!S.messages || S.messages.length === 0) return null;
  roundStateOpen.set(roundKey, true);
  roundScrollTops.set(roundKey, 0);
  pinnedRounds.set(roundKey, Date.now() + 2500);
  if (isRoundUnloaded(roundKey)) triggerRoundLoad(roundKey);
  renderMessages();
  return mountedRounds.get(roundKey) || null;
}

export function renderMessages() {
  const area = document.getElementById("agent-msg-area");
  if (!area) return;

  if (selectGuardActive) { selectGuardPending = true; return; }
  var perfT0 = performance.now();
  var prevScrollTop = area.scrollTop;

  var convChanged = lastOpenRoundConv !== S.currentConvId;
  if (convChanged) {
    lastOpenRoundConv = S.currentConvId;
    resetConversationView(area);
  }

  if (S.messages.length === 0) {
    resetConversationView(area);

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

  var syncRes = syncRoundModel();
  refreshLastOpenRound();
  autoEnsureRunningRound();

  var dirty = new Set();
  if (syncRes.full) {
    mountedRounds.forEach(function(_, key) { dirty.add(key); });
  } else if (syncRes.dirty) {
    syncRes.dirty.forEach(function(k) { dirty.add(k); });
  }
  var decisionMode = getActiveDecisionMode();
  if (lastDecisionMode !== decisionMode) {
    lastDecisionMode = decisionMode;
    mountedRounds.forEach(function(_, key) { dirty.add(key); });
  }

  syncWorkingIndicator(area);

  if (S.manualScrollMode) {
    var res = updateViewport(area, { toBottom: false, dirty: dirty, struct: !!syncRes.struct });
    var targetTop = prevScrollTop + (res.delta || 0);
    if (Math.abs(area.scrollTop - targetTop) > 0.5) {
      scrollSyncSuppressUntil = Date.now() + 150;
      S.programmaticScroll = true;
      S.lastProgrammaticScroll = Date.now();
      area.scrollTop = targetTop;
      S.programmaticScroll = false;
    }
    updateScrollBottomBtn();
  } else {
    updateViewport(area, { toBottom: true, dirty: dirty, struct: !!syncRes.struct });
    scrollToBottomNow(area);
  }

  if (convChanged || syncRes.full || syncRes.struct || (syncRes.dirty && syncRes.dirty.size > 0)) {
    scheduleMessageOutline();
  }

  document.dispatchEvent(new CustomEvent("agent-messages-changed"));

  updateSessionStats();
  logRenderPerf(perfT0, S.messages.length);
}




function logRenderPerf(t0, msgCount) {
  var dur = performance.now() - t0;
  if (dur > 50) log.warn("ui.perf", "ui.perf.render_slow", "Message render slow", { ms: Number(dur.toFixed(1)), messages: msgCount });
}















export function onAreaScroll(scroller) {
  var area = (scroller.closest(".msg-area") || scroller);
  var isRound = scroller !== area && scroller.classList && scroller.classList.contains("msg-round");
  var quiet = Date.now() < scrollSyncSuppressUntil || S.programmaticScroll ||
    (Date.now() - S.lastProgrammaticScroll < 100 && isFullyAtBottom(area));
  if (quiet) {
    updateScrollBottomBtn();
  } else {
    if (isFullyAtBottom(area)) S.manualScrollMode = false;
    else S.manualScrollMode = true;
    updateScrollBottomBtn();
  }
  if (isRound) scheduleRoundWindowSync(scroller);
  else scheduleAreaWindowSync(area);
}




export function scrollChatToBottom(area) {
  if (!area) return null;
  if (selectGuardActive) return null;
  if (S.messages && S.messages.length > 0 && roundModel.rounds.length > 0 && roundModel.convId === (S.currentConvId || "")) {
    if (S.messages !== roundModel.msgsArray) {
      renderMessages();
      return null;
    }
    updateViewport(area, { toBottom: true, dirty: null, forceBodies: true });
  }
  return scrollToBottomNow(area);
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




function collapseRoundElement(el) {
  var key = el.getAttribute("data-roundkey") || "";
  if (!key) return;
  roundScrollTops.set(key, el.scrollTop);
  clearRoundBodyDom(getRoundBody(el));
  el._admBodyReady = false;
  el._admBodyToBottom = false;
  el.classList.add("msg-round-collapsed");
  var h = el.offsetHeight;
  if (h > 0) roundHeights.set(key, h);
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
    var key = div.getAttribute("data-roundkey") || "";
    var willOpen = !isRoundOpenNow(key);
    roundStateOpen.set(key, willOpen);
    if (willOpen) {
      S.manualScrollMode = true;
      if (isRoundUnloaded(key)) triggerRoundLoad(key);
      renderMessages();
    } else {
      collapseRoundElement(div);
    }
  });


  div.addEventListener("contextmenu", function(e) {
    var t = e.target;
    if (t !== div && t !== body) return;
    if (div.classList.contains("msg-round-collapsed")) return;
    e.preventDefault();
    var key = div.getAttribute("data-roundkey") || "";
    roundStateOpen.set(key, false);
    collapseRoundElement(div);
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
  var items = roundItems(round);
  if (!items.length && round && round.firstUserMsg) items = [round.firstUserMsg];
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
  var items = roundItems(round);
  if (!items.length && round && round.firstUserMsg) items = [round.firstUserMsg];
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
  var open = isRoundOpenNow(round.roundKey);
  el.classList.toggle("msg-round-collapsed", !open);
  var header = el.querySelector(":scope > .msg-round-header");
  var titleEl = header ? header.querySelector(".msg-round-title") : null;
  if (titleEl) {
    var t = roundTitleText(round);
    if (titleEl.textContent !== t) titleEl.textContent = t;
  }
  syncRoundUndoState(el);
  return open;
}




function fillToolInput(inputEl, raw) {
  try { inputEl.textContent = _t("输入: ") + JSON.stringify(JSON.parse(raw || "{}"), null, 2); }
  catch (_) { inputEl.textContent = _t("输入: ") + raw; }
}

function ensureToolCallBody(details) {
  var st = details._admTool;
  if (!st || st.built) return;
  st.built = true;
  var inputEl = document.createElement("div");
  inputEl.className = "msg-tool-input";
  inputEl.style.cssText = "padding:8px;font-family:monospace;font-size:11px;color:var(--c-text-2);white-space:pre-wrap;background:var(--c-bg-deep);border-radius:4px;margin-top:4px;";
  fillToolInput(inputEl, st.inputRaw);
  details.appendChild(inputEl);
  st.inputEl = inputEl;
  st.inputShown = st.inputRaw;
  if (st.result) {
    var sec = buildToolResultSection(st.result);
    details.appendChild(sec);
    st.resultEl = sec;
  }
}

function restoreDetailsState(fresh, oldEl) {
  var msgKey = fresh.getAttribute("data-msgid");
  var oldOpen = null;
  if (oldEl) {
    oldOpen = {};
    oldEl.querySelectorAll("details[data-key]").forEach(function(d) {
      if (d.open) oldOpen[d.getAttribute("data-key")] = true;
    });
  }
  fresh.querySelectorAll("details[data-key]").forEach(function(d) {
    var pk = d.getAttribute("data-key");
    var us = detailsStateValue(msgKey, pk);
    if (us !== undefined) d.open = !!us;
    else if (oldOpen && oldOpen[pk]) d.open = true;
    if (d.open) {
      if (d.classList.contains("msg-reasoning")) ensureReasoningBody(d);
      else if (d.classList.contains("msg-tool-call")) ensureToolCallBody(d);
    }
  });
}

function alignMessagesInContainer(container, items, allowDecision, decisionCardKey, lo, hi) {
  var callResultMap = buildCallResultMap(items);
  var keySet = {};
  var start = lo == null ? 0 : lo;
  var end = hi == null ? items.length : hi;
  for (var ki = start; ki < end; ki++) {
    var km = items[ki];
    if (!km) continue;
    keySet[String(km.id || ("idx" + ki))] = true;
  }

  var existing = {};
  var stale = [];
  Array.prototype.slice.call(container.children).forEach(function(c) {
    if (c.id === "agent-working-indicator") return;
    if (c.classList && (c.classList.contains("warn") || c.classList.contains("info") ||
        (c.classList.contains("error") && !c.hasAttribute("data-adm-local-error")))) return;
    var mid = c.getAttribute ? c.getAttribute("data-msgid") : null;
    if (mid && keySet[mid] && !existing[mid]) existing[mid] = c;
    else stale.push(c);
  });
  for (var si = 0; si < stale.length; si++) stale[si].remove();

  var mounted = [];
  var pos = 0;
  for (var msgIdx = start; msgIdx < end; msgIdx++) {
    var msg = items[msgIdx];
    if (!msg) continue;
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
        if (!fresh) { if (el) el.remove(); continue; }
        fresh._admSig = sig;
        fresh._admDecisionKey = decisionState;
        restoreDetailsState(fresh, el);
        if (el) el.replaceWith(fresh);
        el = fresh;
      }
      el._admMsgRef = msg;
    }
    var expected = container.children[pos];
    if (expected !== el) container.insertBefore(el, expected || null);
    pos++;
    mounted.push({ el: el, idx: msgIdx, key: key });
  }

  container.querySelectorAll("details.msg-tool-call[data-call-id]").forEach(function(det) {
    var rp = callResultMap[det.getAttribute("data-call-id")] || null;
    if (det._admResultRef === rp) return;
    det._admResultRef = rp;
    var summary = det.firstElementChild;
    var st = det._admTool;
    var rpData = rp && rp.data ? rp.data : null;
    if (st) {
      st.result = rpData;
      if (st.built) {
        if (rpData) {
          var rTxt = rpData.content || rpData.data || "";
          if (!st.resultEl) {
            st.resultEl = buildToolResultSection(rpData);
            det.appendChild(st.resultEl);
          } else if (st.resultEl.textContent !== rTxt) {
            st.resultEl.textContent = rTxt;
          }
        } else if (st.resultEl) {
          st.resultEl.remove();
          st.resultEl = null;
        }
      }
    }
    if (summary) {
      if (rpData) {
        var failed = !!rpData.is_error;
        var retryable = failed && toolRetryHint(rpData);
        summary.innerHTML = iconSummary("wrench", (det.getAttribute("data-tool-name") || "tool") + toolStatusSuffix(true, failed, retryable));
        if (failed) summary.style.color = toolStatusColor(retryable);
      } else if (summary.style.color === "rgb(255, 107, 107)" || summary.style.color === "rgb(240, 160, 32)") {
        summary.style.color = "";
      }
    }
  });
  return mounted;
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

        var rawText = d.text || "";
        if (!String(rawText).trim()) {
          cancelScheduledMarkdown(pe);
          var emptyRef =  (pe);
          if (pe.firstChild) pe.textContent = "";
          emptyRef._admMdText = "";
          emptyRef._admMdFence = false;
          emptyRef._admMdPlain = false;
          break;
        }
        scheduleMarkdownText(pe, rawText);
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
        var rState = detailsStateValue(el.getAttribute("data-msgid"), rKey);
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
        var toolSt = peRef._admTool;
        if (toolSt) {
          toolSt.inputRaw = d.input || "";
          var rpData = rp && rp.data ? rp.data : null;
          toolSt.result = rpData;
          if (toolSt.built) {
            if (toolSt.inputEl && toolSt.inputShown !== toolSt.inputRaw) {
              fillToolInput(toolSt.inputEl, toolSt.inputRaw);
              toolSt.inputShown = toolSt.inputRaw;
            }
            if (rpData) {
              var rTxt = rpData.content || rpData.data || "";
              if (!toolSt.resultEl) {
                toolSt.resultEl = buildToolResultSection(rpData);
                pe.appendChild(toolSt.resultEl);
              } else if (toolSt.resultEl.textContent !== rTxt) {
                toolSt.resultEl.textContent = rTxt;
              }
            } else if (toolSt.resultEl) {
              toolSt.resultEl.remove();
              toolSt.resultEl = null;
            }
          }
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


      var userState = msgKey ? detailsStateValue(msgKey, partKey) : undefined;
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
      (function(d, key, mk) {
        d.addEventListener("toggle", function() {
          if (mk) setDetailsState(mk, key, d.open);
          if (d.open) ensureReasoningBody(d);
        });
      })(details, partKey, msgKey);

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
      var toolState = {
        built: false,
        inputRaw: partData.input || "",
        inputShown: null,
        inputEl: null,
        result: resultPart && resultPart.data ? resultPart.data : null,
        resultEl: null
      };
      toolDetails._admTool = toolState;
      var toolUserState = msgKey ? detailsStateValue(msgKey, partKey) : undefined;
      if (toolUserState !== undefined) toolDetails.open = !!toolUserState;
      (function(d, key, mk) {
        d.addEventListener("toggle", function() {
          if (mk) setDetailsState(mk, key, d.open);
          if (d.open) ensureToolCallBody(d);
        });
      })(toolDetails, partKey, msgKey);
      if (toolDetails.open) ensureToolCallBody(toolDetails);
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
      img.loading = "lazy";
      img.decoding = "async";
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
