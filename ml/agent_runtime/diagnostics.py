import subprocess
import time
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any

current: ContextVar[list[dict[str, Any]] | None] = ContextVar("trace", default=None)


@contextmanager
def stage(name: str) -> Iterator[dict[str, Any]]:
    events = current.get()
    data: dict[str, Any] = {"stage": name}
    start = time.time()
    try:
        yield data
        data["ok"] = True
    finally:
        if events is not None:
            data.setdefault("ok", False)
            data.update(start=start, ms=round((time.time() - start) * 1000))
            events.append(data)


def gpu() -> int | None:
    try:
        report = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"], timeout=3
        )
        return int(report.splitlines()[0])
    except (OSError, ValueError, subprocess.SubprocessError):
        return None
