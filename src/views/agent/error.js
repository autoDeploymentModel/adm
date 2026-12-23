









import { getLanguage, t } from "../../i18n.js";


export var ERROR_QUOTA = "quota";
export var ERROR_USAGE_LIMIT = "usage_limit";
export var ERROR_RATE_LIMIT = "rate_limit";
export var ERROR_TIMEOUT = "timeout";
export var ERROR_NETWORK = "network";
export var ERROR_NOT_FOUND = "not_found";
export var ERROR_CONTEXT_OVERFLOW = "context_overflow";
export var ERROR_CANCEL = "cancel";
export var ERROR_STEP_CAP = "step_cap";
export var ERROR_NO_PROGRESS_GUARD = "no_progress_guard";
export var ERROR_REPETITION_GUARD = "repetition_guard";
export var ERROR_JOB_WAIT_GUARD = "job_wait_guard";
export var ERROR_THINKING_UNSUPPORTED = "thinking_unsupported";
export var ERROR_DOCKER_INSTALL = "docker_install";
export var ERROR_ENGINE_CRASH = "engine_crash";
export var ERROR_ENGINE_DOWN = "engine_down";
export var ERROR_PROXY_DOWN = "proxy_down";
export var ERROR_STREAM_INTERRUPTED = "stream_interrupted";
export var ERROR_UNKNOWN = "unknown";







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










export function getErrorType(err) {
  if (err == null || typeof err !== "object") return "";
  var inner = (err.error && typeof err.error === "object") ? err.error : err;
  return typeof inner.type === "string" ? inner.type : "";
}




var TYPE_TO_CLASS = {};

TYPE_TO_CLASS["GoUsageLimitError"] = ERROR_USAGE_LIMIT;
TYPE_TO_CLASS["MonthlyUsageLimitError"] = ERROR_USAGE_LIMIT;
TYPE_TO_CLASS["SubscriptionLimitError"] = ERROR_USAGE_LIMIT;

TYPE_TO_CLASS["RateLimitError"] = ERROR_RATE_LIMIT;
TYPE_TO_CLASS["RateLimitReachedError"] = ERROR_RATE_LIMIT;
TYPE_TO_CLASS["TooManyRequestsError"] = ERROR_RATE_LIMIT;
TYPE_TO_CLASS["rate_limit_error"] = ERROR_RATE_LIMIT;

TYPE_TO_CLASS["InsufficientQuotaError"] = ERROR_QUOTA;
TYPE_TO_CLASS["QuotaExceededError"] = ERROR_QUOTA;
TYPE_TO_CLASS["AuthenticationError"] = ERROR_QUOTA;
TYPE_TO_CLASS["InvalidAPIKeyError"] = ERROR_QUOTA;
TYPE_TO_CLASS["InvalidApiKeyError"] = ERROR_QUOTA;
TYPE_TO_CLASS["UnauthorizedError"] = ERROR_QUOTA;

TYPE_TO_CLASS["server_error"] = ERROR_NETWORK;
TYPE_TO_CLASS["api_error"] = ERROR_NETWORK;
TYPE_TO_CLASS["overloaded_error"] = ERROR_NETWORK;

TYPE_TO_CLASS["ContextLengthExceededError"] = ERROR_CONTEXT_OVERFLOW;






export function classifyByErrorType(err) {
  var type = getErrorType(err);
  if (!type) return "";
  return TYPE_TO_CLASS[type] || "";
}







var QUOTA_RE = /\binsufficient[_-]?(?:quota|balance|credits)\b|\bquota[_-]?exceeded\b|\bbilling\b|\bpayment[_-]?required\b|\bunauthorized\b|\bno[_-]?funds\b|\bnot[_-]?enough[_-]?credit\b|余额不足|欠费|没有费用/i;
var RATE_LIMIT_RE = /\brate[_-]?limit[_-]?(?:exceeded|error)\b|\brpm[_-]?exceeded\b|\btpm[_-]?exceeded\b|\btoo[_-]?many[_-]?requests\b/i;
var USAGE_LIMIT_RE = /\bmonthly[_\s-]?usage[_\s-]?limit\b|\busage[_\s-]?limit[_\s-]?reached\b|\bsubscription[_\s-]?limit\b/i;
var TIMEOUT_RE = /timeout|timed out|超时/i;
var NETWORK_RE = /请求失败|连接失败|connect|refused|ECONN|未运行|断线|重连|network|socket|upstream request failed|endpoint is unavailable|api_error|server_error|overloaded_error|upstream|unavailable|endpoint/i;
var NOT_FOUND_RE = /404|不存在|not found/i;
var CONTEXT_OVERFLOW_RE = /maximum context length exceeded|context length exceeded|maximum context length|exceed_context_size|exceeds the available context size|context window overflow|上下文超限/i;
var CANCEL_RE = /canceled|cancelled|已取消/i;


