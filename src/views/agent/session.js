
import { t as _t } from "../../i18n.js";
import { icon } from "../../icons.js";
import { S, invoke, store } from "./store.js";
import { api } from "./api.js";
import { escapeHtml, formatTime } from "./utils.js";
import { showError, showConfirm, showInfo, reportError, exitManualScrollMode, clearErrorNotices, updateContextUsage, updateStatusBar, updateSendButton, clearSendSafetyTimer } from "./ui.js";
import { getErrorMessage } from "./error.js";
import { renderMessages, renderTodos, roundOutlineEntries, revealRound } from "./render.js";
import { loadRoundIndex, ensureRoundLoaded, reloadLoadedRounds } from "./rounds.js";
import { resetPermissionState } from "./permission.js";
import { log } from "./log.js";
import { updateDecisionModeUI, clearDecisionMode, clearDecisionModes } from "./decision_mode.js";


var clearAllInFlight = false;




var convListLoadedOnce = new Set();

function hasConvListLoaded(wsId) {
  return !!wsId && convListLoadedOnce.has(wsId);
}






var CONV_PAGE_SIZE = 100;

var loadMoreConvsInFlight = false;


export function syncWxFollowSession() {
  try {
    invoke("set_ilink_current_session", { sessionId: S.currentConvId || "" }).catch(function() {});
  } catch (_) {}
}


export async function loadConversations(restoreCurrent) {
  console.log("[agent] 加载会话列表, workspace:", S.serverInfo ? S.serverInfo.workspace_id : "无");
  if (!S.serverInfo || !S.serverInfo.workspace_id) {
    console.error("[agent] 加载会话列表中止: serverInfo/workspace_id 缺失");
    return;
  }
  var wsId = S.serverInfo.workspace_id;

  if ((S.conversations || []).length === 0) renderConversationList();



  var resp = null, lastErr = null;
  try {
    for (var attempt = 1; attempt <= 3; attempt++) {
      try {
        resp = await api("GET", "/v1/workspaces/" + wsId + "/sessions?limit=" + CONV_PAGE_SIZE);
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        console.error("[agent] 加载会话列表失败(第" + attempt + "次):", e);
        if (attempt < 3) await new Promise(function(r) { setTimeout(r, 500); });
      }
    }
    if (lastErr !== null) {
      reportError(lastErr, { prefix: _t("加载会话列表失败: ") });
      return;
    }

    var list = Array.isArray(resp) ? resp : (resp && Array.isArray(resp.sessions) ? resp.sessions : null);
    if (list === null) {
      console.error("[agent] 会话列表响应格式异常:", JSON.stringify(resp).substring(0, 200));
      list = [];
    }

    store.setConversationsPage(wsId, list, list.length < CONV_PAGE_SIZE);
  } finally {


    convListLoadedOnce.add(wsId);
    renderConversationList();
  }
  console.log("[agent] 会话列表加载完成，共", S.conversations.length, "个, currentConvId:", S.currentConvId, "restore:", !!restoreCurrent);





  if (restoreCurrent && S.currentConvId) {
    await selectConversation(S.currentConvId);
    return;
  }






  if (!S.currentConvId && S.conversations.length > 0) {
    await selectConversation(S.conversations[0].id);
  }
}



export async function loadMoreConversations() {
  if (loadMoreConvsInFlight || !S.serverInfo || !S.serverInfo.workspace_id) return;
  if (S.convsComplete || (S.conversations || []).length === 0) return;
  loadMoreConvsInFlight = true;

  var sentinel = document.getElementById("agent-conv-load-more");
  var sentinelText = sentinel ? sentinel.textContent : "";
  if (sentinel) sentinel.textContent = _t("加载中...");
  try {
    var resp = await api("GET", "/v1/workspaces/" + S.serverInfo.workspace_id + "/sessions?limit=" + CONV_PAGE_SIZE + "&offset=" + S.conversations.length);
    var list = Array.isArray(resp) ? resp : [];
    store.appendConversations(S.serverInfo.workspace_id, list, list.length < CONV_PAGE_SIZE);
    renderConversationList();
  } catch (e) {
    console.error("[agent] 加载更多会话失败:", e);
    if (sentinel && sentinel.parentNode) sentinel.textContent = sentinelText || _t("加载更多会话…");
  } finally {
    loadMoreConvsInFlight = false;
  }
}



