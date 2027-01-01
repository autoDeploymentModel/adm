



















import { stripSystemInfoText, getTextFromParts } from "./utils.js";
import { log } from "./log.js";
import { invoke } from "./api.js";

export { invoke };
export const listen = window.__adm_listen;


function _frozen(arr) { return Object.freeze(arr.slice()); }
function _frozenObj(obj) { return Object.freeze(Object.assign({}, obj)); }


function _roundSigOf(meta) {
  return [meta.message_count || 0, meta.updated_at || 0, meta.last_message_id || ""].join(":");
}

function _normalizeRoundMeta(raw) {
  var uid = (raw && raw.user_message_id) || "";
  var key = String((raw && raw.key) || (uid ? "r:" + uid : "r:preamble"));
  var roundId = String((raw && raw.round_id) || (uid || "preamble"));
  var meta = {
    key: key,
    round_id: roundId,
    user_message_id: uid,
    title: (raw && raw.title) || "",
    created_at: (raw && raw.created_at) || 0,
    updated_at: (raw && raw.updated_at) || 0,
    last_message_id: (raw && raw.last_message_id) || uid,
    message_count: (raw && raw.message_count) || 0,
    assistant_count: (raw && raw.assistant_count) || 0,
    tool_calls: (raw && raw.tool_calls) || 0,
    active_seconds: (raw && raw.active_seconds) || 0,
  };
  meta._sig = _roundSigOf(meta);
  return meta;
}

function _roundStubMessage(meta) {
  if (!meta.user_message_id) {
    return { id: "__round_preamble__", role: "assistant", parts: [], _lazyRound: true, _roundKey: meta.key, _roundMeta: meta };
  }
  return {
    id: meta.user_message_id,
    role: "user",
    content: meta.title || "",
    parts: [],
    created_at: meta.created_at || 0,
    updated_at: meta.updated_at || 0,
    _lazyRound: true,
    _roundKey: meta.key,
    _roundMeta: meta,
  };
}

function _roundAnchorMessage(meta) {
  return {
    id: meta.user_message_id,
    role: "user",
    content: meta.title || "",
    parts: [],
    created_at: meta.created_at || 0,
    updated_at: meta.updated_at || 0,
    _roundKey: meta.key,
    _roundMeta: meta,
    _roundAnchor: true,
  };
}

function _emptyRoundState() {
  return { loaded: false, loading: false, error: "", hasMore: false, nextBefore: "", loadingMore: false, moreError: "", items: [], sig: "", stale: false };
}

function _emptyRoundTotals() {
  return { message_count: 0, assistant_count: 0, tool_calls: 0, active_seconds: 0, updated_at: 0, context_tokens: 0, context_estimated: false };
}

function _messageTextOf(m) {
  if (!m) return "";
  if (typeof m.content === "string" && m.content) return m.content;
  return getTextFromParts(m.parts || []);
}

function _rebuildRoundMessages(ws) {
  if (!ws.roundMode) return;
  var arr = [];
  for (var i = 0; i < ws.rounds.length; i++) {
    var meta = ws.rounds[i];
    var st = ws.roundData.get(meta.key);
    if (st && st.loaded && Array.isArray(st.items)) {
      for (var j = 0; j < st.items.length; j++) arr.push(st.items[j]);
    } else {
      arr.push(_roundStubMessage(meta));
    }
  }
  for (var k = 0; k < ws.roundLocal.length; k++) arr.push(ws.roundLocal[k]);
  ws.messages = arr;
}

function _messageCountOf(ws) {
  if (!ws.roundMode) return (ws.messages || []).length;
  var total = 0;
  for (var i = 0; i < ws.rounds.length; i++) {
    var meta = ws.rounds[i];
    var st = ws.roundData.get(meta.key);
    var c = meta.message_count || 0;
    if (st && st.loaded && Array.isArray(st.items)) c = Math.max(c, st.items.length);
    total += c;
  }
  return total + ws.roundLocal.length;
}

