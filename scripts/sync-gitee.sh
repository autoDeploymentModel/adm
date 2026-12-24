#!/usr/bin/env bash
set -euo pipefail

GITHUB_API="${GITHUB_API:-https://api.github.com}"
GITEE_API="${GITEE_API:-https://gitee.com/api/v5}"
GITHUB_REPO="${GITHUB_REPO:-autoDeploymentModel/adm}"
GITEE_REPO="${GITEE_REPO:-autoDeployModel/adm}"
GITEE_MAX_ASSET_MB="${GITEE_MAX_ASSET_MB:-100}"
GITEE_TOKEN="${GITEE_TOKEN:-}"
GITHUB_TOKEN="${GITHUB_TOKEN:-}"
GITHUB_GIT_URL="${GITHUB_GIT_URL:-}"
GITEE_GIT_URL="${GITEE_GIT_URL:-}"
REPO_ROOT="$(pwd)"
TMP_DIR=""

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
  printf '[sync-gitee] %s\n' "$*"
}

die() {
  printf '[sync-gitee] 错误: %s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'USAGE'
用法: scripts/sync-gitee.sh [版本或标签]

不带参数时同步 GitHub 仓库最新已发布的 Release；传入 v0.9.1 或 0.9.1 时同步对应版本。
脚本会：把对应 tag 推到 Gitee 远程、在 Gitee 创建或更新同名 Release（正文原样同步）、
逐个下载 GitHub Release 资产并通过 Gitee API 上传为发行版附件。

环境变量:
  GITEE_TOKEN         必填，Gitee 私人令牌（设置 -> 安全设置 -> 私人令牌，勾选 projects 权限）
  GITHUB_TOKEN        可选，GitHub 令牌（避免 API 限流，访问私有仓库时必填）
  GITHUB_REPO         默认 autoDeploymentModel/adm，格式 owner/repo
  GITEE_REPO          默认 autoDeployModel/adm，格式 owner/repo
  GITEE_MAX_ASSET_MB  默认 100（Gitee 免费仓库单附件上限），0 表示不限制；超限附件跳过并在结尾列出
  GITEE_GIT_URL       推送 tag 的 Gitee 地址，默认取当前仓库 gitee.com 远程，否则 git@gitee.com:<GITEE_REPO>.git
  GITHUB_GIT_URL      拉取 tag 的 GitHub 地址，默认取当前仓库 github.com 远程，否则 https://github.com/<GITHUB_REPO>.git
  GITEE_API           默认 https://gitee.com/api/v5
  GITHUB_API          默认 https://api.github.com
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
      const text = data && (data.message || data.error || data.error_description)
        ? (data.message || data.error || data.error_description)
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
      -H "User-Agent: adm-sync-gitee" \
      -H "Authorization: Bearer $GITHUB_TOKEN" \
      "$GITHUB_API$api_path" || true
  else
    curl -sS -L -o "$out_file" -w '%{http_code}' \
      -H "Accept: application/vnd.github+json" \
      -H "X-GitHub-Api-Version: 2022-11-28" \
      -H "User-Agent: adm-sync-gitee" \
      "$GITHUB_API$api_path" || true
  fi
}

gitee_get() {
  local api_path="$1"
  local out_file="$2"
  curl -sS -G -o "$out_file" -w '%{http_code}' \
    --data-urlencode "access_token=$GITEE_TOKEN" \
    "$GITEE_API$api_path" || true
}

find_remote_url() {
  local pattern="$1"
  git -C "$REPO_ROOT" config --get-regexp '^remote\..*\.url$' 2>/dev/null | awk -v pattern="$pattern" '$2 ~ pattern { print $2; exit }' || true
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

if [ "${1:-}" = "-h" ] || [ "${1:-}" = "--help" ]; then
  usage
  exit 0
fi

[ "$#" -le 1 ] || die "只支持一个可选参数：版本号或 tag"

for cmd in git curl node; do
  command -v "$cmd" >/dev/null 2>&1 || die "缺少依赖命令: $cmd"
done

[ -n "$GITEE_TOKEN" ] || die "请设置环境变量 GITEE_TOKEN（Gitee 私人令牌，勾选 projects 权限）"

case "$GITEE_MAX_ASSET_MB" in
  ''|*[!0-9]*) die "GITEE_MAX_ASSET_MB 必须是整数（0 表示不限制）" ;;