var STEP_CAP_RE = /max_steps_reached/i;


var NO_PROGRESS_GUARD_RE = /no_progress_guard/i;




var REPETITION_GUARD_RE = /repetition[_\s-]?guard/i;



var JOB_WAIT_GUARD_RE = /job[_\s-]?wait[_\s-]?guard/i;




var THINKING_UNSUPPORTED_RE = /thinking_mode_unsupported/i;





var DOCKER_INSTALL_RE = /docker desktop 安装失败|docker\.dmg|docker\.app|手动安装 docker|自动安装 docker/i;












var STREAM_INTERRUPTED_RE = /upstream[_ ]interrupted|stream[_ ]interrupted|interrupted before completion/i;
var ENGINE_CRASH_RE = /devicelost|device[\s_-]?lost|vk::device|ggml_assert|cuda error/i;
var PROXY_DOWN_RE = /(?:proxyconnect|socks[ _-]?connect)[^"]*(?:actively refused|connection refused|connectex|no connection could be made|ECONNREFUSED)/i;
var ENGINE_DOWN_RE = /(?:127\.0\.0\.1|localhost|\[::1\])[^"]*(?:actively refused|connection refused|connectex|no connection could be made|ECONNREFUSED)/i;






export function classifyError(err) {


  var byType = classifyByErrorType(err);
  if (byType) return byType;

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
  if (STREAM_INTERRUPTED_RE.test(text)) return ERROR_STREAM_INTERRUPTED;
  if (NETWORK_RE.test(text)) return ERROR_NETWORK;
  if (NOT_FOUND_RE.test(text)) return ERROR_NOT_FOUND;
  if (CANCEL_RE.test(text)) return ERROR_CANCEL;
  return ERROR_UNKNOWN;
}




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
  stream_interrupted: "模型输出流被中断，任务中断；请重试或发送「继续」",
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
  stream_interrupted: "The model output stream was interrupted. Task interrupted — retry or send \"continue\".",
  unknown: "Operation failed. Task interrupted.",
};








var EN2ZH = [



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


function hasEnglish(s) {
  return /[A-Za-z]{3,}/.test(String(s));
}


function translateEn2Zh(text) {
  var out = String(text);


  out = out.replace(/^(llm|agent loop|provider|server|config)\s*:\s*/i, "");
  for (var i = 0; i < EN2ZH.length; i++) {
    try { var pair = EN2ZH[i]; out = pair[0] instanceof RegExp ? out.replace(pair[0], String(pair[1])) : out.replace(String(pair[0]), String(pair[1])); } catch (_) {}
  }

  out = out.replace(/:\s*/g, "：").trim();
  return out;
}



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










export function friendlyError(err, opts) {
  opts = opts || {};
  var raw = getErrorMessage(err);
  if (!raw) return "";
  var prefix = opts.prefix ? t(opts.prefix) : "";
  var hint = opts.hint ? t(opts.hint) : "";
  var mapped = mapNamespacedSettingsError(raw);
  if (mapped) return prefix + mapped + hint;
  var cls = classifyError(err);






  if (cls === ERROR_QUOTA || cls === ERROR_USAGE_LIMIT || cls === ERROR_RATE_LIMIT || cls === ERROR_STREAM_INTERRUPTED) {
    var clsText = getLanguage() === "zh" ? (FRIENDLY_ZH[cls] || FRIENDLY_ZH.unknown) : (FRIENDLY_EN[cls] || FRIENDLY_EN.unknown);
    return prefix + clsText + hint;
  }
  if (getLanguage() === "zh") {
    var detail = translateEn2Zh(raw);

    if (hasEnglish(detail)) detail = "";
    var zh = FRIENDLY_ZH[cls] || FRIENDLY_ZH.unknown;

    if (detail) {
      if (cls === ERROR_NOT_FOUND && detail.length <= 14) {

        detail = "";
      } else {
        var dKey = detail.replace(/[：，、。.?!！\s()（）\]\[\/]/g, "");
        var bKey = zh.replace(/[：，、。.?!！\s]/g, "");
        if (bKey.indexOf(dKey) !== -1 || dKey.indexOf(bKey) !== -1) detail = "";
      }
    }


    if (cls === ERROR_UNKNOWN && detail) {
      return prefix + detail + hint;
    }
    return prefix + zh + (detail ? "：" + detail : "") + hint;
  }
  var en = FRIENDLY_EN[cls] || FRIENDLY_EN.unknown;

  return prefix + en + (raw ? (opts.inline ? " " + raw : "\n" + raw) : "") + hint;
}
