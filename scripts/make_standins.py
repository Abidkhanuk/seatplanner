#!/usr/bin/env python3
"""Draw the eight synthetic stand-in photos the fixtures use: public/fixtures/photos/standin-0.jpg ... -7.jpg.

    uv run -q --with pillow python -I sync/make_standins.py

Each is an 85 x 120 silhouette, the size of an MIS photo: a flat background colour, a head circle and
shoulders. No person and no photo source; they are drawn here. They go through build_photos.encode, the same
path a real photo takes, so they are shaped exactly like what the importer stores.
"""
import io, pathlib, sys

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))                    # -I leaves the script's folder off sys.path
from build_photos import MAX_PHOTO_BYTES, encode, metadata_segments  # noqa: E402

OUT = HERE.parent / "public" / "fixtures" / "photos"
W, H = 85, 120

# (background, figure): muted backgrounds with a darker figure, so each reads as a placeholder at a glance.
VARIANTS = [
    ((205, 222, 238), (92, 120, 150)),   # blue
    ((214, 232, 214), (88, 130, 96)),    # green
    ((240, 224, 204), (160, 116, 76)),   # sand
    ((230, 214, 232), (128, 92, 136)),   # lilac
    ((238, 214, 214), (150, 88, 88)),    # rose
    ((214, 232, 230), (76, 128, 124)),   # teal
    ((236, 232, 206), (138, 128, 72)),   # olive
    ((222, 222, 226), (110, 110, 122)),  # grey
]

def draw(bg, fg):
    from PIL import Image, ImageDraw
    im = Image.new("RGBA", (W, H), bg + (255,))
    d = ImageDraw.Draw(im)
    cx, r = W / 2, 19
    head_cy = 48
    d.ellipse([cx - r, head_cy - r, cx + r, head_cy + r], fill=fg)            # head
    d.ellipse([cx - 36, 78, cx + 36, 78 + 80], fill=fg)                       # shoulders, cut off by the frame
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()

def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for n, (bg, fg) in enumerate(VARIANTS):
        jpeg = encode(draw(bg, fg))
        segs = metadata_segments(jpeg)
        if segs or len(jpeg) > MAX_PHOTO_BYTES:
            sys.exit(f"standin-{n}: {len(jpeg)} bytes, metadata {segs}")
        (OUT / f"standin-{n}.jpg").write_bytes(jpeg)
        print(f"standin-{n}.jpg {len(jpeg)} bytes, metadata segments: {segs or 'none'}")

if __name__ == "__main__":
    main()
