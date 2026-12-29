# ADM 文档目录索引

> 全部产品 / 工程文档都放在 `doc/` 下，按作用分为 **现行主题文档**（`desktop/`、`server/`）、**方案与设计记录**（`plans/`）、**参考数据**（`reference/`）和 **历史会话索引**（`session-history/`）。
> 改代码前先按 `AGENTS.md` 的「文档路由」找对应主题文档；本索引用于查找和总览。文档与代码冲突时以代码为准。
>
> 最近整理：2026-12-21（原 `doc/` 根目录下的文档已按端与类型移动到上述子目录，旧路径引用已同步更新）。

## 目录结构

```
doc/
├── README.md                  # 本索引
├── conventions.md             # 工作边界、代码↔文档同步映射、JSONL 日志与调试约定（入口文档）
├── desktop/                   # 桌面端（ADM Tauri / ADM-Go）现行主题文档
├── server/                    # admAgent 服务端现行主题文档
├── plans/                     # 方案、实施规格、设计记录（历史记录，不随实现改写）
├── reference/                 # 参考数据与契约文件（JSONL schema、llama.cpp 参数、模型清单）
└── session-history/           # 项目历史会话分类索引（.admAgent/admAgent.db 快照，自成一册）
```

## 按关键词快速查找

| 我想找… | 去哪看 |
| --- | --- |
| 工作边界、改动端判定、代码↔文档同步映射、日志字段约定 | [conventions.md](conventions.md) |
| 前端页面 / 视图模块 / 路由 / IPC / 类型检查 | [desktop/frontend-architecture.md](desktop/frontend-architecture.md) |
| Agent 聊天视图：错误处理、消息懒渲染、拖拽、多会话并行 | [desktop/frontend-agent-conventions.md](desktop/frontend-agent-conventions.md) |
| 剪贴板粘贴、PDF 分批、文本附件 MIME 白名单 | [desktop/attachments.md](desktop/attachments.md) |
| Rust 后端：命令地图、自升级、下载、运行库预检、平台差异 | [desktop/rust-backend.md](desktop/rust-backend.md) |
| Docker 模型（图片生成 / 语音）：环境要求、拉镜像 / 启停 / 清理、模型页 | [desktop/docker-image-models.md](desktop/docker-image-models.md) |
| Agent 设置、云端模型、配置存储（`admAgent.json.desktop` + `/v1/settings`） | [desktop/agent-settings.md](desktop/agent-settings.md) |
| CI、打包、sidecar（内置 admAgent）分发与更新链路 | [desktop/build-and-release.md](desktop/build-and-release.md) |
| admAgent 服务端行为与契约：loop / 压缩 / 事实块 / 归档编号 / 决策模式 / 代理 / 配置词表 | [server/admAgent-server.md](server/admAgent-server.md) |
| 上下文压缩（Compaction）详细流程：触发、Summarize、取回、熔断 | [server/admAgent-context-compaction-flow.md](server/admAgent-context-compaction-flow.md) |
| HTTP API 端点 / 字段 / SSE 事件 / 错误处理 / 数据结构 | [server/server-api.md](server/server-api.md) |
| JSONL 日志事件 schema v1 契约 | [reference/admAgent-log-schema.json](reference/admAgent-log-schema.json) |
| llama-server CLI 启动参数说明 | [reference/llamacpp.txt](reference/llamacpp.txt) |
| 模型清单（`model_type` / `model_images` 等） | [reference/model_list.json](reference/model_list.json) |
| 历史方案 / 设计决策 / 实施规格（`*-plan.md`、`*patch-*.md`） | 下方「方案与设计记录」表 |
| 历史会话、过往排障过程 | [session-history/README.md](session-history/README.md) |

## 现行主题文档

主题文档描述**当前代码行为**，行为或契约变化时在同一次改动内同步（映射见 [conventions.md](conventions.md)）。

### 桌面端（`doc/desktop/`）

| 文档 | 范围与内容 |
| --- | --- |
| [frontend-architecture.md](desktop/frontend-architecture.md) | `src/` SPA 结构（视图模块 / 样式隔离 / 类型检查）、Tauri IPC 约定、多 workspace 并发与 Agent server 模式跨端分工 |
| [frontend-agent-conventions.md](desktop/frontend-agent-conventions.md) | Agent 视图错误处理、假完成检测、拖拽选择保护、工作目录切换、消息按轮懒渲染、同目录多会话并行前台状态 |
| [attachments.md](desktop/attachments.md) | 剪贴板粘贴与 PDF 分批：三平台剪贴板差异、文本附件 MIME 白名单（与服务端联动）、pdf.js 用法 |
| [rust-backend.md](desktop/rust-backend.md) | Rust 侧命令地图、应用自升级、下载链路、运行库预检与平台差异 |
| [docker-image-models.md](desktop/docker-image-models.md) | Docker 部署的模型（图片生成 / 文本生成语音）：运行环境硬性要求、拉镜像 / 启动 / 取消 / 清理链路、模型页加载顺序 |
| [agent-settings.md](desktop/agent-settings.md) | 桌面端全部配置项的存储与读写链路（`admAgent.json.desktop`、`/v1/settings*`、`/v1/config/*` 兼容端点） |
| [build-and-release.md](desktop/build-and-release.md) | CI、内置 admAgent 二进制的选包与推送、各平台打包与更新链路 |

