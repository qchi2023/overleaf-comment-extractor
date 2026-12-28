#!/usr/bin/env python3
"""Generate square PNG toolbar icons (16, 48, 128) from the Overleaf logo PNG."""

from pathlib import Path
from PIL import Image

CONFIG = {
    "icons_dir": Path(__file__).resolve().parent.parent / "icons",
    "source_logo": Path(__file__).resolve().parent.parent / "icons" / "overleaf-o-logo-primary.png",
    "sizes": [16, 48, 128],
    "padding_ratio": 0.06,
}


def build_square_icon(source_img: Image.Image, target_size: int, padding_ratio: float) -> Image.Image:
    rgba = source_img.convert("RGBA")
    bbox = rgba.getbbox()
    cropped = rgba.crop(bbox) if bbox else rgba

    pad = max(1, round(target_size * padding_ratio)) if target_size >= 32 else 0
    inner_box = max(1, target_size - 2 * pad)

    scale = min(inner_box / cropped.width, inner_box / cropped.height)
    new_w = max(1, round(cropped.width * scale))
    new_h = max(1, round(cropped.height * scale))
    resized = cropped.resize((new_w, new_h), Image.Resampling.LANCZOS)

    canvas = Image.new("RGBA", (target_size, target_size), (0, 0, 0, 0))
    offset_x = (target_size - new_w) // 2
    offset_y = (target_size - new_h) // 2
    canvas.paste(resized, (offset_x, offset_y), resized)
    return canvas


def main() -> None:
    source_path: Path = CONFIG["source_logo"]
    if not source_path.exists():
        raise FileNotFoundError(f"Source logo not found: {source_path}")

    out_dir: Path = CONFIG["icons_dir"]
    out_dir.mkdir(parents=True, exist_ok=True)

    with Image.open(source_path) as src:
        for size in CONFIG["sizes"]:
            icon = build_square_icon(src, size, CONFIG["padding_ratio"])
            target = out_dir / f"icon{size}.png"
            icon.save(target, format="PNG", optimize=True)
            print(f"Generated {target} ({size}x{size}, {target.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
