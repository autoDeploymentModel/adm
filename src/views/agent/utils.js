



import { t as _t } from "../../i18n.js";

export function $input(id) {
  return  (document.getElementById(id));
}



export function normalizeReasoningEffort(v) {
  return v === "low" || v === "medium" || v === "high" ? v : "medium";
}


var REASONING_OFF = "off";






export function reasoningSettingValue(enabled, effort) {
  return enabled === false ? REASONING_OFF : normalizeReasoningEffort(effort);
}






export function applyReasoningSetting(value, currentEffort) {
  if (value === REASONING_OFF) {
    return { enabled: false, effort: normalizeReasoningEffort(currentEffort) };
  }
  return { enabled: true, effort: normalizeReasoningEffort(value) };
}

export function getRequestReasoningEffort(enabled, effort) {
  return enabled === false ? "none" : normalizeReasoningEffort(effort);
}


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


export function isMsgAreaAtBottom(area) {
  return area.scrollHeight - area.scrollTop - area.clientHeight <= 4;
}





export function isFullyAtBottom(area, rounds) {
  if (area.scrollHeight - area.scrollTop - area.clientHeight > 4) return false;
  var list = rounds || area.querySelectorAll(".msg-round:not(.msg-round-collapsed)");
  for (var i = 0; i < list.length; i++) {
    var r = list[i];
    if (r.scrollHeight - r.scrollTop - r.clientHeight > 4) return false;
  }
  return true;
}


export function getTextFromParts(parts) {
  if (!parts || !Array.isArray(parts)) return "";
  var textParts = parts.filter(function(p) { return p.type === "text"; });
  return textParts.map(function(p) { return (p.data && p.data.text) || ""; }).join("");
}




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


export function stripSystemInfoText(text) {
  var info = splitSystemInfo(text);
  return info ? info.text : text;
}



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




export function slugifyProviderKey(name) {
  var out = String(name || "").replace(/[^0-9a-zA-Z]/g, "").toLowerCase();
  return out || "cloud";
}

export const MIN_CONTEXT_WINDOW = 128000;

export function formatTokens(n) {
  if (n >= 1000000) return (n / 1000000).toFixed(1) + "M";
  if (n >= 1000) return (n / 1000).toFixed(1) + "K";
  return String(n || 0);
}

export function formatDuration(sec) {
  var s = Math.max(0, Math.round(Number(sec) || 0));
  var parts;
  if (s < 60) {
    parts = [[s, "秒"]];
  } else if (s < 3600) {
    parts = [[Math.floor(s / 60), "分"], [s % 60, "秒"]];
  } else if (s < 86400) {
    parts = [[Math.floor(s / 3600), "小时"], [Math.floor((s % 3600) / 60), "分"]];
  } else {
    parts = [[Math.floor(s / 86400), "天"], [Math.floor((s % 86400) / 3600), "小时"]];
  }
  return parts.map(function(p) { return p[0] + " " + _t(p[1]); }).join(" ");
}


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


export function escapeHtml(s) {
  if (s == null) return "";
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export function formatBytes(bytes) {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + sizes[i];
}

export function sleep(ms) {
  return new Promise(function(resolve) { setTimeout(resolve, ms); });
}

export function formatTime(t) {
  if (!t) return "";
  try {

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

var MD_MAX_QUOTE_DEPTH = 6;

function renderMarkdownUncached(text) {
  return renderBlocks(String(text || "").replace(/\r\n?/g, "\n").split("\n"));
}


function unescapeHtmlEntities(s) {
  return String(s).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
}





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

  s = s.replace(/!\[([^\]]*)\]\(((?:[^()\s]|\([^()\s]*\))+)(?:\s+&quot;[^&]*&quot;)?\)/g, function(_, alt, url) {
    var href = unescapeHtmlEntities(url);
    if (!/^https?:\/\//i.test(href)) return alt;
    return stash('<img src="' + escapeHtml(href) + '" alt="' + alt + '" style="max-width:300px;border-radius:8px;margin-top:4px;">');
  });

  s = s.replace(/\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)(?:\s+&quot;[^&]*&quot;)?\)/g, function(_, label, url) {
    var href = unescapeHtmlEntities(url);
    if (!/^https?:\/\//i.test(href)) return label;
    return stash('<a href="' + escapeHtml(href) + '" style="' + MD_LINK_STYLE + '" target="_blank" rel="noopener noreferrer">' + renderEmphasis(label) + "</a>");
  });

  s = s.replace(/&lt;(https?:\/\/[^\s&]+)&gt;/g, function(_, url) {
    var href = unescapeHtmlEntities(url);
    return stash('<a href="' + escapeHtml(href) + '" style="' + MD_LINK_STYLE + '" target="_blank" rel="noopener noreferrer">' + url + "</a>");
  });
  s = renderEmphasis(s);

  s = s.replace(/\u0006(\d+)\u0007/g, function(_, idx) { return htmlSpans[Number(idx)] || ""; });
  s = s.replace(/\u0004(\d+)\u0005/g, function(_, idx) { return escapeHtml(escapedChars[Number(idx)] || ""); });
  s = s.replace(/\u0002(\d+)\u0003/g, function(_, idx) { return codeSpans[Number(idx)] || ""; });
  return s;
}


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


    var h = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+[ \t]*)?$/.exec(line);
    if (h) {
      out.push(renderHeading(h[1].length, h[2]));
      i++;
      continue;
    }


    if (/^ {0,3}(?:\*[ \t]*){3,}$/.test(line) || /^ {0,3}(?:-[ \t]*){3,}$/.test(line) || /^ {0,3}(?:_[ \t]*){3,}$/.test(line)) {
      out.push('<hr style="border:none;border-top:1px solid var(--c-border);margin:10px 0;">');
      i++;
      continue;
    }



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
  var stack = [];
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




function tableCells(row) {
  var r = row.trim();
  if (r.charAt(0) === "|") r = r.slice(1);
  if (r.charAt(r.length - 1) === "|") r = r.slice(0, -1);
  r = r.replace(/\\\|/g, "\u0000");
  return r.split("|").map(function(x) { return x.trim().replace(/\u0000/g, "|"); });
}



function isTableSeparator(line) {
  if (line.indexOf("|") === -1) return false;
  var cells = tableCells(line);
  if (!cells.length) return false;
  for (var i = 0; i < cells.length; i++) {
    if (!/^:?-+:?$/.test(cells[i])) return false;
  }
  return true;
}
