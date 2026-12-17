"""Timeline -> MP4 renderer built on FFmpeg.

Timeline model (shared with the React app):
  project.clips  : main track, played one after another (magnetic, like CapCut)
  project.texts  : text overlays with absolute start/duration
  project.audios : extra audio (music / voice-over) with absolute start
"""
from __future__ import annotations

import re
import shutil
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Tuple

from core import EXPORTS_DIR, TMP_DIR, has_filter, new_id, run_ffmpeg
from media import get_media, media_path

TRANSITIONS = {
    "fade", "fadeblack", "fadewhite", "dissolve", "wipeleft", "wiperight", "wipeup", "wipedown",
    "slideleft", "slideright", "slideup", "slidedown", "circleopen", "circleclose", "smoothleft",
    "smoothright", "radial", "pixelize", "zoomin", "hblur", "distance",
}

COLOR_PRESETS = {
    "none": "",
    "bw": "hue=s=0",
    "warm": "colorbalance=rs=0.08:gs=0.02:bs=-0.08:rm=0.05:bm=-0.05",
    "cool": "colorbalance=rs=-0.06:bs=0.08:rm=-0.04:bm=0.06",
    "vintage": "curves=preset=vintage",
    "vivid": "eq=saturation=1.35:contrast=1.08",
    "cinematic": "colorbalance=rs=-0.05:bs=0.08:rh=0.08:bh=-0.06,eq=contrast=1.1:saturation=0.9",
    "fade": "eq=contrast=0.85:brightness=0.04:saturation=0.8",
    "noir": "hue=s=0,eq=contrast=1.35:brightness=-0.03",
    "teal": "colorbalance=rs=-0.1:gs=0.02:bs=0.1:rh=0.1:gh=0.02:bh=-0.08,eq=saturation=1.1",
}

ASPECTS = {"16:9": (16, 9), "9:16": (9, 16), "1:1": (1, 1), "4:5": (4, 5), "4:3": (4, 3), "21:9": (21, 9)}

MAC_FONTS = {
    "sans": ["/System/Library/Fonts/Supplemental/Arial Bold.ttf", "/Library/Fonts/Arial Bold.ttf",
             "/System/Library/Fonts/Helvetica.ttc"],
    "impact": ["/System/Library/Fonts/Supplemental/Impact.ttf", "/Library/Fonts/Impact.ttf"],
    "serif": ["/System/Library/Fonts/Supplemental/Georgia Bold.ttf", "/System/Library/Fonts/Supplemental/Georgia.ttf"],
    "mono": ["/System/Library/Fonts/Supplemental/Courier New Bold.ttf", "/System/Library/Fonts/Menlo.ttc"],
}
FALLBACK_FONTS = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/TTF/DejaVuSans-Bold.ttf",
    "C:/Windows/Fonts/arialbd.ttf",
]


def _font(name: str) -> str:
    for p in MAC_FONTS.get(name, []) + MAC_FONTS["sans"] + FALLBACK_FONTS:
        if Path(p).exists():
            return p
    return ""


def output_size(aspect: str, short_side: int) -> Tuple[int, int]:
    a, b = ASPECTS.get(aspect, (16, 9))
    if a >= b:
        h = short_side
        w = int(round(short_side * a / b))
    else:
        w = short_side
        h = int(round(short_side * b / a))
    return w - (w % 2), h - (h % 2)


def f(v: Any, default: float = 0.0) -> float:
    try:
        return float(v)
    except (TypeError, ValueError):
        return default


def clip_len(c: Dict[str, Any]) -> float:
    speed = max(0.1, f(c.get("speed"), 1.0))
    return max(0.05, (f(c.get("out")) - f(c.get("in"))) / speed)


def transition_len(clips: List[Dict[str, Any]], i: int) -> float:
    if i == 0:
        return 0.0
    t = clips[i].get("transition") or {}
    if not t.get("type") or t.get("type") == "none":
        return 0.0
    d = f(t.get("duration"), 0.5)
    return max(0.0, min(d, clip_len(clips[i - 1]) * 0.45, clip_len(clips[i]) * 0.45))


