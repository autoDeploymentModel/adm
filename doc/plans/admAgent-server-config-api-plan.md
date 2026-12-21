# admAgent 配置 API 化 — AI 实施规格

> 状态：**已落地**（`/v1/config/*`、`admAgent config check|restore|migrate-legacy` CLI 与桌面端 API 客户端均已上线；桌面端常规配置读写后续进一步统一到 `/v1/settings*`，见 [`config-server-centralization-plan.md`](config-server-centralization-plan.md)）。本文件保留为实施规格与决策记录，现行契约见 [`doc/server/server-api.md`](../server/server-api.md) 与 [`doc/desktop/agent-settings.md`](../desktop/agent-settings.md)。
>
> 适用仓库：`admAgent/`（Go 服务端 + CLI）、`src-tauri/`（Rust）、`src/views/`（前端）、`doc/`。
>
> 执行要求：严格按 §9 的顺序实施；每完成一个阶段，跑 §10 对应检查点，未通过不得进入下一阶段。
> 遇到规格未覆盖的情况，优先保持「服务端唯一写入者」和「旧接口兼容」，不要回退到 Rust 直接写文件。

---

## 0. 不可违反的规则

1. **唯一写入者**：`admAgent.json` 只能由 admAgent Go 代码写；`src-tauri/src` 中不得出现针对它的
   `std::fs::write`、`File::create`、`rename` 等写操作。
2. **正常路径不读文件**：桌面端读取 provider/MCP 配置必须走 `/v1/config/*` API；只有
   `admAgent config check/restore/migrate-legacy` 这个 bootstrap 通道可以读/恢复配置文件。
3. **不改配置格式**：`admAgent.json` 的字段、层级、旧键别名保持不变；新 API 只改变写入者。
4. **保留旧接口**：`/v1/workspaces/{id}/config/set|remove|model|compact|reload` 继续可用，
   供 TUI / 旧桌面 / 第三方客户端使用；新桌面端不再用它们写配置。
5. **契约字符串逐字一致**：`options.bash_allow_all`、`options.project_memory_sync`、
   `agent_vision_model`、`agent_proxy`、`providers.local`、`mcp.<name>`、错误码见 §3.0。
6. **不新增依赖**：Go 用现有 `config` / `sjson` / Cobra；Rust 用现有 `agent_http` / `hyper`；
   前端用原生 ESM。
7. **配置 API 仅本地访问**：配置接口会返回 `api_key` 原文；TCP 监听时必须拒绝非 loopback。

---

## 1. 当前直接写入点（迁移清单）

| 触发 | 当前 Rust 符号 | 目标 API |
| --- | --- | --- |
| 本地模型启动 | `sync_local_model_capabilities` → `ensure_adm_agent_config` | `PATCH /v1/config/desktop` 的 `local_provider` |
| 多模态模型 | `sync_agent_vision_model` → `write_agent_vision_model` | `PATCH /v1/config/desktop` 的 `agent_vision_model` |
| 网络代理 | `sync_agent_proxy` → `write_agent_proxy` | `PATCH /v1/config/desktop` 的 `agent_proxy` |
| 开启所有工具 | `sync_agent_allow_all_tools` → `write_agent_option_bool` | `PATCH /v1/config/desktop` 的 `options.bash_allow_all` |
| 项目记忆同步 | `sync_agent_project_memory` → `write_agent_option_bool` | `PATCH /v1/config/desktop` 的 `options.project_memory_sync` |
| 云端模型新增/修改/删除 | `add/update/delete_cloud_provider` | `PUT/DELETE /v1/config/providers/*` |
| 云端模型列表 | `list_cloud_providers` | `GET /v1/config/providers` |
| MCP 新增/修改/删除 | `add/update/delete_mcp_server_core` | `PUT /v1/config/mcp`、`POST /v1/config/mcp/remove` |
| MCP 列表 | `list_mcp_servers` | `GET /v1/config/mcp` |
| 模型切换/推理/温度 | `POST /v1/workspaces/{id}/config/model` | `PUT /v1/config/model` |
| 配置备份/损坏恢复/旧路径迁移 | `init_agent_config_recovery` / `restore_agent_config_from_backup` / `migrate_legacy_config` | `admAgent config check/restore/migrate-legacy` |

---

## 2. 目标架构与权威模型

### 2.1 路径

- Windows：`%LOCALAPPDATA%\admAgent\admAgent.json`
- macOS / Linux：`~/.config/admAgent/admAgent.json`
- 非 Windows 启动 sidecar 时继续注入 `ADMAGENT_GLOBAL_DATA=<上述目录>`；Go `GlobalConfigData()`
  与桌面端历史路径保持一致。CLI 调用也必须注入同一变量。

### 2.2 权威矩阵

| 配置 | 权威来源 | 启动时 |
| --- | --- | --- |
| ADM `config.json` | 桌面端 | 不推送；由 Rust 读写 |
| `agent_vision_model` / `agent_proxy` / `options.bash_allow_all` / `options.project_memory_sync` | ADM `config.json` | Rust 每次启动 `PATCH /v1/config/desktop` 幂等对齐 |
| `providers.local` | 本地模型运行态 + `launch_params` | Rust 启动/本地模型启动时推送 |
| `providers.<key>`（云端） / `mcp` | `admAgent.json` | 不主动对齐；桌面端读写都走 API |
| 顶层 `model` + `recent_models` | 服务端；ADM 保存期望值 | 仅 `agent_model_sync_pending=true` 时由桌面端推送；否则采纳服务端 `model_cfg` |

### 2.3 启动顺序

