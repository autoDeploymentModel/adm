








import { t as _t, getLanguage } from "../../i18n.js";
import { invoke } from "./store.js";

var PDFJS_API_URL = "../../vendor/pdfjs/pdf.min.mjs";
var PDFJS_WORKER_URL = new URL("../../vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;
var PDFJS_CMAPS_URL = new URL("../../vendor/pdfjs/cmaps/", import.meta.url).href;
var PDFJS_FONTS_URL = new URL("../../vendor/pdfjs/standard_fonts/", import.meta.url).href;


var PDF_MAX_DIMENSION = 2048;
var PDF_MAX_SCALE = 3;
var PDF_JPEG_QUALITY = 0.85;


var pdfjsLib = null;


function loadPdfJs() {
  if (pdfjsLib) return Promise.resolve(pdfjsLib);
  var url = PDFJS_API_URL;
  return import(url).then(function(mod) {
    mod.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
    pdfjsLib = mod;
    return mod;
  });
}


function openPdf(pdfjs, bytes) {
  return pdfjs.getDocument({
    data: bytes,
    cMapUrl: PDFJS_CMAPS_URL,
    cMapPacked: true,
    standardFontDataUrl: PDFJS_FONTS_URL,
  });
}






export async function parsePdfPageCount(bytes) {
  var pdfjs = await loadPdfJs();
  var loadingTask = openPdf(pdfjs, bytes);
  try {
    var doc = await loadingTask.promise;
    return doc.numPages || 0;
  } finally {
    try { await loadingTask.destroy(); } catch (_) {}
  }
}






function readFileBytes(file) {
  return new Promise(function(resolve, reject) {
    var reader = new FileReader();
    reader.onload = function(e) {
      var result = e.target.result;
      resolve(result instanceof ArrayBuffer ? new Uint8Array(result) : new Uint8Array(0));
    };
    reader.onerror = function() { reject(new Error(_t("文件读取失败"))); };
    reader.readAsArrayBuffer(file);
  });
}


export function base64ToBytes(b64) {
  var bin = atob(b64);
  var u8 = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8;
}







export async function loadPdfSourceBytes(source) {
  if (source && source.file) return readFileBytes(source.file);
  if (source && source.path) {
    var res = await invoke("read_attachment_file", { path: source.path });
    if (!res || !res.base64) throw new Error(_t("文件读取失败"));
    return base64ToBytes(res.base64);
  }
  throw new Error(_t("PDF 源文件不可用"));
}












export async function renderPdfPageRange(name, bytes, firstPage, lastPage, opts) {
  var pdfjs = await loadPdfJs();
  var loadingTask = openPdf(pdfjs, bytes);
  var from = Math.max(1, firstPage | 0);
  var items = [];
  var failed = 0;
  var firstError = null;
  var totalPages = 0;
  var to = from - 1;
  try {
    var doc = await loadingTask.promise;
    totalPages = doc.numPages || 0;
    to = Math.min(lastPage | 0, totalPages);
    for (var i = from; i <= to; i++) {
      try {
        var item = await renderPageToImage(doc, i, name);
        items.push(item);
        if (opts && opts.onPage) opts.onPage(item, i);
      } catch (e) {

        failed++;
        if (!firstError) firstError = e;
        console.warn("[agent] PDF 第 " + i + " 页渲染失败:", e);
      }
    }
    if (items.length === 0 && firstError) throw firstError;
    return { totalPages: totalPages, firstPage: from, lastPage: Math.max(to, from - 1), items: items, failed: failed };
  } finally {
    try { await loadingTask.destroy(); } catch (_) {}
  }
}


async function renderPageToImage(doc, pageNumber, pdfName) {
  var page = await doc.getPage(pageNumber);
  var base = page.getViewport({ scale: 1 });
  var scale = Math.min(PDF_MAX_SCALE, PDF_MAX_DIMENSION / Math.max(base.width, base.height));
  if (!(scale > 0)) scale = 1;
  var viewport = page.getViewport({ scale: scale });
  var canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  var ctx = canvas.getContext("2d");
  if (!ctx) throw new Error(_t("画布初始化失败"));

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas: canvas, canvasContext: ctx, viewport: viewport }).promise;
  page.cleanup();
  var dataUrl = canvas.toDataURL("image/jpeg", PDF_JPEG_QUALITY);

  canvas.width = 0;
  canvas.height = 0;
  var base64 = dataUrl.split(",")[1] || "";
  return {
    name: pdfName + " 第" + pageNumber + "页.jpg",
    type: "image/jpeg",
    size: Math.round(base64.length * 3 / 4),
    base64: base64,
    dataUrl: dataUrl,
    path: null,
  };
}


export function friendlyPdfError(e) {
  var errName = e && e.name;
  if (errName === "PasswordException") return _t("PDF 已加密，需要密码");
  if (errName === "InvalidPDFException") return _t("不是有效的 PDF 文件");
  if (errName === "ResponseException") return _t("PDF 内容读取失败");
  if (errName === "AbortException") return _t("PDF 转换已中断");
  var raw = (e && e.message) || String(e || "");
  if (raw) console.warn("[agent] PDF 转换错误详情:", raw);

  if (/dynamically imported module|module script failed|importing a module/i.test(raw)) {
    return _t("PDF 组件加载失败，请重试或重新安装");
  }

  var base = _t("PDF 处理失败");
  return getLanguage() === "zh" ? base : base + ": " + raw;
}
