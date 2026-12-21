use crate::app_state::AppState;
use crate::bail;
use crate::common::config;
use crate::common::utils::download::download_with_resume;
use crate::common::*;
use crate::dbg_log;
use crate::pages::agent::api_debug_log;

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::Emitter;
use tauri::Manager;

const READY_PROBE_SECS: u64 = 120;

fn server_port_ready(host: &str, port: u16) -> bool {
    use std::io::{Read, Write};
    use std::net::{TcpStream, ToSocketAddrs};

    let addrs = match (host, port).to_socket_addrs() {
        Ok(a) => a,
        Err(_) => return false,
    };
    for addr in addrs {
        let stream = TcpStream::connect_timeout(&addr, std::time::Duration::from_millis(500));
        let mut stream = match stream {
            Ok(s) => s,
            Err(_) => continue,
        };
        let _ = stream.set_read_timeout(Some(std::time::Duration::from_millis(1000)));
        let req = format!(
            "GET /health HTTP/1.1\r\nHost: {}:{}\r\nConnection: close\r\n\r\n",
            host, port
        );
        if stream.write_all(req.as_bytes()).is_err() {
            continue;
        }
        let mut buf = [0u8; 32];

        if let Ok(n) = stream.read(&mut buf) {
            let head = String::from_utf8_lossy(&buf[..n]);
            if head.starts_with("HTTP/1.1 200") || head.starts_with("HTTP/1.0 200") {
                return true;
            }
        }
    }
    false
}

#[tauri::command]
pub async fn scan_local_models(app: tauri::AppHandle) -> Result<Vec<LocalModel>, AppError> {
    let data_dir = config::get_data_dir(Some(&app))?;
    let models_dir = data_dir.join("models");

    if !models_dir.exists() {
        std::fs::create_dir_all(&models_dir).map_err(|e| format!("创建 models 目录失败: {}", e))?;
        return Ok(Vec::new());
    }

    let mut models = Vec::new();

    for entry in std::fs::read_dir(&models_dir)
        .map_err(|e| format!("读取 models 目录失败: {}", e))?
        .flatten()
    {
        let path = entry.path();
        if path.is_dir() {
            if let Some(dir_name) = path.file_name() {
                let dir_str = dir_name.to_string_lossy().to_string();
                let mut files: Vec<String> = Vec::new();
                if let Ok(dir_entries) = std::fs::read_dir(&path) {
                    for e in dir_entries.flatten() {
                        let fp = e.path();
                        if fp.is_file() {
                            if let Some(name) = fp.file_name() {
                                let name_str = name.to_string_lossy().to_string();
                                if !name_str.ends_with(".part") {
                                    files.push(name_str);
                                }
                            }
                        }
                    }
                }
                if !files.is_empty() {
                    models.push(LocalModel {
                        model_id: dir_str,
                        files,
                    });
                }
            }
        } else if path.is_file() {
            if let Some(ext) = path.extension() {
                if ext == "gguf" {
                    if let Some(stem) = path.file_stem() {
                        let model_id = stem.to_string_lossy().to_string();
                        let filename = path.file_name().unwrap().to_string_lossy().to_string();
                        models.push(LocalModel {
                            model_id,
                            files: vec![filename],
                        });
                    }
                }
            }
        }
    }

    Ok(models)
}

#[tauri::command]
pub async fn scan_part_files(app: tauri::AppHandle) -> Result<Vec<PartFileProgress>, AppError> {
    let data_dir = config::get_data_dir(Some(&app))?;
    let models_dir = data_dir.join("models");

    if !models_dir.exists() {
        return Ok(Vec::new());
    }

    let mut result = Vec::new();

    for entry in std::fs::read_dir(&models_dir)
        .map_err(|e| format!("读取 models 目录失败: {}", e))?
        .flatten()
    {
        let path = entry.path();
        if path.is_dir() {
            if let Some(dir_name) = path.file_name() {
                let dir_str = dir_name.to_string_lossy().to_string();
                let part_file = path.join(format!("{}.gguf.part", dir_str));
                if part_file.exists() {
                    let size = std::fs::metadata(&part_file).map(|m| m.len()).unwrap_or(0);
                    result.push(PartFileProgress {
                        model_id: dir_str.clone(),
                        existing_size: size,
                    });
                }
                if let Ok(entries) = std::fs::read_dir(&path) {
                    for entry in entries.flatten() {
                        let fp = entry.path();
                        if fp.is_file() {
                            if let Some(ext) = fp.extension() {
                                if ext == "part"
                                    && fp.file_name().is_none_or(|n| {
                                        n.to_string_lossy()
                                            != format!("{}.gguf.part", dir_str).as_str()
                                    })
                                {
                                    let size = std::fs::metadata(&fp).map(|m| m.len()).unwrap_or(0);
                                    result.push(PartFileProgress {
                                        model_id: dir_str.clone(),
                                        existing_size: size,
                                    });
                                }
                            }
                        }
                    }
                }
            }
        } else if path.is_file() {
            if let Some(ext) = path.extension() {
                if ext == "part" {
                    if let Some(stem) = path.file_stem() {
                        let stem_str = stem.to_string_lossy().to_string();
                        let model_id = stem_str.trim_end_matches(".gguf").to_string();
                        let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
                        result.push(PartFileProgress {
                            model_id,
                            existing_size: size,
                        });
                    }
                }
            }
        }
    }

    Ok(result)
}