1. Rust 确保 sidecar 进程健康（`ensure_agent_server_process`，不创建 workspace）；
2. Rust `PATCH /v1/config/desktop`：4 个桌面独占字段 + 本地模型在运行时的 `local_provider`；
3. 前端在 `/agent/init` 前处理 `agent_model_sync_pending`：
   - `true`：`PUT /v1/config/model` 推送 ADM 期望模型，成功后清除标志；
   - `false`：不推送；
4. Rust 创建/恢复 workspace，前端 `/agent/init`；
5. 前端 `/agent` 成功后，若 `agent_model_sync_pending=false`，采纳服务端 `model_cfg`
   （回写 ADM 的模型/推理/温度，不调用 `/config/model`）。

---

## 3. API 规格

### 3.0 通用规则

所有接口挂在 `/v1/config/*`，全局作用域，不依赖 workspace id。

**安全**

- 本地传输（Unix socket / named pipe）直接允许；
- TCP 监听时只允许 loopback，否则 `403 [config:local_only]`。

**写接口响应**

```json
{
  "revision": 17,
  "changed": true,
  "restart_required": false,
  "created": false,
  "active_model_cleared": false,
  "reload_errors": []
}
```

- `revision`：`ConfigStore.Revision()` 当前值；
- `changed`：本次是否真的写了盘；
- `created`：仅 provider upsert 使用；
- `active_model_cleared`：仅删除 provider 使用；
- `reload_errors`：仅 reload workspace 失败时出现。

**错误**

- 400：`[config:invalid_vision_model]`、`[config:invalid_proxy]`、`[config:invalid_provider]`、
  `[config:invalid_mcp]`、`[config:invalid_model]`；
- 403：`[config:local_only]`；
- 404：`[config:provider_not_found]`、`[config:mcp_not_found]`；
- 409：`[config:mcp_exists]`（新增 MCP 时同名已存在）；
- 500：`[config:read_failed]`、`[config:write_failed]`；
- reload 失败不回写 500：写盘已成功时返回 200 + `reload_errors`，由前端提示重启 Agent；
- 错误响应体：`{"message":"[config:...] ..."}`，不得包含 `api_key`。

**写入事务**

1. 校验请求；
2. 获取 `ConfigStore` 的全局锁（`lockConfig(ScopeGlobal)`）；
3. 读 `GlobalConfigData()` 原文；空/非法 JSON 拒绝写；
4. 在 `map[string]any` 上修改；无变化则返回 `changed=false`，不写盘；
5. 写前备份当前文件为 `admAgent.json.bak`；
6. `atomicWriteFile` 临时文件 + rename；
7. `autoReload` 当前全局 store；
8. `Backend.reloadAllWorkspaces` 刷新所有 workspace 并 publish `config_changed`；
9. 返回 revision。

### 3.1 桌面托管字段

```http
GET /v1/config/desktop
```

```json
{
  "revision": 17,
  "agent_vision_model": { "provider": "admAgent", "model": "adm-models" },
  "agent_proxy": { "enabled": false, "url": "" },
  "options": { "bash_allow_all": false, "project_memory_sync": true },
  "local_provider": {
    "base_url": "http://127.0.0.1:5678/v1",
    "model": {
      "id": "localModel",
      "name": "Local Model",
      "ctx_size": 25600,
      "output_tokens": 7680,
      "supports_images": false,
      "can_reason": false
    }
  }
}
```

- 文件缺省时返回有效默认值：vision 为内置 `admAgent/adm-models`，proxy 关闭，两个 option 默认 `false/true`；
- `local_provider` 不存在时为 `null`；存在时 `ctx_size` 读新键、回退 `context_window`，
  `output_tokens` 读新键、回退 `default_max_tokens`。

```http
PATCH /v1/config/desktop
```

请求体全部可选；出现才修改：

```json
{
  "agent_vision_model": { "provider": "admAgent", "model": "adm-models" },
  "agent_proxy": { "enabled": true, "url": "http://127.0.0.1:7890" },
  "options": { "bash_allow_all": true, "project_memory_sync": false },
  "local_provider": {
    "base_url": "http://127.0.0.1:5678/v1",
    "model": {
      "id": "localModel",
      "name": "Local Model",
      "ctx_size": 25600,
      "output_tokens": 7680,
      "supports_images": false,
      "can_reason": true
    }
  }
}
```

规则：

- `agent_vision_model` / `agent_proxy` 必须完整；`options` / `local_provider` 允许部分字段；
- vision：必须是对象；内置 `admAgent/adm-models` 合法；旧名 `admAgent/admImage-model`
  归一化为内置；其它值若在原始 `providers` 中找不到对应 model 或 `supports_images!=true`，
  **回退为内置**（保持现有 Rust 行为），不是报错；只有非对象/空 provider/model 才 400；
- proxy：`enabled=true` 时 `url` 必须可解析，scheme 允许 `http`、`https`、`socks5`、`socks5h`；
- `options` 只接受 `bash_allow_all` / `project_memory_sync`，其它键 400；
- `local_provider`：
  - 只改已知字段，保留 provider/model 上未知键；
  - `base_url` 必须可解析且为 http/https；
  - `models[0]` 固定 `id=localModel`、`name=Local Model`；
  - `ctx_size` > 0；`output_tokens` 缺省为 `round(ctx_size * 0.3)`；
  - 同时写旧键 `context_window` / `default_max_tokens`；
  - `can_reason=true` 时写 `reasoning_levels=["low","medium","high"]` 和
    `default_reasoning_effort="medium"`；`false` 时删除这两个键；
  - 文件不存在 `providers.local` 时创建；若只给 `base_url` 不给 `model`，补默认 local model
    （ctx 25600 / output 7680）。

### 3.2 全局模型

```http
PUT /v1/config/model
```

```json
{
  "model": {
    "provider": "local",
    "model": "localModel",
    "reasoning_effort": "medium",
    "temperature": 0.7
  }
}
```

