use crate::app_state::AppState;
use crate::bail;
use crate::common::config;
use crate::common::utils::archive;
use crate::common::utils::download::download_with_resume;
use crate::common::utils::platform;
use crate::common::*;
use crate::pages::settings::get_llamacpp_version;

use tauri::Emitter;

#[cfg(target_os = "windows")]
fn extract_nvidia_series(gpu_name: &str) -> Option<u32> {
    let upper = gpu_name.to_uppercase();
    let search_from = if let Some(pos) = upper.find("RTX ") {
        pos + 4
    } else if let Some(pos) = upper.find("GTX ") {
        pos + 4
    } else {
        return None;
    };

    if search_from >= gpu_name.len() {
        return None;
    }
    let remaining = &gpu_name[search_from..];
    let num_str: String = remaining
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    if num_str.is_empty() {
        return None;
    }
    let model_num: u32 = num_str.parse().ok()?;
    if model_num >= 1000 {
        Some(model_num / 100)
    } else {
        Some(model_num / 10)
    }
}

#[cfg(target_os = "windows")]
const VC_RUNTIME_DLLS: [&str; 3] = ["vcruntime140.dll", "vcruntime140_1.dll", "msvcp140.dll"];

#[cfg(target_os = "windows")]
pub fn check_vc_redist_installed(app_local_dir: Option<&std::path::Path>) -> bool {
    let dirs: Vec<std::path::PathBuf> =
        std::iter::once(std::path::PathBuf::from(r"C:\Windows\System32"))
            .chain(app_local_dir.map(|dir| dir.to_path_buf()))
            .collect();

    VC_RUNTIME_DLLS
        .iter()
        .all(|dll| dirs.iter().any(|dir| dir.join(dll).is_file()))
}

#[cfg(target_os = "linux")]
fn vulkan_loader_present() -> bool {
    for ldconfig in ["/sbin/ldconfig", "/usr/sbin/ldconfig", "ldconfig"] {
        if let Ok(out) = std::process::Command::new(ldconfig).arg("-p").output() {
            if out.status.success() {
                return String::from_utf8_lossy(&out.stdout).contains("libvulkan.so.1");
            }
        }
    }
    const CANDIDATES: [&str; 5] = [
        "/usr/lib/x86_64-linux-gnu/libvulkan.so.1",
        "/usr/lib/aarch64-linux-gnu/libvulkan.so.1",
        "/usr/lib64/libvulkan.so.1",
        "/usr/lib/libvulkan.so.1",
        "/usr/local/lib/libvulkan.so.1",
    ];
    CANDIDATES.iter().any(|p| std::path::Path::new(p).exists())
}

#[cfg(target_os = "linux")]
fn vulkan_icd_present() -> bool {
    if [
        std::env::var("VK_ICD_FILENAMES"),
        std::env::var("VK_DRIVER_FILES"),
    ]
    .iter()
    .any(|v| v.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false))
    {
        return true;
    }
    let mut dirs = vec![
        std::path::PathBuf::from("/usr/share/vulkan/icd.d"),
        std::path::PathBuf::from("/usr/local/share/vulkan/icd.d"),
        std::path::PathBuf::from("/etc/vulkan/icd.d"),
    ];
    if let Ok(home) = std::env::var("HOME") {
        dirs.push(std::path::PathBuf::from(home).join(".local/share/vulkan/icd.d"));
    }
    dirs.iter().any(|dir| {
        std::fs::read_dir(dir)
            .map(|entries| {
                entries
                    .flatten()
                    .any(|e| e.path().extension().and_then(|ext| ext.to_str()) == Some("json"))
            })
            .unwrap_or(false)
    })
}

pub fn llamacpp_runtime_warning() -> Option<String> {
    #[cfg(target_os = "linux")]
    {
        if !vulkan_loader_present() {
            return Some(
                "未检测到 Vulkan 运行库（libvulkan.so.1）：Linux 版 llama.cpp 只有 Vulkan 构建，\
                 缺它只能用 CPU 推理。请安装 libvulkan1（Debian/Ubuntu）或 vulkan-loader（Fedora/Arch）"
                    .to_string(),
            );
        }
        if !vulkan_icd_present() {
            return Some(
                "已装 Vulkan 运行库，但未找到显卡 Vulkan 驱动（/usr/share/vulkan/icd.d 下无 ICD）：\
                 只能用 CPU 推理。请安装显卡厂商的 Vulkan 驱动（NVIDIA 为 nvidia 驱动自带的 libGLX_nvidia，\
                 AMD/Intel 为 mesa-vulkan-drivers）"
                    .to_string(),
            );
        }
        None
    }
    #[cfg(not(target_os = "linux"))]
    {
        None
    }
}

#[cfg(target_os = "windows")]
fn llama_server_dir(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    let dir = config::get_llamacpp_dir(Some(app)).ok()?;
    config::find_llama_server_in_dir(&dir)
        .and_then(|exe| exe.parent().map(|p| p.to_path_buf()))
        .or(Some(dir))
}