function _resetRoundStructures(ws, convId, lazy) {
  ws.roundMode = !!lazy;
  ws.roundConvId = convId || null;
  ws.rounds = [];
  ws.roundData = new Map();
  ws.roundLocal = [];
  ws.roundTotals = _emptyRoundTotals();
}

function _dropMatchedLocalUsers(ws) {
  if (!ws.roundLocal.length) return;
  var loadedUsers = [];
  ws.roundData.forEach(function(st) {
    if (!st || !st.loaded || !Array.isArray(st.items)) return;
    for (var i = 0; i < st.items.length; i++) {
      var m = st.items[i];
      if (m && m.role === "user" && !m._lazyRound && !m._roundAnchor) loadedUsers.push(stripSystemInfoText(_messageTextOf(m)));
    }
  });
  if (!loadedUsers.length) return;
  ws.roundLocal = ws.roundLocal.filter(function(m) {
    if (!m || !m._temp || m.role !== "user") return true;
    return loadedUsers.indexOf(m.content) === -1;
  });
}

function _applyDeltaOps(source, delta) {
  var parts = Array.isArray(source.parts) ? source.parts.slice() : [];
  var ops = Array.isArray(delta.ops) ? delta.ops : [];
  for (var i = 0; i < ops.length; i++) {
    var op = ops[i];
    if (!op || typeof op.op !== "string" || typeof op.index !== "number" || op.index < 0) return null;
    if (op.op === "append") {
      var part = parts[op.index];
      var field = op.field === "thinking" ? "thinking" : op.field === "text" ? "text" : "";
      var expectedType = field === "thinking" ? "reasoning" : "text";
      if (!field || !part || !part.data || part.type !== expectedType) return null;
      var nextPart = Object.assign({}, part, { data: Object.assign({}, part.data) });
      nextPart.data[field] = String(nextPart.data[field] || "") + String(op.value || "");
      parts[op.index] = nextPart;
    } else if (op.op === "add_part") {
      if (op.index !== parts.length || !op.part || typeof op.part !== "object" || !op.part.type) return null;
      parts.push(op.part);
    } else if (op.op === "replace_part") {
      if (!parts[op.index] || !op.part || typeof op.part !== "object" || !op.part.type) return null;
      parts[op.index] = op.part;
    } else {
      return null;
    }
  }
  return Object.assign({}, source, {
    parts: parts,
    updated_at: delta.updated_at || source.updated_at,
  });
}



class WorkspaceState {
  constructor() {
    this.conversations = [];
    this.currentConvId = null;
    this.currentConv = null;
    this.messages = [];
    this.roundMode = false;
    this.roundConvId = null;
    this.rounds = [];
    this.roundData = new Map();
    this.roundLocal = [];
    this.roundTotals = { message_count: 0, assistant_count: 0, tool_calls: 0, active_seconds: 0, updated_at: 0, context_tokens: 0, context_estimated: false };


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
    S.messageCount = _messageCountOf(ws);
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
    _resetRoundStructures(ws, null, false);
    if (wsId === this.activeWsId) this.bindToS();
  }

  activateRoundMode(wsId, convId) {
    var ws = this.workspaces.get(wsId);
    if (!ws) return;
    _resetRoundStructures(ws, convId, true);
    ws.messages = [];
    if (wsId === this.activeWsId) this.bindToS();
  }

  isRoundMode(wsId) {
    var ws = this.workspaces.get(wsId);
    return !!(ws && ws.roundMode);
  }

  getRoundConvId(wsId) {
    var ws = this.workspaces.get(wsId);
    return ws ? ws.roundConvId : null;
  }

  getRoundTotals(wsId) {
    var ws = this.workspaces.get(wsId);
    return ws ? ws.roundTotals : _emptyRoundTotals();
  }

  getRoundMeta(wsId, roundKey) {
    var ws = this.workspaces.get(wsId);
    if (!ws || !ws.roundMode) return null;
    for (var i = 0; i < ws.rounds.length; i++) {
      if (ws.rounds[i].key === roundKey) return ws.rounds[i];
    }
    return null;
  }

