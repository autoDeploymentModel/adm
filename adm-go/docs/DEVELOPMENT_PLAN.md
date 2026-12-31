# ADM-Go 开发方案（Wails v3 桌面端 1:1 复刻）

> **2026-12-26 后续变更（Wails 升级到 v3.2.0，已落地）**：Wails 运行时（`adm-go/go.mod`）、本机 `wails3` CLI 与 CI 的 `WAILS_VERSION`（根 `.github/workflows/build.yml`）由 v3.1.0 升到 v3.2.0，`SystemService.GetDesktopRuntimeVersion` 返回 `wails/v3.2.0`，`adm-go/README.md` 同步更新。原因：v3.2.0 修复页面拉取慢时大事件丢失（`run_complete` 等长事件）、退出时未同步销毁全部窗口、托盘更新图标后丢失 tooltip、单实例锁未在退出开头释放、窗口居中抢焦点等问题并包含安全修复。`wails3 generate bindings` 产物与 v3.1.0 逐字节一致；`DisableOverscroll` / `DisableBounce` 等变更选项本项目未使用，业务代码无需适配。本地开发需重装 CLI：`go install github.com/wailsapp/wails/v3/cmd/wails3@v3.2.0`。

> **2026-12 后续变更（页面分工，已落地）**：Agent / 统计 / 技能管理 / 云端模型继续走 admAgent 服务端 API；首页 / 设置改为桌面端配置并保存到 `config.json`（`load_settings` / `save_settings`，字段 `launch_params` / `theme` / `language`，缺省 `ctx_size=128000`、`theme="vscode"`、`language="zh"`；未知旧字段保留），唯一例外是设置 → 网络代理仍走服务端 `PATCH /v1/settings` 的 `agent.proxy`。`SettingsService` 恢复 `LoadSettings` / `SaveSettings` 并保留本机 `SetDebugLogging`；工作目录、Agent 开关、模型、调试日志、技能映射等仍走 `/v1/settings*`。`main.go` 后台 `WarmDaemon` 保留，但仅当 `config.json` 仍含旧 Agent 字段时才 `POST /v1/settings/import`（`source:"adm-go"`，幂等）。前端共享 `src/settings.js`：`loadDesktopSettings` / `patchDesktopSettings` 走桌面 IPC，`loadSettings` / `patchSettings` 走服务端；启动顺序与错误横幅见 `doc/desktop/frontend-architecture.md`。
>
> **2026-12-26 后续变更（更新源切到 GitCode Releases，已落地）**：`check_update` 不再请求 `https://adm.tuduoduo.top/update-adm-go.json`，改拉 GitCode Releases API `https://api.gitcode.com/api/v5/repos/AutoDeployModel/adm/releases?per_page=20`（15s 超时），跳过 `prerelease`、按 tag 去 `v` 后的版本号取最高正式版；从同一 Release 资产中按 `adm-go-<ver>-<platform>-<arch>.<ext>` 选当前平台/架构（前缀严格 `adm-go-`，不会误选 `ADM_*` 安装包，Windows `.exe` / macOS `.dmg`、`.pkg` / Linux `.deb`，有 `APPIMAGE` 环境变量时优先 `.AppImage`）；`changelog_url` 指向 GitCode Release 页面。`ADM_GO_UPDATE_URL` 改为覆盖该 Releases API 地址。不再从清单读取 `llamacppVersion`：仅未安装 llama-server 时 `llamacpp_needs_update=true`，`llamacpp_remote_version` 为空字符串，已安装不做版本比较自动升级（走设置页「重新安装」）。与 Tauri 版 `check_update` 行为对齐。

> 状态：**待审核**（v0.1，2026-12-06）
> 目标仓库：`F:/trae/adm/adm-go`（已并入 `adm` 仓库，作为 `adm-go/` 子目录）
> 参考基线：ADM `v0.8.7`（Tauri `2.11.5` + Rust + 原生 HTML/CSS/JS）
> 服务端基线：`admAgent/` 当前实现（HTTP API 见 `../doc/server/server-api.md`）
> Wails 基线：v3.1.x（2026-10-26 发布 v3.0.0 稳定版，之后每周 minor；实现时锁定精确 tag，不使用 nightly）

本文只描述实现方案，不包含实现代码。审核通过后按第 8 节里程碑执行。

---

## 1. 目标、范围与验收口径

### 1.1 目标

用 Wails v3 重写 ADM 桌面端外壳与后端，**完全复刻现有 Tauri 版的页面、交互、状态机与数据契约**，并继续复用：

- 同一套 `admAgent` 服务端（Unix socket / Windows named pipe，多 workspace）；
- 同一套本地模型运行时（`llama-server`、Docker 模型容器）；
- 同一份用户数据（`config.json`、`admAgent.json`、模型、llama.cpp、日志、技能、项目记忆）。

最终产物：

- 单个 Go 主程序 + 内置 `admAgent` sidecar；
- Windows NSIS、macOS DMG、Linux deb/AppImage 安装包；
- 保留托盘、单实例、自升级、微信 Bot、技能商店等全部现有能力。

### 1.2 “1:1” 的判定标准

| 维度 | 要求 |
| --- | --- |
| 页面 | 6 个视图（`#/list` / `#/agent` / `#/settings` / `#/cloud` / `#/skills` / `#/stats`）+ 壳层；路由、DOM id/class、布局、主题、中英文案保持一致 |
| 交互 | 所有按钮、弹窗、快捷键、拖拽、粘贴、滚动、分页、折叠、确认流程一致 |
| 状态机 | Agent 多 workspace / 多会话并行、SSE 断线重连、run_complete 兜底、PDF 分批、自动续跑、撤销、压缩、项目记忆等边界行为一致 |
| 契约 | 命令名、事件名、payload 字段、`config.json` 字段、`admAgent` HTTP 端点与状态码处理、日志 schema 逐字一致 |
| 数据 | 直接读取现有 ADM 用户数据；升级/回退不迁移、不丢字段、不覆盖用户配置 |
| 平台 | Windows x64/arm64、macOS Intel/Apple Silicon、Linux x64/arm64 行为对齐；允许原生控件差异 |

**允许的差异**：窗口装饰、系统菜单、安装器 UI 等由 OS/框架决定的视觉细节；不得以“框架不同”为由减少功能。

### 1.3 非目标

- 不修改 `admAgent/` 服务端、TUI、HTTP API 或数据库；
- 不重构前端为 React/Vue/Svelte，不引入打包器；
- 不新增产品功能，不做 UI 改版；
- 不做移动端、Wails server build、在线 Web 版；
- 不保留 Tauri 依赖、Rust 代码或 Tauri 构建链路。

### 1.4 通过标准

1. 附录 D 的页面验收清单全部通过，无 P0/P1 功能缺口；
2. 与 Tauri 版并排操作，命令/事件/文案/布局一致（允许上述平台差异）；
3. 用现有 ADM 数据目录启动，模型、会话、设置、技能、微信绑定全部可用；
4. `go test ./... -race`、前端语法检查、三平台安装包冒烟全部通过；
5. 关键性能指标满足第 9.4 节预算。

---

## 2. 现状盘点（移植清单）

### 2.1 技术栈与进程模型

- 桌面端：Tauri 2.11.5 + Rust + 无框架原生 HTML/CSS/JS；`src/` 原样作为 `frontendDist`，无打包工具。
- 单窗口 SPA + hash 路由；`index.html` 是壳层，动态 `import()` 加载 6 个视图模块。
- Agent 视图拆为 `src/views/agent/` 下 26 个子模块，共享 `store.js` 状态池。
- 进程模型：
  - 桌面主进程：窗口、托盘、更新、模型/Docker/Agent 管理；
  - `admAgent` server 子进程：共享单进程，绑定平台默认本地传输，不占 TCP 端口；
  - `llama-server` 子进程：默认端口 `5678`，每个桌面实例最多一个；
  - Docker 模型：`docker` CLI 拉镜像/起容器，图片生成端口 `64646`，TTS 端口 `50000`；
  - 微信 Bot：Rust `wechatbot` crate 走 iLink HTTP 长轮询。

> 结论：Wails 版只需替换“桌面主进程 + Rust 后端 + IPC/事件/插件桥”，`admAgent` 与 `llama-server` 契约保持不变。

### 2.2 页面与功能清单

| 路由 | 视图文件 | 核心功能 | 主要后端依赖 |
| --- | --- | --- | --- |
| `#/list` | `views/model_list.js` | 模型类型 TAB（text/vision/image/tts/asr）、远程清单+缓存、本地模型扫描、分片 `.part` 进度、下载/删除、启动/停止、llama.cpp 安装/升级/重装、Docker 模型部署/启停/取消/删除、WebUI 打开、内存可用性校验 | `fetch_model_list`、`get_cached_model_list`、`scan_local_models`、`download_model`、`start_model`、`docker_*`、`check_update` |
| `#/agent` | `views/agent.js` + `agent/*` | 工作区选择/新增/默认/删除、会话列表分页、消息按轮懒渲染、流式输出、Markdown、工具卡片、推理折叠、决策模式、权限确认、Skill 选择、MCP/LSP 面板、模型/推理强度、附件/PDF 分批、项目记忆、手动压缩、撤销、大纲、Todo、微信跟随、自动续跑、状态栏 | `agent_http_request`、`agent_subscribe_events`、`start/stop_agent_server`、`create/switch_workspace`、`read/update_project_memory`、`check_git_repo`、附件/剪贴板命令 |
| `#/settings` | `views/settings.js` | 模型启动参数、多卡模式、外观主题、语言、微信 Bot 绑定/二维码/配对码/活动、网络代理、版本信息、重新安装 llama.cpp、检查更新、关于 | `load/save_settings`、`get_*_version`、`start_ilink_login` 等、`reinstall_llamacpp` |
| `#/cloud` | `views/cloud_models.js` | 云端 Provider 列表、添加/编辑/删除、Base URL/API Key/模型 ID/上下文/图片能力、`/models` 探测、激活模型、热同步服务端；llmPool 授权接入（按钮文案「获取免费模型」，位于「添加云端模型」下方，附「免费提供国内大模型，会收集用户数据」提示；自动授权弹窗 + 独立授权成功视图；已授权后隐藏接入入口，llmpool 卡片仅显示「撤销授权」；llmpool 模型上下文/能力在云端页挂载/聚焦与 Agent 页聚焦/打开模型下拉/切换工作目录时经 `POST /v1/config/llmpool/refresh` 自动同步） | `list/add/update/delete_cloud_provider`、`llmpool_auth_start/status/cancel/revoke`、`probe_models_endpoint`、`agent_http_request` |
| `#/skills` | `views/skills.js` | 技能商店/我的技能、搜索、商店安装、本地 ZIP 上传、安装位置（全局/项目）、卸载、查看 SKILL.md、安装来源 | `fetch_skill_store`、`install_skill`、`install_skill_from_zip`、`uninstall_skill`、`list_installed_skills` |
| `#/stats` | `views/stats.js` | 底部栏「统计」（技能管理右侧）：综合总汇（对话轮次 / 累计用时 / 工具调用 / 估算 Token）、Token 构成条、近 30 天趋势、常用工具 Top 6、按项目列表（排序 / 展开详情）、刷新（`?force=1`）与错误态重试；排序存服务端 `desktop.ui.stats_sort` | `agent_http_request`（`GET /v1/settings`、`GET|PATCH /v1/settings` 的排序写入、`GET /v1/stats/overview`）；无新增命令 |
| 壳层 | `index.html` | 硬件栏（CPU/内存/GPU 多卡下拉）、底部导航、托盘、单实例、全局更新弹窗、模型生命周期提示、路由拦截、全局错误日志、主题变量 | `get_system_info`、`check_update`、`download_app_update`、`install_app_update`、`get_platform_*` |

Agent 视图内部模块（全部需要行为对齐）：

- `store.js`：workspace 状态池、`runs/queued` 会话级运行登记、快照冻结；
- `session.js`：会话分页、默认打开上次会话、消息整表加载、按轮折叠、大纲；
- `sse.js`：事件分发、run_complete 丢失兜底、假完成检测、断线重连；
- `send.js`：发送、自动建会话、并发会话限制、附件转换前置；
- `attach.js` / `pdf.js` / `pdf_batch.js`：粘贴、文本 MIME、PDF 分批；
- `render.js`：Markdown、流式增量、工具卡片、轮标题缓存、滚动/选择保护；
- `model.js` / `reasoning.js` / `decision_mode.js`：模型、推理强度、决策模式；
- `tools.js` / `skill_selector.js` / `mcp_dialog.js` / `lsp_fix.js`：技能、MCP、LSP；
- `memory.js` / `compact.js` / `undo.js` / `workspace.js` / `ui.js` / `permission.js` / `autocontinue.js` / `error.js` / `log.js`。

### 2.3 Rust 模块与命令数量

| 模块 | 职责 | 命令数（约） |
| --- | --- | --- |
| `pages/index.rs` | 系统信息、更新检查、llama.cpp 下载、VC++/Vulkan 预检、应用自升级 | 8 |
| `pages/model_list.rs` | 远程清单/缓存、本地扫描、下载、启动/停止、崩溃监控 | 12 |
| `pages/docker_model.rs` | Docker 环境/镜像/任务/容器生命周期 | 10 |
| `pages/settings.rs` | 版本号、桌面 `config.json` 读写（`load_settings` / `save_settings`）；Agent / 统计 / 技能 / 云端模型与代理走服务端 `/v1/settings*` | 5 |
| `pages/agent.rs` | 工作区、云端模型、MCP、Agent sidecar、HTTP/SSE、附件、剪贴板、日志、项目记忆、LSP、诊断 | 40+ |
| `pages/ilink.rs` | 微信 iLink Bot 登录/桥接/跟随 | 9 |
| `pages/skills.rs` | 技能商店、ZIP 校验/安装/卸载/列表 | 5 |
| `common/*` | 路径、下载/解压、进程、日志、错误 | 不支持 IPC |

完整命令映射见附录 A。

### 2.4 事件契约（桌面端内部）

