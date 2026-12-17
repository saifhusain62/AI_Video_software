"""Media library: import, probe, thumbnails, browser-friendly preview proxies."""
from __future__ import annotations

import re
import shutil
import subprocess
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from core import (
    JOBS,
    MEDIA_DIR,
    THUMB_DIR,
    TMP_DIR,
    ffmpeg_ok,
    ffprobe,
    new_id,
    run_ffmpeg,
    write_json_atomic,
)
import json

INDEX_PATH = MEDIA_DIR / "index.json"
_lock = threading.RLock()

VIDEO_EXT = {".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".mts", ".m2ts", ".3gp", ".flv", ".wmv"}
IMAGE_EXT = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif", ".heic", ".tif", ".tiff"}
AUDIO_EXT = {".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac", ".opus", ".aiff", ".aif"}

BROWSER_VCODECS = {"h264", "vp8", "vp9", "av1"}
BROWSER_ACODECS = {"aac", "mp3", "opus", "vorbis"}
BROWSER_CONTAINERS = {".mp4", ".webm", ".m4v", ".mov"}
BROWSER_IMAGES = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}
BROWSER_AUDIO = {".mp3", ".wav", ".m4a", ".aac", ".ogg", ".opus", ".flac"}


def _load() -> List[Dict[str, Any]]:
    if INDEX_PATH.exists():
        try:
            return json.loads(INDEX_PATH.read_text("utf-8"))
        except Exception:
            return []
    return []


def _save(items: List[Dict[str, Any]]) -> None:
    write_json_atomic(INDEX_PATH, items)


def list_media() -> List[Dict[str, Any]]:
    with _lock:
        return [m for m in _load() if (MEDIA_DIR / m["file"]).exists()]


def get_media(media_id: str) -> Optional[Dict[str, Any]]:
    with _lock:
        for m in _load():
            if m["id"] == media_id:
                return m
    return None


def media_path(m: Dict[str, Any]) -> Path:
    return MEDIA_DIR / m["file"]


def _update(media_id: str, **fields: Any) -> None:
    with _lock:
        items = _load()
        for m in items:
            if m["id"] == media_id:
                m.update(fields)
        _save(items)


def delete_media(media_id: str) -> bool:
    with _lock:
        items = _load()
        keep = []
        removed = None
        for m in items:
            if m["id"] == media_id:
                removed = m
            else:
                keep.append(m)
        if not removed:
            return False
        _save(keep)
    for name in (removed.get("file"), removed.get("proxy")):
        if name:
            (MEDIA_DIR / name).unlink(missing_ok=True)
    if removed.get("thumb"):
        (THUMB_DIR / removed["thumb"]).unlink(missing_ok=True)
    return True


def _kind_for(ext: str) -> Optional[str]:
    ext = ext.lower()
    if ext in VIDEO_EXT:
        return "video"
    if ext in IMAGE_EXT:
        return "image"
    if ext in AUDIO_EXT:
        return "audio"
    return None


def _parse_fps(rate: str) -> float:
    try:
        if "/" in rate:
            a, b = rate.split("/")
            return float(a) / float(b) if float(b) else 0.0
        return float(rate)
    except Exception:
        return 0.0


def _sips_bin() -> Optional[str]:
    return shutil.which("sips") or ("/usr/bin/sips" if Path("/usr/bin/sips").exists() else None)


def _probe_image_fallback(path: Path) -> Tuple[int, int]:
    """Read image dimensions without ffprobe (uses macOS sips when available)."""
    sips = _sips_bin()
    if not sips:
        return 0, 0
    try:
        out = subprocess.run(
            [sips, "-g", "pixelWidth", "-g", "pixelHeight", str(path)],
            capture_output=True, text=True, timeout=10,
        ).stdout
        w_m = re.search(r"pixelWidth:\s*(\d+)", out)
        h_m = re.search(r"pixelHeight:\s*(\d+)", out)
        return (int(w_m.group(1)) if w_m else 0), (int(h_m.group(1)) if h_m else 0)
    except Exception:
        return 0, 0


def _make_image_thumb_fallback(src: Path, out: Path) -> bool:
    """Create a 360px JPEG thumbnail without ffmpeg using macOS sips."""
    sips = _sips_bin()
    if not sips:
        return False
    try:
        proc = subprocess.run(
            [sips, "-Z", "360", "-s", "format", "jpeg", str(src), "--out", str(out)],
            capture_output=True, text=True, timeout=15,
        )
        return proc.returncode == 0 and out.exists()
    except Exception:
        return False


