# 前端架构与 IPC（桌面端）

> 范围：`src/` 的 SPA 结构（视图模块 / 样式隔离 / 类型检查）、Tauri IPC 约定，以及多 workspace 并发与 Agent server 模式的跨端分工。

---

## 架构

- **Tauri 2.11.5** + Rust 后端 + **原生 HTML/CSS/JS**（无框架、无打包工具）。
  所有前端源码在 `src/` 目录下，作为 `frontendDist` 原样提供。
- **单窗口 SPA（单页应用）** + hash 路由：
  - `index.html`（外壳）含 `#view-root` 容器、底部硬件栏与导航。
  - 5 个视图（`model_list` / `settings` / `agent` / `cloud_models` / `skills`）各自为独立 **ES 模块**（`src/views/*.js`），默认导出 `{ template, mount(root, params), unmount() }`。模型运行后「查看模型」直接用系统浏览器打开 WebUI（`window.openUrl`），不再有 chat 视图。
  - **云端模型管理**是独立视图 `src/views/cloud_models.js`，路由 `#/cloud`（底部导航「云端模型」，位于 Agent 右侧）：列出/增删改 admAgent.json 的 `providers`，并把变更热同步进运行中的 admAgent 服务端（`/config/set`、`/config/remove`、`/config/model`）。它不依赖 Agent 视图的 store，只依赖 Rust 命令与 `agent_http_request`；原 Agent 设置弹窗里的「云端模型管理」分组已移除。Agent 模型下拉底部的「+ 添加云端模型」入口改为跳转 `#/cloud?add=1`（自动打开添加弹窗）。列表读取失败时渲染错误态 + 「重试」，不得用空列表冒充「暂无云端模型」——否则用户会重复添加，同名 slug 在 Rust 侧直接覆盖已有 provider。添加/修改弹窗**只能点标题栏「✕」关闭**：遮罩层不绑定点击关闭，避免填表时误点半透明背景丢掉已输入内容。
  - `agent` 视图已拆分：`src/views/agent.js` 为入口（init/bindEvents/生命周期），具体逻辑在 `src/views/agent/` 子模块（store/template/api/utils/ui/render/session/attach/send/sse/permission/tools/model/workspace/settings_dialog/undo）；跨模块共享状态由 `store.js` 统一管理（`store` 为写入入口，`S` 为只读视图，workspace 字段禁止直接写 `S`）。
  - `index.html` 通过动态 `import()` 异步加载视图模块，把 `template`（含 `<style>` 的 HTML 字符串）注入 `#view-root`，调用 `mount`/`unmount` 管理生命周期。
