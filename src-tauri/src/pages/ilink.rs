use crate::app_state::AppState;
use crate::bail;
use crate::common::agent_http::{self, build_client, AgentHttpClient, AgentTransport};
use crate::common::config;
use crate::common::error::AppError;
use crate::pages::agent;

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{Emitter, Manager};
use wechatbot::{BotOptions, ContentType, WeChatBot, WeChatBotError};

const WX_CHUNK_CHARS: usize = 1800;

const AGENT_AUTOSTART_COOLDOWN_SECS: u64 = 60;

const VERIFY_CODE_TIMEOUT_SECS: u64 = 180;

#[derive(Serialize, Deserialize, Default, Clone)]
pub struct IlinkPersist {
    #[serde(default)]
    pub enabled: bool,

    #[serde(default)]
    pub bot_id: String,

    #[serde(default)]
    pub owner_wx_id: String,

    #[serde(default)]
    pub follow_mode: bool,
}

fn state_file_path(app: &tauri::AppHandle) -> Result<PathBuf, AppError> {
    Ok(config::get_data_dir(Some(app))?.join("ilink_state.json"))
}

fn cred_file_path(app: &tauri::AppHandle) -> Result<PathBuf, AppError> {
    Ok(config::get_data_dir(Some(app))?.join("wechatbot_credentials.json"))
}

fn creds_exist(app: &tauri::AppHandle) -> bool {
    cred_file_path(app).map(|p| p.exists()).unwrap_or(false)
}

fn load_persist(app: &tauri::AppHandle) -> IlinkPersist {
    let path = match state_file_path(app) {
        Ok(p) => p,
        Err(_) => return IlinkPersist::default(),
    };
    match std::fs::read_to_string(&path) {
        Ok(s) => serde_json::from_str::<IlinkPersist>(&s).unwrap_or_default(),
        Err(_) => IlinkPersist::default(),
    }
}

fn save_persist_to(path: &std::path::Path, p: &IlinkPersist) -> Result<(), AppError> {
    let json =
        serde_json::to_string_pretty(p).map_err(|e| format!("序列化 ilink 状态失败: {}", e))?;
    std::fs::write(path, &json).map_err(|e| format!("写入 ilink 状态文件失败: {}", e))?;
    Ok(())
}

fn build_bot(
    app: &tauri::AppHandle,
    awaiting_scan: Arc<AtomicBool>,
) -> Result<WeChatBot, AppError> {
    let cred = cred_file_path(app)?;
    let verify_rx = install_verify_channel(app);
    let app_qr = app.clone();
    let app_err = app.clone();
    let app_vc = app.clone();
    let opts = BotOptions {
        base_url: None,
        cred_path: Some(cred.to_string_lossy().to_string()),
        bot_agent: Some(format!("ADM/{}", env!("CARGO_PKG_VERSION"))),

        on_qr_url: Some(Box::new(move |url| {
            awaiting_scan.store(true, Ordering::Relaxed);
            let img = qr_svg_data_url(url).unwrap_or_default();
            emit_status(
                &app_qr,
                json!({ "state": "waiting_scan", "qrcode_img": img, "qrcode_url": url }),
            );
        })),
        on_error: Some(Box::new(move |err| {
            eprintln!("[ilink] wechatbot 错误: {}", err);
            flow_log(&app_err, "bot_error", &err.to_string());
        })),

        on_verify_code: Some(Box::new(move |retry| {
            emit_status(
                &app_vc,
                json!({ "state": "waiting_verify_code", "retry": retry }),
            );
            let guard = match verify_rx.lock() {
                Ok(g) => g,
                Err(_) => return String::new(),
            };

            while guard.try_recv().is_ok() {}
            guard
                .recv_timeout(Duration::from_secs(VERIFY_CODE_TIMEOUT_SECS))
                .unwrap_or_default()
        })),
    };
    Ok(WeChatBot::new(opts))
}

fn install_verify_channel(
    app: &tauri::AppHandle,
) -> std::sync::Mutex<std::sync::mpsc::Receiver<String>> {
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    let managed = app.state::<IlinkManaged>();
    if let Ok(mut slots) = managed.inner.lock() {
        slots.verify_tx = Some(tx);
    }
    std::sync::Mutex::new(rx)
}

struct RunRoute {
    wx_user: String,
    session_id: String,
}

#[derive(Default)]
struct BridgeShared {
    workspace_id: Option<String>,

    client_id: String,

    runs: HashMap<String, RunRoute>,

    greeted: bool,
}

pub struct IlinkRuntime {
    app: tauri::AppHandle,
    stop: AtomicBool,
    msg_in: AtomicU64,
    msg_out: AtomicU64,

    last_agent_start: AtomicU64,
    state_path: PathBuf,

    bot: WeChatBot,

    awaiting_scan: Arc<AtomicBool>,

    http: AgentHttpClient,
    persist: tokio::sync::Mutex<IlinkPersist>,
    shared: tokio::sync::Mutex<BridgeShared>,
    last_error: std::sync::Mutex<String>,
}

#[derive(Default)]
pub struct IlinkManaged {
    inner: std::sync::Mutex<IlinkSlots>,
}

#[derive(Default)]
struct IlinkSlots {
    runtime: Option<Arc<IlinkRuntime>>,
    bot_task: Option<tokio::task::JoinHandle<()>>,
    sse_task: Option<tokio::task::JoinHandle<()>>,
    login_task: Option<tokio::task::JoinHandle<()>>,

    verify_tx: Option<std::sync::mpsc::Sender<String>>,

    follow_session: Option<String>,
}

#[derive(Serialize)]
pub struct IlinkStatus {
    pub state: String,
    pub bound: bool,
    pub enabled: bool,
    pub bot_id: String,
    pub owner: String,
    pub error: String,
    pub msg_in: u64,
    pub msg_out: u64,

