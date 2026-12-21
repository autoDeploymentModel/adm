use crate::app_state::{AppState, DockerCancel};
use crate::bail;
use crate::common::config;
use crate::common::utils::download::download_with_resume_cancellable;
use crate::common::utils::platform::{
    assign_child_to_kill_job, create_hidden_command, get_gpu_devices, kill_process_tree,
};
use crate::common::*;
use crate::dbg_log;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::ExitStatus;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};
use tauri::Emitter;
use tauri::Manager;

pub const DOCKER_MODEL_PORT: u16 = 64646;

pub const DOCKER_TTS_PORT: u16 = 50000;

const CANCELLED_MSG: &str = "已取消";

const CONTAINER_PORT: u16 = 8188;

const TTS_CONTAINER_PORT: u16 = 50000;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum DockerKind {
    Image,

    Tts,
}

impl DockerKind {
    pub fn from_model_type(model_type: &str) -> Self {
        let t = model_type.trim();
        if t.contains("语音") || t.to_uppercase().contains("TTS") {
            Self::Tts
        } else {
            Self::Image
        }
    }

    pub fn host_port(&self) -> u16 {
        match self {
            Self::Image => DOCKER_MODEL_PORT,
            Self::Tts => DOCKER_TTS_PORT,
        }
    }

    fn container_port(&self) -> u16 {
        match self {
            Self::Image => CONTAINER_PORT,
            Self::Tts => TTS_CONTAINER_PORT,
        }
    }

    fn data_subdir(&self) -> &'static str {
        match self {
            Self::Image => "comfyui",
            Self::Tts => "cosyvoice",
        }
    }

    fn mounts(&self) -> &'static [(&'static str, &'static str)] {
        match self {
            Self::Image => &[
                ("output", "/opt/ComfyUI/output"),
                ("input", "/opt/ComfyUI/input"),
                ("user", "/opt/ComfyUI/user"),
            ],

            Self::Tts => &[("data", "/data")],
        }
    }

    fn health_path(&self) -> &'static str {
        match self {
            Self::Image => "/",
            Self::Tts => "/health",
        }
    }

    fn label(&self) -> &'static str {
        match self {
            Self::Image => "ComfyUI",
            Self::Tts => "语音服务",
        }
    }
}

const DOCKER_DESKTOP_HOME: &str = "https://www.docker.com/products/docker-desktop/";

fn platform_str() -> &'static str {
    if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    }
}

fn download_url() -> Option<String> {
    let arch = if cfg!(target_arch = "aarch64") {
        "arm64"
    } else {
        "amd64"
    };
    if cfg!(target_os = "windows") {
        Some(format!(
            "https://desktop.docker.com/win/main/{}/Docker%20Desktop%20Installer.exe",
            arch
        ))
    } else if cfg!(target_os = "macos") {
        Some(format!(
            "https://desktop.docker.com/mac/main/{}/Docker.dmg",
            arch
        ))
    } else {
        None
    }
}

fn cli_candidates() -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = Vec::new();
    #[cfg(target_os = "windows")]
    {
        if let Ok(pf) = std::env::var("ProgramFiles") {
            v.push(
                PathBuf::from(&pf)
                    .join("Docker")
                    .join("Docker")
                    .join("resources")
                    .join("bin")
                    .join("docker.exe"),
            );
        }
        if let Ok(la) = std::env::var("LOCALAPPDATA") {
            v.push(
                PathBuf::from(&la)
                    .join("Programs")
                    .join("DockerDesktop")
                    .join("resources")
                    .join("bin")
                    .join("docker.exe"),
            );
            v.push(
                PathBuf::from(&la)
                    .join("Docker")
                    .join("Docker")
                    .join("resources")
                    .join("bin")
                    .join("docker.exe"),
            );
        }
    }
    #[cfg(target_os = "macos")]
    {
        v.push(PathBuf::from("/usr/local/bin/docker"));
        v.push(PathBuf::from("/opt/homebrew/bin/docker"));
        v.push(PathBuf::from(
            "/Applications/Docker.app/Contents/Resources/bin/docker",
        ));
    }
    #[cfg(target_os = "linux")]
    {
        v.push(PathBuf::from("/usr/bin/docker"));
        v.push(PathBuf::from("/usr/local/bin/docker"));
    }
    v
}

pub fn docker_cli() -> Option<PathBuf> {
    use std::sync::OnceLock;
    static CACHE: OnceLock<PathBuf> = OnceLock::new();

    if let Some(p) = CACHE.get() {
        return Some(p.clone());
    }
    let resolved = resolve_docker_cli()?;
    let _ = CACHE.set(resolved.clone());
    Some(resolved)
}

fn resolve_docker_cli() -> Option<PathBuf> {
    if let Ok(out) = create_hidden_command("docker").arg("--version").output() {
        if out.status.success() {
            return Some(PathBuf::from("docker"));
        }
    }
    for c in cli_candidates() {
        if !c.exists() {
            continue;
        }
        if let Ok(out) = create_hidden_command(&c).arg("--version").output() {
            if out.status.success() {
                return Some(c);
            }
        }
    }
    None
}

fn desktop_app() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        let mut v: Vec<PathBuf> = Vec::new();
        if let Ok(pf) = std::env::var("ProgramFiles") {
            v.push(
                PathBuf::from(&pf)
                    .join("Docker")
                    .join("Docker")
                    .join("Docker Desktop.exe"),
            );
        }
        if let Ok(la) = std::env::var("LOCALAPPDATA") {
            v.push(
                PathBuf::from(&la)
                    .join("Programs")
                    .join("DockerDesktop")
                    .join("Docker Desktop.exe"),
            );
        }
        return v.into_iter().find(|p| p.exists());
    }
    #[cfg(target_os = "macos")]
    {
        let app = PathBuf::from("/Applications/Docker.app");
        return if app.exists() { Some(app) } else { None };
    }
    #[cfg(target_os = "linux")]
    {
        None
    }
}