esac

git -C "$REPO_ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1 || die "请在 git 仓库内运行本脚本"

if [ -z "$GITHUB_GIT_URL" ]; then
  GITHUB_GIT_URL="$(find_remote_url 'github\.com')"
fi
if [ -z "$GITHUB_GIT_URL" ]; then
  GITHUB_GIT_URL="https://github.com/$GITHUB_REPO.git"
fi
if [ -z "$GITEE_GIT_URL" ]; then
  GITEE_GIT_URL="$(find_remote_url 'gitee\.com')"
fi
if [ -z "$GITEE_GIT_URL" ]; then
  GITEE_GIT_URL="git@gitee.com:$GITEE_REPO.git"
fi

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/adm-sync-gitee.XXXXXX")"
cd "$TMP_DIR"

info "校验 Gitee 仓库与令牌：$GITEE_REPO"
code=$(gitee_get "/repos/$GITEE_REPO" preflight.json)
if [ "$code" = "401" ] || [ "$code" = "403" ]; then
  die "GITEE_TOKEN 无效或无权限（HTTP $code）：$(api_error_text preflight.json)"
fi
if [ "$code" = "404" ]; then
  die "Gitee 仓库不存在或无权访问：$GITEE_REPO"
fi
[ "$code" = "200" ] || die "访问 Gitee 仓库失败（HTTP $code）：$(api_error_text preflight.json)"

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
if ! REMOTE_TAG_OBJECT=$(git -C "$REPO_ROOT" ls-remote "$GITEE_GIT_URL" "refs/tags/$TAG" 2>/dev/null | awk 'NR == 1 { print $1 }'); then
  die "无法访问 Gitee 仓库：$GITEE_GIT_URL"
fi
if [ -n "$REMOTE_TAG_OBJECT" ]; then
  if [ "$REMOTE_TAG_OBJECT" = "$LOCAL_TAG_OBJECT" ]; then
    info "Gitee 已存在 tag $TAG，跳过推送"
  else
    die "Gitee 已存在指向其他提交的 tag $TAG，脚本不会强制覆盖，请先手动处理"
  fi
else
  info "推送 tag $TAG 到 Gitee"
  if ! push_output=$(git -C "$REPO_ROOT" push "$GITEE_GIT_URL" "refs/tags/$TAG:refs/tags/$TAG" 2>&1); then
    die "推送 tag $TAG 到 Gitee 失败：$push_output"
  fi
fi

printf '%s' "$TAG" > tag_name.txt
printf '%s' "$RELEASE_NAME" > release_name.txt
printf '%s' "$RELEASE_BODY" > release_body.txt
BODY_FORM_FIELD="body@release_body.txt"
if [ -z "$RELEASE_BODY" ]; then
  BODY_FORM_FIELD="body="
fi

info "查询 Gitee Release：$TAG"
code=$(gitee_get "/repos/$GITEE_REPO/releases/tags/$(urlencode "$TAG")" gitee_release.json)
RELEASE_ID=""
if [ "$code" = "200" ]; then
  RELEASE_ID=$(jget gitee_release.json id || true)
fi
if [ -n "$RELEASE_ID" ]; then
  info "更新 Gitee Release（id=$RELEASE_ID）"
  code=$(curl -sS -X PATCH -o gitee_release.json -w '%{http_code}' \
    --data-urlencode "access_token=$GITEE_TOKEN" \
    --data-urlencode "tag_name@tag_name.txt" \
    --data-urlencode "name@release_name.txt" \
    --data-urlencode "$BODY_FORM_FIELD" \
    --data-urlencode "prerelease=$PRERELEASE" \
    "$GITEE_API/repos/$GITEE_REPO/releases/$RELEASE_ID" || true)
  [ "$code" = "200" ] || die "更新 Gitee Release 失败（HTTP $code）：$(api_error_text gitee_release.json)"
