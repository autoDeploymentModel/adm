// Agent SPA 视图入口 —— 会话列表 + 聊天界面 + 设置弹窗（HTTP API + SSE 驱动）
// 模板 / 共享状态 / 各功能逻辑拆分在 ./agent/ 子模块（原生 ESM，无编译步骤）

import { t as _t } from "../i18n.js";
import { ensureServer, loadSettings, toAgentSettingsView, patchSettings } from "../settings.js";
import { template } from "./agent/template.js";
import { S, invoke, listen, store } from "./agent/store.js";
import { log, setLogEnabled } from "./agent/log.js";
import { api } from "./agent/api.js";
import { generateUUID, isFullyAtBottom, autoResize, $input, modelContextWindow, getRequestReasoningEffort } from "./agent/utils.js";
import { updateStatusBar, updateContextUsage, updateSendButton, exitManualScrollMode, startSendSafetyTimer, clearSendSafetyTimer, showError, showWarning, showInfo, showConfirm, showCopyPasteMenu, updateScrollBottomBtn, reportError, showInitProgress, hideInitProgress } from "./agent/ui.js";
import { loadConversations, selectConversation, newConversation, clearAllConversations, toggleOutlinePanel, setOutlinePanelOpen, renderConversationList } from "./agent/session.js";
import { syncWorkingIndicator, onAreaScroll, scrollChatToBottom, beginSelectGuard, endSelectGuard, resetSelectGuard, renderMessages, applyLiveReasoningMode } from "./agent/render.js";
import { sendMessage, cancelCurrentRun, sendMessageWithFiles } from "./agent/send.js";
import { setupSSEListener, cancelScheduledLoadTools, cancelRunCompleteFallback, cancelDiscardFallback } from "./agent/sse.js";
import { loadTools, activateToolsTab } from "./agent/tools.js";
import { switchModel, refreshServerProviders, resolveAgentModel, updateModelDropdown, updateModelBtn, refreshAgentInfo, setAddCloudModelHandler } from "./agent/model.js";
import { enableAutoCompact, updateWorkspaceSelector, toggleWorkDirDropdown, closeWorkDirDropdown, validateWorkDirs } from "./agent/workspace.js";
import { showSettings, hideSettings, updateSettingsUI, renderVisionModelSelect, BUILTIN_VISION_KEY } from "./agent/settings_dialog.js";
import { addPendingFiles, parseUriListPaths, addPastedPaths, looksLikeFilePath } from "./agent/attach.js";
import { bindSkillSelectorEvents, initSkillSelector, clearAttachedSkillsAfterSend } from "./agent/skill_selector.js";
import { bindCompactBtnEvents } from "./agent/compact.js";
import { initUndo } from "./agent/undo.js";
import { initMcpDialogUI } from "./agent/mcp_dialog.js";
import { initPdfBatching, reconcilePdfBatching } from "./agent/pdf_batch.js";
import { bindDecisionModeEvents, updateDecisionModeUI, applyDecisionModesFromSettings } from "./agent/decision_mode.js";
import { bindReasoningSelectorEvents, updateReasoningUI } from "./agent/reasoning.js";
import { initProjectMemoryUI } from "./agent/memory.js";

// ===== 初始化 =====
//
// 阶段拆解（按依赖关系，越往下越靠后）：
//   Phase A: ensureServer + GET /v1/settings，并与 check_adm_agent / scan_local_models /
//            list_cloud_providers 并行；validateWorkDirs 独立 fire-and-forget
//   Phase B/C: 工作区创建/复用（invoke("create_workspace")，同时注册桌面会话 + SSE 转发；
//            随后 invoke("switch_workspace") 激活）→ 服务端 provider 列表（依赖 workspace_id）
//   Phase D: Agent 初始化（/agent/init + /agent），随后 syncModeToServer + enableAutoCompact 并行
//   Phase E: 订阅 SSE → 加载会话列表 + 加载工具列表（可并行）
//   Phase F: UI 收尾
//
// 关键不变式：
// - 每个 await 之前都校验 seq !== S.initSeq，防止页面切走/重新挂载后旧 init 继续推进
// - 整个 init 体包在 try/finally 里，finally 必跑 hideInitProgress()：
//   ① 任何 await 意外抛出（即便未被业务 catch 吞掉）也能保证 loading UI 不残留
//   ② 早期 return 分支会先显式 hide 一次，finally 再 hide 一次也无副作用（idempotent）
// - 异常分支必须先 hideInitProgress() 再 return，避免红色错误 + 进度条并存
async function init() {
  var seq = ++S.initSeq;
  console.log("[agent] init() 开始, seq:", seq);
  S.clientId = crypto.randomUUID ? crypto.randomUUID() : generateUUID();

  showInitProgress(_t("正在加载配置..."));

  try {
    await _doInit(seq);
  } catch (e) {
    // 通常情况下各阶段都自带防御（try/catch / .catch / 内部 allSettled），
    // 但仍不能排除意外抛出（例如 store.setActive 在 workspace 异常状态下的 nil 引用、
    // DOM 操作遇到 detached 节点等）。这里兜底显示错误 + finally 清 loading UI。
    console.error("[agent] init() 未捕获异常:", e);
    reportError(e, { prefix: _t("Agent 页面初始化失败: ") });
    updateStatusBar("error", null, 0);
  } finally {
    // 无论成功/失败/异常，loading UI 必须被清掉。
    // hideInitProgress() 内部 idempotent + 兜底替换残留骨架，重复调用安全。
    // 关键：仅当自己仍是最新 init（seq 未被 unmount/新 mount 递增）时才收尾，
    // 否则会误清「快速切走再切回后」新 init 正在展示的进度条与骨架。
    if (seq === S.initSeq) hideInitProgress();
  }
}

