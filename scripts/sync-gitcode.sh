#!/usr/bin/env bash

# GITCODE_TOKEN=*****  pnpm gitcode:sync    必须设置 GITCODE_TOKEN
set -euo pipefail

GITHUB_API="${GITHUB_API:-https://api.github.com}"
GITCODE_API="${GITCODE_API:-https://api.gitcode.com/api/v5}"
GITHUB_REPO="${GITHUB_REPO:-autoDeploymentModel/adm}"
GITCODE_REPO="${GITCODE_REPO:-AutoDeployModel/adm}"
GITCODE_MAX_ASSET_MB="${GITCODE_MAX_ASSET_MB:-0}"
GITCODE_TOKEN="${GITCODE_TOKEN:-}"
GITHUB_TOKEN="${GITHUB_TOKEN:-}"
GITHUB_GIT_URL="${GITHUB_GIT_URL:-}"
GITCODE_GIT_URL="${GITCODE_GIT_URL:-}"
REPO_ROOT="$(pwd)"
TMP_DIR=""

export GIT_TERMINAL_PROMPT=0
export GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=20}"

cleanup() {
  if [ -n "$REPO_ROOT" ] && [ -d "$REPO_ROOT" ]; then
    cd "$REPO_ROOT" 2>/dev/null || true
  fi
  if [ -n "$TMP_DIR" ] && [ -d "$TMP_DIR" ]; then
    rm -rf "$TMP_DIR" 2>/dev/null || true
  fi
}
trap cleanup EXIT

info() {
  printf '[sync-gitcode] %s\n' "$*"
}

die() {
  printf '[sync-gitcode] 错误: %s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'USAGE'
用法: scripts/sync-gitcode.sh [版本或标签]

不带参数时同步 GitHub 仓库最新已发布的 Release；传入 v0.9.1 或 0.9.1 时同步对应版本。
脚本会：把对应 tag 推到 GitCode 远程、在 GitCode 创建或更新同名 Release（正文原样同步）、
逐个下载 GitHub Release 资产并经 GitCode 附件上传地址写入发行版附件。

环境变量:
  GITCODE_TOKEN         必填，GitCode 个人访问令牌（https://gitcode.com/setting/token-classic）
  GITHUB_TOKEN          可选，GitHub 令牌（避免 API 限流，访问私有仓库时必填）
  GITHUB_REPO           默认 autoDeploymentModel/adm，格式 owner/repo
  GITCODE_REPO          默认 AutoDeployModel/adm，格式 owner/repo
  GITCODE_MAX_ASSET_MB  默认 0（不限制），超过该大小的附件跳过并在结尾列出
  GITCODE_GIT_URL       推送 tag 的 GitCode 地址，默认取当前仓库 gitcode.com 远程，否则 git@gitcode.com:<GITCODE_REPO>.git
  GITHUB_GIT_URL        拉取 tag 的 GitHub 地址，默认取当前仓库 github.com 远程，否则 https://github.com/<GITHUB_REPO>.git
  GIT_SSH_COMMAND       非交互 ssh 命令，默认 ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=20
  GITCODE_API           默认 https://api.gitcode.com/api/v5
  GITHUB_API            默认 https://api.github.com
USAGE
}

urlencode() {
  node -e 'process.stdout.write(encodeURIComponent(process.argv[1]))' "$1"
}

jget() {
  node -e '
    const fs = require("fs");
    let value = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    for (const key of process.argv[2].split(".")) {
      if (value === null || value === undefined) break;
      value = value[key];
    }
    if (value === null || value === undefined) value = "";
    process.stdout.write(typeof value === "object" ? JSON.stringify(value) : String(value));
  ' "$1" "$2"
}

api_error_text() {
  node -e '
    const fs = require("fs");
    try {
      const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const text = data && (data.error_message || data.message || data.error || data.error_description)
        ? (data.error_message || data.message || data.error || data.error_description)
        : JSON.stringify(data);
      process.stdout.write(String(text).slice(0, 300));
    } catch (err) {
      let raw = "";
      try {
        raw = fs.readFileSync(process.argv[1], "utf8");
      } catch (readErr) {
        raw = "";
      }
      process.stdout.write(raw.slice(0, 300));
    }
  ' "$1"
}