  getLastRoundMeta(wsId) {
    var ws = this.workspaces.get(wsId);
    if (!ws || !ws.roundMode || !ws.rounds.length) return null;
    return ws.rounds[ws.rounds.length - 1];
  }

  getRoundState(wsId, roundKey) {
    var ws = this.workspaces.get(wsId);
    if (!ws || !ws.roundMode) return null;
    return ws.roundData.get(roundKey) || null;
  }

  isRoundLoaded(wsId, roundKey) {
    var st = this.getRoundState(wsId, roundKey);
    return !!(st && st.loaded);
  }

  getLoadedRoundKeys(wsId) {
    var ws = this.workspaces.get(wsId);
    if (!ws || !ws.roundMode) return [];
    var keys = [];
    for (var i = 0; i < ws.rounds.length; i++) {
      var key = ws.rounds[i].key;
      var st = ws.roundData.get(key);
      if (st && st.loaded) keys.push(key);
    }
    return keys;
  }

  setRoundIndex(wsId, convId, payload, opts) {
    opts = opts || {};
    var ws = this.workspaces.get(wsId);
    if (!ws) return;
    var roundsRaw = Array.isArray(payload) ? payload : ((payload && payload.rounds) || []);
    var preserve = !!(opts.preserveLoaded && ws.roundMode && ws.roundConvId === convId);
    var prevData = ws.roundData;
    var carriedLocal = [];
    if (ws.roundMode && ws.roundConvId === convId) {
      carriedLocal = ws.roundLocal.slice();
    } else {
      carriedLocal = (ws.roundLocal || []).filter(function(m) {
        return m && (!m._sessionId || m._sessionId === convId);
      });
    }
    var nextRounds = roundsRaw.map(_normalizeRoundMeta);
    var nextData = new Map();
    if (preserve) {
      for (var i = 0; i < nextRounds.length; i++) {
        var meta = nextRounds[i];
        var old = prevData.get(meta.key);
        if (!old) continue;
        var carried = Object.assign({}, old);
        carried.items = old.items ? old.items.slice() : [];
        carried.loading = false;
        carried.loadingMore = false;
        carried.moreError = "";
        if (carried.loaded) {
          carried.stale = old.sig !== meta._sig;
          carried.error = "";
        } else {
          carried.error = "";
          carried.sig = "";
        }
        nextData.set(meta.key, carried);
      }
    }
    ws.roundMode = true;
    ws.roundConvId = convId;
    ws.rounds = nextRounds;
    ws.roundData = nextData;
    ws.roundLocal = carriedLocal;
    var fallbackMessageCount = 0;
    for (var r = 0; r < nextRounds.length; r++) fallbackMessageCount += nextRounds[r].message_count || 0;
    ws.roundTotals = {
      message_count: (payload && payload.message_count != null) ? payload.message_count : fallbackMessageCount,
      assistant_count: (payload && payload.assistant_count) || 0,
      tool_calls: (payload && payload.tool_calls) || 0,
      active_seconds: (payload && payload.active_seconds) || 0,
      updated_at: (payload && payload.updated_at) || 0,
      context_tokens: (payload && payload.context_tokens) || 0,
      context_estimated: !!(payload && payload.context_estimated),
    };
    _rebuildRoundMessages(ws);
    if (wsId === this.activeWsId) this.bindToS();
  }

