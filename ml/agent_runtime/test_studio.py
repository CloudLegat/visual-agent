import unittest

import numpy as np
from PIL import Image, ImageDraw

from agent_runtime.contracts import Rejected, decode, encode
from agent_runtime.creative import compose, default_spec, gradient, readable, scale_to, scrim
from agent_runtime.studio import Studio, relight, restore, studio


class RestoreTest(unittest.TestCase):
    def test_exact_original_only_on_saved_mask(self) -> None:
        asset = Image.new("RGB", (20, 20), (201, 90, 22))
        sunset = Image.new("RGB", asset.size, (38, 45, 67))
        mask = Image.new("L", asset.size)
        mask.paste(255, (8, 4, 11, 18))
        expected = sunset.copy()
        expected.paste((201, 90, 22), (8, 4, 11, 18))
        self.assertEqual(restore(sunset, asset, mask).tobytes(), expected.tobytes())
        with self.assertRaises(Rejected):
            restore(sunset, asset, mask.resize((12, 10)))

    def test_restore_returns_relit_original_over_fill_and_keeps_other_edits(self) -> None:
        original = Image.linear_gradient("L").resize((64, 64)).convert("RGB")
        mask = Image.new("L", original.size)
        mask.paste(255, (28, 28, 36, 36))
        current = relight(original, "sunset")
        current.paste((9, 9, 9), (24, 24, 40, 40))
        current.paste((250, 0, 0), (0, 0, 4, 4))
        request = Studio(
            action="restore",
            image=encode(current),
            asset=encode(original),
            selection=encode(mask),
            lighting=["sunset"],
        )
        output = decode(studio(request)["image"])
        expected = relight(original, "sunset")
        expected.paste((250, 0, 0), (0, 0, 4, 4))
        self.assertEqual(output.tobytes(), expected.tobytes())


class CreativeTest(unittest.TestCase):
    def render(self, background: str, texts: dict[str, str]) -> tuple[Image.Image, dict[str, object]]:
        product = Image.linear_gradient("L").resize((300, 200)).convert("RGB")
        mask = Image.new("L", product.size)
        ImageDraw.Draw(mask).ellipse((40, 30, 260, 180), fill=255)
        logo = Image.new("RGB", (400, 120), "white")
        ImageDraw.Draw(logo).rectangle((40, 30, 360, 90), fill="#3050a0")
        spec = default_spec(product)
        back = gradient(background, (1080, 1080), (0.7, 0.5), 1)
        state = {
            "spec": spec,
            "layout": "right",
            "size": "1080x1080",
            "background": background,
            **texts,
        }
        return compose((product, mask, logo, back), state)

    def test_product_pixels_are_the_scaled_original(self) -> None:
        canvas, placed = self.render("#202a44", {"headline": "Run Further", "price": "$79"})
        product = placed["product"]
        assert isinstance(product, dict)
        x, y, w, h = product["crop"]
        left, top, bw, bh = product["box"]
        source = Image.linear_gradient("L").resize((300, 200)).convert("RGB").crop((x, y, x + w, y + h))
        expected = np.asarray(scale_to(source, (bw, bh)))
        inside = np.asarray(decode(product["mask"], mask=True)) > 0
        actual = np.asarray(canvas.crop((left, top, left + bw, top + bh)))
        self.assertGreater(inside.mean(), 0.5)
        self.assertTrue(np.array_equal(actual[inside], expected[inside]))

    def test_text_is_readable_on_hard_backgrounds(self) -> None:
        split = Image.new("RGB", (400, 200), "black")
        split.paste((255, 255, 255), (0, 0, 200, 200))
        noise = Image.effect_noise((400, 200), 120).convert("RGB")
        for name, canvas in (
            ("grey", Image.new("RGB", (400, 200), "#777777")),
            ("split", split),
            ("noise", noise),
        ):
            area = (20, 20, 380, 180)
            colour = readable(canvas, area, ["#ffffff", "#000000"])
            if colour is None:
                scrim(canvas, area, True)
                colour = readable(canvas, area, ["#ffffff", "#000000"])
            self.assertIsNotNone(colour, name)

    def test_no_text_unless_given(self) -> None:
        _, placed = self.render("#202a44", {"headline": "", "price": ""})
        self.assertEqual(placed["texts"], [])
