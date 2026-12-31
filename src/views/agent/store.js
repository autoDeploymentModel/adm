



















import { stripSystemInfoText, getTextFromParts } from "./utils.js";
import { log } from "./log.js";
import { invoke } from "./api.js";

export { invoke };
export const listen = window.__adm_listen;


function _frozen(arr) { return Object.freeze(arr.slice()); }
function _frozenObj(obj) { return Object.freeze(Object.assign({}, obj)); }


class WorkspaceState {
  constructor() {
    this.conversations = [];
    this.currentConvId = null;
    this.currentConv = null;
    this.messages = [];


    this.convsComplete = true;
    this.isSending = false;
    this.activeRun = null;
    this.queuedRun = null;
    this.runStats = null;


    this.runs = new Map();
    this.queued = new Map();

    this.runStatsBySession = new Map();
    this.contextUsage = { used: 0, max: 0, estimated: false };
    this.agentInfo = null;



    this.agentInitialized = false;
  }



  syncDerived() {
    this.activeRun = this.currentConvId ? (this.runs.get(this.currentConvId) || null) : null;
    var q = this.currentConvId ? this.queued.get(this.currentConvId) : null;
    this.queuedRun = (q && q.length > 0) ? q[0] : null;
    this.runStats = this.currentConvId ? (this.runStatsBySession.get(this.currentConvId) || null) : null;

    this.isSending = this.runs.size > 0 || this.queued.size > 0;
  }


  runsList() {
    var out = [];
    this.runs.forEach(function(run) { out.push({ workspaceId: run.workspaceId, sessionId: run.sessionId, runId: run.runId, queued: false }); });
    this.queued.forEach(function(list) {
      (list || []).forEach(function(run) { out.push({ workspaceId: run.workspaceId, sessionId: run.sessionId, runId: run.runId, queued: true }); });
    });
    return out;
  }

}


class Store {
  constructor() {
    this.workspaces = new Map();
    this.activeWsId = null;
  }

  registerWorkspace(wsId) {
    if (!this.workspaces.has(wsId)) this.workspaces.set(wsId, new WorkspaceState());
  }

  removeWorkspace(wsId) {
    this.workspaces.delete(wsId);
  }

  getActiveWs() {
    return this.workspaces.get(this.activeWsId);
  }

  bindToS() {
    var ws = this.getActiveWs();
    if (!ws) return;

    ws.syncDerived();

    if (ws._frozenConversationsSource !== ws.conversations || !ws._frozenConversations) {
      ws._frozenConversationsSource = ws.conversations;
      ws._frozenConversations = Object.freeze(ws.conversations || []);
    }
    S.conversations = ws._frozenConversations;
    S.currentConvId = ws.currentConvId;
    S.currentConv = ws.currentConv ? _frozenObj(ws.currentConv) : null;
    if (ws._frozenMessagesSource !== ws.messages || !ws._frozenMessages) {
      ws._frozenMessagesSource = ws.messages;
      ws._frozenMessages = Object.freeze(ws.messages || []);
    }
    S.messages = ws._frozenMessages;
    S.convsComplete = ws.convsComplete;
    S.isSending = ws.isSending;

    S.activeRun = ws.activeRun;
    S.queuedRun = ws.queuedRun;
    S.runStats = ws.runStats;
    S.runs = _frozen(ws.runsList());
    S.contextUsage = _frozenObj(ws.contextUsage);
    S.agentInfo = ws.agentInfo ? _frozenObj(ws.agentInfo) : null;
    S.activeWsId = this.activeWsId;
    if (S.serverInfo) S.serverInfo.workspace_id = this.activeWsId;
    this.syncAgentBusy();
  }


  _publishRuns(wsId, ws) {
    ws.syncDerived();
    this.syncAgentBusy();
    if (wsId === this.activeWsId) this.bindToS();
  }

  setActive(wsId) {
    this.activeWsId = wsId;
    this.registerWorkspace(wsId);
    this.bindToS();
  }


  setSession(wsId, patch) {
    var ws = this.workspaces.get(wsId);
    if (!ws) return;
    if (patch.currentConvId !== undefined) ws.currentConvId = patch.currentConvId;
    if (patch.currentConv !== undefined) ws.currentConv = patch.currentConv;
    if (patch.conversations !== undefined) ws.conversations = (patch.conversations || []).slice();
    if (patch.messages !== undefined) ws.messages = (patch.messages || []).slice();
    if (wsId === this.activeWsId) this.bindToS();
  }

