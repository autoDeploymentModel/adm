# 配置全面服务端化实施规格（面向 AI 开发）

> **后续变更（2026-12，页面分工）**：首页 / 设置的 `launch_params`、`theme`、`language` 已回到桌面端 `config.json`（`load_settings` / `save_settings`），网络代理仍走服务端 `/v1/settings`；Agent / 统计 / 技能管理 / 云端模型继续走服务端 API。现行约定见 [`doc/desktop/agent-settings.md`](../desktop/agent-settings.md) 与 [`doc/desktop/frontend-architecture.md`](../desktop/frontend-architecture.md)。
>
> **状态：已落地（P0–P3，2026-12-21）**（2026-12-20 审核定稿；原 8 项待审核问答已并入 §2 决策）。现行行为见 [`doc/desktop/agent-settings.md`](../desktop/agent-settings.md)、[`doc/server/server-api.md`](../server/server-api.md) 与 [`doc/desktop/frontend-architecture.md`](../desktop/frontend-architecture.md)；本文件保留为实施规格与决策记录。
>
> **范围**：`admAgent/`（Go 服务端）、`adm`（`src/` + `src-tauri/`）、`adm-go/`（Go 桌面端）；TUI 不改。
>
> **前提**：服务端与桌面**同机**（本地 Unix socket / Windows named pipe）；`workdirs` / `launch_params` 带本机路径与硬件语义，未来服务端远程化需按客户端拆命名空间。
>
> **硬边界**：只做 admAgent 配置服务化；模型启动/下载、llama.cpp、Docker、iLink（含凭据）、自更新仍由桌面执行。本文中的字段名、端点、错误 token、默认值均为契约，实现必须逐字一致。

## 1. 目标与现状

### 1.1 目标

- 所有配置（桌面 + WebView）并入全局 `admAgent.json`，由服务端 `ConfigStore` 唯一持有；桌面客户端只做 UI 与本机执行器，不再持有业务配置。
- 统一 `/v1/settings` API（读 = 聚合快照，写 = 字段级 PATCH）；工作目录走专用 `/v1/settings/workdirs*`。
- ADM 与 ADM-Go 共享同一份配置（主题 / 语言 / 工作目录 / 启动参数 / 开关等），任一端修改另一端生效。
- 服务端随桌面常驻（客户端租约），设置 / 模型 / 统计等页面不再依赖进入 Agent 页。
- 旧桌面 `config.json` 一次性迁移进 `admAgent.json`（幂等、可降级）；旧 IPC 经转发垫片分批迁移后删除。

### 1.2 非目标

- 不上收模型启动/下载、llama.cpp 安装管理、Docker 模型、iLink Bot 运行与凭据、自更新（**无 P4**）。
- 不安装系统服务（launchd / Windows Service）。
- 不改 TUI；不加 `admAgent settings` CLI（TUI 后续整体移除）。
- 不新建 `settings.json`、不建 `internal/settings` 包、不新增第三方依赖。

### 1.3 现状（为什么要改）

- **存储分散**：全局 `admAgent.json`（Win `%LOCALAPPDATA%\admAgent\admAgent.json`；macOS/Linux `~/.config/admAgent/admAgent.json`，`ADMAGENT_GLOBAL_DATA`）、工作区 `<workdir>/.admAgent/admAgent.json`、桌面 `config.json`（ADM 数据目录；ADM-Go `config.DataDir()`）、WebView `localStorage`。
- **双份权威**：`agent_vision_model` / `agent_proxy` / `agent_allow_all_tools` / `agent_lsp_enabled` / `agent_project_memory_sync` / `agent_browser_enabled` / `agent_browser_headless` 同时存于 `config.json` 与 `admAgent.json`，靠 `save_settings` 镜像到 `/v1/config/desktop`、`/v1/config/browser` + 启动时 `apply_startup_desktop_config` / `applyStartupConfig` 补推；服务未运行时保存必然分叉。
- **整对象读写脆弱**：`load_settings` / `save_settings` 整份 JSON 读改写，历史上多次丢 `agent_workdirs`（见 `doc/desktop/frontend-architecture.md`、`settings_dialog.js` 逐字段重建）；每加一个设置要同时改 Rust `Settings`、Go `Settings`、前端 `saveSettings`。
- **模型两条线**：桌面存 `agent_default_provider` / `agent_thinking_enabled` / `agent_reasoning_effort` / `agent_temperature` + `agent_model_sync_pending`，服务端存 `model`；启动时 `reconcileAgentModelOnStartup` / `adoptServerModelFromInfo` 判断推送还是采纳。
- **配置不共享**：ADM 与 ADM-Go 各自一份 `config.json`。
- **生命周期不匹配**：server 只在进入 Agent 页时由 `start_agent_server` 拉起；最后 workspace 无客户端持有（`teardown`，`workspaces==0 && pending==0`）时调 `shutdownFn` 退出。
- **桌面多处直读 `config.json`**：Rust `agent.rs`（`load_agent_workdir` / `load_ctx_size` / `load_port` / `init_debug_logging`）、`skills.rs`、`ilink.rs`；Go `manager.go`（`EnsureDefaultWorkdir` / `applyStartupConfig`）、`logging.go`。

### 1.4 角色划分

```text
ADM（Tauri）/ ADM-Go（Wails）：WebView UI + 桌面壳本机执行器（agent_http_request 转发、原生对话框、窗口/托盘、进程/文件、模型运行时、自更新、剪贴板、桌面日志级别切换）
        │ 本地传输（Unix socket / Windows named pipe）
        ▼
admAgent server（常驻；唯一配置写入者）：/v1/settings*（新）+ /v1/config/*（既有）+ /v1/clients/{id}/lease（新）+ /v1/workspaces/*
        └─ ConfigStore → 全局 admAgent.json（既有字段 + 新顶层 desktop 段）
TUI（不改）：直连同一 server，读同一份 admAgent.json
```

## 2. 已决策（实现不得偏离）

| # | 决策 | 结论 / 理由（被否方案） |
| --- | --- | --- |
| D1 配置存放 | 全部并入全局 `admAgent.json`，新增顶层 `desktop` 段；**不新建** `settings.json` | 同一个 `ConfigStore`，复用同一套锁 / 备份 `admAgent.json.bak` / 恢复 `admAgent config check\|restore` / `UpdateGlobalRaw` 原始 JSON 事务 / revision / autoReload；旧 `/v1/config/*` 与旧桌面写路径均为原始 map 补丁，不认识的 `desktop` 段原样保留。被否：独立 `settings.json`（两套 store / 锁 / 备份 / revision） |
| D2 容器键名 | 顶层只加一个 `desktop` 对象，不散落顶层 | 避免与 `options` / `browser` / `model` / `lsp` / `mcp` / `tools` / `hooks` / `permissions` 及 `options.debug` 冲突；不叫顶层 `workdirs`，避开已废弃并由 `removeLegacyWorkDirectories` 清理的 `options.work_directories`；schema 只多一个对象定义 |
| D3 schema | `config.Config` 新增 `Desktop *DesktopSettings`，重新生成 `schema.json` 并过 `TestSchema` | `schema.json` 为生成物，勿手改（见验证矩阵） |
| D4 新旧 API | `/v1/settings` 为 facade，`/v1/config/*` **全部保留** | facade 复用 `ApplyDesktopPatch` / `ApplyBrowserPatch` / `UpdateGlobalPreferredModel` 与现有 reload 逻辑，不产生第二套规则。被否：推倒重写 `/v1/config/*` |
| D5 共享范围 | ADM 与 ADM-Go 共用一份 `admAgent.json` 配置（主题 / 语言 / 工作目录 / 启动参数 / 开关 / 决策模式 / 技能映射） | 不设 per-client 命名空间 |
| D6 工作目录 | 服务端持有并保证不变量：默认项唯一且不可直接删、空列表生效默认 `[home]`、路径必须存在且为目录、规范化去重；两端先后导入 workdirs 取并集、其余 first wins | 见 §4.4、§7.2 |
| D7 模型选择 | 收敛到既有 `admAgent.json.model`（`SelectedModel`）为唯一权威；删除桌面副本、`agent_model_sync_pending` 及启动「推送 / 采纳」双路径 | `PUT /v1/config/model` 同逻辑；`agent.model.reasoning_effort` 兼容 `"none"` / `"off"` 表示关闭思考，不设 `agent_thinking_enabled` |
| D8 UI 偏好与更新 | `adm_agent_decision_modes_v1` → `desktop.ui.decision_modes`；`skills_installed_*` / `skills_realname_*` → `desktop.ui.skills`（前端一次性迁移后删旧 key）；`adm_skip_update_version` 与自更新方式不变，留客户端 | 体量小、跨端一致、随 `admAgent.json` 一起备份恢复 |
| D9 生命周期 | 桌面拉起 + 客户端租约常驻；不装系统服务 | 避免安装器 / 权限 / 自升级 / 卸载复杂度；被否：安装常驻系统服务 |
| D10 客户端范围 | 桌面壳保留传输桥 + 本机执行器 | WebView 无法直连 socket / pipe；原生对话框、剪贴板、进程与文件、模型启动/下载、llama.cpp、Docker、iLink 审核确认由宿主执行。被否：客户端只剩纯 WebView |
| D11 TUI | 不改动：不管理工作目录、不新增语义；旧端点继续保留供其使用 | TUI 后续整体移除；不加 `admAgent settings` CLI |
| D12 降级 | 服务端不可用时页面显示错误态 + 「Agent 服务不可用」横幅重试；**不得回退读写本地 `config.json`** | `localStorage` 仅保留 `adm-theme` / `adm_lang` 首屏缓存 + `adm_skip_update_version` |
| D13 顺序 | 先本方案 P0–P1，再做 `doc/plans/agent-stats-page-plan.md` | 统计页工作目录取 `/v1/settings/workdirs`，聚合放服务端 `GET /v1/stats/overview` |

