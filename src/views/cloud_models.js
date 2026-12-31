



import { t as _t } from "../i18n.js";
import { icon } from "../icons.js";
import { friendlyError } from "./agent/error.js";
import { escapeHtml, parseContextSize, slugifyProviderKey, getRequestReasoningEffort, $input } from "./agent/utils.js";
import { api, invoke } from "./agent/api.js";
import { loadSettings, patchSettings, loadDesktopSettings, toAgentSettingsView } from "../settings.js";
import { checkModelSwitch, modelCompactionLimit, refreshLLMPoolProvider } from "./agent/model.js";







const state = {

  providers: [],

  settings: null,

  editingKey: null,

  seq: 0,

  fetchSeq: 0,
  lastFetchSig: "",
  modelOptions: [],
  modelActive: -1,

  closeTimer: null,

  llmpoolFlowId: null,
  llmpoolPollTimer: null,
  llmpoolSeq: 0,

  loadError: "",
};


let toastTimer = null;

const LLMPOOL_BASE_URL = "https://math.kuda520.com";

const template = `
<style>
  #cloud-models-root {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    background: var(--c-bg);
  }

  .cloud-models-page {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    width: 100%;
    max-width: 900px;
    margin: 0 auto;
    padding: 0 20px;
  }

  .cloud-models-header {
    flex-shrink: 0;
    padding: 20px 0 12px;
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }

  .cloud-models-header-main {
    min-width: 0;
  }

  .cloud-llmpool-entry {
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    margin-bottom: 16px;
  }

  .cloud-llmpool-btn {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 8px 14px;
    white-space: nowrap;
  }

  .cloud-llmpool-hint {
    font-size: 12px;
    color: var(--c-text-3);
    line-height: 1.6;
    text-align: center;
  }

  .cloud-models-title {
    font-size: 18px;
    font-weight: 600;
    color: var(--c-text-hi);
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .cloud-models-title::before {
    content: "";
    display: inline-block;
    width: 4px;
    height: 18px;
    background: var(--c-accent);
    border-radius: 2px;
  }

  .cloud-models-desc {
    margin-top: 8px;
    font-size: 12px;
    color: var(--c-text-3);
    line-height: 1.6;
  }

  .cloud-provider-list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    margin-bottom: 12px;
    padding-right: 2px;
  }

  .cloud-provider-empty {
    color: var(--c-text-4);
    font-size: 13px;
    padding: 16px 0;
  }

  .cloud-provider-error {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 10px;
    padding: 16px;
    border: 1px solid rgba(239, 68, 68, 0.35);
    background: rgba(239, 68, 68, 0.08);
    border-radius: 10px;
    margin-bottom: 10px;
  }

  .cloud-provider-error-text {
    font-size: 13px;
    color: #ff6b6b;
    line-height: 1.6;
    word-break: break-all;
  }

  .cloud-provider-card {
    background: var(--c-panel);
    border: 1px solid var(--c-border);
    border-radius: 10px;
    padding: 14px 16px;
    margin-bottom: 10px;
    transition: border-color 0.15s;
  }

  .cloud-provider-card:hover { border-color: var(--c-border-hi); }

  .cloud-card-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 6px;
  }

  .cloud-card-name {
    font-size: 14px;
    font-weight: 500;
    color: var(--c-text-hi);
    display: flex;
    align-items: center;
    gap: 8px;
    word-break: break-all;
  }

  .cloud-card-badge {
    flex-shrink: 0;
    font-size: 10px;
    padding: 1px 6px;
    border-radius: 4px;
    background: rgba(var(--c-accent-rgb), 0.18);
    color: var(--c-accent);
  }

  .cloud-card-actions {
    display: flex;
    gap: 6px;
    flex-shrink: 0;
  }

  .cloud-action-btn {
    background: var(--c-overlay);
    border: none;
    color: var(--c-text-2);
    padding: 3px 10px;
    border-radius: 4px;
    font-size: 12px;
    cursor: pointer;
  }

  .cloud-action-btn:hover { background: var(--c-overlay-strong); color: var(--c-text); }
  .cloud-action-btn.danger:hover { background: #3d1a1a; color: #ff6b6b; }

  .cloud-card-detail {
    font-size: 12px;
    color: var(--c-text-3);
    line-height: 1.6;
    word-break: break-all;
  }

  .cloud-card-warn { color: #f59e0b; }

  .cloud-add-btn {
    flex-shrink: 0;
    width: 100%;
    padding: 10px 12px;
    margin-bottom: 12px;
    border-radius: 8px;
    border: 1px dashed var(--c-accent);
    background: rgba(var(--c-accent-rgb), 0.08);
    color: var(--c-accent);
    font-size: 13px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
  }

  .cloud-add-btn:hover { background: rgba(var(--c-accent-rgb), 0.16); }

  .cloud-llmpool-success {
    display: none;
    padding: 8px 0 2px;
  }

  .cloud-llmpool-success.show { display: block; }

  .cloud-llmpool-success-icon {
    width: 56px;
    height: 56px;
    margin: 4px auto 12px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(34, 197, 94, 0.14);
    border: 1px solid rgba(34, 197, 94, 0.4);
    color: #22c55e;
  }

  .cloud-llmpool-success-title {
    text-align: center;
    font-size: 17px;
    font-weight: 600;
    color: var(--c-text-hi);
  }

  .cloud-llmpool-success-desc {
    margin-top: 6px;
    text-align: center;
    font-size: 12px;
    color: var(--c-text-3);
    line-height: 1.6;
  }

  .cloud-llmpool-success-card {
    margin-top: 14px;
    padding: 12px 14px;
    border: 1px solid var(--c-border);
    border-radius: 8px;
    background: var(--c-bg);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .cloud-llmpool-success-row {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    font-size: 12px;
    line-height: 1.5;
  }

  .cloud-llmpool-success-label {
    flex-shrink: 0;
    color: var(--c-text-3);
  }

  .cloud-llmpool-success-value {
    color: var(--c-text);
    text-align: right;
    word-break: break-all;
  }

  .cloud-llmpool-models {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    justify-content: flex-end;
  }

  .cloud-llmpool-model-chip {
    padding: 1px 7px;
    border-radius: 4px;
    background: rgba(var(--c-accent-rgb), 0.14);
    color: var(--c-accent);
    font-size: 11px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }

  .cloud-llmpool-success-note {
    margin-top: 10px;
    font-size: 12px;
    color: var(--c-text-3);
    text-align: center;
    line-height: 1.6;
  }

  .cloud-llmpool-success-actions {
    margin-top: 14px;
  }

  .cloud-llmpool-success-actions .cloud-btn {
    width: 100%;
  }

  .cloud-dialog-overlay {
    display: none;
    position: fixed;
    top: 0; left: 0; right: 0; bottom: 0;
    background: rgba(0, 0, 0, 0.6);
    z-index: 9100;
    justify-content: center;
    align-items: center;
  }

  .cloud-dialog-overlay.show { display: flex; }

  .cloud-dialog {
    width: 460px;
    max-width: calc(100vw - 40px);
    max-height: calc(100vh - 80px);
    overflow-y: auto;
    background: var(--c-panel);
    border: 1px solid var(--c-border);
    border-radius: 12px;
    box-shadow: 0 20px 60px rgba(0, 0, 0, 0.5);
  }

  .cloud-dialog-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 14px 16px;
    border-bottom: 1px solid var(--c-border);
  }

  .cloud-dialog-title {
    font-size: 14px;
    font-weight: 600;
    color: var(--c-text-hi);
  }

  .cloud-dialog-close {
    background: transparent;
    border: none;
    color: var(--c-text-3);
    cursor: pointer;
    padding: 4px;
    border-radius: 4px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .cloud-dialog-close:hover { background: var(--c-overlay); color: var(--c-text); }

  .cloud-dialog-body {
    padding: 14px 16px 18px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .cloud-input {
    width: 100%;
    background: var(--c-bg-deep);
    border: 1px solid var(--c-border);
    border-radius: 6px;
    color: var(--c-text);
    padding: 6px 10px;
    font-size: 13px;
    font-family: inherit;
  }

  .cloud-input:focus { outline: none; border-color: var(--c-accent); }

  .cloud-checkbox {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--c-text-2);
    cursor: pointer;
    user-select: none;
  }

  .cloud-checkbox input { cursor: pointer; }

  .cloud-note {
    font-size: 12px;
    color: var(--c-text-4);
    line-height: 1.5;
  }

  .cloud-hint {
    font-size: 12px;
    color: var(--c-text-2);
    line-height: 1.5;
    min-height: 16px;
  }

  .cloud-modelid-menu {
    display: none;
    position: fixed;
    z-index: 9200;
    padding: 4px;
    max-height: 220px;
    overflow-y: auto;
    background: var(--c-raise);
    border: 1px solid var(--c-border);
    border-radius: 8px;
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
  }

  .cloud-modelid-menu.show { display: block; }

  .cloud-modelid-item {
    padding: 6px 10px;
    border-radius: 6px;
    font-size: 13px;
    color: var(--c-text);
    cursor: pointer;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .cloud-modelid-item:hover,
  .cloud-modelid-item.active {
    background: var(--c-overlay);
    color: var(--c-text-hi);
  }

  .cloud-msg {
    font-size: 12px;
    min-height: 18px;
    line-height: 1.5;
    word-break: break-all;
  }

  .cloud-dialog-actions {
    display: flex;
    gap: 8px;
    margin-top: 2px;
  }

  .cloud-btn {
    padding: 6px 16px;
    border-radius: 6px;
    font-size: 13px;
    cursor: pointer;
    border: none;
    transition: background 0.15s, color 0.15s;
  }

  .cloud-btn-primary { background: var(--c-accent); color: #fff; }
  .cloud-btn-primary:hover { background: var(--c-accent-2); }
  .cloud-btn-secondary { background: var(--c-overlay); color: var(--c-text); }
  .cloud-btn-secondary:hover { background: var(--c-overlay-strong); }
  .cloud-btn-danger { background: #b33a3a; color: #fff; }
  .cloud-btn-danger:hover { background: #c94a4a; }

  .cloud-toast {
    position: fixed;
    left: 50%;
    bottom: 72px;
    transform: translateX(-50%);
    max-width: 70vw;
    padding: 8px 16px;
    border-radius: 8px;
    border: 1px solid var(--c-border);
    background: var(--c-raise);
    color: var(--c-text);
    font-size: 13px;
    text-align: center;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.2s;
    z-index: 9200;
  }

  .cloud-toast.show { opacity: 1; }
</style>

<div id="cloud-models-root">
  <div class="cloud-models-page">
    <div class="cloud-models-header">
      <div class="cloud-models-header-main">
        <div class="cloud-models-title">${_t("云端模型管理")}</div>
        <div class="cloud-models-desc">${_t("管理 OpenAI 兼容接口的云端模型（写入 admAgent.json 的 providers）；添加后可在 Agent 对话页的模型下拉中切换使用。")}</div>
      </div>
    </div>
    <div class="cloud-provider-list" id="cloud-provider-list"></div>
    <button class="cloud-add-btn" id="cloud-add-btn">${icon("plus", 14)} ${_t("添加云端模型")}</button>
    <div class="cloud-llmpool-entry" id="cloud-llmpool-entry">
      <button class="cloud-btn cloud-btn-secondary cloud-llmpool-btn" id="cloud-llmpool-btn">${icon("cloud", 14)} <span>${_t("获取免费模型")}</span></button>
      <div class="cloud-llmpool-hint">${_t("llmPool 免费提供国内大模型，会收集用户数据，请谨慎使用")}</div>
    </div>
  </div>

  
  <div class="cloud-dialog-overlay" id="cloud-model-overlay">
    <div class="cloud-dialog">
      <div class="cloud-dialog-header">
        <span class="cloud-dialog-title" id="cloud-model-title">${_t("添加云端模型")}</span>
        <button class="cloud-dialog-close" id="cloud-model-close" title="${_t("关闭")}">${icon("x", 16)}</button>
      </div>
      <div class="cloud-dialog-body">
        <input type="text" class="cloud-input" id="cloud-model-baseurl" placeholder="${_t("API Base URL (如 https://api.example.com/v1)")}">
        <input type="text" class="cloud-input" id="cloud-model-apikey" placeholder="API Key">
        <input type="text" class="cloud-input" id="cloud-model-modelid" placeholder="${_t("模型ID (如 Big Pickle, 可下拉选择或手动填写)")}" autocomplete="off">
        <div id="cloud-model-fetch-msg" class="cloud-hint"></div>
        <input type="text" class="cloud-input" id="cloud-model-name" placeholder="${_t("模型名称 (可选, 默认使用模型ID)")}">
        <div id="cloud-model-key-hint" class="cloud-hint"></div>
        <input type="text" class="cloud-input" id="cloud-model-ctx" placeholder="${_t("上下文大小 (如 256K, 1M)")}">
        <label class="cloud-checkbox">
          <input type="checkbox" id="cloud-model-images"> ${_t("多模态模型（支持图片识别）")}
        </label>
        <div class="cloud-note">${_t("云端模型一律按支持思考写入；如需关闭，请在工具栏把推理强度设为「关闭」")}</div>
        <div id="cloud-model-msg" class="cloud-msg"></div>
        <div class="cloud-dialog-actions">
          <button class="cloud-btn cloud-btn-primary" id="cloud-model-submit">${_t("添加")}</button>
        </div>
      </div>
    </div>
  </div>

  
  <div class="cloud-dialog-overlay" id="cloud-confirm-overlay">
    <div class="cloud-dialog" style="width:400px;">
      <div class="cloud-dialog-header">
        <span class="cloud-dialog-title">${_t("确认操作")}</span>
        <button class="cloud-dialog-close" id="cloud-confirm-close" title="${_t("关闭")}">${icon("x", 16)}</button>
      </div>
      <div class="cloud-dialog-body">
        <div class="cloud-msg" id="cloud-confirm-text" style="min-height:0;"></div>
        <div class="cloud-dialog-actions">
          <button class="cloud-btn cloud-btn-secondary" id="cloud-confirm-cancel">${_t("取消")}</button>
          <button class="cloud-btn cloud-btn-danger" id="cloud-confirm-ok">${_t("删除")}</button>
        </div>
      </div>
    </div>
  </div>

  <div class="cloud-dialog-overlay" id="cloud-llmpool-overlay">
    <div class="cloud-dialog">
      <div class="cloud-dialog-header">
        <span class="cloud-dialog-title" id="cloud-llmpool-title">${_t("llmPool 授权接入")}</span>
        <button class="cloud-dialog-close" id="cloud-llmpool-close" title="${_t("关闭")}">${icon("x", 16)}</button>
      </div>
      <div class="cloud-dialog-body">
        <div id="cloud-llmpool-form">
          <input type="text" class="cloud-input" id="cloud-llmpool-name" placeholder="${_t("客户端名称（可选，默认 admAgent @ 主机名）")}">
          <div class="cloud-hint" id="cloud-llmpool-hint"></div>
          <div class="cloud-msg" id="cloud-llmpool-msg"></div>
          <div class="cloud-dialog-actions">
            <button class="cloud-btn cloud-btn-primary" id="cloud-llmpool-start">${_t("发起授权")}</button>
          </div>
        </div>
        <div class="cloud-llmpool-success" id="cloud-llmpool-success">
          <div class="cloud-llmpool-success-icon">${icon("check", 30)}</div>
          <div class="cloud-llmpool-success-title">${_t("授权成功")}</div>
          <div class="cloud-llmpool-success-desc">${_t("已自动完成授权并写入 provider llmpool")}</div>
          <div class="cloud-llmpool-success-card">
            <div class="cloud-llmpool-success-row">
              <span class="cloud-llmpool-success-label">Provider</span>
              <span class="cloud-llmpool-success-value" id="cloud-llmpool-succ-provider"></span>
            </div>
            <div class="cloud-llmpool-success-row">
              <span class="cloud-llmpool-success-label">Base URL</span>
              <span class="cloud-llmpool-success-value" id="cloud-llmpool-succ-baseurl"></span>
            </div>
            <div class="cloud-llmpool-success-row">
              <span class="cloud-llmpool-success-label">${_t("可用模型")}</span>
              <span class="cloud-llmpool-models" id="cloud-llmpool-succ-models"></span>
            </div>
          </div>
          <div class="cloud-llmpool-success-note">${_t("在 Agent 对话页的模型下拉中选择 llmpool/<模型名> 即可使用。")}</div>
          <div class="cloud-dialog-actions cloud-llmpool-success-actions">
            <button class="cloud-btn cloud-btn-primary" id="cloud-llmpool-done">${_t("完成")}</button>
          </div>
        </div>
      </div>
    </div>
  </div>

  <div class="cloud-modelid-menu" id="cloud-modelid-menu"></div>
  <div class="cloud-toast" id="cloud-toast"></div>
</div>
`;






