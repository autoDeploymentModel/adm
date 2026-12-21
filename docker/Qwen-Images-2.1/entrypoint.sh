#!/bin/sh
set -eu

cd /opt/ComfyUI

LISTEN="${COMFYUI_LISTEN:-0.0.0.0}"
PORT="${COMFYUI_PORT:-8188}"

PY="${COMFYUI_PYTHON:-}"
if [ -z "$PY" ]; then
    if command -v python >/dev/null 2>&1; then
        PY=python
    else
        PY=python3
    fi
fi

SEED_DIR=/opt/ComfyUI/adm-workflows
if [ -d "$SEED_DIR" ]; then
    mkdir -p /opt/ComfyUI/user/default/workflows
    for f in "$SEED_DIR"/*.json; do
        [ -e "$f" ] || continue
        name="$(basename "$f")"
        if [ ! -e "/opt/ComfyUI/user/default/workflows/$name" ]; then
            cp "$f" "/opt/ComfyUI/user/default/workflows/$name"
            echo "[comfyui] 已装载内置工作流: $name"
        fi
    done
fi

SETTINGS_FILE=/opt/ComfyUI/user/default/comfy.settings.json
if [ ! -e "$SETTINGS_FILE" ]; then
    mkdir -p "$(dirname "$SETTINGS_FILE")"
    printf '{\n  "Comfy.TutorialCompleted": true\n}\n' > "$SETTINGS_FILE"
    echo "[comfyui] 已写入默认界面设置（跳过新手引导）"
fi

PINNED_MEMORY="${COMFYUI_PINNED_MEMORY:-auto}"
EXTRA_ARGS=""
WSL_DETECTED=0
if [ -e /usr/lib/wsl/lib/libcuda.so ] || grep -qi microsoft /proc/version 2>/dev/null; then
    WSL_DETECTED=1
fi
case "$PINNED_MEMORY" in
    1|true|yes|on)
        ;;
    *)
        if [ "$WSL_DETECTED" = "1" ] || [ "$PINNED_MEMORY" = "0" ] || [ "$PINNED_MEMORY" = "false" ]; then
            case " $* " in
                *" --disable-pinned-memory "*) ;;
                *)
                    EXTRA_ARGS="--disable-pinned-memory"
                    echo "[comfyui] 已追加 --disable-pinned-memory（WSL2 下 cudaHostRegister 会导致第二次生成卡死；COMFYUI_PINNED_MEMORY=1 可强制保留）"
                    ;;
            esac
        fi
        ;;
esac

echo "[comfyui] 提示：左侧「工作流」里有内置的 adm-qwen-image-2.1-t2i（文生图）与 adm-qwen-image-2.1-image-edit（图生图/改图）"
echo "[comfyui] ${PY} main.py --listen ${LISTEN} --port ${PORT} ${EXTRA_ARGS} $*"

exec "$PY" main.py --listen "$LISTEN" --port "$PORT" $EXTRA_ARGS "$@"