## 3. 存储模型（全局 `admAgent.json`）

### 3.1 新增顶层段 `desktop`

```json
{
  "...": "既有顶层字段 model / providers / options / agent_proxy / agent_vision_model / browser 等不变",
  "desktop": {
    "workdirs": [
      { "path": "F:\\trae\\adm", "is_default": true },
      { "path": "F:\\program\\football", "is_default": false }
    ],
    "launch_params": {
      "ctx_size": 25600, "port": 5678, "host": "127.0.0.1", "multi_gpu": false,
      "split_mode": "layer", "tensor_split": "", "main_gpu": 0, "device": "",
      "exclude_integrated": false, "reasoning": "auto", "temperature": null
    },
    "ui": {
      "theme": "vscode", "language": "zh", "live_reasoning": false,
      "stats_sort": "tokens", "decision_modes": {}, "skills": {}
    },
    "debug_logging": false,
    "migrated_sources": ["adm"]
  }
}
```

`desktop.migrated_sources` 由导入内部维护（`adm` / `adm-go`），不出现在 `GET /v1/settings` 快照。

### 3.2 `GET /v1/settings` 字段 → 存储 → 默认值

| API 字段 | 存储位置（`admAgent.json`） | 默认值 / 说明 |
| --- | --- | --- |
| `revision` | `ConfigStore.Revision()` | 每次写盘 +1；`changed=false` 不写盘不加 |
| `workdirs` | `desktop.workdirs` | 缺失/为空返回生效默认 `[{path: os.UserHomeDir(), is_default: true}]`（不写盘）；非空时恰有一项 `is_default=true` |
| `launch_params` | `desktop.launch_params` | `ctx_size=25600`、`port=5678`、`host="127.0.0.1"`、`split_mode="layer"`、`main_gpu=0`，其余空/false；未知键不返回 |
| `ui.theme` | `desktop.ui.theme` | `"vscode"` |
| `ui.language` | `desktop.ui.language` | `"zh"`（`zh` / `en`） |
| `ui.live_reasoning` | `desktop.ui.live_reasoning` | `false` |
| `ui.stats_sort` | `desktop.ui.stats_sort` | `"tokens"` |
| `ui.decision_modes` | `desktop.ui.decision_modes` | `sessionId → mode`，值限 `text` / `auto` / `choice` / `bool` / `score`；替代 `adm_agent_decision_modes_v1` |
| `ui.skills` | `desktop.ui.skills` | `{ "<realName>": { "sources": ["global","project"], "store_name": "..." } }`；替代 `skills_installed_*` / `skills_realname_*` |
| `debug.logging` | `desktop.debug_logging` | `false`（桌面日志 `adm-desktop.jsonl`；服务端自身日志走既有 `options.debug`，互不影响） |
| `agent.model` | `model`（既有） | `SelectedModel`：`provider` / `model` / `reasoning_effort` / `think` / `thinking` / `temperature`；缺省为空对象或 `null` |
| `agent.vision_model` | `agent_vision_model`（既有） | 归一化 `"provider/model"`，默认 `admAgent/adm-models`；写入接受同格式字符串或 `{provider, model}` |
| `agent.proxy` | `agent_proxy`（既有） | `ReadDesktopConfig().AgentProxy` |
| `agent.allow_all_tools` / `lsp_enabled` / `project_memory_sync` | `options.bash_allow_all` / `options.auto_lsp` / `options.project_memory_sync`（既有） | `lsp_enabled` / `project_memory_sync` 默认 true |
| `agent.browser_enabled` / `browser_headless` | `browser.enabled` / `browser.headless`（既有） | `enabled` 默认 false；`headless` 为 nil 视为 true |

- `agent.model.reasoning_effort` 兼容 `"none"` / `"off"` 表示关闭思考（`SelectedModel` 现有语义）；前端「关闭 / low / medium / high」下拉按现有 `reasoningSettingValue` 规则映射，不单独存 `agent_thinking_enabled`。
- 不在本方案范围：`providers` / `mcp` / `lsp` 自定义 / `hooks` / loop 阈值 / 工作区覆盖（继续走 `/v1/config/*`、`/v1/workspaces/{id}/config/*`）；`providers.local`（`local_provider` 运行态能力：base_url / ctx / `supports_images` / `can_reason`，由桌面 `start_model` 后 `PATCH /v1/config/desktop` 推送，不是用户配置）；iLink 行为配置 + 凭据（留桌面 `ilink_state.json` / `wechatbot_credentials.json`，设备级 secret）；原生 / OS 状态（窗口、托盘、自更新安装包、单实例、`adm_skip_update_version`、`model_list_cache.json`）；全局 `projects.json`（CLI/TUI 的 `projects.Register` 登记，与桌面工作目录无关，服务端创建工作区不写它）。

### 3.3 写入与合并规则

- 缺失字段取生效默认（`GET` 无写盘副作用；首次写时按需落盘）。
- 所有写入经 `ConfigStore.UpdateGlobalRaw` 原始 JSON map：未知键（`desktop` 内或顶层）一律保留。
- 写盘沿用 `lockConfig(ScopeGlobal)` → 备份 `admAgent.json.bak` → 原子写 → `autoReload`；损坏恢复由既有 `admAgent config check|restore` 与桌面 `init_agent_config_recovery` 覆盖（`desktop` 随整份文件备份/恢复，无需新机制）。
- `desktop` 段只认全局 `admAgent.json`：`config.Load` 的工作区级合并不得用 `<workdir>/.admAgent/admAgent.json` 覆盖 `desktop`（合并层显式排除）；`removeLegacyWorkDirectories` 继续清理旧 `options.work_directories`，与 `desktop.workdirs` 是不同键、互不影响。
- 唯一权威原则：一个字段只有一个权威存储；`/v1/settings` 只是聚合读视图 + 写路由，不复制数据；旧 `/v1/config/*` 与新 `/v1/settings` 写同一个 store，行为等价。

## 4. API 规格

### 4.1 通用规则

