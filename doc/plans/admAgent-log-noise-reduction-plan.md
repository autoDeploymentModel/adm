# admAgent / ADM 日志降噪与可排查性优化方案

> 状态：**已实施（P0 + P1，2026-12-29）**。
>
> 范围：`admAgent/internal/log`、`internal/server`、`internal/permission`（主）；ADM（`src-tauri/`）与 ADM-Go（`adm-go/`）桌面端对齐。
>
> 依据：[admAgent-ai-logging-plan.md](admAgent-ai-logging-plan.md) D6「Info 记 turn/tool 起止、step 摘要与响应、终态/慢调用；Debug 记请求细节/自动权限/…」；现行约定见 [conventions.md](../conventions.md)、[admAgent-server.md](../server/admAgent-server.md)。本文提出的是让实现回到该级别约定 + 修正访问日志口径，不新增 schema 字段。

## 1. 结论

日志事件本身设计够用，噪声集中在四处：

1. `internal/log.Emit` 不检查当前级别，`Debug` 事件在默认 `INFO` 下也落盘（当前样本 28.4%）；
2. HTTP 访问日志按「GET=debug、非 GET=info」一刀切，客户端每 10 秒一次的 `PUT /v1/clients/{client_id}/lease` 续租 + 各类轮询占 61.4%，真正想看的失败 / 慢请求被埋住；
3. `route` 被路径脱敏改写成 `path_<hash>`，HTTP 日志看不出是哪个接口（可排查性回归，当前 100% 命中）；
4. 自动放行的 `permission.check` 仍写 INFO（规格要求 debug）。

按 P0 改完预计服务端日志从约 15–18 MB/天降到约 5–6 MB/天（15.2 小时样本 -66%，约 11.8 MB → 4.0 MB），`20MB + 3` 的保留窗口从约 1.5–2 天恢复到约 2 周；不改 schema，不删 `tool.call.*` / `llm.step.*` / `agent.turn.*` / `sse.*` / `proc.*` 等业务与恢复事件。

## 2. 实测数据

数据取自 2026-12-29 本机日志（`%LOCALAPPDATA%\admAgent\log`、`%LOCALAPPDATA%\ADM\logs`）。

### 2.1 文件规模

| 文件 | 时间跨度 | 大小 | 行数 | 推算速度 |
| --- | --- | --- | --- | --- |
| `admAgent.jsonl`（当前） | 12-29 00:34 → 15:46（15.2h） | 12.1 MB | 24.4k | 约 18 MB/天（活跃使用日） |
| `admAgent.jsonl.1` | 12-27 16:15 → 12-29 00:34（32.3h） | 21.0 MB | 40.5k | 约 15 MB/天 |
| `adm-desktop.jsonl` | 12-27 16:19 → 12-29 15:46（约 2.7 天，全程 `debug_logging=true`） | 6.1 MB | 14.1k | 约 2.2 MB/天 |

### 2.2 当前 `admAgent.jsonl` 按事件分组的字节占比

| 分组 | 大小 | 占比 | 结论 |
| --- | --- | --- | --- |
| `http.*` 合计 | 7.22 MB | 61.4% | 大部分可降 |
| 　其中 `PUT /v1/clients/{client_id}/lease`（info） | 3.48 MB | 29.6% | 降（10s 续租心跳，8068 行） |
| 　其中 debug 级别 http（INFO 下仍写入） | 3.34 MB | 28.4% | 修级别门控即消失 |
| 　其中 info 级别 http（除 lease） | 0.41 MB | 3.5% | 改成问题导向后消失 |
| `tool.call.start` / `tool.call.end` | 2.01 MB | 17.1% | 保留 |
| `llm.step.request` / `llm.step.response` | 1.42 MB | 12.1% | 保留 |
| `permission.check` | 0.59 MB | 5.1% | 降（1049 条，全部是自动放行） |
| `log.message`（通用 slog） | 0.29 MB | 2.5% | 部分降（P2） |
| `proc.*`（含 heartbeat） | 0.10 MB | 0.9% | 保留（崩溃恢复用） |
| 其他 | 约 0.13 MB | 1.1% | 保留 |