github_get() {
  local api_path="$1"
  local out_file="$2"
  if [ -n "$GITHUB_TOKEN" ]; then
    curl -sS -L -o "$out_file" -w '%{http_code}' \
      -H "Accept: application/vnd.github+json" \
      -H "X-GitHub-Api-Version: 2022-11-28" \
      -H "User-Agent: adm-sync-gitcode" \
      -H "Authorization: Bearer $GITHUB_TOKEN" \
      "$GITHUB_API$api_path" || true
  else
    curl -sS -L -o "$out_file" -w '%{http_code}' \
      -H "Accept: application/vnd.github+json" \
      -H "X-GitHub-Api-Version: 2022-11-28" \
      -H "User-Agent: adm-sync-gitcode" \
      "$GITHUB_API$api_path" || true
  fi
}

gitcode_get() {
  local api_path="$1"
  local out_file="$2"
  shift 2
  local data_args=()
  local item
  for item in "$@"; do
    data_args+=(--data-urlencode "$item")
  done
  if [ "${#data_args[@]}" -gt 0 ]; then
    curl -sS -G -o "$out_file" -w '%{http_code}' \
      --data-urlencode "access_token=$GITCODE_TOKEN" \
      "${data_args[@]}" \
      "$GITCODE_API$api_path" || true
  else
    curl -sS -G -o "$out_file" -w '%{http_code}' \
      --data-urlencode "access_token=$GITCODE_TOKEN" \
      "$GITCODE_API$api_path" || true
  fi
}

find_remote_url() {
  local needle="$1"
  git -C "$REPO_ROOT" config --get-regexp '^remote\..*\.url$' 2>/dev/null | awk -v needle="$needle" 'index($2, needle) { print $2; exit }' || true
}

resolve_tag_commit() {
  local tag="$1"
  local code sha type
  code=$(github_get "/repos/$GITHUB_REPO/git/ref/tags/$(urlencode "$tag")" ref.json)
  [ "$code" = "200" ] || return 1
  sha=$(jget ref.json object.sha || true)
  type=$(jget ref.json object.type || true)
  [ -n "$sha" ] || return 1
  if [ "$type" = "tag" ]; then
    code=$(github_get "/repos/$GITHUB_REPO/git/tags/$sha" tag_object.json)
    [ "$code" = "200" ] || return 1
    sha=$(jget tag_object.json object.sha || true)
    [ -n "$sha" ] || return 1
  fi
  printf '%s' "$sha"
}

release_payload() {
  local mode="$1"
  local out_file="$2"
  node -e '
    const fs = require("fs");
    const read = (path) => fs.readFileSync(path, "utf8");
    const payload = {
      name: read(process.argv[2]),
      body: read(process.argv[3]),
      release_status: read(process.argv[4]),
    };
    if (process.argv[1] === "create") {
      payload.tag_name = read(process.argv[5]);
      payload.target_commitish = read(process.argv[6]);
    }
    fs.writeFileSync(process.argv[7], JSON.stringify(payload));
  ' "$mode" release_name.txt release_body.txt release_status.txt tag_name.txt commit_sha.txt "$out_file"
}

if [ "${1:-}" = "--" ]; then
  shift
fi

if [ "${1:-}" = "-h" ] || [ "${1:-}" = "--help" ]; then
  usage
  exit 0
fi

[ "$#" -le 1 ] || die "只支持一个可选参数：版本号或 tag"

for cmd in git curl node; do
  command -v "$cmd" >/dev/null 2>&1 || die "缺少依赖命令: $cmd"
done

[ -n "$GITCODE_TOKEN" ] || die "请设置环境变量 GITCODE_TOKEN（GitCode 个人访问令牌）"

case "$GITCODE_MAX_ASSET_MB" in
  ''|*[!0-9]*) die "GITCODE_MAX_ASSET_MB 必须是整数（0 表示不限制）" ;;
esac

git -C "$REPO_ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1 || die "请在 git 仓库内运行本脚本"

if [ -z "$GITHUB_GIT_URL" ]; then
  GITHUB_GIT_URL="$(find_remote_url 'github.com')"