- **仅本地访问**：复用 `requireLocalConfigRequest`（本地 socket/pipe 允许；TCP 仅 loopback，否则 `403 [settings:local_only]`）。
- **无凭据**：不返回 iLink 凭据与 provider `api_key`（provider 管理继续走 `/v1/config/providers/*`）。
- **错误体**：`{"message": "[settings:xxx] 说明"}`；错误码见 4.7；`agent.*` 字段校验错误沿用既有 `[config:*]` 错误码。
- **写响应**：`{ "revision": 42, "changed": true, "reload_errors": [] }`（PATCH）；`revision` 即 `ConfigStore.Revision()`（与 `GET /v1/config/desktop` 等既有接口同一 revision）；`reload_errors` 仅在写盘成功但 workspace 重载失败时非空。
- **并发**：字段级 last-write-wins（每次写都在 `UpdateGlobalRaw` 锁内基于最新文件内容合并）；`revision` 用于缓存失效 / 变更判定，不做乐观锁（需要时 P2 再加 `If-Match`）。

### 4.2 `GET /v1/settings`

响应 `200 OK`（示例值仅示意）：

```json
{
  "revision": 42,
  "workdirs": [
    { "path": "F:\\trae\\adm", "is_default": true },
    { "path": "F:\\program\\football", "is_default": false }
  ],
  "launch_params": {
    "ctx_size": 25600, "port": 5678, "host": "127.0.0.1", "multi_gpu": false,
    "split_mode": "layer", "tensor_split": "", "main_gpu": 0, "device": "",
    "exclude_integrated": false, "reasoning": "auto", "temperature": null
  },
  "ui": {
    "theme": "vscode", "language": "zh", "live_reasoning": false,
    "stats_sort": "tokens", "decision_modes": {}, "skills": {}
  },
  "debug": { "logging": false },
  "agent": {
    "model": {
      "provider": "deepseekv41flash", "model": "deepseek-v4.1-flash",
      "reasoning_effort": "medium", "temperature": null
    },
    "vision_model": "admAgent/adm-models",
    "proxy": { "enabled": false, "url": "" },
    "allow_all_tools": false, "lsp_enabled": true, "project_memory_sync": true,
    "browser_enabled": false, "browser_headless": true
  }
}
```

字段语义与默认值见 3.2。每次调用现读 `ConfigStore`（`Config()` + `ReadDesktopConfig()` / `ReadBrowserConfig()`），保证与 `PUT /v1/config/*` 直接写入的结果一致。

### 4.3 `PATCH /v1/settings`

- **请求体**：与 GET 同构的部分字段；嵌套对象按 key 合并（不是整对象替换）；显式 `null` 重置该字段为默认值；**未知 key → `400 [settings:invalid_field]`**；请求体包含 `workdirs` → `400 [settings:workdirs_endpoint]`（走 4.4）。
- **示例**：

```json
{
  "launch_params": { "ctx_size": 32768, "multi_gpu": true, "split_mode": "row" },
  "ui": { "theme": "dracula", "language": "en" },
  "agent": {
    "allow_all_tools": true,
    "model": { "provider": "local", "model": "localModel", "reasoning_effort": "high", "temperature": 0.6 }
  }
}
```

- **响应**：`{ "revision": 43, "changed": true, "reload_errors": [] }`；值未变化时 `changed=false` 且不写盘、revision 不变。
- **字段校验与副作用**（存储位置见 3.2）：

| 字段 | 校验 | 生效 / 副作用 |
| --- | --- | --- |
| `launch_params.ctx_size` | 整数 `1..1048576` | 无（下次启动本地模型生效） |
| `launch_params.port` | 整数 `1..65535`（UI 已固定 5678，仅兼容保留） | 无 |
| `launch_params.host` | 非空字符串 | 无 |
| `launch_params.split_mode` | `""` / `none` / `layer` / `row` / `tensor` | 无 |
| `launch_params.tensor_split` | 空串或逗号分隔的非负数列表 | 无 |
| `launch_params.main_gpu` | 整数 `>= 0` | 无 |
| `launch_params.reasoning` | `auto` / `on` / `off` | 无 |
| `launch_params.temperature` | `null` 或 `0..2` | 无 |
| `ui.theme` | 非空字符串 ≤ 32 字符（前端对未知主题回退默认） | 无 |
| `ui.language` | `zh` / `en` | 无 |
| `ui.live_reasoning` | 布尔 | 无 |
| `ui.stats_sort` | `tokens` / `rounds` / `steps` / `tool_calls` / `active_seconds` / `last_active` / `name` | 无 |
| `ui.decision_modes` | 对象，值限 `text` / `auto` / `choice` / `bool` / `score` | 无 |
| `ui.skills` | 对象（`{realName: {sources, store_name}}`） | 无 |
| `debug.logging` | 布尔 | 服务端不改自身日志级别；客户端 UI 成功后调本机执行器 `set_debug_logging` 切换 `adm-desktop.jsonl` 级别 |
| `agent.model` | `SelectedModel` 现有校验（provider/model 必填等） | 复用 `UpdateGlobalPreferredModel`：写 `model` / `recent_models` 并重载各 workspace |
| `agent.vision_model` | `{provider, model}` 或 `"provider/model"` 字符串；非法/找不到 model 按现有规则回退内置 `admAgent/adm-models`；非对象/空 provider → 400 | 复用 `ApplyDesktopPatch` + `ReloadAllWorkspaces` |
| `agent.proxy` | 完整对象；`enabled=true` 时 URL 可解析且 scheme ∈ `http/https/socks5/socks5h` | 同上 |
| `agent.allow_all_tools` / `lsp_enabled` / `project_memory_sync` | 布尔 | 复用 `ApplyDesktopPatch`；`lsp_enabled` 实际变化时停止 LSP（`LSPStopAll`）并 `UpdateAgent` |
| `agent.browser_enabled` / `browser_headless` | 布尔 | 复用 `ApplyBrowserPatch`；`enabled` 变化时 `UpdateAgent` |

- **写事务顺序**：① 校验全部字段（含 `desktop` 段与 `agent.*` 对应校验、`agent.model` 的 provider/model 有效性；任一非法 → 400，不落盘）→ ② 若含 `agent.model` 先走 `UpdateGlobalPreferredModel`（失败则整个请求不落盘）→ ③ 在同一个 `ConfigStore.UpdateGlobalRaw` 锁内读最新 `admAgent.json`，写 `desktop` 段与既有顶层 / `options` / `browser` 字段（`agent_vision_model` / `agent_proxy` / `options.*` / `browser.*` 复用既有校验与归一化）→ ④ 无变化返回 `changed=false`（不写盘）→ ⑤ 备份 `admAgent.json.bak` → 原子写 → `autoReload` → `ReloadAllWorkspaces`（必要时 `UpdateAgent` / `LSPStopAll`）→ ⑥ 返回 `revision` 与 `reload_errors`；写盘已成功后的 reload 失败只进 `reload_errors`。

### 4.4 工作目录 API（`/v1/settings/workdirs*`）

存储 `desktop.workdirs`。服务端保证不变量：路径规范化（`Clean` + `EvalSymlinks` best-effort；Windows 大小写不敏感去重）；非空列表恰有一个 `is_default=true`；默认项不可直接移除；新增/设默认前校验路径存在且是目录。

| 方法与路径 | 请求 | 响应 | 说明 / 错误 |
| --- | --- | --- | --- |
| `GET /v1/settings/workdirs` | — | `{revision, workdirs}` | `desktop.workdirs` 缺失/为空返回生效默认 `[{path: homeDir, is_default: true}]`（不写盘） |
| `POST /v1/settings/workdirs` | `{ "path": "D:\\proj", "make_default": false }` | `{revision, changed, workdirs}` | 规范化后去重；已存在 → `changed=false` 返回现有列表；首个目录自动为默认；路径不存在/不是目录 → `400 [settings:workdir_missing]`；`make_default=true` 设为默认；首次写入把生效默认（home）与新增项一并落盘 |
| `POST /v1/settings/workdirs/remove` | `{ "path": "D:\\proj" }` | `{revision, changed, workdirs}` | 移除默认项 → `409 [settings:workdir_default]`（先设默认再删）；不存在 → `404 [settings:workdir_not_found]` |
| `POST /v1/settings/workdirs/default` | `{ "path": "D:\\proj" }` | `{revision, changed, workdirs}` | 不在列表 → `404 [settings:workdir_not_found]` |
| `POST /v1/settings/workdirs/validate` | — | `{revision, removed: ["D:\\gone"], workdirs}` | 移除路径不存在/不是目录的条目；若默认项被移除，第一个剩余项成为默认；无变化不写盘 |