// init 的实际流水线，单独拆出来便于 try/finally 包裹
async function _doInit(seq) {

  // ===== Phase A: ensureServer + GET /v1/settings，与服务无关步骤并行 =====
  var [bootRes, admAgentRes, scanModelsRes, cloudProvidersRes] =
    await Promise.allSettled([
      (async function() {
        await ensureServer();
        var snapshot = await loadSettings({ force: true });
        return { snapshot: snapshot, settings: toAgentSettingsView(snapshot) };
      })(),
      invoke("check_adm_agent"),
      invoke("scan_local_models"),
      invoke("list_cloud_providers"),
    ]);

  if (seq !== S.initSeq) return;

  // admAgent 二进制缺失 = 致命（安装损坏）
  if (admAgentRes.status !== "fulfilled" || !admAgentRes.value || !admAgentRes.value.exists) {
    hideInitProgress();
    showError(_t("未找到 admAgent 组件（应随安装包内置），请重新安装 ADM"));
    updateStatusBar("error", null, 0);
    return;
  }

  if (bootRes.status !== "fulfilled" || !bootRes.value) {
    hideInitProgress();
    reportError(bootRes.status === "rejected" ? bootRes.reason : new Error("Agent 服务未就绪"), { prefix: _t("启动 Agent 服务失败: ") });
    updateStatusBar("error", null, 0);
    return;
  }

  // 设置（服务端 /v1/settings 快照映射的兼容视图，只读使用）
  S.settings = bootRes.value.settings || {};
  S.serverInfo = { host: "", workspace_id: "" };
  await applyDecisionModesFromSettings(bootRes.value.snapshot);
  if (seq !== S.initSeq) return;
  setLogEnabled(!!S.settings.debug_logging);
  updateStatusBar("ready", null, 0);

  // 解析 workdir / 本地模型 / 云端 provider（默认工作目录来自 /v1/settings 快照）
  var workdir = S.settings.agent_workdir || "";
  S.localModels = (scanModelsRes.status === "fulfilled" && Array.isArray(scanModelsRes.value)) ? scanModelsRes.value : [];
  S.providers = (cloudProvidersRes.status === "fulfilled" && Array.isArray(cloudProvidersRes.value)) ? cloudProvidersRes.value : [];

  // 工作目录校验（与上述步骤独立；fire-and-forget，失败仅 warn）
  validateWorkDirs().catch(function(e) { console.warn("[agent] validateWorkDirs 失败:", e); });

  // ===== Phase B/C: 工作区创建/拉取 → 服务端 provider 列表 =====
  // refreshServerProviders 依赖 S.serverInfo.workspace_id（由 setupWorkspace 写入），
  // 必须在其后调用：并行时 workspace_id 仍为空会直接 return false，云端 provider 不加载。
  showInitProgress(_t("正在加载工作区..."));
  await setupWorkspace(workdir).catch(function(e) {
    console.warn("[agent] setupWorkspace 失败:", e);
  });
  if (seq !== S.initSeq) return;
  await refreshServerProviders().catch(function(e) {
    console.warn("[agent] refreshServerProviders 失败:", e);
  });
  if (seq !== S.initSeq) return;

  // ===== Phase D: Agent 初始化（依赖 workspace）=====
  if (S.serverInfo.workspace_id) {
    showInitProgress(_t("正在初始化 Agent..."));
    try {
      await api("POST", "/v1/workspaces/" + S.serverInfo.workspace_id + "/agent/init");
    } catch (e) {
      // 不阻塞流程（可能已初始化过 / 服务端瞬时未就绪），但不再静默：
      // coordinator 构建失败会导致对话时报「agent coordinator not initialized」，
      // 提前提示让用户知道（发送消息时会自动重试 init，见 send.js）
      console.warn("[agent] /agent/init 失败:", e);
      showWarning(_t("Agent 初始化失败，对话可能暂时无法进行（发送时会自动重试）"));
    }

    // Agent 信息 / 权限模式同步 / 自动压缩彼此独立：并行发出（init 之后才有效），
    // 不再逐个 await —— 每次挂载省下两轮往返
    await Promise.all([
      (async function() {
        try {
          var info = await api("GET", "/v1/workspaces/" + S.serverInfo.workspace_id + "/agent");
          store.setAgentInfo(S.serverInfo.workspace_id, info);
          var ctxLen = modelContextWindow(info && info.model);
          if (ctxLen) {
            store.setContextUsage(S.serverInfo.workspace_id, S.contextUsage.used, ctxLen, S.contextUsage.estimated);
          }
          updateContextUsage();
          // 启动以 /v1/settings 的 agent.model 与 /agent 返回为准：仅同步按钮与面板展示
          updateModelBtn();
          updateReasoningUI();
          updateSettingsUI();
        } catch (e) {
          console.warn("[agent] 获取 agentInfo 失败:", e);
        }
      })(),
      // 全局默认开启自动压缩（Compact 模式）；权限模式由服务端固定 YOLO，无需同步。
      enableAutoCompact().catch(function(e) { console.warn("[agent] enableAutoCompact 失败:", e); }),
    ]);
    // 当前工作区已完成首访初始化，之后切回走热切换（不再误判首访/重复 /agent/init）
    store.markAgentInitialized(S.serverInfo.workspace_id);
  }
  if (seq !== S.initSeq) return;

  // ===== Phase E: 订阅 SSE + 加载会话列表 + 加载工具列表 =====
  showInitProgress(_t("正在加载会话与工具..."));
  // 重新挂载时模板默认 Skill tab 高亮，同步重置状态
  S.toolsTab = "skill";

  // setupSSEListener 必须先于 loadConversations：selectConversation 会 POST /current-session
  // 上报在场会话，服务端要求该 client_id 已挂活跃 SSE 流，否则返回 404 client not attached
  await setupSSEListener();
  if (seq !== S.initSeq) return;

  await Promise.all([
    loadConversations(true),
    loadTools(),
  ]);
  if (seq !== S.initSeq) return;

  // ===== Phase F: UI 收尾 =====
  // 工具 tab 切换（Skill / LSP / MCP）
  var toolsTabs = document.getElementById("agent-tools-tabs");
  if (toolsTabs) {
    toolsTabs.addEventListener("click", function(e) {
      var target = /** @type {HTMLElement} */ (e.target);
      var tab = target.closest ? target.closest(".tools-tab") : null;
      if (!tab) return;
      var mode = /** @type {"skill" | "lsp" | "mcp"} */ (tab.getAttribute("data-tab"));
      if (!mode || mode === S.toolsTab) return;
      activateToolsTab(mode);
    });
  }

  updateModelDropdown();
  updateSettingsUI();
  updateDecisionModeUI();
  updateReasoningUI();
  if (seq !== S.initSeq) return;

  // 异步加载用户技能列表（不阻塞 init 主体；首屏渲染已含空态占位）
  initSkillSelector().catch(function(e) { console.warn("[agent] initSkillSelector 失败:", e); });

  // 发送态对账：S 是模块级状态，isSending/activeRun 跨挂载周期残留；
  // unmount 期间 SSE 监听器已解绑，run_complete 在页面切走时到达会永久丢失，
  // 重新挂载后必须以服务端 is_busy 为准校准，否则「正在思考」永远卡住
  await reconcileSendingState();

  // PDF 批次泵对账：页面切走期间 run_complete 会丢（见上），按服务端 is_busy
  // 决定续跑剩余批次（已空闲 = 事件丢失）或终止（目标会话已切换）
  await reconcilePdfBatching();

  // 检查项目初始化引导（fire-and-forget；内部已自带 try/catch，加 .catch 仅防
  // 意外 throw 时变成未处理 promise rejection；不影响 init 主体）
  checkProjectInit().catch(function(e) { console.warn("[agent] checkProjectInit 异常:", e); });
  // 进度条由 init() 的 finally 统一收尾，这里无需手动 hide
}