fn launch_desktop(app_path: &Path) -> Result<(), AppError> {
    #[cfg(target_os = "macos")]
    {
        let _ = app_path;
        create_hidden_command("open")
            .args(["-a", "Docker"])
            .spawn()?;
        return Ok(());
    }
    #[cfg(not(target_os = "macos"))]
    {
        create_hidden_command(app_path).spawn()?;
        Ok(())
    }
}

fn docker_output(cli: &Path, args: &[&str]) -> Result<String, AppError> {
    let out = create_hidden_command(cli).args(args).output()?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let msg = if !stderr.is_empty() { stderr } else { stdout };
        bail!(
            "docker {} 失败: {}",
            args.first().copied().unwrap_or(""),
            msg
        );
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

fn docker_ok(cli: &Path, args: &[&str]) -> bool {
    create_hidden_command(cli)
        .args(args)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn run_streaming(
    cli: &Path,
    args: &[&str],
    tracker: Option<(&AppState, &str)>,
    mut on_line: impl FnMut(&str),
) -> Result<(ExitStatus, Vec<String>), AppError> {
    let mut child = create_hidden_command(cli)
        .args(args)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()?;

    if let Some((state, model_id)) = tracker {
        register_child(state, model_id, child.id());
    }
    let tracked_pid = tracker.map(|_| child.id());

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let (tx, rx) = mpsc::channel::<String>();

    let tx_out = tx.clone();
    let h_out = stdout.map(|s| {
        std::thread::spawn(move || {
            use std::io::BufRead;
            for line in std::io::BufReader::new(s).lines().map_while(Result::ok) {
                let _ = tx_out.send(line);
            }
        })
    });
    let tx_err = tx.clone();
    let h_err = stderr.map(|s| {
        std::thread::spawn(move || {
            use std::io::BufRead;
            for line in std::io::BufReader::new(s).lines().map_while(Result::ok) {
                let _ = tx_err.send(line);
            }
        })
    });
    drop(tx);

    let mut tail: Vec<String> = Vec::new();
    while let Ok(line) = rx.recv() {
        if tail.len() >= 60 {
            tail.remove(0);
        }
        tail.push(line.clone());
        on_line(&line);
    }
    if let Some(h) = h_out {
        let _ = h.join();
    }
    if let Some(h) = h_err {
        let _ = h.join();
    }
    let status = child.wait()?;
    if let (Some((state, model_id)), Some(pid)) = (tracker, tracked_pid) {
        unregister_child(state, model_id, pid);
    }
    Ok((status, tail))
}

fn human_size(bytes: u64, total: u64) -> String {
    fn one(b: u64) -> String {
        const GB: f64 = 1024.0 * 1024.0 * 1024.0;
        const MB: f64 = 1024.0 * 1024.0;
        let f = b as f64;
        if f >= GB {
            format!("{:.2}GB", f / GB)
        } else if f >= MB {
            format!("{:.0}MB", f / MB)
        } else {
            format!("{:.0}KB", f / 1024.0)
        }
    }
    if total > 0 {
        format!("{}/{}", one(bytes), one(total))
    } else {
        one(bytes)
    }
}

fn set_task(state: &AppState, model_id: &str, stage: &str, progress: u8, message: &str) {
    if let Ok(mut map) = state.docker_tasks.lock() {
        map.insert(
            model_id.to_string(),
            DockerTask {
                stage: stage.to_string(),
                progress,
                message: message.to_string(),
            },
        );
    }
}

fn clear_task(state: &AppState, model_id: &str) {
    if let Ok(mut map) = state.docker_tasks.lock() {
        map.remove(model_id);
    }
}

fn emit_progress(app: &tauri::AppHandle, model_id: &str, stage: &str, progress: u8, message: &str) {
    app.emit(
        "docker-progress",
        serde_json::json!({
            "model_id": model_id,
            "stage": stage,
            "progress": progress,
            "message": message,
        }),
    )
    .ok();
}

fn set_progress(
    app: &tauri::AppHandle,
    state: &AppState,
    model_id: &str,
    stage: &str,
    progress: u8,
    message: &str,
) {
    set_task(state, model_id, stage, progress, message);
    emit_progress(app, model_id, stage, progress, message);
}

pub fn clear_running_docker(state: &AppState) {
    *state.running_kind.lock().unwrap_or_else(|e| e.into_inner()) = None;
    *state
        .running_container
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = None;
    *state
        .running_model_id
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = None;
    *state.running_port.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

static TASK_TOKEN: AtomicU64 = AtomicU64::new(1);

fn begin_docker_task(state: &AppState, model_id: &str) -> u64 {
    let token = TASK_TOKEN.fetch_add(1, Ordering::Relaxed);
    if let Ok(mut m) = state.docker_cancels.lock() {
        m.insert(
            model_id.to_string(),
            DockerCancel {
                token,
                flag: Arc::new(AtomicBool::new(false)),
            },
        );
    }
    if let Ok(mut m) = state.docker_children.lock() {
        m.remove(model_id);
    }
    token
}

fn end_docker_task(state: &AppState, model_id: &str, token: u64) {
    if let Ok(mut m) = state.docker_cancels.lock() {
        if m.get(model_id).map(|c| c.token) == Some(token) {
            m.remove(model_id);
        }
    }
}

fn task_cancelled(state: &AppState, model_id: &str) -> bool {
    state
        .docker_cancels
        .lock()
        .ok()
        .and_then(|m| m.get(model_id).map(|c| c.flag.load(Ordering::Relaxed)))
        .unwrap_or(false)
}

fn register_child(state: &AppState, model_id: &str, pid: u32) {
    if let Ok(mut m) = state.docker_children.lock() {
        m.insert(model_id.to_string(), pid);
    }
    assign_child_to_kill_job(pid);
}

fn unregister_child(state: &AppState, model_id: &str, pid: u32) {
    if let Ok(mut m) = state.docker_children.lock() {
        if m.get(model_id) == Some(&pid) {
            m.remove(model_id);
        }
    }
}

fn kill_task_children(state: &AppState, model_id: &str) {
    let pid = state
        .docker_children
        .lock()
        .ok()
        .and_then(|m| m.get(model_id).copied());
    if let Some(pid) = pid {
        dbg_log!("[docker] 取消任务，强杀子进程 {}", pid);
        kill_process_tree(pid);
    }
}

pub fn kill_all_task_children(state: &AppState) {
    let pids: Vec<u32> = state
        .docker_children
        .lock()
        .map(|m| m.values().copied().collect())
        .unwrap_or_default();
    for pid in pids {
        dbg_log!("[docker] 退出清理：强杀子进程 {}", pid);
        kill_process_tree(pid);
    }
}

fn container_name(model_id: &str) -> String {
    let mut s = String::from("adm-");
    for c in model_id.chars() {
        if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' {
            s.push(c.to_ascii_lowercase());
        } else {
            s.push('-');
        }
    }
    s
}

fn container_state(cli: &Path, name: &str) -> Option<bool> {
    match docker_output(cli, &["inspect", "-f", "{{.State.Running}}", name]) {
        Ok(out) => Some(out.trim() == "true"),
        Err(_) => None,
    }
}

pub fn container_running(name: &str) -> bool {
    match docker_cli() {
        Some(cli) => container_state(&cli, name) == Some(true),
        None => false,
    }
}

pub fn stop_container_blocking(name: &str) -> bool {
    let cli = match docker_cli() {
        Some(c) => c,
        None => return false,
    };

    let stopped = docker_output(&cli, &["stop", "-t", "2", name]).is_ok();

    let removed = docker_output(&cli, &["rm", "-f", name]).is_ok();
    stopped || removed
}

pub fn remove_container_blocking(name: &str) {
    if let Some(cli) = docker_cli() {
        let _ = docker_output(&cli, &["rm", "-f", name]);
    }
}

pub fn prune_stopped_containers() -> usize {
    let cli = match docker_cli() {
        Some(c) => c,
        None => return 0,
    };
    let out = match docker_output(
        &cli,
        &[
            "ps",
            "-a",
            "--filter",
            "name=^adm-",
            "--format",
            "{{.Names}}|{{.State}}",
        ],
    ) {
        Ok(o) => o,
        Err(_) => return 0,
    };
    let mut removed = 0usize;
    for line in out.lines() {
        let mut parts = line.trim().split('|');
        let (name, st) = match (parts.next(), parts.next()) {
            (Some(n), Some(s)) => (n.trim(), s.trim()),
            _ => continue,
        };
        if name.is_empty() || st == "running" {
            continue;
        }
        if docker_output(&cli, &["rm", "-f", name]).is_ok() {
            dbg_log!("[docker] 清理残留容器 {}", name);
            removed += 1;
        }
    }
    removed
}

pub fn cleanup_on_exit(state: &AppState) {
    kill_all_task_children(state);
    let kind = state
        .running_kind
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    if kind.as_deref() != Some("docker") {
        return;
    }
    let container = state
        .running_container
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    if let Some(name) = container {
        dbg_log!("[docker] 退出清理：停止并删除容器 {}", name);
        let _ = stop_container_blocking(&name);
    }
    clear_running_docker(state);
}

fn has_nvidia_runtime(cli: &Path) -> bool {
    docker_output(cli, &["info", "--format", "{{json .Runtimes}}"])
        .map(|s| s.contains("\"nvidia\""))
        .unwrap_or(false)
}

enum NvidiaGpuState {
    Ready,

    DriverMissing,

    NoGpu,
}

pub fn requirement_reason() -> Option<String> {
    if !cfg!(target_os = "windows") {
        return Some(format!(
            "Docker 部署的模型（图片生成 / 语音合成）目前仅支持 Windows + NVIDIA 显卡（当前系统：{}），macOS / Linux 暂不支持",
            platform_str()
        ));
    }
    match nvidia_gpu_state() {
        NvidiaGpuState::Ready => None,
        NvidiaGpuState::DriverMissing => Some(
            "未检测到可用的 NVIDIA 显卡驱动（nvidia-smi 不可用），请安装 / 更新 NVIDIA 显卡驱动后重试"
                .to_string(),
        ),
        NvidiaGpuState::NoGpu => Some(
            "未检测到 NVIDIA 显卡：该模型需要 NVIDIA 显卡（不支持 AMD / Intel / 核显）"
                .to_string(),
        ),
    }
}

fn nvidia_runtime_reason(cli: &Path) -> Option<String> {
    let output = docker_output(cli, &["info", "--format", "{{json .Runtimes}}"]).ok()?;
    if output.contains("\"nvidia\"") {
        None
    } else {
        Some(
            "Docker 未启用 NVIDIA GPU 直通（缺少 nvidia runtime）：请安装 / 更新支持 WSL 2 的 NVIDIA 显卡驱动，并在 Docker Desktop 设置中启用 WSL 2 后端"
                .to_string(),
        )
    }
}

fn nvidia_gpu_state() -> NvidiaGpuState {
    if nvidia_smi_works() {
        NvidiaGpuState::Ready
    } else if get_gpu_devices()
        .iter()
        .any(|d| d.name.to_lowercase().contains("nvidia"))
    {
        NvidiaGpuState::DriverMissing
    } else {
        NvidiaGpuState::NoGpu
    }
}

fn nvidia_smi_works() -> bool {
    for exe in ["nvidia-smi", r"C:\Windows\System32\nvidia-smi.exe"] {
        let ok = create_hidden_command(exe)
            .args(["--query-gpu=name", "--format=csv,noheader"])
            .output()
            .map(|out| {
                out.status.success() && !String::from_utf8_lossy(&out.stdout).trim().is_empty()
            })
            .unwrap_or(false);
        if ok {
            return true;
        }
    }
    false
}

fn install_desktop(path: &Path) -> Result<(), AppError> {
    dbg_log!("[docker] install desktop: {:?}", path);
    #[cfg(target_os = "windows")]
    {
        let mut cmd = create_hidden_command(path);
        cmd.args(["install", "--quiet", "--accept-license", "--user"]);
        if let Ok(out) = cmd.output() {
            if out.status.success() {
                return Ok(());
            }
        }
        let mut cmd2 = create_hidden_command(path);
        cmd2.args(["install", "--quiet", "--accept-license"]);
        let out2 = cmd2.output()?;
        if out2.status.success() {
            return Ok(());
        }
        bail!(
            "Docker Desktop 安装失败（exit={}）：{}。请手动安装：{}",
            out2.status.code().unwrap_or(-1),
            String::from_utf8_lossy(&out2.stderr).trim(),
            DOCKER_DESKTOP_HOME
        );
    }
    #[cfg(target_os = "macos")]
    {
        let out = create_hidden_command("hdiutil")
            .args(["attach", "-nobrowse", "-quiet"])
            .arg(path)
            .output()?;
        if !out.status.success() {
            bail!(
                "挂载 Docker.dmg 失败: {}。请手动安装：{}",
                String::from_utf8_lossy(&out.stderr).trim(),
                DOCKER_DESKTOP_HOME
            );
        }
        let src = PathBuf::from("/Volumes/Docker/Docker.app");
        if !src.exists() {
            let _ = create_hidden_command("hdiutil")
                .args(["detach", "/Volumes/Docker"])
                .output();
            bail!(
                "Docker.dmg 中未找到 Docker.app。请手动安装：{}",
                DOCKER_DESKTOP_HOME
            );
        }
        let cp = create_hidden_command("cp")
            .args(["-Rf"])
            .arg(&src)
            .arg("/Applications/")
            .output()?;
        let _ = create_hidden_command("hdiutil")
            .args(["detach", "/Volumes/Docker"])
            .output();
        if !cp.status.success() {
            bail!(
                "拷贝 Docker.app 到 /Applications 失败（需要管理员权限）: {}。请手动安装：{}",
                String::from_utf8_lossy(&cp.stderr).trim(),
                DOCKER_DESKTOP_HOME
            );
        }
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        let _ = path;
        bail!(
            "Linux 请手动安装 Docker Engine / Docker Desktop：{}",
            DOCKER_DESKTOP_HOME
        );
    }
}

async fn ensure_docker_installed(
    app: &tauri::AppHandle,
    state: &AppState,
    model_id: &str,
) -> Result<PathBuf, AppError> {
    if let Some(cli) = docker_cli() {
        return Ok(cli);
    }

    let url = download_url().ok_or_else(|| {
        AppError::msg(format!(
            "当前平台不支持自动安装 Docker，请手动安装后重试：{}",
            DOCKER_DESKTOP_HOME
        ))
    })?;

    let data_dir = config::get_data_dir(Some(app))?;
    let downloads = data_dir.join("downloads");
    std::fs::create_dir_all(&downloads)?;
    let (file_name, part_name) = if url.ends_with(".exe") {
        (
            "DockerDesktopInstaller.exe",
            "DockerDesktopInstaller.exe.part",
        )
    } else {
        ("Docker.dmg", "Docker.dmg.part")
    };
    let final_path = downloads.join(file_name);
    let part_path = downloads.join(part_name);

    set_progress(
        app,
        state,
        model_id,
        "download-desktop",
        0,
        "正在下载 Docker Desktop 安装包…",
    );
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(3600))
        .build()
        .map_err(|e| AppError::Network(e.to_string()))?;

    let app_cb = app.clone();
    let mid = model_id.to_string();
    let mid_cancel = model_id.to_string();
    download_with_resume_cancellable(
        &client,
        &url,
        &final_path,
        &part_path,
        move |pct, downloaded, total| {
            emit_progress(
                &app_cb,
                &mid,
                "download-desktop",
                pct,
                &format!("正在下载 Docker Desktop… {}", human_size(downloaded, total)),
            );
        },
        move || task_cancelled(state, &mid_cancel),
    )
    .await?;

    if task_cancelled(state, model_id) {
        bail!("{}", CANCELLED_MSG);
    }

    set_progress(
        app,
        state,
        model_id,
        "install-desktop",
        0,
        "正在安装 Docker Desktop（如弹出系统授权窗口请点击允许）…",
    );
    let path_clone = final_path.clone();
    tauri::async_runtime::spawn_blocking(move || install_desktop(&path_clone))
        .await
        .map_err(|e| AppError::msg(format!("安装任务执行失败: {}", e)))??;

    set_progress(
        app,
        state,
        model_id,
        "install-desktop",
        90,
        "正在等待 docker 命令就绪…",
    );
    let start = Instant::now();
    loop {
        if let Some(cli) = docker_cli() {
            return Ok(cli);
        }
        if start.elapsed().as_secs() > 180 {
            bail!("Docker Desktop 已安装但未找到 docker 命令，请重启本应用后重试（或手动确认安装完成）");
        }
        std::thread::sleep(Duration::from_secs(2));
    }
}

fn wait_daemon(
    app: &tauri::AppHandle,
    state: &AppState,
    cli: &Path,
    model_id: &str,
    timeout_secs: u64,
) -> Result<(), AppError> {
    if docker_ok(cli, &["info", "--format", "{{.ServerVersion}}"]) {
        return Ok(());
    }
    set_progress(
        app,
        state,
        model_id,
        "start-daemon",
        0,
        "正在启动 Docker 引擎…",
    );
    if let Some(p) = desktop_app() {
        let _ = launch_desktop(&p);
    }
    let start = Instant::now();
    let mut last_secs = u64::MAX;
    loop {
        if docker_ok(cli, &["info", "--format", "{{.ServerVersion}}"]) {
            return Ok(());
        }
        if task_cancelled(state, model_id) {
            bail!("{}", CANCELLED_MSG);
        }
        let secs = start.elapsed().as_secs();
        if secs > timeout_secs {
            bail!("Docker 引擎启动超时：请手动打开 Docker Desktop，确认状态栏显示 Running 后重试");
        }
        if secs / 5 != last_secs / 5 {
            last_secs = secs;
            set_progress(
                app,
                state,
                model_id,
                "start-daemon",
                0,
                &format!("正在等待 Docker 引擎启动…（{}s）", secs),
            );
        }
        std::thread::sleep(Duration::from_secs(2));
    }
}

fn layer_sizes(cli: &Path, image: &str) -> HashMap<String, u64> {
    let mut map = HashMap::new();
    let text = match docker_output(cli, &["manifest", "inspect", "--verbose", image]) {
        Ok(t) => t,
        Err(_) => return map,
    };
    let json: serde_json::Value = match serde_json::from_str(&text) {
        Ok(v) => v,
        Err(_) => return map,
    };
    let want_arch = if cfg!(target_arch = "aarch64") {
        "arm64"
    } else {
        "amd64"
    };

    let layers = if let Some(arr) = json.as_array() {
        arr.iter()
            .find(|it| {
                it.pointer("/Descriptor/platform/architecture")
                    .and_then(|a| a.as_str())
                    == Some(want_arch)
            })
            .or_else(|| arr.first())
            .and_then(|it| it.pointer("/SchemaV2Manifest/layers"))
            .and_then(|l| l.as_array())
    } else if let Some(manifests) = json.get("manifests").and_then(|m| m.as_array()) {
        manifests
            .iter()
            .find(|m| {
                m.pointer("/platform/architecture").and_then(|a| a.as_str()) == Some(want_arch)
            })
            .or_else(|| manifests.first())
            .and_then(|m| m.get("layers"))
            .and_then(|l| l.as_array())
    } else {
        json.get("layers").and_then(|l| l.as_array())
    };

    if let Some(layers) = layers {
        for l in layers {
            let digest = l.get("digest").and_then(|d| d.as_str()).unwrap_or("");
            let size = l.get("size").and_then(|s| s.as_u64()).unwrap_or(0);
            if digest.is_empty() || size == 0 {
                continue;
            }
            let short: String = digest
                .trim_start_matches("sha256:")
                .chars()
                .take(12)
                .collect();
            map.insert(short, size);
        }
    }
    map
}

fn split_layer_line(line: &str) -> Option<(String, String)> {
    let (id, rest) = line.split_once(':')?;
    let id = id.trim();
    if id.len() != 12 || !id.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    Some((id.to_string(), rest.trim().to_string()))
}

fn pull_image(
    app: &tauri::AppHandle,
    state: &AppState,
    cli: &Path,
    model_id: &str,
    image: &str,
) -> Result<(), AppError> {
    if task_cancelled(state, model_id) {
        bail!("{}", CANCELLED_MSG);
    }
    let sizes = layer_sizes(cli, image);
    let total: u64 = sizes.values().sum();
    dbg_log!(
        "[docker] pull {} (layers={}, total={}B)",
        image,
        sizes.len(),
        total
    );

    let mut done: HashSet<String> = HashSet::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut finished = false;
    let mut last_pct: i32 = -1;
    let mut last_emit = Instant::now() - Duration::from_secs(10);

    let (status, tail) = run_streaming(cli, &["pull", image], Some((state, model_id)), |line| {
        let line = line.trim();
        if line.is_empty() {
            return;
        }
        if line.contains("Downloaded newer image") || line.contains("Image is up to date") {
            finished = true;
        }
        if let Some((id, rest)) = split_layer_line(line) {
            seen.insert(id.clone());
            if rest.starts_with("Pull complete")
                || rest.starts_with("Already exists")
                || rest.starts_with("Download complete")
            {
                done.insert(id);
            }
        }
        let pct: i32 = if finished {
            100
        } else if total > 0 {
            let d: u64 = done.iter().filter_map(|i| sizes.get(i).copied()).sum();
            (((d as f64) / (total as f64)) * 99.0).min(99.0) as i32
        } else if !seen.is_empty() {
            (((done.len() as f64) / (seen.len() as f64)) * 95.0) as i32
        } else {
            0
        };
        if pct != last_pct || last_emit.elapsed() > Duration::from_secs(1) {
            last_pct = pct;
            last_emit = Instant::now();
            let msg = format!("正在下载镜像…（{}% · {} 层）", pct, seen.len());
            set_task(state, model_id, "pull", pct as u8, &msg);
            emit_progress(app, model_id, "pull", pct as u8, &msg);
        }
    })?;

    if task_cancelled(state, model_id) {
        bail!("{}", CANCELLED_MSG);
    }
    if !status.success() {
        let joined = tail.join("\n");
        if joined.contains("unauthorized")
            || joined.contains("authentication required")
            || joined.contains("denied")
        {
            let registry = image.split('/').next().unwrap_or(image);
            bail!(
                "拉取镜像失败：镜像仓库需要登录。请先执行 `docker login {}`（或把该仓库设为公开）后重试",
                registry
            );
        }
        let last = tail.last().cloned().unwrap_or_default();
        bail!("拉取镜像失败：{}", last);
    }
    if !image_exists(cli, image) {
        bail!("镜像拉取命令已结束，但本地仍找不到该镜像，请重试");
    }
    Ok(())
}

fn image_exists(cli: &Path, image: &str) -> bool {
    docker_ok(cli, &["image", "inspect", image])
}

fn wait_http_ready(
    app: &tauri::AppHandle,
    state: &AppState,
    cli: &Path,
    name: &str,
    model_id: &str,
    kind: DockerKind,
    timeout_secs: u64,
) {
    use std::io::{Read, Write};
    let start = Instant::now();
    let mut last_secs = u64::MAX;
    let port = kind.host_port();
    let label = kind.label();
    loop {
        if container_state(cli, name) == Some(false) {
            set_progress(
                app,
                state,
                model_id,
                "start",
                99,
                "容器已退出，请打开 Docker Desktop 查看日志",
            );
            return;
        }

        if task_cancelled(state, model_id) {
            return;
        }
        let addr = format!("127.0.0.1:{}", port);
        if let Ok(mut stream) = std::net::TcpStream::connect_timeout(
            &addr
                .parse()
                .unwrap_or_else(|_| "127.0.0.1:64646".parse().unwrap()),
            Duration::from_secs(3),
        ) {
            let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
            let req = format!(
                "GET {} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
                kind.health_path(),
                port
            );
            if stream.write_all(req.as_bytes()).is_ok() {
                let mut buf = [0u8; 256];
                if let Ok(n) = stream.read(&mut buf) {
                    let head = String::from_utf8_lossy(&buf[..n]).to_string();
                    if head.contains(" 200") || head.contains(" 302") {
                        set_progress(
                            app,
                            state,
                            model_id,
                            "start",
                            100,
                            &format!("{} 已就绪", label),
                        );
                        return;
                    }
                }
            }
        }
        let secs = start.elapsed().as_secs();
        if secs > timeout_secs {
            set_progress(
                app,
                state,
                model_id,
                "start",
                99,
                &format!("{} 启动较慢，仍在后台启动中，可稍后点击「查看模型」", label),
            );
            return;
        }
        if secs / 5 != last_secs / 5 {
            last_secs = secs;
            set_progress(
                app,
                state,
                model_id,
                "start",
                95,
                &format!("正在等待 {} 就绪…（{}s）", label, secs),
            );
        }
        std::thread::sleep(Duration::from_secs(2));
    }
}

#[tauri::command]
pub async fn check_docker_env() -> Result<DockerEnvStatus, AppError> {
    let cli = docker_cli();
    let installed = cli.is_some();
    let daemon_running = match &cli {
        Some(c) => docker_ok(c, &["info", "--format", "{{.ServerVersion}}"]),
        None => false,
    };
    let version = cli
        .as_ref()
        .and_then(|c| docker_output(c, &["version", "--format", "{{.Client.Version}}"]).ok())
        .map(|s| s.trim().to_string());

    let mut unsupported_reason = requirement_reason();

    if unsupported_reason.is_none() && daemon_running {
        if let Some(c) = &cli {
            unsupported_reason = nvidia_runtime_reason(c);
        }
    }

    #[cfg(debug_assertions)]
    if let Some(reason) = &unsupported_reason {
        dbg_log!("[docker] 环境不满足图片生成模型运行要求: {}", reason);
    }
    Ok(DockerEnvStatus {
        installed,
        daemon_running,
        version,
        platform: platform_str().to_string(),
        download_url: download_url(),
        supported: unsupported_reason.is_none(),
        unsupported_reason,
    })
}

#[tauri::command]
pub async fn check_docker_image(image: String) -> Result<bool, AppError> {
    if image.trim().is_empty() {
        return Ok(false);
    }
    let cli = match docker_cli() {
        Some(c) => c,
        None => return Ok(false),
    };
    let image_clone = image.clone();
    tauri::async_runtime::spawn_blocking(move || Ok(image_exists(&cli, &image_clone)))
        .await
        .map_err(|e| AppError::msg(format!("查询镜像失败: {}", e)))?
}

#[tauri::command]
pub async fn get_docker_tasks(
    state: tauri::State<'_, AppState>,
) -> Result<HashMap<String, DockerTask>, AppError> {
    let map = state.docker_tasks.lock().map_err(|e| e.to_string())?;
    Ok(map.clone())
}

#[tauri::command]
pub async fn prune_docker_containers(state: tauri::State<'_, AppState>) -> Result<usize, AppError> {
    let busy = state
        .docker_tasks
        .lock()
        .map(|m| !m.is_empty())
        .unwrap_or(false);
    if busy {
        return Ok(0);
    }
    tauri::async_runtime::spawn_blocking(prune_stopped_containers)
        .await
        .map_err(|e| AppError::msg(format!("清理残留容器失败: {}", e)))
}

#[tauri::command]
pub async fn sync_docker_container(
    state: tauri::State<'_, AppState>,
    model_id: String,
    model_type: String,
) -> Result<bool, AppError> {
    let kind = DockerKind::from_model_type(&model_type);
    let name = container_name(&model_id);
    let name_probe = name.clone();

    let busy = state
        .docker_tasks
        .lock()
        .map(|m| m.contains_key(&model_id))
        .unwrap_or(false);
    let running = tauri::async_runtime::spawn_blocking(move || {
        if container_running(&name_probe) {
            true
        } else {
            if !busy {
                remove_container_blocking(&name_probe);
            }
            false
        }
    })
    .await
    .map_err(|e| AppError::msg(format!("容器状态查询失败: {}", e)))?;

    if running {
        {
            *state.running_kind.lock().unwrap_or_else(|e| e.into_inner()) = Some("docker".into());
        }
        {
            *state
                .running_container
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = Some(name);
        }
        {
            *state
                .running_model_id
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = Some(model_id);
        }
        {
            *state.running_port.lock().unwrap_or_else(|e| e.into_inner()) = Some(kind.host_port());
        }
    } else {
        let recorded = state
            .running_container
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        if recorded.as_deref() == Some(name.as_str()) {
            clear_running_docker(&state);
        }
    }
    Ok(running)
}

#[tauri::command]
pub async fn setup_docker_model(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    model_id: String,
    image: String,
) -> Result<(), AppError> {
    let token = begin_docker_task(&state, &model_id);
    let result = setup_docker_model_inner(app, &state, model_id.clone(), image).await;
    end_docker_task(&state, &model_id, token);
    result
}

async fn setup_docker_model_inner(
    app: tauri::AppHandle,
    state: &AppState,
    model_id: String,
    image: String,
) -> Result<(), AppError> {
    if image.trim().is_empty() {
        bail!("该模型未配置镜像地址");
    }
    if let Some(reason) = requirement_reason() {
        bail!("{}", reason);
    }
    let state_ref: &AppState = state;
    set_progress(
        &app,
        state_ref,
        &model_id,
        "check",
        0,
        "正在检查 Docker 环境…",
    );

    let cli = ensure_docker_installed(&app, state_ref, &model_id).await?;

    let app_b = app.clone();
    let mid = model_id.clone();
    let cli_b = cli.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app_b.state::<AppState>();
        wait_daemon(&app_b, &state, &cli_b, &mid, 180)
    })
    .await
    .map_err(|e| AppError::msg(format!("启动 Docker 引擎失败: {}", e)))??;

    if image_exists(&cli, &image) {
        set_progress(
            &app,
            state_ref,
            &model_id,
            "pull",
            100,
            "镜像已存在，跳过下载",
        );
    } else {
        if let Some(reason) = nvidia_runtime_reason(&cli) {
            clear_task(state_ref, &model_id);
            bail!("{}", reason);
        }
        let app_c = app.clone();
        let mid = model_id.clone();
        let img = image.clone();
        let cli_c = cli.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let state = app_c.state::<AppState>();
            pull_image(&app_c, &state, &cli_c, &mid, &img)
        })
        .await
        .map_err(|e| AppError::msg(format!("拉取镜像任务失败: {}", e)))??;
    }

    clear_task(state_ref, &model_id);
    emit_progress(&app, &model_id, "done", 100, "镜像已就绪");
    Ok(())
}