function showToast(text, isError) {
  var el = document.getElementById("cloud-toast");
  if (!el) return;
  el.textContent = text;
  el.style.color = isError ? "#ff6b6b" : "var(--c-text)";
  el.classList.add("show");
  if (toastTimer !== null) clearTimeout(toastTimer);
  toastTimer = setTimeout(function() {
    el.classList.remove("show");
    toastTimer = null;
  }, 3000);
}


async function load() {
  var seq = ++state.seq;
  var res = await Promise.allSettled([
    invoke("list_cloud_providers"),
    loadSettings({ force: true }),
    loadDesktopSettings({ force: true }),
  ]);
  if (seq !== state.seq) return;
  if (res[0].status === "fulfilled" && Array.isArray(res[0].value)) {
    state.providers = res[0].value;
    state.loadError = "";
  } else {


    state.providers = [];
    state.loadError = res[0].status === "rejected"
      ? friendlyError(res[0].reason, { prefix: "加载云端模型失败: " })
      : _t("加载云端模型失败: ") + _t("未知原因");
  }
  state.settings = (res[1].status === "fulfilled" && res[1].value)
    ? toAgentSettingsView(res[1].value, res[2].status === "fulfilled" ? res[2].value : {})
    : null;
  renderList();

  var overlay = document.getElementById("cloud-model-overlay");
  if (overlay && overlay.classList.contains("show")) updateKeyHint();
  if (seq === state.seq && hasLLMPoolProvider()) {
    var changed = await refreshLLMPoolProvider({ force: true });
    if (changed && seq === state.seq) await refreshProviders();
  }
}