- `provider` / `model` 必填；其它字段透传 `config.SelectedModel`；
- 写全局 `model` 与 `recent_models`（复用 `ConfigStore.UpdatePreferredModel(ScopeGlobal, ...)`）；
- 写后 reload 所有 workspace；
- 不依赖 workspace id，可在创建工作区前调用；
- 与当前 `model` 完全一致时 `changed=false`。

### 3.3 云端 Provider

```http
GET /v1/config/providers
```

返回原始全局文件中除 `local` 外的 provider，按 key 排序：

```json
[
  {
    "key": "deepseek",
    "name": "DeepSeek",
    "base_url": "https://api.deepseek.com/v1",
    "api_key": "$DEEPSEEK_API_KEY",
    "ctx_size": 64000,
    "model_id": "deepseek-chat",
    "supports_images": false,
    "can_reason": true
  }
]
```

- `api_key` 返回原文模板，不返回展开值；
- `ctx_size` 先读 `ctx_size`，缺省回退 `context_window`；没有 model 时 `model_id=""`、`ctx_size=0`；
- 代码内置 provider 不在文件中，不会出现在此列表。

```http
PUT /v1/config/providers/{key}
```

```json
{
  "name": "DeepSeek",
  "base_url": "https://api.deepseek.com/v1",
  "api_key": "$DEEPSEEK_API_KEY",
  "model_id": "deepseek-chat",
  "ctx_size": 64000,
  "supports_images": false,
  "can_reason": true
}
```

- `key` 必须匹配 `^[a-z0-9]+$`；桌面端用 `slugify_provider_key` 生成（ASCII 字母数字转小写，
  空回退 `cloud`）；
- `name`、`base_url`、`api_key`、`model_id` 必填；`base_url` 只接受 http/https；`ctx_size` 必须 > 0；
- upsert：
  - 新建：`type=openai-compat`，`models[0]` 写 `id/name/ctx_size/context_window/supports_images/can_reason`；
  - 已存在：保留 `extra_headers`、`extra_body`、`provider_options`、`disable` 等未知顶层字段；
  - `models[0]` 是桌面托管模型，更新它的已知字段；`models[1:]` 原样保留；
  - `can_reason=true` 补 `reasoning_levels` / `default_reasoning_effort`；`false` 删除；
  - 若 `providers.local` 不存在，补默认 local provider（端口 5678、窗口 25600）；
- 响应带 `created: true|false`。

```http
DELETE /v1/config/providers/{key}
```

- 不存在返回 404；
- 删除 `providers.<key>`；
- 清理 `recent_models` 中引用该 key 的条目；
- 若顶层 `model.provider == key`，删除顶层 `model`，响应 `active_model_cleared=true`；
  若此时 `providers.local` 不存在，补默认 local provider（否则桌面回退 local 会失败）。

### 3.4 MCP

```http
GET /v1/config/mcp
```

返回数组，每项是原始 MCP 配置加 `name`，按名称排序：

```json
[
  {
    "name": "filesystem",
    "type": "stdio",
    "command": "npx",
    "args": ["-y", "@modelcontextprotocol/server-filesystem", "."],
    "env": {},
    "url": "",
    "headers": {},
    "timeout": 30,
    "disabled": false
  }
]
```

保留 `disabled_tools`、`enabled_tools` 等桌面 UI 未暴露字段。

```http
PUT /v1/config/mcp
```

```json
{
  "original_name": "filesystem",
  "name": "filesystem",
  "type": "stdio",
  "command": "npx",
  "args": ["-y", "@modelcontextprotocol/server-filesystem", "."],
  "env": {},
  "url": "",
  "headers": {},
  "timeout": 30,
  "disabled": false
}
```

- `original_name` 为空表示新增；非空且与 `name` 不同表示重命名；
- 新增时若 `name` 已存在返回 409 `[config:mcp_exists]`；重命名目标已存在同样 409；
- `type` 必须为 `stdio` / `http` / `sse`；`stdio` 必须有 `command`，`http/sse` 必须有 `url`；
- 更新时保留已有 `disabled_tools` / `enabled_tools` 及未知字段；
- 响应 `restart_required: true`（MCP 会话只在 server 启动时建立）。

```http
POST /v1/config/mcp/remove
```

```json
{ "name": "filesystem" }
```

- 不存在返回 404；成功后 `restart_required: true`。

---

## 4. Go 实施

### 4.1 文件清单

| 文件 | 动作 |
| --- | --- |
| `internal/config/admin.go` | 新增：全局原文读写、桌面 patch、provider/MCP 合并、校验、slug、备份 |
| `internal/backend/config_admin.go` | 新增：调用 config admin、reload 所有 workspace、publish、revision |
| `internal/proto/config_admin.go` | 新增：请求/响应 DTO |
| `internal/server/config_admin.go` | 新增：HTTP handler、local 校验、错误映射 |
| `internal/server/server.go` | 注册路由 |
| `internal/cmd/config.go` | 新增：`admAgent config check/restore/migrate-legacy` |
| `internal/cmd/root.go` | 注册 `configCmd` |
| 对应 `_test.go` | 按 §4.6 新增 |

### 4.2 `internal/config/admin.go`

实现以下能力（命名可微调，但职责必须一致）：

```go
func (s *ConfigStore) GlobalRaw() (map[string]any, error)
func (s *ConfigStore) UpdateGlobalRaw(fn func(root map[string]any) (changed bool, err error)) (revision uint64, changed bool, err error)
func EnsureGlobalBackup() error
func SlugifyProviderKey(name string) string
```

