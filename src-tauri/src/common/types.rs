use serde::{Deserialize, Serialize};

pub const DEFAULT_CTX_SIZE: i32 = 128_000;

pub const DEFAULT_THEME: &str = "vscode";

pub const DEFAULT_LANGUAGE: &str = "zh";

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct DesktopSettings {
    #[serde(default)]
    pub launch_params: LaunchParams,
    #[serde(default)]
    pub theme: String,
    #[serde(default)]
    pub language: String,
    #[serde(flatten)]
    pub extra: serde_json::Map<String, serde_json::Value>,
}

impl Default for DesktopSettings {
    fn default() -> Self {
        Self {
            launch_params: LaunchParams {
                ctx_size: Some(DEFAULT_CTX_SIZE),
                ..LaunchParams::default()
            },
            theme: DEFAULT_THEME.to_string(),
            language: DEFAULT_LANGUAGE.to_string(),
            extra: serde_json::Map::new(),
        }
    }
}

impl DesktopSettings {
    pub fn normalize(&mut self) {
        if !matches!(self.launch_params.ctx_size, Some(v) if v > 0) {
            self.launch_params.ctx_size = Some(DEFAULT_CTX_SIZE);
        }
        if self.theme.trim().is_empty() {
            self.theme = DEFAULT_THEME.to_string();
        }
        if self.language != "en" && self.language != "zh" {
            self.language = DEFAULT_LANGUAGE.to_string();
        }
    }
}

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

    pub gpus: Vec<GpuInfo>,
}

#[derive(Serialize, Clone, Debug)]
pub struct GpuInfo {
    pub name: String,

    pub total_vram: u64,

    pub used_vram: u64,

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

    pub port: Option<u16>,

    pub host: Option<String>,

    #[serde(default)]
    pub multi_gpu: bool,

    #[serde(default)]
    pub split_mode: Option<String>,

    #[serde(default)]
    pub tensor_split: Option<String>,

    #[serde(default)]
    pub main_gpu: Option<i32>,

    #[serde(default)]
    pub device: Option<String>,

    #[serde(default)]
    pub exclude_integrated: bool,

    #[serde(default)]
    pub reasoning: Option<String>,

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
    pub windows: Option<PlatformUpdate>,
    #[serde(rename = "mac")]
    pub mac_os: Option<PlatformUpdate>,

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

#[derive(Serialize, Clone, Default)]
pub struct DockerEnvStatus {
    pub installed: bool,

    pub daemon_running: bool,

    pub version: Option<String>,

    pub platform: String,

    pub download_url: Option<String>,

    pub supported: bool,

    pub unsupported_reason: Option<String>,
}

#[derive(Serialize, Clone, Default)]
pub struct DockerTask {
    pub stage: String,

    pub progress: u8,

    pub message: String,
}