- Agent 页切换目录仍由前端 `POST /v1/workspaces {path, client_id}` 创建 workspace；服务端不因 `workdirs` 变化自动创建 workspace。
- 原桌面交互规则全部保留，只是规则从桌面搬到服务端：默认目录不可删除、首次添加自动设默认、进入 Agent 页时 `validate` 路径失效、新装空列表用用户主目录播种。
- 桌面 `get_agent_workdir` / `get_workdirs` / `add_workdir` / `remove_workdir` / `set_default_workdir` / `validate_workdirs` 由垫片映射为这些端点（P1），前端 P2 直接调用。

### 4.5 `POST /v1/settings/import`（旧配置一次性导入）

- **请求**：`{ "source": "adm", "config": { /* 旧桌面 config.json 原始 Settings JSON */ } }`；`source ∈ {"adm","adm-go"}`。
- **幂等**：`desktop.migrated_sources` 记录已导入来源；同一 `source` 重复调用返回 `{revision, changed: false, imported: false}`。
- **第二来源**：只合并 `workdirs`（并集去重，保留已有默认顺序）+ 补齐 `desktop.*` 尚为默认值的字段；不覆盖第一个来源已导入的非默认值（first wins）。
- **镜像字段**：`agent_*` 镜像字段仅当 `admAgent.json` 对应字段缺失/默认时用旧值经 `ApplyDesktopPatch` / `ApplyBrowserPatch` 兜底一次；`agent_model_sync_pending=true` 时按 7.2 规则补写 `model`。
- **响应**：`{ "revision": 43, "changed": true, "imported": true }`。
- 字段映射见 7.2。

### 4.6 服务端常驻与客户端租约

现状：桌面进入 Agent 页才 `start_agent_server`；backend 在最后 workspace 无客户端持有（`teardown`，`workspaces==0 && pending==0`）时调 `shutdownFn` 退出；Rust 以 `kill_on_drop` 持有子进程，桌面 `cleanup_processes` 退出时清理。

| 方法与路径 | 请求 | 响应 | 说明 |
| --- | --- | --- | --- |
| `PUT /v1/clients/{client_id}/lease` | `{ "ttl_sec": 45 }`（可选，默认 45，上限 120） | `{ "expires_at": 1797758335 }` | 注册 / 续期租约；`client_id` 必须合法 UUID（沿用现有校验） |
| `DELETE /v1/clients/{client_id}` | — | `204` | 现有「回收客户端」接口扩展：同时删除租约 |

实现要求：

1. **桌面启动即确保 daemon**：Tauri `setup` / Wails 启动阶段后台调用 `ensure_agent_server`（复用 `start_agent_server` 逻辑，**不传 `--cwd`、不建默认 workspace**；服务端按 `config.GlobalWorkspaceDir()` 加载全局配置，桌面现传的 `--cwd` 对 server 子命令并不生效）。前端 boot `await invoke("ensure_agent_server")`（幂等，返回 `{host, client_id}`）；Agent 页仍用现有 `setupWorkspace` 按 `/v1/settings` 的默认工作目录 `GET/POST /v1/workspaces` 创建/匹配 workspace。
2. **租约心跳**：桌面每 15s 续租；退出时 `cleanup_processes` best-effort `DELETE /v1/clients/{client_id}` + 清理子进程（若为自持 server）。
3. **空闲退出条件**改为 `workspaces == 0 && pending == 0 && len(activeLeases) == 0`；租约到期由清理协程触发同一检查，满足时调现有 `shutdownFn`。backend 维护 `leases map[clientID]expiresAt` + 清理协程；`teardown` 与 `pending--` 后统一调用 `maybeShutdownIfNoWorkspacesAndNoLeases()`（仅在 `shutdownFn != nil` 时生效，保持测试注入点）。
4. **显式 `shutdown_if_idle`**（`POST /v1/control`，CLI 替换旧版 server 用）仍只检查 workspace / pending，不受租约影响；桌面 daemon 心跳失败/收到 `agent-server-died` 后沿用现有自愈重新拉起自带 sidecar（读同一份 `admAgent.json`，不丢数据）。
5. **能力门槛**：复用已有 server 前探测 `GET /v1/settings`（或 `/v1/health` 能力位）；404 = 旧 server → 尝试 `shutdown_if_idle` 后拉起自带 sidecar；非空闲则明确提示用户退出旧版服务后重启，不静默使用缺 API 的 server。

启动 / 退出时序：

```text
启动
  桌面壳 setup/启动：后台 ensure_agent_server（spawn 或复用 + 注册 client_id + 租约心跳）
  桌面壳：旧 config.json 存在 → POST /v1/settings/import（幂等；失败重试，不阻塞）
  WebView index.html：同步应用 localStorage 缓存 theme/lang（首屏不闪）
  WebView：await ensureServer() → host / client_id → GET /v1/settings → 服务端 ui.theme / ui.language 覆盖本地缓存并重新应用 → 渲染路由
  进入各页面：settings / agent / cloud / model / stats 各自调服务端 API
退出
  cleanup_processes：停止本地模型、清理子进程、best-effort DELETE /v1/clients/{client_id}
  服务端：owned child 随进程退出；共享 server 在 leases==0 && workspaces==0 时自动退出
```

### 4.7 错误码

| HTTP | token | 场景 |
| --- | --- | --- |
| 400 | `[settings:invalid_field]` | 未知字段 / 字段类型错误 |
| 400 | `[settings:invalid_language]` / `[settings:invalid_theme]` / `[settings:invalid_stats_sort]` / `[settings:invalid_decision_modes]` | UI 偏好值非法 |
| 400 | `[settings:invalid_launch_params]` | 启动参数不合法（`ctx_size` / `port` / `split_mode` / `tensor_split` / `temperature` 等） |
| 400 | `[settings:workdirs_endpoint]` | 通过 PATCH 修改 `workdirs` |
| 400 | `[settings:workdir_missing]` | 工作目录路径不存在或不是目录 |
| 404 | `[settings:workdir_not_found]` | 移除/设默认的工作目录不在列表 |
| 409 | `[settings:workdir_default]` | 试图移除默认工作目录 |
| 403 | `[settings:local_only]` | 非本机访问（TCP 非 loopback） |
| 500 | `[settings:read_failed]` / `[settings:write_failed]` | 读写 `admAgent.json` 失败 |

`agent.*` 字段的错误沿用现有 `[config:*]` 错误码（如 `[config:invalid_proxy]`、`[config:invalid_model]`）。

### 4.8 旧端点兼容

- 既有服务端配置 API（见 `doc/plans/admAgent-server-config-api-plan.md`）：`/v1/config/desktop`、`/v1/config/browser`、`/v1/config/model`、`/v1/config/providers/*`、`/v1/config/mcp*`、`/v1/workspaces/{id}/config/*` **全部保留**，与 `/v1/settings` 读写同一个 `admAgent.json`，语义不变；其原始 map 补丁保留不认识的 `desktop` 段。
- `GET /v1/config` 返回的 `config.Config` 包含新 `desktop` 字段（`schema.json` 同步）。
- 桌面旧 IPC（`load_settings` / `save_settings` / `get_agent_workdir` / `set_agent_workdir` / `get_workdirs` / `add_workdir` / `remove_workdir` / `set_default_workdir` / `validate_workdirs` / `set_agent_model_sync_pending` / `adopt_agent_model_settings`）：P1–P2 作为**服务端转发垫片**保留（不再碰 `config.json`），P3 删除。

## 5. 服务端实施（`admAgent/`）

### 5.1 文件改动

