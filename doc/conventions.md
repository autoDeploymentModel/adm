# 工作边界、文档同步与调试日志

> 范围：改动范围约定（桌面端 / TUI / 服务端）、admAgent 可修改边界、工作目录功能归属、**代码 ↔ 文档同步更新映射表**，以及统一调试日志的写入方式与类型标记。

---

- 文档目录索引见 [`README.md`](README.md)（按端与类型分目录：`desktop/`、`server/`、`plans/`、`reference/`、`session-history/`）。
- admAgent api文档在 `doc/server/server-api.md`
- llama-server cli 启动参数文档  windows在`doc/reference/llamacpp.txt`，  macos在 `doc/reference/llamacpp-macos.txt`
- admAgent 源码在 `admAgent` 目录下，可直接搜索和修改；改前先确认现状，行为/契约改动同步文档并跑 Go 构建/相关测试；大型改动按对应 `doc/plans/*-plan.md` 执行。
- **改动必须区分桌面端和 TUI / 服务端**：每次改动前必须先告知用户改动目标是桌面端（`src/` + `src-tauri/`）还是 TUI / 服务端（`admAgent/`），未经明确指示不混改两端。
- **页面配置归属（2026-12 约定）**：**Agent / 统计 / 技能管理 / 云端模型** 走 admAgent 服务端 API；**首页 / 设置** 走桌面端配置并保存到桌面端 `config.json`（Rust `pages/settings.rs` 与 Go `SettingsService` 的 `load_settings` / `save_settings`）；唯一例外是 **设置 → 网络代理** 仍走 admAgent 服务端 `/v1/settings` 的 `agent.proxy`。桌面 `config.json` 只负责 `launch_params` / `theme` / `language`，不保存代理或 Agent 开关；详见 [`desktop/agent-settings.md`](desktop/agent-settings.md)。
- **工作目录由服务端持有、切换 UI 仅桌面端**：工作目录列表存储在服务端 `admAgent.json.desktop.workdirs`（ADM 与 ADM-Go 共享，`/v1/settings/workdirs*` 读写，规则见 `doc/server/server-api.md`）；TUI 只显示当前工作目录（PrettyPath），不做切换/下拉/添加/删除。所有工作目录切换 UI 在桌面端实现（ADM 与 ADM-Go 同步）。

## 文档同步更新（强制）

**代码改动与对应文档必须在同一次改动里一起更新**，不留 TODO、不留到「下次」。`AGENTS.md` 只是索引，正文全在 `doc/`；文档与代码冲突时以代码为准，但责任在改动方——发现描述过期要顺手修正。

映射表（按改动落点找文档，一次改动可能同时命中多行）：

| 改动落点 | 必须同步更新 |
| --- | --- |
| 外壳 / 视图模块 / 路由 / IPC 调用方式（`src/index.html`、`src/views/*.js`、`jsconfig.json`、`src/types.d.ts`） | [desktop/frontend-architecture.md](desktop/frontend-architecture.md) |
| Agent 视图交互与状态（`src/views/agent/` 的 store / render / ui / sse / workspace 等） | [desktop/frontend-agent-conventions.md](desktop/frontend-agent-conventions.md) |
| 剪贴板粘贴、PDF 附件（`attach.js`、`pdf.js`、`pdf_batch.js`、`src/vendor/pdfjs`、Rust 侧 `read_clipboard_files` / `clipboard_*`） | [desktop/attachments.md](desktop/attachments.md) |
| `src-tauri/src/**`（除 docker 与构建链路：自升级、下载、运行库预检、平台差异） | [desktop/rust-backend.md](desktop/rust-backend.md) |
| Docker 部署的模型（图片生成 / 文本生成语音）链路与模型页卡片流程（`docker_model.rs`、`model_list.js`） | [desktop/docker-image-models.md](desktop/docker-image-models.md) |
| Agent 设置项与开关写入链路（`settings.rs` / `agent.rs` 的 `sync_*`、`settings_dialog.js`、`cloud_models.js`、`memory.js`、模型下拉） | [desktop/agent-settings.md](desktop/agent-settings.md) |
| admAgent 服务端行为与前后端契约（loop / 压缩 / 事实块 / 归档编号 / 决策模式 / 代理 / 配置词表 / 新增 part 类型） | [server/admAgent-server.md](server/admAgent-server.md) |
| CI、打包、sidecar 分发与更新链路（`build.yml`、`prepare-agent-binary.mjs`、`tauri.conf.json` 打包项） | [desktop/build-and-release.md](desktop/build-and-release.md) |
| 调试日志标记、工作边界与流程约定 | 本文件 |
| HTTP API 端点 / 字段（`admAgent/internal/server`、`internal/proto`） | [server/server-api.md](server/server-api.md) |
| agent 行为 eval（`admAgent/internal/eval`、`internal/cmd/eval.go`、`admAgent/scripts/eval.*`、fixture / 任务 JSON / 基线） | [plans/admAgent-eval-harness-plan.md](plans/admAgent-eval-harness-plan.md) |
| 新增 / 删除 / 改名文档，或模块归属变化 | `AGENTS.md` 的「文档路由」/设计记录清单与 [`README.md`](README.md) 目录索引 |

