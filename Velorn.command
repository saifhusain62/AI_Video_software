#!/bin/bash
# Velorn — double-click to open the editor. Close this window to quit.
cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
URL="http://127.0.0.1:5178"
LOG_DIR="workspace"; mkdir -p "$LOG_DIR"

open_app() {
  for b in "Google Chrome" "Microsoft Edge" "Brave Browser" "Chromium"; do
    if [ -d "/Applications/$b.app" ] || [ -d "$HOME/Applications/$b.app" ]; then
      open -na "$b" --args --app="$URL" --window-size=1512,920 && return
    fi
  done
  open "$URL"
}

echo ""
echo "  ██╗   ██╗███████╗██╗      ██████╗ ██████╗ ███╗   ██╗"
echo "  ██║   ██║██╔════╝██║     ██╔═══██╗██╔══██╗████╗  ██║"
echo "  ╚██╗ ██╔╝█████╗  ██║     ██║   ██║██████╔╝██╔██╗ ██║"
echo "   ╚████╔╝ ██╔══╝  ██║     ██║   ██║██╔══██╗██║╚██╗██║"
echo "    ╚██╔╝  ███████╗███████╗╚██████╔╝██║  ██║██║ ╚████║"
echo "     ╚═╝   ╚══════╝╚══════╝ ╚═════╝ ╚═╝  ╚═╝╚═╝  ╚═══╝   AI video editor"
echo ""

if curl -s -o /dev/null "$URL/api/status"; then
  echo "Velorn is already running — opening it."
  open_app
  exit 0
fi

# ---- Python
PY=""
for c in /opt/homebrew/bin/python3.12 /opt/homebrew/bin/python3.11 /opt/homebrew/bin/python3 /usr/local/bin/python3 /usr/bin/python3; do
  if [ -x "$c" ] && "$c" -c "import sys; sys.exit(0 if sys.version_info >= (3,9) else 1)" 2>/dev/null; then PY="$c"; break; fi
done
if [ -z "$PY" ]; then
  echo "Python 3.9+ was not found. Install it with:  xcode-select --install   (or: brew install python@3.11)"
  read -r -p "Press Enter to close"; exit 1
fi

if [ ! -x ".venv/bin/python" ]; then
  echo "First start: setting up (about 1 minute)…"
  "$PY" -m venv .venv || { read -r -p "Could not create the Python environment. Press Enter"; exit 1; }
fi
if [ ! -f ".venv/.deps-ok" ] || [ "backend/requirements.txt" -nt ".venv/.deps-ok" ]; then
  .venv/bin/python -m pip install -q --upgrade pip >/dev/null 2>&1
  .venv/bin/python -m pip install -q -r backend/requirements.txt && touch .venv/.deps-ok \
    || { read -r -p "Installing Python packages failed (check your internet). Press Enter"; exit 1; }
fi

# ---- FFmpeg
if ! command -v ffmpeg >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    echo "Installing FFmpeg (one time, a few minutes)…"
    brew install ffmpeg
  else
    echo "⚠️  FFmpeg is missing — exporting won't work."
    echo "   Install Homebrew from https://brew.sh then run:  brew install ffmpeg"
  fi
fi

# ---- Ollama (prompt writing, AI assist)
if ! curl -s -o /dev/null http://127.0.0.1:11434/api/tags; then
  if [ -d "/Applications/Ollama.app" ]; then open -ga Ollama; fi
fi

# ---- AI video engine (ComfyUI + LTX-Video), if installed
COMFY_PID=""
if [ -x "ai-engine/ComfyUI/.venv/bin/python" ] && ! curl -s -o /dev/null http://127.0.0.1:8188/system_stats; then
  echo "Starting the AI video engine in the background (log: workspace/ai-engine.log)…"
  ( cd ai-engine/ComfyUI && PYTORCH_ENABLE_MPS_FALLBACK=1 exec .venv/bin/python main.py --listen 127.0.0.1 --port 8188 --disable-auto-launch ) > "$LOG_DIR/ai-engine.log" 2>&1 &
  COMFY_PID=$!
fi

# ---- Velorn server
.venv/bin/python backend/server.py &
SERVER_PID=$!
cleanup() {
  kill "$SERVER_PID" 2>/dev/null
  [ -n "$COMFY_PID" ] && kill "$COMFY_PID" 2>/dev/null
}
trap cleanup EXIT INT TERM

for _ in $(seq 1 60); do
  curl -s -o /dev/null "$URL/api/status" && break
  sleep 0.5
done
open_app
echo "Velorn is open. Keep this window open while you edit — close it to quit."
wait "$SERVER_PID"
