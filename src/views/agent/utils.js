// 纯工具函数（无共享状态依赖）

// 按 id 获取表单元素（input/textarea/select 通用，供 checkJs 类型收窄；运行时等价 getElementById）
/** @param {string} id @returns {HTMLInputElement} */
export function $input(id) {
  return /** @type {HTMLInputElement} */ (document.getElementById(id));
}

// 推理强度归一化：仅接受 low/medium/high，历史版本存过 ""（默认）和 "auto"，统一迁移为 medium
/** @param {string|undefined|null} v @returns {string} */
export function normalizeReasoningEffort(v) {
  return v === "low" || v === "medium" || v === "high" ? v : "medium";
}

// 推理强度下拉的「关闭」档：思考开关与推理强度合并成单个控件后，用它表示不启用模型思考
var REASONING_OFF = "off";

/**
 * 设置状态 → 下拉选中值：thinking_enabled=false 即「关闭」；其余归一化为 low/medium/high
 * （历史配置里的 "" 与 "auto" 一并回落到 medium）。
 * @param {boolean|undefined} enabled @param {string|undefined|null} effort @returns {string}
 */
export function reasoningSettingValue(enabled, effort) {
  return enabled === false ? REASONING_OFF : normalizeReasoningEffort(effort);
}

/**
 * 下拉选中值 → 设置状态：选「关闭」只翻 thinking_enabled 并保留原档位，
 * 这样从「关闭」切回来能恢复用户原来的强度。
 */
/** @param {string} value @param {string|undefined|null} currentEffort @returns {{enabled: boolean, effort: string}} */
export function applyReasoningSetting(value, currentEffort) {
  if (value === REASONING_OFF) {
    return { enabled: false, effort: normalizeReasoningEffort(currentEffort) };
  }
  return { enabled: true, effort: normalizeReasoningEffort(value) };
}

export function getRequestReasoningEffort(enabled, effort) {
  return enabled === false ? "none" : normalizeReasoningEffort(effort);
}

// 生成 UUID (兼容性方案)
export function generateUUID() {
  var d = Date.now();
  var d2 = (typeof performance !== "undefined" && performance.now && (performance.now() * 1000)) || 0;
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function(c) {
    var r = Math.random() * 16;
    if (d > 0) {
      r = (d + r) % 16 | 0;
      d = Math.floor(d / 16);
    } else {
      r = (d2 + r) % 16 | 0;
      d2 = Math.floor(d2 / 16);
    }
    return (c === "x" ? r : (r & 0x3 | 0x8)).toString(16);
  });
}

// 消息区是否已滚到底部（4px 容差，避免亚像素/缩放导致判定不中）
export function isMsgAreaAtBottom(area) {
  return area.scrollHeight - area.scrollTop - area.clientHeight <= 4;
}

// 消息区“完全滚到底部”：area 在底部，且所有展开的轮容器（.msg-round，
// 内部独立滚动）也在底部。轮内向上滑动 area 的 scrollTop 不变，仅靠
// isMsgAreaAtBottom 会误判为“已到底”，导致回到底部圆球不显示、自动跟随误判。
// rounds 可选：调用方刚扫描过展开轮列表时透传，避免同一渲染流程内重复全量 query。
export function isFullyAtBottom(area, rounds) {
  if (area.scrollHeight - area.scrollTop - area.clientHeight > 4) return false;
  var list = rounds || area.querySelectorAll(".msg-round:not(.msg-round-collapsed)");
  for (var i = 0; i < list.length; i++) {
    var r = list[i];
    if (r.scrollHeight - r.scrollTop - r.clientHeight > 4) return false;
  }
  return true;
}

// 从 parts 中提取文本内容（用于临时消息匹配）
export function getTextFromParts(parts) {
  if (!parts || !Array.isArray(parts)) return "";
  var textParts = parts.filter(function(p) { return p.type === "text"; });
  return textParts.map(function(p) { return (p.data && p.data.text) || ""; }).join("");
}