规则：

- **新增约定写进对应主题文档**，不要堆回 `AGENTS.md`；索引里最多加一行。
- **写清「为什么」**（踩坑原因、被否掉的做法），不要只写「已实现 X」，否则下次会把同一个坑再踩一遍。
- 引用代码优先写符号名 / 文件路径，**尽量不写行号**（会过期）；确有必要写行号时，改到该处就同步更新。
- 契约字符串（开关名、配置键、事件名、错误 token，如 `thinking_mode_unsupported`、`options.bash_allow_all`）必须与代码逐字一致，改契约就改文档。
- 方案 / 实施记录（`doc/plans/*-plan.md`、`doc/plans/*patch-*.md` 等 `doc/plans/` 内文档）是历史记录，**不随实现演进改写**；行为变化写进主题文档，必要时在记录开头补一行「后续变更见 …」。
- 收尾自检：本次每个改动落点都能在上表命中，且对应文档已更新。

## JSONL 日志（`adm-desktop.jsonl` / `admAgent.jsonl`）

- 新日志统一为 schema v1 JSONL，契约见 [`reference/admAgent-log-schema.json`](reference/admAgent-log-schema.json) 与 [`plans/admAgent-ai-logging-plan.md`](plans/admAgent-ai-logging-plan.md)。桌面端只写 `adm-desktop.jsonl`，Go server/TUI 只写 `admAgent.jsonl`；旧 `adm_api_debug.log`、`admAgent.log`、`admAgent-panic.log` 只读发现，不再创建或续写。
- 写入必须经共享 writer：跨进程锁、100ms/50 条批量、20MB + 3 备份、锁内轮转。WARN/ERROR 与 turn/tool 终态立即 flush。不要恢复启动截断或长期持有日志句柄，否则会丢跨重启证据并写入已轮转 inode。
- `session/run/turn/step/tool_call/req/conn/boot` 是关联键；`run` 对应客户端提交，`turn` 对应实际执行生命周期。压缩重排队和 provider 重试保留 turn，独立排队 prompt 才新建 turn。
- `agent.turn.end` / `tool.call.end` 必须经 CAS finalizer，正常、取消、panic、fallback 只写一条权威终态。SIGKILL 后由 `admAgent.jsonl` 的 `proc.start/exit/heartbeat` 与未闭合 start 补 `terminal_source=inferred` 的终态。
- 默认 allowlist：ID、模型、工具名、错误码、状态、耗时、token/字节、路径 hash。prompt、工具入参、命令、stdout/stderr、body、配置值不得进入普通事件；panic/raw/payload 是 `sensitive=true` 的同文件例外，payload 默认关闭。
- 路径默认 hash；`ADM_LOG_PATHS=1` 才记录绝对路径。payload 默认关闭，`ADMAGENT_LOG_PAYLOAD=1`（Go）/ `ADM_LOG_PAYLOAD=1`（桌面）才写 `llm.payload` / `raw.payload`，且必须 `sensitive=true`。`ADMAGENT_LOG_DIR`、`ADM_LOG_DIR`、`ADM_DESKTOP_LOG` 只覆盖日志目录，不改变其他缓存目录。
- 查询用 `admAgent logs`，诊断用 `admAgent diagnose`；默认排除 raw/payload，panic 只返回摘要。`admAgent_logs` 默认限定当前会话（session）并返回缺失来源与旧 schema 信息。
- **供 AI 定位的高信号口径（2026-12-26）**：两处查询默认最低级别都是 `info`（debug 需显式 `level=debug`/`--level debug`；WARN/ERROR 始终保留）。`admAgent_logs` 默认 `format=digest`：先给 overview（匹配/显示数、时间窗、级别与来源统计、top events）和 issues（跨全部匹配条目，不只最近 N 条；含 warn/error、带 `err` 的条目、非 ok 的 `tool.call.end` / 非 completed 的 `agent.turn.end`、`ui.run_complete` 的 error_code，按最新在前），再给最近 `lines` 条；`format=compact|json` 只输出条目。`admAgent logs --digest` 复用同一 digest。`session` 默认当前会话，传 `session=*`（或 `all`）才查全部会话与无 trace 的全局桌面/服务端事件（server died、SSE 断开、`ui.error`）。
- **级别与噪声纪律**：失败终态必须能被级别筛出——`agent.turn.end` 的 `error`=error、`incomplete`=warn（completed/cancelled=info）；`tool.call.end` 非 ok=warn（panic/server_exit=error）；`http.response` 4xx=warn、5xx=error。同一生命周期只写一条 canonical 事件：不要再用直接 `slog` 重复输出（例如已删除的 `Loop tool result`、`Loop step tools done` 与 `llm.retry` 前的重复 warn）；agent loop 内保留的直接 `slog.*` 用 `*Context(stepCtx, ...)` 携带 trace。Go handler 还会把 attrs 里的 `session/run/turn/step/tool_call/req/conn/...` 在 ctx trace 缺失时提升到 `trace`，旧式 `slog` 调用也能被会话/trace 过滤命中。
- **HTTP 路由**：`http.request` / `http.response` 都带 `method` + 规范化 `route`（`/v1/workspaces/{id}/agent` 这类模板，动态段替换为 `{id}/{sid}/{key}/{job_id}/{lsp}`），不再把整条路径 hash 成不可读 route；`trace.req` 两端一致（桌面 `desktop.http.*` 带 `trace.req`，服务端回传/校验 `x-adm-req-id`）。`desktop.http.request/response` 不记录原始 path/query。`internal/log.RedactValue` 对 `route` 键做模板白名单放行（`^/(?:v1(?:/[A-Za-z0-9_/{}-]+)*|other)?$`），不能再被 `unixPathRE` 改写为 `path_<hash>`；原始路径仍只记 `path_hash`。
- **级别门控与访问日志口径（2026-12-29）**：`internal/log.Emit` 与桌面端日志提交都按当前级别过滤低于阈值的事件；仅 `proc.*` / `log.*` 生命周期事件不受 Go `Emit` 门控（崩溃恢复与 `log.level.change` / `log.writer.start` 审计始终保留）。HTTP 访问日志以问题为导向：`http.request` 恒 debug；`http.response` 仅 4xx=warn、5xx=error、慢调用（`dur_ms >= 1500` 且非 SSE 路由 `/v1/workspaces/{id}/events`，带 `slow=true`）升 info，其余成功请求 debug；`desktop.http.request/response` 成功请求同样 debug（4xx=warn、5xx=error、传输失败=warn 不变）；`permission.check`（yolo/allowlist/hook/session/sandbox/persistent 自动放行）一律 debug，交互 `permission.request` / `permission.resolve` 保持 info。排查失败/慢请求直接筛 `evt=http.response` 的 warn/error 或 `slow=true`；开 `options.debug` / 桌面 `debug_logging` 才看全量访问日志。桌面端 `debug_logging=false` 阈值 warn（抑制 info+debug）；级别切换写 `log.level.change` 审计，同级别重复设置不重复写。方案与实测见 [`plans/admAgent-log-noise-reduction-plan.md`](plans/admAgent-log-noise-reduction-plan.md)。
- 前端日志一律用 `ui.<domain>.<action>` 精确事件名（如 `ui.workspace.switch_done`、`ui.sse.mismatch_drop`、`ui.perf.render_slow`），不再新增 `ui.<COMP>.<level>` 这种两参数 shorthand；`ui.sse.event` 只记录非 message/agent_event/file 的关键事件，消息增量与逐条 message 调试全部移除；会话不匹配丢弃仍按 `tickMismatchDrop` 每 200 条采样。
- 桌面 `Settings.debug_logging` 控制 Info/Debug；关闭后 WARN/ERROR 仍落盘。旧 `agent_debug_log(line)` 保留兼容，但内部也转 JSONL；新代码使用 `agent_debug_log_batch` / `agent_debug_log_flush` 命令（`agent_debug_log_structured` 已删除）。