// 工作区创建 / 拉取：根据 workdir 找到匹配的 workspace，若无则创建。
// 仅依赖 S.serverInfo.host，调用前必须确保服务已启动（Phase B 之后）。
// 单独拆出是为了让 Phase C 能与 refreshServerProviders 并行。
async function setupWorkspace(workdir) {
  try {
    if (workdir) {
      // 通过桌面后端创建或复用工作区：服务端按 path 去重，后端同时注册会话并启动
      // 独立 SSE 转发（agent_subscribe_events / switch_workspace 依赖该会话）。
      try {
        const wsInfo = await invoke("create_workspace", { path: workdir, clientId: S.clientId });
        if (!wsInfo || !wsInfo.workspace_id) throw new Error("server returned no workspace id");
        // 复用已有会话时后端返回原 client_id（旧 SSE 流仍挂在它上面），同步 S.clientId
        if (wsInfo.client_id) S.clientId = wsInfo.client_id;
        S.workspaceInfo = { id: wsInfo.workspace_id, path: workdir, name: workdir.split(/[\\/]/).pop() };
        // 更新 serverInfo 的 workspace_id / host
        S.serverInfo.workspace_id = wsInfo.workspace_id;
        if (wsInfo.host) S.serverInfo.host = wsInfo.host;
        // 激活 workspace（Rust active_workspace_id / Go manager.active），
        // 供配置热重载、SyncCaps、iLink 跟随等读取当前工作区
        try { await invoke("switch_workspace", { workspaceId: wsInfo.workspace_id }); } catch (_) {}
        // 必须用 setActive 而非 registerWorkspace：setActive 会设置
        // store.activeWsId 并把 S 绑定到该 workspace（bindToS 同步 S.activeWsId）。
        // 否则 store.activeWsId 保持 null —— startRun/completeRun 的 bindToS
        // 不执行、首次切换时旧 workspace 状态不会被保存（切回即丢失）。
        store.setActive(S.workspaceInfo.id);
      } catch (_) {
        S.workspaceInfo = { path: workdir, name: workdir.split(/[\\/]/).pop() };
        // 兜底：workspace 列表/创建 API 失败时，激活 Rust 端默认 workspace，
        // 保证 store.activeWsId 非 null。否则 store 各 setter（setCurrentConvId 等）
        // 因 workspace 未注册而静默失败，loadConversations 会陷入无限创建会话的死循环
        if (S.serverInfo && S.serverInfo.workspace_id) {
          store.setActive(S.serverInfo.workspace_id);
        }
      }
    } else {
      S.workspaceInfo = { path: "默认", name: _t("默认工作区") };
      // 同上兜底：workdir 为空时也确保状态机有激活的 workspace
      if (S.serverInfo && S.serverInfo.workspace_id) {
        store.setActive(S.serverInfo.workspace_id);
      }
    }
    // 记录 path → wsId 映射，供 remove_workdir / validate_workdirs 清理状态池使用
    if (S.workspaceInfo && S.workspaceInfo.id && S.workspaceInfo.path && S.workspaceInfo.path !== "默认") {
      S.wsIdByPath[S.workspaceInfo.path] = S.workspaceInfo.id;
    }
    updateWorkspaceSelector();
    updateStatusBar("ready", workdir, S.contextUsage.used);
  } catch (_) {
    S.workspaceInfo = { path: "默认", name: _t("默认工作区") };
    if (S.serverInfo && S.serverInfo.workspace_id) {
      store.setActive(S.serverInfo.workspace_id);
    }
  }
}

// 重新挂载后校准残留的发送态。
//
// 难点：发送后到模型真正产出 token 之间有「启动窗口」（服务端 readyWg/UpdateModels、
// 本地模型加载，可达数秒）。旧版 admAgent 在此窗口内 is_busy=false，单次快照会把
// 「仍在启动的运行」误判为已结束、抹掉指示器（日志实测：is_busy=false 后 4s 才出首个 token）。
//
// 策略：SSE 已在此前重订，运行若仍活跃，其 run_complete 结束时必会到达并收尾发送态。
// 因此这里乐观保留发送态与指示器，只有在「服务端不忙 且 最后一条已是完成的助手轮次」
// （即运行确已在切走期间结束、run_complete 丢失）时才重置。这样无论后端新旧都正确。
async function reconcileSendingState() {
  if (!S.isSending) return;
  var run = S.activeRun;
  if (!run) {
    // 本会话只有排队轮次（消息已发出、服务端尚未开始执行）：登记必须保留，
    // 等本会话的消息事件到达时由 promoteQueuedRun 接管，不能在此抹掉
    if (S.currentConvId && store.isQueued(store.activeWsId, S.currentConvId)) {
      updateSendButton();
      renderConversationList();
      return;
    }
    // 当前会话没有活动运行：可能是「本会话已结束、同工作区其它会话还在跑」，
    // 或残留的运行登记已无对应会话。只清本会话（无会话可定位时才整体清理），
    // 避免把并行运行的其它会话一起抹掉。
    if (S.currentConvId) store.cancelRun(store.activeWsId, S.currentConvId);
    else store.cancelRun(store.activeWsId);
    updateSendButton();
    renderConversationList();
    if (!S.isSending) updateStatusBar("ready", null, S.contextUsage.used);
    return;
  }

  // 先乐观恢复运行态 UI（指示器/按钮是纯 DOM，重新挂载后不会随 S 残留）
  updateSendButton();
  syncWorkingIndicator();
  startSendSafetyTimer();

  var busy = true; // 查询失败时保守当作仍在运行，交由 SSE / 安全计时器兜底
  try {
    var sess = await api("GET", "/v1/workspaces/" + run.workspaceId + "/sessions/" + run.sessionId);
    busy = !!(sess && sess.is_busy);
  } catch (_) {}
  if (S.activeRun !== run) return; // 期间已被 SSE/取消收尾
  console.log("[agent] reconcile 对账: is_busy=" + busy + " lastFinished=" + lastAssistantTurnFinished());

  // 仅当服务端确认不忙、且消息区已存在完成的助手轮次时，才认定运行已结束并重置。
  // 启动窗口内（尚无助手输出）即便 is_busy=false 也保留指示器，等待 SSE 流继续。
  // 只注销当前会话的运行：同工作区并行运行的其它会话不受影响
  if (!busy && lastAssistantTurnFinished()) {
    console.warn("[agent] 挂载对账：运行会话已结束，重置发送态");
    store.cancelRun(run.workspaceId, run.sessionId);
    if (!S.isSending) {
      clearSendSafetyTimer();
      updateStatusBar("ready", null, S.contextUsage.used);
    }
    updateSendButton();
    renderConversationList();
  }
}

// 当前消息列表的最后一条是否为「已完成的助手轮次」（带 finish part）。
// 运行结束时助手消息以 finish 收尾；用于判断运行是否已在页面切走期间结束。
function lastAssistantTurnFinished() {
  var msgs = S.messages;
  if (!Array.isArray(msgs) || msgs.length === 0) return false;
  var last = msgs[msgs.length - 1];
  if (!last || last.role !== "assistant") return false;
  return Array.isArray(last.parts) && last.parts.some(function(p) { return p && p.type === "finish"; });
}

// ===== admAgent server 意外退出自愈 =====
// 后端 SSE 转发循环检测到 admAgent 进程消失时 emit "agent-server-died"，
// 这里防重入地重跑一遍 init（重启 server、恢复工作区与会话）
var serverRestarting = false;

// 重启 Agent 服务并恢复工作区/会话（防重入），init() 负责最终收尾。
// 供意外退出自愈复用；MCP 配置变更后（mcp_dialog.js 动态导入）也走这里。
export async function restartAgentService() {
  if (serverRestarting) return;
  serverRestarting = true;
  try {
    // 运行中的任务会随服务重启中断：先清本地运行态，避免按钮/指示器残留
    store.cancelRun(store.activeWsId);
    updateSendButton();
    clearSendSafetyTimer();
    // 主动重启时先停掉旧服务，避免 start_agent_server 复用仍在运行的会话
    await invoke("stop_agent_server").catch(function() {});
    // 自愈流程与首次 init 共享同一进度条，init() 的 finally 会负责收尾
    showInitProgress(_t("正在重启 Agent 服务..."));
    await init();
  } finally {
    serverRestarting = false;
  }
}

