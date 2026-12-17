"""Velorn local server: serves the editor UI and the editing / AI API on http://127.0.0.1:5178"""
from __future__ import annotations

import json
import mimetypes
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Dict, Optional

sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi import FastAPI, File, HTTPException, Request, UploadFile  # noqa: E402
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse  # noqa: E402

import ai  # noqa: E402
import engine  # noqa: E402
import media  # noqa: E402
from core import (  # noqa: E402
    EXPORTS_DIR, JOBS, MEDIA_DIR, PROJECTS_DIR, ROOT, THUMB_DIR, TMP_DIR, WORKSPACE, ffmpeg_ok, has_filter,
    load_settings, new_id, save_settings, write_json_atomic,
)
from renderer import render_project  # noqa: E402

APP_DIR = ROOT / "app"
PORT = int(os.environ.get("VELORN_PORT", "5178"))

app = FastAPI(title="Velorn", docs_url=None, redoc_url=None)


@app.on_event("startup")
def _start_engine() -> None:
    if engine.installed() and ai.video_engine() == "ltx":
        engine.restart_async()


@app.on_event("shutdown")
def _stop_engine() -> None:
    engine.stop()


@app.get("/api/engine/log")
def engine_log() -> Any:
    return {"log": engine.log_tail(80), "online": engine.online()}


def body_of(data: Any) -> Dict[str, Any]:
    return data if isinstance(data, dict) else {}


# --------------------------------------------------------------------------- status & settings
@app.get("/api/status")
def status() -> Dict[str, Any]:
    return {
        "ffmpeg": ffmpeg_ok(),
        "drawtext": has_filter("drawtext") if ffmpeg_ok() else False,
        "ollama": ai.ollama_status(),
        "comfy": ai.comfy_status(),
        "video": ai.video_status(),
        "memFree": engine.memory_free_pct(),
        "settings": load_settings(),
        "workspace": str(WORKSPACE),
        "platform": sys.platform,
    }


@app.put("/api/settings")
async def put_settings(request: Request) -> Dict[str, Any]:
    return save_settings(body_of(await request.json()))


# --------------------------------------------------------------------------- media
@app.get("/api/media")
def get_media_list() -> Any:
    return media.list_media()


@app.post("/api/media/upload")
async def upload(file: UploadFile = File(...)) -> Any:
    name = Path(file.filename or "file").name
    tmp = TMP_DIR / ("up_" + new_id() + Path(name).suffix)
    with tmp.open("wb") as fh:
        while True:
            chunk = await file.read(4 * 1024 * 1024)
            if not chunk:
                break
            fh.write(chunk)
    try:
        return media.import_file(tmp, name, move=True)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except RuntimeError as e:
        raise HTTPException(422, str(e))
    finally:
        tmp.unlink(missing_ok=True)


@app.delete("/api/media/{media_id}")
def remove_media(media_id: str) -> Any:
    if not media.delete_media(media_id):
        raise HTTPException(404, "Not found")
    return {"ok": True}


def _range_response(path: Path, request: Request) -> Response:
    if not path.exists() or not path.is_file():
        raise HTTPException(404, "File not found")
    size = path.stat().st_size
    ctype = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    rng = request.headers.get("range")
    if not rng:
        return FileResponse(path, media_type=ctype, headers={"Accept-Ranges": "bytes", "Cache-Control": "no-cache"})
    m = re.match(r"bytes=(\d*)-(\d*)", rng)
    if not m:
        raise HTTPException(416, "Bad range")
    start = int(m.group(1)) if m.group(1) else 0
    end = int(m.group(2)) if m.group(2) else size - 1
    if not m.group(1) and m.group(2):  # suffix range
        start = max(0, size - int(m.group(2)))
        end = size - 1
    end = min(end, size - 1)
    if start > end:
        return Response(status_code=416, headers={"Content-Range": "bytes */%d" % size})
    length = end - start + 1

    def stream():
        with path.open("rb") as fh:
            fh.seek(start)
            remaining = length
            while remaining > 0:
                chunk = fh.read(min(1024 * 1024, remaining))
                if not chunk:
                    break
                remaining -= len(chunk)
                yield chunk

    return StreamingResponse(stream(), status_code=206, media_type=ctype, headers={
        "Content-Range": "bytes %d-%d/%d" % (start, end, size),
        "Accept-Ranges": "bytes",
        "Content-Length": str(length),
        "Cache-Control": "no-cache",
    })


@app.get("/files/media/{name}")
def media_file(name: str, request: Request) -> Response:
    return _range_response(MEDIA_DIR / Path(name).name, request)


@app.get("/files/thumbs/{name}")
def thumb_file(name: str, request: Request) -> Response:
    return _range_response(THUMB_DIR / Path(name).name, request)


@app.get("/files/exports/{name}")
def export_file(name: str, request: Request) -> Response:
    resp = _range_response(EXPORTS_DIR / Path(name).name, request)
    if request.query_params.get("download"):
        resp.headers["Content-Disposition"] = 'attachment; filename="%s"' % Path(name).name
    return resp


# --------------------------------------------------------------------------- projects
def _project_path(pid: str) -> Path:
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", pid):
        raise HTTPException(400, "Bad project id")
    return PROJECTS_DIR / (pid + ".json")


@app.get("/api/projects")
def list_projects() -> Any:
    out = []
    for p in PROJECTS_DIR.glob("*.json"):
        try:
            d = json.loads(p.read_text("utf-8"))
            out.append({"id": d.get("id", p.stem), "name": d.get("name", "Untitled"),
                        "updated": d.get("updated", p.stat().st_mtime),
                        "clips": len(d.get("clips", [])), "aspect": d.get("aspect", "16:9")})
        except Exception:
            continue
    return sorted(out, key=lambda x: x["updated"], reverse=True)


