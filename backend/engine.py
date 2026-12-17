"""Starts and watches the local AI video engine (ComfyUI) so the user never has to."""
from __future__ import annotations

import os
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path
from typing import Optional

from core import ROOT, WORKSPACE, load_settings

COMFY_DIR = ROOT / "ai-engine" / "ComfyUI"
LOG_PATH = WORKSPACE / "ai-engine.log"
_lock = threading.Lock()
_proc: Optional[subprocess.Popen] = None
_starting_since = 0.0
_last_exit = ""


def installed() -> bool:
    return (COMFY_DIR / "main.py").exists() and _python() is not None


def _python() -> Optional[str]:
    for p in (COMFY_DIR / ".venv" / "bin" / "python", COMFY_DIR / ".venv" / "Scripts" / "python.exe"):
        if p.exists():
            return str(p)
    return None


def _port() -> int:
    url = load_settings()["comfyui_url"]
    try:
        return int(url.rstrip("/").rsplit(":", 1)[1])
    except Exception:
        return 8188


def online(timeout: float = 2.0) -> bool:
    try:
        with urllib.request.urlopen(load_settings()["comfyui_url"].rstrip("/") + "/system_stats", timeout=timeout):
            return True
    except Exception:
        return False


def starting() -> bool:
    return _proc is not None and _proc.poll() is None and not online(1.0)


def log_tail(lines: int = 15) -> str:
    try:
        data = LOG_PATH.read_text("utf-8", "replace").splitlines()
        return "\n".join(data[-lines:])
    except Exception:
        return ""


_gpu = {"checked": 0.0, "ok": True}


def gpu_ok() -> bool:
    """On a Mac the engine needs the Apple GPU (Metal/MPS). Checked before each start."""
    global _last_exit
    if sys.platform != "darwin" or not _python():
        return True
    if time.time() - _gpu["checked"] < 60:
        return _gpu["ok"]
    try:
        out = subprocess.run([_python(), "-c", "import torch;print(torch.backends.mps.is_built(), torch.backends.mps.is_available())"],
                             capture_output=True, text=True, timeout=120, cwd=str(COMFY_DIR)).stdout.strip()
        ok = out.endswith("True")
    except Exception as e:
        out, ok = str(e), True  # can't tell: let ComfyUI try
    _gpu.update(checked=time.time(), ok=ok)
    if not ok:
        _last_exit = "GPU_UNAVAILABLE"
        try:
            with open(LOG_PATH, "a") as fh:
                fh.write("\n===== %s Velorn: Apple GPU (MPS) is not available to PyTorch (%s) — restart the Mac =====\n"
                         % (time.strftime("%Y-%m-%d %H:%M:%S"), out))
        except Exception:
            pass
    return ok


GPU_MSG = ("your Mac's GPU is not available to the AI engine right now (this happens after the Mac runs out of "
           "memory). Restart your Mac, then open only Velorn and try again")


def crash_reason() -> str:
    """Best guess at why the engine died, from its log."""
    if _last_exit == "GPU_UNAVAILABLE" or not _gpu["ok"]:
        return GPU_MSG
    tail = log_tail(60).lower()
    if "torch not compiled with cuda" in tail or "mps" in tail and "not available" in tail:
        return GPU_MSG
    if any(k in tail for k in ("out of memory", "mps backend out of memory", "killed", "memory", "malloc")):
        return "your Mac ran out of memory"
    if "error" in tail or "traceback" in tail:
        return "the engine hit an error (see workspace/ai-engine.log)"
    return _last_exit or "it stopped unexpectedly (macOS may have closed it to free memory)"


def start(wait: float = 0.0) -> bool:
    """Start ComfyUI if it is installed and not already running. Returns True when it is online."""
    global _proc, _starting_since
    if online():
        return True
    if not installed():
        return False
    with _lock:
        if _proc is not None and _proc.poll() is not None and time.time() - _starting_since < 90:
            return False  # it just crashed: don't restart in a tight loop
        if _proc is None or _proc.poll() is not None:
            if not gpu_ok():
                _starting_since = time.time()
                return False
            LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
            log = open(LOG_PATH, "a", buffering=1)
            log.write("\n===== Velorn started the AI engine at %s =====\n" % time.strftime("%Y-%m-%d %H:%M:%S"))
            env = dict(os.environ)
            env["PYTORCH_ENABLE_MPS_FALLBACK"] = "1"
            args = [_python(), "main.py", "--listen", "127.0.0.1", "--port", str(_port()), "--disable-auto-launch"]
            _proc = subprocess.Popen(args, cwd=str(COMFY_DIR), stdout=log, stderr=subprocess.STDOUT, env=env,
                                     start_new_session=True)
            _starting_since = time.time()
            threading.Thread(target=_watch, args=(_proc,), daemon=True).start()
    end = time.time() + wait
    while time.time() < end:
        if online():
            return True
        if _proc is not None and _proc.poll() is not None:
            return False
        time.sleep(1.5)
    return online()


def _watch(proc: subprocess.Popen) -> None:
    global _last_exit
    code = proc.wait()
    _last_exit = "it exited with code %s" % code
    if code in (-9, 137):
        _last_exit = "macOS stopped it — usually because the Mac ran out of memory"


def stop() -> None:
    global _proc
    if _proc is not None and _proc.poll() is None:
        _proc.terminate()
        try:
            _proc.wait(timeout=10)
        except Exception:
            _proc.kill()
    _proc = None


def restart_async() -> None:
    threading.Thread(target=lambda: start(wait=0), daemon=True).start()


def alive() -> bool:
    """True while the engine process Velorn started is still running (it may just be busy)."""
    return _proc is not None and _proc.poll() is None


_mem_cache = (0.0, None)


def memory_free_pct() -> Optional[int]:
    """macOS 'System-wide memory free percentage' (None elsewhere)."""
    global _mem_cache
    if sys.platform != "darwin":
        return None
    if time.time() - _mem_cache[0] < 10:
        return _mem_cache[1]
    val = None
    try:
        out = subprocess.run(["memory_pressure", "-Q"], capture_output=True, text=True, timeout=5).stdout
        for line in out.splitlines():
            if "free percentage" in line:
                val = int(line.rsplit(":", 1)[1].strip().rstrip("%"))
    except Exception:
        val = None
    _mem_cache = (time.time(), val)
    return val