- CSS/JS **内联**在每个视图模块的 `template` 字符串或模块函数内，保持零运行时依赖。
- **样式隔离约定**：全局 reset（`* {}`）与 `body` 样式只由 `index.html` 壳层提供，视图内不得重复定义；视图选择器带视图前缀（`agent-*` / `settings-*` 等）；视图内元素 id 不得与壳层 id（`app` / `view-root` 等）重复。
- **视觉系统（星夜 / Astral）**：设计令牌（颜色 / 圆角 / 缓动 / 字体）只在 `index.html` `<head>` 的 `:root` 与 `html[data-theme="…"]` 块中声明，七套主题（`vscode` 星夜蓝旗舰兜底、`default` 极光青、`onedark` 晴空蓝、`github` 紫藤、`dracula` 蔷薇粉、`light` 云母白、`sepia` 青瓷）共用一套冷色层叠质感、无高饱和渐变的形状与动效（星夜 2.0：24px 卡片 / 28px 弹窗 / 浮动圆角侧栏）；对视图既有 DOM 的视觉改版集中在 `#app` 之后的 `<style id="adm-skin">` 覆盖层（靠文档顺序压过视图注入的内联 `<style>`，不改 DOM 结构与交互）。`window.__ADM_THEMES` 决定设置页主题卡顺序与 4 色 swatch；`applyTheme(id)` 校验失败回落 `vscode`，并总是把 `data-theme` 写到 `<html>`。颜色一律走 `var(--c-*)` / `rgba(var(--c-*-rgb), a)`。全应用图标统一由 `src/views/icons.js`（星夜图标系统 / Astral Icons，46 枚 24×24 / 1.7px 圆角描边线性图标）的 `icon(name, size)` 生成，静态壳层底栏在 `index.html` 内嵌同源路径，不再使用 emoji 或符号字形充当图标。控件统一规范（Astral Controls）位于皮肤层末尾：标准按钮 36px / 紧凑 32px / 工具条 30px / 微按钮 28px，输入与下拉 40px / 12px 圆角并统一自绘箭头，图标按钮 32 / 26 / 18px 三档，分段标签、28px 弹窗、24px 卡片与 16×16 复选框全部同源；模板不写按钮 / 输入的内联尺寸样式。详见 [ui-style.md](ui-style.md)。
- **前端共享基础件**：`src/views/agent/utils.js` 统一提供 `escapeHtml`/`formatBytes`/`sleep`/`$input`/`renderMarkdown` 等，`src/views/agent/utils.d.ts` 提供 checkJs 类型；`src/views/agent/api.js` 统一导出 `invoke` 与 `api(method, path, body)`（脱敏日志 + 错误日志）。各视图不再复制转义/toast/api/invoke 封装；i18n 英文词典已清理未被引用的历史词条。
- **配置访问层** `src/settings.js`：`ensureServer()`（`invoke("ensure_agent_server")` 幂等 + 超时重试，返回 `{host, client_id}`）、`loadSettings()`（`GET /v1/settings`，内存缓存 + revision；非 force 并发去重，force 强制新请求并按请求代数丢弃晚到的旧响应，避免 patch 后刷回旧快照）、`patchSettings(patch)`（`PATCH /v1/settings` 字段级合并，成功后刷新缓存）、`listWorkdirs/addWorkdir/removeWorkdir/setDefaultWorkdir/validateWorkdirs`（`/v1/settings/workdirs*`）与启动引导 `bootSettings()`。请求统一走 `window.__adm_invoke("agent_http_request", { method, path, body })`（与 `cloud_models.js` / `agent/api.js` 同构），不新增桌面 IPC。
- **首屏启动顺序**（`index.html`）：头部同步应用 `localStorage["adm-theme"]` 缓存主题 + `adm_lang` 缓存语言渲染首屏 → `bootSettings()`（`ensureServer()` → `loadSettings()`，用服务端 `ui.theme`/`ui.language` 覆盖缓存并重新应用；首次启动若服务端主题仍为默认且本地缓存非默认 → 一次性 PATCH `ui.theme` 迁移）→ 路由渲染。失败时保留缓存主题/语言继续渲染、顶部显示「Agent 服务不可用，点击重试」横幅（不阻断页面切换，`bootSettings` 可重试），**不得回退读写本地 `config.json`**。
- **类型检查**：`jsconfig.json` 开启 `checkJs`，全局类型声明在 `src/types.d.ts`；历史视图暂以 `// @ts-nocheck` 豁免，新代码不得新增此标记（用 JSDoc 注解）。未配置 linter、formatter 或测试框架。

## IPC 注意事项（重要）

- SPA 运行在 Tauri 主窗口内，**直接**调用 `window.__TAURI__.core.invoke` / `.event.listen`，无需 `postMessage` 代理。
- `index.html` 初始化时把 `window.__adm_invoke` / `window.__adm_listen` 暴露给所有视图模块；视图模块通过这两个全局引用调用 IPC。
- **共享状态** `window.__adm_state`（systemInfo / runningModelId / modelList 等）跨视图共享，切换不丢。
- **配置读写约定**：桌面 `config.json` 与旧 `load_settings` / `save_settings` / workdir IPC 已删除（旧文件仅作一次性导入只读）；所有配置读写统一走 `/v1/settings*`（旧 `/v1/config/*` 保留兼容并共用同一 store）。`localStorage` 只保留首屏缓存 `adm-theme` / `adm_lang` 与跳过更新版本 `adm_skip_update_version`；旧键 `adm_agent_decision_modes_v1` / `skills_installed_*` / `skills_realname_*` 合并进服务端（服务端已有值优先，只补缺失键）成功后删除，PATCH 失败保留后续重试。
- **模型生命周期事件由壳层常驻监听**（`index.html` 的 `initModelLifecycleNotices`）：`model-started` / `model-stopped` / `model-crashed` 在启动时统一订阅，同步 `runningModelId` / `runningModelPort` 并弹全局 toast。视图级监听只在对应页面 `mount` 期间有效——用户在 Agent 页时推理引擎崩溃，若只靠 `model_list.js` 的监听，运行标识会停在旧值，发送前的本地模型校验因此放行，请求直接打到已死端口（2026-11 日志：Vulkan DeviceLost 后两次「继续」均为 connection refused）。`model-crashed` 是 Rust 新增事件（见 [rust-backend.md](rust-backend.md)），视图侧不需要重复处理；`model_list.js` 仍保留自己的监听做卡片渲染。
- 视图 `mount` 时 `listen()` 保存 unlisten 句柄，`unmount` 时统一调用以防事件重复绑定（泄漏）。
- **Agent 页面**（`src/views/agent.js`）为独立 ESM 视图，由路由 `#/agent` 加载，不再使用 iframe / PTY 终端。
- 子页面 → 父窗口导航：使用 `location.hash = "#/list"` 等 hash 路由。

