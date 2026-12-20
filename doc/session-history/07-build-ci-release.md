# 07 · 构建、CI 与发布

> 共 **35** 个会话 · **2,575** 条消息 · 时间范围：2026-07-25 ~ 2026-12-12
> 返回 [历史会话索引](README.md) · 另见 [时间线](00-timeline.md)

Tauri/Wails 打包、GitHub Actions、adm-binaries、版本标签与 Release、仓库体积/密钥清理与 Git 推送。

| 日期 | 会话标题 | 内容摘要 | 消息 | 会话 ID |
| --- | --- | --- | ---: | --- |
| 2026-12-12 | adm-go CI tar 解压 Windows 路径报错 | adm-go ci报错 Run node scripts/prepare-agent-binary.mjs tar: Cannot connect to D: resolve failed node:internal/e… → - 已提交 39ed19c（adm）：fix(build): Windows 解压 sidecar 归档改用系统 bsdtar，工作区干净 - scripts/prepare-agent-b… | 63 | `3596d1b0` |
| 2026-12-10 | Wails3 packaging error admAgent.exe not found | wails3 package Wails v3.1.0 › Package task: ［windows:common:prepare:agent］ node scripts/prepare-agent-binary.m… → 已修复并重新打包成功。 - 根因：adm-go/scripts/prepare-agent-binary.mjs 用 powershell Expand-Archive 解 zip，但 PS… | 42 | `24388f46` |
| 2026-12-10 | adm-go本地打包admAgent未更新原因 | adm-go 本地打包为什么 admAgent 没有更新 → 原因：adm-go 只有顶层 build 任务会执行 common:prepare:agent（adm-go/Taskfile.yml:18），而 package 走的是平台任务链 wind… | 62 | `92bb05b6` |
| 2026-12-09 | GitHub Actions 等待 macos-15 运行器卡住原因 | Evaluating build.if Evaluating: success() Result: true Requested labels: macos-15 Job defined at: autoDeployme… → 仍是 GitHub 侧问题，这次证据更直接：macOS job 甚至被分配过 runner 又被收回（你日志里的 1000001042 分配后又回到 Waiting），属于 macOS 托管… | 38 | `17c9a38e` |
| 2026-12-09 | adm-go 仅改 version.go 版本号后 CI 是否按该版本 | adm-go 如果我只改 version.go 版本号，就提交ci 其它配置没改 是按照 version.go 文件里面版本号吗？ → - 已提交 0f73740：chore: CI 仅在推送 v* tag 时触发，工作区干净 - .github/workflows/build.yml — 移除 main 分支与手动触发，仅… | 94 | `f58e8444` |
| 2026-12-07 | adm-go 本地打包 admAgent 未使用最新版本 | adm-go 本地打包 admAgent 怎么没有用本地最新版本 → - 已提交 81419c2：fix: 修复本地打包未使用最新 admAgent 版本，adm-go 工作区干净 - scripts/prepare-agent-binary.mjs — si… | 56 | `72bce5c1` |
| 2026-12-07 | 修改ADM和admAgent CI提交更新内容范围 | ADM 和 admAgent 的 ci 提交的更新内容改成上个version版本到当前版本更新的所有内容 → - 已提交 0b19740：ci: 发布更新内容改为上个版本到当前版本的全部提交（adm），工作区干净 - adm/.github/workflows/build.yml — Release… | 90 | `7078fcb0` |
| 2026-12-07 | adm-go wails v3 打包是否需要 CGO | adm-go wails v3 打包需要cgo吗？ → 不强制，取决于平台和构建标签。adm-go 的 Taskfile 已经按平台配置好： - Windows：不需要 cgo。默认 CGO_ENABLED=0，直接纯 Go 编译/交叉编译（bu… | 16 | `186d5ee4` |
| 2026-12-06 | 统一 adm-go 安装包命名并标注平台架构 | adm-go ci macos和linux deb 没有显示平台架构 统一命名 adm-go-{版本号}-{平台架构}.后缀 → - 已提交 17f9eaa：ci: 升级 Go 环境搭建 action 至 v6，工作区干净 - .github/workflows/build.yml — actions/setup-go… | 75 | `c3271c9f` |
| 2026-12-06 | 修复 adm-go CI 缺少 GTK4 与 WebKitGTK 依赖问题 | 修复 adm-go ci 问题 go: downloading github.com/gorilla/css v1.0.1 github.com/wailsapp/wails/v3/internal/operatings… → actions/setup-go 已从 v5 升到 v6（adm-go/.github/workflows/build.yml:160），该版本原生使用 Node 24，警告消除；YAML… | 89 | `42b15016` |
| 2026-12-02 | Analyze GitHub Releases for v0.8.7 Details | List each release in this JSON with: tag_name, draft, prerelease, published_at, and the asset names with sizes… → ## Releases in the JSON (5 total, all draft: false, all prerelease: false) ### v0.8.6 — name "A… | 17 | `0d006b10` |
| 2026-12-02 | Analyze GitHub Actions runs and job details | List the 6 newest runs (run_number, id, head_sha, event, status, conclusion, created_at, updated_at, run_attem… → ## 6 newest runs (/repos/autoDeploymentModel/adm/actions/runs?per_page=6) All 6 are workflow "B… | 23 | `f60a8d91` |
| 2026-12-02 | Actions jobs and steps with macOS highlights | This is a jobs payload for one workflow run. For each job report: name, runner_name, runner_group_name, status… → ## Workflow Run Context Run #100 — "Build and Release" (.github/workflows/build.yml), branch v0… | 11 | `3f0daba2` |
| 2026-12-02 | Extract latest 5 GitHub Actions run failures | Report the newest 5 runs in this JSON: run_number, id, event, head_branch, head_sha, conclusion, status, creat… → ## Newest 5 workflow runs (autoDeploymentModel/adm, workflow "Build and Release", path .github/… | 10 | `21db54de` |
| 2026-12-02 | Analyze newest GitHub workflow runs and jobs | Report the newest 5 workflow runs (run_number/id, created_at, head_branch, head_sha, conclusion, run_attempt)… → ## Newest 5 workflow runs (workflow: "Build and Release", .github/workflows/build.yml) ｜ run_nu… | 16 | `c3807973` |
| 2026-12-02 | Recent GitHub Actions workflow runs table | List the most recent 15 workflow runs (run_number, created_at, head_branch, event, conclusion, run_attempt). T… → ## Workflow: "Build and Release" (ID 282243906) — 15 most recent runs total_count: 75 · source… | 19 | `eeb57f0d` |
| 2026-12-02 | GitHub Actions workflow run job and step details | List each job in this workflow run: name, status, conclusion, started_at, completed_at, runner_name (if presen… → ## Workflow "Build and Release" — run 46888870656 (branch v0.8.7, sha cf497cc1, attempt 1) ###… | 8 | `a6c09cbb` |
| 2026-12-02 | 修复CI问题 | 修复ci问题 → - 已提交 e462d4a：fix(ci): 修复 macOS 产物架构校验找不到 .app 而中断发布，工作区干净 - .github/workflows/build.yml — 使用 a… | 184 | `8c9ca158` |
| 2026-12-02 | CI构建完成后未发布Release原因排查 | ci 构建完成后，没有发布release，检查原因 → - 已提交 cf497cc：fix(ci): 修复 Release 未发布时构建仍显示成功，工作区干净（admAgent 无改动） - .github/workflows/build.yml… | 109 | `1058f805` |
| 2026-12-02 | Rust as_raw_fd 缺失导致 CI 打包失败 | Compiling qrcode v0.14.1 error［E0599］: no method named as_raw_fd found for reference &std::fs::File in the cur… → 当前 adm 与 admAgent 两个仓库都没有待提交改动（最新提交已是 20bbc70），无需提交。 | 105 | `058a4d73` |
| 2026-10-11 | Tauri v2 WebviewInstallMode enum variants and JSON examples | What are the exact allowed values/variants of the WebviewInstallMode enum in Tauri v2 (bundle.windows.webviewI… → ## WebviewInstallMode — Tauri v2 (bundle.windows.webviewInstallMode) The enum has 5 allowed typ… | 10 | `0b2e93e2` |
| 2026-10-11 | WebView2安装失败407代理认证错误解决方法 | Downloading WebView2 bootstrapper... Error: Downloading WebView2 Failed - HTTP/1.1 407 Proxy Authentication Re… → 这是 Tauri NSIS 安装包自带的 WebView2 引导程序下载失败：项目 tauri.conf.json 没配 bundle.windows.webviewInstallMode，… | 11 | `38eca3e9` |
| 2026-10-08 | Ubuntu下编译Rust项目报E0384错误的解决求助 | Compiling zip v0.6.6 error［E0384］: cannot assign twice to immutable variable used_vram --＞ src/common/utils/pl… → 字段结构是对的，与 Rust 结构体完全对齐： ｜ JSON 字段 ｜ 结构体 ｜ 说明 ｜ ｜---｜---｜---｜ ｜ version ｜ UpdateInfo.version: St… | 174 | `fb66c421` |
| 2026-10-08 | 检查 adm-binaries push.mjs 只显示推送2个压缩包 | F:\trae\adm\adm-binaries＞ node .\push.mjs ［push］ 同步 admAgent_0.3.7_Darwin_arm64.tar.gz ［push］ 同步 admAgent_0.3.… → 原因：adm-binaries/push.mjs:17 的 ARCHIVE_RE 只匹配 Windows_x86_64.zip / Darwin_arm64.tar.gz，没有 Linux… | 27 | `5bf03037` |
| 2026-10-08 | adm-binaries 新增 admAgent 0.3.7 Linux x86_64 版本 | adm-binaries 增加了admAgent_0.3.7_Linux_x86_64.tar.gz 版本，ci打包adm 增加linux x86_x64 版本 → - 已提交 88e71462：fix(undo): 修复残留 ref 导致 git fetch 失败并清理崩溃残留（admAgent 仓库，工作区干净） - internal/undo/sn… | 549 | `516abf12` |
| 2026-09-16 | adm二进制目录调整与强制覆盖推送脚本 | admAgent 本地编译的二进制改到 ../adm-binaries 目录， adm本地编译也用adm-binaries 目录下面的二进制打包，另外adm-binaries 本地做一个git push 脚本，要求每次提… → - 已提交 f94fc2e：feat(agent): 对话记录列表支持一键清除全部会话，工作区干净 - src/views/agent/template.js — 单一列表头部（标题 + 清… | 139 | `5d94a121` |
| 2026-09-15 | 清理 buildAgent 二进制以控制 Git 仓库膨胀 | buildAgent 文件夹里面的二进制每次更新都会提交到git，git仓库会越来越大，没有有什么办法，定期清理这个文件夹的二进制和远程的git仓库里面的二进制文件，或者还有什么更好的办法（不要远程下载） → - 已提交 96d6c2d：fix(build): 二进制推送脚本补齐身份校验并消除 CRLF 警告，已推送远端，工作区干净 - scripts/push-agent-binaries.mj… | 159 | `509af67e` |
| 2026-09-12 | 远程GitHub看不到最近推送的Git记录 | 为什么远程github看不到最近推送的git记录 → 不受影响，就是最新代码。核对结果： - 推送的是快进更新（669cd28..383af58），未 force push、未改写历史，各提交哈希原样保留 - 本地 HEAD = 远程 main… | 18 | `781b0038` |
| 2026-09-07 | 推送v0.6.9标签到远程Git | 推送v0.6.9 tag 到远程git → 已推送 v0.6.9 到两个远程： - GitHub（main）：成功 - Gitee：成功（注意：仓库体积 1240MB 已超出 1024MB 配额，仅剩 3 次推送机会，建议尽快做仓库… | 10 | `7bd4041a` |
| 2026-08-29 | 移除含密钥的临时文件并清理Git历史 | _admagent_new.json 这个文件应该是临时文件吧，把它从git取消追踪里面有key，git 历史记录里面有它的也删除掉 → GitHub 已强制同步成功（+ cb11119...3700fcc main -＞ main (forced update)）。 - gitee 的强制 push 已停止，由你手动同步。… | 178 | `15e9ff4a` |
| 2026-08-05 | admAgent build.sh 在WSL上无法编译 | admAgent build.sh 编译脚本有问题无法在wsl上编译 → 完成。git add --renormalize 已执行，build.sh 现已暂存（CRLF→LF + 内容更新），.gitattributes 仍是未暂存状态。diff 确认行尾已规范化… | 44 | `90308790` |
| 2026-08-02 | macOS 不再自动编译 DMG 安装包？ | macos 怎么不会自动编译dmg安装包了？ → 原因：2dfdd67（v0.5.8）把 tauri.conf.json 的 bundle.targets 从 "all" 改成了 ［"nsis"］，本地 macOS 构建没有 --bundl… | 17 | `a5e151cd` |
| 2026-08-02 | 仅用NSIS打包Windows平台的可行性 | windows平台只打包 nsis，不打包msi 可行吗？ → 已同步。.github/workflows/build.yml:25 的 Windows 矩阵本来就指定了 bundles: nsis，与刚才改的 tauri.conf.json 一致，无需… | 13 | `f09b746a` |
| 2026-08-01 | What is the CPU architecture (Intel x86_64 or App… | What is the CPU architecture (Intel x86_64 or Apple Silicon arm64) of the GitHub Actions hosted runner labeled… → I now have all the information needed from authoritative GitHub sources. Here is the complete a… | 36 | `8218492d` |
| 2026-07-25 | How to configure platform-specific bundle resourc… | How to configure platform-specific bundle resources in Tauri 2 config? I need to include "terminal-resources"… → Based on the official Tauri 2 configuration reference (the file you provided) and the Tauri sou… | 63 | `c1798604` |

> 注：会话 ID 为 UUID 前 8 位；完整 UUID、精确时间、涉及文件见 [index.json](index.json)。
