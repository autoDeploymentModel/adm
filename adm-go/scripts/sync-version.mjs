#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const versionFile = path.join(root, "version.go");

const source = fs.readFileSync(versionFile, "utf8");
const match = source.match(/Version\s*=\s*"([^"]+)"/);
if (!match) {
  console.error("[sync-version] Version not found in version.go");
  process.exit(1);
}
const version = match[1];
if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
  console.error(`[sync-version] invalid version in version.go: ${version}`);
  process.exit(1);
}

function update(rel, fn) {
  const file = path.join(root, rel);
  const before = fs.readFileSync(file, "utf8");
  const after = fn(before);
  if (after !== before) {
    fs.writeFileSync(file, after);
    console.log(`[sync-version] ${rel} -> ${version}`);
  }
}

update("build/config.yml", (s) => s.replace(/(^  version:\s*")[^"]+(")/m, `$1${version}$2`));
update("build/linux/nfpm/nfpm.yaml", (s) => s.replace(/^version:\s*"[^"]*"/m, `version: "${version}"`));
update("build/darwin/Info.plist", (s) => s
  .replace(/(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]*(<\/string>)/, `$1${version}$2`)
  .replace(/(<key>CFBundleVersion<\/key>\s*<string>)[^<]*(<\/string>)/, `$1${version}$2`));
update("build/windows/info.json", (s) => s
  .replace(/("file_version":\s*")[^"]*(")/, `$1${version}$2`)
  .replace(/("product_version":\s*")[^"]*(")/, `$1${version}$2`)
  .replace(/("FileVersion":\s*")[^"]*(")/, `$1${version}$2`)
  .replace(/("ProductVersion":\s*")[^"]*(")/, `$1${version}$2`));

console.log(`[sync-version] version ${version} synced from version.go`);
