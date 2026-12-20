# 04 · LSP / MCP / Skills

> 共 **21** 个会话 · **5,078** 条消息 · 时间范围：2026-08-14 ~ 2026-12-18
> 返回 [历史会话索引](README.md) · 另见 [时间线](00-timeline.md)

LSP 托管运行时与安装/启动/修复、MCP 配置与工具、技能系统（含内置 skill）及相关对比调研。

| 日期 | 会话标题 | 内容摘要 | 消息 | 会话 ID |
| --- | --- | --- | ---: | --- |
| 2026-12-18 | LSP开关对写代码与检索影响的对比测试报告 | 我已经更新最新版本了，你测试下，打开和关闭LSP，对写代码和检索的影响对比，测试完给我一个完整的报告 → # LSP 开关测试报告（写代码 / 检索对比） 测试对象：最新构建 admAgent.exe（build stamp b45c62），通过 admAgent eval 走真实 agent… | 142 | `1f9ff370` |
| 2026-12-18 | 分析本地日志排查问题 | 分析本地日志，找出问题 → 已按保留的服务器集合裁剪完内置 LSP，所有相关测试通过；未提交。 保留与删除范围 - admAgent/internal/lsp/manager.go：bundledLSPAllowlis… | 812 | `f44eba13` |
| 2026-12-18 | 分析本地日志定位问题 | 分析本地日志，找出问题 → 第一、二、三梯队的问题已全部修复，尚未提交改动： admAgent（服务端） - internal/lsp/client.go：Restart 把 URI 转回路径再 OpenFile；Cl… | 354 | `96f94855` |
| 2026-11-26 | LSP启动失败原因 | LSP启动失败原因 → 已修复（admAgent/）： - internal/lsp/client.go：Client 不再保存启动 ctx（New 去掉了 ctx 参数）；Restart 用独立超时（关闭 10s… | 170 | `dc4c0f64` |
| 2026-11-24 | 根据日志分析图片错误原因 | 根据日志分析如图错误原因 → 根因：工作区根目录没有 gopls 的 root marker，gopls 从未被启动过（并非缺少二进制或工具本身有问题）。 证据链： 1. 当前工作区根是 F:\trae\adm（data… | 137 | `f66096ab` |
| 2026-11-20 | 解决LSP安装jsonls修复失败任务中断报错 | LSP点安装报错 ”jsonls 修复失败：操作失败，任务中断“ 解决这个问题 → 有状态，且刚补齐了重绘漏洞。完整状态机： ｜ 阶段 ｜ 按钮态 ｜ ｜ --- ｜ --- ｜ ｜ 点击瞬间 ｜ disabled + 「修复中…」（tools.js:267） ｜ ｜ 安装… | 230 | `43a3cc0e` |
| 2026-11-19 | gopls LSP已启动为何仍可点击安装按钮 | gopls LSP为什么已经启动，还能点击旁边的安装按钮 → 已修复 src/views/agent/tools.js:182-202：新增 running（state=1/2），命中时不仅屏蔽 install_server，guide 也加上 !ru… | 171 | `0e7846c2` |
| 2026-11-19 | 未启动的LSP是否占用上下文 | LSP列表中未启动的，会不会占用上下文 → 不会。未启动的 LSP 不按数量占用上下文，模型甚至看不到这份清单。 具体开销是固定的两部分，和列表里有 5 个还是 50 个 server 无关： - 8 个 LSP 工具 schema：… | 28 | `ec7fbc59` |
| 2026-11-19 | 查看并处理代码审查附件 | （用户发来附件，请查看并处理） → 12 项全部修复，验证通过。 服务端（admAgent/） - internal/lsp/manager.go：managedServers 读写统一走加锁的 isManagedServer… | 235 | `92f54e88` |
| 2026-11-19 | admAgent端LSP状态与修复统一由API提供给桌面端 | doc\admAgent-lsp-managed-runtime-plan.md 修改文档，所有的改动全在admAgent端，LSP状态，修复统一由API对桌面端提供 → 已删除 LSP 自动修复触发： - 移除桌面端自动修复开关、localStorage 逻辑和 ensureAutoFixToggle。 - 移除 options.lsp_auto_repai… | 700 | `1fda209b` |
| 2026-11-19 | pi 与 admAgent 内置 LSP 优缺点对比表 | 分下根目录下面 pi 这个项目的内置lsp，跟admAgent 内置lsp对比优缺点，整理成表格给我 → 结论：砍掉 LSP 不会让 agent“不会写代码”，但会明显降低大型仓库、多文件重构和类型错误修复的效率与正确率。LSP 的收益主要是减少搜索/验证成本、降低改错风险，而不是提供编码能力本… | 375 | `72a84dd8` |
| 2026-11-17 | 结合日志排查失败原因 | 如图，结合日志排查失败原因 → P1/P2/P3 已实现，admAgent/ 内改动如下： - P1：internal/config/config.go 新增 Config.EnabledMCPNames()（过滤 Dis… | 122 | `ca059646` |
| 2026-11-06 | 将git-commit skill集成到admAgent源码作为内置skill | 把git-commit这个skill集成到admAgent源码中，改成内置skill → 已修复（go build ./... + go test ./internal/skills/ 通过）： - internal/skills/builtin/git-commit/SKILL… | 115 | `dfd1d231` |
| 2026-10-31 | 分析MCP for Blender在AMD软件上的安装并制作通用技能 | https://github.com/ahujasid/mcp-for-blender 分析下这个mcp如何安装到 amd软件上，做一个通用的skill技能 → 已换成专用的 blender-mcp 技能（%LOCALAPPDATA%\admAgent\skills\blender-mcp\SKILL.md），删除之前的通用 mcp-install。… | 71 | `9d045510` |
| 2026-10-04 | 分析日志中的潜在 Bug | 分析下日志，看看有什么bug没？ → - 已提交 c9f1c00（主仓库 F:/trae/adm）：fix(agent): 停顿看门狗忽略休眠造成的误报，工作区干净 - src/views/agent.js — 漂移 ＞60s… | 214 | `c6e02af9` |
| 2026-09-14 | 安装并配置 codebook 语言服务器 | 请帮我安装并配置语言服务器「codebook」，让它能正常启动。当前失败原因：LSP server not installed: codebook-lsp。请选择合适的包管理器安装（npm/pip/go/cargo 等）… → 已还原。admAgent.json 现在和本次会话开始时的结构完全一致——lsp 段整个移除（含 codebook/cspell_ls 两个配置条目），其余内容原样，仅保留了会话期间应用自己… | 274 | `1a8a2120` |
| 2026-09-12 | MCP配置文档查看及添加修改按钮实现 | 查看下服务端文档，MCP是如何配置的，在工具 MPC栏增加一个添加MCP的按钮，配置好的MCP点击可以修改 → - 已提交 b2dda40：feat(agent): 工具面板 MCP 栏支持添加与修改 MCP 服务，工作区干净 - src-tauri/src/pages/agent.rs — 新增 l… | 417 | `2c7d3a6c` |
| 2026-09-07 | git-commit skill修改下，每次提交每条记录用markdow… | git-commit skill修改下，每次提交每条记录用markdown列表格式 - → 已更新 SKILL.md 第 6 步：提交概览和每个文件条目统一用 Markdown 无序列表 -，并补充了格式要求说明。 | 6 | `8586d7a7` |
| 2026-09-06 | vision-bridge技能使用时机 | vision-bridge 技能会在什么时候用？ → 图片是一张深色主题的终端/对话界面截图，内容包含： - 顶部英文文本（斜体）：关于 vision-bridge 技能的说明（"The user is asking about when th… | 6 | `0bc7ba05` |
| 2026-08-29 | Agent页面新增技能列表与调用 | 在Agent页面，模型列表旁边增加一个技能列表（只显示用户技能，包括全局和项目，默认全部），用户选择指定技能后，要主动调用该技能 → 修复完成，pnpm typecheck ✓。 ### 根因（终于定位到了） 不是路径问题，是前端过滤逻辑与服务端实际行为不符： 1. admAgent 的 Skill.UserInvocab… | 270 | `189df1f5` |
| 2026-08-14 | 日志分析发现LSP事件广播风暴及技能重扫 | 其它大模型分析日志发现 lsp_event 广播风暴 + 连带触发 skills 重扫（性能问题，最值得查） 全天 lsp_event 3397 条、Skills: list_installed_skills 1442… → 两个仓库均已提交，工作区干净： adm 仓库 054f885（7 个文件）： - src/views/agent/sse.js — loadTools 节流（1s + 尾随执行）、忽略 di… | 229 | `78024f67` |

> 注：会话 ID 为 UUID 前 8 位；完整 UUID、精确时间、涉及文件见 [index.json](index.json)。