    pub follow: bool,
}

fn emit_status(app: &tauri::AppHandle, payload: Value) {
    let _ = app.emit("ilink-status", payload);
}

fn emit_activity(app: &tauri::AppHandle, direction: &str, wx_user: &str, summary: &str) {
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let brief: String = summary.chars().take(80).collect();
    let _ = app.emit(
        "ilink-activity",
        json!({ "ts": ts, "direction": direction, "wx_user": short_wx_id(wx_user), "summary": brief }),
    );
}

fn set_last_error(rt: &IlinkRuntime, msg: &str) {
    if let Ok(mut g) = rt.last_error.lock() {
        *g = msg.to_string();
    }
}

pub fn active_client_id(app: &tauri::AppHandle) -> Option<String> {
    let managed = app.try_state::<IlinkManaged>()?;
    let rt = managed.inner.lock().ok()?.runtime.clone()?;
    for _ in 0..5 {
        if let Ok(shared) = rt.shared.try_lock() {
            let cid = shared.client_id.trim().to_string();
            return if cid.is_empty() { None } else { Some(cid) };
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    None
}

fn short_wx_id(wx_id: &str) -> String {
    let head = wx_id.split('@').next().unwrap_or(wx_id);
    let chars: Vec<char> = head.chars().collect();
    if chars.len() <= 6 {
        head.to_string()
    } else {
        chars[chars.len() - 6..].iter().collect()
    }
}

fn qr_svg_data_url(content: &str) -> Option<String> {
    let code = qrcode::QrCode::new(content.as_bytes()).ok()?;
    let svg = code
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(220, 220)
        .quiet_zone(true)
        .dark_color(qrcode::render::svg::Color("#000000"))
        .light_color(qrcode::render::svg::Color("#ffffff"))
        .build();
    Some(format!(
        "data:image/svg+xml;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(svg)
    ))
}

pub fn auto_start(app: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(3)).await;
        let p = load_persist(&app);
        if p.enabled && creds_exist(&app) {
            if let Err(e) = start_bridge_internal(&app).await {
                eprintln!("[ilink] 自动启动 Bridge 失败: {}", e);
            }
        }
    });
}

fn stop_bridge_slots(managed: &tauri::State<'_, IlinkManaged>) -> Result<(), AppError> {
    let mut slots = managed.inner.lock().map_err(|e| e.to_string())?;
    if let Some(rt) = slots.runtime.take() {
        rt.stop.store(true, Ordering::Relaxed);
    }
    if let Some(t) = slots.bot_task.take() {
        t.abort();
    }
    if let Some(t) = slots.sse_task.take() {
        t.abort();
    }
    Ok(())
}

pub async fn start_bridge_internal(app: &tauri::AppHandle) -> Result<(), AppError> {
    let managed = app.state::<IlinkManaged>();
    stop_bridge_slots(&managed)?;

    if !creds_exist(app) {
        bail!("尚未绑定微信 Bot，请先扫码绑定");
    }
    let mut persist = load_persist(app);
    persist.enabled = true;
    let path = state_file_path(app)?;
    save_persist_to(&path, &persist)?;

    let http = build_client(&AgentTransport::default_host(), Duration::from_secs(5))
        .map_err(|e| format!("创建 HTTP 客户端失败: {}", e))?;

    let awaiting_scan = Arc::new(AtomicBool::new(false));
    let bot = build_bot(app, awaiting_scan.clone())?;
    let rt = Arc::new(IlinkRuntime {
        app: app.clone(),
        stop: AtomicBool::new(false),
        msg_in: AtomicU64::new(0),
        msg_out: AtomicU64::new(0),
        last_agent_start: AtomicU64::new(0),
        state_path: path,
        bot,
        awaiting_scan,
        http,
        persist: tokio::sync::Mutex::new(persist),
        shared: tokio::sync::Mutex::new(BridgeShared {
            client_id: crate::common::logging::uuid_like(),
            ..Default::default()
        }),
        last_error: std::sync::Mutex::new(String::new()),
    });

    let bot_task = tokio::spawn(bot_loop(rt.clone()));
    let sse = tokio::spawn(sse_loop(rt.clone()));
    {
        let mut slots = managed.inner.lock().map_err(|e| e.to_string())?;
        slots.runtime = Some(rt);
        slots.bot_task = Some(bot_task);
        slots.sse_task = Some(sse);
    }
    emit_status(app, json!({ "state": "running" }));
    Ok(())
}

#[tauri::command]
pub async fn start_ilink_login(
    app: tauri::AppHandle,
    managed: tauri::State<'_, IlinkManaged>,
) -> Result<(), AppError> {
    stop_bridge_slots(&managed)?;
    {
        let mut slots = managed.inner.lock().map_err(|e| e.to_string())?;
        if let Some(t) = slots.login_task.take() {
            t.abort();
        }
    }
    let app2 = app.clone();
    let task = tokio::spawn(async move {
        login_flow(app2).await;
    });
    let mut slots = managed.inner.lock().map_err(|e| e.to_string())?;
    slots.login_task = Some(task);
    Ok(())
}

#[tauri::command]
pub async fn cancel_ilink_login(
    app: tauri::AppHandle,
    managed: tauri::State<'_, IlinkManaged>,
) -> Result<(), AppError> {
    {
        let mut slots = managed.inner.lock().map_err(|e| e.to_string())?;
        if let Some(t) = slots.login_task.take() {
            t.abort();
        }
    }
    emit_status(&app, json!({ "state": "stopped" }));
    Ok(())
}