const MODEL_LIST_URL: &str = "https://adm.tuduoduo.top/model.json";

const MODEL_LIST_CACHE_FILE: &str = "model_list_cache.json";

#[derive(Serialize, Deserialize, Clone)]
pub struct ModelListCache {
    pub fetched_at: u64,

    #[serde(default)]
    pub hash: String,
    pub models: Vec<RemoteModel>,
}

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn content_hash(text: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    text.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

fn model_list_cache_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, AppError> {
    Ok(config::get_data_dir(Some(app))?.join(MODEL_LIST_CACHE_FILE))
}

fn load_model_list_cache(path: &std::path::Path) -> Option<ModelListCache> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

static MODEL_LIST_CACHE_WRITE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn save_model_list_cache(path: &std::path::Path, cache: &ModelListCache) {
    match serde_json::to_string(cache) {
        Ok(json) => {
            let _lock = MODEL_LIST_CACHE_WRITE_LOCK
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if let Err(e) = std::fs::write(path, json) {
                api_debug_log(|| format!("[model_list] 写入模型列表缓存失败: {} ({:?})", e, path));
            }
        }
        Err(e) => {
            api_debug_log(|| format!("[model_list] 序列化模型列表缓存失败: {}", e));
        }
    }
}

fn cached_or_err(
    cached: Option<ModelListCache>,
    err: String,
) -> Result<Vec<RemoteModel>, AppError> {
    match cached {
        Some(c) if !c.models.is_empty() => {
            api_debug_log(|| {
                format!(
                    "[model_list] {}，退回本地缓存（{} 条）",
                    err,
                    c.models.len()
                )
            });
            Ok(c.models)
        }
        _ => Err(AppError::msg(err)),
    }
}

#[tauri::command]
pub async fn get_cached_model_list(
    app: tauri::AppHandle,
) -> Result<Option<ModelListCache>, AppError> {
    let path = model_list_cache_path(&app)?;
    Ok(load_model_list_cache(&path))
}

#[tauri::command]
pub async fn fetch_model_list(app: tauri::AppHandle) -> Result<Vec<RemoteModel>, AppError> {
    let cache_path = model_list_cache_path(&app)?;
    let cached = load_model_list_cache(&cache_path);

    let timeout = if cached.is_some() { 10 } else { 30 };
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(timeout))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {}", e))?;

    let response = match client.get(MODEL_LIST_URL).send().await {
        Ok(r) => r,
        Err(e) => return cached_or_err(cached, format!("获取模型列表失败: {}", e)),
    };

    if !response.status().is_success() {
        return cached_or_err(
            cached,
            format!("服务器返回错误状态码: {}", response.status()),
        );
    }

    let text = match response.text().await {
        Ok(t) => t,
        Err(e) => return cached_or_err(cached, format!("读取响应文本失败: {}", e)),
    };

    let models: Vec<RemoteModel> = match serde_json::from_str(&text) {
        Ok(m) => m,
        Err(e) => return cached_or_err(cached, format!("解析模型列表失败: {}", e)),
    };

    if models.is_empty() && cached.as_ref().is_some_and(|c| !c.models.is_empty()) {
        return cached_or_err(cached, "远程模型列表为空".to_string());
    }

    let hash = content_hash(&text);
    if cached.as_ref().is_some_and(|c| c.hash == hash) {
        return Ok(models);
    }

    api_debug_log(|| {
        format!(
            "[model_list] 远程模型列表有更新，已刷新本地缓存: {} 条",
            models.len()
        )
    });
    save_model_list_cache(
        &cache_path,
        &ModelListCache {
            fetched_at: unix_now(),
            hash,
            models: models.clone(),
        },
    );

    Ok(models)
}