async function handleServerDied() {
  if (serverRestarting) return;
  console.warn("[agent] admAgent server 意外退出，自动重启中...");
  showError(_t("admAgent 服务异常退出，正在自动重启..."));
  updateStatusBar("error", null, S.contextUsage.used);
  try {
    await restartAgentService();
  } catch (e) {
    console.error("[agent] admAgent 自动重启失败:", e);
    reportError(e, { prefix: _t("admAgent 自动重启失败: ") });
  }
}

// ===== admAgent.json 损坏恢复后的自愈 =====
// 后端检测到配置文件损坏时弹原生对话框引导从备份恢复；恢复成功 emit
// "agent-config-restored"：若服务此前因配置损坏未能启动（init 在启动阶段
// 失败返回），在这里重跑 init 把服务带起来；服务已在运行则仅提示
// （后端已触发 /config/set 热重载）。
var configRestoreHandling = false;
async function handleConfigRestored(ev) {
  if (configRestoreHandling) return;
  configRestoreHandling = true;
  try {
    var payload = (ev && ev.payload) || {};
    if (!payload.ok) {
      showError(_t("admAgent 配置文件恢复失败: ") + (payload.error || ""));
      return;
    }
    showInfo(_t("admAgent 配置文件已从备份恢复，服务配置已重新加载"));
    if (!S.serverInfo || !S.serverInfo.workspace_id) {
      await init();
    } else {
      refreshAgentInfo().catch(function() {});
    }
  } catch (e) {
    console.error("[agent] 配置恢复后的自愈失败:", e);
  } finally {
    configRestoreHandling = false;
  }
}

