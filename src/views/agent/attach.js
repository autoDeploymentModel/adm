
import { t as _t } from "../../i18n.js";
import { S, invoke } from "./store.js";
import { showError, showInfo } from "./ui.js";
import { friendlyError } from "./error.js";
import { parsePdfPageCount, loadPdfSourceBytes, base64ToBytes, friendlyPdfError } from "./pdf.js";


var ATTACH_MAX_SIZE = 1 * 1024 * 1024;
var ATTACH_MAX_DIMENSION = 2048;








async function addPdfPending(file, path) {
  var name = file && file.name ? file.name : (path ? path.split(/[\\/]/).pop() || path : "document.pdf");
  var realPath = path || (file && typeof file["path"] === "string" && file["path"] ? file["path"] : null);
  var bytes;
  try {
    bytes = await loadPdfSourceBytes({ file: file, path: realPath });
  } catch (e) {
    showError(_t("读取文件失败: ") + name + " (" + friendlyError(e, { inline: true }) + ")");
    return;
  }
  var pages;
  try {
    pages = await parsePdfPageCount(bytes);
  } catch (e) {
    showError(_t("PDF 解析失败: ") + name + " (" + friendlyPdfError(e) + ")");
    return;
  }
  if (!pages) {
    showError(_t("PDF 没有可读取的页面: ") + name);
    return;
  }
  S.pendingFiles.push({
    name: name,
    type: "application/pdf",
    size: file && file.size ? file.size : 0,
    pdf: true,
    pages: pages,
    source: { file: file || null, path: realPath },
  });
  renderAttachPreview();
}



var EXT_MIME = {
  "txt": "text/plain",
  "log": "text/plain",
  "md": "text/markdown",
  "markdown": "text/markdown",
  "json": "application/json",
  "jsonl": "application/jsonl",
  "ndjson": "application/x-ndjson",
  "csv": "text/csv",
  "xml": "text/xml",
  "yaml": "text/yaml",
  "yml": "text/yaml",
  "ini": "text/plain",
  "conf": "text/plain",
  "env": "text/plain",
  "sql": "text/plain",
  "js": "text/javascript",
  "mjs": "text/javascript",
  "ts": "text/plain",
  "py": "text/x-python",
  "go": "text/x-go",
  "rs": "text/x-rust",
  "java": "text/x-java",
  "c": "text/x-c",
  "h": "text/x-c",
  "cpp": "text/x-c++",
  "hpp": "text/x-c++",
  "cs": "text/plain",
  "php": "text/plain",
  "rb": "text/plain",
  "sh": "text/x-sh",
  "bat": "text/plain",
  "ps1": "text/plain",
  "html": "text/html",
  "css": "text/css",
  "scss": "text/x-scss",
  "pdf": "application/pdf",
};

function inferMime(file) {
  if (file.type && file.type !== "application/octet-stream") return file.type;
  var ext = (file.name.split(".").pop() || "").toLowerCase();
  return EXT_MIME[ext] || file.type || "application/octet-stream";
}


function isSupportedFile(file) {
  return isSupportedMime(inferMime(file));
}

export function addPendingFiles(fileList) {
  var files = Array.from(fileList);
  files.forEach(function(file) {
    if (file.size > 20 * 1024 * 1024) {
      showError(_t("文件过大: ") + file.name + _t(" (最大 20MB)"));
      return;
    }

    if ((file.name || "").toLowerCase().endsWith(".pdf") || inferMime(file) === "application/pdf") {
      addPdfPending(file, null);
      return;
    }
    if (!isSupportedFile(file)) {
      showError(_t("该格式无法分析（工具仅支持文本与图片）: ") + file.name);
      return;
    }
    var mime = inferMime(file);
    if (mime && mime.indexOf("image/") === 0) {

      var realPath = (typeof file["path"] === "string" && file["path"]) ? file["path"] : null;
      compressImage(file, realPath).then(function(result) {
        S.pendingFiles.push(result);
        renderAttachPreview();
      }).catch(function() {
        showError(_t("图片处理失败: ") + file.name);
      });
    } else {
      var reader = new FileReader();
      reader.onload = function(e) {
        var dataUrl = String(e.target.result);
        var base64 = dataUrl.split(",")[1] || "";

        var realPath = (typeof file["path"] === "string" && file["path"]) ? file["path"] : null;
        S.pendingFiles.push({
          name: file.name,
          type: mime,
          size: file.size,
          base64: base64,
          dataUrl: dataUrl,
          path: realPath,
        });
        renderAttachPreview();
      };
      reader.readAsDataURL(file);
    }
  });
}