- `GlobalRaw`：读 `s.globalDataPath`；文件缺失返回空 map；空/非法 JSON 返回错误；
- `UpdateGlobalRaw`：
  - 使用 `lockConfig(ScopeGlobal)`；不要调用会再次加锁的 `atomicWrite`；
  - 读原文，用 `json.Decoder.UseNumber()` 解码到 `map[string]any`（避免大整数变 float）；
  - 调用 `fn`；`changed=false` 时不写盘；
  - 写盘前把当前文件复制到 `path+".bak"`（失败只记日志，不阻断）；
  - 用 `atomicWriteFile` 写入；序列化使用 `json.Encoder`、`SetEscapeHTML(false)`、2 空格缩进、末尾换行；
  - **先释放锁定**，再 `autoReload(context.Background())`（避免与 reload 的 `writeMu` 互相等待）；
    返回 `s.Revision()`；
- `EnsureGlobalBackup`：主文件存在且为合法 JSON、`.bak` 缺失或非法时，原子复制主文件到 `.bak`；
  在 `config.Load` 入口（解析前）调用一次，失败只记日志；
- `SlugifyProviderKey`：与桌面端现有规则一致：只保留 ASCII 字母数字并转小写，空回退 `cloud`。

在 `admin.go` 内实现 typed 逻辑：

- `ReadDesktopConfig() (DesktopConfigView, error)`
- `ApplyDesktopPatch(p DesktopConfigPatch) (changed bool, err error)`
- `ListProviders() ([]ProviderView, error)`
- `UpsertProvider(key string, p ProviderPatch) (created bool, changed bool, err error)`
- `DeleteProvider(key string) (changed bool, activeModelCleared bool, err error)`
- `ListMCP() ([]map[string]any, error)`
- `UpsertMCP(p MCPPatch) (changed bool, err error)`
- `RemoveMCP(name string) (changed bool, err error)`

实现规则按 §3；未知字段必须保留，不得用 typed 结构覆盖整段 JSON。

### 4.3 `internal/backend/config_admin.go`

```go
func (b *Backend) ReloadAllWorkspaces(ctx context.Context) []string
```

- 取 `b.workspaces.Seq2()` 快照，逐个 `ws.Cfg.ReloadFromDisk(ctx)`；
- 每个成功后 `publishConfigChanged(ws)`；
- 失败的 workspace 返回 `[]string{workspaceID}`，不中止其他 workspace；
- **不要 reload `b.cfg`**：`UpdateGlobalRaw` 已 autoReload；`UpdatePreferredModel` 已更新内存；
- handler 在写成功后调用；`reload_errors` 非空时仍返回 HTTP 200（磁盘已生效），
  由前端提示“配置已写入，部分工作区需重启 Agent”。

### 4.4 `internal/server/config_admin.go`

- DTO 放在 `internal/proto/config_admin.go`；JSON 字段名必须与 §3 完全一致（snake_case）；
- 公共响应：
  ```go
  type ConfigMutationResult struct {
      Revision           uint64   `json:"revision"`
      Changed            bool     `json:"changed"`
      RestartRequired    bool     `json:"restart_required,omitempty"`
      Created            *bool    `json:"created,omitempty"`
      ActiveModelCleared bool     `json:"active_model_cleared,omitempty"`
      ReloadErrors       []string `json:"reload_errors,omitempty"`
  }
  ```
  `options` patch 用 `*bool`（`false` 必须可区分于未提供）；`local_provider.model` 用指针字段。
- 注册：

```go
mux.HandleFunc("GET /v1/config/desktop", c.handleGetConfigDesktop)
mux.HandleFunc("PATCH /v1/config/desktop", c.handlePatchConfigDesktop)
mux.HandleFunc("PUT /v1/config/model", c.handlePutConfigModel)
mux.HandleFunc("GET /v1/config/providers", c.handleGetConfigProviders)
mux.HandleFunc("PUT /v1/config/providers/{key}", c.handlePutConfigProvider)
mux.HandleFunc("DELETE /v1/config/providers/{key}", c.handleDeleteConfigProvider)
mux.HandleFunc("GET /v1/config/mcp", c.handleGetConfigMCP)
mux.HandleFunc("PUT /v1/config/mcp", c.handlePutConfigMCP)
mux.HandleFunc("POST /v1/config/mcp/remove", c.handlePostConfigMCPRemove)
```

- 每个 handler 先 `requireLocalRequest(w, r)`；失败 403；
- 写接口统一：config 包写成功 → `b.ReloadAllWorkspaces` → 构造 `ConfigMutationResult`；
- `PUT /v1/config/model` 调 `b.cfg.UpdatePreferredModel(config.ScopeGlobal, req.Model)`，
  然后 `ReloadAllWorkspaces`；比较新旧 model 决定 `changed`；
- 响应使用 `jsonEncode`；不要直接编码 `ConfigStore`。

### 4.5 CLI：`internal/cmd/config.go`

```bash
admAgent config check [--json]
admAgent config restore [--from-backup]
admAgent config migrate-legacy
```

- `check`：不加载完整 config；直接读 `GlobalConfigData()` 与 `.bak`，输出：
  ```json
  {
    "main": { "path": "...", "exists": true, "valid": false, "error": "..." },
    "backup": { "path": "...", "exists": true, "valid": true },
    "action": "restore"
  }
  ```
- `restore`：**先把 `.bak` 读入内存并校验**，再用不带“写前备份”的原子写覆盖主文件；
  绝不能调用会自动把当前损坏主文件复制到 `.bak` 的普通写路径（否则会覆盖唯一可用备份）；
  如需留痕，把损坏主文件另存为 `admAgent.json.corrupt.bak`，不要动 `.bak`；
- `migrate-legacy`：**逐条移植** `src-tauri/src/pages/agent.rs` 的 `migrate_legacy_config`：
  - 旧路径：`os.UserHomeDir()/.config/admAgent/admAgent.json`；
  - 新路径：`config.GlobalConfigData()`；
  - 旧文件含 `migrated_to_localappdata=true` 时跳过；
  - 新旧同路径时跳过；
  - 新文件存在时深合并，新值优先；不存在时复制旧内容；
  - 备份旧文件为 `.migrated.bak`（已存在不覆盖）；
  - 旧位置写 `{"migrated_to_localappdata": true}` 占位；
  - 失败只打印错误，不中断应用启动。