def total_length(clips: List[Dict[str, Any]]) -> float:
    total = 0.0
    for i, c in enumerate(clips):
        total += clip_len(c) - transition_len(clips, i)
    return total


def _atempo(speed: float) -> List[str]:
    parts = []
    s = speed
    while s > 2.0:
        parts.append("atempo=2.0")
        s /= 2.0
    while s < 0.5:
        parts.append("atempo=0.5")
        s /= 0.5
    if abs(s - 1.0) > 1e-3:
        parts.append("atempo=%.5f" % s)
    return parts


def _esc_path(p: str) -> str:
    return p.replace("\\", "/").replace("'", "'\\''")


def _hex_color(c: str, default: str = "ffffff") -> str:
    c = (c or "").strip().lstrip("#")
    if re.fullmatch(r"[0-9a-fA-F]{6}", c):
        return c
    return default


def _motion_filter(kind: str, w: int, h: int, fps: int, frames: int) -> str:
    n = max(1, frames - 1)
    z_amt = 0.18
    if kind == "zoom-in":
        z = "1+%.3f*on/%d" % (z_amt, n)
        x, y = "iw/2-(iw/zoom/2)", "ih/2-(ih/zoom/2)"
    elif kind == "zoom-out":
        z = "%.3f-%.3f*on/%d" % (1 + z_amt, z_amt, n)
        x, y = "iw/2-(iw/zoom/2)", "ih/2-(ih/zoom/2)"
    elif kind == "pan-right":
        z = "1.15"
        x, y = "(iw-iw/zoom)*on/%d" % n, "ih/2-(ih/zoom/2)"
    elif kind == "pan-left":
        z = "1.15"
        x, y = "(iw-iw/zoom)*(1-on/%d)" % n, "ih/2-(ih/zoom/2)"
    elif kind == "pan-up":
        z = "1.15"
        x, y = "iw/2-(iw/zoom/2)", "(ih-ih/zoom)*(1-on/%d)" % n
    elif kind == "pan-down":
        z = "1.15"
        x, y = "iw/2-(iw/zoom/2)", "(ih-ih/zoom)*on/%d" % n
    else:
        return ""
    # upscale first so the sub-pixel crop moves smoothly
    return "scale=%d:%d:flags=bicubic,zoompan=z='%s':x='%s':y='%s':d=1:s=%dx%d:fps=%d" % (
        w * 2, h * 2, z, x, y, w, h, fps)


