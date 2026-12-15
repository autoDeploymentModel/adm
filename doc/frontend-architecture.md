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
- **类型检查**：`jsconfig.json` 开启 `checkJs`，全局类型声明在 `src/types.d.ts`；历史视图暂以 `// @ts-nocheck` 豁免，新代码不得新增此标记（用 JSDoc 注解）。未配置 linter、formatter 或测试框架。

## IPC 注意事项（重要）

- SPA 运行在 Tauri 主窗口内，**直接**调用 `window.__TAURI__.core.invoke` / `.event.listen`，无需 `postMessage` 代理。
- `index.html` 初始化时把 `window.__adm_invoke` / `window.__adm_listen` 暴露给所有视图模块；视图模块通过这两个全局引用调用 IPC。
- **共享状态** `window.__adm_state`（systemInfo / runningModelId / modelList 等）跨视图共享，切换不丢。
- **`save_settings` 调用约定**：参数必须包成 `{ settings }`，并以 `load_settings` 的完整结果做 read-modify-write（如 `settings.js` 的语言切换）。裸传设置对象在 Tauri 端会因缺少 `settings` 参数报错；Wails 桥会把缺失值解码成零值 Settings 并整份写盘，曾导致切换语言后 `agent_workdirs` 全部丢失（桥已改为缺失即报错）。`load_settings` 失败时不得用 `{}` 兜底保存，否则同样整份覆盖。
- **模型生命周期事件由壳层常驻监听**（`index.html` 的 `initModelLifecycleNotices`）：`model-started` / `model-stopped` / `model-crashed` 在启动时统一订阅，同步 `runningModelId` / `runningModelPort` 并弹全局 toast。视图级监听只在对应页面 `mount` 期间有效——用户在 Agent 页时推理引擎崩溃，若只靠 `model_list.js` 的监听，运行标识会停在旧值，发送前的本地模型校验因此放行，请求直接打到已死端口（2026-11 日志：Vulkan DeviceLost 后两次「继续」均为 connection refused）。`model-crashed` 是 Rust 新增事件（见 [rust-backend.md](rust-backend.md)），视图侧不需要重复处理；`model_list.js` 仍保留自己的监听做卡片渲染。
- 视图 `mount` 时 `listen()` 保存 unlisten 句柄，`unmount` 时统一调用以防事件重复绑定（泄漏）。
- **Agent 页面**（`src/views/agent.js`）为独立 ESM 视图，由路由 `#/agent` 加载，不再使用 iframe / PTY 终端。
- 子页面 → 父窗口导航：使用 `location.hash = "#/list"` 等 hash 路由。

## Agent server 与多 workspace 并发

- **Agent server 模式**：admAgent 以子进程 `server` 命令启动（不传 `--host`，服务端绑定平台默认本地传输：macOS/Linux 为 Unix socket、Windows 为 named pipe，不占 TCP 端口）。多客户端共享：先探测默认传输地址是否已有 server 在跑，有则直接复用不 spawn。就绪检测通过轮询 `GET /v1/health`（15 秒超时），stdout/stderr 仅做日志转发。HTTP API 通过 `agent_http_request` 代理（hyper 直连 socket/pipe），SSE 事件通过 Tauri event `agent-sse-event` 转发给前端。
- **模型列表页类型 TAB**：`src/views/model_list.js` 的 `MODEL_TABS` 是唯一归类入口，按远端 `model_list.json` 的 `model_type` 分桶（`text` / `vision` / `image` / `tts` / `asr`），TAB 按钮的 `data-tab` 与 `MODEL_TABS[].key`、`state.currentTypeFilter` 三者必须一致。`types` 数组里同时写新旧类型名以兼容历史数据；**未匹配到的 `model_type` 一律归入第一个 TAB（`text`）**，所以远端新增类型时不会导致模型在首页「凭空消失」，但要在 `MODEL_TABS` 与 `src/i18n.js` 的 TAB 文案里补上，才能单独成页。当前远端只有 `文本生成` / `视觉多模态理解` / `图片生成模型` / `文本生成语音模型` 四类：其中 `model_images` 有值的模型（图片生成、文本生成语音）走 docker 链路（见 [docker-image-models.md](docker-image-models.md)），`asr`（语音识别）TAB 先占位。
- **模型列表首屏走缓存**：`model_list.js` 的 `init()` 先 `get_cached_model_list`（纯磁盘读取，不联网）把上次的远程列表画出来，再等 `fetch_model_list` 的联网校验结果覆盖 `S().modelList`。`S().modelList` 只在成功时被覆盖，失败不清空——断网时页面仍显示缓存内容，不出现空列表。缓存内容的落盘与「远程有没有变」（响应原文哈希比对）都在 Rust 侧（见 [rust-backend.md](rust-backend.md)），前端不做 TTL、不做比对。
- **多 workspace 并发架构**：单 admAgent server 进程支持多个 workspace 同时干活。每个 workspace 有独立的 `AgentCoordinator`/SQLite DB/SSE 转发任务。Rust 后端 `AppState.agent_sessions: HashMap<String, AgentServerSession>` 按 workspace_id 索引各会话，`agent_child` 全局共享子进程，`active_workspace_id` 跟踪当前 tab。前端 `S.workspaces[wsId]` 状态池存各 workspace 的会话/消息/运行状态，切换 tab 时保存当前+恢复目标，不中断旧 workspace 的 agent run。SSE 事件携带 `workspace_id`，前端只处理当前激活 tab 的事件。微信 Bot 跟随当前激活 tab 路由消息。
