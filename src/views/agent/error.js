// 统一错误提取、分类与友好提示（纯函数，无 DOM / 共享状态依赖）
// 服务端错误可能以多种形态到达前端：
//   - 字符串（如 Rust 侧 bail 的 "HTTP 401 POST /path: <body片段>"、"HTTP 请求失败: ..."）
//   - Error 对象（invoke 抛出的异常）
//   - 结构化对象（如 SSE 事件里的 {"error":{"message":"...","type":"..."}}）
// 这里统一提取为可读文本并分类（getErrorMessage / classifyError），
// 再由 friendlyError 按当前 UI 语言生成友好提示：
//   - 中文界面：输出全中文（原始英文错误按模式翻译，翻译后仍有英文残留则
//     只显示分类友好文案，绝不让英文报错直接出现在中文界面）
//   - 英文界面：英文友好提示 + 原始错误细节（便于排查）
import { getLanguage, t } from "../../i18n.js";

/** 错误分类常量 */
export var ERROR_QUOTA = "quota";            // 余额不足 / 401 / API 密钥无效
export var ERROR_USAGE_LIMIT = "usage_limit"; // 月度使用配额限制（如 OpenCode/Go GoUsageLimitError），区别于余额不足
export var ERROR_RATE_LIMIT = "rate_limit";   // 速率限制（rpm/tpm exceeded）
export var ERROR_TIMEOUT = "timeout";        // 请求超时
export var ERROR_NETWORK = "network";        // 连接失败 / server 未运行 / 断线
export var ERROR_NOT_FOUND = "not_found";    // 资源不存在
export var ERROR_CONTEXT_OVERFLOW = "context_overflow"; // 上下文超出模型支持的长度
export var ERROR_CANCEL = "cancel";          // 已取消
export var ERROR_STEP_CAP = "step_cap";      // 步数触顶（模型仍在干活但本轮预算耗尽，非故障）
export var ERROR_NO_PROGRESS_GUARD = "no_progress_guard"; // 连续多步只读/验证未改动文件，守卫暂停本轮（可发「继续」恢复）
export var ERROR_REPETITION_GUARD = "repetition_guard"; // 连续多步重复同一组工具调用，守卫暂停本轮（可发「继续」恢复）
export var ERROR_JOB_WAIT_GUARD = "job_wait_guard"; // 等待后台任务轮询超限，守卫暂停本轮（任务仍在后台跑）
export var ERROR_THINKING_UNSUPPORTED = "thinking_unsupported"; // 模型不支持关闭思考（需用户切回思考档）
export var ERROR_DOCKER_INSTALL = "docker_install"; // Docker Desktop 自动安装失败（引导用户手动安装）
export var ERROR_ENGINE_CRASH = "engine_crash"; // 本地推理引擎因 GPU 故障崩溃（如 Vulkan DeviceLost）
export var ERROR_ENGINE_DOWN = "engine_down";   // 本地推理引擎未运行（端口连接被拒，多为崩溃后未重启）
export var ERROR_PROXY_DOWN = "proxy_down";     // 代理端口连接被拒（agent_proxy 未启动），不是本地推理引擎
export var ERROR_UNKNOWN = "unknown";        // 其它

/**
 * 从任意错误值提取用户可读文本。
 * 兼容：string、Error、{"error":{"message","type"}}、{"message"}、其它对象（JSON 兜底）。
 * @param {*} err
 * @returns {string}
 */
export function getErrorMessage(err) {
  if (err == null) return "";
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message || String(err);
  if (typeof err === "object") {
    var inner = (err.error && typeof err.error === "object") ? err.error : err;
    if (typeof inner.message === "string" && inner.message) {
      return inner.message + (inner.type ? " (" + inner.type + ")" : "");
    }
    try { return JSON.stringify(err); } catch (_) { return String(err); }
  }
  return String(err);
}