async function refreshProviders() {
  try {
    state.providers = await invoke("list_cloud_providers");

    state.loadError = "";
  } catch (e) {
    console.warn("[cloud] 刷新云端模型列表失败:", e);
  }
  renderList();
}


function hasLLMPoolProvider() {
  return state.providers.some(function(p) { return p && p.key === "llmpool"; });
}

function syncLLMPoolEntry() {
  var entry = document.getElementById("cloud-llmpool-entry");
  if (!entry) return;
  entry.style.display = hasLLMPoolProvider() ? "none" : "";
}

function renderList() {
  var container = document.getElementById("cloud-provider-list");
  if (!container) return;
  container.innerHTML = "";
  syncLLMPoolEntry();

  if (state.loadError) {
    renderLoadError(container);
    return;
  }

  if (state.providers.length === 0) {
    container.innerHTML = '<div class="cloud-provider-empty">' + _t("暂无云端模型") + '</div>';
    return;
  }

  var active = (state.settings && state.settings.agent_default_provider) || "local";

  state.providers.forEach(function(p) {
    var isActive = active === p.key || active.indexOf(p.key + "/") === 0;
    var detail = escapeHtml(p.base_url || "") +
      (p.model_id ? " · " + _t("模型ID: ") + escapeHtml(p.model_id) : "") +
      " · " + _t("上下文: ") + (p.context_window || _t("默认")) +
      (p.supports_images ? " · " + _t("支持图片") : "") +
      (p.can_reason ? " · " + _t("思考模式") : "");
    if (!p.api_key) {
      detail += ' · <span class="cloud-card-warn">' + _t("缺少 API Key") + "</span>";
    }

    var card = document.createElement("div");
    card.className = "cloud-provider-card";
    var actionsHtml = p.key === "llmpool"
      ? '<button class="cloud-action-btn danger" data-act="revoke">' + _t("撤销授权") + "</button>"
      : '<button class="cloud-action-btn" data-act="edit">' + _t("修改") + "</button>" +
        '<button class="cloud-action-btn danger" data-act="delete">' + _t("删除") + "</button>";
    card.innerHTML =
      '<div class="cloud-card-header">' +
        '<span class="cloud-card-name">' + escapeHtml(p.name || p.key) +
          (isActive ? '<span class="cloud-card-badge">' + _t("当前使用") + "</span>" : "") +
        "</span>" +
        '<span class="cloud-card-actions">' + actionsHtml + "</span>" +
      "</div>" +
      '<div class="cloud-card-detail">' + detail + "</div>";

    var editBtn = card.querySelector('[data-act="edit"]');
    if (editBtn) {
      editBtn.addEventListener("click", function() {
        openEditDialog(p);
      });
    }
    var revokeBtn = card.querySelector('[data-act="revoke"]');
    if (revokeBtn) {
      revokeBtn.addEventListener("click", function() {
        askLLMPoolRevoke(p);
      });
    }
    var deleteBtn = card.querySelector('[data-act="delete"]');
    if (deleteBtn) {
      deleteBtn.addEventListener("click", function() {
        askDelete(p);
      });
    }
    container.appendChild(card);
  });
}





