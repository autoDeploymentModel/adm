









import { t as _t, tV } from "../../i18n.js";
import { S, store } from "./store.js";
import { api } from "./api.js";
import { showChoice, showError, showInfo, showNotice, showWarning } from "./ui.js";
import { friendlyError } from "./error.js";
import { loadPdfSourceBytes, renderPdfPageRange, friendlyPdfError } from "./pdf.js";


export var PDF_BATCH_VISION = 10;
export var PDF_BATCH_TEXT = 5;

export var PDF_CONFIRM_PAGES = 50;

export var PDF_MAX_BATCHES = 100;







var sendBatchMessage = null;

export function initPdfBatching(sendFn) {
  sendBatchMessage = sendFn;
}

var state = {




  plans: [],
  sessionId: "",
  workspaceId: "",
  pumping: false,


  expectedRunId: null,

  noticeEl: null,
};


function modelSupportsImages() {
  var m = S.agentInfo && S.agentInfo.model;
  return !!(m && m.supports_images === true);
}


export function getPdfBatchSize(otherImageCount) {
  var base = modelSupportsImages() ? PDF_BATCH_VISION : PDF_BATCH_TEXT;
  return Math.max(1, base - (otherImageCount || 0));
}


export function splitPdfItems(items) {
  var pdfs = [];
  var others = [];
  (items || []).forEach(function(f) {
    if (f && f.pdf === true) pdfs.push(f);
    else others.push(f);
  });
  return { pdfs: pdfs, others: others };
}


export function buildPlans(pdfItems, otherImageCount) {
  var batchSize = getPdfBatchSize(otherImageCount);
  return (pdfItems || []).map(function(it) {
    return {
      name: it.name,
      source: it.source || { file: null, path: null },
      totalPages: it.pages || 0,
      nextPage: 1,
      batchSize: batchSize,
    };
  });
}


export function countPlans(plans) {
  var totalPages = 0;
  var batches = 0;
  (plans || []).forEach(function(p) {
    totalPages += p.totalPages || 0;
    batches += Math.max(1, Math.ceil((p.totalPages || 0) / (p.batchSize || PDF_BATCH_TEXT)));
  });
  return { totalPages: totalPages, batches: batches };
}





export function confirmLargePlans(plans) {
  var c = countPlans(plans);
  if (c.totalPages <= PDF_CONFIRM_PAGES) return Promise.resolve(true);
  if (c.batches > PDF_MAX_BATCHES) {
    showError(tV("PDF 页数过多（共 {total} 页 / {batches} 批，超过 {max} 批上限），请拆分文件后再发送", {
      total: c.totalPages, batches: c.batches, max: PDF_MAX_BATCHES,
    }));
    return Promise.resolve(false);
  }
  return new Promise(function(resolve) {
    showChoice({
      title: _t("分批发送 PDF"),
      message: tV("共 {n} 份 PDF / {total} 页，将分 {batches} 批自动发送（每批最多 {size} 页）。是否继续？", {
        n: (plans || []).length, total: c.totalPages, batches: c.batches,
        size: (plans && plans[0] && plans[0].batchSize) || PDF_BATCH_TEXT,
      }),
      okText: _t("继续发送"),
      cancelText: _t("取消"),
      onOk: function() { resolve(true); },
      onCancel: function() { resolve(false); },
    });
  });
}





export async function renderPlanBatch(plan) {
  var bytes = await loadPdfSourceBytes(plan.source);
  var last = plan.totalPages > 0
    ? Math.min(plan.nextPage + plan.batchSize - 1, plan.totalPages)
    : plan.nextPage + plan.batchSize - 1;
  var res = await renderPdfPageRange(plan.name, bytes, plan.nextPage, last);
  if (res.totalPages > 0) plan.totalPages = res.totalPages;
  if (res.items.length > 0) plan.nextPage = res.lastPage + 1;
  return res;
}









export function registerPlans(plans, sessionId, workspaceId, firstRunId) {
  if (!plans || plans.length === 0) return;
  if (state.plans.length > 0 && state.sessionId === sessionId) {
    state.plans = state.plans.concat(plans);
  } else {
    state.plans = plans.slice();
  }
  state.sessionId = sessionId;
  state.workspaceId = workspaceId;

  if (!state.expectedRunId) state.expectedRunId = firstRunId || null;
  renderNotice();
}








export function onRunComplete(sessionId, kind, runId, tookOverQueued) {
  if (state.plans.length === 0) return;
  if (!sessionId || sessionId !== state.sessionId) return;

  if (state.expectedRunId && runId && runId !== state.expectedRunId) return;
  state.expectedRunId = null;
  if (tookOverQueued) return;
  if (kind !== "ok") {
    var why = kind === "cancelled" ? _t("本轮已取消，PDF 剩余批次已停止")
      : kind === "step_cap" ? _t("本轮步数触顶，PDF 剩余批次已停止")
        : kind === "no_progress_guard" ? _t("本轮因连续无写暂停，PDF 剩余批次已停止")
          : kind === "repetition_guard" ? _t("本轮因重复操作暂停，PDF 剩余批次已停止")
            : kind === "job_wait_guard" ? _t("本轮因等待后台任务超限暂停，PDF 剩余批次已停止")
              : _t("本轮出错，PDF 剩余批次已停止");
    abort(why);
    return;
  }
  if (S.currentConvId !== state.sessionId) {
    abort(_t("已切换会话，PDF 剩余批次已停止"));
    return;
  }
  pumpNext();
}