fn detect_hardware_for_llamacpp() -> HardwareDetectResult {
    let os = if cfg!(target_os = "windows") {
        "windows".to_string()
    } else if cfg!(target_os = "macos") {
        "macos".to_string()
    } else {
        "linux".to_string()
    };

    #[allow(unused_mut)]
    let mut gpu_vendor = None;
    #[allow(unused_mut)]
    let mut gpu_name = None;
    #[allow(unused_mut)]
    let mut nvidia_series = None;

    #[cfg(target_os = "windows")]
    {
        if let Ok(output) = platform::create_hidden_command("powershell")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name",
            ])
            .output()
        {
            let stdout = String::from_utf8_lossy(&output.stdout);
            let mut nvidia_found = None;
            let mut amd_found = None;
            let mut intel_found = None;
            let mut first_gpu = None;

            for line in stdout.lines() {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if first_gpu.is_none() {
                    first_gpu = Some(trimmed.to_string());
                }
                let lower = trimmed.to_lowercase();
                if lower.contains("nvidia")
                    || lower.contains("geforce")
                    || lower.contains("rtx")
                    || lower.contains("gtx")
                {
                    let series = extract_nvidia_series(trimmed);
                    if nvidia_found.is_none() {
                        nvidia_found = Some((trimmed.to_string(), series));
                    }
                } else if lower.contains("amd") || lower.contains("radeon") {
                    if amd_found.is_none() {
                        amd_found = Some(trimmed.to_string());
                    }
                } else if lower.contains("intel") {
                    if intel_found.is_none() {
                        intel_found = Some(trimmed.to_string());
                    }
                }
            }

            if let Some((name, series)) = nvidia_found {
                gpu_vendor = Some("nvidia".to_string());
                gpu_name = Some(name);
                nvidia_series = series;
            } else if let Some(name) = amd_found {
                gpu_vendor = Some("amd".to_string());
                gpu_name = Some(name);
            } else if let Some(name) = intel_found {
                gpu_vendor = Some("intel".to_string());
                gpu_name = Some(name);
            } else if let Some(name) = first_gpu {
                gpu_name = Some(name);
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(output) = std::process::Command::new("system_profiler")
            .args(["SPDisplaysDataType"])
            .output()
        {
            let stdout = String::from_utf8_lossy(&output.stdout);
            if stdout.contains("Chipset Model") || stdout.contains("Metal") {
                gpu_name = Some("Apple GPU".to_string());
                gpu_vendor = Some("apple".to_string());
            }
        }
    }

    HardwareDetectResult {
        os,
        gpu_vendor,
        gpu_name,
        nvidia_series,
    }
}

fn get_llamacpp_download_url(hardware: &HardwareDetectResult) -> Result<String, AppError> {
    match hardware.os.as_str() {
        "macos" => Ok("https://adm.tuduoduo.top/llamacpp/macos.tar.gz".to_string()),
        "linux" => Ok("https://adm.tuduoduo.top/llamacpp/ubuntu-vulkan.tar.gz".to_string()),
        "windows" => match hardware.gpu_vendor.as_deref() {
            Some("nvidia") => {
                Ok("https://adm.tuduoduo.top/llamacpp/windows-CUDA12.zip".to_string())
            }
            Some("amd") => Ok("https://adm.tuduoduo.top/llamacpp/vulkan.zip".to_string()),
            Some("intel") => Ok("https://adm.tuduoduo.top/llamacpp/vulkan.zip".to_string()),
            Some(other) => {
                eprintln!("[WARN] 不支持的显卡型号: {}，将使用 Vulkan 版本", other);
                Ok("https://adm.tuduoduo.top/llamacpp/vulkan.zip".to_string())
            }
            None => {
                eprintln!("[WARN] 未检测到支持的显卡，将使用 Vulkan 版本");
                Ok("https://adm.tuduoduo.top/llamacpp/vulkan.zip".to_string())
            }
        },
        other => {
            bail!("不支持的操作系统: {}，当前仅支持 Windows 和 macOS", other)
        }
    }
}

fn compare_versions(current: &str, remote: &str) -> std::cmp::Ordering {
    let parse_version = |v: &str| -> Vec<u32> {
        v.trim()
            .split('.')
            .filter_map(|s| s.parse::<u32>().ok())
            .collect()
    };

    let cur_parts = parse_version(current);
    let rem_parts = parse_version(remote);

    for i in 0..cur_parts.len().max(rem_parts.len()) {
        let cur = cur_parts.get(i).copied().unwrap_or(0);
        let rem = rem_parts.get(i).copied().unwrap_or(0);
        if cur < rem {
            return std::cmp::Ordering::Less;
        }
        if cur > rem {
            return std::cmp::Ordering::Greater;
        }
    }
    std::cmp::Ordering::Equal
}

const GITCODE_RELEASES_API: &str =
    "https://api.gitcode.com/api/v5/repos/AutoDeployModel/adm/releases?per_page=20";