（`http.*` 合计为汇总行，下面三行互斥。）

### 2.3 最近一次 server boot（11 分钟，活跃 agent 会话，0.65 MB）

- http debug 0.27 MB（301 对，含 `GET /v1/health` 152 次，该段约每 4 秒一次）
- http info 0.10 MB（其中 lease 66 对 58 KB）
- `permission.check` 0.04 MB（71 次，全部 auto-allow）
- tool / llm 事件约 0.20 MB

### 2.4 其他现象

- `route` 100% 被改写成 `path_<sha256_16>`：当前文件 16,518 / 16,518 条 http 事件没有可读路由；`path_9c9c1b59…` 实际是 `/v1/clients/{client_id}/lease`、`path_3633ead0…` 是 `/v1/health`。
- `log.writer.start` 报 `level=INFO`，同文件仍有 7,583 条 `lvl:"debug"`（全部来自 `Emit` 直写路径）。
- 桌面端在 `debug_logging=true` 时：`desktop.http` 成功请求与 server 端 `http.*` 重复（最新 boot 11 分钟：debug 88 对 + info 38 对）；每次启动写 3–4 条 `log.level.change`，其中 2–3 条是 `debug → debug` 重复。
- ADM-Go 的 `Logger.emit` 只拦 `Debug`：关闭调试日志后 `Info` 仍会落盘；Rust `submit` 是按完整阈值比较。

## 3. 方案

### P0-1 `Emit` 按级别过滤

**现状**：`internal/log/log.go` 的 `Emit` 直接 `NewEvent` → `Writer.Enqueue`，不看 `level`；只有 slog `Handler.Enabled` 判断级别。`internal/server/logging.go` 对 GET 请求 `Emit(slog.LevelDebug, ...)` 走直写路径，所以默认 `INFO` 下照样落盘。

**改法**：

- `Emit` 入口：`lvl < level.Level()` 直接返回；
- 例外：`evt` 以 `proc.` / `log.` 开头的生命周期事件不受过滤。原因：`proc.start/exit/heartbeat` 是崩溃恢复（D4）依据，`log.level.change` / `log.writer.start` 是级别审计；把级别调到 `warn` 排查时仍要保留。`proc.panic` 本身是 error，不受影响。

**测试**：默认 INFO 下 `Emit(LevelDebug)` 不入队；WARN / ERROR 仍写；`SetLevel(Error)` 后 `proc.heartbeat`、`log.level.change` 仍写。

**收益**：本文件 -3.34 MB（-28.4%），事件内容不变。

### P0-2 HTTP 访问日志改为「问题导向」

**现状**（`internal/server/logging.go` `loggingHandler`）：级别只看 method（GET=debug，其余=info）；每个请求固定写 `http.request` + `http.response` 两条；已有 4xx→warn / 5xx→error 分流。于是续租 `PUT .../lease`（非 GET）以 info 写两条；轮询类 GET 在 INFO 下本应隐藏却因 P0-1 问题泄漏。

**改法**：

- `http.request` 统一 Debug（保留崩溃前请求线索，仅详细模式可见）；
- `http.response` 分流：
  - `status >= 500` → error（不变）
  - `status >= 400` → warn（不变）
  - `dur_ms >= 1500` 且不是 SSE 路由（`/v1/workspaces/{id}/events`）→ info，附加 `slow: true`
  - 其余 2xx / 3xx → debug
- 默认 INFO 只保留「失败 + 慢调用」两类 HTTP 摘要（`method/route/status/dur_ms/bytes/trace.req` 都在同一行）；详细模式（`options.debug`）恢复完整访问对。
- SSE 连接时长等于流生命周期，`sse.stream.attach/detach` 已有专门事件，不参与访问日志判慢。
- 慢阈值定义为 `internal/server` 常量（1500ms），便于后续调整。