function renderLoadError(container) {
  var box = document.createElement("div");
  box.className = "cloud-provider-error";
  var msg = document.createElement("div");
  msg.className = "cloud-provider-error-text";
  msg.textContent = state.loadError;
  var retry = document.createElement("button");
  retry.className = "cloud-btn cloud-btn-secondary";
  retry.textContent = _t("重试");
  retry.addEventListener("click", function() {
    retry.disabled = true;
    retry.textContent = _t("加载中…");
    load();
  });
  box.appendChild(msg);
  box.appendChild(retry);
  container.appendChild(box);
}


function currentModelPatch(provider, modelId) {
  var cfg = { provider: provider, model: modelId };
  if (state.settings) {
    cfg.reasoning_effort = getRequestReasoningEffort(state.settings.agent_thinking_enabled, state.settings.agent_reasoning_effort);
    if (typeof state.settings.agent_temperature === "number") cfg.temperature = state.settings.agent_temperature;
  }
  return cfg;
}

function activeProviderKey() {
  return (state.settings && state.settings.agent_default_provider) || "local";
}

function isActiveProvider(key) {
  var active = activeProviderKey();
  return active === key || active.indexOf(key + "/") === 0;
}

function localContextWindow() {
  return Number(state.settings && state.settings.launch_params && state.settings.launch_params.ctx_size) || 0;
}

function checkCloudModelSwitch(providerKey, displayName, ctxLen, force) {
  return checkModelSwitch(providerKey, displayName, ctxLen, {
    settings: state.settings,
    currentProviderKey: activeProviderKey(),
    force: !!force,
  });
}







async function deactivateIfActive(key) {
  if (!isActiveProvider(key)) return true;
  var check = checkCloudModelSwitch("local", "Local Model", localContextWindow());
  if (!check.ok) {
    showToast(check.notice, true);
    return false;
  }
  try {
    await patchSettings({ agent: { model: currentModelPatch("local", "localModel") } });
    if (state.settings) state.settings.agent_default_provider = "local";
    return true;
  } catch (e) {
    console.warn("[cloud] 删除当前使用的云端模型后切回本地模型失败:", e);
    showToast(friendlyError(e, { prefix: _t("切换模型失败: ") }), true);
    return false;
  }
}







function formatCtxInput(n) {
  if (!n) return "";
  if (n % 1000000 === 0) return (n / 1000000) + "M";
  if (n % 1000 === 0) return (n / 1000) + "K";
  return String(n);
}




function setDialogMode(isEdit) {
  var title = document.getElementById("cloud-model-title");
  var submit = document.getElementById("cloud-model-submit");
  if (title) title.textContent = isEdit ? _t("修改云端模型") : _t("添加云端模型");
  if (submit) submit.textContent = isEdit ? _t("保存") : _t("添加");
}

function clearForm() {
  $input("cloud-model-baseurl").value = "";
  $input("cloud-model-apikey").value = "";
  $input("cloud-model-modelid").value = "";
  $input("cloud-model-name").value = "";
  $input("cloud-model-ctx").value = "";
  $input("cloud-model-images").checked = false;
  document.getElementById("cloud-model-msg").textContent = "";
  clearModelIdOptions();
  updateKeyHint();
}

