import base64
import hashlib
import json
import os
import re
import secrets
import socket
import subprocess
import sys
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from threading import Timer
from typing import Any, NamedTuple, TypeVar
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from PIL import Image

from agent_runtime.contracts import MAX_BASE64, BackendError, Contract, Rejected, decode, encode
from agent_runtime.diagnostics import stage
from gpu_gate import CleanupError, GpuBusy, admitted_process


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None


HTTP = build_opener(ProxyHandler({}), NoRedirect())
TEMPLATE_TOKEN = re.compile(r"<\|[^>]*\|>|\[/?INST\]|</?tool_call>|<__media__>", re.I)
MODELS = Path(__file__).resolve().parents[1] / "models"
DEFAULT_FILES = {
    "LLAMA_SERVER": "llama/llama-server.exe",
    "VLM_MODEL": "Qwen3VL-2B-Instruct-Q4_K_M.gguf",
    "VLM_MMPROJ": "mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf",
    "SD_CLI": "sd/sd-cli.exe",
    "FLUX_MODEL": "flux-2-klein-4b-Q5_K_M.gguf",
    "FLUX_ENCODER": "Qwen3-4B-Q5_K_M.gguf",
    "FLUX_VAE": "flux2-vae.safetensors",
}
Response = TypeVar("Response", bound=Contract)
WEIGHT_LIMITS = {"VLM_MODEL": 2, "VLM_MMPROJ": 1, "FLUX_MODEL": 3, "FLUX_ENCODER": 3, "FLUX_VAE": 1}


def untrusted(value: str) -> str:
    if TEMPLATE_TOKEN.search(value) or any(ord(char) < 32 and char not in "\n\r\t" for char in value):
        raise Rejected("Input contains reserved control tokens")
    return value


def local_json(
    port: int, path: str, timeout: float, payload: dict[str, Any] | None = None, key: str = ""
) -> Any:
    request = Request(
        f"http://127.0.0.1:{port}{path}",
        data=None if payload is None else json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {key}"},
    )
    with HTTP.open(request, timeout=timeout) as response:
        raw = response.read(2 * MAX_BASE64 + 8192)
    return json.loads(raw)


def local_file(name: str) -> str:
    value = os.environ.get(f"VISUAL_AGENT_{name}", str(MODELS / DEFAULT_FILES[name]))
    if not re.match(r"^(?:[A-Za-z]:[\\/](?![\\/])|/(?!/))", value):
        raise BackendError(f"Set VISUAL_AGENT_{name} to an absolute local file")
    path = Path(value)
    if not path.is_absolute():
        raise BackendError(f"Set VISUAL_AGENT_{name} to an absolute local file")
    path = path.resolve()
    if not path.is_file():
        raise BackendError(f"Missing file for VISUAL_AGENT_{name}")
    if os.name == "nt" and path.drive.startswith("\\\\"):
        raise BackendError(f"VISUAL_AGENT_{name} must use a local drive")
    suffix = ".safetensors" if name == "FLUX_VAE" else ".gguf"
    if name in WEIGHT_LIMITS and (
        path.suffix.lower() != suffix or path.stat().st_size > WEIGHT_LIMITS[name] * 1024**3
    ):
        raise BackendError(f"VISUAL_AGENT_{name} exceeds the supported model configuration")
    if os.name == "nt" and name not in WEIGHT_LIMITS and path.suffix.lower() != ".exe":
        raise BackendError(f"VISUAL_AGENT_{name} must point to a native Windows executable")
    return str(path)


def child_env(*, cuda: bool = False) -> dict[str, str]:
    names = {"SYSTEMROOT", "WINDIR", "PATH", "TEMP", "TMP", "LD_LIBRARY_PATH"}
    env = {name.upper(): value for name, value in os.environ.items() if name.upper() in names}
    if cuda and os.name == "nt":
        packages = Path(sys.prefix) / "Lib" / "site-packages" / "nvidia"
        bins = sorted(str(path) for path in packages.glob("*/bin") if path.is_dir())
        env["PATH"] = os.pathsep.join([*bins, env.get("PATH", "")]).rstrip(os.pathsep)
    return env


def kill(child: subprocess.Popen[bytes]) -> None:
    if child.poll() is None:
        try:
            child.kill()
        except ProcessLookupError:
            pass


