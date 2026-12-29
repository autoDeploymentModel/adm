# Agent 设置与云端模型（桌面端）

> 范围：桌面端配置项（启动参数、主题/语言、工作目录、Agent 开关、模型/代理、调试日志、决策模式与技能映射）的存储与读写链路。
>
> **2026-12 页面分工约定（覆盖早期“配置全面服务端化”对首页 / 设置的部分）**：
> - **Agent / 统计 / 技能管理 / 云端模型** 走 admAgent 服务端 API（`/v1/settings*`、`/v1/stats/overview`、`/v1/config/providers*`）。
> - **首页 / 设置** 走桌面端配置，保存到桌面端 `config.json`（Rust `pages/settings.rs` / Go `SettingsService` 的 `load_settings` / `save_settings`；前端 `src/settings.js` 的 `loadDesktopSettings` / `patchDesktopSettings`）。**例外：设置 → 网络代理** 仍走 admAgent 服务端 API（`PATCH /v1/settings` 的 `agent.proxy`）。
> - 桌面 `config.json` 当前字段：`launch_params`、`theme`、`language`；未知/旧字段原样保留但不作为新链路读写；不保存代理与 Agent 开关。服务端 `admAgent.json.desktop` 仍保留 `workdirs`、`ui`（`live_reasoning` / `stats_sort` / `decision_modes` / `skills`）、`debug_logging`、`agent.*` 映射、`agent_proxy` 及旧版 `launch_params` / `ui.theme` / `ui.language` 兼容字段（桌面新链路不再读写后三者）。
> 规格见 [`config-server-centralization-plan.md`](../plans/config-server-centralization-plan.md)（历史方案；后续变更见该文顶部）。

## 桌面 config.json（首页 / 设置）

- 文件：Rust `config::get_data_dir(Some(&app))` 下的 `config.json`；Go `config.ConfigPath()`。字段与缺省值：`launch_params`（`ctx_size` 缺省 128000，其余未设置项按 llama-server 默认等效：`port=5678`、`host="127.0.0.1"`、`split_mode="layer"`、`main_gpu=0`、`reasoning="auto"`）、`theme`（缺省 `"vscode"`）、`language`（缺省 `"zh"`）。
- 读写：`load_settings` 读取并归一化（`ctx_size<=0` 或缺失 → 128000；`theme` 空 → `vscode`；`language` 非 `zh|en` → `zh`）；`save_settings` 归一化后直接写盘并 `sync_all`（macOS 沙箱下不依赖 rename）；未知/旧字段原样保留，避免覆盖历史 `config.json` 的其它键。前端 `loadDesktopSettings` 做内存缓存与并发去重，`patchDesktopSettings` 串行执行“读最新 → 合并 → 写回”。
- 使用方：设置页保存模型启动参数（含 128K 下拉）、主题、语言；首页 `model_list.js` 启动本地模型前强制读取 `launch_params`；Agent 页与云端模型页通过 `toAgentSettingsView(serverSnapshot, desktopSettings)` 取桌面 `launch_params` 做本地上下文门禁；Tauri `build_local_provider_payload` 直接从 `config.json` 读取 `ctx_size` / `port`，启动模型后仍以 `PATCH /v1/config/desktop` 推送 `local_provider` 运行态。
- 网络代理例外：`views/settings.js` 的代理面板仍 `patchSettings({ agent: { proxy } })` 并 `GET /v1/settings` 回填，不进 `config.json`。
- 旧配置导入：桌面启动仍可向服务端 `POST /v1/settings/import` 迁移旧 `agent_*` / 工作目录字段（幂等）；该导入不替代 `config.json` 的 `launch_params` / `theme` / `language` 读写。

## 存储（`admAgent.json.desktop`）

