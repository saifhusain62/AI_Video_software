#!/bin/bash
# Tests the same path as Velorn's prompt box: Ollama plans -> Ollama writes a pro prompt -> AI video engine generates.
URL="http://127.0.0.1:5178"
DIR="$(cd "$(dirname "$0")" && pwd)"
DEFAULT_PROMPT="Cox’s Bazar beach e sunset, drone shot, dheu ashche"
PROMPT="${1:-$DEFAULT_PROMPT}"
echo "Velorn · prompt-box test"
echo "------------------------------------------------------------"
if ! curl -s -o /dev/null "$URL/api/status"; then echo "Velorn is not open. Open Velorn first."; read -r -p "Press Enter"; exit 1; fi
/usr/bin/python3 - "$URL" "$PROMPT" "$DIR" <<'PY'
import json, sys, time, urllib.request
url, prompt, folder = sys.argv[1], sys.argv[2], sys.argv[3]
def call(method, path, body=None, timeout=900):
    req = urllib.request.Request(url + path, data=json.dumps(body).encode() if body is not None else None,
                                 method=method, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())
result = {"prompt": prompt}
try:
    st = call("GET", "/api/status")
    v = st.get("video") or {}
    c = st["comfy"]
    eng = v.get("engine") or "ltx"
    print("FFmpeg:", st["ffmpeg"], "| Ollama:", st["ollama"]["online"], "| Video engine:", v.get("name", eng), "| Ready:", v.get("ready"))
    if eng == "ltx" and not c["online"]:
        print("AI engine is starting… waiting up to 3 minutes")
        for _ in range(60):
            time.sleep(3)
            if call("GET", "/api/status")["comfy"]["online"]: break
    elif not v.get("ready"):
        raise SystemExit("❌ Video engine is not ready. Run 'Setup AI Models.command' first.")
    print("\n1) Planning with Ollama:", prompt)
    t = time.time()
    plan = call("POST", "/api/ai/command", {"text": prompt, "context": {"aspect": "9:16", "clips": [], "texts": []}, "mode": "auto"})
    result["plan"] = plan
    gens = [o for o in plan["ops"] if o.get("op") == "generate_video"]
    print("   -> %d shot(s) planned in %.0fs by %s" % (len(gens), time.time() - t, plan.get("model")))
    if not gens: raise SystemExit("❌ The planner did not plan any video shot")
    shot = gens[0]
    print("\n2) Writing a pro prompt…")
    t = time.time()
    enh = call("POST", "/api/ai/enhance", {"idea": shot.get("prompt") or prompt, "style": "Cinematic, photorealistic", "camera": ""})
    result["enhanced"] = enh
    print("   -> (%.0fs) %s" % (time.time() - t, enh["prompt"][:300]))
    print("\n3) Generating with %s (portrait, 2s)…" % v.get("name", eng))
    job = call("POST", "/api/ai/generate", {"prompt": enh["prompt"], "negative": enh["negative"], "title": enh.get("title") or "Prompt test",
                                            "width": 448, "height": 832, "frames": 49, "fps": 24, "seconds": 2, "shape": "portrait", "enhance": True})
    t = time.time()
    while True:
        time.sleep(5)
        j = call("GET", "/api/jobs/" + job["id"])
        print("   [%3ds] %s %d%% %s" % (time.time() - t, j["status"], j["progress"] * 100, j["message"] or j["error"]))
        if j["status"] in ("done", "error"): break
    result["job"] = j
    if j["status"] == "done":
        print("\n✅ TEST PASSED — %s added to Media (%.0fs)" % (j["result"]["media"]["name"], j["result"]["seconds"]))
    else:
        print("\n❌ TEST FAILED:", j["error"])
except SystemExit as e:
    print(e); result["error"] = str(e)
except Exception as e:
    print("❌ TEST FAILED:", e); result["error"] = str(e)
json.dump(result, open(folder + "/workspace/ai-test-result.json", "w"), indent=1)
PY
read -r -p "Press Enter to close"