function compressImage(file, keepPath) {
  return new Promise(function(resolve, reject) {
    var reader = new FileReader();
    reader.onload = function(e) {
      var dataUrl = String(e.target.result);
      var img = new Image();
      img.onload = function() {
        var w = img.naturalWidth;
        var h = img.naturalHeight;
        if (w <= ATTACH_MAX_DIMENSION && h <= ATTACH_MAX_DIMENSION && file.size <= ATTACH_MAX_SIZE) {
          var base64 = dataUrl.split(",")[1] || "";
          resolve({ name: file.name, type: file.type, size: file.size, base64: base64, dataUrl: dataUrl, path: keepPath || null });
          return;
        }
        var scale = Math.min(ATTACH_MAX_DIMENSION / w, ATTACH_MAX_DIMENSION / h, 1);
        var tw = Math.round(w * scale);
        var th = Math.round(h * scale);
        var canvas = document.createElement("canvas");
        canvas.width = tw;
        canvas.height = th;
        var ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, tw, th);
        var quality = file.size > ATTACH_MAX_SIZE ? 0.7 : 0.85;
        var compressedDataUrl = canvas.toDataURL(file.type || "image/jpeg", quality);
        var base64 = compressedDataUrl.split(",")[1] || "";
        var compressedSize = Math.round(base64.length * 3 / 4);
        console.log("[agent] 图片压缩: " + file.name + " " + w + "x" + h + " -> " + tw + "x" + th + ", " + (file.size / 1024).toFixed(0) + "KB -> " + (compressedSize / 1024).toFixed(0) + "KB");
        resolve({ name: file.name, type: file.type || "image/jpeg", size: compressedSize, base64: base64, dataUrl: compressedDataUrl, path: keepPath || null });
      };
      img.onerror = function() { reject(new Error(_t("图片加载失败"))); };
      img.src = dataUrl;
    };
    reader.onerror = function() { reject(new Error(_t("文件读取失败"))); };
    reader.readAsDataURL(file);
  });
}

function renderAttachPreview() {
  var container = document.getElementById("agent-attach-preview");
  if (!container) return;
  container.innerHTML = "";
  S.pendingFiles.forEach(function(f, idx) {
    var item = document.createElement("div");
    item.className = "attach-preview-item";
    if (f.type && f.type.indexOf("image/") === 0 && f.dataUrl) {
      var img = document.createElement("img");
      img.src = f.dataUrl;
      item.appendChild(img);
    } else {
      var icon = document.createElement("span");
      icon.className = "attach-file-icon";
      icon.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>';
      item.appendChild(icon);
    }
    var name = document.createElement("span");
    name.className = "attach-name";
    name.textContent = f.pdf ? (f.name + " · " + f.pages + _t(" 页")) : f.name;
    item.appendChild(name);
    var removeBtn = document.createElement("button");
    removeBtn.className = "attach-remove";
    removeBtn.textContent = "✕";
    removeBtn.addEventListener("click", function() {
      S.pendingFiles.splice(idx, 1);
      renderAttachPreview();
    });
    item.appendChild(removeBtn);
    container.appendChild(item);
  });
}

export function clearPendingFiles() {
  S.pendingFiles = [];
  renderAttachPreview();
}




export function parseUriListPaths(uriList) {
  if (!uriList) return [];
  var out = [];
  uriList.split(/\r?\n/).forEach(function(line) {
    line = line.trim();
    if (!line || line.indexOf("#") === 0) return;
    var p = line;
    if (p.indexOf("file://") === 0) {
      p = p.slice(7);
      try { p = decodeURIComponent(p); } catch (_) {}
      if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
    } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(p)) {
      return;
    }
    if (p) out.push(p);
  });
  return out;
}



export function looksLikeFilePath(text) {
  if (!text) return false;
  text = text.trim();
  if (text.indexOf("file://") === 0) return true;

  if (text.indexOf("\n") >= 0 || text.indexOf("\r") >= 0) {

    var lines = text.split(/\r?\n/).map(function(l) { return l.trim(); }).filter(Boolean);
    return lines.length > 1 && lines.every(function(l) { return looksLikeFilePath(l); });
  }


  if (/^[A-Za-z]:[\\/]/.test(text)) {
    var rest = text.slice(2);
    if (rest.indexOf("\\") < 0 && rest.indexOf("/") < 0) {
      return /^[A-Za-z]:[\\/][^\\/]*\.[^\\/]+$/.test(text);
    }
    return true;
  }

  if (/^[\\/]/.test(text)) {
    return text.split(/[\\/]/).filter(Boolean).length >= 2;
  }
  return false;
}