const GITCODE_RELEASES_PAGE: &str = "https://gitcode.com/AutoDeployModel/adm/releases";

struct UpdateRelease {
    version: String,
    download_url: Option<String>,
    changelog_url: String,
}

fn normalize_release_version(tag: &str) -> Option<String> {
    let trimmed = tag.trim();
    let stripped = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    if stripped.is_empty() {
        return None;
    }
    if !stripped
        .chars()
        .next()
        .map(|c| c.is_ascii_digit())
        .unwrap_or(false)
    {
        return None;
    }
    if !stripped
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_')
    {
        return None;
    }
    Some(stripped.to_string())
}

fn select_gitcode_release(releases: &[GitCodeRelease]) -> Option<(String, &GitCodeRelease)> {
    let mut best: Option<(String, &GitCodeRelease)> = None;
    for release in releases {
        if release.prerelease {
            continue;
        }
        let Some(version) = normalize_release_version(&release.tag_name) else {
            continue;
        };
        let is_newer = match &best {
            None => true,
            Some((best_version, _)) => {
                compare_versions(&version, best_version) == std::cmp::Ordering::Greater
            }
        };
        if is_newer {
            best = Some((version, release));
        }
    }
    best
}

fn is_adm_go_asset(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.starts_with("adm-go") || lower.starts_with("adm_go") || lower.starts_with("admgo")
}

fn release_asset_matches_arch(name: &str, arch: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    match arch {
        "x86_64" | "amd64" | "x64" => {
            lower.contains("x64")
                || lower.contains("amd64")
                || lower.contains("x86_64")
                || lower.contains("x86-64")
        }
        "aarch64" | "arm64" => lower.contains("aarch64") || lower.contains("arm64"),
        other => lower.contains(&other.to_ascii_lowercase()),
    }
}

fn pick_release_asset<'a>(
    assets: &[&'a GitCodeReleaseAsset],
    exts: &[&str],
    arch: &str,
) -> Option<&'a GitCodeReleaseAsset> {
    for ext in exts {
        let matched: Vec<&GitCodeReleaseAsset> = assets
            .iter()
            .copied()
            .filter(|a| a.name.to_ascii_lowercase().ends_with(ext))
            .collect();
        if matched.is_empty() {
            continue;
        }
        if let Some(asset) = matched
            .iter()
            .copied()
            .find(|a| release_asset_matches_arch(&a.name, arch))
        {
            return Some(asset);
        }
        return matched.first().copied();
    }
    None
}

fn select_release_asset<'a>(
    release: &'a GitCodeRelease,
    os: &str,
    arch: &str,
    prefer_appimage: bool,
) -> Option<&'a GitCodeReleaseAsset> {
    let assets: Vec<&GitCodeReleaseAsset> = release
        .assets
        .iter()
        .filter(|asset| {
            let name = asset.name.trim();
            let url = asset.browser_download_url.trim();
            name.to_ascii_lowercase().starts_with("adm")
                && !is_adm_go_asset(name)
                && url.starts_with("https://")
        })
        .collect();
    match os {
        "windows" => pick_release_asset(&assets, &[".exe"], arch),
        "macos" => pick_release_asset(&assets, &[".dmg", ".pkg"], arch),
        "linux" => {
            let exts: &[&str] = if prefer_appimage {
                &[".appimage", ".deb"]
            } else {
                &[".deb", ".appimage"]
            };
            pick_release_asset(&assets, exts, arch)
        }
        _ => None,
    }
}

async fn fetch_update_release() -> Result<UpdateRelease, AppError> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .user_agent("ADM-Updater")
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {}", e))?;

    let response = client
        .get(GITCODE_RELEASES_API)
        .send()
        .await
        .map_err(|e| format!("检查更新失败: {}", e))?;

    if !response.status().is_success() {
        bail!("服务器返回错误状态码: {}", response.status());
    }

    let text = response
        .text()
        .await
        .map_err(|e| format!("读取响应文本失败: {}", e))?;

    let releases: Vec<GitCodeRelease> = serde_json::from_str(&text)
        .map_err(|e| AppError::msg(format!("解析更新信息失败: {}", e)))?;

    let (version, release) =
        select_gitcode_release(&releases).ok_or_else(|| AppError::msg("未找到可用的正式版本"))?;

    let prefer_appimage = std::env::var_os("APPIMAGE")
        .map(|v| !v.is_empty())
        .unwrap_or(false);
    let download_url = select_release_asset(
        release,
        std::env::consts::OS,
        std::env::consts::ARCH,
        prefer_appimage,
    )
    .map(|asset| asset.browser_download_url.trim().to_string());
    let changelog_url = release_changelog_url(&release.tag_name);

    Ok(UpdateRelease {
        version,
        download_url,
        changelog_url,
    })
}

fn release_changelog_url(tag: &str) -> String {
    format!("{}/tag/{}", GITCODE_RELEASES_PAGE, tag.trim())
}