| 文件 | 内容 |
| --- | --- |
| `internal/config/config.go` | `Config` 新增 `Desktop *DesktopSettings \`json:"desktop,omitempty" jsonschema:"description=..."\``；类型 `DesktopSettings`（`Workdirs []DesktopWorkdir`、`LaunchParams *DesktopLaunchParams`、`UI *DesktopUISettings`、`DebugLogging bool`、`MigratedSources []string`）、`DesktopWorkdir`（`Path`、`IsDefault`）、`DesktopLaunchParams`（字段同 3.1）、`DesktopUISettings`（`Theme` / `Language` / `LiveReasoning` / `StatsSort` / `DecisionModes map[string]string` / `Skills map[string]DesktopSkillMeta`）；`cloneForWrite` 补 `Desktop` 深拷贝 |
| `internal/config/desktop_settings.go`（新） | 基于 `ConfigStore.UpdateGlobalRaw`：`ReadDesktopSettingsView()`（聚合投影：desktop + 既有 model / desktop-patch / browser 字段，供 GET）、`ApplySettingsPatch(p SettingsPatch)`（校验 + 路由 + 写 `desktop` / 既有字段 + 重载）、`AddDesktopWorkdir` / `RemoveDesktopWorkdir` / `SetDefaultDesktopWorkdir` / `ValidateDesktopWorkdirs`、`ImportLegacyDesktopSettings(source, raw)`；默认值 / 归一化 / 校验函数；`SettingsPatch` 类型（`LaunchParams` / `UI` / `Debug` / `Agent` 可选指针） |
| `internal/config/desktop_settings_test.go`（新） | 见 5.3 |
| `internal/server/settings.go`（新） | `handleGetSettings`、`handlePatchSettings`、`handlePostSettingsImport`、workdirs 五个 handler；复用 `requireLocalConfigRequest`；错误码映射；`reload_errors` |
| `internal/server/leases.go`（新，或并入 `backend.go`） | 租约表 + 定时清理 + `PUT /v1/clients/{client_id}/lease` handler；`teardown` / 空闲检查改造；`ShutdownIfIdle` 保持只看 workspace / pending |
| `internal/backend/settings_apply.go`（新） | 把 handler 里的「应用 + 重载 + `UpdateAgent` / `LSPStopAll`」抽成 backend 方法：`ApplyDesktopConfigPatch`、`ApplyBrowserConfigPatch`、`ApplyPreferredModel`、`ApplyLocalProviderPatch`；旧 `/v1/config/*` handler 与新 `/v1/settings` 共用，避免两份实现 |
| `internal/server/server.go` | 注册：`GET /v1/settings`、`PATCH /v1/settings`、`POST /v1/settings/import`、`GET /v1/settings/workdirs`、`POST /v1/settings/workdirs`、`POST /v1/settings/workdirs/remove`、`POST /v1/settings/workdirs/default`、`POST /v1/settings/workdirs/validate`、`PUT /v1/clients/{client_id}/lease` |
| `schema.json`（生成物） | `go run . schema > schema.json` 重新生成，勿手改；`TestSchema` 通过 |
| `internal/config/load.go` | 无需新迁移：`removeLegacyWorkDirectories` 继续清理旧 `options.work_directories`；确认 `config.Load` 的工作区级合并不覆盖 `desktop` 段（若合并器会覆盖，显式忽略工作区来源的 `desktop`） |

- **不新增** `internal/settings` 包、`settings.json`、第三方依赖（复用 `ConfigStore.UpdateGlobalRaw` / 锁 / 备份 / 原子写 / 恢复）。
- **不改** TUI；**不加** `admAgent settings` CLI。

### 5.2 行为要点

- `GET /v1/settings` 每次现读 `ConfigStore`（同 4.2）。
- `PATCH /v1/settings` 事务顺序同 4.3；`ApplySettingsPatch` 与旧 `/v1/config/*` 共用 `settings_apply.go` 方法，不写第二套校验 / reload。
- 工作目录默认值播种：`desktop.workdirs` 缺失/为空 → GET 返回 `[{homeDir, is_default: true}]` 不写盘；`POST /v1/settings/workdirs` 首次写入把该默认项与新增项一起落盘；`ImportLegacyDesktopSettings` 用旧列表覆盖。
- 租约：`Backend` 增加 `leases` 与 `AcquireLease(clientID, ttl)` / `ReleaseLease(clientID)`；空闲检查统一 `maybeShutdownIfNoWorkspacesAndNoLeases()`。

### 5.3 测试与生成物

- `internal/config`（`desktop_settings_test.go`）：默认值 / 缺失字段；Patch 合并、`null` 重置、未知字段 400、无变化不加 revision、未知键保留（先手工往 `admAgent.json` 写未知键，Patch 后仍在）；workdirs 增删/默认/重复/Windows 大小写/默认项保护/validate/空列表 home 默认；import 幂等、双来源 first-wins、workdirs 并集、旧 model 补写规则、旧镜像开关兜底；`removeLegacyWorkDirectories` 不受影响；`config check|restore` 对含 `desktop` 段的文件正常；工作区文件不覆盖 `desktop` 段。
- `internal/server`（沿用 httptest / e2e 风格）：`GET /v1/settings` 与 `PUT /v1/config/desktop|browser|model` 互通；`PATCH /v1/settings` 错误码与 local-only 403；workdirs 全部分支；import；租约心跳 + 过期 + 「最后一个 workspace 关闭但租约有活 → 服务端不退出」「租约释放后 → 退出」；`shutdown_if_idle` 不受租约影响；旧 `/v1/config/*` 回归不破。
- 生成物：`cd admAgent && go run . schema > schema.json`；`go test ./internal/cmd/ -run 'TestSchema' -count=1`。

## 6. 桌面端实施（ADM + ADM-Go + 共享前端）

### 6.1 ADM（Rust `src-tauri/src/`）

| 文件 / 符号 | 改动 |
| --- | --- |
| `pages/agent.rs` `start_agent_server` | 改造为 `ensure_agent_server`：启动/复用 server **不传 `--cwd`、不建默认 workspace**；取得/生成 `client_id` 后 `PUT /v1/clients/{client_id}/lease` 并启动心跳任务（15s，存 AppState，可取消）；返回 `{host, client_id}`。保留 `switch_workspace` / `create_workspace` / SSE 转发；Agent 页由前端 `setupWorkspace` 用 `/v1/settings` 默认工作目录创建/匹配 workspace |
| `pages/agent.rs` 启动配置 | 删除 `apply_startup_desktop_config`、`apply_desktop_agent_config` / `apply_browser_agent_config` 保存路径（逻辑归服务端 `/v1/settings`）；`sync_local_model_capabilities` 仍推 `local_provider` 运行态（`PATCH /v1/config/desktop`） |
| `pages/agent.rs` workdir 命令 | P1：`get_agent_workdir` / `get_workdirs` / `add_workdir` / `remove_workdir` / `set_default_workdir` / `validate_workdirs` 转发 `/v1/settings/workdirs*`（不读 `config.json`、不写盘）；P3 删除命令。删除 `load_agent_workdir` / `load_ctx_size` / `load_port`（spawn server 不再需要 workdir；ctx_size / port 归服务端） |
| `pages/agent.rs` 模型同步 | 删除 `set_agent_model_sync_pending`、`adopt_agent_model_settings` 与相关 `update_settings_file`（P2 前端切换后删除，P1 可先保留空壳/转发） |
| `pages/settings.rs` | P1 起 `load_settings` / `save_settings` 为**转发垫片**：`load_settings` → `GET /v1/settings` 映射成旧 `Settings` 形状（供未迁移页面）；`save_settings` → 先 `GET /v1/settings` 快照，与传入 `settings` 逐字段 diff，只把变化字段 `PATCH /v1/settings`（workdirs 走 workdirs 端点，不再整份覆盖）；服务端不可用返回 `agent_sync_error`。P3 删除命令与旧 `Settings` 结构（仅保留 import 用原始 JSON 读取） |
| `pages/agent.rs` 调试日志 | `init_debug_logging` 启动先按默认关；daemon ensure 后 `GET /v1/settings` 读 `debug.logging` 再切换桌面日志级别；`set_debug_logging` 保留为**本机执行器**命令（前端 PATCH 成功后调用，只切本机日志，不写配置） |
| `pages/skills.rs` / `pages/ilink.rs` | 不再读 `config.json`：项目技能目录取前端传入的当前工作目录（前端来自 `/v1/settings`），或通过本地 HTTP 读 `/v1/settings/workdirs`；`ilink.rs` 跟随目录同理（iLink 运行时仍由桌面执行） |
| `lib.rs` | `setup` 后台预热 daemon（调用 `ensure_agent_server`，不阻塞窗口）；首次升级导入旧 `config.json`（7.1，在 ensure 成功后、前端首屏读取前完成或失败重试）；`cleanup_processes` best-effort `DELETE /v1/clients/{client_id}`；更新 `invoke_handler` 命令清单 |
| `common/config.rs` / `common/types.rs` | `Settings` 结构仅保留给垫片/导入（P3 删除常规读写，仅留导入读取旧 `config.json` 的只读逻辑）；`get_data_dir` 等路径函数不变（仍用于桌面日志、模型、llama.cpp、更新、附件） |
| 文档 | `doc/desktop/rust-backend.md` 模块表与命令清单同步 |