def available_port() -> int:
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return int(listener.getsockname()[1])


def wait_for_llama(child: subprocess.Popen[bytes], port: int, key: str, deadline: float) -> None:
    while time.monotonic() < deadline:
        if child.poll() is not None:
            raise BackendError("llama-server exited during startup")
        try:
            if local_json(port, "/health", 1, key=key).get("status") == "ok":
                return
        except (OSError, ValueError):
            pass
        time.sleep(0.25)
    raise BackendError("llama-server startup timed out")


class LlamaSession(NamedTuple):
    port: int
    key: str
    deadline: float

    def reply(
        self,
        system: str,
        text: str,
        image: Image.Image | None,
        schema: dict[str, Any],
        max_tokens: int,
    ) -> str:
        content: list[dict[str, Any]] = []
        if image is not None:
            content.append(
                {"type": "image_url", "image_url": {"url": "data:image/png;base64," + encode(image)}}
            )
        content.append({"type": "text", "text": text})
        instructions = (
            system.strip()
            + "\nReply with one JSON value that matches this JSON schema, following its descriptions:\n"
            + json.dumps(schema, ensure_ascii=False, separators=(",", ":"))
        )
        payload = {
            "messages": [
                {"role": "system", "content": instructions},
                {"role": "user", "content": content},
            ],
            "temperature": 0,
            "max_tokens": max_tokens,
            "response_format": {"type": "json_object", "schema": schema},
        }
        try:
            with stage("Qwen3-VL-2B-Q4_K_M") as details:
                reply = local_json(
                    self.port,
                    "/v1/chat/completions",
                    max(0.1, self.deadline - time.monotonic()),
                    payload,
                    self.key,
                )
                details["usage"] = reply.get("usage")
            content_text = reply["choices"][0]["message"]["content"]
            if not isinstance(content_text, str):
                raise TypeError("Expected text content")
            return content_text
        except (OSError, ValueError, KeyError, IndexError, TypeError) as error:
            raise BackendError("llama-server failed or returned invalid structured output") from error

    def complete_json(
        self,
        system: str,
        text: str,
        image: Image.Image | None,
        schema: dict[str, Any],
        *,
        max_tokens: int,
    ) -> Any:
        try:
            return json.loads(self.reply(system, text, image, schema, max_tokens))
        except ValueError as error:
            raise BackendError("llama-server returned invalid JSON") from error

    def complete(
        self,
        system: str,
        data: dict[str, Any],
        image: Image.Image | None,
        schema: type[Response],
        *,
        max_tokens: int = 700,
    ) -> Response:
        raw = self.reply(
            system,
            json.dumps(data, ensure_ascii=False),
            image,
            schema.model_json_schema(),
            max_tokens,
        )
        try:
            return schema.model_validate_json(raw)
        except ValueError as error:
            raise BackendError("llama-server failed or returned invalid structured output") from error


@contextmanager
def llama_session() -> Iterator[LlamaSession]:
    args = [
        local_file("LLAMA_SERVER"),
        "-m",
        local_file("VLM_MODEL"),
        "--mmproj",
        local_file("VLM_MMPROJ"),
        "--host",
        "127.0.0.1",
        "-c",
        "4096",
        "-np",
        "1",
        "-ngl",
        "99",
        "-t",
        "4",
        "--image-max-tokens",
        "768",
        "--jinja",
    ]
    port, key = available_port(), secrets.token_hex(24)
    try:
        with admitted_process(
            [*args, "--port", str(port), "--api-key", key], child_env(), "visual-vlm-"
        ) as native:
            deadline = time.monotonic() + 120
            watchdog = Timer(120, kill, args=(native.child,))
            watchdog.start()
            try:
                wait_for_llama(native.child, port, key, deadline)
                yield LlamaSession(port, key, deadline)
            finally:
                watchdog.cancel()
                watchdog.join()
    except GpuBusy as error:
        raise BackendError(str(error)) from error
    except CleanupError as error:
        raise BackendError("llama-server cleanup failed") from error
    except (OSError, subprocess.SubprocessError) as error:
        raise BackendError("llama-server failed or returned invalid structured output") from error


