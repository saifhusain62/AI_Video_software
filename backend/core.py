"""Shared paths, settings, job registry and ffmpeg helpers for Velorn."""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

ROOT = Path(__file__).resolve().parent.parent
WORKSPACE = Path(os.environ.get("VELORN_WORKSPACE", str(ROOT / "workspace")))
MEDIA_DIR = WORKSPACE / "media"
THUMB_DIR = WORKSPACE / "thumbs"
PROJECTS_DIR = WORKSPACE / "projects"
EXPORTS_DIR = WORKSPACE / "exports"
TMP_DIR = WORKSPACE / "tmp"
SETTINGS_PATH = WORKSPACE / "settings.json"

for _d in (MEDIA_DIR, THUMB_DIR, PROJECTS_DIR, EXPORTS_DIR, TMP_DIR):
    _d.mkdir(parents=True, exist_ok=True)

DEFAULT_SETTINGS: Dict[str, Any] = {
    "ollama_url": "http://127.0.0.1:11434",
    "comfyui_url": "http://127.0.0.1:8188",
    "prompt_model": "gemma3:4b",
    "vision_model": "qwen3-vl:4b",
    "ltx_checkpoint": "",  # empty = auto-detect from ComfyUI
    "text_encoder": "",  # empty = auto-detect from ComfyUI
    "video_engine": "auto",  # auto = Wan 2.2 (FastMetal) when installed, else LTX via ComfyUI
}

_settings_lock = threading.Lock()


def load_settings() -> Dict[str, Any]:
    with _settings_lock:
        data = dict(DEFAULT_SETTINGS)
        if SETTINGS_PATH.exists():
            try:
                data.update(json.loads(SETTINGS_PATH.read_text("utf-8")))
            except Exception:
                pass
        return data


def save_settings(new: Dict[str, Any]) -> Dict[str, Any]:
    with _settings_lock:
        data = dict(DEFAULT_SETTINGS)
        if SETTINGS_PATH.exists():
            try:
                data.update(json.loads(SETTINGS_PATH.read_text("utf-8")))
            except Exception:
                pass
        for k in DEFAULT_SETTINGS:
            if k in new and isinstance(new[k], str):
                data[k] = new[k].strip()
        SETTINGS_PATH.write_text(json.dumps(data, indent=2), "utf-8")
        return data


def new_id() -> str:
    return uuid.uuid4().hex[:12]


def write_json_atomic(path: Path, data: Any) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, indent=2), "utf-8")
    os.replace(tmp, path)


# --------------------------------------------------------------------------- jobs
class Job:
    def __init__(self, kind: str, title: str):
        self.id = new_id()
        self.kind = kind
        self.title = title
        self.status = "queued"  # queued | running | done | error
        self.progress = 0.0
        self.message = ""
        self.result: Any = None
        self.error = ""
        self.created = time.time()
        self.updated = time.time()

    def update(self, progress: Optional[float] = None, message: Optional[str] = None) -> None:
        if progress is not None:
            self.progress = max(0.0, min(1.0, float(progress)))
        if message is not None:
            self.message = message
        self.updated = time.time()

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "kind": self.kind,
            "title": self.title,
            "status": self.status,
            "progress": round(self.progress, 4),
            "message": self.message,
            "result": self.result,
            "error": self.error,
            "created": self.created,
            "updated": self.updated,
        }


class JobRegistry:
    def __init__(self) -> None:
        self._jobs: Dict[str, Job] = {}
        self._lock = threading.Lock()

    def start(self, kind: str, title: str, fn: Callable[[Job], Any]) -> Job:
        job = Job(kind, title)
        with self._lock:
            self._jobs[job.id] = job

        def runner() -> None:
            job.status = "running"
            job.updated = time.time()
            try:
                job.result = fn(job)
                job.progress = 1.0
                job.status = "done"
            except Exception as exc:  # report to UI
                job.status = "error"
                job.error = str(exc) or exc.__class__.__name__
            job.updated = time.time()

        threading.Thread(target=runner, daemon=True).start()
        return job

    def get(self, job_id: str) -> Optional[Job]:
        with self._lock:
            return self._jobs.get(job_id)

    def list(self) -> List[Dict[str, Any]]:
        with self._lock:
            jobs = sorted(self._jobs.values(), key=lambda j: j.created, reverse=True)
        return [j.to_dict() for j in jobs[:50]]


JOBS = JobRegistry()


# --------------------------------------------------------------------------- ffmpeg
def find_binary(name: str) -> Optional[str]:
    found = shutil.which(name)
    if found:
        return found
    for base in ("/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"):
        cand = Path(base) / name
        if cand.exists():
            return str(cand)
    return None


FFMPEG = find_binary("ffmpeg")
FFPROBE = find_binary("ffprobe")
_filters_cache: Optional[str] = None


def ffmpeg_ok() -> bool:
    return bool(FFMPEG and FFPROBE)


def ffmpeg_filters() -> str:
    global _filters_cache
    if _filters_cache is None:
        if not FFMPEG:
            _filters_cache = ""
        else:
            try:
                _filters_cache = subprocess.run(
                    [FFMPEG, "-hide_banner", "-filters"], capture_output=True, text=True, timeout=20
                ).stdout
            except Exception:
                _filters_cache = ""
    return _filters_cache


def has_filter(name: str) -> bool:
    return re.search(r"\s%s\s" % re.escape(name), ffmpeg_filters()) is not None


def require_ffmpeg() -> None:
    if not ffmpeg_ok():
        raise RuntimeError("FFmpeg is not installed. Install it with: brew install ffmpeg")


def run_ffmpeg(
    args: List[str],
    total_seconds: float = 0.0,
    on_progress: Optional[Callable[[float], None]] = None,
    cwd: Optional[str] = None,
) -> None:
    """Run ffmpeg with progress reporting (0..1 of total_seconds)."""
    require_ffmpeg()
    cmd = [FFMPEG, "-hide_banner", "-y", "-nostdin", "-progress", "pipe:1", "-loglevel", "error"] + args
    proc = subprocess.Popen(
        cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, cwd=cwd
    )
    err_lines: List[str] = []

    def read_err() -> None:
        assert proc.stderr is not None
        for line in proc.stderr:
            err_lines.append(line)
            if len(err_lines) > 200:
                del err_lines[:100]

    t = threading.Thread(target=read_err, daemon=True)
    t.start()
    assert proc.stdout is not None
    for line in proc.stdout:
        line = line.strip()
        if on_progress and total_seconds > 0 and line.startswith("out_time_us="):
            try:
                us = int(line.split("=", 1)[1])
                on_progress(min(1.0, us / 1e6 / total_seconds))
            except ValueError:
                pass
    proc.wait()
    t.join(timeout=2)
    if proc.returncode != 0:
        tail = "".join(err_lines[-12:]).strip()
        raise RuntimeError("FFmpeg failed: " + (tail or "exit code %s" % proc.returncode))


def ffprobe(path: Path) -> Dict[str, Any]:
    require_ffmpeg()
    out = subprocess.run(
        [FFPROBE, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)],
        capture_output=True,
        text=True,
        timeout=60,
    )
    if out.returncode != 0:
        raise RuntimeError("Could not read this file: " + out.stderr.strip()[:300])
    return json.loads(out.stdout or "{}")