### 4.6 Go 测试

必须覆盖：

- `GlobalRaw` 保留 `$VAR` 模板；空/非法 JSON 报错；
- `UpdateGlobalRaw` 无变化不写盘、不 bump revision；
- `PATCH desktop`：`false` 值、部分字段、vision/proxy 校验、local provider 旧键双写、未知字段保留；
- provider：新增/更新/删除、slug、`models[1:]` 保留、`recent_models` 清理、active model 清理、
  local provider 自动补齐；
- MCP：名称含 `.` / `/`、重命名、未知字段保留、校验；
- 全局写后所有 workspace 收到 reload + `config_changed`；
- 并发 PATCH + provider 写入不损坏 JSON；
- CLI `check/restore/migrate-legacy` 的临时目录用例；
- `.bak` 创建与恢复。

---

## 5. Rust 实施

### 5.1 删除

从 `src-tauri/src/pages/agent.rs` 删除：

- `migrate_legacy_config`、`update_adm_agent_config`、`ConfigFileLock`、`write_json_atomic`、
  `adm_agent_config_file_paths`、`read_valid_backup`、`copy_file_atomic`、
  `ensure_agent_config_backup`、`check_agent_config_corruption`、`init_agent_config_recovery`、
  `notify_config_corrupt`、`restore_agent_config_from_backup`；
- `ensure_adm_agent_config`、`write_agent_vision_model`、`write_agent_proxy`、
  `write_agent_option_bool`、`sync_agent_vision_model`、`sync_agent_proxy`、
  `sync_agent_allow_all_tools`、`sync_agent_project_memory`；
- `add/update/delete_cloud_provider` 与 `add/update/delete_mcp_server_core` 中的文件读写；
- `list_cloud_providers` / `list_mcp_servers` 的文件读取。

保留 `adm_agent_config_dir` 的**只读路径解析**（供 `start_agent_server` 注入
`ADMAGENT_GLOBAL_DATA`），去掉其中的迁移触发；可改名 `adm_agent_global_data_dir`。

### 5.2 新增客户端与进程函数

在 `pages/agent.rs`（或新 `pages/agent_config.rs`）实现：

```rust
async fn agent_config_request(
    client: &agent_http::AgentHttpClient,
    method: &str,
    path: &str,
    body: Option<serde_json::Value>,
) -> Result<serde_json::Value, AppError>;

pub async fn ensure_agent_server_process(
    app: &tauri::AppHandle,
) -> Result<agent_http::AgentHttpClient, AppError>;

pub async fn agent_server_client_if_running(
    app: &tauri::AppHandle,
) -> Option<agent_http::AgentHttpClient>;

pub async fn apply_desktop_agent_config(
    client: &agent_http::AgentHttpClient,
    patch: serde_json::Value,
) -> Result<(), AppError>;

pub async fn apply_global_model(
    client: &agent_http::AgentHttpClient,
    model: serde_json::Value,
) -> Result<(), AppError>;

fn build_local_provider_payload(app: &tauri::AppHandle) -> serde_json::Value;

#[tauri::command]
pub async fn set_agent_model_sync_pending(
    app: tauri::AppHandle,
    pending: bool,
) -> Result<(), AppError>;

#[tauri::command]
pub async fn adopt_agent_model_settings(
    app: tauri::AppHandle,
    provider_key: String,
    model_cfg: serde_json::Value,
) -> Result<(), AppError>;
```

要求：

- `ensure_agent_server_process` 复用现有 `agent_start_lock`，并发调用只 spawn 一次；
  负责复用已运行 server / spawn / health check；**不创建 workspace**；
  健康检查失败时先停止本进程拉起的旧 child，再 spawn；健康时绝不重启；
- 同时提供不加锁的内部 `ensure_agent_server_locked`；`start_agent_server` 必须改为
  “拿一次 `agent_start_lock` → 调 `ensure_agent_server_locked` → 创建 workspace”，
  不得再自己 stop + spawn，避免与配置 API 并发生成两个 sidecar；
- `agent_server_client_if_running` 必须实际探测 `GET /v1/health`（短超时）确认可达后再返回
  client；**不能只用 `server_process_alive`**（无 child 时它返回 true，会把未运行的 server
  当成存活），且绝不启动 sidecar；
- `agent_config_request` 用现有 `agent_http::send`；非 2xx 解析 `{"message":...}` 并返回
  `AppError`；PATCH/PUT/DELETE body 均为 JSON；所有配置写入都必须使用已探测/已 ensure
  的 client，函数本身不得启动 sidecar；
- `build_local_provider_payload` 从 `AppState.model_running` / `model_supports_images` /
  `model_supports_reasoning` / `running_port` / `load_ctx_size` 组装 §3.1 的 `local_provider`；
- `set_agent_model_sync_pending`：在 `config_write_lock` 下读改 `config.json`，只写该字段；
- `adopt_agent_model_settings`：在 `config_write_lock` 下写 ADM `config.json`：
  - `agent_default_provider = provider_key`（由前端按服务端 `model_cfg` 解析后传入）；
  - `agent_thinking_enabled=false` 当 `reasoning_effort` 为 `none` / `off`，否则 true；
  - `agent_reasoning_effort` 在非 none/off 且非空时更新；
  - `agent_temperature` 有值且为 number 时更新。
  该命令不得调用 `save_settings`，避免回环。

在 `lib.rs` 的 `invoke_handler` 注册两个新命令。

### 5.3 `Settings` 字段与 `save_settings`

