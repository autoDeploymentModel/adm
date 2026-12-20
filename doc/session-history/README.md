# 项目历史会话索引

> 工作目录：`F:/trae/adm` · 数据源：`.admAgent/admAgent.db`（`sessions` / `messages` 表）
> 会话 **489** 个（含 5 个空会话） · 消息 **72,055** 条 · 时间跨度：2026-07-23 07:08 ~ 2026-12-19 21:04（UTC+8）
> 生成日期：2026-12-19 · 机器可读索引：[index.json](index.json) · 全量时间线：[00-timeline.md](00-timeline.md)

本目录把该项目在 admAgent 中产生的全部历史会话按内容归为 12 类。每个分类文件按日期倒序列出会话标题、摘要（首轮需求 → 最终结论/产出）、消息数和会话 ID 前 8 位；完整 UUID、时间、模型与涉及文件见 `index.json`。

分类依据是会话首轮请求与主要工作内容（会话后半段常顺势处理其他主题，归类以首轮/主干为准）；同一主题内的子话题可在分类文件的摘要中直接检索。本次整理会话自身也计入第 09 类。

## 分类总览

| 编号 | 分类 | 会话数 | 消息数 | 最近会话 | 内容范围 |
| --- | --- | ---: | ---: | --- | --- |
| 01 | [桌面端界面与交互](01-desktop-ui.md) | 58 | 10,102 | 2026-12-18 | ADM / ADM-Go 桌面端：前端页面与交互、Agent 聊天界面、会话列表与工作目录、设置/弹窗/升级、渲染与性能、i18n、剪贴板，以及桌面外壳（Rust / Wails）的配合改动 |
| 02 | [Agent 服务端与核心机制](02-agent-core.md) | 97 | 24,796 | 2026-12-19 | admAgent Go 服务端：agent loop、工具调用与提示词、推理/思考参数、决策模式、中断/超时、并发会话、上下文压缩与项目记忆、撤销、会话存储、配置/API、内存与循环守卫、浏览器工具 |
| 03 | [附件与多模态](03-attachments-multimodal.md) | 33 | 4,515 | 2026-12-01 | 附件上传/粘贴（含文件夹路径）、PDF/Office 处理与截图、图片识别/vision、多模态附件链路与相关调研 |
| 04 | [LSP / MCP / Skills](04-lsp-mcp-skills.md) | 21 | 5,078 | 2026-12-18 | LSP 托管运行时与安装/启动/修复、MCP 配置与工具、技能系统（含内置 skill）及相关对比调研 |
| 05 | [模型管理与推理引擎](05-models-inference.md) | 44 | 6,390 | 2026-12-07 | llama.cpp 版本/下载/启动/参数、模型列表与云端模型配置、Docker 模型镜像（Qwen-Image 等）、显存/GPU/代理、本地模型与音视频模型调研 |
| 06 | [日志系统与故障诊断](06-logging-diagnostics.md) | 31 | 5,258 | 2026-12-16 | AI 日志系统方案与 JSONL 实现、日志目录/工具与查询，以及日志分析类排障会话 |
| 07 | [构建、CI 与发布](07-build-ci-release.md) | 35 | 2,575 | 2026-12-12 | Tauri/Wails 打包、GitHub Actions、adm-binaries、版本标签与 Release、仓库体积/密钥清理与 Git 推送 |
| 08 | [代码审核与质量](08-code-review.md) | 34 | 5,984 | 2026-12-18 | 代码 / PR / 未提交改动的审核报告、安全评审、代码体检与优化建议 |
| 09 | [文档、版本记录与工程规范](09-docs-changelog.md) | 32 | 809 | 2026-12-19 | 版本更新记录整理、AGENTS.md 与 doc 文档维护、README / 组织页、工程规范与流程约定 |
| 10 | [外部项目调研与技术预研](10-research.md) | 35 | 4,429 | 2026-12-15 | 外部 GitHub 项目、框架 / 库 / API 文档、论文与文章调研 |
| 11 | [TUI 与终端](11-tui-terminal.md) | 10 | 558 | 2026-08-05 | TUI 鼠标/键盘事件、终端环境检测、bubbletea / ultraviolet 版本与鼠标问题调查 |
| 12 | [Git 提交与杂项](12-misc.md) | 59 | 1,561 | 2026-12-18 | 纯 Git 提交、目录清理、问候 / 天气 / 测试与空会话 |

