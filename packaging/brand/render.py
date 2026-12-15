"""Export all launcher sizes from the source vector using PyGObject and librsvg."""
from pathlib import Path
import struct

import gi
gi.require_version("Rsvg", "2.0")
from gi.repository import Rsvg

DIR = Path(__file__).resolve().parent
SVG = (DIR / "windlane.svg").read_text(encoding="utf-8")


def render(width, *, square=False):
    data = SVG.replace('rx="224"', 'rx="0"') if square else SVG
    pixbuf = Rsvg.Handle.new_from_data(data.encode()).get_pixbuf()
    if width != pixbuf.get_width():
        pixbuf = pixbuf.scale_simple(width, width, 3)
    return pixbuf.save_to_bufferv("png", [], [])[1]


def main():
    sizes = [16, 24, 32, 48, 64, 128, 256]
    offset = 6 + 16 * len(sizes)
    directory = struct.pack("<HHH", 0, 1, len(sizes))
    body = b""
    for width in sizes:
        data = render(width)
        directory += struct.pack("<BBBBHHII", width % 256, width % 256, 0, 0, 1, 32, len(data), offset)
        body += data
        offset += len(data)
    (DIR / "windlane.ico").write_bytes(directory + body)
    (DIR / "mobile.png").write_bytes(render(1024, square=True))
    (DIR / "icon.png").write_bytes(render(256))


if __name__ == "__main__":
    main()