#[tauri::command]
pub async fn download_model(
    app: tauri::AppHandle,
    model_id: String,
    model_url: String,
    model_mmproj: Option<String>,
    model_type: String,
) -> Result<(), AppError> {
    {
        let state = app.state::<AppState>();
        let map = state
            .downloading_progress
            .lock()
            .map_err(|e| e.to_string())?;
        if map.contains_key(&model_id) {
            bail!("该模型正在下载中，请勿重复点击");
        }
    }

    let model_url = model_url.replace("https://huggingface.co/", "https://hf-mirror.com/");

    let data_dir = config::get_data_dir(Some(&app))?;
    let model_dir = data_dir.join("models").join(&model_id);
    std::fs::create_dir_all(&model_dir).map_err(|e| format!("创建模型目录失败: {}", e))?;

    let model_filename = model_url
        .rsplit('/')
        .next()
        .unwrap_or(&model_id)
        .to_string();
    let final_path = model_dir.join(&model_filename);
    let part_path = model_dir.join(format!("{}.part", model_filename));

    let download_client = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
        .build()
        .map_err(|e| format!("创建下载客户端失败: {}", e))?;

    app.state::<AppState>()
        .downloading_progress
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(model_id.clone(), 0u8);

    struct CleanupGuard {
        h: tauri::AppHandle,
        id: String,
    }
    impl Drop for CleanupGuard {
        fn drop(&mut self) {
            if let Ok(mut map) = self.h.state::<AppState>().downloading_progress.lock() {
                map.remove(&self.id);
            }
            if let Ok(mut map) = self.h.state::<AppState>().downloading_phase.lock() {
                map.remove(&self.id);
            }
        }
    }
    let _guard = CleanupGuard {
        h: app.clone(),
        id: model_id.clone(),
    };

    {
        let app_clone = app.clone();
        let mid = model_id.clone();
        download_with_resume(
            &download_client,
            &model_url,
            &final_path,
            &part_path,
            |progress, downloaded, total| {
                app_clone
                    .emit(
                        "download-progress",
                        serde_json::json!({
                            "model_id": &mid,
                            "progress": progress,
                            "downloaded": downloaded,
                            "total": total,
                            "type": "model",
                        }),
                    )
                    .ok();
                if let Ok(mut map) = app_clone.state::<AppState>().downloading_progress.lock() {
                    map.insert(mid.clone(), progress);
                }
            },
        )
        .await?;
        app.emit(
            "download-complete",
            serde_json::json!({ "model_id": &model_id, "type": "model" }),
        )
        .ok();
    }

    if model_type == "视觉多模态理解" {
        if let Some(mmproj_url) = model_mmproj {
            app.state::<AppState>()
                .downloading_phase
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(model_id.clone(), "mmproj".to_string());
            download_extra_file(
                &app,
                &model_id,
                &model_dir,
                &mmproj_url,
                &download_client,
                "mmproj",
            )
            .await?;
        }
    }

    Ok(())
}

async fn download_extra_file(
    app: &tauri::AppHandle,
    model_id: &str,
    model_dir: &std::path::Path,
    file_url: &str,
    download_client: &reqwest::Client,
    file_type: &str,
) -> Result<(), AppError> {
    let file_url = file_url.replace("https://huggingface.co/", "https://hf-mirror.com/");

    let filename = file_url.rsplit('/').next().unwrap_or(file_type).to_string();
    let final_path = model_dir.join(&filename);
    let part_path = model_dir.join(format!("{}.part", filename));

    app.emit(
        "download-progress",
        serde_json::json!({
            "model_id": model_id,
            "progress": 0u8,
            "downloaded": 0u64,
            "total": 0u64,
            "type": file_type,
        }),
    )
    .ok();

    let app_clone = app.clone();
    let mid = model_id.to_string();
    let ft = file_type.to_string();
    download_with_resume(
        download_client,
        &file_url,
        &final_path,
        &part_path,
        |progress, downloaded, total| {
            app_clone
                .emit(
                    "download-progress",
                    serde_json::json!({
                        "model_id": &mid,
                        "progress": progress,
                        "downloaded": downloaded,
                        "total": total,
                        "type": &ft,
                    }),
                )
                .ok();
        },
    )
    .await?;

    app.emit(
        "download-complete",
        serde_json::json!({ "model_id": model_id, "type": file_type }),
    )
    .ok();

    Ok(())
}

#[tauri::command]
pub async fn start_model(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    model_id: String,
    params: LaunchParams,
    support_images: bool,
    model_filename: Option<String>,
) -> Result<(), AppError> {
    start_model_inner(
        app,
        &state,
        model_id,
        params,
        support_images,
        model_filename,
    )
}

