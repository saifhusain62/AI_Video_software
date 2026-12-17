#!/bin/bash
# One-time setup of the local AI video engine:
#   ComfyUI  +  LTX-Video 2B 0.9.6 distilled  +  T5-XXL fp8 text encoder
cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
set -o pipefail
ENGINE="ai-engine"
COMFY="$ENGINE/ComfyUI"
LTX_URL="https://huggingface.co/Lightricks/LTX-Video/resolve/main/ltxv-2b-0.9.6-distilled-04-25.safetensors"
T5_URL="https://huggingface.co/comfyanonymous/flux_text_encoders/resolve/main/t5xxl_fp8_e4m3fn.safetensors"
pause() { read -r -p "Press Enter to close"; }

echo ""
echo "Velorn · AI video engine setup"
echo "------------------------------------------------------------"
echo "This downloads about 12 GB (ComfyUI + PyTorch ≈ 1.5 GB,"
echo "LTX-Video 2B ≈ 6 GB, T5 text encoder ≈ 5 GB)."
echo ""

FREE_GB=$(df -g . | awk 'NR==2 {print $4}')
echo "Free disk space here: ${FREE_GB} GB"
if [ "${FREE_GB:-0}" -lt 15 ]; then
  echo "⚠️  You need at least 15 GB free (models + room for your videos)."
  echo "   Free up some space first (empty Trash, delete old downloads)."
  read -r -p "Type 'yes' to continue anyway, or press Enter to stop: " ans
  [ "$ans" = "yes" ] || exit 1
fi

# ---- Homebrew + FFmpeg (needed for exporting and for AI clip encoding)
if ! command -v brew >/dev/null 2>&1; then
  echo ""
  echo "Installing Homebrew (Mac package manager). macOS will ask for YOUR Mac password below —"
  echo "type it and press Enter (nothing shows while you type)."
  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" || { echo "Homebrew install failed"; pause; exit 1; }
  [ -x /opt/homebrew/bin/brew ] && eval "$(/opt/homebrew/bin/brew shellenv)"
  [ -x /usr/local/bin/brew ] && eval "$(/usr/local/bin/brew shellenv)"
fi
if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "Installing FFmpeg…"
  brew install ffmpeg || echo "⚠️  FFmpeg install failed — run 'brew install ffmpeg' later."
fi

if ! command -v git >/dev/null 2>&1; then
  echo "git is missing. Run:  xcode-select --install   then start this setup again."; pause; exit 1
fi

PY=""
for c in /opt/homebrew/bin/python3.12 /opt/homebrew/bin/python3.11 /opt/homebrew/bin/python3.13 /usr/local/bin/python3.12 /usr/local/bin/python3.11 /opt/homebrew/bin/python3; do
  if [ -x "$c" ] && "$c" -c "import sys; sys.exit(0 if (3,10) <= sys.version_info[:2] <= (3,13) else 1)" 2>/dev/null; then PY="$c"; break; fi
done
if [ -z "$PY" ]; then
  if command -v brew >/dev/null 2>&1; then
    echo "Installing Python 3.12 with Homebrew…"
    brew install python@3.12 && PY="$(brew --prefix)/bin/python3.12"
  fi
fi
if [ -z "$PY" ]; then
  echo "ComfyUI needs Python 3.10–3.13. Install Homebrew (https://brew.sh), then:  brew install python@3.12"
  pause; exit 1
fi
echo "Using $($PY --version)"

mkdir -p "$ENGINE"
if [ -d "$COMFY/.git" ]; then
  echo "Updating ComfyUI…"; git -C "$COMFY" pull --ff-only || true
else
  echo "Downloading ComfyUI…"; git clone --depth 1 https://github.com/comfyanonymous/ComfyUI.git "$COMFY" || { pause; exit 1; }
fi

if [ ! -x "$COMFY/.venv/bin/python" ]; then "$PY" -m venv "$COMFY/.venv" || { pause; exit 1; }; fi
echo "Installing PyTorch (Apple GPU / MPS) and ComfyUI requirements…"
"$COMFY/.venv/bin/python" -m pip install --upgrade pip >/dev/null
"$COMFY/.venv/bin/python" -m pip install torch torchvision torchaudio || { echo "PyTorch install failed"; pause; exit 1; }
"$COMFY/.venv/bin/python" -m pip install -r "$COMFY/requirements.txt" || { echo "ComfyUI requirements failed"; pause; exit 1; }

download() {  # url  destination   (resumable)
  local url="$1" dest="$2"
  if [ -f "$dest" ] && [ ! -f "$dest.part" ]; then echo "✓ $(basename "$dest") already downloaded"; return 0; fi
  echo "Downloading $(basename "$dest")…"
  mkdir -p "$(dirname "$dest")"
  touch "$dest.part"
  curl -L --fail --retry 5 --retry-delay 3 -C - -o "$dest.tmp" "$url" || { echo "Download failed — run this setup again to resume."; return 1; }
  mv "$dest.tmp" "$dest" && rm -f "$dest.part"
}
download "$LTX_URL" "$COMFY/models/checkpoints/ltxv-2b-0.9.6-distilled-04-25.safetensors" || { pause; exit 1; }
download "$T5_URL" "$COMFY/models/text_encoders/t5xxl_fp8_e4m3fn.safetensors" || { pause; exit 1; }

echo ""
echo "Checking your Ollama models…"
if command -v ollama >/dev/null 2>&1; then
  ollama list 2>/dev/null | grep -q "gemma3:4b" || ollama pull gemma3:4b
  ollama list 2>/dev/null | grep -q "qwen3-vl:4b" || ollama pull qwen3-vl:4b
else
  echo "Ollama not found — install it from https://ollama.com for prompt writing and AI Assist."
fi

echo ""
echo "✅ Done! Close this window and open Velorn.command — the AI video engine starts automatically."
echo "   (License: LTX-Video weights use the LTX-Video Open Weights License — check it before commercial use.)"
pause