  applyRoundMessages(wsId, convId, roundKey, payload, opts) {
    opts = opts || {};
    var ws = this.workspaces.get(wsId);
    if (!ws || !ws.roundMode || ws.roundConvId !== convId) return false;
    var meta = null;
    for (var i = 0; i < ws.rounds.length; i++) {
      if (ws.rounds[i].key === roundKey) { meta = ws.rounds[i]; break; }
    }
    if (!meta) return false;
    var st = ws.roundData.get(roundKey) || _emptyRoundState();
    var incoming = Array.isArray(payload) ? payload : ((payload && payload.messages) || []);
    var hasMore = !!(payload && payload.has_more);
    var nextBefore = (payload && payload.next_before) || "";
    if (opts.prepend && st.loaded) {
      var merged = [];
      var seen = {};
      var anchor = null;
      var existingBase = (st.items || []).slice();
      if (existingBase.length && existingBase[0] && existingBase[0]._roundAnchor) {
        anchor = existingBase[0];
        existingBase = existingBase.slice(1);
      }
      for (var a = 0; a < incoming.length; a++) {
        if (incoming[a] && incoming[a].id != null && !seen[incoming[a].id]) {
          merged.push(incoming[a]);
          seen[incoming[a].id] = true;
        }
      }
      for (var b = 0; b < existingBase.length; b++) {
        if (existingBase[b] && existingBase[b].id != null && !seen[existingBase[b].id]) {
          merged.push(existingBase[b]);
          seen[existingBase[b].id] = true;
        }
      }
      if (anchor && !seen[anchor.id] && !merged.some(function(m) { return m && m.role === "user"; })) merged.unshift(anchor);
      st = Object.assign({}, st, {
        loaded: true,
        items: merged,
        hasMore: hasMore,
        nextBefore: nextBefore,
        loadingMore: false,
        moreError: "",
      });
    } else {
      var incomingItems = incoming.slice();
      if (incomingItems.length && meta.user_message_id && !incomingItems.some(function(m) { return m && m.role === "user"; })) {
        incomingItems.unshift(_roundAnchorMessage(meta));
      }
      st = Object.assign({}, st, {
        loaded: true,
        loading: false,
        error: "",
        items: incomingItems,
        hasMore: hasMore,
        nextBefore: nextBefore,
        loadingMore: false,
        moreError: "",
        sig: meta._sig,
        stale: false,
      });
    }
    ws.roundData.set(roundKey, st);
    _dropMatchedLocalUsers(ws);
    _rebuildRoundMessages(ws);
    if (wsId === this.activeWsId) this.bindToS();
    return true;
  }

  setRoundLoading(wsId, convId, roundKey, loading) {
    var ws = this.workspaces.get(wsId);
    if (!ws || !ws.roundMode || ws.roundConvId !== convId) return;
    var st = ws.roundData.get(roundKey) || _emptyRoundState();
    st = Object.assign({}, st, { loading: !!loading });
    if (loading) st.error = "";
    ws.roundData.set(roundKey, st);
  }

  setRoundError(wsId, convId, roundKey, error, more) {
    var ws = this.workspaces.get(wsId);
    if (!ws || !ws.roundMode || ws.roundConvId !== convId) return;
    var st = ws.roundData.get(roundKey) || _emptyRoundState();
    if (more) st = Object.assign({}, st, { loadingMore: false, moreError: error || "" });
    else st = Object.assign({}, st, { loading: false, error: error || "" });
    ws.roundData.set(roundKey, st);
  }

  setRoundMoreState(wsId, convId, roundKey, patch) {
    var ws = this.workspaces.get(wsId);
    if (!ws || !ws.roundMode || ws.roundConvId !== convId) return;
    var st = ws.roundData.get(roundKey) || _emptyRoundState();
    st = Object.assign({}, st, patch || {});
    ws.roundData.set(roundKey, st);
  }

  turnsFrom(wsId, anchorId) {
    var ws = this.workspaces.get(wsId);
    if (!ws) return 0;
    if (ws.roundMode) {
      var idx = -1;
      for (var i = 0; i < ws.rounds.length; i++) {
        if (ws.rounds[i].user_message_id && String(ws.rounds[i].user_message_id) === String(anchorId)) { idx = i; break; }
      }
      if (idx < 0) return 0;
      var count = 0;
      for (var j = idx; j < ws.rounds.length; j++) {
        if (ws.rounds[j].user_message_id) count++;
      }
      return count;
    }
    var msgs = Array.isArray(ws.messages) ? ws.messages : [];
    var start = -1;
    for (var m1 = 0; m1 < msgs.length; m1++) {
      if (msgs[m1] && msgs[m1].role === "user" && String(msgs[m1].id) === String(anchorId)) { start = m1; break; }
    }
    if (start < 0) return 0;
    var legacyCount = 0;
    for (var m2 = start; m2 < msgs.length; m2++) {
      if (msgs[m2] && msgs[m2].role === "user") legacyCount++;
    }
    return legacyCount;
  }







