"""FastMetal-5B-QAD (Wan 2.2 TI2V 5B, DMD-distilled, INT8) via FastVideo's MLX runtime.

Open-source: https://github.com/hao-ai-lab/FastVideo  ·  weights: huggingface.co/FastVideo/FastMetal-5B-QAD
Pipeline (one subprocess per clip, so memory is fully released afterwards):
UMT5 text encode (CPU) -> MLX Wan2.2 DiT, 3 denoising steps -> MLX TAEHV decode -> mp4
"""
from __future__ import annotations

import json
import os
import random
import re
import subprocess
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from core import ROOT, TMP_DIR, WORKSPACE, new_id

ENGINE_DIR = ROOT / "ai-engine"
FV_DIR = ENGINE_DIR / "FastVideo"
MODEL_DIR = ENGINE_DIR / "models" / "FastMetal-5B-QAD"
SCRIPT = FV_DIR / "examples" / "inference" / "basic" / "mlx_wan22_generate.py"
LOG_PATH = WORKSPACE / "wan-engine.log"
_run_lock = threading.Lock()
_current: Dict[str, Any] = {"proc": None, "job": None, "cancelled": False}
ENCODER = Path(__file__).resolve().parent / "wan_encode.py"


def cancel(job_id: str) -> bool:
    job, proc = _current.get("job"), _current.get("proc")
    if job is not None and job.id == job_id and proc is not None and proc.poll() is None:
        _current["cancelled"] = True
        proc.terminate()
        try:
            proc.wait(timeout=8)
        except Exception:
            proc.kill()
        return True
    return False


def _run(cmd: List[str], env: Dict[str, str], log, on_line) -> int:
    proc = subprocess.Popen(cmd, cwd=str(FV_DIR), stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            text=True, env=env, bufsize=1)
    _current["proc"] = proc
    assert proc.stdout is not None
    for line in proc.stdout:
        log.write(line)
        on_line(line)
    return proc.wait()

# 16 GB-friendly sizes (multiples of 32). Wan 2.2 5B is 720p-native.
SIZES = {
    "fast": {"landscape": (448, 832), "portrait": (832, 448), "square": (512, 512)},
    "balanced": {"landscape": (576, 1024), "portrait": (1024, 576), "square": (640, 640)},
    "high": {"landscape": (704, 1280), "portrait": (1280, 704), "square": (768, 768)},
}


def python() -> Optional[str]:
    p = FV_DIR / ".venv" / "bin" / "python"
    return str(p) if p.exists() else None


def installed() -> bool:
    return bool(python()) and SCRIPT.exists() and (MODEL_DIR / "mlx_dit.json").exists() \
        and (MODEL_DIR / "text_encoder").is_dir()


def busy() -> bool:
    return _run_lock.locked()


def _frames_for(seconds: float) -> int:
    seconds = max(1.0, min(5.0, float(seconds)))
    return int(round(seconds * 24 / 4)) * 4 + 1  # Wan needs 4n+1 frames


def _shape_from(w: int, h: int) -> str:
    if abs(w - h) < 32:
        return "square"
    return "portrait" if h > w else "landscape"


STAGES = [
    (re.compile(r"latent"), 0.08, "Preparing"),
    (re.compile(r"prompt encoded"), 0.40, "Prompt understood — loading the video model"),
    (re.compile(r"DiT loaded"), 0.50, "Generating frames"),
    (re.compile(r"denoise .* steps"), 0.85, "Decoding video"),
    (re.compile(r"decoded via"), 0.95, "Saving"),
]


