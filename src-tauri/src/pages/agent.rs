use crate::app_state::{AgentServerSession, AppState};
use crate::bail;
use crate::common::agent_http::{self, build_client, health_check, AgentTransport};
use crate::common::config;
use crate::common::error::AppError;
use crate::common::types::WorkDirEntry;
use crate::common::utils::platform;

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tauri::Emitter;
use tauri::Manager;

#[allow(unused_variables)]
fn adm_agent_target_dir(app: &tauri::AppHandle) -> Result<PathBuf, AppError> {
    #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
    {
        config::get_exe_dir()
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        bail!("不支持的操作系统，当前仅支持 Windows / macOS / Linux")
    }
}

fn adm_agent_file_name() -> &'static str {
    if cfg!(target_os = "windows") {
        "admAgent.exe"
    } else {
        "admAgent"
    }
}

#[cfg(target_os = "macos")]
pub fn cleanup_legacy_adm_agent(app: &tauri::AppHandle) {
    if let Ok(data_dir) = config::get_data_dir(Some(app)) {
        let legacy = data_dir.join("admAgent");
        if legacy.is_file() {
            match std::fs::remove_file(&legacy) {
                Ok(_) => eprintln!("[admAgent] 已清理旧版下载的二进制: {}", legacy.display()),
                Err(e) => eprintln!("[admAgent] 清理旧版二进制失败（忽略）: {}", e),
            }
        }
    }
}

fn adm_agent_path(app: &tauri::AppHandle) -> Result<PathBuf, AppError> {
    Ok(adm_agent_target_dir(app)?.join(adm_agent_file_name()))
}

const DEFAULT_CONTEXT_WINDOW: u32 = 128000;

const DEFAULT_PORT: u16 = 5678;

fn adm_agent_config_dir() -> Result<PathBuf, AppError> {
    let dir = if cfg!(target_os = "windows") {
        let local_app_data = std::env::var("LOCALAPPDATA")
            .ok()
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var("USERPROFILE")
                    .ok()
                    .map(|p| PathBuf::from(p).join("AppData").join("Local"))
            });
        match local_app_data {
            Some(p) => p.join("admAgent"),
            None => {
                return Err(AppError::msg(
                    "无法确定本地应用数据目录（LOCALAPPDATA），无法创建 admAgent 配置目录",
                ));
            }
        }
    } else {
        let home = if let Ok(p) = std::env::var("HOME") {
            PathBuf::from(p)
        } else {
            return Err(AppError::msg(
                "无法确定用户主目录，无法创建 admAgent 配置目录",
            ));
        };
        home.join(".config").join("admAgent")
    };

    Ok(dir)
}

fn active_workspace_id(app: &tauri::AppHandle) -> Option<String> {
    let state = app.state::<AppState>();
    let active = state
        .active_workspace_id
        .lock()
        .map(|g| g.clone())
        .unwrap_or(None);
    active.filter(|id| !id.is_empty())
}

fn agent_local_client() -> Option<agent_http::AgentHttpClient> {
    build_client(&AgentTransport::default_host(), Duration::from_secs(3)).ok()
}

async fn post_agent_update(
    client: &agent_http::AgentHttpClient,
    workspace_id: &str,
    tag: &str,
) -> bool {
    let update_url = format!("/v1/workspaces/{}/agent/update", workspace_id);
    match tokio::time::timeout(
        Duration::from_secs(10),
        agent_http::send(client, "POST", &update_url, Some(serde_json::json!({}))),
    )
    .await
    {
        Ok(Ok((st, _))) if (200..300).contains(&st) => {
            api_debug_log(|| format!("{}: /agent/update 完成", tag));
            true
        }
        Ok(Ok((st, _))) => {
            api_debug_log(|| format!("{} ! /agent/update HTTP {}", tag, st));
            false
        }
        Ok(Err(e)) => {
            api_debug_log(|| format!("{} ! /agent/update 失败: {}", tag, e));
            false
        }
        Err(_) => {
            api_debug_log(|| format!("{} ! /agent/update 超时", tag));
            false
        }
    }
}

fn slugify_provider_key(name: &str) -> String {
    let mut s: String = name
        .chars()
        .filter_map(|c| {
            if c.is_ascii_alphanumeric() {
                Some(c.to_ascii_lowercase())
            } else {
                None
            }
        })
        .collect();
    if s.is_empty() {
        s = "cloud".to_string();
    }
    s
}

#[derive(Deserialize)]
pub struct CloudProviderInput {
    pub name: String,

    pub base_url: String,

    pub api_key: String,

    pub context_window: u32,

    #[serde(default)]
    pub model_id: Option<String>,

    #[serde(default)]
    pub supports_images: bool,

    #[serde(default)]
    pub can_reason: bool,
}

fn require_model_id(model_id: &Option<String>) -> Result<String, AppError> {
    match model_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) => Ok(s.to_string()),
        None => bail!("模型ID不能为空"),
    }
}

#[tauri::command]
pub async fn add_cloud_provider(
    app: tauri::AppHandle,
    input: CloudProviderInput,
) -> Result<serde_json::Value, AppError> {
    let key = slugify_provider_key(&input.name);
    let model_id = require_model_id(&input.model_id)?;
    let client = ensure_agent_server_process(&app).await?;
    let body = serde_json::json!({
        "name": input.name,
        "base_url": input.base_url,
        "api_key": input.api_key,
        "model_id": model_id,
        "ctx_size": input.context_window,
        "supports_images": input.supports_images,
        "can_reason": input.can_reason
    });
    agent_config_request(
        &client,
        "PUT",
        &format!("/v1/config/providers/{}", key),
        Some(body),
    )
    .await?;
    Ok(serde_json::json!({ "key": key, "success": true }))
}

#[derive(Serialize)]
pub struct CloudProviderView {
    pub key: String,
    pub name: String,
    pub base_url: String,
    pub api_key: String,
    pub context_window: u32,

    pub model_id: String,

    pub supports_images: bool,

    pub can_reason: bool,
}

fn config_u64(v: &serde_json::Value) -> Option<u64> {
    v.as_u64()
        .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
}

#[tauri::command]
pub async fn list_cloud_providers(
    app: tauri::AppHandle,
) -> Result<Vec<CloudProviderView>, AppError> {
    let client = ensure_agent_server_process(&app).await?;
    let value = agent_config_request(&client, "GET", "/v1/config/providers", None).await?;
    let list = value.as_array().cloned().unwrap_or_default();
    let mut out = Vec::with_capacity(list.len());
    for item in list {
        let key = item
            .get("key")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();
        let name = item
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or(key.as_str())
            .to_string();
        let context_window = item
            .get("ctx_size")
            .and_then(|v| v.as_u64())
            .or_else(|| item.get("context_window").and_then(config_u64))
            .unwrap_or(0) as u32;
        out.push(CloudProviderView {
            key,
            name,
            base_url: item
                .get("base_url")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string(),
            api_key: item
                .get("api_key")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string(),
            context_window,
            model_id: item
                .get("model_id")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string(),
            supports_images: item
                .get("supports_images")
                .and_then(|v| v.as_bool())
                .unwrap_or(false),
            can_reason: item
                .get("can_reason")
                .and_then(|v| v.as_bool())
                .unwrap_or(false),
        });
    }
    Ok(out)
}

#[tauri::command]
pub async fn delete_cloud_provider(
    app: tauri::AppHandle,
    key: String,
) -> Result<serde_json::Value, AppError> {
    let client = ensure_agent_server_process(&app).await?;
    let result = agent_config_request(
        &client,
        "DELETE",
        &format!("/v1/config/providers/{}", key),
        None,
    )
    .await?;
    Ok(serde_json::json!({
        "key": key,
        "success": true,
        "active_model_cleared": result.get("active_model_cleared").and_then(|v| v.as_bool()).unwrap_or(false)
    }))
}

#[tauri::command]
pub async fn update_cloud_provider(
    app: tauri::AppHandle,
    key: String,
    input: CloudProviderInput,
) -> Result<serde_json::Value, AppError> {
    let model_id = require_model_id(&input.model_id)?;
    let client = ensure_agent_server_process(&app).await?;
    let body = serde_json::json!({
        "name": input.name,
        "base_url": input.base_url,
        "api_key": input.api_key,
        "model_id": model_id,
        "ctx_size": input.context_window,
        "supports_images": input.supports_images,
        "can_reason": input.can_reason
    });
    agent_config_request(
        &client,
        "PUT",
        &format!("/v1/config/providers/{}", key),
        Some(body),
    )
    .await?;
    Ok(serde_json::json!({ "key": key, "success": true }))
}

#[derive(Deserialize)]
pub struct LLMPoolAuthInput {
    pub base_url: String,
    #[serde(default)]
    pub name: String,
}

#[tauri::command]
pub async fn llmpool_auth_start(
    app: tauri::AppHandle,
    input: LLMPoolAuthInput,
) -> Result<serde_json::Value, AppError> {
    let client = ensure_agent_server_process(&app).await?;
    let body = serde_json::json!({
        "base_url": input.base_url,
        "name": input.name,
    });
    agent_config_request(&client, "POST", "/v1/config/llmpool/authorize", Some(body)).await
}

#[tauri::command]
pub async fn llmpool_auth_status(
    app: tauri::AppHandle,
    flow_id: String,
) -> Result<serde_json::Value, AppError> {
    let client = ensure_agent_server_process(&app).await?;
    agent_config_request(
        &client,
        "GET",
        &format!("/v1/config/llmpool/authorize/{}", flow_id),
        None,
    )
    .await
}

#[tauri::command]
pub async fn llmpool_auth_cancel(
    app: tauri::AppHandle,
    flow_id: String,
) -> Result<serde_json::Value, AppError> {
    let client = ensure_agent_server_process(&app).await?;
    agent_config_request(
        &client,
        "POST",
        &format!("/v1/config/llmpool/authorize/{}/cancel", flow_id),
        None,
    )
    .await
}

#[tauri::command]
pub async fn llmpool_auth_revoke(
    app: tauri::AppHandle,
) -> Result<serde_json::Value, AppError> {
    let client = ensure_agent_server_process(&app).await?;
    agent_config_request(&client, "POST", "/v1/config/llmpool/revoke", None).await
}

#[derive(Serialize, Deserialize, Default)]
pub struct McpServerView {
    pub name: String,

    #[serde(rename = "type", default)]
    pub kind: String,
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,

    #[serde(default)]
    pub env: std::collections::BTreeMap<String, String>,
    #[serde(default)]
    pub url: String,

    #[serde(default)]
    pub headers: std::collections::BTreeMap<String, String>,

    #[serde(default)]
    pub timeout: u32,
    #[serde(default)]
    pub disabled: bool,
}

fn mcp_body(input: &McpServerView, original_name: &str) -> serde_json::Value {
    let kind = if input.kind.trim().is_empty() {
        "stdio"
    } else {
        input.kind.trim()
    };
    serde_json::json!({
        "original_name": original_name,
        "name": input.name,
        "type": kind,
        "command": input.command,
        "args": input.args,
        "env": input.env,
        "url": input.url,
        "headers": input.headers,
        "timeout": input.timeout,
        "disabled": input.disabled
    })
}

