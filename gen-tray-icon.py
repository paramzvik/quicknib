#!/usr/bin/env python3
"""Generate the menu-bar (tray) template icon: a note with a pencil ("square.and.pencil").

Renders at high resolution and downsamples with LANCZOS for smooth anti-aliasing,
then emits a black-on-transparent template image (macOS auto-inverts *Template.png
for light/dark menu bars). Requires Pillow.
"""
import os
from PIL import Image, ImageDraw

S = 16                      # supersample factor
BASE = 44                   # logical canvas is 44x44 units
N = BASE * S
STROKE = 3.4 * S            # note outline thickness

ASSETS = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'assets')


def u(v):
    """Logical unit -> supersampled pixel."""
    return v * S


def pencil_polys(tail, tip, half_w, tip_len):
    """Return (shaft_quad, tip_tri, geom) polygons for a pencil from tail to tip."""
    tx, ty = tail
    px, py = tip
    dx, dy = px - tx, py - ty
    length = (dx * dx + dy * dy) ** 0.5
    ux, uy = dx / length, dy / length          # unit direction
    nx, ny = -uy, ux                            # unit perpendicular
    sx, sy = px - ux * tip_len, py - uy * tip_len   # shoulder (tip start)
    shaft = [
        (tx + nx * half_w, ty + ny * half_w),
        (sx + nx * half_w, sy + ny * half_w),
        (sx - nx * half_w, sy - ny * half_w),
        (tx - nx * half_w, ty - ny * half_w),
    ]
    tip_tri = [
        (sx + nx * half_w, sy + ny * half_w),
        (px, py),
        (sx - nx * half_w, sy - ny * half_w),
    ]
    return shaft, tip_tri, (ux, uy, nx, ny, sx, sy)


def build_mask():
    """Draw the icon as an 8-bit coverage mask (255 = ink)."""
    mask = Image.new('L', (N, N), 0)
    d = ImageDraw.Draw(mask)

    # Note body: rounded-rect outline sitting in the lower-left.
    d.rounded_rectangle(
        [u(6.5), u(12.5), u(31.5), u(37.5)],
        radius=u(5),
        outline=255,
        width=int(STROKE),
    )

    # Pencil geometry (diagonal, pointing up-right past the note's top-right corner).
    tail = (u(22.5), u(21.5))
    tip = (u(38.5), u(5.5))
    half_w = 3.1 * S
    tip_len = 6.0 * S
    shaft, tip_tri, (ux, uy, nx, ny, sx, sy) = pencil_polys(tail, tip, half_w, tip_len)

    # Clear a gap under the pencil so it reads as floating above the page corner.
    gap_shaft, gap_tip, _ = pencil_polys(tail, tip, half_w + 1.8 * S, tip_len)
    d.polygon(gap_shaft, fill=0)
    d.polygon(gap_tip, fill=0)

    # Pencil drawn as a hollow outline to match the note's stroked style.
    d.polygon(shaft, fill=255)
    inner_w = half_w - STROKE * 0.55
    if inner_w > 0:
        ishaft, _itip, _ = pencil_polys(tail, (sx, sy), inner_w, 0)
        d.polygon(ishaft, fill=0)
    # Collar between shaft and sharpened tip.
    d.line([(sx + nx * half_w, sy + ny * half_w),
            (sx - nx * half_w, sy - ny * half_w)],
           fill=255, width=int(STROKE * 0.8))
    # Solid graphite tip.
    d.polygon(tip_tri, fill=255)

    return mask


def emit(mask, size, path):
    small = mask.resize((size, size), Image.LANCZOS)
    out = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    out.putalpha(small)  # RGB stays black; alpha = coverage
    out.save(path)
    print('wrote', path, f'({size}x{size})')


def main():
    mask = build_mask()
    emit(mask, 22, os.path.join(ASSETS, 'trayTemplate.png'))
    emit(mask, 44, os.path.join(ASSETS, 'trayTemplate@2x.png'))


if __name__ == '__main__':
    main()