#[tauri::command]
pub async fn start_docker_model(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    model_id: String,
    image: String,
    model_type: String,
) -> Result<(), AppError> {
    let token = begin_docker_task(&state, &model_id);
    let result = start_docker_model_inner(app, &state, model_id.clone(), image, model_type).await;
    end_docker_task(&state, &model_id, token);
    result
}

async fn start_docker_model_inner(
    app: tauri::AppHandle,
    state: &AppState,
    model_id: String,
    image: String,
    model_type: String,
) -> Result<(), AppError> {
    let kind = DockerKind::from_model_type(&model_type);
    {
        let pid = state.running_process.lock().map_err(|e| e.to_string())?;
        if pid.is_some() {
            bail!("已有模型在运行中，请先关闭当前模型");
        }
    }
    {
        let kind = state
            .running_kind
            .lock()
            .map_err(|e| e.to_string())?
            .clone();
        let running_id = state
            .running_model_id
            .lock()
            .map_err(|e| e.to_string())?
            .clone();
        if kind.as_deref() == Some("docker") && running_id.as_deref() != Some(model_id.as_str()) {
            bail!("已有模型（Docker 部署）在运行中，请先关闭当前模型");
        }
    }
    if let Some(reason) = requirement_reason() {
        bail!("{}", reason);
    }

    let name = container_name(&model_id);
    let app_a = app.clone();
    let mid = model_id.clone();
    let img = image.clone();
    let name_a = name.clone();

    tauri::async_runtime::spawn_blocking(move || -> Result<(), AppError> {
        let state = app_a.state::<AppState>();
        let cli = docker_cli().ok_or_else(|| {
            AppError::msg(format!("未检测到 Docker，请先点击「下载」自动安装（或手动安装：{}）", DOCKER_DESKTOP_HOME))
        })?;

        wait_daemon(&app_a, &state, &cli, &mid, 180)?;


        if let Some(reason) = nvidia_runtime_reason(&cli) {
            clear_task(&state, &mid);
            bail!("{}", reason);
        }

        if !image_exists(&cli, &img) {
            bail!("镜像尚未下载完成，请先点击「下载」");
        }



        let state_now = container_state(&cli, &name_a);
        let container_present = state_now.is_some();
        let container_running_now = state_now == Some(true);
        let container_image = if container_present {
            docker_output(&cli, &["inspect", "-f", "{{.Config.Image}}", &name_a])
                .ok()
                .map(|s| s.trim().to_string())
        } else {
            None
        };
        let image_changed = container_image.as_deref().map(|s| s != img.as_str()).unwrap_or(false);

        if container_running_now && !image_changed {

            set_progress(&app_a, &state, &mid, "start", 60, "容器已在运行");
        } else if container_present && !image_changed {
            set_progress(&app_a, &state, &mid, "start", 50, "正在启动容器…");
            docker_output(&cli, &["start", &name_a])
                .map_err(|e| AppError::msg(format!("启动容器失败: {}", e)))?;
        } else {
            if container_present {
                set_progress(&app_a, &state, &mid, "start", 20, "镜像已更新，正在重建容器…");
                let _ = docker_output(&cli, &["rm", "-f", &name_a]);
            } else {
                set_progress(&app_a, &state, &mid, "start", 30, "正在创建并启动容器…");
            }
            let data_dir = config::get_data_dir(Some(&app_a))?;
            let base = data_dir.join(kind.data_subdir());
            let mut args: Vec<String> = vec![
                "run".into(),
                "-d".into(),
                "--name".into(),
                name_a.clone(),
                "-p".into(),
                format!("{}:{}", kind.host_port(), kind.container_port()),
                "--restart".into(),
                "unless-stopped".into(),
            ];
            if has_nvidia_runtime(&cli) {
                args.push("--gpus".into());
                args.push("all".into());
            }

            for (host, guest) in kind.mounts() {
                let dir = base.join(host);
                std::fs::create_dir_all(&dir)?;
                args.push("-v".into());
                args.push(format!("{}:{}", dir.to_string_lossy(), guest));
            }
            args.push(img.clone());
            let refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
            docker_output(&cli, &refs).map_err(|e| AppError::msg(format!("启动容器失败: {}", e)))?;
        }

        wait_http_ready(&app_a, &state, &cli, &name_a, &mid, kind, 300);


        if task_cancelled(&state, &mid) {
            remove_container_blocking(&name_a);
            clear_task(&state, &mid);
            bail!("{}", CANCELLED_MSG);
        }


        if container_state(&cli, &name_a) != Some(true) {

            remove_container_blocking(&name_a);
            clear_task(&state, &mid);
            bail!("容器已退出，模型启动失败：请确认显存/内存是否充足（本模型需要 NVIDIA 显卡直通），或打开 Docker Desktop 查看该容器日志");
        }

        {
            *state.running_kind.lock().unwrap_or_else(|e| e.into_inner()) = Some("docker".into());
            *state.running_container.lock().unwrap_or_else(|e| e.into_inner()) = Some(name_a.clone());
            *state.running_model_id.lock().unwrap_or_else(|e| e.into_inner()) = Some(mid.clone());
            *state.running_port.lock().unwrap_or_else(|e| e.into_inner()) = Some(kind.host_port());
        }
        clear_task(&state, &mid);
        app_a
            .emit("model-started", serde_json::json!({ "model_id": &mid, "port": kind.host_port() }))
            .ok();
        Ok(())
    })
    .await
    .map_err(|e| AppError::msg(format!("启动任务执行失败: {}", e)))?
}