#[tauri::command]
pub async fn list_mcp_servers(app: tauri::AppHandle) -> Result<Vec<McpServerView>, AppError> {
    let client = ensure_agent_server_process(&app).await?;
    let value = agent_config_request(&client, "GET", "/v1/config/mcp", None).await?;
    let list = value.as_array().cloned().unwrap_or_default();
    let mut out = Vec::with_capacity(list.len());
    for item in list {
        if let Ok(view) = serde_json::from_value::<McpServerView>(item) {
            out.push(view);
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn add_mcp_server(
    app: tauri::AppHandle,
    input: McpServerView,
) -> Result<serde_json::Value, AppError> {
    let client = ensure_agent_server_process(&app).await?;
    let body = mcp_body(&input, "");
    agent_config_request(&client, "PUT", "/v1/config/mcp", Some(body)).await?;
    Ok(serde_json::json!({ "name": input.name, "success": true }))
}

#[tauri::command]
pub async fn update_mcp_server(
    app: tauri::AppHandle,
    original_name: String,
    input: McpServerView,
) -> Result<serde_json::Value, AppError> {
    let client = ensure_agent_server_process(&app).await?;
    let body = mcp_body(&input, &original_name);
    agent_config_request(&client, "PUT", "/v1/config/mcp", Some(body)).await?;
    Ok(serde_json::json!({ "name": input.name, "success": true }))
}

#[tauri::command]
pub async fn delete_mcp_server(
    app: tauri::AppHandle,
    name: String,
) -> Result<serde_json::Value, AppError> {
    let client = ensure_agent_server_process(&app).await?;
    agent_config_request(
        &client,
        "POST",
        "/v1/config/mcp/remove",
        Some(serde_json::json!({ "name": name })),
    )
    .await?;
    Ok(serde_json::json!({ "name": name, "success": true }))
}

#[derive(Serialize)]
pub struct AdmAgentInfo {
    pub exists: bool,
    pub path: String,
}

#[tauri::command]
pub fn get_platform_os() -> String {
    std::env::consts::OS.to_string()
}

#[tauri::command]
pub async fn check_adm_agent(app: tauri::AppHandle) -> Result<AdmAgentInfo, AppError> {
    let path = adm_agent_path(&app)?;
    let exists = path.exists();
    Ok(AdmAgentInfo {
        exists,
        path: path.to_string_lossy().to_string(),
    })
}

fn parse_adm_agent_version_output(output: &str) -> Option<String> {
    let marker = "admAgent version ";
    let text = output.trim();
    if let Some(idx) = text.find(marker) {
        let ver = text[idx + marker.len()..].trim();
        if !ver.is_empty() {
            return Some(ver.to_string());
        }
    }

    if text.starts_with('v') && text.contains('.') {
        return Some(text.to_string());
    }
    None
}

pub fn get_adm_agent_local_version(app: &tauri::AppHandle) -> Result<Option<String>, AppError> {
    let path = adm_agent_path(app)?;
    if !path.exists() {
        return Ok(None);
    }
    let path_str = path
        .to_str()
        .ok_or_else(|| format!("admAgent 路径包含非法字符: {}", path.display()))?;

    let output = platform::create_hidden_command(path_str)
        .arg("-v")
        .output()
        .map_err(|e| format!("运行 admAgent 失败: {}", e))?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let combined = format!("{}{}", stdout, stderr);

    Ok(parse_adm_agent_version_output(&combined))
}

#[tauri::command]
pub async fn get_adm_agent_version(app: tauri::AppHandle) -> Result<Option<String>, AppError> {
    get_adm_agent_local_version(&app)
}

#[tauri::command]
pub fn get_platform_arch() -> String {
    std::env::consts::ARCH.to_string()
}

#[tauri::command]
pub async fn probe_models_endpoint(
    base_url: String,
    api_key: Option<String>,
) -> Result<Vec<String>, AppError> {
    let base = base_url.trim().trim_end_matches('/').to_string();
    if base.is_empty() {
        bail!("API 地址为空");
    }
    let url = format!("{}/models", base);
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {}", e))?;

    let mut req = client.get(&url);
    let key = api_key.unwrap_or_default();
    if !key.trim().is_empty() {
        req = req.bearer_auth(key.trim());
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("请求 {} 失败: {}", url, e))?;
    let status = resp.status();
    if !status.is_success() {
        bail!("{} 返回 HTTP {}", url, status.as_u16());
    }
    let body: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("解析 {} 响应失败: {}", url, e))?;

    let items = if let Some(arr) = body.as_array() {
        arr.clone()
    } else if let Some(arr) = body.get("data").and_then(|d| d.as_array()) {
        arr.clone()
    } else {
        bail!("{} 响应不是 OpenAI 兼容的模型列表", url);
    };

    let mut ids = Vec::new();
    for item in items {
        let id = match item {
            serde_json::Value::String(s) => s,
            other => other
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
        };
        if !id.is_empty() {
            ids.push(id);
        }
    }
    Ok(ids)
}

async fn settings_request(
    app: &tauri::AppHandle,
    method: &str,
    path: &str,
    body: Option<serde_json::Value>,
) -> Result<serde_json::Value, AppError> {
    let client = ensure_agent_server_process(app).await?;
    agent_config_request(&client, method, path, body).await
}

fn workdirs_from_value(value: &serde_json::Value) -> Vec<WorkDirEntry> {
    serde_json::from_value(
        value
            .get("workdirs")
            .cloned()
            .unwrap_or_else(|| serde_json::json!([])),
    )
    .unwrap_or_default()
}

fn default_workdir_from_value(value: &serde_json::Value) -> String {
    let dirs = workdirs_from_value(value);
    dirs.iter()
        .find(|d| d.is_default)
        .or_else(|| dirs.first())
        .map(|d| d.path.clone())
        .unwrap_or_default()
}

pub(crate) async fn fetch_default_workdir(app: &tauri::AppHandle) -> Result<String, AppError> {
    let value = settings_request(app, "GET", "/v1/settings/workdirs", None).await?;
    Ok(default_workdir_from_value(&value))
}

#[derive(Serialize)]
pub struct AgentServerInfo {
    pub host: String,
    pub workspace_id: String,
    pub client_id: String,
}

fn server_process_alive(state: &AppState) -> bool {
    let mut c = match state.agent_child.lock() {
        Ok(g) => g,
        Err(_) => return false,
    };
    match c.as_mut() {
        Some(child) => matches!(child.try_wait(), Ok(None)),
        None => true,
    }
}

pub fn current_agent_workspace(app: &tauri::AppHandle) -> Option<String> {
    let state = app.state::<AppState>();
    state
        .active_workspace_id
        .lock()
        .ok()
        .and_then(|g| g.clone())
}

fn stop_agent_server_internal(state: &tauri::State<'_, AppState>) -> Result<(), AppError> {
    {
        let mut sessions = state.agent_sessions.lock().map_err(|e| e.to_string())?;
        for (_, sess) in sessions.iter() {
            sess.sse_stop.store(true, Ordering::Relaxed);
            if let Some(task) = &sess.sse_task {
                task.abort();
            }
        }
        sessions.clear();
    }
    *state
        .active_workspace_id
        .lock()
        .map_err(|e| e.to_string())? = None;

    let old_child = state.agent_child.lock().map_err(|e| e.to_string())?.take();
    if let Some(mut child) = old_child {
        let pid = child.id().unwrap_or(0);
        if let Ok(Some(status)) = child.try_wait() {
            let uptime = state
                .agent_child_started
                .lock()
                .ok()
                .and_then(|g| *g)
                .map(|t| t.elapsed().as_millis())
                .unwrap_or(0);
            crate::common::logging::emit(crate::common::logging::Level::Error, "desktop.server", "desktop.server.died", "Owned admAgent server died", serde_json::json!({"child_pid":pid,"server_boot":stored_server_boot(&state),"exit_code":status.code(),"uptime_ms":uptime,"restart_attempt":0,"evidence":"child_exit"}), serde_json::Value::Null, "desktop").ok();
        } else {
            let uptime = state
                .agent_child_started
                .lock()
                .ok()
                .and_then(|g| *g)
                .map(|t| t.elapsed().as_millis())
                .unwrap_or(0);
            let reason = if state.app_exiting.load(Ordering::Relaxed) {
                "app_exit"
            } else {
                "user_stop"
            };
            crate::common::logging::emit(
                crate::common::logging::Level::Info,
                "desktop.server",
                "desktop.server.stop",
                "Stopping owned admAgent server",
                serde_json::json!({"child_pid":pid,"server_boot":stored_server_boot(&state),"reason":reason,"uptime_ms":uptime}),
                serde_json::Value::Null,
                "desktop",
            )
            .ok();
            *state
                .agent_child_started
                .lock()
                .map_err(|e| e.to_string())? = None;
            #[cfg(target_os = "windows")]
            {
                if let Some(pid) = child.id() {
                    let pid_str = pid.to_string();
                    let _ = platform::create_hidden_command("taskkill")
                        .args(["/PID", &pid_str, "/T", "/F"])
                        .spawn();
                }
            }
            let _ = child.start_kill();
        }
    }
    Ok(())
}

fn generate_client_id(client_id: String) -> String {
    if client_id.is_empty() {
        crate::common::logging::uuid_like()
    } else {
        client_id
    }
}

pub async fn start_agent_server(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    client_id: String,
) -> Result<AgentServerInfo, AppError> {
    let _start_guard = state.agent_start_lock.lock().await;
    let client = ensure_agent_server_process_locked(&app).await?;

    {
        let active = state
            .active_workspace_id
            .lock()
            .map(|g| g.clone())
            .unwrap_or(None);
        if let Some(ws_id) = active {
            let existing = state
                .agent_sessions
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(&ws_id)
                .map(|s| s.client_id.clone());
            if let Some(cid) = existing {
                return Ok(AgentServerInfo {
                    host: AgentTransport::default_host().display(),
                    workspace_id: ws_id,
                    client_id: cid,
                });
            }
        }
    }

    let client_id = generate_client_id(client_id);

    let workdir = match agent_config_request(&client, "GET", "/v1/settings/workdirs", None).await {
        Ok(value) => default_workdir_from_value(&value),
        Err(_) => String::new(),
    };
    let workdir_for_api = if workdir.is_empty() {
        process_workdir(&app)
    } else {
        workdir
    };

    let (status, bytes) = tokio::time::timeout(
        Duration::from_secs(10),
        agent_http::send(
            &client,
            "POST",
            "/v1/workspaces",
            Some(serde_json::json!({ "path": workdir_for_api, "client_id": &client_id })),
        ),
    )
    .await
    .map_err(|_| "创建工作区超时".to_string())?
    .map_err(|e| format!("创建工作区失败: {}", e))?;
    if !(200..300).contains(&status) {
        bail!("创建工作区失败: HTTP {}", status);
    }
    let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap_or(serde_json::json!({}));
    let workspace_id = body
        .get("id")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| "default".to_string());

    let sse_stop = Arc::new(AtomicBool::new(false));
    let app2 = app.clone();
    let ws_id = workspace_id.clone();
    let cid = client_id.clone();
    let sse_stop2 = sse_stop.clone();
    let transport = AgentTransport::default_host();
    let transport2 = transport.clone();
    let sse_task = tokio::spawn(async move {
        let _ = forward_sse_events(&app2, &transport2, &ws_id, &cid, sse_stop2).await;
    });

    {
        let mut sessions = state.agent_sessions.lock().map_err(|e| e.to_string())?;
        sessions.insert(
            workspace_id.clone(),
            AgentServerSession {
                sse_stop: sse_stop.clone(),
                sse_task: Some(sse_task),
                client_id: client_id.clone(),
            },
        );
    }
    *state
        .active_workspace_id
        .lock()
        .map_err(|e| e.to_string())? = Some(workspace_id.clone());

    let host = transport.display();
    app.emit(
        "agent-server-ready",
        serde_json::json!({ "host": host, "workspace_id": &workspace_id }),
    )
    .ok();
    Ok(AgentServerInfo {
        host,
        workspace_id,
        client_id,
    })
}

fn process_workdir(app: &tauri::AppHandle) -> String {
    #[cfg(target_os = "windows")]
    {
        let _ = app;
        config::get_exe_dir()
            .map(|d| d.to_string_lossy().to_string())
            .unwrap_or_else(|_| ".".to_string())
    }
    #[cfg(not(target_os = "windows"))]
    {
        config::get_data_dir(Some(app))
            .map(|d| d.to_string_lossy().to_string())
            .unwrap_or_else(|_| ".".to_string())
    }
}

pub(crate) static CONFIG_MIGRATE_ONCE: OnceLock<()> = OnceLock::new();

async fn run_config_migrate_legacy(app: &tauri::AppHandle) {
    if CONFIG_MIGRATE_ONCE.get().is_some() {
        return;
    }
    let Ok(binary) = adm_agent_path(app) else {
        return;
    };
    let mut cmd = tokio::process::Command::new(binary);
    cmd.arg("config").arg("migrate-legacy");
    if let Ok(dir) = adm_agent_config_dir() {
        cmd.env("ADMAGENT_GLOBAL_DATA", dir);
    }
    #[cfg(target_os = "windows")]
    {
        #[allow(unused_imports)]
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    match cmd.output().await {
        Ok(out) if out.status.success() => {
            let _ = CONFIG_MIGRATE_ONCE.set(());
        }
        Ok(out) => {
            eprintln!(
                "[admAgent] config migrate-legacy failed: {}",
                String::from_utf8_lossy(&out.stderr)
            );
            let _ = CONFIG_MIGRATE_ONCE.set(());
        }
        Err(e) => eprintln!("[admAgent] config migrate-legacy spawn failed: {}", e),
    }
}

async fn run_config_cli(app: &tauri::AppHandle, args: &[&str]) -> Option<std::process::Output> {
    let binary = adm_agent_path(app).ok()?;
    let mut cmd = tokio::process::Command::new(binary);
    cmd.arg("config");
    for arg in args {
        cmd.arg(arg);
    }
    if let Ok(dir) = adm_agent_config_dir() {
        cmd.env("ADMAGENT_GLOBAL_DATA", dir);
    }
    #[cfg(target_os = "windows")]
    {
        #[allow(unused_imports)]
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.output().await.ok()
}

async fn ensure_config_valid_for_start(app: &tauri::AppHandle) {
    let Some(out) = run_config_cli(app, &["check", "--json"]).await else {
        return;
    };
    let Ok(status) = serde_json::from_slice::<serde_json::Value>(&out.stdout) else {
        return;
    };
    if status.get("action").and_then(|v| v.as_str()) == Some("restore") {
        if let Some(restored) = run_config_cli(app, &["restore"]).await {
            if restored.status.success() {
                eprintln!("[admAgent] admAgent.json 已从 .bak 自动恢复");
            } else {
                eprintln!(
                    "[admAgent] admAgent.json 恢复失败: {}",
                    String::from_utf8_lossy(&restored.stderr)
                );
            }
        }
    }
}

async fn server_health_identity(client: &agent_http::AgentHttpClient) -> Option<serde_json::Value> {
    let (status, bytes) = tokio::time::timeout(
        Duration::from_secs(2),
        agent_http::send(client, "GET", "/v1/health", None),
    )
    .await
    .ok()?
    .ok()?;
    if !(200..300).contains(&status) {
        return None;
    }
    serde_json::from_slice::<serde_json::Value>(&bytes).ok()
}

fn remember_server_boot(state: &AppState, identity: &serde_json::Value) -> Option<String> {
    let boot = identity.get("boot").and_then(|v| v.as_str()).unwrap_or("").to_string();
    if boot.is_empty() {
        return None;
    }
    let mut slot = state.agent_server_boot.lock().unwrap_or_else(|e| e.into_inner());
    let changed = slot.as_deref() != Some(boot.as_str());
    *slot = Some(boot.clone());
    if changed { Some(boot) } else { None }
}

fn stored_server_boot(state: &AppState) -> String {
    state
        .agent_server_boot
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .unwrap_or_default()
}

pub(crate) async fn agent_server_client_if_running(
    _app: &tauri::AppHandle,
) -> Option<agent_http::AgentHttpClient> {
    let client = build_client(&AgentTransport::default_host(), Duration::from_secs(2)).ok()?;
    if health_check(&client).await {
        Some(client)
    } else {
        None
    }
}

pub(crate) async fn ensure_agent_server_process(
    app: &tauri::AppHandle,
) -> Result<agent_http::AgentHttpClient, AppError> {
    let state = app.state::<AppState>();
    let _guard = state.agent_start_lock.lock().await;
    ensure_agent_server_process_locked(app).await
}

async fn server_has_settings_api(client: &agent_http::AgentHttpClient) -> bool {
    matches!(
        tokio::time::timeout(Duration::from_secs(2), agent_http::send(client, "GET", "/v1/settings", None)).await,
        Ok(Ok((status, _))) if status != 404
    )
}

fn parse_agent_version_text(text: &str) -> String {
    let text = text.trim();
    const MARKER: &str = "admAgent version ";
    if let Some(idx) = text.find(MARKER) {
        let v = text[idx + MARKER.len()..].trim();
        if !v.is_empty() {
            return v.to_string();
        }
    }
    if text.starts_with('v') && text.contains('.') {
        return text.to_string();
    }
    String::new()
}

async fn agent_binary_version(app: &tauri::AppHandle) -> String {
    let state = app.state::<AppState>();
    if let Some(v) = state
        .agent_binary_version
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
    {
        return v;
    }
    let Ok(binary) = adm_agent_path(app) else {
        return String::new();
    };
    let mut cmd = tokio::process::Command::new(binary);
    cmd.arg("-v");
    #[cfg(target_os = "windows")]
    {
        #[allow(unused_imports)]
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let Ok(out) = cmd.output().await else {
        return String::new();
    };
    if !out.status.success() {
        return String::new();
    }
    let v = parse_agent_version_text(&String::from_utf8_lossy(&out.stdout));
    if v.is_empty() {
        return String::new();
    }
    *state
        .agent_binary_version
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some(v.clone());
    v
}

async fn server_version(client: &agent_http::AgentHttpClient) -> Option<String> {
    let (status, bytes) = tokio::time::timeout(
        Duration::from_secs(2),
        agent_http::send(client, "GET", "/v1/version", None),
    )
    .await
    .ok()?
    .ok()?;
    if !(200..300).contains(&status) {
        return None;
    }
    let value = serde_json::from_slice::<serde_json::Value>(&bytes).ok()?;
    let version = value
        .get("version")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if version.is_empty() {
        None
    } else {
        Some(version)
    }
}

async fn server_stale_version(
    app: &tauri::AppHandle,
    client: &agent_http::AgentHttpClient,
) -> Option<(String, String)> {
    let bundled = agent_binary_version(app).await;
    if bundled.is_empty() {
        return None;
    }
    let running = server_version(client).await?;
    if running == bundled {
        return None;
    }
    Some((running, bundled))
}

async fn shutdown_old_server_if_idle(client: &agent_http::AgentHttpClient) -> Option<u16> {
    match tokio::time::timeout(
        Duration::from_secs(2),
        agent_http::send(
            client,
            "POST",
            "/v1/control",
            Some(serde_json::json!({"command": "shutdown_if_idle"})),
        ),
    )
    .await
    {
        Ok(Ok((status, _))) => Some(status),
        _ => None,
    }
}

pub(crate) async fn ensure_agent_server_process_locked(
    app: &tauri::AppHandle,
) -> Result<agent_http::AgentHttpClient, AppError> {
    let state = app.state::<AppState>();
    run_config_migrate_legacy(app).await;
    ensure_config_valid_for_start(app).await;

    if let Some(client) = agent_server_client_if_running(app).await {
        let compatible = server_has_settings_api(&client).await;
        let stale_version = if compatible {
            server_stale_version(app, &client).await
        } else {
            None
        };
        if compatible && stale_version.is_none() {
            sync_local_model_capabilities_if_running(app, &client).await;
            if let Some(identity) = server_health_identity(&client).await {
                if let Some(boot) = remember_server_boot(&state, &identity) {
                    crate::common::logging::emit(
                        crate::common::logging::Level::Info,
                        "desktop.server",
                        "desktop.server.reuse",
                        "Reused running admAgent server",
                        serde_json::json!({
                            "transport": AgentTransport::default_host().display(),
                            "server_boot": boot,
                            "proc_start_token": identity.get("proc_start_token").and_then(|v| v.as_str()).unwrap_or(""),
                            "server_pid": identity.get("pid").and_then(|v| v.as_u64()).unwrap_or(0),
                            "schema_version": identity.get("schema_version").and_then(|v| v.as_u64()).unwrap_or(0)
                        }),
                        serde_json::Value::Null,
                        "desktop",
                    )
                    .ok();
                }
            }
            return Ok(client);
        }

        let stale_attrs = match &stale_version {
            Some((server_version, binary_version)) => serde_json::json!({
                "reason": "version_mismatch",
                "server_version": server_version,
                "binary_version": binary_version
            }),
            None => serde_json::json!({"reason": "settings_api_missing"}),
        };
        crate::common::logging::emit(
            crate::common::logging::Level::Warn,
            "desktop.server",
            "desktop.server.stale",
            "Stale admAgent server version detected",
            stale_attrs,
            serde_json::Value::Null,
            "desktop",
        )
        .ok();

        if shutdown_old_server_if_idle(&client).await == Some(200) {
            for _ in 0..20 {
                tokio::time::sleep(Duration::from_millis(100)).await;
                if agent_server_client_if_running(app).await.is_none() {
                    break;
                }
            }

            if agent_server_client_if_running(app).await.is_some() {
                bail!("检测到旧版 admAgent 服务仍在运行（2 秒内未能空闲退出），请退出旧版 Agent 服务后重启桌面端");
            }
        } else {
            bail!("检测到旧版 admAgent 服务正在运行且仍有活跃工作区，请退出旧版 Agent 服务后重启桌面端");
        }
        stop_agent_server_internal(&state)?;
    } else {
        stop_agent_server_internal(&state)?;
    }

    let transport = AgentTransport::default_host();
    let agent_path = adm_agent_path(app)?;
    if !agent_path.exists() {
        bail!("未找到 admAgent 工具: {}", agent_path.display());
    }
    let process_cwd = process_workdir(app);

    let mut cmd = tokio::process::Command::new(&agent_path);
    cmd.arg("server");
    cmd.env("ADM_DESKTOP_LOG", crate::common::logging::path());
    #[cfg(not(target_os = "windows"))]
    if let Ok(dir) = adm_agent_config_dir() {
        cmd.env("ADMAGENT_GLOBAL_DATA", dir);
    }
    cmd.kill_on_drop(true);
    cmd.stdout(std::process::Stdio::piped());
    cmd.stderr(std::process::Stdio::piped());
    cmd.current_dir(&process_cwd);
    #[cfg(target_os = "windows")]
    {
        #[allow(unused_imports)]
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动 admAgent server 失败: {}", e))?;
    let spawn_started = std::time::Instant::now();
    let child_pid = child.id().unwrap_or(0);
    *state
        .agent_child_started
        .lock()
        .map_err(|e| e.to_string())? = Some(spawn_started);
    crate::common::logging::emit(crate::common::logging::Level::Info, "desktop.server", "desktop.server.spawn", "Spawned admAgent server", serde_json::json!({"binary_path":agent_path.display().to_string(),"arg_count":1,"known_flags":["server"],"args_hash":crate::common::logging::hash_for_log(&format!("{} server", agent_path.display())),"log_dir":crate::common::logging::path().parent().map(|p| p.display().to_string()).unwrap_or_default(),"child_pid":child_pid}), serde_json::Value::Null, "desktop").ok();

    let app_for_stdout = app.clone();
    if let Some(stdout) = child.stdout.take() {
        tokio::spawn(async move {
            use tokio::io::AsyncReadExt;
            let mut stdout = stdout;
            let mut buf = [0u8; 4096];
            loop {
                match stdout.read(&mut buf).await {
                    Ok(0) => break,
                    Ok(n) => {
                        let text = String::from_utf8_lossy(&buf[..n]);
                        for line in text.lines().filter(|line| !line.is_empty()) {
                            crate::common::logging::raw_line("stdout", line);
                            app_for_stdout.emit("model-log", serde_json::json!({ "line": format!("[Agent] {}", line), "source": "stdout" })).ok();
                        }
                    }
                    Err(_) => break,
                }
            }
        });
    }
    let app_for_stderr = app.clone();
    if let Some(stderr) = child.stderr.take() {
        tokio::spawn(async move {
            use tokio::io::AsyncReadExt;
            let mut stderr = stderr;
            let mut buf = [0u8; 4096];
            loop {
                match stderr.read(&mut buf).await {
                    Ok(0) => break,
                    Ok(n) => {
                        let text = String::from_utf8_lossy(&buf[..n]);
                        for line in text.lines().filter(|line| !line.is_empty()) {
                            crate::common::logging::raw_line("stderr", line);
                            app_for_stderr.emit("model-log", serde_json::json!({ "line": format!("[Agent] {}", line), "source": "stderr" })).ok();
                        }
                    }
                    Err(_) => break,
                }
            }
        });
    }

    let probe_client = build_client(&transport, Duration::from_secs(2))
        .map_err(|e| format!("创建 HTTP 客户端失败: {}", e))?;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    loop {
        if health_check(&probe_client).await {
            break;
        }
        if let Ok(Some(_)) = child.try_wait() {
            if health_check(&probe_client).await {
                break;
            }
            let _ = agent_exit_state(app);
            bail!("admAgent server 进程已意外退出，退出码: 见上方日志");
        }
        if tokio::time::Instant::now() > deadline {
            bail!("等待 admAgent server 启动超时（5秒），请检查 admAgent 是否正常");
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }

    if child.try_wait().ok().flatten().is_none() {
        let mut slot = state.agent_child.lock().map_err(|e| e.to_string())?;
        if slot.is_none() {
            *slot = Some(child);
        }
    }
    if let Some(identity) = server_health_identity(&probe_client).await {
        let boot = remember_server_boot(&state, &identity);
        crate::common::logging::emit(
            crate::common::logging::Level::Info,
            "desktop.server",
            "desktop.server.ready",
            "admAgent server ready",
            serde_json::json!({
                "child_pid": child_pid,
                "server_boot": boot.unwrap_or_default(),
                "proc_start_token": identity.get("proc_start_token").and_then(|v| v.as_str()).unwrap_or(""),
                "pid": identity.get("pid").and_then(|v| v.as_u64()).unwrap_or(0),
                "startup_ms": spawn_started.elapsed().as_millis(),
                "schema_version": identity.get("schema_version").and_then(|v| v.as_u64()).unwrap_or(0)
            }),
            serde_json::Value::Null,
            "desktop",
        )
        .ok();
    }
    let _ = agent_http::send(&probe_client, "POST", "/v1/log/source", Some(serde_json::json!({"desktop_log":crate::common::logging::path().display().to_string(),"boot":crate::common::logging::boot(),"schema":1}))).await;
    sync_local_model_capabilities_if_running(app, &probe_client).await;
    Ok(probe_client)
}

#[derive(Serialize)]
pub struct EnsureAgentServerInfo {
    pub host: String,
    pub client_id: String,
}

async fn put_client_lease(
    client: &agent_http::AgentHttpClient,
    client_id: &str,
) -> Result<(), AppError> {
    let (status, bytes) = agent_http::send(
        client,
        "PUT",
        &format!("/v1/clients/{}/lease", client_id),
        Some(serde_json::json!({ "ttl_sec": 45 })),
    )
    .await
    .map_err(|e| format!("续期 Agent 服务租约失败: {}", e))?;
    if !(200..300).contains(&status) {
        bail!(
            "续期 Agent 服务租约失败: HTTP {} {}",
            status,
            String::from_utf8_lossy(&bytes)
        );
    }
    Ok(())
}

fn start_lease_heartbeat(
    app: &tauri::AppHandle,
    state: &tauri::State<'_, AppState>,
    client_id: &str,
) {
    let mut slot = match state.lease_heartbeat.lock() {
        Ok(g) => g,
        Err(e) => e.into_inner(),
    };
    if let Some((stop, task)) = slot.take() {
        stop.store(true, Ordering::Relaxed);
        task.abort();
    }
    let stop = Arc::new(AtomicBool::new(false));
    let stop2 = stop.clone();
    let app2 = app.clone();
    let cid = client_id.to_string();
    let task = tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(15)).await;
            if stop2.load(Ordering::Relaxed) {
                return;
            }
            let client = match agent_server_client_if_running(&app2).await {
                Some(c) => c,
                None => match ensure_agent_server_process(&app2).await {
                    Ok(c) => c,
                    Err(e) => {
                        eprintln!("[admAgent] 租约心跳：重新拉起 server 失败: {}", e);
                        continue;
                    }
                },
            };
            if let Err(e) = put_client_lease(&client, &cid).await {
                if let Ok(client) = ensure_agent_server_process(&app2).await {
                    if let Err(e2) = put_client_lease(&client, &cid).await {
                        eprintln!("[admAgent] 租约续期失败: {} / {}", e, e2);
                    }
                } else {
                    eprintln!("[admAgent] 租约续期失败: {}", e);
                }
            }
        }
    });
    *slot = Some((stop, task));
}

pub fn take_lease_client_id(state: &AppState) -> Option<String> {
    if let Ok(mut slot) = state.lease_heartbeat.lock() {
        if let Some((stop, task)) = slot.take() {
            stop.store(true, Ordering::Relaxed);
            task.abort();
        }
    }
    let mut guard = state.lease_client_id.lock().ok()?;
    guard.take()
}

pub async fn sync_debug_logging_from_server(
    app: &tauri::AppHandle,
    client: &agent_http::AgentHttpClient,
) {
    let (status, bytes) = match agent_http::send(client, "GET", "/v1/settings", None).await {
        Ok(r) => r,
        Err(_) => return,
    };
    if !(200..300).contains(&status) {
        return;
    }
    let enabled = serde_json::from_slice::<serde_json::Value>(&bytes)
        .ok()
        .and_then(|v| v.pointer("/debug/logging").and_then(|b| b.as_bool()))
        .unwrap_or(false);
    apply_debug_logging_setting(app, enabled);
}

static LEGACY_CONFIG_IMPORT_DONE: AtomicBool = AtomicBool::new(false);

async fn import_legacy_desktop_config(
    app: &tauri::AppHandle,
    client: &agent_http::AgentHttpClient,
) {
    if LEGACY_CONFIG_IMPORT_DONE.load(Ordering::Relaxed) {
        return;
    }
    let legacy_path = match config::get_data_dir(Some(app)) {
        Ok(dir) => dir.join("config.json"),
        Err(_) => return,
    };
    if !legacy_path.exists() {
        return;
    }
    let raw = match std::fs::read_to_string(&legacy_path) {
        Ok(r) => r,
        Err(_) => return,
    };
    let cfg: serde_json::Value = match serde_json::from_str(&raw) {
        Ok(v) => v,
        Err(_) => return,
    };
    let has_legacy_agent_fields = [
        "agent_workdirs",
        "agent_default_provider",
        "agent_vision_model",
        "agent_allow_all_tools",
        "agent_proxy",
        "agent_lsp_enabled",
        "agent_project_memory_sync",
        "agent_browser_enabled",
        "agent_browser_headless",
    ]
    .iter()
    .any(|key| cfg.get(*key).is_some());
    if !has_legacy_agent_fields {
        LEGACY_CONFIG_IMPORT_DONE.store(true, Ordering::Relaxed);
        return;
    }
    let body = serde_json::json!({ "source": "adm", "config": cfg });
    match agent_config_request(client, "POST", "/v1/settings/import", Some(body)).await {
        Ok(res) => {
            LEGACY_CONFIG_IMPORT_DONE.store(true, Ordering::Relaxed);
            if res.get("imported").and_then(|v| v.as_bool()) == Some(true) {
                if let Ok(dir) = config::get_data_dir(Some(app)) {
                    let now = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_secs())
                        .unwrap_or(0);
                    let record = serde_json::json!({ "source": "adm", "imported_at": now });
                    let _ = std::fs::write(
                        dir.join("settings_imported.json"),
                        serde_json::to_vec_pretty(&record).unwrap_or_default(),
                    );
                }
                if let Some(ws) = active_workspace_id(app) {
                    post_agent_update(client, &ws, "SettingsImport").await;
                }
            }
        }
        Err(e) => eprintln!("[admAgent] 旧配置导入失败（下次重试）: {}", e),
    }
}

#[tauri::command]
pub async fn ensure_agent_server(
    app: tauri::AppHandle,
    _state: tauri::State<'_, AppState>,
) -> Result<EnsureAgentServerInfo, AppError> {
    let (_client, lease_client_id) = ensure_daemon(&app).await?;
    Ok(EnsureAgentServerInfo {
        host: AgentTransport::default_host().display(),
        client_id: lease_client_id,
    })
}

async fn ensure_daemon(
    app: &tauri::AppHandle,
) -> Result<(agent_http::AgentHttpClient, String), AppError> {
    let client = ensure_agent_server_process(app).await?;
    let state = app.state::<AppState>();
    let lease_client_id = {
        let mut guard = state.lease_client_id.lock().map_err(|e| e.to_string())?;
        if guard.is_none() {
            *guard = Some(generate_client_id(String::new()));
        }
        guard.clone().unwrap_or_default()
    };
    put_client_lease(&client, &lease_client_id).await?;
    start_lease_heartbeat(app, &state, &lease_client_id);
    import_legacy_desktop_config(app, &client).await;
    sync_debug_logging_from_server(app, &client).await;
    Ok((client, lease_client_id))
}

pub fn warm_agent_daemon(app: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        if let Err(e) = ensure_daemon(&app).await {
            eprintln!("[admAgent] 后台预热 daemon 失败: {}", e);
        }
    });
}

