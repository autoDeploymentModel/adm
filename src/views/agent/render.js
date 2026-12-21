// 消息渲染（增量 DOM 对齐）与 Todo 列表
import { t as _t, tV } from "../../i18n.js";
import { S, store } from "./store.js";
import { renderMarkdown, formatTime, splitSystemInfo, isFullyAtBottom } from "./utils.js";
import { updateScrollBottomBtn, reportError, updateSessionStats } from "./ui.js";
import { scheduleMessageOutline } from "./session.js";
import { undoToRound, syncRoundUndoState } from "./undo.js";
import { log } from "./log.js";
import { appendDecisionCard, appendDecisionResult, buildDecisionRawBlock, decisionFromPart, decisionReplayFromText, getActiveDecisionMode, hasDecisionSyntax, parseDecisionResult, stripDecisionControlText, stripDecisionRequestText } from "./decision_mode.js";

// 工具卡状态后缀：结果出错时不再显示「已完成」——否则摘要写着完成、正文却是红色报错。
// must_read / stale_read 是读守卫的「需重试」信号（结果里已经带上了修复所需内容），
// 与真正的失败分开显示，避免用户把一次正常重试当成故障。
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

// ===== 渲染调度（rAF 合并）=====
// SSE 流式 message updated 每个 delta 都会到达；逐个同步渲染时单帧内可能渲染多次。
// 用脏标记 + requestAnimationFrame 把一帧内的多次请求合并为最多一次渲染；
// 离散事件（切会话、发送、run_complete 收尾等）仍同步直调 renderMessages。
var _msgRenderScheduled = false;
export function scheduleRenderMessages() {
  if (_msgRenderScheduled) return;
  _msgRenderScheduled = true;
  requestAnimationFrame(function() {
    _msgRenderScheduled = false;
    // rAF 回调不在 SSE 处理器 try/catch 内，异常需在此兜底上报（保持与同步渲染一致的错误可见性）
    try {
      renderMessages();
    } catch (e) {
      reportError(e, { prefix: _t("消息渲染失败: ") });
    }
  });
}

// ===== 拖拽选择保护 =====
// 鼠标左键按住（拖拽选择文字）期间暂停流式渲染的 DOM 写入与自动滚底，原因有二：
//   1) 拖拽过程中替换/移除选区内的节点会破坏选区，且在 WebView2/Chromium 上有触发
//      输入卡死的已知问题（Chromium 2026-09 回归“拖拽选择后输入无响应”
//      crbug 559347435 / 559795247；节点在拖拽中被移除导致卡死的旧例 crbug 41327805）；
//   2) 自动滚底每帧程序化写 scrollTop，会与浏览器原生的“选择自动滚动”互抢，
//      表现为选区被拽回底部、选不中目标文字。
// 保护期间只置待渲染标记；抬键/失焦/安全超时（mouseup 丢失兜底）后补渲染一次，终态不丢。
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
    // 延后到下一宏任务补渲染：mouseup 之后浏览器紧接着派发 click，
    // 立即渲染若重建了节点会让 <summary>/轮标题的点击落空（点击目标已被替换）
    setTimeout(function() {
      try {
        renderMessages();
      } catch (e) {
        reportError(e, { prefix: _t("消息渲染失败: ") });
      }
    }, 0);
  }
}
// 视图卸载时复位（不补渲染：目标 DOM 即将销毁；同时避免守卫状态残留到下次挂载）
export function resetSelectGuard() {
  selectGuardActive = false;
  selectGuardPending = false;
  if (selectGuardTimer) { clearTimeout(selectGuardTimer); selectGuardTimer = 0; }
}