var IMAGE_EXT = { png: 1, jpg: 1, jpeg: 1, gif: 1, webp: 1, bmp: 1, svg: 1, avif: 1 };


async function isDirectoryPath(path) {
  try { return !!(await invoke("is_directory", { path: path })); } catch (_) { return false; }
}


export async function addPastedPaths(paths) {
  for (var i = 0; i < paths.length; i++) {
    var path = paths[i];




    if (await isDirectoryPath(path)) {
      insertPathText(path);
      continue;
    }
    var ext = (path.split(".").pop() || "").toLowerCase();
    var mime = EXT_MIME[ext];

    if (ext === "pdf") {
      await addPdfPending(null, path);
      continue;
    }

    if (!(mime && isSupportedMime(mime)) && !IMAGE_EXT[ext]) {
      showError(_t("该格式无法分析（工具仅支持文本与图片）: ") + path);
      continue;
    }
    var res;
    try {
      res = await invoke("read_attachment_file", { path: path });
    } catch (e) {
      showError(_t("读取文件失败: ") + path + " (" + friendlyError(e, { inline: true }) + ")");
      continue;
    }
    if (!res || !res.base64) {
      showError(_t("读取文件失败: ") + path);
      continue;
    }
    var base64 = res.base64;
    var size = Math.round(base64.length * 3 / 4);
    if (size > 20 * 1024 * 1024) {
      showError(_t("文件过大: ") + (res.name || path) + _t(" (最大 20MB)"));
      continue;
    }
    if (mime && isSupportedMime(mime)) {


      var dataUrl = "data:" + mime + ";base64," + base64;
      S.pendingFiles.push({ name: res.name || path, type: mime, size: size, base64: base64, dataUrl: dataUrl, path: path });
      renderAttachPreview();
    } else if (IMAGE_EXT[ext]) {

      var dataUrl2 = "data:image/" + (ext === "jpg" ? "jpeg" : ext) + ";base64," + base64;
      var blob = null;
      try {
        blob = new Blob([base64ToBytes(base64)], { type: dataUrl2.split(";")[0].slice(5) });
      } catch (_) {
        blob = null;
      }
      if (blob) {
        var f = new File([blob], res.name || path, { type: dataUrl2.split(";")[0].slice(5) });

        compressImage(f, path).then(function(result) {
          S.pendingFiles.push(result);
          renderAttachPreview();
        }).catch(function() {
          showError(_t("图片处理失败: ") + (res.name || path));
        });
      } else {
        S.pendingFiles.push({ name: res.name || path, type: dataUrl2.split(";")[0].slice(5), size: size, base64: base64, dataUrl: dataUrl2, path: path });
        renderAttachPreview();
      }
    } else {
      showError(_t("该格式无法分析（工具仅支持文本与图片）: ") + (res.name || path));
    }
  }
}


function insertPathText(path) {
  var input =  (document.getElementById("agent-input"));
  if (!input) return;
  var cur = input.value;

  if (cur === path || cur.endsWith(path) || cur.indexOf(path + " ") >= 0) {
    input.focus();
    showInfo(_t("该路径已在输入框中: ") + path);
    return;
  }


  var base = path.split(/[\\/]/).filter(Boolean).pop() || "";
  var tailStart = cur.length - base.length;
  if (base && tailStart >= 0 && cur.slice(tailStart).toLowerCase() === base.toLowerCase()) {
    var prevChar = tailStart > 0 ? cur.charAt(tailStart - 1) : "";
    if (!prevChar || /\s|[\\/]/.test(prevChar)) {
      input.value = cur.slice(0, tailStart) + path;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus();
      showInfo(_t("已把文件夹路径插入输入框: ") + path);
      return;
    }
  }
  var sep = cur && !/\s$/.test(cur) ? " " : "";
  input.value = cur + sep + path;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.focus();
  showInfo(_t("已把文件夹路径插入输入框: ") + path);
}


function isSupportedMime(mime) {
  if (!mime) return false;
  if (mime.indexOf("image/") === 0) return true;
  if (mime.indexOf("text/") === 0) return true;
  return ["application/json", "application/jsonl", "application/x-ndjson", "application/ndjson", "application/xml", "application/yaml", "application/x-yaml", "application/javascript"].indexOf(mime) >= 0;
}
