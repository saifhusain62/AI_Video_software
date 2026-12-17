"""Low-memory UMT5 prompt encoder for FastMetal / Wan 2.2 on 16 GB Macs.

FastVideo's own encoder loads the whole 11 GB fp16 UMT5-XXL into RAM, which makes a 16 GB Mac swap for minutes.
This script builds the same model on the 'meta' device and streams ONE transformer block at a time from the
safetensors files (≈0.5 GB peak), gathers only the embedding rows it needs, and writes the result into FastVideo's
own prompt cache — so mlx_wan22_generate.py then skips its text encoder completely.

Run with FastVideo's venv python, cwd = the FastVideo checkout:
    python wan_encode.py --model-root <FastMetal-5B-QAD> --prompt "..."
"""
from __future__ import annotations

import argparse
import gc
import json
import sys
import time
from pathlib import Path


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model-root", type=Path, required=True)
    ap.add_argument("--prompt", required=True)
    ap.add_argument("--max-sequence-length", type=int, default=512)
    args = ap.parse_args()

    sys.path.insert(0, str(Path.cwd()))
    import torch
    from safetensors import safe_open
    from transformers import AutoTokenizer, UMT5Config, UMT5EncoderModel

    from examples.inference.basic.mlx_wan22_generate import _default_prompt_cache_path, _prompt_cache_fingerprint
    from fastvideo.mlx_runtime.prompt_cache import load_prompt_cache, save_prompt_cache

    root = args.model_root
    prompt = args.prompt
    L = args.max_sequence_length
    fingerprint = _prompt_cache_fingerprint(
        prompt=prompt, prompt_used=prompt, enhance_prompt=False, enhance_prompt_backend="template",
        text_encoder_root=root, max_sequence_length=L, dtype="fp16",
    )
    cache_path = _default_prompt_cache_path(fingerprint)
    if load_prompt_cache(cache_path, fingerprint) is not None:
        print("[encode] cache hit", flush=True)
        return 0

    t0 = time.time()
    te = root / "text_encoder"
    index = te / "model.safetensors.index.json"
    if index.exists():
        weight_map = json.loads(index.read_text())["weight_map"]
    else:
        files = sorted(te.glob("*.safetensors"))
        weight_map = {}
        for f in files:
            with safe_open(str(f), "pt") as h:
                for k in h.keys():
                    weight_map[k] = f.name
    handles = {}

    def handle(name: str):
        fname = weight_map[name]
        if fname not in handles:
            handles[fname] = safe_open(str(te / fname), "pt")
        return handles[fname]

    dtype = torch.float16
    config = UMT5Config.from_pretrained(str(te))
    with torch.device("meta"):
        model = UMT5EncoderModel(config)
    model.eval()
    stack = model.encoder

    tokenizer = AutoTokenizer.from_pretrained(str(root / "tokenizer"), local_files_only=True)
    tok = tokenizer([prompt], padding="max_length", max_length=L, truncation=True, add_special_tokens=True,
                    return_attention_mask=True, return_tensors="pt")
    ids, mask = tok.input_ids, tok.attention_mask
    seq_len = int(mask.gt(0).sum())

    # embedding rows only (the full table is ~2 GB)
    emb_name = "shared.weight" if "shared.weight" in weight_map else "encoder.embed_tokens.weight"
    sl = handle(emb_name).get_slice(emb_name)
    rows = {}
    for t in ids[0].tolist():
        if t not in rows:
            rows[t] = sl[t:t + 1].to(dtype)
    inputs_embeds = torch.cat([rows[t] for t in ids[0].tolist()], dim=0).unsqueeze(0)
    del rows

    ln_name = "encoder.final_layer_norm.weight"
    stack.final_layer_norm.load_state_dict({"weight": handle(ln_name).get_tensor(ln_name).to(dtype)},
                                           assign=True, strict=True)

    n_blocks = len(stack.block)
    for i, block in enumerate(stack.block):
        prefix = "encoder.block.%d." % i
        names = [k for k in weight_map if k.startswith(prefix)]

        def load(mod, _inputs, names=names, prefix=prefix, i=i):
            sd = {k[len(prefix):]: handle(k).get_tensor(k).to(dtype) for k in names}
            mod.load_state_dict(sd, assign=True, strict=True)
            print("[encode] block %d/%d" % (i + 1, n_blocks), flush=True)

        def unload(mod, _inputs, _output):
            mod.to("meta")
            gc.collect()

        block.register_forward_pre_hook(load)
        block.register_forward_hook(unload)

    with torch.no_grad():
        hidden = stack(inputs_embeds=inputs_embeds, attention_mask=mask).last_hidden_state

    # identical post-processing to FastVideo's encode_prompt()
    hidden = hidden.to(dtype)[0][:seq_len]
    embeds = torch.cat([hidden, hidden.new_zeros(L - hidden.size(0), hidden.size(1))]).unsqueeze(0)
    embeds = embeds.cpu().contiguous()
    if not torch.isfinite(embeds.float()).all():
        print("[encode] non-finite values in embeddings", flush=True)
        return 2
    ok = save_prompt_cache(cache_path, embeds.numpy(), fingerprint)
    print("[encode] done in %.1fs, cached=%s -> %s" % (time.time() - t0, ok, cache_path), flush=True)
    return 0 if ok else 3


if __name__ == "__main__":
    sys.exit(main())