@app.get("/api/projects/{pid}")
def get_project(pid: str) -> Any:
    p = _project_path(pid)
    if not p.exists():
        raise HTTPException(404, "Project not found")
    return json.loads(p.read_text("utf-8"))


@app.put("/api/projects/{pid}")
async def put_project(pid: str, request: Request) -> Any:
    data = body_of(await request.json())
    data["id"] = pid
    data["updated"] = time.time()
    write_json_atomic(_project_path(pid), data)
    return {"ok": True, "updated": data["updated"]}


@app.delete("/api/projects/{pid}")
def delete_project(pid: str) -> Any:
    _project_path(pid).unlink(missing_ok=True)
    return {"ok": True}


# --------------------------------------------------------------------------- jobs
@app.get("/api/jobs")
def jobs() -> Any:
    return JOBS.list()


@app.post("/api/jobs/{job_id}/cancel")
def cancel_job(job_id: str) -> Any:
    import wan_engine
    return {"ok": wan_engine.cancel(job_id)}


@app.get("/api/jobs/{job_id}")
def job(job_id: str) -> Any:
    j = JOBS.get(job_id)
    if not j:
        raise HTTPException(404, "Job not found")
    return j.to_dict()


# --------------------------------------------------------------------------- export
@app.post("/api/export")
async def export(request: Request) -> Any:
    data = body_of(await request.json())
    project = body_of(data.get("project"))
    opts = body_of(data.get("options"))
    j = JOBS.start("export", "Export " + str(project.get("name") or "video"),
                   lambda job: render_project(project, opts, job))
    return j.to_dict()


@app.get("/api/exports")
def list_exports() -> Any:
    files = sorted(EXPORTS_DIR.glob("*.mp4"), key=lambda p: p.stat().st_mtime, reverse=True)
    return [{"file": p.name, "url": "/files/exports/" + p.name, "size": p.stat().st_size,
             "path": str(p), "created": p.stat().st_mtime} for p in files[:30]]


@app.post("/api/reveal")
async def reveal(request: Request) -> Any:
    data = body_of(await request.json())
    target = Path(str(data.get("path") or EXPORTS_DIR))
    root = WORKSPACE.resolve()
    try:
        target.resolve().relative_to(root)
    except ValueError:
        raise HTTPException(400, "Can only reveal files in the Velorn workspace")
    if sys.platform == "darwin":
        subprocess.Popen(["open", "-R", str(target)] if target.is_file() else ["open", str(target)])
    return {"ok": True}


# --------------------------------------------------------------------------- AI
@app.post("/api/ai/enhance")
async def ai_enhance(request: Request) -> Any:
    data = body_of(await request.json())
    idea = str(data.get("idea") or "").strip()
    if not idea:
        raise HTTPException(400, "Write an idea first")
    try:
        return ai.enhance_prompt(idea, str(data.get("style") or ""), str(data.get("camera") or ""))
    except ConnectionError as e:
        raise HTTPException(503, str(e))
    except RuntimeError as e:
        raise HTTPException(500, str(e))


@app.post("/api/ai/generate")
async def ai_generate(request: Request) -> Any:
    params = body_of(await request.json())
    j = JOBS.start("generate", "AI video: " + str(params.get("title") or params.get("prompt") or "")[:40],
                   lambda job: ai.generate_video(params, job))
    return j.to_dict()


@app.post("/api/ai/analyze")
async def ai_analyze(request: Request) -> Any:
    data = body_of(await request.json())
    mid = str(data.get("mediaId") or "")
    m = media.get_media(mid)
    if not m:
        raise HTTPException(404, "Media not found")
    j = JOBS.start("analyze", "Analyze " + m["name"],
                   lambda job: ai.analyze_media(mid, job, int(data.get("frames") or 6)))
    return j.to_dict()


@app.post("/api/ai/command")
async def ai_command(request: Request) -> Any:
    data = body_of(await request.json())
    text = str(data.get("text") or "").strip()
    if not text:
        raise HTTPException(400, "Type what you want to change")
    try:
        return ai.edit_command(text, body_of(data.get("context")), str(data.get("mode") or "auto"))
    except ConnectionError as e:
        raise HTTPException(503, str(e))
    except RuntimeError as e:
        raise HTTPException(500, str(e))


@app.post("/api/frame")
async def save_frame(request: Request) -> Any:
    """Grab a still from a clip and add it to the library (snapshot)."""
    data = body_of(await request.json())
    m = media.get_media(str(data.get("mediaId") or ""))
    if not m:
        raise HTTPException(404, "Media not found")
    frame = media.extract_frame(m["id"], float(data.get("time") or 0))
    return media.import_file(frame, "Frame - %s.png" % Path(m["name"]).stem, source="frame", move=True)


# --------------------------------------------------------------------------- UI
@app.get("/{path:path}")
def spa(path: str) -> Response:
    if path.startswith("api/") or path.startswith("files/"):
        raise HTTPException(404, "Not found")
    candidate = (APP_DIR / path).resolve()
    try:
        candidate.relative_to(APP_DIR.resolve())
    except ValueError:
        raise HTTPException(404, "Not found")
    if path and candidate.is_file():
        return FileResponse(candidate)
    index = APP_DIR / "index.html"
    if index.exists():
        return FileResponse(index, headers={"Cache-Control": "no-cache"})
    return JSONResponse({"error": "UI not built. Run: cd frontend && npm install && npm run build"}, status_code=500)


if __name__ == "__main__":
    import uvicorn

    print("\n  Velorn is running at  http://127.0.0.1:%d\n  (close this window to quit)\n" % PORT)
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning")