def ask_llama(
    system: str,
    data: dict[str, Any],
    image: Image.Image | None,
    schema: type[Response],
    *,
    max_tokens: int = 700,
) -> Response:
    with llama_session() as connection:
        return connection.complete(system, data, image, schema, max_tokens=max_tokens)


def generate(
    prompt: str,
    negative: str,
    seed: int,
    *,
    reference: Image.Image | None = None,
    size: tuple[int, int] | None = None,
) -> Image.Image:
    prompt, negative = untrusted(prompt).strip(), untrusted(negative).strip()
    if (
        not prompt
        or any(
            text.startswith("-") or re.search(r"<\s*lora\s*:", text, re.I)
            for text in (prompt, negative)
        )
        or not 0 <= seed < 2**31
    ):
        raise Rejected("Invalid diffusion prompt")
    requested = size
    size = size or (768, 768)
    reference_png = None
    if reference is not None and requested is not None:
        reference_png = base64.b64decode(encode(reference.resize(size, Image.Resampling.LANCZOS)))
    elif reference is not None:
        scale = 768 / max(reference.size)
        size = (
            max(256, round(reference.width * scale / 16) * 16),
            max(256, round(reference.height * scale / 16) * 16),
        )
        reference_png = base64.b64decode(encode(reference.resize(size, Image.Resampling.LANCZOS)))
    args = [
        local_file("SD_CLI"),
        "--diffusion-model",
        local_file("FLUX_MODEL"),
        "--llm",
        local_file("FLUX_ENCODER"),
        "--vae",
        local_file("FLUX_VAE"),
        "-p",
        prompt,
        "--negative-prompt",
        negative,
        "--seed",
        str(seed),
        "--cfg-scale",
        "1",
        "--sampling-method",
        "euler",
        "--scheduler",
        "flux2",
        "-W",
        str(size[0]),
        "-H",
        str(size[1]),
        "--steps",
        "4",
        "--threads",
        "4",
        "--mmap",
        "--attn-type",
        "flash",
        "--vae-tiling",
        "--vae-tile-size",
        "512",
        "--max-ram",
        "2",
        "--max-vram",
        "6",
        "-o",
        "output.png",
    ]
    if reference_png is not None:
        args.extend(["-r", "reference.png"])
    try:
        with (
            stage("Klein-4B-Q5_K_M") as details,
            admitted_process(
                args, child_env(cuda=True), "visual-sd-", reference_png=reference_png
            ) as native,
        ):
            details["reference"] = reference_png is not None
            if reference is not None:
                details["source_sha256"] = hashlib.sha256(
                    base64.b64decode(encode(reference))
                ).hexdigest()
            output = native.directory / "output.png"
            if (
                native.child.wait(timeout=180)
                or not output.is_file()
                or output.stat().st_size > 4_000_000
            ):
                raise BackendError("sd-cli failed to produce a PNG")
            result = decode(output_to_base64(output, size))
            if reference is not None or requested is not None:
                return result
            return result.resize((512, 512), Image.Resampling.LANCZOS)
    except GpuBusy as error:
        raise BackendError(str(error)) from error
    except CleanupError as error:
        raise BackendError("sd-cli cleanup failed") from error
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        raise BackendError("sd-cli failed or timed out") from error


def output_to_base64(output: Path, size: tuple[int, int]) -> str:
    with Image.open(output, formats=("PNG",)) as image:
        if image.size != size:
            raise ValueError("Unexpected diffusion image dimensions")
        return encode(image)


def worker(operation: str, image: Image.Image, **extra: Any) -> tuple[Image.Image, Image.Image]:
    try:
        with stage("BiRefNet" if operation == "segment" else "adaptive-" + operation):
            reply = local_json(
                8787, "/v1/edit", 60, {"operation": operation, "image_base64": encode(image), **extra}
            )
        result, mask = decode(reply["image_base64"]), decode(reply["mask_base64"], mask=True)
        if result.size != image.size or mask.size != image.size:
            raise ValueError("Unexpected worker dimensions")
        return result, mask
    except HTTPError as error:
        if error.code == 422:
            raise Rejected("The worker could not isolate or edit the requested object") from error
        raise BackendError("Segmentation worker failed") from error
    except (URLError, OSError, ValueError, KeyError, TypeError) as error:
        raise BackendError("Segmentation worker unavailable or returned invalid pixels") from error