## 常用主题定位

| 关键词 / 主题 | 去哪看 |
| --- | --- |
| 桌面端界面、聊天渲染、滚动/输入卡顿、工作目录切换、会话列表 UI | [01-desktop-ui.md](01-desktop-ui.md) |
| 附件、PDF / Office 截图、多图片识别、vision-bridge、文件夹粘贴 | [03-attachments-multimodal.md](03-attachments-multimodal.md) |
| LSP / gopls / vtsls / jsonls / 语言服务器安装修复 | [04-lsp-mcp-skills.md](04-lsp-mcp-skills.md) |
| MCP 配置与工具、Skills / 技能列表 / 内置 skill | [04-lsp-mcp-skills.md](04-lsp-mcp-skills.md) |
| llama.cpp 版本/启动/参数、模型下载与列表、Docker 模型镜像、显存/代理 | [05-models-inference.md](05-models-inference.md) |
| AI 日志系统（JSONL / schema）、日志目录与日志查询 | [06-logging-diagnostics.md](06-logging-diagnostics.md) |
| GitHub Actions / Tauri / Wails 打包、Release、adm-binaries | [07-build-ci-release.md](07-build-ci-release.md) |
| 代码审核 / PR 审核 / 代码体检 / 安全评审 | [08-code-review.md](08-code-review.md) |
| 版本更新记录（整理 vX 之后的更新）、AGENTS.md / README / 规范 | [09-docs-changelog.md](09-docs-changelog.md) |
| agent loop、工具调用失败、提示词、上下文压缩、项目记忆、决策模式、思考参数、撤销 | [02-agent-core.md](02-agent-core.md) |
| 浏览器工具（CDP / 超时 / not_started） | [02-agent-core.md](02-agent-core.md) |
| 外部项目 / 论文 / 框架调研（page-agent、pi-vcc、Wails 等） | [10-research.md](10-research.md) |
| TUI 鼠标 / 键盘 / 终端兼容 | [11-tui-terminal.md](11-tui-terminal.md) |
| Git 提交记录、空会话、问候/天气等 | [12-misc.md](12-misc.md) |

> 需要按标题/摘要/文件路径全文检索时，直接查 [index.json](index.json)；按日期浏览用 [00-timeline.md](00-timeline.md)。

## 月度分布

| 月份 | 会话数 | 消息数 | 主要分类（会话数） |
| --- | ---: | ---: | --- |
| 2026-12 | 106 | 18,808 | [Agent 服务端与核心机制](02-agent-core.md) 28、[构建、CI 与发布](07-build-ci-release.md) 20、[Git 提交与杂项](12-misc.md) 19、[桌面端界面与交互](01-desktop-ui.md) 11 |
| 2026-11 | 110 | 16,257 | [Agent 服务端与核心机制](02-agent-core.md) 26、[Git 提交与杂项](12-misc.md) 22、[日志系统与故障诊断](06-logging-diagnostics.md) 15、[LSP / MCP / Skills](04-lsp-mcp-skills.md) 10 |
| 2026-10 | 56 | 9,096 | [Agent 服务端与核心机制](02-agent-core.md) 13、[文档、版本记录与工程规范](09-docs-changelog.md) 10、[桌面端界面与交互](01-desktop-ui.md) 7、[模型管理与推理引擎](05-models-inference.md) 5 |
| 2026-09 | 124 | 17,017 | [Agent 服务端与核心机制](02-agent-core.md) 23、[模型管理与推理引擎](05-models-inference.md) 21、[桌面端界面与交互](01-desktop-ui.md) 17、[外部项目调研与技术预研](10-research.md) 15 |
| 2026-08 | 91 | 10,775 | [附件与多模态](03-attachments-multimodal.md) 17、[桌面端界面与交互](01-desktop-ui.md) 13、[代码审核与质量](08-code-review.md) 10、[TUI 与终端](11-tui-terminal.md) 10 |
| 2026-07 | 2 | 102 | [代码审核与质量](08-code-review.md) 1、[构建、CI 与发布](07-build-ci-release.md) 1 |

