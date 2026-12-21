








import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ADM_BINARIES_DIR = path.join(ROOT, "adm-binaries");
const BINARIES_DIR = path.join(ROOT, "src-tauri", "binaries");


function resolveTargetTriple() {
  const envTriple = process.env.TAURI_ENV_TARGET_TRIPLE;
  if (envTriple) return envTriple;
  if (process.platform === "win32") return "x86_64-pc-windows-msvc";
  if (process.platform === "darwin") {
    return process.arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin";
  }
  return `${process.arch === "arm64" ? "aarch64" : "x86_64"}-unknown-linux-gnu`;
}


function platformSpec(triple) {
  if (triple.includes("windows")) {
    return { pattern: /^admAgent_(.+)_Windows_x86_64\.zip$/, binName: "admAgent.exe", ext: ".exe" };
  }
  if (triple === "aarch64-apple-darwin") {
    return { pattern: /^admAgent_(.+)_Darwin_arm64\.tar\.gz$/, binName: "admAgent", ext: "" };
  }

  if (triple === "x86_64-unknown-linux-gnu") {
    return { pattern: /^admAgent_(.+)_Linux_x86_64\.tar\.gz$/, binName: "admAgent", ext: "" };
  }
  return null;
}




function tarCommand() {
  if (process.platform !== "win32") return "tar";
  const systemTar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
  return fs.existsSync(systemTar) ? systemTar : "tar";
}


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

    execFileSync(tarCommand(), ["-xf", archivePath, "-C", tmpDir], { stdio: "inherit" });

    const binPath = findBinary(tmpDir, spec.binName);
    if (!binPath) {
      console.error(`[prepare-agent] 压缩包 ${archiveLabel} 中未找到 ${spec.binName}`);
      process.exit(1);
    }

    fs.mkdirSync(BINARIES_DIR, { recursive: true });
    fs.copyFileSync(binPath, destPath);


    const now = new Date();
    fs.utimesSync(destPath, now, now);
    if (process.platform !== "win32") {
      fs.chmodSync(destPath, 0o755);
    }
    console.log(`[prepare-agent] ${archiveLabel} -> ${path.relative(ROOT, destPath)}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