### 6.2 ADM-Go（`adm-go/internal/`）

| 文件 / 符号 | 改动 |
| --- | --- |
| `internal/agent/manager.go` | `Start` / `EnsureServer` 不再 `config.EnsureDefaultWorkdir()`、不传 `--cwd`、不自动建默认 workspace；启动/复用后 `PUT /v1/clients/{id}/lease` + 心跳（随 manager 生命周期停止）；删除 `applyStartupConfig`；自愈沿用（心跳失败 / SSE 断连触发重启） |
| `internal/service/settings.go` | P1：`LoadSettings` → `GET /v1/settings` 映射旧 `config.Settings` 形状；`SaveSettings` → GET 快照 + 字段 diff → `PATCH /v1/settings`（workdirs 走 workdirs 端点）；`GetWorkdirs` / `AddWorkdir` / `RemoveWorkdir` / `SetDefaultWorkdir` / `ValidateWorkdirs` / `GetAgentWorkdir` / `SetAgentWorkdir` 转发服务端；不再调 `config.SaveSettings`。P3 删除这些垫片方法 |
| `internal/config/config.go` | 停止写 `config.json`：`LoadSettings` / `SaveSettings` 仅保留给旧文件读取（导入 payload）与测试；`EnsureDefaultWorkdir` / `AddWorkdir` 等从生产路径移除（P3 删除）；`DataDir()` 等本机路径函数保留（日志、模型、llama.cpp、更新、附件） |
| `internal/logging/logging.go` | 调试日志开关改为 daemon ensure 后从 `/v1/settings` 读取；保留 `SetDebugEnabled` 本机执行器 |
| `internal/service/bridge.go` | `save_settings` / `load_settings` / `*_workdir` 等 case P1–P2 指向垫片，P3 删除；新增 `ensure_agent_server`（或沿用 `start_agent_server` 扩展返回） |
| `main.go` | 启动时后台预热 daemon + 租约；首次升级导入旧 `config.json`；退出时释放租约（`DELETE /v1/clients/{id}`） |
| `internal/service/agent.go` | `workspaceDataDir`（读 project_memory）保留；`GetAgentWorkdir` 等改走服务端 |
| 测试 / 文档 | 更新 `service_test.go` / `config_test.go` 依赖本地写盘的用例；`adm-go/docs/DEVELOPMENT_PLAN.md` 同步页面 / 命令 / 数据目录 / 租约说明 |

### 6.3 共享前端（`src/`；`adm-go/scripts/sync-frontend.mjs` 镜像到 ADM-Go）

**新增 `src/settings.js`**：

- `ensureServer()` → `invoke("ensure_agent_server", ...)`（返回 host / client_id；失败抛错）。
- `loadSettings({force?})` → `GET /v1/settings`；内存缓存 + revision；并发去重。
- `patchSettings(patch)` → `PATCH /v1/settings`；成功后更新本地缓存并返回 `{revision, changed, reload_errors}`。
- `listWorkdirs()` / `addWorkdir(path)` / `removeWorkdir(path)` / `setDefaultWorkdir(path)` / `validateWorkdirs()` → `/v1/settings/workdirs*`。
- 错误映射：`[settings:*]` / `[config:*]` → 中英文可读提示（`friendlyError` 加映射）。
- 请求统一走 `window.__adm_invoke("agent_http_request", { method, path, body })`（与 `cloud_models.js` / `agent/api.js` 同构，不新增桌面 IPC）。

**启动顺序（`index.html`）**：

1. 同步阶段：`applyTheme(localStorage["adm-theme"])`（已有）；语言先用缓存 `adm_lang`，避免首屏语言闪烁。
2. 先 `await ensureServer()`（带超时与重试），再 `await loadSettings()`；用服务端 `ui.theme` / `ui.language` 覆盖 localStorage 缓存并 `applyTheme` / `syncLanguageFromSettings` / `applyToDOM`。
3. 路由渲染。`ensureServer` / `loadSettings` 失败：保留缓存主题/语言继续渲染；顶部显示「Agent 服务不可用，点击重试」横幅（不阻断页面切换）；设置类页面显示错误态；桌面壳对 daemon 的 ensure 失败做指数退避重试（沿用现有 server 自愈）。**不得回退去读写本地 `config.json`**。
4. 删除 `load_settings` 取语言的旧路径。
5. 主题/语言变更：先本地立即生效 + 写缓存，再 `PATCH /v1/settings`；PATCH 失败提示重试，下次启动回滚为服务端值。

**逐页面迁移（P2）**：

| 页面 / 模块 | 现状 | 改为 |
| --- | --- | --- |
| `views/settings.js` 参数 | `load_settings` → 改 `launch_params` → `save_settings` | `patchSettings({ launch_params: params })`；进入页面从 `loadSettings()` 回填 |
| `views/settings.js` 代理 | 同上 | `patchSettings({ agent: { proxy } })` |
| `views/settings.js` 语言 | 改 `Settings.language` + localStorage + reload | `patchSettings({ ui: { language } })` → 写缓存 → `setLanguage` → `location.reload()` |
| `views/settings.js` 主题（`renderThemeGrid` / `applyTheme`） | 仅 localStorage | `patchSettings({ ui: { theme } })` + 写缓存（立即生效）；首次启动若服务端仍默认且本地缓存有非默认主题 → 迁移一次 |
| `views/agent/settings_dialog.js` + `agent.js` `applySettings` | `save_settings` 整对象重建写盘；`set_debug_logging` 命令 | 逐字段 `patchSettings({ agent: {...} })`；`debug.logging` 变更成功后调 `set_debug_logging` 本机执行器；不再走整对象保存 |
| `views/agent.js` Phase A/B/C | `load_settings` / `get_agent_workdir` / `get_agent_server_status` / `start_agent_server` | 读 `loadSettings()` 快照取默认工作目录（`workdirs` 中 `is_default` 项）；服务启动改为 `ensureServer()`（内部 `ensure_agent_server`，幂等复用）；`setupWorkspace` 沿现有 `GET/POST /v1/workspaces`；`S.settings` 改为 settings 快照的只读视图 |
| `views/agent/model.js` `switchModel` / `reconcileAgentModelOnStartup` / `adoptServerModelFromInfo` | 写 `config.json` + `agent_model_sync_pending` + `/v1/config/model` + `/agent/update` | 删除 pending 与「采纳」路径；`switchModel` 直接 `patchSettings({ agent: { model: { provider, model, reasoning_effort, temperature } } })`（服务端写 `model` + 重载），随后 `refreshAgentInfo()`；启动以 `/v1/settings` 的 `agent.model` / `/agent` 返回为准 |
| `views/agent/workspace.js` | `get_workdirs` / `add_workdir` / `remove_workdir` / `set_default_workdir` / `validate_workdirs` / `get_agent_workdir` | `listWorkdirs()` / `addWorkdir()` / `removeWorkdir()` / `setDefaultWorkdir()` / `validateWorkdirs()`；当前默认目录取快照 `is_default` 项；`pick_workdir_folder` 仍走桌面原生对话框 |
| `views/agent/memory.js` | `load_settings` / `save_settings` 改 `agent_project_memory_sync` | `patchSettings({ agent: { project_memory_sync } })` |
| `views/cloud_models.js` | `load_settings` 读 `agent_vision_model` / 保存 | 读 `loadSettings()`；保存视觉模型走 `patchSettings({ agent: { vision_model } })`（provider CRUD 仍走 `/v1/config/providers*` 经桌面转发） |
| `views/model_list.js` `handleStart` | `load_settings` 取 `launch_params` | `loadSettings()` 取 `launch_params`（或直接使用页面挂载时快照） |
| `views/agent/decision_mode.js` | `localStorage["adm_agent_decision_modes_v1"]` | `ui.decision_modes`（读快照；写 `patchSettings`；首次启动服务端为空且本地有值 → 迁移一次后清本地 key） |
| `views/skills.js` | `skills_installed_*` / `skills_realname_*` localStorage | `ui.skills`（一次性迁移后清理旧 key） |
| `index.html` `adm_skip_update_version` | localStorage | **留客户端不改**（更新方式不变） |
| 其它 `localStorage` | `adm-theme` / `adm_lang` / `adm_skip_update_version` 之外全部清除 | 仅保留两项首屏缓存 + 跳过更新版本 |