fi
if [ -z "$GITHUB_GIT_URL" ]; then
  GITHUB_GIT_URL="https://github.com/$GITHUB_REPO.git"
fi
if [ -z "$GITCODE_GIT_URL" ]; then
  GITCODE_GIT_URL="$(find_remote_url 'gitcode.com')"
fi
if [ -z "$GITCODE_GIT_URL" ]; then
  GITCODE_GIT_URL="git@gitcode.com:$GITCODE_REPO.git"
fi

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/adm-sync-gitcode.XXXXXX")"
cd "$TMP_DIR"

info "校验 GitCode 仓库与令牌：$GITCODE_REPO"
code=$(gitcode_get "/repos/$GITCODE_REPO" preflight.json)
if [ "$code" = "401" ] || [ "$code" = "403" ]; then
  die "GITCODE_TOKEN 无效或无权限（HTTP $code）：$(api_error_text preflight.json)"
fi
if [ "$code" = "404" ]; then
  die "GitCode 仓库不存在或无权访问：$GITCODE_REPO"
fi
[ "$code" = "200" ] || die "访问 GitCode 仓库失败（HTTP $code）：$(api_error_text preflight.json)"

TARGET="${1:-}"
if [ -n "$TARGET" ]; then
  case "$TARGET" in
    [0-9]*) TARGET="v$TARGET" ;;
  esac
  info "查找 GitHub Release：$TARGET"
  code=$(github_get "/repos/$GITHUB_REPO/releases/tags/$(urlencode "$TARGET")" release.json)
  if [ "$code" = "404" ]; then
    code=$(github_get "/repos/$GITHUB_REPO/releases?per_page=100" releases.json)
    [ "$code" = "200" ] || die "查询 GitHub Releases 失败（HTTP $code）：$(api_error_text releases.json)"
    matched_id=$(node -e '
      const fs = require("fs");
      const list = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const target = process.argv[2];
      const hit = (Array.isArray(list) ? list : []).find((item) =>
        !item.draft && (item.tag_name === target || String(item.name || "").split(/\s+/).pop() === target)
      );
      if (hit) process.stdout.write(String(hit.id));
    ' releases.json "$TARGET" || true)
    [ -n "$matched_id" ] || die "GitHub 上找不到 $TARGET 对应的已发布 Release"
    node -e '
      const fs = require("fs");
      const list = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const hit = list.find((item) => String(item.id) === process.argv[2]);
      fs.writeFileSync(process.argv[3], JSON.stringify(hit));
    ' releases.json "$matched_id" release.json
  else
    [ "$code" = "200" ] || die "获取 GitHub Release 失败（HTTP $code）：$(api_error_text release.json)"
  fi
else
  info "获取 GitHub 最新 Release"
  code=$(github_get "/repos/$GITHUB_REPO/releases/latest" release.json)
  [ "$code" = "200" ] || die "获取 GitHub 最新 Release 失败（HTTP $code）：$(api_error_text release.json)"
fi

GH_TAG=$(jget release.json tag_name || true)
RELEASE_NAME=$(jget release.json name || true)
RELEASE_BODY=$(jget release.json body || true)
PRERELEASE=$(jget release.json prerelease || true)
[ -n "$GH_TAG" ] || die "GitHub Release 缺少 tag_name"
if [ -z "$PRERELEASE" ]; then
  PRERELEASE="false"
fi

TAG="$GH_TAG"
if [[ "$TAG" == untagged-* ]]; then
  version_candidate=$(node -e '
    const match = String(process.argv[1]).match(/v?[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?/);
    if (!match) process.exit(0);
    process.stdout.write(match[0].startsWith("v") ? match[0] : "v" + match[0]);
  ' "$RELEASE_NAME" || true)
  if [ -n "$version_candidate" ]; then
    code=$(github_get "/repos/$GITHUB_REPO/git/ref/tags/$(urlencode "$version_candidate")" candidate_ref.json)
    if [ "$code" = "200" ]; then
      info "GitHub Release 使用临时 tag $TAG，按版本名改用实际 tag $version_candidate"
      TAG="$version_candidate"
    else
      info "GitHub Release 使用临时 tag $TAG，未找到对应版本 tag $version_candidate，保留原 tag"
    fi
  fi
fi

if [ -z "$RELEASE_NAME" ]; then
  RELEASE_NAME="$TAG"
fi

COMMIT_SHA=$(resolve_tag_commit "$TAG" || true)
[ -n "$COMMIT_SHA" ] || die "无法在 GitHub 解析 tag $TAG 指向的提交"
[[ "$COMMIT_SHA" =~ ^[0-9a-f]{40}$ ]] || die "GitHub tag $TAG 返回了无效提交 $COMMIT_SHA"

if ! fetch_output=$(git -C "$REPO_ROOT" fetch --force "$GITHUB_GIT_URL" "refs/tags/$TAG:refs/tags/$TAG" 2>&1); then
  info "从 GitHub 拉取 tag $TAG 失败，尝试使用本地已有 tag：$(printf '%s' "$fetch_output" | tail -n 1)"
fi
if ! git -C "$REPO_ROOT" rev-parse -q --verify "refs/tags/$TAG^{commit}" >/dev/null 2>&1; then
  die "本地缺少 tag $TAG，请先执行 git fetch --tags"
fi
LOCAL_TAG_COMMIT=$(git -C "$REPO_ROOT" rev-parse "refs/tags/$TAG^{commit}")
[ "$LOCAL_TAG_COMMIT" = "$COMMIT_SHA" ] || die "本地 tag $TAG 指向 $LOCAL_TAG_COMMIT，与 GitHub 上的 $COMMIT_SHA 不一致"
LOCAL_TAG_OBJECT=$(git -C "$REPO_ROOT" rev-parse "refs/tags/$TAG")
if ! REMOTE_TAG_LISTING=$(git -C "$REPO_ROOT" ls-remote "$GITCODE_GIT_URL" "refs/tags/$TAG" 2>&1); then
  die "无法访问 GitCode 仓库：$GITCODE_GIT_URL（$(printf '%s' "$REMOTE_TAG_LISTING" | tail -n 1)）"
fi
REMOTE_TAG_OBJECT=$(printf '%s\n' "$REMOTE_TAG_LISTING" | awk -v ref="refs/tags/$TAG" '$2 == ref { print $1 }')
if [ -n "$REMOTE_TAG_OBJECT" ]; then
  if [ "$REMOTE_TAG_OBJECT" = "$LOCAL_TAG_OBJECT" ]; then
    info "GitCode 已存在 tag $TAG，跳过推送"
  else
    die "GitCode 已存在指向其他提交的 tag $TAG，脚本不会强制覆盖，请先手动处理"
  fi
else
  info "推送 tag $TAG 到 GitCode"
  if ! push_output=$(git -C "$REPO_ROOT" push "$GITCODE_GIT_URL" "refs/tags/$TAG:refs/tags/$TAG" 2>&1); then
    die "推送 tag $TAG 到 GitCode 失败：$push_output"
  fi
fi

printf '%s' "$TAG" > tag_name.txt
printf '%s' "$RELEASE_NAME" > release_name.txt
printf '%s' "$RELEASE_BODY" > release_body.txt
printf '%s' "$COMMIT_SHA" > commit_sha.txt
if [ "$PRERELEASE" = "true" ]; then
  RELEASE_STATUS="pre"
else
  RELEASE_STATUS="latest"
fi
printf '%s' "$RELEASE_STATUS" > release_status.txt

info "查询 GitCode Release：$TAG"
code=$(gitcode_get "/repos/$GITCODE_REPO/releases/tags/$(urlencode "$TAG")" gitcode_release.json)
if [ "$code" = "200" ]; then
  info "更新 GitCode Release：$TAG"
  release_payload update update_release.json
  code=$(curl -sS -X PATCH -o gitcode_release.json -w '%{http_code}' \
    -H "Content-Type: application/json" \
    --data-binary @update_release.json \
    "$GITCODE_API/repos/$GITCODE_REPO/releases/$(urlencode "$TAG")?access_token=$(urlencode "$GITCODE_TOKEN")" || true)
  [ "$code" = "200" ] || die "更新 GitCode Release 失败（HTTP $code）：$(api_error_text gitcode_release.json)"
else
  if [ "$code" != "404" ]; then
    die "查询 GitCode Release 失败（HTTP $code）：$(api_error_text gitcode_release.json)"
  fi
  info "创建 GitCode Release：$TAG"
  release_payload create create_release.json
  code=$(curl -sS -X POST -o gitcode_release.json -w '%{http_code}' \
    -H "Content-Type: application/json" \
    --data-binary @create_release.json \
    "$GITCODE_API/repos/$GITCODE_REPO/releases?access_token=$(urlencode "$GITCODE_TOKEN")" || true)
  case "$code" in
    200|201) ;;
    *) die "创建 GitCode Release 失败（HTTP $code）：$(api_error_text gitcode_release.json)" ;;
  esac
fi

code=$(gitcode_get "/repos/$GITCODE_REPO/releases/tags/$(urlencode "$TAG")" gitcode_release.json)
[ "$code" = "200" ] || die "读取 GitCode Release 失败（HTTP $code）：$(api_error_text gitcode_release.json)"
RESPONSE_TAG=$(jget gitcode_release.json tag_name || true)
[ "$RESPONSE_TAG" = "$TAG" ] || die "GitCode Release 响应的 tag_name 异常：${RESPONSE_TAG:-空}"

: > attaches.tsv
node -e '
  const fs = require("fs");
  const release = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const rows = (release.assets || [])
    .filter((asset) => asset.type === "attach")
    .map((asset) => [asset.id, String(asset.name).replace(/[\t\r\n]/g, " "), asset.size].join("\t"));
  if (rows.length) process.stdout.write(rows.join("\n") + "\n");
' gitcode_release.json > attaches.tsv

node -e '
  const fs = require("fs");
  const release = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  for (const asset of release.assets || []) {
    process.stdout.write([asset.name, asset.size, asset.url, asset.browser_download_url].join("\t") + "\n");
  }
' release.json > assets.tsv

uploaded=0
kept=0
skipped=0
failed=0
skipped_names=""
index=0

while IFS="$(printf '\t')" read -r name size api_url browser_url; do
  [ -n "$name" ] || continue
  index=$((index + 1))
  size_mb=$(awk -v s="$size" 'BEGIN { printf "%.1f", s / 1048576 }')
  if [ "$GITCODE_MAX_ASSET_MB" -gt 0 ]; then
    case "$size" in
      ''|*[!0-9]*) ;;
      *)
        max_bytes=$((GITCODE_MAX_ASSET_MB * 1024 * 1024))
        if [ "$size" -gt "$max_bytes" ]; then
          info "跳过 $name（${size_mb}MB 超过 GITCODE_MAX_ASSET_MB=${GITCODE_MAX_ASSET_MB}）"
          skipped=$((skipped + 1))
          if [ -z "$skipped_names" ]; then
            skipped_names="$name"
          else
            skipped_names="$skipped_names, $name"
          fi
          continue
        fi
        ;;
    esac
  fi
  existing=$(awk -F '\t' -v name="$name" '$2 == name { print $1 "\t" $3; exit }' attaches.tsv)
  if [ -n "$existing" ]; then
    existing_id=${existing%%$'\t'*}
    existing_size=${existing#*$'\t'}
    if [ "$existing_size" = "$size" ]; then
      info "附件已存在，跳过：$name"
      kept=$((kept + 1))
      continue
    fi
    info "删除大小不一致的旧附件：$name"
    code=$(curl -sS -X DELETE -o delete_attach.json -w '%{http_code}' \
      "$GITCODE_API/repos/$GITCODE_REPO/releases/$(urlencode "$TAG")/attach_files/$existing_id?access_token=$(urlencode "$GITCODE_TOKEN")" || true)
    [ "$code" = "204" ] || die "删除旧附件 $name 失败（HTTP $code）：$(api_error_text delete_attach.json)"
  fi
  local_name="asset_${index}.bin"
  rm -f "$local_name"
  info "下载 GitHub 附件：$name（${size_mb}MB）"
  if [ -n "$GITHUB_TOKEN" ]; then
    if ! curl -sS -L --retry 3 --retry-delay 2 -H "Authorization: Bearer $GITHUB_TOKEN" -H "Accept: application/octet-stream" -o "$local_name" "$api_url"; then
      info "下载失败：$name"
      failed=$((failed + 1))
      continue
    fi
  else
    if ! curl -sS -L --retry 3 --retry-delay 2 -o "$local_name" "$browser_url"; then
      info "下载失败：$name"
      failed=$((failed + 1))
      continue
    fi
  fi
  actual_size=$(wc -c < "$local_name" | tr -d '[:space:]')
  if [ "$actual_size" != "$size" ]; then
    info "下载大小不一致：$name（期望 $size，实际 $actual_size）"
    failed=$((failed + 1))
    rm -f "$local_name"
    continue
  fi
  info "上传到 GitCode：$name"
  printf '%s' "$name" > upload_file_name.txt
  code=$(gitcode_get "/repos/$GITCODE_REPO/releases/$(urlencode "$TAG")/upload_url" upload_url.json "file_name@upload_file_name.txt")
  if [ "$code" != "200" ]; then
    info "获取上传地址失败（HTTP $code）：$name - $(api_error_text upload_url.json)"
    failed=$((failed + 1))
    rm -f "$local_name"
    continue
  fi
  : > upload_url.txt
  : > upload_headers.cfg
  node -e '
    const fs = require("fs");
    const info = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const url = String(info.url || "");
    if (!url) process.exit(0);
    fs.writeFileSync(process.argv[2], url);
    const escape = (value) => String(value).replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/[\r\n]/g, "");
    const lines = Object.entries(info.headers || {}).map(([key, value]) => "header = \"" + escape(key) + ": " + escape(value) + "\"");
    fs.writeFileSync(process.argv[3], lines.join("\n") + (lines.length ? "\n" : ""));
  ' upload_url.json upload_url.txt upload_headers.cfg
  upload_url=$(cat upload_url.txt)
  if [ -z "$upload_url" ]; then
    info "上传地址响应缺少 url：$name - $(api_error_text upload_url.json)"
    failed=$((failed + 1))
    rm -f "$local_name"
    continue
  fi
  code=$(curl -sS -X PUT -H "Expect:" -K upload_headers.cfg -T "$local_name" -o upload_response.txt -w '%{http_code}' "$upload_url" || true)
  rm -f "$local_name"
  case "$code" in
    200|201|204) ;;
    *)
      info "上传失败（HTTP $code）：$name - $(api_error_text upload_response.txt)"
      failed=$((failed + 1))
      continue
      ;;
  esac
  printf '%s' "$name" > verify_name.txt
  printf '%s' "$size" > verify_size.txt
  verified=0
  attempt=0
  while [ "$attempt" -lt 10 ]; do
    code=$(gitcode_get "/repos/$GITCODE_REPO/releases/tags/$(urlencode "$TAG")" verify_release.json)
    if [ "$code" = "200" ] && node -e '
      const fs = require("fs");
      const release = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const name = fs.readFileSync(process.argv[2], "utf8");
      const size = fs.readFileSync(process.argv[3], "utf8");
      const hit = (release.assets || []).some((asset) =>
        asset.type === "attach" && asset.name === name && String(asset.size) === size
      );
      process.exit(hit ? 0 : 1);
    ' verify_release.json verify_name.txt verify_size.txt; then
      verified=1
      break
    fi
    attempt=$((attempt + 1))
    sleep 1
  done
  if [ "$verified" = "1" ]; then
    uploaded=$((uploaded + 1))
    info "上传成功：$name"
  else
    info "上传后未在 Release 附件中确认：$name"
    failed=$((failed + 1))
  fi
done < assets.tsv

info "同步完成：tag=$TAG"
info "GitCode Releases 页面：https://gitcode.com/$GITCODE_REPO/releases"
info "附件结果：新上传 $uploaded，已存在跳过 $kept，超限跳过 $skipped，失败 $failed"
if [ "$skipped" -gt 0 ]; then
  info "因超过 ${GITCODE_MAX_ASSET_MB}MB 未上传：$skipped_names"
fi
[ "$failed" -eq 0 ] || die "有 $failed 个附件同步失败"