| 事件 | 方向 | payload | 说明 |
| --- | --- | --- | --- |
| `agent-sse-event` | Go→前端 | `{type, data, workspace_id}` | `admAgent` SSE 原样转发；`type` 为 SSE `event:` 行，`data` 为解析后的 JSON |
| `agent-sse-error` | Go→前端 | 无 | 当前 Rust 未实际 emit；前端保留重连监听。Wails 版可保持不发 |
| `agent-server-ready` | Go→前端 | `{host, workspace_id}` | 服务就绪 |
| `agent-server-died` | Go→前端 | `{}` | 自有 sidecar 实际退出，或复用的共享 server 连续 3 次建连失败（`desktop.server.died evidence=transport_unreachable`），前端自愈重启 |
| `agent-config-restored` | Go→前端 | `{ok}` 或错误 | `admAgent.json` 损坏自动恢复通知 |
| `model-log` | Go→前端 | `{model_id?, line, source}` | llama-server / admAgent stdout/stderr |
| `model-started` | Go→前端 | `{model_id, port}` | 本地模型或 Docker 模型启动成功 |
| `model-stopped` | Go→前端 | `{model_id}` | 主动停止/正常退出 |
| `model-error` | Go→前端 | `{model_id, error, exit_code, port_busy}` | 启动失败（就绪探测窗口内退出/端口占用） |
| `model-crashed` | Go→前端 | `{model_id, exit_code, reason, auto_restart}` | 运行期崩溃；`reason` 取最后一行输出 |
| `download-progress` | Go→前端 | `{model_id, progress, downloaded, total?, type?}` | 模型/mmproj 下载进度 |
| `download-complete` | Go→前端 | `{model_id, type}` | 下载完成 |
| `download-error` | Go→前端 |  | 前端有监听，Rust 当前未发；保留 |
| `docker-progress` | Go→前端 | `{model_id, stage, progress, message}` | Docker 长任务进度 |
| `llamacpp-download-progress` | Go→前端 | `{status: downloading/extracting/done, progress}` | llama.cpp 安装 |
| `app-update-progress` | Go→前端 | `{status: downloading/done, progress}` | 应用自升级下载 |
| `ilink-status` | Go→前端 | `{state, bound, enabled, bot_id, owner, error, msg_in, msg_out, follow, qrcode_img?, qrcode_url?, retry?}` | 微信状态 |
| `ilink-activity` | Go→前端 | `{ts, direction, wx_user, summary}` | 微信收发摘要 |

### 2.5 数据目录与路径

| 内容 | Windows | macOS / Linux |
| --- | --- | --- |
| 数据根目录 | 可执行文件目录（`get_data_dir` 回退 exe 目录）；exe 目录不可写时回退 `%LOCALAPPDATA%\ADM-Go`（机器级安装 / MSIX） | `~/Library/Application Support/com.adm.admgo`（macOS） / `~/.local/share/com.adm.admgo`（Linux） |
| `config.json` | `<数据根>/config.json`（首页 / 设置桌面配置：`launch_params` / `theme` / `language`，保留旧字段） | 同左 |
| 模型 | `<数据根>/models` | 同左 |
| llama.cpp | `<base_dir>/llamacpp` | 同左 |
| 更新包 | `<数据根>/updates`（失败回退 `<base_dir>/updates`） | 同左 |
| 模型清单缓存 | `<数据根>/model_list_cache.json` | 同左 |
| 桌面日志 | `%LOCALAPPDATA%\ADM\logs\adm-desktop.jsonl` | `.../com.adm.admgo/logs/adm-desktop.jsonl` |
| 服务端日志 | `%LOCALAPPDATA%\admAgent\log\admAgent.jsonl` | `~/.cache/admAgent/admAgent.jsonl` |
| admAgent 二进制 | 主程序同目录 `admAgent.exe` | `ADM.app/Contents/MacOS/admAgent` / `/usr/bin/admAgent` / AppImage `usr/bin` |
| admAgent 配置 | `%LOCALAPPDATA%\admAgent\admAgent.json` | `~/.config/admAgent/admAgent.json` |
| 全局技能 | `%LOCALAPPDATA%\admAgent\skills` + `~/.agents/skills` + `~/.claude/skills` | `${XDG_CONFIG_HOME:-~/.config}/admAgent/skills` + `~/.agents/skills` + `~/.claude/skills` |
| 项目技能 | `<workdir>/.agents/skills` | 同左 |
| 微信凭据 | `<数据根>/wechatbot_credentials.json` | 同左 |
| 项目记忆 | `{workspace data_dir}/project_memory.json` | 同左 |

`get_base_dir` 的 Windows 回退顺序：资源目录（存在 `llamacpp/`）→ 当前目录向上查找 `llamacpp/` → exe 目录。macOS/Linux 固定用户数据目录。Go 侧必须逐条复刻。

> 安装目录不可写时（机器级安装进 Program Files、MSIX 只读包）不能沿用 exe 目录：`config.json`、模型与 `llamacpp` 都会因 Access is denied 创建失败。此时 `get_data_dir` / `get_base_dir` 回退 `%LOCALAPPDATA%\ADM-Go`。Windows NSIS 默认按用户安装到 `$LOCALAPPDATA\ADM-Go`（免 UAC，安装目录即数据目录）；需要机器级安装时显式传 `INSTALL_SCOPE=machine`。macOS / Linux 的数据根同步改为 ADM-Go 专属标识 `com.adm.admgo`，与 Tauri 版 ADM 的目录互不影响。

### 2.6 外部地址

| 用途 | 地址 |
| --- | --- |
| 远程模型清单 | `https://adm.tuduoduo.top/model.json` |
| 更新清单 | GitCode Releases API `https://api.gitcode.com/api/v5/repos/AutoDeployModel/adm/releases?per_page=20`（原 `update-adm-go.json` 已弃用） |
| 技能商店 | `https://adm.tuduoduo.top/skills.json` |
| llama.cpp macOS | `https://adm.tuduoduo.top/llamacpp/macos.tar.gz` |
| llama.cpp Linux | `https://adm.tuduoduo.top/llamacpp/ubuntu-vulkan.tar.gz` |
| llama.cpp Windows CUDA | `https://adm.tuduoduo.top/llamacpp/windows-CUDA12.zip` |
| llama.cpp Windows Vulkan | `https://adm.tuduoduo.top/llamacpp/vulkan.zip` |
| VC++ 运行库 | `https://aka.ms/vs/17/release/vc_redist.x64.exe` |
| Docker Desktop | `https://www.docker.com/products/docker-desktop/` |
| HuggingFace 镜像 | 下载时把 `huggingface.co` 替换为 `hf-mirror.com` |

---

## 3. 总体架构

### 3.1 进程与模块图

```text
┌──────────────────────────── ADM-Go 主进程（Go + Wails v3）────────────────────────────┐
│                                                                                          │
│  application.App                                                                        │
│   ├─ 主窗口（1440×800，最小 1440×800，标题 ADM）                                          │
│   ├─ 系统托盘（显示窗口 / 退出）                                                          │
│   ├─ 单实例（UniqueID com.adm.admgo）                                                    │
│   └─ 事件总线（app.Event.Emit → JS Events.On）                                           │
│                                                                                          │
│  Services（类型化，Wails bindings）                                                       │
│   ├─ SystemService / SettingsService / ModelService / DockerService                      │
│   ├─ AgentService / CloudProviderService / McpService / AttachmentService                 │
│   ├─ ILinkService / SkillService / LogService / UpdateService                            │
│   └─ LegacyBridgeService.Invoke(cmd, args)  ← 兼容层，仅服务旧前端                        │
│                                                                                          │
│  业务核心                                                                                │
│   ├─ ModelManager  → llama-server 子进程（端口 5678）                                    │
│   ├─ DockerManager → docker CLI / 容器                                                   │
│   ├─ AgentManager                                                                        │
│   │   ├─ admAgent server 子进程（共享/复用）                                             │
│   │   ├─ HTTP 客户端（unix socket / named pipe）                                         │
│   │   ├─ SSE 转发器（每个 workspace 一条）→ agent-sse-event                              │
│   │   └─ workspace 会话表 + 空闲驱逐                                                      │
│   ├─ ILinkBridge → github.com/corespeed-io/wechatbot/golang                              │
│   ├─ SkillManager / UpdateManager / JSONL Logger                                         │
│   └─ AssetServer（镜像前端 + 注入 compat shim）                                           │
└──────────────────────────────────────────────────────────────────────────────────────────┘
            │ spawn / kill                         │ HTTP over local socket / pipe
            ▼                                      ▼
   llama-server / docker                 admAgent server（外部共享，TUI 也在用）
```

### 3.2 核心决策

**决策 A：前端采用“字节级镜像 + 运行时注入 + Tauri 兼容 shim”，不重写页面。**

理由：

- 前端约 3 万行 JS（含 Agent 26 个子模块），大量行为是踩坑修复（流式增量、滚动选择保护、run_complete 丢失兜底、PDF 批次泵、并发会话写冲突提示），重写等于把这些坑再踩一遍；
- 现有视图只通过 `window.__adm_invoke` / `window.__adm_listen` 两个全局 IPC，且仅壳层与 3 处插件调用直接使用 Tauri API（`grep` 已确认）；
- 用 shim 把 Wails bindings/events 伪装成 Tauri 2 的 `window.__TAURI__`，可让 `src/` 原样运行，后续上游修复可一键同步；
- Wails 专属改动被限制在 `web/tauri-compat.js` + `web/bridge-commands.js` 两个文件，升级/回退风险可控。

**决策 B：Go 服务类型化 + `LegacyBridgeService` 兼容门面。**

- 每个领域一个 Wails Service（方法 PascalCase、可被绑定、可单测）；
- `LegacyBridgeService.Invoke(cmd, args)` 以旧命令名为键分发到类型化方法，负责 `camelCase` 参数 → Go 参数、错误 → 字符串；
- 新代码/未来前端可直接用生成的类型化 bindings，不必永远走字符串命令。

**决策 C：`admAgent` 契约零改动。**

- 桌面端继续作为 `admAgent` 的一个本地客户端；
- 传输、健康检查、`/v1/workspaces`、`/v1/config/*`、SSE、202/204 语义全部照搬；
- 不改服务端、不改 TUI、不改数据库。

**决策 D：Rust 能力用 Go 原生实现，不做 Rust FFI。**

- 下载/解压、进程管理、JSONL 日志、剪贴板、系统信息在 Go 中实现更简单；
- 唯一的外部 SDK 依赖（微信 iLink）已有官方 Go SDK；
- 避免把 Rust 作为第二个工具链带进新仓库。

**决策 E：数据目录默认与 ADM 共享，单实例 ID 独立。**

- 用户无需重新下载模型、重新配置；
- 使用独立 `UniqueID`，避免与 Tauri 版互相抢单实例锁；
- 提供 `ADM_GO_DATA_DIR` 覆盖，便于隔离测试与并行对比。

---

## 4. 前端移植方案

### 4.1 目录镜像

```text
adm-go/
├── web/                         # 提交：ADM-Go 专属前端文件
│   ├── tauri-compat.js         # Tauri API → Wails runtime 兼容层
│   ├── bridge-commands.js      # 旧命令名 → 生成的 bindings 映射
│   └── index-inject.html       # 仅 M0 验证用，可不保留
├── frontend/
│   └── dist/                    # 生成，不提交（Wails embed 目标）
│       ├── index.html           # 来自 ../src
│       ├── i18n.js
│       ├── views/**
│       ├── vendor/pdfjs/**
│       ├── bindings/**          # wails3 generate bindings 输出
│       └── wails/               # 来自 web/
│           ├── tauri-compat.js
│           └── bridge-commands.js
├── scripts/
│   ├── sync-frontend.mjs        # ../src → frontend/dist，写 manifest 哈希
│   └── verify-frontend.mjs      # CI 校验镜像无漂移
```

规则：

- `frontend/dist/` 是 `../src` 的只读镜像 + 生成绑定，**禁止手改**；需要改页面时改上游 ADM，再同步；
- `web/` 是唯一允许写前端代码的地方；
- `sync-frontend.mjs`：清空 `frontend/dist`（保留目录本身），自动递归复制上游 `src/` 的全部顶层条目（`index.html`、`i18n.js`、`settings.js`、`types.d.ts`、`views/**`、`vendor/**`；新增顶层模块无需手工登记），再把 `web/*` 复制到 `frontend/dist/` 根目录（`/tauri-compat.js`、`/bridge-commands.js`），生成 `.mirror.json`（每个文件 SHA-256 + 上游提交号）；
- Wails 绑定生成到 `frontend/dist/bindings`，因此静态资产目录同时包含页面与 bindings；
- CI 执行 `node scripts/verify-frontend.mjs`，同时校验镜像 manifest 与上游 `src/` 全量文件哈希；漏镜像 / 未同步（如漏顶层模块）均失败。

### 4.2 入口注入

不直接改 `index.html`。Wails 资产处理器包装 `application.AssetFileServerFS(embedFS)`（`embedFS` 指向 `frontend/dist`）：

1. 正常提供静态文件；
2. 对 `/index.html`（及 `/`）响应做一次字符串替换：在第一个 `<script type="module">` 之前插入：

```html
<script type="module" src="/tauri-compat.js"></script>
```

3. 注册 MIME：`.mjs` / `.js` → `text/javascript`，`.wasm` → `application/wasm`，保证 PDF.js worker 可加载。

这样上游 `index.html` 可保持字节不变；若 M0 发现 Wails 资产层会重写 HTML，则退化为“复制时 patch 一行”，仍由 `sync-frontend.mjs` 自动完成。

### 4.3 Tauri 兼容 shim

`web/tauri-compat.js` 目标：让现有前端**零改动**运行。

```js
import { Events } from "/wails/runtime.js";
import { dispatch } from "./bridge-commands.js";

async function invoke(cmd, args = {}) {
  try {
    return await dispatch(cmd, args || {});
  } catch (e) {
    throw (e && typeof e === "object" && "message" in e) ? String(e.message) : String(e);
  }
}

function listen(event, handler) {
  const off = Events.On(event, (e) => handler({ event, id: 0, payload: e.data }));
  return Promise.resolve(off);
}

const api = { core: { invoke }, event: { listen } };
window.__TAURI__ = api;
window.__TAURI_INTERNALS__ = api;
window.__adm_invoke = invoke;
window.__adm_listen = listen;
```

