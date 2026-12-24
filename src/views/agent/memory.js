





import { t as _t } from "../../i18n.js";
import { icon } from "../../icons.js";
import { S, invoke } from "./store.js";
import { escapeHtml, $input } from "./utils.js";
import { reportError, showChoice, showWarning } from "./ui.js";
import { patchSettings } from "../../settings.js";





export function memoryAutoExtractEnabled() {
  return S.settings.agent_project_memory_sync !== false;
}



var KIND_LABEL = { constraint: _t("约束"), decision: _t("决策") };
var KIND_CLASS = { constraint: "constraint", decision: "decision" };


var currentAnchors = [];

var editingIndex = null;


export async function loadProjectMemory() {
  if (!S.serverInfo || !S.serverInfo.workspace_id) return [];
  try {
    var data = await invoke("read_project_memory", { workspaceId: S.serverInfo.workspace_id });
    return Array.isArray(data) ? data : [];
  } catch (e) {
    console.warn("[agent] 读取项目记忆失败:", e);
    return [];
  }
}


export function renderProjectMemory(anchors) {
  currentAnchors = Array.isArray(anchors) ? anchors.slice() : [];
  var body = document.getElementById("agent-memory-body");
  var count = document.getElementById("agent-memory-count");
  if (!body) return;
  var list = currentAnchors;
  if (count) count.textContent = list.length > 0 ? "（" + list.length + " " + _t("条") + "）" : "";
  if (list.length === 0) {
    body.innerHTML = '<div class="memory-empty">' + _t("暂无项目记忆（进行上下文压缩后会自动沉淀约束与决策）") + '</div>';
    return;
  }
  var html = "";
  for (var i = 0; i < list.length; i++) {
    var a = list[i] || {};
    var kind = a.kind || "constraint";
    var label = KIND_LABEL[kind] || kind;
    var cls = KIND_CLASS[kind] || "constraint";
    var why = a.why ? '<span class="memory-why"> — ' + escapeHtml(a.why) + "</span>" : "";
    html += '<div class="memory-item" data-idx="' + i + '">' +
      '<span class="memory-tag ' + cls + '">' + label + "</span>" +
      '<span class="memory-item-text">' + escapeHtml(a.value || "") + why + "</span>" +
      '<span class="memory-actions">' +
        '<button class="memory-action" data-act="edit" title="' + _t("修改") + '">' + icon("pencil", 12) + '</button>' +
        '<button class="memory-action del" data-act="del" title="' + _t("删除") + '">' + icon("x", 12) + '</button>' +
      "</span>" +
      "</div>";
  }
  body.innerHTML = html;
}



export async function saveProjectMemory(anchors) {
  if (!S.serverInfo || !S.serverInfo.workspace_id) return false;
  try {
    await invoke("update_project_memory", {
      workspaceId: S.serverInfo.workspace_id,
      anchors: anchors,
    });
    renderProjectMemory(anchors);
    return true;
  } catch (e) {
    reportError(e, { prefix: _t("保存项目记忆失败: ") });
    return false;
  }
}



export function openMemoryEditor(index) {
  editingIndex = (typeof index === "number") ? index : null;
  var title = document.getElementById("memory-dialog-title");
  var submit = $input("memory-dialog-submit");
  var kindSel =  (document.getElementById("memory-dialog-kind"));
  var valEl =  (document.getElementById("memory-dialog-value"));
  var whyEl = $input("memory-dialog-why");
  var msg = document.getElementById("memory-dialog-msg");
  if (!title || !submit || !kindSel || !valEl || !whyEl) return;
  var editing = (editingIndex !== null) ? currentAnchors[editingIndex] : null;
  title.textContent = editing ? _t("修改项目记忆") : _t("添加项目记忆");
  submit.textContent = editing ? _t("保存") : _t("添加");
  kindSel.value = (editing && (editing.kind === "decision" || editing.kind === "constraint")) ? editing.kind : "constraint";
  valEl.value = editing ? (editing.value || "") : "";
  whyEl.value = editing && editing.why ? editing.why : "";
  if (msg) msg.textContent = "";
  document.getElementById("agent-memory-overlay").classList.add("show");
  setTimeout(function() { valEl.focus(); }, 0);
}

export function closeMemoryEditor() {
  var overlay = document.getElementById("agent-memory-overlay");
  if (overlay) overlay.classList.remove("show");
  editingIndex = null;
}

export async function submitMemoryEditor() {
  var kindSel =  (document.getElementById("memory-dialog-kind"));
  var valEl =  (document.getElementById("memory-dialog-value"));
  var whyEl = $input("memory-dialog-why");
  var msg = document.getElementById("memory-dialog-msg");
  if (!kindSel || !valEl) return;
  var kind = kindSel.value;
  var value = (valEl.value || "").trim();
  var why = (whyEl && whyEl.value || "").trim();
  if (value.length === 0) {
    if (msg) msg.textContent = _t("内容不能为空");
    return;
  }

  var next = currentAnchors.slice();
  var anchor = { kind: kind, value: value };
  if (why) anchor.why = why;

  var prev = (editingIndex !== null) ? currentAnchors[editingIndex] : null;
  if (prev && prev.key) anchor.key = prev.key;
  if (editingIndex !== null) {
    next[editingIndex] = anchor;
  } else {
    next.push(anchor);
  }
  var ok = await saveProjectMemory(next);
  if (ok) closeMemoryEditor();
}