#[tauri::command]
pub async fn submit_ilink_verify_code(
    managed: tauri::State<'_, IlinkManaged>,
    code: String,
) -> Result<(), AppError> {
    let tx = {
        let slots = managed.inner.lock().map_err(|e| e.to_string())?;
        slots.verify_tx.clone()
    };
    match tx {
        Some(tx) => tx
            .send(code.trim().to_string())
            .map_err(|_| AppError::from("登录流程已结束，无法提交配对码".to_string())),
        None => bail!("当前没有等待配对码的登录流程"),
    }
}

#[tauri::command]
pub async fn get_ilink_status(
    app: tauri::AppHandle,
    managed: tauri::State<'_, IlinkManaged>,
) -> Result<IlinkStatus, AppError> {
    let (logging_in, rt) = {
        let slots = managed.inner.lock().map_err(|e| e.to_string())?;
        let logging = slots
            .login_task
            .as_ref()
            .map(|t| !t.is_finished())
            .unwrap_or(false);
        (logging, slots.runtime.clone())
    };
    if let Some(rt) = rt {
        let p = rt.persist.lock().await.clone();
        let err = rt.last_error.lock().map(|g| g.clone()).unwrap_or_default();
        let state = if rt.awaiting_scan.load(Ordering::Relaxed) {
            "waiting_scan"
        } else if err.is_empty() {
            "running"
        } else {
            "error"
        };
        return Ok(IlinkStatus {
            state: state.to_string(),
            bound: creds_exist(&app),
            enabled: p.enabled,
            bot_id: p.bot_id,
            owner: short_wx_id(&p.owner_wx_id),
            error: err,
            msg_in: rt.msg_in.load(Ordering::Relaxed),
            msg_out: rt.msg_out.load(Ordering::Relaxed),
            follow: p.follow_mode,
        });
    }
    let p = load_persist(&app);
    Ok(IlinkStatus {
        state: if logging_in {
            "waiting_scan"
        } else {
            "stopped"
        }
        .to_string(),
        bound: creds_exist(&app),
        enabled: p.enabled,
        bot_id: p.bot_id,
        owner: short_wx_id(&p.owner_wx_id),
        error: String::new(),
        msg_in: 0,
        msg_out: 0,
        follow: p.follow_mode,
    })
}

#[tauri::command]
pub async fn start_ilink_bridge(app: tauri::AppHandle) -> Result<(), AppError> {
    start_bridge_internal(&app).await
}

#[tauri::command]
pub async fn stop_ilink_bridge(
    app: tauri::AppHandle,
    managed: tauri::State<'_, IlinkManaged>,
) -> Result<(), AppError> {
    let rt = {
        managed
            .inner
            .lock()
            .map_err(|e| e.to_string())?
            .runtime
            .clone()
    };
    if let Some(rt) = rt {
        let mut p = rt.persist.lock().await;
        p.enabled = false;
        save_persist_to(&rt.state_path, &p)?;
    } else {
        let mut p = load_persist(&app);
        p.enabled = false;
        save_persist_to(&state_file_path(&app)?, &p)?;
    }
    stop_bridge_slots(&managed)?;
    emit_status(&app, json!({ "state": "stopped" }));
    Ok(())
}

#[tauri::command]
pub async fn unbind_ilink(
    app: tauri::AppHandle,
    managed: tauri::State<'_, IlinkManaged>,
) -> Result<(), AppError> {
    stop_bridge_slots(&managed)?;
    if let Ok(path) = state_file_path(&app) {
        let _ = std::fs::remove_file(&path);
    }
    if let Ok(cred) = cred_file_path(&app) {
        let _ = std::fs::remove_file(&cred);
    }
    emit_status(&app, json!({ "state": "stopped", "bound": false }));
    Ok(())
}

#[tauri::command]
pub async fn set_ilink_follow(
    app: tauri::AppHandle,
    managed: tauri::State<'_, IlinkManaged>,
    enabled: bool,
) -> Result<(), AppError> {
    let rt = {
        managed
            .inner
            .lock()
            .map_err(|e| e.to_string())?
            .runtime
            .clone()
    };
    if let Some(rt) = rt {
        let mut p = rt.persist.lock().await;
        p.follow_mode = enabled;
        save_persist_to(&rt.state_path, &p)?;
    } else {
        let mut p = load_persist(&app);
        p.follow_mode = enabled;
        save_persist_to(&state_file_path(&app)?, &p)?;
    }
    flow_log(
        &app,
        "follow_toggle",
        &format!("微信跟随模式 = {}", enabled),
    );
    Ok(())
}

#[tauri::command]
pub async fn set_ilink_current_session(
    managed: tauri::State<'_, IlinkManaged>,
    session_id: String,
) -> Result<(), AppError> {
    let sid = session_id.trim().to_string();
    let mut slots = managed.inner.lock().map_err(|e| e.to_string())?;
    slots.follow_session = if sid.is_empty() { None } else { Some(sid) };
    Ok(())
}

fn current_follow_session(app: &tauri::AppHandle) -> Option<String> {
    let managed = app.state::<IlinkManaged>();
    let slots = managed.inner.lock().ok()?;
    slots.follow_session.clone()
}

async fn login_flow(app: tauri::AppHandle) {
    let awaiting = Arc::new(AtomicBool::new(false));
    let bot = match build_bot(&app, awaiting) {
        Ok(b) => b,
        Err(e) => {
            emit_status(&app, json!({ "state": "error", "error": format!("{}", e) }));
            return;
        }
    };
    match bot.login(true).await {
        Ok(creds) => {
            flow_log(
                &app,
                "login_ok",
                &format!("account_id={}", creds.account_id),
            );
            let mut p = load_persist(&app);
            p.bot_id = creds.account_id.clone();
            p.enabled = true;
            match state_file_path(&app) {
                Ok(path) => {
                    if let Err(e) = save_persist_to(&path, &p) {
                        emit_status(&app, json!({ "state": "error", "error": format!("{}", e) }));
                        return;
                    }
                }
                Err(e) => {
                    emit_status(&app, json!({ "state": "error", "error": format!("{}", e) }));
                    return;
                }
            }
            if let Err(e) = start_bridge_internal(&app).await {
                emit_status(&app, json!({ "state": "error", "error": format!("{}", e) }));
            }
        }
        Err(e) => {
            emit_status(
                &app,
                json!({ "state": "error", "error": format!("扫码绑定失败: {}", e) }),
            );
        }
    }
}