1. `common/types.rs` 的 `Settings` 末尾新增：
   ```rust
   #[serde(default)]
   pub agent_model_sync_pending: bool,
   ```
2. `AgentProxyConfig` 增加 `PartialEq`（用于 diff）。
3. `save_settings` 签名改为：
   ```rust
   pub async fn save_settings(
       app: tauri::AppHandle,
       settings: Settings,
   ) -> Result<SaveSettingsResult, AppError>;
   ```
   `SaveSettingsResult { agent_sync_error: Option<String> }`。
4. 算法：
   - 在 `config_write_lock` 下读取旧 `Settings` 并写新 `config.json`
     （文件缺失/解析失败用 `Settings::default()`；避免与 pending 命令互相覆盖）；
   - 视觉字段先归一化：空值或 `admAgent/admImage-model` → `admAgent/adm-models`，
     归一化值同时写回 `config.json`；
   - 计算 4 个托管字段是否变化：`agent_vision_model`、`agent_proxy`、
     `agent_allow_all_tools`、`agent_project_memory_sync.unwrap_or(true)`；
   - 无变化 → 返回 `Ok(SaveSettingsResult{agent_sync_error:None})`；
   - 有变化：
     - `agent_server_client_if_running` 为 `None` → 返回
       `agent_sync_error=Some("Agent 服务未运行，已保存到本地，启动后自动同步")`；
     - 有 client → `PATCH /v1/config/desktop`，body 带 4 个字段（vision/proxy/options；
       `project_memory_sync` 用 `unwrap_or(true)`）；失败返回错误字符串；
     - 若响应 `reload_errors` 非空 → `agent_sync_error=Some("配置已写入，部分工作区需重启 Agent")`；
   - 不启动 sidecar，不回滚 `config.json`。

### 5.4 Tauri command 映射

保持命令名与前端调用不变，内部改为 API：

| 命令 | 新实现 |
| --- | --- |
| `list_cloud_providers` | `ensure_agent_server_process` → `GET /v1/config/providers`；映射到现有 `CloudProviderView`（`ctx_size` → `context_window`） |
| `add_cloud_provider` | 沿用 `slugify_provider_key` 生成 key → `PUT /v1/config/providers/{key}` |
| `update_cloud_provider` | `PUT /v1/config/providers/{key}` |
| `delete_cloud_provider` | `DELETE /v1/config/providers/{key}`；返回时含 `active_model_cleared` |
| `list_mcp_servers` | `ensure_agent_server_process` → `GET /v1/config/mcp`；映射到 `McpServerView` |
| `add_mcp_server` / `update_mcp_server` | `PUT /v1/config/mcp`（`original_name` = 原 name） |
| `delete_mcp_server` | `POST /v1/config/mcp/remove`，body `{name}` |

所有命令在无 server 且 ensure 失败时返回明确错误；不得回退到文件读写。

### 5.5 本地模型启动

`sync_local_model_capabilities`：

```text
llama-server 就绪
 → build_local_provider_payload
 → agent_server_client_if_running?
     有 → PATCH /v1/config/desktop {local_provider}
          有活跃 workspace → POST /agent/update
     无 → 直接返回（不启动 sidecar）
```

`PUT /v1/config/model` 若 `provider=local` 且 `providers.local` 不存在，同样补默认 local
provider，保证模型选择不悬空。

### 5.6 启动对齐

`start_agent_server` 重构为：

```text
lock agent_start_lock
  active workspace + 活 SSE 会话存在?
    是 → apply_desktop_agent_config（对齐）→ 返回现有会话
    否 → ensure_agent_server_locked
         → apply_desktop_agent_config（4 个托管字段；vision 空值归一化为内置；
           本地模型运行时的 local_provider）
         → 创建 workspace / 启动 SSE
```

- 不得再调用 `stop_agent_server_internal` 后无条件 spawn；
- 复用已运行 server/workspace 的早退分支也必须执行同一对齐；
- 失败只记日志，不阻止启动。

> 模型 pending 推送和启动采纳由前端负责（见 §6.1），避免 Rust 重复实现模型解析/推理映射。

### 5.7 恢复/迁移

- 在 `ensure_agent_server_locked` 内、spawn 之前执行一次
  `admAgent config migrate-legacy`（进程内 `Once` 只执行一次）；`start_agent_server`
  入口（早退分支之前）也调用同一个 Once 函数；失败只记日志；
- `start_agent_server` 失败时调用 `admAgent config check --json`：
  - `main.valid=false` 且 `backup.valid=true` → 原生对话框询问 → `admAgent config restore`
    → 重试启动一次；
  - 无可用备份 → 只提示主文件路径，不写文件；
- CLI 使用现有 `adm_agent_path(&app)` 指向的 sidecar 二进制；调用时注入与 sidecar 相同的\n  `ADMAGENT_GLOBAL_DATA`；
- 删除前端 `agent-config-restored` 监听及 `handleConfigRestored`，改为“恢复后重启 Agent”的
  启动重试逻辑（若保留事件监听，只能作为重试触发，不得直接写文件）。

### 5.8 Rust 测试

- 删除 `agent.rs` 中依赖 `update_adm_agent_config` / 锁 / 原子写 / 备份恢复的测试；
- 为 `adopt_agent_model_settings`、`set_agent_model_sync_pending`、`Settings` 默认值、
  `save_settings` diff 增加单元测试（临时目录/可注入路径）；
- API client 可用小型 mock HTTP server 测状态码/错误解析；若现有测试设施不支持，至少测 DTO 映射。

---

## 6. 前端实施

### 6.1 启动模型对齐（新增）

在 `src/views/agent/model.js` 新增：

```js
export async function reconcileAgentModelOnStartup()
export async function adoptServerModelFromInfo(info)
```

`reconcileAgentModelOnStartup`：