// ===== 事件绑定 =====
function bindEvents() {
  // PDF 批次泵的发送函数注入（send.js 与 pdf_batch.js 互相依赖，用注入避免模块循环）
  initPdfBatching(sendMessageWithFiles);
  // 新会话
  document.getElementById("agent-new-chat").addEventListener("click", newConversation);
  // 一键清除所有对话（当前工作区）
  document.getElementById("agent-conv-clear-all").addEventListener("click", clearAllConversations);

  // 微信消息开关（模型选择旁）：开 = 微信 Bot 消息注入当前打开的会话
  // 只有微信 Bot 服务已启动（state===running）才允许开启；未启动弹提示引导去设置页。
  (function() {
    var wxBtn = document.getElementById("agent-wx-follow-btn");
    if (!wxBtn) return;
    // 读取持久化的开关状态（仅当服务运行中时才显示为开）
    invoke("get_ilink_status").then(function(st) {
      wxBtn.classList.toggle("on", !!(st && st.follow && st.state === "running"));
    }).catch(function() {});
    wxBtn.addEventListener("click", async function() {
      var turningOn = !wxBtn.classList.contains("on");
      if (turningOn) {
        // 开启前先确认微信 Bot 服务已绑定且运行中
        var st = null;
        try { st = await invoke("get_ilink_status"); } catch (_) {}
        if (!st || !st.bound || st.state !== "running") {
          showConfirm(_t("微信 Bot 服务未启动。请先到「设置 → 微信 Bot」扫码绑定并启动服务，再开启微信消息接收。"), function() {});
          return; // 不打开开关
        }
      }
      wxBtn.classList.toggle("on", turningOn);
      try {
        await invoke("set_ilink_follow", { enabled: turningOn });
      } catch (e) {
        wxBtn.classList.toggle("on", !turningOn); // 失败回滚显示
        reportError(e, { prefix: _t("切换微信消息开关失败: ") });
      }
    });
  })();

  // 悬浮「对话记录导航」按钮：点击展开/收起右侧消息大纲面板
  var outlineFab = document.getElementById("agent-outline-fab");
  if (outlineFab) {
    outlineFab.addEventListener("click", function(e) {
      e.stopPropagation();
      toggleOutlinePanel();
    });
  }
  var outlineClose = document.getElementById("agent-outline-close");
  if (outlineClose) {
    outlineClose.addEventListener("click", function(e) {
      e.stopPropagation();
      setOutlinePanelOpen(false);
    });
  }
  // 点击面板外区域自动收起（包括消息区 / 输入区等）
  // 用具名函数保存以便 unmount 通过 S.unlisteners 解绑（每次 mount 都重新注册，
  // 切回 agent 视图时不会泄漏堆积）
  function onDocClickForOutline(e) {
    var panel = document.getElementById("agent-outline-panel");
    var fab = document.getElementById("agent-outline-fab");
    if (!panel || !fab || !panel.classList.contains("show")) return;
    if (panel.contains(e.target) || fab.contains(e.target)) return;
    setOutlinePanelOpen(false);
  }
  function onDocKeydownForOutline(e) {
    if (e.key === "Escape") setOutlinePanelOpen(false);
  }
  document.addEventListener("click", onDocClickForOutline);
  document.addEventListener("keydown", onDocKeydownForOutline);
  S.unlisteners.push(function() {
    document.removeEventListener("click", onDocClickForOutline);
    document.removeEventListener("keydown", onDocKeydownForOutline);
  });

  // 设置按钮 (在侧栏底部)
  document.getElementById("agent-settings-btn").addEventListener("click", showSettings);
  document.getElementById("agent-settings-close").addEventListener("click", hideSettings);
  // 项目记忆弹窗交互（toolbar 按钮 / 条目增删改 / 压缩时自动提取开关）
  initProjectMemoryUI();

  // 工作区选择器点击 → 下拉列表
  var wsSelector = document.getElementById("agent-workspace-selector");
  if (wsSelector) {
    wsSelector.style.cursor = "pointer";
    wsSelector.addEventListener("click", function(e) {
      e.stopPropagation();
      toggleWorkDirDropdown();
    });
  }

  // 设置项即时生效：任一字段变更立即应用并持久化（无保存/取消按钮）。
  // 推理强度已移到工具栏模型选择右侧（reasoning.js 自行处理改值+推送）
  ["settings-debug-logging", "settings-temperature", "settings-vision-model", "settings-allow-all-tools", "settings-lsp-enabled", "settings-browser-enabled", "settings-browser-headless", "settings-live-reasoning"].forEach(function(id) {
    $input(id).addEventListener("change", applySettings);
  });

  // 日志操作：桌面端（adm-desktop.jsonl）与服务端（admAgent.jsonl）路径不同，分别打开；
  // 清空按钮删除两侧日志与轮转备份，必须二次确认。
  document.getElementById("settings-open-desktop-log").addEventListener("click", async function() {
    try {
      await invoke("open_desktop_log_dir");
    } catch (e) {
      reportError(e, { prefix: _t("打开桌面日志目录失败: ") });
    }
  });
  document.getElementById("settings-open-server-log").addEventListener("click", async function() {
    try {
      await invoke("open_server_log_dir");
    } catch (e) {
      reportError(e, { prefix: _t("打开服务端日志失败: ") });
    }
  });
  document.getElementById("settings-clear-logs").addEventListener("click", function() {
    showConfirm(_t("确定清空所有日志？桌面端与服务端日志（含轮转备份）将被删除，不可恢复"), async function() {
      try {
        await invoke("clear_all_logs");
        showInfo(_t("已清空所有日志"));
      } catch (e) {
        reportError(e, { prefix: _t("清空日志失败: ") });
      }
    });
  });

  // 从所有设置弹窗字段读取并保存（即时生效，弹窗保持打开）：只 PATCH 变化的字段
  async function applySettings() {
    var tempRaw = $input("settings-temperature").value;
    var tempVal = tempRaw === "" ? null : parseFloat(tempRaw);
    if (tempVal !== null && (!Number.isFinite(tempVal) || tempVal < 0 || tempVal > 1)) {
      tempVal = typeof S.settings.agent_temperature === "number" ? S.settings.agent_temperature : null;
    }
    var vision = $input("settings-vision-model").value || BUILTIN_VISION_KEY;
    var allowAll = $input("settings-allow-all-tools").checked;
    var lsp = $input("settings-lsp-enabled").checked;
    var browserEnabled = $input("settings-browser-enabled").checked;
    var browserHeadless = $input("settings-browser-headless").checked;
    var liveReasoning = $input("settings-live-reasoning").checked;
    var debugLogging = $input("settings-debug-logging").checked;

    var agentPatch = {};
    if (vision !== (S.settings.agent_vision_model || BUILTIN_VISION_KEY)) agentPatch.vision_model = vision;
    if (allowAll !== (S.settings.agent_allow_all_tools === true)) agentPatch.allow_all_tools = allowAll;
    if (lsp !== (S.settings.agent_lsp_enabled !== false)) agentPatch.lsp_enabled = lsp;
    if (browserEnabled !== (S.settings.agent_browser_enabled === true)) agentPatch.browser_enabled = browserEnabled;
    if (browserHeadless !== (S.settings.agent_browser_headless !== false)) agentPatch.browser_headless = browserHeadless;

    var prevTemp = typeof S.settings.agent_temperature === "number" ? S.settings.agent_temperature : null;
    var tempChanged = tempVal !== prevTemp && !(tempVal === null && prevTemp === null);
    if (tempChanged) {
      // 采样温度属于 agent.model：需带完整 provider/model/reasoning_effort
      var selectedKey = S.settings.agent_default_provider || "local";
      var resolved = resolveAgentModel(selectedKey);
      var modelCfg = { provider: resolved.provider, model: resolved.model };
      modelCfg.reasoning_effort = getRequestReasoningEffort(S.settings.agent_thinking_enabled, S.settings.agent_reasoning_effort);
      // 显式发送 temperature（清空时为 null）：服务端仅在字段为 null 时删除温度
      modelCfg.temperature = tempVal;
      agentPatch.model = modelCfg;
    }

    var patch = {};
    if (Object.keys(agentPatch).length > 0) patch.agent = agentPatch;
    var liveReasoningChanged = liveReasoning !== (S.settings.agent_live_reasoning === true);
    if (liveReasoningChanged) patch.ui = { live_reasoning: liveReasoning };
    var debugChanged = debugLogging !== (S.settings.debug_logging === true);
    if (debugChanged) patch.debug = { logging: debugLogging };
    if (Object.keys(patch).length === 0) return;

    try {
      await patchSettings(patch);
    } catch (e) {
      reportError(e, { prefix: _t("保存设置失败: ") });
      updateSettingsUI();
      return;
    }

    // 写入成功后同步内存兼容视图
    if (agentPatch.vision_model !== undefined) S.settings.agent_vision_model = vision;
    if (agentPatch.allow_all_tools !== undefined) S.settings.agent_allow_all_tools = allowAll;
    if (agentPatch.lsp_enabled !== undefined) S.settings.agent_lsp_enabled = lsp;
    if (agentPatch.browser_enabled !== undefined) S.settings.agent_browser_enabled = browserEnabled;
    if (agentPatch.browser_headless !== undefined) S.settings.agent_browser_headless = browserHeadless;
    if (tempChanged) S.settings.agent_temperature = tempVal;

    if (liveReasoningChanged) {
      S.settings.agent_live_reasoning = liveReasoning;
      renderMessages();
      applyLiveReasoningMode();
    }
    if (debugChanged) {
      // 配置已由服务端保存：成功后切换本机桌面日志级别（本机执行器，不写配置）
      try {
        await invoke("set_debug_logging", { enabled: debugLogging });
        setLogEnabled(debugLogging);
        S.settings.debug_logging = debugLogging;
      } catch (e) {
        console.warn("[agent] 切换本机调试日志失败:", e);
        reportError(e, { prefix: _t("开启调试日志失败: ") });
      }
    }
    updateModelBtn();
  }

  // 云端模型管理已独立成页（底部导航「云端模型」）：模型下拉底部的「+ 添加云端模型」
  // 入口直接跳转过去并自动打开添加弹窗（Agent 运行中由路由拦截，不离开本页）
  setAddCloudModelHandler(function() {
    location.hash = "#/cloud?add=1";
  });

  // 模型下拉
  document.getElementById("agent-model-btn").addEventListener("click", function(e) {
    e.stopPropagation();
    updateModelDropdown();
    // 异步刷新服务端 provider 列表（含内置模型），完成后重渲染
    refreshServerProviders().then(function() {
      updateModelDropdown();
      renderVisionModelSelect();
    });
    // 互斥：打开模型下拉时关闭技能/决策/推理强度下拉
    var skillDd = document.getElementById("agent-skill-dropdown");
    if (skillDd) skillDd.classList.remove("show");
    var decisionDd = document.getElementById("agent-decision-mode-dropdown");
    if (decisionDd) decisionDd.classList.remove("show");
    var reasoningDd = document.getElementById("agent-reasoning-dropdown");
    if (reasoningDd) reasoningDd.classList.remove("show");
    document.getElementById("agent-model-dropdown").classList.toggle("show");
  });
  var closeToolbarDropdowns = function() {
    var dd = document.getElementById("agent-model-dropdown");
    var decisionDd = document.getElementById("agent-decision-mode-dropdown");
    var reasoningDd = document.getElementById("agent-reasoning-dropdown");
    if (dd) dd.classList.remove("show");
    if (decisionDd) decisionDd.classList.remove("show");
    if (reasoningDd) reasoningDd.classList.remove("show");
  };
  document.addEventListener("click", closeToolbarDropdowns);
  S.unlisteners.push(function() {
    document.removeEventListener("click", closeToolbarDropdowns);
  });

  bindDecisionModeEvents();
  bindReasoningSelectorEvents();

  // 技能下拉（用户/项目技能，选中后随下一条消息发送）
  bindSkillSelectorEvents();

  // MCP 管理（MCP tab 添加按钮 + 列表点击编辑 + 添加/修改弹窗）
  initMcpDialogUI();

  // 附件按钮
  document.getElementById("agent-attach-btn").addEventListener("click", function() {
    var input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    // 仅支持图片 + 文本类 + PDF 附件（与 attach.js 白名单一致）；PDF 由前端转成图片后发送，其余格式提示"暂不支持"
    input.accept = "image/*,.pdf,.txt,.log,.md,.markdown,.json,.csv,.xml,.yaml,.yml,.ini,.conf,.env,.sql,.js,.mjs,.ts,.py,.go,.rs,.java,.c,.h,.cpp,.hpp,.cs,.php,.rb,.sh,.bat,.ps1,.html,.css,.scss";
    // 必须挂到 DOM 上，否则 macOS WKWebView 可能因 GC 回收游离元素导致 onchange 不触发
    input.style.display = "none";
    document.body.appendChild(input);
    var done = false;
    function cleanup() {
      if (done) return;
      done = true;
      document.body.removeChild(input);
    }
    input.onchange = function() {
      var files = input.files;
      if (files && files.length > 0) {
        addPendingFiles(files);
      }
      cleanup();
    };
    // 用户取消选择时 onchange 不触发，用失焦兜底清理
    input.addEventListener("blur", cleanup);
    input.click();
  });

  // 输入区域拖放附件
  var inputArea = document.querySelector(".input-area");
  if (inputArea) {
    inputArea.addEventListener("dragover", function(e) {
      e.preventDefault();
      e.stopPropagation();
      inputArea.classList.add("drag-over");
    });
    inputArea.addEventListener("dragleave", function(e) {
      e.preventDefault();
      e.stopPropagation();
      inputArea.classList.remove("drag-over");
    });
    inputArea.addEventListener("drop", function(e) {
      e.preventDefault();
      e.stopPropagation();
      inputArea.classList.remove("drag-over");
      var dt = /** @type {DragEvent} */ (e).dataTransfer;
      var files = dt && dt.files;
      if (files && files.length > 0) {
        addPendingFiles(files);
      }
    });
  }

  // Ctrl+V 粘贴：图片直读剪贴板 blob；文本等文件（剪贴板只带 file:// 路径）走 Tauri 读取
  var inputEl = document.getElementById("agent-input");
  inputEl.addEventListener("paste", function(e) {
    var cd = e.clipboardData;
    if (!cd) return;
    var clipItems = cd.items;
    var imageFiles = [];
    for (var i = 0; i < clipItems.length; i++) {
      if (clipItems[i].type.indexOf("image/") === 0) {
        var f = clipItems[i].getAsFile();
        if (f) imageFiles.push(f);
      }
    }
    if (imageFiles.length > 0) {
      e.preventDefault();
      addPendingFiles(imageFiles);
      return;
    }
    // 无图片：尝试读取文件路径（复制文件时剪贴板提供 text/uri-list 或 text/plain 路径）
    // text/uri-list 格式：每行是一个 URI（file:// 或 http(s)），parseUriListPaths 负责解析
    var uriList = cd.getData("text/uri-list");
    var paths = parseUriListPaths(uriList);
    if (paths.length === 0) {
      // 兜底1：text/plain 里可能是文件路径（Windows 资源管理器复制文件常见）。
      // 注意：不能用 parseUriListPaths 解析普通文本 —— 该函数会把任意非空行都当路径，
      // 导致正常文本粘贴被误拦截。必须用 looksLikeFilePath 逐行/整体校验。
      var plain = (cd.getData("text/plain") || "").trim();
      if (plain && looksLikeFilePath(plain)) {
        // 多行且每行都像路径 → 拆成多行各自作为路径
        if (plain.indexOf("\n") >= 0 || plain.indexOf("\r") >= 0) {
          var lines = plain.split(/\r?\n/).map(function(l) { return l.trim(); }).filter(Boolean);
          // 二次校验：只保留真正像路径的行（looksLikeFilePath 对多行返回 true 仅表示每行都像，
          // 但为安全起见再加一次过滤）
          paths = lines.filter(function(l) { return looksLikeFilePath(l); });
          if (paths.length === 0) paths = [];
        } else {
          paths = [plain];
        }
      }
    }
    if (paths.length === 0 && cd.files && cd.files.length > 0) {
      // 兜底2：File 对象（WebView2 可能暴露 .path）
      for (var fi = 0; fi < cd.files.length; fi++) {
        var pf = cd.files[fi];
        if (pf && typeof pf["path"] === "string" && pf["path"]) paths.push(pf["path"]);
      }
    }
    if (paths.length > 0) {
      e.preventDefault();
      addPastedPaths(paths);
      return;
    }
    // 兜底3：WebView2 / WKWebView 不把"复制的文件 / 文件夹"暴露成可用的路径文本，
    // 由 Rust 侧直读系统剪贴板（Windows CF_HDROP / macOS NSPasteboard）。
    // 这里对每次粘贴都尝试一次，不再限定 items 为空：复制文件夹时 DataTransfer 可能只给
    // 一个 string 项（内容只有目录名、没有路径），按旧条件会被跳过，表现为粘贴毫无反应。
    // 复制普通文本时剪贴板没有文件类型，read_clipboard_files 返回空数组，未命中不做任何事。
    // 只有 Windows 的非图片 file 项需要在默认粘贴前同步拦截，防止路径文本残留在输入框。
    var hasFileItem = false;
    for (var fi2 = 0; fi2 < clipItems.length; fi2++) {
      if (clipItems[fi2].kind === "file" && clipItems[fi2].type.indexOf("image/") !== 0) {
        hasFileItem = true;
        break;
      }
    }
    if (hasFileItem) e.preventDefault();
    try {
      invoke("read_clipboard_files").then(function(files) {
        if (files && files.length > 0) addPastedPaths(files);
      }).catch(function(err) {
        // 不能静默吞掉：hasFileItem 时已 preventDefault，失败后整次粘贴什么都不会发生，
        // 用户会以为 Ctrl+V 失灵
        reportError(err, { prefix: _t("读取剪贴板文件失败: ") });
      });
    } catch (_) {}
  });

  // 撤销入口已下沉到每个对话容器（.msg-round 标题栏上的 ↶ 按钮，见 agent/undo.js）：
  // 撤销「某一轮及其之后」的记录与文件改动，由 undo.js 一次调用服务端 undo（带 anchor）完成。
  initUndo({ refreshConversation: selectConversation });

  // Todo 固定面板：点击头部折叠/展开（状态存 S，重新渲染不丢）
  document.getElementById("agent-todos-header").addEventListener("click", function() {
    S.todosCollapsed = !S.todosCollapsed;
    document.getElementById("agent-todos-panel").classList.toggle("collapsed", S.todosCollapsed);
  });

  // 输入框
  var input = document.getElementById("agent-input");
  input.addEventListener("keydown", function(e) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  });
  input.addEventListener("input", function() { autoResize(input); });

  // 发送
  document.getElementById("agent-send-btn").addEventListener("click", sendMessage);
  // 独立「停止」按钮：当前会话运行中显示，中断运行（不折叠、不排队）
  document.getElementById("agent-stop-btn").addEventListener("click", function() { cancelCurrentRun(); });

  // 手动压缩上下文：触发服务端生成摘要并替换历史。运行中禁用，防止与当前 run 的消息流冲突。
  bindCompactBtnEvents();

  // 右键菜单：消息区域 → 复制/粘贴
  var msgArea = document.getElementById("agent-msg-area");
  if (msgArea) {
    msgArea.addEventListener("contextmenu", function(e) {
      showCopyPasteMenu(e, null);
    });

    // 拖拽选择保护：按住左键期间暂停流式 DOM 更新与自动滚底（见 render.js beginSelectGuard）。
    // 抬键由 window 捕获阶段统一收尾（可能落在窗口外），另有 blur / 安全超时兜底。
    msgArea.addEventListener("mousedown", function(e) {
      if (e.button === 0) beginSelectGuard();
    });
    // 阻止从“已选中的文字”发起原生拖拽：Chromium/WebView2 在拖拽选区时有输入卡死的
    // 已知问题（crbug 40371213 / 559347435），聊天记录也无需把文字拖出窗口；
    // 图片附件（target 为 img）仍允许拖出
    msgArea.addEventListener("dragstart", function(e) {
      var t = /** @type {HTMLElement | null} */ (e.target);
      if (t && t.tagName === "IMG") return;
      // 链接（Markdown 里非 http(s) 的会渲染成 href="#"）被拖起后，落到页面任意处会按
      // 浏览器默认行为把当前页导航到该 href —— href="#" 即清空 hash，路由器回退到首页
      // （routes["/list"]），表现为界面偶发跳回首页；聊天区没有拖拽链接的用途，直接拦截
      if (t && t.closest && t.closest("a")) { e.preventDefault(); return; }
      var sel = null;
      try { sel = window.getSelection(); } catch (_) {}
      if (sel && !sel.isCollapsed) e.preventDefault();
    });

    // 手动/自动滚动模式：鼠标进入消息区且不在底部 → 手动模式（暂停自动滚底，可上滑、可点开/合上推理过程）；
    // 移开鼠标不自动恢复——处于手动模式时停留在当前浏览位置，恢复跟随只能
    // 靠滚回底部或点击「回到底部」悬浮圆球
    // 「在底部」要算到所有展开的轮：用户可能在某轮内部向上滑动，area 的
    // scrollTop 不变但实际离开了"看到最新内容"的状态
    msgArea.addEventListener("mouseenter", function() {
      S.manualScrollMode = !isFullyAtBottom(msgArea);
    });

    // 滚轮向上是用户浏览意图的直接信号，立即进入手动模式。
    // 不能只靠 scroll 事件判定：浏览器每帧最多合并派发一次 scroll 事件，流式渲染
    // 会在同帧内把 scrollTop 重新钉回底部，用户滚轮产生的中间位置被覆盖，
    // 事件到达时已看不出用户滚动过（thinking 高速输出时滚轮「失灵」的另一半根因）。
    msgArea.addEventListener("wheel", function(e) {
      if (e.deltaY < 0) S.manualScrollMode = true;
    }, { passive: true });

    // area 滚动到底部 → 立即进入自动浏览模式；不在底部 → 进入手动模式。
    // 用 programmaticScroll 标志区分代码触发的滚动与用户操作，不依赖 :hover，
    // 避免 macOS 触控板滚动时光标不在消息区内导致手动模式无法激活。
    // 注意：程序滚动（renderMessages/回到底部）后浏览器异步派发的 scroll 事件无法用
    // programmaticScroll 标志区分，只能靠时间窗口兜底；但流式渲染（SSE 每增量一次）
    // 远快于 100ms，仅凭时间窗口会把用户滚动全部吞掉（thinking 时滚轮无法上滑翻页）。
    // 程序滚动目标恒为底部：时间窗口内且仍在底部才视为程序滚动自身事件；
    // 位置不在底部（必为用户上滑）必须立即进入手动模式，不能等窗口过期。
    // scroll 事件不冒泡，轮内滚动由各 .msg-round 上的监听处理（render.js 的 buildRoundNode）。
    msgArea.addEventListener("scroll", function() { onAreaScroll(msgArea); });

    // 回到底部悬浮圆球：点击滚到底部并进入自动浏览模式，圆球随之隐藏
    var scrollBottomBtn = document.getElementById("agent-scroll-bottom-btn");
    if (scrollBottomBtn) {
      scrollBottomBtn.addEventListener("click", function() {
        S.manualScrollMode = false;
        scrollChatToBottom(msgArea);
      });
    }
  }

  // 拖拽选择保护收尾：抬键/窗口失焦时结束保护并补一次渲染（mouseup 可能落在窗口外，用捕获阶段）
  var endSelGuard = function() { endSelectGuard(); };
  window.addEventListener("mouseup", endSelGuard, true);
  window.addEventListener("blur", endSelGuard);
  S.unlisteners.push(function() {
    window.removeEventListener("mouseup", endSelGuard, true);
    window.removeEventListener("blur", endSelGuard);
  });

  // 右键菜单：输入框 → 复制/粘贴
  var inputForCtx = document.getElementById("agent-input");
  if (inputForCtx) {
    inputForCtx.addEventListener("contextmenu", function(e) {
      showCopyPasteMenu(e, inputForCtx);
    });
  }

  // 禁用其它区域右键：消息区/输入框的自定义右键已 stopPropagation 不会冒泡到这里，
  // 其余冒泡到 .agent-root 的 contextmenu 一律屏蔽浏览器默认菜单
  var agentRoot = document.querySelector(".agent-root");
  if (agentRoot) {
    agentRoot.addEventListener("contextmenu", function(e) {
      e.preventDefault();
    });
  }
}