  _lazyFindOwner(ws, id) {
    for (var i = 0; i < ws.rounds.length; i++) {
      var key = ws.rounds[i].key;
      var st = ws.roundData.get(key);
      if (!st || !st.loaded || !Array.isArray(st.items)) continue;
      for (var j = 0; j < st.items.length; j++) {
        if (st.items[j] && st.items[j].id === id) {
          return { scope: "round", key: key, index: j, item: st.items[j], state: st };
        }
      }
    }
    for (var k = 0; k < ws.roundLocal.length; k++) {
      if (ws.roundLocal[k] && ws.roundLocal[k].id === id) {
        return { scope: "local", index: k, item: ws.roundLocal[k] };
      }
    }
    return null;
  }

  _lazyReplaceOwner(ws, owner, msg) {
    if (owner.scope === "local") {
      var nextLocal = ws.roundLocal.slice();
      nextLocal[owner.index] = msg;
      ws.roundLocal = nextLocal;
    } else {
      var items = owner.state.items.slice();
      items[owner.index] = msg;
      ws.roundData.set(owner.key, Object.assign({}, owner.state, { items: items }));
    }
    _rebuildRoundMessages(ws);
  }

  _lazyUpdateMetaTitle(ws, meta, msg) {
    var text = stripSystemInfoText(_messageTextOf(msg)).replace(/\s+/g, " ").trim();
    var nextMeta = Object.assign({}, meta, {
      title: text.slice(0, 300),
      updated_at: msg.updated_at || meta.updated_at,
    });
    nextMeta._sig = _roundSigOf(nextMeta);
    var nextRounds = ws.rounds.map(function(r) { return r.key === meta.key ? nextMeta : r; });
    ws.rounds = nextRounds;
    var st = ws.roundData.get(meta.key);
    if (st) ws.roundData.set(meta.key, Object.assign({}, st, { stale: true }));
    _rebuildRoundMessages(ws);
  }

  _lazyRoundForMessage(ws, msgData) {
    var rounds = ws.rounds || [];
    if (!rounds.length) return null;
    var ts = Number(msgData && msgData.created_at) || 0;
    if (!ts) return rounds[rounds.length - 1];
    var chosen = null;
    for (var i = 0; i < rounds.length; i++) {
      var mc = Number(rounds[i].created_at) || 0;
      if (mc > 0 && mc <= ts) chosen = rounds[i];
      else if (mc > ts) break;
    }
    return chosen || rounds[0];
  }

  _lazyAppendNonUser(ws, msgData) {
    var lastMeta = ws.rounds.length ? ws.rounds[ws.rounds.length - 1] : null;
    if (!lastMeta) {
      var created = Math.floor(Date.now() / 1000);
      lastMeta = _normalizeRoundMeta({ key: "r:preamble", round_id: "preamble", user_message_id: "", created_at: msgData.created_at || created, updated_at: msgData.updated_at || created, last_message_id: msgData.id, message_count: 1 });
      ws.rounds = ws.rounds.concat([lastMeta]);
      ws.roundData.set(lastMeta.key, Object.assign(_emptyRoundState(), { loaded: true, items: [msgData], sig: lastMeta._sig }));
      _rebuildRoundMessages(ws);
      return true;
    }
    var targetMeta = this._lazyRoundForMessage(ws, msgData);
    if (!targetMeta || targetMeta.key !== lastMeta.key) return false;
    var st = ws.roundData.get(lastMeta.key);
    if (!st || !st.loaded) return false;
    var items = (st.items || []).slice();
    var idx = -1;
    for (var i = 0; i < items.length; i++) {
      if (items[i] && items[i].id === msgData.id) { idx = i; break; }
    }
    if (idx >= 0) items[idx] = msgData;
    else items.push(msgData);
    ws.roundData.set(lastMeta.key, Object.assign({}, st, { items: items, loading: false, error: "" }));
    _rebuildRoundMessages(ws);
    return true;
  }

