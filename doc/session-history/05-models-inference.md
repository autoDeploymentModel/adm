# 05 · 模型管理与推理引擎

> 共 **44** 个会话 · **6,390** 条消息 · 时间范围：2026-08-02 ~ 2026-12-07
> 返回 [历史会话索引](README.md) · 另见 [时间线](00-timeline.md)

llama.cpp 版本/下载/启动/参数、模型列表与云端模型配置、Docker 模型镜像（Qwen-Image 等）、显存/GPU/代理、本地模型与音视频模型调研。

| 日期 | 会话标题 | 内容摘要 | 消息 | 会话 ID |
| --- | --- | --- | ---: | --- |
| 2026-12-07 | adm-go llamacpp更新判断仅截取版本号1.0.6 | adm-go llamacpp更新判断字符串不对，只截取版本号 1.0.6进行判断 → 已加上： - 根 README.md「联系方式」新增 ADM-Go 下载 链接：https://github.com/autoDeploymentModel/adm-go/releases… | 396 | `4c38c5a1` |
| 2026-12-06 | adm-go 显存识别错误 | adm-go 显卡显存识别错误 → - 已提交 9384f02：fix: 修复 Windows 显卡显存识别与检查更新闪窗，本次任务相关文件已全部入库 - internal/platform/platform.go — 显卡枚… | 107 | `6dfedd61` |
| 2026-12-06 | adm-go llama.cpp 下载失败问题 | adm-go llama.cpp下载失败 → ## 代码评审 范围: adm-go 未提交改动（HEAD 8922d69 之后；根仓库无本次相关改动） 清单: 4 个文件（4 已审） 发现: 0 项 逐文件核查结论： - .github… | 291 | `e7e2eee8` |
| 2026-11-22 | agent页面adm-models模型上下文显示异常排查修复 | agent页面 选择adm-models模型上下文显示异常，找出原因并修复 → - 已提交 c9ec003：fix(agent): 修复选择内置 adm-models 后上下文窗口显示异常，工作区仅剩不相关的 src-tauri/tauri.conf.json（版本号… | 179 | `61379cfb` |
| 2026-11-10 | 查找首页模型列表加载逻辑与缓存实现 | 在 F:/trae/adm 项目中，查找首页（模型列表页面）的模型列表数据加载逻辑。我需要知道： 1. 模型列表在哪里渲染（src/views/ 下的哪个文件、哪个函数） 2. 模型列表数据从哪个接口/命令获取（Taur… → ## 1. 渲染位置 F:/trae/adm/src/views/model_list.js（路由 #/list，见 F:/trae/adm/src/index.html:1182） - r… | 36 | `febe6cc8` |
| 2026-11-10 | 首页模型列表本地缓存及远程更新刷新机制 | 首页模型列表增加一个本地缓存机制，如果发现远程有更新在刷新本地缓存模型列表 → - 已提交 75f354b：feat(model-list): 首页模型列表增加本地缓存与冷启动秒开，工作区干净 - src-tauri/src/pages/model_list.rs —… | 170 | `84041a46` |
| 2026-11-10 | model_list.json 中 model_type 字段类型有哪些 | 目前 doc\model_list.json model_type 字段有哪几种类型 → - 已提交 411cf93：feat(model-list): 支持 docker 部署的文本生成语音模型，工作区干净 - src/views/model_list.js — 新增「文字生成… | 236 | `607cfb7a` |
| 2026-11-06 | 软件开发中采样温度设置建议 | 软件开发，采样温度设置多少合适？ → 软件开发（编码、改 bug、重构、写测试）建议 0.2～0.3： - 0.0–0.2：代码生成、补丁编辑、格式化、按规范重命名——要最高确定性，且各次结果可复现 - 0.2–0.4：通用 a… | 5 | `a74a72af` |
| 2026-11-04 | 查看日志排查 agent 报错原因 | 结合日志查看，agent 为什么报错了 → 结论：不是 agent 逻辑出错，是模型请求在代理层断了（网络/代理问题）。 日志证据（%LOCALAPPDATA%\admAgent\cache\admAgent.log，会话 bb805… | 15 | `0fbcda15` |
| 2026-10-20 | 云端模型支持通过接口获取模型ID列表 | agent页面-＞设置-＞添加云端模型，把模型ID放到KEY后面，然后做一个功能，可以通过openai通用模型获取接口，例如 https://opencode.ai/zen/go/v1/models 获取模型ID列表（有… → - 已提交 b275bcb：feat(agent): 云端模型弹窗支持从 /models 下拉选择模型ID并在提交前校验，工作区干净 - src-tauri/src/pages/agent.… | 184 | `c5c58d86` |
| 2026-10-17 | 用户遇到问题时提供AI可解决的提示词而非仅报错 | 如图，用户遇到这种情况，你要给出AI能够解决的提示词，而不是单纯的给出错误 → - 已提交 f8fd11d：feat(model-list): 图片模型不可用时给出可交给 AI 的修复提示词，工作区干净 - src/views/model_list.js — 新增 do… | 156 | `f036ac72` |
| 2026-10-12 | Agent页面多模态模型列表重复问题排查 | agent页面设置，多模态模型列表里面有 adm-models和admlmage-model(内置·自动轮询) ，这两个重复了，检查下原因 → - 已提交 42dfb9d：fix(agent): 修复多模态模型下拉出现重复的内置项，工作区干净 - src/views/agent/settings_dialog.js — 首项/去重改… | 113 | `1eed54c5` |
| 2026-10-11 | 模型启动参数增加温度参数设置 | 在设置 模型启动参数 里面增加一个温度参数设置 → - 已提交 46a7574：feat(settings): 模型启动参数新增采样温度设置，工作区干净 - src-tauri/src/common/types.rs — LaunchPara… | 131 | `80b60eea` |
| 2026-10-01 | 模型不存在错误日志分析 | 1790817545659 09:19:05.659 Proxy: 同步代理配置 enabled=false url= 1790817545662 09:19:05.662 UI: ［MODEL］［info］ switc… → 原因：云端模型的「模型ID」写错了，上游网关直接回了 404，不是 ADM/admAgent 的 bug。 证据链： - 09:19:05 切换记录 POST /config/model 的… | 96 | `6bbfa1b9` |
| 2026-09-30 | LTX-2.3 checkpoints VRAM and audio sync | What is LTX-2.3, which checkpoints exist (distilled, dev), VRAM requirements, and does it generate synchronize… → ## What is LTX‑2.3 LTX‑2.3 is Lightricks' latest evolution of their open‑source audio‑video gen… | 16 | `62806d86` |
| 2026-09-30 | LTX Variants, GPU Requirements, and Audio-Video | What are the system/VRAM requirements, model variants (sizes, distilled, GGUF/quantized), and any mention of R… → ## Summary ### 1) System / VRAM requirements On the LTX-Video page itself (the 0.9.x line): the… | 20 | `62806d86` |
| 2026-09-30 | 适合当前配置的本地音视频生成模型推荐 | 推荐几个我当前配置能跑的视频生成本地模型，也能跟音频一起生成的 → ## 你的配置 RTX 2080 Ti 11GB（Turing，sm_75，无 bf16/FP8 张量核）、64GB 内存、5600X、F 盘 2.3TB 空闲。 结论：能跑带音频的视频生成… | 27 | `57b40474` |
| 2026-09-30 | LTX-2.3模型架构与本地推理解析 | LTX-2 / LTX-2.3 是什么模型？架构（DiT? diffusion transformer）、参数规模、支持哪些输出（视频/图像/音频）、如何本地推理（ComfyUI 支持？diffusers 支持？llam… → # LTX-2 / LTX-2.3 概览 ## 是什么 / 架构 - LTX-2（Lightricks，论文 arXiv:2601.03233《LTX-2: Efficient Joint… | 50 | `ef3f22fa` |
| 2026-09-30 | LTX-2.3 GGUF 模型架构与部署指南 | 这个模型是什么？架构、参数量、GGUF 量化版本列表、文件列表与大小、推荐的推理工具（llama.cpp? diffusers? ComfyUI?）、是否官方提供 docker 镜像或使用说明。请尽量完整列出 READM… → # unsloth/LTX-2.3-GGUF 模型分析 ## 1. 这是什么模型 - 名称：unsloth/LTX-2.3-GGUF（Unsloth 官方量化版） - 基座模型：［Light… | 5 | `ef3f22fa` |
| 2026-09-30 | LTX-2.3-GGUF模型部署与Docker镜像制作 | https://huggingface.co/unsloth/LTX-2.3-GGUF 这个模型如何部署？可以制作成docker images吗？ → ## 这是什么 unsloth/LTX-2.3-GGUF = Lightricks LTX-2.3（22B，DiT，音视频联合生成）的 Unsloth 量化版。GGUF 只能走 ComfyU… | 5 | `b8592abf` |
| 2026-09-27 | Docker安装失败时提示用户手动安装 | docker安装失败要有明确提示，让用户手动安装 → - 已提交 6228164：fix(docker): Docker 安装失败时明确提示手动安装，工作区干净 - src-tauri/src/pages/docker_model.rs — 4… | 83 | `b6238ed8` |
| 2026-09-25 | llama.cpp server reasoning_effort field handling | In llama.cpp (ggml-org/llama.cpp), the llama-server OpenAI-compatible /v1/chat/completions endpoint accepts a… → ## Answer Short version: In current llama.cpp (ggml-org/llama.cpp master), reasoning_effort is… | 77 | `2522bb73` |
| 2026-09-25 | 排查 NeoHorse-Jev-4B 模型启动失败 | 1790298915765 09:15:15.765 Model: 启动模型 model_id=NeoHorse-Jev port=1011 full_command=\\?\C:\Users\admin\AppData… → - 根因：该 GGUF 不是普通聊天模型。元数据明确写着：NeoHorse decision runtime; not a generative chat checkpoint。 - 标准… | 41 | `e7040d16` |
| 2026-09-22 | 分析Agent页面点击发送后偶发中断的原因 | 结合日志分析，Agent页面点击发送后，为什么会偶发出现中断的情况，找出原因 → ## 结论 不是前端/UI 问题，是 admAgent 的 adm-models 后端池随机挑到了不可用的上游：池里 6 个后端有 2～3 个是 OpenCode Zen 的 *-free… | 99 | `456c4029` |
| 2026-09-22 | llamacpp 删除按钮改为重新安装并复用升级逻辑 | llamacpp版本号，旁边的删除按钮改成"重新安装" ，逻辑是先删除原来的llamacpp文件夹然后重新下载安装包（可以复用升级逻辑，只不过这里不用判断版本号） → - 已提交 1e0a347：feat(model): 支持重新安装 llama.cpp 并在启动失败时给出可操作提示（10 个文件，+279/-15） - src-tauri/src/pag… | 191 | `a6b3be71` |
| 2026-09-22 | 查询llamacpp是否有关闭思考参数并在设置中添加 | 查询llamacpp启动参数有没有关闭思考选项，如果有在设置里面加上 → - 已提交 373732f：feat(settings): 新增模型思考模式开关，doc/model_list.json 改动与本任务无关未提交 - src-tauri/src/common… | 60 | `333d6ecc` |
| 2026-09-22 | qwen-image-2.1 关闭后 docker ps -a 仍有残留应直接清除 | qwen-image-2.1 关闭后，dockers ps -a 还有遗留，应该直接清除掉 → 这行代码本身没问题，是 rust-analyzer 索引过期（IDE 里的 RA 实例），不需要改代码。 验证（rustc 侧已确认可解析） - src-tauri/src/common/u… | 430 | `a79e730c` |
| 2026-09-22 | qwen-image-2.1仅支持Windows NVIDIA显卡，其他平台是否已判断 | 目前qwen-image-2.1仅支持window平台 nvidia 显卡，其它平台不能用，这个做判断了没 → 审阅完成，cargo check / cargo clippy / pnpm typecheck 全绿（clippy 剩 7 条警告全部在未改动的既有代码：platform.rs、index… | 195 | `7dba0977` |
| 2026-09-21 | qwen-image-2.1 Docker镜像构建流程 | 给我列出目前 qwen-image-2.1 构建docker镜像的流程 → ## 报错原因 你是在 WSL2 的 Ubuntu 发行版里执行的（不是 Git Bash）。该发行版没开 interop，而 Docker Desktop 往 WSL 里注入的凭证助手是… | 362 | `c4afb5d6` |
| 2026-09-21 | Docker Desktop installer download URLs and flags | Find the official direct download URLs (desktop.docker.com links) for the latest STABLE Docker Desktop install… → I have everything needed. Here is the complete answer based on the official Docker docs (confir… | 15 | `7c093af9` |
| 2026-09-21 | 删除 z-image-turbo 及相关页面与SD推理引擎 | 删掉 z-image-turbo 和对应的页面，包括sd推理引擎 → ## 审核结果：通过（附功能冒烟测试） 变更集：src/views/model_list.js（+71/-79）、src/i18n.js、src/index.html、src/types.d… | 290 | `87ac6adb` |
| 2026-09-21 | Qwen-Image ComfyUI-GGUF 打包 Docker 镜像与 Dockerfile | https://huggingface.co/abenzerps/Qwen-Image-2.1-Uncensored-GGUF 分析这个链接把 ComfyUI and ComfyUI-GGUF 和 diffusion_m… → 本地缓存准备脚本已就绪并验证。现在处理你说的"copy 到镜像 /root 下、启动直接用"——先跑下载分支实测，同时把 /root 入口加进镜像： | 864 | `1a548eb3` |
| 2026-09-21 | Qwen-Image-2.1 Repository Overview | What is Qwen-Image-2.1 repository about? List its models, requirements, installation steps, hardware requireme… → ## What the Repository Is About Qwen-Image-2.1 (QwenLM/Qwen-Image-2.1) is the official repo for… | 7 | `6c65f507` |
| 2026-09-08 | 服务器与本地llama.cpp版本不一致排查 | 检查下 llama.cpp版本，服务器上明明是v1.0.6，怎么下载到本地还是没有更新 → - 已提交 7ee38ea：fix: 更新弹窗配色改用主题变量，适配深浅主题切换，工作区干净 - src/index.html — 更新弹窗背景/文字/阴影改用主题变量，跟随深浅主题 仍处于… | 65 | `2fcf297a` |
| 2026-09-08 | llama.cpp Fails to Load Spark-X2.5-4B GGUF Model | ./llama-server.exe -m ..\models\Spark-X2.5-4B\Spark-X2.5-4B.gguf 0.00.095.992 I cmn common_param: common_param… → 测试结果：当前这份 llamacpp 不支持 Spark-X2.5-4B。 ｜ 项目 ｜ 结果 ｜ ｜---｜---｜ ｜ llama-server 版本 ｜ 1.0.4（build 1,… | 45 | `5b500f31` |
| 2026-08-31 | 内置模型半天无响应查日志 | 查看日志，为什么，内置的2个模型半天没响应 → 排查完成。日志 + 实测指向后端池问题，不是客户端/代理问题： ## 结论 两个"内置模型"（admAgent provider 的 deepseek-v4-flash / admImage… | 73 | `f79a2856` |
| 2026-08-30 | 模型下载后仍显示下载按钮 | 如图，已经下载完模型了，还有下载按钮 → ## 复核结论：4 个改动全部正确，无新增问题 逐项复核： ### internal/agent/agent.go - IsSessionGoneErr：注释清晰、与 shell/persi… | 261 | `5be29e29` |
| 2026-08-28 | llama.cpp多卡模式支持查询 | 查看下llama.cpp支持多卡模式不？ → 先看被破坏的 admAgent.json 与 .bak 的实际内容（先只读，不改）： | 370 | `233a1d69` |
| 2026-08-25 | 实时显示下载速度的模型按钮 | 点击下载模型，要能显示实时下载速度 比如 1MB/s 不到1MB，就显示100KB/s → 已取消（桌面端，typecheck 通过）。改动： - agent.js — 删除 mouseleave 事件及 1s 恢复定时器；同步清理 mouseenter/scroll 事件/悬浮按… | 130 | `c7ae76d8` |
| 2026-08-25 | Agent 端点不存在错误 | Agent 错误: {"error":{"param":null,"type":"not_found_error","message":"Error from provider (Console Go): Upstrea… → 你好！有什么可以帮你的？ | 32 | `e8fb8771` |
| 2026-08-25 | 查看开启代理后的整个逻辑 | 你查看下目前设置开启代理后的整个逻辑 → 已更新 AGENTS.md，在「关键注意事项」新增「网络代理链路」条目（AGENTS.md:78）： | 40 | `c643d0b1` |
| 2026-08-24 | Windows系统llamacpp版本号无法检测的原因分析 | windows系统有些用户开发软件，无法检测到llamacpp版本号，找出原因 → 已提交 de45ea1（修复 Windows 部分用户无法检测 llamacpp 版本号），工作区干净： - src-tauri/src/pages/settings.rs — 给 get_… | 95 | `d84c2e01` |
| 2026-08-17 | 为什么模型下载后无法启动 | 分下日志，为什么模型下载完无法启动 → Let me check the frontend model_list.js to see how start_model is invoked: | 148 | `2f618b8f` |
| 2026-08-02 | 查看本地日志与轮询情况 | 查看下本地日志，远程模型轮询的情况 → 完成。改动如下： coordinator.go： 1. newLLMClient（原 731-739）：签名改为 (*llm.Client, error)，删除了 baseURL = "ht… | 179 | `1c875e8a` |

> 注：会话 ID 为 UUID 前 8 位；完整 UUID、精确时间、涉及文件见 [index.json](index.json)。
