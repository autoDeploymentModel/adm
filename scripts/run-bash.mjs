import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

function findGitBash() {
  if (process.platform !== "win32") return "bash";
  const candidates = [];
  if (process.env.GIT_BASH) candidates.push(process.env.GIT_BASH);
  const whereGit = spawnSync("where.exe", ["git"], { encoding: "utf8" });
  for (const line of String(whereGit.stdout || "").split(/\r?\n/)) {
    const gitPath = line.trim();
    if (!gitPath) continue;
    const root = path.resolve(path.dirname(gitPath), "..", "..");
    candidates.push(path.join(root, "bin", "bash.exe"));
    candidates.push(path.join(root, "usr", "bin", "bash.exe"));
  }
  const whereBash = spawnSync("where.exe", ["bash"], { encoding: "utf8" });
  for (const line of String(whereBash.stdout || "").split(/\r?\n/)) {
    const bashPath = line.trim();
    if (!bashPath) continue;
    if (/\\windows\\(system32|sysnative)\\/i.test(bashPath)) continue;
    if (/\\WindowsApps\\/i.test(bashPath)) continue;
    candidates.push(bashPath);
  }
  const roots = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs")].filter(Boolean);
  for (const root of roots) {
    candidates.push(path.join(root, "Git", "bin", "bash.exe"));
    candidates.push(path.join(root, "Git", "usr", "bin", "bash.exe"));
  }
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  return "";
}

const [script, ...scriptArgs] = process.argv.slice(2);
if (!script) {
  console.error("用法: node scripts/run-bash.mjs <脚本> [参数...]");
  process.exit(1);
}

const bash = findGitBash();
if (!bash) {
  console.error("[run-bash] 未找到 Git Bash，请安装 Git for Windows 或设置 GIT_BASH 指向 bash.exe");
  process.exit(1);
}

const result = spawnSync(bash, [script, ...scriptArgs], { stdio: "inherit" });
if (result.error) {
  console.error(`[run-bash] 启动失败：${result.error.message}`);
  process.exit(1);
}
process.exit(result.status === null ? 1 : result.status);