// 从用户消息文本中提取 <system_info> 附件引导块（服务端注入的附件读取引导）。
// 返回 { text: 去除引导块后的正文（首尾空白已清理）, hints: 各引导块全文, names: 解析出的附件文件名 }；
// 无引导块时返回 null。正则要求引导块闭合，避免误伤正文中零散的 "<system_info>" 字样。
export function splitSystemInfo(text) {
  if (!text || text.indexOf("<system_info>") === -1) return null;
  var hints = [];
  var rest = text.replace(/<system_info>([\s\S]*?)<\/system_info>/g, function(_, inner) {
    if (inner != null) hints.push(inner);
    return "";
  });
  if (hints.length === 0) return null;
  var names = [];
  hints.forEach(function(h) {
    var re = /附件 '([^']+)'/g;
    var m;
    while ((m = re.exec(h))) names.push(m[1]);
  });
  return { text: rest.trim(), hints: hints, names: names };
}

// 去除文本中的 <system_info> 引导块（用于临时消息与服务端消息的内容匹配）
export function stripSystemInfoText(text) {
  var info = splitSystemInfo(text);
  return info ? info.text : text;
}

// 与 src-tauri agent.rs 的 slugify_model_id 保持一致：转小写，
// 空格/下划线/连字符→'-'，保留点号，其它字符忽略，去尾部 '-'/'.'
export function slugifyModelId(name) {
  var out = "";
  var prevDash = false;
  for (var i = 0; i < name.length; i++) {
    var c = name[i];
    if (/[a-zA-Z0-9.]/.test(c)) {
      out += c.toLowerCase();
      prevDash = false;
    } else if (/[\s\-_]/.test(c)) {
      if (out && !prevDash) { out += "-"; prevDash = true; }
    }
  }
  out = out.replace(/[-.]+$/, "");
  return out || "model";
}

// 与 src-tauri agent.rs 的 slugify_provider_key 保持一致：只保留 ASCII 字母数字并转小写。
// providers 的 JSON 键由「模型名称」派生（添加时计算一次，之后改名不变），因此两个
// slug 后相同的名称会指向同一个键、互相覆盖。
export function slugifyProviderKey(name) {
  var out = String(name || "").replace(/[^0-9a-zA-Z]/g, "").toLowerCase();
  return out || "cloud";
}

export function formatTokens(n) {
  if (n >= 1000000) return (n / 1000000).toFixed(1) + "M";
  if (n >= 1000) return (n / 1000).toFixed(1) + "K";
  return String(n || 0);
}

// 服务端 ModelInfo 的上下文窗口已统一词表为 ctx_size；context_window 只在"从
// 旧版 admAgent.json 读入、旧键仍在内存里"的模型上出现（内置 adm-models 由
// displayModelFor 在内存构造，只有 ctx_size）。只认旧键会让内置模型窗口读成 0，
// 模型下拉不显示窗口、顶部用量沿用上一个模型的 max —— 必须新键优先、旧键兜底。
/** @param {any} m @returns {number} */
export function modelContextWindow(m) {
  if (!m) return 0;
  return Number(m.ctx_size || m.context_window || 0) || 0;
}

export function parseContextSize(s) {
  s = s.trim().toUpperCase();
  if (!s) return 0;
  if (s.endsWith("M")) return Math.round(parseFloat(s) * 1000000);
  if (s.endsWith("K")) return Math.round(parseFloat(s) * 1000);
  return parseInt(s) || 0;
}