要点：

- **错误形态**：Tauri `invoke` 以字符串 reject；shim 把 Go `error` 转成 `error.message` 字符串，保持 `getErrorMessage` / `friendlyError` 的现有分支不变；
- **事件形态**：Tauri 回调收到 `{event, id, payload}`；shim 把 Wails `CustomEvent.data` 包成 `payload`；
- **unlisten**：`Events.On` 返回取消函数，包成 `Promise.resolve(off)`，与现有 `await listen(...)` / `.then(u => unlisteners.push(u))` 兼容；
- **插件命令**：`plugin:` 前缀由 shim 分发到 SystemService（见 4.5），不进入 `LegacyBridgeService`；
- **未实现命令**：`dispatch` 抛 `unknown command: <cmd>`，前端 `reportError` 可见，避免静默失败。

### 4.4 命令桥接层

`web/bridge-commands.js` 静态导入生成的 bindings（Wails `wails3 generate bindings` 输出），按旧命令名建表：

```js
import * as System from "../bindings/admgo/internal/service/systemservice.js";
import * as Model from "../bindings/admgo/internal/service/modelservice.js";
import * as Agent from "../bindings/admgo/internal/service/agentservice.js";
// ...

export const commands = {
  get_system_info: () => System.GetSystemInfo(),
  check_update: () => System.CheckUpdate(),
  download_app_update: (a) => System.DownloadAppUpdate(a.version, a.url),
  agent_http_request: (a) => Agent.HTTPRequest(a.method, a.path, a.body ?? null),
  // ...
};

export async function dispatch(cmd, args) {
  if (cmd.startsWith("plugin:")) return pluginDispatch(cmd, args);
  const fn = commands[cmd];
  if (!fn) throw new Error("unknown command: " + cmd);
  return fn(args);
}
```

参数映射约定：

- Tauri 前端用 `args` 对象（camelCase 键）；`bridge-commands.js` 负责转成位置参数；
- 可选参数用 `?? null` / `?? ""` 对齐 Rust `Option<T>` 语义；
- 返回值必须与 Rust 序列化结果一致（snake_case 字段、`null` vs 缺失、数组 vs `{}`）。

易错参数形状（必须逐字对齐现有前端）：

| 旧命令 | 前端传入 | Go 绑定调用 |
| --- | --- | --- |
| `add_cloud_provider` | `{ input: {...} }` | `Cloud.AddCloudProvider(a.input)` |
| `llmpool_auth_start` | `{ input: { base_url, name } }` | `Agent.LLMPoolAuthStart(a.input)` |
| `llmpool_auth_status` | `{ flowId }` | `Agent.LLMPoolAuthStatus(a.flowId)` |
| `llmpool_auth_cancel` | `{ flowId }` | `Agent.LLMPoolAuthCancel(a.flowId)` |
| `llmpool_auth_revoke` | 无参数 | `Agent.LLMPoolAuthRevoke()` |
| `update_cloud_provider` | `{ key, input: {...} }` | `Cloud.UpdateCloudProvider(a.key, a.input)` |
| `add_mcp_server` | `{ input: {...} }` | `Mcp.AddMcpServer(a.input)` |
| `update_mcp_server` | `{ originalName, input }` | `Mcp.UpdateMcpServer(a.originalName, a.input)` |
| `probe_models_endpoint` | `{ baseUrl, apiKey }` | `Cloud.ProbeModelsEndpoint(a.baseUrl, a.apiKey || "")` |
| `download_model` | `{ modelId, modelUrl, modelMmproj, modelType }` | `Model.DownloadModel(a.modelId, a.modelUrl, a.modelMmproj ?? null, a.modelType)` |
| `start_model` | `{ modelId, params, supportImages, modelFilename }` | `Model.StartModel(a.modelId, a.params, a.supportImages, a.modelFilename ?? null)` |
| `save_attachment_file` | `{ file_name, base64_content }` | `Attachment.SaveAttachmentFile(a.file_name, a.base64_content)` |
| `agent_http_request` | `{ method, path, body }` | `Agent.HTTPRequest(a.method, a.path, a.body ?? null)` |

统计页 `#/stats` 不新增桥接命令：数据统一经 `agent_http_request` 调 `GET /v1/stats/overview`（刷新 `?force=1`），排序读写经 `src/settings.js` 的 `/v1/settings`（`desktop.ui.stats_sort`）；服务端聚合、缓存与只读 SQLite 实现均在 `admAgent/`，ADM-Go 只镜像 `src/`。
| `create_workspace` | `{ path, clientId }` | `Agent.CreateWorkspace(a.path, a.clientId)` |

### 4.5 插件命令映射

现有前端只用到 4 类插件命令（已 `grep` 确认）：

| 旧调用 | 新实现 |
| --- | --- |
| `plugin:opener|open_url {url}` | `SystemService.OpenURL(url)` |
| `plugin:opener|reveal_item_in_dir {path}` | `SystemService.RevealInDir(path)` |
| `plugin:hwinfo|get_cpu_info` / `get_ram_info` / `get_gpu_info` / `get_os_info` | `SystemService.GetHwinfo(kind)`，返回与插件一致的 JSON 形状 |
| `plugin:dialog|open {options}` | `SystemService.PickFile(options.title?, options.filters?)`，返回路径字符串或 `null` |

### 4.6 页面级改动清单

除 `index.html` 注入外，前端源码**不做任何改动**。`src/types.d.ts` 中 `__TAURI__` 声明保留（供编辑器类型检查），运行时由 shim 提供。

### 4.7 WebView 差异与处理

| 差异 | 影响 | 处理 |
| --- | --- | --- |
| Linux Wails 默认 GTK4 + WebKitGTK 6.0（Tauri 为 GTK3 + WebKit2GTK 4.1） | 剪贴板 API、拖拽、PDF worker、右键菜单细节可能不同 | M0 在 Ubuntu 24.04 / Fedora 验证；剪贴板已有 Rust 原生兜底，Go 侧照搬；必要时用 Wails `-tags gtk3` 构建（若 v3.1 仍支持） |
| WebView2 与 WKWebView 的 PDF 组件不可脚本化 | 现有方案已用 pdf.js 前端转换，不依赖原生 PDF | 保持 pdf.js；验证 `.mjs` worker MIME 与路径 |
| `navigator.clipboard` 在 Linux WebKitGTK 需宿主授权 | 复制/粘贴可能静默失败 | 保留 `clipboard_read_text` / `clipboard_write_text` 原生兜底与 800ms 超时 |
| 事件大 payload | `run_complete.text` 可能很大 | 照搬 Rust 的 20 万字符截断；Wails v3 事件有分块/有界存储，仍需防御 |
| 浏览器级导航/侧键返回 | Agent 运行中跳页 | 现有壳层已拦截；shim 不改变 `location.hash` 行为 |

---

## 5. Go 后端移植方案

### 5.1 包结构

```text
adm-go/
├── main.go
├── go.mod
├── config.yml                  # Wails 项目元数据
├── Taskfile.yml
├── build/
│   ├── Taskfile.yml
│   ├── windows/Taskfile.yml
│   ├── darwin/Taskfile.yml
│   └── linux/Taskfile.yml
├── web/                        # 提交的前端兼容层
├── scripts/
│   ├── sync-frontend.mjs
│   ├── verify-frontend.mjs
│   └── prepare-agent-binary.mjs
├── internal/
│   ├── app/                    # application 装配、窗口、托盘、单实例、退出清理
│   ├── config/                 # 路径、Settings、LaunchParams、RemoteModel、UpdateInfo
│   ├── logging/                # JSONL writer、轮转、跨进程锁、事件封装
│   ├── platform/               # 进程创建标志、杀树、剪贴板文件、VC++/Vulkan/GPU
│   ├── download/               # 断点续传、zip/tar.gz、进度
│   ├── model/                  # llama-server 生命周期、健康探测、崩溃判定
│   ├── docker/                 # docker CLI 封装、任务/容器
│   ├── agent/                  # sidecar、transport、SSE、session、config API
│   ├── ilink/                  # 微信桥接
│   ├── skills/                 # 商店/ZIP 校验/安装
│   ├── service/                # Wails Services（类型化 API）
│   └── types/                  # 跨包 DTO
└── docs/
    └── DEVELOPMENT_PLAN.md
```

### 5.2 Service 划分

| Service | 职责 | 绑定方法（对应旧命令见附录 A） |
| --- | --- | --- |
| `SystemService` | 系统信息、版本、平台、路径、插件替代、GDI/剪贴板文本 | `GetSystemInfo`、`GetAppVersion`、`GetDesktopRuntimeVersion`、`GetLlamaCppVersion`、`CheckVCRedist`、`CheckLlamaCppRuntime`、`GetPlatformOS/Arch`、`CheckGitRepo`、`IsDirectory`、`PickWorkdirFolder`、`OpenURL`、`RevealInDir`、`GetHwinfo`、`PickFile`、`ClipboardReadText/WriteText` |
| `SettingsService` | 桌面 `config.json` 读写（`LoadSettings` / `SaveSettings`）、本机调试开关；工作目录等其余配置走服务端 `/v1/settings*` | `LoadSettings`、`SaveSettings`、`SetDebugLogging` |
| `ModelService` | 清单/缓存/扫描/下载/启动/停止/状态 | 附录 A `model_list::*` |
| `DockerService` | Docker 环境/镜像/任务/容器 | 附录 A `docker_model::*` |
| `AgentService` | 工作区、sidecar、HTTP/SSE、项目记忆、LSP | 附录 A `agent::*`（云端/MCP 除外） |
| `CloudProviderService` | 云端 Provider CRUD、`/models` 探测 | `Add/List/Update/DeleteCloudProvider`、`ProbeModelsEndpoint` |
| `McpService` | MCP 配置 CRUD | `List/Add/Update/DeleteMcpServer` |
| `AttachmentService` | 附件读写、剪贴板文件 | `ReadAttachmentFile`、`SaveAttachmentFile`、`ReadClipboardFiles` |
| `ILinkService` | 微信登录/桥接/跟随 | 附录 A `ilink::*` |
| `SkillService` | 技能商店/安装/卸载/列表 | 附录 A `skills::*` |
| `LogService` | 结构化日志、日志目录、清空、诊断 | `DebugLog*`、`OpenDesktopLogDir`、`OpenServerLogDir`、`ClearAllLogs`、`ExportDiagnostics` |
| `UpdateService` | GitCode Releases 更新检查、应用升级、llama.cpp 安装 | `CheckUpdate`、`DownloadAppUpdate`、`InstallAppUpdate`、`DownloadAndExtractLlamaCpp`、`ReinstallLlamaCpp` |
| `BridgeService` | 旧命令兼容门面 | `Invoke(command string, args map[string]any) (any, error)` |

服务约定：

- 只导出需要给前端的方法；内部逻辑放未导出函数/子包；
- 所有导出方法必须并发安全（服务是单例，跨窗口共享）；
- 生命周期用 `ServiceStartup(ctx, options)` / `ServiceShutdown()`：启动日志、后台任务、退出清理；
- 事件发送通过 `internal/app.Runtime`（`main` 里 `application.New` 后注入 `*application.App`），避免服务构造时拿不到 app 指针。

### 5.3 通用基建

**路径/配置**

- 逐条复刻 `common/config.rs`：`GetDataDir`、`GetBaseDir`、`GetLlamaCppDir`、`GetLlamaServerPath`、`FindLlamaServerInDir`；
- Windows 数据根 = exe 目录；macOS/Linux = 用户数据目录；
- `config.json` 用与 Rust 完全一致的字段名/默认值（见 6.1）；写入语义保持“直接写目标文件 + `Sync`”，不加 `.tmp + rename`（macOS 沙箱/权限场景 rename 可能失败，这是现有踩坑结论）；
- 读-改-写用进程内 `sync.Mutex`；`admAgent` 配置一律走服务端 `/v1/config/*`，不再直接写 `admAgent.json`。

**下载/解压**

- 复刻 `download_with_resume`：最终文件存在即跳过；`.part` 存在则 `Range` 续传；续传遇到非 206 删除 `.part` 并报错；进度 0–99；完成后 rename；
- 支持取消（Docker 任务/退出清理），取消保留 `.part`；
- ZIP 解压注意：Rust 当前实现只取 `file_name()` 并平铺到目标目录（不保留子目录），llama.cpp 包依赖该行为；Go 版需保持一致，不可擅自改成“保留目录结构”；
- tar.gz 跳过 `__MACOSX` / `.DS_Store`，同样平铺；
- HuggingFace 链接替换为 `hf-mirror.com`。

**进程**

- Windows：`CREATE_NO_WINDOW`（0x08000000）隐藏控制台；GUI 子系统下所有 CLI 子进程都必须带；
- 杀进程树：Windows `taskkill /PID <pid> /T /F`，Unix 先 `SIGTERM` 再 `SIGKILL`（或进程组 kill）；
- `llama-server` / `admAgent` 子进程退出清理顺序与 Rust `cleanup_processes` 一致：先置退出标志 → 拿模型启动锁 → 杀模型树 → 按名兜底 → 停 Agent 会话 → 停 Docker 容器 → flush 日志。

**系统信息/预检**

- CPU/内存：`gopsutil/v4`；GPU：Windows `nvidia-smi` + PowerShell/WMI，macOS `system_profiler`，Linux `nvidia-smi` / `/sys/class/drm` / `lspci`；输出 `SystemInfo` 字段与 Rust 一致（`total_ram`、`used_ram`、`total_vram`、`used_vram`、`has_gpu`、`cpu_physical_cores`、`cpu_logical_cores`、`gpus[]`）；
- Windows VC++：只认 `System32`/exe 同目录下同时存在 `vcruntime140.dll`、`vcruntime140_1.dll`、`msvcp140.dll`；不得改回注册表判断；
- Linux Vulkan：`ldconfig -p` 找 `libvulkan.so.1` + `/usr/share/vulkan/icd.d` 找 ICD；只提示不阻断；
- GPU 型号/显存：`hwinfo` 插件语义由 Go 实现，前端 `enrichHardwareInfo()` 通过 shim 调用。