  setConversations(wsId, list) {
    var ws = this.workspaces.get(wsId);
    if (!ws) return;
    ws.conversations = (list || []).slice();
    if (wsId === this.activeWsId) this.bindToS();
  }


  setConversationsPage(wsId, list, complete) {
    var ws = this.workspaces.get(wsId);
    if (!ws) return;
    ws.conversations = (list || []).slice();
    ws.convsComplete = !!complete;
    if (wsId === this.activeWsId) this.bindToS();
  }




  appendConversations(wsId, list, complete) {
    var ws = this.workspaces.get(wsId);
    if (!ws) return;
    var seen = {};
    ws.conversations.forEach(function(c) { seen[c.id] = true; });
    var merged = ws.conversations.slice();
    (list || []).forEach(function(c) {
      if (c && c.id && !seen[c.id]) { merged.push(c); seen[c.id] = true; }
    });
    if ((list || []).length > 0 && merged.length === ws.conversations.length) complete = true;
    ws.conversations = merged;
    ws.convsComplete = !!complete;
    if (wsId === this.activeWsId) this.bindToS();
  }

  setCurrentConvId(wsId, id) {
    var ws = this.workspaces.get(wsId);
    if (!ws) return;
    ws.currentConvId = id;
    if (wsId === this.activeWsId) this.bindToS();
  }

  setCurrentConv(wsId, conv) {
    var ws = this.workspaces.get(wsId);
    if (!ws) return;
    ws.currentConv = conv;
    if (wsId === this.activeWsId) this.bindToS();
  }

  setMessages(wsId, arr) {
    var ws = this.workspaces.get(wsId);
    if (!ws) return;
    ws.messages = (arr || []).slice();
    if (wsId === this.activeWsId) this.bindToS();
  }







  setMessagesKeepPending(wsId, serverMsgs, convId) {
    var ws = this.workspaces.get(wsId);
    if (!ws) return;
    var merged = (serverMsgs || []).slice();
    var pendingLocal = [];
    ws.messages.forEach(function(m) {
      if (!m._temp) return;
      if (m._error) {

        if (convId && m._sessionId && m._sessionId !== convId) return;
        pendingLocal.push(m);
        return;
      }
      if (!m._fold || m.role !== "user") return;
      if (convId && m._sessionId && m._sessionId !== convId) return;
      var onServer = merged.some(function(sm) {
        if (sm.role !== "user") return false;
        var sText = (sm.content || getTextFromParts(sm.parts)) || "";
        return m.content === stripSystemInfoText(sText);
      });
      if (!onServer) pendingLocal.push(m);
    });
    if (pendingLocal.length > 0) merged = merged.concat(pendingLocal);
    ws.messages = merged;
    if (wsId === this.activeWsId) this.bindToS();
  }





  upsertCreatedMessage(wsId, msgData) {
    var ws = this.workspaces.get(wsId);
    if (!ws) return;
    var arr = ws.messages;
    if (msgData && msgData.role === "user") {
      var serverText = (msgData.content || getTextFromParts(msgData.parts)) || "";
      var stripped = stripSystemInfoText(serverText);
      var tempIdx = arr.findIndex(function(m) { return m._temp && m.role === "user" && m.content === stripped; });
      if (tempIdx >= 0) {
        arr = arr.slice();
        arr.splice(tempIdx, 1);
      }
    }
    if (!arr.some(function(m) { return m.id === msgData.id; })) {
      if (arr === ws.messages) arr = arr.slice();
      arr.push(msgData);
    }
    ws.messages = arr;
    if (wsId === this.activeWsId) this.bindToS();
  }

  appendMessage(wsId, msg) {
    var ws = this.workspaces.get(wsId);
    if (!ws) return;
    if (!ws.messages.some(function(m) { return m.id === msg.id; })) {
      ws.messages = ws.messages.concat([msg]);

      if (wsId === this.activeWsId) this.bindToS();
    }
  }

  updateMessage(wsId, msg) {
    var ws = this.workspaces.get(wsId);
    if (!ws) return;
    var idx = ws.messages.findIndex(function(m) { return m.id === msg.id; });
    var arr = ws.messages.slice();
    if (idx >= 0) arr[idx] = msg;
    else arr.push(msg);
    ws.messages = arr;

    if (wsId === this.activeWsId) this.bindToS();
  }