pub(crate) async fn agent_config_request(
    client: &agent_http::AgentHttpClient,
    method: &str,
    path: &str,
    body: Option<serde_json::Value>,
) -> Result<serde_json::Value, AppError> {
    let (status, bytes) = agent_http::send(client, method, path, body)
        .await
        .map_err(|e| AppError::msg(format!("Agent 配置请求失败: {}", e)))?;
    if !(200..300).contains(&status) {
        let text = String::from_utf8_lossy(&bytes);
        bail!(
            "Agent 配置接口 HTTP {} {}: {}",
            status,
            path,
            text.chars().take(300).collect::<String>()
        );
    }
    if bytes.is_empty() {
        return Ok(serde_json::json!({}));
    }
    serde_json::from_slice(&bytes)
        .map_err(|e| AppError::msg(format!("解析 Agent 配置响应失败: {}", e)))
}

pub(crate) async fn apply_desktop_agent_config(
    client: &agent_http::AgentHttpClient,
    patch: serde_json::Value,
) -> Result<serde_json::Value, AppError> {
    agent_config_request(client, "PATCH", "/v1/config/desktop", Some(patch)).await
}

pub(crate) async fn build_local_provider_payload(
    app: &tauri::AppHandle,
    _client: &agent_http::AgentHttpClient,
) -> serde_json::Value {
    let state = app.state::<AppState>();
    let running = state.model_running.lock().map(|g| *g).unwrap_or(false);
    let supports_images = state
        .model_supports_images
        .lock()
        .map(|g| *g)
        .unwrap_or(false);
    let supports_reasoning = state
        .model_supports_reasoning
        .lock()
        .map(|g| *g)
        .unwrap_or(false);
    let mut ctx = DEFAULT_CONTEXT_WINDOW as i32;
    let mut port = DEFAULT_PORT;
    if let Ok(settings) = crate::pages::settings::read_desktop_settings(app) {
        if let Some(c) = settings.launch_params.ctx_size {
            if c > 0 {
                ctx = c;
            }
        }
        if let Some(p) = settings.launch_params.port {
            if p > 0 {
                port = p;
            }
        }
    }
    let port = state
        .running_port
        .lock()
        .ok()
        .and_then(|g| *g)
        .unwrap_or(port);
    let output = (ctx as f64 * 0.3).round() as i32;
    serde_json::json!({
        "base_url": format!("http://127.0.0.1:{}/v1", port),
        "model": {
            "id": "localModel",
            "name": "Local Model",
            "ctx_size": ctx,
            "output_tokens": output,
            "supports_images": running && supports_images,
            "can_reason": running && supports_reasoning
        }
    })
}