#[tauri::command]
pub async fn get_system_info(state: tauri::State<'_, AppState>) -> Result<SystemInfo, AppError> {
    let mut sys = state.sys.lock().map_err(|e| format!("锁获取失败: {}", e))?;
    sys.refresh_all();

    let total_ram = sys.total_memory();
    let used_ram = sys.used_memory();
    let cpu_usage = sys.global_cpu_usage();
    let cpu_physical_cores = sys.physical_core_count().unwrap_or(0);
    let cpu_logical_cores = sys.cpus().len();

    let gpus = platform::get_gpu_devices();

    #[cfg(target_os = "macos")]
    let (total_vram, used_vram, has_gpu) = if gpus.is_empty() {
        platform::get_gpu_info()
    } else {
        (sys.total_memory(), 0, true)
    };
    #[cfg(not(target_os = "macos"))]
    let (total_vram, used_vram, has_gpu) = if gpus.is_empty() {
        platform::get_gpu_info()
    } else {
        (
            gpus.iter().map(|g| g.total_vram).sum(),
            gpus.iter().map(|g| g.used_vram).sum(),
            true,
        )
    };

    Ok(SystemInfo {
        total_ram,
        used_ram,
        total_vram,
        used_vram,
        has_gpu,
        cpu_usage,
        cpu_physical_cores,
        cpu_logical_cores,
        gpus,
    })
}

#[tauri::command]
pub async fn check_update(app: tauri::AppHandle) -> Result<UpdateCheckResult, AppError> {
    let current_version = app
        .config()
        .version
        .clone()
        .unwrap_or_else(|| "0.0.0".to_string());

    let release = fetch_update_release().await?;
    let has_update =
        compare_versions(&current_version, &release.version) == std::cmp::Ordering::Less;

    let mut llamacpp_local_version: Option<String> = None;
    let mut llamacpp_needs_update = false;
    let mut llamacpp_download_url: Option<String> = None;

    let llamacpp_installed = config::get_llamacpp_dir(Some(&app))
        .map(|dir| config::find_llama_server_in_dir(&dir).is_some())
        .unwrap_or(false);

    if llamacpp_installed {
        llamacpp_local_version = Some(match get_llamacpp_version(app.clone()).await {
            Ok(local_ver) => local_ver,
            Err(_) => "unknown".to_string(),
        });
    } else {
        llamacpp_needs_update = true;
        let hardware = detect_hardware_for_llamacpp();
        if let Ok(url) = get_llamacpp_download_url(&hardware) {
            llamacpp_download_url = Some(url);
        }
    }

    #[cfg(target_os = "windows")]
    let vc_redist_installed = check_vc_redist_installed(llama_server_dir(&app).as_deref());
    #[cfg(not(target_os = "windows"))]
    let vc_redist_installed = true;

    Ok(UpdateCheckResult {
        has_update,
        remote_version: release.version,
        current_version,
        download_url: release.download_url,
        changelog_url: Some(release.changelog_url),
        llamacpp_needs_update,
        llamacpp_remote_version: None,
        llamacpp_local_version,
        llamacpp_download_url,
        vc_redist_installed,
    })
}

#[tauri::command]
pub fn check_vc_redist(app: tauri::AppHandle) -> bool {
    #[cfg(target_os = "windows")]
    {
        check_vc_redist_installed(llama_server_dir(&app).as_deref())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        true
    }
}

#[tauri::command]
pub fn check_llamacpp_runtime() -> Option<String> {
    llamacpp_runtime_warning()
}

fn app_update_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, AppError> {
    use tauri::Manager;
    let dir = match app.path().app_data_dir() {
        Ok(data_dir) => data_dir.join("updates"),
        Err(_) => config::get_base_dir(Some(app))?.join("updates"),
    };
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建更新目录失败: {}", e))?;
    Ok(dir)
}

fn app_update_file_name(url: &str, version: &str) -> String {
    let raw = url
        .split(['?', '#'])
        .next()
        .unwrap_or("")
        .rsplit('/')
        .next()
        .unwrap_or("");
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '-' || *c == '_')
        .collect();
    let cleaned = cleaned.trim_matches('.');

    let version_filtered: String = version
        .trim()
        .trim_start_matches('v')
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '-' || *c == '_')
        .collect();
    let version_filtered = version_filtered.trim_matches('.').to_string();
    let version = if version_filtered.is_empty() {
        "unknown".to_string()
    } else {
        version_filtered
    };

    if cleaned.is_empty() {
        format!("ADM-{}-setup", version)
    } else {
        format!("ADM-{}-{}", version, cleaned)
    }
}

#[cfg(target_os = "linux")]
fn ensure_installer_executable(path: &std::path::Path) {
    use std::os::unix::fs::PermissionsExt;
    if let Ok(meta) = std::fs::metadata(path) {
        let mut perms = meta.permissions();
        perms.set_mode(0o755);
        let _ = std::fs::set_permissions(path, perms);
    }
}

