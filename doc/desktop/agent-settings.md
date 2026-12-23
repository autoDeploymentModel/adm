# Agent 设置与云端模型（桌面端）

> 范围：桌面端所有配置项（启动参数、工作目录、主题/语言、Agent 开关、模型/代理、调试日志、决策模式与技能映射）的存储与读写链路。
>
> **2026-12 实施变更（配置全面服务端化）**：桌面配置全部并入全局 `admAgent.json` 的 `desktop` 段，由 admAgent server `ConfigStore` 唯一持有；ADM 与 ADM-Go 共享同一份配置，客户端只读写 `/v1/settings*`，不再读写本地 `config.json`（旧文件仅作首次升级一次性导入只读）。旧 `/v1/config/*` 全部保留并与新端点共用同一 store。规格见 [`config-server-centralization-plan.md`](../plans/config-server-centralization-plan.md)。

## 存储（`admAgent.json.desktop`）

- `desktop.workdirs`、`desktop.launch_params`、`desktop.ui`（`theme` / `language` / `live_reasoning` / `stats_sort` / `decision_modes` / `skills`）、`desktop.debug_logging`、`desktop.migrated_sources`（导入来源 `adm` / `adm-go`，不出现在 GET 响应）。
- 既有顶层字段原位保留并映射进 `GET /v1/settings` 的 `agent.*`：`model`（`SelectedModel`：`provider` / `model` / `reasoning_effort` / `think` / `thinking` / `temperature`）、`agent_vision_model`、`agent_proxy`、`options.bash_allow_all`、`options.auto_lsp`、`options.project_memory_sync`、`browser.enabled`、`browser.headless`；`options.max_summarize_tokens` 只读映射为 `agent.max_summarize_tokens`（供前端模型切换校验目标模型压缩阈值）。
- 缺省值：`ctx_size=25600`、`port=5678`、`host="127.0.0.1"`、`split_mode="layer"`、`main_gpu=0`、`reasoning="auto"`、`theme="vscode"`、`language="zh"`、`stats_sort="tokens"`；`lsp_enabled` 默认 false、`project_memory_sync` 默认 true、`browser.enabled` 默认 false、`browser_headless` 为 nil 视为 true；`workdirs` 缺失/为空返回生效默认 `[{path: home, is_default: true}]`（不写盘）。
- 未知键一律保留；`desktop` 段只认全局 `admAgent.json`（工作区级 `<workdir>/.admAgent/admAgent.json` 的合并不得覆盖它）。`providers.local`（`local_provider` 运行态能力）仍由桌面启动模型后 `PATCH /v1/config/desktop` 推送，不是用户配置。

## API 与副作用

- `GET /v1/settings`：聚合快照（`revision` + `workdirs` + `launch_params` + `ui` + `debug` + `agent`）。
- `PATCH /v1/settings`：字段级合并，显式 `null` 重置默认；未知键 400 `[settings:invalid_field]`；含 `workdirs` 400 `[settings:workdirs_endpoint]`。校验失败整体不落盘；`agent.model` 复用 `UpdateGlobalPreferredModel`（写 `model` / `recent_models`、重载 workspace，并对已初始化 coordinator 的工作区执行 `UpdateAgent` → `UpdateModels` 刷新活模型与工具集；未初始化工作区跳过，待 `/agent/init` 读取新配置）；`vision_model` / `proxy` / 开关复用 `ApplyDesktopPatch` / `ApplyBrowserPatch`；`lsp_enabled` 实际变化时 `LSPStopAll` + `UpdateAgent`；`browser.enabled` 变化重建已初始化工作区工具集。写盘成功但 workspace 重载失败只进 `reload_errors`。
- `/v1/settings/workdirs*`：路径规范化（`Clean` + `EvalSymlinks` best-effort；Windows 大小写不敏感去重）；非空恰有一个 `is_default`；默认项不可直接移除（409 `[settings:workdir_default]`）；新增/设默认前校验存在且为目录（400 `[settings:workdir_missing]` / 404 `[settings:workdir_not_found]`）；validate 移除失效路径。请求体解析失败 400 `[settings:invalid_field]`。服务端不因 workdirs 变化自动创建 workspace。
- `POST /v1/settings/import`：`{source, config}`（`source ∈ adm/adm-go`），`desktop.migrated_sources` 幂等；已有 `desktop.workdirs` 时任何来源都只并集（保留已有默认与顺序，首次导入也不覆盖已通过新 API 添加的目录），为空时才用旧列表；旧 `agent_temperature` 仅接受 `0..1`（越界丢弃，避免违背新版 `SelectedModel` 校验）；第二来源补齐仍为默认值的字段（first wins）；`agent_*` 镜像字段仅在 `admAgent.json` 对应字段缺失/默认时按旧值兜底一次。
- 错误 token：`[settings:invalid_field|invalid_language|invalid_theme|invalid_stats_sort|invalid_decision_modes|invalid_launch_params|workdirs_endpoint|workdir_missing|workdir_not_found|workdir_default|local_only|read_failed|write_failed]`；`agent.*` 校验沿用 `[config:*]`。前端 `views/agent/error.js` 将这些 token 映射为中英文可读提示。
- 调试日志：`desktop.debug_logging` 持久化在服务端；`PATCH` 成功后客户端再调本机执行器 `set_debug_logging(enabled)` 切换 `adm-desktop.jsonl` 级别（本机执行器不写配置）；服务端自身日志级别仍走 `options.debug`，互不影响。
- 主题/语言：首屏用 `localStorage["adm-theme"]` / `adm_lang` 缓存避免闪烁，随后以服务端 `ui.theme` / `ui.language` 为准；首次启动若服务端主题仍默认且缓存非默认 → 一次性 PATCH `ui.theme` 迁移；切换先本地生效+写缓存再 PATCH，失败回滚并提示，下次启动回滚为服务端值。
- 决策模式与技能映射：分别存 `ui.decision_modes`（`sessionId → text/auto/choice/bool/score`）与 `ui.skills`（`realName → {sources, store_name}`）；旧 localStorage 键 `adm_agent_decision_modes_v1` / `skills_installed_*` / `skills_realname_*` 在启动/进入页面时按 sessionId / realName 合并进服务端（服务端已有值优先，只补缺失键），PATCH 成功后删除旧 key，失败保留旧 key 下次重试；共享配置下第二个桌面端不会因服务端非空而丢数据。
- 服务不可用：保留缓存主题语言渲染 + 顶部「Agent 服务不可用，点击重试」横幅；设置页显示错误态；**不得回退读写本地 `config.json`**。