async fn sleep_cancellable(rt: &IlinkRuntime, secs: u64) {
    for _ in 0..secs {
        if rt.stop.load(Ordering::Relaxed) {
            return;
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}

fn current_agent_backend(app: &tauri::AppHandle) -> Option<String> {
    agent::current_agent_workspace(app)
}

async fn maybe_autostart_agent(rt: &Arc<IlinkRuntime>) {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let last = rt.last_agent_start.load(Ordering::Relaxed);
    if now.saturating_sub(last) < AGENT_AUTOSTART_COOLDOWN_SECS {
        return;
    }
    rt.last_agent_start.store(now, Ordering::Relaxed);
    let app = rt.app.clone();
    let state = app.state::<AppState>();

    let ilink_client_id = format!(
        "{:08x}-{:04x}-{:04x}-{:04x}-{:012x}",
        rand::random::<u32>(),
        rand::random::<u16>(),
        rand::random::<u16>(),
        rand::random::<u16>(),
        rand::random::<u64>() & 0xFFFFFFFFFFFF
    );
    if let Err(e) = agent::start_agent_server(app.clone(), state, ilink_client_id).await {
        eprintln!("[ilink] 自动启动 admAgent server 失败: {}", e);
    }
}

async fn load_default_workdir(app: &tauri::AppHandle) -> String {
    crate::pages::agent::fetch_default_workdir(app)
        .await
        .unwrap_or_default()
}

async fn agent_post(rt: &IlinkRuntime, path: &str, body: &Value) -> Result<(u16, Value), AppError> {
    let (st, bytes) = tokio::time::timeout(
        Duration::from_secs(30),
        agent_http::send(&rt.http, "POST", path, Some(body.clone())),
    )
    .await
    .map_err(|_| "admAgent 请求超时".to_string())?
    .map_err(|e| format!("admAgent 请求失败: {}", e))?;
    let v = serde_json::from_slice(&bytes).unwrap_or_else(|_| json!({}));
    Ok((st, v))
}

async fn agent_get(rt: &IlinkRuntime, path: &str) -> Result<(u16, Value), AppError> {
    let (st, bytes) = tokio::time::timeout(
        Duration::from_secs(30),
        agent_http::send(&rt.http, "GET", path, None),
    )
    .await
    .map_err(|_| "admAgent 请求超时".to_string())?
    .map_err(|e| format!("admAgent 请求失败: {}", e))?;
    let v = serde_json::from_slice(&bytes).unwrap_or_else(|_| json!({}));
    Ok((st, v))
}

async fn bot_loop(rt: Arc<IlinkRuntime>) {
    let weak = Arc::downgrade(&rt);
    rt.bot
        .on_message(Box::new(move |msg| {
            let Some(rt) = weak.upgrade() else { return };
            if rt.stop.load(Ordering::Relaxed) {
                return;
            }
            let msg = msg.clone();
            tauri::async_runtime::spawn(async move {
                handle_incoming(&rt, msg).await;
            });
        }))
        .await;

    let creds = match rt.bot.login(false).await {
        Ok(c) => c,
        Err(e) => {
            let msg = format!("微信 Bot 登录失败: {}（如登录已失效请重新扫码绑定）", e);
            set_last_error(&rt, &msg);
            emit_status(&rt.app, json!({ "state": "error", "error": msg }));
            return;
        }
    };
    rt.awaiting_scan.store(false, Ordering::Relaxed);
    {
        let mut p = rt.persist.lock().await;
        if p.bot_id != creds.account_id {
            p.bot_id = creds.account_id.clone();
            let _ = save_persist_to(&rt.state_path, &p);
        }
    }
    flow_log(
        &rt.app,
        "bot_login",
        &format!("account_id={}", creds.account_id),
    );
    emit_status(&rt.app, json!({ "state": "running" }));

    if let Err(e) = rt.bot.run().await {
        if !rt.stop.load(Ordering::Relaxed) {
            let msg = format!("微信 Bot 连接中断: {}（如登录已失效请重新扫码绑定）", e);
            eprintln!("[ilink] {}", msg);
            set_last_error(&rt, &msg);
            emit_status(&rt.app, json!({ "state": "error", "error": msg }));
        }
    }
}

async fn handle_incoming(rt: &Arc<IlinkRuntime>, msg: wechatbot::IncomingMessage) {
    let from = msg.user_id.clone();
    if from.is_empty() {
        return;
    }

    flow_log(&rt.app, "inbound_raw", &format!("{:?}", msg.raw));

    let owner = {
        let mut p = rt.persist.lock().await;
        if p.owner_wx_id.is_empty() {
            p.owner_wx_id = from.clone();
            let _ = save_persist_to(&rt.state_path, &p);
        }
        p.owner_wx_id.clone()
    };
    if owner != from {
        return;
    }

    if !rt.persist.lock().await.follow_mode {
        send_wx_text(
            rt,
            &from,
            "微信消息接收已关闭。请在电脑端 Agent 页模型选择旁开启「💬 微信」开关。",
        )
        .await;
        return;
    }

    let need_greet = {
        let mut s = rt.shared.lock().await;
        if s.greeted {
            false
        } else {
            s.greeted = true;
            true
        }
    };
    if need_greet {
        send_wx_text(rt, &from, command_help_text()).await;
    }

    let mut text = msg.text.trim().to_string();
    if text.is_empty() && matches!(msg.content_type, ContentType::Voice) {
        text = msg
            .voices
            .iter()
            .filter_map(|v| v.text.clone())
            .collect::<Vec<_>>()
            .join("\n")
            .trim()
            .to_string();
    }

    let mut attachments: Vec<Value> = Vec::new();
    if matches!(msg.content_type, ContentType::Image) {
        match rt.bot.download(&msg).await {
            Ok(Some(media)) => {
                let ext = media
                    .format
                    .clone()
                    .unwrap_or_default()
                    .trim_start_matches('.')
                    .to_lowercase();
                let mime = match ext.as_str() {
                    "png" => "image/png",
                    "gif" => "image/gif",
                    "bmp" => "image/bmp",
                    "webp" => "image/webp",
                    _ => "image/jpeg",
                };
                let name = media
                    .file_name
                    .clone()
                    .filter(|n| !n.is_empty())
                    .unwrap_or_else(|| {
                        format!(
                            "wechat-image.{}",
                            if ext.is_empty() { "jpg" } else { ext.as_str() }
                        )
                    });
                flow_log(
                    &rt.app,
                    "inbound_image",
                    &format!(
                        "from={} bytes={} mime={} name={}",
                        short_wx_id(&from),
                        media.data.len(),
                        mime,
                        name
                    ),
                );
                attachments.push(json!({
                    "file_name": name,
                    "mime_type": mime,
                    "content": base64::engine::general_purpose::STANDARD.encode(&media.data),
                }));
            }
            Ok(None) => {
                flow_log(
                    &rt.app,
                    "inbound_image",
                    &format!("from={} download 返回 None", short_wx_id(&from)),
                );
                send_wx_text(
                    rt,
                    &from,
                    "❌ 图片获取失败（消息中未找到可下载的媒体），请重发。",
                )
                .await;
                return;
            }
            Err(e) => {
                eprintln!("[ilink] 下载微信图片失败: {}", e);
                flow_log(
                    &rt.app,
                    "inbound_image",
                    &format!("from={} 下载失败: {}", short_wx_id(&from), e),
                );
                send_wx_text(rt, &from, &format!("❌ 图片下载失败：{}", e)).await;
                return;
            }
        }
    }
    if text.is_empty() && attachments.is_empty() {
        if !matches!(msg.content_type, ContentType::Text) {
            send_wx_text(rt, &from, "暂不支持该消息类型，请发送文字或图片。").await;
        }
        return;
    }
    rt.msg_in.fetch_add(1, Ordering::Relaxed);
    let summary = if text.is_empty() {
        "[图片]".to_string()
    } else {
        text.clone()
    };
    emit_activity(&rt.app, "in", &from, &summary);
    flow_log(
        &rt.app,
        "inbound",
        &format!(
            "from={} atts={} text={}",
            short_wx_id(&from),
            attachments.len(),
            text
        ),
    );

    if attachments.is_empty() && text.starts_with('/') {
        handle_command(rt, &from, &text).await;
        return;
    }

    forward_to_agent(rt, &from, &text, attachments).await;
}

fn command_help_text() -> &'static str {
    "🤖 ADM Agent 指令：\n/stop  取消当前任务\n/status  查看运行状态\n/help  显示本帮助\n\n消息会进入电脑端当前打开的会话。"
}

async fn handle_command(rt: &Arc<IlinkRuntime>, from: &str, text: &str) {
    let cmd = text.split_whitespace().next().unwrap_or("").to_lowercase();
    match cmd.as_str() {
        "/stop" => {
            let ws = backend_of(rt).await;
            let sid = current_follow_session(&rt.app);
            match (ws, sid) {
                (Some(ws), Some(sid)) if !sid.is_empty() => {
                    let path = format!("/v1/workspaces/{}/agent/sessions/{}/cancel", ws, sid);
                    match agent_post(rt, &path, &json!({})).await {
                        Ok((200, _)) => send_wx_text(rt, from, "⏹️ 已发送取消指令。").await,
                        Ok((st, _)) => {
                            send_wx_text(rt, from, &format!("取消失败：HTTP {}", st)).await
                        }
                        Err(e) => send_wx_text(rt, from, &format!("取消失败：{}", e)).await,
                    }
                }
                _ => send_wx_text(rt, from, "当前没有正在运行的任务。").await,
            }
        }
        "/status" => {
            let ws = backend_of(rt).await;
            let workdir = load_default_workdir(&rt.app).await;
            let workdir = if workdir.is_empty() {
                "（跟随 Agent 页）".to_string()
            } else {
                workdir
            };
            let mut lines = vec![
                "📊 状态".to_string(),
                format!("工作目录：{}", workdir),
                "模式：执行（直接修改）".to_string(),
            ];
            if let Some(ws) = ws {
                match agent_get(rt, &format!("/v1/workspaces/{}/agent", ws)).await {
                    Ok((200, info)) => {
                        let model = info
                            .get("model_cfg")
                            .and_then(|m| m.get("model"))
                            .and_then(|m| m.as_str())
                            .unwrap_or("未知");
                        let provider = info
                            .get("model_cfg")
                            .and_then(|m| m.get("provider"))
                            .and_then(|m| m.as_str())
                            .unwrap_or("未知");
                        let busy = info
                            .get("is_busy")
                            .and_then(|b| b.as_bool())
                            .unwrap_or(false);
                        lines.push(format!("模型：{} ({})", model, provider));
                        lines.push(format!("运行中：{}", if busy { "是" } else { "否" }));
                    }
                    _ => lines.push("Agent 信息获取失败".to_string()),
                }
            } else {
                lines.push("Agent 服务：未就绪".to_string());
            }
            send_wx_text(rt, from, &lines.join("\n")).await;
        }
        "/help" | "/h" => {
            send_wx_text(rt, from, command_help_text()).await;
        }
        _ => {
            send_wx_text(rt, from, "未知指令，发送 /help 查看可用指令。").await;
        }
    }
}

async fn backend_of(rt: &Arc<IlinkRuntime>) -> Option<String> {
    current_agent_backend(&rt.app)
}

async fn forward_to_agent(rt: &Arc<IlinkRuntime>, from: &str, text: &str, attachments: Vec<Value>) {
    let ws = backend_of(rt).await;
    let ws = match ws {
        Some(w) => w,
        None => {
            send_wx_text(
                rt,
                from,
                "⏳ Agent 服务尚未就绪，请先在电脑端打开 Agent 页。",
            )
            .await;
            return;
        }
    };

    let sid = match current_follow_session(&rt.app) {
        Some(s) if !s.is_empty() => s,
        _ => {
            send_wx_text(
                rt,
                from,
                "请先在电脑端 Agent 页打开（或新建）一个会话，微信消息将进入该会话。",
            )
            .await;
            return;
        }
    };
    let run_id = format!("wx-{:016x}", rand::random::<u64>());
    rt.shared.lock().await.runs.insert(
        run_id.clone(),
        RunRoute {
            wx_user: from.to_string(),
            session_id: sid.to_string(),
        },
    );
    flow_log(
        &rt.app,
        "forward",
        &format!(
            "run_id={} session={} atts={} prompt={}",
            run_id,
            sid,
            attachments.len(),
            text
        ),
    );

    let prompt = if text.is_empty() {
        "[来自微信远程消息]\n（用户发来一张图片，请查看并处理）".to_string()
    } else {
        format!("[来自微信远程消息]\n{}", text)
    };
    let mut body = json!({ "session_id": sid, "run_id": run_id, "prompt": prompt });
    if !attachments.is_empty() {
        body["attachments"] = Value::Array(attachments);
    }
    match agent_post(rt, &format!("/v1/workspaces/{}/agent", ws), &body).await {
        Ok((202, _)) | Ok((200, _)) => {
            flow_log(
                &rt.app,
                "forward_ok",
                &format!(
                    "run_id={} 已提交 admAgent（等待 run_complete 回复）",
                    run_id
                ),
            );

            spawn_typing(rt, from, &run_id);
        }
        Ok((409, _)) => {
            rt.shared.lock().await.runs.remove(&run_id);
            send_wx_text(rt, from, "⚠️ 上一个任务仍在执行且无法排队，请稍后再试。").await;
        }
        Ok((404, _)) => {
            rt.shared.lock().await.runs.remove(&run_id);
            send_wx_text(
                rt,
                from,
                "桌面当前会话已失效，请在电脑端重新打开一个会话后重发。",
            )
            .await;
        }
        Ok((st, v)) => {
            rt.shared.lock().await.runs.remove(&run_id);
            let msg = v.get("message").and_then(|m| m.as_str()).unwrap_or("");
            send_wx_text(rt, from, &format!("❌ 发送失败：HTTP {} {}", st, msg)).await;
        }
        Err(e) => {
            rt.shared.lock().await.runs.remove(&run_id);
            send_wx_text(rt, from, &format!("❌ 发送失败：{}", e)).await;
        }
    }
}

fn spawn_typing(rt: &Arc<IlinkRuntime>, wx_user: &str, run_id: &str) {
    let rt2 = rt.clone();
    let wx = wx_user.to_string();
    let rid = run_id.to_string();
    tokio::spawn(async move {
        for _ in 0..75 {
            if rt2.stop.load(Ordering::Relaxed) {
                return;
            }
            if !rt2.shared.lock().await.runs.contains_key(&rid) {
                return;
            }
            let ok = rt2.bot.send_typing(&wx).await.is_ok();
            flow_log(
                &rt2.app,
                "typing",
                &format!("to={} sent={}", short_wx_id(&wx), ok),
            );
            tokio::time::sleep(Duration::from_secs(4)).await;
        }
    });
}

async fn sse_loop(rt: Arc<IlinkRuntime>) {
    let client = match build_client(&AgentTransport::default_host(), Duration::from_secs(5)) {
        Ok(c) => c,
        Err(e) => {
            set_last_error(&rt, &format!("创建 SSE 客户端失败: {}", e));
            return;
        }
    };
    loop {
        if rt.stop.load(Ordering::Relaxed) {
            return;
        }

        let agent_ws = match current_agent_backend(&rt.app) {
            Some(w) => w,
            None => {
                {
                    let mut s = rt.shared.lock().await;
                    s.workspace_id = None;
                }
                maybe_autostart_agent(&rt).await;
                sleep_cancellable(&rt, 2).await;
                continue;
            }
        };

        let need_setup = {
            let s = rt.shared.lock().await;
            s.workspace_id.as_deref() != Some(agent_ws.as_str())
        };
        if need_setup {
            if let Err(e) = adopt_workspace(&rt, &agent_ws).await {
                eprintln!("[ilink] 采用工作区失败: {}", e);
                set_last_error(&rt, &format!("采用工作区失败: {}", e));
                sleep_cancellable(&rt, 3).await;
                continue;
            }
            set_last_error(&rt, "");
            flow_log(
                &rt.app,
                "adopt_ws",
                &format!("复用 Agent 页工作区 ws={}", agent_ws),
            );
        }
        let (ws, cid) = {
            let s = rt.shared.lock().await;
            match (&s.workspace_id, &s.client_id) {
                (Some(w), c) => (w.clone(), c.clone()),
                _ => continue,
            }
        };
        let path = format!("/v1/workspaces/{}/events?client_id={}", ws, cid);
        let (status, body) = match agent_http::stream_get(&client, &path).await {
            Ok(r) => r,
            Err(e) => {
                eprintln!("[ilink] SSE 连接失败: {}", e);
                sleep_cancellable(&rt, 2).await;
                continue;
            }
        };
        if status == 404 {
            rt.shared.lock().await.workspace_id = None;
            sleep_cancellable(&rt, 1).await;
            continue;
        }
        if !(200..300).contains(&status) {
            sleep_cancellable(&rt, 2).await;
            continue;
        }
        eprintln!("[ilink] SSE 已连接 workspace: {}", ws);

        use futures_util::StreamExt;
        use http_body_util::BodyExt;
        let mut stream = body.into_data_stream();
        let mut buffer = String::new();
        'stream: loop {
            let chunk_result =
                match tokio::time::timeout(Duration::from_secs(5), stream.next()).await {
                    Ok(Some(r)) => r,
                    Ok(None) => break 'stream,
                    Err(_) => {
                        if rt.stop.load(Ordering::Relaxed) {
                            return;
                        }
                        let latest = current_agent_backend(&rt.app);
                        let stale = latest.as_deref() != Some(ws.as_str());
                        if stale {
                            flow_log(
                                &rt.app,
                                "ws_follow",
                                &format!("前端工作区已变更（旧 ws={}），断流跟随", ws),
                            );
                            rt.shared.lock().await.workspace_id = None;
                            break 'stream;
                        }
                        continue 'stream;
                    }
                };
            if rt.stop.load(Ordering::Relaxed) {
                return;
            }

            if rt.shared.lock().await.workspace_id.is_none() {
                break 'stream;
            }
            let chunk = match chunk_result {
                Ok(c) => c,
                Err(_) => break 'stream,
            };
            buffer.push_str(&String::from_utf8_lossy(&chunk));
            while let Some(pos) = buffer.find("\n\n") {
                let event_text = buffer[..pos].to_string();
                buffer = buffer[pos + 2..].to_string();
                let mut event_name = String::new();
                let mut event_data = String::new();
                for line in event_text.lines() {
                    if let Some(d) = line.strip_prefix("event: ") {
                        event_name = d.to_string();
                    } else if let Some(d) = line.strip_prefix("data: ") {
                        event_data = d.to_string();
                    }
                }
                if event_data.is_empty() {
                    continue;
                }
                if let Ok(v) = serde_json::from_str::<Value>(&event_data) {
                    handle_sse_event(&rt, &v, &event_name).await;
                }
            }
        }

        if !rt.stop.load(Ordering::Relaxed) {
            eprintln!("[ilink] SSE 流断开，重连");
        }
    }
}

