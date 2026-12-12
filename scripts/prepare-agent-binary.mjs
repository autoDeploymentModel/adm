// 构建/开发前置钩子：把 admAgent 压缩包解压到临时目录，
// 取出二进制放到 src-tauri/binaries/admAgent-<target-triple>[.exe]，
// 供 tauri.conf.json 的 bundle.externalBin（sidecar）机制按平台自动打包进安装包。
//
// 压缩包目录：adm-binaries/（本地由 admAgent 编译脚本直写，CI 由工作流
// 从 adm-binaries 仓库检出到同名目录）。
// 平台选择：优先读 Tauri 2 传入的 TAURI_ENV_TARGET_TRIPLE（--target 交叉构建也正确），
// 否则按宿主平台推断。压缩包按 admAgent_*_<平台>.{zip|tar.gz} glob，不硬编码版本号。

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ADM_BINARIES_DIR = path.join(ROOT, "adm-binaries");
const BINARIES_DIR = path.join(ROOT, "src-tauri", "binaries");

/** 确定目标 triple：优先 Tauri 注入的环境变量，回退宿主平台推断 */
function resolveTargetTriple() {
  const envTriple = process.env.TAURI_ENV_TARGET_TRIPLE;
  if (envTriple) return envTriple;
  if (process.platform === "win32") return "x86_64-pc-windows-msvc";
  if (process.platform === "darwin") {
    return process.arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin";
  }
  return `${process.arch === "arm64" ? "aarch64" : "x86_64"}-unknown-linux-gnu`;
}

/** triple → 压缩包文件名匹配规则 + 二进制文件名 */
function platformSpec(triple) {
  if (triple.includes("windows")) {
    return { pattern: /^admAgent_(.+)_Windows_x86_64\.zip$/, binName: "admAgent.exe", ext: ".exe" };
  }
  if (triple === "aarch64-apple-darwin") {
    return { pattern: /^admAgent_(.+)_Darwin_arm64\.tar\.gz$/, binName: "admAgent", ext: "" };
  }
  // Linux 目前只发布 x86_64 包（adm-binaries 无 aarch64）
  if (triple === "x86_64-unknown-linux-gnu") {
    return { pattern: /^admAgent_(.+)_Linux_x86_64\.tar\.gz$/, binName: "admAgent", ext: "" };
  }
  return null;
}

// Windows 自带 bsdtar 同时支持 zip / tar.gz；bash 环境里 `tar` 可能解析到 Git 自带的
// GNU tar，它把 "D:\a\..." 的盘符当成远端主机名（Cannot connect to D: resolve failed）。
// 因此 Windows 固定用 System32\tar.exe，不依赖 PATH 顺序。
function tarCommand() {
  if (process.platform !== "win32") return "tar";
  const systemTar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
  return fs.existsSync(systemTar) ? systemTar : "tar";
}

/** 版本号比较（"0.1.10" > "0.1.9"），非数字段按字符串比较兜底 */
function compareVersion(a, b) {
  const pa = a.split(/[.-]/);
  const pb = b.split(/[.-]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? "";
    const y = pb[i] ?? "";
    const nx = Number(x);
    const ny = Number(y);
    if (!Number.isNaN(nx) && !Number.isNaN(ny)) {
      if (nx !== ny) return nx - ny;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

/** 在 adm-binaries/ 里找当前平台的压缩包，多个时取版本号最大的 */
function findArchive(spec) {
  if (!fs.existsSync(ADM_BINARIES_DIR)) return null;
  const candidates = fs
    .readdirSync(ADM_BINARIES_DIR)
    .map((name) => {
      const m = name.match(spec.pattern);
      return m ? { name, version: m[1] } : null;
    })
    .filter(Boolean)
    .sort((a, b) => compareVersion(a.version, b.version));
  return candidates.length ? candidates[candidates.length - 1] : null;
}

/** 递归找解压产物里的目标二进制（不依赖压缩包内目录层级） */
function findBinary(dir, binName) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findBinary(p, binName);
      if (found) return found;
    } else if (entry.name === binName) {
      return p;
    }
  }
  return null;
}

function main() {
  const triple = resolveTargetTriple();
  const spec = platformSpec(triple);
  if (!spec) {
    console.error(`[prepare-agent] 不支持的构建目标: ${triple}（adm-binaries/ 下无对应 admAgent 压缩包）`);
    process.exit(1);
  }

  const archive = findArchive(spec);
  if (!archive) {
    console.error(`[prepare-agent] adm-binaries/ 下未找到匹配 ${spec.pattern} 的压缩包，无法打包 admAgent`);
    console.error("[prepare-agent] 本地编译 admAgent（build.ps1 / build.sh）会自动写入 adm-binaries/；");
    console.error("[prepare-agent] 也可从 https://github.com/autoDeploymentModel/adm-binaries 克隆到 adm-binaries/");
    process.exit(1);
  }
  const archivePath = path.join(ADM_BINARIES_DIR, archive.name);
  const archiveLabel = path.relative(ROOT, archivePath);
  const destPath = path.join(BINARIES_DIR, `admAgent-${triple}${spec.ext}`);

  // 增量跳过：目标文件已存在且比压缩包新则不再解压（tauri dev 每次启动都会跑本脚本）
  if (fs.existsSync(destPath)) {
    const destStat = fs.statSync(destPath);
    const archiveStat = fs.statSync(archivePath);
    if (destStat.mtimeMs >= archiveStat.mtimeMs) {
      console.log(`[prepare-agent] ${path.relative(ROOT, destPath)} 已是最新（${archiveLabel}），跳过`);
      return;
    }
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "adm-agent-"));
  try {
    // macOS 系统 tar 解 tar.gz 天然保留执行位
    execFileSync(tarCommand(), ["-xf", archivePath, "-C", tmpDir], { stdio: "inherit" });

    const binPath = findBinary(tmpDir, spec.binName);
    if (!binPath) {
      console.error(`[prepare-agent] 压缩包 ${archiveLabel} 中未找到 ${spec.binName}`);
      process.exit(1);
    }

    fs.mkdirSync(BINARIES_DIR, { recursive: true });
    fs.copyFileSync(binPath, destPath);
    // Windows 的 copyFileSync 会保留源文件（压缩包内旧构建时间）的 mtime，
    // 导致增量跳过判断永远失败，这里显式刷新为当前时间
    const now = new Date();
    fs.utimesSync(destPath, now, now);
    if (process.platform !== "win32") {
      fs.chmodSync(destPath, 0o755); // 执行位兜底（tar 已保留，双保险）
    }
    console.log(`[prepare-agent] ${archiveLabel} -> ${path.relative(ROOT, destPath)}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