else
  if [ "$code" != "200" ] && [ "$code" != "404" ]; then
    die "查询 Gitee Release 失败（HTTP $code）：$(api_error_text gitee_release.json)"
  fi
  info "创建 Gitee Release：$TAG"
  code=$(curl -sS -X POST -o gitee_release.json -w '%{http_code}' \
    --data-urlencode "access_token=$GITEE_TOKEN" \
    --data-urlencode "tag_name@tag_name.txt" \
    --data-urlencode "name@release_name.txt" \
    --data-urlencode "$BODY_FORM_FIELD" \
    --data-urlencode "prerelease=$PRERELEASE" \
    --data-urlencode "target_commitish=$COMMIT_SHA" \
    "$GITEE_API/repos/$GITEE_REPO/releases" || true)
  [ "$code" = "201" ] || die "创建 Gitee Release 失败（HTTP $code）：$(api_error_text gitee_release.json)"
  RELEASE_ID=$(jget gitee_release.json id || true)
fi
[[ "$RELEASE_ID" =~ ^[0-9]+$ ]] || die "Gitee Release 响应缺少有效 id"

page=1
: > attaches.tsv
while :; do
  code=$(gitee_get "/repos/$GITEE_REPO/releases/$RELEASE_ID/attach_files?per_page=100&page=$page&direction=desc" att_files_page.json)
  [ "$code" = "200" ] || die "获取 Gitee Release 附件列表失败（HTTP $code）：$(api_error_text att_files_page.json)"
  page_count=$(node -e '
    const fs = require("fs");
    const list = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const rows = (Array.isArray(list) ? list : []).map((file) => [file.id, String(file.name).replace(/[\t\r\n]/g, " "), file.size].join("\t"));
    if (rows.length) fs.appendFileSync(process.argv[2], rows.join("\n") + "\n");
    process.stdout.write(String(rows.length));
  ' att_files_page.json attaches.tsv)
  if [ "$page_count" -lt 100 ]; then
    break
  fi
  page=$((page + 1))
done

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
  if [ "$GITEE_MAX_ASSET_MB" -gt 0 ]; then
    case "$size" in
      ''|*[!0-9]*) ;;
      *)
        max_bytes=$((GITEE_MAX_ASSET_MB * 1024 * 1024))
        if [ "$size" -gt "$max_bytes" ]; then
          info "跳过 $name（${size_mb}MB 超过 GITEE_MAX_ASSET_MB=${GITEE_MAX_ASSET_MB}）"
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
      "$GITEE_API/repos/$GITEE_REPO/releases/$RELEASE_ID/attach_files/$existing_id?access_token=$(urlencode "$GITEE_TOKEN")" || true)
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
  info "上传到 Gitee：$name"
  node -e '
    const fs = require("fs");
    const escaped = process.argv[2].replace(/\\/g, "\\\\").replace(/"/g, "\\\"");
    fs.writeFileSync(process.argv[1], "form = \"file=@" + process.argv[3] + ";filename=" + escaped + ";type=application/octet-stream\"\n");
  ' upload.cfg "$name" "$local_name"
  code=$(curl -sS -K upload.cfg -o upload_attach.json -w '%{http_code}' \
    -F "access_token=$GITEE_TOKEN" \
    "$GITEE_API/repos/$GITEE_REPO/releases/$RELEASE_ID/attach_files" || true)
  rm -f "$local_name"
  if [ "$code" = "201" ]; then
    uploaded=$((uploaded + 1))
    info "上传成功：$name"
  else
    info "上传失败（HTTP $code）：$name - $(api_error_text upload_attach.json)"
    failed=$((failed + 1))
  fi
done < assets.tsv

info "同步完成：tag=$TAG，Gitee Release id=$RELEASE_ID"
info "Gitee Releases 页面：https://gitee.com/$GITEE_REPO/releases"
info "附件结果：新上传 $uploaded，已存在跳过 $kept，超限跳过 $skipped，失败 $failed"
if [ "$skipped" -gt 0 ]; then
  info "因超过 ${GITEE_MAX_ASSET_MB}MB 未上传：$skipped_names"
fi
[ "$failed" -eq 0 ] || die "有 $failed 个附件同步失败"
