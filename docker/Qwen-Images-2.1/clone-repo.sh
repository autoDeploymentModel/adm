#!/bin/sh
set -eu

REF="$1"
DEST="$2"
PRIMARY_URL="$3"
SEED_DIR="${4:-}"
MIRROR_PREFIXES="${GIT_MIRROR_PREFIXES:-https://ghfast.top/ https://ghproxy.net/ https://gh-proxy.com/}"

if [ -n "$SEED_DIR" ] && [ -d "$SEED_DIR" ] && [ -n "$(ls -A "$SEED_DIR" 2>/dev/null)" ]; then
    if [ -n "$(ls -A "$DEST" 2>/dev/null)" ]; then
        echo "[git-clone] 目标目录已由预置源码填充，跳过: $DEST"
    else
        echo "[git-clone] 使用预置源码（不联网）: $SEED_DIR → $DEST"
        mkdir -p "$DEST"
        cp -a "$SEED_DIR/." "$DEST/"
    fi
    exit 0
fi

try_clone() {
    url="$1"
    echo "[git-clone] 尝试: $url（分支 $REF）"
    rm -rf "$DEST"
    mkdir -p "$(dirname "$DEST")"
    if git -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=30 \
        clone --depth 1 --single-branch --branch "$REF" "$url" "$DEST"; then
        return 0
    fi
    if ls_out="$(git ls-remote --heads "$url" "$REF" 2>/dev/null)"; then
        if [ -n "$ls_out" ]; then
            return 1
        fi
        echo "[git-clone] 远端没有分支 $REF，改用默认分支重试: $url" >&2
        rm -rf "$DEST"
        mkdir -p "$(dirname "$DEST")"
        git -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=30 \
            clone --depth 1 --single-branch "$url" "$DEST"
        return $?
    fi
    return 1
}

set -- "$PRIMARY_URL"
for prefix in $MIRROR_PREFIXES; do
    set -- "$@" "$prefix$PRIMARY_URL"
done

ok=0
for url in "$@"; do
    [ -n "$url" ] || continue
    if try_clone "$url"; then
        ok=1
        break
    fi
    echo "[git-clone] 失败，尝试下一个地址…" >&2
done

if [ "$ok" != "1" ]; then
    echo "[git-clone] 所有地址均克隆失败: $PRIMARY_URL" >&2
    echo "[git-clone] 可改用 --build-arg COMFYUI_REPO / COMFYUI_GGUF_REPO 指定可用仓库地址，或 --build-arg GIT_MIRROR_PREFIXES 换镜像前缀" >&2
    exit 1
fi