// ===== 项目初始化引导 =====
async function checkProjectInit() {
  if (!S.serverInfo || !S.serverInfo.workspace_id) return;
  try {
    var resp = await api("GET", "/v1/workspaces/" + S.serverInfo.workspace_id + "/project/needs-init");
    if (resp && resp.needs_init) {
      showProjectInitDialog();
    }
  } catch (_) {
    // 端点不存在时忽略
  }
}

function showProjectInitDialog() {
  var overlay = document.getElementById("agent-settings-overlay");
  var body = overlay ? overlay.querySelector(".settings-body") : null;
  if (!body) return;

  // 显示初始化引导提示
  var initDiv = document.createElement("div");
  initDiv.style.cssText = "background:rgba(var(--c-accent-rgb),0.1);border:1px solid var(--c-accent);border-radius:8px;padding:12px;margin-bottom:16px;";
  initDiv.innerHTML = "<strong>⚙ " + _t("项目初始化") + "</strong><p style='margin-top:4px;font-size:12px;color:var(--c-text-2);'>" + _t("检测到项目需要初始化，建议运行初始化流程以启用完整功能。") + "</p>";
  body.insertBefore(initDiv, body.firstChild);
}

// ===== 生命周期 =====
// 单轮对话容器最大高度 = 聊天区可视区域（.msg-area-wrap 的 clientHeight）。
// 写入 :root 的 --round-max-h，CSS 里 .msg-round 的 max-height 引用之。
// 必须在 mount 时测一次，并监听 window resize 跟随窗口尺寸变化；unmount 时解绑。
function updateRoundMaxHeight() {
  var wrap = document.querySelector(".msg-area-wrap");
  if (!wrap) return;
  var h = wrap.clientHeight;
  if (h > 0) document.documentElement.style.setProperty("--round-max-h", h + "px");
}
var roundMaxHeightRafId = 0;
// 聊天区可视高度还会因非 window resize 的原因变化（输入框自动增高/回落、todos 面板
// 与权限提示出现或收起等）。只靠 window resize 会让 --round-max-h 过期：偏小时轮容器
// 被截得比聊天区还矮，内容只在轮内滚动、area 失去溢出，连带「回到底部」判定失效。
// 用 ResizeObserver 跟随 .msg-area-wrap 的真实高度（rAF 节流避免连续写入）。
var roundMaxHeightObserver = null;
function onResizeUpdateRoundMaxHeight() {
  // requestAnimationFrame 节流，避免连续 resize 事件频繁写 CSS 变量
  if (roundMaxHeightRafId) return;
  roundMaxHeightRafId = requestAnimationFrame(function() {
    roundMaxHeightRafId = 0;
    updateRoundMaxHeight();
  });
}

