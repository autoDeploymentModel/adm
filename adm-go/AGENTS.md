# AGENTS.md — ADM-Go

> ADM-Go 是 ADM 桌面产品的 Wails 实现；Tauri 实现位于同仓库上级目录（`../src` + `../src-tauri`），共享服务端在 `../admAgent/`。完整执行规格见 `../AGENTS.md`。

## 硬约束

- ADM 与 ADM-Go 是同一产品的两个实现：同一用户可见行为（更新检查、安装包、运行库预检、对话框等）改动必须双端同步；确实只适用一端时，在提交信息中写明原因，禁止静默分叉。
- `frontend/dist` 由 `../src` 经 `scripts/sync-frontend.mjs` 镜像生成，只改上游 `../src`，不要手改镜像。
- Go 实现（`internal/`）与 Tauri 的 Rust 实现（`../src-tauri/src/`）按行为对齐。
- 代码文件禁止写注释；已有注释一并删除，仅保留工具链 / 构建 / 类型检查必需指令。
- `adm-go/` 与 Tauri 桌面端同属 `adm` 仓库，提交时同时检查 `adm` 仓库与 `admAgent/`（共享服务端）仓库，避免漏提交。