pub(crate) async fn sync_local_model_capabilities_if_running(
    app: &tauri::AppHandle,
    client: &agent_http::AgentHttpClient,
) {
    let running = app
        .state::<AppState>()
        .model_running
        .lock()
        .map(|g| *g)
        .unwrap_or(false);
    if !running {
        return;
    }
    let payload = build_local_provider_payload(app, client).await;
    if let Err(e) =
        apply_desktop_agent_config(client, serde_json::json!({ "local_provider": payload })).await
    {
        eprintln!("[admAgent] 同步本地模型能力失败: {}", e);
    }
}

pub fn sync_local_model_capabilities(app: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        let Some(client) = agent_server_client_if_running(&app).await else {
            return;
        };
        sync_local_model_capabilities_if_running(&app, &client).await;
        if let Some(ws) = active_workspace_id(&app) {
            post_agent_update(&client, &ws, "SyncCaps").await;
        }
    });
}

async fn forward_sse_events(
    app: &tauri::AppHandle,
    transport: &AgentTransport,
    workspace_id: &str,
    client_id: &str,
    stop: Arc<AtomicBool>,
) -> Result<(), AppError> {
    let path = format!(
        "/v1/workspaces/{}/events?client_id={}&delta=1",
        workspace_id, client_id
    );
    let conn = crate::common::logging::new_id("c");
    let trace = serde_json::json!({"ws":workspace_id,"client":client_id,"conn":conn});
    println!("[agent] forward_sse_events URL: {}", path);

    let client = build_client(transport, Duration::from_secs(5))
        .map_err(|e| format!("创建 SSE 客户端失败: {}", e))?;

    const SHARED_SERVER_DEATH_THRESHOLD: u32 = 3;
    let mut shared_unreachable: u32 = 0;
    let mut attempt: u64 = 0;

    loop {
        if stop.load(Ordering::Relaxed) {
            return Ok(());
        }
        attempt += 1;
        let (status, body) = match agent_http::stream_get(&client, &path).await {
            Ok(r) => r,
            Err(e) => {
                if stop.load(Ordering::Relaxed) {
                    return Ok(());
                }

                match agent_exit_state(app) {
                    AgentExitState::Died { .. } => {
                        println!(
                            "[agent] forward_sse_events: admAgent 进程已退出，通知前端自动重启"
                        );
                        api_debug_log(|| "SSE ! admAgent 进程已退出，通知前端自动重启".to_string());
                        let _ = app.emit("agent-server-died", serde_json::json!({}));
                        return Ok(());
                    }
                    AgentExitState::Unknown => {
                        shared_unreachable += 1;
                        if shared_unreachable >= SHARED_SERVER_DEATH_THRESHOLD {
                            println!("[agent] forward_sse_events: 共享 admAgent server 连续不可达，判定已退出，通知前端自动重启");
                            crate::common::logging::emit(crate::common::logging::Level::Error, "desktop.server", "desktop.server.died", "Shared admAgent server unreachable", serde_json::json!({"evidence":"transport_unreachable","failures":shared_unreachable}), trace.clone(), "desktop").ok();
                            api_debug_log(|| {
                                "SSE ! 共享 admAgent server 已退出，通知前端自动重启".to_string()
                            });
                            let _ = app.emit("agent-server-died", serde_json::json!({}));
                            return Ok(());
                        }
                    }
                    AgentExitState::Alive => {}
                }
                println!("[agent] forward_sse_events 连接失败: {}", e);
                crate::common::logging::emit(
                    crate::common::logging::Level::Warn,
                    "desktop.server",
                    "desktop.server.unreachable",
                    "admAgent server unreachable",
                    serde_json::json!({"transport":transport.display(),"err":e}),
                    trace.clone(),
                    "desktop",
                )
                .ok();
                crate::common::logging::emit(
                    crate::common::logging::Level::Warn,
                    "desktop.sse",
                    "desktop.sse.disconnect",
                    "Desktop SSE disconnected",
                    serde_json::json!({"reason":"network","attempt":attempt,"reconnect_in_ms":3000,"err":e}),
                    trace.clone(),
                    "desktop",
                )
                .ok();
                crate::common::logging::emit(
                    crate::common::logging::Level::Info,
                    "desktop.sse",
                    "desktop.sse.reconnect",
                    "Desktop SSE reconnecting",
                    serde_json::json!({"reason":"network","attempt":attempt,"delay_ms":3000}),
                    trace.clone(),
                    "desktop",
                )
                .ok();
                api_debug_log(|| format!("SSE ! 连接失败: {}", e));
                tokio::time::sleep(Duration::from_secs(3)).await;
                continue;
            }
        };
        shared_unreachable = 0;
        if !(200..300).contains(&status) {
            println!("[agent] forward_sse_events HTTP {}", status);
            crate::common::logging::emit(
                crate::common::logging::Level::Warn,
                "desktop.sse",
                "desktop.sse.disconnect",
                "Desktop SSE disconnected",
                serde_json::json!({"reason":"http_status","status":status,"attempt":attempt,"reconnect_in_ms":3000}),
                trace.clone(),
                "desktop",
            )
            .ok();
            tokio::time::sleep(Duration::from_secs(3)).await;
            continue;
        }
        let connected_at = std::time::Instant::now();
        let mut events_sent: u64 = 0;
        println!(
            "[agent] forward_sse_events SSE 已连接 workspace: {}",
            workspace_id
        );
        crate::common::logging::emit(
            crate::common::logging::Level::Info,
            "desktop.sse",
            "desktop.sse.connect",
            "Desktop SSE connected",
            serde_json::json!({"status":status,"attempt":attempt}),
            trace.clone(),
            "desktop",
        )
        .ok();
        api_debug_log(|| {
            format!(
                "SSE = 已连接 workspace={} client={}",
                workspace_id, client_id
            )
        });

        use futures_util::StreamExt;
        use http_body_util::BodyExt;
        let mut stream = body.into_data_stream();
        let mut buffer = String::new();

        while let Some(chunk_result) = stream.next().await {
            if stop.load(Ordering::Relaxed) {
                return Ok(());
            }
            let chunk = match chunk_result {
                Ok(c) => c,
                Err(_) => break,
            };
            buffer.push_str(&String::from_utf8_lossy(&chunk));
            while let Some(pos) = buffer.find("\n\n") {
                let event_text = buffer[..pos].to_string();
                buffer = buffer[pos + 2..].to_string();
                let mut event_type = String::new();
                let mut event_data = String::new();
                for line in event_text.lines() {
                    if let Some(d) = line.strip_prefix("event: ") {
                        event_type = d.to_string();
                    } else if let Some(d) = line.strip_prefix("data: ") {
                        event_data = d.to_string();
                    }
                }
                if !event_data.is_empty() {
                    events_sent += 1;
                    let mut payload: serde_json::Value = serde_json::from_str(&event_data)
                        .unwrap_or(serde_json::json!({ "raw": event_data }));

                    let is_sub_agent = is_sub_agent_event(&payload);

                    if is_sub_agent {
                        let ev_type = payload.get("type").and_then(|v| v.as_str()).unwrap_or("");
                        if ev_type == "run_complete" || ev_type == "agent_event" {
                            api_debug_log(|| summarize_sse_event(&payload).unwrap_or_default());
                        }
                    } else {
                        api_debug_log(|| summarize_sse_event(&payload).unwrap_or_default());

                        if payload.get("type").and_then(|v| v.as_str()) == Some("run_complete") {
                            if let Some(v) = payload.pointer_mut("/payload/payload/text") {
                                if let Some(s) = v.as_str() {
                                    let total = s.chars().count();
                                    if total > 200_000 {
                                        let head: String = s.chars().take(200_000).collect();
                                        *v = serde_json::json!(format!(
                                            "{}...[正文过长已截断 {} 字符]",
                                            head,
                                            total - 200_000
                                        ));
                                        api_debug_log(|| {
                                            format!(
                                                "SSE ! run_complete text 超长截断 len={}",
                                                total
                                            )
                                        });
                                    }
                                }
                            }
                        }
                        let evt = serde_json::json!({ "type": event_type, "data": payload, "workspace_id": workspace_id });
                        if let Err(e) = app.emit("agent-sse-event", evt) {
                            api_debug_log(|| {
                                format!("SSE ! emit 失败 type={} err={}", event_type, e)
                            });
                        }
                    }
                }
            }
        }

        if !stop.load(Ordering::Relaxed) {
            println!("[agent] forward_sse_events 流断开，立即重连");
            crate::common::logging::emit(
                crate::common::logging::Level::Warn,
                "desktop.sse",
                "desktop.sse.disconnect",
                "Desktop SSE disconnected",
                serde_json::json!({"reason":"stream_eof","attempt":attempt,"dur_ms":connected_at.elapsed().as_millis(),"events":events_sent,"reconnect_in_ms":0}),
                trace.clone(),
                "desktop",
            )
            .ok();
            api_debug_log(|| "SSE ! 流断开，立即重连".to_string());
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum AgentExitState {
    Alive,
    Died {
        exit_code: Option<i32>,
        uptime_ms: u128,
    },
    Unknown,
}

fn agent_exit_state(app: &tauri::AppHandle) -> AgentExitState {
    let state = app.state::<AppState>();
    let mut child = match state.agent_child.lock() {
        Ok(g) => g,
        Err(_) => return AgentExitState::Unknown,
    };
    let Some(process) = child.as_mut() else {
        return AgentExitState::Unknown;
    };
    match process.try_wait() {
        Ok(Some(status)) => {
            let pid = process.id().unwrap_or(0);
            let uptime = state
                .agent_child_started
                .lock()
                .ok()
                .and_then(|g| *g)
                .map(|t| t.elapsed().as_millis())
                .unwrap_or(0);
            crate::common::logging::emit(crate::common::logging::Level::Error, "desktop.server", "desktop.server.died", "Owned admAgent server died", serde_json::json!({"child_pid":pid,"server_boot":stored_server_boot(&state),"exit_code":status.code(),"uptime_ms":uptime,"restart_attempt":0,"evidence":"child_exit"}), serde_json::Value::Null, "desktop").ok();
            AgentExitState::Died {
                exit_code: status.code(),
                uptime_ms: uptime,
            }
        }
        Ok(None) => AgentExitState::Alive,
        Err(_) => AgentExitState::Unknown,
    }
}

static LOG_ENABLED: AtomicBool = AtomicBool::new(false);

pub fn is_debug_logging_enabled() -> bool {
    LOG_ENABLED.load(Ordering::Relaxed)
}

fn enable_api_debug_log(_app: &tauri::AppHandle) -> Option<PathBuf> {
    LOG_ENABLED.store(true, Ordering::Relaxed);
    crate::common::logging::set_level(crate::common::logging::Level::Debug);
    Some(crate::common::logging::path())
}

fn disable_api_debug_log(_app: &tauri::AppHandle) {
    LOG_ENABLED.store(false, Ordering::Relaxed);
    crate::common::logging::set_level(crate::common::logging::Level::Warn);
}

fn api_log_snippet(s: &str, max: usize) -> String {
    let flat = s.replace('\n', " ↵ ");
    flat.chars().take(max).collect()
}

pub(crate) fn api_debug_log<F: FnOnce() -> String>(line: F) {
    if !LOG_ENABLED.load(Ordering::Relaxed) {
        return;
    }
    let content = line();
    if !content.is_empty() {
        crate::common::logging::raw_line("desktop", &content);
    }
}

fn is_sub_agent_event(payload: &serde_json::Value) -> bool {
    payload
        .pointer("/payload/payload/session_id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .contains("$$")
}

fn summarize_sse_event(payload: &serde_json::Value) -> Option<String> {
    let ev = payload.get("type").and_then(|v| v.as_str()).unwrap_or("");
    let inner = payload
        .pointer("/payload/type")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let data = payload.pointer("/payload/payload");

    let field = |k: &str| -> String {
        match data.and_then(|d| d.get(k)) {
            Some(serde_json::Value::String(s)) => s.clone(),
            Some(v) => v.to_string(),
            None => String::new(),
        }
    };
    match ev {
        "run_complete" => {
            let err = field("error");
            let has_err = !err.is_empty() && err != "null";
            let flag = if has_err {
                "! run_complete"
            } else {
                "< run_complete"
            };
            let empty = field("empty_output");
            let empty_s = if empty.is_empty() {
                "false"
            } else {
                empty.as_str()
            };
            Some(format!(
                "{} run_id={} session={} error={} cancelled={} msg_id={} empty_output={}",
                flag,
                field("run_id"),
                field("session_id"),
                err,
                field("cancelled"),
                field("message_id"),
                empty_s
            ))
        }

        "agent_event" => {
            let err = field("error");
            let has_err = !err.is_empty() && err != "null";
            let flag = if has_err {
                "! agent_event"
            } else {
                "< agent_event"
            };
            Some(format!(
                "{} type={} session={} error={}",
                flag,
                field("type"),
                field("session_id"),
                err
            ))
        }

        "message" => {
            if inner == "created" {
                Some(format!(
                    "< message created role={} id={}",
                    field("role"),
                    field("id")
                ))
            } else if inner == "deleted" {
                Some(format!("< message deleted id={}", field("id")))
            } else {
                None
            }
        }

        "permission_request" => Some(format!(
            "< permission_request tool={} session={}",
            field("tool_name"),
            field("session_id")
        )),
        "permission_notification" => Some(format!(
            "< permission_notification granted={}",
            field("granted")
        )),

        "session" => None,
        "" if payload.get("raw").is_some() => Some(format!(
            "< raw {}",
            api_log_snippet(
                payload.get("raw").and_then(|v| v.as_str()).unwrap_or(""),
                200
            )
        )),
        _ => None,
    }
}

#[tauri::command]
pub async fn stop_agent_server(state: tauri::State<'_, AppState>) -> Result<(), AppError> {
    let _start_guard = state.agent_start_lock.lock().await;
    stop_agent_server_internal(&state)
}

#[tauri::command]
pub async fn agent_http_request(
    state: tauri::State<'_, AppState>,
    method: String,
    path: String,
    body: Option<serde_json::Value>,
) -> Result<serde_json::Value, AppError> {
    if !server_process_alive(&state) {
        bail!("admAgent server 未运行");
    }
    let started = std::time::Instant::now();

    let req = crate::common::logging::new_id("r");
    let level = crate::common::logging::Level::Debug;
    let request_bytes = body
        .as_ref()
        .map(|b| serde_json::to_vec(b).map(|v| v.len()).unwrap_or(0))
        .unwrap_or(0);
    let route = crate::common::logging::route_for_log(&path);
    let trace = serde_json::json!({"req": req.clone()});
    let method_upper = method.to_uppercase();
    crate::common::logging::emit(level, "desktop.http", "desktop.http.request", "Desktop HTTP request", serde_json::json!({"req":req.clone(),"method":method_upper,"route":route,"path_hash":crate::common::logging::hash_for_log(&path),"bytes":request_bytes}), trace.clone(), "desktop").ok();
    let client = build_client(&AgentTransport::default_host(), Duration::from_secs(5))
        .map_err(|e| format!("创建 HTTP 客户端失败: {}", e))?;

    let (status, bytes) = tokio::time::timeout(
        Duration::from_secs(180),
        agent_http::send_with_request_id(&client, &method, &path, body, Some(&req)),
    )
    .await
    .map_err(|_| "HTTP 请求超时".to_string())?
    .map_err(|e| {
        crate::common::logging::emit(crate::common::logging::Level::Warn, "desktop.http", "desktop.http.response", "Desktop HTTP transport failed", serde_json::json!({"req":req.clone(),"method":method_upper,"route":route,"status":0,"dur_ms":started.elapsed().as_millis(),"bytes":0,"err":e}), trace.clone(), "desktop").ok();
        format!("HTTP 请求失败: {}", e)
    })?;

    let response_level = if status >= 500 {
        crate::common::logging::Level::Error
    } else if status >= 400 {
        crate::common::logging::Level::Warn
    } else {
        level
    };
    if status == 202 || status == 204 {
        crate::common::logging::emit(response_level, "desktop.http", "desktop.http.response", "Desktop HTTP response", serde_json::json!({"req":req.clone(),"method":method_upper,"route":route,"status":status,"dur_ms":started.elapsed().as_millis(),"bytes":bytes.len()}), trace.clone(), "desktop").ok();
        return Ok(decode_success_body(status, &bytes));
    }

    if status == 200 {
        let result = decode_success_body(status, &bytes);
        crate::common::logging::emit(response_level, "desktop.http", "desktop.http.response", "Desktop HTTP response", serde_json::json!({"req":req.clone(),"method":method_upper,"route":route,"status":status,"dur_ms":started.elapsed().as_millis(),"bytes":bytes.len()}), trace.clone(), "desktop").ok();
        return Ok(result);
    }

    let text = String::from_utf8_lossy(&bytes).to_string();
    let snippet: String = text.chars().take(300).collect();
    crate::common::logging::emit(response_level, "desktop.http", "desktop.http.response", "Desktop HTTP error response", serde_json::json!({"req":req.clone(),"method":method_upper,"route":route,"status":status,"dur_ms":started.elapsed().as_millis(),"bytes":bytes.len()}), trace.clone(), "desktop").ok();
    bail!(
        "HTTP {} {} {}: {}",
        status,
        method_upper,
        path,
        snippet
    );
}

fn decode_success_body(status: u16, bytes: &[u8]) -> serde_json::Value {
    if (status == 200 || status == 202) && !bytes.is_empty() {
        if let Ok(v) = serde_json::from_slice(bytes) {
            return v;
        }
    }
    serde_json::json!({})
}

#[cfg(test)]
mod agent_http_tests {
    use super::decode_success_body;

    #[test]
    fn accepted_job_body_is_passed_through() {
        let body = br#"{"job_id":"lspjob_1","status":"queued"}"#;
        let v = decode_success_body(202, body);
        assert_eq!(v.get("job_id").and_then(|x| x.as_str()), Some("lspjob_1"));
    }

    #[test]
    fn accepted_empty_body_falls_back_to_empty_object() {
        assert_eq!(decode_success_body(202, b""), serde_json::json!({}));
        assert_eq!(decode_success_body(204, b""), serde_json::json!({}));
    }

    #[test]
    fn accepted_garbage_body_falls_back_to_empty_object() {
        assert_eq!(decode_success_body(202, b"not json"), serde_json::json!({}));
    }

    #[test]
    fn ok_body_is_parsed() {
        let v = decode_success_body(200, br#"{"servers":[]}"#);
        assert!(v.get("servers").is_some());
        assert_eq!(decode_success_body(200, b""), serde_json::json!({}));
    }
}

#[tauri::command]
pub async fn read_project_memory(
    state: tauri::State<'_, AppState>,
    workspace_id: String,
) -> Result<serde_json::Value, AppError> {
    let data_dir = fetch_workspace_data_dir(&state, &workspace_id).await?;
    if data_dir.is_empty() {
        return Ok(serde_json::json!([]));
    }

    let path = std::path::Path::new(&data_dir).join("project_memory.json");
    match std::fs::read_to_string(&path) {
        Ok(content) => Ok(serde_json::from_str(&content).unwrap_or_else(|_| serde_json::json!([]))),
        Err(_) => Ok(serde_json::json!([])),
    }
}

async fn fetch_workspace_data_dir(
    state: &tauri::State<'_, AppState>,
    workspace_id: &str,
) -> Result<String, AppError> {
    if !server_process_alive(state) {
        bail!("admAgent server 未运行");
    }
    let client = build_client(&AgentTransport::default_host(), Duration::from_secs(5))
        .map_err(|e| format!("创建 HTTP 客户端失败: {}", e))?;
    let (status, bytes) = tokio::time::timeout(
        Duration::from_secs(30),
        agent_http::send(
            &client,
            "GET",
            &format!("/v1/workspaces/{}", workspace_id),
            None,
        ),
    )
    .await
    .map_err(|_| "获取 workspace 信息超时".to_string())?
    .map_err(|e| format!("HTTP 请求失败: {}", e))?;
    if !(200..300).contains(&status) {
        bail!("HTTP {} 获取 workspace 信息失败", status);
    }
    let ws: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|e| format!("解析 workspace 响应失败: {}", e))?;
    Ok(ws
        .get("data_dir")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string())
}

#[tauri::command]
pub async fn update_project_memory(
    state: tauri::State<'_, AppState>,
    workspace_id: String,
    anchors: serde_json::Value,
) -> Result<(), AppError> {
    let data_dir = fetch_workspace_data_dir(&state, &workspace_id).await?;
    if data_dir.is_empty() {
        bail!("workspace data_dir 为空");
    }

    let arr = anchors.as_array().ok_or("anchors 必须是数组")?;
    let mut out: Vec<serde_json::Value> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    for item in arr {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let kind = obj
            .get("kind")
            .and_then(|v| v.as_str())
            .unwrap_or("constraint");
        if kind != "constraint" && kind != "decision" {
            continue;
        }
        let value = obj
            .get("value")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        if value.is_empty() {
            continue;
        }
        let key = obj
            .get("key")
            .and_then(|v| v.as_str())
            .filter(|k| !k.trim().is_empty())
            .map(|k| k.trim().to_string())
            .unwrap_or_else(|| format!("{}:{}", kind, value));
        if !seen.insert(key.clone()) {
            continue;
        }
        let mut o = serde_json::Map::new();
        o.insert("kind".into(), serde_json::json!(kind));
        o.insert("key".into(), serde_json::json!(key));
        o.insert("value".into(), serde_json::json!(value));
        if let Some(why) = obj.get("why").and_then(|v| v.as_str()) {
            let why = why.trim();
            if !why.is_empty() {
                o.insert("why".into(), serde_json::json!(why));
            }
        }
        if let Some(src) = obj.get("source").and_then(|v| v.as_str()) {
            if !src.is_empty() {
                o.insert("source".into(), serde_json::json!(src));
            }
        }
        if let Some(sal) = obj.get("salience").and_then(|v| v.as_f64()) {
            o.insert("salience".into(), serde_json::json!(sal));
        }
        o.insert("updated_at".into(), serde_json::json!(now));
        out.push(serde_json::Value::Object(o));
    }

    let path = std::path::Path::new(&data_dir).join("project_memory.json");
    let dir = path.parent().ok_or("project_memory.json 所在目录无效")?;
    std::fs::create_dir_all(dir).map_err(|e| format!("创建目录失败: {}", e))?;
    let tmp = dir.join(format!("project_memory.json.{}.tmp", std::process::id()));
    let data = serde_json::to_vec_pretty(&out).map_err(|e| format!("序列化失败: {}", e))?;
    std::fs::write(&tmp, &data).map_err(|e| format!("写入临时文件失败: {}", e))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("写入失败: {}", e))?;
    Ok(())
}

#[tauri::command]
pub async fn agent_subscribe_events(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    workspace_id: String,
    client_id: String,
) -> Result<(), AppError> {
    let mut sessions = state.agent_sessions.lock().map_err(|e| e.to_string())?;
    let sess = sessions
        .get_mut(&workspace_id)
        .ok_or("workspace session not found")?;

    if let Some(task) = &sess.sse_task {
        if !task.is_finished() {
            return Ok(());
        }
    }
    sess.sse_stop.store(true, Ordering::Relaxed);
    let _ = sess.sse_task.take();

    let new_sse_stop = Arc::new(AtomicBool::new(false));
    sess.sse_stop = new_sse_stop.clone();

    let transport = AgentTransport::default_host();

    let app2 = app.clone();
    sess.sse_task = Some(tokio::spawn(async move {
        let _ =
            forward_sse_events(&app2, &transport, &workspace_id, &client_id, new_sse_stop).await;
    }));

    Ok(())
}

#[derive(Debug, PartialEq, Eq)]
enum AgentExitAction {
    LeaveShared,

    StopOwned,
}

fn exit_action_for_control_status(status: Option<u16>) -> AgentExitAction {
    if status == Some(409) {
        AgentExitAction::LeaveShared
    } else {
        AgentExitAction::StopOwned
    }
}

fn retire_clients_and_shutdown_if_idle(client_ids: Vec<String>) -> Option<u16> {
    let (tx, rx) = std::sync::mpsc::channel::<Option<u16>>();
    std::thread::spawn(move || {
        let status = match tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
        {
            Ok(rt) => rt.block_on(async move {
                let transport = AgentTransport::default_host();
                let client = match build_client(&transport, Duration::from_secs(1)) {
                    Ok(c) => c,
                    Err(_) => return None,
                };
                for cid in &client_ids {
                    let _ = tokio::time::timeout(
                        Duration::from_millis(600),
                        agent_http::send(&client, "DELETE", &format!("/v1/clients/{}", cid), None),
                    )
                    .await;
                }
                match tokio::time::timeout(
                    Duration::from_millis(1200),
                    agent_http::send(
                        &client,
                        "POST",
                        "/v1/control",
                        Some(serde_json::json!({"command": "shutdown_if_idle"})),
                    ),
                )
                .await
                {
                    Ok(Ok((status, _))) => Some(status),
                    _ => None,
                }
            }),
            Err(_) => None,
        };
        let _ = tx.send(status);
    });
    rx.recv_timeout(Duration::from_millis(2500)).ok().flatten()
}

fn force_kill_owned_agent_child(child: &mut tokio::process::Child) {
    #[cfg(target_os = "windows")]
    {
        if let Some(pid) = child.id() {
            let pid_str = pid.to_string();
            let _ = platform::create_hidden_command("taskkill")
                .args(["/PID", &pid_str, "/T", "/F"])
                .spawn();
        }
    }
    let _ = child.start_kill();
}

pub fn kill_agent_session(state: &AppState, extra_client_ids: &[String]) {
    let mut client_ids: Vec<String> = Vec::new();
    if let Ok(mut sessions) = state.agent_sessions.lock() {
        for (_, sess) in sessions.iter() {
            sess.sse_stop.store(true, Ordering::Relaxed);
            if let Some(task) = &sess.sse_task {
                task.abort();
            }
            if !sess.client_id.is_empty() && !client_ids.contains(&sess.client_id) {
                client_ids.push(sess.client_id.clone());
            }
        }
        sessions.clear();
    }
    for cid in extra_client_ids {
        let cid = cid.trim();
        if !cid.is_empty() && !client_ids.iter().any(|c| c == cid) {
            client_ids.push(cid.to_string());
        }
    }
    let old_child = state.agent_child.lock().ok().and_then(|mut g| g.take());
    if old_child.is_none() && client_ids.is_empty() {
        return;
    }
    let shutdown_status = retire_clients_and_shutdown_if_idle(client_ids);
    let Some(mut child) = old_child else {
        return;
    };
    match exit_action_for_control_status(shutdown_status) {
        AgentExitAction::LeaveShared => {
            let pid = child.id().unwrap_or(0);
            crate::common::logging::emit(
                crate::common::logging::Level::Info,
                "desktop.server",
                "desktop.server.detach",
                "Leaving shared admAgent server running",
                serde_json::json!({"child_pid": pid, "reason": "other_clients"}),
                serde_json::Value::Null,
                "desktop",
            )
            .ok();

            std::mem::forget(child);
        }
        AgentExitAction::StopOwned => {
            let mut exited = false;
            for _ in 0..30 {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    exited = true;
                    break;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            if !exited {
                let pid = child.id().unwrap_or(0);
                crate::common::logging::emit(
                    crate::common::logging::Level::Info,
                    "desktop.server",
                    "desktop.server.stop",
                    "Stopping owned admAgent server",
                    serde_json::json!({"child_pid": pid, "reason": "app_exit"}),
                    serde_json::Value::Null,
                    "desktop",
                )
                .ok();
                force_kill_owned_agent_child(&mut child);
            }
        }
    }
}

#[cfg(test)]
mod exit_cleanup_tests {
    use super::{exit_action_for_control_status, AgentExitAction};

    #[test]
    fn control_status_maps_to_exit_action() {
        assert_eq!(
            exit_action_for_control_status(Some(409)),
            AgentExitAction::LeaveShared
        );
        assert_eq!(
            exit_action_for_control_status(Some(200)),
            AgentExitAction::StopOwned
        );
        assert_eq!(
            exit_action_for_control_status(Some(400)),
            AgentExitAction::StopOwned
        );
        assert_eq!(
            exit_action_for_control_status(None),
            AgentExitAction::StopOwned
        );
    }
}

#[tauri::command]
pub async fn create_workspace(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    path: String,
    client_id: String,
) -> Result<AgentServerInfo, AppError> {
    let _guard = state.agent_start_lock.lock().await;
    if !server_process_alive(&state) {
        bail!("admAgent server 未运行");
    }

    let transport = AgentTransport::default_host();

    let client_id = generate_client_id(client_id);

    let client = build_client(&transport, Duration::from_secs(5))
        .map_err(|e| format!("创建 HTTP 客户端失败: {}", e))?;

    let (status, bytes) = tokio::time::timeout(
        Duration::from_secs(10),
        agent_http::send(
            &client,
            "POST",
            "/v1/workspaces",
            Some(serde_json::json!({ "path": path, "client_id": &client_id })),
        ),
    )
    .await
    .map_err(|_| "创建工作区超时".to_string())?
    .map_err(|e| format!("创建工作区失败: {}", e))?;
    if !(200..300).contains(&status) {
        bail!("创建工作区失败: HTTP {}", status);
    }
    let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap_or(serde_json::json!({}));
    let workspace_id = body
        .get("id")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| "default".to_string());

    {
        let sessions = state.agent_sessions.lock().map_err(|e| e.to_string())?;
        if let Some(existing) = sessions.get(&workspace_id) {
            if let Some(task) = &existing.sse_task {
                if !task.is_finished() {
                    return Ok(AgentServerInfo {
                        host: AgentTransport::default_host().display(),
                        workspace_id: workspace_id.clone(),
                        client_id: existing.client_id.clone(),
                    });
                }
            }
        }
    }

    let sse_stop = Arc::new(AtomicBool::new(false));
    let app2 = app.clone();
    let ws_id = workspace_id.clone();
    let cid = client_id.clone();
    let sse_stop2 = sse_stop.clone();
    let t2 = transport.clone();
    let sse_task = tokio::spawn(async move {
        let _ = forward_sse_events(&app2, &t2, &ws_id, &cid, sse_stop2).await;
    });

    {
        let mut sessions = state.agent_sessions.lock().map_err(|e| e.to_string())?;
        sessions.insert(
            workspace_id.clone(),
            AgentServerSession {
                sse_stop: sse_stop.clone(),
                sse_task: Some(sse_task),
                client_id: client_id.clone(),
            },
        );
    }

    let host = transport.display();
    Ok(AgentServerInfo {
        host,
        workspace_id,
        client_id,
    })
}

#[tauri::command]
pub async fn switch_workspace(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    workspace_id: String,
) -> Result<(), AppError> {
    let previous = {
        let sessions = state.agent_sessions.lock().map_err(|e| e.to_string())?;
        if !sessions.contains_key(&workspace_id) {
            bail!("workspace {} 不存在", workspace_id);
        }
        state
            .active_workspace_id
            .lock()
            .map_err(|e| e.to_string())?
            .clone()
    };
    *state
        .active_workspace_id
        .lock()
        .map_err(|e| e.to_string())? = Some(workspace_id.clone());

    let keep_new = workspace_id;
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        evict_idle_workspaces(&state, &keep_new, previous.as_deref()).await;
    });
    Ok(())
}

async fn workspace_agent_busy(workspace_id: &str) -> Option<bool> {
    let transport = AgentTransport::default_host();
    let client = build_client(&transport, Duration::from_secs(2)).ok()?;
    let path = format!("/v1/workspaces/{}/agent", workspace_id);
    let (status, bytes) = agent_http::send(&client, "GET", &path, None).await.ok()?;
    if !(200..300).contains(&status) {
        return None;
    }
    let body: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    body.get("is_busy").and_then(|v| v.as_bool())
}

async fn evict_idle_workspaces(
    state: &tauri::State<'_, AppState>,
    keep_new: &str,
    keep_prev: Option<&str>,
) {
    let candidates: Vec<(String, Arc<AtomicBool>)> = {
        let sessions = match state.agent_sessions.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        sessions
            .iter()
            .filter(|(id, _)| id.as_str() != keep_new && Some(id.as_str()) != keep_prev)
            .map(|(id, sess)| (id.clone(), sess.sse_stop.clone()))
            .collect()
    };
    for (id, stop) in candidates {
        match workspace_agent_busy(&id).await {
            Some(false) => {}

            _ => continue,
        }

        let active = state
            .active_workspace_id
            .lock()
            .map(|g| g.clone())
            .unwrap_or(None);
        if active.as_deref() == Some(id.as_str()) {
            continue;
        }
        let removed = {
            let mut sessions = match state.agent_sessions.lock() {
                Ok(g) => g,
                Err(_) => return,
            };
            match sessions.get(&id) {
                Some(cur) if Arc::ptr_eq(&cur.sse_stop, &stop) => sessions.remove(&id),
                _ => None,
            }
        };
        if let Some(sess) = removed {
            sess.sse_stop.store(true, Ordering::Relaxed);
            if let Some(task) = sess.sse_task {
                task.abort();
            }
            crate::common::logging::emit(
                crate::common::logging::Level::Info,
                "desktop.sse",
                "desktop.sse.evict",
                "Evicted idle workspace SSE",
                serde_json::json!({ "workspace": id }),
                serde_json::Value::Null,
                "desktop",
            )
            .ok();
        }
    }
}

#[tauri::command]
pub async fn pick_workdir_folder(app: tauri::AppHandle) -> Result<String, AppError> {
    use tauri_plugin_dialog::DialogExt;

    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().pick_folder(move |path| {
        let _ = tx.send(path);
    });

    let path = rx.await.map_err(|_| "选择目录对话框失败".to_string())?;
    let path = path.ok_or_else(|| "用户取消了选择".to_string())?;

    let path = path
        .into_path()
        .map_err(|e| format!("无法获取目录路径: {}", e))?;

    Ok(path.to_string_lossy().to_string())
}

pub fn init_debug_logging(app: &tauri::AppHandle) {
    disable_api_debug_log(app);
}

pub(crate) fn apply_debug_logging_setting(app: &tauri::AppHandle, enabled: bool) {
    if enabled {
        enable_api_debug_log(app);
    } else {
        disable_api_debug_log(app);
    }
}

#[tauri::command]
pub async fn set_debug_logging(app: tauri::AppHandle, enabled: bool) -> Result<String, AppError> {
    if enabled {
        match enable_api_debug_log(&app) {
            Some(path) => Ok(path.to_string_lossy().to_string()),
            None => bail!("无法创建调试日志文件"),
        }
    } else {
        disable_api_debug_log(&app);
        Ok(crate::common::logging::path().to_string_lossy().to_string())
    }
}

#[tauri::command]
pub async fn agent_debug_log(_app: tauri::AppHandle, line: String) -> Result<(), AppError> {
    crate::common::logging::raw_line("ui", &format!("UI: {line}"));
    Ok(())
}

fn desktop_log_path() -> PathBuf {
    crate::common::logging::path()
}

fn server_log_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("ADMAGENT_LOG_DIR").filter(|v| !v.is_empty()) {
        return PathBuf::from(dir);
    }
    #[cfg(target_os = "windows")]
    {
        let base = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| dirs::data_local_dir().unwrap_or_else(|| PathBuf::from(".")));
        base.join("admAgent").join("log")
    }
    #[cfg(not(target_os = "windows"))]
    {
        dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".cache")
            .join("admAgent")
    }
}