// ===== 主线程停顿看门狗 =====
// 用于区分偶发“卡死”的两类原因：① 前端主线程被长任务阻塞（此处会记录停顿毫秒数）；
// ② WebView2 输入处理挂起（上游回归，见 crbug 559347435）——此时定时器照常运行、
// 不会产生停顿记录。每秒采样一次时间漂移，>2s 写入调试日志（仅调试模式可见）。
var stallWatchdogTimer = 0;
var stallWatchdogCleanup = null;
function isThrottledWatchdogDrift(drift) {
  if (drift < 5000) return false;
  var rem = drift % 60000;
  return rem <= 2000 || rem >= 58000;
}
function startStallWatchdog() {
  stopStallWatchdog();
  try { log.info("PERF", "WebView UA: " + navigator.userAgent); } catch (_) {}
  var last = Date.now();
  function resetBaseline() { last = Date.now(); }
  function onVisibilityChange() { resetBaseline(); }
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("focus", resetBaseline);
  window.addEventListener("blur", resetBaseline);
  stallWatchdogCleanup = function() {
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("focus", resetBaseline);
    window.removeEventListener("blur", resetBaseline);
  };
  stallWatchdogTimer = setInterval(function() {
    var now = Date.now();
    var drift = now - last - 1000;
    last = now;
    if (document.hidden || document.visibilityState !== "visible") return;
    if (typeof document.hasFocus === "function" && !document.hasFocus()) return;
    if (drift > 60000 || isThrottledWatchdogDrift(drift)) return;
    if (drift > 2000) {
      log.warn("PERF", "主线程停顿 " + Math.round(drift) + "ms（无此记录但界面无响应 = WebView2 输入卡死）");
    }
  }, 1000);
}
function stopStallWatchdog() {
  if (stallWatchdogTimer) { clearInterval(stallWatchdogTimer); stallWatchdogTimer = 0; }
  if (stallWatchdogCleanup) { stallWatchdogCleanup(); stallWatchdogCleanup = null; }
}