**JSONL 日志**

- 文件：`adm-desktop.jsonl`；路径见 2.5；
- writer：有界 channel + 独立 goroutine，100ms/50 条批量，WARN/ERROR 立即 flush；
- 跨进程锁：Windows `LockFileEx`、Unix `flock`；20MB + 3 轮转；
- 事件字段与 `../doc/reference/admAgent-log-schema.json` 一致；UI 日志命令保持 `origin=ui/doc/ui_seq/ts_ms`，Go 补 `proc/pid/boot/seq`；
- panic hook 独立 emergency append，脱敏后写 `sensitive=true` 的 `proc.panic`。

### 5.4 本地模型生命周期（`ModelService`）

**远程清单与缓存**

- `fetch_model_list` 每次整包拉取 `model.json`，对响应原文算哈希（Go `sha256`，字段名沿用 `hash` / `content_hash` 语义），与 `model_list_cache.json` 比对：
  - 一致：不写盘；
  - 不一致：返回新列表并刷新缓存（`fetched_at` + `hash` + `models`）；
- 远端解析为空列表视为异常，退回已有缓存；联网失败/非 2xx/解析失败时有缓存则静默退回，无缓存才报错；
- 有缓存时 HTTP 超时 10s，无缓存 30s；
- 缓存写入用进程内 Mutex 串行化；
- `get_cached_model_list` 只读磁盘，供首屏秒开。

**本地扫描/下载**

- `scan_local_models`：扫描 `models/`，识别 `.gguf`、mmproj、分片 `.part`；
- `scan_part_files`：返回分片进度（文件名、已下载、总量）；
- `download_model`：
  - 主文件与 mmproj 分别下载；
  - 事件 `download-progress`（含 `type=model/mmproj`）、`download-complete`；
  - 进度表 `downloading_progress` / `downloading_phase` 供页面重载恢复；
  - 取消时保留 `.part`。

**启动参数（必须逐项对齐 `start_model_inner`）**

| 条件 | 参数 |
| --- | --- |
| 模型文件 | `-m <path>` |
| 视觉模型且目录存在 `*mmproj*.gguf` | `--mmproj <path>`，并置 `model_supports_images=true` |
| `reasoning` 为 `on` / `off` | `--reasoning <on/off>`；`auto`/空不传 |
| `ctx_size > 0` | `-c <ctx>` |
| `temperature` 合法（0–2） | `--temp <t>` |
| `exclude_integrated` 且检测到集显+独显 | 自动 `--device <独显列表>`（经 `sanitize_device_list`） |
| `multi_gpu` | `--split-mode <none/layer/row/tensor>`；`row/none` 时 `--main-gpu`；`tensor_split` 经 `sanitize_tensor_split` |
| 显式 `device` | `--device <list>`（经 `sanitize_device_list`） |
| model_id 含 `mtp`（不区分大小写） | `--spec-draft-n-max 2`、`--spec-type draft-mtp` |
| 端口 | `--port 5678`（`params.port` 仅历史兼容） |
| host | `--host 127.0.0.1`（默认） |
| 固定 | `--verbose` |

环境：

- macOS：`DYLD_LIBRARY_PATH=<llamacpp_dir>` + `current_dir=<llamacpp_dir>`；
- Linux：`LD_LIBRARY_PATH=<llamacpp_dir>` + `current_dir`；缺 Vulkan 时发 `model-log` WARN；
- Windows：启动前 VC++ 预检，缺失直接报错不 spawn。

**健康探测/崩溃处理**

- `READY_PROBE_SECS=120`：窗口内退出 = `startup_failed` → `model-error`；
- 曾就绪或超过窗口 = `runtime_crash` → `model-crashed`，payload `{model_id, exit_code, reason, auto_restart}`；`reason` 取最后一行 stdout/stderr；
- `model_stop_intent` 只消费一次，用户主动停止/应用退出不上报崩溃；
- 清理状态前校验 `running_process == pid`，防止“停止后立刻重启”的迟到收尾抹掉新进程；
- 运行期崩溃延迟 2s 用 `start_model_inner` 自动拉起一次；`last_auto_restart` 10 分钟节流；
- `model_start_lock` 串行化命令入口与自动重启；`app_exiting` 防止退出后孤儿；
- 启动成功同步本地模型能力到 `admAgent`（`local_provider` + `/agent/update`）。

### 5.5 Agent sidecar 与多 workspace（`AgentService`）

**启动/复用**

1. 单飞锁 `agent_start_lock`；
2. 首次执行 `admAgent config migrate-legacy`（`ADMAGENT_GLOBAL_DATA` 指向配置目录），再做 `config check --json`，需要则 `config restore`；
3. 若默认传输已有健康 server：`GET /v1/settings` 非 404 且 `GET /v1/version` 的 `version` 与自带 sidecar 版本（`admAgent -v`，按二进制路径+mtime 缓存）一致才直接复用，不 spawn；缺失 settings API 或版本不一致写 warn `desktop.server.stale`（`reason=settings_api_missing|version_mismatch`，版本不一致附 `server_version/binary_version`），先 `POST /v1/control {"command":"shutdown_if_idle"}`，2 秒内退出则 spawn 自带 sidecar，仍存活（有活跃工作区）报「检测到旧版 admAgent 服务正在运行且仍有活跃工作区，请退出旧版 Agent 服务后重启桌面端」；版本比较用于避免升级桌面后复用的旧常驻 server 缺新端点（如 `POST /v1/config/llmpool/authorize` 返回 404）；
4. 否则 spawn：`admAgent server`（不传 `--cwd`、不建默认 workspace；`ensure_agent_server` 持有租约），注入：
   - `ADM_DESKTOP_LOG=<桌面日志路径>`；
   - 非 Windows：`ADMAGENT_GLOBAL_DATA=<~/.config/admAgent>`；
   - Windows：子进程 cwd = 二进制目录；macOS/Linux：cwd = 数据目录；
5. 轮询 `GET /v1/health`，5s 超时（实测冷启动 1–2s）；stdout/stderr 逐行转 `model-log`；
6. `POST /v1/workspaces {path, client_id}` 创建/复用工作区；
7. 启动 SSE 转发任务，emit `agent-server-ready`。

**传输**

- Windows：`\\.\pipe\admAgent-<SID>.sock`；
- macOS/Linux：`<XDG_RUNTIME_DIR|temp>/admAgent-<uid>.sock`，路径 >104 字节回退 `/tmp`；
- Go 实现：`http.Client` + 自定义 `DialContext`（Unix `net.Dial("unix", path)`；Windows `github.com/Microsoft/go-winio` 的 `DialPipeContext`）。

**HTTP 代理 `agent_http_request`**

- 180s 总超时；
- 200：解析 JSON，空 body 回 `{}`；
- 202：有 body 解析返回、空/解析失败回 `{}`（LSP job 契约）；
- 204：回 `{}`；
- 4xx/5xx：抛 `HTTP <status> <METHOD> <path>: <body 前 300 字符>`；
- 记录 `desktop.http.request/response` 日志，不记录正文。

**SSE 转发**

- `GET /v1/workspaces/{id}/events?client_id=...&delta=1`（2027-01-01 起带 `delta=1` 消费 `message_delta`，前端镜像同步支持 `applyMessageDelta` 与缺失兜底刷新），不能设总超时；
- 按 `\n\n` 切分事件，解析 `event:` / `data:`；
- 子 Agent 事件只记关键节点（`run_complete` / `agent_event`），不转发；
- `run_complete.payload.payload.text` 超过 20 万字符截断并追加提示；
- emit `agent-sse-event {type, data, workspace_id}`；
- 断线立即重连（0ms），连接失败 3s 重试；自有子进程已退出时 emit `agent-server-died` 并停止；
- 复用共享 server（无自有子进程）时无法靠子进程退出判死：连续 3 次建连失败判定 server 已退出（写 `desktop.server.died evidence=transport_unreachable`）并 emit `agent-server-died`（与 ADM Tauri 端同阈值），否则前端永远只能看到「admAgent server 未运行 / 加载会话失败: 连接失败，任务中断」；
- 前端仍保留 `agent-sse-error` 监听，但 Go 版不主动发。

**退出清理（`Stop("app_exit"|"tray_quit")`）**

- 退出原因（`app_exit`/`tray_quit`）走优雅退出：先取消全部 SSE goroutine，再对每个会话的 `client_id` 调 `DELETE /v1/clients/{client_id}`（立即释放工作区占用），然后 `POST /v1/control {"command":"shutdown_if_idle"}`（服务端契约见 `doc/server/server-api.md` B.1/B.5）；
- 自有子进程：响应 `409`（其它客户端仍持有工作区）→ 不终止子进程，写 `desktop.server.detach`，由服务端在最后一个工作区被 teardown 时自行退出；其它响应 / 请求失败 → 等子进程自行退出（最多 1.5s），超时兜底 `KillProcessTree`（写 `desktop.server.stop`）；
- 非退出原因（`user_stop` 等主动停止 / 启动失败清理）维持强杀自有子进程语义；
- 与 ADM Tauri 端 `agent::kill_agent_session` 对齐。

**会话/驱逐**

- `sessions: map[workspaceID]*WorkspaceSession`（`sse_stop`、`client_id`、goroutine handle）；
- `active_workspace_id` 供微信路由；
- `create_workspace`：按 path 去重，返回 `{workspace_id, client_id, host}`；
- `switch_workspace`：只切 active + 后台驱逐，不 await；
- 热 workspace 上限 2：保留“新激活 + 上一个激活”，其余先 `GET /v1/workspaces/{id}/agent` 查 `is_busy`，空闲才停 SSE；查询失败/忙则保留（fail open）；
- 删条目验身份（`sse_stop` 指针/ID），防止快速切回误杀新流；
- 切回优先 `create_workspace(path)` 重建。

**配置 API**

- 桌面设置（`launch_params` / `theme` / `language`）写入 `config.json`，通过 `load_settings` / `save_settings` 读写；读取归一化 `ctx_size<=0/缺失 → 128000`、`theme → "vscode"`、`language → "zh"`，未知/旧字段原样保留，不写代理与 Agent 开关；
- Agent / 统计 / 技能 / 云端模型与网络代理走服务端 API：
  - `PATCH /v1/settings`（含 `agent.proxy` 代理例外）与 `/v1/settings/workdirs*`
  - `GET /v1/stats/overview`
  - `GET|PUT|DELETE /v1/config/providers/*`
  - `PUT /v1/config/mcp` / `POST /v1/config/mcp/remove`
- 不再实现 Rust 的 `update_adm_agent_config` / `ensure_adm_agent_config` / `sync_agent_*` 直写文件逻辑；
- 备份/损坏恢复/旧路径迁移由 `admAgent config check|restore|migrate-legacy` 负责。

### 5.6 Docker 模型（`DockerService`）

- 端口：图片生成 `64646`（容器内 8188），TTS `50000`（容器内 50000）；
- 任务状态：`docker_tasks: model_id → {stage, progress, message}`；
- 取消：`docker_cancels: model_id → {token, flag}`；取消只置位，任务循环检查后中止；token 防止旧任务清掉新任务；
- 子进程表：`docker_children: model_id → pid`，取消/退出强杀 `docker pull`；
- 事件 `docker-progress {model_id, stage, progress, message}`；
- 环境检测：`docker` CLI 存在、daemon 可用、版本；缺 Docker Desktop 时给下载链接 + 修复提示；
- 镜像操作：`docker manifest inspect --verbose` 估算层大小，`docker pull` 流式解析进度，`docker image inspect` 判断存在；启动前检查端口/容器，退出清理停止容器；
- `prune_docker_containers` / `sync_docker_container` 语义照搬。

### 5.7 云端模型 / MCP / LSP / 项目记忆

- **云端 Provider**：全部走 `admAgent` `/v1/config/providers/*`；字段：
  - `PUT /v1/config/providers/{key}` 请求体：`name`、`base_url`、`api_key`、`model_id`（严格保留大小写）、`ctx_size`、`supports_images`、`can_reason`（恒 true）；服务端落到 `models[0]` 并写 `reasoning_levels`、`default_reasoning_effort`;
  - `GET /v1/config/providers` 返回的是**扁平** `ProviderView` 数组（`key/name/base_url/api_key/ctx_size/model_id/supports_images/can_reason`），`ListCloudProviders` 必须直接取顶层字段（与 Rust `list_cloud_providers` 对齐）；不要按 `admAgent.json` 原始结构去读 `models[0]`，否则会出现 model_id 为空、多模态勾选回填为未勾选；
  - `probe_models_endpoint`：`{base}/models`，Bearer key（有 key 时），10s 超时，解析 `data[].id` 或直接数组；返回 ID 列表；
  - 同一 `base|key` 去重由前端做，Go 只发请求。
- **MCP**：`list/add/update/delete_mcp_server` 走 `/v1/config/mcp`；字段 `name/type/command/args/env/url/headers/timeout/disabled`；保存后提示重启 Agent。
- **LSP**：前端已改为服务端状态驱动；`agent_lsp_fix` / `agent_lsp_fix_targets` 已删除，统一走 `POST /v1/lsp/fix` + 轮询 `/v1/lsp/jobs/{id}`（通过 `agent_http_request`）。
- **LSP 开关**：走服务端 `/v1/settings` 的 `agent.lsp_enabled`（与 ADM 一致，默认关闭）。
- **项目记忆**：
  - 读：先 `GET /v1/workspaces/{id}` 取 `data_dir`，再读 `project_memory.json`；不存在/非法返回 `[]`；
  - 写：前端提交完整 anchor 数组；Go 过滤非法条目、按 `kind:value` 去重、补 `key/updated_at`，原子写 `.tmp + rename`；
  - `agent_project_memory_sync` 走服务端 `/v1/settings` 的 `agent.project_memory_sync`（与 ADM 一致，默认开启）。

### 5.8 附件与剪贴板（`AttachmentService` / `SystemService`）