  _lazyUpsertCreated(ws, msgData) {
    var owner = this._lazyFindOwner(ws, msgData.id);
    if (owner) {
      this._lazyReplaceOwner(ws, owner, msgData);
      return true;
    }
    if (msgData.role === "user") {
      var now = Math.floor(Date.now() / 1000);
      var meta = null;
      for (var i = 0; i < ws.rounds.length; i++) {
        if (ws.rounds[i].user_message_id && String(ws.rounds[i].user_message_id) === String(msgData.id)) { meta = ws.rounds[i]; break; }
      }
      if (meta) {
        var st = ws.roundData.get(meta.key);
        if (st && st.loaded) {
          var items = (st.items || []).slice();
          items.unshift(msgData);
          ws.roundData.set(meta.key, Object.assign({}, st, { items: items }));
        } else if ((meta.message_count || 0) <= 1) {
          var nextMeta = Object.assign({}, meta, {
            title: stripSystemInfoText(_messageTextOf(msgData)).replace(/\s+/g, " ").trim().slice(0, 300),
            updated_at: msgData.updated_at || now,
            last_message_id: msgData.id,
            message_count: 1,
          });
          nextMeta._sig = _roundSigOf(nextMeta);
          ws.rounds = ws.rounds.map(function(r) { return r.key === meta.key ? nextMeta : r; });
          ws.roundData.set(meta.key, Object.assign(_emptyRoundState(), { loaded: true, items: [msgData], sig: nextMeta._sig }));
        } else {
          this._lazyUpdateMetaTitle(ws, meta, msgData);
        }
      } else {
        var key = "r:" + msgData.id;
        var createdMeta = _normalizeRoundMeta({
          key: key,
          round_id: msgData.id,
          user_message_id: msgData.id,
          title: stripSystemInfoText(_messageTextOf(msgData)).replace(/\s+/g, " ").trim().slice(0, 300),
          created_at: msgData.created_at || now,
          updated_at: msgData.updated_at || now,
          last_message_id: msgData.id,
          message_count: 1,
        });
        ws.rounds = ws.rounds.concat([createdMeta]);
        ws.roundData.set(key, Object.assign(_emptyRoundState(), { loaded: true, items: [msgData], sig: createdMeta._sig }));
      }
      _dropMatchedLocalUsers(ws);
      _rebuildRoundMessages(ws);
      return true;
    }
    return this._lazyAppendNonUser(ws, msgData);
  }

  _lazyUpdateMessage(ws, msgData) {
    var owner = this._lazyFindOwner(ws, msgData.id);
    if (owner) {
      this._lazyReplaceOwner(ws, owner, msgData);
      return true;
    }
    if (msgData.role === "user") {
      for (var i = 0; i < ws.rounds.length; i++) {
        var meta = ws.rounds[i];
        if (meta.user_message_id && String(meta.user_message_id) === String(msgData.id)) {
          var st = ws.roundData.get(meta.key);
          if (st && st.loaded) {
            var items = (st.items || []).slice();
            items.unshift(msgData);
            ws.roundData.set(meta.key, Object.assign({}, st, { items: items }));
            _rebuildRoundMessages(ws);
          } else {
            this._lazyUpdateMetaTitle(ws, meta, msgData);
          }
          return true;
        }
      }
      return false;
    }
    return this._lazyAppendNonUser(ws, msgData);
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
    _resetRoundStructures(ws, convId || null, false);
    ws.messages = merged;
    if (wsId === this.activeWsId) this.bindToS();
  }