**取舍与备选**：不保留「非 GET 成功请求 INFO」。请求级明细已由各域事件覆盖（`config.reload`、`agent.turn.*`、`sse.stream.*` 等），HTTP 层只在异常时有排查价值；续租、保存、心跳等成功请求在 INFO 只会重新制造噪声。备选方案「非 GET 保留 INFO 但排除 lease/health」只能省约 30%，不推荐。

**收益**：本文件约 -4 MB（lease + 泄漏的 debug 轮询 + 绝大多数成功 info）；失败 / 慢请求不但没丢，还从 7.2 MB 访问日志里凸显出来。

### P0-3 修复 `route` 被脱敏吞掉

**现状**：`internal/log/redact.go` 的 `RedactValue` → `RedactString` 用 `unixPathRE` 把任何 `/a/b` 形式的字符串替换为 `path_<hash>`；`route` 的值恰是规范化模板 `/v1/clients/{client_id}/lease` → 100% 被改写。这是「route 改为规范模板」约定之后的脱敏副作用，不是预期行为。

**改法**：`RedactValue` 对 `key == "route"` 做值白名单——仅当值匹配 `^/[A-Za-z0-9._/{}-]*$` 时原样返回（截断到 512），否则走原脱敏。模板中的动态段已被 `{id}/{sid}/{client_id}/{key}/{job_id}/{lsp}` 占位，不含用户数据；原始路径仍只以 `path_hash` 出现。

**测试**：`http.request` 的 `route == "/v1/clients/{client_id}/lease"` 且 `path_hash` 保持哈希；含白名单外字符或非 `/v1` 路径仍被脱敏；`msg` 中的路径仍被脱敏。

**收益**：非体积收益；排查「哪个接口失败」不用再对哈希反查，`http.*` 与 `err` 日志第一次可读。

### P0-4 `permission.check` 降为 debug

**现状**：`internal/permission/permission.go` 6 处 `Emit(slog.LevelInfo, ..., "permission.check", ...)`（yolo / allowlist / hook / session / sandbox / persistent 自动放行），yolo 模式下每个工具调用一条；规格（ai-logging-plan 5.1 / 6.4）明确 `permission.check` 为 debug。

**改法**：6 处统一 `slog.LevelDebug`；交互审批的 `permission.request` / `permission.resolve` 保持 info。

**收益**：-0.59 MB（-5.1%）；工具调用已有 `tool.call.*` 覆盖。

### P1 桌面端对齐（ADM 与 ADM-Go 同步改）

| 项 | 现状 | 改法 |
| --- | --- | --- |
| `desktop.http.*` 成功请求 | 非 GET 成功仍写 info（`src-tauri/src/pages/agent.rs` 的 `agent_http_request`；ADM-Go 对应 `HTTPRequest`） | 成功一律 debug；4xx=warn / 5xx=error / 传输失败=warn 不变，与服务端口径一致 |
| `log.level.change` 重复 | 单次启动可写 3–4 条，`debug → debug` 重复 2–3 条 | `logging::set_level` 在新旧级别相同时只更新不写事件（Rust `common/logging.rs`、ADM-Go `internal/logging/logging.go`） |
| ADM-Go 级别过滤 | `Logger.emit` 只拦 Debug，关闭调试日志后 Info 仍落盘 | 与 Rust `submit` 对齐：`lvl < 当前级别` 都拦，warn / error 始终写 |

说明：桌面 `debug_logging=false` 时阈值为 `warn`（JS `setLogEnabled(false)` → `currentLevel=2`；Rust `disable_api_debug_log` → `Warn`），日常只有 warn+；`ui.sse.event` 逐条 debug 只在主动开启调试日志时出现，保留不改。

### P2 可选（是否纳入本期请审核）

