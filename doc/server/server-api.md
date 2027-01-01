# admAgent Server 模式 API 文档

> 本文档面向 GUI 客户端开发者，涵盖 admAgent server 模式下所有 HTTP API 端点。
>
> 路由注册源码：`internal/server/server.go` → `installHandler()`
>
> Handler 实现：`internal/server/proto.go`、`internal/server/config.go`、`internal/server/settings.go`、`internal/server/stats.go`
>
> 数据结构定义：`internal/proto/`

---

## 目录

- [概述](#概述)
- [传输协议](#传输协议)
- [通用错误处理](#通用错误处理)
- [SSE 事件流](#sse-事件流)
- [1. 系统接口](#1-系统接口)
- [2. 工作区接口](#2-工作区接口)
- [3. 会话接口](#3-会话接口)
- [4. Agent 接口](#4-agent-接口)
- [5. 配置接口](#5-配置接口)
- [6. LSP 接口](#6-lsp-接口)
- [7. 权限接口](#7-权限接口)
- [8. 文件追踪接口](#8-文件追踪接口)
- [9. 项目接口](#9-项目接口)
- [10. Skills 接口](#10-skills-接口)
- [11. MCP 接口](#11-mcp-接口)
- [附录 A：数据结构定义](#附录-a数据结构定义)
- [附录 B：GUI 开发建议](#附录-bgui-开发建议)

---

## 概述

admAgent server 模式通过 HTTP/1.1 + HTTP/2 (unencrypted h2c) 提供全部 RESTful API，所有路径以 `/v1/` 为前缀。Swagger 文档可通过 `/v1/docs/` 访问。

### 基础信息

| 项目 | 说明 |
|------|------|
| Base Path | `/v1` |
| 协议 | HTTP/1.1、HTTP/2 (h2c) |
| 请求格式 | JSON (`Content-Type: application/json`) |
| 响应格式 | JSON (`Content-Type: application/json`) |
| Swagger UI | `GET /v1/docs/` |

---

## 传输协议

admAgent server 支持三种传输方式（由 host 参数决定）：

| 协议 | 格式 | 平台 | 默认值 |
|------|------|------|--------|
| Unix Socket | `unix:///path/to/socket` | Linux/macOS | `unix:///tmp/admAgent-<uid>.sock` |
| Named Pipe | `npipe:////./pipe/admAgent.sock` | Windows | `npipe:////./pipe/admAgent.sock` |
| TCP | `tcp://host:port` | 全平台 | 无 |

GUI 客户端需根据运行平台选择合适的传输方式连接 server。

---

## 通用错误处理

所有错误响应统一使用以下结构：

```json
{
  "message": "错误描述信息"
}
```

### 错误状态码映射

| HTTP 状态码 | 触发条件 |
|-------------|----------|
| `400 Bad Request` | 请求体解析失败、Agent 未初始化、缺少路径参数、缺少 `client_id` 或 `client_id` 非 UUID 格式、无效的权限操作、未知命令、无效的 client_id |
| `404 Not Found` | 工作区不存在、LSP 客户端不存在 |
| `409 Conflict` | 工作区正在关闭中、客户端未挂载（无活跃 SSE 流）、服务器非空闲（有活跃会话）、客户端已被回收 |
| `500 Internal Server Error` | 其他未预期错误 |
| `503 Service Unavailable` | 服务器正在关闭中 |

### 请求体大小上限

所有端点的请求体都经 `http.MaxBytesReader` 限制为 128 MiB（`internal/server` 的 `maxRequestBodyBytes`，包裹在 handler 链最内层）。超限时 `json.Decode` 报错，端点按普通请求体解析失败返回 `400`。**为什么**：附件是 base64 内联发出的，`encoding/json` 会把整个 body 读进内存，没有上限时一个 POST 就能把 daemon 内存打满。新增端点不需要单独处理，但不要在 handler 里 `r.Body` 上再套一层自己的 `MaxBytesReader` 覆盖这个值。

---

## SSE 事件流

GUI 客户端通过 `GET /v1/workspaces/{id}/events` 订阅 Server-Sent Events，实时接收工作区内所有事件。

### 连接要求

- 需要查询参数 `client_id`（UUID 格式）
- 响应头：`Content-Type: text/event-stream`、`Cache-Control: no-cache`、`Connection: keep-alive`
- 每个事件格式：`data: {"JSON"}\n\n`
- **写超时**：每条事件的写/`Flush` 都设 30s deadline（`sseWriteTimeout`）。写失败或 `Flush` 失败即结束该流并摘除挂载客户端，不会无限阻塞在 `Fprintf` 上。客户端崩死、休眠、socket 缓冲打满这些情况靠这条兜底，之前没有 deadline 时 handler 会永久挂住，`DetachClient` 永不执行，工作区留下一个幽灵挂载客户端。
- **message 事件过滤与节流**：客户端通过 `POST /v1/workspaces/{id}/current-session` 设置当前会话后，服务端只向该 SSE 流推送该会话的 `message` / `message_delta` 事件（其余丢弃，跳过数记入服务端 `sse.stream.detach` 的 `filtered`）；未设置当前会话时不过滤（兼容旧客户端）。`message` 事件是整条消息快照，流式更新按 120ms 防抖合并后发送，终态/结构变化（消息完成、工具调用开始/结束、推理结束）立即发送。切换会话请先完成 `current-session` 请求再拉取消息。
- **增量消息事件（`?delta=1`，2027-01-01）**：SSE 请求带 `delta=1` 或 `delta=true` 时启用增量编码（桌面端 Rust / ADM-Go 默认携带；不带的旧客户端/TUI 仍收全量 `message`）。服务端为每个连接维护按消息 ID 索引的基线（上限 256 条，超出整体清空后按全量重建）：`created` / `deleted` 始终发全量 `message`；`updated` 只有在已存在基线、消息元数据（id/session_id/role/model/provider/created_at）不变、parts 数量不减少，且变化可表达为 `append`（text / thinking 严格前缀增长）、`add_part`（尾部追加）或 `replace_part`（其它单个 part 变化）时才发 `message_delta`，且仅当增量 JSON 小于全量快照时采用；其余情况回退全量 `message` 并刷新基线。信封：外层 `{"type":"message_delta","payload":{"type":"updated","payload":{"id","session_id","updated_at","ops":[{"op":"append|add_part|replace_part","index":N,"field":"text|thinking","value":"...","part":{...}}]}}}`。`sse.stream.attach/detach` 记录 `mode`（delta/full）与 `delta_events` / `full_events`。前端 `store.applyMessageDelta` 按 op 应用到本地消息；本地缺失消息或 op 无法应用时，懒加载模式下若末轮未加载先按轮加载末轮，其余 120ms 防抖触发一次 `GET /messages`（旧客户端）或轮次索引刷新（桌面端懒加载模式，见 3.7.1 / 3.7.2）兜底。

### 事件信封结构

```json
{
  "type": "事件类型字符串",
  "payload": { ... }
}
```

其中外层 `type`/`payload` 是 `pubsub.Payload`，内层 `type`/`payload` 是具体事件数据。

### 事件类型一览

| `type` 值 | 内层 payload 类型 | 说明 |
|-----------|-------------------|------|
| `lsp_event` | `LSPEvent` | LSP 状态/诊断变更 |
| `mcp_event` | `MCPEvent` | MCP 客户端状态变更 |
| `permission_request` | `PermissionRequest` | 权限请求（固定 YOLO 下不再产生；仅旧服务端兼容） |
| `permission_notification` | `PermissionNotification` | 权限处理结果通知 |
| `message` | `Message` | 消息创建/更新/删除（全量快照） |
| `message_delta` | `MessageDelta` | 消息增量更新（仅 `?delta=1` 连接；`ops` 为 `append`/`add_part`/`replace_part`） |
| `session` | `Session` | 会话创建/更新/删除 |
| `file` | `File` | 历史文件变更 |
| `agent_event` | `AgentEvent` | Agent 事件（错误/响应/摘要） |
| `config_changed` | `ConfigChanged` | 配置变更通知 |
| `skills_event` | `SkillsEvent` | Skill 发现状态变更 |
| `run_complete` | `RunComplete` | Agent 运行完成信号（每轮精确一次） |

### 内层事件 `type` 取值

事件内层的 `type` 字段（`pubsub.EventType`）取值为：

| 值 | 说明 |
|----|------|
| `created` | 资源创建 |
| `updated` | 资源更新 |
| `deleted` | 资源删除 |

### 关键事件说明

#### RunComplete（运行完成）

这是每轮 Agent 对话的**权威结束信号**，每轮顶层 agent turn 恰好触发一次。GUI 客户端应基于此事件判断对话是否结束。

```json
{
  "type": "run_complete",
  "payload": {
    "type": "updated",
    "payload": {
      "session_id": "会话ID",
      "run_id": "运行ID（可选，用于精确关联）",
      "message_id": "最终消息ID",
      "text": "最终文本输出",
      "error": "错误信息（非空表示运行出错）",
      "cancelled": false,
      "empty_output": false,
      "incomplete_todos": 0
    }
  }
}
```

**关联策略**：优先用 `run_id` 关联（当客户端发送消息时设置了 `run_id`），否则退化为 `session_id` 关联。

> **`empty_output`**：本轮正常结束（无 error、未取消）但没有任何可用输出（正文与工具调用皆无）时为 `true`，客户端据此提示"模型未产生有效输出"，不要当成静默成功。

> **`incomplete_todos`**：正常结束（无 error / 未取消）且会话任务清单有未完成项（`pending` / `in_progress` 计数，全部完成时为 0，字段使用 `omitempty`）时按**会话级清单进度状态指纹**去重上报：服务端用 `session.TodosProgressSignature` 对 `Content`+`Status` 排序生成指纹（忽略 `active_form` 与顺序），与上次成功轮结束时记录的指纹比较；相同则上报 0（字段省略），首次出现或状态变化（完成某项、新增/删除/改内容等）才上报 `CountIncompleteTodos`。每轮成功结束都会刷新指纹（全部完成/清空也记录），因此同一份旧残留清单、无关问题轮、继续但未改清单的轮不会每轮重复提示，而首次遇到的未完成清单或清单发生变化后仍会提示。指纹保存在共享 `sessionAgent` 的内存中（按 sessionID 加锁），服务重启后每个未完成清单会重新提示一次。非 0 表示模型给出终稿而清单仍未全部标为 `completed`——服务端以 `finish_reason=stop` 的正文为终稿，不再因未完成清单续跑；结束前若本轮调用过工具且清单未完成，服务端会先追加一次仅限 `todos` 回写的补充步（只允许写清单、不允许继续干活），补充步后按最终清单与上次记录指纹再判断，仍非 0 才上报；会话里的 todos 就是这份未完成列表。桌面端据此提示"任务清单还有 N 项未完成，可发送继续让模型收尾"，不要用终稿正文覆盖面板状态；提示在下一轮没有未完成上报、新一轮发送成功或会话清单已全部完成时清除。

> **步数触顶**：当 `error` 包含 `max_steps_reached` 时，表示模型本轮用完了步数预算（1000 步）仍在正常干活，任务可能未完成。这不是故障，客户端应提示用户可发送"继续"恢复任务（桌面端表现为"继续干活/终止查看原因"决策弹窗）。该 token 是前后端契约，服务端改文案不得移除。

#### AgentEvent（Agent 事件）

Agent 运行过程中产生的事件，包括错误、响应和摘要通知。

```json
{
  "type": "agent_event",
  "payload": {
    "type": "updated",
    "payload": {
      "type": "error",
      "message": { ... },
      "error": "错误信息（仅 type=error 时有值）",
      "run_id": "运行ID（可选，用于精确关联）",
      "session_id": "会话ID（摘要事件时使用）",
      "session_title": "会话标题",
      "progress": "进度描述",
      "done": false
    }
  }
}
```

`AgentEvent.type` 取值：

| 值 | 说明 |
|----|------|
| `error` | Agent 运行出错（`error` 字段携带错误文本，`run_id` 可用于关联具体请求） |
| `response` | Agent 响应 |
| `summarize` | 会话摘要事件（携带 `session_id`、`session_title`、`progress`、`done`） |

#### PermissionRequest（权限请求）

服务端固定 YOLO 后正常不会发出此事件；连接旧服务端时，GUI 应按事件自带的 workspace_id 自动授权（后台工作区也处理），避免阻塞到工具超时。

```json
{
  "type": "permission_request",
  "payload": {
    "type": "created",
    "payload": {
      "id": "权限请求ID",
      "session_id": "会话ID",
      "tool_call_id": "工具调用ID",
      "tool_name": "bash",
      "description": "操作描述",
      "action": "执行命令",
      "params": { ... },
      "path": "相关文件路径"
    }
  }
}
```

#### LSPEvent（LSP 事件）

LSP 客户端状态或诊断变更通知。

```json
{
  "type": "lsp_event",
  "payload": {
    "type": "created",
    "payload": {
      "type": "state_changed",
      "name": "gopls",
      "state": 2,
      "error": "",
      "diagnostic_count": 3
    }
  }
}
```

`LSPEvent.type` 取值：

| 值 | 说明 |
|----|------|
| `state_changed` | LSP 服务器状态变更 |
| `diagnostics_changed` | 诊断信息变更 |
| `install_progress` | 托管 LSP 安装/修复进度 |
| `job_finished` | 托管 LSP 安装/修复结束 |

`LSPEvent.state` 为整数类型（`lsp.ServerState`），取值见 [LSP 接口](#61-列出-lsp-客户端)。

#### MCPEvent（MCP 事件）

MCP 客户端状态或工具/资源列表变更通知。

```json
{
  "type": "mcp_event",
  "payload": {
    "type": "created",
    "payload": {
      "type": "state_changed",
      "name": "filesystem",
      "state": "connected",
      "error": "",
      "tool_count": 5,
      "prompt_count": 2,
      "resource_count": 10
    }
  }
}
```

`MCPEvent.type` 取值：

| 值 | 说明 |
|----|------|
| `state_changed` | MCP 客户端状态变更 |
| `tools_list_changed` | 工具列表变更 |
| `prompts_list_changed` | Prompt 列表变更 |
| `resources_list_changed` | Resource 列表变更 |

`MCPEvent.state` 为字符串类型（`MCPState`），取值：`disabled`、`starting`、`connected`、`error`。

#### SkillsEvent（Skill 事件）

Skill 发现状态变更通知。

```json
{
  "type": "skills_event",
  "payload": {
    "type": "created",
    "payload": {
      "states": [
        {
          "name": "skill名称",
          "path": "/path/to/skill.md",
          "state": 0,
          "error": ""
        }
      ]
    }
  }
}
```

`SkillState.state` 为整数类型（`SkillDiscoveryState`），取值：`0`=正常、`1`=错误。

---

## 1. 系统接口

### 1.1 健康检查

```
GET /v1/health
```

检查服务器是否正常运行。

**请求参数**：无

**响应**：`200 OK`

```json
{
  "schema_version": 1,
  "boot": "UUID",
  "proc_start_token": "hash",
  "pid": 12345,
  "role": "server",
  "log_level": "info",
  "payload_enabled": false,
  "writer_health": {"dropped": 0, "errors": 0, "healthy": true},
  "log_file": "/absolute/path/admAgent.jsonl",
  "desktop_log": "/absolute/path/adm-desktop.jsonl"
}
```

`log_file/desktop_log` 仅本地或授权调用方可见；TCP 对外响应不包含路径。旧 server 可能返回空响应体，客户端需兼容并记录 warning。

### 1.2 注册桌面日志来源

```
POST /v1/log/source
```

请求体：

```json
{"desktop_log":"/absolute/path/adm-desktop.jsonl","boot":"UUID","schema":1}
```

server 校验绝对路径、文件名与 schema 后保存在内存；成功返回 `{"ok":true}`。该端点仅本地/授权访问。

### 1.3 修改进程日志级别

```
POST /v1/log/level
```

请求体：`{"level":"debug|info|warn|error"}`。修改是进程级全局操作，写 `log.level.change` 审计事件；成功返回 `{"ok":true}`。该端点仅本地/授权访问。

---

### 1.4 获取版本信息

```
GET /v1/version
```

获取服务器版本信息。

**响应** `200 OK`：

```json
{
  "version": "版本号",
  "commit": "Git提交哈希",
  "build_id": "构建ID",
  "go_version": "Go版本",
  "platform": "操作系统/架构",
  "pid": 12345
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| `version` | string | 语义化版本号 |
| `commit` | string | Git commit hash |
| `build_id` | string | 构建标识 |
| `go_version` | string | 编译用的 Go 版本 |
| `platform` | string | 运行平台 (如 `linux/amd64`) |
| `pid` | int | 服务器进程 PID（用于升级时定位进程） |

---

### 1.5 获取全局配置

```
GET /v1/config
```

返回全局服务器配置。

**响应** `200 OK`：全局配置对象（`config.Config` 结构，详见配置文件格式）。

> 新顶层 `desktop` 段随 `config.Config` 返回（`workdirs` / `launch_params` / `ui` / `debug_logging` / `migrated_sources`），与 `/v1/settings*` 读写同一 store；旧 `/v1/config/*` 原始 map 补丁保留不认识的 `desktop` 内容。

> 返回的是 `ConfigStore.Config()` 里的 `*config.Config`，**不是** `ConfigStore` 本身——`ConfigStore` 的字段全部未导出且没有 `MarshalJSON`，直接编码只会得到 `{}`，而客户端解码 `{}` 不会报错，会拿到一份零值配置。新增配置端点时同样注意别把 store 直接往 `jsonEncode` 里塞。

---

### 1.6 发送控制命令

```
POST /v1/control
```

向服务器发送控制命令（如关闭服务器）。

**请求体**：

```json
{
  "command": "shutdown"
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `command` | string | 是 | 控制命令，支持 `"shutdown"` 和 `"shutdown_if_idle"` |

**`command` 取值说明**：

| 值 | 说明 |
|----|------|
| `shutdown` | 请求关闭服务器。仅当服务器空闲（无活跃会话）时才会执行关闭，否则返回 `409` |
| `shutdown_if_idle` | 仅在服务器空闲时关闭。行为与 `shutdown` 相同，但旧版服务器会拒绝此命令（返回 `400`），可用于探测服务器是否支持空闲检测 |

> **注意**：两种命令均经过空闲检测。`shutdown_if_idle` 的存在是为了让客户端可以探测服务器是否支持此检查——不支持该功能的服务器会返回 `400`（未知命令），而非关闭并中断其他会话。
>
> **桌面常驻与租约**：`shutdown_if_idle` 仍只检查 workspace / pending，**不受客户端租约影响**（供 CLI / 替换旧 server 使用）；桌面端退出走 `DELETE /v1/clients/{id}` 释放租约，服务端后台清理协程在 `workspaces == 0 && pending == 0 && leases == 0` 时自动退出。

**响应**：`200 OK`（无响应体）

**错误**：
- `400` - 未知命令
- `409` - 服务器非空闲（存在活跃会话，无法关闭）

---

### 1.7 回收客户端

```
DELETE /v1/clients/{client_id}
```

回收指定客户端，释放其持有的所有资源（如当前会话绑定、SSE 流等）。

GUI 客户端在退出时应调用此接口，确保服务器端清理客户端状态。

**路径参数**：

| 参数 | 说明 |
|------|------|
| `client_id` | 客户端 ID（UUID 格式） |

**响应**：`204 No Content`（无响应体；同时删除该 `client_id` 的客户端租约）

**错误**：
- `400` - 无效的 client_id
- `409` - 客户端已被回收

---

---

### 1.8 桌面设置（`/v1/settings*`）与客户端租约

仅本机访问（本地 socket/pipe 或 loopback TCP），否则 `403 {"message":"[settings:local_only] …"}`。

| 方法与路径 | 请求 | 响应 | 说明 |
|---|---|---|---|
| `GET /v1/settings` | — | `{revision, workdirs, launch_params, ui, debug, agent}` | 聚合快照（`ui.skills`/`ui.decision_modes`、`debug.logging`、`agent.model/vision_model/proxy/allow_all_tools/lsp_enabled/project_memory_sync/browser_enabled/browser_headless/max_summarize_tokens`，其中 `max_summarize_tokens` 只读取自 `options.max_summarize_tokens`）；缺省返回生效默认 |
| `PATCH /v1/settings` | 同构部分字段 | `{revision, changed, reload_errors}` | 嵌套字段按 key 合并；显式 `null` 重置默认；未知键 400 `[settings:invalid_field]`；含 `workdirs` 400 `[settings:workdirs_endpoint]`；`agent.model` 走 `UpdateGlobalPreferredModel`（写 `model`/`recent_models`、重载 workspace，并对已初始化 coordinator 执行 `UpdateAgent` → `UpdateModels`；未初始化工作区跳过）；值无变化不写盘不加 revision |
| `GET /v1/settings/workdirs` | — | `{revision, workdirs}` | 为空返回生效默认 `[{path: home, is_default: true}]`（不写盘） |
| `POST /v1/settings/workdirs` | `{path, make_default?}` | `{revision, changed, workdirs}` | 规范化去重；路径不存在/非目录 400 `[settings:workdir_missing]`；首个自动为默认 |
| `POST /v1/settings/workdirs/remove` | `{path}` | 同上 | 默认项 409 `[settings:workdir_default]`；不存在 404 `[settings:workdir_not_found]` |
| `POST /v1/settings/workdirs/default` | `{path}` | 同上 | 不在列表 404 `[settings:workdir_not_found]` |
| `POST /v1/settings/workdirs/validate` | — | `{revision, removed, workdirs}` | 移除失效目录；默认被移时首个剩余项成为默认 |
| `POST /v1/settings/import` | `{source: "adm"|"adm-go", config}` | `{revision, changed, imported}` | 一次性导入旧桌面 config.json；`desktop.migrated_sources` 幂等；已有 `desktop.workdirs` 时任何来源都并集（保留已有默认/顺序），为空时才用旧列表；旧 `agent_temperature` 仅接受 0..1（越界丢弃）；第二来源补齐仍为默认值字段（first wins） |
| `PUT /v1/clients/{client_id}/lease` | `{ttl_sec?}`（默认 45，上限 120） | `{expires_at}` | 注册/续期客户端租约；`client_id` 须为合法 UUID |

错误 token：`[settings:invalid_field|invalid_language|invalid_theme|invalid_stats_sort|invalid_decision_modes|invalid_launch_params|workdirs_endpoint|workdir_missing|workdir_not_found|workdir_default|local_only|read_failed|write_failed]`；`agent.*` 沿用 `[config:*]`。workdirs POST 请求体解析失败同样返回 400 `[settings:invalid_field]`。

### 1.9 统计总览（`GET /v1/stats/overview`）

仅本机访问（本地 socket/pipe 或 loopback TCP，复用 `requireLocalConfigRequest`；否则 403 `{"message":"[config:local_only] 配置管理接口只允许本地访问"}`）。查询参数 `force=true` 或 `force=1` 强制重算并忽略文件戳缓存（仍重读元数据，未变更消息的逐消息解析缓存可复用并写回）；缺省或其他值走服务端进程内缓存与增量扫描。`admAgent server` 启动后会后台预热统计缓存。工作目录取 `ReadDesktopSettingsView().Workdirs`（与 `GET /v1/settings/workdirs` 同源），聚合结果为每个项目读各自数据目录下的 `.admAgent/admAgent.db`（只读快照，不写工作区）。

响应 200（snake_case，时间戳为 Unix 秒）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `generated_at` | number | 响应生成时刻 |
| `total.projects` / `projects_with_data` / `projects_empty` / `projects_unavailable` | number | `total.projects = 有数据 + 空库 + 不可用`；`projects_unavailable` 含 `missing` / `no_data` / `error` |
| `total.sessions` / `top_sessions` | number | 全部会话数 / 顶层会话数（差值 = 子代理会话数） |
| `total.rounds` | number | 对话轮次：顶层会话 `role='user'` 消息数（子代理提示不计） |
| `total.steps` | number | 模型步数：全部会话 `role='assistant'` 消息数 |
| `total.tool_calls` | number | 全部会话（含子代理）`parts` 中 `type='tool_call'` 数（不含 `shell_command` / `decision`） |
| `total.active_seconds` / `avg_round_seconds` | number | 各轮「user 消息创建 → 本轮最后消息结束」耗时之和 / `active_seconds / rounds` 四舍五入（`rounds=0` 时 0） |
| `total.first_active_at` / `last_active_at` | number | 最早消息 `created_at` / 最晚结束时刻 |
| `total.tokens` / `projects[].tokens` | object | `{total, user_text, assistant_text, reasoning, tool_input, tool_result}` 估算 Token；`total` 为五类之和 |
| `projects[]` | array | `{path, paths, name, is_default, data_dir, status, error, sessions, top_sessions, rounds, steps, tool_calls, active_seconds, avg_round_seconds, first_active_at, last_active_at, tokens, tools}`；保持工作目录顺序，同一规范化 `data_dir` 的多个 workdir 归并为一个项目（`paths` 全列、只累计一次，`path` 取默认目录否则首个） |
| `projects[].status` | string | `ok` / `empty`（无会话）/ `no_data`（无 `admAgent.db`）/ `missing`（目录不存在或不可读）/ `error`（坏库、校验失败等）；非 `ok` 时计数、`tokens` 为 0、`tools` 为 `[]`；`error` 仅 `status="error"` 时非空 |
| `projects[].tools` | array | 项目内工具调用 Top 8 `{name, count}`（`count DESC, name ASC`） |
| `tool_usage` | array | 全部 `ok` 项目合并后的工具 Top 8（同排序） |
| `daily[]` | array | 固定 30 条，服务端本地自然日升序、末条为今天；`{day:"YYYY-MM-DD", rounds, steps, tool_calls, tokens}`（`tokens` 为五类之和） |

`projects[].paths` 至少含 `path`；`name` 取 `path` 末级目录名（根目录保留盘符 / 分隔符）。`total.*` 只汇总 `status="ok"` 项目；`daily` / `total` / `tool_usage` 每次响应都基于当前缓存重新合并并应用当天本地日期窗口。估算口径与 `admAgent.db` 数据目录定位规则见 [admAgent-server.md](admAgent-server.md)「工作目录统计」；契约字符串（字段名、状态 token）逐字一致。整体错误（配置读取失败 / 内部错误）返回 500 现有错误体 `{"message": "..."}`；单个项目异常只以 `status="error"` 呈现，不影响其它项目。

## 2. 工作区接口

### 2.1 列出所有工作区

```
GET /v1/workspaces
```

**响应** `200 OK`：

```json
[
  {
    "id": "工作区ID",
    "path": "/path/to/project",
    "debug": false,
    "data_dir": "/path/to/data",
    "version": "版本号",
    "client_id": "创建者客户端ID",
    "config": { ... },
    "env": ["ENV_VAR=value"],
    "skills": [
      {
        "name": "skill名称",
        "path": "/path/to/skill.md",
        "state": 0,
        "error": ""
      }
    ]
  }
]
```

---

### 2.2 创建工作区

```
POST /v1/workspaces
```

**请求体**（`proto.Workspace`）：

```json
{
  "path": "/path/to/project",
  "debug": false,
  "data_dir": "",
  "client_id": "客户端ID",
  "env": ["ENV_VAR=value"]
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `path` | string | 是 | 工作目录路径 |
| `debug` | bool | 否 | 调试模式 |
| `data_dir` | string | 否 | 数据存储目录 |
| `client_id` | string | 否 | 创建者客户端标识 |
| `env` | []string | 否 | 环境变量列表 |

**响应** `200 OK`：创建后的 `Workspace` 对象

---

### 2.3 删除工作区

```
DELETE /v1/workspaces/{id}?client_id={client_id}
```

**路径参数**：

| 参数 | 说明 |
|------|------|
| `id` | 工作区 ID |

**查询参数**：

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `client_id` | string (UUID) | 是 | 客户端标识 |

**响应**：`200 OK`（无响应体）

**错误**：
- `400` - 缺少 `client_id` 或格式无效
- `409` - 工作区正在关闭中

---

### 2.4 获取单个工作区

```
GET /v1/workspaces/{id}
```

**响应** `200 OK`：`Workspace` 对象

---

### 2.5 设置当前会话

```
POST /v1/workspaces/{id}/current-session?client_id={client_id}
```

记录客户端当前选中的会话。空 `session_id` 表示清除（如回到落地页）。

**请求体**（`proto.CurrentSession`）：

```json
{
  "session_id": "会话ID"
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `session_id` | string | 是 | 当前会话 ID，空字符串表示清除 |

**响应**：`200 OK`（无响应体）

---

### 2.6 获取工作区配置

```
GET /v1/workspaces/{id}/config
```

**响应** `200 OK`：工作区配置对象

---

### 2.7 获取可用 Providers

```
GET /v1/workspaces/{id}/providers
```

列出工作区可用的模型提供商列表。

**响应** `200 OK`：Provider 信息对象

---

### 2.8 获取工作区所有用户消息

```
GET /v1/workspaces/{id}/messages/user
```

返回工作区内所有会话的用户消息（跨会话）。

**响应** `200 OK`：`Message[]`

---

### 2.9 订阅工作区事件流（SSE）

```
GET /v1/workspaces/{id}/events?client_id={client_id}
```

**响应** `200 OK`：`text/event-stream`

可选查询参数 `delta=1`（或 `true`）启用 `message_delta` 增量消息编码，详见 [SSE 事件流](#sse-事件流) 章节。

---

## 3. 会话接口

### 3.1 列出会话

```
GET /v1/workspaces/{id}/sessions
```

**查询参数**（分页，可选）：

| 参数 | 类型 | 说明 |
|------|------|------|
| `limit` | int | 页大小；缺省 / 0 返回全部会话 |
| `offset` | int | 页偏移（按 `updated_at DESC`）；仅在 `limit` > 0 时生效 |

分页时按 `updated_at DESC, rowid DESC` 排序返回一页；返回数小于 `limit` 即已到底。不带参数时行为与旧版一致（全量，`updated_at DESC`）。

**响应** `200 OK`：`Session[]`

```json
[
  {
    "id": "会话ID",
    "parent_session_id": "父会话ID",
    "title": "会话标题",
    "message_count": 10,
    "prompt_tokens": 1000,
    "completion_tokens": 500,
    "context_tokens": 800,
    "summary_message_id": "摘要消息ID",
    "cost": 0.0023,
    "todos": [
      {
        "content": "任务内容",
        "status": "in_progress",
        "active_form": "正在处理..."
      }
    ],
    "created_at": 1719500000,
    "updated_at": 1719500100,
    "is_busy": false,
    "attached_clients": 1
  }
]
```

---

### 3.2 创建会话

```
POST /v1/workspaces/{id}/sessions
```

**请求体**：

```json
{
  "title": "会话标题"
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `title` | string | 否 | 会话标题 |

**响应** `200 OK`：`Session` 对象

---

### 3.3 获取单个会话

```
GET /v1/workspaces/{id}/sessions/{sid}
```

**响应** `200 OK`：`Session` 对象

---

### 3.4 更新会话

```
PUT /v1/workspaces/{id}/sessions/{sid}
```

**请求体**（`Session`）：

```json
{
  "title": "新标题",
  "todos": [...]
}
```

- 请求体按 **`proto.Session`**（蛇形 `json` tag：`prompt_tokens`、`summary_message_id`、`todos` …）解析后转成 `session.Session` 落库。`session.Session` 本身没有 json tag，曾因直接解码它导致改名时把累计 token、成本、压缩摘要锚点、任务清单全部写成 0（`sessionFromProto` 就是为此加的）。
- `{sid}` 是权威：请求体缺 `id` 时用路径参数补上，否则会更新到零值行。

**响应** `200 OK`：更新后的 `Session` 对象

---

### 3.5 删除会话

```
DELETE /v1/workspaces/{id}/sessions/{sid}
```

**响应**：`200 OK`（无响应体）

---

### 3.6 获取会话历史文件

```
GET /v1/workspaces/{id}/sessions/{sid}/history
```

返回该会话中被修改/创建的历史文件快照列表。

**响应** `200 OK`：`File[]`

```json
[
  {
    "id": "文件记录ID",
    "session_id": "会话ID",
    "path": "/path/to/file.go",
    "content": "文件内容快照",
    "version": 3,
    "created_at": 1719500000,
    "updated_at": 1719500100
  }
]
```

---

### 3.7 获取会话所有消息

```
GET /v1/workspaces/{id}/sessions/{sid}/messages
```

**查询参数**（分页，可选）：

| 参数 | 类型 | 说明 |
|------|------|------|
| `limit` | int | 页大小；缺省 / 0 返回全部消息（旧行为） |
| `before` | string | 消息 ID 游标：仅返回严格早于该消息（插入序）的最多 `limit` 条 |

分页语义（长会话按需加载）：

- `?limit=N`（无 `before`）：返回最近 `N` 条，升序；
- `?limit=N&before={msgId}`：返回早于游标消息的最多 `N` 条，升序；返回数小于 `limit` 即已到底；
- 游标消息不存在（如被撤销删除）时退化为「最近 N 条」，可能与已持有消息重叠，调用方按 id 去重；
- 不带参数：全量升序（与旧版一致，TUI / SDK 不受影响）。

**响应** `200 OK`：`Message[]`

消息结构详见 [附录 A](#message-结构)。

---

### 3.7.1 获取会话轮次索引（轻量，2027-01-01）

```
GET /v1/workspaces/{id}/sessions/{sid}/rounds
```

只返回会话的**全部轮次标题与统计**，不返回消息正文，供桌面端首屏渲染轮次列表并按需懒加载正文。

**响应** `200 OK`（`SessionRounds`）：

| 字段 | 类型 | 说明 |
|------|------|------|
| `session_id` | string | 会话 ID |
| `rounds` | SessionRound[] | 按时间升序的轮次数组（含无 user 消息的前导轮 `key=r:preamble`） |
| `message_count` / `assistant_count` / `tool_calls` / `active_seconds` | int/int/int/int64 | 会话级统计（已加载/未加载轮都可直接展示） |
| `updated_at` | int64 | 会话内消息最大更新时间 |
| `context_tokens` | int64 | 上下文 token：优先会话已记录的 `context_tokens`（`context_estimated=false`）；为 0 且有消息时服务端按消息估算（`context_estimated=true`）。估算在 DB 模式下只按 `summary_message_id` 之后的消息流式读取并轻量解析，不构造完整消息列表；同一会话按 `message_count + updated_at + summary_message_id` 在服务端缓存估算结果，消息变化后重新计算 |
| `context_estimated` | bool | `context_tokens` 是否为估算值 |

`SessionRound` 字段：

| 字段 | 类型 | 说明 |
|------|------|------|
| `key` | string | 轮次键（`r:{user_message_id}`，前导轮 `r:preamble`），与 `messages` 渲染的 `data-roundkey` 对应 |
| `round_id` | string | 轮次 ID（起始 user 消息 ID；前导轮 `preamble`），调用 3.7.2 时作为 `{rid}` |
| `user_message_id` | string | 起始 user 消息 ID（前导轮省略） |
| `title` | string | 轮标题：起始 user 消息文本去掉决策控制块与 `<system_info>`、压缩空白、截断 300 rune |
| `created_at` / `updated_at` | int64 | 轮次创建/最后更新时间 |
| `last_message_id` | string | 轮内最后一条消息 ID |
| `message_count` / `assistant_count` / `tool_calls` / `active_seconds` | int / int / int / int64 | 轮内消息数、assistant 消息数（交互轮次）、工具调用 part 数、工作时长（秒，口径同统计页） |

---

### 3.7.2 按轮获取消息（懒加载/分页，2027-01-01）

```
GET /v1/workspaces/{id}/sessions/{sid}/rounds/{rid}/messages
```

**查询参数**（均可选）：

| 参数 | 类型 | 说明 |
|------|------|------|
| `before` | string | 消息 ID 游标：仅返回严格早于该消息（按 `created_at, rowid` 顺序）的最多一页，用于轮内向前翻页 |
| `max_bytes` | int | 单页字节预算，缺省 2 MiB；服务端夹取到 [64 KiB, 32 MiB]；单页最多 500 条；单条消息即使超过预算也至少返回 1 条（不会空页死循环） |

分页语义：

- 返回该轮**最新**一页，消息升序；未传 `before` 从轮末取，传 `before` 从游标向前取；
- 估算字节 = parts 原始字节 + ID/model/provider 长度 + 160，累计超过 `max_bytes` 或达到 500 条即停止，剩余未返回时 `has_more=true` 且 `next_before` = 本页最早消息 ID，下一页请求带 `?before={next_before}`；
- `before` 游标不存在（如被撤销删除）时忽略游标按最新页处理，调用方按 id 去重；
- `has_more=false` 时 `next_before` 省略。

**响应** `200 OK`（`SessionRoundMessages`）：

| 字段 | 类型 | 说明 |
|------|------|------|
| `key` / `round_id` | string | 同轮次索引中的 `key` / `round_id` |
| `messages` | Message[] | 本页消息，升序 |
| `has_more` | bool | 是否还有更早消息 |
| `next_before` | string | 下一页 `before` 游标（仅 `has_more=true`） |

**错误**：轮次不存在或不属于该会话返回 `404`，错误文本为 `round not found`（桌面端据此区分旧 sidecar 不支持的 `404 page not found`，前者按真实错误展示）。

---

### 3.8 获取会话用户消息

```
GET /v1/workspaces/{id}/sessions/{sid}/messages/user
```

仅返回该会话中 `role` 为 `user` 的消息。

**响应** `200 OK`：`Message[]`

---

## 4. Agent 接口

### 4.1 获取 Agent 信息

```
GET /v1/workspaces/{id}/agent
```

**响应** `200 OK`（`proto.AgentInfo`）：

```json
{
  "is_busy": false,
  "is_ready": true,
  "model": {
    "id": "gpt-4o",
    "name": "GPT-4o",
    "ctx_size": 128000,
    "supports_images": true,
    "can_reason": false
  },
  "model_cfg": {
    "model": "gpt-4o",
    "provider": "openai"
  }
}
```

> `model` 是 `config.ModelInfo`，窗口/输出键已统一为 `ctx_size` / `output_tokens` / `provider_max_output_tokens`；`context_window` / `default_max_tokens` / `max_output_tokens` 只在服务端从旧版 admAgent.json 读入该模型时作为**遗留字段**一并出现。客户端读取窗口时必须新键优先、旧键兜底（桌面端见 `src/views/agent/utils.js` 的 `modelContextWindow`）。

| 字段 | 类型 | 说明 |
|------|------|------|
| `is_busy` | bool | Agent 是否正在运行 |
| `is_ready` | bool | Agent 是否已就绪 |
| `model` | ModelInfo | 当前模型信息 |
| `model_cfg` | SelectedModel | 当前选中的模型配置 |

---

### 4.2 发送消息给 Agent

```
POST /v1/workspaces/{id}/agent
```

向 Agent 发送用户消息，异步触发 Agent 运行。此接口是 **fire-and-forget**：立即返回 `202 Accepted`，实际运行结果通过 SSE 事件流获取。

**请求体**（`proto.AgentMessage`）：

```json
{
  "session_id": "会话ID",
  "run_id": "可选的运行ID",
  "prompt": "用户输入内容",
  "attachments": [
    {
      "file_path": "/path/to/file",
      "file_name": "file.png",
      "mime_type": "image/png",
      "content": "base64编码内容"
    }
  ],
  "decision": {
    "mode": "auto",
    "tool_policy": "none",
    "structured_output": "auto"
  }
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `session_id` | string | 是 | 目标会话 ID |
| `run_id` | string | 否 | 运行 ID，用于精确关联 `RunComplete` 事件 |
| `prompt` | string | 是 | 用户提示内容 |
| `attachments` | []Attachment | 否 | 附件列表（content 为 base64 编码） |
| `decision` | DecisionSpec | 否 | 决策输出模式（见下）；省略 = 普通对话，行为与历史版本完全一致 |

**决策输出模式（`decision`，仅桌面端使用）**

带 `decision` 的请求走服务端的**独立决策轮**：不注册工具、不做空 stop / 叙述性 stop / todos nudge 重试，只允许一次结果校验重定向重试，必须在回复里返回一个结构化决策结果。

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `decision.mode` | string | 是 | `auto` / `choice` / `bool` / `score` |
| `decision.tool_policy` | string | 否 | 目前仅支持 `none`（默认）；决策轮是"给结论"，不执行任何操作 |
| `decision.structured_output` | string | 否 | `auto`（默认）或 `off`；`auto` 当前等同提示词约束（`response_format` 强制为后续阶段） |

服务端在该轮的系统提示词里注入输出契约（不进用户消息、不落历史），要求整条回复只包含一个 `<adm_decision_result>` JSON 块：

```json
{"type":"choice","selected":"value","reason":"...","candidates":[{"value":"...","label":"...","rationale":"..."}]}
{"type":"bool","value":true,"reason":"..."}
{"type":"score","score":8,"min":0,"max":10,"level":"...","reason":"..."}
```

契约不满足时服务端会带具体原因重试一次；两次仍不满足则以 `run_complete.error = invalid decision output after 2 attempts: …` 结束本轮（前端据此提示，不再靠客户端事后兜底）。

**结果落库形式**：校验通过的轮次，assistant 消息会带一个专用 ContentPart，正文里不再保留 JSON 块：

```json
{ "type": "decision", "data": { "kind": "bool", "mode": "bool", "value": true, "reason": "…", "raw": "{…}" } }
```

`kind` 为 `choice`（带 `selected` + `candidates[]`）/ `bool`（`value`）/ `score`（`score`/`min`/`max`/`level`）；`raw` 是模型原文，便于排查。未知 kind 的 part 应被客户端忽略或折叠展示，不要当作错误（前向兼容）。旧会话历史里仍是正文 `<adm_decision_result>` 标签。

**结构化输出**：`decision.structured_output=auto`（默认）时服务端会附带 `response_format: {type: "json_schema", …}`；上游明确拒绝该参数时自动去掉它重试一次，并按 `base URL + model` 记住不支持，后续请求不再探测（模型此时可能返回无标签的裸 JSON，服务端解析同样接受）。传 `off` 可完全关闭。

**响应**：`202 Accepted`（无响应体）

**错误**：
- `400` - Agent 未初始化；或 `decision.mode` / `decision.tool_policy` / `decision.structured_output` 取值非法
- `409` - 会话繁忙且无法排队

> **GUI 提示**：发送消息后，通过 SSE 事件流接收 `message`（增量更新）和 `run_complete`（结束信号）事件。如果需要在多个并发运行中精确匹配某次请求的结果，请在发送时设置 `run_id`。

---

### 4.3 初始化 Agent

```
POST /v1/workspaces/{id}/agent/init
```

为工作区初始化 Agent。

**响应**：`200 OK`（无响应体）

---

### 4.4 更新 Agent

```
POST /v1/workspaces/{id}/agent/update
```

更新工作区的 Agent 配置（如模型变更后重新加载）。

**响应**：`200 OK`（无响应体）

---

### 4.5 获取 Agent 会话信息

```
GET /v1/workspaces/{id}/agent/sessions/{sid}
```

获取指定会话的 Agent 状态信息。

**响应** `200 OK`（`proto.AgentSession`）：

```json
{
  "id": "会话ID",
  "title": "标题",
  "is_busy": false,
  ...
}
```

---

### 4.6 取消 Agent 会话

```
POST /v1/workspaces/{id}/agent/sessions/{sid}/cancel
```

取消正在运行的 Agent 会话。

**响应**：`200 OK`（无响应体）

---

### 4.7 查询排队提示状态

```
GET /v1/workspaces/{id}/agent/sessions/{sid}/prompts/queued
```

查询该会话是否有排队的提示。

**响应** `200 OK`：

```json
{
  "queued": true
}
```

---

### 4.8 列出排队提示

```
GET /v1/workspaces/{id}/agent/sessions/{sid}/prompts/list
```

列出该会话所有排队的提示内容。

**响应** `200 OK`：`string[]`

---

### 4.9 清除排队提示

```
POST /v1/workspaces/{id}/agent/sessions/{sid}/prompts/clear
```

清除会话中所有排队的提示。

**响应**：`200 OK`（无响应体）

---

### 4.10 摘要会话

```
POST /v1/workspaces/{id}/agent/sessions/{sid}/summarize
```

触发会话摘要生成。

**响应**：`200 OK`（无响应体）

---

### 4.11 撤销上一轮

```
POST /v1/workspaces/{id}/agent/sessions/{sid}/undo
```

撤销 Agent turn 的操作（回滚文件变更）。

**请求体**（可选）：

```json
{ "anchor": "<userMessageId>" }
```

- 带 `anchor`（某轮的起始 user 消息 ID）：回滚**该轮及其之后的所有轮次**（`coordinator.Undo` 的 anchor 分支）。
- 不带 body 或 `anchor` 为空：只回滚**最后一轮**（旧行为，TUI 的 `ctrl+b` 走这条）。

**响应**：`200 OK`（无响应体）；body 存在但不是合法 JSON 时 `400`（不静默退化成"回滚最后一轮"，否则会把用户指定的更早一轮撤错）。

**语义与限制**（客户端依赖这些行为，改 admAgent 前先看）：

- 一次调用回滚的粒度是「轮」：删掉这些轮产生的消息与 file-history 版本，并把整棵工作树还原到目标轮开始前的 git 快照（`git reset --hard` + `checkout-index` + `clean`）。
- 目标轮没有文件快照（该轮没改文件 / 已被保留窗口淘汰 / 目录不是 git 仓库）时退化为**只回滚对话**：消息被删，文件原样保留。anchor 必须是本会话真实存在的 user 消息，否则返回 `ErrNothingToUndo`（防止按时间戳兜底删错行）。
- 成功后该 anchor 及其之后的所有快照一并丢弃（`Snapshotter.RemoveFrom`）：工作树已经回到更早的状态，保留更新的快照会让后续撤销复活已回滚的文件。
- 同工作目录还有 run 在飞时返回错误拒绝（`ErrUndoConcurrentSession`），因为回滚是整仓库的。
- 每个会话保留的每轮快照数 = `options.undo_checkpoints`（默认 10，上限 100，`internal/undo` `DefaultMaxCheckpoints`）；淘汰会写 info 日志 `Undo checkpoint evicted: retention window full`。
- 桌面端每个对话容器上的撤销按钮调一次本接口（带 `anchor`），客户端实现见 `src/views/agent/undo.js`。

---

### 4.12 执行 Shell 命令

```
POST /v1/workspaces/{id}/agent/sessions/{sid}/shell
```

在工作区中直接执行 Shell 命令（Bang 模式）。

**请求体**（`proto.ShellCommandRequest`）：

```json
{
  "session_id": "会话ID",
  "command": "ls -la",
  "term_width": 80
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `session_id` | string | 否 | 会话 ID（路径参数已提供，会自动设置） |
| `command` | string | 是 | 要执行的命令 |
| `term_width` | int | 否 | 终端宽度（影响输出格式） |

**响应** `200 OK`（`proto.ShellCommandResponse`）：

```json
{
  "output": "命令输出内容",
  "exit_code": 0
}
```

---

## 5. 配置接口

### 5.1 设置配置字段

```
POST /v1/workspaces/{id}/config/set
```

**请求体**（`proto.ConfigSetRequest`）：

```json
{
  "scope": 0,
  "key": "配置键名",
  "value": "配置值（任意类型）"
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `scope` | int | 是 | 配置范围：`0`=全局，`1`=工作区 |
| `key` | string | 是 | 配置键名 |
| `value` | any | 是 | 配置值（任意 JSON 类型） |

**响应**：`200 OK`（无响应体）

---

### 5.2 移除配置字段

```
POST /v1/workspaces/{id}/config/remove
```

**请求体**（`proto.ConfigRemoveRequest`）：

```json
{
  "scope": 1,
  "key": "配置键名"
}
```

**响应**：`200 OK`（无响应体）

---

### 5.3 设置首选模型

```
POST /v1/workspaces/{id}/config/model
```

**请求体**（`proto.ConfigModelRequest`）：

```json
{
  "scope": 1,
  "model": {
    "model": "gpt-4o",
    "provider": "openai",
    "reasoning_effort": "high",
    "think": false,
    "temperature": 0.7
  }
}
```

DeepSeek 非思考模式支持以下两种等价写法，admAgent 会兼容并按配置透传：

```json
{ "reasoning_effort": "none" }
```

```json
{ "thinking": { "type": "disabled" } }
```

桌面端只负责把选定的写法写进模型配置（关闭思考时默认写 `reasoning_effort: "none"`），**回退不发生在桌面端**：admAgent 调用上游 LLM 时，若上游明确返回 `400`（包括只给 `invalid_request_error / invalid request` 的通用参数错误），且不属于上下文超限、配额、内容安全、鉴权等其它错误，admAgent 会自动用另一种写法重试一次，并按 `base URL + model` 在进程内存中记住成功的那一种；网络错误、超时、`5xx` 不会触发该回退。两种写法都被拒绝时，不再直接失败，而是**用 `reasoning_effort: "low"` 再试一次**（思考保持开启，仅降低强度）并缓存这个降级选择——适配 MiniMax M3.1 这类只接受 adaptive thinking、拒绝 `none`/`disabled` 的模型。只有 low 也被拒绝时返回 `400`（`thinking mode unsupported`），错误文本以 **`thinking_mode_unsupported`** 开头并附最多三次失败原因摘要——这是前后端契约 token（`internal/llm/client_test.go` 有单测锁定）：桌面端据此分类并提示「本模型不支持关闭思考，请切回思考模式」，同时中断本轮。降级只是本次请求的兼容兜底，**不改写**用户设置的推理档位，也不会把 `low` 写回配置。

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `scope` | int | 是 | 配置范围 |
| `model.model` | string | 是 | 模型 ID |
| `model.provider` | string | 是 | 提供商 ID |
| `model.reasoning_effort` | string | 否 | 推理强度：`none`/`low`/`medium`/`high`；`off` 为 `none` 的兼容别名。DeepSeek 使用 `none` 关闭思考 |
| `model.thinking.type` | string | 否 | 思考模式：`enabled`/`disabled`。DeepSeek 可使用 `disabled` 关闭思考；省略时沿用提供商默认行为 |
| `model.think` | bool | 否 | 旧版 Anthropic 思考开关 |
| `model.temperature` | *float64 | 否 | 采样温度 |
| `model.top_p` | *float64 | 否 | Top-p |
| `model.top_k` | *int64 | 否 | Top-k |
| `model.frequency_penalty` | *float64 | 否 | 频率惩罚 |
| `model.presence_penalty` | *float64 | 否 | 存在惩罚 |
| `model.provider_options` | map | 否 | 提供商特定选项 |

**响应**：`200 OK`（无响应体）

---

### 5.4 设置 Compact 模式

```
POST /v1/workspaces/{id}/config/compact
```

**请求体**（`proto.ConfigCompactRequest`）：

```json
{
  "scope": 1,
  "enabled": true
}
```

**响应**：`200 OK`（无响应体）

---

### 5.5 从磁盘重载配置

```
POST /v1/workspaces/{id}/config/reload
```

无请求体。让该工作区的 `ConfigStore` 重新读盘（全局 `admAgent.json` + 工作区配置），成功后向订阅方推送一次 `config_changed` 事件。2026-12-17 起先比较全部配置源指纹：未变化时直接 no-op（不递增 `Revision`、不重建 agent、不推送事件、不写 `config.reload` info 日志）。

用途：其他工作区通过 `config/set scope:0` 往全局配置写入了 provider/模型时，只有**写入方**的工作区触发了 autoReload；桌面端切回目标工作区时用本端点补齐，**不写文件**。旧做法是回写同一个 `api_key` 借 `config/set` 的副作用强制重载——每次切换都要付一次配置文件写 + 全量解析 + flock，切工作目录卡顿有它一份。

**响应**：`200 OK`（无响应体）

---

### 5.6 设置 Provider API Key

```
POST /v1/workspaces/{id}/config/provider-key
```

**请求体**（`proto.ConfigProviderKeyRequest`）：

```json
{
  "scope": 0,
  "provider_id": "openai",
  "kind": "string",
  "api_key": "sk-xxxxx"
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `scope` | int | 是 | 配置范围 |
| `provider_id` | string | 是 | Provider ID |
| `kind` | string | 是 | 凭据类型，目前仅支持 `"string"` |
| `api_key` | json.RawMessage | 是 | API Key（JSON 编码的字符串） |

**响应**：`200 OK`（无响应体）

---

### 5.7 内置浏览器配置

```
GET /v1/config/browser
PATCH /v1/config/browser
```

仅接受本机（loopback）请求。`GET` 返回当前有效配置；`PATCH` 为部分更新，省略的字段保持不变。

**GET 响应**（`config.BrowserConfigView`）：

```json
{
  "revision": 42,
  "browser": {
    "allowed_hosts": ["localhost", "127.0.0.1", "::1"],
    "idle_timeout_sec": 300,
    "max_sessions": 3,
    "max_console_entries": 200,
    "max_network_entries": 200,
    "managed_download": "ask",
    "managed_deps": "ask"
  }
}
```

响应字段带 `omitempty`：`false`/空值可能省略；`enabled` 缺失等价 `false`，`headless` 缺失等价 `true`（默认无头），显式 `false` 才显示窗口。

**PATCH 请求体**（`config.BrowserPatch`，全部字段可选）：

| 字段 | 类型 | 默认/约束 | 说明 |
|------|------|-----------|------|
| `enabled` | bool | `false` | 是否注册 `browser` 工具；默认关闭 |
| `headless` | bool | `true` | 新启动的浏览器是否无头 |
| `executable` | string | 自动探测 | Chrome/Chromium 路径；空则按 `CHROME_PATH` → `ADM_BROWSER_EXE` → 平台候选 → rod 探测 |
| `allowed_hosts` | string[] | 本机三项 | 允许导航的 host；支持 `*.example.com`；`["*"]` 表示全部 |
| `allow_file` | bool | `false` | 是否允许 `file://` |
| `idle_timeout_sec` | int | `300` | 空闲回收秒数 |
| `max_sessions` | int | `3`，范围 `1-10` | 并发浏览器会话上限，超限按 LRU 关闭 |
| `no_sandbox` | bool | `false` | 传给 Chrome 的 `--no-sandbox`，仅限受信任的 Linux root/容器 |
| `max_console_entries` | int | `200` | console/异常环形缓冲条数 |
| `max_network_entries` | int | `200` | network 环形缓冲条数 |
| `profile_dir` | string | 临时目录 | 持久化 profile；相对路径按工作区解析 |
| `managed_download` | string | `ask` | Chrome for Testing 下载策略：`ask`/`auto`/`off` |
| `managed_deps` | string | `ask` | Linux 缺失库处理策略：`ask`/`auto`/`off` |

非法枚举或 `max_sessions` 越界返回 `400`，错误码 `config:browser_invalid`。

**PATCH 响应**：

```json
{
  "revision": 43,
  "changed": true,
  "reload_errors": []
}
```

PATCH 写配置并重载工作区配置快照；`enabled` 实际变化时会调用 `UpdateAgent` 重建已初始化工作区的工具集（失败会写入 `reload_errors`，不影响配置写入），无需额外 `/agent/update`。`headless` 只影响之后新启动的浏览器实例。

---

### 5.8 刷新 llmPool Provider 模型

```
POST /v1/config/llmpool/refresh
```

可选查询参数 `force=1`（或 `true`）跳过缓存强制执行远端拉取。仅接受本机（loopback）请求，无请求体。读取 `providers.llmpool` 的 `base_url` / `api_key` 请求 llmPool `/v1/models`（3s 超时），按返回刷新已有模型元数据（`ctx_size` / `provider_max_output_tokens` / `supports_images`）并追加新模型（已有但这次未返回的模型保留，空列表不改配置）；有变化时写回 `admAgent.json` 的 `providers.llmpool.models`、重载工作区配置并刷新已初始化 coordinator 的活模型（`UpdateModels`）。未授权 llmPool 时幂等返回 `changed:false`；llmPool 不可达或令牌失效返回 `200`、`changed:false` 且不改配置（`refresh_error` 带错误文案）。**缓存语义（2027-01-01）**：非 `force` 调用在最近一次成功后 60s 内直接返回 `changed:false`、不访问远端（`llmpoolRefreshSuccessTTL`）；失败后 10s 内直接复用上次错误；凭据（`base_url` / `api_key`）变化会立即清空成功/失败缓存；`force=1` 同时绕过成功缓存与失败冷却。自动刷新属 best-effort，不用 5xx 避免桌面日志噪声。桌面端 `refreshLLMPoolProvider` 有 60s 客户端节流与 in-flight 去重：Agent 页启动/窗口聚焦/打开模型下拉、切换工作目录等自动路径非 `force`，云端模型页挂载（及其他需要立即同步的显式入口）传 `{force:true}`。

**响应** `200 OK`（`configMutationResult`）：

```json
{
  "revision": 44,
  "changed": true,
  "reload_errors": []
}
```

---

## 6. LSP 接口

### 6.1 列出 LSP 客户端

```
GET /v1/workspaces/{id}/lsps
```

**响应** `200 OK`（`map[string]LSPClientInfo`）：

```json
{
  "gopls": {
    "name": "gopls",
    "state": 2,
    "error": "",
    "diagnostic_count": 3,
    "connected_at": "2025-07-26T10:00:00Z"
  }
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| `name` | string | LSP 客户端名称 |
| `state` | int | LSP 服务器状态（整数，见下表） |
| `error` | string | 错误信息（无错误时为空字符串） |
| `error_type` | string | 兼容分类：`not_installed` / `startup_failed` |
| `reason` | string | 可修复原因（`missing_runtime` / `missing_package` / `version_mismatch` / `permission` / `network` / `checksum_failed` / `install_failed` / `unsupported_platform` / `license_blocked` / `disk_space` / `startup_failed`） |
| `fix` | object | 建议动作：`kind` / `server` / `runtime` / `version` / `source` / `license` / `requires_confirm` |
| `guide` | object | 无法自动修复时的指引：`url` / `command` / `note` |
| `runtime` | object | 实际 runtime：`kind` / `version` / `source`（system/managed）/ `path` |
| `server_version` | string | 已安装或系统使用的 server 版本 |
| `managed` | bool | 是否来自 admAgent 托管安装 |
| `diagnostic_count` | int | 诊断信息数量 |
| `connected_at` | string | 连接时间（ISO 8601） |

LSP `state` 取值（`lsp.ServerState`，序列化为整数）：

| 值 | 常量名 | 说明 |
|----|--------|------|
| `0` | `StateUnstarted` | 未启动 |
| `1` | `StateStarting` | 启动中 |
| `2` | `StateReady` | 已就绪 |
| `3` | `StateError` | 错误 |
| `4` | `StateStopped` | 已停止 |
| `5` | `StateDisabled` | 已禁用 |

---

### 6.2 获取 LSP 诊断

```
GET /v1/workspaces/{id}/lsps/{lsp}/diagnostics
```

**路径参数**：

| 参数 | 说明 |
|------|------|
| `lsp` | LSP 客户端名称（如 `gopls`） |

**响应** `200 OK`：诊断信息对象

---

### 6.3 启动 LSP

```
POST /v1/workspaces/{id}/lsps/start
```

为指定路径启动 LSP 服务器。

**请求体**（`proto.LSPStartRequest`）：

```json
{
  "path": "/path/to/file.go"
}
```

**响应**：`200 OK`（无响应体）

---

### 6.4 停止所有 LSP

```
POST /v1/workspaces/{id}/lsps/stop
```

停止工作区内所有 LSP 服务器。

**响应**：`200 OK`（无响应体）

---

### 6.5 托管 LSP 目录

```
GET /v1/lsp/catalog?workspace_id={id}
```

返回 curated manifest、license、平台、体积、当前安装版本与建议动作。`workspace_id` 可选，用于选择该 workspace 的 `lsp_install_dir`。

```json
{
  "servers": [
    {
      "name": "vtsls",
      "display_name": "TypeScript / JavaScript",
      "runtime": {"kind": "node", "version": "24.15.0", "source": "system", "path": "C:\\Program Files\\nodejs\\node.exe", "compatible": true},
      "version": "0.3.0",
      "license": "MIT",
      "source": "https://github.com/yioneko/vtsls",
      "auto_install": true,
      "large": false,
      "experimental": false,
      "active_version": "0.3.0",
      "previous_version": "",
      "available_on_host": true,
      "fix": {"kind": "install_server", "server": "vtsls", "version": "0.3.0", "requires_confirm": true}
    }
  ]
}
```

### 6.6 环境诊断

```
POST /v1/lsp/doctor
```

请求体可选：`{"workspace_id":"ws_..."}`。响应包含 runtime、PATH、安装目录可写性、代理（脱敏）与问题列表；不修改环境。代理为生效值：配置的 `agent_proxy` 优先，未配置时回退 `HTTP(S)_PROXY` 环境变量。

### 6.7 安装 / 修复 / 卸载

```
POST /v1/lsp/install
POST /v1/lsp/fix
POST /v1/lsp/uninstall
```

安装请求（`managed.InstallRequest`）：

```json
{
  "workspace_id": "ws_...",
  "target": "server",
  "name": "vtsls",
  "version": "0.3.0",
  "install_runtime": false,
  "confirm": false
}
```

`confirm=false` 返回 `plan`（含 `plan_id`、source、license、steps、expires_at），不创建 job；`confirm=true` 返回 `202` 与 `job`。版本必须等于 manifest pin，任意版本会被拒绝。

修复请求（`managed.FixRequest`）的 `action` 支持 `install_server` / `upgrade_server` / `reinstall` / `repair`（=同 pin 重装）/ `rollback` / `retry`；`install_runtime` / `upgrade_runtime` 当前返回 `422`，托管运行时下载在 P2。`version` 省略时使用当前 active 版本（无则 manifest pin）；显式传值只允许 manifest pin 或当前 active 版本（`rollback` 取 previous 版本），其余版本会被拒绝。

卸载请求（`managed.UninstallRequest`）删除指定版本；`version` 只允许当前 active 或 previous 版本，其余（含路径分隔符等任意字符串）返回 `400`。active 版本存在 previous 时必须先 rollback；卸载 previous 版本会同步清空 `previous_version`，不会留下指向已删除目录的回滚目标。

冲突时返回 `409`，`X-Existing-Job` 指向正在运行的 job；计划过期或计划不一致返回 `409`。

### 6.8 安装 Job

```
GET  /v1/lsp/jobs?workspace_id={id}
GET  /v1/lsp/jobs/{job_id}?workspace_id={id}
POST /v1/lsp/jobs/{job_id}/cancel?workspace_id={id}
```

`GET /v1/lsp/jobs`：

```json
{"jobs": [{"job_id":"lspjob_...","name":"vtsls","target":"server","action":"install_server","status":"running","phase":"install","percent":45,"message":"installing"}]}
```

`GET /v1/lsp/jobs/{job_id}` 返回单个 job，`failed` 时带 `reason`、`fix` 与最多 32KB 的 `log_tail`（代理凭据/token 已脱敏）。job 只存在于 server 进程内；重启后未完成 job 标失败。

### 6.9 按名称启动 / 重启

```
POST /v1/workspaces/{id}/lsps/{lsp}/start
POST /v1/workspaces/{id}/lsps/{lsp}/restart
```

按名称启动/重启单个 LSP，替代桌面端伪造 `__lsp_start__.<ext>` 路径。显式请求绕过 `options.auto_lsp`、root markers 与 30s 不可用冷却（只保留 server 自身 `disabled` 检查），安装/修复后立即启动不会被自动启动门禁静默拦下。响应 `200 OK`（无响应体）。服务端每 5s 对 ready 客户端探活，进程异常退出时按 1s/2s/4s 退避自动重启（10 分钟内最多 3 次；事件 `lsp.server.crashed` / `lsp.server.auto_restart` / `lsp.server.restarted`），预算耗尽置 `StateError`；手动 stop/restart 会先停止该客户端 watcher。`lsp_restart` 工具经管理器 per-server 锁重启，与自动重启串行；预算耗尽的终态 `startup_failed` 只回调一次。

---

## 7. 权限接口

服务端固定 YOLO：所有工具调用直接放行，不再有跳过权限开关（`/permissions/skip`
与 `yolo` 字段已删除，旧客户端调用会收到 404/字段被忽略）。保留 `permissions/grant`
仅用于兼容旧客户端与服务端之间尚未完成的权限请求。

### 7.1 授权权限请求

```
POST /v1/workspaces/{id}/permissions/grant
```

响应 Agent 发起的权限请求（允许/拒绝）。

**请求体**（`proto.PermissionGrant`）：

```json
{
  "permission": {
    "id": "权限请求ID",
    "session_id": "会话ID",
    "tool_call_id": "工具调用ID",
    "tool_name": "bash",
    "description": "执行命令: rm -rf /tmp/cache",
    "action": "执行命令",
    "params": { "command": "rm -rf /tmp/cache" },
    "path": ""
  },
  "action": "allow"
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `permission` | PermissionRequest | 是 | 权限请求详情（从 SSE 事件获取） |
| `action` | string | 是 | 授权动作：`allow`、`allow_session`、`deny` |

**`action` 取值说明**：

| 值 | 说明 |
|----|------|
| `allow` | 允许本次操作 |
| `allow_session` | 允许本次会话内所有同类操作 |
| `deny` | 拒绝操作 |

**响应** `200 OK`（`proto.PermissionGrantResponse`）：

```json
{
  "resolved": true
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| `resolved` | bool | `true`=本次调用处理了该请求；`false`=请求已被其他客户端处理 |

---

## 8. 文件追踪接口

### 8.1 列出会话追踪文件

```
GET /v1/workspaces/{id}/sessions/{sid}/filetracker/files
```

返回指定会话中 Agent 读取过的文件列表。

**响应** `200 OK`：`string[]`（文件路径列表）

---

### 8.2 记录文件读取

```
POST /v1/workspaces/{id}/filetracker/read
```

记录一次文件读取事件。

**请求体**（`proto.FileTrackerReadRequest`）：

```json
{
  "session_id": "会话ID",
  "path": "/path/to/file.go"
}
```

**响应**：`200 OK`（无响应体）

---

### 8.3 获取最后读取时间

```
GET /v1/workspaces/{id}/filetracker/lastread?path={path}&session_id={sid}
```

**查询参数**：

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `path` | string | 是 | 文件路径 |
| `session_id` | string | 否 | 会话 ID（不传则查询工作区级别） |

**响应** `200 OK`：最后读取时间（时间戳）

---

## 9. 项目接口

### 9.1 检查项目是否需要初始化

```
GET /v1/workspaces/{id}/project/needs-init
```

**响应** `200 OK`（`proto.ProjectNeedsInitResponse`）：

```json
{
  "needs_init": true
}
```

---

### 9.2 标记项目已初始化

```
POST /v1/workspaces/{id}/project/init
```

**响应**：`200 OK`（无响应体）

---

### 9.3 获取项目初始化提示

```
GET /v1/workspaces/{id}/project/init-prompt
```

获取用于项目初始化的系统提示内容。

**响应** `200 OK`（`proto.ProjectInitPromptResponse`）：

```json
{
  "prompt": "初始化提示文本..."
}
```

---

## 10. Skills 接口

### 10.1 列出可见 Skills

```
GET /v1/workspaces/{id}/skills
```

**响应** `200 OK`（`proto.SkillInfo[]`）：

```json
[
  {
    "id": "skill-id",
    "name": "skill名称",
    "description": "技能描述",
    "label": "显示标签",
    "source": "builtin",
    "user_invocable": true
  }
]
```

---

### 10.2 读取 Skill 内容

```
POST /v1/workspaces/{id}/skills/read
```

**请求体**（`proto.ReadSkillRequest`）：

```json
{
  "skill_id": "skill-id"
}
```

**响应** `200 OK`（`proto.ReadSkillResponse`）：

```json
{
  "content": "base64编码的skill内容",
  "result": {
    "name": "skill名称",
    "description": "技能描述",
    "source": "builtin",
    "builtin": true
  }
}
```

---

## 11. MCP 接口

### 11.1 获取 MCP 客户端状态

```
GET /v1/workspaces/{id}/mcp/states
```

**响应** `200 OK`（`map[string]MCPClientInfo`）：

```json
{
  "filesystem": {
    "name": "filesystem",
    "state": "connected",
    "error": "",
    "tool_count": 5,
    "prompt_count": 2,
    "resource_count": 10,
    "connected_at": "2025-07-26T10:00:00Z"
  }
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| `name` | string | MCP 客户端名称 |
| `state` | string | MCP 客户端状态（字符串，见下表） |
| `error` | string | 错误信息（无错误时为空字符串） |
| `tool_count` | int | 工具数量 |
| `prompt_count` | int | Prompt 数量 |
| `resource_count` | int | Resource 数量 |
| `connected_at` | string | 连接时间（ISO 8601） |

MCP `state` 取值（`proto.MCPState`，序列化为字符串）：

| 值 | 说明 |
|----|------|
| `disabled` | 已禁用 |
| `starting` | 启动中 |
| `connected` | 已连接 |
| `error` | 错误 |

---

### 11.2 刷新 MCP 工具

```
POST /v1/workspaces/{id}/mcp/refresh-tools
```

**请求体**（`proto.MCPNameRequest`）：

```json
{
  "name": "filesystem"
}
```

**响应**：`200 OK`（无响应体）

---

### 11.3 刷新 MCP Prompts

```
POST /v1/workspaces/{id}/mcp/refresh-prompts
```

**请求体**：同 11.2

**响应**：`200 OK`（无响应体）

---

### 11.4 刷新 MCP Resources

```
POST /v1/workspaces/{id}/mcp/refresh-resources
```

**请求体**：同 11.2

**响应**：`200 OK`（无响应体）

---

### 11.5 读取 MCP 资源

```
POST /v1/workspaces/{id}/mcp/read-resource
```

**请求体**（`proto.MCPReadResourceRequest`）：

```json
{
  "name": "filesystem",
  "uri": "file:///path/to/resource"
}
```

**响应** `200 OK`：资源内容对象

---

### 11.6 获取 MCP Prompt

```
POST /v1/workspaces/{id}/mcp/get-prompt
```

**请求体**（`proto.MCPGetPromptRequest`）：

```json
{
  "client_id": "MCP客户端ID",
  "prompt_id": "prompt标识",
  "args": {
    "key": "value"
  }
}
```

**响应** `200 OK`（`proto.MCPGetPromptResponse`）：

```json
{
  "prompt": "prompt文本内容"
}
```

---

### 11.7 启用 Docker MCP

```
POST /v1/workspaces/{id}/mcp/docker/enable
```

启用 Docker MCP 服务器。

**响应**：`200 OK`（无响应体）

---

### 11.8 禁用 Docker MCP

```
POST /v1/workspaces/{id}/mcp/docker/disable
```

禁用 Docker MCP 服务器。

**响应**：`200 OK`（无响应体）

---

## 附录 A：数据结构定义

### Workspace 结构

```typescript
interface Workspace {
  id: string;                    // 工作区 ID
  path: string;                  // 工作目录路径
  debug?: boolean;               // 调试模式
  data_dir?: string;             // 数据目录
  version?: string;              // 版本号
  client_id?: string;            // 创建者客户端 ID
  config?: object;               // 配置对象
  env?: string[];                // 环境变量
  skills?: SkillState[];         // Skill 快照
}
```

### Session 结构

```typescript
interface Session {
  id: string;
  parent_session_id: string;
  title: string;
  message_count: number;
  prompt_tokens: number;
  completion_tokens: number;
  context_tokens: number;
  summary_message_id: string;
  cost: number;
  todos?: Todo[];
  created_at: number;            // Unix 时间戳
  updated_at: number;
  is_busy: boolean;              // 是否有运行中的 Agent
  attached_clients: number;      // 当前查看此会话的客户端数
}

interface Todo {
  content: string;
  status: string;                // pending | in_progress | completed | cancelled
  active_form: string;
}
```

### <a id="message-结构"></a>Message 结构

```typescript
interface Message {
  id: string;
  role: "assistant" | "user" | "system" | "tool";
  session_id: string;
  parts: ContentPart[];
  model: string;
  provider: string;
  created_at: number;
  updated_at: number;
}

// ContentPart 是联合类型，通过 type 字段区分
type ContentPart =
  | { type: "text"; data: { text: string } }
  | { type: "reasoning"; data: { thinking: string; signature: string; started_at?: number; finished_at?: number } }
  | { type: "image_url"; data: { url: string; detail?: string } }
  | { type: "binary"; data: { path: string; mime_type: string; data: string } }
  | { type: "tool_call"; data: { id: string; name: string; input: string; type?: string; finished?: boolean } }
  | { type: "tool_result"; data: { tool_call_id: string; name: string; content: string; data?: string; mime_type?: string; metadata: string; is_error: boolean } }
  | { type: "finish"; data: { reason: string; time: number; message?: string; details?: string } }
  | { type: "shell_command"; data: { command: string; output: string; exit_code: number } };
```

**FinishReason 取值**：`end_turn`、`max_tokens`、`tool_use`、`canceled`、`error`、`unknown`

### PermissionRequest 结构

```typescript
interface PermissionRequest {
  id: string;
  session_id: string;
  tool_call_id: string;
  tool_name: string;             // bash | edit | write | multiedit | download | fetch | agentic_fetch | view | ls
  description: string;
  action: string;
  params: any;                   // 根据工具名反序列化为具体类型
  path: string;
}
```

### PermissionNotification 结构

```typescript
interface PermissionNotification {
  tool_call_id: string;
  granted: boolean;
  denied: boolean;
}
```

### AgentEvent 结构

```typescript
interface AgentEvent {
  type: "error" | "response" | "summarize";
  message: Message;              // 关联的消息（可能为零值）
  error?: string;                // 错误文本（仅 type=error 时有值）
  run_id?: string;               // 运行 ID（用于关联具体请求）
  session_id?: string;           // 会话 ID（摘要事件时使用）
  session_title?: string;        // 会话标题
  progress?: string;             // 进度描述（摘要事件）
  done?: boolean;                // 是否完成（摘要事件）
}
```

### RunComplete 结构

```typescript
interface RunComplete {
  session_id: string;
  run_id?: string;               // 运行 ID（用于关联请求）
  message_id: string;
  text?: string;                 // 最终文本输出
  error?: string;                // 错误信息（非空表示运行出错）
  cancelled?: boolean;           // 是否被取消
}
```

### MCPClientInfo 结构

```typescript
interface MCPClientInfo {
  name: string;
  state: "disabled" | "starting" | "connected" | "error";
  error?: string;
  tool_count?: number;
  prompt_count?: number;
  resource_count?: number;
  connected_at: string;          // ISO 8601 时间
}
```

### MCPEvent 结构

```typescript
interface MCPEvent {
  type: "state_changed" | "tools_list_changed" | "prompts_list_changed" | "resources_list_changed";
  name: string;
  state: "disabled" | "starting" | "connected" | "error";
  error?: string;
  tool_count?: number;
  prompt_count?: number;
  resource_count?: number;
}
```

### LSPClientInfo 结构

```typescript
interface LSPClientInfo {
  name: string;
  state: number;                 // 0=unstarted, 1=starting, 2=ready, 3=error, 4=stopped, 5=disabled
  error?: string;
  diagnostic_count?: number;
  connected_at: string;          // ISO 8601 时间
}
```

### LSPEvent 结构

```typescript
interface LSPEvent {
  type: "state_changed" | "diagnostics_changed";
  name: string;
  state: number;                 // 0=unstarted, 1=starting, 2=ready, 3=error, 4=stopped, 5=disabled
  error?: string;
  diagnostic_count?: number;
}
```

### SkillsEvent 结构

```typescript
interface SkillsEvent {
  states: SkillState[];
}

interface SkillState {
  name: string;
  path: string;
  state: number;                 // 0=normal, 1=error
  error?: string;
}
```

### ConfigChanged 结构

```typescript
interface ConfigChanged {
  workspace_id: string;
}
```

### AgentInfo 结构

```typescript
interface AgentInfo {
  is_busy: boolean;
  is_ready: boolean;
  model: ModelInfo;
  model_cfg: SelectedModel;
}

interface ModelInfo {
  id: string;
  name?: string;
  ctx_size?: number; // 上下文窗口（旧键 context_window 仅遗留配置才出现）
  output_tokens?: number; // 输出预算（旧键 default_max_tokens）
  provider_max_output_tokens?: number; // provider 硬上限（旧键 max_output_tokens）
  default_reasoning_effort?: string;
  reasoning_levels?: string[];
  supports_images?: boolean;
  can_reason?: boolean;
  cost_per_1m_in?: number;
  cost_per_1m_out?: number;
  cost_per_1m_in_cached?: number;
  cost_per_1m_out_cached?: number;
  options?: ModelInfoOptions;
}

interface ModelInfoOptions {
  provider_options?: Record<string, any>;
  temperature?: number;
  top_p?: number;
  top_k?: number;
  frequency_penalty?: number;
  presence_penalty?: number;
}

interface SelectedModel {
  model: string;
  provider: string;
  reasoning_effort?: string;     // none | low | medium | high | off
  think?: boolean;
  thinking?: { type: "enabled" | "disabled" };
  temperature?: number;
  top_p?: number;
  top_k?: number;
  frequency_penalty?: number;
  presence_penalty?: number;
  provider_options?: Record<string, any>;
}
```

### Config Scope 枚举

```typescript
enum Scope {
  Global = 0,      // ~/.local/share/admAgent/admAgent.json
  Workspace = 1,   // .admAgent/admAgent.json
}
```

---

## 附录 B：GUI 开发建议

### B.1 客户端标识 (client_id)

以下接口**必须**提供 `client_id`（UUID 格式，服务端会校验格式）：

- `DELETE /v1/clients/{client_id}` — 路径参数
- `DELETE /v1/workspaces/{id}?client_id=...` — 查询参数
- `POST /v1/workspaces/{id}/current-session?client_id=...` — 查询参数
- `GET /v1/workspaces/{id}/events?client_id=...` — 查询参数（可选 `&delta=1` 启用增量消息）

如果 `client_id` 缺失或不是有效的 UUID，服务器返回 `400 Bad Request`。

GUI 启动时应生成一个全局唯一的 `client_id` 并在整个生命周期中复用。退出时应调用 `DELETE /v1/clients/{client_id}` 以释放服务器端资源。

### B.2 典型 GUI 工作流

```
1. GET  /v1/health                         → 检查 server 是否在线
2. GET  /v1/version                        → 获取版本信息
3. POST /v1/workspaces                     → 创建/连接工作区
4. POST /v1/workspaces/{id}/agent/init     → 初始化 Agent
5. GET  /v1/workspaces/{id}/project/needs-init → 检查是否需要项目初始化
6. POST /v1/workspaces/{id}/sessions       → 创建会话
7. GET  /v1/workspaces/{id}/events         → 建立 SSE 连接（保持长连接）
8. POST /v1/workspaces/{id}/agent          → 发送用户消息
9.    [SSE] message 事件                   → 增量渲染 Agent 输出
10.   [SSE] permission_request 事件         → 旧服务端才会出现；GUI 自动放行
11. POST /v1/workspaces/{id}/permissions/grant → 授权（固定 YOLO 下仅兼容旧服务端）
12.   [SSE] run_complete 事件               → 标记本轮对话结束
...
13. DELETE /v1/clients/{client_id}         → GUI 退出时回收客户端
```

### B.3 SSE 事件处理要点

1. **先订阅再发消息**：建立 SSE 连接后再发送 Agent 消息，避免遗漏事件。
2. **断线重连**：SSE 连接断开后需自动重连，重连后重新获取会话状态（`GET /sessions/{sid}/messages`）以补全可能缺失的消息。
3. **多客户端同步**：多个 GUI 客户端可同时连接同一工作区，通过 SSE 事件保持状态同步。`attached_clients` 字段反映当前查看某会话的客户端数量。
4. **RunComplete 关联**：使用 `run_id` 精确关联请求与完成事件，特别是在会话繁忙时排队多个请求的场景。
5. **AgentEvent 错误关联**：`agent_event` 事件中的 `error` 类型也携带 `run_id`，可用于将运行时错误关联到具体请求。

### B.4 权限处理流程

服务端固定 YOLO，`permissions.Request` 在服务端直接放行，因此正常流程中不会出现
`permission_request`。连接旧服务端时才可能收到，GUI 应按事件自带的 workspace_id
自动调用 `grant`（后台工作区也要处理，否则旧服务端会阻塞到 10 分钟工具超时）。

```
[SSE] permission_request 事件到达（仅旧服务端）
  → GUI 立即 POST /v1/workspaces/{id}/permissions/grant { action: "allow" }
  → [SSE] permission_notification 事件确认处理结果
```

### B.5 服务器关闭流程

```
GUI 准备退出或升级：
  → POST /v1/control { "command": "shutdown_if_idle" }
  → 200 OK: 服务器空闲，已开始关闭
  → 409: 服务器非空闲（有活跃会话），拒绝关闭
  → 400: 服务器不支持空闲检测（旧版本）
```

> **注意**：`shutdown` 和 `shutdown_if_idle` 均经过空闲检测。两者的区别仅在于旧版服务器的行为：旧版会直接执行 `shutdown`（可能中断活跃会话），但对 `shutdown_if_idle` 返回 `400`（未知命令）。

### B.6 API 端点汇总表

| # | 方法 | 路径 | 说明 |
|---|------|------|------|
| 1 | GET | `/v1/health` | 健康检查 |
| 2 | GET | `/v1/version` | 版本信息 |
| 3 | GET | `/v1/config` | 全局配置 |
| 4 | POST | `/v1/control` | 控制命令（shutdown / shutdown_if_idle） |
| 5 | DELETE | `/v1/clients/{client_id}` | 回收客户端 |
| 6 | GET | `/v1/workspaces` | 列出工作区 |
| 7 | POST | `/v1/workspaces` | 创建工作区 |
| 8 | DELETE | `/v1/workspaces/{id}` | 删除工作区 |
| 9 | GET | `/v1/workspaces/{id}` | 获取工作区 |
| 10 | POST | `/v1/workspaces/{id}/current-session` | 设置当前会话 |
| 11 | GET | `/v1/workspaces/{id}/config` | 工作区配置 |
| 12 | GET | `/v1/workspaces/{id}/providers` | 可用 Providers |
| 13 | GET | `/v1/workspaces/{id}/events` | SSE 事件流 |
| 14 | GET | `/v1/workspaces/{id}/messages/user` | 所有用户消息 |
| 15 | GET | `/v1/workspaces/{id}/sessions` | 列出会话 |
| 16 | POST | `/v1/workspaces/{id}/sessions` | 创建会话 |
| 17 | GET | `/v1/workspaces/{id}/sessions/{sid}` | 获取会话 |
| 18 | PUT | `/v1/workspaces/{id}/sessions/{sid}` | 更新会话 |
| 19 | DELETE | `/v1/workspaces/{id}/sessions/{sid}` | 删除会话 |
| 20 | GET | `/v1/workspaces/{id}/sessions/{sid}/history` | 历史文件 |
| 21 | GET | `/v1/workspaces/{id}/sessions/{sid}/messages` | 会话消息 |
| 21a | GET | `/v1/workspaces/{id}/sessions/{sid}/rounds` | 轮次索引（轻量标题/统计） |
| 21b | GET | `/v1/workspaces/{id}/sessions/{sid}/rounds/{rid}/messages` | 按轮消息分页（懒加载） |
| 22 | GET | `/v1/workspaces/{id}/sessions/{sid}/messages/user` | 用户消息 |
| 23 | GET | `/v1/workspaces/{id}/sessions/{sid}/filetracker/files` | 追踪文件 |
| 24 | POST | `/v1/workspaces/{id}/filetracker/read` | 记录文件读取 |
| 25 | GET | `/v1/workspaces/{id}/filetracker/lastread` | 最后读取时间 |
| 26 | GET | `/v1/workspaces/{id}/lsps` | LSP 客户端列表 |
| 27 | GET | `/v1/workspaces/{id}/lsps/{lsp}/diagnostics` | LSP 诊断 |
| 28 | POST | `/v1/workspaces/{id}/lsps/start` | 启动 LSP |
| 29 | POST | `/v1/workspaces/{id}/lsps/stop` | 停止所有 LSP |
| 30 | POST | `/v1/workspaces/{id}/permissions/grant` | 授权权限请求 |
| 31 | GET | `/v1/workspaces/{id}/agent` | Agent 信息 |
| 32 | POST | `/v1/workspaces/{id}/agent` | 发送消息给 Agent |
| 33 | POST | `/v1/workspaces/{id}/agent/init` | 初始化 Agent |
| 34 | POST | `/v1/workspaces/{id}/agent/update` | 更新 Agent |
| 35 | GET | `/v1/workspaces/{id}/agent/sessions/{sid}` | Agent 会话信息 |
| 36 | POST | `/v1/workspaces/{id}/agent/sessions/{sid}/cancel` | 取消会话 |
| 37 | GET | `/v1/workspaces/{id}/agent/sessions/{sid}/prompts/queued` | 排队状态 |
| 38 | GET | `/v1/workspaces/{id}/agent/sessions/{sid}/prompts/list` | 排队列表 |
| 39 | POST | `/v1/workspaces/{id}/agent/sessions/{sid}/prompts/clear` | 清除排队 |
| 40 | POST | `/v1/workspaces/{id}/agent/sessions/{sid}/summarize` | 摘要会话 |
| 41 | POST | `/v1/workspaces/{id}/agent/sessions/{sid}/undo` | 撤销上一轮 |
| 42 | POST | `/v1/workspaces/{id}/agent/sessions/{sid}/shell` | 执行 Shell |
| 43 | POST | `/v1/workspaces/{id}/config/set` | 设置配置字段 |
| 44 | POST | `/v1/workspaces/{id}/config/remove` | 移除配置字段 |
| 45 | POST | `/v1/workspaces/{id}/config/model` | 设置模型 |
| 46 | POST | `/v1/workspaces/{id}/config/compact` | 设置 Compact 模式 |
| 47 | POST | `/v1/workspaces/{id}/config/reload` | 从磁盘重载配置（不写文件） |
| 48 | POST | `/v1/workspaces/{id}/config/provider-key` | 设置 API Key |
| 49 | GET | `/v1/config/browser` | 读取 browser 配置 |
| 50 | PATCH | `/v1/config/browser` | 更新 browser 配置 |
| 51 | GET | `/v1/workspaces/{id}/project/needs-init` | 检查项目初始化 |
| 52 | POST | `/v1/workspaces/{id}/project/init` | 标记已初始化 |
| 53 | GET | `/v1/workspaces/{id}/project/init-prompt` | 初始化提示 |
| 54 | GET | `/v1/workspaces/{id}/skills` | Skills 列表 |
| 55 | POST | `/v1/workspaces/{id}/skills/read` | 读取 Skill |
| 56 | POST | `/v1/workspaces/{id}/mcp/refresh-tools` | 刷新 MCP 工具 |
| 57 | POST | `/v1/workspaces/{id}/mcp/read-resource` | 读取 MCP 资源 |
| 58 | POST | `/v1/workspaces/{id}/mcp/get-prompt` | 获取 MCP Prompt |
| 59 | GET | `/v1/workspaces/{id}/mcp/states` | MCP 状态 |
| 60 | POST | `/v1/workspaces/{id}/mcp/refresh-prompts` | 刷新 MCP Prompts |
| 61 | POST | `/v1/workspaces/{id}/mcp/refresh-resources` | 刷新 MCP Resources |
| 62 | POST | `/v1/workspaces/{id}/mcp/docker/enable` | 启用 Docker MCP |
| 63 | POST | `/v1/workspaces/{id}/mcp/docker/disable` | 禁用 Docker MCP |
| 64 | GET | `/v1/docs/` | Swagger 文档 |
| 65 | GET | `/v1/settings` | 桌面设置快照 |
| 66 | PATCH | `/v1/settings` | 字段级更新桌面设置 |
| 67 | POST | `/v1/settings/import` | 导入旧桌面 config.json |
| 68 | GET | `/v1/settings/workdirs` | 工作目录列表 |
| 69 | POST | `/v1/settings/workdirs` | 添加工作目录 |
| 70 | POST | `/v1/settings/workdirs/remove` | 移除工作目录 |
| 71 | POST | `/v1/settings/workdirs/default` | 设为默认工作目录 |
| 72 | POST | `/v1/settings/workdirs/validate` | 校验并移除失效工作目录 |
| 73 | PUT | `/v1/clients/{client_id}/lease` | 注册/续期客户端租约 |
| 74 | GET | `/v1/stats/overview` | 统计总览（全部工作目录聚合；`?force=1` 强制重算） |
| 75 | POST | `/v1/config/llmpool/refresh` | 刷新 llmPool provider 模型元数据 |