### 服务端（`doc/server/`）

| 文档 | 范围与内容 |
| --- | --- |
| [admAgent-server.md](server/admAgent-server.md) | 服务端行为与前后端契约：Agent loop 抖动恢复、上下文压缩与事实块、系统提示词预算与提示词缓存、归档编号、决策输出模式、代理链路、配置词表 |
| [admAgent-context-compaction-flow.md](server/admAgent-context-compaction-flow.md) | 上下文压缩机制的流程级说明（审核稿）：谁在什么时机做什么、参数来源、失败处理；权威摘要见 `server/admAgent-server.md` 第 7 节 |
| [server-api.md](server/server-api.md) | admAgent server 模式 HTTP API 文档：全部端点、请求/响应字段、SSE 事件流、错误处理、数据结构定义 |

## 方案与设计记录（`plans/`）

> 这些文档是**历史记录**（方案、实施规格、`*patch-*` 改动记录与设计决策），按约定不随实现演进改写；当前行为以主题文档和代码为准。状态取自各文档开头或现行主题文档的标注。

| 文档 | 状态 | 范围 | 内容 |
| --- | --- | --- | --- |
| [config-server-centralization-plan.md](plans/config-server-centralization-plan.md) | 已落地（P0–P3，2026-12-21） | 服务端 + ADM + ADM-Go | 配置全面服务端化：桌面配置并入 `admAgent.json.desktop`、`/v1/settings` 统一 API、工作目录上服务端、常驻租约、双端薄客户端 |
| [admAgent-server-config-api-plan.md](plans/admAgent-server-config-api-plan.md) | 已落地（`/v1/config/*` 与 `admAgent config` CLI；现行契约见 `server/server-api.md`） | 服务端 + 桌面端 | 配置 API 化：服务端唯一写入者、`/v1/config/*`、全局 reload、CLI |
| [admAgent-fact-block-and-recall-refs-plan.md](plans/admAgent-fact-block-and-recall-refs-plan.md) | 已实施（A + B1 + B2；B3 未做） | 服务端 | 确定性事实块 + 会话级归档编号 `#N` + `recall` 区间 / 展开取回 |
| [admAgent-prefix-budget-plan.md](plans/admAgent-prefix-budget-plan.md) | P0 + P1 已落地；P2 / P3 未做 | 服务端 | 固定前缀瘦身与预算守卫：系统提示词 / 工具目录 / 前缀预算常量 / `TestPrefixBudget` |
| [admAgent-eval-harness-plan.md](plans/admAgent-eval-harness-plan.md) | 已实现（P0 + P1） | 服务端 | agent 运行时行为 eval 方案：`admAgent eval` 子命令、fixture、判分器与基线（改 eval 时仍需同步本文，见 `AGENTS.md`） |
| [admAgent-ai-logging-plan.md](plans/admAgent-ai-logging-plan.md) | 已实施（P0 / P1 / P2 主链路） | 服务端 + 桌面端 | 双 JSONL 文件日志系统实施规格：`adm-desktop.jsonl` / `admAgent.jsonl` |
| [admAgent-log-noise-reduction-plan.md](plans/admAgent-log-noise-reduction-plan.md) | 已实施（P0 + P1，2026-12-29） | 服务端 + 桌面端 | 日志降噪与可排查性优化：`Emit` 级别门控、HTTP 访问日志问题导向、`route` 脱敏修复、`permission.check` 降级、桌面端对齐 |
| [admAgent-lsp-managed-runtime-plan.md](plans/admAgent-lsp-managed-runtime-plan.md) | P0 核心 / SSE 进度 / P1 单主过滤 / Node 托管已落地；离线 pack、API token 未完成 | 服务端（桌面消费 API） | LSP 运行时托管与打包方案、默认白名单、托管 runtime、验收标准 |
| [admAgent-parallel-sessions-file-guards.md](plans/admAgent-parallel-sessions-file-guards.md) | 已实现（P0–P3） | 服务端 | 同目录多会话并行的写保护：undo 并发保护、按路径写锁、写前跨会话提示、读后校验 / 内容指纹 |
| [admAgent-undo-anchor-plan.md](plans/admAgent-undo-anchor-plan.md) | P1 / P2 已落地；P3 不做 | 服务端 + 桌面端 | 撤销能力：每轮撤销 / 跨轮撤销（`anchor`）、快照保留窗口 `options.undo_checkpoints`、非 git 目录限制 |
| [agent-decision-mode-server-plan.md](plans/agent-decision-mode-server-plan.md) | P0–P3 已实施 | 服务端 + 桌面端 | 决策模式上移到服务端：旁路决策轮、`decision` 请求字段、专用 `decision` part、`json_schema` 强制 |
| [agent-decision-output-plan.md](plans/agent-decision-output-plan.md) | 桌面端无概率 MVP 已实现（后续输出契约由服务端方案接管） | 桌面端 | Agent 特殊决策输出模式：Choice / Noul / Score、无概率 MVP 实际实现说明 |
| [admAgent-reasoning-lazy-render-plan.md](plans/admAgent-reasoning-lazy-render-plan.md) | 已落地 | 桌面端前端 + 桌面设置 | 推理内容前端懒渲染 + 「实时思考」设置开关 |
| [admAgent-browser-tool-plan.md](plans/admAgent-browser-tool-plan.md) | P0 + P1 已落地；P2 部分落地（桌面设置与配置 API 已接入；托管下载 / 依赖 doctor / `/browser/status`、`/browser/close` 未做） | 服务端 + 桌面设置 | 浏览器操作与调试工具：内置单一 `browser` 工具 + go-rod / CDP、按需下载、headless 默认 |
| [admAgent-patch-bash-allow-all.md](plans/admAgent-patch-bash-allow-all.md) | 已落盘（设计记录） | 服务端 | `options.bash_allow_all`：关闭 bash 命令黑名单与 Linux 使用前置条件 |
| [admAgent-patch-project-memory-sync.md](plans/admAgent-patch-project-memory-sync.md) | 已落盘（设计记录） | 服务端 | `options.project_memory_sync`：压缩时是否自动提取记忆规则 |
| [agent-stats-page-plan.md](plans/agent-stats-page-plan.md) | 已落地（2026-12-23；现行契约见 `server/server-api.md`、`server/admAgent-server.md`） | 服务端 + 共享前端 | 底部栏「统计」页实施规格：`GET /v1/stats/overview` 聚合对话轮次 / 用时 / 工具调用 / Token 估算、SQL 与夹具契约 |