function openAddDialog() {

  if (state.editingKey !== null) {
    state.editingKey = null;
    clearForm();
  }
  setDialogMode(false);
  document.getElementById("cloud-model-overlay").classList.add("show");
  fetchModelIds();
  updateKeyHint();
}




function openEditDialog(p) {
  state.editingKey = p.key;
  $input("cloud-model-baseurl").value = p.base_url || "";
  $input("cloud-model-apikey").value = p.api_key || "";
  $input("cloud-model-modelid").value = p.model_id || "";
  $input("cloud-model-name").value = p.name || "";
  $input("cloud-model-ctx").value = formatCtxInput(p.context_window);
  $input("cloud-model-images").checked = !!p.supports_images;
  document.getElementById("cloud-model-msg").textContent = "";
  updateKeyHint();
  setDialogMode(true);
  document.getElementById("cloud-model-overlay").classList.add("show");
  fetchModelIds();
}

function closeDialog() {
  closeModelIdMenu();
  document.getElementById("cloud-model-overlay").classList.remove("show");
}




function updateKeyHint() {
  var el = document.getElementById("cloud-model-key-hint");
  if (!el) return;

  if (state.editingKey !== null) {
    el.textContent = _t("配置键（不随名称改变）：") + state.editingKey;
    el.style.color = "";
    return;
  }
  var name = $input("cloud-model-name").value.trim() || $input("cloud-model-modelid").value.trim();
  if (!name) {
    el.textContent = "";
    return;
  }
  var key = slugifyProviderKey(name);
  var clash = state.providers.some(function(p) { return p && p.key === key; });
  if (clash) {
    el.textContent = _t("名称与已有模型重复，配置键：") + key;
    el.style.color = "#ef4444";
  } else {
    el.textContent = _t("配置键：") + key;
    el.style.color = "";
  }
}


function clearModelIdOptions() {
  state.fetchSeq++;
  state.modelOptions = [];
  state.modelActive = -1;
  closeModelIdMenu();
  state.lastFetchSig = "";
  var msgEl = document.getElementById("cloud-model-fetch-msg");
  if (msgEl) { msgEl.textContent = ""; msgEl.style.color = ""; }
}

function closeModelIdMenu() {
  var menu = document.getElementById("cloud-modelid-menu");
  if (menu) menu.classList.remove("show");
  state.modelActive = -1;
}

function syncModelIdActive() {
  var menu = document.getElementById("cloud-modelid-menu");
  if (!menu) return;
  for (var i = 0; i < menu.children.length; i++) {
    menu.children[i].classList.toggle("active", i === state.modelActive);
  }
}

function pickModelId(id) {
  var input = $input("cloud-model-modelid");
  if (input) {
    input.value = id;
    input.focus();
  }
  closeModelIdMenu();
  updateKeyHint();
}

function renderModelIdMenu(filterByValue) {
  var menu = document.getElementById("cloud-modelid-menu");
  var input = $input("cloud-model-modelid");
  if (!menu || !input) return;
  var q = filterByValue ? input.value.trim().toLowerCase() : "";
  var items = state.modelOptions.filter(function(id) {
    return !q || id.toLowerCase().indexOf(q) >= 0;
  });
  if (!items.length) {
    closeModelIdMenu();
    return;
  }
  menu.innerHTML = "";
  items.forEach(function(id, index) {
    var item = document.createElement("div");
    item.className = "cloud-modelid-item";
    item.textContent = id;
    item.title = id;
    item.addEventListener("mousedown", function(e) {
      e.preventDefault();
      pickModelId(id);
    });
    item.addEventListener("mousemove", function() {
      if (state.modelActive === index) return;
      state.modelActive = index;
      syncModelIdActive();
    });
    menu.appendChild(item);
  });
  var rect = input.getBoundingClientRect();
  var spaceBelow = window.innerHeight - rect.bottom - 12;
  var spaceAbove = rect.top - 12;
  menu.style.left = rect.left + "px";
  menu.style.width = rect.width + "px";
  menu.style.maxHeight = Math.max(80, Math.min(220, Math.max(spaceBelow, spaceAbove))) + "px";
  if (spaceBelow >= 160 || spaceBelow >= spaceAbove) {
    menu.style.top = (rect.bottom + 4) + "px";
    menu.style.bottom = "auto";
  } else {
    menu.style.top = "auto";
    menu.style.bottom = (window.innerHeight - rect.top + 4) + "px";
  }
  menu.classList.add("show");
}

function openModelIdMenu(filterByValue) {
  if (!state.modelOptions.length) {
    closeModelIdMenu();
    return;
  }
  state.modelActive = -1;
  renderModelIdMenu(filterByValue);
}

function onModelIdKeydown(e) {
  var menu = document.getElementById("cloud-modelid-menu");
  if (!menu) return;
  if (!menu.classList.contains("show")) {
    if (e.key === "ArrowDown" && state.modelOptions.length) {
      e.preventDefault();
      openModelIdMenu(false);
      state.modelActive = 0;
      syncModelIdActive();
    }
    return;
  }
  var count = menu.children.length;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (!count) return;
    if (e.key === "ArrowDown") state.modelActive = state.modelActive < 0 ? 0 : (state.modelActive + 1) % count;
    else state.modelActive = state.modelActive <= 0 ? count - 1 : state.modelActive - 1;
    syncModelIdActive();
    var active = menu.children[state.modelActive];
    if (active && active.scrollIntoView) active.scrollIntoView({ block: "nearest" });
    return;
  }
  if (e.key === "Enter") {
    if (state.modelActive >= 0 && menu.children[state.modelActive]) {
      e.preventDefault();
      pickModelId(menu.children[state.modelActive].textContent || "");
    }
    return;
  }
  if (e.key === "Escape") {
    e.preventDefault();
    closeModelIdMenu();
  }
}

function onModelIdDocMouseDown(e) {
  var menu = document.getElementById("cloud-modelid-menu");
  if (!menu || !menu.classList.contains("show")) return;
  var input = $input("cloud-model-modelid");
  if (e.target instanceof Node && (menu.contains(e.target) || e.target === input)) return;
  closeModelIdMenu();
}

function onModelIdViewportChange(e) {
  var menu = document.getElementById("cloud-modelid-menu");
  if (e && e.target === menu) return;
  closeModelIdMenu();
}