fn server_log_path() -> PathBuf {
    server_log_dir().join("admAgent.jsonl")
}

fn parse_health_log_file(bytes: &[u8]) -> Option<PathBuf> {
    let value: serde_json::Value = serde_json::from_slice(bytes).ok()?;
    let path = PathBuf::from(value.get("log_file")?.as_str()?);
    if !path.is_absolute() || path.file_name().and_then(|n| n.to_str()) != Some("admAgent.jsonl") {
        return None;
    }
    Some(path)
}

async fn live_server_log_path() -> Option<PathBuf> {
    let client = agent_local_client()?;
    let (status, bytes) = tokio::time::timeout(
        Duration::from_secs(2),
        agent_http::send(&client, "GET", "/v1/health", None),
    )
    .await
    .ok()?
    .ok()?;
    if !(200..300).contains(&status) {
        return None;
    }
    parse_health_log_file(&bytes)
}

fn reveal_log_file(app: &tauri::AppHandle, file: &std::path::Path) -> Result<(), AppError> {
    use tauri_plugin_opener::OpenerExt;
    if file.exists() {
        app.opener()
            .reveal_item_in_dir(file)
            .map_err(|e| format!("打开日志目录失败: {}", e))?;
    } else {
        let dir = file.parent().ok_or("无法确定日志目录")?;
        std::fs::create_dir_all(dir).map_err(|e| format!("创建日志目录失败: {}", e))?;
        app.opener()
            .open_path(dir.to_string_lossy().to_string(), None::<&str>)
            .map_err(|e| format!("打开日志目录失败: {}", e))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn open_desktop_log_dir(app: tauri::AppHandle) -> Result<(), AppError> {
    reveal_log_file(&app, &desktop_log_path())
}

#[tauri::command]
pub async fn open_server_log_dir(app: tauri::AppHandle) -> Result<(), AppError> {
    let file = live_server_log_path().await.unwrap_or_else(server_log_path);
    reveal_log_file(&app, &file)
}

#[tauri::command]
pub async fn clear_all_logs() -> Result<(), AppError> {
    let _ = crate::common::logging::flush();
    let mut targets = vec![desktop_log_path(), server_log_path()];
    if let Some(live) = live_server_log_path().await {
        if !targets.contains(&live) {
            targets.push(live);
        }
    }
    let mut errors = Vec::new();
    for file in targets {
        if file.exists() {
            if let Err(err) = std::fs::OpenOptions::new()
                .write(true)
                .truncate(true)
                .open(&file)
            {
                errors.push(format!("{}: {}", file.display(), err));
            }
        }
        for i in 1..=4 {
            let mut name = file.as_os_str().to_os_string();
            name.push(format!(".{i}"));
            let backup = PathBuf::from(name);
            match std::fs::remove_file(&backup) {
                Ok(()) => {}
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                Err(err) => errors.push(format!("{}: {}", backup.display(), err)),
            }
        }
    }
    if !errors.is_empty() {
        bail!("部分日志清空失败: {}", errors.join("; "));
    }
    Ok(())
}

#[cfg(test)]
mod log_path_tests {
    use super::parse_health_log_file;

    fn health_with(path: &str) -> Vec<u8> {
        serde_json::json!({ "log_file": path })
            .to_string()
            .into_bytes()
    }

    #[test]
    fn health_log_file_accepts_absolute_canonical_path() {
        let path = std::env::temp_dir().join("admAgent.jsonl");
        let parsed =
            parse_health_log_file(&health_with(&path.to_string_lossy())).expect("应解析出日志路径");
        assert_eq!(parsed, path);
    }

    #[test]
    fn health_log_file_rejects_unusable_values() {
        assert!(parse_health_log_file(b"").is_none());
        assert!(parse_health_log_file(b"not json").is_none());
        assert!(parse_health_log_file(br#"{"boot":"x"}"#).is_none());
        let relative = health_with("admAgent.jsonl");
        assert!(parse_health_log_file(&relative).is_none());
        let other = std::env::temp_dir().join("other.jsonl");
        let other = health_with(&other.to_string_lossy());
        assert!(parse_health_log_file(&other).is_none());
    }
}

#[tauri::command]
pub async fn read_attachment_file(path: String) -> Result<serde_json::Value, AppError> {
    use base64::Engine;
    let p = PathBuf::from(&path);
    let meta = std::fs::metadata(&p).map_err(|e| format!("读取文件失败: {}", e))?;
    if !meta.is_file() {
        bail!("不是文件: {}", p.display());
    }
    const MAX_ATTACH_SIZE: u64 = 20 * 1024 * 1024;
    if meta.len() > MAX_ATTACH_SIZE {
        bail!("文件过大: {} (最大 20MB)", p.display());
    }
    let data = std::fs::read(&p).map_err(|e| format!("读取文件失败: {}", e))?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&data);
    let name = p
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| path.clone());
    Ok(serde_json::json!({ "name": name, "base64": b64 }))
}

#[tauri::command]
pub fn is_directory(path: String) -> bool {
    std::fs::metadata(&path)
        .map(|m| m.is_dir())
        .unwrap_or(false)
}

#[derive(Serialize)]
pub struct GitRepoInfo {
    pub git_installed: bool,
    pub is_repo: bool,
}

#[tauri::command]
pub fn check_git_repo(path: String) -> GitRepoInfo {
    let dir = PathBuf::from(&path);
    let not_repo = GitRepoInfo {
        git_installed: true,
        is_repo: false,
    };
    if !dir.is_dir() {
        return not_repo;
    }
    match platform::create_hidden_command("git")
        .arg("rev-parse")
        .arg("--is-inside-work-tree")
        .current_dir(&dir)
        .output()
    {
        Ok(out) => GitRepoInfo {
            git_installed: true,
            is_repo: out.status.success() && String::from_utf8_lossy(&out.stdout).trim() == "true",
        },

        Err(e) if e.kind() == std::io::ErrorKind::NotFound => GitRepoInfo {
            git_installed: false,
            is_repo: false,
        },

        Err(_) => not_repo,
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn save_attachment_file(
    app: tauri::AppHandle,
    file_name: String,
    base64_content: String,
) -> Result<String, AppError> {
    use base64::Engine;
    use std::time::{SystemTime, UNIX_EPOCH};
    let data = base64::engine::general_purpose::STANDARD
        .decode(&base64_content)
        .map_err(|e| format!("附件 base64 解码失败: {}", e))?;

    let safe_name: String = file_name
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '.' || c == '_' || c == '-' || c == ' ' {
                c
            } else {
                '_'
            }
        })
        .collect::<String>()
        .trim()
        .to_string();
    let safe_name = if safe_name.is_empty() {
        "attachment".to_string()
    } else {
        safe_name
    };
    let data_dir = config::get_data_dir(Some(&app))?;
    let dir = data_dir.join("attachments");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建附件目录失败: {}", e))?;
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let path = dir.join(format!("{}_{}", ts, safe_name));
    std::fs::write(&path, &data).map_err(|e| format!("写入附件文件失败: {}", e))?;
    Ok(path.to_string_lossy().to_string())
}

#[cfg(target_os = "windows")]
#[tauri::command]
pub async fn read_clipboard_files() -> Result<Vec<String>, String> {
    use windows::Win32::Foundation::HGLOBAL;
    use windows::Win32::System::DataExchange::{
        CloseClipboard, EnumClipboardFormats, GetClipboardData, OpenClipboard,
    };
    use windows::Win32::System::Memory::{GlobalLock, GlobalUnlock};
    use windows::Win32::System::Ole::CF_HDROP;
    use windows::Win32::UI::Shell::{DragQueryFileW, HDROP};

    let mut paths: Vec<String> = Vec::new();
    unsafe {
        if OpenClipboard(None).is_err() {
            return Ok(paths);
        }

        let mut fmt: u32 = 0;
        loop {
            let next = EnumClipboardFormats(fmt);
            if next == 0 {
                break;
            }
            fmt = next;
            if fmt == CF_HDROP.0 as u32 {
                if let Ok(handle) = GetClipboardData(CF_HDROP.0 as u32) {
                    if !handle.0.is_null() {
                        let ptr = GlobalLock(HGLOBAL(handle.0));
                        if !ptr.is_null() {
                            let hdrop = HDROP(ptr);
                            let count = DragQueryFileW(hdrop, u32::MAX, None);
                            for i in 0..count {
                                let len = DragQueryFileW(hdrop, i, None);
                                if len == 0 {
                                    continue;
                                }
                                let mut buf = vec![0u16; (len + 1) as usize];
                                DragQueryFileW(hdrop, i, Some(&mut buf));
                                let s = String::from_utf16_lossy(&buf[..len as usize]);
                                if !s.is_empty() {
                                    paths.push(s);
                                }
                            }
                            let _ = GlobalUnlock(HGLOBAL(handle.0));
                        }
                    }
                }
                break;
            }
        }
        let _ = CloseClipboard();
    }
    Ok(paths)
}

#[cfg(target_os = "macos")]
#[tauri::command]
#[allow(deprecated)]
pub async fn read_clipboard_files() -> Result<Vec<String>, String> {
    use objc2_app_kit::{NSFilenamesPboardType, NSPasteboard, NSPasteboardTypeFileURL};
    use objc2_foundation::{NSArray, NSString};

    let mut paths: Vec<String> = Vec::new();
    let pb = NSPasteboard::generalPasteboard();

    unsafe {
        if let Some(plist) = pb.propertyListForType(NSFilenamesPboardType) {
            if let Ok(arr) = plist.downcast::<NSArray>() {
                for s in arr.iter() {
                    if let Some(str) = s.downcast_ref::<NSString>() {
                        let p = str.to_string();
                        if !p.is_empty() {
                            paths.push(p);
                        }
                    }
                }
                if !paths.is_empty() {
                    return Ok(paths);
                }
            }
        }

        if let Some(items) = pb.pasteboardItems() {
            for item in items.iter() {
                if let Some(s) = item.stringForType(NSPasteboardTypeFileURL) {
                    let url = s.to_string();
                    let path = url
                        .strip_prefix("file://")
                        .map(str::to_string)
                        .unwrap_or(url);
                    if !path.is_empty() && !paths.contains(&path) {
                        paths.push(path);
                    }
                }
            }
        }
    }
    Ok(paths)
}

#[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
#[tauri::command]
pub async fn read_clipboard_files() -> Result<Vec<String>, String> {
    Ok(Vec::new())
}

static CLIPBOARD: std::sync::OnceLock<std::sync::Mutex<arboard::Clipboard>> =
    std::sync::OnceLock::new();

fn clipboard_instance() -> Result<&'static std::sync::Mutex<arboard::Clipboard>, String> {
    if let Some(cb) = CLIPBOARD.get() {
        return Ok(cb);
    }
    let cb = arboard::Clipboard::new().map_err(|e| format!("初始化系统剪贴板失败: {}", e))?;

    let _ = CLIPBOARD.set(std::sync::Mutex::new(cb));
    CLIPBOARD
        .get()
        .ok_or_else(|| "初始化系统剪贴板失败".to_string())
}

fn clipboard_read_text_blocking() -> Result<String, String> {
    let cell = clipboard_instance()?;
    let mut guard = cell.lock().map_err(|_| "系统剪贴板被占用".to_string())?;
    guard
        .get_text()
        .map_err(|e| format!("读取剪贴板失败: {}", e))
}

fn clipboard_write_text_blocking(text: String) -> Result<(), String> {
    let cell = clipboard_instance()?;
    let mut guard = cell.lock().map_err(|_| "系统剪贴板被占用".to_string())?;
    guard
        .set_text(text)
        .map_err(|e| format!("写入剪贴板失败: {}", e))
}

#[tauri::command]
pub async fn clipboard_read_text() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(clipboard_read_text_blocking)
        .await
        .map_err(|e| format!("读取剪贴板失败: {}", e))?
}