def import_file(src: Path, original_name: str, source: str = "import", extra: Optional[Dict[str, Any]] = None,
                move: bool = False) -> Dict[str, Any]:
    ext = Path(original_name).suffix.lower() or src.suffix.lower()
    kind = _kind_for(ext)
    if not kind:
        raise ValueError("Unsupported file type: %s" % ext)
    mid = new_id()
    dest_name = mid + ext
    dest = MEDIA_DIR / dest_name
    if move:
        shutil.move(str(src), dest)
    else:
        shutil.copyfile(src, dest)

    v = None
    a = None
    duration = 0.0
    width = 0
    height = 0

    if kind == "image" and not ffmpeg_ok():
        width, height = _probe_image_fallback(dest)
    else:
        try:
            info = ffprobe(dest)
        except Exception:
            dest.unlink(missing_ok=True)
            raise
        streams = info.get("streams", [])
        v = next((s for s in streams if s.get("codec_type") == "video"), None)
        a = next((s for s in streams if s.get("codec_type") == "audio"), None)
        try:
            duration = float(info.get("format", {}).get("duration") or 0)
        except ValueError:
            duration = 0.0
        if kind == "video" and v and not duration:
            try:
                duration = float(v.get("duration") or 0)
            except ValueError:
                pass
        if kind == "video" and not v:
            kind = "audio"  # e.g. an .mp4 with only audio

        width = int(v.get("width") or 0) if v else 0
        height = int(v.get("height") or 0) if v else 0
        rotation = 0
        if v:
            for sd in v.get("side_data_list", []) or []:
                if "rotation" in sd:
                    try:
                        rotation = int(sd["rotation"])
                    except Exception:
                        pass
            tag_rot = (v.get("tags") or {}).get("rotate")
            if tag_rot:
                try:
                    rotation = int(tag_rot)
                except ValueError:
                    pass
        if abs(rotation) in (90, 270):
            width, height = height, width

    item: Dict[str, Any] = {
        "id": mid,
        "name": original_name,
        "kind": kind,
        "file": dest_name,
        "duration": round(duration, 3) if kind != "image" else 0,
        "width": width,
        "height": height,
        "fps": round(_parse_fps(v.get("avg_frame_rate", "0")) if v else 0, 3),
        "hasAudio": bool(a),
        "vcodec": v.get("codec_name") if v else None,
        "acodec": a.get("codec_name") if a else None,
        "thumb": None,
        "proxy": None,
        "status": "ready",
        "source": source,
        "created": time.time(),
    }
    if extra:
        item.update(extra)

    # thumbnail
    if kind in ("video", "image"):
        thumb_name = mid + ".jpg"
        if kind == "image" and not ffmpeg_ok():
            if _make_image_thumb_fallback(dest, THUMB_DIR / thumb_name):
                item["thumb"] = thumb_name
        else:
            try:
                seek = ["-ss", str(min(1.0, duration / 3))] if kind == "video" and duration > 0.2 else []
                run_ffmpeg(seek + ["-i", str(dest), "-frames:v", "1", "-vf", "scale=360:-2", "-q:v", "4",
                                   str(THUMB_DIR / thumb_name)])
                item["thumb"] = thumb_name
            except Exception:
                pass

    needs_proxy = False
    if kind == "video":
        if ext not in BROWSER_CONTAINERS or (item["vcodec"] not in BROWSER_VCODECS) or (
            a and item["acodec"] not in BROWSER_ACODECS
        ):
            needs_proxy = True
        if v and (v.get("pix_fmt") or "").startswith(("yuv422", "yuv444")) and item["vcodec"] == "h264":
            needs_proxy = True
    elif kind == "image" and ext not in BROWSER_IMAGES:
        needs_proxy = True
    elif kind == "audio" and ext not in BROWSER_AUDIO:
        needs_proxy = True

    if needs_proxy:
        item["status"] = "processing"

    with _lock:
        items = _load()
        items.append(item)
        _save(items)

    if needs_proxy:
        _start_proxy(item)
    return item


def _start_proxy(item: Dict[str, Any]) -> None:
    src = MEDIA_DIR / item["file"]
    mid = item["id"]

    def work(job: Any) -> Dict[str, Any]:
        job.update(0, "Preparing preview")
        if item["kind"] == "video":
            name = mid + "_proxy.mp4"
            args = ["-i", str(src), "-map", "0:v:0", "-map", "0:a:0?",
                    "-vf", "scale='min(1280,iw)':-2,format=yuv420p",
                    "-c:v", "libx264", "-preset", "veryfast", "-crf", "24",
                    "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", str(MEDIA_DIR / name)]
            run_ffmpeg(args, item["duration"], lambda p: job.update(p))
        elif item["kind"] == "image":
            name = mid + "_proxy.jpg"
            run_ffmpeg(["-i", str(src), "-frames:v", "1", "-q:v", "2", str(MEDIA_DIR / name)])
        else:
            name = mid + "_proxy.m4a"
            run_ffmpeg(["-i", str(src), "-vn", "-c:a", "aac", "-b:a", "192k", str(MEDIA_DIR / name)],
                       item["duration"], lambda p: job.update(p))
        _update(mid, proxy=name, status="ready")
        return {"mediaId": mid}

    def guarded(job: Any) -> Any:
        try:
            return work(job)
        except Exception:
            _update(mid, status="ready")  # export still works from the original
            raise

    JOBS.start("proxy", "Preview for " + item["name"], guarded)


def extract_frame(media_id: str, at: float) -> Path:
    m = get_media(media_id)
    if not m:
        raise ValueError("Media not found")
    out = TMP_DIR / ("frame_%s_%d.png" % (media_id, int(at * 1000)))
    if m["kind"] == "image":
        run_ffmpeg(["-i", str(media_path(m)), "-frames:v", "1", str(out)])
    else:
        at = max(0.0, min(at, max(0.0, m["duration"] - 0.05)))
        run_ffmpeg(["-ss", "%.3f" % at, "-i", str(media_path(m)), "-frames:v", "1", str(out)])
    if not out.exists():
        # seeking past the last frame sometimes yields nothing – fall back to a slightly earlier time
        run_ffmpeg(["-sseof", "-0.2", "-i", str(media_path(m)), "-frames:v", "1", "-update", "1", str(out)])
    return out