  deleteMessage(wsId, msgId) {
    var ws = this.workspaces.get(wsId);
    if (!ws) return;
    ws.messages = ws.messages.filter(function(m) { return m.id !== msgId; });
    if (wsId === this.activeWsId) this.bindToS();
  }

  setContextUsage(wsId, used, max, estimated) {
    var ws = this.workspaces.get(wsId);
    if (!ws) return;
    ws.contextUsage = { used: used || 0, max: max || 0, estimated: !!estimated };
    if (wsId === this.activeWsId) this.bindToS();
  }

  setAgentInfo(wsId, info) {
    var ws = this.workspaces.get(wsId);
    if (!ws) return;
    ws.agentInfo = info;
    if (wsId === this.activeWsId) this.bindToS();
  }


  isAgentInitialized(wsId) {
    var ws = this.workspaces.get(wsId);
    return !!(ws && ws.agentInitialized);
  }

  markAgentInitialized(wsId) {
    var ws = this.workspaces.get(wsId);
    if (!ws) return;
    ws.agentInitialized = true;
  }






  syncAgentBusy() {
    try {
      var busy = false;
      this.workspaces.forEach(function(ws) {
        if (ws && ws.isSending) busy = true;
      });
      window.__adm_state.agentBusy = busy;
    } catch (_) {}
  }


  startRun(wsId, sessionId, runId) {
    var ws = this.workspaces.get(wsId);
    if (!ws) return;
    log.debug("ui.store", "ui.store.run_start", "Run started", {}, { ws: wsId, session: sessionId, run: runId });
    ws.queued.delete(sessionId);
    ws.runs.set(sessionId, { workspaceId: wsId, sessionId: sessionId, runId: runId });



    var prevCount = ws.messages.length;
    ws.messages = ws.messages.filter(function(m) {
      if (!m._error) return true;

      if (!sessionId || !m._sessionId) return true;
      return m._sessionId !== sessionId;
    });
    var removed = prevCount - ws.messages.length;
    if (removed > 0) {
      log.debug("ui.store", "ui.store.errors_cleared", "Removed previous error bubbles", { removed: removed }, { ws: wsId, session: sessionId });
    }

    ws.runStatsBySession.delete(sessionId);
    this._publishRuns(wsId, ws);
  }



  setQueuedRun(wsId, sessionId, runId) {
    var ws = this.workspaces.get(wsId);
    if (!ws) return;
    var list = ws.queued.get(sessionId) || [];
    list.push({ workspaceId: wsId, sessionId: sessionId, runId: runId });
    ws.queued.set(sessionId, list);
    this._publishRuns(wsId, ws);
  }


  promoteQueuedRun(wsId, sessionId) {
    var ws = this.workspaces.get(wsId);
    if (!ws) return false;
    var list = ws.queued.get(sessionId);
    if (!list || list.length === 0) return false;
    var next = list.shift();
    if (list.length === 0) ws.queued.delete(sessionId);
    else ws.queued.set(sessionId, list);
    ws.runs.set(sessionId, next);
    this._publishRuns(wsId, ws);
    return true;
  }






  completeRun(wsId, sessionId, runId) {
    var ws = this.workspaces.get(wsId);
    if (!ws) return { tookOver: false };
    var tookOver = false;
    if (sessionId) {
      var cur = ws.runs.get(sessionId);
      if (runId && cur && cur.runId && cur.runId !== runId) {
        log.debug("ui.store", "ui.store.late_complete_ignored", "Ignored late run_complete for stale run", { current_run: cur.runId }, { ws: wsId, session: sessionId, run: runId });
        return { tookOver: false, ignored: true };
      }
      ws.runs.delete(sessionId);
      var qlist = ws.queued.get(sessionId);
      if (qlist && qlist.length > 0) {
        var next = qlist.shift();
        log.debug("ui.store", "ui.store.queued_takeover", "Queued run took over after completion", {}, { ws: wsId, session: sessionId, run: next.runId });
        if (qlist.length === 0) ws.queued.delete(sessionId);
        else ws.queued.set(sessionId, qlist);
        ws.runs.set(sessionId, next);
        tookOver = true;
      } else {
        log.debug("ui.store", "ui.store.session_idle", "Session finished with no queued run", {}, { ws: wsId, session: sessionId });
        ws.runStatsBySession.delete(sessionId);
      }
    } else {

      log.warn("ui.store", "ui.store.missing_session", "completeRun missing session_id; clearing workspace runs", {}, { ws: wsId });
      ws.runs.clear();
      ws.queued.clear();
      ws.runStatsBySession.clear();
    }
    this._publishRuns(wsId, ws);
    return { tookOver: tookOver };
  }