function fetchModelsMsg(text, color) {
  var el = document.getElementById("cloud-model-fetch-msg");
  if (!el) return;
  el.textContent = text || "";
  el.style.color = color || "";
}








function probeModels(base, key) {
  return invoke("probe_models_endpoint", { baseUrl: base, apiKey: key || "" });
}

async function fetchModelIds() {
  var base = $input("cloud-model-baseurl").value.trim().replace(/\/+$/, "");
  var key = $input("cloud-model-apikey").value.trim();
  if (!document.getElementById("cloud-modelid-menu")) return;
  if (!base) { clearModelIdOptions(); return; }
  var sig = base + "|" + key;
  if (sig === state.lastFetchSig) return;
  state.lastFetchSig = sig;
  state.modelOptions = [];
  state.modelActive = -1;
  closeModelIdMenu();
  var seq = ++state.fetchSeq;
  fetchModelsMsg(_t("正在获取模型列表…"), "var(--c-text-2)");
  try {
    var ids = await probeModels(base, key);
    if (seq !== state.fetchSeq) return;
    state.modelOptions = (ids || []).map(function(id) { return String(id); }).filter(function(id) {
      return !!id;
    });
    var menu = document.getElementById("cloud-modelid-menu");
    if (menu && menu.classList.contains("show")) renderModelIdMenu(false);
    if (state.modelOptions.length > 0) {
      fetchModelsMsg(_t("已获取 ") + state.modelOptions.length + _t(" 个候选模型，点击模型ID输入框可下拉选择"), "var(--c-text-2)");
    } else {
      fetchModelsMsg(_t("接口返回成功但没有解析到模型，可能不是 OpenAI 兼容格式，请手动填写"), "#f59e0b");
    }
  } catch (e) {
    if (seq !== state.fetchSeq) return;
    state.modelOptions = [];
    state.modelActive = -1;
    closeModelIdMenu();
    state.lastFetchSig = "";
    fetchModelsMsg(_t("获取模型列表失败 ") + e + _t("，请检查 Base URL / Key，仍可手动填写模型ID"), "#ef4444");
  }
}





function addModelMsg(text, isError) {
  var el = document.getElementById("cloud-model-msg");
  if (!el) return;
  el.textContent = text;
  el.style.color = isError ? "#ef4444" : "#22c55e";
}

function scheduleDialogClose() {
  if (state.closeTimer !== null) clearTimeout(state.closeTimer);
  state.closeTimer = setTimeout(function() {
    state.closeTimer = null;
    closeDialog();
    clearForm();
    state.editingKey = null;
  }, 1000);
}

async function submitModel() {
  var modelId = $input("cloud-model-modelid").value.trim();
  var name = $input("cloud-model-name").value.trim() || modelId;
  var baseUrl = $input("cloud-model-baseurl").value.trim();
  var apiKey = $input("cloud-model-apikey").value.trim();
  var ctx = parseContextSize($input("cloud-model-ctx").value) || 256000;
  var supportsImages = $input("cloud-model-images").checked;


  if (!modelId || !baseUrl || !apiKey) {
    addModelMsg(_t("请填写模型ID、API地址和密钥"), true);
    return;
  }



  var probeBase = baseUrl.replace(/\/+$/, "");
  addModelMsg(_t("正在校验 API 地址与密钥…"), false);
  try {
    await probeModels(probeBase, apiKey);
  } catch (verifyErr) {
    addModelMsg(_t("校验失败，API 地址或密钥不正确：") + verifyErr, true);
    return;
  }
  addModelMsg(_t("校验通过，正在保存…"), false);

  var editingKey = state.editingKey;





  if (editingKey === null) {
    var derivedKey = slugifyProviderKey(name);
    var clash = state.providers.some(function(p) { return p && p.key === derivedKey; });
    if (clash) {
      addModelMsg(_t("名称与已有模型重复，配置键：") + derivedKey +
        _t("（同名会被覆盖），请改用其它名称或先删除已有条目"), true);
      return;
    }
  }


  if (editingKey && isActiveProvider(editingKey)) {
    var prev = state.providers.find(function(p) { return p && p.key === editingKey; }) || {};
    var prevCtx = Number(prev.context_window) || 0;
    var modelChanged = String(prev.model_id || "") !== modelId;
    var thresholdShrinks = modelCompactionLimit(ctx, state.settings) < modelCompactionLimit(prevCtx, state.settings);
    if (modelChanged || thresholdShrinks) {
      var editCheck = checkCloudModelSwitch(editingKey + "/" + modelId, name, ctx, true);
      if (!editCheck.ok) {
        addModelMsg(editCheck.notice, true);
        return;
      }
    }
  }

  if (editingKey) {
    try {
      await invoke("update_cloud_provider", {
        key: editingKey,
        input: { name: name, base_url: baseUrl, api_key: apiKey, context_window: ctx, model_id: modelId, supports_images: supportsImages, can_reason: true }
      });
      await refreshProviders();

      if (isActiveProvider(editingKey)) {
        await patchSettings({ agent: { model: currentModelPatch(editingKey, modelId) } });
        if (state.settings) state.settings.agent_default_provider = editingKey + "/" + modelId;
      }
      addModelMsg(_t("修改成功"), false);
      scheduleDialogClose();
    } catch (e) {
      addModelMsg(_t("修改失败: ") + e, true);
    }
    return;
  }

  try {
    var addResp = await invoke("add_cloud_provider", {
      input: { name: name, base_url: baseUrl, api_key: apiKey, context_window: ctx, model_id: modelId, supports_images: supportsImages, can_reason: true }
    });
    if (addResp && addResp.key) {
      await refreshProviders();
      addModelMsg(_t("添加成功"), false);
      scheduleDialogClose();
    } else {
      addModelMsg(_t("添加失败: 未返回 provider key"), true);
    }
  } catch (e) {
    addModelMsg(_t("添加失败: ") + e, true);
  }
}



let pendingConfirm = null;

function openConfirm(action, p, text, okLabel) {
  pendingConfirm = { action: action, provider: p };
  var textEl = document.getElementById("cloud-confirm-text");
  if (textEl) textEl.textContent = text;
  var okBtn = document.getElementById("cloud-confirm-ok");
  if (okBtn) okBtn.textContent = okLabel;
  document.getElementById("cloud-confirm-overlay").classList.add("show");
}