#[cfg(not(target_os = "linux"))]
fn ensure_installer_executable(_path: &std::path::Path) {}

#[tauri::command]
pub async fn download_app_update(
    app: tauri::AppHandle,
    version: String,
    url: String,
) -> Result<String, AppError> {
    let url = url.trim().to_string();
    if !url.starts_with("http://") && !url.starts_with("https://") {
        bail!("更新下载地址无效: {}", url);
    }

    let dir = app_update_dir(&app)?;
    let file_name = app_update_file_name(&url, &version);
    let final_path = dir.join(&file_name);
    let part_path = dir.join(format!("{}.part", file_name));

    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path == final_path || path == part_path {
                continue;
            }
            if path.is_file() {
                let _ = std::fs::remove_file(&path);
            }
        }
    }

    let app_clone = app.clone();
    let emit = move |status: &str, progress: u8| {
        app_clone
            .emit(
                "app-update-progress",
                serde_json::json!({ "status": status, "progress": progress }),
            )
            .ok();
    };

    if final_path.exists() {
        ensure_installer_executable(&final_path);
        emit("done", 100);
        return Ok(final_path.to_string_lossy().to_string());
    }

    emit("downloading", 0);

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(1800))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {}", e))?;

    let app_progress = app.clone();
    download_with_resume(
        &client,
        &url,
        &final_path,
        &part_path,
        |progress, _downloaded, _total| {
            app_progress
                .emit(
                    "app-update-progress",
                    serde_json::json!({ "status": "downloading", "progress": progress }),
                )
                .ok();
        },
    )
    .await?;

    ensure_installer_executable(&final_path);

    emit("done", 100);
    Ok(final_path.to_string_lossy().to_string())
}

#[cfg(any(target_os = "linux", test))]
fn is_deb_installer_path(path: &std::path::Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("deb"))
        .unwrap_or(false)
}

#[tauri::command]
pub async fn install_app_update(app: tauri::AppHandle, path: String) -> Result<(), AppError> {
    let dir = app_update_dir(&app)?;
    let dir_real = std::fs::canonicalize(&dir).unwrap_or_else(|_| dir.clone());

    let installer = std::fs::canonicalize(&path)
        .map_err(|_| AppError::msg("安装包不存在或已被删除，请重新下载"))?;
    if !installer.starts_with(&dir_real) {
        bail!("安装包路径不合法: {}", path);
    }
    if !installer.is_file() {
        bail!("安装包不存在: {}", path);
    }

    let install_path = installer.clone();
    tauri::async_runtime::spawn_blocking(move || launch_installer(&install_path))
        .await
        .map_err(|e| AppError::msg(format!("安装任务异常: {}", e)))??;

    crate::cleanup_processes(&app);
    app.exit(0);
    Ok(())
}

#[cfg(target_os = "windows")]
fn launch_installer(path: &std::path::Path) -> Result<(), AppError> {
    use std::os::windows::process::CommandExt;

    const DETACHED_PROCESS: u32 = 0x0000_0008;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;

    let spawn = |flags: u32| {
        let mut cmd = std::process::Command::new(path);
        cmd.creation_flags(flags);
        cmd.spawn()
    };

    match spawn(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB) {
        Ok(_) => Ok(()),
        Err(_) => spawn(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP)
            .map(|_| ())
            .map_err(|e| AppError::msg(format!("启动安装程序失败: {}", e))),
    }
}

#[cfg(target_os = "macos")]
fn launch_installer(path: &std::path::Path) -> Result<(), AppError> {
    let mut cmd = std::process::Command::new("open");
    cmd.arg(path);
    platform::spawn_detached(&mut cmd)
        .map(|_| ())
        .map_err(|e| AppError::msg(format!("打开安装包失败: {}", e)))
}

#[cfg(target_os = "linux")]
fn launch_installer(path: &std::path::Path) -> Result<(), AppError> {
    if is_deb_installer_path(path) {
        return install_deb_package(path);
    }

    ensure_installer_executable(path);

    if let Some(current) = std::env::var_os("APPIMAGE").map(std::path::PathBuf::from) {
        if current.as_path() != path {
            replace_appimage(&current, path)?;
            return spawn_installer(&current);
        }
    }
    spawn_installer(path)
}

#[cfg(target_os = "linux")]
fn spawn_installer(path: &std::path::Path) -> Result<(), AppError> {
    let mut cmd = std::process::Command::new(path);
    platform::spawn_detached(&mut cmd).map(|_| ()).map_err(|e| {
        AppError::msg(format!(
            "启动安装包失败: {}（可手动执行：{}）",
            e,
            path.display()
        ))
    })
}

