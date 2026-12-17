"""Local AI: Ollama (prompt writing, vision analysis, edit commands) + ComfyUI/LTX-Video (generation)."""
from __future__ import annotations

import base64
import json
import random
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional

from core import TMP_DIR, load_settings, new_id, run_ffmpeg
from media import extract_frame, get_media, import_file, media_path


# --------------------------------------------------------------------------- http helpers
def _http(method: str, url: str, body: Any = None, timeout: float = 30, raw: bool = False,
          headers: Optional[Dict[str, str]] = None) -> Any:
    data = None
    hdrs = {"Accept": "application/json"}
    if headers:
        hdrs.update(headers)
    if body is not None and not isinstance(body, (bytes, bytearray)):
        data = json.dumps(body).encode("utf-8")
        hdrs["Content-Type"] = "application/json"
    elif body is not None:
        data = bytes(body)
    req = urllib.request.Request(url, data=data, method=method, headers=hdrs)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            payload = resp.read()
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:500]
        raise RuntimeError("%s returned %s: %s" % (url.split("?")[0], e.code, detail))
    except urllib.error.URLError as e:
        raise ConnectionError("Cannot reach %s (%s)" % (url.split("/api")[0], e.reason))
    if raw:
        return payload
    return json.loads(payload.decode("utf-8") or "null")


# --------------------------------------------------------------------------- Ollama
def ollama_status() -> Dict[str, Any]:
    s = load_settings()
    try:
        tags = _http("GET", s["ollama_url"].rstrip("/") + "/api/tags", timeout=3)
        models = [m.get("name") for m in tags.get("models", [])]
        return {"online": True, "models": models}
    except Exception as e:
        return {"online": False, "models": [], "error": str(e)}


def ollama_chat(model: str, messages: List[Dict[str, Any]], fmt: Any = None, timeout: float = 600,
                temperature: float = 0.4) -> str:
    s = load_settings()
    url = s["ollama_url"].rstrip("/") + "/api/chat"
    body: Dict[str, Any] = {
        "model": model,
        "messages": messages,
        "stream": False,
        "options": {"temperature": temperature, "num_ctx": 8192},
        "think": False,
        "keep_alive": "10m",
    }
    if fmt is not None:
        body["format"] = fmt
    try:
        res = _http("POST", url, body, timeout=timeout)
    except RuntimeError as e:
        if "think" in str(e).lower():
            body.pop("think", None)
            res = _http("POST", url, body, timeout=timeout)
        else:
            raise
    content = (res.get("message") or {}).get("content") or ""
    # strip any leaked reasoning block
    content = re.sub(r"<think>.*?</think>", "", content, flags=re.S).strip()
    return content


def _json_from(text: str) -> Any:
    try:
        return json.loads(text)
    except Exception:
        m = re.search(r"\{.*\}", text, flags=re.S)
        if m:
            try:
                return json.loads(m.group(0))
            except Exception:
                pass
    return None


def _pick_model(preferred: str, kind: str) -> str:
    st = ollama_status()
    if not st["online"]:
        raise ConnectionError("Ollama is not running. Open the Ollama app, then try again.")
    models = st["models"]
    if preferred in models or (preferred + ":latest") in models:
        return preferred
    base = preferred.split(":")[0]
    for m in models:
        if m.split(":")[0] == base:
            return m
    if kind == "vision":
        for key in ("qwen3-vl", "qwen2.5vl", "gemma3", "llava", "minicpm-v", "llama3.2-vision"):
            for m in models:
                if key in m:
                    return m
        raise RuntimeError("No vision model found in Ollama. Run: ollama pull qwen3-vl:4b")
    if models:
        return models[0]
    raise RuntimeError("No Ollama models installed. Run: ollama pull gemma3:4b")