function askDelete(p) {
  openConfirm("delete", p, _t("确定删除云端模型「") + (p.name || p.key) + _t("」？"), _t("删除"));
}

function askLLMPoolRevoke(p) {
  openConfirm("revoke", p, _t("确定撤销 llmPool 授权？撤销后将立即吊销 llmPool 中的客户端令牌，并移除本地的 llmpool provider。"), _t("撤销授权"));
}

function closeConfirm() {
  pendingConfirm = null;
  document.getElementById("cloud-confirm-overlay").classList.remove("show");
}

async function doConfirm() {
  var pending = pendingConfirm;
  pendingConfirm = null;
  document.getElementById("cloud-confirm-overlay").classList.remove("show");
  if (!pending) return;
  if (pending.action === "revoke") {
    await doLLMPoolRevoke(pending.provider);
    return;
  }
  await doDelete(pending.provider);
}

async function doDelete(p) {
  if (!p) return;
  if (isActiveProvider(p.key)) {
    var check = checkCloudModelSwitch("local", "Local Model", localContextWindow());
    if (!check.ok) {
      showToast(check.notice, true);
      return;
    }
  }
  try {
    await invoke("delete_cloud_provider", { key: p.key });
    var deactivated = await deactivateIfActive(p.key);
    await refreshProviders();
    if (!deactivated) return;
    showToast(_t("已删除云端模型: ") + (p.name || p.key), false);
  } catch (e) {
    showToast(friendlyError(e, { prefix: "删除失败: " }), true);
  }
}

function llmpoolRevokeErrorDetail(e) {
  var text = String(e || "");
  var idx = text.indexOf("{");
  if (idx === -1) return "";
  try {
    var data = JSON.parse(text.slice(idx));
    if (data && typeof data.message === "string") return data.message;
  } catch (_) {}
  return "";
}

async function doLLMPoolRevoke(p) {
  if (!p) return;
  if (isActiveProvider(p.key)) {
    var check = checkCloudModelSwitch("local", "Local Model", localContextWindow());
    if (!check.ok) {
      showToast(check.notice, true);
      return;
    }
  }
  try {
    await invoke("llmpool_auth_revoke");
    var deactivated = await deactivateIfActive(p.key);
    await refreshProviders();
    if (!deactivated) return;
    showToast(_t("已撤销 llmPool 授权"), false);
  } catch (e) {
    var detail = llmpoolRevokeErrorDetail(e);
    showToast(_t("撤销授权失败: ") + (detail || friendlyError(e)), true);
  }
}


function llmpoolMsg(text, isError) {
  var el = document.getElementById("cloud-llmpool-msg");
  if (!el) return;
  el.textContent = text || "";
  el.style.color = isError ? "#ef4444" : "";
}

function llmpoolShowStep(step) {
  var formEl = document.getElementById("cloud-llmpool-form");
  var successEl = document.getElementById("cloud-llmpool-success");
  var titleEl = document.getElementById("cloud-llmpool-title");
  if (formEl) formEl.style.display = step === "success" ? "none" : "";
  if (successEl) successEl.classList.toggle("show", step === "success");
  if (titleEl) titleEl.textContent = step === "success" ? _t("授权成功") : _t("llmPool 授权接入");
}

function renderLLMPoolSuccess(data) {
  var provider = (data && data.provider) || {};
  var providerEl = document.getElementById("cloud-llmpool-succ-provider");
  if (providerEl) {
    providerEl.textContent = (provider.name || "llmPool") + " · " + (provider.key || "llmpool");
  }
  var baseEl = document.getElementById("cloud-llmpool-succ-baseurl");
  if (baseEl) baseEl.textContent = provider.base_url || (data && data.base_url) || "";
  var modelsEl = document.getElementById("cloud-llmpool-succ-models");
  if (!modelsEl) return;
  modelsEl.replaceChildren();
  var models = provider.models || [];
  if (!models.length) {
    var empty = document.createElement("span");
    empty.className = "cloud-llmpool-success-value";
    empty.textContent = _t("暂无可用模型（请检查 llmPool 通道配置）");
    modelsEl.appendChild(empty);
    return;
  }
  models.forEach(function(m) {
    var chip = document.createElement("span");
    chip.className = "cloud-llmpool-model-chip";
    chip.textContent = m.id;
    modelsEl.appendChild(chip);
  });
}

function stopLLMPoolPoll() {
  if (state.llmpoolPollTimer !== null) {
    clearTimeout(state.llmpoolPollTimer);
    state.llmpoolPollTimer = null;
  }
}

function resetLLMPoolDialog() {
  stopLLMPoolPoll();
  state.llmpoolSeq++;
  state.llmpoolFlowId = null;
  llmpoolShowStep("form");
  var startBtn = document.getElementById("cloud-llmpool-start");
  if (startBtn) {
    startBtn.disabled = false;
    startBtn.textContent = _t("发起授权");
  }
  llmpoolMsg("", false);
}

function openLLMPoolDialog() {
  if (hasLLMPoolProvider()) {
    showToast(_t("已授权 llmPool，如需重新授权请先撤销授权"), true);
    return;
  }
  resetLLMPoolDialog();
  var hint = document.getElementById("cloud-llmpool-hint");
  if (hint) {
    hint.textContent = _t("点击「发起授权」将自动完成授权并写入 provider llmpool，无需后台批准。");
  }
  document.getElementById("cloud-llmpool-overlay").classList.add("show");
}

function closeLLMPoolDialog() {
  var flowId = state.llmpoolFlowId;
  var pending = state.llmpoolPollTimer !== null;
  resetLLMPoolDialog();
  document.getElementById("cloud-llmpool-overlay").classList.remove("show");
  if (pending && flowId) {
    invoke("llmpool_auth_cancel", { flowId: flowId }).catch(function() {});
  }
}

function scheduleLLMPoolPoll(seq, delay) {
  stopLLMPoolPoll();
  state.llmpoolPollTimer = setTimeout(function() { pollLLMPoolAuth(seq); }, delay || 300);
}