export async function refreshConversationMeta(convId) {
  if (!convId || !S.serverInfo || !S.serverInfo.workspace_id) return;
  var wsId = S.serverInfo.workspace_id;
  try {
    var conv = await api("GET", "/v1/workspaces/" + wsId + "/sessions/" + convId);
    var wsState = store.workspaces.get(wsId);
    if (!wsState) return;
    var idx = wsState.conversations.findIndex(function(c) { return c.id === convId; });
    var newList = wsState.conversations.slice();
    if (idx === -1) {

      newList.unshift(conv);
    } else {
      newList[idx] = Object.assign({}, newList[idx], conv);

      newList.sort(function(a, b) { return (b.updated_at || 0) - (a.updated_at || 0); });
    }
    store.setConversations(wsId, newList);
    if (wsState.currentConvId === convId) store.setCurrentConv(wsId, conv);
    if (wsId === S.activeWsId) renderConversationList();
  } catch (_) {}
}




export function renderConversationList() {
  const container = document.getElementById("agent-conv-list");
  if (!container) return;
  ensureConvListDelegation(container);


  var list = S.conversations;


  var clearBtn =  (document.getElementById("agent-conv-clear-all"));
  if (clearBtn) clearBtn.disabled = clearAllInFlight || list.length === 0;

  if (list.length === 0) {


    var listWsId = S.serverInfo ? S.serverInfo.workspace_id : "";
    if (listWsId && !hasConvListLoaded(listWsId)) {
      container.innerHTML = '<div class="conv-list-loading"><span class="conv-list-spinner"></span>' + _t("加载中...") + '</div>';
    } else {
      container.innerHTML = '<div style="padding:12px 14px;color:var(--c-text-4);font-size:12px;">' + _t("暂无会话") + '</div>';
    }
    return;
  }


  var frag = document.createDocumentFragment();
  list.forEach(function(conv) {
    var item = document.createElement("div");
    var isActive = conv.id === S.currentConvId;
    item.className = "conv-item" + (isActive ? " active" : "");
    if (conv.id != null) item.setAttribute("data-conv-id", String(conv.id));
    var msgCount = conv.message_count || conv.messages || 0;
    var lastTime = conv.updated_at || conv.last_time || "";


    var activeRunInfo = (S.runs || []).find(function(r) { return r.sessionId === conv.id && !r.queued; });
    var queuedRunInfo = !activeRunInfo && (S.runs || []).find(function(r) { return r.sessionId === conv.id && r.queued; });
    var isActiveRun = !!activeRunInfo;
    var isQueuedRun = !!queuedRunInfo;
    var isBusy = isActiveRun || isQueuedRun || conv.is_busy || conv.busy || false;

    var starHtml = isActive ? '<span class="conv-item-star">' + icon("star", 12) + '</span>' : '';
    var busyHtml = isBusy
      ? '<span class="conv-item-busy' + (isQueuedRun ? " queued" : "") + '" title="' + (isQueuedRun ? _t("排队中") : _t("运行中")) + '"></span>'
      : '';

    item.innerHTML =
      '<div class="conv-item-title">' + starHtml + busyHtml +
        '<span style="overflow:hidden;text-overflow:ellipsis;">' + escapeHtml(conv.title || conv.name || _t("新会话")) + "</span>" +
      "</div>" +
      '<div class="conv-item-meta">' +
        '<span>' + msgCount + ' ' + _t(' 条消息') + '</span>' +
        (lastTime ? '<span>' + formatTime(lastTime) + "</span>" : "") +
      "</div>" +
      '<div class="conv-item-actions">' +
        '<button class="conv-action-btn" data-action="rename" title="' + _t("重命名") + '">' + icon("pencil", 12) + '</button>' +
        '<button class="conv-action-btn delete" data-action="delete" title="' + _t("删除") + '">' + icon("x", 12) + '</button>' +
      "</div>";

    frag.appendChild(item);
  });

  if (!S.convsComplete) {
    var more = document.createElement("div");
    more.className = "conv-load-more";
    more.id = "agent-conv-load-more";
    more.textContent = _t("加载更多会话…");
    frag.appendChild(more);
  }
  container.innerHTML = "";
  container.appendChild(frag);



}



function ensureConvListDelegation(container) {
  var cref =  (container);
  if (cref._admConvDelegated) return;
  cref._admConvDelegated = true;
  container.addEventListener("click", function(e) {
    var target = e.target instanceof Element ? e.target : null;
    if (!target) return;

    if (target.id === "agent-conv-load-more" || (target.closest && target.closest("#agent-conv-load-more"))) {
      loadMoreConversations();
      return;
    }
    var btn = target.closest(".conv-action-btn");
    if (btn) {
      e.stopPropagation();
      var actItem = btn.closest(".conv-item");
      var action = btn.getAttribute("data-action") || "";
      var actionConvId = actItem ? actItem.getAttribute("data-conv-id") : null;
      if (actionConvId) handleConvAction(action, actionConvId);
      return;
    }
    var item = target.closest(".conv-item");
    if (item) {
      var convId = item.getAttribute("data-conv-id");
      if (convId) selectConversation(convId);
    }
  });

  container.addEventListener("scroll", function() {
    if (S.convsComplete) return;
    if (container.scrollTop + container.clientHeight >= container.scrollHeight - 60) loadMoreConversations();
  });
}