export default {
  template,
  mount(root, params) {
    console.log("[agent] mount() params:", params);
    root.innerHTML = template;
    bindEvents();
    updateRoundMaxHeight();
    startStallWatchdog();
    window.addEventListener("resize", onResizeUpdateRoundMaxHeight);
    // 聊天区高度变化（输入框增高/回落、todos 面板与权限提示出现或收起）也刷新 --round-max-h，
    // 否则轮容器高度上限过期，滚动与「回到底部」圆球判定都会失真
    if (typeof ResizeObserver === "function") {
      var wrapEl = document.querySelector(".msg-area-wrap");
      if (wrapEl) {
        roundMaxHeightObserver = new ResizeObserver(function() { onResizeUpdateRoundMaxHeight(); });
        roundMaxHeightObserver.observe(wrapEl);
      }
    }
    // 监听 admAgent server 意外退出（unmount 时经 S.unlisteners 统一解绑）
    if (typeof listen === "function") {
      listen("agent-server-died", handleServerDied)
        .then(function(u) { S.unlisteners.push(u); })
        .catch(function() {});
      // 配置文件损坏恢复完成（后端原生弹窗确认后）：服务未起来时自动重跑 init
      listen("agent-config-restored", handleConfigRestored)
        .then(function(u) { S.unlisteners.push(u); })
        .catch(function() {});
    }
    // init 是 fire-and-forget。init() 内部已用 try/finally 兜底：
    // - 任何阶段异常都被 catch → reportError → finally 清 loading UI
    // - 此处的 .catch 仅作为防御层：理论上 init() 不会 reject
    //   （除非 try 块自身抛出导致同步路径异常），仍兜底 hide 一次进度条
    init().catch(function(e) {
      console.error("[agent] init() 兜底异常（init 内部 catch 未接住）:", e);
      hideInitProgress();
    });
  },
  unmount() {
    // 解除窗口 resize 监听（聊天区尺寸变化时刷新轮容器 max-height）
    window.removeEventListener("resize", onResizeUpdateRoundMaxHeight);
    if (roundMaxHeightObserver) {
      roundMaxHeightObserver.disconnect();
      roundMaxHeightObserver = null;
    }
    if (roundMaxHeightRafId) {
      cancelAnimationFrame(roundMaxHeightRafId);
      roundMaxHeightRafId = 0;
    }
    stopStallWatchdog();
    resetSelectGuard();
    document.documentElement.style.removeProperty("--round-max-h");
    console.log("[agent] unmount() isSending=" + S.isSending + " activeRun=" + JSON.stringify(S.activeRun));
    // 使在途 init() 失效，防止切走后旧 init 继续执行、或与下次 mount 的新 init 并发互踩
    S.initSeq++;
    // 隐藏 init 进度条（init 还在跑的情况下，DOM 即将被 router 清空，但保险起见显式隐藏一次）
    hideInitProgress();
    S.pendingFiles = [];
    // 关闭工作目录下拉（清理 DOM 和文档级监听器）
    closeWorkDirDropdown();
    // 重置手动滚动模式
    exitManualScrollMode();
    clearSendSafetyTimer();
    // 停止 SSE 监听
    if (S.sseListener) { try { S.sseListener(); } catch (_) {} S.sseListener = null; }
    if (S.sseErrorUnlisten) { try { S.sseErrorUnlisten(); } catch (_) {} S.sseErrorUnlisten = null; }
    // 取消挂起的工具列表刷新
    cancelScheduledLoadTools();
    // 解除 run_complete 丢失兜底定时器
    cancelRunCompleteFallback();
    // 取消延迟中的思考丢弃兜底提示
    cancelDiscardFallback();
    // 清除重连定时器
    if (S.sseReconnectTimer) { clearTimeout(S.sseReconnectTimer); S.sseReconnectTimer = null; }
    // 注意：这里不调 agent_unsubscribe_events。它是异步 fire-and-forget，快速切回时可能在新页面
    // agent_subscribe_events 之后才在后端执行，把新订阅的 sse_stop 置 true → 新 SSE 静默失效。
    // setupSSEListener 订阅时后端会自动停止旧转发任务，因此无需在此主动退订；
    // 前端监听器（sseListener）已在上方解绑，后台事件不会被处理。
    // 清理事件监听
    S.unlisteners.forEach(function(u) { try { if (typeof u === "function") u(); } catch (_) {} });
    S.unlisteners = [];
  }
};