pub fn start_model_inner(
    app: tauri::AppHandle,
    state: &AppState,
    model_id: String,
    params: LaunchParams,
    support_images: bool,
    model_filename: Option<String>,
) -> Result<(), AppError> {
    let _start_guard = state
        .model_start_lock
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if state.app_exiting.load(Ordering::SeqCst) {
        bail!("应用正在退出，已取消启动模型");
    }
    {
        let pid_lock = state.running_process.lock().map_err(|e| e.to_string())?;
        if pid_lock.is_some() {
            bail!("已有模型在运行中，请先停止当前模型");
        }
    }
    {
        let kind = state
            .running_kind
            .lock()
            .map_err(|e| e.to_string())?
            .clone();
        if kind.as_deref() == Some("docker") {
            bail!("图片生成模型正在运行中，请先关闭后再启动对话模型");
        }
    }

    state.model_stop_intent.store(false, Ordering::SeqCst);

    let server_path = config::get_llama_server_path(Some(&app))?;

    #[cfg(target_os = "windows")]
    if !crate::pages::index::check_vc_redist_installed(server_path.parent()) {
        let msg = "系统缺少 Visual C++ 运行库（VCRUNTIME140_1.dll），llama-server 无法启动。请先安装 VC++ 2015-2022 运行库（https://aka.ms/vs/17/release/vc_redist.x64.exe）后重试。";
        app.emit(
            "model-log",
            serde_json::json!({
                "model_id": &model_id,
                "line": format!("[ERROR] {}", msg),
                "source": "stderr",
            }),
        )
        .ok();
        return Err(AppError::msg(msg));
    }

    let data_dir = config::get_data_dir(Some(&app))?;
    let models_dir = data_dir.join("models");
    let model_path = if let Some(fname) = &model_filename {
        let subfolder_path = models_dir.join(&model_id).join(fname);
        if subfolder_path.exists() {
            subfolder_path
        } else {
            return Err(AppError::msg(format!(
                "模型文件不存在: {:?}",
                subfolder_path
            )));
        }
    } else {
        let subfolder_path = models_dir
            .join(&model_id)
            .join(format!("{}.gguf", model_id));
        let root_path = models_dir.join(format!("{}.gguf", model_id));
        if subfolder_path.exists() {
            subfolder_path
        } else if root_path.exists() {
            root_path
        } else {
            return Err(AppError::msg(format!(
                "模型文件不存在: {:?}",
                subfolder_path
            )));
        }
    };

    let mut args: Vec<String> = vec!["-m".to_string(), model_path.to_string_lossy().to_string()];

    app.emit(
        "model-log",
        serde_json::json!({
            "model_id": &model_id,
            "line": format!("[DEBUG] model_filename: {:?}", model_filename),
            "source": "stdout",
        }),
    )
    .ok();
    app.emit(
        "model-log",
        serde_json::json!({
            "model_id": &model_id,
            "line": format!("[DEBUG] params: ctx={:?} port={:?}", params.ctx_size, params.port),
            "source": "stdout",
        }),
    )
    .ok();

    let mut vision_enabled = false;
    if support_images {
        let model_dir = model_path.parent().unwrap();
        let mut mmproj_path: Option<std::path::PathBuf> = None;
        if let Ok(entries) = std::fs::read_dir(model_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_file() {
                    if let Some(name) = path.file_name() {
                        let name_str = name.to_string_lossy();

                        let name_lower = name_str.to_lowercase();
                        if name_lower.contains("mmproj") && name_str.ends_with(".gguf") {
                            mmproj_path = Some(path);
                            break;
                        }
                    }
                }
            }
        }
        if let Some(mp) = mmproj_path {
            args.extend(["--mmproj".to_string(), mp.to_string_lossy().to_string()]);
            vision_enabled = true;
        }
    }
    *state
        .model_supports_images
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = vision_enabled;

    let reasoning = params
        .reasoning
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .filter(|s| *s == "on" || *s == "off");
    if let Some(r) = reasoning {
        args.extend(["--reasoning".to_string(), r.to_string()]);
    }

    *state
        .model_supports_reasoning
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = reasoning != Some("off");

    if let Some(ctx) = params.ctx_size {
        if ctx > 0 {
            args.extend(["-c".to_string(), ctx.to_string()]);
        }
    }

    if let Some(temp) = params.temperature {
        if temp.is_finite() && (0.0..=2.0).contains(&temp) {
            args.extend(["--temp".to_string(), temp.to_string()]);
        } else {
            app.emit(
                "model-log",
                serde_json::json!({
                    "model_id": &model_id,
                    "line": format!("[WARN] --temp 取值 {} 超出范围（0 ~ 2），已忽略该参数", temp),
                    "source": "stderr",
                }),
            )
            .ok();
        }
    }

    let auto_device = if params.exclude_integrated {
        crate::common::utils::platform::discrete_device_list()
    } else {
        None
    };
    let raw_device = params
        .device
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(auto_device.as_deref());
    let device = raw_device.and_then(crate::common::utils::platform::sanitize_device_list);

    if raw_device.is_some() && device.is_none() {
        app.emit(
            "model-log",
            serde_json::json!({
                "model_id": &model_id,
                "line": "[WARN] --device 取值格式非法，已忽略该参数（请使用 llama-server --list-devices 输出的名称，逗号分隔）",
                "source": "stderr",
            }),
        )
        .ok();
    }

    let main_gpu = if params.multi_gpu {
        let sm = params
            .split_mode
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("layer");
        params
            .main_gpu
            .filter(|v| *v >= 0)
            .filter(|_| sm == "none" || sm == "row")
    } else {
        None
    };

    if params.multi_gpu {
        let split_mode = params
            .split_mode
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("layer");
        let tensor_split = params
            .tensor_split
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .and_then(crate::common::utils::platform::sanitize_tensor_split);

        args.extend(["--split-mode".to_string(), split_mode.to_string()]);
        if let Some(ts) = tensor_split {
            args.extend(["--tensor-split".to_string(), ts.to_string()]);
        }
        if let Some(mg) = main_gpu {
            args.extend(["--main-gpu".to_string(), mg.to_string()]);
        }
    }
    if let Some(dev) = &device {
        args.extend(["--device".to_string(), dev.clone()]);
    }
    if params.multi_gpu || device.is_some() {
        app.emit(
            "model-log",
            serde_json::json!({
                "model_id": &model_id,
                "line": format!(
                    "[DEBUG] GPU placement: multi-gpu={} split-mode={:?} tensor-split={:?} main-gpu(生效)={:?} device={:?}",
                    params.multi_gpu,
                    params.split_mode,
                    params.tensor_split,
                    main_gpu,
                    device
                ),
                "source": "stdout",
            }),
        )
        .ok();
    }

    if model_id.to_lowercase().contains("mtp") {
        args.extend(["--spec-draft-n-max".to_string(), "2".to_string()]);
        args.extend(["--spec-type".to_string(), "draft-mtp".to_string()]);
        app.emit(
            "model-log",
            serde_json::json!({
                "model_id": &model_id,
                "line": "[DEBUG] MTP auto-detection: triggered (model_id contains 'MTP')",
                "source": "stdout",
            }),
        )
        .ok();
    }

    let port: u16 = params.port.unwrap_or(5678);
    args.extend(["--port".to_string(), port.to_string()]);

    let host = params
        .host
        .clone()
        .unwrap_or_else(|| "127.0.0.1".to_string());
    args.extend(["--host".to_string(), host.clone()]);

    args.push("--verbose".to_string());

    dbg_log!("[DEBUG] llama-server args: {:?}", args);

    api_debug_log(|| {
        format!(
            "Model: 启动模型 model_id={} port={} full_command={} {:?}",
            model_id,
            port,
            server_path.to_string_lossy(),
            args
        )
    });

    app.emit(
        "model-log",
        serde_json::json!({
            "model_id": &model_id,
            "line": format!("启动参数: {:?}", args),
            "source": "stdout",
        }),
    )
    .ok();

    let mut cmd = crate::common::utils::platform::create_hidden_command(&server_path);
    #[cfg(target_os = "macos")]
    {
        if let Ok(llamacpp_dir) = config::get_llamacpp_dir(Some(&app)) {
            cmd.env(
                "DYLD_LIBRARY_PATH",
                llamacpp_dir.to_string_lossy().to_string(),
            );
            cmd.current_dir(&llamacpp_dir);
            app.emit(
                "model-log",
                serde_json::json!({
                    "model_id": &model_id,
                    "line": format!("[DEBUG] macOS env: DYLD_LIBRARY_PATH={}, current_dir={}", llamacpp_dir.to_string_lossy(), llamacpp_dir.to_string_lossy()),
                    "source": "stdout",
                }),
            ).ok();
        }
    }
    #[cfg(target_os = "linux")]
    {
        if let Ok(llamacpp_dir) = config::get_llamacpp_dir(Some(&app)) {
            cmd.env(
                "LD_LIBRARY_PATH",
                llamacpp_dir.to_string_lossy().to_string(),
            );
            cmd.current_dir(&llamacpp_dir);
        }

        if let Some(warning) = crate::pages::index::llamacpp_runtime_warning() {
            app.emit(
                "model-log",
                serde_json::json!({
                    "model_id": &model_id,
                    "line": format!("[WARN] {}", warning),
                    "source": "stderr",
                }),
            )
            .ok();
        }
    }

    app.emit(
        "model-log",
        serde_json::json!({
            "model_id": &model_id,
            "line": format!("[DEBUG] server_path: {}", server_path.to_string_lossy()),
            "source": "stdout",
        }),
    )
    .ok();
    app.emit(
        "model-log",
        serde_json::json!({
            "model_id": &model_id,
            "line": format!("[DEBUG] full command: {} {:?}", server_path.to_string_lossy(), args),
            "source": "stdout",
        }),
    )
    .ok();

    #[cfg(target_os = "windows")]
    let mut child = cmd
        .args(&args)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| {
            let msg = format!(
                "启动 llama-server 失败: {} | path: {} | args: {:?}",
                e,
                server_path.to_string_lossy(),
                args
            );
            app.emit(
                "model-log",
                serde_json::json!({
                    "model_id": &model_id,
                    "line": format!("[ERROR] spawn failed: {}", msg),
                    "source": "stderr",
                }),
            )
            .ok();
            msg
        })?;

    #[cfg(not(target_os = "windows"))]
    let mut child = crate::common::utils::platform::spawn_detached(
        cmd.args(&args)
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped()),
    )
    .map_err(|e| {
        let msg = format!(
            "启动 llama-server 失败: {} | path: {} | args: {:?}",
            e,
            server_path.to_string_lossy(),
            args
        );
        app.emit(
            "model-log",
            serde_json::json!({
                "model_id": &model_id,
                "line": format!("[ERROR] spawn failed: {}", msg),
                "source": "stderr",
            }),
        )
        .ok();
        msg
    })?;

    let pid = child.id();

    {
        let mut pid_lock = state.running_process.lock().map_err(|e| e.to_string())?;
        *pid_lock = Some(pid);
    }
    {
        let mut model_lock = state.running_model_id.lock().map_err(|e| e.to_string())?;
        *model_lock = Some(model_id.clone());
    }
    {
        let mut port_lock = state.running_port.lock().map_err(|e| e.to_string())?;
        *port_lock = Some(port);
    }
    state.set_model_running(true);

    *state
        .last_model_launch
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some(crate::app_state::ModelLaunchSpec {
        model_id: model_id.clone(),
        params: params.clone(),
        support_images,
        model_filename: model_filename.clone(),
    });

    crate::pages::agent::sync_local_model_capabilities(app.clone());

    app.emit(
        "model-started",
        serde_json::json!({
            "model_id": &model_id,
            "port": port,
        }),
    )
    .ok();
    crate::common::logging::emit(
        crate::common::logging::Level::Info,
        "model",
        "model.start",
        "Local model started",
        serde_json::json!({"model": model_id, "port": port}),
        serde_json::Value::Null,
        "desktop",
    )
    .ok();
    crate::common::logging::emit(
        crate::common::logging::Level::Info,
        "model",
        "model.ready",
        "Local model ready",
        serde_json::json!({"model": model_id, "port": port, "dur_ms": 0}),
        serde_json::Value::Null,
        "desktop",
    )
    .ok();

    let app_clone = app.clone();
    let model_id_clone = model_id.clone();

    let app_clone2 = app.clone();
    let model_id_clone2 = model_id.clone();

    let ready_child = Arc::new(AtomicBool::new(false));
    let ready_child_out = ready_child.clone();
    let ready_child_err = ready_child.clone();
    let ready_child_exit = ready_child.clone();
    let ready_probe = Arc::new(AtomicBool::new(false));
    let ready_probe_exit = ready_probe.clone();
    let started_at = std::time::Instant::now();
    let probe_host = if host.is_empty() || host == "0.0.0.0" || host == "::" {
        "127.0.0.1".to_string()
    } else {
        host.clone()
    };
    {
        let probe_host = probe_host.clone();
        let probe_child = ready_child.clone();
        let probe_app = app.clone();
        std::thread::spawn(move || {
            let deadline =
                std::time::Instant::now() + std::time::Duration::from_secs(READY_PROBE_SECS);
            while std::time::Instant::now() < deadline
                && !ready_probe.load(Ordering::SeqCst)
                && !probe_child.load(Ordering::SeqCst)
            {
                if server_port_ready(&probe_host, port) {
                    ready_probe.store(true, Ordering::SeqCst);
                    return;
                }

                let alive = {
                    let st = probe_app.state::<AppState>();
                    let cur = *st.running_process.lock().unwrap_or_else(|e| e.into_inner());
                    cur == Some(pid)
                };
                if !alive {
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(300));
            }
        });
    }

    std::thread::spawn(move || {
        use std::io::{BufRead, BufReader};

        let last_line = Arc::new(std::sync::Mutex::new(String::new()));

        let stdout_handle = if let Some(stdout) = child.stdout.take() {
            let app_c = app_clone.clone();
            let mid = model_id_clone.clone();
            let last_line_out = last_line.clone();
            Some(std::thread::spawn(move || {
                let reader = BufReader::new(stdout);
                for line in reader.lines().map_while(Result::ok) {
                    if !line.trim().is_empty() {
                        *last_line_out.lock().unwrap_or_else(|e| e.into_inner()) = line.clone();
                    }
                    app_c
                        .emit(
                            "model-log",
                            serde_json::json!({
                                "model_id": &mid,
                                "line": line,
                                "source": "stdout",
                            }),
                        )
                        .ok();

                    if line.contains("llama server listening")
                        || line.contains("HTTP server listening")
                        || line.contains("listening on")
                    {
                        ready_child_out.store(true, Ordering::SeqCst);
                        app_c
                            .emit(
                                "model-started",
                                serde_json::json!({
                                    "model_id": &mid,
                                    "port": port,
                                }),
                            )
                            .ok();
                    }
                }
            }))
        } else {
            None
        };

        let stderr_handle = if let Some(stderr) = child.stderr.take() {
            let app_c = app_clone.clone();
            let mid = model_id_clone.clone();
            let last_line_err = last_line.clone();
            Some(std::thread::spawn(move || {
                let reader = BufReader::new(stderr);
                for line in reader.lines().map_while(Result::ok) {
                    if !line.trim().is_empty() {
                        *last_line_err.lock().unwrap_or_else(|e| e.into_inner()) = line.clone();
                    }

                    if line.contains("llama server listening")
                        || line.contains("HTTP server listening")
                        || line.contains("listening on")
                    {
                        ready_child_err.store(true, Ordering::SeqCst);
                    }
                    app_c
                        .emit(
                            "model-log",
                            serde_json::json!({
                                "model_id": &mid,
                                "line": line,
                                "source": "stderr",
                            }),
                        )
                        .ok();
                }
            }))
        } else {
            None
        };

        if let Some(h) = stdout_handle {
            let _ = h.join();
        }
        if let Some(h) = stderr_handle {
            let _ = h.join();
        }

        let exit_status = child.wait();
        match &exit_status {
            Ok(status) => {
                app_clone2
                    .emit(
                        "model-log",
                        serde_json::json!({
                            "model_id": &model_id_clone2,
                            "line": format!("[DEBUG] llama-server exited with status: {}", status),
                            "source": "stdout",
                        }),
                    )
                    .ok();
            }
            Err(e) => {
                app_clone2
                    .emit(
                        "model-log",
                        serde_json::json!({
                            "model_id": &model_id_clone2,
                            "line": format!("[ERROR] failed to wait for llama-server: {}", e),
                            "source": "stderr",
                        }),
                    )
                    .ok();
            }
        }

        let stop_intent = app_clone2
            .state::<AppState>()
            .model_stop_intent
            .swap(false, Ordering::SeqCst);
        let pid_is_current = {
            let state = app_clone2.state::<AppState>();
            let cur = *state
                .running_process
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            cur == Some(pid)
        };
        let child_ready = ready_child_exit.load(Ordering::SeqCst);
        let in_startup_window =
            !child_ready && started_at.elapsed() < std::time::Duration::from_secs(READY_PROBE_SECS);

        let still_serving = in_startup_window && server_port_ready(&probe_host, port);
        let is_ready = child_ready || (ready_probe_exit.load(Ordering::SeqCst) && !still_serving);
        let port_busy = !is_ready && still_serving;
        let startup_failed = !is_ready && in_startup_window && !stop_intent && pid_is_current;

        let runtime_crash =
            !startup_failed && !stop_intent && pid_is_current && (is_ready || !in_startup_window);
        let exit_code = match &exit_status {
            Ok(status) => status.code(),
            Err(_) => None,
        };
        if startup_failed {
            app_clone2
                .emit(
                    "model-error",
                    serde_json::json!({
                        "model_id": &model_id_clone2,
                        "error": if port_busy {
                            "推理引擎启动失败：端口被其它程序占用"
                        } else {
                            "推理引擎进程异常退出"
                        },
                        "exit_code": exit_code,

                        "port_busy": port_busy,
                    }),
                )
                .ok();
        }

        if pid_is_current {
            let state = app_clone2.state::<AppState>();
            *state
                .running_process
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = None;
            *state
                .running_model_id
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = None;
            *state.running_port.lock().unwrap_or_else(|e| e.into_inner()) = None;
            state.set_model_running(false);
        }

        if pid_is_current {
            app_clone2
                .emit(
                    "model-stopped",
                    serde_json::json!({ "model_id": &model_id_clone2 }),
                )
                .ok();
            crate::common::logging::emit(crate::common::logging::Level::Warn, "model", "model.exit", "Local model exited", serde_json::json!({"model": model_id_clone2, "exit_code": exit_code, "reason_code": if runtime_crash { "crash" } else { "stopped" }, "auto_restart": 0}), serde_json::Value::Null, "desktop").ok();
        }

        if runtime_crash {
            let reason = last_line.lock().unwrap_or_else(|e| e.into_inner()).clone();
            let auto_restart = take_crash_restart_slot(&app_clone2);
            api_debug_log(|| {
                format!(
                    "Model: 运行期崩溃 model_id={} exit_code={:?} auto_restart={} reason={}",
                    model_id_clone2, exit_code, auto_restart, reason
                )
            });

            app_clone2
                .emit(
                    "model-crashed",
                    serde_json::json!({
                        "model_id": &model_id_clone2,
                        "exit_code": exit_code,
                        "reason": reason,
                        "auto_restart": auto_restart,
                    }),
                )
                .ok();
            crate::common::logging::emit(crate::common::logging::Level::Error, "model", "model.crash", "Local model crashed", serde_json::json!({"model": model_id_clone2, "exit_code": exit_code, "reason_code": "runtime_crash", "auto_restart": auto_restart}), serde_json::Value::Null, "desktop").ok();
            if auto_restart {
                let spec = app_clone2
                    .state::<AppState>()
                    .last_model_launch
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .clone();
                if let Some(spec) = spec {
                    let restart_app = app_clone2.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_secs(2));
                        crate::common::logging::emit(crate::common::logging::Level::Warn, "model", "model.restart", "Restarting crashed local model", serde_json::json!({"model": spec.model_id, "reason_code": "runtime_crash", "auto_restart": 1}), serde_json::Value::Null, "desktop").ok();
                        let state = restart_app.state::<AppState>();
                        let already_running = state
                            .running_process
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .is_some();
                        if already_running {
                            return;
                        }
                        if let Err(e) = start_model_inner(
                            restart_app.clone(),
                            &state,
                            spec.model_id.clone(),
                            spec.params.clone(),
                            spec.support_images,
                            spec.model_filename.clone(),
                        ) {
                            eprintln!("[model] 崩溃自动重启失败: {}", e);
                            restart_app
                                .emit(
                                    "model-log",
                                    serde_json::json!({
                                        "model_id": &spec.model_id,
                                        "line": format!("[ERROR] 崩溃自动重启失败: {}", e),
                                        "source": "stderr",
                                    }),
                                )
                                .ok();
                        }
                    });
                }
            }
        }
    });

    Ok(())
}