// ===== 流式文本 Markdown 更新节流 =====
// 流式正文每个 delta 都在增长，全文重跑 markdown 正则（utils.renderMarkdown 约 10 轮
// 正则）是单条消息的主要 CPU 开销，长文本下整体呈 O(n²)。策略：
//   1) 无 Markdown 标记的纯文本走 textContent 快路径（.msg 已启用 pre-wrap，换行语义一致）；
//   2) 含标记的文本合并到 ≥80ms 的窗口渲染，窗口结束用最新全文兜底（保证终态不丢）；
//   3) 新文本是已渲染文本的纯追加（且增量不含 Markdown 触发字符 / 块级标记）时，
//      只向尾部文本节点追加增量，不再重建整棵已渲染子树。
// 第 3 条是流式闪烁的根因修复：旧实现每个窗口 innerHTML 整段重建，配合
// .msg 的 paint containment 会整块重绘；纯追加把 DOM 变更降到「一个文本节点变长」。
var MD_MIN_INTERVAL_MS = 80;
// 纯文本判定：不含任何 Markdown 触发字符才走 textContent 快路径。
// 触发字符逐字对应 utils.renderMarkdown 的块级 / 行内语法（围栏与行内代码、强调、
// 标题、链接 / 图片、表格、引用、自动链接、列表、分割线）；宁可多走慢路径，也不要漏渲染。
var MD_PLAIN_RE = /^[^`*#\[\]|_~<>]*$/;
var MD_BLOCK_LINE_RE = /^[ \t]*(?:[-+]|\d{1,9}[.)])[ \t]+\S|^[ \t]*>|^[ \t]*-{3,}[ \t]*$/m;
function isPlainMarkdownText(text) {
  return MD_PLAIN_RE.test(text) && !MD_BLOCK_LINE_RE.test(text);
}
// 文本末尾是否停在未闭合的围栏代码块内（与 utils.renderMarkdown 的 renderBlocks 同规则）。
// 只在整段重渲染时计算一次并挂在元素上：纯追加路径的增量不含反引号 / 波浪号，
// 围栏开闭状态不会变化。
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
// 尾部行是否停在未完成的块级标记上（"-"、"1."、">"、"#" 后面还没跟正文）。
// 这种中间态追加普通文本会让本应成为列表 / 引用 / 标题的内容继续按字面显示，
// 交回整段重渲染（等标记补全后一次渲染成正确结构）。
var MD_PENDING_BLOCK_RE = /^ {0,3}(?:[-*+]|\d{1,9}[.)]|>|#{1,6})[ \t]*$/;
function endsWithPendingBlockMarker(text) {
  var nl = text.lastIndexOf("\n");
  var line = nl >= 0 ? text.slice(nl + 1) : text;
  return MD_PENDING_BLOCK_RE.test(line);
}
// 只允许穿过「仍在续写」的容器：未闭合围栏内的 <pre>(><code>)、列表项与引用块
// （仅在增量不含换行时——换行后可能已经离开列表/引用，块边界情况交回整段重渲染）。
// 行内元素（strong/em/已闭合的 code/a…）无法判断是否已收尾，一律回退整段渲染，
// 避免把后续正文追加进已结束的强调 / 链接 / 行内代码里。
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
      if (!fenceOpen) return false; // 已闭合的代码块是块级边界，后续文本不属于它
      // 空 <code> 说明围栏开行（或首个空代码行）尚未落定：信息串续写、分隔换行、
      // 前导空行都可能在这里被并进代码块，交回整段重渲染保证与终态一致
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
  var ref = /** @type {any} */ (pe);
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
// 取消挂起的流式文本刷新（用于纯文本 → Markdown 的一次性转换：避免旧 pending
// 在转换后把整段内容覆盖回更短的纯文本）
function cancelScheduledMarkdown(pe) {
  var ref = /** @type {any} */ (pe);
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
  var ref = /** @type {any} */ (pe);
  if (ref._admMdText === text) return;
  var prev = ref._admMdText || "";
  if (ref._admMdPlain) {
    // 推理流式纯文本模式（见 updateMessageNode 的 reasoning 分支）：只追加/替换文本节点，
    // 绝不走 innerHTML——Markdown 解析留到思考结束的一次性转换。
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
    // 空行是块级边界（可能结束列表/段落），交回整段重渲染，避免把新段落追加进旧块；
    // 尾部停在未完成的块级标记上时同理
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

// ===== 推理内容懒渲染 =====
// 默认（设置「实时思考」关闭）：思考期间只显示摘要，正文延后到用户展开时才构建；
// 开启设置后回到旧行为（思考时自动展开 + 逐字追加）。方案见
// doc/plans/admAgent-reasoning-lazy-render-plan.md。
function liveReasoningEnabled() {
  return !!(S.settings && S.settings.agent_live_reasoning === true);
}

// 更新推理摘要：思考中不显示字数；结束后显示「思考过程 · N 字」。
// 只有状态/字数变化才写 DOM，流式 delta 不会反复写摘要。
function updateReasoningSummary(details) {
  var ref = /** @type {any} */ (details);
  var st = ref._admThink;
  var summary = ref._admSummary;
  if (!st || !summary) return;
  var kind = st.thinking ? "thinking" : (st.text ? "done" : "empty");
  // 思考中摘要文案恒定，不随 delta 重算；结束后按字数变化更新
  if (st.summaryKind === kind && (kind === "thinking" || st.summaryLen === st.text.length)) return;
  st.summaryKind = kind;
  st.summaryLen = st.text.length;
  var text;
  if (kind === "thinking") text = "💭 " + _t("正在思考中…");
  else if (kind === "empty") text = "💭 " + _t("推理过程");
  else text = "💭 " + tV("思考过程 · {n} 字", { n: st.text.length.toLocaleString() });
  if (summary.textContent !== text) summary.textContent = text;
  details.classList.toggle("msg-reasoning-empty", kind === "empty");
}

// 按需构建推理正文。built 且非 dirty 时直接复用；用户收起后的增量只置 dirty，
// 再次展开时用最新全文重建（避免收起期间继续排版长文本）。
function ensureReasoningBody(details) {
  var ref = /** @type {any} */ (details);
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
  var bodyRef = /** @type {any} */ (body);
  if (st.thinking) {
    // 纯思考期走纯文本：推理正文里 Markdown 触发字符密集，整段渲染会反复重排/闪屏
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

// 设置切换：实时思考开启时，把当前仍在思考的推理块补建正文并展开，
// 避免等到下一个 delta 才生效（关闭时不销毁已展开内容，见方案文档）。
export function applyLiveReasoningMode() {
  if (!liveReasoningEnabled()) return;
  var area = document.getElementById("agent-msg-area");
  if (!area) return;
  area.querySelectorAll("details.msg-reasoning").forEach(function(d) {
    var st = /** @type {any} */ (d)._admThink;
    if (!st || !st.thinking) return;
    /** @type {HTMLDetailsElement} */ (d).open = true;
    ensureReasoningBody(d);
  });
}

// ===== 消息渲染 =====
// Message 结构: { id, role, session_id, parts: ContentPart[], model, provider, created_at, updated_at }
// ContentPart 联合类型通过 type 字段区分:
//   text / reasoning / image_url / binary / tool_call / tool_result / finish / shell_command
//
// 增量渲染：流式输出时 SSE 每秒触发多次渲染，若整体重建 DOM，
// 「正在思考」指示器会不断重建导致动画闪烁，且推理过程 <summary> 在 mousedown 与
// mouseup 之间被销毁，点击永远无法命中（表现为无法展开思考过程）。
// 因此按 data-msgid 逐条对齐：内容未变的消息节点原样保留；结构未变的就地更新文本
// （保住 <details> 元素身份，流式期间可点开/收起）；结构变化才重建该消息节点。

// 该 part 是否需要渲染（finish 分隔线整体不渲染，工具调用状态已足以表达完成）
// hiddenCallIds: 因工具不可用而应隐藏的 tool_call id 集合（如工具被移除/未注册，
// 服务端返回 "Tool not found: xxx"，对应工具调用与结果成对隐藏避免噪音）
// 对应的 tool_call 与 tool_result 一并不渲染。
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

// 收集"工具不可用"的 tool_call id：模型尝试调用不存在/被禁用的工具时，
// 服务端回 "Tool not found: xxx" 让模型自我纠正，但这类失败对用户无意义，不展示。
// 返回需隐藏的 tool_call id 集合（tool_call 与其 tool_result 成对隐藏）。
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

// 单个 part 的内容签名（长度/状态足以覆盖流式追加场景）。
// finished_at（仅 reasoning 携带）一并纳入：流式（0）→ 完成（>0）的转换即使 thinking
// 文本长度未变化（推理内容已写完、只补一个时间戳）也要触发该消息的重新渲染，从而
// 走 buildPartElement 的"完成后折叠"逻辑；否则折叠不会发生（早返回短路了）
function partSig(part) {
  var d = (part && part.data) || {};
  // 决策结果可能是：专用 decision part、正文标签（旧协议）；都要参与签名，
  // 否则卡片内容变化时不会触发重渲染。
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

// 消息内容签名：变化才触发该消息节点的更新
function msgSignature(msg) {
  if (msg._streaming || !msg.parts || !Array.isArray(msg.parts) || msg.parts.length === 0) {
    return "c:" + (msg.content || "").length + ":" + (msg.model || "") + ":" + providerDisplayName(msg.provider);
  }
  return "p:" + msg.parts.map(partSig).join(";") + "|" + (msg.model || "") +
    ":" + providerDisplayName(msg.provider) + (msg.created_at || "");
}

// 消息结构签名：part 类型序列 + 是否有元信息，结构一致才允许就地更新。
// 已合并进对应 tool_call 的 tool_result 不计入（结果可能在后续消息里，
// 若计为结构变化会导致到达时误触发全量重建）
function msgStructSig(msg, role, callResultMap) {
  if (msg._streaming || !msg.parts || !Array.isArray(msg.parts) || msg.parts.length === 0) return "plain";
  var hiddenCallIds = unavailableToolCallIds(msg.parts);
  var map = callResultMap || {};
  var types = [];
  msg.parts.forEach(function(p) {
    if (isPartRenderable(p, role, hiddenCallIds) &&
        !(p.type === "tool_result" && p.data && map[String(p.data.tool_call_id)] !== undefined)) types.push(p.type);
  });
  // 元信息内容（含 provider 显示名，随 provider 列表刷新变化）一并入签名，
  // 否则就地更新路径会一直复用旧节点、改过的 provider 名称永远不生效
  return types.join(",") + ((msg.model || msg.provider)
    ? "|meta:" + (msg.model || "") + ":" + providerDisplayName(msg.provider)
    : "");
}

export function renderMessages() {
  const area = document.getElementById("agent-msg-area");
  if (!area) return;
  // 拖拽选择期间不写 DOM（见 beginSelectGuard）；抬键后统一补渲染
  if (selectGuardActive) { selectGuardPending = true; return; }
  var perfT0 = performance.now();
  var prevScrollTop = area.scrollTop;

  if (S.messages.length === 0) {
    // 思考先于首条消息产生（如刚发送、重新挂载对账时）：空态下仍需保留「正在思考」指示器，
    // 否则运行中的指示器被抹掉（切走首页再切回时表现为图标消失）。
    // 指示器固定挂在 .msg-area-wrap（不在 area 内），重建空态外壳不会影响它。
    if (!area.querySelector(".empty-state")) {
      area.innerHTML = '<div class="empty-state"><span class="empty-state-icon">🤖</span><span class="empty-state-text">' + _t("开始一个新的对话") + '</span></div>';
    }
    syncWorkingIndicator(area);
    updateScrollBottomBtn();
    // 消息清空（如切到新会话尚未加载）→ 调度刷新右侧大纲为空态
    scheduleMessageOutline();
    // 消息列表变化通知（空消息场景也要派发，否则手动压缩按钮无法根据 hasContent=0 切到禁用态）
    document.dispatchEvent(new CustomEvent("agent-messages-changed"));
    updateSessionStats();
    logRenderPerf(perfT0, 0);
    return;
  }
  if (area.querySelector(".empty-state")) area.innerHTML = "";

  // 会话切换时重置“保持展开”标记：回到某会话按历史处理（全部折叠）；
  // 轮标题缓存按轮 key 复用，切会话时一并清空避免跨会话残留
  if (lastOpenRoundConv !== S.currentConvId) {
    lastOpenRoundConv = S.currentConvId;
    lastOpenRoundKey = "";
    roundTitleCache.clear();
  }

  // 把消息按"轮"切片：每条 user 消息作为一轮起点，到下一条 user 之前为止；
  // 首条 user 之前的非 user 消息（本地错误气泡等）归入 roundKey="r:preamble" 的前导轮
  var rounds = groupMessagesByRound(S.messages);

  // 收集已有的轮节点；提示节点保留（不被本函数管理）
  var existingRounds = {};
  Array.prototype.slice.call(area.children).forEach(function(c) {
    if (c.id === "agent-working-indicator") return;
    // 错误/警告/信息提示节点保留（否则 run_complete 后的 refreshMessages 会把刚显示的提示立即清掉）；
    // 本地常驻错误气泡（data-adm-local-error）除外——它随消息列表管理，不在列表时即移除
    if (c.classList && (c.classList.contains("warn") || c.classList.contains("info") ||
        (c.classList.contains("error") && !c.hasAttribute("data-adm-local-error")))) return;
    if (c.classList && c.classList.contains("msg-round")) {
      var rk = c.getAttribute("data-roundkey");
      if (rk) existingRounds[rk] = c;
      else c.remove();
      return;
    }
    // 旧的扁平 .msg 节点（升级前残留）→ 移除，由新轮节点接管
    c.remove();
  });

  // 轮级对齐 + 轮内消息级对齐
  var pos = 0;
  rounds.forEach(function(round, roundIdx) {
    var el = existingRounds[round.roundKey];
    if (el) delete existingRounds[round.roundKey];
    if (!el) el = buildRoundNode(round);
    applyRoundState(el, round, roundIdx === rounds.length - 1);
    // 折叠轮只保留标题条：正文按需渲染（展开时由 header 点击 / 大纲跳转触发
    // renderMessages 补建），历史长会话默认全部折叠时不再逐条建消息 DOM
    if (!el.classList.contains("msg-round-collapsed")) {
      var decisionRequest = roundHasDecisionRequest(round);
      // 决策结果轮：只保留本轮最后一张结果卡片。
      // 本轮仍在跑（尚无结果）时用哨兵值提前隐藏全部过程输出，否则会先闪一段正文/工具过程
      // 再被卡片替换；跑完仍未产出有效结果时回落为 null，照常展示全部内容便于排查。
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

  // 移除已不在消息列表中的轮节点
  Object.keys(existingRounds).forEach(function(k) {
    existingRounds[k].remove();
  });

  // 「正在工作」指示器固定挂在 .msg-area-wrap 底部（见 syncWorkingIndicator），
  // 不随轮内容滚动，因此这里不再需要定位末轮
  syncWorkingIndicator(area);

  // 手动模式：保留用户当前滚动位置；自动模式：滚到底部（area + 所有展开的轮）。
  // scrollChatToBottom 内部已用本次扫描到的展开轮列表刷新圆球，避免重复全量查询。
  if (S.manualScrollMode) {
    S.programmaticScroll = true;
    S.lastProgrammaticScroll = Date.now();
    area.scrollTop = prevScrollTop;
    S.programmaticScroll = false;
    // 流式输出时内容增长不一定触发 scroll 事件，渲染后主动刷新悬浮圆球显隐
    updateScrollBottomBtn();
  } else {
    scrollChatToBottom(area);
  }
  // 调度刷新右侧「对话记录」大纲面板（rAF 合并；SSE 流式期间 message 增量会持续触发）
  scheduleMessageOutline();
  // 消息列表变化通知（如手动压缩按钮：消息数影响按钮启用条件）
  document.dispatchEvent(new CustomEvent("agent-messages-changed"));
  // 底部状态栏的工具调用/交互轮次统计：消息列表是唯一数据源，渲染后顺手刷新
  updateSessionStats();
  logRenderPerf(perfT0, S.messages.length);
}

// 渲染耗时埋点：仅在调试模式下输出（log 默认静默），超过 50ms（约 3 帧，用户可感知掉帧）
// 时才告警。阈值原为 16ms（一帧），但 400–700 条消息的长会话正常整表渲染实测就是
// 16–53ms（2026-12-18 桌面日志 4 条 PERF 全落在此区间），每次展开都刷 warn 只会淹没真信号。
function logRenderPerf(t0, msgCount) {
  var dur = performance.now() - t0;
  if (dur > 50) log.warn("PERF", "renderMessages " + dur.toFixed(1) + "ms msgs=" + msgCount);
}

// 滚轮向上是用户浏览意图的直接信号，立即进入手动模式。
// 不能只靠 scroll 事件判定：浏览器每帧最多合并派发一次 scroll 事件，流式渲染
// 会在同帧内把 scrollTop 重新钉回底部，用户滚轮产生的中间位置被覆盖，
// 事件到达时已看不出用户滚动过（thinking 高速输出时滚轮「失灵」的另一半根因）。
// wheel 事件冒泡：轮内滚动会冒泡到 area，因此单挂在 area 上即可覆盖。
//
// 滚动判定对象：area + 所有展开的轮（每轮自身也 overflow-y:auto，是独立滚动容器）。
// 只看 area 会被「轮内向上滑」欺骗，导致圆球不显示、自动跟随误判。
// 用 isFullyAtBottom 综合判定并刷新「回到底部」圆球。

// area 滚动事件统一处理：复用于 area 自身的 scroll 与每个轮容器的 scroll。
// 关键：scroll 不冒泡，area 上的 scroll 监听无法捕获轮内滚动；故每个 .msg-round
// 各自挂一份，传当前滚动的元素（用于 programmaticScroll/时间窗判定）。滚到底部
// → 自动模式；离开底部 → 手动模式。
export function onAreaScroll(scroller) {
  var area = /** @type {HTMLElement} */ (scroller.closest(".msg-area") || scroller);
  if (S.programmaticScroll) { updateScrollBottomBtn(); return; }
  if (Date.now() - S.lastProgrammaticScroll < 100 && isFullyAtBottom(area)) {
    updateScrollBottomBtn(); return;
  }
  if (isFullyAtBottom(area)) S.manualScrollMode = false;
  else S.manualScrollMode = true;
  updateScrollBottomBtn();
}

// 把对话区域真正滚到底：area 滚到底，且所有展开的轮容器也滚到底。
// 用于「回到底部」圆球点击 + 自动跟随推流。返回本次扫描到的展开轮列表，
// 供调用方（如 renderMessages）复用，避免同一流程内重复全量 query。
export function scrollChatToBottom(area) {
  if (!area) return null;
  // 拖拽选择期间不程序化滚动：避免与浏览器原生选择自动滚动互抢（见 beginSelectGuard）
  if (selectGuardActive) return null;
  S.programmaticScroll = true;
  S.lastProgrammaticScroll = Date.now();
  area.scrollTop = area.scrollHeight;
  // 展开的轮（特别是流式推送中的活跃轮）也要滚到底，否则 area 滚到底
  // 看不到轮内新增内容
  var rounds = area.querySelectorAll(".msg-round:not(.msg-round-collapsed)");
  for (var i = 0; i < rounds.length; i++) rounds[i].scrollTop = rounds[i].scrollHeight;
  S.programmaticScroll = false;
  updateScrollBottomBtn(rounds);
  return rounds;
}

// 「正在思考」指示器同步：当前打开会话运行中确保持久节点存在并固定在消息区底部；
// 结束则移除。按「本会话的运行」判定而非工作区级 isSending：同工作区其它会话并行运行时，
// 当前会话不该显示"正在工作"（否则会出现本会话已结束、指示器仍在转）。
// 挂载点是 .msg-area-wrap（position:relative）而非轮 body / area：指示器绝对定位在
// 消息区底部，不参与对话滚动，长输出 / 手动上滑时也始终可见；
// 父节点恒定，避免提示节点出现/消失时搬移元素重播 indicator-fade-in（气泡闪烁）。
// 独立成函数，供 renderMessages（含空消息分支）与重新挂载对账复用，
// 避免依赖消息列表是否为空而漏建（切到首页再切回时图标消失的根因）。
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
    // 排队中（本会话消息已入队、尚未开始执行）时文案改为「排队中」，避免误读为正在产出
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
    // 固定在滚动区外层底部（.msg-area-wrap），不随轮内容滚动；找不到外层时退回父节点。
    // 同时给 .msg-area 加留白类：指示器不占流，避免遮住最新一行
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

// 构建轮级 tool_call id → tool_result part 映射：工具结果通常在下一条 assistant 消息里
// （消息 A: [tool_call, finish(tool_use)]；消息 B: [tool_result, finish(end_turn)]），
// 因此配对范围是整个轮（所有消息的 parts），而不是单条消息。
// 仅收录“本轮存在对应 tool_call”的结果——孤儿 tool_result（找不到调用方）不入映射，
// 仍按独立块渲染兜底。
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

// 构建合并进 tool_call 折叠块的结果内容区（供全量渲染与就地更新共用）
function buildToolResultSection(d) {
  var div = document.createElement("div");
  div.className = "msg-tool-result-content";
  div.style.cssText = "padding:8px;font-family:monospace;font-size:11px;color:var(--c-text-2);white-space:pre-wrap;background:var(--c-bg-deep);border-radius:4px;margin-top:4px;max-height:300px;overflow-y:auto;" + (d.is_error ? "color:#ff6b6b;" : "");
  div.textContent = d.content || d.data || "";
  return div;
}

// 按 user 消息把消息列表切成"轮"。每条 user 消息作为一轮起点；
// 首条 user 之前的非 user 消息（本地常驻错误气泡等）归入 r:preamble 前导轮；
// 空消息列表返回空数组（调用方负责显示空态）。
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

// 构建一个空的轮容器：header（标题条，点击切换展开/折叠）+ body（消息挂载点）。
// 展开/折叠状态由 applyRoundState 每次 render 重算：用户手动 toggle 过（_admRoundOpen）
// 则采用用户选择，否则默认“运行中的轮展开、已结束的轮折叠”。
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
  chevron.textContent = "▸";
  var title = document.createElement("span");
  title.className = "msg-round-title";
  header.appendChild(chevron);
  header.appendChild(title);
  // 每轮撤销入口：撤销「这一轮及其之后」的所有轮次（一次调用服务端 undo，带 anchor）。
  // 挂在 header 内但必须 stopPropagation，否则会连带触发 header 的展开/折叠。
  // 前导轮（无 user 消息，只有本地错误气泡等）没有轮可撤销，不建按钮；
  // 未落库的本地气泡（无服务端消息 id，如排队/折叠插入中的临时消息）同理——
  // 服务端按 user 消息锚定撤销，没有 id 无法定位。
  if (round.firstUserMsg && round.firstUserMsg.id != null) {
    var undoBtn = document.createElement("button");
    undoBtn.type = "button";
    undoBtn.className = "msg-round-undo";
    undoBtn.textContent = "↶";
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
    // 当前折叠 → 点击后展开；当前展开 → 点击后折叠。
    // 之前把“当前状态”误存为偏好并按当前状态 toggle，导致点击无效（状态原样保持）
    var willOpen = div.classList.contains("msg-round-collapsed");
    var ref = /** @type {any} */ (div);
    ref._admRoundOpen = willOpen;
    div.classList.toggle("msg-round-collapsed", !willOpen);
    // 折叠轮的正文按需渲染：展开时补建本轮正文（保留当前滚动位置，
    // 避免被自动钉底拽走；折叠只隐藏、不销毁已渲染内容）
    if (willOpen) {
      S.manualScrollMode = true;
      renderMessages();
    }
  });
  // 容器内空白区域右键 → 折叠当前轮：仅命中轮容器/body 自身的空白（padding、消息间隙），
  // 右键消息气泡、header 等子元素不触发；已折叠则放行默认菜单
  div.addEventListener("contextmenu", function(e) {
    var t = e.target;
    if (t !== div && t !== body) return;
    if (div.classList.contains("msg-round-collapsed")) return;
    e.preventDefault();
    /** @type {any} */ (div)._admRoundOpen = false;
    div.classList.add("msg-round-collapsed");
  });
  // 轮内独立滚动：scroll 事件不冒泡，必须在轮本身挂监听才能识别轮内向上滑动
  // （wheel 事件会冒泡到 area，所以手动模式的进入已经在 area 的 wheel 监听里覆盖；
  // 这里只负责刷新圆球显隐 + 双向判顶/判底以纠正手动模式状态）
  div.addEventListener("scroll", function() { onAreaScroll(div); }, { passive: true });
  div.appendChild(header);
  div.appendChild(body);
  return div;
}

// 取轮容器内的消息挂载点（.msg-round-body）；容错旧结构（无 body 时返回自身）
function getRoundBody(roundEl) {
  var body = roundEl.querySelector(":scope > .msg-round-body");
  return body || roundEl;
}

// 提取轮标题文本：来自本轮首条 user 消息（content 或首个非空 text part），
// 去掉 <system_info> 附件引导块，压缩空白；无 user 消息的前导轮回退为「系统消息」。
// 流式期间 renderMessages / 大纲面板每帧都会取标题，而 user 消息内容在运行中不变：
// 按「roundKey + 内容长度 + updated_at/created_at」缓存，避免每帧对长正文重跑
// stripDecisionControlText / splitSystemInfo / 空白压缩这组正则。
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

// 供右侧「对话记录」面板使用的轮级索引（每轮 = 一个 .msg-round 容器）。
// 只回传轮容器的标题与定位键，不再逐条列出 agent 消息：一次任务动辄几十条工具/思考
// 消息，逐条列会把面板淹掉，而用户要跳转的粒度是「第几轮在聊什么」。
// key 与 DOM 的 data-roundkey 一致，点击时按 key 直接定位轮容器。
// 跳过无 user 消息的前导轮（只有本地错误气泡，没有标题可展示）。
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
    // 旧协议（P1 之前）：控制块拼在用户消息里
    if (m.role === "user" && messageHasDecisionRequest(m)) return true;
    // 新协议：契约由服务端系统提示词负责，用户消息里没有请求块，只能从结果块识别
    if (m.role !== "user" && messageHasDecisionResult(m)) return true;
  }
  // 新协议下本轮运行中（尚无结果）也要隐藏过程输出，因此以当前会话的决策模式作为
  // 兜底判据（模式按 workspace+session 存本地，由决策模式选择器维护）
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

// 决策模式：该消息是否已输出决策结果（专用 decision part 或旧的正文标签）。
function messageHasDecisionResult(msg) {
  if (!msg || msg.role === "user") return false;
  if (typeof msg.content === "string" && msg.content && parseDecisionResult(msg.content)) return true;
  return lastDecisionResultPartIdx(msg.parts) >= 0;
}

// 决策模式：结果卡片所在 part 的下标（-1 = 无）。
// P2：服务端把结果作为 `decision` part 落库；旧会话仍以正文里的结果标签为准。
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

// 决策模式：本轮最后一条输出决策结果的 assistant 消息 key。
// 模型可能分步/重试里重复输出结果，前端只认最后一条，避免同一问题出现多张重复卡片。
function roundLastDecisionResultKey(round) {
  var items = round.items || (round.firstUserMsg ? [round.firstUserMsg] : []);
  var found = null;
  for (var i = 0; i < items.length; i++) {
    if (messageHasDecisionResult(items[i])) found = String(items[i].id || ("idx" + i));
  }
  return found;
}

// 决策结果轮中被隐去的 assistant part 类型（text 仅保留带结果卡片的那一份）；
// 图片/附件类 part 不在此列，保留展示
var DECISION_HIDDEN_PART_TYPES = ["text", "reasoning", "tool_call", "tool_result", "shell_command"];

// 决策模式本轮仍在跑、尚无结果时的哨兵 key：表示 assistant 侧输出一律不渲染、也暂不出卡片。
// 消息 key 为真实消息 id 或 "idxN"，不会与之冲突。
var DECISION_PENDING_KEY = "\u0000adm-decision-pending";

// 展开/折叠的“保持展开”标记：运行中把末轮 key 记入 lastOpenRoundKey；
// run 完成后 activeRun 消失，但 key 仍在 → 末轮保持展开；下一轮开始时 key
// 被更新为新轮 → 旧轮折叠。会话切换时重置（历史按默认全部折叠）。
var lastOpenRoundKey = "";
var lastOpenRoundConv = "";

// 应用轮的展开/折叠状态与标题文案。
// 默认规则：roundKey 等于 lastOpenRoundKey（最近活跃过的末轮）才展开，其余折叠；
// 用户手动 toggle 过（_admRoundOpen）则优先。
function applyRoundState(el, round, isLastRound) {
  var active = isLastRound &&
    ((S.activeRun && S.activeRun.sessionId === S.currentConvId) ||
     (S.queuedRun && S.queuedRun.sessionId === S.currentConvId));
  if (active) lastOpenRoundKey = round.roundKey;
  var ref = /** @type {any} */ (el);
  var open = (ref._admRoundOpen !== undefined) ? ref._admRoundOpen : (round.roundKey === lastOpenRoundKey);
  el.classList.toggle("msg-round-collapsed", !open);
  var header = el.querySelector(":scope > .msg-round-header");
  var titleEl = header ? header.querySelector(".msg-round-title") : null;
  if (titleEl) {
    var t = roundTitleText(round);
    if (titleEl.textContent !== t) titleEl.textContent = t;
  }
  // 撤销按钮的可用性随运行态变化（本会话/同工作区其它会话运行中 → 禁用），
  // 每次渲染都重算，避免按钮沿用上一个会话或上一轮的状态
  syncRoundUndoState(el);
}

// 在指定容器（轮节点）内做消息级增量对齐：
// 按 data-msgid 复用旧节点；sig 变化就更新/重建；结构未变就地更新文本；
// 不在 messages 中的节点移除（本地错误气泡随消息列表生命周期管理）。
function alignMessagesInContainer(container, items, allowDecision, decisionCardKey) {
  // 轮级 tool_call → tool_result 映射（结果可能在下一条 assistant 消息里），
  // 供合并渲染与就位同步使用
  var callResultMap = buildCallResultMap(items);
  var keySet = {};
  items.forEach(function(m, i) { keySet[String(m.id || ("idx" + i))] = true; });

  var existing = {};
  Array.prototype.slice.call(container.children).forEach(function(c) {
    // 「正在思考」指示器由 syncWorkingIndicator 管理，此处必须跳过，
    // 否则流式期间每次渲染都重建导致动画闪烁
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
    if (el) delete existing[key]; // 防重复 id 时同一节点被重用
    var sig = msgSignature(msg);
    // 决策态（本轮哪条消息负责显示卡片 / 运行中哨兵）必须参与复用判断：
    // 模型在一轮里分步输出多份结果时，"卡片消息"会从旧消息移到新消息，旧卡片节点
    // 内容虽未变也必须重建为隐藏态，否则同一轮会残留多张卡片。
    var decisionState = decisionCardKey || null;
    if (el && el._admSig === sig && el._admDecisionKey === decisionState) {
      // 内容与决策态均未变化，原样保留
    } else if (el && tryAppendMessageParts(el, msg, callResultMap, allowDecision, decisionCardKey) &&
               updateMessageNode(el, msg, callResultMap, allowDecision, decisionCardKey)) {
      // 结构仅在末尾新增 part（reasoning→text、逐个 tool_call）：原位补建后同步文本/状态，
      // 不再整条 replaceWith（整节点替换会重建推理折叠框与正文 DOM，流式期间表现为输出框闪烁）
      el._admSig = sig;
      el._admDecisionKey = decisionState;
    } else if (el && updateMessageNode(el, msg, callResultMap, allowDecision, decisionCardKey)) {
      el._admSig = sig; // 结构未变：已就地更新文本
      el._admDecisionKey = decisionState;
    } else {
      var fresh = buildMessageNode(msg, key, callResultMap, allowDecision, decisionCardKey);
      if (!fresh) { if (el) el.remove(); return; } // 无内容消息跳过
      /** @type {any} */ (fresh)._admSig = sig;
      /** @type {any} */ (fresh)._admDecisionKey = decisionState;
      if (el) {
        // 重建时恢复旧节点中已展开的折叠块（msg-reasoning 由自身 _admDetailsState + toggle
        // 监听在 msg 级别维护，此处跳过，避免"流式展开 → 完成后又被强制展开"）
        var openKeys = {};
        el.querySelectorAll("details[data-key][open]").forEach(function(d) {
          if (!d.classList.contains("msg-reasoning")) {
            openKeys[d.getAttribute("data-key")] = true;
          }
        });
        // 移交用户手动 toggle 状态，并按其同步 reasoning 的 open（否则新元素上状态丢失，退回默认值）
        /** @type {any} */ (fresh)._admDetailsState = /** @type {any} */ (el)._admDetailsState;
        if (/** @type {any} */ (el)._admDetailsState) {
          fresh.querySelectorAll("details.msg-reasoning[data-key]").forEach(function(d) {
            var us = /** @type {any} */ (el)._admDetailsState[d.getAttribute("data-key")];
            if (us !== undefined) {
              /** @type {HTMLDetailsElement} */ (d).open = us;
              // 重建后的推理块正文是空的：恢复为展开时必须补建，否则展开后空白
              if (us) ensureReasoningBody(d);
            }
          });
        }
        fresh.querySelectorAll("details[data-key]").forEach(function(d) { if (openKeys[d.getAttribute("data-key")]) /** @type {HTMLDetailsElement} */ (d).open = true; });
        el.replaceWith(fresh);
      }
      el = fresh;
    }
    var expected = container.children[pos];
    if (expected !== el) container.insertBefore(el, expected || null);
    pos++;
  });

  // 跨消息合并同步：结果在后续消息到达时，其 tool_call 所在消息可能 sig 未变被跳过，
  // 此处统一把结果区补进/更新/移除对应的 tool_call 折叠块；摘要文本与颜色也按结果重算，
  // 否则「需重试 / 失败」在结果晚到的实时视图里不生效（整轮重建后才对）
  container.querySelectorAll("details.msg-tool-call[data-call-id]").forEach(function(det) {
    var rp = callResultMap[det.getAttribute("data-call-id")] || null;
    var sec = det.querySelector(":scope > .msg-tool-result-content");
    var summary = det.firstElementChild;
    if (rp && rp.data) {
      var rTxt = rp.data.content || rp.data.data || "";
      if (!sec) det.appendChild(buildToolResultSection(rp.data));
      else if (sec.textContent !== rTxt) sec.textContent = rTxt;
      if (summary) {
        var failed = !!rp.data.is_error;
        var retryable = failed && toolRetryHint(rp.data);
        summary.textContent = "🔧 " + (det.getAttribute("data-tool-name") || "tool") + toolStatusSuffix(true, failed, retryable);
        if (failed) summary.style.color = toolStatusColor(retryable);
      }
    } else {
      if (sec) sec.remove();
      // 颜色复位需同时覆盖红色失败与「需重试」橙色（内联样式读回为 rgb 形式）
      if (summary && (summary.style.color === "rgb(255, 107, 107)" || summary.style.color === "rgb(240, 160, 32)")) summary.style.color = "";
    }
  });
}

// 结构签名变化但只是「在末尾新增了 part」时，原位补建新增 part 元素。
// 典型场景：reasoning→text（模型开始写正文）、逐个加入 tool_call —— 旧实现一律走
// buildMessageNode + replaceWith，把推理折叠框与已渲染正文整块销毁重建，流式期间
// 表现为输出框闪烁。前提是已有 part 元素恰好是新 part 序列的前缀（类型与下标一致），
// 任何重排 / 隐藏（如 Tool not found 成对隐藏）都返回 false，交回全量重建。
function tryAppendMessageParts(el, msg, callResultMap, allowDecision, decisionCardKey) {
  if (!Array.isArray(msg.parts) || msg.parts.length === 0) return false;
  var role = msg.role || "assistant";
  if (decisionCardKey && role !== "user") return false; // 决策结果轮：整条重建（与 updateMessageNode 同条件）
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
  // updateMessageNode 不重建 .msg-meta：结构签名里的 meta 段（model / provider 显示名）
  // 若在同一次渲染里变化，原位追加会把旧 meta 固化，必须交回全量重建
  var struct = msgStructSig(msg, role, map);
  var prevStruct = el._admStruct || "";
  var metaAt = struct.indexOf("|meta:");
  var prevMetaAt = prevStruct.indexOf("|meta:");
  if ((metaAt >= 0 ? struct.slice(metaAt) : "") !== (prevMetaAt >= 0 ? prevStruct.slice(prevMetaAt) : "")) return false;
  // 新 part 追加到气泡末尾（「插入中」徽标之前）：meta 已移到气泡顶部，不能再当锚点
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

// 消息级“仍在思考”判定（对齐 Go 端 proto/message.go:318 的 IsThinking 语义）：
// 还在思考 = 有 thinking 内容、还没有非空正文、且消息还没有 finish part。
// 注意：不能用 reasoning part 自身的 finished_at 判定 —— FinishThinking() 只在错误
// 清理路径（agent.go:1115）被调用，正常流式路径 AppendReasoningContent 从不设置它，
// 所以历史消息的 reasoning part 永远没有 finished_at 字段，按 part 级判定会把历史误判为流式中。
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

// 消息元信息里的 provider 显示名：msg.provider 存的是 admAgent.json providers 的 JSON 键
// （添加云端模型时由「模型名称」slug 派生，见 src-tauri/src/pages/agent.rs 的
// slugify_provider_key），直接展示是一串无分隔符小写（如 deepseekv4flashvisionexp）。
// 这里按磁盘配置与 /providers 快照反查可读名称，都查不到才回退原始键。
function providerDisplayName(key) {
  if (!key) return "";
  var disk = /** @type {any[]} */ (S.providers || []);
  var snap = /** @type {any[]} */ (S.serverProviders || []);
  var d = disk.find(function(p) { return p && p.key === key && p.name; });
  if (d) return d.name;
  var s = snap.find(function(sp) { return sp && sp.id === key && sp.name; });
  if (s) return s.name;
  return key;
}

// 构建消息元信息行（模型 · provider 显示名 · 时间）；model / provider 都为空时返回 null。
// 渲染在气泡顶部，流式追加发生在下方，不会把它推走。provider 与模型同名时省略
// （添加云端模型时 provider 名称默认取模型名称，重复展示没有信息量）。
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

// 构建完整消息节点
function buildMessageNode(msg, key, callResultMap, allowDecision, decisionCardKey) {
  var role = msg.role || "assistant";
  // 决策结果轮：decisionCardKey 为本轮唯一允许展示的卡片消息 key
  var decisionHide = !!decisionCardKey && role !== "user";
  var decisionCardHere = decisionCardKey === key;
  var div = document.createElement("div");
  div.className = "msg " + role;
  div.setAttribute("data-msgid", key);
  // 消息元信息（模型 · provider 显示名 · 时间）放在气泡顶部：流式追加都在下方，
  // 放底部会被不断增长的内容推着走（跟滚动、抖动）
  var meta = buildMessageMeta(msg);
  if (meta) div.appendChild(meta);

  if (msg._streaming && msg.content) {
    // 流式消息（SSE 临时构建的），直接渲染 content
    if (decisionHide) {
      // 决策结果轮：仅最后一条结果消息成卡，其余消息整体不渲染
      if (!decisionCardHere || !parseDecisionResult(msg.content)) return null;
      appendDecisionResult(div, msg.content);
    } else {
      renderTextBody(div, msg.content, role, allowDecision);
    }
  } else if (msg.parts && Array.isArray(msg.parts) && msg.parts.length > 0) {
    renderMessageParts(div, msg.parts, role, key, div, callResultMap, allowDecision, decisionCardKey);
  } else if (msg.content) {
    // 兼容旧格式
    if (decisionHide) {
      if (!decisionCardHere || !parseDecisionResult(msg.content)) return null;
      appendDecisionResult(div, msg.content);
    } else {
      renderTextBody(div, msg.content, role, allowDecision);
    }
  } else {
    return null; // 无内容则跳过
  }

  // 所有 part 均不可渲染（如仅 finish 标记的结束消息）→ 不渲染空消息节点；
  // meta 已提前挂在顶部，这里以「除 meta 外是否还有内容」判定
  if (div.childNodes.length === 0 || (meta && div.childNodes.length === 1)) return null;

  // 折叠插入的消息：本地临时气泡在真正插入当前轮之前标注「插入中」，便于用户确认已发出
  if (msg._fold) {
    var foldBadge = document.createElement("span");
    foldBadge.className = "msg-fold-badge";
    foldBadge.textContent = _t("插入中");
    div.appendChild(foldBadge);
  }

  // 本地常驻错误气泡（不落库、不进 LLM 上下文）：加标记与弹窗提示节点区分，
  // 供 renderMessages 按消息列表生命周期管理（切会话/刷新时随列表移除）
  if (msg._error) div.setAttribute("data-adm-local-error", "1");

  /** @type {any} */ (div)._admStruct = msgStructSig(msg, role, callResultMap);
  return div;
}

// 就地更新消息节点（结构未变时只更新文本，保住 <details> 身份使流式期间可点开/收起）
function updateMessageNode(el, msg, callResultMap, allowDecision, decisionCardKey) {
  var role = msg.role || "assistant";
  // 决策结果轮：卡片之外的 assistant 内容全部不展示，消息结构可能整体变化 →
  // 始终交给 buildMessageNode 重建（就地更新按 part 就位对齐，跳过 part 会写错元素）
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
    // 已合并进对应 tool_call 块（结果在本轮任意消息中配到对）→ 无独立元素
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
          // 含 <system_info> 引导块：结构特殊（正文 + 折叠附件信息），整体重建该 part；
          // 重建前记录已展开的折叠块并在重建后恢复
          var wasOpen = pe.querySelector("details[data-key][open]");
          var np = buildPartElement(part, i, role, el.getAttribute("data-msgid"), el, msgThinkingOpen(msg.parts), null, allowDecision);
          if (!np) return false;
          np.setAttribute("data-pk", String(i));
          np.setAttribute("data-ptype", part.type);
          pe.replaceWith(np);
          if (wasOpen) {
            var nd = np.querySelector("details[data-key]");
            if (nd) /** @type {HTMLDetailsElement} */ (nd).open = true;
          }
          break;
        }
        // 流式正文节流 + 纯文本快路径（见 scheduleMarkdownText）
        scheduleMarkdownText(pe, d.text || "");
        break;
      case "reasoning":
        // 推理正文默认懒渲染：思考期只更新摘要，正文等到用户展开才建；
        // 设置「实时思考」开启时回到旧行为（思考时自动展开 + 逐字追加）。
        // 正文渲染模式仍随思考状态切换：思考期纯文本追加（Markdown 触发字符密集，
        // 整段渲染会反复重排/闪屏），思考结束一次性转 Markdown。
        var thinkingNow = msgThinkingOpen(msg.parts);
        var peRef = /** @type {any} */ (pe);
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
        var rcRef = /** @type {any} */ (rcEl);
        if (rcRef._admMdPlain && !thinkingNow) {
          // 思考结束且正文已展开：一次性转 Markdown（与旧行为一致）
          cancelScheduledMarkdown(rcEl);
          rcRef._admMdPlain = false;
          rcRef._admMdText = think.text;
          rcRef._admMdFence = endsInOpenFence(think.text);
          rcEl.innerHTML = renderMarkdown(think.text);
        } else {
          // 仅当 DOM 仍是纯文本（空或单个文本节点）才进入纯文本模式，
          // 避免把后续增量追加进已有 Markdown 结构里
          var plainDom = rcEl.childNodes.length === 0 ||
            (rcEl.childNodes.length === 1 && rcEl.firstChild && rcEl.firstChild.nodeType === 3);
          rcRef._admMdPlain = thinkingNow && plainDom;
          scheduleMarkdownText(rcEl, think.text);
        }
        break;
      case "tool_call":
        var ts = pe.firstElementChild; // summary
        if (ts) {
          var rp = map[String(d.id)] || null;
          var failed = !!(rp && rp.data && rp.data.is_error);
          var retryable = failed && toolRetryHint(rp.data);
          ts.textContent = "🔧 " + (d.name || "tool") + toolStatusSuffix(d.finished !== false, failed, retryable);
          if (failed) ts.style.color = toolStatusColor(retryable);
        }
        // 输入区按 class 查找（后面可能还有合并的结果区，不能用 lastElementChild）
        var ti = pe.querySelector(":scope > .msg-tool-input");
        if (ti) {
          try { ti.textContent = _t("输入: ") + JSON.stringify(JSON.parse(d.input || "{}"), null, 2); }
          catch (_) { ti.textContent = _t("输入: ") + (d.input || ""); }
        }
        // 同步合并的结果区：到达则创建/更新，消失则移除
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
        var rs = pe.firstElementChild; // summary
        if (rs) {
          rs.textContent = (d.is_error ? "❌ " : "✅ ") + (d.name || "tool") + " " + _t("结果");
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
        pe.textContent = "📎 " + _t("附件: ") + (d.path || d.Path || "file") + " (" + (d.mime_type || d.MIMEType || "unknown") + ")";
        break;
      default:
        // shell_command / 未知类型：内部结构随数据变化，仅重建该 part 元素（无 details，不影响点击）
        var np = buildPartElement(part, i, role, el.getAttribute("data-msgid"), el, msgThinkingOpen(msg.parts));
        if (!np) return false;
        np.setAttribute("data-pk", String(i));
        np.setAttribute("data-ptype", part.type);
        pe.replaceWith(np);
    }
  }
  return true;
}

// 渲染 ContentPart 数组（msgKey 用于给折叠块生成稳定 data-key，重渲染时恢复展开状态；
// msgEl 用于 reasoning 部分在 msg 级别持久化用户手动折叠状态，跨重建保留）
function renderMessageParts(container, parts, role, msgKey, msgEl, callResultMap, allowDecision, decisionCardKey) {
  var hiddenCallIds = unavailableToolCallIds(parts);
  var decisionHide = !!decisionCardKey && role !== "user";
  // 同一消息里出现多个结果块时也只渲染最后一个（整轮仅一张卡片）
  var cardPartIdx = decisionHide && decisionCardKey === msgKey ? lastDecisionResultPartIdx(parts) : -1;
  var thinkingOpen = msgThinkingOpen(parts);
  var map = callResultMap || {};
  parts.forEach(function(part, partIdx) {
    if (!isPartRenderable(part, role, hiddenCallIds)) return;
    // 已合并进对应 tool_call 块（结果在本轮任意消息中配到对）→ 不单独渲染
    if (part.type === "tool_result" && part.data && map[String(part.data.tool_call_id)] !== undefined) return;
    // 决策结果轮：只保留唯一的结果卡片正文，其余（正文/思考/工具调用与结果）不渲染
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

// 用户消息中的 <system_info> 附件引导块 → 可折叠附件信息块（默认收起，展开可见完整引导文本）
function buildSystemInfoEl(info, partKey) {
  var details = document.createElement("details");
  details.className = "msg-attach-info";
  details.setAttribute("data-key", partKey);
  var summary = document.createElement("summary");
  summary.textContent = "📎 " + _t("附件: ") + (info.names.length > 0 ? info.names.join(", ") : "?");
  summary.style.cssText = "cursor:pointer;font-size:12px;color:var(--c-text-3);";
  details.appendChild(summary);
  var body = document.createElement("div");
  body.style.cssText = "padding:8px;font-size:12px;color:var(--c-text-2);white-space:pre-wrap;background:var(--c-bg-deep);border-radius:4px;margin-top:4px;";
  body.textContent = info.hints.join("\n");
  details.appendChild(body);
  return details;
}

// 助手正文里的决策结果（仅协议标签；旧版重放标记只做清理，不再当决策结果）
function textDecisionResult(text) {
  return parseDecisionResult(text);
}

// 正文形态的决策结果：标签命中时直接画卡片。role 为 user 时不参与（用户消息不会携带结果）。
function textDecisionState(text, role) {
  if (!text || role === "user") return { decision: null, replay: null };
  return { decision: parseDecisionResult(text), replay: decisionReplayFromText(text) };
}

// 旧版服务端重放标记（模型照抄进正文的 [decision result (kind)] {…}）：只清理，
// 保留前后正文。它不代表本轮是决策轮，因此不画卡片。模型可能复读多次，故循环剥离。
function stripLegacyDecisionReplay(replay) {
  var text = replay.before + replay.after;
  for (var next = decisionReplayFromText(text); next; next = decisionReplayFromText(text)) {
    text = next.before + next.after;
  }
  return text.replace(/\n{3,}/g, "\n\n").trim();
}

// 把一段正文渲染进容器：决策结果画卡片；旧版重放标记（模型照抄的痕迹）只去掉标记与 JSON、
// 保留前后文字。其余文字照常按 markdown 渲染。流式消息（msg.content）与文本 part 共用。
// 返回实际渲染进 DOM 的正文（可能被剥离/裁剪，与传入 text 不同），供流式追加按前缀比对。
function renderTextBody(container, text, role, allowDecision) {
  var st = textDecisionState(text, role);
  var body = st.replay ? stripLegacyDecisionReplay(st.replay)
    : (allowDecision ? stripDecisionControlText(text) : stripDecisionRequestText(text));
  if (st.decision) body = "";
  if (body) container.innerHTML = renderMarkdown(body);
  if (st.decision) appendDecisionCard(container, st.decision);
  return body;
}

// 构建单个 part 的根元素（供全量渲染与就地更新时局部重建共用）
// msgEl 仅 reasoning 使用：在 msg 元素上挂 _admDetailsState[partKey] 保存用户手动 toggle 的选择，
// 流式期间频繁重建时也能保留用户偏好（不展开 / 不折叠）
function buildPartElement(part, partIdx, role, msgKey, msgEl, thinkingOpen, resultPart, allowDecision) {
  var partType = part.type;
  var partData = part.data || {};
  var partKey = (msgKey || "") + ":" + partIdx;

  switch (partType) {
    case "decision":
      // 服务端决策轮的结构化结果（P2）：直接画卡片，正文里不再有 JSON
      var decisionWrap = document.createElement("div");
      decisionWrap.className = "msg-decision";
      if (appendDecisionCard(decisionWrap, decisionFromPart(partData))) return decisionWrap;
      // 未知/未来类型：折叠展示原始 JSON，避免内容静默消失
      decisionWrap.appendChild(buildDecisionRawBlock(partData.raw || JSON.stringify(partData, null, 2)));
      return decisionWrap;

    case "text":
      var textDiv = document.createElement("div");
      textDiv.className = "msg-text";
      var rawText = partData.text || "";
      if (role === "user") {
        // 服务端在用户消息末尾注入 <system_info> 附件读取引导：不直接展示原始标签文本，
        // 折叠为「📎 附件: 文件名」的可展开块（展开可见完整引导，便于核对附件处理方式）。
        var userText = allowDecision ? stripDecisionControlText(rawText) : stripDecisionRequestText(rawText);
        var info = splitSystemInfo(userText);
        if (info) {
          var mdDiv = document.createElement("div");
          mdDiv.innerHTML = renderMarkdown(info.text || "");
          textDiv.appendChild(mdDiv);
          textDiv.appendChild(buildSystemInfoEl(info, partKey + ":sys"));
          if (allowDecision) appendDecisionResult(textDiv, rawText);
          /** @type {any} */ (textDiv)._admMdText = rawText;
          return textDiv;
        }
      }
      // _admMdText 记录 DOM 里实际渲染的正文（决策/重放剥离后可能与 partData.text 不同），
      // 流式追加据此判断前缀（见 flushMarkdownText）；_admMdFence 供代码块内续写判断
      var renderedBody = renderTextBody(textDiv, rawText, role, allowDecision);
      var textRef = /** @type {any} */ (textDiv);
      textRef._admMdText = renderedBody;
      textRef._admMdFence = endsInOpenFence(renderedBody);
      return textDiv;

    case "reasoning":
      var details = document.createElement("details");
      details.className = "msg-reasoning";
      details.setAttribute("data-key", partKey);
      // 默认折叠（用户手动 toggle 过则沿用其选择）；仅设置「实时思考」开启时
      // 按思考状态自动展开。正文不在构建期创建，用户展开时由 ensureReasoningBody 生成。
      var userState = msgEl && msgEl._admDetailsState ? msgEl._admDetailsState[partKey] : undefined;
      var liveReasoning = liveReasoningEnabled();
      details.open = (userState !== undefined) ? userState : (liveReasoning && !!thinkingOpen);
      var detailsRef = /** @type {any} */ (details);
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
      // 实时模式与“恢复为展开”的节点立即构建；默认懒渲染下保持空正文。
      if (liveReasoning || details.open) ensureReasoningBody(details);
      return details;

    case "tool_call":
      var toolDetails = document.createElement("details");
      toolDetails.className = "msg-tool-call";
      toolDetails.setAttribute("data-key", partKey);
      if (partData.id) toolDetails.setAttribute("data-call-id", String(partData.id)); // 跨消息配对合并结果用
      toolDetails.setAttribute("data-tool-name", partData.name || "tool"); // 跨消息同步重算摘要后缀用
      var toolSummary = document.createElement("summary");
      var finished = partData.finished !== false;
      var failed = !!(resultPart && resultPart.data && resultPart.data.is_error);
      var retryable = failed && toolRetryHint(resultPart.data);
      toolSummary.textContent = "🔧 " + (partData.name || "tool") + toolStatusSuffix(finished, failed, retryable);
      toolSummary.style.cssText = "cursor:pointer;font-size:12px;color:var(--c-text-3);";
      // 结果已合并：出错时摘要标红提示，展开即见红色错误输出；读守卫的「需重试」用橙色区分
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
      // 结果合并展示在对应 tool_call 块内（不再单独渲染 tool_result 折叠块）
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
      resultSummary.textContent = (isError ? "❌ " : "✅ ") + (partData.name || "tool") + " " + _t("结果");
      resultSummary.style.cssText = "cursor:pointer;font-size:12px;color:" + (isError ? "#ff6b6b" : "#43a047") + ";";
      resultDetails.appendChild(resultSummary);
      var resultContent = document.createElement("div");
      resultContent.style.cssText = "padding:8px;font-family:monospace;font-size:11px;color:var(--c-text-2);white-space:pre-wrap;background:var(--c-bg-deep);border-radius:4px;margin-top:4px;max-height:300px;overflow-y:auto;";
      resultContent.textContent = partData.content || partData.data || "";
      resultDetails.appendChild(resultContent);
      return resultDetails;

    case "finish":
      // 用户消息的 finish 已在 isPartRenderable 中过滤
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
      binDiv.textContent = "📎 " + _t("附件: ") + (partData.path || partData.Path || "file") + " (" + (partData.mime_type || partData.MIMEType || "unknown") + ")";
      return binDiv;

    default:
      // 未知类型，显示原始 JSON
      var unknownDiv = document.createElement("div");
      unknownDiv.style.cssText = "font-size:11px;color:var(--c-text-4);";
      unknownDiv.textContent = JSON.stringify(part);
      return unknownDiv;
  }
}

// ===== Todo 列表渲染 =====
// 固定面板位于消息区与输入区之间：有 todos 时常驻显示进度与清单，无 todos 时隐藏。
// 数据源：selectConversation 的会话详情 + session SSE updated 事件（proto.Session 自带 todos）。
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
    var icon = status === "completed" ? "✓" : (status === "in_progress" ? "●" : "○");
    // in_progress 优先显示进行时描述（active_form），更直观
    var text = status === "in_progress" && t.active_form ? t.active_form : (t.content || "");
    var item = document.createElement("div");
    item.className = "todo-item " + status;
    item.innerHTML = '<span class="todo-item-icon">' + icon + '</span><span class="todo-item-text"></span>';
    item.querySelector(".todo-item-text").textContent = text;
    listEl.appendChild(item);
  });
}