## 模型 / 推理强度 / 云端模型

- 模型选择唯一权威是 `admAgent.json.model`：切换模型/推理强度/采样温度统一 `patchSettings({ agent: { model: { provider, model, reasoning_effort, temperature } } })`（服务端写 `model`、重载 workspace 并刷新已初始化 coordinator，切换即时生效）；删除 `agent_default_provider` / `agent_thinking_enabled` / `agent_model_sync_pending` 与启动「推送 / 采纳」双路径。`reasoning_effort` 的 `none` / `off` 表示关闭思考，其余为 low/medium/high。
- 切换模型前校验目标模型压缩阈值（`views/agent/model.js` 的 `checkModelSwitch` / `guardModelSwitch` / `modelCompactionLimit`）：目标与当前模型不同，且当前会话 `S.contextUsage.used` 超过目标模型阈值（`agent.max_summarize_tokens` 非 0 时取它，否则窗口 ≤64k 用 62%、>64k 用 70%，与 `summarizeLimit` 一致）时，拒绝切换并用 `showWarning` 提示当前用量、目标模型与阈值；不写 `agent.model`、不改变 UI 选中项与上下文用量上限，并记录 `ui.MODEL.switch_rejected`。同模型切换（如仅改推理强度）不拦；窗口未知（≤0）不拦；新建会话或切到阈值更高的模型即可正常切换。云端模型页删除当前激活 provider 前复用 `checkModelSwitch` 校验切回本地后的阈值，删除后由 `deactivateIfActive` 切回；`doDelete` 必须检查 `deactivateIfActive` 的返回值，守卫拒绝（删除 invoke 期间用量越界）或 `patchSettings` 失败时不得提示「已删除云端模型」并保留失败提示。修改激活 provider 仅当 `model_id` 变化或目标压缩阈值低于当前阈值时才校验（`force=true`），同模型且阈值未缩小（如只改名称 / API Key / base_url）放行。`session.js` 的本地估算已计入 `reasoning` 部件（`p.data.thinking`），避免重启后漏算思考上下文。
- 多模态模型（图片识别）读写 `/v1/settings` 的 `agent.vision_model`（`"provider/model"`，默认 `admAgent/adm-models`；旧 `admAgent/admImage-model` 归一化）。
- 云端 provider CRUD 仍走桌面命令（写 `admAgent.json` 顶层 `providers` 并热同步 `/v1/config/*`，`can_reason` 恒 true）；删除/修改当前激活 provider 时用 `patchSettings({agent:{model}})` 切回本地或按新 model id 重载。
- 本地模型运行态：`local_provider`（base_url/ctx/supports_images/can_reason）由桌面启动模型后 `PATCH /v1/config/desktop` 推送。

## 仍留桌面（非本方案范围）

- 云端 provider 管理命令、模型启动/下载、llama.cpp、Docker 模型、iLink 凭据/状态（`ilink_state.json` / `wechatbot_credentials.json`）、模型列表缓存、自更新跳过版本 `adm_skip_update_version`。
- LSP 托管运行时开关（`options.lsp_managed_runtime` / `lsp_runtime_preference` / `lsp_install_dir`）仍在 `admAgent.json`，无桌面 UI，改完重启服务端生效。

> 历史背景：旧实现把上述设置写入桌面 `config.json`（Rust `Settings` / Go `Settings`），再通过 `save_settings` 镜像 `PATCH /v1/config/desktop|browser` 并在启动 `apply_startup_desktop_config` / `applyStartupConfig` 补推；该链路已在 P3 删除，不再存在。