#[cfg(target_os = "linux")]
fn replace_appimage(current: &std::path::Path, new_file: &std::path::Path) -> Result<(), AppError> {
    use std::os::unix::fs::PermissionsExt;

    let Some(dir) = current.parent() else {
        bail!("无法定位当前 AppImage 所在目录: {}", current.display());
    };
    let staged = dir.join(format!(".ADM-update-{}", std::process::id()));

    let copy = || -> std::io::Result<()> {
        std::fs::copy(new_file, &staged)?;
        let mut perms = std::fs::metadata(&staged)?.permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&staged, perms)?;
        std::fs::rename(&staged, current)?;
        Ok(())
    };
    copy().map_err(|e| {
        let _ = std::fs::remove_file(&staged);
        AppError::msg(format!(
            "无法覆盖当前 AppImage（{}）：{}\n请手动用下载好的新版本替换该文件：{}",
            current.display(),
            e,
            new_file.display()
        ))
    })
}

#[cfg(target_os = "linux")]
fn install_deb_package(path: &std::path::Path) -> Result<(), AppError> {
    let log_path = path.with_extension("install.log");
    let log = std::fs::File::create(&log_path)
        .map_err(|e| AppError::msg(format!("创建安装日志失败: {}", e)))?;
    let log_err = log
        .try_clone()
        .map_err(|e| AppError::msg(format!("创建安装日志失败: {}", e)))?;

    let mut cmd = std::process::Command::new("pkexec");
    cmd.arg("--disable-internal-agent")
        .arg("env")
        .arg("DEBIAN_FRONTEND=noninteractive")
        .arg("apt-get")
        .arg("install")
        .arg("-y")
        .arg("--allow-downgrades")
        .arg("--no-install-recommends")
        .arg(path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::from(log))
        .stderr(std::process::Stdio::from(log_err));

    let mut child = platform::spawn_detached(&mut cmd).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            AppError::msg(format!(
                "系统缺少 pkexec（polkit），无法自动提权安装。\n请手动执行升级：\nsudo apt install \"{}\"",
                path.display()
            ))
        } else {
            AppError::msg(format!("启动安装程序失败: {}", e))
        }
    })?;

    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(600);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {}
            Err(e) => return Err(AppError::msg(format!("等待安装程序失败: {}", e))),
        }
        if std::time::Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            break None;
        }
        std::thread::sleep(std::time::Duration::from_millis(500));
    };

    let tail = read_log_tail(&log_path, 800);
    match status {
        Some(status) if status.success() => Ok(()),
        Some(status) => Err(AppError::msg(format!(
            "自动安装未能完成（安装程序退出码 {}，可能是授权被取消或系统未运行 polkit 授权代理）。\n请手动执行升级：\nsudo apt install \"{}\"\n\n{}",
            status.code().map(|c| c.to_string()).unwrap_or_else(|| "未知".to_string()),
            path.display(),
            tail
        ))),
        None => Err(AppError::msg(format!(
            "安装超时（超过 10 分钟）。请手动执行升级：\nsudo apt install \"{}\"\n\n{}",
            path.display(),
            tail
        ))),
    }
}

#[cfg(target_os = "linux")]
fn read_log_tail(path: &std::path::Path, max_chars: usize) -> String {
    let Ok(text) = std::fs::read_to_string(path) else {
        return String::new();
    };
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    let start = chars.len().saturating_sub(max_chars);
    chars[start..].iter().collect()
}

#[tauri::command]
pub async fn download_and_extract_llamacpp(
    app: tauri::AppHandle,
    url: String,
) -> Result<(), AppError> {
    install_llamacpp_from_url(app, url).await
}

#[tauri::command]
pub async fn reinstall_llamacpp(app: tauri::AppHandle) -> Result<(), AppError> {
    #[cfg(target_os = "windows")]
    if !check_vc_redist_installed(llama_server_dir(&app).as_deref()) {
        bail!("系统缺少 Visual C++ 运行库（VCRUNTIME140_1.dll），请先安装 VC++ 2015-2022 运行库后重试。");
    }

    let hardware = detect_hardware_for_llamacpp();
    let url = get_llamacpp_download_url(&hardware)?;

    let llamacpp_dir = config::get_llamacpp_dir(Some(&app))?;
    if llamacpp_dir.exists() {
        std::fs::remove_dir_all(&llamacpp_dir).map_err(|e| {
            format!(
                "删除旧版 llamacpp 文件失败（llama-server 可能正在运行或被杀软占用，请先停止模型后重试）: {}",
                e
            )
        })?;
        eprintln!(
            "[INFO] llamacpp directory removed for reinstall: {:?}",
            llamacpp_dir
        );
    }

    install_llamacpp_from_url(app, url).await
}