export function clearAllConversations() {
  if (clearAllInFlight || !S.serverInfo || !S.serverInfo.workspace_id) return;
  var wsId = S.serverInfo.workspace_id;
  if ((S.conversations || []).length === 0 && S.convsComplete) {
    showInfo(_t("当前没有可清除的对话"));
    return;
  }
  showConfirm(_t("确定清除全部对话？删除后不可恢复"), function() {
    doClearAllConversations(wsId);
  });
}

async function doClearAllConversations(wsId) {
  log.debug("ui.session", "ui.session.clear_all", "Clearing all conversations", {}, { ws: wsId });
  clearAllInFlight = true;
  renderConversationList();
  var wsState = store.workspaces.get(wsId);
  if (!wsState) { clearAllInFlight = false; return; }

  if (!wsState.convsComplete) {
    try {
      var complete = false;
      while (!complete) {
        var offset = wsState.conversations.length;
        var page = await api("GET", "/v1/workspaces/" + wsId + "/sessions?limit=" + CONV_PAGE_SIZE + "&offset=" + offset);
        if (!Array.isArray(page)) page = [];
        var prevLen = wsState.conversations.length;
        if (page.length > 0) store.appendConversations(wsId, page, page.length < CONV_PAGE_SIZE);


        complete = page.length < CONV_PAGE_SIZE || wsState.conversations.length === prevLen;
      }
    } catch (e) {
      console.error("[agent] 补拉会话列表失败，按已加载清单清除:", e);
    }
  }
  var ids = (wsState.conversations || [])
    .map(function(c) { return c.id; })
    .filter(function(id) { return id !== undefined && id !== null && id !== ""; });
  if (ids.length === 0) {
    clearAllInFlight = false;
    showInfo(_t("当前没有可清除的对话"));
    return;
  }
  var deleted = {};
  var failed = 0;
  for (var i = 0; i < ids.length; i++) {
    try {
      await api("DELETE", "/v1/workspaces/" + wsId + "/sessions/" + ids[i]);
      deleted[ids[i]] = true;
    } catch (e) {
      failed++;
      console.error("[agent] 清除会话失败:", ids[i], e);
    }
  }
  clearAllInFlight = false;
  clearDecisionModes(wsId, Object.keys(deleted));



  var wsState = store.workspaces.get(wsId);
  var runCleared = false;
  if (wsState) {
    store.setConversations(wsId, wsState.conversations.filter(function(c) { return !deleted[c.id]; }));
    if (wsState.currentConvId && deleted[wsState.currentConvId]) {
      store.setCurrentConvId(wsId, null);
      updateDecisionModeUI();
      store.setCurrentConv(wsId, null);
      store.setMessages(wsId, []);
    }

    var deletedIds = Object.keys(deleted);
    runCleared = deletedIds.some(function(id) { return store.hasRun(wsId, id) || store.isQueued(wsId, id); });
    if (runCleared) {
      deletedIds.forEach(function(id) { store.cancelRun(wsId, id); });

      if (wsId === S.activeWsId && !S.isSending) clearSendSafetyTimer();
    }
  }


  if (S.serverInfo && S.serverInfo.workspace_id === wsId) {
    renderConversationList();

    if (runCleared && !S.isSending) updateStatusBar("ready", null, S.contextUsage.used);
    if (!S.currentConvId) {
      resetPermissionState();
      syncWxFollowSession();
      clearErrorNotices();
      store.setContextUsage(wsId, 0, S.contextUsage.max, false);
      document.getElementById("agent-conv-title").textContent = _t("选择或创建一个会话");
      renderMessages();
      renderTodos([]);
      updateContextUsage();
      updateSendButton();
    }
  }

  if (failed > 0) {
    showError(_t("部分对话清除失败（") + failed + _t(" 个），请重试"));
    loadConversations();
    return;
  }
  showInfo(_t("已清除全部对话"));
}












var outlineRenderScheduled = false;
var outlineState = { msgsArray: null, convId: null, entries: [] };
var outlineHeights = new Map();
var outlineMounted = new Map();
var outlineActiveKey = "";
var outlineScrollRaf = 0;
var OUTLINE_ROW_H = 56;
var OUTLINE_OVERSCAN = 320;