LTX_PROMPT_GUIDE = """You are a film director who writes prompts for the LTX-Video text-to-video model.
Rewrite the user's idea into ONE flowing paragraph of 70-140 words, in English, present tense:
1. Start with the main action in one sentence.
2. Add specific details about movement and gestures (what moves, how fast, which direction).
3. Describe the appearance of people/objects precisely (clothes, colours, materials).
4. Describe the background and environment.
5. Specify the camera: shot type, angle and camera movement (dolly in, slow pan left, handheld tracking, static).
6. Describe lighting and colour palette.
Write it like a cinematographer describing a single continuous shot. No lists, no scene cuts, no on-screen text,
no camera brand names. Keep the motion physically plausible and continuous.
Return JSON: {"prompt": "...", "negative": "...", "title": "2-4 word title"}.
The negative prompt lists artefacts to avoid (e.g. "worst quality, blurry, jittery, distorted, warped faces,
extra limbs, morphing, watermark, text")."""


def enhance_prompt(idea: str, style: str = "", camera: str = "") -> Dict[str, str]:
    s = load_settings()
    model = _pick_model(s["prompt_model"], "text")
    user = "Idea: %s" % idea.strip()
    if style:
        user += "\nVisual style: %s" % style
    if camera:
        user += "\nCamera movement: %s" % camera
    text = ollama_chat(model, [
        {"role": "system", "content": LTX_PROMPT_GUIDE},
        {"role": "user", "content": user},
    ], fmt="json", timeout=300, temperature=0.6)
    data = _json_from(text) or {}
    prompt = str(data.get("prompt") or "").strip() or text.strip()
    return {
        "prompt": prompt,
        "negative": str(data.get("negative") or "").strip()
        or "worst quality, inconsistent motion, blurry, jittery, distorted, warped, morphing, watermark, text",
        "title": str(data.get("title") or "").strip()[:40],
        "model": model,
    }


def analyze_media(media_id: str, job: Any, frames: int = 6) -> Dict[str, Any]:
    m = get_media(media_id)
    if not m:
        raise RuntimeError("Media not found")
    if m["kind"] != "video":
        raise RuntimeError("Scene analysis works on video clips")
    s = load_settings()
    model = _pick_model(s["vision_model"], "vision")
    dur = max(0.1, float(m["duration"]))
    frames = max(3, min(10, frames))
    times = [dur * (i + 0.5) / frames for i in range(frames)]
    images = []
    for i, t in enumerate(times):
        job.update(0.05 + 0.3 * i / frames, "Reading frame %d/%d" % (i + 1, frames))
        out = TMP_DIR / ("an_%s_%d.jpg" % (media_id, i))
        run_ffmpeg(["-ss", "%.3f" % t, "-i", str(media_path(m)), "-frames:v", "1",
                    "-vf", "scale=512:-2", "-q:v", "4", str(out)])
        images.append(base64.b64encode(out.read_bytes()).decode("ascii"))
        out.unlink(missing_ok=True)
    job.update(0.4, "%s is watching the clip…" % model)
    prompt = (
        "These %d images are frames sampled in order from one video clip (frame 1 at %.1fs ... frame %d at %.1fs).\n"
        "For each frame give a short description and a quality score from 1 to 10 for how good it is as a shot "
        "to keep in an edit (sharpness, composition, interesting action; low for blur, black frames, shaky or empty shots).\n"
        "Also give an overall one-sentence summary, a mood word, 3 editing suggestions, and a catchy title.\n"
        "Return JSON: {\"summary\": str, \"mood\": str, \"title\": str, \"suggestions\": [str], "
        "\"frames\": [{\"index\": int, \"description\": str, \"score\": int}]}"
    ) % (frames, times[0], frames, times[-1])
    text = ollama_chat(model, [{"role": "user", "content": prompt, "images": images}], fmt="json",
                       timeout=900, temperature=0.2)
    data = _json_from(text) or {}
    raw_frames = data.get("frames") or []
    out_frames = []
    for i, t in enumerate(times):
        fr = raw_frames[i] if i < len(raw_frames) and isinstance(raw_frames[i], dict) else {}
        try:
            score = int(round(float(fr.get("score", 5))))
        except Exception:
            score = 5
        out_frames.append({
            "time": round(t, 2),
            "start": round(dur * i / frames, 3),
            "end": round(dur * (i + 1) / frames, 3),
            "description": str(fr.get("description") or ""),
            "score": max(1, min(10, score)),
        })
    return {
        "mediaId": media_id,
        "model": model,
        "summary": str(data.get("summary") or text[:300]),
        "mood": str(data.get("mood") or ""),
        "title": str(data.get("title") or ""),
        "suggestions": [str(x) for x in (data.get("suggestions") or [])][:5],
        "frames": out_frames,
    }


