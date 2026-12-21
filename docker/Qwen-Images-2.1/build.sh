#!/bin/sh
set -eu

USE_PROXY="${USE_PROXY:-1}"
PROXY="${PROXY:-http://host.docker.internal:10809}"
NO_PROXY_HOSTS="${NO_PROXY_HOSTS:-hf-mirror.com}"
HF_ENDPOINT="${HF_ENDPOINT:-https://hf-mirror.com}"
if [ "$USE_PROXY" != "0" ]; then
    PIP_INDEX_URL="${PIP_INDEX_URL:-https://pypi.org/simple}"
    PIP_EXTRA_INDEX_URL="${PIP_EXTRA_INDEX_URL:-https://pypi.org/simple}"
else
    PIP_INDEX_URL="${PIP_INDEX_URL:-https://mirrors.cloud.tencent.com/pypi/simple/}"
    PIP_EXTRA_INDEX_URL="${PIP_EXTRA_INDEX_URL:-https://pypi.org/simple}"
fi

HERE=$(cd "$(dirname "$0")" && pwd)

if [ -e /proc/version ] && grep -qi microsoft /proc/version 2>/dev/null; then
    echo "[build] 提示: 当前在 WSL 里执行。若卡在 docker.io 元数据解析（i/o timeout），" >&2
    echo "[build]       请改用 Windows 的 Git Bash 执行本脚本（Docker Desktop 的网络/代理设置才生效）" >&2
fi

if [ "${KEEP_DOCKER_CREDS:-0}" != "1" ]; then
    _cfg="${DOCKER_CONFIG:-$HOME/.docker}/config.json"
    if [ -f "$_cfg" ]; then
        _helper=$(sed -n 's/.*"credsStore"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$_cfg" | head -n 1)
        if [ -n "$_helper" ] && ! "docker-credential-$_helper" version >/dev/null 2>&1; then
            echo "[build] 凭证助手 docker-credential-$_helper 无法执行 → 本次构建改用去掉 credsStore 的临时配置"
            _tmpcfg=$(mktemp -d)
            if command -v python3 >/dev/null 2>&1 || command -v python >/dev/null 2>&1; then
                _py=$(command -v python3 || command -v python)
                "$_py" - "$_cfg" "$_tmpcfg/config.json" <<'PY'
import json, sys
src, dst = sys.argv[1], sys.argv[2]
cfg = json.load(open(src))
cfg.pop("credsStore", None)
cfg.pop("credHelpers", None)
json.dump(cfg, open(dst, "w"), indent=2)
PY
            else
                printf '{}\n' > "$_tmpcfg/config.json"
            fi
            DOCKER_CONFIG="$_tmpcfg"
            export DOCKER_CONFIG
        fi
    fi
fi

TAG="${1:-comfyui-qwen-image-2.1:latest}"
if [ $# -gt 0 ]; then
    shift
fi

has_models() {
    docker run --rm --entrypoint sh "$1" -c 'ls /opt/ComfyUI/models/diffusion_models/*.gguf >/dev/null 2>&1' >/dev/null 2>&1
}

seed="${MODELS_SEED_IMAGE:-}"
if [ -z "$seed" ]; then
    for img in $(docker images --format '{{.Repository}}:{{.Tag}}' | grep -F 'comfyui-qwen-image-2.1' || true); do
        if has_models "$img"; then
            seed="$img"
            break
        fi
    done
fi

if [ -z "$seed" ] && [ -s "$HERE/models/qwen-image-2.1-Q4_K_M.gguf" ]; then
    base="$(docker images --format '{{.Repository}}:{{.Tag}}' | grep -E '^pytorch/pytorch:' | head -n 1 || true)"
    if [ -n "$base" ]; then
        seed_image="comfyui-qwen-models:seed"
        echo "[build] 用 models/ 目录生成种子镜像 $seed_image（一次性，之后可直接复用）"
        cid="$(docker create --entrypoint sh "$base" \
            -c 'mkdir -p /opt/ComfyUI/models/diffusion_models /opt/ComfyUI/models/text_encoders /opt/ComfyUI/models/vae')"
        docker cp "$HERE/models/qwen-image-2.1-Q4_K_M.gguf" "$cid:/opt/ComfyUI/models/diffusion_models/"
        docker cp "$HERE/models/text_encoders/." "$cid:/opt/ComfyUI/models/text_encoders/"
        docker cp "$HERE/models/vae/." "$cid:/opt/ComfyUI/models/vae/"
        docker commit "$cid" "$seed_image" >/dev/null
        docker rm -f "$cid" >/dev/null
        seed="$seed_image"
    else
        echo "[build] 本地没有 pytorch/pytorch 基础镜像，无法从 models/ 生成种子镜像" >&2
    fi
fi

if [ -n "$seed" ]; then
    echo "[build] 模型种子镜像: $seed（本次构建不会下载模型）"
    set -- --build-arg "MODELS_SEED_IMAGE=$seed" "$@"
else
    echo "[build] 没有可用的模型种子（本地无含模型镜像、models/ 为空）→ 本次构建会联网下载模型" >&2
fi

if [ -n "$(ls -A "$HERE/sources/ComfyUI" 2>/dev/null)" ]; then
    echo "[build] 源码: 使用预置 sources/（不克隆）"
else
    echo "[build] 源码: sources/ 为空 → 构建时联网克隆 ComfyUI"
fi

echo "[build] 目标镜像: $TAG"

set -- --build-arg "PIP_INDEX_URL=$PIP_INDEX_URL" \
       --build-arg "PIP_EXTRA_INDEX_URL=$PIP_EXTRA_INDEX_URL" \
       --build-arg "HF_ENDPOINT=$HF_ENDPOINT" \
       "$@"
if [ "$USE_PROXY" != "0" ]; then
    echo "[build] 网络: 走代理 $PROXY（$NO_PROXY_HOSTS 直连不走代理）；pip 官方源; 模型端点 $HF_ENDPOINT"
    set -- --build-arg "http_proxy=$PROXY" \
           --build-arg "https_proxy=$PROXY" \
           --build-arg "no_proxy=$NO_PROXY_HOSTS" \
           "$@"
else
    echo "[build] 网络: 不走代理（USE_PROXY=0）；pip 腾讯云镜像; 模型端点 $HF_ENDPOINT"
fi

exec docker buildx build --provenance=false --sbom=false "$@" -t "$TAG" "$HERE"