- **通用 slog 降噪**：`internal/agent` 中 `buildTools` / `UpdateModels` / `coordinator.run` 等流程内部进度在 info（`log.message`，15h 约 0.3 MB）；建议纯进度类降为 debug，保留 loop / guard / 压缩 / undo 业务日志。
- **保留期**：P0 后约 5–6 MB/天，`20MB + 3` 已覆盖约 2 周，默认不动。若需更长历史，可只对备份文件 gzip（`.1..3.gz`，20MB → 约 1–2MB）或把 `MaxBackups` 提到 5；涉及轮转、读取与恢复兼容，需单独评审。

**明确不做**：不拆日志文件、不加采样 / 聚合服务、不改 schema v1、不删业务与恢复事件（`tool.call.*`、`llm.step.*`、`agent.turn.*`、`sse.*`、`proc.*`、`config.*`、panic / `raw.line`）。

## 4. 预期效果

| 指标 | 现状 | P0 后（估算） |
| --- | --- | --- |
| `admAgent.jsonl` 事件字节（15.2h 样本） | 11.76 MB | 约 4.0 MB（-66%） |
| 日均量 | 约 15–18 MB | 约 5–6 MB |
| `20MB + 3` 保留窗口 | 约 1.5–2 天 | 约 2 周 |
| HTTP 失败 / 慢请求 | 混在 7.2 MB 访问日志里 | 直接筛 `evt=http.response lvl>=warn` 或 `slow=true` |
| `route` 可读性 | 0%（全部 `path_<hash>`） | 100% 规范模板 |

## 5. 涉及文件

- 服务端 Go：`admAgent/internal/log/log.go`、`internal/log/redact.go`、`internal/server/logging.go`、`internal/permission/permission.go`；对应 `*_test.go`。`internal/log/event.go` 的 `Handler` 已按级别过滤，确认无需改。
- 桌面端 ADM：`src-tauri/src/pages/agent.rs`、`src-tauri/src/common/logging.rs`。
- 桌面端 ADM-Go：`adm-go/internal/agent/manager.go`（`HTTPRequest`）、`adm-go/internal/logging/logging.go`。
- 文档（实施时同步）：`doc/conventions.md`（JSONL 日志一节的级别规则、`route` 保留）、`doc/server/admAgent-server.md`、`doc/desktop/rust-backend.md`、`adm-go/docs/DEVELOPMENT_PLAN.md`；旧计划 `admAgent-ai-logging-plan.md` 开头补「后续变更见 …」。
- 不改：`doc/reference/admAgent-log-schema.json`、文件路径 / 轮转、`admAgent_logs` 查询语义。

## 6. 验证

- `admAgent/`：`go build ./...`；`go test ./internal/log/... ./internal/server/... ./internal/permission/... -count=1`（新增：Emit 级别门控、`route` 保留、慢请求 / 失败级别、permission 级别）。
- 桌面端：`pnpm typecheck`（若涉及 JS）；Rust / ADM-Go 各自既有构建与测试。
- 手工：默认 INFO 下跑一轮带工具调用的会话，确认新增 `http.*` 只有失败 / 慢请求、`lvl:"debug"` 为 0、`route` 可读；打开 `options.debug` / `debug_logging` 后访问日志恢复完整。

## 7. 决策记录（2026-12-29 已确认）

1. P0-2 采用「成功访问日志全部 debug，info 只留失败 / 慢」，不保留非 GET 成功 INFO 访问日志。
2. 慢请求阈值 1500ms；SSE 长连接路由 `/v1/workspaces/{id}/events` 不判慢。
3. 桌面端 `desktop.http` 成功日志降为 debug（ADM 与 ADM-Go 同步；`debug_logging` 打开时仍完整可见）。
4. P2 本期不纳入：通用 slog 进度日志暂不降级；保留期维持 `20MB + 3`、不做备份 gzip。
5. 默认级别维持不变（server `INFO`，桌面 `debug_logging=false` 即 `warn`）。

实施结果：P0（服务端）+ P1（桌面端 ADM / ADM-Go）已落地；验证：`go build ./...`、`go test ./internal/log/ ./internal/server/ ./internal/permission/ -count=1`、ADM-Go `go build ./...` + `go test ./internal/logging/ ./internal/agent/ -count=1`、`cargo check`。