EDIT_GUIDE = """You control a video editor. Convert the user's request into a JSON list of operations.
Available operations (use only these):
{"op":"split","time":seconds}                      split the clip under that timeline time
{"op":"delete","clip":N}                           delete clip N (1-based) ; "selected" allowed
{"op":"speed","clip":N|"selected"|"all","value":0.25-4}
{"op":"volume","clip":N|"selected"|"all","value":0-2}
{"op":"mute","clip":N|"selected"|"all"}
{"op":"filter","clip":N|"selected"|"all","preset":"none|bw|warm|cool|vintage|vivid|cinematic|fade|noir|teal"}
{"op":"adjust","clip":N|"selected"|"all","brightness":-0.3..0.3,"contrast":0.5..1.8,"saturation":0..2}
{"op":"motion","clip":N|"selected"|"all","type":"none|zoom-in|zoom-out|pan-left|pan-right|pan-up|pan-down"}
{"op":"transition","clip":N|"all","type":"none|fade|fadeblack|dissolve|wipeleft|slideleft|slideright|circleopen|smoothleft|zoomin","duration":0.2-1.5}
{"op":"fade","clip":N|"selected"|"all","in":seconds,"out":seconds}
{"op":"fit","clip":N|"selected"|"all","mode":"contain|cover|blur"}
{"op":"add_text","text":"...","start":seconds,"duration":seconds,"position":"top|center|bottom","style":"outline|box|shadow|plain","animation":"none|fade|slide-up","color":"#ffffff"}
{"op":"aspect","value":"16:9|9:16|1:1|4:5"}
{"op":"trim_total","seconds":N}                    shorten the whole video to about N seconds
{"op":"reverse_order"}
{"op":"generate_video","prompt":"what the new clip should show, in English","seconds":2-6,"shape":"landscape|portrait|square|auto","quality":"fast|balanced|high","start":"none|continue|playhead"}
   Use generate_video whenever the user asks to create, generate or make NEW footage / a new clip / a video of something
   (in any language, e.g. Bangla "video banao", "ekta video toiri koro"). Translate the description to English and keep
   every detail the user gave. "continue" = continue the selected clip, "playhead" = start from the frame under the playhead.
   shape "auto" = match the project's aspect ratio. Default seconds 3, quality "fast".
Return JSON: {"ops":[...], "reply":"one short sentence telling the user what you did"}.
Reply in the same language the user wrote in.
If the request is unclear, return {"ops":[], "reply":"a short question"}."""


def edit_command(text: str, context: Dict[str, Any]) -> Dict[str, Any]:
    s = load_settings()
    model = _pick_model(s["prompt_model"], "text")
    ctx = json.dumps(context, ensure_ascii=False)
    out = ollama_chat(model, [
        {"role": "system", "content": EDIT_GUIDE},
        {"role": "user", "content": "Timeline: %s\nRequest: %s" % (ctx, text)},
    ], fmt="json", timeout=300, temperature=0.1)
    data = _json_from(out) or {}
    ops = data.get("ops") if isinstance(data.get("ops"), list) else []
    return {"ops": [o for o in ops if isinstance(o, dict) and o.get("op")][:30],
            "reply": str(data.get("reply") or ("Done." if ops else "I couldn't turn that into an edit.")),
            "model": model}


# --------------------------------------------------------------------------- ComfyUI + LTX-Video
def _comfy() -> str:
    return load_settings()["comfyui_url"].rstrip("/")


def _object_info(node: str) -> Dict[str, Any]:
    try:
        return _http("GET", _comfy() + "/object_info/" + node, timeout=10).get(node) or {}
    except Exception:
        return {}