#[tauri::command]
pub async fn clipboard_write_text(text: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || clipboard_write_text_blocking(text))
        .await
        .map_err(|e| format!("写入剪贴板失败: {}", e))?
}

#[cfg(test)]
mod agent_stale_version_tests {
    use super::parse_agent_version_text;

    #[test]
    fn parses_fang_version_output() {
        assert_eq!(parse_agent_version_text("admAgent version 0.5.8-e5d28b\n"), "0.5.8-e5d28b");
    }

    #[test]
    fn parses_v_prefixed_version() {
        assert_eq!(parse_agent_version_text(" v1.2.3 "), "v1.2.3");
    }

    #[test]
    fn empty_on_unrecognized_output() {
        assert_eq!(parse_agent_version_text(""), "");
        assert_eq!(parse_agent_version_text("unexpected"), "");
    }
}

#[cfg(test)]
mod sse_sub_agent_filter_tests {
    use super::*;

    fn ev(data: serde_json::Value) -> serde_json::Value {
        serde_json::json!({ "type": "message", "payload": { "type": "created", "payload": data } })
    }

    #[test]
    fn normal_session_uuid_is_forwarded() {
        let p = ev(
            serde_json::json!({ "id": "m1", "session_id": "05068656-be01-43b1-aaa5-f9dffaa95e3d", "role": "assistant" }),
        );
        assert!(!is_sub_agent_event(&p));
    }