## 参考数据（`reference/`）

| 文件 | 说明 |
| --- | --- |
| [admAgent-log-schema.json](reference/admAgent-log-schema.json) | JSONL 日志事件 schema v1 契约（`adm-desktop.jsonl` / `admAgent.jsonl` 共用字段、级别与隐私约束） |
| [llamacpp.txt](reference/llamacpp.txt) | llama-server CLI 启动参数说明（Windows；设置页启动参数说明引用此文件） |
| [model_list.json](reference/model_list.json) | 模型清单：`model_type`、`model_images` 等字段，模型页与 Docker 模型链路按此归类 |

## 历史会话索引（`session-history/`）

项目在 admAgent 中产生的全部历史会话按内容分为 12 类，按日期倒序记录标题、摘要、消息数与会话 ID：

- [session-history/README.md](session-history/README.md) — 历史会话索引总入口（分类总览、常用主题定位、月度分布）
- [session-history/00-timeline.md](session-history/00-timeline.md) — 全量时间线
- `session-history/index.json` — 机器可读索引（完整 UUID、时间、模型与涉及文件）

## 维护约定

- **新增主题文档**：桌面端放 `desktop/`，服务端放 `server/`，跨端通用约定（如 `conventions.md`）放 `doc/` 根目录；新增 / 删除 / 改名后同步本索引、`AGENTS.md` 的「文档路由」/设计记录清单以及 [conventions.md](conventions.md) 的同步映射表。
- **方案 / 实施记录**：统一放 `plans/`（`*-plan.md`、`*patch-*.md` 等），作为历史记录不随实现改写；行为变化写到主题文档，必要时在记录开头补「后续变更见 …」。
- **参考数据**：schema、参数清单、模型清单等非叙述性文件放 `reference/`。
- **`session-history/`**：由历史会话快照生成的数据，保持其内部结构，不手工编辑。
- **文档与代码冲突时以代码为准**；排查问题先按 `AGENTS.md` 第 5 节同时对比桌面端与服务端两份 JSONL 日志。