- ADM-Go 镜像：只改 `src/`，由 `node scripts/sync-frontend.mjs` 生成 `adm-go/frontend/dist`，跑 `node scripts/verify-frontend.mjs`；`web/tauri-compat.js` / `bridge-commands.js` 不需要改。

### 6.4 过渡垫片与最终删除清单

| 对象 | P1（垫片） | P3（删除） |
| --- | --- | --- |
| Rust `load_settings` / `save_settings` | 转发 `/v1/settings`（读映射旧形状；写按字段 diff PATCH） | 删除命令与旧 `Settings` 读写实现 |
| Rust/Go workdir IPC（`get_agent_workdir`、`*_workdir(s)`、`validate_workdirs`） | 转发 `/v1/settings/workdirs*` | 删除命令（前端直接调服务端） |
| `set_agent_model_sync_pending` / `adopt_agent_model_settings` | 保留空壳或直接转发 | 删除 |
| `apply_startup_desktop_config` / `applyStartupConfig` | 删除（逻辑归服务端） | — |
| 桌面 `config.json` | 只在一次性导入时读取；不再写入 | 仅保留首次导入路径只读（文件留作备份），常规读写实现删除 |
| `localStorage` 配置键 | 读旧值用于一次性迁移 | 仅剩 `adm-theme` / `adm_lang` 缓存 + `adm_skip_update_version` |
| 旧 `/v1/config/*` 端点 | 保留 | 保留（长期兼容） |

## 7. 数据迁移与混版本兼容

### 7.1 首次升级流程

1. 新版桌面启动 → 预热/确保 daemon（旧 server 按 4.6-5 能力门槛替换）。
2. 桌面发现旧 `config.json` → 读原文 → `ensure_agent_server` 成功返回前（或其后、首屏 `loadSettings` 前）调用 `POST /v1/settings/import { source, config }`；失败不阻塞启动（下次重试，`desktop.migrated_sources` 幂等）。
3. 服务端在 `ConfigStore.UpdateGlobalRaw` 内写 `desktop.*` + 必要时补写 `model` / 既有开关，记录 `migrated_sources`；写前备份生成 `admAgent.json.bak`。
4. 旧 `config.json` **原样保留**不删不改（降级旧版仍可用）；桌面数据目录 `settings_imported.json` 仅作诊断记录，以服务端 `migrated_sources` 为准。
5. ADM 与 ADM-Go 先后升级：各自 `source` 导入一次；第二来源只合并 workdirs + 补齐仍为默认值的 `desktop.*`（first wins）。
6. `admAgent.json` 升级前已损坏：沿用现有 `init_agent_config_recovery` / `admAgent config check|restore`（`desktop` 随文件恢复），恢复后再导入。

### 7.2 字段映射（旧 `config.json` / localStorage → `admAgent.json`）

| 旧字段 | 新位置 / 处理 |
| --- | --- |
| `agent_workdirs` | `desktop.workdirs`（保留 `is_default`；规范化去重；为空且 `agent_workdir` 非空 → 用 `agent_workdir` 生成单项默认） |
| `launch_params` | `desktop.launch_params`（缺省字段补默认值；保留 `port` 兼容字段） |
| `language` | `desktop.ui.language`（非法值回退 `zh`） |
| `agent_live_reasoning` | `desktop.ui.live_reasoning`（`null`/缺省 = false） |
| `debug_logging` | `desktop.debug_logging` |
| `agent_vision_model` / `agent_proxy` / `agent_allow_all_tools` / `agent_lsp_enabled` / `agent_project_memory_sync` / `agent_browser_enabled` / `agent_browser_headless` | 不写新字段；仅当 `admAgent.json` 对应字段缺失/内置默认时用旧值经 `ApplyDesktopPatch` / `ApplyBrowserPatch` 兜底一次；之后 `admAgent.json` 为唯一权威 |
| `agent_default_provider` / `agent_thinking_enabled` / `agent_reasoning_effort` / `agent_temperature` | 仅当 `admAgent.json.model` 为空或旧 `agent_model_sync_pending == true` 时补写：按 `resolveAgentModel` 同规则解析（`local` 或 `local:*` → `{provider:"local", model:"localModel"}`；`provider/model` 拆分；否则 provider key → `admAgent.json` 中该 provider 首个模型 id，缺失用同名 slug）；`thinking_enabled=false` → `reasoning_effort="none"`，否则取 `agent_reasoning_effort`（空则 `medium`）；`agent_temperature` 非空 → `temperature`；其余情况保留服务端现有 `model` |
| `agent_model_sync_pending` | 丢弃 |
| `localStorage["adm_agent_decision_modes_v1"]` | `desktop.ui.decision_modes`（前端首次启动发现服务端为空且本地有值 → 迁移一次后删 key） |
| `localStorage["skills_installed_*"]` / `["skills_realname_*"]` | `desktop.ui.skills`（前端一次性迁移后删旧 key） |
| `localStorage["adm-theme"]` / `["adm_lang"]` | 保留为缓存；服务端 `desktop.ui.theme` / `desktop.ui.language` 为准（`language` 由 `config.json` 导入；`theme` 首次加载若服务端仍为默认且本地非默认 → 一次性 PATCH `ui.theme`） |
| `localStorage["adm_skip_update_version"]` | 留客户端（更新方式不变） |

### 7.3 混版本兼容

| 组合 | 行为 |
| --- | --- |
| 新 server + 旧桌面 | 旧桌面继续用 `config.json` + 旧 `/v1/config/*`；服务端原始 map 补丁保留 `desktop` 段；`/v1/settings` 对旧桌面无感；混版本并存时各自配置可能不同步（文档提示升级两端） |
| 新桌面 + 旧 server | 探测 `GET /v1/settings` 404 → `shutdown_if_idle` 后拉起自带 sidecar；非空闲（有活跃 workspace）提示用户退出/重启旧版 Agent 服务，不静默降级 |
| 新桌面 + 新 server，降级回旧桌面 | 旧 `config.json` 未改动，旧桌面照常工作；`admAgent.json.desktop` 被旧桌面忽略；降级期间新版改动不回写 `config.json` |
| 无桌面（TUI / CLI 自启 server） | 无租约，生命周期与现状一致（按需启动、空闲退出）；`desktop` 段照常随 `admAgent.json` 读写，TUI 不改 |

## 8. 与统计页方案的关系

- 顺序：先本方案 P0–P1，先不做 `doc/plans/agent-stats-page-plan.md`。

## 9. 分阶段实施

### P0 服务端基础（`admAgent/`）

- 实现 §5.1 全部条目、§4 API（`/v1/settings`、workdirs、import）与租约（4.6）；重新生成 `schema.json`。
- 验收：`cd admAgent && go build ./... && go test ./internal/... -count=1`；`go run . schema > schema.json` 后 `go test ./internal/cmd/ -run 'TestSchema' -count=1`；新增测试全绿；旧 `/v1/config/*` 与既有测试不回归。