  upsertCreatedMessage(wsId, msgData) {
    var ws = this.workspaces.get(wsId);
    if (!ws) return;
    if (ws.roundMode) {
      if (this._lazyUpsertCreated(ws, msgData) && wsId === this.activeWsId) this.bindToS();
      return;
    }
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
    if (ws.roundMode) {
      var exists = ws.roundLocal.some(function(m) { return m.id === msg.id; });
      if (!exists) ws.roundLocal = ws.roundLocal.concat([msg]);
      _rebuildRoundMessages(ws);
      if (wsId === this.activeWsId) this.bindToS();
      return;
    }
    if (!ws.messages.some(function(m) { return m.id === msg.id; })) {
      ws.messages = ws.messages.concat([msg]);

      if (wsId === this.activeWsId) this.bindToS();
    }
  }

  updateMessage(wsId, msg) {
    var ws = this.workspaces.get(wsId);
    if (!ws) return;
    if (ws.roundMode) {
      if (this._lazyUpdateMessage(ws, msg) && wsId === this.activeWsId) this.bindToS();
      return;
    }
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
    if (ws.roundMode) {
      if (ws.roundLocal.some(function(m) { return m.id === msgId; })) {
        ws.roundLocal = ws.roundLocal.filter(function(m) { return m.id !== msgId; });
        _rebuildRoundMessages(ws);
        if (wsId === this.activeWsId) this.bindToS();
        return;
      }
      for (var i = 0; i < ws.rounds.length; i++) {
        var meta = ws.rounds[i];
        if (meta.user_message_id && String(meta.user_message_id) === String(msgId)) {
          ws.rounds = ws.rounds.filter(function(r) { return r.key !== meta.key; });
          ws.roundData.delete(meta.key);
          _rebuildRoundMessages(ws);
          if (wsId === this.activeWsId) this.bindToS();
          return;
        }
      }
      var owner = this._lazyFindOwner(ws, msgId);
      if (owner && owner.scope === "round") {
        var items = owner.state.items.slice();
        items.splice(owner.index, 1);
        ws.roundData.set(owner.key, Object.assign({}, owner.state, { items: items }));
        _rebuildRoundMessages(ws);
        if (wsId === this.activeWsId) this.bindToS();
      }
      return;
    }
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



    if (ws.roundMode) {
      var prevLocalCount = ws.roundLocal.length;
      ws.roundLocal = ws.roundLocal.filter(function(m) {
        if (!m._error) return true;
        if (!sessionId || !m._sessionId) return true;
        return m._sessionId !== sessionId;
      });
      var removedLocal = prevLocalCount - ws.roundLocal.length;
      if (removedLocal > 0) {
        log.debug("ui.store", "ui.store.errors_cleared", "Removed previous error bubbles", { removed: removedLocal }, { ws: wsId, session: sessionId });
        _rebuildRoundMessages(ws);
      }
      ws.runStatsBySession.delete(sessionId);
      this._publishRuns(wsId, ws);
      return;
    }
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
    if (ws.roundMode) {
      var owner = this._lazyFindOwner(ws, delta.id);
      if (!owner) return { status: "missing", session_id: delta.session_id };
      var nextLazy = _applyDeltaOps(owner.item, delta);
      if (!nextLazy) return { status: "missing", session_id: delta.session_id };
      this._lazyReplaceOwner(ws, owner, nextLazy);
      if (wsId === this.activeWsId) this.bindToS();
      return { status: "applied", message: nextLazy, session_id: delta.session_id || "" };
    }
    var idx = ws.messages.findIndex(function(m) { return m.id === delta.id; });
    if (idx < 0) return { status: "missing", session_id: delta.session_id };
    var source = ws.messages[idx];
    var next = _applyDeltaOps(source, delta);
    if (!next) return { status: "missing", session_id: delta.session_id };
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
  messageCount: 0,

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
