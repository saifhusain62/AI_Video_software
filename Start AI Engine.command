#!/bin/bash
# Starts only the AI video engine (ComfyUI). Velorn.command already does this for you.
cd "$(dirname "$0")/ai-engine/ComfyUI" 2>/dev/null || { echo "Run 'Setup AI Models.command' first."; read -r -p "Press Enter"; exit 1; }
export PYTORCH_ENABLE_MPS_FALLBACK=1
echo "AI video engine running at http://127.0.0.1:8188 — keep this window open."
exec .venv/bin/python main.py --listen 127.0.0.1 --port 8188 --disable-auto-launch