fn take_crash_restart_slot(app: &tauri::AppHandle) -> bool {
    const AUTO_RESTART_WINDOW: std::time::Duration = std::time::Duration::from_secs(10 * 60);
    let state = app.state::<AppState>();
    let mut last = state
        .last_auto_restart
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if let Some(prev) = *last {
        if prev.elapsed() < AUTO_RESTART_WINDOW {
            return false;
        }
    }
    *last = Some(std::time::Instant::now());
    true
}

#[tauri::command]
pub async fn stop_model(state: tauri::State<'_, AppState>) -> Result<(), AppError> {
    let pid = {
        let pid_lock = state.running_process.lock().map_err(|e| e.to_string())?;
        pid_lock.ok_or("没有正在运行的模型")?
    };

    state.model_stop_intent.store(true, Ordering::SeqCst);
    crate::common::utils::platform::kill_process_tree(pid);

    {
        let mut pid_lock = state.running_process.lock().map_err(|e| e.to_string())?;
        *pid_lock = None;
    }
    {
        let mut model_lock = state.running_model_id.lock().map_err(|e| e.to_string())?;
        *model_lock = None;
    }
    {
        let mut port_lock = state.running_port.lock().map_err(|e| e.to_string())?;
        *port_lock = None;
    }
    state.set_model_running(false);

    Ok(())
}

