#!/bin/bash
# One-time setup of Velorn's AI video engine:
#   FastMetal-5B-QAD  (Wan 2.2 TI2V 5B, distilled + INT8 for Apple Silicon)
#   run by FastVideo's MLX runtime — https://github.com/hao-ai-lab/FastVideo
cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
ENGINE="ai-engine"
FV="$ENGINE/FastVideo"
MODEL="$ENGINE/models/FastMetal-5B-QAD"
TAE_URL="https://raw.githubusercontent.com/madebyollin/taehv/563f40bdc820ed86bcad72ea515ee48f06bd22ec/taew2_2.pth"
TAE_SHA="d053e216ca50e2bb837bbcd79b85f0366bea00e5938025572382a773b74c559a"
pause() { read -r -p "Press Enter to close"; }

echo ""
echo "Velorn · AI video engine setup — Wan 2.2 (FastMetal-5B)"
echo "------------------------------------------------------------"
echo "Downloads about 17 GB (video model ~5 GB, text encoder ~11 GB, runtime ~1.5 GB)."
echo ""

# Stop the old LTX engine if it is still running (frees its memory and the disk space of its deleted models)
for pid in $(lsof -nP -iTCP:8188 -sTCP:LISTEN -t 2>/dev/null); do kill "$pid" 2>/dev/null; done
sleep 2

FREE_GB=$(df -g . | awk 'NR==2 {print $4}')
echo "Free disk space here: ${FREE_GB} GB"
if [ ! -f "$MODEL/mlx_dit.json" ] && [ "${FREE_GB:-0}" -lt 20 ]; then
  echo "⚠️  About 20 GB free is needed. Free some space first (Trash, Downloads, old videos)."
  read -r -p "Type 'yes' to continue anyway, or press Enter to stop: " ans
  [ "$ans" = "yes" ] || exit 1
fi

# ---- Homebrew tools
if ! command -v brew >/dev/null 2>&1; then
  echo "Installing Homebrew — macOS will ask for YOUR Mac password (nothing shows while you type)."
  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" || { pause; exit 1; }
  [ -x /opt/homebrew/bin/brew ] && eval "$(/opt/homebrew/bin/brew shellenv)"
fi
command -v ffmpeg >/dev/null 2>&1 || { echo "Installing FFmpeg…"; yes | brew install ffmpeg; }
command -v uv >/dev/null 2>&1 || { echo "Installing uv (Python manager)…"; yes | brew install uv; }
command -v git >/dev/null 2>&1 || { echo "git is missing. Run: xcode-select --install"; pause; exit 1; }

# ---- FastVideo runtime
mkdir -p "$ENGINE/models"
if [ -d "$FV/.git" ]; then
  echo "Updating FastVideo…"; git -C "$FV" pull --ff-only || true
else
  echo "Downloading FastVideo (open source, Hao AI Lab @ UCSD)…"
  git clone --depth 1 https://github.com/hao-ai-lab/FastVideo.git "$FV" || { pause; exit 1; }
fi
if [ ! -x "$FV/.venv/bin/python" ]; then
  uv venv --python 3.12 --seed "$FV/.venv" || { echo "Could not create the Python 3.12 environment"; pause; exit 1; }
fi
echo "Installing the MLX runtime (a few minutes)…"
( cd "$FV" && uv pip install --python .venv/bin/python -e ".[mlx]" ) || { echo "Install failed"; pause; exit 1; }

# ---- Model weights (resumable)
echo "Downloading FastMetal-5B-QAD (resumes if interrupted)…"
export HF_XET_CHUNK_CACHE_SIZE_BYTES=0
if [ -x "$FV/.venv/bin/hf" ]; then
  "$FV/.venv/bin/hf" download FastVideo/FastMetal-5B-QAD --local-dir "$MODEL" --exclude "vae/*" \
    || { echo "Download failed — run this setup again to resume."; pause; exit 1; }
else
  "$FV/.venv/bin/huggingface-cli" download FastVideo/FastMetal-5B-QAD --local-dir "$MODEL" --exclude "vae/*" \
    || { echo "Download failed — run this setup again to resume."; pause; exit 1; }
fi

# ---- Tiny fast video decoder (TAEHV) used by the engine
TAE="$HOME/.cache/fastvideo/taehv/taew2_2.pth"
if [ ! -f "$TAE" ]; then
  mkdir -p "$(dirname "$TAE")"
  curl -L --fail --retry 3 -o "$TAE.tmp" "$TAE_URL" && \
    [ "$(shasum -a 256 "$TAE.tmp" | awk '{print $1}')" = "$TAE_SHA" ] && mv "$TAE.tmp" "$TAE" || rm -f "$TAE.tmp"
fi

# ---- Old LTX engine is no longer needed
if [ -d "$ENGINE/ComfyUI" ]; then
  echo "(The old LTX/ComfyUI engine stays installed but is no longer used.)"
fi

echo ""
echo "Checking your Ollama models…"
if command -v ollama >/dev/null 2>&1; then
  ollama list 2>/dev/null | grep -q "gemma3:4b" || ollama pull gemma3:4b
else
  echo "Ollama not found — install it from https://ollama.com for prompt writing and AI Assist."
fi

echo ""
if [ -f "$MODEL/mlx_dit.json" ]; then
  echo "✅ Done! Close this window and open Velorn — prompts now use Wan 2.2 (FastMetal-5B)."
else
  echo "❌ The model files are incomplete — run this setup again."
fi
echo "   (License: FastMetal / Wan 2.2 weights are Apache-2.0.)"
pause
