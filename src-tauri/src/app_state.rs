use crate::common::types::{DockerTask, LaunchParams};
use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use sysinfo::System;

#[derive(Clone)]
pub struct ModelLaunchSpec {
    pub model_id: String,
    pub params: LaunchParams,
    pub support_images: bool,
    pub model_filename: Option<String>,
}

pub struct DockerCancel {
    pub token: u64,
    pub flag: Arc<AtomicBool>,
}

pub struct AgentServerSession {
    pub sse_stop: Arc<AtomicBool>,

    pub sse_task: Option<tokio::task::JoinHandle<()>>,

    pub client_id: String,
}

pub struct AppState {
    pub running_process: Mutex<Option<u32>>,
    pub running_model_id: Mutex<Option<String>>,
    pub running_port: Mutex<Option<u16>>,

    pub running_kind: Mutex<Option<String>>,

    pub running_container: Mutex<Option<String>>,

    pub docker_tasks: Mutex<HashMap<String, DockerTask>>,

    pub docker_cancels: Mutex<HashMap<String, DockerCancel>>,

    pub docker_children: Mutex<HashMap<String, u32>>,
    pub downloading_progress: Mutex<HashMap<String, u8>>,
    pub downloading_phase: Mutex<HashMap<String, String>>,
    pub sys: Mutex<System>,

    pub agent_child: Mutex<Option<tokio::process::Child>>,
    pub agent_child_started: Mutex<Option<std::time::Instant>>,
    pub agent_server_boot: Mutex<Option<String>>,
    pub agent_binary_version: Mutex<Option<String>>,

    pub agent_sessions: Mutex<HashMap<String, AgentServerSession>>,

    pub active_workspace_id: Mutex<Option<String>>,

    pub agent_start_lock: tokio::sync::Mutex<()>,

    pub lease_client_id: Mutex<Option<String>>,

    pub lease_heartbeat: Mutex<Option<(Arc<AtomicBool>, tokio::task::JoinHandle<()>)>>,
    pub model_running: Mutex<bool>,
    pub model_supports_images: Mutex<bool>,
    pub model_supports_reasoning: Mutex<bool>,

    pub model_stop_intent: AtomicBool,

    pub last_model_launch: Mutex<Option<ModelLaunchSpec>>,

    pub last_auto_restart: Mutex<Option<std::time::Instant>>,

    pub model_start_lock: Mutex<()>,

    pub app_exiting: AtomicBool,

    pub tray_available: AtomicBool,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            running_process: Mutex::new(None),
            running_model_id: Mutex::new(None),
            running_port: Mutex::new(None),
            running_kind: Mutex::new(None),
            running_container: Mutex::new(None),
            docker_tasks: Mutex::new(HashMap::new()),
            docker_cancels: Mutex::new(HashMap::new()),
            docker_children: Mutex::new(HashMap::new()),
            downloading_progress: Mutex::new(HashMap::new()),
            downloading_phase: Mutex::new(HashMap::new()),
            sys: Mutex::new(System::new_all()),
            agent_child: Mutex::new(None),
            agent_child_started: Mutex::new(None),
            agent_server_boot: Mutex::new(None),
            agent_binary_version: Mutex::new(None),
            agent_sessions: Mutex::new(HashMap::new()),
            active_workspace_id: Mutex::new(None),
            agent_start_lock: tokio::sync::Mutex::new(()),
            lease_client_id: Mutex::new(None),
            lease_heartbeat: Mutex::new(None),
            model_running: Mutex::new(false),
            model_supports_images: Mutex::new(false),
            model_supports_reasoning: Mutex::new(false),
            model_stop_intent: AtomicBool::new(false),
            last_model_launch: Mutex::new(None),
            last_auto_restart: Mutex::new(None),
            model_start_lock: Mutex::new(()),
            app_exiting: AtomicBool::new(false),
            tray_available: AtomicBool::new(false),
        }
    }

    pub fn set_model_running(&self, running: bool) {
        *self.model_running.lock().unwrap_or_else(|e| e.into_inner()) = running;
    }
}
