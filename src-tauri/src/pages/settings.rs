use crate::common::config;
use crate::common::*;

static CONFIG_WRITE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn desktop_config_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, AppError> {
    Ok(config::get_data_dir(Some(app))?.join("config.json"))
}

pub fn read_desktop_settings(app: &tauri::AppHandle) -> Result<DesktopSettings, AppError> {
    let path = desktop_config_path(app)?;
    if !path.exists() {
        return Ok(DesktopSettings::default());
    }
    let raw = std::fs::read_to_string(&path)
        .map_err(|e| AppError::msg(format!("读取配置文件失败: {}", e)))?;
    let mut settings: DesktopSettings = serde_json::from_str(&raw)
        .map_err(|e| AppError::msg(format!("解析配置文件失败: {}", e)))?;
    settings.normalize();
    Ok(settings)
}

#[tauri::command]
pub async fn load_settings(app: tauri::AppHandle) -> Result<DesktopSettings, AppError> {
    read_desktop_settings(&app)
}

#[tauri::command]
pub async fn save_settings(
    app: tauri::AppHandle,
    mut settings: DesktopSettings,
) -> Result<DesktopSettings, AppError> {
    settings.normalize();
    let path = desktop_config_path(&app)?;
    let json = serde_json::to_string_pretty(&settings)
        .map_err(|e| AppError::msg(format!("序列化配置失败: {}", e)))?;
    let _guard = CONFIG_WRITE_LOCK.lock().map_err(|e| e.to_string())?;
    std::fs::write(&path, &json)
        .map_err(|e| AppError::msg(format!("写入配置文件失败: {}", e)))?;
    if let Ok(file) = std::fs::File::open(&path) {
        let _ = file.sync_all();
    }
    Ok(settings)
}

#[tauri::command]
pub async fn get_app_version(app: tauri::AppHandle) -> Result<String, AppError> {
    let version = app
        .config()
        .version
        .clone()
        .unwrap_or_else(|| "0.0.0".to_string());
    Ok(version)
}

#[tauri::command]
pub async fn get_tauri_version() -> Result<String, AppError> {
    Ok(tauri::VERSION.to_string())
}

#[tauri::command]
pub async fn get_llamacpp_version(app: tauri::AppHandle) -> Result<String, AppError> {
    let server_path = config::get_llama_server_path(Some(&app))?;

    #[cfg(target_os = "windows")]
    if !crate::pages::index::check_vc_redist_installed(server_path.parent()) {
        return Err(AppError::msg(
            "系统缺少 Visual C++ 运行库（VCRUNTIME140_1.dll），无法读取 llama-server 版本。请先安装 VC++ 2015-2022 运行库后重试。",
        ));
    }

    let server_path_str = server_path.to_string_lossy().to_string();

    let mut cmd = std::process::Command::new(&server_path);
    cmd.stdin(std::process::Stdio::null());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(llamacpp_dir) = config::get_llamacpp_dir(Some(&app)) {
            cmd.env(
                "DYLD_LIBRARY_PATH",
                llamacpp_dir.to_string_lossy().to_string(),
            );
        }
    }
    #[cfg(target_os = "linux")]
    {
        if let Ok(llamacpp_dir) = config::get_llamacpp_dir(Some(&app)) {
            cmd.env(
                "LD_LIBRARY_PATH",
                llamacpp_dir.to_string_lossy().to_string(),
            );
        }
    }

    let (tx, rx) = tokio::sync::oneshot::channel();
    tokio::task::spawn_blocking(move || {
        let _ = tx.send(cmd.arg("--version").output());
    });

    let output = match tokio::time::timeout(std::time::Duration::from_secs(5), rx).await {
        Ok(Ok(Ok(out))) => out,
        Ok(Ok(Err(e))) => {
            let raw = format!(
                "执行 llama-server --version 失败: {} | path: {}",
                e, server_path_str
            );
            return Err(AppError::msg(decorate_permission_hint(&e, raw)));
        }
        Ok(Err(_)) => {
            return Err(AppError::msg(format!(
                "执行 llama-server --version 失败：子任务通道已关闭 | path: {}",
                server_path_str
            )));
        }
        Err(_) => {
            return Err(AppError::msg(format!(
                "执行 llama-server --version 超时（5s），可能被杀软拦截、扫描或子进程挂起，请尝试在杀软中将此目录加入白名单后重启软件 | path: {}",
                server_path_str
            )));
        }
    };

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);

    let version_info = if stdout.is_empty() {
        stderr.to_string()
    } else {
        stdout.to_string()
    };

    for line in version_info.lines() {
        let line_trimmed = line.trim();
        let lower = line_trimmed.to_lowercase();
        if lower.contains("version") {
            if let Some(pos) = lower.find("version") {
                let start = pos + 7;
                if start < line_trimmed.len() {
                    let after_version = line_trimmed[start..].trim();
                    let clean_part = if let Some(pos) = after_version.find(':') {
                        after_version[pos + 1..].trim()
                    } else {
                        after_version
                    };
                    if !clean_part.is_empty() {
                        let semver = clean_part.split_whitespace().next().unwrap_or(clean_part);
                        return Ok(semver.to_string());
                    }
                }
            }
        }
    }

    Err(AppError::msg(format!(
        "无法解析版本号 | path: {} | output: {}",
        server_path_str,
        version_info.trim()
    )))
}

fn decorate_permission_hint(io_err: &std::io::Error, raw_msg: String) -> String {
    let looks_blocked = matches!(io_err.kind(), std::io::ErrorKind::PermissionDenied)
        || io_err.raw_os_error() == Some(5)
        || raw_msg.contains("Access is denied")
        || raw_msg.contains("PermissionDenied")
        || raw_msg.contains("拒绝访问");

    if looks_blocked {
        format!(
            "{} | 提示：可能被 Windows Defender / 第三方杀软 / 访问受保护文件夹拦截，请将所在目录加入白名单后重启软件",
            raw_msg
        )
    } else {
        raw_msg
    }
}
