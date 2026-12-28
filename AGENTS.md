# AGENTS.md — AI 开发实施规格

> ADM = Tauri 桌面端（`src/` + `src-tauri/`）+ Wails 桌面端 ADM-Go（`adm-go/`）+ Go Agent 服务端 / TUI（`admAgent/`），两个桌面端共用同一 server。
> 本文件只写执行规格：流程、边界、验证、文档路由、诊断。细节全在 `doc/`（目录索引见 [`doc/README.md`](doc/README.md)），与代码冲突时以代码为准。

## 0. 执行流程

1. 判定改动端：桌面端或 `admAgent/`。桌面端有两个实现——ADM（`src/` + `src-tauri/`）与 ADM-Go（`adm-go/frontend` + `adm-go/internal`），同一用户可见行为必须双端同步修改；确实只适用一端时，在提交信息或主题文档写明原因，禁止静默只改一端。`admAgent/` 是两端共用服务端，改它即同时生效。
2. 按「文档路由」读对应文档与 `doc/plans/*-plan.md`，不凭记忆猜约定。
3. 读现有实现（grep / LSP）后做最小必要修改，沿用现有风格与依赖。
4. 跑「验证矩阵」全部命中项，失败先修绿。
5. 同一次改动内同步文档；完整映射见 [`doc/conventions.md#文档同步更新强制`](doc/conventions.md#文档同步更新强制)。
6. 每次 `git commit` 检查 `adm` 仓库（Tauri 桌面端与 `adm-go/` Wails 桌面端同仓）与 `admAgent/`（服务端）：本次任务涉及的文件各自提交，禁止只提交其中一端而留下未提交的同步改动，也禁止夹带任务范围外改动。

## 1. 硬边界

- 桌面端 = ADM（`src/` + `src-tauri/`）与 ADM-Go（`adm-go/`，同属 `adm` 仓库）；TUI / 服务端 = `admAgent/`。桌面端与 `admAgent/` 未经明确指示不混改；ADM 与 ADM-Go 是同一产品的两个实现，用户可见行为改动必须双端同步，禁止只修一端。
- `adm-go/frontend` 是 `src/` 的镜像（`adm-go/scripts/sync-frontend.mjs`），只改 `src/`，不要手改镜像；ADM-Go 的 Go 实现（`adm-go/internal/`）与 ADM 的 Rust 实现（`src-tauri/src/`）按行为对齐，用户可见差异必须显式记录。
- `admAgent/` 可直接改：先搜源码确认现状；行为 / 契约改动必须同步文档并跑 Go 构建与相关测试。
- 只用 `pnpm`（不用 `npm` / `yarn`）；仓库没有 linter / formatter / JS 测试框架，不要新增。
- 工作目录切换（下拉 / 添加 / 删除）仅桌面端；TUI 只显示当前目录（`PrettyPath`）。
- **代码文件禁止写注释（admAgent 已全量清理）**：JS / HTML / Rust / Go 等任何源码中不得保留或新增注释（含行尾注释、块注释、Go 文档注释）；`admAgent/` 已有注释已全部删除，以后写代码同样不加注释。设计原因与踩坑写进对应主题文档。仅允许工具链、类型检查、构建必需的指令（如 `//go:embed`、`//go:build`、`// +build`、shebang、`@ts-nocheck`）；不得新增任何其他注释。
- 新约定写进对应主题文档，不堆回本文件；本文件最多加索引行。
- 文档写清「为什么」（踩坑原因、被否方案）；引用代码用符号名 / 路径，尽量不写行号。
- 契约字符串（开关名、配置键、事件名、错误 token，如 `options.bash_allow_all`、`thinking_mode_unsupported`）必须与代码逐字一致。
- `doc/plans/*-plan.md`、`doc/plans/*patch-*.md` 是历史记录，不随实现改写；行为变化写主题文档，必要时在开头补「后续变更见 …」。

## 2. 验证矩阵（收尾必跑）

| 改动 | 命令 |
| --- | --- |
| 前端 `src/`、`jsconfig`、类型声明 | `pnpm typecheck` |
| `admAgent/` Go 代码 | 在 `admAgent/` 内 `go build ./...` + `go test ./internal/... -count=1`；单测用 `-run 'TestName'` |
| 配置结构 / `json` 或 `jsonschema` tag / provider 类型（`internal/config/config.go`、`protocol.go`、`discover`） | 在 `admAgent/` 内 `go run . schema > schema.json`（生成产物，勿手改）；随后 `go test ./internal/cmd/ -run 'TestSchema' -count=1` |
| Go 改动要在 ADM 内生效 | `admAgent/build.ps1` → `pnpm agent:push`（重编并推送 sidecar，缺一不生效） |
| agent 行为回归 | `admAgent/scripts/eval.sh` / `eval.ps1`（手动，退出码 0 通过 / 1 回归 / 2 跳过）；判分器自测 `go test ./internal/eval/ -count=1` |
| Rust / 打包 / CI | `pnpm tauri build`；跨平台 `pnpm tauri:build:windows` / `:macos` / `:linux` |
| 手动联调 | `pnpm tauri dev`；清理产物 `pnpm tauri clean` |

环境噪声不算回归（未改动 HEAD 上同样复现）：Windows 下 `internal/shell` shebang 测试需 `/bin/bash`；`internal/server`、`internal/backend`（`TestBackend_ReloadSkills`）偶发 TempDir 句柄 / 文件锁抖动。

## 3. 文档路由（改前必读，改后同步）

| 改动落点 | 文档 |
| --- | --- |
| 文档目录索引（全部 `doc/` 文档的分类与查找入口） | [`doc/README.md`](doc/README.md) |
| 外壳 / 视图 / 路由 / IPC / 类型（`src/index.html`、`src/views/*.js`、`jsconfig.json`、`src/types.d.ts`） | [`doc/desktop/frontend-architecture.md`](doc/desktop/frontend-architecture.md) |
| Agent 视图交互与状态（`src/views/agent/` 的 store / render / ui / sse / workspace） | [`doc/desktop/frontend-agent-conventions.md`](doc/desktop/frontend-agent-conventions.md) |
| 剪贴板粘贴、PDF 附件（`attach.js`、`pdf.js`、Rust `read_clipboard_files` / `clipboard_*`） | [`doc/desktop/attachments.md`](doc/desktop/attachments.md) |
| `src-tauri/src/**`：自升级、下载、运行库预检、平台差异 | [`doc/desktop/rust-backend.md`](doc/desktop/rust-backend.md) |
| ADM-Go（`adm-go/internal/**`、`adm-go/build/**` 安装包与打包脚本） | [`adm-go/docs/DEVELOPMENT_PLAN.md`](adm-go/docs/DEVELOPMENT_PLAN.md)，并与 ADM 对应主题文档对照 |
| Docker 模型链路与模型页（`docker_model.rs`、`model_list.js`） | [`doc/desktop/docker-image-models.md`](doc/desktop/docker-image-models.md) |
| Agent 设置项与开关写入（`settings.rs`、`agent.rs` 的 `sync_*`、设置 / 模型 / memory 视图） | [`doc/desktop/agent-settings.md`](doc/desktop/agent-settings.md) |
| admAgent 服务端行为与前后端契约（loop / 压缩 / 事实块 / 归档编号 / 决策模式 / 代理 / 配置词表 / part 类型） | [`doc/server/admAgent-server.md`](doc/server/admAgent-server.md) |
| 压缩机制细节（触发、Summarize、取回、熔断） | [`doc/server/admAgent-context-compaction-flow.md`](doc/server/admAgent-context-compaction-flow.md) |
| HTTP API 端点 / 字段（`admAgent/internal/server`、`internal/proto`） | [`doc/server/server-api.md`](doc/server/server-api.md) |
| CI、打包、sidecar 分发（`build.yml`、`prepare-agent-binary.mjs`、`tauri.conf.json`） | [`doc/desktop/build-and-release.md`](doc/desktop/build-and-release.md) |
| agent 行为 eval（`admAgent/internal/eval`、`internal/cmd/eval.go`、fixture / 基线） | [`doc/plans/admAgent-eval-harness-plan.md`](doc/plans/admAgent-eval-harness-plan.md) |
| 工作边界、调试日志标记、文档同步映射 | [`doc/conventions.md`](doc/conventions.md) |
| llama-server 启动参数 / 模型清单 | `doc/reference/llamacpp.txt` / `doc/reference/model_list.json` |

改相关模块前先读的设计记录，避免重复踩坑：

- [`doc/plans/admAgent-fact-block-and-recall-refs-plan.md`](doc/plans/admAgent-fact-block-and-recall-refs-plan.md) — 事实块 + 归档编号 `#N` + `recall` 区间 / 展开（已实施：A + B1 + B2；B3 未做）
- [`doc/plans/admAgent-parallel-sessions-file-guards.md`](doc/plans/admAgent-parallel-sessions-file-guards.md) — 同目录多会话并行的服务端写保护（P0–P3 已实现）
- [`doc/plans/admAgent-prefix-budget-plan.md`](doc/plans/admAgent-prefix-budget-plan.md) — 固定前缀瘦身与预算守卫（git 剧本已搬入 skill；P0 + P1 已落地）
- [`doc/plans/admAgent-lsp-managed-runtime-plan.md`](doc/plans/admAgent-lsp-managed-runtime-plan.md) — LSP 现行实现 + 托管 runtime（P0 / SSE 进度 / P1 单主过滤 / Node 托管已落地；离线 pack、API token 未完成）
- [`doc/plans/admAgent-patch-bash-allow-all.md`](doc/plans/admAgent-patch-bash-allow-all.md) — `options.bash_allow_all`
- [`doc/plans/admAgent-patch-project-memory-sync.md`](doc/plans/admAgent-patch-project-memory-sync.md) — `options.project_memory_sync`
- [`doc/plans/agent-decision-mode-server-plan.md`](doc/plans/agent-decision-mode-server-plan.md) / [`doc/plans/agent-decision-output-plan.md`](doc/plans/agent-decision-output-plan.md) — 决策输出模式（服务端方案 P0–P3 已实施；前端输出计划 MVP 已实现）
- [`doc/plans/admAgent-undo-anchor-plan.md`](doc/plans/admAgent-undo-anchor-plan.md) — 每轮 / 跨轮撤销（P1/P2 已落地，P3 不做）
- [`doc/plans/admAgent-browser-tool-plan.md`](doc/plans/admAgent-browser-tool-plan.md) — 浏览器操作与调试工具：服务端内置 `browser` 工具 + CDP（**P0 + P1 已落地，P2 部分落地**）
- [`doc/plans/agent-stats-page-plan.md`](doc/plans/agent-stats-page-plan.md) — 底部栏「统计」页：服务端 `GET /v1/stats/overview` 聚合全部工作目录的对话轮次 / 累计用时 / 工具调用 / Token 估算（**已落地**；现行契约见 `doc/server/server-api.md`、`doc/server/admAgent-server.md`）
- [`doc/plans/config-server-centralization-plan.md`](doc/plans/config-server-centralization-plan.md) — 配置全面服务端化落地方案：桌面配置并入 `admAgent.json` 的 `desktop` 段 + `/v1/settings` 统一 API、工作目录上服务端、服务端常驻租约、双端薄客户端迁移（**已落地**，P0–P3；见 `doc/desktop/agent-settings.md`）
- [`doc/plans/admAgent-ai-logging-plan.md`](doc/plans/admAgent-ai-logging-plan.md) — 双 JSONL 文件日志系统实施规格：`adm-desktop.jsonl` / `admAgent.jsonl`（已落地；schema 见 `doc/reference/admAgent-log-schema.json`）
- [`doc/plans/admAgent-reasoning-lazy-render-plan.md`](doc/plans/admAgent-reasoning-lazy-render-plan.md) — 推理内容前端懒渲染：思考期只显示摘要、展开时才建 DOM；设置「实时思考」可切回实时模式（已落地）
- [`doc/session-history/README.md`](doc/session-history/README.md) — 历史会话分类索引（`.admAgent/admAgent.db` 快照，按内容分 12 类，含 `index.json` 与时间线）

## 4. 代码地图

- `admAgent/` — Go TUI（Bubbletea / lipgloss / ultraviolet）+ 共享后端 server；HTTP API 见 `doc/server/server-api.md`
- `src/` + `src-tauri/` — Tauri 桌面端：vanilla JS 前端、Rust 后端
- `adm-go/` — Wails v3 桌面端（Go）：前端由 `src/` 镜像生成，Go 服务与 Tauri Rust 后端按行为对齐；打包配置在 `adm-go/build/`
- `llmPool/` — 独立 Go 服务（OpenAI 兼容多密钥池网关 + 内嵌 Web 管理后台），文档在 `llmPool/docs/`
- `adm-binaries/` — 二进制仓库（编译产物直写；`pnpm agent:push` 覆盖远端，CI 自动 checkout）
- `website/` — 营销网站；`scripts/` — 仓库级工具脚本（Go 专用脚本在 `admAgent/scripts/`）

## 5. 运行时诊断

- **排查任何问题先取本地两份日志一起对照分析**：桌面端 `adm-desktop.jsonl`（UI/IPC/Rust 侧事件）+ 服务端 `admAgent.jsonl`（server/loop/LLM/工具侧事件），按同一时间段、trace/session/run 关联，不要只看其中一份下定论。
- admAgent 日志：Windows `%LOCALAPPDATA%\admAgent\log\admAgent.jsonl`，macOS/Linux `~/.cache/admAgent/admAgent.jsonl`；`ADMAGENT_LOG_DIR` 可覆盖目录；跨重启追加，20MB+3 轮转。
- 桌面日志：Windows `%LOCALAPPDATA%\ADM\logs\adm-desktop.jsonl`，macOS `~/Library/Application Support/com.adm.admapp/logs/adm-desktop.jsonl`，Linux `~/.local/share/com.adm.admapp/logs/adm-desktop.jsonl`；`ADM_LOG_DIR` 可覆盖目录。
- panic 与恢复：panic 栈在同文件 `proc.panic`（`sensitive=true`）；启动恢复从 `proc.start/exit/heartbeat` 与未闭合 turn/tool 推断 `server_exit`。查询用 `admAgent logs`，打包用 `admAgent diagnose`。
- 「对话中断」grep `llm.step.response|agent.turn.end|tool.call.end|sse.stream.detach`：`text_bytes=0` 但 `output_tokens` 很大 = 输出全漏进 reasoning（典型为 localModel 在 40k+ 上下文退化）。
- 旧 `adm_api_debug.log` / `admAgent.log` / `admAgent-panic.log` 只读发现，不再续写。