def generate(params: Dict[str, Any], job: Any) -> Path:
    """Run one generation and return the path of the finished mp4."""
    if not installed():
        raise RuntimeError("The Wan video engine is not installed. Double-click 'Setup AI Models.command'.")
    quality = params.get("quality") or "fast"
    w0, h0 = int(params.get("width") or 832), int(params.get("height") or 448)
    shape = params.get("shape") or _shape_from(w0, h0)
    h, w = SIZES.get(quality, SIZES["fast"]).get(shape, SIZES["fast"]["landscape"])
    seconds = params.get("seconds") or (int(params.get("frames") or 73) / 24.0)
    frames = _frames_for(seconds)
    seed = params.get("seed")
    seed = int(seed) if seed not in (None, "", -1) else random.randint(1, 2 ** 31 - 1)

    work = TMP_DIR / ("wan_" + new_id())
    work.mkdir(parents=True, exist_ok=True)
    out = work / "clip.mp4"
    metrics = work / "metrics.json"
    cmd: List[str] = [
        python(), str(SCRIPT),
        "--mlx-checkpoint", str(MODEL_DIR),
        "--text-encoder-root", str(MODEL_DIR),
        "--prompt", str(params["prompt"]),
        "--height", str(h), "--width", str(w),
        "--num-frames", str(frames), "--fps", "24",
        "--seed", str(seed),
        "--output-path", str(out),
        "--metrics-json", str(metrics),
    ]
    env = dict(os.environ)
    env["PYTORCH_ENABLE_MPS_FALLBACK"] = "1"
    env["TOKENIZERS_PARALLELISM"] = "false"
    env["PYTHONUNBUFFERED"] = "1"
    env["HF_HUB_OFFLINE"] = "0"

    if busy():
        job.update(0.02, "Waiting for the previous clip to finish…")
    with _run_lock:
        _current.update(job=job, cancelled=False)
        job.update(0.04, "Starting the Wan 2.2 engine (%dx%d, %d frames)" % (w, h, frames))
        LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
        start = time.time()
        tail: List[str] = []
        state = {"p": 0.04, "label": "Starting"}
        with open(LOG_PATH, "a", buffering=1) as log:
            log.write("\n===== %s · %s =====\n" % (time.strftime("%Y-%m-%d %H:%M:%S"), params["prompt"][:200]))

            # 1) low-memory prompt encoding (fills FastVideo's prompt cache)
            def enc_line(line: str) -> None:
                m = re.search(r"block (\d+)/(\d+)", line)
                if m:
                    job.update(0.05 + 0.3 * int(m.group(1)) / int(m.group(2)),
                               "Understanding your prompt… %ds" % int(time.time() - start))
                elif "cache hit" in line:
                    job.update(0.35, "Prompt already understood")

            enc_code = _run([python(), str(ENCODER), "--model-root", str(MODEL_DIR), "--prompt", str(params["prompt"])],
                            env, log, enc_line)
            if _current["cancelled"]:
                raise RuntimeError("Cancelled")
            if enc_code != 0:
                log.write("[velorn] low-memory encoder failed (code %s); FastVideo will encode itself\n" % enc_code)

            # 2) video generation (hits the prompt cache, so UMT5 is skipped)
            def gen_line(line: str) -> None:
                tail.append(line.rstrip())
                del tail[:-25]
                for rx, p, name in STAGES:
                    if rx.search(line) and p > state["p"]:
                        state["p"], state["label"] = p, name
                job.update(max(state["p"], 0.36), "%s… %ds" % (state["label"], int(time.time() - start)))

            code = _run(cmd, env, log, gen_line)
        _current.update(proc=None, job=None)
        if _current["cancelled"]:
            raise RuntimeError("Cancelled")
    if code != 0 or not out.exists():
        text = "\n".join(tail).lower()
        if code in (-9, 137) or "killed" in text or "out of memory" in text or "insufficient memory" in text:
            raise RuntimeError("Your Mac ran out of memory while making the clip. Close Docker, Chrome tabs and "
                               "other apps, choose Fast quality and 2–3 seconds, then try again.")
        last = next((l for l in reversed(tail) if l.strip()), "unknown error")
        raise RuntimeError("Wan engine failed: %s (details: workspace/wan-engine.log)" % last[:300])
    try:
        info = json.loads(metrics.read_text())
    except Exception:
        info = {}
    job.result_meta = {"seed": seed, "size": "%dx%d" % (w, h), "frames": frames, "metrics": info}
    return out