function nextPlanWithPages() {
  for (var i = 0; i < state.plans.length; i++) {
    var p = state.plans[i];
    if (!(p.totalPages > 0) || p.nextPage <= p.totalPages) return p;
  }
  return null;
}


function targetStillActive() {
  if (S.currentConvId !== state.sessionId) return false;
  if (state.workspaceId && S.serverInfo && S.serverInfo.workspace_id && S.serverInfo.workspace_id !== state.workspaceId) return false;
  return true;
}


async function pumpNext() {
  if (state.pumping) return;
  state.pumping = true;
  try {
    if (!targetStillActive()) {
      abort(_t("已切换会话，PDF 剩余批次已停止"));
      return;
    }
    var plan = nextPlanWithPages();
    if (!plan) {
      finish();
      return;
    }
    var res;
    try {
      res = await renderPlanBatch(plan);
    } catch (e) {
      abort(_t("PDF 批次转换失败，剩余批次已停止: ") + plan.name + " (" + friendlyPdfError(e) + ")");
      return;
    }
    if (state.plans.length === 0) return;

    if (!targetStillActive()) {
      abort(_t("已切换会话，PDF 剩余批次已停止"));
      return;
    }
    if (res.items.length === 0) {
      abort(_t("PDF 批次转换失败，剩余批次已停止: ") + plan.name);
      return;
    }
    if (res.failed > 0) {
      showWarning(tV("PDF《{name}》第 {a}-{b} 页中有 {n} 页转换失败", {
        name: plan.name, a: res.firstPage, b: res.lastPage, n: res.failed,
      }));
    }
    var note = tV("PDF《{name}》第 {a}-{b} 页（共 {total} 页），请继续处理。", {
      name: plan.name, a: res.firstPage, b: res.lastPage, total: res.totalPages,
    });

    var r = sendBatchMessage ? await sendBatchMessage(note, res.items, { sessionId: state.sessionId, workspaceId: state.workspaceId }) : { ok: false };
    if (state.plans.length === 0) return;
    if (!r || !r.ok) {
      abort(r && r.reason === "target_changed"
        ? _t("已切换会话，PDF 剩余批次已停止")
        : _t("PDF 批次发送失败，剩余批次已停止: ") + plan.name);
      return;
    }
    state.expectedRunId = r.runId || null;
    renderNotice();
  } catch (e) {
    console.error("[agent] PDF 批次发送异常:", e);
    abort(_t("PDF 批次发送异常，剩余批次已停止: ") + friendlyError(e, { inline: true }));
  } finally {
    state.pumping = false;
  }
}









export async function reconcilePdfBatching() {
  try {
    if (state.plans.length === 0 || state.pumping) return;
    if (S.currentConvId !== state.sessionId) {
      abort(_t("已切换会话，PDF 剩余批次已停止"));
      return;
    }


    var batchRun = store.getRun(state.workspaceId, state.sessionId);
    if (state.expectedRunId && batchRun && batchRun.runId === state.expectedRunId) return;
    if (!state.workspaceId) {
      pumpNext();
      return;
    }
    try {
      var sess = await api("GET", "/v1/workspaces/" + state.workspaceId + "/sessions/" + state.sessionId);
      if (sess && sess.is_busy) return;
    } catch (e) {
      return;
    }
    if (state.plans.length === 0 || state.pumping) return;
    pumpNext();
  } catch (e) {
    console.warn("[agent] PDF 批次对账失败:", e);
  }
}


function renderNotice() {
  removeNotice();
  var plan = nextPlanWithPages();
  if (!plan) {
    showInfo(_t("PDF 全部分批已发送完毕"));
    return;
  }
  var sent = Math.max(0, Math.min(plan.nextPage - 1, plan.totalPages));
  var el = showNotice(
    tV("PDF 分批发送中：《{name}》已发送 {sent}/{total} 页，剩余页面将自动分批发送", {
      name: plan.name, sent: sent, total: plan.totalPages,
    }),
    "info", true);
  if (!el) return;
  state.noticeEl = el;
  var btn = document.createElement("button");
  btn.type = "button";
  btn.textContent = _t("停止后续批次");
  btn.style.cssText = "margin-left:8px;padding:1px 8px;font-size:12px;cursor:pointer;background:transparent;color:inherit;border:1px solid currentColor;border-radius:4px;opacity:.85;";
  btn.addEventListener("click", function() { abort(_t("已停止 PDF 剩余批次")); });
  el.appendChild(btn);
}

function removeNotice() {
  if (state.noticeEl && state.noticeEl.parentNode) state.noticeEl.remove();
  state.noticeEl = null;
}


function finish() {
  removeNotice();
  clearState();
}


export function abort(reason) {
  if (state.plans.length === 0 && !state.noticeEl) return;
  removeNotice();
  clearState();
  if (reason) showWarning(reason);
}

function clearState() {
  state.plans = [];
  state.sessionId = "";
  state.workspaceId = "";
  state.expectedRunId = null;
}