### P1 桌面常驻 + 垫片 + 首次导入（Rust + Go + 启动链路）

- 按 §6.1 / §6.2 实现：`ensure_agent_server` + 租约心跳 + `setup`/`main` 预热 + 首次 import（7.1）+ 退出释放；`load_settings` / `save_settings` / workdir 转发垫片；`init_debug_logging` 读服务端。
- 前端仅启动链路：`src/settings.js` 雏形（ensure / load / patch / workdirs）；`index.html` 启动顺序改为缓存首屏 → ensure → loadSettings 覆盖主题语言；页面写入暂由垫片承接。
- 验收：升级后首次启动 `admAgent.json` 出现 `desktop` 段且字段正确；旧页面功能不回归；`config.json` 不再被写入；关闭全部 workspace 后 server 仍存活（有租约）；退出桌面后 server 退出。

### P2 前端全面迁移 + 双路径清理

- 按 6.3 表格逐页迁移到 `/v1/settings` / workdirs API；删除 `agent_model_sync_pending` 流程与模型「推送 / 采纳」双路径；`set_debug_logging` 改为本机执行器；主题/语言缓存化；`decision_modes` / `skills` 映射迁移。
- 验收：§10.2 手工清单；`pnpm typecheck`；ADM-Go `sync-frontend` + `verify-frontend`。

### P3 删除旧存储 / 旧 IPC + 文档收口

- 删除 Rust `load_settings` / `save_settings` / workdir IPC / `set_agent_model_sync_pending` / `adopt_agent_model_settings` 及旧 `Settings` 常规读写（仅保留首次导入路径）；删除 Go 对应桥接 case 与 `config.go` 写盘/工作目录辅助函数（仅保留导入用读取）；清理 `localStorage` 旧键迁移代码（一次性迁移逻辑保留至确认已发布过一版后再删）。
- 文档同步：`doc/desktop/frontend-architecture.md`（启动顺序、settings 模块、IPC 约定）、`doc/desktop/agent-settings.md`（整篇改为服务端 `admAgent.json.desktop` + `/v1/settings` 说明，旧镜像链路标为历史）、`doc/desktop/rust-backend.md`（命令与常量）、`doc/server/server-api.md`（新增 `/v1/settings*`、租约、错误码；`GET /v1/config` 含 `desktop` 段）、`doc/server/admAgent-server.md`（`desktop` 段 / 租约 / 空闲退出 / schema 变更）、`adm-go/docs/DEVELOPMENT_PLAN.md`（页面 / 命令 / 数据目录 / 租约）、`doc/conventions.md`（「工作目录切换仅桌面端」改为「工作目录由服务端 `admAgent.json.desktop.workdirs` 持有、仅在桌面端切换」等工作边界描述）。

> 明确不做（非目标 / 无 P4）见 1.2。

## 10. 验证与验收

### 10.1 自动化

| 范围 | 命令 / 检查 |
| --- | --- |
| 服务端 | `admAgent/` 内 `go build ./...`、`go test ./internal/... -count=1`（重点 `internal/config`、`internal/server`、`internal/backend`、`internal/cmd`） |
| 配置 schema | `admAgent/` 内 `go run . schema > schema.json`（生成产物，勿手改）→ `go test ./internal/cmd/ -run 'TestSchema' -count=1` |
| 配置恢复 | `admAgent config check` / `restore` 对含 `desktop` 段的 `admAgent.json` 正常（单测覆盖） |
| ADM Rust | `src-tauri/` 内 `cargo check`、`cargo test --lib`；最终 `pnpm tauri build` |
| ADM-Go | `adm-go/` 内 `go build ./...`、`go test ./internal/... -count=1`、`node scripts/sync-frontend.mjs`、`node scripts/verify-frontend.mjs` |
| 前端 | `pnpm typecheck` |
| 静态收口（P3 后） | 除首次导入的只读读取（`config.json` → `POST /v1/settings/import`）外，`src-tauri/src` 与 `adm-go/internal` 非测试代码不再读写 `config.json`；`src/` 不再 `invoke("load_settings"\|"save_settings")`；`src/` 的 `localStorage` 只允许 `adm-theme` / `adm_lang` / `adm_skip_update_version` |

### 10.2 手工验收清单（ADM 与 ADM-Go 各跑一遍）

- [ ] 首次安装（无旧配置）：`/v1/settings` 返回生效默认（工作目录 = home、默认启动参数、`zh`、`vscode`）；首次写操作后 `admAgent.json` 出现 `desktop` 段。
- [ ] 旧版本升级：旧 `config.json` 导入后 `admAgent.json.desktop` 含工作目录、启动参数、语言、实时思考、调试开关；镜像开关与模型选择符合 7.2；垫片读到正确值；旧 `config.json` 原样保留；生成 `admAgent.json.bak`；再次启动不重复导入。
- [ ] `admAgent config check` 通过；`admAgent.json` 含 `$schema` 时 `desktop` 段在生成的 `schema.json` 中合法。
- [ ] 工作目录：添加/移除/设默认/路径失效校验全走服务端并写入 `desktop.workdirs`；默认目录不可删；新装空列表默认 home；重启后列表保持；ADM 里添加的目录在 ADM-Go 里可见。
- [ ] 设置项：主题、语言、代理、启动参数、工具开关、LSP、项目记忆同步、浏览器开关、实时思考、调试日志、推理强度/温度/模型切换按预期即时或下次生效；重启保持；ADM 与 ADM-Go 互相可见。
- [ ] 服务端生命周期：启动桌面（未进 Agent 页）→ 服务端在运行；打开再关闭全部 workspace → 服务端仍在（租约）；退出桌面 → 服务端退出；设置页/模型页无 Agent 页也能正常读写。
- [ ] 异常：杀掉 sidecar → 壳层提示/自动重启，恢复后配置不丢；sidecar 缺失 → 页面错误态 + 重试，不读写本地 `config.json`；旧版 server 被复用 → 触发替换或明确提示；`admAgent.json` 损坏 → 现有备份/恢复流程可用。
- [ ] 混版本：旧桌面端连新 server 正常，其 PATCH 不丢 `desktop` 段；降级回旧桌面端可读旧 `config.json`。
- [ ] 多客户端同时改设置：字段级 last-write-wins，后改生效，各自刷新后一致；revision 变化。
- [ ] 7 套主题首屏不闪；中/英文切换后重启保持；`localStorage` 仅剩首屏缓存与 `adm_skip_update_version`；决策模式与技能映射已迁入 `desktop.ui.*`。
- [ ] 统计页（随后实施）：工作目录来自 `/v1/settings/workdirs`，与 Agent 页下拉一致。

## 11. 风险与限制

1. **服务端可用性 = 配置可用性**：sidecar 起不来时设置/模型/统计页不可用。缓解：启动预热、租约、现有自愈、错误态与重试、首屏 theme/lang 缓存；不保留本地配置回退写，避免再次双份权威。
2. **`admAgent.json` 单文件影响面变大**：复用写前备份 `.bak`、`config check|restore`、原子写、`UpdateGlobalRaw` 保留未知字段；`desktop` 段集中在一个顶层键便于定位修复。
3. **schema / 合并成本**：`config.Config` 新增 `desktop` 后 `schema.json` 必变；`config.Load` 全局 + 工作区合并要确保工作区文件不能覆盖 `desktop` 段。
4. **同机假设**：`workdirs` / `launch_params` / 设备选择是本机路径与硬件语义；远程 server 场景需按客户端拆命名空间（本期不做）。
5. **多端共享一份配置**：ADM 与 ADM-Go 共享主题、语言、工作目录、启动参数等，一端改另一端生效（D5）。
6. **启动延迟**：首次启动顺序变成「先起 daemon 再读配置」，比本地读 `config.json` 慢几十到几百毫秒；通过预热（与 WebView 加载并行）抵消，需实测首屏时间不回归。
7. **迁移一次性 + first-wins**：两端都升级时第二来源不覆盖已有非默认值；旧桌面与新版并存时互不同步。
8. **iLink 凭据 / 运行时、模型运行时、自更新仍留桌面**：不在本方案范围；`admAgent.json.desktop` 不包含它们。