- 仅当 `S.settings.agent_model_sync_pending === true`；
- 用 `resolveAgentModel(S.settings.agent_default_provider || "local")` 得到 `{provider, model}`；
- 加 `reasoning_effort = getRequestReasoningEffort(...)`；`temperature` 为 number 时带上；
- `api("PUT", "/v1/config/model", { model })`；
- 成功后 `invoke("set_agent_model_sync_pending", { pending: false })` 并更新 `S.settings`；
- 失败保留 pending，`console.warn`，不阻塞 init。

`adoptServerModelFromInfo(info)`：

- 仅当 `S.settings.agent_model_sync_pending !== true` 且 `info.model_cfg` 存在；
- 计算 providerKey：`cfg.provider=="local"` 时为 `"local"`；否则优先用
  `S.providers` 中 `model_id === cfg.model` 的 key，找不到时回退 `cfg.provider + "/" + cfg.model`；
- 更新 `S.settings.agent_default_provider` / `agent_thinking_enabled` /
  `agent_reasoning_effort` / `agent_temperature`；
- `invoke("adopt_agent_model_settings", { providerKey, modelCfg: info.model_cfg })`（失败仅报错）；
- 返回 `true|false`；**不要在 model.js 内 import reasoning/settings_dialog 的 UI 函数**
  （避免 `model.js ↔ reasoning.js` 循环依赖），UI 刷新交给 agent.js。

`agent.js` 接入：

- Phase C 之后、Phase D `/agent/init` 之前：`await reconcileAgentModelOnStartup()`（失败不阻塞）；
- Phase D 获取 `/agent` 成功后：
  ```js
  var adopted = await adoptServerModelFromInfo(info);
  if (adopted) {
    updateModelBtn();
    updateReasoningUI();
    updateSettingsUI();
  }
  ```

### 6.2 模型切换 / 推理强度

`model.js:switchModel`：

1. 设置 `S.settings.agent_default_provider`、`S.settings.agent_model_sync_pending = true`；
2. 调用 `saveSettings()`（持久化 pending 与模型字段）；
3. 用 `PUT /v1/config/model` 替代 `/v1/workspaces/{id}/config/model`；
4. `reloadAgentConfig()`（`/agent/update`，失败时 coordinator 缺失改 `/agent/init`）；
5. 成功后 `invoke("set_agent_model_sync_pending", { pending: false })` 并更新 `S.settings`；
   失败保留 pending，维持现有 `S.pendingModelReload` 重试逻辑；
6. `refreshAgentInfo()`。

`cloud_models.js:reloadActiveModel` 同样改用 `PUT /v1/config/model`。

### 6.3 云端模型页

`src/views/cloud_models.js`：

- 删除 `syncProviderKeyToServer`、`removeProviderFromServer`；
- 新增/修改提交后：`invoke` 已同步写入，只需 `refreshProviders()`；
- 修改当前激活 provider 时，继续调 `reloadActiveModel`（已改全局端点）；
- 删除：`invoke("delete_cloud_provider")` 后，若 `active_model_cleared` 或本地记录为当前，
  把 `agent_default_provider` 设为 `local` 并 `reloadActiveModel("local","localModel")`；
- 列表加载失败时显示“Agent 服务未运行/启动失败”，提供重试；不退回直接读文件。

### 6.4 MCP 面板

`src/views/agent/mcp_dialog.js`：

- 删除 `syncMcpToServer`；
- 保存/删除成功后只 `loadTools()`、关闭弹窗、保留 `promptMcpRestart()`；
- 不因保存额外调用 `/config/set`。

### 6.5 设置保存

- `settings_dialog.js:saveSettings`：把 `S.settings.agent_model_sync_pending` 复制到 `s`；
  `save_settings` 返回 `agent_sync_error` 时用 `showWarning` 提示（不要当致命错误）；
- `settings.js:saveProxy`、`memory.js:applyAutoExtract`：检查返回的 `agent_sync_error`，
  显示“已保存到本地，Agent 启动后同步”；
- `settings_dialog.updateSettingsUI` 不新增字段。

### 6.6 清理

删除以下死代码/调用：

- `mcp_dialog.js:syncMcpToServer`
- `cloud_models.js:syncProviderKeyToServer`、`removeProviderFromServer`
- `agent.js` 中 `agent-config-restored` 监听（按 §5.7 改为重试）
- `model.js:cleanupDuplicatedProviderModels` 保留一个版本，用于清理历史重复 `models`
  （它用 `/config/remove`，不是 Rust 直接写）；后续版本再删。

---

## 7. 兼容 / 发布

- 新 sidecar + 旧桌面：旧桌面仍直接写文件；Go 锁兼容，保留一个版本周期；
- 新桌面 + 旧 sidecar：`GET /v1/config/desktop` 返回 404 → 提示升级，**不回退直接写文件**；
- 构建顺序：`admAgent/build.ps1` → `pnpm agent:push` → `pnpm tauri build`；
- 新 sidecar 向后兼容，桌面端可单独回滚；不能在新桌面上使用旧 sidecar；
- 历史重复 `models` 由前端 cleanup 清理一个版本；旧 Windows 迁移由 Go CLI 完成；
- `.bak` 由 Go 的 `EnsureGlobalBackup` 与写前备份维护，Rust 不再创建/覆盖。

---

## 8. 文档同步

实施完成必须更新：

| 文档 | 内容 |
| --- | --- |
| `doc/server/server-api.md` | 新增 §「全局配置管理 API」及端点表 |
| `doc/desktop/agent-settings.md` | 写入链路改为 `/v1/config/*`，移除 Rust 直写描述 |
| `doc/server/admAgent-server.md` | 单写入者、全局 reload、错误码、CLI |
| `doc/desktop/rust-backend.md` | 删除直接写配置说明，改为 API 客户端 |
| `doc/conventions.md` | 新增错误码/契约字符串 |
| `AGENTS.md` | 文档路由/代码地图补充本计划与 `admAgent config` |