  cancelRun(wsId, sessionId) {
    var ws = this.workspaces.get(wsId);
    if (!ws) return;
    log.debug("ui.store", "ui.store.run_cancel", "Run cancelled", { whole_workspace: !sessionId }, { ws: wsId, session: sessionId || undefined });
    if (sessionId) {
      ws.runs.delete(sessionId);
      ws.queued.delete(sessionId);
      ws.runStatsBySession.delete(sessionId);
    } else {
      ws.runs.clear();
      ws.queued.clear();
      ws.runStatsBySession.clear();
    }
    this._publishRuns(wsId, ws);
  }

  clearQueuedRun(wsId, sessionId) {
    var ws = this.workspaces.get(wsId);
    if (!ws) return;
    if (sessionId) ws.queued.delete(sessionId);
    else ws.queued.clear();
    this._publishRuns(wsId, ws);
  }

  isBusy(wsId) {
    var ws = this.workspaces.get(wsId);
    return ws ? ws.isSending : false;
  }


  hasRun(wsId, sessionId) {
    var ws = this.workspaces.get(wsId);
    return !!(ws && sessionId && ws.runs.has(sessionId));
  }

  getRun(wsId, sessionId) {
    var ws = this.workspaces.get(wsId);
    return (ws && sessionId) ? (ws.runs.get(sessionId) || null) : null;
  }


  runningCount(wsId) {
    var ws = this.workspaces.get(wsId);
    return ws ? ws.runs.size : 0;
  }


  isQueued(wsId, sessionId) {
    var ws = this.workspaces.get(wsId);
    var list = (ws && sessionId) ? ws.queued.get(sessionId) : null;
    return !!(list && list.length > 0);
  }

  setRunStats(wsId, stats) {
    var ws = this.workspaces.get(wsId);
    if (!ws || !stats || !stats.sessionId) return;
    ws.runStatsBySession.set(stats.sessionId, stats);
    this._publishRuns(wsId, ws);
  }


  handleSessionEvent(wsId, action, sessData) {
    var ws = this.workspaces.get(wsId);
    if (!ws) return;




    var parentId = sessData.parent_session_id;
    if (parentId !== undefined && parentId !== null && parentId !== "") {
      log.debug("ui.store", "ui.store.child_session_skipped", "Skipped child agent session event", { action: action }, { ws: wsId, session: String(sessData.id || "") });
      return;
    }
    if (action === "created") {
      if (!ws.conversations.some(function(c) { return c.id === sessData.id; })) {
        var newList = ws.conversations.slice();
        newList.unshift(sessData);
        this.setConversations(wsId, newList);
      }
    } else if (action === "updated") {
      var idx = ws.conversations.findIndex(function(c) { return c.id === sessData.id; });
      if (idx >= 0) {
        var updatedList = ws.conversations.slice();
        updatedList[idx] = sessData;
        this.setConversations(wsId, updatedList);
      }
      if (ws.currentConvId === sessData.id) {
        this.setCurrentConv(wsId, sessData);
        if (sessData.context_tokens) {
          this.setContextUsage(wsId, sessData.context_tokens, ws.contextUsage.max, false);
        }
      }
    } else if (action === "deleted") {
      var filtered = ws.conversations.filter(function(c) { return c.id !== sessData.id; });
      this.setConversations(wsId, filtered);
      if (ws.currentConvId === sessData.id) {
        this.setCurrentConvId(wsId, null);
        this.setCurrentConv(wsId, null);

        this.setMessages(wsId, []);
      }
    }
  }