def _choices(node: str, field: str) -> List[str]:
    info = _object_info(node)
    for group in ("required", "optional"):
        spec = (info.get("input") or {}).get(group, {}).get(field)
        if spec and isinstance(spec, list) and spec:
            first = spec[0]
            if isinstance(first, list):
                return [str(x) for x in first]
            if isinstance(spec[1] if len(spec) > 1 else None, dict) and "options" in spec[1]:
                return [str(x) for x in spec[1]["options"]]
    return []


def comfy_status() -> Dict[str, Any]:
    try:
        _http("GET", _comfy() + "/system_stats", timeout=3)
    except Exception as e:
        return {"online": False, "error": str(e), "checkpoints": [], "textEncoders": [], "ltxNodes": False}
    ckpts = [c for c in _choices("CheckpointLoaderSimple", "ckpt_name") if "ltx" in c.lower()]
    encs = [c for c in _choices("CLIPLoader", "clip_name") if "t5" in c.lower()]
    ltx_nodes = bool(_object_info("EmptyLTXVLatentVideo")) and bool(_object_info("LTXVScheduler"))
    s = load_settings()
    return {
        "online": True,
        "checkpoints": ckpts,
        "textEncoders": encs,
        "ltxNodes": ltx_nodes,
        "checkpoint": s["ltx_checkpoint"] or _best(ckpts, ["2b", "distilled"]),
        "textEncoder": s["text_encoder"] or _best(encs, ["fp8"]),
        "ready": ltx_nodes and bool(ckpts) and bool(encs),
    }


def _best(items: List[str], prefer: List[str]) -> str:
    if not items:
        return ""
    scored = sorted(items, key=lambda x: -sum(p in x.lower() for p in prefer))
    return scored[0]


def _upload_image(path: Path) -> str:
    boundary = "----velorn" + uuid.uuid4().hex
    name = "velorn_%s%s" % (new_id(), path.suffix or ".png")
    body = b"".join([
        ("--%s\r\nContent-Disposition: form-data; name=\"image\"; filename=\"%s\"\r\n"
         "Content-Type: image/png\r\n\r\n" % (boundary, name)).encode(),
        path.read_bytes(),
        ("\r\n--%s\r\nContent-Disposition: form-data; name=\"overwrite\"\r\n\r\ntrue\r\n--%s--\r\n" % (
            boundary, boundary)).encode(),
    ])
    res = _http("POST", _comfy() + "/upload/image", body, timeout=60,
                headers={"Content-Type": "multipart/form-data; boundary=%s" % boundary})
    sub = res.get("subfolder") or ""
    return (sub + "/" if sub else "") + res.get("name", name)


def _snap(v: int, mult: int, lo: int, hi: int) -> int:
    v = int(round(v / mult)) * mult
    return max(lo, min(hi, v))