// ===== 辅助函数 =====
export function escapeHtml(s) {
  if (!s) return "";
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function formatTime(t) {
  if (!t) return "";
  try {
    // t 可能是 Unix 时间戳（数字/数字字符串）或 ISO 字符串
    var d;
    if (typeof t === "number" || /^\d+$/.test(t)) {
      d = new Date(parseInt(t, 10) * 1000);
    } else {
      d = new Date(t);
    }
    if (isNaN(d.getTime())) return "";
    return d.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  } catch (_) { return ""; }
}

export function autoResize(textarea) {
  textarea.style.height = "auto";
  textarea.style.height = Math.min(textarea.scrollHeight, 200) + "px";
}

export function generateRunId() {
  return "run-" + Date.now() + "-" + Math.random().toString(36).substr(2, 9);
}

// ===== Markdown 渲染 =====
// 会话正文统一走这一份渲染器（用户 / 助手 / 推理），流式与非流式共用：
// 标题、有序 / 无序 / 嵌套 / 任务列表、引用、分割线、表格、围栏代码、行内代码、
// 加粗、斜体、删除线、链接。HTML 一律转义后再拼接，链接只放行 http(s)。
// 围栏代码块整段抽取后再渲染，代码里的 **、-、# 等不再被当成 Markdown（旧实现会改写代码）。
// 渲染结果按原文缓存：同一文本在流式节流、消息节点重建等场景会重复渲染。
// Map 保持插入序，超限淘汰最早的；超长文本不缓存，避免大字符串常驻内存。
var MD_CACHE_MAX_ENTRIES = 100;
var MD_CACHE_MAX_TEXT = 20000;
var mdCache = new Map();
export function renderMarkdown(text) {
  if (!text) return "";
  if (text.length > MD_CACHE_MAX_TEXT) return renderMarkdownUncached(text);
  var hit = mdCache.get(text);
  if (hit !== undefined) return hit;
  var html = renderMarkdownUncached(text);
  mdCache.set(text, html);
  if (mdCache.size > MD_CACHE_MAX_ENTRIES) {
    mdCache.delete(mdCache.keys().next().value);
  }
  return html;
}

var MD_CODE_STYLE = "background:var(--c-bg-deep);border:1px solid var(--c-border);border-radius:6px;padding:10px;margin:8px 0;overflow-x:auto;font-size:12px;";
var MD_INLINE_CODE_STYLE = "background:var(--c-bg-deep);padding:2px 6px;border-radius:3px;font-size:12px;";
var MD_LINK_STYLE = "color:var(--c-accent);text-decoration:none;";
var MD_QUOTE_STYLE = "border-left:3px solid var(--c-border);margin:6px 0;padding:2px 0 2px 10px;color:var(--c-text-2);";
var MD_LIST_STYLE = "margin:6px 0;padding-left:22px;";
// 引用块递归深度上限：超过后剩余 > 按字面文本输出，避免构造深层 > 触发栈溢出
var MD_MAX_QUOTE_DEPTH = 6;

function renderMarkdownUncached(text) {
  return renderBlocks(String(text || "").replace(/\r\n?/g, "\n").split("\n"));
}

// 转义后的文本还原实体，仅供链接 / 图片取 URL 时判断协议
function unescapeHtmlEntities(s) {
  return String(s).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
}

// 行内语法：先抽出反斜杠转义、代码 span 以及链接 / 图片 / 自动链接生成的 HTML
// （这些不参与强调替换，否则 href / target 里的 _ 会被当成斜体），
// 再统一转义剩余文本并处理强调。强调标记的 opener 后 / closer 前不能是空白，
// 避免把 a * b * c 当成斜体。
function renderInline(src) {
  var codeSpans = [];
  var escapedChars = [];
  var htmlSpans = [];
  var s = String(src == null ? "" : src);
  s = s.replace(/\\([\\`*_{}\[\]()#+\-.!>~|])/g, function(_, ch) {
    escapedChars.push(ch);
    return "\u0004" + (escapedChars.length - 1) + "\u0005";
  });
  s = s.replace(/(`+)([^`]+?)\1/g, function(_, _ticks, code) {
    codeSpans.push('<code style="' + MD_INLINE_CODE_STYLE + '">' + escapeHtml(code) + "</code>");
    return "\u0002" + (codeSpans.length - 1) + "\u0003";
  });
  s = escapeHtml(s);
  function stash(html) {
    htmlSpans.push(html);
    return "\u0006" + (htmlSpans.length - 1) + "\u0007";
  }
  // 图片 ![alt](url)：仅放行 http(s)；URL 允许一层成对括号（javascript:alert(1) 也算完整 URL）
  s = s.replace(/!\[([^\]]*)\]\(((?:[^()\s]|\([^()\s]*\))+)(?:\s+&quot;[^&]*&quot;)?\)/g, function(_, alt, url) {
    var href = unescapeHtmlEntities(url);
    if (!/^https?:\/\//i.test(href)) return alt;
    return stash('<img src="' + escapeHtml(href) + '" alt="' + alt + '" style="max-width:300px;border-radius:8px;margin-top:4px;">');
  });
  // 链接 [text](url)：仅放行 http(s)，阻断 javascript:/data: 等危险协议
  s = s.replace(/\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)(?:\s+&quot;[^&]*&quot;)?\)/g, function(_, label, url) {
    var href = unescapeHtmlEntities(url);
    if (!/^https?:\/\//i.test(href)) return label;
    return stash('<a href="' + escapeHtml(href) + '" style="' + MD_LINK_STYLE + '" target="_blank" rel="noopener noreferrer">' + renderEmphasis(label) + "</a>");
  });
  // 自动链接 <https://...>（转义后为 &lt;...&gt;）
  s = s.replace(/&lt;(https?:\/\/[^\s&]+)&gt;/g, function(_, url) {
    var href = unescapeHtmlEntities(url);
    return stash('<a href="' + escapeHtml(href) + '" style="' + MD_LINK_STYLE + '" target="_blank" rel="noopener noreferrer">' + url + "</a>");
  });
  s = renderEmphasis(s);
  // 还原链接 / 图片 → 反斜杠转义 → 行内代码
  s = s.replace(/\u0006(\d+)\u0007/g, function(_, idx) { return htmlSpans[Number(idx)] || ""; });
  s = s.replace(/\u0004(\d+)\u0005/g, function(_, idx) { return escapeHtml(escapedChars[Number(idx)] || ""); });
  s = s.replace(/\u0002(\d+)\u0003/g, function(_, idx) { return codeSpans[Number(idx)] || ""; });
  return s;
}

// 强调语法（删除线 / 加粗 / 斜体），输入必须是已转义、且链接与代码已占位的文本
function renderEmphasis(s) {
  s = s.replace(/~~([^~\n]*?[^~\s\n])~~/g, "<del>$1</del>");
  s = s.replace(/(^|[^*])\*\*([^\s*](?:[^*\n]|\*(?!\*))*?)\*\*/g, "$1<strong>$2</strong>");
  s = s.replace(/(^|[^\w])__([^_\s\n](?:[^_\n]*[^_\s\n])?)__/g, "$1<strong>$2</strong>");
  s = s.replace(/(^|[^*])\*([^*\s\n](?:[^*\n]*[^*\s\n])?)\*/g, "$1<em>$2</em>");
  s = s.replace(/(^|[^\w])_([^_\s\n](?:[^_\n]*[^_\s\n])?)_(?=[^\w]|$)/g, "$1<em>$2</em>");
  return s;
}

function renderHeading(level, text) {
  var sizes = [0, 19, 17, 15, 14, 13, 12];
  var size = sizes[level] || 14;
  return "<h" + level + ' style="margin:14px 0 8px;font-size:' + size + 'px;">' + renderInline(text) + "</h" + level + ">";
}

// 块级解析：逐行识别围栏代码 / 标题 / 分割线 / 引用 / 表格 / 列表，其余按段落行处理。
// 段落行之间显式补 <br> 保留聊天式换行（.msg 也是 pre-wrap，不能依赖源码换行）。
// depth 仅用于引用块的嵌套计数（见 MD_MAX_QUOTE_DEPTH）。
function renderBlocks(lines, depth) {
  depth = depth || 0;
  var out = [];
  var i = 0;
  while (i < lines.length) {
    var line = lines[i];
    if (/^\s*$/.test(line)) {
      if (i < lines.length - 1) out.push("<br>");
      i++;
      continue;
    }

    // 围栏代码块 ``` / ~~~（未闭合时吞到文末，兼容流式输出的中间态）
    var fence = /^ {0,3}(`{3,}|~{3,})[ \t]*(.*)$/.exec(line);
    if (fence && !(fence[1].charAt(0) === "`" && fence[2].indexOf("`") >= 0)) {
      var marker = fence[1];
      var closeRe = new RegExp("^ {0,3}" + marker.charAt(0) + "{" + marker.length + ",}[ \\t]*$");
      var code = [];
      i++;
      while (i < lines.length && !closeRe.test(lines[i])) { code.push(lines[i]); i++; }
      if (i < lines.length) i++;
      out.push('<pre style="' + MD_CODE_STYLE + '"><code>' + escapeHtml(code.join("\n")) + "</code></pre>");
      continue;
    }

    // ATX 标题：闭合 # 必须与正文之间有空白（`# C#` 的 # 是内容，不能吞掉）
    var h = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+[ \t]*)?$/.exec(line);
    if (h) {
      out.push(renderHeading(h[1].length, h[2]));
      i++;
      continue;
    }

    // 分割线
    if (/^ {0,3}(?:\*[ \t]*){3,}$/.test(line) || /^ {0,3}(?:-[ \t]*){3,}$/.test(line) || /^ {0,3}(?:_[ \t]*){3,}$/.test(line)) {
      out.push('<hr style="border:none;border-top:1px solid var(--c-border);margin:10px 0;">');
      i++;
      continue;
    }

    // 引用块：去掉 > 前缀后递归解析，支持内部列表 / 代码等嵌套；
    // 超过深度上限后剩余 > 按字面文本输出（不再递归），避免深层 > 触发栈溢出
    if (/^ {0,3}>/.test(line)) {
      var quote = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i])) {
        quote.push(lines[i].replace(/^ {0,3}>[ \t]?/, ""));
        i++;
      }
      var quoteHtml = depth >= MD_MAX_QUOTE_DEPTH
        ? quote.map(function(q) { return renderInline(q); }).join("<br>")
        : renderBlocks(quote, depth + 1);
      out.push('<blockquote style="' + MD_QUOTE_STYLE + '">' + quoteHtml + "</blockquote>");
      continue;
    }

    // GFM 表格：表头行 + 分隔行，后续含 | 的连续行视为数据行
    if (line.indexOf("|") !== -1 && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      var head = tableCells(line);
      var sep = tableCells(lines[i + 1]);
      var rows = [];
      var j = i + 2;
      while (j < lines.length && lines[j].trim() && lines[j].indexOf("|") !== -1 &&
             !/^ {0,3}(`{3,}|~{3,})/.test(lines[j])) {
        rows.push(tableCells(lines[j]));
        j++;
      }
      out.push(renderTableHtml(head, sep, rows));
      i = j;
      continue;
    }

    // 列表：连续列表行整体处理，按缩进嵌套
    if (/^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\S/.test(line)) {
      var list = renderList(lines, i);
      out.push(list.html);
      i = list.next;
      continue;
    }

    out.push(renderInline(line) + (i < lines.length - 1 ? "<br>" : ""));
    i++;
  }
  return out.join("");
}

// 列表渲染：同一缩进层级共用一个 ul/ol，缩进更深即嵌套进上一个 li；
// 有序 / 无序混排或回到更浅层级时逐层闭合。任务列表 [ ] / [x] 渲染为只读勾选框。
function renderList(lines, start) {
  var items = [];
  var i = start;
  while (i < lines.length) {
    var m = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/.exec(lines[i]);
    if (!m) break;
    items.push({
      indent: m[1].replace(/\t/g, "    ").length,
      ordered: /^\d/.test(m[2]),
      num: /^\d/.test(m[2]) ? parseInt(m[2], 10) : 1,
      text: m[3]
    });
    i++;
  }
  var html = "";
  var stack = []; // 每层 { indent, tag }
  for (var k = 0; k < items.length; k++) {
    var it = items[k];
    var tag = it.ordered ? "ol" : "ul";
    while (stack.length && (it.indent < stack[stack.length - 1].indent ||
        (it.indent === stack[stack.length - 1].indent && stack[stack.length - 1].tag !== tag))) {
      html += "</li></" + stack.pop().tag + ">";
    }
    var startAttr = it.ordered && it.num !== 1 ? ' start="' + it.num + '"' : "";
    if (!stack.length || it.indent > stack[stack.length - 1].indent) {
      html += "<" + tag + ' style="' + MD_LIST_STYLE + '"' + startAttr + ">";
      stack.push({ indent: it.indent, tag: tag });
    } else {
      html += "</li>";
    }
    var task = /^\[([ xX])\][ \t]+/.exec(it.text);
    if (task) {
      html += '<li style="list-style:none;">' +
        '<input type="checkbox" disabled' + (task[1].toLowerCase() === "x" ? " checked" : "") +
        ' style="margin-right:6px;vertical-align:middle;">' +
        renderInline(it.text.slice(task[0].length));
    } else {
      html += "<li>" + renderInline(it.text);
    }
  }
  while (stack.length) html += "</li></" + stack.pop().tag + ">";
  return { html: html, next: i };
}

// 表格渲染：沿用 template.js 的 .agent-tbl 样式；对齐由分隔行首 / 尾 : 决定
function renderTableHtml(head, sep, rows) {
  function alignOf(idx) {
    var a = sep[idx] || "";
    var left = a.charAt(0) === ":";
    var right = a.charAt(a.length - 1) === ":";
    if (left && right) return "center";
    if (right) return "right";
    if (left) return "left";
    return "";
  }
  function cellStyle(idx) {
    var al = alignOf(idx);
    return al ? ' style="text-align:' + al + ';"' : "";
  }
  var html = '<div class="agent-tbl-wrap"><table class="agent-tbl"><thead><tr>' +
    head.map(function(c, idx) { return "<th" + cellStyle(idx) + ">" + renderInline(c) + "</th>"; }).join("") +
    "</tr></thead>";
  if (rows.length) {
    html += "<tbody>" + rows.map(function(r) {
      return "<tr>" + r.map(function(c, idx) { return "<td" + cellStyle(idx) + ">" + renderInline(c) + "</td>"; }).join("") + "</tr>";
    }).join("") + "</tbody>";
  }
  return html + "</table></div>";
}

// 表格单元格拆分：剥掉首尾管道后按 | 切分，逐格去除两侧空白；
// \| 为转义管道（如命令 a|b 或正则），切分前占位保护、切分后还原为字面 |
/** @param {string} row @returns {string[]} */
function tableCells(row) {
  var r = row.trim();
  if (r.charAt(0) === "|") r = r.slice(1);
  if (r.charAt(r.length - 1) === "|") r = r.slice(0, -1);
  r = r.replace(/\\\|/g, "\u0000");
  return r.split("|").map(function(x) { return x.trim().replace(/\u0000/g, "|"); });
}

// 分隔行判定：按单元格切开后每格都是 :?-+:?；必须含 |，避免把普通 --- 当表格
/** @param {string} line @returns {boolean} */
function isTableSeparator(line) {
  if (line.indexOf("|") === -1) return false;
  var cells = tableCells(line);
  if (!cells.length) return false;
  for (var i = 0; i < cells.length; i++) {
    if (!/^:?-+:?$/.test(cells[i])) return false;
  }
  return true;
}
