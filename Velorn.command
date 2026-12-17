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

# An older Velorn server still running? Stop it so the newest version (and the AI engine) start cleanly.
OLD_PIDS=$(lsof -nP -iTCP:5178 -sTCP:LISTEN -t 2>/dev/null)
for pid in $OLD_PIDS; do
  if ps -o command= -p "$pid" | grep -q "backend/server.py"; then
    echo "Restarting Velorn (stopping the previous copy, pid $pid)…"
    kill "$pid" 2>/dev/null
  fi
done
for _ in $(seq 1 20); do curl -s -o /dev/null "$URL/api/status" || break; sleep 0.5; done
if curl -s -o /dev/null "$URL/api/status"; then
  echo "Another program is using port 5178 — opening it as Velorn."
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

# ---- AI video engine: the Velorn server starts and watches it (log: workspace/ai-engine.log)

# ---- Velorn server
.venv/bin/python backend/server.py &
SERVER_PID=$!
cleanup() {
  kill "$SERVER_PID" 2>/dev/null   # the server also stops the AI engine it started
}
trap cleanup EXIT INT TERM

for _ in $(seq 1 60); do
  curl -s -o /dev/null "$URL/api/status" && break
  sleep 0.5
done
open_app
echo "Velorn is open. Keep this window open while you edit — close it to quit."
wait "$SERVER_PID"
