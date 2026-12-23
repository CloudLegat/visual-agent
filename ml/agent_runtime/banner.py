from PIL import ImageColor


def luminance(rgb: tuple[int, int, int]) -> float:
    def channel(value: int) -> float:
        c = value / 255
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4

    r, g, b = (channel(v) for v in rgb)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast(first: str, second: tuple[int, int, int]) -> float:
    a, b = luminance(ImageColor.getrgb(first)[:3]), luminance(second)
    return (max(a, b) + 0.05) / (min(a, b) + 0.05)