def _render_segment(c: Dict[str, Any], idx: int, w: int, h: int, fps: int, workdir: Path) -> Path:
    m = get_media(c.get("mediaId", ""))
    if not m:
        raise RuntimeError("Clip %d: its media file is missing" % (idx + 1))
    src = str(media_path(m))
    speed = max(0.1, f(c.get("speed"), 1.0))
    t_in = max(0.0, f(c.get("in")))
    t_out = f(c.get("out"))
    length = clip_len(c)
    is_image = m["kind"] == "image"
    volume = 0.0 if c.get("muted") else max(0.0, f(c.get("volume"), 1.0))
    use_src_audio = (not is_image) and m.get("hasAudio") and volume > 0

    args: List[str] = []
    if is_image:
        args += ["-loop", "1", "-framerate", str(fps), "-t", "%.3f" % (length + 0.5), "-i", src]
    else:
        args += ["-ss", "%.3f" % t_in, "-t", "%.3f" % (t_out - t_in + 0.1), "-i", src]
    if not use_src_audio:
        args += ["-f", "lavfi", "-t", "%.3f" % (length + 0.5), "-i", "anullsrc=r=48000:cl=stereo"]

    vf: List[str] = []
    if is_image:
        vf.append("setpts=PTS-STARTPTS")
    else:
        vf.append("setpts=(PTS-STARTPTS)/%.5f" % speed)

    fit = c.get("fit") or "contain"
    pre = ""
    if fit == "cover":
        vf.append("scale=%d:%d:force_original_aspect_ratio=increase:flags=lanczos,crop=%d:%d" % (w, h, w, h))
    elif fit == "blur":
        pre = "split[fg0][bg0];[bg0]scale=%d:%d:force_original_aspect_ratio=increase,crop=%d:%d,boxblur=24:3[bg1];" \
              "[fg0]scale=%d:%d:force_original_aspect_ratio=decrease:flags=lanczos[fg1];[bg1][fg1]overlay=(W-w)/2:(H-h)/2" % (
                  w, h, w, h, w, h)
    else:
        vf.append("scale=%d:%d:force_original_aspect_ratio=decrease:flags=lanczos,"
                  "pad=%d:%d:(ow-iw)/2:(oh-ih)/2:color=black" % (w, h, w, h))
    if pre:
        vf.append(pre)
    vf.append("setsar=1")
    vf.append("fps=%d" % fps)
    frames = int(round(length * fps))
    motion = _motion_filter(c.get("motion") or "none", w, h, fps, frames)
    if motion:
        vf.append(motion)

    flt = c.get("filters") or {}
    preset = COLOR_PRESETS.get(flt.get("preset") or "none", "")
    if preset:
        vf.append(preset)
    b, ct, s = f(flt.get("brightness"), 0.0), f(flt.get("contrast"), 1.0), f(flt.get("saturation"), 1.0)
    if abs(b) > 1e-3 or abs(ct - 1) > 1e-3 or abs(s - 1) > 1e-3:
        vf.append("eq=brightness=%.3f:contrast=%.3f:saturation=%.3f" % (b, ct, s))
    if c.get("flipH"):
        vf.append("hflip")
    if c.get("flipV"):
        vf.append("vflip")
    fi, fo = max(0.0, f(c.get("fadeIn"))), max(0.0, f(c.get("fadeOut")))
    vf.append("tpad=stop_mode=clone:stop_duration=0.5")
    vf.append("trim=duration=%.4f" % length)
    if fi > 0:
        vf.append("fade=t=in:st=0:d=%.3f" % min(fi, length))
    if fo > 0:
        vf.append("fade=t=out:st=%.3f:d=%.3f" % (max(0, length - fo), min(fo, length)))
    vf.append("format=yuv420p")

    af: List[str] = ["asetpts=PTS-STARTPTS"]
    if use_src_audio:
        af += _atempo(speed)
        af.append("volume=%.3f" % volume)
        if fi > 0:
            af.append("afade=t=in:st=0:d=%.3f" % min(fi, length))
        if fo > 0:
            af.append("afade=t=out:st=%.3f:d=%.3f" % (max(0, length - fo), min(fo, length)))
    af += ["aresample=48000", "aformat=sample_fmts=fltp:channel_layouts=stereo", "apad",
           "atrim=duration=%.4f" % length]

    a_in = "0:a:0" if use_src_audio else "1:a"
    graph = "[0:v:0]%s[v];[%s]%s[a]" % (",".join(vf), a_in, ",".join(af))
    out = workdir / ("seg_%03d.mkv" % idx)
    args += ["-filter_complex", graph, "-map", "[v]", "-map", "[a]",
             "-c:v", "libx264", "-preset", "veryfast", "-crf", "14", "-r", str(fps),
             "-c:a", "pcm_s16le", "-t", "%.4f" % length, str(out)]
    run_ffmpeg(args)
    return out


