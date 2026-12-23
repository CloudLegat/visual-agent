import base64
import binascii
import os
import sys
from io import BytesIO
from pathlib import Path
from time import perf_counter
from typing import Literal

import cv2
import numpy as np
from numpy.typing import NDArray
from PIL import Image, ImageOps, UnidentifiedImageError

Pixels = NDArray[np.uint8]
Operation = Literal["segment", "remove", "move"]
MAX_EDGE = 1024
MAX_PIXELS = 32_000_000
MAX_FILE = 16 * 1024 * 1024
MAX_BASE64 = 4 * ((MAX_FILE + 2) // 3)
MODELS = Path(__file__).resolve().parent / "models"
SEGMENTERS = ("u2netp", "u2net", "birefnet", "isnet")
RESTORATIONS = ("lama", "texture", "refine", "synth", "adaptive")
LAMA_EDGE = 512
DLL_HANDLES: dict[Path, object] = {}


def register_cuda_dlls() -> None:
    if sys.platform != "win32":
        return
    root = Path(sys.prefix) / "Lib" / "site-packages" / "nvidia"
    for directory in sorted(root.glob("*/bin")):
        if directory.is_dir() and directory not in DLL_HANDLES:
            DLL_HANDLES[directory] = os.add_dll_directory(str(directory))
    paths = [str(directory) for directory in DLL_HANDLES]
    if paths:
        existing = os.environ.get("PATH", "").split(os.pathsep)
        os.environ["PATH"] = os.pathsep.join(paths + [item for item in existing if item not in paths])


def decode_base64(value: str) -> bytes:
    if len(value) > MAX_BASE64:
        raise ValueError("Encoded image is too large")
    try:
        return base64.b64decode(value, validate=True)
    except (ValueError, binascii.Error) as error:
        raise ValueError("Expected raw base64 image data") from error


def decode_image(data: bytes, *, mask: bool = False) -> Image.Image:
    if len(data) > MAX_FILE:
        raise ValueError("Image exceeds 16 MiB")
    formats = ("PNG",) if mask else ("PNG", "JPEG", "WEBP")
    try:
        with Image.open(BytesIO(data), formats=formats) as source:
            if source.width * source.height > MAX_PIXELS or max(source.size) > 16384:
                raise ValueError("Image dimensions exceed the decode limit")
            if getattr(source, "n_frames", 1) != 1:
                raise ValueError("Expected a single frame")
            oriented = ImageOps.exif_transpose(source)
            if mask:
                rgba = oriented.convert("RGBA")
                luminance = rgba.convert("L")
                return Image.fromarray(
                    np.where(
                        (np.asarray(luminance) >= 128) & (np.asarray(rgba.getchannel("A")) >= 128),
                        255,
                        0,
                    ).astype(np.uint8)
                )
            return oriented.convert("RGB")
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as error:
        raise ValueError("Invalid or unsupported image") from error


def prepare_image(data: bytes) -> tuple[Pixels, tuple[int, int]]:
    image = decode_image(data)
    original = image.size
    image.thumbnail((MAX_EDGE, MAX_EDGE), Image.Resampling.LANCZOS)
    return np.asarray(image), original


def prepare_mask(data: bytes, original: tuple[int, int], image: Pixels) -> Pixels:
    mask = decode_image(data, mask=True)
    working = (image.shape[1], image.shape[0])
    if mask.size not in (original, working):
        raise ValueError("Mask dimensions must match the oriented original or working image")
    if mask.size != working:
        mask = mask.resize(working, Image.Resampling.NEAREST)
    return np.asarray(mask)


def encode_image(pixels: Pixels) -> bytes:
    buffer = BytesIO()
    Image.fromarray(pixels).save(buffer, format="PNG")
    return buffer.getvalue()


def primary_mask(prediction: NDArray[np.float32], size: tuple[int, int]) -> Pixels:
    prediction = cv2.resize(prediction, size, interpolation=cv2.INTER_LINEAR).astype(
        np.float32, copy=False
    )
    if not np.isfinite(prediction).all() or float(np.max(prediction)) < 0.2:
        raise ValueError("No salient object detected")
    binary = (prediction >= max(0.2, 0.5 * float(np.max(prediction)))).astype(np.uint8)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(binary, connectivity=8)
    if count < 2:
        raise ValueError("No salient object detected")
    best = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
    return np.where(labels == best, 255, 0).astype(np.uint8)


def move_slices(mask: Pixels, dx: int, dy: int) -> tuple[tuple[slice, slice], tuple[slice, slice]]:
    x, y, w, h = cv2.boundingRect(mask)
    if x + dx < 0 or y + dy < 0 or x + w + dx > mask.shape[1] or y + h + dy > mask.shape[0]:
        raise ValueError("Move would clip the object")
    if (dx or dy) and (x == 0 or y == 0 or x + w == mask.shape[1] or y + h == mask.shape[0]):
        raise ValueError("Source mask touches the frame; a complete cutout is required")
    return (slice(y, y + h), slice(x, x + w)), (slice(y + dy, y + dy + h), slice(x + dx, x + dx + w))


def blend(background: Pixels, foreground: Pixels, alpha: NDArray[np.float32]) -> Pixels:
    weight = alpha[..., None]
    return np.rint(background * (1 - weight) + foreground * weight).astype(np.uint8)


class Worker:
    def __init__(
        self,
        model_dir: Path = MODELS,
        *,
        cpu: bool = False,
        segmenter: str | None = None,
        restoration: str | None = None,
    ):
        import onnxruntime as ort  # type: ignore[import-untyped]

        self.segmenter = (
            segmenter if segmenter is not None else os.environ.get("ML_SEGMENTER", "birefnet")
        )
        if self.segmenter not in SEGMENTERS:
            raise ValueError(f"ML_SEGMENTER must be one of {SEGMENTERS}")
        self.restoration = (
            restoration if restoration is not None else os.getenv("ML_RESTORATION", "adaptive")
        )
        if self.restoration not in RESTORATIONS:
            raise ValueError(f"ML_RESTORATION must be one of {RESTORATIONS}")
        filename = "isnet-general-use.onnx" if self.segmenter == "isnet" else f"{self.segmenter}.onnx"
        paths = (model_dir / filename, model_dir / "lama_fp32.onnx")
        for path in paths:
            if not path.is_file():
                raise FileNotFoundError(path)
        self.available_providers = ort.get_available_providers()
        self.preload_error: str | None = None
        self.requested_providers = ["CPUExecutionProvider"]
        if not cpu and "CUDAExecutionProvider" in self.available_providers:
            try:
                register_cuda_dlls()
                ort.preload_dlls(directory="")
            except (ImportError, OSError, RuntimeError) as error:
                self.preload_error = str(error)
            self.requested_providers.insert(0, "CUDAExecutionProvider")
        start = perf_counter()
        self.segmentation, self.lama = (
            ort.InferenceSession(
                str(path),
                providers=self.requested_providers,
                provider_options=[
                    {"arena_extend_strategy": "kSameAsRequested"}
                    if provider == "CUDAExecutionProvider"
                    else {}
                    for provider in self.requested_providers
                ],
            )
            for path in paths
        )
        self.segment_options = ort.RunOptions()
        if "CUDAExecutionProvider" in self.segmentation.get_providers():
            self.segment_options.add_run_config_entry("memory.enable_memory_arena_shrinkage", "gpu:0")
        self.load_ms = (perf_counter() - start) * 1000

    def status(self) -> dict[str, object]:
        return {
            "ok": True,
            "available_providers": self.available_providers,
            "requested_providers": self.requested_providers,
            "segmenter": self.segmenter,
            "restoration": self.restoration,
            "providers": {
                self.segmenter: self.segmentation.get_providers(),
                "lama": self.lama.get_providers(),
            },
            "preload_error": self.preload_error,
            "model_load_ms": self.load_ms,
        }

    def segment(self, image: Pixels) -> Pixels:
        advanced = self.segmenter in ("birefnet", "isnet")
        edge = 1024 if advanced else 320
        resized = np.asarray(Image.fromarray(image).resize((edge, edge), Image.Resampling.LANCZOS))
        scale = 255.0 if self.segmenter == "birefnet" else max(float(resized.max()), 1.0)
        normalized = resized.astype(np.float32) / scale
        mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
        std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
        if self.segmenter == "isnet":
            mean, std = np.full(3, 0.5, np.float32), np.ones(3, np.float32)
        model_input = self.segmentation.get_inputs()[0]
        dtype = np.float16 if model_input.type == "tensor(float16)" else np.float32
        tensor = np.ascontiguousarray(((normalized - mean) / std).transpose(2, 0, 1)[None], dtype=dtype)
        outputs = [output.name for output in self.segmentation.get_outputs()]
        output_name = "output_image" if self.segmenter == "birefnet" else outputs[0]
        prediction = np.asarray(
            self.segmentation.run([output_name], {model_input.name: tensor}, self.segment_options)[0]
        )
        if prediction.ndim != 4 or prediction.shape[:2] != (1, 1):
            raise ValueError(f"Unexpected segmentation output shape: {prediction.shape}")
        size = (image.shape[1], image.shape[0])
        if not advanced:
            return primary_mask(prediction[0, 0], size)
        scores = prediction[0, 0].astype(np.float32)
        if not np.isfinite(scores).all() or scores.max() == scores.min():
            raise ValueError("No salient object detected")
        if self.segmenter == "birefnet":
            scores = 1 / (1 + np.exp(-np.clip(scores, -80, 80)))
        else:
            scores = (scores - scores.min()) / (scores.max() - scores.min())
        mask = np.where(cv2.resize(scores, size) >= 0.5, 255, 0).astype(np.uint8)
        if not np.any(mask):
            raise ValueError("No salient object detected")
        return recover_spokes(image, mask) if self.restoration == "adaptive" else mask

    def inpaint(self, image: Pixels, mask: Pixels) -> Pixels:
        x, y, w, h = cv2.boundingRect(mask)
        side = min(max(image.shape[:2]), max(w, h) + 2 * max(32, max(w, h) // 3))
        crop_w, crop_h = min(side, image.shape[1]), min(side, image.shape[0])
        left = min(max(0, x - (crop_w - w) // 2), image.shape[1] - crop_w)
        top = min(max(0, y - (crop_h - h) // 2), image.shape[0] - crop_h)
        region = np.s_[top : top + crop_h, left : left + crop_w]
        crop_mask = mask[region]
        clean = image[region].copy()
        clean[crop_mask != 0] = 0
        if self.restoration == "refine":
            restored = self.run_letterboxed(clean, crop_mask)
        else:
            size = (LAMA_EDGE, LAMA_EDGE)
            rgb = np.asarray(cv2.resize(clean, size, interpolation=cv2.INTER_LINEAR), np.uint8)
            interpolation = cv2.INTER_AREA if max(crop_h, crop_w) > LAMA_EDGE else cv2.INTER_LINEAR
            fill = cv2.resize(crop_mask.astype(np.float32), size, interpolation=interpolation) > 0
            restored = np.asarray(cv2.resize(self.run_lama(rgb, fill), (crop_w, crop_h)), np.float32)
        result = image.copy()
        result[region] = np.rint(np.clip(restored, 0, 255)).astype(np.uint8)
        if self.restoration == "texture":
            return restore_texture(image, result, mask)
        if self.restoration == "refine":
            return restore_detail(image, result, mask, max(1.0, max(crop_w, crop_h) / LAMA_EDGE))
        return result

    def run_lama(self, rgb: Pixels, hole: NDArray[np.bool_]) -> NDArray[np.float32]:
        rgb = rgb.copy()
        rgb[hole] = 0
        output = self.lama.run(
            None,
            {
                "image": np.ascontiguousarray(rgb.transpose(2, 0, 1)[None], dtype=np.float32) / 255,
                "mask": hole.astype(np.float32)[None, None],
            },
        )[0]
        return np.asarray(output[0], dtype=np.float32).transpose(1, 2, 0)

    def run_letterboxed(self, clean: Pixels, crop_mask: Pixels) -> NDArray[np.float32]:
        crop_h, crop_w = crop_mask.shape
        scale = LAMA_EDGE / max(crop_w, crop_h)
        fit_w, fit_h = max(1, round(crop_w * scale)), max(1, round(crop_h * scale))
        shrink = scale < 1
        rgb = cv2.resize(
            clean, (fit_w, fit_h), interpolation=cv2.INTER_AREA if shrink else cv2.INTER_LINEAR
        )
        hole = cv2.resize(
            crop_mask.astype(np.float32),
            (fit_w, fit_h),
            interpolation=cv2.INTER_AREA if shrink else cv2.INTER_NEAREST,
        )
        pad = (0, LAMA_EDGE - fit_h, 0, LAMA_EDGE - fit_w)
        padded = np.asarray(cv2.copyMakeBorder(rgb, *pad, cv2.BORDER_REFLECT), np.uint8)
        hole = cv2.copyMakeBorder(hole, *pad, cv2.BORDER_REFLECT)
        output = self.run_lama(padded, hole > 0)[:fit_h, :fit_w]
        resized = cv2.resize(output, (crop_w, crop_h), interpolation=cv2.INTER_CUBIC)
        return np.asarray(resized, np.float32)


def ellipse(radius: int) -> Pixels:
    return np.asarray(
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * radius + 1, 2 * radius + 1)), np.uint8
    )


def local_mean(
    values: NDArray[np.float32], weight: NDArray[np.float32], sigma: float
) -> tuple[NDArray[np.float32], NDArray[np.float32]]:
    support = np.asarray(cv2.GaussianBlur(weight, (0, 0), sigma), np.float32)
    spread = weight[..., None] if values.ndim == 3 else weight
    total = np.asarray(cv2.GaussianBlur(values * spread, (0, 0), sigma), np.float32)
    divisor = np.maximum(support, 1e-3)
    return total / (divisor[..., None] if values.ndim == 3 else divisor), support


def halo_reach(core: Pixels, scale: float = 1.0) -> int:
    return int(np.clip(round(0.016 * scale * np.sqrt(cv2.countNonZero(core))), 2, round(12 * scale)))


def expand_halo(image: Pixels, core: Pixels, erase: Pixels, *, scale: float = 1.0) -> Pixels:
    reach = halo_reach(core, scale)
    lab = np.asarray(
        cv2.GaussianBlur(cv2.cvtColor(image, cv2.COLOR_RGB2LAB).astype(np.float32), (0, 0), 1.2),
        np.float32,
    )
    near = cv2.dilate(erase, ellipse(reach + 3))
    outer = ((cv2.dilate(erase, ellipse(3 * reach + 8)) != 0) & (near == 0)).astype(np.float32)
    if not np.any(outer):
        return erase
    inner = ((erase != 0) & (cv2.erode(erase, ellipse(reach)) == 0)).astype(np.float32)
    sigma = 2 * reach + 6
    background, background_support = local_mean(lab, outer, sigma)
    foreground, foreground_support = local_mean(lab, inner, sigma)
    offset = lab - background
    direction = foreground - background
    deviation = np.linalg.norm(offset, axis=2)
    alignment = np.sum(offset * direction, axis=2) / np.maximum(
        deviation * np.linalg.norm(direction, axis=2), 1e-3
    )
    threshold = max(4.0, 2 * float(np.median(deviation[outer != 0])))
    body = cv2.dilate(cv2.morphologyEx(erase, cv2.MORPH_OPEN, ellipse(reach)), ellipse(2 * reach))
    within = cv2.distanceTransform(np.where(core != 0, 0, 255).astype(np.uint8), cv2.DIST_L2, 5)
    halo = (
        (deviation > threshold)
        & (alignment >= 0.75)
        & (background_support > 0.02)
        & (foreground_support > 0.02)
        & (body != 0)
        & (within <= reach)
    )
    grown = erase.copy()
    step = np.ones((3, 3), np.uint8)
    for _ in range(reach):
        frontier = (cv2.dilate(grown, step) != 0) & (grown == 0) & halo
        if not np.any(frontier):
            break
        grown[frontier] = 255
    free = (grown == 0).astype(np.uint8)
    count, labels = cv2.connectedComponents(free, connectivity=8)
    depth = cv2.distanceTransform(free, cv2.DIST_L2, 5)
    peak = np.zeros(count, np.float32)
    np.maximum.at(peak, labels.ravel(), depth.ravel())
    enclosed = peak <= reach
    enclosed[0] = False
    enclosed[np.unique(np.concatenate((labels[0], labels[-1], labels[:, 0], labels[:, -1])))] = False
    grown[enclosed[labels]] = 255
    return grown


def restore_detail(image: Pixels, fill: Pixels, erase: Pixels, sigma: float) -> Pixels:
    def band(values: NDArray[np.float32]) -> NDArray[np.float32]:
        return np.asarray(values - cv2.GaussianBlur(values, (0, 0), sigma), dtype=np.float32)

    valid = cv2.erode((erase == 0).astype(np.uint8), np.ones((5, 5), np.uint8)).astype(np.float32)
    hole = (erase != 0).astype(np.float32)
    width = 4 * sigma + 8
    source = np.asarray(cv2.cvtColor(image, cv2.COLOR_RGB2GRAY), np.float32)
    restored = np.asarray(cv2.cvtColor(fill, cv2.COLOR_RGB2GRAY), np.float32)
    target, _ = local_mean(np.square(band(source)), valid, width)
    current, _ = local_mean(np.square(band(restored)), hole, width)
    gain = np.clip(np.sqrt(target / np.maximum(current, 1.0)), 1, 2)
    gain = 1 + (gain - 1) * np.clip(cv2.distanceTransform(erase, cv2.DIST_L2, 5) / 3, 0, 1)
    values = fill.astype(np.float32)
    sharpened = values + (gain[..., None] - 1) * band(values)
    result = fill.copy()
    inside = erase != 0
    result[inside] = np.rint(np.clip(sharpened[inside], 0, 255)).astype(np.uint8)
    return result


def restore_texture(image: Pixels, fill: Pixels, erase: Pixels) -> Pixels:
    gray = cv2.cvtColor(image, cv2.COLOR_RGB2GRAY).astype(np.float32)
    restored = cv2.cvtColor(fill, cv2.COLOR_RGB2GRAY).astype(np.float32)
    valid = (erase == 0).astype(np.float32)
    valid = cv2.erode(valid, np.ones((9, 9), np.uint8))
    detail = gray - cv2.GaussianBlur(gray, (9, 9), 1.4)
    support = cv2.GaussianBlur(valid, (0, 0), 12)
    energy = cv2.GaussianBlur(np.square(detail) * valid, (0, 0), 12) / np.maximum(support, 0.01)
    fill_detail = restored - cv2.GaussianBlur(restored, (9, 9), 1.4)
    fill_energy = cv2.GaussianBlur(np.square(fill_detail), (0, 0), 4)
    amplitude = np.minimum(np.sqrt(np.maximum(energy - fill_energy, 0)), 9)
    amplitude *= np.clip((support - 0.015) / 0.12, 0, 1)
    amplitude *= np.clip(cv2.distanceTransform(erase, cv2.DIST_L2, 5) / 4, 0, 1)
    noise = np.asarray(np.random.default_rng(0).standard_normal(gray.shape, dtype=np.float32))
    band = cv2.GaussianBlur(noise, (5, 5), 0.65) - cv2.GaussianBlur(noise, (9, 9), 1.4)
    result = fill.copy()
    inside = erase != 0
    result[inside] = np.rint(np.clip(fill[inside] + (4 * band * amplitude)[inside, None], 0, 255))
    return result


PATCH = 7
PATCH_OFFSETS = [
    (dy, dx)
    for dy in range(-(PATCH // 2), PATCH // 2 + 1)
    for dx in range(-(PATCH // 2), PATCH // 2 + 1)
]
Coordinates = NDArray[np.int64]


def natural_texture(image: Pixels, erase: Pixels) -> bool:
    area = cv2.countNonZero(erase)
    contours, _ = cv2.findContours(erase, cv2.RETR_LIST, cv2.CHAIN_APPROX_NONE)
    perimeter = sum(len(contour) for contour in contours)
    if 2 * area / max(perimeter, 1) < 0.05 * max(erase.shape):
        return False
    ring = (cv2.dilate(erase, ellipse(40)) != 0) & (cv2.dilate(erase, ellipse(4)) == 0)
    if np.count_nonzero(ring) < area // 4:
        return False
    gray = np.asarray(cv2.cvtColor(image, cv2.COLOR_RGB2GRAY), np.float32)
    fine = np.abs(gray - cv2.GaussianBlur(gray, (0, 0), 1.5))
    smooth = cv2.GaussianBlur(gray, (0, 0), 2)
    gx, gy = cv2.Sobel(smooth, cv2.CV_32F, 1, 0), cv2.Sobel(smooth, cv2.CV_32F, 0, 1)
    jxx, jyy, jxy = (cv2.GaussianBlur(value, (0, 0), 12) for value in (gx * gx, gy * gy, gx * gy))
    coherence = np.sqrt(np.square(jxx - jyy) + 4 * np.square(jxy)) / np.maximum(jxx + jyy, 1e-3)
    return float(fine[ring].mean()) >= 4 and float(np.median(coherence[ring])) < 0.7


def recover_spokes(image: Pixels, mask: Pixels) -> Pixels:
    _, _, width, height = cv2.boundingRect(mask)
    if cv2.countNonZero(mask) > 0.45 * width * height:
        return mask
    opened = cv2.morphologyEx(mask, cv2.MORPH_OPEN, ellipse(3))
    contours, _ = cv2.findContours(opened, cv2.RETR_LIST, cv2.CHAIN_APPROX_NONE)
    gray = cv2.cvtColor(image, cv2.COLOR_RGB2GRAY).astype(np.float32)
    result = mask.copy()
    for contour in contours:
        area = cv2.contourArea(contour, oriented=True)
        if area < 2000 or len(contour) < 5:
            continue
        x, y, w, h = cv2.boundingRect(contour)
        radius = min(w, h) / 2
        if not 0.75 < w / h < 1.33 or not 0.5 < area / (w * h) < 0.86:
            continue
        cx, cy = x + w / 2, y + h / 2
        if not mask[round(cy), round(cx)]:
            continue
        samples = min(760, int(2 * np.pi * radius))
        angles = np.arange(samples)[:, None, None] * (2 * np.pi / samples)
        along = np.arange(0.22 * radius, 1.15 * radius, max(1, radius / 120))[None, None, :]
        limit = min(20, round(radius * 0.2))
        offset = np.arange(-limit, limit + 1)[None, :, None]
        u, v = np.cos(angles), np.sin(angles)
        px = (cx + along * u - offset * v).astype(np.float32)
        py = (cy + along * v + offset * u).astype(np.float32)

        def sample(distance: float) -> NDArray[np.float32]:
            xx = (px - distance * v).astype(np.float32).reshape(-1, px.shape[-1])
            yy = (py + distance * u).astype(np.float32).reshape(xx.shape)
            values = cv2.remap(gray, xx, yy, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
            return np.asarray(values.reshape(px.shape), np.float32)

        ridge = np.minimum(sample(-2), sample(2)) - sample(0)
        score = np.clip(ridge, -16, 40).mean(axis=2)
        peaks = (score == cv2.dilate(score, np.ones((9, 7), np.uint8))) & (score > 6)
        if np.count_nonzero(peaks) < 6:
            continue
        xs = np.clip(np.rint(px[peaks]).astype(int), 0, mask.shape[1] - 1)
        ys = np.clip(np.rint(py[peaks]).astype(int), 0, mask.shape[0] - 1)
        valid = (ridge[peaks] > 4) & (along[0, 0, :] <= radius * 1.05)
        result[ys[valid], xs[valid]] = 255
    return result


def surface_detail(image: Pixels, fill: Pixels, erase: Pixels) -> Pixels:
    luminance = cv2.cvtColor(image, cv2.COLOR_RGB2GRAY).astype(np.float32)
    high = luminance - cv2.GaussianBlur(luminance, (0, 0), 1.5)
    energy = cv2.blur(np.abs(high), (13, 13))
    valid = cv2.erode(255 - erase, ellipse(12)) > 0
    sy, sx = np.nonzero(valid)
    if len(sy) < 100:
        return fill
    source = cv2.blur(image.astype(np.float32), (13, 13))
    target = cv2.blur(fill.astype(np.float32), (13, 13))
    result = fill.copy()
    rng = np.random.default_rng(42)
    height, width = erase.shape
    blocks = cv2.dilate(erase, np.ones((11, 11), np.uint8))[5::10, 5::10]
    for i, j in np.argwhere(blocks):
        y, x = int(i * 10 + 5), int(j * 10 + 5)
        if y + 5 > height or x + 5 > width:
            continue
        region = np.s_[y - 5 : y + 5, x - 5 : x + 5]
        idx = rng.integers(len(sy), size=256)
        yy, xx = sy[idx], sx[idx]
        cost = np.linalg.norm(source[yy, xx] - target[y, x], axis=1) + np.hypot(yy - y, xx - x) * 0.15
        k = int(np.argmin(cost))
        a, b = yy[k], xx[k]
        if (
            cost[k] > 50
            or energy[a, b] < 5
            or min(a, b) < 5
            or a + 5 > len(image)
            or b + 5 > image.shape[1]
        ):
            continue
        residual = high[a - 5 : a + 5, b - 5 : b + 5]
        result[region] = np.clip(
            fill[region].astype(np.float32) + 0.72 * residual[..., None], 0, 255
        ).astype(np.uint8)
    return result


def smooth_flanks(image: Pixels, erase: Pixels) -> Pixels | None:
    rows = np.flatnonzero(erase.any(axis=1))
    left = erase[rows].argmax(axis=1)
    right = erase.shape[1] - 1 - erase[rows, ::-1].argmax(axis=1)
    if np.any(left < 6) or np.any(right >= erase.shape[1] - 6):
        return None
    flank = np.arange(1, 7)
    a = image[rows[:, None], left[:, None] - flank]
    b = image[rows[:, None], right[:, None] + flank]
    if max(np.median(a.std(axis=1)), np.median(b.std(axis=1))) > 4:
        return None
    start = np.median(a, axis=1)
    end = np.median(b, axis=1)
    if np.median(np.abs(start - end)) > 14:
        return None
    bright = (start.mean(axis=1) - end.mean(axis=1)) > 45
    start[bright] = end[bright]
    bright = (end.mean(axis=1) - start.mean(axis=1)) > 45
    end[bright] = start[bright]
    fraction = np.clip((np.arange(image.shape[1]) - left[:, None]) / (right - left + 1)[:, None], 0, 1)
    result = image.copy()
    result[rows] = np.rint(start[:, None] + fraction[..., None] * (end - start)[:, None]).astype(
        np.uint8
    )
    return result


def low_frequency(image: Pixels, erase: Pixels) -> NDArray[np.float32]:
    size = (max(2, image.shape[1] // 8), max(2, image.shape[0] // 8))
    weight = (erase == 0).astype(np.float32)
    keep = cv2.resize(weight, size, interpolation=cv2.INTER_AREA)
    values = cv2.resize(image * weight[..., None], size, interpolation=cv2.INTER_AREA)
    values /= np.maximum(keep[..., None], 0.001)
    missing = keep < 0.5
    values[missing] = np.median(values[~missing], axis=0)
    for _ in range(max(size) * 3):
        values[missing] = cv2.blur(values, (5, 5))[missing]
    return np.asarray(
        cv2.resize(values, (image.shape[1], image.shape[0]), interpolation=cv2.INTER_CUBIC), np.float32
    )


def quilt_texture(image: Pixels, erase: Pixels, *, directional: bool = False) -> Pixels:
    size = min(80, max(28, min(max(erase.shape) // 14, min(erase.shape) // 9)))
    x, y, w, h = cv2.boundingRect(erase)
    margin = max(12, min(w, h) // 6)
    rng = np.random.default_rng(42)
    clean = cv2.distanceTransform(255 - erase, cv2.DIST_L2, 5)
    while size >= 24:
        border = size // 2
        candidates = np.argwhere(clean[border:-border, border:-border] > size * 0.75 + 3) + border
        if not directional:
            cy, cx = candidates.T
            candidates = candidates[
                (cx >= x - margin + border)
                & (cx < x + w + margin - border)
                & (cy >= y - margin + border)
                & (cy < y + h + margin - border)
            ]
        if len(candidates) > 200:
            break
        size = size * 3 // 4
    else:
        raise ValueError("Insufficient clean texture")
    pad = size // 2
    gray = cv2.cvtColor(image, cv2.COLOR_RGB2GRAY).astype(np.float32)
    detail = cv2.blur(np.abs(gray - cv2.GaussianBlur(gray, (0, 0), 1.5)), (size, size))
    typical = np.median(detail[tuple(candidates.T)])
    if directional:
        detailed = candidates[detail[tuple(candidates.T)] >= typical * 0.75]
        if len(detailed) > 100:
            candidates = detailed
    result = np.asarray(cv2.copyMakeBorder(image, pad, size, pad, size, cv2.BORDER_REFLECT), np.uint8)
    source = result.copy()
    empty = cv2.copyMakeBorder(erase, pad, size, pad, size, cv2.BORDER_CONSTANT)
    allowed = empty.copy()
    depth = cv2.distanceTransform(empty, cv2.DIST_L2, 5)
    stride = size // 2
    yy, xx = np.mgrid[:size, :size]
    radial = np.hypot(yy - pad, xx - pad) / pad
    centers = [
        (i, j)
        for i in range(0, image.shape[0] + stride, stride)
        for j in range(0, image.shape[1] + stride, stride)
        if np.any(empty[i : i + size, j : j + size])
    ]
    rng.shuffle(centers)
    centers.sort(key=lambda p: depth[p[0] + pad, p[1] + pad])
    for i, j in centers:
        patch = result[i : i + size, j : j + size]
        hole = empty[i : i + size, j : j + size]
        if not np.any(hole):
            continue
        sy, sx = candidates[rng.integers(len(candidates), size=128)].T
        di, dj = np.nonzero((hole[::5, ::5] == 0) & (radial[::5, ::5] < 1))
        di, dj = di * 5, dj * 5
        diff = source[sy[:, None] + di, sx[:, None] + dj].astype(np.float32) - patch[di, dj]
        cost = np.sum(np.abs(diff), axis=(1, 2)) / (3 * max(1, len(di)))
        cost += (np.abs(sy - i) * 55 + np.abs(sx - j) * 8) / max(erase.shape)
        cost += np.maximum(0, typical - detail[sy, sx]) * 1.2
        k = int(np.argmin(cost))
        donor = source[sy[k] : sy[k] + size, sx[k] : sx[k] + size]
        noise = cv2.resize(rng.normal(0, 0.08, (6, 6)), (size, size))
        alpha = np.clip((1 - radial + noise) * 8, 0, 1)
        alpha[allowed[i : i + size, j : j + size] == 0] = 0
        alpha[(hole != 0) & (radial < 1)] = 1
        rotation = cv2.getRotationMatrix2D((pad, pad), rng.uniform(-12, 12), rng.uniform(1.0, 1.17))
        rotated = cv2.warpAffine(
            donor, rotation, (size, size), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REFLECT
        )
        patch[:] = blend(
            patch, donor if directional else np.asarray(rotated, np.uint8), alpha.astype(np.float32)
        )
        hole[alpha == 1] = 0
    if np.any(empty):
        raise ValueError("Incomplete texture")
    cropped = np.asarray(result[pad : pad + image.shape[0], pad : pad + image.shape[1]], np.uint8)
    if directional:
        base = low_frequency(image, erase)
        residual = cropped.astype(np.float32) - cv2.GaussianBlur(cropped.astype(np.float32), (0, 0), 4)
        return np.clip(base + residual, 0, 255).astype(np.uint8)
    return np.asarray(
        cv2.addWeighted(cropped, 1.35, cv2.GaussianBlur(cropped, (5, 5), 1), -0.35, 0), np.uint8
    )


def clean_texture_edges(image: Pixels, core: Pixels, erase: Pixels) -> Pixels:
    grown = expand_halo(image, core, erase, scale=2)
    margin = cv2.dilate(erase, ellipse(max(1, halo_reach(core) // 2)))
    return np.asarray(np.maximum(grown, margin), np.uint8)


class PatchLevel:
    def __init__(self, image: NDArray[np.float32], hole: NDArray[np.bool_], banned: NDArray[np.bool_]):
        radius = PATCH // 2
        self.image, self.hole = image, hole
        self.height, self.width = hole.shape
        allowed = (~banned).astype(np.uint8)
        kernel = np.ones((PATCH, PATCH), np.uint8)
        self.source_ok = cv2.erode(allowed, kernel, borderType=cv2.BORDER_CONSTANT, borderValue=0) != 0
        self.source_y, self.source_x = np.nonzero(self.source_ok)
        self.target_y, self.target_x = np.nonzero(cv2.dilate(hole.astype(np.uint8), kernel) != 0)
        self.padded = np.pad(image, ((radius, radius), (radius, radius), (0, 0)), mode="edge")

    def distance(
        self,
        estimate: NDArray[np.float32],
        target: tuple[Coordinates, Coordinates],
        source: tuple[Coordinates, Coordinates],
    ) -> NDArray[np.float32]:
        radius = PATCH // 2
        padded = np.pad(estimate, ((radius, radius), (radius, radius), (0, 0)), mode="edge")
        total = np.zeros(target[0].shape, np.float32)
        for dy, dx in PATCH_OFFSETS:
            a = padded[target[0] + dy + radius, target[1] + dx + radius]
            b = self.padded[source[0] + dy + radius, source[1] + dx + radius]
            total += np.square(a - b).sum(axis=1)
        return total

    def vote(
        self,
        estimate: NDArray[np.float32],
        source: tuple[Coordinates, Coordinates],
        weight: NDArray[np.float32],
    ) -> NDArray[np.float32]:
        radius = PATCH // 2
        size = self.height * self.width
        total = np.zeros((size, 3), np.float64)
        weights = np.zeros(size, np.float64)
        for dy, dx in PATCH_OFFSETS:
            y, x = self.target_y + dy, self.target_x + dx
            inside = (y >= 0) & (y < self.height) & (x >= 0) & (x < self.width)
            inside[inside] = self.hole[y[inside], x[inside]]
            flat = y[inside] * self.width + x[inside]
            values = self.padded[source[0][inside] + dy + radius, source[1][inside] + dx + radius]
            for channel in range(3):
                total[:, channel] += np.bincount(flat, values[:, channel] * weight[inside], size)
            weights += np.bincount(flat, weight[inside], size)
        result = estimate.copy()
        flat_hole = self.hole.ravel() & (weights > 0)
        averaged = (total[flat_hole] / weights[flat_hole, None]).astype(np.float32)
        result.reshape(-1, 3)[flat_hole] = averaged
        return result


def similarity(distance: NDArray[np.float32], sharpness: float) -> NDArray[np.float32]:
    scale = max(float(np.median(distance)), 1e-3) * sharpness
    return np.maximum(np.exp(-distance / scale), 1e-4).astype(np.float32)


def refine_field(
    level: PatchLevel,
    estimate: NDArray[np.float32],
    source: tuple[Coordinates, Coordinates],
    iterations: int,
    rng: np.random.Generator,
) -> tuple[NDArray[np.float32], tuple[Coordinates, Coordinates]]:
    target = (level.target_y, level.target_x)
    count = len(level.target_y)
    index = np.full((level.height, level.width), -1, np.int64)
    index[target] = np.arange(count)
    sy, sx = source
    for _ in range(iterations):
        current = level.distance(estimate, target, (sy, sx))

        def attempt(cy: Coordinates, cx: Coordinates) -> None:
            nonlocal sy, sx, current
            cy, cx = np.clip(cy, 0, level.height - 1), np.clip(cx, 0, level.width - 1)
            valid = level.source_ok[cy, cx]
            candidate = np.full(count, np.inf, np.float32)
            if np.any(valid):
                candidate[valid] = level.distance(
                    estimate, (target[0][valid], target[1][valid]), (cy[valid], cx[valid])
                )
            better = candidate < current
            sy, sx = np.where(better, cy, sy), np.where(better, cx, sx)
            current = np.where(better, candidate, current)

        for jump in (8, 4, 2, 1):
            for dy, dx in ((0, jump), (jump, 0), (0, -jump), (-jump, 0)):
                ny, nx = target[0] - dy, target[1] - dx
                inside = (ny >= 0) & (ny < level.height) & (nx >= 0) & (nx < level.width)
                neighbor = np.where(
                    inside, index[np.clip(ny, 0, level.height - 1), np.clip(nx, 0, level.width - 1)], -1
                )
                known = neighbor >= 0
                by = np.where(known, sy[np.maximum(neighbor, 0)], ny)
                bx = np.where(known, sx[np.maximum(neighbor, 0)], nx)
                attempt(np.where(inside, by + dy, sy), np.where(inside, bx + dx, sx))
        radius = max(level.height, level.width)
        while radius >= 1:
            attempt(
                sy + rng.integers(-radius, radius + 1, count),
                sx + rng.integers(-radius, radius + 1, count),
            )
            radius //= 2
        pick = rng.integers(0, len(level.source_y), count)
        attempt(level.source_y[pick], level.source_x[pick])
        estimate = level.vote(estimate, (sy, sx), similarity(current, 0.5))
    return estimate, (sy, sx)


def synthesize_texture(image: Pixels, erase: Pixels) -> Pixels:
    hole = erase != 0
    _, _, w, h = cv2.boundingRect(erase)
    banned = cv2.dilate(erase, ellipse(2)) != 0
    images, holes, bans = [image.astype(np.float32)], [hole], [banned]
    while max(w, h) / 2 ** (len(images) - 1) > 48 and min(images[-1].shape[:2]) // 2 > 4 * PATCH:
        images.append(np.asarray(cv2.pyrDown(images[-1]), np.float32))
        size = (images[-1].shape[1], images[-1].shape[0])
        holes.append(cv2.resize(holes[-1].astype(np.float32), size, interpolation=cv2.INTER_AREA) > 0)
        bans.append(cv2.resize(bans[-1].astype(np.float32), size, interpolation=cv2.INTER_AREA) > 0)
    if len(images) == 1 or not np.any(
        cv2.erode((~bans[-1]).astype(np.uint8), np.ones((PATCH, PATCH), np.uint8))
    ):
        raise ValueError("Not enough clean texture around the selection")
    rng = np.random.default_rng(0)
    previous: PatchLevel | None = None
    source: tuple[Coordinates, Coordinates] = (np.zeros(0, np.int64), np.zeros(0, np.int64))
    estimate = images[-1]
    for depth in range(len(images) - 1, -1, -1):
        level = PatchLevel(images[depth], holes[depth], bans[depth])
        target = (level.target_y, level.target_x)
        if previous is None:
            estimate = fill_smooth(level.image, ~level.hole)
            pick = rng.integers(0, len(level.source_y), len(level.target_y))
            source = (level.source_y[pick], level.source_x[pick])
        else:
            index = np.full(previous.hole.shape, -1, np.int64)
            index[previous.target_y, previous.target_x] = np.arange(len(previous.target_y))
            parent = index[
                np.clip(target[0] // 2, 0, previous.height - 1),
                np.clip(target[1] // 2, 0, previous.width - 1),
            ]
            mapped = parent >= 0
            sy = np.where(mapped, 2 * source[0][np.maximum(parent, 0)] + target[0] % 2, target[0])
            sx = np.where(mapped, 2 * source[1][np.maximum(parent, 0)] + target[1] % 2, target[1])
            sy, sx = np.clip(sy, 0, level.height - 1), np.clip(sx, 0, level.width - 1)
            invalid = ~level.source_ok[sy, sx]
            pick = rng.integers(0, len(level.source_y), int(invalid.sum()))
            sy[invalid], sx[invalid] = level.source_y[pick], level.source_x[pick]
            source = (sy, sx)
            estimate = level.vote(level.image, source, np.ones(len(sy), np.float32))
        if depth:
            estimate, source = refine_field(level, estimate, source, 6 if previous is None else 4, rng)
        else:
            weight = similarity(level.distance(estimate, target, source), 0.25)
            estimate = level.vote(level.image, source, weight)
        previous = level
    result = image.copy()
    result[hole] = np.rint(np.clip(estimate[hole], 0, 255)).astype(np.uint8)
    return result


def fill_smooth(image: NDArray[np.float32], valid: NDArray[np.bool_]) -> NDArray[np.float32]:
    weight = valid.astype(np.float32)
    result = image.copy()
    filled = valid.copy()
    for sigma in (2, 4, 8, 16, 32, 64, 128):
        mean, support = local_mean(image, weight, sigma)
        take = ~filled & (support > 0.05)
        result[take] = mean[take]
        filled |= take
    result[~filled] = image[valid].mean(axis=0)
    return result


def contact_shadow(image: Pixels, mask: Pixels) -> NDArray[np.float32]:
    shadow = np.zeros(mask.shape, dtype=np.float32)
    x, y, w, h = cv2.boundingRect(mask)
    if min(w, h) < 24 or not 0.65 <= w / h <= 1.65:
        return shadow
    if cv2.countNonZero(mask) < 0.55 * w * h:
        return shadow

    side = round(w * 0.42)
    sample = max(5, w // 10)
    left = max(sample, x - side)
    right = min(mask.shape[1] - sample, x + w + side)
    top, bottom = y + round(h * 0.82), min(mask.shape[0], y + h + max(5, round(h * 0.17)))
    if left >= x or right <= x + w or bottom <= top:
        return shadow

    gray = cv2.cvtColor(image[top:bottom], cv2.COLOR_RGB2GRAY).astype(np.float32)
    flank_a = gray[:, left - sample : left]
    flank_b = gray[:, right : right + sample]
    a = np.median(flank_a, axis=1)[:, None]
    b = np.median(flank_b, axis=1)[:, None]
    if (
        np.median(np.abs(a - b)) > 18
        or max(np.mean(np.std(f, axis=1)) for f in (flank_a, flank_b)) > 11
    ):
        return shadow

    fractions = np.linspace(0, 1, right - left, dtype=np.float32)
    reference = a * (1 - fractions) + b * fractions
    region_gray = cv2.GaussianBlur(gray[:, left:right], (5, 5), 0)
    foreground = mask[top:bottom, left:right]
    darkness = np.clip((reference - region_gray) / np.maximum(reference, 1), 0, 0.5)
    candidates = ((darkness >= 0.075) & (foreground == 0)).astype(np.uint8)
    _, labels = cv2.connectedComponents(candidates, connectivity=8)
    adjacent = cv2.dilate(foreground, np.ones((7, 7), np.uint8))
    seeds = np.unique(labels[(adjacent != 0) & (candidates != 0)])
    selected = np.isin(labels, seeds)
    if np.count_nonzero(selected) > 0.28 * w * h:
        return shadow
    shadow[top:bottom, left:right] = np.where(selected, darkness, 0)
    return shadow


def adaptive_fill(image: Pixels, mask: Pixels, erase: Pixels) -> tuple[Pixels, float, Pixels | None]:
    _, _, w, h = cv2.boundingRect(mask)
    textured = natural_texture(image, erase)
    density = cv2.countNonZero(mask) / (w * h)
    radius = min(24, max(4, round(min(w, h) * 0.05))) if density > 0.4 else 4
    if max(w, h) > 3 * min(w, h):
        radius = max(radius, round(min(w, h) * 0.18))
    directional = density > 0.55 and not textured and min(w, h) > 0.5 * min(image.shape[:2])
    if directional:
        radius = min(round(min(w, h) * 0.18), round(min(image.shape[:2]) * 0.15), 64)
    expanded = np.asarray(cv2.dilate(mask, ellipse(max(1, radius))), np.uint8)
    if np.all(expanded):
        raise ValueError("Mask leaves no background for inpainting")
    fill = None
    if h > 3 * w:
        fill = smooth_flanks(image, expanded)
    elif textured or directional:
        try:
            fill = quilt_texture(image, expanded, directional=directional)
        except ValueError:
            fill = None
    return expanded, max(1.0, radius * (0.85 if textured else 0.35)), fill


def edit(
    worker: Worker,
    operation: Operation,
    image: Pixels,
    mask: Pixels | None = None,
    dx: int = 0,
    dy: int = 0,
) -> tuple[Pixels, Pixels]:
    if operation == "segment":
        mask = worker.segment(image)
        tint = np.full_like(image, (44, 220, 122))
        return blend(image, tint, mask.astype(np.float32) * (0.45 / 255)), mask
    if mask is None or not np.any(mask):
        raise ValueError("A nonempty foreground mask is required")
    if operation == "move":
        source, target = move_slices(mask, dx, dy)
        if dx == dy == 0:
            return image.copy(), mask.copy()
    shadow = contact_shadow(image, mask)
    core = np.where((mask != 0) | (shadow > 0), 255, 0).astype(np.uint8)
    _, _, w, h = cv2.boundingRect(mask)
    radius = min(8, max(3, round(min(w, h) * 0.023)))
    if worker.segmenter in ("birefnet", "isnet") and not np.any(shadow):
        radius = min(radius, 2)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * radius + 1, 2 * radius + 1))
    erase = cv2.dilate(core, kernel).astype(np.uint8, copy=False)
    if worker.restoration == "refine":
        erase = expand_halo(image, core, erase)
    if np.all(erase):
        raise ValueError("Mask leaves no background for inpainting")
    fill: Pixels | None = None
    feather = float(max(2, radius // 2))
    if worker.restoration == "adaptive" and not np.any(shadow):
        erase, feather, fill = adaptive_fill(image, mask, erase)
    if worker.restoration == "synth" and natural_texture(image, erase):
        cleaned = clean_texture_edges(image, core, erase)
        try:
            fill = synthesize_texture(image, cleaned)
            erase = cleaned
        except ValueError:
            fill = None
    if fill is None:
        fill = worker.inpaint(image, erase)
        if worker.restoration == "adaptive" and cv2.countNonZero(mask) < 0.4 * w * h:
            fill = surface_detail(image, fill, erase)
    distance = cv2.distanceTransform(erase, cv2.DIST_L2, 5)
    alpha = np.minimum(distance / feather, 1)
    alpha[core != 0] = 1
    result = blend(image, fill, alpha)
    if operation == "remove":
        return result, erase
    if np.any(shadow):
        matrix = np.array([[1, 0, dx], [0, 1, dy]], dtype=np.float32)
        softened = cv2.GaussianBlur(shadow, (7, 7), 0)
        translated = cv2.warpAffine(softened, matrix, (image.shape[1], image.shape[0]))
        result = np.rint(result * (1 - translated[..., None])).astype(np.uint8)
    edge = cv2.distanceTransform(mask, cv2.DIST_L2, 5)
    cutout_alpha = np.minimum(edge / (1 if worker.segmenter in ("birefnet", "isnet") else 1.5), 1)
    result[target] = blend(result[target], image[source], cutout_alpha[source])
    moved = np.zeros_like(mask)
    moved[target] = mask[source]
    return result, moved