export function scheduleMessageOutline() {
  if (outlineRenderScheduled) return;
  outlineRenderScheduled = true;
  requestAnimationFrame(function() {
    outlineRenderScheduled = false;

    try {
      renderMessageOutline();
    } catch (e) {
      reportError(e, { prefix: _t("大纲渲染失败: ") });
    }
  });
}


function getOutlineEntries() {
  var convId = S.currentConvId || "";
  if (outlineState.convId !== convId) {
    outlineState.convId = convId;
    outlineState.msgsArray = null;
    outlineState.entries = [];
    outlineHeights.clear();
    outlineActiveKey = "";
  }
  if (outlineState.msgsArray === S.messages) return outlineState.entries;
  outlineState.msgsArray = S.messages;
  outlineState.entries = roundOutlineEntries(S.messages);
  return outlineState.entries;
}


function outlineItemHeight(key) {
  var h = outlineHeights.get(key);
  return h > 0 ? h : OUTLINE_ROW_H;
}


function ensureOutlineDelegation(container) {
  var cref =  (container);
  if (cref._admOutlineDelegated) return;
  cref._admOutlineDelegated = true;
  container.addEventListener("click", function(e) {
    var target = e.target instanceof Element ? e.target : null;
    var item = target ? target.closest(".outline-item") : null;
    if (!item || !container.contains(item)) return;
    setOutlinePanelOpen(false);
    scrollToRound(item.getAttribute("data-round-key") || "", item);
  });
  container.addEventListener("scroll", function() {
    if (outlineScrollRaf) return;
    outlineScrollRaf = requestAnimationFrame(function() {
      outlineScrollRaf = 0;
      try {
        renderMessageOutline();
      } catch (e) {
        reportError(e, { prefix: _t("大纲渲染失败: ") });
      }
    });
  }, { passive: true });
}

export function renderMessageOutline() {
  var container = document.getElementById("agent-outline-list");
  if (!container) return;
  ensureOutlineDelegation(container);

  var visible = getOutlineEntries();

  var countEl = document.getElementById("agent-outline-count");
  if (countEl && countEl.textContent !== String(visible.length)) countEl.textContent = String(visible.length);
  updateOutlineFabBadge(visible.length);

  if (visible.length === 0) {
    outlineMounted.forEach(function(node) { if (node.parentNode) node.remove(); });
    outlineMounted.clear();
    if (!container.querySelector(".agent-outline-empty")) {
      container.innerHTML =
        '<div class="agent-outline-empty">' +
          '<div class="agent-outline-empty-icon">' + icon("list-tree", 28) + '</div>' +
          '<div>' + _t("暂无对话记录") + '</div>' +
          '<div style="margin-top:6px;font-size:11px;">' + _t("在左侧开始对话后将自动出现") + '</div>' +
        '</div>';
    }
    return;
  }
  var emptyEl = container.querySelector(".agent-outline-empty");
  if (emptyEl) emptyEl.remove();

  var viewH = container.clientHeight;
  if (viewH <= 0) return;

  var scrollTop = container.scrollTop;
  var total = 0;
  for (var t = 0; t < visible.length; t++) total += outlineItemHeight(visible[t].key);
  if (scrollTop > total) scrollTop = total;
  var topLimit = scrollTop - OUTLINE_OVERSCAN;
  var bottomLimit = scrollTop + viewH + OUTLINE_OVERSCAN;
  var first = -1;
  var last = -1;
  var y = 0;
  var aboveBefore = 0;
  for (var i = 0; i < visible.length; i++) {
    var h = outlineItemHeight(visible[i].key);
    if (first < 0 && y + h >= topLimit) { first = i; aboveBefore = y; }
    if (y <= bottomLimit) last = i;
    y += h;
    if (y > bottomLimit && first >= 0) break;
  }
  if (first < 0) first = visible.length - 1;
  if (last < first) last = first;

  var willKeys = {};
  for (var w = first; w <= last; w++) willKeys[visible[w].key] = true;
  outlineMounted.forEach(function(node, key) {
    if (willKeys[key]) return;
    if (node.parentNode) node.remove();
    outlineMounted.delete(key);
  });

  var topSpacer = container.querySelector(":scope > .outline-spacer-top");
  if (!topSpacer) {
    topSpacer = document.createElement("div");
    topSpacer.className = "outline-spacer-top";
    container.insertBefore(topSpacer, container.firstChild);
  }
  var bottomSpacer = container.querySelector(":scope > .outline-spacer-bottom");
  if (!bottomSpacer) {
    bottomSpacer = document.createElement("div");
    bottomSpacer.className = "outline-spacer-bottom";
    container.appendChild(bottomSpacer);
  }

  var pos = 1;
  var mountedNodes = [];
  for (var j = first; j <= last; j++) {
    var it = visible[j];
    var node = outlineMounted.get(it.key);
    if (!node) {
      node = buildOutlineItem(it, j);
      outlineMounted.set(it.key, node);
    } else {
      updateOutlineItem(node, it, j);
    }
    node.classList.toggle("active", it.key === outlineActiveKey);
    var expected = container.children[pos];
    if (expected !== node) container.insertBefore(node, expected || null);
    pos++;
    mountedNodes.push({ node: node, key: it.key });
  }
  if (container.lastElementChild !== bottomSpacer) container.appendChild(bottomSpacer);

  var heightsChanged = false;
  for (var m = 0; m < mountedNodes.length; m++) {
    var nh = mountedNodes[m].node.offsetHeight;
    if (nh > 0 && outlineHeights.get(mountedNodes[m].key) !== nh) {
      outlineHeights.set(mountedNodes[m].key, nh);
      heightsChanged = true;
    }
  }
  var above = 0;
  for (var a = 0; a < first; a++) above += outlineItemHeight(visible[a].key);
  var below = 0;
  for (var b = last + 1; b < visible.length; b++) below += outlineItemHeight(visible[b].key);
  if (topSpacer._admH !== above) { topSpacer.style.height = above + "px"; topSpacer._admH = above; }
  if (bottomSpacer._admH !== below) { bottomSpacer.style.height = below + "px"; bottomSpacer._admH = below; }
  if (heightsChanged) {
    var delta = above - aboveBefore;
    if (delta) container.scrollTop = scrollTop + delta;
  }
}


