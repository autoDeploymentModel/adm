# 12 · Git 提交与杂项

> 共 **59** 个会话 · **1,561** 条消息 · 时间范围：2026-08-01 ~ 2026-12-18
> 返回 [历史会话索引](README.md) · 另见 [时间线](00-timeline.md)

纯 Git 提交、目录清理、问候 / 天气 / 测试与空会话。

| 日期 | 会话标题 | 内容摘要 | 消息 | 会话 ID |
| --- | --- | --- | ---: | --- |
| 2026-12-18 | Git commit | git commit → - 已提交 aaf3b26：chore(binaries): 更新 admAgent Windows sidecar 二进制，adm-binaries 工作区已干净 - admAgent_0… | 18 | `be80fe9d` |
| 2026-12-18 | Git Commit | git commit → - 已提交 b33f9e1（adm）：feat(agent): 新增 LSP 开关并降低桌面日志噪音，工作区干净 - src-tauri/src/common/types.rs、pages/… | 34 | `b77618d6` |
| 2026-12-18 | Git Commit | git commit → - 已提交 9e74bae：fix(provider): 统一云端 Provider 键生成规则以与服务端一致，adm-go 工作区干净（adm 与 admAgent 无改动） - adm-… | 20 | `e968e40d` |
| 2026-12-18 | Git commit | git commit → - 已提交 9517c9d：fix(workspace): 修复 Windows 选择中文目录时路径乱码。本次只提交了 adm-go 仓库，adm 和 admAgent 的改动此前已提交；测… | 16 | `043eb067` |
| 2026-12-17 | Git Commit | git commit → - 已提交 b45c62fb：fix(agent): 压缩续跑与 LSP 自动重启稳定性修复，工作区干净 - internal/agent/agent.go、internal/agent/a… | 30 | `8f047cbb` |
| 2026-12-17 | git commit | git commit → - 已提交 8a54582：fix(agent): 修复首访工作区上下文用量恒为 0 / 0 的问题，工作区干净 - src/views/agent/workspace.js — 首次访问的… | 26 | `081a2caa` |
| 2026-12-15 | 新会话 21:08:16 | （无用户消息） | 0 | `2275165e` |
| 2026-12-12 | Git Commit | git commit → - 已提交 admAgent 的 fa30b487：固定 YOLO 权限、空转预算只计空闲、浏览器会话恢复，工作区干净 - 已提交 adm 的 6b11071：推理内容懒渲染、实时思考开关与… | 62 | `d3dad75e` |
| 2026-12-11 | Git commit command | git commit → - 已提交 cd633a78（admAgent）：feat(agent): 复读停轮前先提醒并解释上次停轮原因，工作区干净 - admAgent/internal/agent/agent_l… | 24 | `9c8e3d7f` |
| 2026-12-11 | Git Commit Command | git commit → - 已提交 admAgent 两个提交：931966b5（守卫错误码统一 + 后台等待预算）、80b436ff（提示词瘦身），工作区干净 - internal/agent/* — 后台等待预… | 34 | `7f37c8ec` |
| 2026-12-10 | admAgent git commit | admAgent git commit → - 已提交 97e2abc5：test(agent): 无写守卫时间预算测试改为确定性等待，工作区干净 - internal/agent/loop_guard_loop_test.go —… | 15 | `039d2f43` |
| 2026-12-09 | Git commit all changes in Git program | git commit all git progarm → - 已提交 4 个 commit，三个仓库工作区均干净 - adm a1a1492：移除同目录多会话并行开关 — src/ 设置/发送/提示/i18n 清理，src-tauri/src/co… | 29 | `44ef1183` |
| 2026-12-08 | 新会话 17:45:12 | （无用户消息） | 0 | `5e7b67a6` |
| 2026-12-07 | adm-go Git commit | adm-go git commit → - 已提交 965e5b1：refactor: 将 Go 版数据目录与安装标识独立为 ADM-Go，adm-go 工作区已干净（go build ./... 与 internal/confi… | 24 | `bf2d13b0` |
| 2026-12-06 | Git Commit Command | git commit → - 桌面端 adm 已提交 885d9f0：fix(agent): 消息元信息移到气泡顶部 - src/views/agent/render.js — 元信息构建移到气泡顶部；流式追加 pa… | 29 | `bc7997b0` |
| 2026-12-05 | Git Commit | git commit → - 已提交 02b814ed：fix(agent): 提前识别推理变体复读并记录输出退化事件，工作区干净 - internal/agent/agent_loop_llm.go — 归一化复读… | 52 | `dace79ad` |
| 2026-12-04 | Git Commit Command | git commit → - 已提交 28fec82（adm）：fix: 隐藏 Windows 下配置子进程的控制台窗口，工作区干净 - src-tauri/src/pages/agent.rs — 配置迁移与配置… | 43 | `4a21eede` |
| 2026-12-04 | Git commit | git commit → - 已提交 0e73221：feat(agent): 会话正文统一 Markdown 渲染，工作区干净；admAgent/ 仓库无改动，未提交 - src/views/agent/utils… | 16 | `4a655d8c` |
| 2026-12-02 | Git commit request | git commit → - 已提交 314fb88c：feat(agent): 召回索引改为惰性加载并在失败后重试，工作区干净 - internal/context/shared_index.go — 改为首次召回… | 34 | `94adf7f9` |
| 2026-11-28 | adm and admAgent git commit | adm and admAgent git commit → - 已提交 a897994f：feat(log): 服务端日志统一为 JSONL 并支持恢复推断与诊断导出（admAgent，工作区干净） - internal/log/log.go — J… | 58 | `f3656275` |
| 2026-11-27 | Git commit | git commit → - 已提交 b0b96a48：feat(agent): 后台任务等待改为一次长阻塞，减少无效轮询，工作区干净 - internal/agent/tools/job_output.go — 默… | 24 | `07348d50` |
| 2026-11-26 | Git commit | git commit → - 已提交 70cdf4e1：fix(lsp): 修复重启必然失败并遗留孤儿进程，工作区干净（go build ./... 与 go test ./internal/lsp/ 通过） - i… | 39 | `e54b7176` |
| 2026-11-24 | adm and admAgent Git commit | adm and admAgent git commit → ## 结论 对话并非被本机逻辑问题打断，而是上游网关限流：两次运行都以 42908 all upstreams temporarily rate-limited（gateway_error）… | 124 | `03b65e74` |
| 2026-11-23 | 问候 | 你好 → 你好！我是 admAgent，商汤科技开发的日日新融合模态大模型「商量」。有什么可以帮你的吗？ | 2 | `bc8091a7` |
| 2026-11-21 | adm and admAgent Git Commit | adm and admAgent git commit → - 已提交 4c519073（admAgent）：fix(agent): 修正提示词策略与工具门控不一致并补回归测试，工作区干净；go build ./... 与相关单测通过 - inter… | 27 | `e351e819` |
| 2026-11-20 | ADM and ADMAgent Git Commit | adm and admAgent git commit → - 已提交 admAgent/ 的 5c1a1551：feat(server): 会话列表与消息接口支持分页查询，工作区干净 - internal/db/：新增会话列表分页查询与消息的 Li… | 18 | `b3e050c8` |
| 2026-11-20 | 新会话 00:10:57 | （无用户消息） | 0 | `8d469cdc` |
| 2026-11-20 | ADM and amdAgent Git commit | adm and amdAgent git commit → - 已提交 9c2992f（adm）：fix(agent): 已连接的 LSP 不再展示安装按钮，工作区干净 - src/views/agent/tools.js — state=1/2 时… | 19 | `8526d1fe` |
| 2026-11-19 | AMD and admAgent Git Commit | amd and admAgent git commit → - 已提交 b3748328（admAgent）：feat(agent): 同步骤只读工具调用分段并行执行，工作区干净 - internal/agent/agent_loop_llm.go… | 23 | `04f3d384` |
| 2026-11-19 | Git commit for adm and admAgent | adm and admAgent git commit → - 已提交 admAgent → 2e67ecec：fix(lsp): 安装任务脱离请求上下文并支持镜像回退重试，工作区干净 - internal/lsp/managed/install.g… | 19 | `35834e63` |
| 2026-11-19 | adm and admAgent Git Commit | adm and admAgent git commit → - 已提交 c4520f07（admAgent）：feat(lsp): 新增托管 LSP 安装、修复与运行时托管，工作区干净 - internal/lsp/managed/ — 新增嵌入目录… | 58 | `6249da1a` |
| 2026-11-19 | adm and admAgent git commit | adm and admAgent git commit → - 已提交 9474f2b8：feat(tools): 展示型参数回落并写入枚举 schema，编辑空操作单独措辞，admAgent 工作区干净 - internal/agent/tools… | 27 | `049bf5c6` |
| 2026-11-18 | Git commit | git commit → - 已提交 f1e423b1：fix(tools): 写工具未读拒绝单独措辞且不计入失败熔断，admAgent 工作区干净 - internal/agent/loop_detection.g… | 28 | `53b36a6e` |
| 2026-11-17 | c 目录的作用及是否可删除 | c 目录是干嘛的，没用就删掉 → c/ 是空目录树（c/Users/admin/AppData/Local/Temp/dbcopy，无任何文件，也没被 git 跟踪），疑似某次 Windows 路径拼接多出根盘符产生的残留。… | 6 | `abf46b8d` |
| 2026-11-15 | Git commit | git commit → - 已提交 178c005：feat(agent): 推理强度选择器移到工具栏模型选择右侧，工作区干净 - src/views/agent/reasoning.js — 新增：工具栏推理强度… | 22 | `00938ee1` |
| 2026-11-10 | admAgent\tmp 文件夹的作用及能否删除 | admAgent\tmp 这个文件夹干嘛用的，没有用的话删掉 → 已删除 admAgent/tmp，它是被 .gitignore 忽略的临时草稿目录，内容如下： - probe_test.go、embed_probe_test.go、head_grader… | 18 | `1877bf6f` |
| 2026-11-09 | Git commit for admAgent | git commit admAgent → - 已在 admAgent 仓库提交 c7220a39：feat(agent): 长回合按需重放任务清单进度，避免攒到最后批量回写，工作区干净 - internal/agent/agent_… | 48 | `e6b15390` |
| 2026-11-06 | Git commit all | git commit all → - 已提交 e8807403：feat(agent): 为固定请求前缀加预算守卫，收窄注入内容，工作区干净（admAgent/tmp/ 为 gitignore 的临时目录，未入库） - in… | 39 | `3e0d4f35` |
| 2026-11-06 | Git commit all changes | git commit all → 工作区已干净，无待提交内容（上次提交 a5178eb 已包含全部改动）。 | 18 | `45dca6d4` |
| 2026-11-06 | Git commit admAgent | git commit admAgent → - 已提交 e0f8e37f，提交位置为 admAgent 子仓库（不是外层 ADM 仓库），工作区干净，TestDiscoverBuiltin 通过。 - internal/skills/… | 32 | `d0dcc832` |
| 2026-11-06 | Git commit command | git commit → 工作区干净，没有可提交的改动（git status --short 与 git diff HEAD 均无输出），最近一次提交是 d0c77fc v0.8.1。 | 8 | `428e900e` |
| 2026-10-22 | 你好你是谁 | 你好，你是谁 → 我是 admAgent，终端里的 AI 编码助手，也是这个 ADM 仓库的主要开发搭档。 核心能力 - 读写代码、跨文件重构、按约定落地（src/+src-tauri/ 桌面端 vs adm… | 4 | `ccb6e540` |
| 2026-10-15 | Git Commit All（标题生成异常） | git commit all → - 已提交 219620f：feat(agent): 云端模型统一按支持思考写入并在模型下拉加入口，工作区干净（pnpm typecheck 通过） - src/views/agent/mo… | 13 | `67e57ce7` |
| 2026-10-15 | 新会话 19:05:00 | （无用户消息） | 0 | `85ac6151` |
| 2026-10-15 | 新会话 16:18:21 | （无用户消息） | 0 | `1ddc1c9d` |
| 2026-10-13 | Git Commit | git commit → - 已提交 d8155c64：feat(agent): 为同目录多会话并行补齐写冲突防护，工作区干净（go build ./... + internal/agent、internal/age… | 44 | `79d239bf` |
| 2026-09-26 | Simple Arithmetic 1+1=2 | 1+1=2 | 4 | `6651e7b9` |
| 2026-09-26 | Mathematical truth | 1+1=2 | 1 | `5c14f4b5` |
| 2026-09-26 | Contents summary title | 1 → - 已提交 96c8d69：fix(agent): 空输出提示改为区分成因并给出可操作指引，工作区干净 - src/views/agent/sse.js — 新增 emptyOutputHi… | 131 | `1a7a43cc` |
| 2026-09-26 | 深圳当前天气实况查询 | 深圳当前天气实况：温度、天气、风力、湿度 Web page URL: https://wttr.in/shenzhen?format=j1 ＜webpage_content＞ { "current_condition":… → # 深圳当前天气实况 ＞ 数据来源：wttr.in（World Weather Online），观测时间 23:52（UTC），最近观测点：Ma Tso Lung（马料水，深港边境，22.5… | 5 | `408c42e8` |
| 2026-09-26 | 深圳今日天气及未来7天预报 | 深圳今天的天气实况和未来几天预报：温度、天气状况、风力、湿度 Web page URL: https://www.weather.com.cn/weather/101280601.shtml ＜webpage_conte… → ## 深圳天气（数据更新时间：2026-09-26 07:30，中国天气网） ### 今日实况/预报（9月26日） - 天气状况：多云（白天多云，夜间多云）；蓝天预报为「天空淡蓝」 - 温度… | 4 | `408c42e8` |
| 2026-09-17 | Git Commit | git commit → git log（HEAD）本身没有重复 —— 重复项来自 admAgent 的撤销快照引用，只有 --all/GUI 才会显示： - refs/admAgent/undo/＜session＞… | 92 | `1f38b5d4` |
| 2026-09-15 | Git Commit Command | git commit → - 已提交 251ae20：feat(agent): 支持 PDF 附件分批转图片自动发送，工作区干净（typecheck 通过） - src/views/agent/pdf.js — 新增… | 31 | `adbde302` |
| 2026-09-07 | 你好啊 | 你好啊 → 我是 admAgent，一个在终端里跑的 AI 编码助手。可以帮你： - 改代码：读/写/编辑文件、重构、加功能、修 bug（会用 LSP 精确定位符号） - 跑命令：Shell 执行、构建… | 4 | `85385763` |
| 2026-09-06 | 提取深圳今天天气信息 | 提取深圳今天的天气信息，包括：当前温度、天气状况（晴/雨/阴等）、最高最低温度、风力风向、湿度、空气质量、出行建议 Web page URL: https://www.weather.com.cn/weather/101… → # 深圳今日天气信息（2026年9月6日） ## 🌡️ 基本天气数据｜ 项目 ｜ 详情 ｜ ｜------｜------｜ ｜ 天气状况 ｜ 小雨 🌧️ ｜ ｜ 当前温度 ｜ 25℃ ｜ ｜… | 6 | `e2cc9293` |
| 2026-08-27 | 请查询深圳市今天的天气实况和未来几天的天气预报，… | 请查询深圳市今天的天气实况和未来几天的天气预报，包括温度、天气状况、风力等信息。 Use the web_search tool to find relevant information. Break down the… → ## 深圳市天气实况与未来预报（2026年8月27日） 数据来源：中国天气网（中国气象局），更新时间：2026-08-27 18:00 --- ### 📍 今日（8月27日，周四）天气实况… | 13 | `d62eb19e` |
| 2026-08-02 | 你好啊 | 你好啊 → 抱歉，多次搜索后无法获取到准确的深圳今日天气数据。建议您通过以下方式查询： 1. 深圳市气象局官网：https://weather.sz.gov.cn/ 2. 中国天气网：https://w… | 18 | `da84133a` |
| 2026-08-02 | 问候 | 你好啊 → 你好！有什么需要帮忙的吗？ | 20 | `86406d69` |
| 2026-08-01 | Untitled Session | 你好 → 这是一个 Windows 资源管理器的截图，显示的是桌面快捷方式： - 此电脑 - Windows Explorer 图标 - 回收站 - 删除文件的回收箱 - icon - 指向 F:\t… | 8 | `7f0e36bd` |

> 注：会话 ID 为 UUID 前 8 位；完整 UUID、精确时间、涉及文件见 [index.json](index.json)。