- 服务端 active：`desktop.workdirs`、`desktop.ui`（`live_reasoning` / `stats_sort` / `decision_modes` / `skills`）、`desktop.debug_logging`、`desktop.migrated_sources`（导入来源 `adm` / `adm-go`，不出现在 GET 响应）；`desktop.launch_params`、`ui.theme`、`ui.language` 仅保留给旧客户端与 `/v1/settings/import` 兼容，桌面首页/设置不再读写。
- 既有顶层字段原位保留并映射进 `GET /v1/settings` 的 `agent.*`：`model`（`SelectedModel`：`provider` / `model` / `reasoning_effort` / `think` / `thinking` / `temperature`）、`agent_vision_model`、`agent_proxy`、`options.bash_allow_all`、`options.auto_lsp`、`options.project_memory_sync`、`browser.enabled`、`browser.headless`；`options.max_summarize_tokens` 只读映射为 `agent.max_summarize_tokens`（供前端模型切换校验目标模型压缩阈值）。
- 服务端缺省值：`ctx_size=128000`、`port=5678`、`host="127.0.0.1"`、`split_mode="layer"`、`main_gpu=0`、`reasoning="auto"`、`theme="vscode"`、`language="zh"`、`stats_sort="tokens"`；`lsp_enabled` 默认 false、`project_memory_sync` 默认 true、`browser.enabled` 默认 false、`browser_headless` 为 nil 视为 true；`workdirs` 缺失/为空返回生效默认 `[{path: home, is_default: true}]`（不写盘）。
- 未知键一律保留；`desktop` 段只认全局 `admAgent.json`（工作区级 `<workdir>/.admAgent/admAgent.json` 的合并不得覆盖它）。`providers.local`（`local_provider` 运行态能力）仍由桌面启动模型后 `PATCH /v1/config/desktop` 推送，不是用户配置。

## API 与副作用

- `GET /v1/settings`：聚合快照（`revision` + `workdirs` + `launch_params` + `ui` + `debug` + `agent`）。
- `PATCH /v1/settings`：字段级合并，显式 `null` 重置默认；未知键 400 `[settings:invalid_field]`；含 `workdirs` 400 `[settings:workdirs_endpoint]`。校验失败整体不落盘；`agent.model` 复用 `UpdateGlobalPreferredModel`（写 `model` / `recent_models`、重载 workspace，并对已初始化 coordinator 的工作区执行 `UpdateAgent` → `UpdateModels` 刷新活模型与工具集；未初始化工作区跳过，待 `/agent/init` 读取新配置）；`vision_model` / `proxy` / 开关复用 `ApplyDesktopPatch` / `ApplyBrowserPatch`；`lsp_enabled` 实际变化时 `LSPStopAll` + `UpdateAgent`；`browser.enabled` 变化重建已初始化工作区工具集。写盘成功但 workspace 重载失败只进 `reload_errors`。
- `/v1/settings/workdirs*`：路径规范化（`Clean` + `EvalSymlinks` best-effort；Windows 大小写不敏感去重）；非空恰有一个 `is_default`；默认项不可直接移除（409 `[settings:workdir_default]`）；新增/设默认前校验存在且为目录（400 `[settings:workdir_missing]` / 404 `[settings:workdir_not_found]`）；validate 移除失效路径。请求体解析失败 400 `[settings:invalid_field]`。服务端不因 workdirs 变化自动创建 workspace。
- `POST /v1/settings/import`：`{source, config}`（`source ∈ adm/adm-go`），`desktop.migrated_sources` 幂等；已有 `desktop.workdirs` 时任何来源都只并集（保留已有默认与顺序，首次导入也不覆盖已通过新 API 添加的目录），为空时才用旧列表；旧 `agent_temperature` 仅接受 `0..1`（越界丢弃，避免违背新版 `SelectedModel` 校验）；第二来源补齐仍为默认值的字段（first wins）；`agent_*` 镜像字段仅在 `admAgent.json` 对应字段缺失/默认时按旧值兜底一次。
- 错误 token：`[settings:invalid_field|invalid_language|invalid_theme|invalid_stats_sort|invalid_decision_modes|invalid_launch_params|workdirs_endpoint|workdir_missing|workdir_not_found|workdir_default|local_only|read_failed|write_failed]`；`agent.*` 校验沿用 `[config:*]`。前端 `views/agent/error.js` 将这些 token 映射为中英文可读提示。
- 调试日志：`desktop.debug_logging` 持久化在服务端；`PATCH` 成功后客户端再调本机执行器 `set_debug_logging(enabled)` 切换 `adm-desktop.jsonl` 级别（本机执行器不写配置）；服务端自身日志级别仍走 `options.debug`，互不影响。
- 主题/语言：首屏用 `localStorage["adm-theme"]` / `adm_lang` 缓存避免闪烁，随后 `bootSettings()` 读桌面 `config.json` 的 `theme` / `language` 并应用；首次启动若配置主题仍默认且缓存非默认 → 一次性 `save_settings` 迁移；切换先本地生效+写缓存再 `patchDesktopSettings`，失败回滚并提示。服务端 `ui.theme` / `ui.language` 不再参与桌面启动与设置页。
- 决策模式与技能映射：分别存 `ui.decision_modes`（`sessionId → text/auto/choice/bool/score`）与 `ui.skills`（`realName → {sources, store_name}`）；旧 localStorage 键 `adm_agent_decision_modes_v1` / `skills_installed_*` / `skills_realname_*` 在启动/进入页面时按 sessionId / realName 合并进服务端（服务端已有值优先，只补缺失键），PATCH 成功后删除旧 key，失败保留旧 key 下次重试；共享配置下第二个桌面端不会因服务端非空而丢数据。
- 服务不可用：首页/设置只依赖本地 `config.json` 与桌面 IPC；启动仍会 `ensureServer()` 探测用于顶部「Agent 服务不可用，点击重试」横幅（失败不阻断首页/设置渲染）；Agent / 统计 / 技能 / 云端模型页各自显示服务端错误态。