function buildOutlineItem(item, idx) {
  var node = document.createElement("div");
  node.className = "outline-item";
  node.setAttribute("data-round-key", item.key);
  var bar = document.createElement("span");
  bar.className = "outline-item-bar";
  var body = document.createElement("div");
  body.className = "outline-item-body";
  var meta = document.createElement("div");
  meta.className = "outline-item-meta";
  var idxEl = document.createElement("span");
  idxEl.className = "outline-item-idx";
  var timeEl = document.createElement("span");
  timeEl.style.cssText = "margin-left:auto;color:var(--c-text-4);";
  meta.appendChild(idxEl);
  meta.appendChild(timeEl);
  var titleEl = document.createElement("div");
  titleEl.className = "outline-item-title";
  body.appendChild(meta);
  body.appendChild(titleEl);
  node.appendChild(bar);
  node.appendChild(body);
   (node)._adm = { idxEl: idxEl, timeEl: timeEl, titleEl: titleEl, rawTime: "", idx: -1, title: null };
  updateOutlineItem(node, item, idx);
  return node;
}


function updateOutlineItem(node, item, idx) {
  var st =  (node)._adm;
  if (st.idx !== idx) {
    st.idx = idx;
    st.idxEl.textContent = "#" + (idx + 1);
  }
  var rawTime = item.createdAt || "";
  if (st.rawTime !== rawTime) {
    st.rawTime = rawTime;
    var time = formatTime(rawTime);
    st.timeEl.textContent = time ? "· " + time : "";
    st.timeEl.style.display = time ? "" : "none";
  }
  if (st.title !== item.title) {
    st.title = item.title;
    st.titleEl.textContent = item.title;
  }
}



function scrollToRound(roundKey, sourceItem) {
  var area = document.getElementById("agent-msg-area");
  if (!area) return;
  outlineActiveKey = roundKey;
  S.manualScrollMode = true;
  var target = revealRound(roundKey);
  if (!target) {
    showError(_t("未找到对应轮次（可能已被删除）"));
    return;
  }
  target.scrollTop = 0;





  var jumpTs = Date.now();
  S.programmaticScroll = true;
  S.lastProgrammaticScroll = jumpTs;
  S.manualScrollMode = false;
  try {
    target.scrollIntoView({ behavior: "smooth", block: "center" });
  } catch (_) {
    target.scrollIntoView();
  }
  setTimeout(function() {
    if (S.lastProgrammaticScroll === jumpTs) S.programmaticScroll = false;
  }, 500);

  target.classList.remove("flash-highlight");

   (target).offsetWidth;
  target.classList.add("flash-highlight");
  setTimeout(function() { try { target.classList.remove("flash-highlight"); } catch (_) {} }, 1300);

  if (sourceItem) {
    var prev = sourceItem.parentNode && sourceItem.parentNode.querySelector(".outline-item.active");
    if (prev && prev !== sourceItem) prev.classList.remove("active");
    sourceItem.classList.add("active");
  }

  try {

    import("./ui.js").then(function(ui) { ui.updateScrollBottomBtn(); }).catch(function() {});
  } catch (_) {}
}




