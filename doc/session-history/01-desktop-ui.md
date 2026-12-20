# 01 · 桌面端界面与交互

> 共 **58** 个会话 · **10,102** 条消息 · 时间范围：2026-08-01 ~ 2026-12-18
> 返回 [历史会话索引](README.md) · 另见 [时间线](00-timeline.md)

ADM / ADM-Go 桌面端：前端页面与交互、Agent 聊天界面、会话列表与工作目录、设置/弹窗/升级、渲染与性能、i18n、剪贴板，以及桌面外壳（Rust / Wails）的配合改动。

| 日期 | 会话标题 | 内容摘要 | 消息 | 会话 ID |
| --- | --- | --- | ---: | --- |
| 2026-12-18 | 修复工作目录中文乱码问题 | 修复工作目录，中文目录显示乱码问题 → 我已将打包命令写入 adm-go/README.md：wails3 task windows:package INSTALL_SCOPE=user，产物为 bin/ADM-Go-amd64-… | 166 | `beb6b91e` |
| 2026-12-17 | 切换工作目录后token计数显示0/0问题修复 | agent页面，切换工作目录会出现 token 计数显示 0/0 的情况，找出原因并修复 → 两项修复已完成： - lsp_restart 工具改为调用 Manager.RestartClient，让每次重启都在每个服务端各自的 lockStart 锁保护下进行，避免它与健康监控线程… | 785 | `c68f4989` |
| 2026-12-17 | 解释思考字数统计逻辑 | 思考字数统计的逻辑是？ 解释下 → 是的，模型返回的 reasoning 就是一段自由文本（不是结构化字段），通常会包含： - 换行：分段、空行、- / 1. 列表、缩进、偶尔 代码块，都会是真实 \n。 - 符号：Markd… | 22 | `17690c49` |
| 2026-12-13 | 切换语言后工作目录丢失的问题 | 我切换了语言后，回到agent页面，工作目录全没了 → 已定位并修复：语言切换处 src/views/settings.js:1070 把设置对象裸传给 save_settings，Wails 桥把缺失的 settings 解码成零值并整份写盘，… | 96 | `520e13ae` |
| 2026-12-13 | 后台报错本地推理引擎未运行的原因分析 | “后台工作区运行出错: 本地推理引擎未在运行，任务中断。请到「模型列表」重新启动模型后再发送” 结合日志分析怎么会报这个错误 → - 已提交 2710e4d：fix(agent): 代理连接被拒不再误报为本地推理引擎停止，工作区干净 - src/views/agent/error.js：新增 proxy_down 分类… | 112 | `523b0604` |
| 2026-12-11 | 分析聊天次数增多导致输入卡顿的原因 | 分析本地日志，agent页面为什么会话窗口聊天次数越多，聊天框输入字体有时候会延迟很高，体验就是卡卡的，找出原因 → 已按方案落地，核心改动： - src/views/agent/render.js：推理块默认懒渲染（思考期只更新摘要，ensureReasoningBody 在展开时建正文），收起的块只置… | 381 | `757922d6` |
| 2026-12-09 | adm-go前端页面所在文件夹 | adm-go 前端页面是放在哪个文件夹 → 对，核心就是共用一套前端。设计记录在 adm-go/docs/DEVELOPMENT_PLAN.md（D2 决策、4.1 节）： - ADM 的 src/ 是唯一真源，adm-go 是独立… | 16 | `99fecad3` |
| 2026-12-06 | adm-go标题栏名字修改 | adm-go title栏名字改动 adm-go → 已改为 ADM-GO（adm-go/internal/config/config.go:15），构建通过。 | 32 | `8155dcf4` |
| 2026-12-05 | 请查看并处理代码审查附件 | （用户发来附件，请查看并处理） → 已修复。 - src/views/agent/render.js:946-952：tryAppendMessageParts 在插入前比对新旧结构签名的 ｜meta: 段，meta（mode… | 110 | `e3246be5` |
| 2026-12-04 | agent llm输出时渲染框闪烁原因排查 | agent llm输出过程，渲染框会闪烁，找出原因 → 「模型名 · 时间」已改到气泡顶部，流式追加都在下方，不会再被推着走： - render.js 新增 buildMessageMeta，buildMessageNode 先挂 meta 再渲… | 551 | `dd58f01a` |
| 2026-12-03 | LLM会话界面展示格式及改为Markdown统一展示 | agent LLM会话界面用的是什么格式展示的，可以改为用md 格式统一展示 → 已修复两项评审发现，均位于 src/views/agent/utils.js： - 标题闭合序列（原 :320）：改为 (?:［ \t］+#+［ \t］*)?，仅空白后的 # 才算闭合。实测… | 161 | `3f9be6f2` |
| 2026-11-26 | 用户发送附件请求查看处理 | （用户发来附件，请查看并处理） → 已修复 1、3，pnpm typecheck 通过。 1 — src/views/agent/session.js（会话归属守卫） - selectConversation 入口捕获 wsI… | 89 | `32501b28` |
| 2026-11-26 | Agent页面会话窗口切换目录时标题懒加载与加载中提示 | agent页面 会话窗口切换工作目录的时候默认只加载每个对话容器标题，点击标题展开后显示内容； 切换工作目录，如果对话记录列表还没有完全加载出来，要显示"加载中..." → 已彻底移除，不会再出现「加载更早的消息」： - selectConversation 改为一次拉取全量消息历史（不带 limit），聊天区一次列出该会话全部轮标题（仍默认折叠，只建标题条不建… | 195 | `3565d40b` |
| 2026-11-26 | 排查agent页面切换工作目录卡顿并优化 | 检查agent页面，切换工作目录为什么会卡顿，给出优化方案 → 4 项全部修复，均只动 admAgent/（前端无发现，未改）。 修复内容 1. internal/agent/tools/mcp/init.go（high · concurrency）：删… | 785 | `2e76ab00` |
| 2026-11-17 | 云端模型弹窗仅允许点击关闭按钮关闭 | 云端模型 弹出框只能点击关闭按钮关闭，鼠标点击其它地方不要自动关闭 → 已去掉 cloud_models.js 中遮罩点击关闭的监听（src/views/cloud_models.js:951 附近的 bindEvents），现在添加/修改弹窗只能点标题栏「✕」… | 24 | `9b6d7c13` |
| 2026-11-17 | 在Token右侧增加工具调用与交互轮次统计 | 如图所示这一栏，Token 右边增加当前会话工具调用次数统计，模型交互轮次统计 → - 已提交 c7dfc71：feat(agent): 状态栏增加会话工具调用与交互轮次统计，工作区干净 - src/views/agent/template.js — 状态栏新增两项计数节点… | 125 | `815457a3` |
| 2026-11-16 | 升级提示窗口新增查看更新内容按钮并跳转content链接 | 升级提示窗口增加一个按钮“查看更新内容” 点击跳转到 “content" 字段链接 → ## 代码评审 范围: HEAD 未提交改动（3 个文件，+26/−1） 清单: 2 个文件（2 已审） 发现: 0 项 核查要点：链接不拼进 HTML（按钮文案静态、onclick 无参数… | 72 | `f0a3e7cb` |
| 2026-11-15 | 移动推理强度到模型选择列表右侧 | 把agent -＞ 设置 -＞ 模型配置 -＞ 推理强度 移动到对话框下面模型选择列表的右边 → 已按评审结论全部修复： - src/views/agent/reasoning.js:26 — updateReasoningUI 增加 !S.settings 判空，避免 mount 早于… | 176 | `ff73f232` |
| 2026-11-13 | 将云端模型管理移至底部TAB栏Agent右侧 | 把agent -＞ 设置 -＞ 云端模型管理移动到底部TAB栏 Agent 右边，单独做个页面 → - 已提交 f0c2401：feat(agent): 云端模型管理独立成页并移到导航栏，工作区干净 - src/views/cloud_models.js — 新增独立云端模型管理页面（列表… | 279 | `f8746532` |
| 2026-11-11 | 结合日志分析会话切换卡顿原因 | 结合日志分析下为什么切换会话，会话记录多的情况下这么卡 → ## 结论 日志里其实没有相关线索：admAgent.log 只有 server 启动、run/loop、undo 等后端事件，切换会话不产生后端日志（只发一次 GET）。所以我按真实代码路… | 191 | `0c03f88b` |
| 2026-11-11 | Untitled Session | agent页面 切换工作目录，标题栏还停留在上一个工作目录的对话记录，检查原因并修复 → - 已提交 921d988：修复切换工作目录后标题栏残留旧工作区的会话名，工作区干净 - src/views/agent/workspace.js — 新增 syncConvTitle()（… | 80 | `1aec0a48` |
| 2026-10-22 | 日志分析任务完成后停止按钮状态未消失 | 结合日志分析下，为什么任务都完成了停止按钮状态还在 → 已提交 7631115： - src/views/agent/workspace.js — 切换工作区时调用 updateSendButton()，重算停止按钮显隐 - doc/fronte… | 80 | `cbc1f8c0` |
| 2026-10-15 | Agent页面模型下拉新增添加云端模型入口 | 在agent页面，模型选择下拉列表最下面增加一条添加云端模型，然后弹窗走增加云端模型的逻辑 → 按 B 落地： - src/views/agent/template.js:2276 — 弹窗内加只读提示「云端模型一律按支持思考写入；如需关闭，请在工具栏把推理强度设为「关闭」」（src/… | 161 | `fa9a8331` |
| 2026-10-13 | WebKitGTK Async Clipboard API support status | Question: In WebKitGTK (Linux WebKit port), is the Async Clipboard API (navigator.clipboard.writeText / readTe… → ## Answer I traced this through current WebKit main source (the files you named, plus the GLib/… | 60 | `08d79712` |
| 2026-10-13 | Linux下agent聊天容器右键复制后粘贴失效原因排查 | Linux 系统下，agent页面聊天容器内鼠标右键复制文本后再粘贴到对话框失效的，检查原因 → --- ## Persistent Anchors (protected, never compress) - ［constraint］ 为什么只在 Linux 失效：WebKitGTK 的… | 181 | `7c37f3da` |
| 2026-10-13 | 软件更新改为后台静默下载完成后再提示升级 | 软件更新升级可以改成打开软件发现有新版本先不提示，在后台静默下载到本地，下载完后再弹窗提示用户是否升级，如果是就自动启动新版本安装包，然后关闭当前软件进行升级 → 下载位置：用户数据目录下的 updates/（index.rs:520 app_update_dir，Tauri 的 app_data_dir；取不到才回退 get_base_dir）： ｜… | 248 | `31e13e07` |
| 2026-10-11 | 排查首页模型列表加载缓慢的原因 | 首页模型列表加载非常慢，找出原因 → - 已提交 a467318：fix(model-list): 缩短首页模型列表加载等待时间，工作区干净 - src/views/model_list.js — 缓存优先渲染、首屏并行加载、d… | 268 | `647a022d` |
| 2026-10-03 | agent页面模型选择列表模型名称自适应宽度 | agent页面，模型选择列表，模型名称改成自适应宽度 → - 已提交 5f8ceda：fix(agent): 模型下拉宽度自适应，长模型名不再折行，工作区干净 - src/views/agent/template.js — 模型下拉宽度按最长模型名… | 53 | `df66ebf5` |
| 2026-09-30 | 结合日志排查agent页面聊天容器滚动条偶发无法滚动问题 | 结合日志检查下为什么偶发agent页面聊天容器内的滚动条会滚不动 → 根据代码分析，偶发滚动条滚不动可能有以下几个原因： ## 1. 拖拽选择保护机制（最可能） src/views/agent/render.js:41-46 的 beginSelectGuar… | 39 | `405f3059` |
| 2026-09-26 | 为什么模型底部多显示deepseekv4flashvisionexp | Agent页面聊天框为什么我选择的deepseek-v4.1-flash 底部显示deepseek-v4.1-flash·deepseekv4flashvisionexp ，deepseekv4flashvisionex… → 已加（桌面端，pnpm typecheck 通过）： - 新增 removeRecentModelsByProvider()（src/views/agent/settings_dialog.… | 209 | `9be7ba59` |
| 2026-09-22 | 模型启动失败无提示优化建议 | 首页模型启动失败没有提示，如果llamacpp启动异常给出友好的提示 ”请到设置检查推理引擎“ → VC++ 检测确实存在，且与启动预检同源，只是我原来把「二次检测」放在决策首位，会出现两边结论打架时选错分支。已改为后端报错文本优先。 检测链路（现已确认一致） - src-tauri/sr… | 91 | `ce1e7344` |
| 2026-09-20 | 结合日志排查Agent页面偶发返回首页原因 | Agent页面工作过程，偶发返回到首页，结合日志检查下原因 → - 已提交 667c4f3：fix(agent): 修复 Agent 运行中偶发跳回首页，工作区干净 - src/index.html — 路由器新增 busy 拦截（浏览器级导航清空 ha… | 230 | `8ee82635` |
| 2026-09-18 | 本地模型未启动时进入Agent页取消弹窗 | 没有启动本地模型，进入Agent页面取消弹窗提示 → 已提交 bcc6197： - src/index.html — Agent 入口移除未启动模型的确认弹窗与 showShellConfirm 辅助函数，直接跳转 - src/i18n.js… | 35 | `7ffb0518` |
| 2026-09-18 | 工作中对话记录列表临时出现记录后自动消失的原因排查 | 为什么在工作中对话记录列表会临时出现对话记录，等对话完成会自动消失，找出原因 → ## 可行性重评估：内联嵌套（方案 B）——可行，中等复杂度，有一处必须处理的现有渲染冲突 ### 有利条件（方案 B 的支撑点） 1. 数据零缺口、服务端零改动： - 子会话 ID 可从工… | 184 | `67b87cc1` |
| 2026-09-18 | 排查Agent页面聊天窗口鼠标选字偶发卡死原因 | 检查下为什么Agent页面聊天记录窗口，用鼠标选择文字（点住鼠标左键选择多个文字），偶发会出现卡死现象 → - 已提交 5cc48ea：fix(agent): 缓解拖拽选择文字时的偶发界面卡死，工作区干净 - src/views/agent/render.js — 新增 beginSelectGu… | 162 | `6223ec43` |
| 2026-09-16 | 仍提示此内容且未作判断 | 还是会提示这个，你没有判断吗？ → 原因有两处，都在判断环节： 1. 旧检测是 DLL 存在 ｜｜ 注册表 Installed=0x1。只装过 VC++ 2015/2017 的机器同样写 Installed=0x1，但不含 v… | 164 | `a6a0a906` |
| 2026-09-16 | 排查Agent聊天页上滑偶发不显示触底圆圈导航图标 | Agent页面聊天页面，鼠标上滑偶发不会出现这个触底的圆圈导航图标，找下原因 → - 已提交 28d25ce：fix(agent): 修复消息区上滑时「回到底部」圆球偶发不显示，工作区干净 - src/views/agent/ui.js — 圆球显隐去掉「消息区自身无溢出… | 169 | `73eea23f` |
| 2026-09-16 | 合并对话记录并添加一键清除按钮 | 不区分当前对话和全部对话，就分一栏对话记录，然后增加一个一键清除所有对话的按钮 → 审核完成（桌面端），pnpm typecheck 通过。逐项核对结果： 发现并已修的问题 1. clearAllInFlight 原先声明在使用点之后（靠 var 提升才能跑）→ 移到文件头… | 168 | `9e465443` |
| 2026-09-13 | 无打包前端高效渲染与优化优先级建议 | 针对无打包前端模式，高效的渲染方式，并给出优化优先级建议 → - 已提交 16dc562：perf(agent): 优化长会话流式渲染性能，降低主线程开销，工作区干净 - src/views/agent/render.js — rAF 渲染调度器、流式… | 284 | `b945602e` |
| 2026-09-12 | Agent页面工作目录下拉框左侧添加工作目录文字 | Agent 页面，工作目录下拉框，左边加个”工作目录“个字 → - 已提交 a835a7e：feat(agent): 工作区选择器移至侧栏头部并新增「工作目录」标签，工作区干净 - src/views/agent/template.js — 选择器迁到侧… | 45 | `d6e7958f` |
| 2026-09-12 | sendMessage 反复 isSending=false convId=null 原因及解决 | 1789189078888 12:57:58.888 UI: ［SEND］［debug］ sendMessage: isSending=false convId=null activeRun=null queuedRun… → - 已提交 b478a47：feat(agent): 配置文件自动备份与损坏恢复机制，工作区干净（仅剩此前就存在的 template.js 改动未提交） - src-tauri/src/pa… | 281 | `dd604e53` |
| 2026-09-12 | 首次安装进入Agent页面的默认工作目录与初始化流程 | 首次安装进入Agent页面，默认的工作目录是什么？有没有自动初始化流程？ → 默认工作目录（首次进 Agent 页由 get_agent_workdir → ensure_default_workdir 幂等生成并写入 config.json，agent.rs:128… | 53 | `96d76ffc` |
| 2026-09-12 | Agent页面工作目录移至新建会话按钮上方 | Agent页面，工作目录移动到新建会话按钮上面 → 已改：.msg-round 移除了 direction: rtl（该技巧把轮容器滚动条强制到了左侧），现在滚动条回到容器右侧默认位置。typecheck 通过。 | 49 | `06b8bb2f` |
| 2026-09-07 | 简化工具调用状态更新 | 如图，2个本轮执行完成可以取消不显示了，其实只需要更新 write(已完成) ，bash(已完成) 工具调用状态就可以了 → 完成（桌面端）。在 buildRoundNode 中为每个轮容器挂了 contextmenu 监听（render.js:354-361）： - 右键目标为轮容器自身或 .msg-round-… | 67 | `cbab83f7` |
| 2026-09-06 | Agent聊天页每轮对话独立容器方案 | Agent页面聊天页面优化下，把同一轮对话（比如用户发送一次提示词到LLM完成整个任务的过程叫同一轮）包在一个容器内，容器高度刚好覆盖一个屏幕就行，以此类推每轮对话独立一个容器，你给个实施方案给我审核 → 完成。 ## 根因 每轮容器自己 overflow-y: auto 是独立的第二个滚动容器。原 scroll/mouseenter/按钮可见性/按钮点击 只看 isMsgAreaAtBott… | 453 | `caaab9a7` |
| 2026-08-31 | 全局页面loading过渡效果 | 所有页面过渡增加一个全局loading过渡效果 → 核对完成。第三方复核结论：二审的正确性成立，但影响面表述略有夸大。 二审抓到的 core fact 核实无误 - src/views/model_list.js:442 的 #delete-… | 93 | `be9af89a` |
| 2026-08-30 | 首次进入Agent页面默认目录是否执行init初始化？ | 查询代码，首次进入Agent页面，默认目录有没有执行init初始化操作？ → "Agent 错误: failed to get session: sql: no rows in result set" = 发送消息时，该会话 ID 在服务端 SQLite 里已经不存在… | 62 | `ec6bad1b` |
| 2026-08-29 | 隐藏Agent页面ghost模型 | 如图，Agent页面，模型列表里面的ghost模型隐藏掉 → 已在 src/views/agent/model.js:174-181 加 HIDDEN_BUILTIN_MODELS 黑名单 + isHiddenBuiltinModel(id, name… | 40 | `891f7579` |
| 2026-08-29 | Agent页面模型列表显示ghost问题 | 为什么Agent页面 模型列表，ghost又显示出来了？ 找出原因 → ##完整原因分析（结合 adm_api_debug.log + admAgent.log） ###真相：「本轮对话中断: context canceled」只触发了一次 调试日志里一整天的所… | 461 | `bf68608a` |
| 2026-08-29 | Agent页面首次打开加载慢根因分析 | 首次打开Agent页面，加载很久才显示出来，找出加载慢的根因 → ## 审核报告 先审查了提交 9772b9b 的全部改动（4 文件），发现并修复 2 个问题，其余验证通过。 ### 🔴 已修复 1. 旧 init 的 finally 会误清新 init… | 225 | `e2905189` |
| 2026-08-29 | Agent聊天界面右侧悬浮对话列表 | 在Agent页面，聊天界面的右侧增加一个悬浮的当前窗口对话列表，点击后方便快速定位 → 已修正 src/views/agent/session.js:289 updateOutlineFabBadge：现在用与 renderMessageOutline 相同的过滤条件计数（带… | 123 | `3fdf3838` |
| 2026-08-28 | Agent页面滚轮无法上滑翻页原因检测 | Agent页面 正在工作 模型 thinking过程，鼠标滚轮无法上滑翻页，检测下原因 → ## 审核结论 第一次修复（scroll 事件收紧）方向正确但不完整。 复核时发现残留竞态：浏览器对 scroll 事件按帧合并派发，流式渲染可能在同一帧内、事件派发前就把 scrollTo… | 46 | `b28ba8aa` |
| 2026-08-25 | 仅点击隐藏工作目录选择框 | agent页面，选择工作目录， 滑动下鼠标滚轮就自动隐藏了，改成只有鼠标点击其它地方才隐藏，鼠标滚轮不要隐藏 → 好问题，两个原因： 1. admAgent 源码只读约束：lsps.json 在第三方依赖 charmbracelet/x/powernap@v0.1.6 包里（go module cach… | 65 | `1bda27f0` |
| 2026-08-05 | Rust unused import warning in agent_http.rs | agent_http.rs 页面警告 unused import: std::os::windows::process::CommandExt #［warn(unused_imports)］ (part of #［war… → 警告消除。 原因：tokio::process::Command 自带 inherent 方法 creation_flags（tokio 源码 mod.rs:675 内部已用 std::os… | 36 | `943baa10` |
| 2026-08-02 | 何时修改用户配置文件 | 目前是什么时候会修改这个用户配置文件？ → 代码审核结果：通过，无问题。 改动文件与关键位置 - src/index.html:623：已移除 prepare_adm_agent_config 调用 ✓ - src-tauri/src… | 103 | `9dfd4a75` |
| 2026-08-02 | 评估增加英语语言切换功能可行性 | 评估下增加English语言切换功能可行性 → 已移除该提示。改动（src/views/agent/sse.js）： - 删除 detectFakeCompletion() 函数及调用（run_complete 正常收尾路径） - 删除仅… | 483 | `af8efddb` |
| 2026-08-02 | 云端模型管理弹窗代码查找 | 在 F:/trae/adm/src 目录下，找到"云端模型管理"（cloud model management）的添加/修改弹窗代码。搜索关键词：云端模型、添加模型、edit model、add model、provid… → 云端模型管理（添加/修改弹窗）代码位置如下： ## HTML 模板 — F:/trae/adm/src/views/agent/template.js - L1405-1410：设置弹窗内的… | 14 | `c458b01c` |
| 2026-08-01 | 当前会话正在执行中，切到了另一个会话窗口也发送消… | 当前会话正在执行中，切到了另一个会话窗口也发送消息，会出现异常，这种情况你考虑下怎么处理合适。给个方案 → 方案 A + B 已实施，pnpm typecheck 通过。改动 8 个前端文件（src/views/agent/），不涉及 Rust/admAgent。 ## 核心修复 发送/取消按会话… | 169 | `fba0a054` |

> 注：会话 ID 为 UUID 前 8 位；完整 UUID、精确时间、涉及文件见 [index.json](index.json)。
