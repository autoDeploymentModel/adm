package service

import (
	"encoding/json"
	"fmt"

	"admgo/internal/config"
)

type BridgeService struct {
	system      *SystemService
	settings    *SettingsService
	models      *ModelService
	docker      *DockerService
	agent       *AgentService
	ilink       *ILinkService
	skills      *SkillService
	logs        *LogService
	updates     *UpdateService
	attachments *AttachmentService
}

func NewBridgeService(
	system *SystemService,
	settings *SettingsService,
	models *ModelService,
	docker *DockerService,
	agentSvc *AgentService,
	ilink *ILinkService,
	skills *SkillService,
	logs *LogService,
	updates *UpdateService,
	attachments *AttachmentService,
) *BridgeService {
	return &BridgeService{
		system: system, settings: settings, models: models, docker: docker,
		agent: agentSvc, ilink: ilink, skills: skills, logs: logs,
		updates: updates, attachments: attachments,
	}
}

func (b *BridgeService) Invoke(command string, args map[string]any) (any, error) {
	if args == nil {
		args = map[string]any{}
	}
	switch command {
	case "plugin:opener|open_url":
		return nil, b.system.OpenURL(str(args, "url"))
	case "plugin:opener|reveal_item_in_dir":
		return nil, b.system.RevealInDir(str(args, "path"))
	case "plugin:hwinfo|get_cpu_info":
		return b.system.GetHwinfo("cpu")
	case "plugin:hwinfo|get_ram_info":
		return b.system.GetHwinfo("ram")
	case "plugin:hwinfo|get_gpu_info":
		return b.system.GetHwinfo("gpu")
	case "plugin:hwinfo|get_os_info":
		return b.system.GetHwinfo("os")
	case "plugin:dialog|open":
		title := ""
		if opt, ok := args["options"].(map[string]any); ok {
			title, _ = opt["title"].(string)
		}
		return b.system.PickFile(title)
	case "get_system_info":
		return b.system.GetSystemInfo()
	case "get_platform_os":
		return b.system.GetPlatformOS(), nil
	case "get_platform_arch":
		return b.system.GetPlatformArch(), nil
	case "get_app_version":
		return b.system.GetAppVersion(), nil
	case "get_tauri_version":
		return b.system.GetDesktopRuntimeVersion(), nil
	case "get_llamacpp_version":
		return b.system.GetLlamaCppVersion()
	case "check_vc_redist":
		return b.system.CheckVCRedist(), nil
	case "check_llamacpp_runtime":
		return b.system.CheckLlamaCppRuntime(), nil
	case "check_git_repo":
		return b.system.CheckGitRepo(str(args, "path")), nil
	case "is_directory":
		return b.system.IsDirectory(str(args, "path")), nil
	case "pick_workdir_folder":
		return b.system.PickWorkdirFolder()
	case "open_desktop_log_dir":
		return nil, b.logs.OpenDesktopLogDir()
	case "open_server_log_dir":
		return nil, b.logs.OpenServerLogDir()
	case "clear_all_logs":
		return nil, b.logs.ClearAllLogs()

	case "set_debug_logging":
		return nil, b.settings.SetDebugLogging(boolArg(args, "enabled"))
	case "load_settings":
		return b.settings.LoadSettings()
	case "save_settings":
		if args["settings"] == nil {
			return nil, fmt.Errorf("save_settings: missing settings")
		}
		var settings config.Settings
		if err := decode(args["settings"], &settings); err != nil {
			return nil, err
		}
		return b.settings.SaveSettings(settings)

	case "scan_local_models":
		return b.models.ScanLocalModels()
	case "scan_part_files":
		return b.models.ScanPartFiles()
	case "fetch_model_list":
		return b.models.FetchModelList()
	case "get_cached_model_list":
		return b.models.GetCachedModelList()
	case "download_model":
		var mmproj *string
		if v := str(args, "modelMmproj"); v != "" {
			mmproj = &v
		}
		return nil, b.models.DownloadModel(str(args, "modelId"), str(args, "modelUrl"), mmproj, str(args, "modelType"))
	case "start_model":
		if running, id, _ := b.docker.RunningStatus(); running {
			return nil, fmt.Errorf("已有 Docker 模型在运行（%s），请先停止", id)
		}
		var params config.LaunchParams
		if err := decode(args["params"], &params); err != nil {
			return nil, err
		}
		var filename *string
		if v := str(args, "modelFilename"); v != "" {
			filename = &v
		}
		return nil, b.models.StartModel(str(args, "modelId"), params, boolArg(args, "supportImages"), filename)
	case "stop_model":
		return nil, b.models.StopModel()
	case "get_model_status":
		if running, id, port := b.docker.RunningStatus(); running {
			return map[string]any{"running": true, "model_id": id, "pid": nil, "port": port}, nil
		}
		return b.models.GetModelStatus(), nil
	case "get_downloading_models":
		return b.models.GetDownloadingModels(), nil
	case "get_downloading_phases":
		return b.models.GetDownloadingPhases(), nil
	case "delete_local_model":
		return nil, b.models.DeleteLocalModel(str(args, "modelId"))

	case "check_update":
		return b.updates.CheckUpdate()
	case "download_app_update":
		return b.updates.DownloadAppUpdate(str(args, "version"), str(args, "url"))
	case "install_app_update":
		return nil, b.updates.InstallAppUpdate(str(args, "path"))
	case "download_and_extract_llamacpp":
		return nil, b.updates.DownloadAndExtractLlamaCpp(str(args, "url"))
	case "reinstall_llamacpp":
		return nil, b.updates.ReinstallLlamaCpp()

	case "check_adm_agent":
		return b.agent.CheckAdmAgent(), nil
	case "get_adm_agent_version":
		return b.agent.GetAdmAgentVersion()
	case "ensure_agent_server":
		return b.agent.EnsureAgentServer()
	case "stop_agent_server":
		return nil, b.agent.StopAgentServer()
	case "agent_http_request":
		return b.agent.AgentHTTPRequest(str(args, "method"), str(args, "path"), args["body"])
	case "agent_subscribe_events":
		return nil, b.agent.AgentSubscribeEvents(str(args, "workspaceId"), str(args, "clientId"))
	case "create_workspace":
		return b.agent.CreateWorkspace(str(args, "path"), str(args, "clientId"))
	case "switch_workspace":
		return nil, b.agent.SwitchWorkspace(str(args, "workspaceId"))
	case "read_project_memory":
		return b.agent.ReadProjectMemory(str(args, "workspaceId"))
	case "update_project_memory":
		anchors := mapsArg(args, "anchors")
		return nil, b.agent.UpdateProjectMemory(str(args, "workspaceId"), anchors)

	case "add_cloud_provider":
		input := mapArg(args, "input")
		return b.agent.AddCloudProvider(input)
	case "list_cloud_providers":
		return b.agent.ListCloudProviders()
	case "update_cloud_provider":
		input := mapArg(args, "input")
		return b.agent.UpdateCloudProvider(str(args, "key"), input)
	case "delete_cloud_provider":
		return b.agent.DeleteCloudProvider(str(args, "key"))
	case "llmpool_auth_start":
		input := mapArg(args, "input")
		return b.agent.LLMPoolAuthStart(input)
	case "llmpool_auth_status":
		return b.agent.LLMPoolAuthStatus(str(args, "flowId"))
	case "llmpool_auth_cancel":
		return b.agent.LLMPoolAuthCancel(str(args, "flowId"))
	case "llmpool_auth_revoke":
		return b.agent.LLMPoolAuthRevoke()
	case "probe_models_endpoint":
		return b.agent.ProbeModelsEndpoint(str(args, "baseUrl"), str(args, "apiKey"))
	case "list_mcp_servers":
		return b.agent.ListMcpServers()
	case "add_mcp_server":
		input := mapArg(args, "input")
		return b.agent.AddMcpServer(input)
	case "update_mcp_server":
		input := mapArg(args, "input")
		return b.agent.UpdateMcpServer(str(args, "originalName"), input)
	case "delete_mcp_server":
		return b.agent.DeleteMcpServer(str(args, "name"))

	case "read_attachment_file":
		return b.attachments.ReadAttachmentFile(str(args, "path"))
	case "save_attachment_file":
		return b.attachments.SaveAttachmentFile(str(args, "file_name"), str(args, "base64_content"))
	case "read_clipboard_files":
		return b.system.ReadClipboardFiles(), nil
	case "clipboard_read_text":
		return b.system.ClipboardReadText()
	case "clipboard_write_text":
		return nil, b.system.ClipboardWriteText(str(args, "text"))

	case "check_docker_env":
		return b.docker.CheckDockerEnv(), nil
	case "check_docker_image":
		return b.docker.CheckDockerImage(str(args, "image")), nil
	case "get_docker_tasks":
		return b.docker.GetDockerTasks(), nil
	case "prune_docker_containers":
		return b.docker.PruneDockerContainers(), nil
	case "sync_docker_container":
		return b.docker.SyncDockerContainer(str(args, "modelId"), str(args, "modelType")), nil
	case "setup_docker_model":
		return nil, b.docker.SetupDockerModel(str(args, "modelId"), str(args, "image"))
	case "start_docker_model":
		if b.models.IsModelRunning() {
			return nil, fmt.Errorf("已有模型在运行中，请先关闭当前模型")
		}
		return nil, b.docker.StartDockerModel(str(args, "modelId"), str(args, "image"), str(args, "modelType"))
	case "stop_docker_model":
		return nil, b.docker.StopDockerModel()
	case "cancel_docker_task":
		return nil, b.docker.CancelDockerTask(str(args, "modelId"))
	case "delete_docker_image":
		return nil, b.docker.DeleteDockerImage(str(args, "image"))

	case "get_ilink_status":
		return b.ilink.GetILinkStatus(), nil
	case "start_ilink_login":
		return nil, b.ilink.StartILinkLogin()
	case "cancel_ilink_login":
		return nil, b.ilink.CancelILinkLogin()
	case "submit_ilink_verify_code":
		return nil, b.ilink.SubmitILinkVerifyCode(str(args, "code"))
	case "start_ilink_bridge":
		return nil, b.ilink.StartILinkBridge()
	case "stop_ilink_bridge":
		return nil, b.ilink.StopILinkBridge()
	case "unbind_ilink":
		return nil, b.ilink.UnbindILink()
	case "set_ilink_follow":
		return nil, b.ilink.SetILinkFollow(boolArg(args, "enabled"))
	case "set_ilink_current_session":
		return nil, b.ilink.SetILinkCurrentSession(str(args, "sessionId"))

	case "fetch_skill_store":
		return b.skills.FetchSkillStore()
	case "list_installed_skills":
		return b.skills.ListInstalledSkills()
	case "install_skill":
		return b.skills.InstallSkill(str(args, "skillName"), str(args, "skillUrl"), str(args, "target"), boolArg(args, "overwrite"))
	case "install_skill_from_zip":
		return b.skills.InstallSkillFromZip(str(args, "zipPath"), str(args, "target"), boolArg(args, "overwrite"))
	case "uninstall_skill":
		return nil, b.skills.UninstallSkill(str(args, "skillName"), str(args, "target"))
	case "open_skill_dir":
		return nil, b.skills.OpenSkillDir(str(args, "skillName"), str(args, "target"))

	case "agent_debug_log":
		b.logs.DebugLog(str(args, "line"))
		return nil, nil
	case "agent_debug_log_batch":
		entries := mapsArg(args, "entries")
		b.logs.DebugLogBatch(entries)
		return nil, nil
	case "agent_debug_log_flush":
		b.logs.DebugLogFlush()
		return nil, nil
	}
	return nil, fmt.Errorf("unknown command: %s", command)
}

func str(args map[string]any, key string) string {
	if v, ok := args[key].(string); ok {
		return v
	}
	return ""
}

func boolArg(args map[string]any, key string) bool {
	if v, ok := args[key].(bool); ok {
		return v
	}
	return false
}

func mapArg(args map[string]any, key string) map[string]any {
	if v, ok := args[key].(map[string]any); ok {
		return v
	}
	return map[string]any{}
}

func mapsArg(args map[string]any, key string) []map[string]any {
	out := []map[string]any{}
	if raw, ok := args[key].([]any); ok {
		for _, item := range raw {
			if m, ok := item.(map[string]any); ok {
				out = append(out, m)
			}
		}
	}
	return out
}

func decode(v any, out any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, out)
}