def _text_filters(texts: List[Dict[str, Any]], w: int, h: int, workdir: Path, total: float) -> List[str]:
    if not texts or not has_filter("drawtext"):
        return []
    filters = []
    for i, t in enumerate(texts):
        content = str(t.get("text") or "").strip()
        if not content:
            continue
        start = max(0.0, f(t.get("start")))
        end = min(total, start + max(0.1, f(t.get("duration"), 3.0)))
        if end <= start:
            continue
        tf = workdir / ("text_%03d.txt" % i)
        tf.write_text(content, "utf-8")
        fs = max(8, int(round(min(w, h) * f(t.get("size"), 0.07))))
        font = _font(t.get("font") or "sans")
        x = f(t.get("x"), 0.5)
        y = f(t.get("y"), 0.8)
        anim = t.get("animation") or "none"
        dur_a = min(0.35, (end - start) / 3)
        alpha = "1"
        y_expr = "%d*%.4f-text_h/2" % (h, y)
        if anim in ("fade", "slide-up", "pop"):
            alpha = "if(lt(t,%.3f),(t-%.3f)/%.3f,if(gt(t,%.3f),(%.3f-t)/%.3f,1))" % (
                start + dur_a, start, dur_a, end - dur_a, end, dur_a)
        if anim == "slide-up":
            y_expr = "%d*%.4f-text_h/2+%d*max(0,1-(t-%.3f)/%.3f)" % (h, y, int(h * 0.05), start, dur_a)
        parts = [
            "textfile='%s'" % _esc_path(str(tf)),
            "expansion=none",
            "fontsize=%d" % fs,
            "fontcolor=0x%s" % _hex_color(t.get("color")),
            "x='%d*%.4f-text_w/2'" % (w, x),
            "y='%s'" % y_expr,
            "alpha='%s'" % alpha,
            "enable='between(t,%.3f,%.3f)'" % (start, end),
            "line_spacing=%d" % int(fs * 0.15),
        ]
        if font:
            parts.insert(0, "fontfile='%s'" % _esc_path(font))
        style = t.get("style") or "outline"
        if style == "outline":
            parts += ["borderw=%d" % max(2, int(fs * 0.07)), "bordercolor=0x%s" % _hex_color(t.get("strokeColor"), "000000")]
        elif style == "box":
            parts += ["box=1", "boxcolor=0x%s@0.6" % _hex_color(t.get("boxColor"), "000000"),
                      "boxborderw=%d" % max(4, int(fs * 0.3))]
        elif style == "shadow":
            parts += ["shadowx=%d" % max(2, fs // 18), "shadowy=%d" % max(2, fs // 18), "shadowcolor=black@0.7"]
        filters.append("drawtext=" + ":".join(parts))
    return filters


def render_project(project: Dict[str, Any], opts: Dict[str, Any], job: Any) -> Dict[str, Any]:
    clips = [c for c in project.get("clips", []) if c.get("mediaId")]
    if not clips:
        raise RuntimeError("The timeline is empty. Add a clip first.")
    fps = int(f(opts.get("fps"), f(project.get("fps"), 30))) or 30
    short = int(f(opts.get("resolution"), 1080))
    w, h = output_size(project.get("aspect") or "16:9", short)
    crf = {"high": 17, "standard": 21, "small": 26}.get(opts.get("quality") or "high", 18)
    total = total_length(clips)

    workdir = TMP_DIR / ("render_" + new_id())
    workdir.mkdir(parents=True, exist_ok=True)
    try:
        # 1) normalize every clip into a uniform intermediate segment (60% of the work)
        seg_files: List[Path] = []
        lens = [clip_len(c) for c in clips]
        done = 0.0
        for i, c in enumerate(clips):
            job.update(0.6 * done / max(total, 0.01), "Preparing clip %d of %d" % (i + 1, len(clips)))
            seg_files.append(_render_segment(c, i, w, h, fps, workdir))
            done += lens[i]

        # 2) join with transitions, draw texts, mix extra audio
        args: List[str] = []
        for p in seg_files:
            args += ["-i", str(p)]
        graph: List[str] = []
        for i in range(len(seg_files)):  # same timebase everywhere so xfade/concat can be mixed
            graph.append("[%d:v]fps=%d,settb=AVTB,setpts=PTS-STARTPTS,format=yuv420p[sv%d]" % (i, fps, i))
            graph.append("[%d:a]asetpts=PTS-STARTPTS[sa%d]" % (i, i))
        vcur, acur = "[sv0]", "[sa0]"
        length = lens[0]
        for i in range(1, len(seg_files)):
            t = transition_len(clips, i)
            vo, ao = "[vj%d]" % i, "[aj%d]" % i
            if t > 0:
                ttype = (clips[i].get("transition") or {}).get("type")
                if ttype not in TRANSITIONS:
                    ttype = "fade"
                graph.append("%s[sv%d]xfade=transition=%s:duration=%.3f:offset=%.3f,settb=AVTB%s" % (
                    vcur, i, ttype, t, max(0.0, length - t), vo))
                graph.append("%s[sa%d]acrossfade=d=%.3f%s" % (acur, i, t, ao))
                length = length + lens[i] - t
            else:
                graph.append("%s%s[sv%d][sa%d]concat=n=2:v=1:a=1[vc%d]%s" % (vcur, acur, i, i, i, ao))
                graph.append("[vc%d]settb=AVTB%s" % (i, vo))
                length += lens[i]
            vcur, acur = vo, ao

        texts = _text_filters(project.get("texts") or [], w, h, workdir, length)
        if texts:
            graph.append("%s%s[vt]" % (vcur, ",".join(texts)))
            vcur = "[vt]"

        n_in = len(seg_files)
        mix_inputs = [acur]
        for k, a in enumerate(project.get("audios") or []):
            m = get_media(a.get("mediaId", ""))
            if not m:
                continue
            start = max(0.0, f(a.get("start")))
            if start >= length:
                continue
            a_in = max(0.0, f(a.get("in")))
            a_len = min(max(0.05, f(a.get("out")) - a_in), length - start)
            args += ["-ss", "%.3f" % a_in, "-t", "%.3f" % a_len, "-i", str(media_path(m))]
            vol = 0.0 if a.get("muted") else max(0.0, f(a.get("volume"), 1.0))
            chain = ["asetpts=PTS-STARTPTS", "volume=%.3f" % vol]
            fi, fo = max(0.0, f(a.get("fadeIn"))), max(0.0, f(a.get("fadeOut")))
            if fi > 0:
                chain.append("afade=t=in:st=0:d=%.3f" % min(fi, a_len))
            if fo > 0:
                chain.append("afade=t=out:st=%.3f:d=%.3f" % (max(0, a_len - fo), min(fo, a_len)))
            chain += ["aresample=48000", "aformat=sample_fmts=fltp:channel_layouts=stereo"]
            ms = int(start * 1000)
            if ms > 0:
                chain.append("adelay=%d|%d" % (ms, ms))
            label = "[mx%d]" % k
            graph.append("[%d:a]%s%s" % (n_in + k, ",".join(chain), label))
            mix_inputs.append(label)
            n_in += 1
        if len(mix_inputs) > 1:
            graph.append("%samix=inputs=%d:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95[am]" % (
                "".join(mix_inputs), len(mix_inputs)))
            acur = "[am]"


        safe = re.sub(r"[^A-Za-z0-9 _-]+", "", project.get("name") or "Velorn").strip() or "Velorn"
        out_name = "%s %s.mp4" % (safe, time.strftime("%Y-%m-%d %H-%M-%S"))
        out_path = EXPORTS_DIR / out_name
        preset = "medium" if opts.get("quality") == "high" else "veryfast"
        args += ["-filter_complex", ";".join(graph), "-map", vcur, "-map", acur,
                 "-c:v", "libx264", "-preset", preset, "-crf", str(crf), "-pix_fmt", "yuv420p", "-r", str(fps),
                 "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", "-t", "%.3f" % length, str(out_path)]
        job.update(0.6, "Rendering final video")
        run_ffmpeg(args, length, lambda p: job.update(0.6 + 0.4 * p, "Rendering final video"))
        return {
            "file": out_name,
            "path": str(out_path),
            "url": "/files/exports/" + out_name,
            "duration": round(length, 2),
            "width": w,
            "height": h,
            "textsSkipped": bool(project.get("texts")) and not has_filter("drawtext"),
        }
    finally:
        shutil.rmtree(workdir, ignore_errors=True)
