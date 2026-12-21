




import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUSH_SCRIPT = path.join(ROOT, "adm-binaries", "push.mjs");

if (!fs.existsSync(PUSH_SCRIPT)) {
  console.error(`[agent-push] 未找到 ${PUSH_SCRIPT}`);
  console.error("[agent-push] 请先克隆二进制仓库：git clone https://github.com/autoDeploymentModel/adm-binaries.git adm-binaries");
  process.exit(1);
}


const args = process.argv.slice(2).filter((arg) => arg !== "--");
try {
  execFileSync(process.execPath, [PUSH_SCRIPT, ...args], { stdio: "inherit" });
} catch (e) {

  if (e.status) process.exit(e.status);
  console.error(`[agent-push] 无法启动推送脚本：${e.message.split("\n")[0]}`);
  process.exit(1);
}