    #[test]
    fn openai_style_nested_session_dropped() {
        let p = ev(
            serde_json::json!({ "session_id": "f16a88b6-fc15-496b-a03c-6ebdfe54b1c3$$call_abc123" }),
        );
        assert!(is_sub_agent_event(&p));
    }

    #[test]
    fn qwen_style_nested_session_dropped() {
        let p = serde_json::json!({ "type": "run_complete", "payload": { "type": "updated", "payload": {
            "session_id": "c5a4abbd-ec37-42ef-9e4f-e691f131b83a$$chatcmpl-tool-b577aa9f6c9ceb61",
            "run_id": "run-1788225954786-v2gyqeynm", "error": "context deadline exceeded" } } });
        assert!(is_sub_agent_event(&p));
    }

    #[test]
    fn tool_body_with_dollarsigns_not_misjudged() {
        let p = ev(
            serde_json::json!({ "session_id": "05068656-be01-43b1-aaa5-f9dffaa95e3d", "role": "tool", "content": "kill -INT -$$ 12345" }),
        );
        assert!(!is_sub_agent_event(&p));
    }

    #[test]
    fn events_without_session_id_forwarded() {
        assert!(!is_sub_agent_event(
            &serde_json::json!({ "type": "config_changed" })
        ));
        assert!(!is_sub_agent_event(
            &serde_json::json!({ "raw": "not-json" })
        ));
    }
}