- `read_attachment_file(path)`：返回 `{name, base64}`；单文件上限 20MB；MIME 由前端按扩展名推断；
- `save_attachment_file(file_name, base64_content)`：参数名保持 snake_case；文件名只保留字母数字/点/下划线/连字符/空格，写入 `<数据根>/attachments/<时间戳>_<安全名>`，返回绝对路径；
- `is_directory(path)`：返回 bool，用于粘贴路径判定，必须在扩展名分派之前；
- **文本剪贴板**：优先 `navigator.clipboard`，失败/超时回退 Go 原生：
  - Go 可用 `golang.design/x/clipboard`（需 CGO）或平台实现；
  - Linux 必须原生兜底（WebKitGTK 权限模型）；
- **文件剪贴板**：
  - Windows：`CF_HDROP` 读取（`golang.org/x/sys/windows` + `DragQueryFile`），返回路径数组；
  - macOS：`NSPasteboard`（`NSFilenamesPboardType` / `public.file-url`），通过 cgo + Objective-C 或纯 syscall；多选逐项；
  - Linux：返回空数组（与现状一致）；
  - 命令失败不得空 `catch`，前端会 `reportError`。
- 文本附件 MIME 白名单：前端 `EXT_MIME` / `isSupportedMime` 不改；Go 只负责文件读取，不参与 MIME 判定；
- PDF：前端 pdf.js 分批转 JPEG，Go 零改动；只保证 `.mjs` worker / cmaps / standard_fonts 可访问。

### 5.9 微信 iLink（`ILinkService`）

**依赖**：`github.com/corespeed-io/wechatbot/golang`（官方 Go SDK，纯标准库、无 CGO、Go 1.22+；v0.4.0，2026-12-03）。这替代 Rust `wechatbot` crate，避免第二个工具链。

**桥接行为（照搬 `pages/ilink.rs`）**

- 凭据路径：`<数据根>/wechatbot_credentials.json`；
- 登录状态机：`stopped / waiting_scan / waiting_verify_code / running / error`；
- QR：SDK `OnQRURL` → 生成 SVG data URL → `ilink-status {state:"waiting_scan", qrcode_img, qrcode_url}`；
- 配对码：SDK `OnVerifyCode` 阻塞等待前端 `submit_ilink_verify_code`，180s 超时；
- 桥接：`start_ilink_bridge` 启动长轮询；收到的消息按当前激活 workspace / follow session 投递给 `admAgent`（`POST /v1/workspaces/{id}/agent`）；
- 发送：Agent 的 SSE `run_complete` 回投微信，按 `run_id` / `session_id` 匹配；单条 1800 字符分片；
- 跟随：`follow=true` 时微信消息进入桌面当前会话；`set_ilink_current_session` 同步会话 ID；
- 状态/活动事件：`ilink-status`、`ilink-activity`；
- 自动恢复：启动时已绑定且 enabled 则后台启动桥接（等待 Agent 就绪，60s 冷却）；
- 解绑：删除凭据 + 停桥接 + 状态复位。

**风险**：Go SDK 与 Rust crate 的行为差异（重连、`-14`、24 小时窗口、context_token）需以现有 UI 行为为准做适配测试；不直接照搬 SDK 默认提示。

### 5.10 技能（`SkillService`）

- 商店：`GET https://adm.tuduoduo.top/skills.json`；
- 全局目录：Windows `%LOCALAPPDATA%\admAgent\skills`，macOS/Linux `${XDG_CONFIG_HOME:-~/.config}/admAgent/skills`（`XDG_CONFIG_HOME` 非空时优先，与服务端 `home.Config()` 的发现路径一致）；兼容 `~/.agents/skills`、`~/.claude/skills`；**为什么**：macOS 上 Rust `dirs::config_dir()` 返回 `~/Library/Application Support`，与服务端配置目录和 ADM-Go 默认安装目录不一致，两端统一按 `~/.config/admAgent/skills` 解析；但服务端目录跟随 `XDG_CONFIG_HOME`，桌面端若硬编码 `~/.config`，设置了该变量的 Linux/macOS 用户从桌面端安装的技能服务端扫描不到，所以两端都要先读 `XDG_CONFIG_HOME`；
- 项目目录：`<workdir>/.agents/skills`；
- ZIP 校验规则 1–6（与 `skill-development.md §4.3` 一致）：有效 zip、顶层目录/根级 `SKILL.md`、路径穿越（zip-slip）拒绝、大小限制、名称与 frontmatter `name` 一致、文件数量/大小限制；
- 安装：下载 zip → 校验 → 解压/包一层目录 → 删除 zip；
- 本地上传：文件选择器（Wails Dialog）→ 同上；
- 卸载：按来源删除全局/项目目录；卸载全局时必须遍历全部全局目录（主目录 + `~/.agents/skills` + `~/.claude/skills`），与 `list_installed_skills` / 服务端发现集合一致，同名目录全部删除，全部不存在才报「未找到技能」；**为什么**：兼容目录里的技能会被列出和加载，若只删主目录会报未找到，或多次点击才能删净；
- 打开目录：`open_skill_dir` 按来源定位技能目录并用系统文件管理器打开（全局按同一组目录取首个存在目录，项目查 `<workdir>/.agents/skills`）；内置技能无磁盘目录，前端不显示「打开目录」按钮；
- `list_installed_skills`：扫描目录，返回 `{id,name,label,description,source,user_invocable,path,...}`；
- 错误前缀 `[skill:<code>]` 保持，前端据此分类 `invalid/...`；
- 安装/卸载后 `notifySkillsReload` 调 Agent `/skills/reload`（现有逻辑）。

### 5.11 更新（`UpdateService`）

**应用更新**

- `check_update`：拉 GitCode Releases API（`gitcodeReleasesAPI`，15s 超时，UA `ADM-Go-Updater/<version>`；`ADM_GO_UPDATE_URL` 可覆盖该地址），跳过 `prerelease`、按 `tag_name` 去前导 `v` 后用 `compareVersion` 取最高正式版；返回 `{has_update,current_version,remote_version,download_url,changelog_url,llamacpp_* ,vc_redist_installed}`。当前平台资产按 `adm-go-` 前缀 + `-<goos>-` + 架构（`amd64` / `arm64` / `aarch64`）+ 后缀选（Windows `.exe`、macOS `.dmg` / `.pkg`、Linux 默认 `.deb` 优先、`APPIMAGE` 非空时 `.AppImage` 优先），只接受 https；版本更高且找到资产才置 `has_update=true` 并填 `download_url`/`changelog_url`（`https://gitcode.com/AutoDeployModel/adm/releases/tag/<tag>`）。GitCode API 无需鉴权，只在启动 3s 与手动检查时请求，不轮询；
- 启动 3s 后静默检查；`adm_skip_update_version` 逻辑保留在前端，Go 只提供数据；
- 下载：`<数据根>/updates/ADM-Go-<version>-<filename>`，带版本号；下载前清理其它版本残留；断点续传；事件 `app-update-progress`；
- 安装：
  - Windows：`DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP`，尝试脱离 Job，启动 NSIS；
  - macOS：`open <dmg>`；
  - Linux：`.deb` 走 `pkexec --disable-internal-agent env DEBIAN_FRONTEND=noninteractive apt-get install -y --allow-downgrades --no-install-recommends <deb>`，输出写 `<包名>.install.log`，等退出码（最长 10 分钟）；失败保持应用运行并返回中文指引（含 `sudo apt install` 命令与日志尾段），成功后退出应用（`OnShutdown` 清理子进程）；**不要退回 `pkexec dpkg -i` 或直接 exec deb**：`dpkg -i` 不补依赖，缺 `DEBIAN_FRONTEND=noninteractive` 可能在 debconf 交互处卡死；`pkexec` 缺 `--disable-internal-agent` 时内部文本代理会从 stdin 读密码，与重定向的 stdio 冲突，表现是永远停在「请稍候」；deb 安装成功后也必须走退出（此前提前 `return nil`，升级完成仍卡在安装弹窗、不自动关闭）；
  - 与 Tauri `install_deb_package` 行为对齐（同一个 `UpdateService` 入口）。

**llama.cpp 安装/升级**

- 不再有远程 `llamacppVersion`：`llamacpp_needs_update` 仅当 `llamacppLocalVersion()` 为 `未安装` 时为 true（首次安装仍自动弹下载），`llamacpp_remote_version` 返回空字符串；已安装不做版本比较自动升级，升级走设置页「重新安装」；
- 下载地址按平台/硬件：macOS `macos.tar.gz`；Linux `ubuntu-vulkan.tar.gz`；Windows CUDA12 / Vulkan；
- 事件 `llamacpp-download-progress {status: downloading/extracting/done, progress}`；
- `reinstall_llamacpp`：先删 `llamacpp/` 再复用下载/解压；
- 安装前 Windows VC++ 预检、Linux Vulkan 提示。

### 5.12 托盘 / 窗口 / 单实例 / 退出

- 单实例：`application.Options.SingleInstance{UniqueID:"com.adm.admgo", OnSecondInstanceLaunch: 显示/聚焦主窗口}`；
- 托盘：`app.SystemTray.New()`，菜单“显示窗口 / 退出 ADM-Go”；左键切换显示/隐藏（Windows Down+Up 去重）；
- 关闭窗口：
  - macOS：退出（清理后 `app.Quit()`）；
  - Windows/Linux：托盘可用则拦截隐藏到托盘；托盘不可用则直接退出，不能留下无界面进程；
- 退出清理：`ServiceShutdown` + app 级退出钩子，顺序同 5.3；
- 托盘创建失败：Linux 精简桌面缺 StatusNotifier 宿主时降级为“关闭即退出”，并记录日志。

---

## 6. 契约兼容

### 6.1 `config.json`（Settings）

当前只读写首页 / 设置归属字段（与 Rust `DesktopSettings` 一致）；未知/旧字段原样保留：

| 字段 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `launch_params` | object | `{ctx_size:128000}` | 见 6.2 |
| `theme` | string | `"vscode"` | 桌面主题（`localStorage` 仅作首屏缓存） |
| `language` | string | `"zh"` | `zh` / `en` |

旧版 `agent_*` / `agent_proxy` / `debug_logging` 等字段只在旧配置兼容与 `/v1/settings/import` 迁移时保留，不再由桌面配置链路主动读写；工作目录、Agent 开关、模型、调试日志与技能映射以服务端 `/v1/settings*` 为准。

### 6.2 `LaunchParams`

`ctx_size`、`port`、`host`、`multi_gpu`、`split_mode`、`tensor_split`、`main_gpu`、`device`、`exclude_integrated`、`reasoning`、`temperature`，默认/序列化行为与 Rust 一致。`ctx_size` 缺省与归一化为 128000（128K），设置页只提供 128K / 256K / 512K / 1M 下拉；低于 128K 的本地模型进入 Agent 页显示「上下文设置过低，无法正常使用」常驻横幅并禁用发送（`MIN_CONTEXT_WINDOW` 走共享镜像前端）。

### 6.3 事件

见 2.4；实现时事件名与 payload 字段由 `internal/service` 常量统一，禁止散落字符串。

### 6.4 GitCode Releases API（原 `update.json` 已弃用）

`check_update` 直接解析 GitCode Releases 列表响应（数组，字段 `tag_name` / `prerelease` / `assets[{name,browser_download_url}]`）：

```json
[
  {
    "tag_name": "v0.9.2",
    "prerelease": false,
    "assets": [
      {"name": "ADM_0.9.2_x64-setup.exe", "browser_download_url": "https://gitcode.com/AutoDeployModel/adm/releases/download/v0.9.2/ADM_0.9.2_x64-setup.exe"},
      {"name": "adm-go-0.9.2-windows-amd64.exe", "browser_download_url": "https://gitcode.com/AutoDeployModel/adm/releases/download/v0.9.2/adm-go-0.9.2-windows-amd64.exe"}
    ]
  }
]
```

- 发布版本号 = `tag_name` 去前导 `v`；跳过 `prerelease=true` 与非数字开头/含非法字符的 tag；同一 Release 混有 ADM 与 ADM-Go 资产，ADM-Go 只匹配 `adm-go-` 前缀；
- 旧 `https://adm.tuduoduo.top/update-adm-go.json` 不再读取，`llamacppVersion` 字段随之取消；Tauri 版同样改走 GitCode Releases API（见 `doc/desktop/rust-backend.md`）。

### 6.5 日志

- 文件名、目录、轮转、批量、锁、schema 与 `../doc/plans/admAgent-ai-logging-plan.md` / `../doc/reference/admAgent-log-schema.json` 一致；
- 桌面端只写 `adm-desktop.jsonl`；不续写旧日志；
- `debug_logging=false` 时仍写 WARN/ERROR。
- 运行中轮转：每 20MB 在写入前轮转（`adm-desktop.jsonl.1`–`.3` 三份备份），启动时也检查一次；旧实现只在进程启动时改名且只留一份 `.1`，长驻进程可无限增长（2026-12-18 实测 22MB+ 仍在写）。每条事件补齐 schema v1 必需字段 `v/proc="adm-desktop"/pid/boot(uuid)/seq`；JS 批量日志（`DebugLogBatch`）把嵌套 `attrs/trace` 展平并保留 `origin/doc/ui_seq`（`origin=ui` 时 schema 要求 `doc`）。
- 2026-12-26 与 ADM 对齐：`HTTPRequest` 现在发 `x-adm-req-id` 并写 `desktop.http.request/response`（`req/method/route/status/dur_ms/bytes` + `trace.req`；GET=debug、其它=info，4xx=warn、5xx=error、传输失败=warn；`logging.RouteForLog` 把动态段规范为 `{id}/{sid}/{key}/{job_id}/{lsp}`，不记原始 path）；SSE 日志补 `attempt`、非 2xx 的 `http_status` 断开、`desktop.sse.reconnect`；`desktop.server.spawn` 补 `arg_count/known_flags/args_hash`；sidecar stdout/stderr 改 `logging.Emit(... "sidecar","raw.line", sensitive=true, line_hash/excerpt/origin=sidecar)`（不再用 debug 级别且会绕过敏感过滤的旧 `raw.line`）。前端目录由 `scripts/sync-frontend.mjs` 从 `src/` 镜像生成，所有 UI 日志改名/降噪自动同步。