/**
 * 从任意错误值提取 ProviderError / 结构化错误对象的 type 字段。
 * LLM Provider（OpenAI/Anthropic/fantasy/OpenCode Go 等）会在错误里塞 type/code
 * 字段（如 "GoUsageLimitError"、"RateLimitError"、"InsufficientQuotaError"），
 * 这是比 message 文本更稳定的分类依据——文本可能含 "available balance" 等无关词
 * 干扰关键词匹配，而 type 名由 Provider 强制保证语义。
 * @param {*} err
 * @returns {string} type 字段，没有则返回 ""
 */
export function getErrorType(err) {
  if (err == null || typeof err !== "object") return "";
  var inner = (err.error && typeof err.error === "object") ? err.error : err;
  return typeof inner.type === "string" ? inner.type : "";
}

// 已知 ProviderError type → 错误分类的精确映射。
// 仅映射语义明确、跨 Provider 公认的类型；未命中走正则兜底，避免过度耦合。
// Provider type 名参考 OpenAI / Anthropic / charm.land/fantasy / OpenCode Go 的实际错误名。
var TYPE_TO_CLASS = {};
// 月度/订阅使用配额限制（OpenCode Go GoUsageLimitError 等）——区别于余额不足
TYPE_TO_CLASS["GoUsageLimitError"] = ERROR_USAGE_LIMIT;
TYPE_TO_CLASS["MonthlyUsageLimitError"] = ERROR_USAGE_LIMIT;
TYPE_TO_CLASS["SubscriptionLimitError"] = ERROR_USAGE_LIMIT;
// 速率限制（rpm/tpm exceeded）——区别于余额不足
TYPE_TO_CLASS["RateLimitError"] = ERROR_RATE_LIMIT;
TYPE_TO_CLASS["RateLimitReachedError"] = ERROR_RATE_LIMIT;
TYPE_TO_CLASS["TooManyRequestsError"] = ERROR_RATE_LIMIT;
TYPE_TO_CLASS["rate_limit_error"] = ERROR_RATE_LIMIT; // OpenAI snake_case 变体
// 余额不足 / 授权失败
TYPE_TO_CLASS["InsufficientQuotaError"] = ERROR_QUOTA;
TYPE_TO_CLASS["QuotaExceededError"] = ERROR_QUOTA;
TYPE_TO_CLASS["AuthenticationError"] = ERROR_QUOTA;
TYPE_TO_CLASS["InvalidAPIKeyError"] = ERROR_QUOTA;
TYPE_TO_CLASS["InvalidApiKeyError"] = ERROR_QUOTA;
TYPE_TO_CLASS["UnauthorizedError"] = ERROR_QUOTA;
// Provider 服务端错误 / 上游不可用（Anthropic api_error/overloaded_error、OpenAI server_error 等）
TYPE_TO_CLASS["server_error"] = ERROR_NETWORK;
TYPE_TO_CLASS["api_error"] = ERROR_NETWORK;
TYPE_TO_CLASS["overloaded_error"] = ERROR_NETWORK;
// 上下文超限
TYPE_TO_CLASS["ContextLengthExceededError"] = ERROR_CONTEXT_OVERFLOW;

/**
 * 按错误对象的 type 字段精确分类。未命中已知类型返回 ""（让调用方走正则兜底）。
 * @param {*} err
 * @returns {string} 见 ERROR_* 常量，未命中返回 ""
 */
export function classifyByErrorType(err) {
  var type = getErrorType(err);
  if (!type) return "";
  return TYPE_TO_CLASS[type] || "";
}