#[tauri::command]
pub async fn delete_local_model(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    model_id: String,
) -> Result<(), AppError> {
    {
        let running_id = state.running_model_id.lock().map_err(|e| e.to_string())?;
        if let Some(ref rid) = *running_id {
            if rid == &model_id {
                bail!("模型正在运行中，请先关闭后再删除");
            }
        }
    }

    let data_dir = config::get_data_dir(Some(&app))?;
    let models_dir = data_dir.join("models");

    let dir_path = models_dir.join(&model_id);
    if dir_path.exists() {
        std::fs::remove_dir_all(&dir_path).map_err(|e| format!("删除模型目录失败: {}", e))?;
    }

    let file_path = models_dir.join(format!("{}.gguf", model_id));
    if file_path.exists() {
        std::fs::remove_file(&file_path).map_err(|e| format!("删除模型文件失败: {}", e))?;
    }

    Ok(())
}

#[tauri::command]
pub async fn get_model_status(state: tauri::State<'_, AppState>) -> Result<ModelStatus, AppError> {
    let kind = state
        .running_kind
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    if kind.as_deref() == Some("docker") {
        let container = state
            .running_container
            .lock()
            .map_err(|e| e.to_string())?
            .clone();
        let running = match &container {
            Some(c) => crate::pages::docker_model::container_running(c),
            None => false,
        };
        let model_id = state
            .running_model_id
            .lock()
            .map_err(|e| e.to_string())?
            .clone();
        if !running {
            crate::pages::docker_model::clear_running_docker(&state);
        }

        let port = *state.running_port.lock().map_err(|e| e.to_string())?;
        return Ok(ModelStatus {
            running,
            model_id,
            pid: None,
            port: if running { port } else { None },
        });
    }

    let pid = *state.running_process.lock().map_err(|e| e.to_string())?;
    let model_id = state
        .running_model_id
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    let port = *state.running_port.lock().map_err(|e| e.to_string())?;

    let running = if let Some(pid) = pid {
        let sys_pid = sysinfo::Pid::from_u32(pid);
        let mut sys = sysinfo::System::new();
        sys.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[sys_pid]), true);
        sys.process(sys_pid).is_some()
    } else {
        false
    };

    if !running {
        let mut pid_lock = state.running_process.lock().map_err(|e| e.to_string())?;
        *pid_lock = None;
        let mut model_lock = state.running_model_id.lock().map_err(|e| e.to_string())?;
        *model_lock = None;
        let mut port_lock = state.running_port.lock().map_err(|e| e.to_string())?;
        *port_lock = None;
    }

    Ok(ModelStatus {
        running,
        model_id,
        pid,
        port,
    })
}

#[tauri::command]
pub async fn get_downloading_models(
    state: tauri::State<'_, AppState>,
) -> Result<HashMap<String, u8>, AppError> {
    let map = state
        .downloading_progress
        .lock()
        .map_err(|e| e.to_string())?;
    Ok(map.clone())
}

#[tauri::command]
pub async fn get_downloading_phases(
    state: tauri::State<'_, AppState>,
) -> Result<HashMap<String, String>, AppError> {
    let map = state.downloading_phase.lock().map_err(|e| e.to_string())?;
    Ok(map.clone())
}