- 2026-12-29 日志降噪与 ADM 对齐：`Logger` 引入阈值级别（`newLogger` 默认 info；`SetDebugEnabled(false)`→warn、`true`→debug），`emit` 按阈值过滤（此前只拦 debug，关闭调试日志后 info 仍落盘），`SetDebugEnabled` 在同级别时不写 `log.level.change`、切换时写一条 `log.level.change`（`from/to/source=config`）；`HTTPRequest` 的 `desktop.http.request/response` 成功请求统一 debug（4xx=warn、5xx=error、传输失败=warn 不变）。与 ADM（Rust）`submit` 的阈值语义与 `set_level` 去重保持一致。

---

## 7. 构建、打包与发布

### 7.1 Wails 项目配置

以 `wails3 init`（v3.1.0）生成的项目骨架为准：

- 应用元数据在 `build/config.yml` 的 `info`：`productName: ADM-Go`、`productIdentifier: com.adm.admgo`、`version: <独立版本>`、窗口标题 `ADM`；
- `main.go` 使用 `//go:embed all:frontend/dist`，资产用 `application.AssetFileServerFS(assets)`；
- 无 Vite/npm：把 `build/Taskfile.yml` 的 `build:frontend` 改为执行 `node scripts/sync-frontend.mjs`，并依赖 `generate:bindings`；
- `generate:bindings` 输出目录改为 `frontend/dist/bindings`；
- `build/config.yml` 的 `dev_mode` 不再启动 Vite，改为串行执行：`sync-frontend` → `generate bindings` → `wails3 build DEV=true` → `wails3 task run`；
- 默认 `CGO_ENABLED=0` 足够 Windows；macOS 文件剪贴板如使用 cgo，则 darwin 构建显式 `CGO_ENABLED=1`。

### 7.2 Taskfile 任务

| 任务 | 内容 |
| --- | --- |
| `frontend:sync` | `node scripts/sync-frontend.mjs`（复制 `../src` + `web/` 到 `frontend/dist`） |
| `frontend:verify` | `node scripts/verify-frontend.mjs`（哈希比对，CI 用） |
| `frontend:check` | 对 `frontend/dist/**/*.js` 跑 `node --check`；对 `web/**` 跑语法检查 |
| `common:prepare:agent` | 按 mtime 从本地编译产物 / Tauri sidecar / `adm-binaries/` 压缩包中选最新 `admAgent`，复制到 `bin/admAgent(.exe)` |
| `generate:bindings` | `wails3 generate bindings -d frontend/dist/bindings` |
| `build` | `prepare:agent` → 平台 `build`（`frontend:sync` → `generate:bindings` → Go 编译） |
| `dev` | `wails3 dev`（`dev_mode` 内自动 sync + rebuild；改前端后重跑 `frontend:sync`） |
| `test` | `go test ./... -race` |
| `lint` | `gofmt -l` + `go vet ./...` |
| `package` | 平台打包（NSIS/DMG/deb/AppImage）；平台 `build` 自带 `prepare:agent`，直接打包也会刷新 sidecar |

> Wails v3 的 `wails3 build` 内部走 Taskfile；平台任务在 `build/<platform>/Taskfile.yml` 中自定义 sidecar 复制与安装包步骤。

### 7.3 sidecar 打包

| 平台 | 放置位置 | 打包任务 |
| --- | --- | --- |
| Windows | 安装目录，与 `ADM-Go.exe` 同目录 `admAgent.exe` | NSIS `File` 指令读取 `bin/admAgent.exe`；`prepare-agent-binary` 选 `_Windows_x86_64.zip` |
| macOS | `ADM-Go.app/Contents/MacOS/admAgent` | `.app` 组装后 copy `bin/admAgent`；通用二进制/arm64 校验 `lipo -archs` |
| Linux | `/usr/bin/admAgent`（deb）/ `AppDir/usr/bin/admAgent`（AppImage） | deb `install` 规则；AppImage `AppRun` 前复制 `bin/admAgent` |

> 三个平台的 `build` 任务都会先跑 `common:prepare:agent`。`package` / `package:dmg` / `create:nsis:installer` / `create:deb` 等打包任务只依赖平台 `build`，不会走根 `build`，因此刷新必须放在平台 `build` 里，否则会打包 `bin/` 下的旧 sidecar。

运行时解析顺序（与 Rust 对齐并兼容 Wails 布局）：

1. `ADM_AGENT_PATH` 环境变量（调试）；
2. 主程序同目录；
3. macOS `Contents/MacOS` / `Contents/Resources`；
4. Linux AppImage `APPDIR/usr/bin`、`/usr/lib/adm-go`；
5. 找不到则报“未找到 admAgent 工具”并提示重装。

### 7.4 安装包/签名/CI

- Windows：NSIS，WebView2 bootstrapper（Wails 默认）；签名复用 `signtool` 流程；安装/卸载前由 `project.nsi` 的 `KillRunningApp` 结束驻留托盘的 `ADM-Go.exe`，并按安装目录过滤结束 `admAgent.exe` / `llama-server.exe`，避免文件占用导致覆盖失败、旧版本残留；路径不同的同名进程（如 Tauri 版 ADM 的 sidecar）不受影响；完成页默认勾选 `Run ADM-GO`，点击 Finish 后自动启动新版本（静默安装不自动启动，避免影响自动化）；
- macOS：DMG，`codesign` + `notarytool`，最低系统 10.15；Intel/Apple Silicon/Universal 至少 arm64；
- Linux：deb + AppImage；deb 依赖需显式声明：
  - `libwebkit2gtk-4.1-0`（若 GTK3）或 WebKitGTK 6.0 对应包（GTK4）
  - `libgtk-3-0 | libgtk-3-0t64` 或 GTK4 包
  - `libayatana-appindicator3-1`（托盘）
  - `libvulkan1` 建议 Recommends（llama.cpp GPU）
- CI：已并入 `adm` 仓库根 `.github/workflows/build.yml` 的 `build-adm-go` 矩阵任务（Windows / macOS arm64 / Linux），不再单独 checkout 上游 `adm` 前端（`ADM_GO_UPSTREAM_SRC` 指向同仓库 `src/`），只 checkout `adm-binaries` 私有仓库；macOS arm64 在 `macos-15-intel`（x64）宿主上通过 `wails3 task build ARCH=arm64` / `darwin:package:dmg ARCH=arm64` 交叉编译（`GOARCH` 由 `build/darwin/Taskfile.yml` 的 `ARCH` 模板传入，Go 自动给 clang 与链接器加 `-arch arm64`，仍为 cgo 后端；避开 GitHub 托管 arm64 runner 缺货），打包后用 `lipo -archs` 校验 `.app/Contents/MacOS/` 的 `ADM-Go` 与 `admAgent` 均为 arm64；与 ADM 共用 `create-release` 创建的 draft Release（tag 按 ADM `src-tauri/tauri.conf.json`），矩阵只上传 `adm-go-{version}-{platform}-{arch}` 资产，`publish-release` 等 ADM 与 ADM-Go 全部成功后 PATCH 发布；任一平台失败保持 draft；Linux 的 `libgtk-4-dev` / `libwebkitgtk-6.0-dev` 必须在 `go install wails3` 之前装好（wails3 CLI 也 import `internal/operatingsystem`，cgo 走 `pkg-config gtk4 webkitgtk-6.0`），并把 `PKG_CONFIG_PATH` 写入 `$GITHUB_ENV` 供后续 Go 编译步骤继承；
- 发布前手动跑 `admAgent/scripts/eval.*`（agent 行为回归，不接入构建链路）。

### 7.5 版本与更新通道

- 版本号唯一来源是根目录 `version.go` 的 `Version`：`common:build:frontend` 先跑 `scripts/sync-version.mjs` 写入 `build/config.yml` / `Info.plist` / `windows/info.json` / `nfpm.yaml`，本地与 CI 走同一条链路；并入 `adm` 仓库后 CI 由 `adm` 推送 `v*` tag 触发，Release tag 与 `src-tauri/tauri.conf.json` 对齐，ADM-Go 版本仍取 `version.go`（`create-release` 输出 `adm_go_version`）并用于资产命名 `adm-go-{version}-{platform}-{arch}`，不再校验 tag 与 `version.go` 一致；
- ADM-Go 使用独立版本号（建议从 `0.1.0` 或与 ADM 对齐的 `0.8.7-go.1`，见 D6）；
- 更新通道（D4 后续调整）：ADM 与 ADM-Go 共用 GitCode 同一个 Release，按资产名分流——ADM 命中 `ADM_*`，ADM-Go 只命中 `adm-go-*`，避免把 Tauri 版安装包当成 ADM-Go 升级包；
- 不再读取 `update-adm-go.json`；找不到当前平台 `adm-go-*` 资产时 `check_update` 不提示更新（不得回退到 `ADM_*`）。

---

## 8. 实施里程碑

> 估算按 1 名熟悉 Go、不熟悉 Wails 的开发者；熟悉 Wails 后取下限。

### M0 技术验证（2–4 人日）

交付：

- Wails v3 空壳项目可 `wails3 dev` / `build`；
- 资产注入 + Tauri shim 跑通：壳层加载、`get_system_info`、`model-started` 事件、`open_url`；
- 验证清单：
  - `application.Options.Assets.Handler` 可包装并改写 `index.html`；
  - `Events.On` payload 形状、unlisten 行为；
  - `window.RegisterHook(WindowClosing)` 可拦截关闭；
  - 托盘创建/菜单/左键行为；
  - 单实例回调；
  - Linux GTK4 下剪贴板/拖拽/PDF worker 可用；
  - sidecar 打包后路径可发现。

退出标准：上述全部有结论；若任一不可行，给出替代方案并更新本文件。

### M1 壳层 + 设置 + 模型列表（6–9 人日）

- 路径/config/日志基建；
- `SystemService`、`SettingsService`、`ModelService` 基础命令；
- 壳层硬件栏、导航、更新弹窗、托盘、单实例；
- 设置页全部面板；
- 模型列表：缓存、扫描、下载、启动/停止、llama.cpp 安装；
- 三平台手动冒烟（至少 Windows + 一个 Linux 发行版）。

### M2 Agent 侧 + Agent 视图（8–12 人日）

- sidecar 启动/复用/健康检查/配置迁移；
- HTTP 代理（200/202/204/4xx）、SSE 转发、workspace 会话/驱逐；
- Agent 视图全部子模块跑通：会话、消息、流式、工具、模型、推理、决策、权限、工具面板、状态栏；
- 并发会话、run_complete 兜底、切 workspace 冷/热路径；
- 用真实 `admAgent` + 本地模型 + 云端模型联调。

### M3 附件/PDF/记忆/撤销（5–7 人日）

- 附件读写、文本 MIME、剪贴板（三平台）；
- PDF.js 分批泵、目标校验、恢复；
- 项目记忆读写；
- 撤销（`check_git_repo` + 服务端 undo）；
- 手动压缩、自动续跑。

### M4 Docker / 云端模型 / 技能（5–7 人日）

- Docker 环境/镜像/任务/取消/清理；
- 云端 Provider CRUD + `probe_models_endpoint`；
- MCP 配置；
- 技能商店/上传/卸载/列表。

### M5 微信 iLink（3–5 人日）

- Go SDK 接入、二维码/配对码、桥接、跟随、自动恢复；
- 与现有 UI 状态机对齐；标注 SDK 行为差异。

### M6 更新/日志/诊断（4–6 人日）

- `check_update`、应用升级下载/安装、llama.cpp 更新；
- JSONL 日志、日志目录、清空、诊断；- 崩溃/退出清理、托盘降级。

### M7 打包/CI/全面对账（5–8 人日）

- 三平台安装包、签名、CI；
- 附录 D 全量验收；
- 性能/内存/启动测试；
- 与 Tauri 版并排差异清单归零。

---

## 9. 测试与验收

### 9.1 自动化

| 层 | 内容 |
| --- | --- |
| Go 单测 | 路径解析、Settings 序列化/默认值、下载续传（httptest Range）、ZIP 校验、模型缓存哈希、启动参数拼装、SSE 解析、HTTP 状态码、日志轮转、命令桥接参数映射 |
| Go 集成 | 假 `admAgent` server（Unix socket + named pipe）：健康检查、202 body、SSE 转发、断线重连、workspace 驱逐 |
| 前端 | `node --check`；可选把父仓库 `jsconfig.json` 指向 `frontend/` 跑 `tsc`（仅镜像校验，不新增类型负担） |
| 安装包 | 三平台安装 → 启动 → 加载壳层 → 起 sidecar → 起模型 → 发送一条 Agent 消息 |
| E2E（可选） | Wails/Appium 对壳层与登录流程做冒烟；不作为门禁 |

### 9.2 数据兼容

- 用真实 ADM `config.json` / `admAgent.json` / `model_list_cache.json` / `project_memory.json` 做 golden round-trip；
- 启动后字段不丢失、不新增未知字段、顺序不重要但值必须一致；
- 与 Tauri 版交替启动，确认双方都能读写同一数据。

### 9.3 手动验收

- 附录 D 页面清单逐项勾选；
- 三平台各跑一遍：Windows 10/11、macOS 14/15（Apple Silicon）、Ubuntu 24.04（Wayland + X11）；
- 断网、超时、服务端退出、模型崩溃、Docker 未启动、微信未绑定等异常路径。

### 9.4 性能预算

| 指标 | 预算 |
| --- | --- |
| 冷启动到壳层可见 | ≤ 4s（机械盘/冷缓存）；≤ 2.5s（SSD 热缓存） |
| 模型列表首屏（缓存） | ≤ 500ms |
| 热 workspace 切换（UI 反馈） | ≤ 150ms |
| 冷 workspace 初始化 | ≤ 2s（本地空会话） |
| SSE 转发延迟 p95 | ≤ 150ms |
| 空闲 CPU | 接近 0（仅 SSE 长连接） |
| 常驻内存（无模型） | ≤ 250MB（Go + WebView） |

---

## 10. 风险与应对

