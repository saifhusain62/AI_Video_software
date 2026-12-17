# Velorn — local AI video editor

A CapCut-style video editor that runs entirely on your Mac. No account, no login, no cloud.

- **Editor:** React (timeline, preview, inspector), served by a local Python (FastAPI) server
- **Rendering:** FFmpeg (transitions, filters, motion, text, music mixing → MP4 up to 4K)
- **AI prompt writing & AI Assist:** Ollama (`gemma3:4b` for text, `qwen3-vl:4b` for vision)
- **AI video generation:** LTX-Video 2B 0.9.6 distilled, run by ComfyUI on the Apple GPU

## Quick start

1. Double-click **`Velorn.app`** (or `Velorn.command`).
   The first start sets itself up (about 1 minute) and installs FFmpeg with Homebrew if needed.
   The editor opens in its own window. Keep the Terminal window open while you edit; close it to quit.
2. To generate AI video, run **`Setup AI Models.command`** once (≈12 GB download).
   After that, Velorn starts the AI video engine automatically.
3. Open the **Ollama** app so prompt writing and AI Assist work.

> If macOS says a file can't be opened: right-click it → **Open**, or run `chmod +x *.command` in this folder.

## What you can do

| Area | Features |
|---|---|
| Media | Import video/photos/music (drag & drop), auto-preview for HEVC/MKV etc., hover preview, snapshots |
| Timeline | Magnetic main track, drag to reorder, trim handles, split (S), duplicate (⌘D), delete, undo/redo, snapping, zoom, text and audio tracks |
| Clip | Speed 0.1–8×, volume/mute, Fit / Fill / Blur-fill canvas, flip, 10 colour filters, brightness/contrast/saturation |
| Motion | Ken Burns zoom in/out, pan left/right/up/down, fade in/out |
| Transitions | Cross fade, dissolve, dip to black, flash, slides, wipe, circle, smooth, zoom, radial, pixelize, blur |
| Text | 6 templates, 4 fonts, outline/box/shadow styles, fade & slide-up animation, drag on the preview |
| AI Video | Idea → pro prompt (Ollama) → LTX-Video clip; start from a photo, the playhead frame, or continue a clip; optional 2× upscale + motion smoothing |
| AI Assist | Type edits ("make it a 9:16 reel with fades") → applied to the timeline; scene analysis with the vision model → "Keep best parts" |
| Export | MP4 H.264/AAC, 720p–4K, 24–60 fps, 16:9 · 9:16 · 1:1 · 4:5 · 4:3 · 21:9 |

## Honest limits (16 GB Mac)

- LTX-Video 2B makes **short clips (about 2–4 s) at low resolution**. Use the *Fast* preset first.
  Close browsers/other apps and watch Activity Monitor → Memory Pressure.
- Each generation takes minutes, not seconds. The first one also loads the model.
- Ollama models don't generate video; they write prompts, plan edits and judge shots.

## Where things are

- `workspace/media` — imported and generated clips
- `workspace/projects` — your projects (autosaved)
- `workspace/exports` — finished videos
- `ai-engine/ComfyUI` — the AI video engine and its models (after setup)
- `workspace/ai-engine.log` — AI engine log if generation fails

## Settings

Click the ⚙︎ icon at the top right to change Ollama/ComfyUI addresses or models.

## Developing

```bash
cd frontend
npm install
npm run dev      # http://localhost:5173 (needs the server running: .venv/bin/python backend/server.py)
npm run build    # writes the built UI to ../app
```

## License note

LTX-Video weights use the **LTX-Video Open Weights License**. Read it on
https://huggingface.co/Lightricks/LTX-Video before using generated videos commercially.