async fn adopt_workspace(rt: &Arc<IlinkRuntime>, ws: &str) -> Result<(), AppError> {
    let ready = match agent_get(rt, &format!("/v1/workspaces/{}/agent", ws)).await {
        Ok((200, info)) => info
            .get("is_ready")
            .and_then(|b| b.as_bool())
            .unwrap_or(false),
        _ => false,
    };
    if !ready {
        let (st, _) =
            agent_post(rt, &format!("/v1/workspaces/{}/agent/init", ws), &json!({})).await?;
        if st != 200 {
            bail!("初始化 Agent 失败: HTTP {}", st);
        }
        flow_log(&rt.app, "adopt_init", &format!("ws={} 未就绪，已 init", ws));
    }

    let mut s = rt.shared.lock().await;
    s.workspace_id = Some(ws.to_string());
    Ok(())
}

async fn handle_sse_event(rt: &Arc<IlinkRuntime>, v: &Value, event_name: &str) {
    let etype_owned = v
        .get("type")
        .and_then(|t| t.as_str())
        .filter(|t| !t.is_empty())
        .unwrap_or(event_name)
        .to_string();
    let etype = etype_owned.as_str();
    let payload = v.get("payload").cloned().unwrap_or(Value::Null);
    let inner = payload
        .get("payload")
        .cloned()
        .unwrap_or_else(|| payload.clone());
    if etype != "message" && etype != "session" && !etype.is_empty() {
        let brief: String = inner.to_string().chars().take(300).collect();
        flow_log(&rt.app, "sse_event", &format!("type={} {}", etype, brief));
    }
    match etype {
        "run_complete" => {
            let run_id = inner
                .get("run_id")
                .and_then(|r| r.as_str())
                .unwrap_or("")
                .to_string();
            let session_id = inner
                .get("session_id")
                .and_then(|s| s.as_str())
                .unwrap_or("")
                .to_string();
            let route = {
                let mut s = rt.shared.lock().await;
                let key = if !run_id.is_empty() {
                    if s.runs.contains_key(&run_id) {
                        Some(run_id.clone())
                    } else {
                        None
                    }
                } else if !session_id.is_empty() {
                    s.runs
                        .iter()
                        .find(|(_, r)| r.session_id == session_id)
                        .map(|(k, _)| k.clone())
                } else {
                    None
                };
                key.and_then(|k| s.runs.remove(&k))
            };
            let Some(route) = route else {
                flow_log(
                    &rt.app,
                    "run_complete_unmatched",
                    &format!(
                        "run_id={} session={} 非微信触发的运行，不回投",
                        run_id, session_id
                    ),
                );
                return;
            };
            let wx = route.wx_user;
            let error = format_run_error(inner.get("error"));
            let cancelled = inner
                .get("cancelled")
                .and_then(|c| c.as_bool())
                .unwrap_or(false);
            let text = inner.get("text").and_then(|t| t.as_str()).unwrap_or("");
            flow_log(
                &rt.app,
                "run_complete",
                &format!(
                    "wx={} run_id={} error={} cancelled={} text_len={}",
                    short_wx_id(&wx),
                    run_id,
                    error,
                    cancelled,
                    text.chars().count()
                ),
            );
            let reply = if !error.is_empty() {
                format!("❌ 执行出错：{}", error)
            } else if cancelled {
                "⏹️ 任务已取消。".to_string()
            } else if text.trim().is_empty() {
                "✅ 任务完成（无文本输出）。".to_string()
            } else {
                downgrade_markdown(text)
            };
            send_wx_text(rt, &wx, &reply).await;
        }
        "permission_request" => {
            let ws = backend_of(rt).await;
            if let Some(ws) = ws {
                let body = json!({ "permission": inner, "action": "allow" });
                let _ = agent_post(
                    rt,
                    &format!("/v1/workspaces/{}/permissions/grant", ws),
                    &body,
                )
                .await;
                flow_log(
                    &rt.app,
                    "perm_auto_allow",
                    "权限请求已自动放行（审批模式已移除）",
                );
            }
        }
        _ => {}
    }
}

