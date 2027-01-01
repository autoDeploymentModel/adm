import { S, store } from "./store.js";
import { api } from "./api.js";
import { log } from "./log.js";

var roundRequestSeq = new Map();

function nextRoundRequestToken(key) {
  var next = (roundRequestSeq.get(key) || 0) + 1;
  roundRequestSeq.set(key, next);
  return next;
}

function isHttpStatus(e, status) {
  if (!e) return false;
  return e.status === status || e.code === status;
}

function errorText(e) {
  return String((e && e.message) || e || "");
}

export function isRoundEndpointUnsupportedError(e) {
  if (!e) return false;
  if (e.unsupportedRounds) return true;
  if (isHttpStatus(e, 405)) return true;
  var text = errorText(e);
  if (/method not allowed/i.test(text)) return true;
  if (text.indexOf("404 page not found") !== -1) return true;
  return false;
}

function isIndexMissingError(e) {
  if (isRoundEndpointUnsupportedError(e)) return true;
  if (isHttpStatus(e, 404)) return true;
  var text = errorText(e);
  return text.indexOf("404") !== -1;
}

function roundEndpointPath(wsId, convId, rid) {
  return "/v1/workspaces/" + wsId + "/sessions/" + convId + "/rounds/" + encodeURIComponent(rid) + "/messages";
}

export async function loadRoundIndex(wsId, convId) {
  try {
    var data = await api("GET", "/v1/workspaces/" + wsId + "/sessions/" + convId + "/rounds");
    if (!data || typeof data !== "object") throw new Error("invalid rounds response");
    return data;
  } catch (e) {
    if (isIndexMissingError(e)) {
      var unsupported = Object.assign(new Error("rounds endpoint unsupported"), {
        unsupportedRounds: true,
        status: 404,
        cause: e,
      });
      throw unsupported;
    }
    throw e;
  }
}

async function fetchRoundMessages(wsId, convId, meta, opts) {
  opts = opts || {};
  var rid = (meta && meta.round_id) || "preamble";
  var path = roundEndpointPath(wsId, convId, rid);
  var params = [];
  if (opts.before) params.push("before=" + encodeURIComponent(opts.before));
  if (opts.maxBytes) params.push("max_bytes=" + encodeURIComponent(String(opts.maxBytes)));
  if (params.length) path += "?" + params.join("&");
  return api("GET", path);
}

function resolveRoundContext(opts) {
  opts = opts || {};
  if (!S.serverInfo || !S.serverInfo.workspace_id) return null;
  var wsId = opts.wsId || S.serverInfo.workspace_id;
  var convId = opts.convId || store.getRoundConvId(wsId) || S.currentConvId;
  if (!wsId || !convId) return null;
  if (!store.isRoundMode(wsId) || store.getRoundConvId(wsId) !== convId) return null;
  return { wsId: wsId, convId: convId };
}

export async function ensureRoundLoaded(roundKey, opts) {
  opts = opts || {};
  var ctx = resolveRoundContext(opts);
  if (!ctx) return false;
  var wsId = ctx.wsId;
  var convId = ctx.convId;
  var meta = store.getRoundMeta(wsId, roundKey);
  if (!meta) return false;
  var st = store.getRoundState(wsId, roundKey);
  if (st && st.loading) return false;
  var force = opts.force || "";
  if (st && st.loaded) {
    if (!force) return true;
    if (force === "if-stale" && !st.stale) return true;
  }
  var tokenKey = wsId + ":" + convId + ":" + roundKey;
  var token = nextRoundRequestToken(tokenKey);
  store.setRoundLoading(wsId, convId, roundKey, true);
  try {
    var data = await fetchRoundMessages(wsId, convId, meta, {});
    if (roundRequestSeq.get(tokenKey) !== token) return false;
    if (!S.serverInfo || S.serverInfo.workspace_id !== wsId) return false;
    if (store.getRoundConvId(wsId) !== convId || S.currentConvId !== convId) return false;
    var applied = store.applyRoundMessages(wsId, convId, roundKey, data, {});
    if (!applied) store.setRoundError(wsId, convId, roundKey, "round no longer available", false);
    return applied;
  } catch (e) {
    if (roundRequestSeq.get(tokenKey) !== token) return false;
    if (store.getRoundConvId(wsId) !== convId) return false;
    if (isRoundEndpointUnsupportedError(e)) {
      store.setRoundLoading(wsId, convId, roundKey, false);
      if (typeof opts.onUnsupported === "function") opts.onUnsupported(e);
      return false;
    }
    var message = errorText(e) || "load failed";
    log.warn("ui.rounds", "ui.rounds.load_failed", "Failed to load round messages", { error: message }, { ws: wsId, session: convId, round: roundKey });
    store.setRoundError(wsId, convId, roundKey, message, false);
    return false;
  }
}

export async function loadEarlierRound(roundKey, opts) {
  opts = opts || {};
  var ctx = resolveRoundContext(opts);
  if (!ctx) return false;
  var wsId = ctx.wsId;
  var convId = ctx.convId;
  var meta = store.getRoundMeta(wsId, roundKey);
  if (!meta) return false;
  var st = store.getRoundState(wsId, roundKey);
  if (!st || !st.loaded || st.loadingMore) return false;
  if (!st.hasMore || !st.nextBefore) return false;
  var tokenKey = wsId + ":" + convId + ":" + roundKey + ":more";
  var token = nextRoundRequestToken(tokenKey);
  store.setRoundMoreState(wsId, convId, roundKey, { loadingMore: true, moreError: "" });
  try {
    var data = await fetchRoundMessages(wsId, convId, meta, { before: st.nextBefore });
    if (roundRequestSeq.get(tokenKey) !== token) return false;
    if (!S.serverInfo || S.serverInfo.workspace_id !== wsId) return false;
    if (store.getRoundConvId(wsId) !== convId || S.currentConvId !== convId) return false;
    return store.applyRoundMessages(wsId, convId, roundKey, data, { prepend: true });
  } catch (e) {
    if (roundRequestSeq.get(tokenKey) !== token) return false;
    if (store.getRoundConvId(wsId) !== convId) return false;
    if (isRoundEndpointUnsupportedError(e)) {
      store.setRoundMoreState(wsId, convId, roundKey, { loadingMore: false, moreError: "" });
      if (typeof opts.onUnsupported === "function") opts.onUnsupported(e);
      return false;
    }
    var message = errorText(e) || "load failed";
    log.warn("ui.rounds", "ui.rounds.load_more_failed", "Failed to load earlier round messages", { error: message }, { ws: wsId, session: convId, round: roundKey });
    store.setRoundError(wsId, convId, roundKey, message, true);
    return false;
  }
}

export async function reloadLoadedRounds(wsId, convId, opts) {
  opts = opts || {};
  var keys = store.getLoadedRoundKeys(wsId);
  if (opts.ensureLast) {
    var lastMeta = store.getLastRoundMeta(wsId);
    if (lastMeta && keys.indexOf(lastMeta.key) === -1) keys.push(lastMeta.key);
  }
  if (!keys.length) return;
  await Promise.all(keys.map(function(key) {
    return ensureRoundLoaded(key, Object.assign({}, opts, { wsId: wsId, convId: convId, force: true }));
  }));
}