## Agent server 与多 workspace 并发

- **Agent server 模式**：admAgent 以子进程 `server` 命令启动（不传 `--host`，服务端绑定平台默认本地传输：macOS/Linux 为 Unix socket、Windows 为 named pipe，不占 TCP 端口）。多客户端共享：先探测默认传输地址是否已有 server 在跑，有则直接复用不 spawn。就绪检测通过轮询 `GET /v1/health`（15 秒超时），stdout/stderr 仅做日志转发。HTTP API 通过 `agent_http_request` 代理（hyper 直连 socket/pipe），SSE 事件通过 Tauri event `agent-sse-event` 转发给前端。
- **server 常驻与客户端租约**：桌面壳 `setup` 后台预热 `ensure_agent_server`（幂等复用或拉起 sidecar，不传 `--cwd`、不建默认 workspace；旧 server 探测 `GET /v1/settings` 404 时尝试 `shutdown_if_idle` 后替换，非空闲明确提示）；随后每 15s `PUT /v1/clients/{client_id}/lease` 续租（TTL 45s）。退出时 `cleanup_processes` 注销 lease client_id。服务端空闲退出条件为 `workspaces==0 && pending==0 && leases==0`；Agent 页 `setupWorkspace` 用 `/v1/settings` 默认工作目录经桌面 `create_workspace` 创建/匹配 workspace（服务端按 path 去重；同时注册桌面端 workspace 会话并启动 SSE 转发，随后 `switch_workspace` 写入 `active_workspace_id`）。不能直接 `api("POST", "/v1/workspaces")`：那样不会注册桌面会话，`agent_subscribe_events` 会报 `workspace session not found`（无 SSE 流），且 `active_workspace_id` 保持空，配置热重载 / `SyncCaps` / iLink 跟随都会静默跳过。
- **导入旧配置**：启动发现旧 `config.json` → 读到服务端 `POST /v1/settings/import {source:"adm", config}`（幂等、失败下次重试、旧文件原样保留）；ADM-Go 用 `source:"adm-go"`。
- **模型列表页类型 TAB**：`src/views/model_list.js` 的 `MODEL_TABS` 是唯一归类入口，按远端 `model_list.json` 的 `model_type` 分桶（`text` / `vision` / `image` / `tts` / `asr`），TAB 按钮的 `data-tab` 与 `MODEL_TABS[].key`、`state.currentTypeFilter` 三者必须一致。`types` 数组里同时写新旧类型名以兼容历史数据；**未匹配到的 `model_type` 一律归入第一个 TAB（`text`）**，所以远端新增类型时不会导致模型在首页「凭空消失」，但要在 `MODEL_TABS` 与 `src/i18n.js` 的 TAB 文案里补上，才能单独成页。当前远端只有 `文本生成` / `视觉多模态理解` / `图片生成模型` / `文本生成语音模型` 四类：其中 `model_images` 有值的模型（图片生成、文本生成语音）走 docker 链路（见 [docker-image-models.md](docker-image-models.md)），`asr`（语音识别）TAB 先占位。
- **模型列表首屏走缓存**：`model_list.js` 的 `init()` 先 `get_cached_model_list`（纯磁盘读取，不联网）把上次的远程列表画出来，再等 `fetch_model_list` 的联网校验结果覆盖 `S().modelList`。`S().modelList` 只在成功时被覆盖，失败不清空——断网时页面仍显示缓存内容，不出现空列表。缓存内容的落盘与「远程有没有变」（响应原文哈希比对）都在 Rust 侧（见 [rust-backend.md](rust-backend.md)），前端不做 TTL、不做比对。
- **多 workspace 并发架构**：单 admAgent server 进程支持多个 workspace 同时干活。每个 workspace 有独立的 `AgentCoordinator`/SQLite DB/SSE 转发任务。Rust 后端 `AppState.agent_sessions: HashMap<String, AgentServerSession>` 按 workspace_id 索引各会话，`agent_child` 全局共享子进程，`active_workspace_id` 跟踪当前 tab。前端 `S.workspaces[wsId]` 状态池存各 workspace 的会话/消息/运行状态，切换 tab 时保存当前+恢复目标，不中断旧 workspace 的 agent run。SSE 事件携带 `workspace_id`，前端只处理当前激活 tab 的事件。微信 Bot 跟随当前激活 tab 路由消息。
