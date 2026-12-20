mod app_state;
mod common;
mod pages;

use app_state::AppState;
use pages::{agent, index, model_list, docker_model, settings, ilink, skills};

use tauri::Manager;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

/// 显示主窗口并带到前台（跨平台）。
///
/// macOS 关键点：`set_skip_taskbar(true)` 在 macOS 上会切换到 `Accessory` 激活策略
/// （隐藏 Dock 图标），之后单纯 `show()` + `set_focus()` 无法把窗口带到前台。
/// 因此 macOS 上需要先显式恢复 `Regular` 激活策略，再 `show` + `set_focus`。
fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        #[cfg(target_os = "macos")]
        {
            // macOS：先恢复 Regular 策略（Dock 图标 + 菜单栏），再显示窗口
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

/// 清理所有子进程（模型 / Agent / admAgent）。
/// 从原 `on_window_event(CloseRequested)` 提取，供托盘"退出"、正常关闭与
/// 应用自升级（拉起安装包后退出）复用。
pub(crate) fn cleanup_processes(app: &tauri::AppHandle) {
    let state = app.state::<AppState>();

    // 与 start_model_inner 互斥后再置退出标志：否则启动流程可能刚在同一把锁内
    // 检查完 app_exiting、尚未 spawn/写入 running_process，退出清理就结束了，
    // 新拉起的 llama-server 会变成孤儿。先拿锁能保证「检查→spawn」要么完整发生在
    // 退出之前（随后被下面的强杀清理），要么看到标志直接放弃。
    let _start_guard = state
        .model_start_lock
        .lock()
        .unwrap_or_else(|e| e.into_inner());

    // 退出守卫：崩溃自动重启线程可能正在 2s 延迟中，必须让它在拉起新引擎前
    // 看到退出标志，否则 cleanup 之后 spawn 的 llama-server 会成为孤儿进程
    state
        .app_exiting
        .store(true, std::sync::atomic::Ordering::SeqCst);

    // 强杀记录中的模型进程（整棵进程树）
    let pid_opt = state.running_process.lock().ok().and_then(|l| *l);
    if let Some(pid) = pid_opt {
        // 标记为主动停止：退出时的强杀不该被监控线程当成「启动异常」弹出提示
        state
            .model_stop_intent
            .store(true, std::sync::atomic::Ordering::SeqCst);
        crate::common::utils::platform::kill_process_tree(pid);
    }
    // 兜底：按进程名清理任何残留的 llama-server 子进程
    #[cfg(target_os = "windows")]
    {
        crate::common::utils::platform::kill_process_by_name("llama-server.exe");
    }
    #[cfg(not(target_os = "windows"))]
    {
        crate::common::utils::platform::kill_process_by_name("llama-server");
    }

    // 关闭 Agent 会话（只杀本进程拉起的 admAgent server 子进程；复用的共享
    // server 不杀，由服务端在最后一个工作区被 teardown 时自行退出）。
    // iLink Bridge 用自己的 client_id 直连 SSE（不在 agent_sessions 里），退出时一并注销。
    let bridge_client_ids: Vec<String> = ilink::active_client_id(app).into_iter().collect();
    agent::kill_agent_session(&state, &bridge_client_ids);

    // 停止 docker 部署的模型容器（图片生成 / 语音合成；强杀进程时不会执行，改由启动时对账恢复）
    crate::pages::docker_model::cleanup_on_exit(&state);
    common::logging::emit(common::logging::Level::Info, "desktop.app", "desktop.app.exit", "Desktop application exiting", serde_json::json!({"version":env!("CARGO_PKG_VERSION"),"os":std::env::consts::OS}), serde_json::Value::Null, "desktop").ok();
    let _ = common::logging::flush();
}


#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // 单实例：第二个实例启动时，让第一个实例显示窗口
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

            // admAgent.json 备份与损坏恢复：首次启动备份；检测到损坏时弹窗引导从备份恢复
            agent::init_agent_config_recovery(app.handle());

            // ===== 系统托盘 =====
            let show_item = MenuItem::with_id(app, "show", "显示窗口", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出 ADM", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_item, &quit_item])?;

            // 托盘创建失败不阻断启动：Linux 上缺少 libayatana-appindicator3 或桌面无
            // StatusNotifier 宿主时创建会失败，若直接 `?` 冒泡，应用在精简桌面环境里根本起不来。
            // 结果记入 AppState，关闭窗口的行为随之降级为直接退出（见 on_window_event）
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
                    // Windows 上单击会触发两次 Click（Down + Up），
                    // 仅在鼠标释放（Up）时处理，避免 show→hide 闪一下又消失
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(window) = app.get_webview_window("main") {
                            if window.is_minimized().unwrap_or(false) {
                                // 最小化在任务栏：恢复显示并带到前台
                                show_main_window(app);
                            } else if window.is_visible().unwrap_or(false) {
                                // 隐藏到托盘（macOS 不调 set_skip_taskbar，避免 Accessory 策略）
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
            // 托盘是「退出」的唯一入口（托盘菜单的 quit 是全项目唯一调用 app.exit 的地方），
            // 创建失败必须让关闭窗口的行为退化为直接退出，否则进程会留在后台且界面里无法退出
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

            // iLink 微信 Bot：已绑定且启用时自动恢复桥接（内部等待 admAgent 就绪）
            ilink::auto_start(app.handle().clone());

            // macOS：清理旧版「运行时下载」模式遗留在 app_data_dir 的 admAgent（新版用安装包内置 sidecar）
            #[cfg(target_os = "macos")]
            agent::cleanup_legacy_adm_agent(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                #[cfg(target_os = "macos")]
                {
                    let _api = api; // 标记为未用
                    // macOS：点击关闭一律退出，不最小化到托盘
                    // 注意：不需要 api.prevent_close()，正常退出即可
                    cleanup_processes(window.app_handle());
                }
                #[cfg(not(target_os = "macos"))]
                {
                    // Windows/Linux：托盘可用时拦截关闭、隐藏到托盘（模型继续运行）；
                    // 托盘不可用时隐藏等于把应用藏进后台且无处退出，只能走正常退出流程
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
            // index.rs
            index::get_system_info,
            index::check_update,
            index::check_vc_redist,
            index::check_llamacpp_runtime,
            index::download_and_extract_llamacpp,
            index::reinstall_llamacpp,
            index::download_app_update,
            index::install_app_update,
            // model_list.rs
            model_list::scan_local_models,
            model_list::scan_part_files,
            model_list::fetch_model_list,
            model_list::get_cached_model_list,
            model_list::download_model,
            model_list::start_model,
            model_list::stop_model,
            model_list::get_model_status,
            model_list::is_model_running,
            model_list::delete_local_model,
            model_list::get_downloading_models,
            model_list::get_downloading_phases,
            // docker_model.rs（图片生成模型，docker 部署）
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
            // settings.rs
            settings::save_settings,
            settings::load_settings,
            settings::get_app_version,
            settings::get_tauri_version,
            settings::get_llamacpp_version,
            settings::delete_llamacpp,
            // agent.rs - server mode
            agent::get_platform_os,
            agent::get_platform_arch,
            agent::check_adm_agent,
            agent::get_adm_agent_version,
            agent::get_agent_workdir,
            agent::set_agent_workdir,
            agent::pick_workdir_folder,
            agent::get_workdirs,
            agent::add_workdir,
            agent::remove_workdir,
            agent::set_default_workdir,
            agent::validate_workdirs,
            agent::add_cloud_provider,
            agent::list_cloud_providers,
            agent::update_cloud_provider,
            agent::delete_cloud_provider,
            agent::probe_models_endpoint,
            agent::list_mcp_servers,
            agent::add_mcp_server,
            agent::update_mcp_server,
            agent::delete_mcp_server,
            agent::start_agent_server,
            agent::set_agent_model_sync_pending,
            agent::adopt_agent_model_settings,
            agent::stop_agent_server,
            agent::get_agent_server_status,
            agent::agent_http_request,
            agent::agent_subscribe_events,
            agent::create_workspace,
            agent::switch_workspace,
            agent::agent_debug_log,
            common::logging::agent_debug_log_structured,
            common::logging::agent_debug_log_batch,
            common::logging::agent_debug_log_flush,
            agent::set_debug_logging,
            agent::open_desktop_log_dir,
            agent::open_server_log_dir,
            agent::clear_all_logs,
            agent::export_diagnostics,
            agent::read_attachment_file,
            agent::is_directory,
            agent::check_git_repo,
            agent::save_attachment_file,
            agent::read_clipboard_files,
            agent::clipboard_read_text,
            agent::clipboard_write_text,
            agent::agent_lsp_fix,
            agent::agent_lsp_fix_targets,
            agent::read_project_memory,
            agent::update_project_memory,
            // ilink.rs - 微信 Bot 桥接
            ilink::start_ilink_login,
            ilink::cancel_ilink_login,
            ilink::submit_ilink_verify_code,
            ilink::get_ilink_status,
            ilink::start_ilink_bridge,
            ilink::stop_ilink_bridge,
            ilink::unbind_ilink,
            ilink::set_ilink_follow,
            ilink::set_ilink_current_session,
            // skills.rs - 技能管理
            skills::fetch_skill_store,
            skills::install_skill,
            skills::install_skill_from_zip,
            skills::uninstall_skill,
            skills::list_installed_skills,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    // macOS：Cmd+Q / Dock 菜单退出走 RunEvent::ExitRequested（不是 CloseRequested），
    // 只有在这里才能统一拦截清理子进程，否则 llama-server / admAgent 残留为孤儿
    // （端口被占用、下次启动模型报"端口占用"）。cleanup_processes 幂等，重复调用安全。
    app.run(|app_handle, event| {
        if let tauri::RunEvent::ExitRequested { .. } = event {
            cleanup_processes(app_handle);
        }
    });
}