| # | 风险 | 概率/影响 | 应对 |
| --- | --- | --- | --- |
| R1 | Wails v3 API 仍在周更，行为变化 | 中/高 | 锁定精确 tag；M0 验证关键 API；升级走单独 PR + 回归 |
| R2 | 前端镜像与上游漂移 | 高/中 | `verify-frontend` CI 门禁；上游变更必须同步 |
| R3 | 资产注入被 Wails 构建链改写 | 中/中 | M0 验证；退化方案：`sync-frontend` 复制时 patch `index.html` |
| R4 | Linux GTK4/WebKitGTK6 与 Tauri 行为差异 | 中/中 | 三发行版验证；保留 GTK3 构建开关（若 v3.1 支持）；剪贴板原生兜底 |
| R5 | macOS 文件剪贴板需 cgo/ObjC | 中/中 | 最小 cgo 文件；M0 先验证；失败则改用纯 syscall/AppleScript 兜底 |
| R6 | sidecar 在安装包中的路径不一致 | 中/高 | 运行时多候选解析；三平台安装包冒烟；CI 检查产物 |
| R7 | Linux 托盘不可用导致无法退出 | 中/高 | 托盘失败降级为“关闭即退出”；启动日志记录 |
| R8 | 更新通道指向错误产品 | 中/高 | GitCode Release 内按资产名前缀分流（`ADM_*` / `adm-go-*`）；选不到 `adm-go-*` 时不提示更新 |
| R9 | 与 ADM 同时运行导致端口/数据竞争 | 低/中 | 独立单实例 ID；文档提示不要同时运行；数据锁沿用 |
| R10 | 微信 Go SDK 与 Rust crate 行为差异 | 中/中 | 固定 SDK 版本；针对 -14/24h/context_token/重连写适配测试 |
| R11 | 大事件/事件顺序导致 run_complete 丢失 | 低/高 | 保留前端 15s 兜底；20 万字符截断；Wails v3 有界存储 |
| R12 | WebView2 未安装 | 低/高 | NSIS 内置 bootstrapper；启动检测提示 |
| R13 | Go 版启动参数与 Rust 细微不一致 | 中/高 | 表驱动单测锁定 argv；与 Rust 逐项对拍 |
| R14 | 模型下载/解压路径行为差异（平铺 vs 保留目录） | 中/高 | 保持 Rust 平铺语义；用真实 llama.cpp 包回归 |

---

## 11. 待审核决策

| # | 决策 | 推荐 | 备选 |
| --- | --- | --- | --- |
| D1 | Wails 基线版本 | 锁定 v3.1.x 的精确 tag（M0 验证后定），不用 nightly | v3.0.0（更保守） |
| D2 | 前端策略 | 镜像 `../src` + 注入 shim（零改动） | 复制后 patch `index.html`；重写视图 |
| D3 | 数据目录 | Windows 默认 exe 目录（与 Tauri 规则一致），只有安装到同一目录才天然共享；用 `ADM_GO_DATA_DIR` 指向 ADM 数据目录（如 `%LOCALAPPDATA%\ADM`）实现共享，或指向独立目录隔离 | 完全独立数据根 |
| D4 | 更新通道 | GitCode Release 同 Release 按资产名前缀分流（`ADM_*` / `adm-go-*`）+ 独立安装包；2026-12-26 调整 | 独立清单 `update-adm-go.json`（已弃用，会装错产品） |
| D5 | Linux 基线 | GTK4 + WebKitGTK 6.0（Wails v3 默认） | 强制 GTK3 构建 |
| D6 | 产品版本 | 独立版本线（建议 `0.1.0` 起），窗口标题仍为 `ADM` | 与 ADM 同版本号（`0.8.7`） |
| D7 | 微信实现 | 官方 Go SDK `corespeed-io/wechatbot/golang` | Rust helper sidecar；自研协议 |
| D8 | 设置页“Tauri 版本”文案 | 改为“Wails 版本”，命令名仍保留 `get_tauri_version` | 保留旧文案（严格 1:1） |
| D9 | 是否保留旧命令名 | 保留，`LegacyBridgeService` 长期存在 | 直接改前端调用新 bindings（违背零改动） |

---

## 附录 A：命令映射总表

> 说明：Go 方法名默认与旧命令 PascalCase 对应；参数顺序/含义以 Rust 原命令为准。`BridgeService.Invoke` 负责 camelCase → 位置参数。

### A.1 系统、版本与更新（`SystemService` / `UpdateService` / `SettingsService`）

| 旧命令 | Go 方法 | 说明 |
| --- | --- | --- |
| `get_system_info` | `SystemService.GetSystemInfo` | CPU/内存/GPU/核心数 |
| `get_platform_os` | `SystemService.GetPlatformOS` | `windows/macos/linux` |
| `get_platform_arch` | `SystemService.GetPlatformArch` | `x86_64/aarch64` |
| `get_app_version` | `SystemService.GetAppVersion` | 产品版本 |
| `get_tauri_version` | `SystemService.GetDesktopRuntimeVersion` | 返回 Wails 版本（D8） |
| `get_llamacpp_version` | `SystemService.GetLlamaCppVersion` | `llama-server --version` |
| `check_vc_redist` | `SystemService.CheckVCRedist` | Windows DLL 实检 |
| `check_llamacpp_runtime` | `SystemService.CheckLlamaCppRuntime` | Linux Vulkan 提示 |
| `check_update` | `UpdateService.CheckUpdate` | GitCode Releases API + 当前平台资产选择（llama.cpp 仅判断未安装） |
| `download_and_extract_llamacpp` | `UpdateService.DownloadAndExtractLlamaCpp` | 下载/解压/进度 |
| `reinstall_llamacpp` | `UpdateService.ReinstallLlamaCpp` | 删目录再安装 |
| `download_app_update` | `UpdateService.DownloadAppUpdate` | 断点续传 + 进度 |
| `install_app_update` | `UpdateService.InstallAppUpdate` | NSIS/DMG/deb |
| `load_settings` | `SettingsService.LoadSettings` | 读桌面 `config.json`（`launch_params` / `theme` / `language`；归一化缺省、原样保留未知/旧字段） |
| `save_settings` | `SettingsService.SaveSettings` | 写桌面 `config.json`（直接写 + Sync，不触发服务端同步）；`args.settings` 缺失直接报错（避免零值覆盖） |
| `set_debug_logging` | `SettingsService.SetDebugLogging` | 运行时日志级别 |
| `check_git_repo` | `SystemService.CheckGitRepo` | `git rev-parse` |
| `is_directory` | `SystemService.IsDirectory` | 粘贴路径判定 |
| `pick_workdir_folder` | `SystemService.PickWorkdirFolder` | 目录选择：Windows 为 PowerShell `FolderBrowserDialog`（脚本先设 `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8`，否则中文系统按 GBK 输出导致中文目录乱码并被建出乱码目录）；macOS `osascript`；Linux `zenity`；返回前经 `cleanPickedPath` 校验（空=取消，非法 UTF-8 直接报错） |
| `open_desktop_log_dir` | `LogService.OpenDesktopLogDir` | 打开目录 |
| `open_server_log_dir` | `LogService.OpenServerLogDir` | 优先 health `log_file` |
| `clear_all_logs` | `LogService.ClearAllLogs` | 截断 + 删轮转 |

### A.2 模型（`ModelService`）

`scan_local_models`、`scan_part_files`、`fetch_model_list`、`get_cached_model_list`、`download_model`、`start_model`、`stop_model`、`get_model_status`、`delete_local_model`、`get_downloading_models`、`get_downloading_phases`。

### A.3 Docker（`DockerService`）

`check_docker_env`、`check_docker_image`、`get_docker_tasks`、`prune_docker_containers`、`sync_docker_container`、`setup_docker_model`、`start_docker_model`、`stop_docker_model`、`cancel_docker_task`、`delete_docker_image`。

### A.4 Agent（`AgentService`）

`get_agent_workdir`、`set_agent_workdir`、`get_workdirs`、`add_workdir`、`remove_workdir`、`set_default_workdir`、`validate_workdirs`、`create_workspace`、`switch_workspace`、`stop_agent_server`、`agent_http_request`、`agent_subscribe_events`、`check_adm_agent`、`get_adm_agent_version`、`read_project_memory`、`update_project_memory`。

### A.5 云端 / MCP（`CloudProviderService` / `McpService`）

`add_cloud_provider`、`list_cloud_providers`、`update_cloud_provider`、`delete_cloud_provider`、`probe_models_endpoint`、`list_mcp_servers`、`add_mcp_server`、`update_mcp_server`、`delete_mcp_server`。

### A.6 附件 / 剪贴板（`AttachmentService` / `SystemService`）

`read_attachment_file`、`save_attachment_file`、`read_clipboard_files`、`clipboard_read_text`、`clipboard_write_text`。

### A.7 微信（`ILinkService`）

`start_ilink_login`、`cancel_ilink_login`、`submit_ilink_verify_code`、`get_ilink_status`、`start_ilink_bridge`、`stop_ilink_bridge`、`unbind_ilink`、`set_ilink_follow`、`set_ilink_current_session`。

### A.8 技能（`SkillService`）

`fetch_skill_store`、`install_skill`、`install_skill_from_zip`、`uninstall_skill`、`list_installed_skills`。

### A.9 日志（`LogService`）

`agent_debug_log`、`agent_debug_log_batch`、`agent_debug_log_flush`。

---

## 附录 B：事件映射

| 旧事件 | 新发送点 | 备注 |
| --- | --- | --- |
| `agent-sse-event` | `AgentService` SSE 转发 | `{type,data,workspace_id}`，原样 |
| `agent-server-ready` | `Manager.Start` | `{host,workspace_id}` |
| `agent-server-died` | SSE 转发/子进程监控 | 自有 child 实际退出，或复用的共享 server 连续 3 次建连失败 |
| `agent-config-restored` | 启动恢复 | `{ok}` / 错误 |
| `model-log` | 模型/Agent/Docker 输出 | `{model_id?,line,source}` |
| `model-started` | `StartModel` / Docker | `{model_id,port}` |
| `model-stopped` | `StopModel` / 退出 | `{model_id}` |
| `model-error` | 启动失败 | `{model_id,error}` |
| `model-crashed` | 运行期崩溃 | `{model_id,exit_code,reason,auto_restart}` |
| `download-progress` | 模型/mmproj 下载 | `{model_id,progress,downloaded,total?,type?}` |
| `download-complete` | 下载完成 | `{model_id,type}` |
| `docker-progress` | Docker 长任务 | `{model_id,stage,progress,message}` |
| `llamacpp-download-progress` | llama.cpp 安装 | `{status,progress}` |
| `app-update-progress` | 应用升级下载 | `{status,progress}` |
| `ilink-status` | 微信状态机 | 见 2.4 |
| `ilink-activity` | 微信收发 | `{ts,direction,wx_user,summary}` |

---

## 附录 C：路径与外部地址

见 2.5 与 2.6。新增/变更路径时必须同时更新本表与实现常量的单测。

---

## 附录 D：页面验收清单

### D.1 壳层

- [ ] 窗口 1440×800、最小 1440×800、标题 `ADM`
- [ ] 底部导航 6 个入口与 active 态（含「统计」）
- [ ] 硬件栏 CPU/内存/GPU 多卡下拉/显存/无显卡文案
- [ ] 启动 3s 静默检查更新；发现新版本静默下载；下载完成弹窗
- [ ] “稍后再说”“跳过此版本”“查看更新内容”“重试”“打开安装包目录”
- [ ] VC++ 缺失引导、复验、llama.cpp 安装/升级进度
- [ ] 模型启动/停止/崩溃全局 toast 与 `runningModelId/Port` 同步
- [ ] Agent 运行中禁止切页（导航 + 浏览器级返回）
- [ ] 托盘显示/隐藏/退出；托盘不可用降级
- [ ] 单实例第二次启动唤起主窗口
- [ ] 主题变量与 6 套主题
- [ ] i18n 中英文切换、语言持久化

### D.2 模型列表

- [ ] 5 个类型 TAB、未匹配类型归入 text
- [ ] 首屏缓存渲染，再联网校验；断网保留缓存
- [ ] 本地模型扫描、分片 `.part` 进度、mmproj
- [ ] 下载进度/速度/阶段、取消/重试/删除
- [ ] 内存不足禁用启动提示
- [ ] 启动参数（ctx/多卡/温度/reasoning/MTP）
- [ ] llama.cpp 未安装/需更新/重新安装
- [ ] Docker 模型环境检测、镜像拉取、启动/停止/取消/删除、修复提示
- [ ] 运行中模型 WebUI 打开
- [ ] 模型崩溃自动重启与 10 分钟节流提示

### D.3 Agent

- [ ] 工作区选择/新增/设置默认/删除/失效校验
- [ ] 冷/热 workspace 切换；热上限 2、空闲驱逐
- [ ] 会话列表分页、加载更多、清除全部
- [ ] 默认打开上次会话；加载中/暂无会话状态
- [ ] 消息整表加载、按轮折叠、展开/跳转/闪烁
- [ ] 流式 Markdown、代码块、表格、链接、推理折叠
- [ ] 工具卡片状态（已完成/失败/需重试）、结果晚到重算
- [ ] 模型下拉、推理强度、决策模式（普通/Choice/Bool/Score）
- [ ] 权限确认、取消、停止
- [ ] Skill 选择随下一条消息发送
- [ ] Skills/MCP/LSP 面板、LSP 修复轮询与日志尾部
- [ ] 附件按钮/拖拽/粘贴/文件夹路径/文本附件
- [ ] PDF 页数预览、>50 页确认、分批转换/发送/停止/对账
- [ ] 手动压缩、压缩摘要消息
- [ ] 项目记忆查看/新增/修改/删除/自动提取开关
- [ ] 撤销单轮/跨轮、运行中置灰与原因、非 git 提示
- [ ] 对话大纲、FAB 角标、滚动到底部
- [ ] Todo 面板、未完成提示
- [ ] 微信跟随开关
- [ ] 自动续跑（10 轮/2 轮无进展/开关）
- [ ] 并发会话（始终允许/同会话排队/写冲突提示）
- [ ] 假完成检测、引擎崩溃/连接拒绝分类提示
- [ ] 状态栏 Token/工具调用/交互轮次
- [ ] 拖拽选择保护、主线程停顿看门狗