---

## 9. 实施顺序与检查点

### P0 — Go API

1. `internal/config/admin.go` + 测试；
2. `internal/backend/config_admin.go` + 测试；
3. `internal/proto/config_admin.go`、`internal/server/config_admin.go`、路由 + handler 测试；
4. `internal/cmd/config.go` + `root.go` 注册 + CLI 测试。

检查点：

```bash
cd admAgent
go build ./...
go test ./internal/config/... ./internal/server/... ./internal/backend/... ./internal/cmd/... -count=1
```

### P1 — Rust 客户端与设置

1. `Settings` 新字段、`AgentProxyConfig: PartialEq`；
2. 新增 §5.2 客户端/进程/命令；
3. 改写 `save_settings`；
4. `lib.rs` 注册新命令。

检查点：

```bash
pnpm typecheck
pnpm tauri build
```

（Rust 单元测试在 `src-tauri` 下按项目现有方式运行。）

### P2 — 云端模型 / MCP / 本地模型

1. `list_cloud_providers` / `add/update/delete_cloud_provider` 改 API；
2. `list_mcp_servers` / `add/update/delete_mcp_server` 改 API；
3. `sync_local_model_capabilities` 改 API；
4. `start_agent_server` 启动对齐；
5. 前端删除二次同步调用、切换全局模型端点；
6. 删除已无调用方的旧 `sync_*` / `ensure_adm_agent_config`。

检查点：`pnpm typecheck` + 手工回归 §10.3 的 2/3/4。

### P3 — 恢复/迁移与读取收口

1. CLI `check/restore/migrate-legacy` 接入 Rust；
2. 删除 Rust 备份/恢复/迁移代码与旧并发写测试；
3. `list_*` 读取全部走 API（P2 已完成）；
4. 删除死代码。

检查点：`rg` 验收（§10.4）+ 手工回归 6。

### P4 — 前端模型对齐与文档

1. `reconcileAgentModelOnStartup` / `adoptServerModelFromInfo`；
2. `agent.js` 接入；
3. 文档同步；
4. 全量验证。

---

## 10. 验证与验收

### 10.1 Go

```bash
cd admAgent
go build ./...
go test ./internal/config/... ./internal/server/... ./internal/backend/... ./internal/cmd/... -count=1
```

### 10.2 前端 / 打包

```bash
pnpm typecheck
pnpm tauri build
```

### 10.3 手工回归

1. 关闭 Agent，改代理 → 保存提示本地已保存；启动 Agent 后 `admAgent.json` 自动更新；
2. 云端模型新增/修改/删除 → 文件立即更新、列表刷新、当前模型切换正常；
3. MCP 新增/修改/删除 → 保存提示重启 → 重启后生效；
4. 启动本地模型 → `providers.local` 的端口/ctx/能力更新，`/agent/update` 后生效；
5. 删除当前模型 → 回退 local，无悬空 `model`；
6. 手动破坏 `admAgent.json` → 启动失败 → 提示并 `config restore` 恢复；
7. TUI 切换模型后启动桌面 → 桌面采纳服务端模型，不反向覆盖；
8. `agent_model_sync_pending=true` 时启动桌面 → 模型被补推、标志清除。

### 10.4 验收 grep

```bash
rg -n "update_adm_agent_config|write_json_atomic|ensure_adm_agent_config|write_agent_option_bool|write_agent_vision_model|write_agent_proxy" src-tauri/src
```

必须无输出。

```bash
rg -n "list_cloud_providers|list_mcp_servers" src-tauri/src/pages/agent.rs
```

实现中只能调用 HTTP API，不得出现读取 `admAgent.json` 的文件操作。

### 10.5 Definition of Done

- 新 API 全部实现并有 Go 测试；
- Rust 正常路径无 `admAgent.json` 直接读写；
- 前端不再直接同步 `/config/set` 标量；
- 启动对齐、pending 模型、TUI 采纳均有手工回归；
- 旧 `/config/*` 端点仍可用；
- 文档同步完成；
- `go build ./...`、相关 `go test`、`pnpm typecheck`、`pnpm tauri build` 全绿。

---

## 11. 已知坑（实施时逐条检查）

1. **不要用 `/config/set` 写 provider/MCP 对象**：数组会与文件合并产生重复；新 API 必须直接改全局文件。
2. **不要用 `save_settings` 做启动采纳**：会再次触发 `PATCH /v1/config/desktop`；用
   `adopt_agent_model_settings` / `set_agent_model_sync_pending`。
3. **并发启动**：`ensure_agent_server_process` 与 `start_agent_server` 都必须拿
   `agent_start_lock`，否则会 spawn 两个 sidecar。
4. **MCP 名称**：删除走 JSON body，不要把名称拼进路径/query。
5. **旧键双写**：`ctx_size`/`context_window`、`output_tokens`/`default_max_tokens` 同时写；
   `GET` 读新键优先、旧键兜底。
6. **provider 合并**：只改桌面暴露字段，保留 `extra_headers` / `extra_body` /
   `provider_options` / `models[1:]` / `disabled_tools` / `enabled_tools`。
7. **MCP 仍要重启**：保存接口只写配置，不重建 MCP 会话；`restart_required=true`。
8. **server 未运行**：provider/MCP 读写先 ensure；设置项与本地模型能力不要主动启动 sidecar。
- **reload 失败**：文件已写成功时仍返回 200 + `reload_errors`；前端提示重启，不重试写盘。
10. **路径一致性**：所有 CLI 调用注入 `ADMAGENT_GLOBAL_DATA`，与 sidecar 指向同一文件。