## 模型 / 推理强度 / 云端模型

- 模型选择唯一权威是 `admAgent.json.model`：切换模型/推理强度/采样温度统一 `patchSettings({ agent: { model: { provider, model, reasoning_effort, temperature } } })`（服务端写 `model`、重载 workspace 并刷新已初始化 coordinator，切换即时生效）；删除 `agent_default_provider` / `agent_thinking_enabled` / `agent_model_sync_pending` 与启动「推送 / 采纳」双路径。`reasoning_effort` 的 `none` / `off` 表示关闭思考，其余为 low/medium/high。
- 切换模型前校验目标模型压缩阈值（`views/agent/model.js` 的 `checkModelSwitch` / `guardModelSwitch` / `modelCompactionLimit`）：目标与当前模型不同，且当前会话 `S.contextUsage.used` 超过目标模型阈值（`agent.max_summarize_tokens` 非 0 时取它，否则窗口 ≤64k 用 62%、>64k 用 70%，与 `summarizeLimit` 一致）时，拒绝切换并用 `showWarning` 提示当前用量、目标模型与阈值；不写 `agent.model`、不改变 UI 选中项与上下文用量上限，并记录 `ui.model.switch_rejected`。同模型切换（如仅改推理强度）不拦；窗口未知（≤0）不拦；新建会话或切到阈值更高的模型即可正常切换。云端模型页删除当前激活 provider 前复用 `checkModelSwitch` 校验切回本地后的阈值，删除后由 `deactivateIfActive` 切回；`doDelete` 必须检查 `deactivateIfActive` 的返回值，守卫拒绝（删除 invoke 期间用量越界）或 `patchSettings` 失败时不得提示「已删除云端模型」并保留失败提示。修改激活 provider 仅当 `model_id` 变化或目标压缩阈值低于当前阈值时才校验（`force=true`），同模型且阈值未缩小（如只改名称 / API Key / base_url）放行。`session.js` 的本地估算已计入 `reasoning` 部件（`p.data.thinking`），避免重启后漏算思考上下文。
- 多模态模型（图片识别）读写 `/v1/settings` 的 `agent.vision_model`（`"provider/model"` 或 `null`；无默认值，未配置时接口返回空串，前端保存空选择时发送 `null` 清除配置；服务端只接受已配置且 `supports_images=true` 的模型，否则归一化为未配置）。
- llmPool 授权接入（云端模型页底部「添加云端模型」按钮下方的「llmPool 授权接入」按钮，按钮下附提示「llmPool 免费提供国内大模型，会收集用户数据，请谨慎使用」）：地址在桌面端硬编码为 `https://math.kuda520.com`（弹窗不显示地址输入框，固定向服务端提交该 `base_url`；服务端 `base_url` 为空时同样回退该地址，CLI 等其它调用方仍可显式覆盖）。桌面桥接命令 `llmpool_auth_start` / `llmpool_auth_status` / `llmpool_auth_cancel` / `llmpool_auth_revoke` 分别转发 admAgent 服务端 `POST /v1/config/llmpool/authorize`、`GET /v1/config/llmpool/authorize/{flow_id}`、`POST /v1/config/llmpool/authorize/{flow_id}/cancel`、`POST /v1/config/llmpool/revoke`（均仅本地访问）。服务端调用 llmPool 设备授权接口后立即轮询（llmPool 自动授权、无需后台批准），拿到令牌后写入 `providers.llmpool`（`base_url=<root>/v1`、`api_key`、`models` 取自 `/v1/models` 的 `id/context_window/max_output_tokens/supports_images`）并 `ReloadAllWorkspaces`。同一设备已有有效授权时 llmPool 以 409 `already_authorized` 拒绝重复授权，服务端返回提示「该客户端已在 llmPool 授权，如需重新授权请先撤销授权」且不覆盖已有 `providers.llmpool`。已授权后云端模型页隐藏「llmPool 授权接入」入口，llmpool provider 卡片只显示「撤销授权」按钮（不再提供修改/删除/重新授权）；确认后调用 `llmpool_auth_revoke`（当前激活模型为 llmpool 时先过模型切换守卫）：服务端先以当前 `api_key` 调 llmPool `POST /api/auth/revoke`（llmPool 删除该设备令牌记录）：401 视为已撤销并继续清理；404（旧版 llmPool 无此接口）时再调 `/v1/models` 校验令牌，若已失效则视为已撤销并继续清理，若仍有效则返回 502 并提示升级 llmPool 或在 llmPool 管理后台删除授权，保留本地 provider；llmPool 不可达或其它失败返回 502 并保留本地 provider；本地 provider 已不存在时幂等成功。清理成功后删除 `providers.llmpool` 并 `ReloadAllWorkspaces`。弹窗发起授权后约 200–300ms 轮询状态，成功后在同一弹窗切换到独立「授权成功」视图（展示 Provider / Base URL / 可用模型与「完成」按钮），不跳转 llmPool 管理页面、不再展示授权码/链接。后台删除授权：llmPool「授权客户端」页仅保留「删除授权」（`DELETE /api/tokens/{id}`，立即失效并从列表消失，历史聊天记录保留），已移除取消/恢复授权入口。TUI 可用 `admAgent llmpool authorize [--url <root>] [--name <name>]`（`--url` 默认 `https://math.kuda520.com`）。原内置 `admAgent/auto-model` 远程池 provider 已移除（不再远程拉取模型列表）。
- 云端 provider CRUD 仍走桌面命令（写 `admAgent.json` 顶层 `providers` 并热同步 `/v1/config/*`，`can_reason` 恒 true）；删除/修改当前激活 provider 时用 `patchSettings({agent:{model}})` 切回本地或按新 model id 重载。
- 云端模型弹窗「模型ID」候选列表用自绘浮层 `#cloud-modelid-menu`（`views/cloud_models.js`），不用原生 `<datalist>`：WebView2 的原生 datalist 气泡跟随系统主题，深色界面下仍显示白底；自绘列表取 `--c-raise` / `--c-border` / `--c-text` 等主题变量，候选来自 `probe_models_endpoint`（缓存在 `state.modelOptions`），支持输入过滤、方向键 / Enter / Esc、点击外部或滚动关闭；重新拉取前先清空旧候选。
- 本地模型运行态：`local_provider`（base_url/ctx/supports_images/can_reason）由桌面启动模型后 `PATCH /v1/config/desktop` 推送。
- 最低上下文 128K：桌面端 `views/agent/utils.js` 的 `MIN_CONTEXT_WINDOW=128000` 是唯一门槛（服务端缺省 `SettingsDefaultCtxSize`、Tauri `DEFAULT_CONTEXT_WINDOW` 同为 128000）。设置页「模型启动参数」的上下文大小是固定下拉（128K 默认 / 256K / 512K / 1M）；历史非预设值（如 60K）只能作为带 `data-legacy` 的当前项显示，任何保存都会被 `getParamsFromForm` 归一化为 128K。进入 Agent / 切工作区 / 切模型 / `refreshAgentInfo` 刷新 `S.contextUsage.max` 后，`ui.js` 的 `activeContextWindow` 对本地模型取 `min(contextUsage.max, launch_params.ctx_size)`、云端模型取 `contextUsage.max`；`contextTooLowMessage` 在其 >0 且 <128000 时返回提示，`updateContextUsage` 调 `updateContextGate` 显示输入框上方常驻横幅 `#agent-ctx-warning`（文案开头「上下文设置过低，无法正常使用」），`updateSendButton` 禁用发送，`send.js` 的 `sendText` 再兜底返回 `context_too_low`；窗口未知（0）不拦。本地模型改设置后必须重启模型（重新推送 `local_provider.ctx_size`）横幅才会消失。

## 仍留桌面（非本方案范围）

- 云端 provider 管理命令、模型启动/下载、llama.cpp、Docker 模型、iLink 凭据/状态（`ilink_state.json` / `wechatbot_credentials.json`）、模型列表缓存、自更新跳过版本 `adm_skip_update_version`。
- LSP 托管运行时开关（`options.lsp_managed_runtime` / `lsp_runtime_preference` / `lsp_install_dir`）仍在 `admAgent.json`，无桌面 UI，改完重启服务端生效。

> 历史背景：2026-12-21 曾把桌面配置全部并入 `admAgent.json.desktop` 并删除本地 `config.json` 读写；后续按页面分工恢复桌面 `config.json` 承载首页 / 设置（`launch_params` / `theme` / `language`），服务端仍承载 Agent / 统计 / 技能 / 云端模型与代理。旧 `save_settings` 镜像 `PATCH /v1/config/desktop|browser` 的同步逻辑不再恢复。
