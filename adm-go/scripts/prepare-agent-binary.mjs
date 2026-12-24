#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const binDir = path.join(root, "bin");
const platform = process.platform;
const arch = process.arch;

const triple =
  platform === "win32"
    ? "x86_64-pc-windows-msvc"
    : platform === "darwin"
      ? arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin"
      : arch === "arm64" ? "aarch64-unknown-linux-gnu" : "x86_64-unknown-linux-gnu";

const exeName = platform === "win32" ? "admAgent.exe" : "admAgent";
const exeSuffix = exeName.endsWith(".exe") ? ".exe" : "";
const target = path.join(binDir, exeName);



const directCandidates = [
  path.join(root, "..", "admAgent", exeName),
  path.join(root, "..", "src-tauri", "binaries", `admAgent-${triple}${exeSuffix}`),
  path.join(root, "..", "src-tauri", "binaries", `admAgent-${triple}`),
];

const pattern =
  platform === "win32" ? /^admAgent_(.+)_Windows_x86_64\.zip$/ :
    platform === "darwin" ? /^admAgent_(.+)_Darwin_arm64\.tar\.gz$/ :
      /^admAgent_(.+)_Linux_x86_64\.tar\.gz$/;


const archiveDirs = [
  path.join(root, "..", "adm-binaries"),
  path.join(root, "adm-binaries"),
];

function rel(p) {
  return path.relative(root, p);
}




function tarCommand() {
  if (platform !== "win32") return "tar";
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

function pickNewestArchive() {
  let best = null;
  for (const dir of archiveDirs) {
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      const m = name.match(pattern);
      if (!m) continue;
      const full = path.join(dir, name);
      const mtime = fs.statSync(full).mtimeMs;

      if (
        !best ||
        mtime > best.mtime ||
        (mtime === best.mtime && compareVersion(m[1], best.version) > 0)
      ) {
        best = { kind: "archive", path: full, version: m[1], mtime };
      }
    }
  }
  return best;
}

function collectCandidates() {
  const candidates = [];
  for (const p of directCandidates) {
    if (!fs.existsSync(p) || !fs.statSync(p).isFile()) continue;
    candidates.push({ kind: "file", path: p, mtime: fs.statSync(p).mtimeMs });
  }
  const archive = pickNewestArchive();
  if (archive) candidates.push(archive);
  return candidates.sort((a, b) => b.mtime - a.mtime);
}

function findFile(dir, name) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findFile(p, name);
      if (found) return found;
    } else if (entry.name === name) {
      return p;
    }
  }
  return null;
}

function copyBinary(src) {
  fs.mkdirSync(binDir, { recursive: true });
  fs.copyFileSync(src, target);
  if (platform !== "win32") fs.chmodSync(target, 0o755);
}

function copyFromArchive(archive) {
  const tmp = fs.mkdtempSync(path.join(root, ".agent-"));
  try {



    execFileSync(tarCommand(), ["-xf", archive.path, "-C", tmp]);
    const found = findFile(tmp, exeName);
    if (!found) {
      console.error(`[prepare-agent] ${rel(archive.path)} 中未找到 ${exeName}`);
      process.exit(1);
    }
    copyBinary(found);
    console.log(`[prepare-agent] extracted ${rel(archive.path)} (v${archive.version}) -> ${rel(target)}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const candidates = collectCandidates();
if (!candidates.length) {
  console.error(`[prepare-agent] admAgent binary not found for ${platform}/${arch}`);
  console.error("[prepare-agent] 本地编译 admAgent（build.ps1 / build.sh）会自动生成 admAgent 可执行文件并写入 adm-binaries/；");
  console.error("[prepare-agent] 也可从 https://github.com/autoDeploymentModel/adm-binaries 克隆到 adm-binaries/");
  process.exit(1);
}

const chosen = candidates[0];
if (chosen.kind === "file") {
  copyBinary(chosen.path);
  console.log(`[prepare-agent] copied ${rel(chosen.path)} -> ${rel(target)}`);
} else {
  copyFromArchive(chosen);
}