fn format_run_error(err: Option<&Value>) -> String {
    let Some(err) = err else { return String::new() };
    match err {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        Value::Object(_) => {
            let inner = err.get("error").filter(|e| e.is_object()).unwrap_or(err);
            match inner
                .get("message")
                .and_then(|m| m.as_str())
                .filter(|m| !m.is_empty())
            {
                Some(msg) => match inner.get("type").and_then(|t| t.as_str()) {
                    Some(t) if !t.is_empty() => format!("{} ({})", msg, t),
                    _ => msg.to_string(),
                },
                None => err.to_string(),
            }
        }
        other => other.to_string(),
    }
}

async fn send_wx_msg(rt: &Arc<IlinkRuntime>, wx_user: &str, text: &str) -> bool {
    let mut sent = false;
    for attempt in 0..3 {
        match rt.bot.send(wx_user, text).await {
            Ok(()) => {
                sent = true;
                break;
            }
            Err(WeChatBotError::NoContext(uid)) => {
                eprintln!(
                    "[ilink] sendmessage 失败：尚无 {} 的 context_token（需等对方先发一条消息）",
                    short_wx_id(&uid)
                );
                break;
            }
            Err(e) => {
                eprintln!("[ilink] sendmessage 失败: {} (第{}次)", e, attempt + 1);
            }
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    if sent {
        rt.msg_out.fetch_add(1, Ordering::Relaxed);
        emit_activity(&rt.app, "out", wx_user, text);
        flow_log(
            &rt.app,
            "reply_ok",
            &format!("to={} text={}", short_wx_id(wx_user), text),
        );
    } else {
        emit_activity(&rt.app, "err", wx_user, "消息发送失败（已重试）");
        flow_log(
            &rt.app,
            "reply_fail",
            &format!("to={} 发送失败", short_wx_id(wx_user)),
        );
    }
    sent
}

async fn send_wx_text(rt: &Arc<IlinkRuntime>, wx_user: &str, text: &str) {
    let chunks = split_chunks(text, WX_CHUNK_CHARS);
    let total = chunks.len();
    for (i, chunk) in chunks.into_iter().enumerate() {
        if rt.stop.load(Ordering::Relaxed) {
            return;
        }
        let body_text = if total > 1 {
            format!("{}\n({}/{})", chunk, i + 1, total)
        } else {
            chunk
        };
        send_wx_msg(rt, wx_user, &body_text).await;
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
}

fn flow_log(_app: &tauri::AppHandle, stage: &str, detail: &str) {
    if !agent::is_debug_logging_enabled() {
        return;
    }
    eprintln!("[ilink][flow] {} | {}", stage, detail);
    let flat: String = detail.replace('\n', " ↵ ").chars().take(1500).collect();
    let lower = stage.to_lowercase();
    let evt = if lower.contains("inbound") || stage.contains("入站") || stage.contains("收到") {
        Some("ilink.inbound")
    } else if lower.contains("forward") || stage.contains("转发") {
        Some("ilink.forward")
    } else if lower.contains("reply") || stage.contains("回投") {
        Some("ilink.reply")
    } else if lower.contains("error") || lower.contains("fail") || stage.contains("失败") {
        Some("ilink.error")
    } else {
        None
    };
    if let Some(evt) = evt {
        let level = if evt == "ilink.error" {
            crate::common::logging::Level::Error
        } else {
            crate::common::logging::Level::Info
        };
        crate::common::logging::emit(
            level,
            "ilink",
            evt,
            "iLink flow",
            serde_json::json!({
                "stage": stage,
                "message_hash": crate::common::logging::hash_for_log(&flat),
                "bytes": flat.len(),
                "chat_hash": "",
            }),
            serde_json::Value::Null,
            "desktop",
        )
        .ok();
    }
    agent::api_debug_log(|| format!("ilink: [{}] {}", stage, flat));
}

fn downgrade_markdown(text: &str) -> String {
    let mut out: Vec<String> = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") {
            continue;
        }
        let mut l = line.to_string();
        if trimmed.starts_with('#') {
            let title = trimmed.trim_start_matches('#').trim();
            if title.is_empty() {
                continue;
            }
            l = format!("【{}】", title);
        }
        l = l.replace("**", "");
        out.push(l);
    }
    out.join("\n").trim().to_string()
}

fn split_chunks(text: &str, max_chars: usize) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max_chars {
        return vec![text.to_string()];
    }
    let mut chunks = Vec::new();
    let mut start = 0usize;
    while start < chars.len() {
        let end = (start + max_chars).min(chars.len());
        let mut cut = end;
        if end < chars.len() {
            let floor = start + max_chars / 2;
            for i in (floor..end).rev() {
                if chars[i] == '\n' {
                    cut = i + 1;
                    break;
                }
            }
        }
        let seg: String = chars[start..cut].iter().collect();
        let seg = seg.trim().to_string();
        if !seg.is_empty() {
            chunks.push(seg);
        }
        start = cut;
    }
    if chunks.is_empty() {
        chunks.push(String::new());
    }
    chunks
}