#[tauri::command]
pub async fn cancel_docker_task(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    model_id: String,
) -> Result<bool, AppError> {
    let active = state
        .docker_cancels
        .lock()
        .map(|m| m.contains_key(&model_id))
        .unwrap_or(false);
    if let Ok(m) = state.docker_cancels.lock() {
        if let Some(cancel) = m.get(&model_id) {
            cancel.flag.store(true, Ordering::Relaxed);
        }
    }
    kill_task_children(&state, &model_id);
    clear_task(&state, &model_id);
    emit_progress(&app, &model_id, "cancelled", 0, "已取消");
    Ok(active)
}

#[tauri::command]
pub async fn stop_docker_model(app: tauri::AppHandle, model_id: String) -> Result<(), AppError> {
    let name = container_name(&model_id);
    let app_a = app.clone();
    let mid = model_id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = stop_container_blocking(&name);
        let state = app_a.state::<AppState>();
        clear_running_docker(&state);
        app_a
            .emit("model-stopped", serde_json::json!({ "model_id": &mid }))
            .ok();
        Ok::<(), AppError>(())
    })
    .await
    .map_err(|e| AppError::msg(format!("停止任务执行失败: {}", e)))??;
    Ok(())
}

#[tauri::command]
pub async fn delete_docker_image(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    model_id: String,
    image: String,
) -> Result<(), AppError> {
    {
        let kind = state
            .running_kind
            .lock()
            .map_err(|e| e.to_string())?
            .clone();
        let running_id = state
            .running_model_id
            .lock()
            .map_err(|e| e.to_string())?
            .clone();
        if kind.as_deref() == Some("docker") && running_id.as_deref() == Some(model_id.as_str()) {
            bail!("模型正在运行中，请先关闭后再删除镜像");
        }
    }
    let img = image.clone();
    let name = container_name(&model_id);
    tauri::async_runtime::spawn_blocking(move || {
        let cli = docker_cli().ok_or_else(|| AppError::msg("未检测到 Docker"))?;

        if docker_ok(&cli, &["inspect", &name]) {
            let _ = docker_output(&cli, &["rm", "-f", &name]);
        }
        docker_output(&cli, &["rmi", "-f", &img]).map(|_| ())
    })
    .await
    .map_err(|e| AppError::msg(format!("删除镜像任务失败: {}", e)))??;
    let _ = app;
    Ok(())
}
