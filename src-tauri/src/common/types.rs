use serde::{Deserialize, Serialize};

#[derive(Serialize, Clone)]
pub struct SystemInfo {
    pub total_ram: u64,
    pub used_ram: u64,
    pub total_vram: u64,
    pub used_vram: u64,
    pub has_gpu: bool,
    pub cpu_usage: f32,
    pub cpu_physical_cores: usize,
    pub cpu_logical_cores: usize,
    /// 每张显卡的详细信息（多卡时含多张，单卡/无卡时长度为 1 或 0）
    pub gpus: Vec<GpuInfo>,
}

#[derive(Serialize, Clone, Debug)]
pub struct GpuInfo {
    /// 显卡名称，如 "NVIDIA GeForce RTX 4090"
    pub name: String,
    /// 总显存（字节），0 = 未知；集成显卡该值不可信（共享内存不计入）
    pub total_vram: u64,
    /// 已用显存（字节），0 = 未知
    pub used_vram: u64,
    /// 是否为集成显卡（核显）
    pub is_integrated: bool,
}

#[derive(Serialize, Clone)]
pub struct ModelStatus {
    pub running: bool,
    pub model_id: Option<String>,
    pub pid: Option<u32>,
    pub port: Option<u16>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct LaunchParams {
    pub ctx_size: Option<i32>,
    /// 监听端口（仅作为历史配置兼容入口；UI 已不再允许修改，后端始终使用 5678）
    pub port: Option<u16>,
    /// 监听地址，如 "127.0.0.1" / "0.0.0.0"
    pub host: Option<String>,
    /// 多卡模式：启用后按 split_mode / tensor_split / main_gpu / device 将模型分载到多张 GPU
    #[serde(default)]
    pub multi_gpu: bool,
    /// 多卡分片方式（--split-mode）：none / layer / row / tensor，空则默认 layer
    #[serde(default)]
    pub split_mode: Option<String>,
    /// 各 GPU 分配比例（--tensor-split），如 "3,1"，空则不传按显存自动分配
    #[serde(default)]
    pub tensor_split: Option<String>,
    /// 主卡索引（--main-gpu），默认 0
    #[serde(default)]
    pub main_gpu: Option<i32>,
    /// 参与 offload 的设备列表（--device），如 "CUDA0,CUDA1" 或完整显卡名，空则为全部可用设备
    #[serde(default)]
    pub device: Option<String>,
    /// 排除集成显卡：设备列表留空且同时存在集显/独显时，自动只把模型放到独立显卡
    /// （Vulkan 等后端默认会把层分给核显，导致推理变慢甚至显存不足）。
    /// 默认关闭：自动注入的 `--device` 用的是操作系统报告名（WMI/CIM、system_profiler），
    /// 与 llama-server `--list-devices` 的取值格式不保证一致，匹配不上会让服务端
    /// 拒绝启动或静默降级到 CPU。默认开启等于在用户无感知的情况下改动启动行为，
    /// 因此保持 opt-in，由用户核对 `--list-devices` 输出后自行开启。
    #[serde(default)]
    pub exclude_integrated: bool,
    /// 思考/推理模式（--reasoning）：on / off / auto（默认 auto，不传参）
    #[serde(default)]
    pub reasoning: Option<String>,
    /// 采样温度（--temp），留空则不传参使用 llama-server 默认值（0.80）
    #[serde(default)]
    pub temperature: Option<f32>,
}


#[derive(Serialize, Deserialize, Clone)]
pub struct RemoteModel {
    pub model_id: String,
    pub model_url: String,
    pub model_size: String,
    #[serde(default)]
    pub model_type: String,
    #[serde(default)]
    pub model_description: String,
    pub need_ram: String,
    #[serde(default)]
    pub support_tools: bool,
    #[serde(default)]
    pub support_reasoning: bool,
    #[serde(default)]
    pub support_images: bool,
    #[serde(default)]
    pub model_mmproj: Option<String>,
    /// 图片生成模型：docker 镜像地址（有值则走 docker 部署流程，不再下载 gguf 文件）
    #[serde(default)]
    pub model_images: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct WorkDirEntry {
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub is_default: bool,
}

fn default_thinking_enabled() -> bool { true }

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Settings {
pub launch_params: LaunchParams,
/// 已弃用：单个工作目录（迁移到 agent_workdirs 后仅用于向后兼容读取）
#[serde(default)]
pub agent_workdir: String,
    /// 工作目录列表（数组模式），is_default=true 的为当前默认目录
    #[serde(default)]
    pub agent_workdirs: Vec<WorkDirEntry>,
    /// Agent 默认 Provider（如 "local" / "xiaomimimo" 等）
#[serde(default)]
pub agent_default_provider: String,
#[serde(default = "default_thinking_enabled")]
pub agent_thinking_enabled: bool,
/// Agent 推理强度（low / medium / high）
#[serde(default)]
pub agent_reasoning_effort: String,
/// Agent 采样温度
#[serde(default)]
pub agent_temperature: Option<f64>,
/// 调试模式：开启后在软件根目录记录 admAgent API/SSE 交互日志（每次重启自动清空）
#[serde(default)]
pub debug_logging: bool,
/// 界面语言（"zh" 中文 / "en" English，空或未知回退中文）
#[serde(default)]
pub language: String,
/// Agent 多模态模型（图片识别）："provider/model" 复合键，如 "admAgent/adm-models"（默认）。
/// 空或缺失 = 内置 adm-models；同步写入 admAgent.json 顶层 agent_vision_model 供 vision 子命令读取
#[serde(default)]
pub agent_vision_model: String,
/// HTTP 代理配置（同步写入 admAgent.json 顶层 agent_proxy，供 admAgent 读取并应用到 LLM 客户端和 HTTP 工具）
#[serde(default)]
pub agent_proxy: AgentProxyConfig,
/// 开启所有工具调用：关闭 admAgent 内置的 bash 命令黑名单（sudo / apt / systemctl 等提权、
/// 包管理与系统管理命令变为可调用），同步写入 admAgent.json 的 options.bash_allow_all
#[serde(default)]
pub agent_allow_all_tools: bool,
/// 是否启用 LSP：默认开启（None = true）。关闭后 admAgent 不再自动探测/启动 LSP，
/// 并移除 lsp_* 工具与 <lsp> 提示段；同步写入 admAgent.json 的 options.auto_lsp。
/// 默认开启，故用 `Option<bool>` 表达「未设置」：None 一律按开启处理。
#[serde(default, skip_serializing_if = "Option::is_none")]
pub agent_lsp_enabled: Option<bool>,
/// 压缩上下文时自动提取记忆规则：关闭后 admAgent 每次上下文压缩不再把会话里的
/// 约束/决策沉淀进跨会话项目记忆（已有条目保留并继续注入）。
/// 同步写入 admAgent.json 的 options.project_memory_sync。
/// 默认开启，故用 `Option<bool>` 表达「未设置」：`Settings::default()`（config.json
/// 缺失、解析失败、首次写盘等路径直接落盘的那一份）给的是 None，不会被当成用户
/// 主动「关闭」写进磁盘；None 一律按开启处理（前端 `!== false`、Rust `unwrap_or(true)`）。
#[serde(default, skip_serializing_if = "Option::is_none")]
pub agent_project_memory_sync: Option<bool>,
/// 是否启用内置浏览器工具：默认关闭（None = false）。开启后 admAgent 会注册
/// browser 工具，同步写入 admAgent.json 的 browser.enabled。
#[serde(default, skip_serializing_if = "Option::is_none")]
pub agent_browser_enabled: Option<bool>,
/// Agent 浏览器是否无头运行：默认开启（None = true）。关闭后 agent 启动的
/// Chrome/Chromium 会显示窗口，同步写入 admAgent.json 的 browser.headless。
#[serde(default, skip_serializing_if = "Option::is_none")]
pub agent_browser_headless: Option<bool>,
/// 推理内容是否实时渲染：默认关闭（None = false）。关闭时思考期间只显示摘要，
/// 用户展开推理块时才建 DOM；开启后恢复思考时自动展开 + 逐字追加。
/// 只影响桌面端渲染，不同步 admAgent.json。
#[serde(default, skip_serializing_if = "Option::is_none")]
pub agent_live_reasoning: Option<bool>,
/// 桌面端模型配置（model/reasoning/temperature）尚未成功推送到 Agent 服务端。
/// 启动时仅在该标志为 true 时回推；否则以服务端 model_cfg 为准。
#[serde(default)]
pub agent_model_sync_pending: bool,
}

/// 代理配置（仅 admAgent 使用，桌面端业务请求不走代理）
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct AgentProxyConfig {
    /// 是否启用代理
    #[serde(default)]
    pub enabled: bool,
    /// 代理地址，如 "http://127.0.0.1:7890" 或 "socks5://127.0.0.1:1080"
    #[serde(default)]
    pub url: String,
}

// ===== 自动更新相关结构 =====

#[derive(Serialize, Deserialize, Clone)]
pub struct PlatformUpdate {
    #[serde(rename = "appUrl")]
    pub app_url: String,
    pub content: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct UpdateInfo {
    pub version: String,
    #[serde(rename = "llamacppVersion")]
    pub llamacpp_version: Option<String>,
    #[serde(rename = "admAgentVersion")]
    pub adm_agent_version: Option<String>,
    pub windows: Option<PlatformUpdate>,
    #[serde(rename = "mac")]
    pub mac_os: Option<PlatformUpdate>,
    /// update.json 的 `linux` 字段（AppImage / deb 的下载地址，缺失则该平台不提示下载）
    pub linux: Option<PlatformUpdate>,
}

#[derive(Serialize, Clone)]
pub struct UpdateCheckResult {
    pub has_update: bool,
    pub remote_version: String,
    pub current_version: String,
    pub download_url: Option<String>,
    pub changelog_url: Option<String>,
    pub llamacpp_needs_update: bool,
    pub llamacpp_remote_version: Option<String>,
    pub llamacpp_local_version: Option<String>,
    pub llamacpp_download_url: Option<String>,
    pub vc_redist_installed: bool,
}

#[derive(Serialize, Clone)]
pub struct PartFileProgress {
    pub model_id: String,
    pub existing_size: u64,
}

#[derive(Serialize, Clone)]
pub struct LocalModel {
    pub model_id: String,
    pub files: Vec<String>,
}

#[derive(Serialize, Clone)]
pub struct HardwareDetectResult {
    pub os: String,
    pub gpu_vendor: Option<String>,
    pub gpu_name: Option<String>,
    pub nvidia_series: Option<u32>,
}

/// Docker 环境状态（图片生成模型走 docker 部署时使用）
#[derive(Serialize, Clone, Default)]
pub struct DockerEnvStatus {
    /// docker CLI 是否可用
    pub installed: bool,
    /// docker 引擎是否已就绪（docker info 可用）
    pub daemon_running: bool,
    /// docker 客户端版本号
    pub version: Option<String>,
    /// windows / macos / linux
    pub platform: String,
    /// 当前平台 Docker Desktop 安装包下载地址（linux 为空，需手动安装）
    pub download_url: Option<String>,
    /// 当前机器是否满足图片生成模型的运行要求（仅 Windows + NVIDIA 显卡）
    pub supported: bool,
    /// 不满足要求的原因（直接展示给用户；满足时为 None）
    pub unsupported_reason: Option<String>,
}

/// Docker 长任务进度（下载/安装 Docker Desktop、拉取镜像），供 UI 显示与重载后恢复
#[derive(Serialize, Clone, Default)]
pub struct DockerTask {
    /// check / download-desktop / install-desktop / start-daemon / pull / start
    pub stage: String,
    /// 0-100
    pub progress: u8,
    /// 展示给用户的文本
    pub message: String,
}
