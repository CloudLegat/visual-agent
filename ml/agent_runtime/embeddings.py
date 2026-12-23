import json
import re
from functools import lru_cache

import numpy as np
import onnxruntime as ort  # type: ignore[import-untyped]
from PIL import Image, ImageOps

from agent_runtime.backends import MODELS

ROOT = MODELS / "clip-vit-base-patch32"


@lru_cache(maxsize=1)
def model() -> ort.InferenceSession:
    options = ort.SessionOptions()
    options.intra_op_num_threads = 3
    return ort.InferenceSession(
        str(ROOT / "model_quantized.onnx"), sess_options=options, providers=["CPUExecutionProvider"]
    )


@lru_cache(maxsize=1)
def vocabulary() -> tuple[dict[str, int], dict[tuple[str, ...], int], dict[int, str]]:
    merges = (ROOT / "merges.txt").read_text(encoding="utf-8").splitlines()[1:]
    visible = list(range(33, 127)) + list(range(161, 173)) + list(range(174, 256))
    missing = [n for n in range(256) if n not in visible]
    chars = {n: chr(n) for n in visible}
    chars.update({n: chr(256 + i) for i, n in enumerate(missing)})
    return (
        json.loads((ROOT / "vocab.json").read_text(encoding="utf-8")),
        {tuple(pair.split()): i for i, pair in enumerate(merges)},
        chars,
    )


def tokens(text: str) -> list[int]:
    vocab, ranks, chars = vocabulary()
    result = [49406]
    for word in re.findall(r"'s|'t|'re|'ve|'m|'ll|'d|[^\W\d_]+|\d|[^\s\w]+|_", text.lower()):
        parts = [chars[n] for n in word.encode()]
        parts[-1] += "</w>"
        while len(parts) > 1:
            pairs = list(zip(parts, parts[1:], strict=False))
            pair = min(pairs, key=lambda key: ranks.get(key, 10**9))
            if pair not in ranks:
                break
            merged = []
            i = 0
            while i < len(parts):
                if tuple(parts[i : i + 2]) == pair:
                    merged.append("".join(pair))
                    i += 2
                else:
                    merged.append(parts[i])
                    i += 1
            parts = merged
        result.extend(vocab[part] for part in parts)
    return result[:76] + [49407]


def embed(image: Image.Image, text: str, *, visual: bool) -> list[float]:
    pixels = (
        np.asarray(ImageOps.fit(image, (224, 224), method=Image.Resampling.BICUBIC), dtype=np.float32)
        / 255
    )
    normalized = (pixels - [0.48145466, 0.4578275, 0.40821073]) / [0.26862954, 0.26130258, 0.27577711]
    ids = np.array([tokens(text)], dtype=np.int64)
    inputs = {
        "input_ids": ids,
        "attention_mask": np.ones_like(ids),
        "pixel_values": normalized.transpose(2, 0, 1)[None].astype(np.float32),
    }
    vector = model().run(["image_embeds" if visual else "text_embeds"], inputs)[0][0]
    if not np.isfinite(vector).all() or np.linalg.norm(vector) == 0:
        raise ValueError("Invalid embedding")
    return [float(x) for x in vector]