function updateOutlineFabBadge(total) {
  var badge = document.getElementById("agent-outline-fab-badge");
  if (!badge) return;
  if (total > 0) {
    var text = total > 99 ? "99+" : String(total);
    if (badge.textContent !== text) badge.textContent = text;
    if (badge.style.display === "none") badge.style.display = "";
  } else if (badge.style.display !== "none") {
    badge.style.display = "none";
  }
}


export function setOutlinePanelOpen(open) {
  var panel = document.getElementById("agent-outline-panel");
  var fab = document.getElementById("agent-outline-fab");
  if (!panel || !fab) return;
  if (open) {
    panel.classList.add("show");
    fab.classList.add("active");
    try {
      renderMessageOutline();
    } catch (e) {
      reportError(e, { prefix: _t("大纲渲染失败: ") });
    }
  } else {
    panel.classList.remove("show");
    fab.classList.remove("active");
  }
}

export function isOutlinePanelOpen() {
  var panel = document.getElementById("agent-outline-panel");
  return !!(panel && panel.classList.contains("show"));
}

export function toggleOutlinePanel() {
  setOutlinePanelOpen(!isOutlinePanelOpen());
}

function handleConvAction(action, convId) {
  switch (action) {
    case "rename":
      var oldConv = S.conversations.find(function(c) { return c.id === convId; });
      var defaultName = oldConv ? (oldConv.title || oldConv.name || "") : "";
      var newName = prompt(_t("重命名会话:"), defaultName);
      if (newName && newName !== defaultName) {




        var body = {
          id: convId,
          title: newName,
          cost: oldConv ? (oldConv.cost || 0) : 0,
          todos: oldConv ? (oldConv.todos || []) : [],
          PromptTokens: oldConv ? (oldConv.prompt_tokens || 0) : 0,
          CompletionTokens: oldConv ? (oldConv.completion_tokens || 0) : 0,
          SummaryMessageID: oldConv ? (oldConv.summary_message_id || "") : ""
        };
        api("PUT", "/v1/workspaces/" + S.serverInfo.workspace_id + "/sessions/" + convId, body)
          .then(function() {

            var renamedList = S.conversations.map(function(c) {
              if (c.id === convId) return Object.assign({}, c, { title: newName, name: newName });
              return c;
            });
            store.setConversations(S.serverInfo.workspace_id, renamedList);
            if (S.currentConvId === convId && S.currentConv) {
              store.setCurrentConv(S.serverInfo.workspace_id, Object.assign({}, S.currentConv, { title: newName }));
            }
            renderConversationList();
            if (S.currentConvId === convId) {
              document.getElementById("agent-conv-title").textContent = newName;
            }
          })
          .catch(function(e) { reportError(e, { prefix: _t("重命名失败: ") }); });
      }
      break;
    case "delete":
      showConfirm(_t("确定删除此会话？"), function() {
        api("DELETE", "/v1/workspaces/" + S.serverInfo.workspace_id + "/sessions/" + convId)
          .then(function() {
            clearDecisionMode(S.serverInfo.workspace_id, convId);
            if (S.currentConvId === convId) {
              resetPermissionState();
              store.setCurrentConvId(S.serverInfo.workspace_id, null);
              updateDecisionModeUI();
              syncWxFollowSession();
              store.setCurrentConv(S.serverInfo.workspace_id, null);
              store.setMessages(S.serverInfo.workspace_id, []);
              renderMessages();
              renderTodos([]);
              document.getElementById("agent-conv-title").textContent = _t("选择或创建一个会话");
            }
            loadConversations();
          })
          .catch(function(e) { reportError(e, { prefix: _t("删除失败: ") }); });
      });
      break;
  }
}

