#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const upstreamSrc = process.env.ADM_GO_UPSTREAM_SRC
  ? path.resolve(process.env.ADM_GO_UPSTREAM_SRC)
  : path.resolve(root, "..", "src");
const dest = path.join(root, "frontend", "dist");
const overlay = path.join(root, "web");



const entries = fs.existsSync(upstreamSrc)
  ? fs
      .readdirSync(upstreamSrc, { withFileTypes: true })
      .filter((entry) => !entry.name.startsWith("."))
      .map((entry) => entry.name)
  : [];

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function collect(dir, base, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    const rel = path.relative(base, p).split(path.sep).join("/");
    if (entry.isDirectory()) collect(p, base, out);
    else out[rel] = sha256(p);
  }
}

if (!fs.existsSync(upstreamSrc)) {
  console.error(`[sync-frontend] upstream src not found: ${upstreamSrc}`);
  process.exit(1);
}

fs.rmSync(dest, { recursive: true, force: true });
fs.mkdirSync(dest, { recursive: true });

for (const entry of entries) {
  const src = path.join(upstreamSrc, entry);
  if (!fs.existsSync(src)) continue;
  const stat = fs.statSync(src);
  if (stat.isDirectory()) copyDir(src, path.join(dest, entry));
  else fs.copyFileSync(src, path.join(dest, entry));
}

fs.mkdirSync(dest, { recursive: true });
for (const entry of fs.readdirSync(overlay, { withFileTypes: true })) {
  const s = path.join(overlay, entry.name);
  const d = path.join(dest, entry.name);
  if (entry.isDirectory()) copyDir(s, d);
  else fs.copyFileSync(s, d);
}

fs.mkdirSync(path.join(dest, "bindings"), { recursive: true });

const files = {};
collect(dest, dest, files);
let upstreamCommit = "";
try {
  upstreamCommit = execFileSync("git", ["-C", path.dirname(upstreamSrc), "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
} catch {
  upstreamCommit = "unknown";
}
fs.writeFileSync(
  path.join(dest, ".mirror.json"),
  JSON.stringify({ upstreamCommit, generatedAt: new Date().toISOString(), files }, null, 2) + "\n",
);

console.log(`[sync-frontend] mirrored ${Object.keys(files).length} files -> ${dest}`);