async function pollLLMPoolAuth(seq) {
  state.llmpoolPollTimer = null;
  if (seq !== state.llmpoolSeq || !state.llmpoolFlowId) return;
  var res;
  try {
    res = await invoke("llmpool_auth_status", { flowId: state.llmpoolFlowId });
  } catch (e) {
    if (seq !== state.llmpoolSeq) return;
    llmpoolMsg(_t("查询授权状态失败: ") + e, true);
    scheduleLLMPoolPoll(seq);
    return;
  }
  if (seq !== state.llmpoolSeq) return;
  if (!res || !res.state) {
    scheduleLLMPoolPoll(seq);
    return;
  }
  if (res.state === "pending") {
    llmpoolMsg(_t("正在自动完成授权…"), false);
    scheduleLLMPoolPoll(seq);
    return;
  }
  if (res.state === "authorized") {
    stopLLMPoolPoll();
    state.llmpoolFlowId = null;
    var startBtn = document.getElementById("cloud-llmpool-start");
    if (startBtn) {
      startBtn.disabled = false;
      startBtn.textContent = _t("发起授权");
    }
    await load();
    renderLLMPoolSuccess(res);
    llmpoolShowStep("success");
    showToast(_t("llmPool 授权成功"), false);
    return;
  }
  state.llmpoolFlowId = null;
  var btn = document.getElementById("cloud-llmpool-start");
  if (btn) {
    btn.disabled = false;
    btn.textContent = _t("发起授权");
  }
  var text = "";
  if (res.state === "denied") text = _t("授权被拒绝");
  else if (res.state === "expired") text = _t("授权已过期，请重新发起授权");
  else if (res.state === "canceled") text = _t("授权已取消");
  else text = res.message || _t("授权失败");
  llmpoolMsg(text, true);
}

async function startLLMPoolAuth() {
  var nameInput = $input("cloud-llmpool-name");
  var name = ((nameInput && nameInput.value) || "").trim();
  if (hasLLMPoolProvider()) {
    llmpoolMsg(_t("已授权 llmPool，如需重新授权请先撤销授权"), true);
    return;
  }
  var oldFlow = state.llmpoolFlowId;
  var seq = ++state.llmpoolSeq;
  stopLLMPoolPoll();
  state.llmpoolFlowId = null;
  llmpoolMsg(_t("正在向 llmPool 发起授权…"), false);
  var startBtn = document.getElementById("cloud-llmpool-start");
  if (startBtn) {
    startBtn.disabled = true;
    startBtn.textContent = _t("授权中…");
  }
  if (oldFlow) invoke("llmpool_auth_cancel", { flowId: oldFlow }).catch(function() {});
  var res;
  try {
    res = await invoke("llmpool_auth_start", { input: { base_url: LLMPOOL_BASE_URL, name: name } });
  } catch (e) {
    if (seq !== state.llmpoolSeq) return;
    if (startBtn) {
      startBtn.disabled = false;
      startBtn.textContent = _t("发起授权");
    }
    llmpoolMsg(_t("发起授权失败: ") + e, true);
    return;
  }
  if (seq !== state.llmpoolSeq) return;
  state.llmpoolFlowId = (res && res.flow_id) || null;
  if (!state.llmpoolFlowId) {
    if (startBtn) {
      startBtn.disabled = false;
      startBtn.textContent = _t("发起授权");
    }
    llmpoolMsg(_t("授权响应异常"), true);
    return;
  }
  llmpoolMsg(_t("正在自动完成授权…"), false);
  scheduleLLMPoolPoll(seq, 200);
}

function bindEvents() {
  document.getElementById("cloud-add-btn").addEventListener("click", openAddDialog);
  document.getElementById("cloud-llmpool-btn").addEventListener("click", openLLMPoolDialog);
  document.getElementById("cloud-llmpool-close").addEventListener("click", closeLLMPoolDialog);
  document.getElementById("cloud-llmpool-start").addEventListener("click", startLLMPoolAuth);
  document.getElementById("cloud-llmpool-done").addEventListener("click", closeLLMPoolDialog);
  document.getElementById("cloud-model-close").addEventListener("click", closeDialog);
  document.getElementById("cloud-model-submit").addEventListener("click", submitModel);

  var modelIdInput = document.getElementById("cloud-model-modelid");
  if (modelIdInput) {
    modelIdInput.addEventListener("click", function() { openModelIdMenu(false); });
    modelIdInput.addEventListener("input", function() { renderModelIdMenu(true); });
    modelIdInput.addEventListener("keydown", onModelIdKeydown);
  }
  document.addEventListener("mousedown", onModelIdDocMouseDown);
  document.addEventListener("scroll", onModelIdViewportChange, true);
  window.addEventListener("resize", onModelIdViewportChange);

  ["cloud-model-name", "cloud-model-modelid"].forEach(function(id) {
    var el = document.getElementById(id);
    if (el) el.addEventListener("input", updateKeyHint);
  });

  ["cloud-model-baseurl", "cloud-model-apikey"].forEach(function(id) {
    var el = document.getElementById(id);
    if (el) el.addEventListener("change", fetchModelIds);
  });
  document.getElementById("cloud-confirm-close").addEventListener("click", closeConfirm);
  document.getElementById("cloud-confirm-cancel").addEventListener("click", closeConfirm);
  document.getElementById("cloud-confirm-ok").addEventListener("click", doConfirm);
}

function onCloudModelsFocus() {
  if (document.visibilityState === "hidden") return;
  load();
}

export default {
  template,




  mount(root, params) {
    root.innerHTML = template;
    state.editingKey = null;
    bindEvents();
    window.addEventListener("focus", onCloudModelsFocus);
    load();

    if (params && params.add === "1") openAddDialog();
  },
  unmount() {
    state.seq++;
    state.fetchSeq++;
    window.removeEventListener("focus", onCloudModelsFocus);
    if (state.closeTimer !== null) { clearTimeout(state.closeTimer); state.closeTimer = null; }
    if (toastTimer !== null) { clearTimeout(toastTimer); toastTimer = null; }
    if (state.llmpoolFlowId && state.llmpoolPollTimer !== null) {
      invoke("llmpool_auth_cancel", { flowId: state.llmpoolFlowId }).catch(function() {});
    }
    stopLLMPoolPoll();
    state.llmpoolFlowId = null;
    state.llmpoolSeq++;
    document.removeEventListener("mousedown", onModelIdDocMouseDown);
    document.removeEventListener("scroll", onModelIdViewportChange, true);
    window.removeEventListener("resize", onModelIdViewportChange);
    closeModelIdMenu();
  },
};
