import argparse
import csv
import json
import subprocess
from pathlib import Path
from statistics import median
from time import perf_counter

import cv2
import numpy as np
import psutil

from worker import (
    MODELS,
    RESTORATIONS,
    SEGMENTERS,
    Operation,
    Pixels,
    Worker,
    edit,
    encode_image,
    prepare_image,
)


def memory(process: psutil.Process, *, cpu: bool) -> dict[str, object]:
    info = process.memory_info()
    result: dict[str, object] = {"rss_bytes": info.rss}
    if hasattr(info, "peak_wset"):
        result["peak_working_set_bytes"] = info.peak_wset
    if cpu:
        return result
    try:
        command = [
            "nvidia-smi",
            "--query-gpu=index,memory.used",
            "--format=csv,noheader,nounits",
        ]
        output = subprocess.check_output(command, text=True, timeout=3, stderr=subprocess.DEVNULL)
        result["gpu_device_used_mib"] = {
            index.strip(): int(mib.strip()) for index, mib in csv.reader(output.splitlines())
        }
    except (OSError, subprocess.SubprocessError, ValueError):
        result["gpu_device_used_mib"] = None
    return result


def offset(mask: Pixels) -> tuple[int, int]:
    x, y, w, h = cv2.boundingRect(mask)
    height, width = mask.shape
    candidates = [(width - x - w, 1, 0), (x, -1, 0), (height - y - h, 0, 1), (y, 0, -1)]
    room, vx, vy = max(candidates, key=lambda candidate: candidate[0])
    step = min(room, max(1, round(max(height, width) * 0.12)))
    if step == 0:
        raise ValueError("No destination fits inside the frame")
    return vx * step, vy * step


def main() -> int:
    parser = argparse.ArgumentParser(description="Benchmark local model inference and export PNGs")
    parser.add_argument("--photos", type=Path, default=MODELS.parent.parent / "artifacts" / "photos")
    parser.add_argument("--manifest", type=Path, default=Path(__file__).with_name("photos.json"))
    parser.add_argument("--models", type=Path, default=MODELS)
    parser.add_argument("--out", type=Path, default=Path("benchmark-output"))
    parser.add_argument("--warm", type=int, default=3)
    parser.add_argument("--segmenter", choices=SEGMENTERS)
    parser.add_argument("--restoration", choices=RESTORATIONS, default="lama")
    parser.add_argument("--extra", type=Path, action="append", default=[])
    parser.add_argument("--move-x", type=int, help="Fixed horizontal move in working pixels")
    parser.add_argument("--cpu", action="store_true")
    args = parser.parse_args()
    if not 1 <= args.warm <= 100:
        parser.error("--warm must be between 1 and 100")
    cases = json.loads(args.manifest.read_text(encoding="utf-8"))
    inputs = [(args.photos / case["file"], case) for case in cases]
    inputs.extend((path, {"file": str(path), "source": "extra"}) for path in args.extra)
    if not inputs:
        parser.error("Manifest must contain at least one photo")
    for path, case in inputs:
        if not path.is_file():
            parser.error(f"Missing {path}. Source: {case['source']}")
    if args.out.exists():
        parser.error(f"Output already exists: {args.out}")
    args.out.mkdir(parents=True)
    process = psutil.Process()
    before = memory(process, cpu=args.cpu)
    start = perf_counter()
    worker = Worker(args.models, cpu=args.cpu, segmenter=args.segmenter, restoration=args.restoration)
    startup_ms = (perf_counter() - start) * 1000
    records: list[dict[str, object]] = []
    report = {
        "runtime_before_runs": worker.status(),
        "startup_ms": startup_ms,
        "memory_before_load": before,
        "memory_after_load": memory(process, cpu=args.cpu),
        "cases": records,
    }
    seen: set[str] = set()
    failures = 0
    for index, (path, case) in enumerate(inputs):
        folder = args.out / path.stem
        while folder.exists():
            folder = folder.with_name(f"{folder.name}-{index + 1}")
        folder.mkdir()
        (folder / f"original{path.suffix}").write_bytes(path.read_bytes())
        image, _ = prepare_image(path.read_bytes())
        (folder / "working.png").write_bytes(encode_image(image))
        record = {
            **case,
            "output_folder": folder.name,
            "working_size": [image.shape[1], image.shape[0]],
            "edits": [],
        }
        records.append(record)
        mask = None
        panels = [image]
        operations: tuple[Operation, ...] = ("segment", "remove", "move")
        for operation in operations:
            entry: dict[str, object] = {"operation": operation}
            record["edits"].append(entry)
            try:
                dx, dy = 0, 0
                if operation != "segment":
                    if mask is None:
                        raise ValueError("Segmentation did not produce a mask")
                    if operation == "move":
                        dx, dy = offset(mask) if args.move_x is None else (args.move_x, 0)
                entry.update(dx=dx, dy=dy)
                durations = []
                for _ in range(args.warm + 1):
                    start = perf_counter()
                    result, result_mask = edit(worker, operation, image, mask, dx, dy)
                    durations.append((perf_counter() - start) * 1000)
                model = worker.segmenter if operation == "segment" else "lama"
                entry.update(
                    first_ms=durations[0],
                    first_call_to_model=model not in seen,
                    warm_ms=durations[1:],
                    warm_median_ms=median(durations[1:]),
                )
                seen.add(model)
                if operation == "segment":
                    mask = result_mask
                (folder / f"{operation}.png").write_bytes(encode_image(result))
                (folder / f"{operation}-mask.png").write_bytes(encode_image(result_mask))
                panels.append(result)
            except ValueError as error:
                panels.append(np.zeros_like(image))
                failures += 1
                entry["error"] = str(error)
            entry["providers_after"] = worker.status()["providers"]
            entry["memory_after"] = memory(process, cpu=args.cpu)
        labeled = []
        for label, panel in zip(("Original", "Selection", "Remove", "Move"), panels, strict=True):
            labeled_panel = cv2.copyMakeBorder(panel, 28, 0, 0, 0, cv2.BORDER_CONSTANT)
            cv2.putText(
                labeled_panel, label, (8, 20), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (255, 255, 255), 1
            )
            labeled.append(labeled_panel)
        (folder / "comparison.png").write_bytes(encode_image(np.concatenate(labeled, axis=1)))
    report["runtime"] = worker.status()
    output = args.out / "metrics.json"
    output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(output)
    return int(failures > 0)


if __name__ == "__main__":
    raise SystemExit(main())