// 分类关键词（大小写不敏感）。
// 注意：不再包含裸 "balance" / "credits" / "insufficient" 这种泛词——它们会误命中
// OpenCode/Go "available balance"、LSP "insufficient memory" 等无关错误。真正的"余额不足"
// 由 classifyByErrorType（InsufficientQuotaError 等 ProviderError.type）精确分类，
// 兜底正则只保留紧贴的词组匹配。
// 同时不包含裸 "quota"（rpm exhausted 属速率限制而非余额不足，避免误报）。
var QUOTA_RE = /\binsufficient[_-]?(?:quota|balance|credits)\b|\bquota[_-]?exceeded\b|\bbilling\b|\bpayment[_-]?required\b|\bunauthorized\b|\bno[_-]?funds\b|\bnot[_-]?enough[_-]?credit\b|余额不足|欠费|没有费用/i;
var RATE_LIMIT_RE = /\brate[_-]?limit[_-]?(?:exceeded|error)\b|\brpm[_-]?exceeded\b|\btpm[_-]?exceeded\b|\btoo[_-]?many[_-]?requests\b/i;
var USAGE_LIMIT_RE = /\bmonthly[_\s-]?usage[_\s-]?limit\b|\busage[_\s-]?limit[_\s-]?reached\b|\bsubscription[_\s-]?limit\b/i;
var TIMEOUT_RE = /timeout|timed out|超时/i;
var NETWORK_RE = /请求失败|连接失败|connect|refused|ECONN|未运行|断线|重连|network|socket|upstream request failed|endpoint is unavailable|api_error|server_error|overloaded_error|upstream|unavailable|endpoint/i;
var NOT_FOUND_RE = /404|不存在|not found/i;
var CONTEXT_OVERFLOW_RE = /maximum context length exceeded|context length exceeded|maximum context length|exceed_context_size|exceeds the available context size|context window overflow|上下文超限/i;
var CANCEL_RE = /canceled|cancelled|已取消/i;
// 步数触顶哨兵：服务端 errStepCap 文案固定含 "max_steps_reached"（有单测锁定），
// 是前后端契约，改服务端文案必须保留该 token。
var STEP_CAP_RE = /max_steps_reached/i;
// 无写空转守卫哨兵：服务端 errNoProgressGuard 文案固定含 "no_progress_guard"
// （internal/agent/log_events.go 分类为 loop_guard，有单测锁定），不是 provider 故障。
var NO_PROGRESS_GUARD_RE = /no_progress_guard/i;
// 重复操作守卫哨兵：服务端在模型连续重复相同工具调用时结束本轮，新文案固定含
// "repetition_guard"（旧 sidecar 为 "repetition guard"，桌面端与 sidecar 可能
// 版本不同步，正则同时接受空格/下划线/连字符）。
// 必须早于网络类匹配：这是主动暂停，不是 provider 故障。
var REPETITION_GUARD_RE = /repetition[_\s-]?guard/i;
// 后台任务等待守卫哨兵：等待超过墙钟预算或连续快速轮询超限后结束本轮，
// 新文案固定含 "job_wait_guard"（旧 sidecar 为 "job wait guard"）；任务仍在
// 后台运行，同样属于主动暂停。
var JOB_WAIT_GUARD_RE = /job[_\s-]?wait[_\s-]?guard/i;
// 思考参数不支持哨兵：服务端在 provider 拒绝 reasoning_effort=none 与
// thinking.disabled 两种写法时返回该 token（internal/llm/client.go 的
// "thinking mode unsupported" 分支，有单测锁定）。必须早于网络类匹配：被包裹的
// provider 原文含 "Upstream request failed"，否则会被误判成连接失败。
var THINKING_UNSUPPORTED_RE = /thinking_mode_unsupported/i;
// Docker 安装阶段失败哨兵：安装器退出、dmg 挂载/拷贝失败、平台不支持自动安装等，
// 统一引导用户手动安装（友好文案含 DOCKER_DESKTOP_HOME 链接）。
// 注意用「手动安装 docker」「自动安装 docker」带空格的写法，避免命中 start_docker_model 的
// 「未检测到 Docker，请先点击「下载」自动安装（或手动安装：URL）」——URL 里的
// docker-desktop 会让 "自动安装.*docker" 误匹配。
var DOCKER_INSTALL_RE = /docker desktop 安装失败|docker\.dmg|docker\.app|手动安装 docker|自动安装 docker/i;
// 本地推理引擎运行期故障（llama-server）：
// - engine_crash：GPU 驱动重置/显存压力导致 Vulkan 设备丢失，llama.cpp 直接把
//   "decode() failed: vk::Device::waitForFences: ErrorDeviceLost" 带回，
//   随后进程退出（见 doc/desktop/rust-backend.md 的崩溃自动重启）。
// - engine_down：本地端口连接被拒，说明引擎进程已不在（崩溃后未重启/被手动关闭）。
// - proxy_down：错误发生在 agent_proxy 指向的本地代理上（Go 的 "proxyconnect tcp:
//   dial tcp 127.0.0.1:1080: connectex ..." 或 socks 的 "socks connect ...:
//   connection refused"）。这里的 127.0.0.1 是代理地址而不是引擎地址；
//   httpproxy 会绕过本地/私网目标（internal/httpproxy/proxy.go），
//   引擎请求永远不会走代理。代理类错误必须先于 engine_down 判定，否则代理没
//   启动会被误报成“本地推理引擎未在运行”，把用户引去重启模型。
// 三类都必须早于 NETWORK_RE，否则只会显示笼统的“连接失败”，用户不知道具体该修哪里。
var ENGINE_CRASH_RE = /devicelost|device[\s_-]?lost|vk::device|ggml_assert|cuda error/i;
var PROXY_DOWN_RE = /(?:proxyconnect|socks[ _-]?connect)[^"]*(?:actively refused|connection refused|connectex|no connection could be made|ECONNREFUSED)/i;
var ENGINE_DOWN_RE = /(?:127\.0\.0\.1|localhost|\[::1\])[^"]*(?:actively refused|connection refused|connectex|no connection could be made|ECONNREFUSED)/i;

/**
 * 错误分类：优先按 ProviderError.type 精确分类（最稳），未命中再走关键词正则兜底。
 * @param {*} err
 * @returns {string} 见 ERROR_* 常量
 */
export function classifyError(err) {
  // 1) 最优先：按错误对象的 type 字段精确分类（ProviderError type 名稳定，
  //    不受 message 文本干扰，能可靠区分"月度配额" vs "余额不足" vs "速率限制"）
  var byType = classifyByErrorType(err);
  if (byType) return byType;
  // 2) 兜底：按 message 文本关键词匹配（兼容老错误/无 type 字段的情况）
  var text = getErrorMessage(err);
  if (STEP_CAP_RE.test(text)) return ERROR_STEP_CAP;
  if (NO_PROGRESS_GUARD_RE.test(text)) return ERROR_NO_PROGRESS_GUARD;
  if (REPETITION_GUARD_RE.test(text)) return ERROR_REPETITION_GUARD;
  if (JOB_WAIT_GUARD_RE.test(text)) return ERROR_JOB_WAIT_GUARD;
  if (THINKING_UNSUPPORTED_RE.test(text)) return ERROR_THINKING_UNSUPPORTED;
  if (DOCKER_INSTALL_RE.test(text)) return ERROR_DOCKER_INSTALL;
  if (ENGINE_CRASH_RE.test(text)) return ERROR_ENGINE_CRASH;
  if (PROXY_DOWN_RE.test(text)) return ERROR_PROXY_DOWN;
  if (ENGINE_DOWN_RE.test(text)) return ERROR_ENGINE_DOWN;
  if (USAGE_LIMIT_RE.test(text)) return ERROR_USAGE_LIMIT;
  if (RATE_LIMIT_RE.test(text)) return ERROR_RATE_LIMIT;
  if (QUOTA_RE.test(text)) return ERROR_QUOTA;
  if (CONTEXT_OVERFLOW_RE.test(text)) return ERROR_CONTEXT_OVERFLOW;
  if (TIMEOUT_RE.test(text)) return ERROR_TIMEOUT;
  if (NETWORK_RE.test(text)) return ERROR_NETWORK;
  if (NOT_FOUND_RE.test(text)) return ERROR_NOT_FOUND;
  if (CANCEL_RE.test(text)) return ERROR_CANCEL;
  return ERROR_UNKNOWN;
}

// ===== 友好提示（语言感知） =====

// 各分类的友好文案（按当前 UI 语言选择，不经过 i18n 字典，集中维护）
var FRIENDLY_ZH = {
  quota: "余额不足，任务中断",
  usage_limit: "使用额度已达上限，任务中断",
  rate_limit: "请求过于频繁，任务中断",
  timeout: "请求超时，任务中断",
  network: "连接失败，任务中断",
  not_found: "资源不存在，任务中断",
  context_overflow: "上下文超出模型支持的长度，任务中断",
  cancel: "操作已取消",
  step_cap: "本轮已达步数上限，任务暂停",
  no_progress_guard: "连续多步未改动任何文件，本轮已暂停；发送「继续」可接着做",
  repetition_guard: "模型连续多步重复相同的操作，本轮已暂停；请让它换一种做法后再继续",
  job_wait_guard: "模型等待后台任务超过等待上限，本轮已暂停；任务仍在后台运行，发送「继续」可继续等待",
  thinking_unsupported: "本模型不支持关闭思考，请切回思考模式",
  docker_install: "Docker 自动安装失败，请手动安装后重试：https://www.docker.com/products/docker-desktop/",
  engine_crash: "推理引擎因显卡驱动重置退出，任务中断。请重新启动模型；若反复出现请降低上下文大小或只选独立显卡",
  engine_down: "本地推理引擎未在运行，任务中断。请到「模型列表」重新启动模型后再发送",
  proxy_down: "代理连接失败，任务中断。请检查「设置 → 网络代理」中的代理是否可用，或关闭代理后重试",
  unknown: "操作失败，任务中断",
};
var FRIENDLY_EN = {
  quota: "Insufficient balance. Task interrupted.",
  usage_limit: "Usage limit reached. Task interrupted.",
  rate_limit: "Too many requests. Task interrupted.",
  timeout: "Request timed out. Task interrupted.",
  network: "Connection failed. Task interrupted.",
  not_found: "Resource not found. Task interrupted.",
  context_overflow: "Context length exceeded. Task interrupted.",
  cancel: "Operation canceled.",
  step_cap: "Step limit reached. Task paused.",
  no_progress_guard: "No file changes for too many consecutive steps. Turn paused — send \"continue\" to resume.",
  repetition_guard: "The model repeated the same operations for several steps. Turn paused — tell it to change approach before continuing.",
  job_wait_guard: "The model waited on a background job past the limit. Turn paused — the job keeps running; send \"continue\" to keep waiting.",
  thinking_unsupported: "This model cannot disable reasoning. Please switch reasoning back on.",
  docker_install: "Automatic Docker installation failed. Please install Docker Desktop manually and retry: https://www.docker.com/products/docker-desktop/",
  engine_crash: "The inference engine crashed after a GPU driver reset (DeviceLost). Task interrupted. Restart the model; if it keeps happening, lower the context size or use the discrete GPU only.",
  engine_down: "The local inference engine is not running. Task interrupted. Restart the model in Model List and send again.",
  proxy_down: "Proxy connection failed. Task interrupted. Check the proxy under Settings → Network Proxy, or disable it and retry.",
  unknown: "Operation failed. Task interrupted.",
};

// 英文错误 → 中文的模式翻译表（按优先级从具体到通用排列，逐条 replace）。
// 只匹配英文模式（不含中文关键词）：翻译结果可能再被后续规则命中的中文词
// 会造成重复替换（如先译出"超时"再被通用规则改成"请求超时"），且中文原文
// 错误无需翻译（hasEnglish 检查自然会放行）。中文界面用它把常见英文错误
// 翻译成中文；翻译后仍有英文残留时由调用方丢弃细节、只显示分类友好文案，
// 保证中文界面不出现英文报错。
/** @type {Array<[RegExp, string]>} */
var EN2ZH = [
  // 断流重试耗尽后的包装形态（"llm: stream interrupted: stream ended prematurely..."，
  // 见 admAgent internal/llm/client.go）：整体命中并整段替换，避免"stream interrupted"
  // 与后半段原因各翻译一次，拼出"模型输出流被中断：输出流提前中断：..."的重复文案
  [/^stream interrupted: stream ended prematurely with incomplete tool calls/i,
    "输出流提前中断：工具调用数据不完整"],
  [/^stream interrupted: stream ended without \[DONE\] or finish_reason/i,
    "模型输出流被中断：连接在生成完成前被关闭（网络波动、代理或防火墙超时、服务端断开）"],
  [/stream idle timeout exceeded after ([^)]*)/i,
    "模型响应超时：超过 $1 未收到新输出"],
  [/stream ended prematurely with incomplete tool calls/i,
    "输出流提前中断：工具调用数据不完整"],
  [/stream interrupted/i,
    "模型输出流被中断"],
  [/request failed: (.+)/i,
    "请求失败：$1"],
  [/request failed/i,
    "请求失败"],
  [/failed to parse chunk: (.+)/i,
    "响应数据解析失败：$1"],
  [/insufficient_quota|insufficient quota|quota exceeded|balance insufficient|insufficient balance|no funds|not enough credit/i,
    "余额不足"],
  [/invalid api key|invalid_api_key|unauthorized|authentication failed/i,
    "授权失败（API 密钥无效或已过期）"],
  [/rate limit exceeded|rate limit|too many requests/i,
    "请求过于频繁，请稍后重试"],
  [/connection refused|connect refused|econnrefused|network is unreachable|host is down|failed to connect/i,
    "无法连接到服务"],
  [/connection reset|econnreset|broken pipe/i,
    "连接被重置"],
  [/request canceled by user|context canceled|canceled|cancelled/i,
    "已取消"],
  [/maximum context length exceeded|context length exceeded|maximum context length|exceed_context_size|exceeds the available context size|context window overflow/i,
    "上下文超出模型支持的长度"],
  [/permission denied|access denied|eacces/i,
    "没有权限执行此操作"],
  [/no such file or directory|no such file|no such/i,
    "文件或目录不存在"],
  [/not found|enoent|404/i,
    "资源或文件不存在"],
  [/server is shutting down|service unavailable/i,
    "服务正在关闭或暂不可用"],
  [/server busy|server not idle/i,
    "服务正忙，请稍后重试"],
  [/is not initialized|not initialized|is not configured|not configured|not ready/i,
    "服务未就绪或未正确配置"],
  [/model output degradation[^\n]*|output degradation[^\n]*/i,
    "模型输出异常（持续思考未产出有效内容）"],
  [/max_steps_reached/i,
    "本轮已达步数上限，任务暂停"],
  [/empty command|empty prompt|prompt is empty/i,
    "输入内容为空"],
  [/failed to get session[^$]*|no rows in result set/i,
    "会话不存在或已被清理"],
  [/timeout|timed out/i,
    "请求超时"],
  [/eof/i,
    "连接已关闭"],
];

/** 是否含英文单词（≥3 个连续字母），用于判断翻译后是否仍有英文残留 */
function hasEnglish(s) {
  return /[A-Za-z]{3,}/.test(String(s));
}

/** 按模式表把常见英文错误翻译为中文（尽量全量替换，残余文本由调用方丢弃） */
function translateEn2Zh(text) {
  var out = String(text);
  // 剥离技术性模块前缀（"llm: "、"agent loop: " 等）：对用户无意义，
  // 且残留的字母会被 hasEnglish 判为英文导致有效细节被丢弃
  out = out.replace(/^(llm|agent loop|provider|server|config)\s*:\s*/i, "");
  for (var i = 0; i < EN2ZH.length; i++) {
    try { out = out.replace(EN2ZH[i][0], EN2ZH[i][1]); } catch (_) {}
  }
  // 残余英文分隔符统一为中文标点（如 "stream interrupted: xxx" → "模型输出流被中断：xxx"）
  out = out.replace(/:\s*/g, "：").trim();
  return out;
}

// /v1/settings* 与 /v1/config/* 的服务端错误 token（[settings:xxx] / [config:xxx]）→ 友好提示。
// 服务端错误体形如 {"message":"[settings:invalid_field] 字段不存在"}；中英文各一份。
var SETTINGS_ERR_ZH = {
  invalid_field: "设置项无效或包含未知字段",
  invalid_language: "语言设置无效（仅支持中文 / English）",
  invalid_theme: "主题设置无效",
  invalid_stats_sort: "统计排序字段无效",
  invalid_decision_modes: "决策模式设置无效",
  invalid_launch_params: "启动参数不合法",
  workdirs_endpoint: "工作目录请通过工作目录接口修改",
  workdir_missing: "工作目录不存在或不是文件夹",
  workdir_not_found: "工作目录不在列表中",
  workdir_default: "默认工作目录不可删除，请先把其它目录设为默认",
  local_only: "仅允许本机访问配置接口",
  read_failed: "读取 Agent 配置失败",
  write_failed: "写入 Agent 配置失败",
  invalid_vision_model: "多模态模型配置无效",
  invalid_proxy: "代理配置无效（请检查地址、端口与协议）",
  invalid_model: "模型配置无效",
  invalid_provider: "模型提供方配置无效",
  invalid_api_key: "API 密钥无效",
  invalid_base_url: "Base URL 无效",
  invalid_mcp: "MCP 配置无效",
  invalid_lsp: "LSP 配置无效",
  not_found: "配置项不存在",
  reload_failed: "配置重载失败",
};
var SETTINGS_ERR_EN = {
  invalid_field: "Invalid settings field or unknown key.",
  invalid_language: "Invalid language (only zh / en are supported).",
  invalid_theme: "Invalid theme.",
  invalid_stats_sort: "Invalid stats sort field.",
  invalid_decision_modes: "Invalid decision modes.",
  invalid_launch_params: "Invalid launch parameters.",
  workdirs_endpoint: "Workdirs must be changed via the workdirs endpoints.",
  workdir_missing: "The workdir does not exist or is not a folder.",
  workdir_not_found: "The workdir is not in the list.",
  workdir_default: "The default workdir cannot be removed. Set another workdir as default first.",
  local_only: "Settings API is only available from this machine.",
  read_failed: "Failed to read Agent settings.",
  write_failed: "Failed to write Agent settings.",
  invalid_vision_model: "Invalid vision model setting.",
  invalid_proxy: "Invalid proxy setting (check URL, port and scheme).",
  invalid_model: "Invalid model configuration.",
  invalid_provider: "Invalid provider configuration.",
  invalid_api_key: "Invalid API key.",
  invalid_base_url: "Invalid base URL.",
  invalid_mcp: "Invalid MCP configuration.",
  invalid_lsp: "Invalid LSP configuration.",
  not_found: "Configuration not found.",
  reload_failed: "Failed to reload configuration.",
};

function mapNamespacedSettingsError(text) {
  var m = /\[(settings|config):([a-z_]+)\]\s*([\s\S]*)/i.exec(String(text || ""));
  if (!m) return "";
  var key = m[2].toLowerCase();
  var zh = SETTINGS_ERR_ZH[key];
  var en = SETTINGS_ERR_EN[key];
  if (!zh && !en) return "";
  var tail = (m[3] || "").trim();
  if (getLanguage() === "zh") {
    var detail = tail ? translateEn2Zh(tail) : "";
    if (hasEnglish(detail)) detail = "";
    return (zh || en) + (detail ? "：" + detail : "");
  }
  return (en || zh) + (tail ? " (" + tail + ")" : "");
}

/**
 * 生成语言感知的友好错误文本（供 UI 统一展示）。
 * - 中文界面：分类友好文案（+ 可完整翻译的错误细节），保证输出无英文；
 * - 英文界面：英文友好提示 + 原始错误细节。
 * prefix / hint 视为中文原文 key，会按当前语言翻译（传已翻译文本也幂等）。
 * @param {*} err 原始错误（string / Error / 结构化对象均可）
 * @param {{ prefix?: string, hint?: string, inline?: boolean }} [opts] prefix 如"保存设置失败："，hint 补充提示，inline 英文界面把原始错误并到同一行（用于括号内等紧凑场景）
 * @returns {string} 最终展示文本（传空错误返回 ""）
 */
export function friendlyError(err, opts) {
  opts = opts || {};
  var raw = getErrorMessage(err);
  if (!raw) return "";
  var prefix = opts.prefix ? t(opts.prefix) : "";
  var hint = opts.hint ? t(opts.hint) : "";
  var mapped = mapNamespacedSettingsError(raw);
  if (mapped) return prefix + mapped + hint;
  var cls = classifyError(err);
  // 配额类错误固定文案（不附加原始错误，避免把英文报错带进提示）：
  //   quota         —— 余额不足 / 授权失败
  //   usage_limit   —— 月度使用配额限制（OpenCode/Go 等订阅服务的月度额度用尽）
  //   rate_limit    —— 速率限制（rpm/tpm exceeded）
  // 这三类都属于"用户操作无关的硬性限制"，无需附加英文细节，但仍保留 prefix/hint
  // 让调用方能拼上"本轮对话中断: ..."等场景化前缀
  if (cls === ERROR_QUOTA || cls === ERROR_USAGE_LIMIT || cls === ERROR_RATE_LIMIT) {
    var clsText = getLanguage() === "zh" ? (FRIENDLY_ZH[cls] || FRIENDLY_ZH.unknown) : (FRIENDLY_EN[cls] || FRIENDLY_EN.unknown);
    return prefix + clsText + hint;
  }
  if (getLanguage() === "zh") {
    var detail = translateEn2Zh(raw);
    // 翻译后仍有英文残留（如 HTTP/路径/JSON 原文）：丢弃细节，只给分类文案
    if (hasEnglish(detail)) detail = "";
    var zh = FRIENDLY_ZH[cls] || FRIENDLY_ZH.unknown;
    // 细节与分类文案语义重复时省略（如 "not found" → "资源或文件不存在"）
    if (detail) {
      if (cls === ERROR_NOT_FOUND && detail.length <= 14) {
        // 分类文案"资源不存在"已表达同义信息，省略关键词型细节
        detail = "";
      } else {
        var dKey = detail.replace(/[：，、。.?!！\s()（）\]\[\/]/g, "");
        var bKey = zh.replace(/[：，、。.?!！\s]/g, "");
        if (bKey.indexOf(dKey) !== -1 || dKey.indexOf(bKey) !== -1) detail = "";
      }
    }
    // unknown 且有可显示的完整细节：直接展示细节（中文原文如"已存在，是否覆盖？"
    // 本身就是最准确提示，分类兜底文案只在无细节可用时出现）
    if (cls === ERROR_UNKNOWN && detail) {
      return prefix + detail + hint;
    }
    return prefix + zh + (detail ? "：" + detail : "") + hint;
  }
  var en = FRIENDLY_EN[cls] || FRIENDLY_EN.unknown;
  // inline：原始错误并到同一行（用于括号内等紧凑场景），默认换行展示细节
  return prefix + en + (raw ? (opts.inline ? " " + raw : "\n" + raw) : "") + hint;
}