## 分类文件

- [01 · 桌面端界面与交互](01-desktop-ui.md) — ADM / ADM-Go 桌面端：前端页面与交互、Agent 聊天界面、会话列表与工作目录、设置/弹窗/升级、渲染与性能、i18n、剪贴板，以及桌面外壳（Rust / Wails）的配合改动（58 个会话）
- [02 · Agent 服务端与核心机制](02-agent-core.md) — admAgent Go 服务端：agent loop、工具调用与提示词、推理/思考参数、决策模式、中断/超时、并发会话、上下文压缩与项目记忆、撤销、会话存储、配置/API、内存与循环守卫、浏览器工具（97 个会话）
- [03 · 附件与多模态](03-attachments-multimodal.md) — 附件上传/粘贴（含文件夹路径）、PDF/Office 处理与截图、图片识别/vision、多模态附件链路与相关调研（33 个会话）
- [04 · LSP / MCP / Skills](04-lsp-mcp-skills.md) — LSP 托管运行时与安装/启动/修复、MCP 配置与工具、技能系统（含内置 skill）及相关对比调研（21 个会话）
- [05 · 模型管理与推理引擎](05-models-inference.md) — llama.cpp 版本/下载/启动/参数、模型列表与云端模型配置、Docker 模型镜像（Qwen-Image 等）、显存/GPU/代理、本地模型与音视频模型调研（44 个会话）
- [06 · 日志系统与故障诊断](06-logging-diagnostics.md) — AI 日志系统方案与 JSONL 实现、日志目录/工具与查询，以及日志分析类排障会话（31 个会话）
- [07 · 构建、CI 与发布](07-build-ci-release.md) — Tauri/Wails 打包、GitHub Actions、adm-binaries、版本标签与 Release、仓库体积/密钥清理与 Git 推送（35 个会话）
- [08 · 代码审核与质量](08-code-review.md) — 代码 / PR / 未提交改动的审核报告、安全评审、代码体检与优化建议（34 个会话）
- [09 · 文档、版本记录与工程规范](09-docs-changelog.md) — 版本更新记录整理、AGENTS.md 与 doc 文档维护、README / 组织页、工程规范与流程约定（32 个会话）
- [10 · 外部项目调研与技术预研](10-research.md) — 外部 GitHub 项目、框架 / 库 / API 文档、论文与文章调研（35 个会话）
- [11 · TUI 与终端](11-tui-terminal.md) — TUI 鼠标/键盘事件、终端环境检测、bubbletea / ultraviolet 版本与鼠标问题调查（10 个会话）
- [12 · Git 提交与杂项](12-misc.md) — 纯 Git 提交、目录清理、问候 / 天气 / 测试与空会话（59 个会话）

## 说明

- 会话来自本项目数据目录 `.admAgent/admAgent.db`；标题为数据库原始 title（部分被自动截断），表中 ID 为 UUID 前 8 位。
- 摘要由首轮用户请求与末轮助手结论拼合、截断而来；完整内容可查数据库或使用 `admAgent session show <UUID>`。
- 空会话（无消息的“新会话”标题）共 5 个，归入第 12 类；当前索引整理会话（ab327de9）归入第 09 类。