### D.4 设置

- [ ] 模型启动参数：ctx/host/port/温度/多卡/设备/排除集显
- [ ] 外观主题 6 套 + 语言
- [ ] 微信 Bot：绑定/二维码/配对码/暂停/解绑/活动
- [ ] 网络代理开关/地址
- [ ] 版本号：ADM/Wails/llama.cpp/admAgent
- [ ] 重新安装 llama.cpp
- [ ] 检查新版本（manual 进度）
- [ ] 关于/链接

### D.5 云端模型

- [ ] 列表/加载失败重试
- [ ] 添加/编辑/删除
- [ ] Base URL + Key 后拉取模型 ID 候选，失败可手填
- [ ] 提交前强制探测，非 OpenAI 兼容拒绝
- [ ] 上下文/图片能力/名称
- [ ] 激活中模型时切换/删除的确认与重载
- [ ] 同名 slug 覆盖提示

### D.6 技能

- [ ] 商店/我的技能 TAB、搜索
- [ ] 商店安装（全局/项目选择）
- [ ] 本地 ZIP 上传、覆盖确认
- [ ] 卸载（多来源选择）
- [ ] 查看 SKILL.md
- [ ] 安装后 Agent 工具列表刷新
- [ ] 错误 `[skill:*]` 映射文案

### D.7 统计

- [ ] 底部栏「技能管理」右侧「统计」入口与 `#/stats` 激活态；Agent 运行中切页被拦截
- [ ] 综合总汇 4 指标（对话轮次 / 累计用时 / 工具调用 / 估算 Token）与项目卡片相加一致；Token 五类之和等于总量
- [ ] Token 构成条与图例、近 30 天趋势（悬停浮层）、常用工具 Top 6
- [ ] 按项目列表：7 种排序（`desktop.ui.stats_sort` 服务端持久化，刷新与 ADM 互通）、默认目录展开、详情（Token 五类 / 会话顶层与子代理 / 模型步数 / 平均每轮 / 数据目录 / 工具 Top 8）
- [ ] 刷新按钮 `?force=1` 强制重算；二次进页走服务端缓存
- [ ] `missing` / `no_data` / `empty` / `error` 状态与徽标、不计入合计；空项目列表显示「前往 Agent」
- [ ] 服务端不可用显示错误卡片 + 重试，不读本地配置；7 套主题 + 中英文不破版

### D.8 异常与边界

- [ ] 断网/超时/HTTP 4xx/5xx
- [ ] Agent server 退出/重启
- [ ] 模型启动失败/运行崩溃/端口占用
- [ ] Docker 未安装/daemon 未启动/拉取失败/取消
- [ ] 微信未绑定/二维码过期/配对码错误/掉线
- [ ] 磁盘空间不足/下载中断续传
- [ ] 应用退出无孤儿进程（llama-server/admAgent/docker pull）

---

## 12. 当前实现进度（2026-12-06）

### 12.1 已完成并验证

- **M0 技术验证**
  - Wails `v3.1.0` + Go `1.26.4` 构建通过；
  - `frontend/dist` 镜像 + `injectCompat` 中间件注入 `/tauri-compat.js` 成功（WebView2 CDP 实测 `window.__TAURI__`、`__adm_invoke` 均存在）；
  - `Events.On` 事件桥、`BridgeService.Invoke` 字符串命令桥、错误字符串化均跑通；
  - `bin/ADM-Go.exe` 正常启动，5 个视图均可渲染；模型列表缓存、设置、云端模型、技能商店、Agent 视图（加载 7 个技能、模型/上下文/SSE）实测可用；
  - `admAgent` sidecar 复用/启动与 SSE 转发已跑通（Agent 页显示 `desktop.sse.connect`）。
- **M1 壳层 + 设置 + 模型列表（部分）**
  - 系统信息、硬件栏、平台/版本、Settings 全部面板、工作目录 CRUD、项目记忆、云 Provider/MCP、技能商店/列表/安装/卸载、附件、剪贴板文本、Windows 文件剪贴板、日志命令、llama.cpp 下载/解压；
  - 模型清单缓存/远端校验/本地扫描/分片进度/下载/启动/停止/状态/删除；用 ADM 现有模型实测 `start_model` → `running=true, pid/port`，`stop_model` 正常退出。
- **M2 Agent（部分）**
  - sidecar 启动/复用/健康检查、配置迁移/恢复、HTTP 代理（200/202/204/4xx）、SSE 转发、workspace 创建/切换/空闲驱逐、项目记忆读写、`agent-sse-event` 事件。
- **Docker 模型**
  - `setup_docker_model` / `start_docker_model` / `stop_docker_model` / `cancel_docker_task` / `prune_docker_containers` / `sync_docker_container` / `delete_docker_image` 全链路；容器名 `adm-<modelId>`，图片端口 `64646→8188`、TTS `50000→50000`，`--gpus all` 与 comfyui/cosyvoice 目录挂载；运行态由 `get_model_status` 提供（`is_model_running` 已删除）。
- **微信 iLink（扫码前链路）**
  - `internal/service/ilink.go`：SDK 登录/二维码（PNG data URL）/配对码等待/桥接长轮询/owner 白名单/跟随/解绑/SSE `run_complete` 回投/1800 字符分片/自动恢复；
  - 凭据与状态文件：`wechatbot_credentials.json`、`ilink_state.json`；
  - CDP 实测 `get_ilink_status`、`start_ilink_login`（`waiting_scan` + 二维码）、`cancel_ilink_login`、`set_ilink_follow`、未绑定启动桥接错误提示均正常。
- **模型崩溃自动重启**
  - `ModelService` 保存最近一次启动参数；进程在就绪窗口后崩溃时，按 10 分钟节流自动重启一次；先发 `model-crashed {auto_restart:true}`，重启失败发 `model-error`；应用退出或处于就绪探测窗口内不自动重启。
- **应用自升级**
  - `check_update` 改读 GitCode Releases API（`ADM_GO_UPDATE_URL` 覆盖该地址），按 `adm-go-*` 资产选择当前平台/架构；不再读取 `update-adm-go.json`。
  - `download_app_update` 支持 HTTPS/本机地址、扩展名白名单、下载进度 `app-update-progress`、`.part` 临时文件与完整性校验；`install_app_update` 在 Windows/macOS/Linux 拉起安装包，deb 走 `pkexec --disable-internal-agent env DEBIAN_FRONTEND=noninteractive apt-get install -y --allow-downgrades --no-install-recommends <deb>`（输出写 `<包名>.install.log`，等退出码，失败返回 `sudo apt install` 指引与日志尾段，成功后退出应用），详见 5.11。
- 打包：Windows NSIS 安装包 `bin/ADM-Go-amd64-installer.exe` 构建成功，已通过 `ARG_WAILS_ADMAGENT_BINARY` 打入 `admAgent.exe`。
- 测试：`go test ./internal/... . -count=1` 全绿（config/agent/service/main 单测）。

### 12.2 部分实现或占位

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| 微信 iLink | 基本完成 | 已接入官方 Go SDK `corespeed-io/wechatbot/golang v0.4.0`；登录/二维码/配对码/桥接/跟随/解绑已实现，CDP 实测 `waiting_scan` 状态与二维码返回；真实扫码后的消息回投待人工验收 |
| 应用自升级 | 已完成 | 更新源已切到 GitCode Releases API（按 `adm-go-*` 资产选择，支持 `ADM_GO_UPDATE_URL` 覆盖）；下载/进度/安装链路已实现，真实发布包待冒烟 |
| 诊断导出 | 占位 | 待接 `admAgent diagnose` |
| LSP 修复命令 | 占位 | 主路径已由服务端 `/v1/lsp/fix` 承担，旧命令仅保留兼容 |
| 模型崩溃自动重启 | 已完成 | 已实现 10 分钟节流自动拉起；重启前 `model-crashed.auto_restart=true`，失败回 `model-error` |
| macOS/Linux 构建 | 未验证 | 代码已按平台拆分；需在对应平台跑 M0/M7 |

### 12.3 本地运行

```bash
# 1. 准备 sidecar（从 ../admAgent 编译产物 / ../src-tauri/binaries / ../adm-binaries 取最新）
node scripts/prepare-agent-binary.mjs

# 2. 构建（自动 sync + 生成 bindings）
wails3 build

# 3. 运行
./bin/ADM-Go.exe

# 可选：共享 ADM 现有数据（Windows）
ADM_GO_DATA_DIR="C:/Users/<you>/AppData/Local/ADM" ./bin/ADM-Go.exe

# 可选：只借用 ADM 的模型 / llama.cpp，配置仍隔离
ADM_GO_MODELS_DIR=".../ADM/models" ADM_GO_LLAMACPP_DIR=".../ADM/llamacpp" ./bin/ADM-Go.exe

# 可选：打开 WebView2 调试端口 9222
ADM_GO_DEBUG=1 ./bin/ADM-Go.exe
```

### 12.4 微信 iLink 本轮实施规格（已落地，扫码前链路已验证）

**目标**：Settings 页“微信 Bot”面板可完成绑定、二维码/配对码、桥接、跟随、解绑，行为对齐 `src-tauri/src/pages/ilink.rs`。

- **依赖**：`github.com/corespeed-io/wechatbot/golang v0.4.0`（纯标准库、无 CGO）；二维码用 `github.com/skip2/go-qrcode` 生成 PNG data URL。
- **凭据与持久化**：凭据固定 `<数据根>/wechatbot_credentials.json`（SDK `Options.CredPath`）；`ilink_state.json` 只存 `enabled/bot_id/owner_wx_id/follow_mode`，与 Tauri 版字段同名，便于共用数据根。
- **状态机**：`stopped / waiting_scan / waiting_verify_code / running / error`，统一由 `get_ilink_status` 返回；任何状态变化同步发 `ilink-status`，payload 与前端 `updateIlinkStatus` 的字段一致。
- **登录**：`start_ilink_login` 后台跑 `Login(ctx, true)`；`OnQRURL` 生成二维码并进入 `waiting_scan`；`OnScanned` 进入 `waiting_verify_code`；`OnVerifyCode` 阻塞等待 `submit_ilink_verify_code`（180s 超时）；`cancel_ilink_login` 取消 context 并回到 stopped。
- **桥接**：`start_ilink_bridge` 复用已存凭据 `Login(ctx, false)` 后 `Run(ctx)`；`stop_ilink_bridge` 调 `Bot.Stop()`；`unbind_ilink` 停桥接、删除凭据与状态文件。
- **消息路由**：owner 白名单（首个对话者写入 `owner_wx_id`）；`follow_mode=false` 时回提示并忽略；文本/语音转写进入 `POST /v1/workspaces/{active}/agent`，`run_id=wx-<hex>`，prompt 前置 `[来自微信远程消息]`；图片用 `Bot.Download` 转 base64 attachment；`/help`、`/status`、`/stop` 本地处理。
- **回投**：监听 `agent-sse-event` 的 `run_complete`，按 `run_id` 或 `session_id` 匹配后 `Bot.Send`；单条按 1800 字符分片；回投失败重试 3 次。
- **跟随**：`set_ilink_current_session` 记录桌面当前会话；`set_ilink_follow` 持久化 `follow_mode`；Bridge 重启后仍保留。
- **自动恢复**：启动时若 `enabled && 凭据存在`，后台等待 admAgent 就绪后自动拉起桥接，60s 冷却，避免与手动启动竞争。
- **验收**：`go test ./internal/... . -count=1` 全绿；`go build ./...` 无错误；CDP 调用 `get_ilink_status`、`start_ilink_login` 不返回 422；真实扫码后消息可进 Agent 会话并回投微信。
- **本轮实测**：`get_ilink_status` 返回 stopped；`start_ilink_login` 后 9s 进入 `waiting_scan` 并返回 PNG data URL 二维码；`cancel_ilink_login` 回到 stopped；`set_ilink_follow` 往返 true/false 正常；未绑定时 `start_ilink_bridge` 返回“尚未绑定微信，请先扫码绑定”。真实扫码/消息回投需人工用微信完成。

### 12.5 已知问题 / 下一步

1. Windows 默认数据根是 exe 目录，开发时与已安装 ADM 不共享；用 `ADM_GO_DATA_DIR` 指向 ADM 数据目录（见 D3）。
2. `admAgent` 会话管理器的 `child` 读取仍有数据竞争（`forwardSSE` 直接读 `m.child`），需要加锁/快照。
3. 后续主要缺口：macOS/Linux 构建冒烟。
4. Windows NSIS 已构建成功并包含 `admAgent.exe`；macOS `.app` 与 Linux deb 已加 sidecar 复制，仍需在对应平台构建并安装冒烟。
5. 前端镜像需要在上游 ADM 变更后执行 `task frontend:sync`；CI 应加 `frontend:verify`。
6. 本轮执行顺序：iLink 登录/桥接 → 应用更新与模型崩溃重启 → macOS/Linux 打包与逐页验收对账。

---

## 审核问题（确认结果）

1. **D3 数据目录：已确认，可以共享**。Windows 默认 exe 目录（与 Tauri 规则一致），macOS/Linux 使用 ADM 同款用户数据目录；可用 `ADM_GO_DATA_DIR` 指向 ADM 数据根共享，或指向独立目录隔离。
2. **D4 更新通道：已确认，2026-12-26 调整为 GitCode Releases**（原 `https://adm.tuduoduo.top/update-adm-go.json` 已弃用）；`ADM_GO_UPDATE_URL` 改为覆盖 GitCode Releases API 地址。
3. **D6 版本号：按 `0.1.0` 独立版本线执行**，待最终确认是否与 ADM 对齐。
4. **D8 文案：已确认改为 Wails 版本**。运行时由兼容层替换设置页“Tauri 版本”文案，命令名仍保留 `get_tauri_version`。
5. **前端策略：已确认**。使用“镜像 `../src` + `tauri-compat.js` shim”，不重写页面。
6. **M0：已确认并完成**。Wails 构建、5 个视图、模型启停与 Agent SSE 均已实测通过。