export async function selectConversation(convId) {
  log.debug("ui.session", "ui.session.select", "Conversation selected", {}, { ws: S.serverInfo && S.serverInfo.workspace_id, session: convId || undefined });
  if (convId !== S.currentConvId) { resetPermissionState(); exitManualScrollMode(); clearErrorNotices(); }
  store.setCurrentConvId(S.serverInfo.workspace_id, convId);
  updateDecisionModeUI();
  syncWxFollowSession();
  renderConversationList();


  updateSendButton();
  var otherRuns = (S.runs || []).filter(function(r) { return r.sessionId !== convId && !r.queued; });
  var isCurrentQueued = !!(S.queuedRun && S.queuedRun.sessionId === convId);
  if (isCurrentQueued) {
    var stateElQ = document.getElementById("agent-status-state");
    if (stateElQ) {
      stateElQ.innerHTML = '<span class="status-state-dot busy"></span>' + _t('排队中');
    }
    showInfo(_t("当前会话有消息排队中，将在本轮结束后自动执行"));
  } else if (otherRuns.length > 0) {
    var otherNames = otherRuns.map(function(r) {
      var conv = S.conversations.find(function(c) { return c.id === r.sessionId; });
      return conv ? (conv.title || conv.name || _t("其它会话")) : _t("其它会话");
    });
    updateStatusBar("busy", null, S.contextUsage.used);
    var stateEl = document.getElementById("agent-status-state");
    if (stateEl) {
      stateEl.innerHTML = '<span class="status-state-dot busy"></span>' + escapeHtml(otherNames[0]) + " " + _t("运行中");
    }

    showInfo(_t("同工作区已有会话在运行（") + otherNames.join(_t("、")) + _t("）：当前会话可正常发送并与之并行执行"));
  }

  var wsId = S.serverInfo.workspace_id;
  try {

    await api("POST", "/v1/workspaces/" + wsId + "/current-session?client_id=" + S.clientId, {
      session_id: convId
    }).catch(function() {});


    var conv = await api("GET", "/v1/workspaces/" + wsId + "/sessions/" + convId);

    if (S.currentConvId !== convId || !S.serverInfo || S.serverInfo.workspace_id !== wsId) return;
    store.setCurrentConv(wsId, conv);
    document.getElementById("agent-conv-title").textContent = S.currentConv.title || _t("会话");





    var roundsData = null;
    try {
      roundsData = await loadRoundIndex(wsId, convId);
    } catch (roundsErr) {
      if (!roundsErr || !roundsErr.unsupportedRounds) throw roundsErr;
      roundsData = null;
    }
    if (S.currentConvId !== convId || !S.serverInfo || S.serverInfo.workspace_id !== wsId) return;

    if (roundsData) {
      store.setRoundIndex(wsId, convId, roundsData, {});
      var runningForConv = (S.activeRun && S.activeRun.sessionId === convId) ||
        (S.queuedRun && S.queuedRun.sessionId === convId);
      var rawRounds = Array.isArray(roundsData.rounds) ? roundsData.rounds : [];
      if (runningForConv && rawRounds.length > 0) {
        var lastRaw = rawRounds[rawRounds.length - 1];
        var lastKey = (lastRaw && lastRaw.key) || (lastRaw && lastRaw.user_message_id ? "r:" + lastRaw.user_message_id : "r:preamble");
        renderMessages();
        await ensureRoundLoaded(lastKey, { wsId: wsId, convId: convId });
        if (S.currentConvId !== convId || !S.serverInfo || S.serverInfo.workspace_id !== wsId) return;
      }
    } else {
      var msgs = await api("GET", "/v1/workspaces/" + wsId + "/sessions/" + convId + "/messages");
      if (S.currentConvId !== convId || !S.serverInfo || S.serverInfo.workspace_id !== wsId) return;
      if (!Array.isArray(msgs)) msgs = msgs.messages || [];
      store.setMessagesKeepPending(wsId, msgs, convId);
    }
    renderMessages();


    if (S.currentConv.context_tokens) {
      store.setContextUsage(S.serverInfo.workspace_id, S.currentConv.context_tokens, S.contextUsage.max, false);
    } else if (roundsData && roundsData.context_tokens) {
      store.setContextUsage(S.serverInfo.workspace_id, roundsData.context_tokens, S.contextUsage.max, !!roundsData.context_estimated);
    } else {
      store.setContextUsage(S.serverInfo.workspace_id, estimateContextTokens(S.messages), S.contextUsage.max, true);
    }
    updateContextUsage();


    renderTodos(S.currentConv.todos);


    document.dispatchEvent(new CustomEvent("agent-conversation-changed"));
    document.dispatchEvent(new CustomEvent("agent-messages-changed"));
  } catch (e) {
    console.error("[agent] 加载会话失败:", convId, e);
    reportError(e, { prefix: _t("加载会话失败: ") });

    if (S.currentConvId !== convId || !S.serverInfo || S.serverInfo.workspace_id !== wsId) return;



    var errText = getErrorMessage(e);
    var isGone = errText.indexOf("no rows") !== -1 || errText.indexOf("404") !== -1
      || (e && (e.status === 404 || e.code === 404));
    if (isGone) {
      if (S.currentConvId === convId) {
        store.setCurrentConvId(S.serverInfo.workspace_id, null);
        updateDecisionModeUI();
        store.setCurrentConv(S.serverInfo.workspace_id, null);
        store.setMessages(S.serverInfo.workspace_id, []);
        syncWxFollowSession();
      }
      var filtered = S.conversations.filter(function(c) { return c.id !== convId; });
      store.setConversations(S.serverInfo.workspace_id, filtered);
      renderConversationList();
      if (filtered.length > 0) {
        await selectConversation(filtered[0].id);
      } else {
        document.getElementById("agent-conv-title").textContent = _t("选择或创建一个会话");
        renderMessages();
        renderTodos([]);
        updateSendButton();
      }
    }
  }
}

