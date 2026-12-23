import asyncio
import base64
import json
import unittest
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import cv2
import numpy as np
from PIL import Image
from starlette.requests import Request

from server import EditRequest, edit_endpoint, process
from worker import (
    Worker,
    edit,
    encode_image,
    expand_halo,
    prepare_image,
    prepare_mask,
    restore_texture,
)


class WorkerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.image = np.full((48, 64, 3), 40, dtype=np.uint8)
        self.mask = np.zeros((48, 64), dtype=np.uint8)
        self.mask[10:22, 11:25] = 255
        self.image[self.mask != 0] = (220, 60, 100)
        self.worker = Mock(spec=Worker)
        self.worker.segmenter = "u2netp"
        self.worker.restoration = "lama"
        self.worker.inpaint.return_value = np.full_like(self.image, 100)

    def test_remove_replaces_source_and_preserves_every_pixel_outside_erase_mask(self) -> None:
        result, allowed = edit(self.worker, "remove", self.image, self.mask)
        np.testing.assert_array_equal(result[allowed == 0], self.image[allowed == 0])
        self.assertTrue(np.all(result[self.mask != 0] == 100))

    def test_move_uses_original_cutout_even_for_overlapping_destination(self) -> None:
        dx, dy = 6, 3
        result, moved = edit(self.worker, "move", self.image, self.mask, dx, dy)
        erase = self.worker.inpaint.call_args.args[1]
        allowed = (erase != 0) | (moved != 0)
        np.testing.assert_array_equal(result[~allowed], self.image[~allowed])
        np.testing.assert_array_equal(result[15, 19], self.image[12, 13])
        self.assertTrue(np.all(result[(self.mask != 0) & (moved == 0)] == 100))

    def test_compact_contact_shadow_is_erased_and_translated(self) -> None:
        image = np.full((100, 150, 3), 190, np.uint8)
        mask = np.zeros(image.shape[:2], np.uint8)
        mask[24:60, 39:79] = 255
        image[56:64, 33:85] = 105
        image[60:65, 101:111] = 70
        image[mask != 0] = (210, 45, 40)
        self.worker.inpaint.return_value = np.full_like(image, 190)

        result, moved = edit(self.worker, "move", image, mask, 45, 0)
        self.assertTrue(np.all(result[62, 50] == 190))
        self.assertTrue(np.all(result[62, 95] < 170))
        self.assertEqual(moved[62, 95], 0)
        removed, erase = edit(self.worker, "remove", image, mask)
        self.assertEqual(erase[62, 105], 0)
        np.testing.assert_array_equal(removed[62, 105], image[62, 105])

    def test_thin_foreground_moves_without_filling_wheel_opening(self) -> None:
        mask = np.zeros_like(self.mask)
        mask[10:25, 12] = 255
        mask[10:25, 24] = 255
        mask[10, 12:25] = 255
        mask[24, 12:25] = 255
        image = np.full_like(self.image, 40)
        image[mask != 0] = 220
        self.worker.segmenter = "birefnet"
        result, moved = edit(self.worker, "move", image, mask, 30, 0)
        erase = self.worker.inpaint.call_args.args[1]
        np.testing.assert_array_equal(
            result[(erase == 0) & (moved == 0)], image[(erase == 0) & (moved == 0)]
        )
        self.assertTrue(np.all(result[moved != 0] == 220))
        self.assertTrue(np.all(result[17, 48] == 40))
        self.assertTrue(np.all(result[17, 18] == 40))

    def test_texture_is_deterministic_and_stays_inside_erase_mask(self) -> None:
        image = np.random.default_rng(4).integers(50, 160, size=(96, 96, 3), dtype=np.uint8)
        fill = np.full_like(image, 100)
        erase = np.zeros(image.shape[:2], np.uint8)
        erase[30:66, 30:66] = 255
        result = restore_texture(image, fill, erase)
        np.testing.assert_array_equal(result, restore_texture(image, fill, erase))
        np.testing.assert_array_equal(result[erase == 0], fill[erase == 0])
        self.assertGreater(float(result[erase != 0].std()), 0)

    def test_refine_erases_color_fringe_and_thin_islands_but_keeps_openings(self) -> None:
        rng = np.random.default_rng(7)
        image = rng.integers(40, 90, size=(480, 480, 3), dtype=np.uint8)
        image[..., 1] += 60
        yy, xx = np.mgrid[:480, :480]
        radius = np.hypot(yy - 240, xx - 240)
        core = np.where(radius <= 200, 255, 0).astype(np.uint8)
        fringe = (radius > 200) & (radius <= 205)
        image[core != 0] = 235
        image[fringe] = (image[fringe] * 0.4 + 235 * 0.6).astype(np.uint8)
        opening = (radius <= 80) & (radius > 10)
        core[opening] = 0
        island = (np.abs(yy - 240) <= 2) & (np.abs(xx - 390) <= 4)
        core[island] = 0
        erase = np.asarray(cv2.dilate(core, np.ones((5, 5), np.uint8)), np.uint8)
        grown = expand_halo(image, core, erase)
        self.assertTrue(np.all(grown[erase != 0] == 255))
        self.assertGreater(np.mean(grown[fringe] != 0), 0.9)
        self.assertTrue(np.all(grown[island] == 255))
        self.assertTrue(np.all(grown[(radius <= 75) & (radius > 15)] == 0))
        self.assertTrue(np.all(grown[radius > 215] == 0))

    def test_refine_letterbox_keeps_crop_geometry(self) -> None:
        worker = Worker.__new__(Worker)
        worker.restoration = "refine"
        seen: list[tuple[int, ...]] = []

        def identity(_: None, feeds: dict[str, np.ndarray]) -> list[np.ndarray]:
            seen.append(feeds["image"].shape)
            return [feeds["image"] * 255]

        worker.lama = SimpleNamespace(run=identity)
        image = np.zeros((120, 400, 3), np.uint8)
        image[:, :, 0] = np.linspace(0, 255, 400, dtype=np.uint8)
        image[:, :, 1] = np.linspace(0, 255, 120, dtype=np.uint8)[:, None]
        mask = np.zeros(image.shape[:2], np.uint8)
        mask[50:70, 180:220] = 255
        result = worker.inpaint(image, mask)
        self.assertEqual(seen, [(1, 3, 512, 512)])
        outside = cv2.dilate(mask, np.ones((9, 9), np.uint8)) == 0
        error = np.abs(result.astype(int) - image.astype(int))[outside]
        self.assertLess(float(np.percentile(error, 99)), 4)

    def test_synth_rebuilds_stochastic_texture_without_object_pixels(self) -> None:
        rng = np.random.default_rng(3)
        noise = rng.normal(0, 22, size=(240, 240, 1)).astype(np.float32)
        image = np.clip(noise + np.array([70, 140, 60], np.float32), 0, 255).astype(np.uint8)
        yy, xx = np.mgrid[:240, :240]
        mask = np.where(np.hypot(yy - 120, xx - 120) <= 45, 255, 0).astype(np.uint8)
        image[mask != 0] = (230, 30, 30)
        self.worker.restoration = "synth"
        result, erase = edit(self.worker, "remove", image, mask)
        self.worker.inpaint.assert_not_called()
        np.testing.assert_array_equal(result[erase == 0], image[erase == 0])
        filled = result[mask != 0].astype(int)
        self.assertLess(int(np.max(filled[:, 0] - filled[:, 1])), 60)
        np.testing.assert_array_equal(result, edit(self.worker, "remove", image, mask)[0])

    def test_synth_keeps_lama_footprint_on_smooth_background(self) -> None:
        self.worker.restoration = "synth"
        result, erase = edit(self.worker, "remove", self.image, self.mask)
        self.worker.restoration = "lama"
        np.testing.assert_array_equal(erase, edit(self.worker, "remove", self.image, self.mask)[1])
        self.assertEqual(self.worker.inpaint.call_count, 2)
        self.assertTrue(np.all(result[self.mask != 0] == 100))

    def test_clipping_is_rejected_before_inference(self) -> None:
        with self.assertRaisesRegex(ValueError, "clip"):
            edit(self.worker, "move", self.image, self.mask, -12, 0)
        self.worker.inpaint.assert_not_called()

    def test_exif_normalization_precedes_mask_alignment(self) -> None:
        photo = Image.new("RGB", (1200, 600))
        exif = photo.getexif()
        exif[274] = 6
        encoded = BytesIO()
        photo.save(encoded, format="JPEG", exif=exif)
        working, size = prepare_image(encoded.getvalue())
        self.assertEqual(size, (600, 1200))
        original_mask = np.full((1200, 600), 255, dtype=np.uint8)
        aligned = prepare_mask(encode_image(original_mask), size, working)
        self.assertEqual(aligned.shape, (1024, 512))

    def test_http_grounded_edits_use_the_supplied_mask(self) -> None:
        image_base64 = base64.b64encode(encode_image(self.image)).decode("ascii")
        mask_base64 = base64.b64encode(encode_image(self.mask)).decode("ascii")

        async def submit(operation: str, offsets: dict[str, int]) -> dict[str, str]:
            body = json.dumps(
                {
                    "operation": operation,
                    "image_base64": image_base64,
                    "mask_base64": mask_base64,
                    **offsets,
                }
            ).encode()
            state = SimpleNamespace(worker=self.worker, edit_busy=False)
            receive = AsyncMock(return_value={"type": "http.request", "body": body})
            request = Request({"type": "http", "app": SimpleNamespace(state=state)}, receive)
            return await edit_endpoint(request)

        for operation, offsets in (("remove", {}), ("move", {"dx": 25, "dy": 0})):
            with self.subTest(operation=operation):
                response = asyncio.run(submit(operation, offsets))
                result_mask_bytes = base64.b64decode(response["mask_base64"])
                with Image.open(BytesIO(result_mask_bytes)) as mask_image:
                    result_mask = np.array(mask_image)
                if operation == "move":
                    np.testing.assert_array_equal(result_mask, np.roll(self.mask, 25, axis=1))
                else:
                    np.testing.assert_array_equal(result_mask, self.worker.inpaint.call_args.args[1])
                    self.assertTrue(np.all(result_mask[self.mask != 0] == 255))
        self.worker.segment.assert_not_called()

    def test_rejects_url_input(self) -> None:
        payload = EditRequest(operation="segment", image_base64="https://example.org/photo.jpg")
        with self.assertRaisesRegex(ValueError, "raw base64"):
            process(self.worker, payload)
        self.worker.segment.assert_not_called()