async fn install_llamacpp_from_url(app: tauri::AppHandle, url: String) -> Result<(), AppError> {
    if url.trim().is_empty() || !url.starts_with("http") {
        bail!(
            "下载地址无效: {}，请重新检查更新",
            if url.is_empty() { "地址为空" } else { &url }
        );
    }

    let llamacpp_dir = config::get_llamacpp_dir(Some(&app))?;

    std::fs::create_dir_all(&llamacpp_dir).map_err(|e| format!("创建 llamacpp 目录失败: {}", e))?;

    let file_name = url.split('/').next_back().unwrap_or("download");
    let temp_dir = llamacpp_dir.join(".tmp_download");
    let archive_path = temp_dir.join(file_name);

    let _ = std::fs::remove_dir_all(&temp_dir);
    std::fs::create_dir_all(&temp_dir).map_err(|e| format!("创建临时目录失败: {}", e))?;

    app.emit(
        "llamacpp-download-progress",
        serde_json::json!({ "status": "downloading", "progress": 0 }),
    )
    .ok();

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(600))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {}", e))?;

    let part_path = archive_path.with_extension("part");

    let app_clone = app.clone();
    download_with_resume(
        &client,
        &url,
        &archive_path,
        &part_path,
        |progress, _downloaded, _total| {
            app_clone
                .emit(
                    "llamacpp-download-progress",
                    serde_json::json!({ "status": "downloading", "progress": progress }),
                )
                .ok();
        },
    )
    .await?;

    app.emit(
        "llamacpp-download-progress",
        serde_json::json!({ "status": "extracting", "progress": 0 }),
    )
    .ok();

    if llamacpp_dir.exists() {
        if let Ok(entries) = std::fs::read_dir(&llamacpp_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() && !path.ends_with(".tmp_download") {
                    std::fs::remove_dir_all(&path).map_err(|e| {
                        format!(
                            "删除旧版本文件失败（llama-server 可能正在运行或被杀软占用，请先停止模型后重试）: {}",
                            e
                        )
                    })?;
                } else if path.is_file() {
                    std::fs::remove_file(&path).map_err(|e| {
                        format!(
                            "删除旧版本文件失败（llama-server 可能正在运行或被杀软占用，请先停止模型后重试）: {}",
                            e
                        )
                    })?;
                }
            }
        }
    }

    if !archive_path.exists() {
        bail!("压缩包不存在: {:?}", archive_path);
    }

    let archive_size = std::fs::metadata(&archive_path)
        .map(|m| m.len())
        .unwrap_or(0);
    if archive_size == 0 {
        bail!("压缩包为空: {:?}", archive_path);
    }

    let ext = archive_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("");

    let copied = if ext == "zip" {
        archive::extract_zip(&archive_path, &llamacpp_dir)?
    } else {
        archive::extract_tar_gz(&archive_path, &llamacpp_dir)?
    };

    if copied == 0 {
        bail!(
            "解压后未找到任何文件\n压缩包: {:?}\n压缩包大小: {} bytes\n请检查压缩包是否完整",
            archive_path,
            archive_size
        );
    }

    let _ = std::fs::remove_dir_all(&temp_dir);

    #[cfg(not(target_os = "windows"))]
    {
        if let Some(server_path) = config::find_llama_server_in_dir(&llamacpp_dir) {
            use std::os::unix::fs::PermissionsExt;
            let mut perms = std::fs::metadata(&server_path)
                .map_err(|e| format!("读取权限失败: {}", e))?
                .permissions();
            perms.set_mode(0o755);
            std::fs::set_permissions(&server_path, perms)
                .map_err(|e| format!("设置执行权限失败: {}", e))?;
        }
    }

    app.emit(
        "llamacpp-download-progress",
        serde_json::json!({ "status": "done", "progress": 100 }),
    )
    .ok();

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        app_update_file_name, is_deb_installer_path, normalize_release_version,
        release_changelog_url, select_gitcode_release, select_release_asset,
    };
    use crate::common::GitCodeRelease;
    use std::path::Path;

    fn fixture_releases() -> Vec<GitCodeRelease> {
        serde_json::from_str(
            r#"[
                {
                    "tag_name": "v0.9.3-beta.1",
                    "prerelease": true,
                    "assets": [
                        {"name": "ADM_0.9.3-beta.1_x64-setup.exe", "browser_download_url": "https://gitcode.com/x/ADM_0.9.3-beta.1_x64-setup.exe"}
                    ]
                },
                {
                    "tag_name": "v0.9.1",
                    "prerelease": false,
                    "assets": [
                        {"name": "ADM_0.9.1_aarch64.dmg", "browser_download_url": "https://gitcode.com/x/ADM_0.9.1_aarch64.dmg"},
                        {"name": "ADM_0.9.1_amd64.deb", "browser_download_url": "https://gitcode.com/x/ADM_0.9.1_amd64.deb"},
                        {"name": "ADM_0.9.1_x64-setup.exe", "browser_download_url": "https://gitcode.com/x/ADM_0.9.1_x64-setup.exe"},
                        {"name": "v0.9.1.zip", "browser_download_url": "https://gitcode.com/x/v0.9.1.zip"}
                    ]
                },
                {
                    "tag_name": "v0.9.2",
                    "prerelease": false,
                    "assets": [
                        {"name": "adm-go-0.9.2-windows-amd64.exe", "browser_download_url": "https://gitcode.com/x/adm-go-0.9.2-windows-amd64.exe"},
                        {"name": "ADM_0.9.2_aarch64.dmg", "browser_download_url": "https://gitcode.com/x/ADM_0.9.2_aarch64.dmg"},
                        {"name": "ADM_0.9.2_amd64.AppImage", "browser_download_url": "https://gitcode.com/x/ADM_0.9.2_amd64.AppImage"},
                        {"name": "ADM_0.9.2_amd64.deb", "browser_download_url": "https://gitcode.com/x/ADM_0.9.2_amd64.deb"},
                        {"name": "ADM_0.9.2_x64-setup.exe", "browser_download_url": "https://gitcode.com/x/ADM_0.9.2_x64-setup.exe"}
                    ]
                },
                {
                    "tag_name": "nightly",
                    "prerelease": false,
                    "assets": []
                }
            ]"#,
        )
        .expect("fixture json")
    }

    #[test]
    fn normalizes_release_tag_versions() {
        assert_eq!(
            normalize_release_version("v0.9.1"),
            Some("0.9.1".to_string())
        );
        assert_eq!(
            normalize_release_version("0.9.1"),
            Some("0.9.1".to_string())
        );
        assert_eq!(
            normalize_release_version("V1.2.3"),
            Some("1.2.3".to_string())
        );
        assert_eq!(normalize_release_version("v"), None);
        assert_eq!(normalize_release_version("nightly"), None);
        assert_eq!(normalize_release_version("v0.9.1/../x"), None);
    }

    #[test]
    fn selects_highest_stable_release() {
        let releases = fixture_releases();
        let (version, release) = select_gitcode_release(&releases).expect("release");
        assert_eq!(version, "0.9.2");
        assert_eq!(release.tag_name, "v0.9.2");
        assert_eq!(
            release_changelog_url(&release.tag_name),
            "https://gitcode.com/AutoDeployModel/adm/releases/tag/v0.9.2"
        );
    }

    #[test]
    fn selects_adm_platform_asset_and_skips_adm_go() {
        let releases = fixture_releases();
        let (_, release) = select_gitcode_release(&releases).expect("release");
        assert_eq!(
            select_release_asset(release, "windows", "x86_64", false).map(|a| a.name.as_str()),
            Some("ADM_0.9.2_x64-setup.exe")
        );
        assert_eq!(
            select_release_asset(release, "macos", "aarch64", false).map(|a| a.name.as_str()),
            Some("ADM_0.9.2_aarch64.dmg")
        );
        assert_eq!(
            select_release_asset(release, "linux", "x86_64", false).map(|a| a.name.as_str()),
            Some("ADM_0.9.2_amd64.deb")
        );
        assert_eq!(
            select_release_asset(release, "linux", "x86_64", true).map(|a| a.name.as_str()),
            Some("ADM_0.9.2_amd64.AppImage")
        );
        assert!(select_release_asset(release, "plan9", "x86_64", false).is_none());
    }

    #[test]
    fn file_name_contains_version() {
        let name = app_update_file_name(
            "https://gitcode.com/AutoDeployModel/adm/releases/download/v0.9.2/ADM_x64-setup.exe",
            "0.6.5",
        );
        assert!(name.starts_with("ADM-0.6.5-"), "got {}", name);
        assert!(name.ends_with("ADM_x64-setup.exe"), "got {}", name);
    }

    #[test]
    fn file_name_strips_query_and_unsafe_chars() {
        let name = app_update_file_name(
            "https://cdn.example.com/dl/ADM%20v1.2.3.dmg?token=abc#frag",
            "v1.2.3",
        );
        assert_eq!(name, "ADM-1.2.3-ADM20v1.2.3.dmg");
    }

    #[test]
    fn file_name_falls_back_when_url_has_no_file_part() {
        let name = app_update_file_name("https://adm.tuduoduo.top/", "1.0.0");
        assert_eq!(name, "ADM-1.0.0-setup");
    }

    #[test]
    fn file_name_neutralizes_path_like_version() {
        let name = app_update_file_name("https://adm.tuduoduo.top/a.exe", "../../etc/passwd");
        assert!(!name.contains('/') && !name.contains(".."), "got {}", name);
        assert_eq!(name, "ADM-etcpasswd-a.exe");
    }

    #[test]
    fn file_name_falls_back_when_version_is_empty() {
        let name = app_update_file_name("https://adm.tuduoduo.top/a.exe", "v");
        assert_eq!(name, "ADM-unknown-a.exe");
    }

    #[test]
    fn detects_deb_installer_by_extension() {
        assert!(is_deb_installer_path(Path::new(
            "/tmp/updates/ADM-0.7.5-ADM_0.7.5_amd64.deb"
        )));
        assert!(is_deb_installer_path(Path::new(
            "/tmp/updates/ADM-0.7.5-setup.DEB"
        )));
        assert!(!is_deb_installer_path(Path::new(
            "/tmp/updates/ADM-0.7.5-ADM_0.7.5_amd64.AppImage"
        )));
        assert!(!is_deb_installer_path(Path::new(
            "/tmp/updates/ADM-0.7.5-setup"
        )));
    }
}