def build_ltx_workflow(params: Dict[str, Any], ckpt: str, enc: str, image_name: Optional[str]) -> Dict[str, Any]:
    width = _snap(int(params.get("width", 768)), 32, 256, 1280)
    height = _snap(int(params.get("height", 512)), 32, 256, 1280)
    frames = int(params.get("frames", 97))
    frames = max(9, min(257, ((frames - 1) // 8) * 8 + 1))  # LTX needs 8n+1 frames
    fps = int(params.get("fps", 24))
    distilled = "distill" in ckpt.lower()
    steps = int(params.get("steps") or (8 if distilled else 30))
    cfg = float(params.get("cfg") or (1.0 if distilled else 3.0))
    seed = int(params.get("seed") if params.get("seed") not in (None, "", -1) else random.randint(1, 2 ** 31))

    clip_inputs: Dict[str, Any] = {"clip_name": enc, "type": "ltxv"}
    if "fp8" in enc.lower() and sys.platform == "darwin":
        clip_inputs["device"] = "cpu"  # Apple GPUs (MPS) cannot hold fp8 weights; encode the prompt on the CPU
    wf: Dict[str, Any] = {
        "1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": ckpt}},
        "2": {"class_type": "CLIPLoader", "inputs": clip_inputs},
        "3": {"class_type": "CLIPTextEncode", "inputs": {"text": params["prompt"], "clip": ["2", 0]}},
        "4": {"class_type": "CLIPTextEncode", "inputs": {"text": params.get("negative") or "", "clip": ["2", 0]}},
        "8": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "euler"}},
        "10": {"class_type": "VAEDecode", "inputs": {"samples": ["9", 0], "vae": ["1", 2]}},
        "12": {"class_type": "SaveImage", "inputs": {"images": ["10", 0], "filename_prefix": "velorn/ltx"}},
    }
    if image_name:
        i2v_inputs = {"positive": ["3", 0], "negative": ["4", 0], "vae": ["1", 2], "image": ["11", 0],
                      "width": width, "height": height, "length": frames, "batch_size": 1}
        info = _object_info("LTXVImgToVideo")
        if "strength" in ((info.get("input") or {}).get("required") or {}) or \
                "strength" in ((info.get("input") or {}).get("optional") or {}):
            i2v_inputs["strength"] = float(params.get("imageStrength", 1.0))
        wf["11"] = {"class_type": "LoadImage", "inputs": {"image": image_name}}
        wf["6"] = {"class_type": "LTXVImgToVideo", "inputs": i2v_inputs}
        wf["5"] = {"class_type": "LTXVConditioning", "inputs": {"positive": ["6", 0], "negative": ["6", 1],
                                                                 "frame_rate": float(fps)}}
        latent = ["6", 2]
    else:
        wf["6"] = {"class_type": "EmptyLTXVLatentVideo",
                   "inputs": {"width": width, "height": height, "length": frames, "batch_size": 1}}
        wf["5"] = {"class_type": "LTXVConditioning", "inputs": {"positive": ["3", 0], "negative": ["4", 0],
                                                                 "frame_rate": float(fps)}}
        latent = ["6", 0]
    wf["7"] = {"class_type": "LTXVScheduler", "inputs": {"steps": steps, "max_shift": 2.05, "base_shift": 0.95,
                                                         "stretch": True, "terminal": 0.1, "latent": latent}}
    wf["9"] = {"class_type": "SamplerCustom", "inputs": {
        "model": ["1", 0], "add_noise": True, "noise_seed": seed, "cfg": cfg,
        "positive": ["5", 0], "negative": ["5", 1], "sampler": ["8", 0], "sigmas": ["7", 0],
        "latent_image": latent}}
    return {"workflow": wf, "seed": seed, "width": width, "height": height, "frames": frames, "fps": fps,
            "steps": steps, "cfg": cfg}