  applyMessageDelta(wsId, delta) {
    var ws = this.workspaces.get(wsId);
    if (!ws || !delta || !delta.id) return { status: "ignored", session_id: delta && delta.session_id };
    if (!ws.currentConvId || (delta.session_id && ws.currentConvId !== delta.session_id)) {
      return { status: "ignored", session_id: delta.session_id };
    }
    var idx = ws.messages.findIndex(function(m) { return m.id === delta.id; });
    if (idx < 0) return { status: "missing", session_id: delta.session_id };
    var source = ws.messages[idx];
    var parts = Array.isArray(source.parts) ? source.parts.slice() : [];
    var ops = Array.isArray(delta.ops) ? delta.ops : [];
    for (var i = 0; i < ops.length; i++) {
      var op = ops[i];
      if (!op || typeof op.op !== "string" || typeof op.index !== "number" || op.index < 0) {
        return { status: "missing", session_id: delta.session_id };
      }
      if (op.op === "append") {
        var part = parts[op.index];
        var field = op.field === "thinking" ? "thinking" : op.field === "text" ? "text" : "";
        var expectedType = field === "thinking" ? "reasoning" : "text";
        if (!field || !part || !part.data || part.type !== expectedType) {
          return { status: "missing", session_id: delta.session_id };
        }
        var nextPart = Object.assign({}, part, { data: Object.assign({}, part.data) });
        nextPart.data[field] = String(nextPart.data[field] || "") + String(op.value || "");
        parts[op.index] = nextPart;
      } else if (op.op === "add_part") {
        if (op.index !== parts.length || !op.part || typeof op.part !== "object" || !op.part.type) {
          return { status: "missing", session_id: delta.session_id };
        }
        parts.push(op.part);
      } else if (op.op === "replace_part") {
        if (!parts[op.index] || !op.part || typeof op.part !== "object" || !op.part.type) {
          return { status: "missing", session_id: delta.session_id };
        }
        parts[op.index] = op.part;
      } else {
        return { status: "missing", session_id: delta.session_id };
      }
    }
    var next = Object.assign({}, source, {
      parts: parts,
      updated_at: delta.updated_at || source.updated_at,
    });
    var arr = ws.messages.slice();
    arr[idx] = next;
    ws.messages = arr;
    if (wsId === this.activeWsId) this.bindToS();
    return { status: "applied", message: next, session_id: delta.session_id || "" };
  }

  handleSSEEvent(wsId, eventPayload) {
    var rawData = eventPayload.data || eventPayload;
    var eventType = rawData.type || eventPayload.type || "";
    var eventPayloadInner = rawData.payload || {};
    var innerType = eventPayloadInner.type || "";
    var actualData = eventPayloadInner.payload || eventPayloadInner || {};

    this.registerWorkspace(wsId);

    switch (eventType) {
    case "message":




      var msgWs = this.workspaces.get(wsId);
      if (msgWs && actualData && actualData.session_id && msgWs.currentConvId &&
          actualData.session_id !== msgWs.currentConvId) {
        break;
      }
      if (innerType === "created") this.upsertCreatedMessage(wsId, actualData);
      else if (innerType === "updated") this.updateMessage(wsId, actualData);
      else if (innerType === "deleted") this.deleteMessage(wsId, (actualData && actualData.id) || "");
      break;
      case "message_delta":
        return this.applyMessageDelta(wsId, actualData);
      case "session":
        this.handleSessionEvent(wsId, innerType, actualData);
        break;
      case "run_complete":




        var rcSession = actualData.session_id || "";
        if (typeof rcSession === "string" && rcSession.indexOf("$$") !== -1) {
          break;
        }


        return this.completeRun(wsId, rcSession, actualData.run_id || "");
    }
  }
}


export const store = new Store();


export const S = {

  conversations: Object.freeze([]),
  currentConvId: null,
  currentConv: null,
  messages: Object.freeze([]),

  convsComplete: true,
  isSending: false,
  activeRun: null,
  queuedRun: null,
  runStats: null,

  runs: Object.freeze([]),
  contextUsage: Object.freeze({ used: 0, max: 0, estimated: false }),
  agentInfo: null,
  unlisteners: [],
  clientId: null,
  serverInfo: null,
  settings: null,
  providers: [],
  serverProviders: [],
  serverProvidersLoaded: false,
  pendingProviderKeys: {},
  workspaceInfo: null,
  pendingFiles: [],
  sendSafetyTimer: null,
  manualScrollMode: false,
  programmaticScroll: false,
  lastProgrammaticScroll: 0,
  pendingModelReload: false,
  agentInfoSeq: 0,
  toolsTab: "skill",
  toolsData: { skill: [], lsp: [], mcp: [] },
  todosCollapsed: false,
  initSeq: 0,
  sseListener: null,
  sseErrorUnlisten: null,
  sseReconnectTimer: null,
  activeWsId: null,


  wsIdByPath: {},
};
