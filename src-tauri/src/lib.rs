mod app_state;
mod common;
mod pages;

use app_state::AppState;
use pages::{agent, docker_model, ilink, index, model_list, settings, skills};

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::Manager;

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        #[cfg(target_os = "macos")]
        {
            let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
            let _ = window.show();
            let _ = window.set_focus();
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = window.set_skip_taskbar(false);
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
}

fn claim_exit_cleanup(state: &AppState) -> bool {
    !state
        .app_exiting
        .swap(true, std::sync::atomic::Ordering::SeqCst)
}

pub(crate) fn cleanup_processes(app: &tauri::AppHandle) {
    let state = app.state::<AppState>();
    if !claim_exit_cleanup(&state) {
        return;
    }

    let _start_guard = state
        .model_start_lock
        .lock()
        .unwrap_or_else(|e| e.into_inner());

    let pid_opt = state.running_process.lock().ok().and_then(|l| *l);
    if let Some(pid) = pid_opt {
        state
            .model_stop_intent
            .store(true, std::sync::atomic::Ordering::SeqCst);
        crate::common::utils::platform::kill_process_tree(pid);
    }

    #[cfg(target_os = "windows")]
    {
        crate::common::utils::platform::kill_process_by_name("llama-server.exe");
    }
    #[cfg(not(target_os = "windows"))]
    {
        crate::common::utils::platform::kill_process_by_name("llama-server");
    }

    let mut extra_client_ids: Vec<String> = ilink::active_client_id(app).into_iter().collect();
    if let Some(lease_id) = agent::take_lease_client_id(&state) {
        extra_client_ids.push(lease_id);
    }
    agent::kill_agent_session(&state, &extra_client_ids);

    crate::pages::docker_model::cleanup_on_exit(&state);
    common::logging::emit(
        common::logging::Level::Info,
        "desktop.app",
        "desktop.app.exit",
        "Desktop application exiting",
        serde_json::json!({"version":env!("CARGO_PKG_VERSION"),"os":std::env::consts::OS}),
        serde_json::Value::Null,
        "desktop",
    )
    .ok();
    let _ = common::logging::flush();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {

            show_main_window(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_hwinfo::init())
        .manage(AppState::new())
        .manage(ilink::IlinkManaged::default())
        .setup(|app| {
            common::logging::init().map_err(|e| format!("failed to initialize JSONL logger: {e}"))?;
            common::logging::emit(common::logging::Level::Info, "desktop.app", "desktop.app.start", "Desktop application started", serde_json::json!({"version":env!("CARGO_PKG_VERSION"),"os":std::env::consts::OS,"log_dir":common::logging::path().parent().map(|p| p.display().to_string()).unwrap_or_default(),"writer_health":common::logging::health()}), serde_json::Value::Null, "desktop").ok();
            agent::init_debug_logging(app.handle());




            agent::warm_agent_daemon(app.handle().clone());


            let show_item = MenuItem::with_id(app, "show", "显示窗口", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出 ADM", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_item, &quit_item])?;




            let tray_result = TrayIconBuilder::with_id("main-tray")
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("ADM")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "show" => {
                        show_main_window(app);
                    }
                    "quit" => {
                        cleanup_processes(app);
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {


                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(window) = app.get_webview_window("main") {
                            if window.is_minimized().unwrap_or(false) {

                                show_main_window(app);
                            } else if window.is_visible().unwrap_or(false) {

                                let _ = window.hide();
                                #[cfg(not(target_os = "macos"))]
                                {
                                    let _ = window.set_skip_taskbar(true);
                                }
                            } else {
                                show_main_window(app);
                            }
                        }
                    }
                })
                .build(app);


            let tray_ok = match tray_result {
                Ok(_) => true,
                Err(e) => {
                    eprintln!("[tray] 创建系统托盘失败（关闭窗口将直接退出）: {}", e);
                    false
                }
            };
            app.state::<AppState>()
                .tray_available
                .store(tray_ok, std::sync::atomic::Ordering::Relaxed);


            ilink::auto_start(app.handle().clone());


            #[cfg(target_os = "macos")]
            agent::cleanup_legacy_adm_agent(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                #[cfg(target_os = "macos")]
                {
                    let _api = api;


                    cleanup_processes(window.app_handle());
                }
                #[cfg(not(target_os = "macos"))]
                {


                    let tray_ok = window
                        .app_handle()
                        .state::<AppState>()
                        .tray_available
                        .load(std::sync::atomic::Ordering::Relaxed);
                    if tray_ok {
                        api.prevent_close();
                        let _ = window.hide();
                        let _ = window.set_skip_taskbar(true);
                    } else {
                        cleanup_processes(window.app_handle());
                        window.app_handle().exit(0);
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![

            index::get_system_info,
            index::check_update,
            index::check_vc_redist,
            index::check_llamacpp_runtime,
            index::download_and_extract_llamacpp,
            index::reinstall_llamacpp,
            index::download_app_update,
            index::install_app_update,

            model_list::scan_local_models,
            model_list::scan_part_files,
            model_list::fetch_model_list,
            model_list::get_cached_model_list,
            model_list::download_model,
            model_list::start_model,
            model_list::stop_model,
            model_list::get_model_status,
            model_list::delete_local_model,
            model_list::get_downloading_models,
            model_list::get_downloading_phases,

            docker_model::check_docker_env,
            docker_model::check_docker_image,
            docker_model::get_docker_tasks,
            docker_model::prune_docker_containers,
            docker_model::sync_docker_container,
            docker_model::setup_docker_model,
            docker_model::start_docker_model,
            docker_model::stop_docker_model,
            docker_model::cancel_docker_task,
            docker_model::delete_docker_image,

            settings::load_settings,
            settings::save_settings,
            settings::get_app_version,
            settings::get_tauri_version,
            settings::get_llamacpp_version,

            agent::get_platform_os,
            agent::get_platform_arch,
            agent::check_adm_agent,
            agent::get_adm_agent_version,
            agent::pick_workdir_folder,
            agent::add_cloud_provider,
            agent::list_cloud_providers,
            agent::update_cloud_provider,
            agent::delete_cloud_provider,
            agent::llmpool_auth_start,
            agent::llmpool_auth_status,
            agent::llmpool_auth_cancel,
            agent::llmpool_auth_revoke,
            agent::probe_models_endpoint,
            agent::list_mcp_servers,
            agent::add_mcp_server,
            agent::update_mcp_server,
            agent::delete_mcp_server,
            agent::ensure_agent_server,
            agent::stop_agent_server,
            agent::agent_http_request,
            agent::agent_subscribe_events,
            agent::create_workspace,
            agent::switch_workspace,
            agent::agent_debug_log,
            common::logging::agent_debug_log_batch,
            common::logging::agent_debug_log_flush,
            agent::set_debug_logging,
            agent::open_desktop_log_dir,
            agent::open_server_log_dir,
            agent::clear_all_logs,
            agent::read_attachment_file,
            agent::is_directory,
            agent::check_git_repo,
            agent::save_attachment_file,
            agent::read_clipboard_files,
            agent::clipboard_read_text,
            agent::clipboard_write_text,
            agent::read_project_memory,
            agent::update_project_memory,

            ilink::start_ilink_login,
            ilink::cancel_ilink_login,
            ilink::submit_ilink_verify_code,
            ilink::get_ilink_status,
            ilink::start_ilink_bridge,
            ilink::stop_ilink_bridge,
            ilink::unbind_ilink,
            ilink::set_ilink_follow,
            ilink::set_ilink_current_session,

            skills::fetch_skill_store,
            skills::install_skill,
            skills::install_skill_from_zip,
            skills::uninstall_skill,
            skills::open_skill_dir,
            skills::list_installed_skills,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::ExitRequested { .. } = event {
            cleanup_processes(app_handle);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claim_exit_cleanup_runs_only_once() {
        let state = AppState::new();
        assert!(claim_exit_cleanup(&state));
        assert!(!claim_exit_cleanup(&state));
    }
}