def generate_video(params: Dict[str, Any], job: Any) -> Dict[str, Any]:
    if not str(params.get("prompt") or "").strip():
        raise RuntimeError("Write a prompt first")
    job.update(0.02, "Connecting to ComfyUI")
    st = comfy_status()
    if not st["online"]:
        from core import ROOT
        if not (ROOT / "ai-engine" / "ComfyUI" / "main.py").exists():
            raise ConnectionError("The AI video engine is not installed yet. Double-click 'Setup AI Models.command' "
                                  "in the Velorn folder (needs about 15 GB free disk space), then reopen Velorn.")
        raise ConnectionError("The AI video engine is installed but not running. Close Velorn and open it again "
                              "(or double-click 'Start AI Engine.command'). Details: workspace/ai-engine.log")
    if not st["ltxNodes"]:
        raise RuntimeError("This ComfyUI version has no LTX-Video nodes. Update ComfyUI (git pull).")
    ckpt, enc = st.get("checkpoint"), st.get("textEncoder")
    if not ckpt:
        raise RuntimeError("No LTX-Video checkpoint found in ComfyUI/models/checkpoints. Run 'Setup AI Models.command'.")
    if not enc:
        raise RuntimeError("No T5 text encoder found in ComfyUI/models/text_encoders. Run 'Setup AI Models.command'.")

    image_name = None
    ref = params.get("reference") or None  # {"mediaId":..., "time":...}
    if ref and ref.get("mediaId"):
        job.update(0.04, "Uploading start image")
        frame = extract_frame(ref["mediaId"], float(ref.get("time") or 0))
        image_name = _upload_image(frame)
        frame.unlink(missing_ok=True)

    built = build_ltx_workflow(params, ckpt, enc, image_name)
    client_id = uuid.uuid4().hex
    res = _http("POST", _comfy() + "/prompt", {"prompt": built["workflow"], "client_id": client_id}, timeout=30)
    if res.get("node_errors"):
        raise RuntimeError("ComfyUI rejected the workflow: %s" % json.dumps(res["node_errors"])[:400])
    prompt_id = res.get("prompt_id")
    if not prompt_id:
        raise RuntimeError("ComfyUI did not accept the job: %s" % json.dumps(res)[:300])

    start = time.time()
    # rough time model so the progress bar moves: ~ pixels*frames*steps
    est = max(30.0, built["width"] * built["height"] * built["frames"] * built["steps"] / 2.2e6)
    outputs = None
    while True:
        time.sleep(2)
        hist = _http("GET", _comfy() + "/history/" + prompt_id, timeout=30)
        entry = hist.get(prompt_id) if isinstance(hist, dict) else None
        if entry:
            status = entry.get("status") or {}
            if status.get("status_str") == "error":
                msgs = [m for m in status.get("messages", []) if m and m[0] == "execution_error"]
                detail = msgs[0][1].get("exception_message", "") if msgs else ""
                if "memory" in detail.lower() or "mps" in detail.lower():
                    detail += " — your Mac ran out of memory. Try the 'Fast' preset (smaller size, fewer frames)."
                raise RuntimeError("Generation failed: " + (detail or "unknown error"))
            outputs = entry.get("outputs") or {}
            if outputs:
                break
        q = _http("GET", _comfy() + "/queue", timeout=30)
        running = any(item[1] == prompt_id for item in q.get("queue_running", []))
        elapsed = time.time() - start
        if running:
            job.update(min(0.85, 0.08 + 0.77 * elapsed / est),
                       "Generating… %ds (first run also loads the model)" % int(elapsed))
        else:
            job.update(0.06, "Waiting in ComfyUI queue")
        if elapsed > 3 * 3600:
            raise RuntimeError("Generation timed out")

    images = []
    for node_out in outputs.values():
        images += node_out.get("images", [])
    if not images:
        raise RuntimeError("ComfyUI finished but produced no frames")
    job.update(0.88, "Collecting %d frames" % len(images))
    work = TMP_DIR / ("gen_" + new_id())
    work.mkdir(parents=True, exist_ok=True)
    for i, im in enumerate(images):
        q = urllib.parse.urlencode({"filename": im["filename"], "subfolder": im.get("subfolder", ""),
                                    "type": im.get("type", "output")})
        (work / ("f_%05d.png" % i)).write_bytes(_http("GET", _comfy() + "/view?" + q, timeout=60, raw=True))

    fps = built["fps"]
    raw_path = work / "raw.mp4"
    vf = ["format=yuv420p"]
    if params.get("enhance"):
        # post-process: 2x Lanczos upscale, light sharpening, motion-interpolate to 2x fps
        vf = ["scale=iw*2:ih*2:flags=lanczos", "unsharp=5:5:0.6", "minterpolate=fps=%d:mi_mode=mci:mc_mode=aobmc:vsbmc=1" % (fps * 2),
              "format=yuv420p"]
    job.update(0.92, "Encoding video" + (" + enhancing" if params.get("enhance") else ""))
    run_ffmpeg(["-framerate", str(fps), "-i", str(work / "f_%05d.png"), "-vf", ",".join(vf),
                "-c:v", "libx264", "-preset", "slow", "-crf", "16", "-movflags", "+faststart", str(raw_path)])
    title = (params.get("title") or params["prompt"])[:40].strip()
    title = re.sub(r"[^\w\- ]+", "", title).strip() or "AI clip"
    item = import_file(raw_path, "AI - %s.mp4" % title, source="ai", move=True, extra={
        "prompt": params["prompt"], "seed": built["seed"], "genSize": "%dx%d" % (built["width"], built["height"]),
        "genFrames": built["frames"], "model": ckpt})
    for p in work.glob("*"):
        p.unlink(missing_ok=True)
    work.rmdir()
    return {"media": item, "seconds": round(time.time() - start, 1), "seed": built["seed"]}