export async function deleteMemoryEntry(index) {
  if (index < 0 || index >= currentAnchors.length) return;
  var a = currentAnchors[index] || {};
  var label = KIND_LABEL[a.kind] || a.kind || _t("约束");
  var preview = (a.value || "").slice(0, 60);
  var proceed = false;
  showChoice({
    title: _t("删除项目记忆"),
    message: _t("确定删除这条项目记忆吗？") + "\n\n" + label + ": " + preview,
    onOk: function() { proceed = true; },
  });


  while (document.querySelector(".permission-overlay")) {
    await new Promise(function(r) { setTimeout(r, 50); });
  }
  if (!proceed) return;
  var next = currentAnchors.slice();
  next.splice(index, 1);
  await saveProjectMemory(next);
}


export async function refreshProjectMemory() {
  var anchors = await loadProjectMemory();
  renderProjectMemory(anchors);
}




function updateMemoryWorkspaceLabel() {
  var el = document.getElementById("agent-memory-workspace");
  if (!el) return;
  var path = (S.workspaceInfo && S.workspaceInfo.path) || "";
  el.textContent = path || _t("默认工作区");
  el.title = path || "";
}

function syncAutoExtractToggle() {
  var box =  (document.getElementById("agent-memory-auto-extract"));
  if (box) box.checked = memoryAutoExtractEnabled();
}



async function applyAutoExtract(enabled) {
  var prev = S.settings.agent_project_memory_sync;
  S.settings.agent_project_memory_sync = enabled;
  try {
    await patchSettings({ agent: { project_memory_sync: enabled } });
  } catch (e) {
    S.settings.agent_project_memory_sync = prev;
    syncAutoExtractToggle();
    reportError(e, { prefix: _t("保存设置失败: ") });
  }
}

export function openProjectMemoryDialog() {
  var overlay = document.getElementById("agent-project-memory-overlay");
  if (!overlay) return;
  updateMemoryWorkspaceLabel();
  syncAutoExtractToggle();
  overlay.classList.add("show");

  refreshProjectMemory();
}

export function closeProjectMemoryDialog() {
  var overlay = document.getElementById("agent-project-memory-overlay");
  if (overlay) overlay.classList.remove("show");
}


export function initProjectMemoryUI() {
  var openBtn = document.getElementById("agent-memory-btn");
  if (openBtn) openBtn.addEventListener("click", openProjectMemoryDialog);

  var overlay = document.getElementById("agent-project-memory-overlay");
  var closeBtn = document.getElementById("agent-project-memory-close");
  if (closeBtn) closeBtn.addEventListener("click", closeProjectMemoryDialog);
  if (overlay) {
    overlay.addEventListener("click", function(e) {
      if (e.target === overlay) closeProjectMemoryDialog();
    });
  }

  var autoBox = document.getElementById("agent-memory-auto-extract");
  if (autoBox) {
    autoBox.addEventListener("change", function() {
      applyAutoExtract( (autoBox).checked);
    });
  }


  var toggle = document.getElementById("agent-memory-toggle");
  var collapse = document.getElementById("agent-memory-collapse");
  if (toggle && collapse) {
    toggle.addEventListener("click", function() {
      collapse.classList.toggle("open");
    });
  }


  var body = document.getElementById("agent-memory-body");
  if (body) {
    body.addEventListener("click", function(e) {
      var target =  (e.target);
      var btn = target && target.closest ? target.closest(".memory-action") : null;
      if (!btn) return;
      var item = btn.closest(".memory-item");
      var idx = item ? parseInt(item.getAttribute("data-idx") || "-1", 10) : -1;
      if (idx < 0) return;
      if (btn.getAttribute("data-act") === "edit") {
        openMemoryEditor(idx);
      } else if (btn.getAttribute("data-act") === "del") {
        deleteMemoryEntry(idx);
      }
    });
  }


  var addBtn = document.getElementById("agent-memory-add-btn");
  if (addBtn) {
    addBtn.addEventListener("click", function() {

      if (collapse && !collapse.classList.contains("open")) {
        collapse.classList.add("open");
      }
      openMemoryEditor(null);
    });
  }


  var editor = document.getElementById("agent-memory-overlay");
  var editorClose = document.getElementById("agent-memory-dialog-close");
  var submitBtn = document.getElementById("memory-dialog-submit");
  if (editorClose) editorClose.addEventListener("click", closeMemoryEditor);
  if (submitBtn) submitBtn.addEventListener("click", submitMemoryEditor);
  if (editor) {
    editor.addEventListener("click", function(e) {
      if (e.target === editor) closeMemoryEditor();
    });
  }
}