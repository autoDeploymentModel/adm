#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const upstreamSrc = process.env.ADM_GO_UPSTREAM_SRC
  ? path.resolve(process.env.ADM_GO_UPSTREAM_SRC)
  : path.resolve(root, "..", "src");
const dest = path.join(root, "frontend", "dist");
const manifestPath = path.join(dest, ".mirror.json");

if (!fs.existsSync(manifestPath)) {
  console.error("[verify-frontend] manifest missing; run scripts/sync-frontend.mjs first");
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const ignored = new Set(["bindings", ".mirror.json"]);
const problems = [];

function hash(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}



function walkUpstream(dir, base) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const p = path.join(dir, entry.name);
    const rel = path.relative(base, p).split(path.sep).join("/");
    if (entry.isDirectory()) {
      walkUpstream(p, base);
      continue;
    }
    const mirrored = path.join(dest, rel);
    if (!fs.existsSync(mirrored) || hash(mirrored) !== hash(p)) {
      problems.push(rel + " (upstream)");
    }
  }
}

function walk(dir, base) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ignored.has(entry.name) && path.relative(dest, dir) === "") continue;
    const p = path.join(dir, entry.name);
    const rel = path.relative(base, p).split(path.sep).join("/");
    if (entry.isDirectory()) walk(p, base);
    else if (manifest.files[rel] !== hash(p)) problems.push(rel);
  }
}

walk(dest, dest);
for (const rel of Object.keys(manifest.files)) {
  if (!fs.existsSync(path.join(dest, rel)) && !rel.startsWith("bindings/")) {
    problems.push(rel);
  }
}
if (fs.existsSync(upstreamSrc)) {
  walkUpstream(upstreamSrc, upstreamSrc);
}

if (problems.length) {
  console.error("[verify-frontend] mirror drift detected:");
  for (const p of problems.slice(0, 50)) console.error("  - " + p);
  process.exit(1);
}
console.log("[verify-frontend] mirror ok");