export async function newConversation() {
  console.log("[agent] 创建新会话");
  if (!S.serverInfo) return;
  try {

    const resp = await api("POST", "/v1/workspaces/" + S.serverInfo.workspace_id + "/sessions", {
      title: _t("新会话 ") + new Date().toLocaleTimeString("zh-CN", { hour12: false }),
    });

    if (!resp || !resp.id) {
      showError(_t("创建会话失败: 服务端返回无效响应"));
      return;
    }
    resetPermissionState();
    exitManualScrollMode();
    clearErrorNotices();
    store.setCurrentConvId(S.serverInfo.workspace_id, resp.id);
    await api("POST", "/v1/workspaces/" + S.serverInfo.workspace_id + "/current-session?client_id=" + S.clientId, {
      session_id: resp.id
    }).catch(function() {});
    updateDecisionModeUI();
    syncWxFollowSession();
    store.activateRoundMode(S.serverInfo.workspace_id, resp.id);
    store.setCurrentConv(S.serverInfo.workspace_id, resp);
    store.setContextUsage(S.serverInfo.workspace_id, 0, S.contextUsage.max, false);
    await loadConversations();
    renderMessages();
    renderTodos([]);
    document.getElementById("agent-conv-title").textContent = resp.title || _t("新会话");
    updateContextUsage();
  } catch (e) {
    reportError(e, { prefix: _t("创建会话失败: ") });
  }
}



export async function refreshMessages(opts) {
  opts = opts || {};
  if (!S.currentConvId || !S.serverInfo) return;
  var wsId = S.serverInfo.workspace_id;
  var convId = S.currentConvId;
  if (store.isRoundMode(wsId) && store.getRoundConvId(wsId) === convId) {
    try {
      var idx = await loadRoundIndex(wsId, convId);
      if (S.currentConvId !== convId || !S.serverInfo || S.serverInfo.workspace_id !== wsId) return;
      store.setRoundIndex(wsId, convId, idx, { preserveLoaded: true });
      await reloadLoadedRounds(wsId, convId, { ensureLast: !!opts.ensureLast });
      if (S.currentConvId !== convId || !S.serverInfo || S.serverInfo.workspace_id !== wsId) return;
      renderMessages();
      document.dispatchEvent(new CustomEvent("agent-messages-changed"));
      return;
    } catch (e) {
      if (!e || !e.unsupportedRounds) return;
    }
  }
  try {
    var msgs = await api("GET", "/v1/workspaces/" + wsId + "/sessions/" + convId + "/messages");

    if (S.currentConvId !== convId) return;
    if (!Array.isArray(msgs)) msgs = msgs.messages || [];
    store.setMessagesKeepPending(wsId, msgs, convId);
    renderMessages();
  } catch (_) {}
}




function estimateContextTokens(msgs) {
  if (!Array.isArray(msgs) || msgs.length === 0) return 0;


  var start = 0;
  if (S.currentConv && S.currentConv.summary_message_id) {
    var idx = msgs.findIndex(function(m) { return m.id === S.currentConv.summary_message_id; });
    if (idx >= 0) start = idx;
  }

  var cjkRe = /[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/;
  function countText(text) {
    if (!text) return 0;
    var cjk = 0, other = 0;
    for (var i = 0; i < text.length; i++) {
      if (cjkRe.test(text[i])) cjk++; else other++;
    }
    return cjk + Math.ceil(other / 4);
  }

  var total = 0;
  for (var m = start; m < msgs.length; m++) {
    var msg = msgs[m];
    total += 4;
    if (msg.content) total += countText(msg.content);
    if (!msg.parts || !Array.isArray(msg.parts)) continue;
    msg.parts.forEach(function(p) {
      if (!p || !p.data) return;
      switch (p.type) {
        case "text": total += countText(p.data.text); break;
        case "reasoning": total += countText(p.data.thinking); break;
        case "tool_call": total += countText(p.data.name) + countText(p.data.input); break;
        case "tool_result": total += countText(p.data.content); break;
        case "shell_command": total += countText(p.data.command) + countText(p.data.output); break;

      }
    });
  }
  return total;
}
