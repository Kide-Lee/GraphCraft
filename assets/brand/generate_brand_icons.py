#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""GraphCraft 品牌图标生成器（新 logo：实心发出点 → 箭头连线 → 空心接收点）。

语义参考应用画布中卡片之间的引用箭头：
    实心圆（发出端） ── 水平直段 + 柔和 S 线 + 三角箭头 ──▶ 空心圆（接收端）
箭头方向水平向右；线的出发端先有一段与箭头等长的水平直线，且与箭头平行；
之后用对称长手柄的三次贝塞尔缓缓弯成大 S，再沿水平切线接入箭头尖端方向。
深色圆角方形底（#10141b，圆角 25%）与浅黄绿 → 青绿渐变沿用旧品牌视觉。

依赖：Python 3.10+、Pillow、numpy（均为本机已有依赖，无需联网安装）。
用法（仓库根目录）：
    python assets/brand/generate_brand_icons.py

产物（默认写入本脚本所在目录；不会直接修改 build/ 或 public/）：
    icon.png                    1024×1024 应用图标（RGBA，透明圆角外）
    icon.ico                    Windows 多尺寸 ICO（16/24/32/48/64/128/256，每帧专用渲染）
    icons/{16x16..512x512}.png  Linux 图标集（8 个尺寸）
    favicon.svg                 与应用图标同源同几何的 64×64 SVG
    preview-app-sizes.png       浅/深底 256..16 实际像素预览
    preview-app-small-zoom.png  16/24/32/48 最近邻放大预览
"""
from __future__ import annotations

import argparse
import math
import re
import struct
import sys
import xml.etree.ElementTree as ET
from io import BytesIO
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent

# ---------------------------------------------------------------------------
# Brand constants. Gradient sampled from the legacy app icon / favicon.
# ---------------------------------------------------------------------------
BG_COLOR = (16, 20, 27)          # #10141b
BG_RADIUS = 256.0                # 25% of the 1024 tile, same as before
GRADIENT = ((0.0, (217, 251, 134)), (1.0, (130, 220, 185)))  # #d9fb86 -> #82dcb9

FRAME_SIZES = (16, 24, 32, 48, 64, 128, 256, 512, 1024)
ICO_SIZES = (16, 24, 32, 48, 64, 128, 256)
LINUX_SIZES = (16, 24, 32, 48, 64, 128, 256, 512)
SUPERSAMPLE = {16: 16, 24: 12, 32: 8, 48: 8, 64: 8, 128: 6, 256: 8, 512: 4, 1024: 2}

# Large optical master, expressed in the 1024 reference frame.
# A solid sender dot at upper-left and a hollow receiver ring at lower-right.
# The connector leaves the dot horizontally, runs straight for exactly the
# arrow length (142 units) before the curve starts, then follows a symmetric
# long-handle cubic (handles 440 units) that bows into a big, soft S.
# The arrow itself is horizontal, parallel to that lead-out, and stops 26 units
# before the outer rim of the hollow ring (a clear negative-space gap).
MASTER = dict(
    a=(186.0, 240.0), ra=100.0,
    b=(816.0, 770.0), rb_outer=126.0, rb_inner=68.0,
    stroke=68.0,
    direction=(1.0, 0.0),
    tip=(664.0, 770.0), arrow_l=142.0, arrow_h=90.0,
    s0=(428.0, 240.0),
    p1=(868.0, 240.0), p2=(82.0, 770.0), p3=(522.0, 770.0),
)

# Dedicated small-size geometries, designed in target-pixel units then converted
# to the 1024 frame. Larger circles / thicker rings & arrows, while every
# version keeps the same semantic invariant:
#   visible lead-out straight length == arrow length (parallel to the arrow).
SMALL_PX = {
    16: dict(ax=3.00, ay=4.50, by=11.85, ra=1.65, ro=1.85, ri=.86, stroke=1.12,
             L=2.35, H=1.55, gap=.82, adv=.93, h=4.9),
    24: dict(ax=5.05, ay=6.70, by=17.05, ra=2.35, ro=2.65, ri=1.15, stroke=1.65,
             L=3.20, H=1.90, gap=.80, adv=1.15, h=7.5),
    32: dict(ax=7.00, ay=8.55, by=23.20, ra=3.20, ro=3.70, ri=1.60, stroke=2.25,
             L=4.35, H=2.60, gap=1.10, adv=-0.40, h=12.0),
    48: dict(ax=11.15, ay=12.40, by=35.30, ra=4.85, ro=5.45, ri=2.25, stroke=3.25,
             L=6.25, H=3.70, gap=1.45, adv=0.95, h=18.0),
}


def _px_geometry(px: int, g: dict) -> dict:
    n = 1024.0 / px
    s0x = g["ax"] + g["ra"] + g["L"]
    basex = s0x + g["adv"]
    tipx = basex + g["L"]
    bx = tipx + g["gap"] + g["ro"]
    c = dict(
        a=(g["ax"] * n, g["ay"] * n), ra=g["ra"] * n,
        b=(bx * n, g["by"] * n), rb_outer=g["ro"] * n, rb_inner=g["ri"] * n,
        stroke=g["stroke"] * n, direction=(1.0, 0.0),
        tip=(tipx * n, g["by"] * n), arrow_l=g["L"] * n, arrow_h=g["H"] * n,
        s0=(s0x * n, g["ay"] * n),
        p1=((s0x + g["h"]) * n, g["ay"] * n),
        p2=((basex - g["h"]) * n, g["by"] * n),
        p3=(basex * n, g["by"] * n),
    )
    # Semantic invariants in pixels.
    lead_visible = s0x - (g["ax"] + g["ra"])
    assert abs(lead_visible - g["L"]) < 1e-9, "lead-out straight must equal arrow length"
    assert abs((bx - g["ro"] - g["gap"]) - tipx) < 1e-9, "arrow must sit outside the hollow ring"
    assert abs((tipx - g["L"]) - basex) < 1e-9, "curve must end at the arrow base"
    return c


def config_for(px: int) -> dict:
    if px in SMALL_PX:
        c = _px_geometry(px, SMALL_PX[px])
    elif px in (64, 128, 256, 512, 1024):
        c = dict(MASTER)
    else:
        raise ValueError(f"unsupported size: {px}")
    c["target"] = px
    c["bg"] = BG_COLOR
    c["bg_radius"] = BG_RADIUS
    return c


def cubic_points(p0, p1, p2, p3, n=260):
    t = np.linspace(0.0, 1.0, n)[:, None]
    u = 1.0 - t
    p = (u**3 * np.array(p0) + 3 * u * u * t * np.array(p1)
         + 3 * u * t * t * np.array(p2) + t**3 * np.array(p3))
    return [(float(x), float(y)) for x, y in p]


def connector_path(c) -> list[tuple[float, float]]:
    """Centre-line: optional horizontal straight lead-out, then the cubic curve."""
    if c.get("s0") is not None:
        ax, ay = c["a"]
        sx, sy = c["s0"]
        lead = [(ax + (sx - ax) * t, ay + (sy - ay) * t) for t in np.linspace(0.0, 1.0, 56)]
        return lead + cubic_points(c["s0"], c["p1"], c["p2"], c["p3"])[1:]
    return cubic_points(c["a"], c["p1"], c["p2"], c["p3"])


def gradient_ramp(W: int) -> Image.Image:
    """Linear brand gradient along the sender -> receiver axis."""
    res = 384
    xs = (np.arange(res) + 0.5) / res * 1024.0
    X, Y = np.meshgrid(xs, xs)
    ax, ay = MASTER["a"]
    bx, by = MASTER["b"]
    t = np.clip(((X - ax) * (bx - ax) + (Y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2), 0.0, 1.0)
    arr = np.empty((res, res, 3), dtype=np.float32)
    for ch in range(3):
        arr[:, :, ch] = np.interp(t, [s[0] for s in GRADIENT], [s[1][ch] for s in GRADIENT])
    return Image.fromarray(np.round(arr).astype(np.uint8), "RGB").resize((W, W), Image.Resampling.BICUBIC)


def ell(draw: ImageDraw.ImageDraw, center, radius: float, fill) -> None:
    x, y = center
    draw.ellipse([x - radius, y - radius, x + radius, y + radius], fill=fill)


def arrow_triangle(c):
    """(tip, base+perp, base-perp) in the 1024 frame."""
    tx, ty = c["tip"]
    ux, uy = c["direction"]
    L, H = c["arrow_l"], c["arrow_h"]
    bx, by = tx - ux * L, ty - uy * L
    px, py = -uy, ux
    return [(tx, ty), (bx + px * H, by + py * H), (bx - px * H, by - py * H)]


def render(c) -> Image.Image:
    """Render one dedicated frame at px×px (RGBA, transparent outside rounded tile)."""
    px = c["target"]
    S = SUPERSAMPLE[px]
    W = px * S
    k = W / 1024.0
    bg_mask = Image.new("L", (W, W), 0)
    ImageDraw.Draw(bg_mask).rounded_rectangle([0, 0, W - 1, W - 1], radius=c["bg_radius"] * k, fill=255)
    canvas = Image.new("RGBA", (W, W), c["bg"] + (0,))
    canvas.putalpha(bg_mask)

    mask = Image.new("L", (W, W), 0)
    d = ImageDraw.Draw(mask)
    pts = [(x * k, y * k) for x, y in connector_path(c)]
    sw = max(1, round(c["stroke"] * k))
    d.line(pts, fill=255, width=sw, joint="curve")
    for x, y in pts:
        ell(d, (x, y), sw * 0.5, 255)

    tri = [(x * k, y * k) for x, y in arrow_triangle(c)]
    d.polygon(tri, fill=255)

    ax, ay = c["a"]
    ell(d, (ax * k, ay * k), c["ra"] * k, 255)
    bx, by = c["b"]
    ell(d, (bx * k, by * k), c["rb_outer"] * k, 255)
    ell(d, (bx * k, by * k), c["rb_inner"] * k, 0)  # hollow receiver: background shows through

    grad = gradient_ramp(W)
    grad.putalpha(mask)
    canvas = Image.alpha_composite(canvas, grad)

    # Premultiplied-alpha downsample avoids dark fringes at translucent edges.
    out = canvas.convert("RGBa").resize((px, px), Image.Resampling.LANCZOS).convert("RGBA")
    # Lanczos ringing can leave a 1-2/255 alpha whisper at the rounded corners.
    out.putalpha(out.getchannel("A").point(lambda v: 0 if v < 8 else v))
    return out


# ---------------------------------------------------------------------------
# ICO container
# ---------------------------------------------------------------------------
def pack_ico(pngs: dict[int, bytes]) -> bytes:
    entries, payload = [], b""
    offset = 6 + 16 * len(ICO_SIZES)
    for px in ICO_SIZES:
        data = pngs[px]
        entries.append(struct.pack("<BBBBHHII", px % 256, px % 256, 0, 0, 1, 32, len(data), offset))
        payload += data
        offset += len(data)
    return struct.pack("<HHH", 0, 1, len(ICO_SIZES)) + b"".join(entries) + payload


def parse_ico(blob: bytes) -> list[tuple[int, bytes]]:
    reserved, kind, count = struct.unpack_from("<HHH", blob, 0)
    assert (reserved, kind, count) == (0, 1, len(ICO_SIZES)), (reserved, kind, count)
    frames = []
    for i in range(count):
        w, h, colors, res, planes, bits, size, off = struct.unpack_from("<BBBBHHII", blob, 6 + 16 * i)
        actual_w, actual_h = w or 256, h or 256
        px = ICO_SIZES[i]
        assert (actual_w, actual_h) == (px, px), (actual_w, actual_h, px)
        assert planes == 1 and bits == 32 and colors == 0 and res == 0
        data = blob[off:off + size]
        assert data[:8] == b"\x89PNG\r\n\x1a\n"
        with Image.open(BytesIO(data)) as im:
            assert im.size == (px, px) and im.mode == "RGBA"
        frames.append((px, data))
    return frames


# ---------------------------------------------------------------------------
# favicon.svg -- same geometry as the 64px frame, expressed in a 64-unit viewBox
# ---------------------------------------------------------------------------
def _n(v: float) -> str:
    s = f"{v:.4f}".rstrip("0").rstrip(".")
    return s if s not in ("-0", "") else "0"


def build_favicon_svg() -> str:
    c = config_for(64)
    s = 64.0 / 1024.0

    def P(p):
        return P2(p[0] * s, p[1] * s)

    def P2(x, y):
        return f"{_n(x)} {_n(y)}"

    ax, ay = c["a"]
    bx, by = c["b"]
    s0x, s0y = c["s0"]
    p1, p2, p3 = c["p1"], c["p2"], c["p3"]
    tip, bpa, bpb = arrow_triangle(c)
    sw = c["stroke"] * s
    ring_r = (c["rb_outer"] + c["rb_inner"]) * 0.5 * s
    ring_w = (c["rb_outer"] - c["rb_inner"]) * s
    dot_r = c["ra"] * s
    d = (f"M {P2(ax*s, ay*s)} H {_n(s0x*s)} "
         f"C {P(p1)} {P(p2)} {P(p3)}")
    grad0, grad1 = "#{:02x}{:02x}{:02x}".format(*GRADIENT[0][1]), "#{:02x}{:02x}{:02x}".format(*GRADIENT[1][1])
    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">',
        f'  <rect width="64" height="64" rx="{_n(BG_RADIUS * s)}" fill="#10141b"/>',
        '  <defs>',
        f'    <linearGradient id="graft-gradient" gradientUnits="userSpaceOnUse" x1="{_n(ax*s)}" y1="{_n(ay*s)}" x2="{_n(bx*s)}" y2="{_n(by*s)}">',
        f'      <stop offset="0" stop-color="{grad0}"/>',
        f'      <stop offset="1" stop-color="{grad1}"/>',
        '    </linearGradient>',
        '  </defs>',
        f'  <path d="{d}" fill="none" stroke="url(#graft-gradient)" stroke-width="{_n(sw)}" stroke-linecap="round" stroke-linejoin="round"/>',
        f'  <polygon points="{P(tip)} {P(bpa)} {P(bpb)}" fill="url(#graft-gradient)"/>',
        f'  <circle cx="{_n(ax*s)}" cy="{_n(ay*s)}" r="{_n(dot_r)}" fill="url(#graft-gradient)"/>',
        f'  <circle cx="{_n(bx*s)}" cy="{_n(by*s)}" r="{_n(ring_r)}" fill="none" stroke="url(#graft-gradient)" stroke-width="{_n(ring_w)}"/>',
        '</svg>',
        '',
    ]
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# Previews
# ---------------------------------------------------------------------------
def _font(size=13):
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def write_size_preview(images: dict[int, Image.Image], path: Path) -> None:
    sizes = [256, 128, 64, 48, 32, 24, 16]
    gap, pad_x, label_y, area_y, area_h = 26, 32, 18, 42, 256
    width = pad_x * 2 + sum(sizes) + gap * (len(sizes) - 1)
    panel_h = area_y + area_h + 24
    sheet = Image.new("RGBA", (width, panel_h * 2), (255, 255, 255, 255))
    draw = ImageDraw.Draw(sheet)
    font = _font(13)
    rows = (((242, 244, 246), (79, 91, 101)), ((24, 27, 32), (166, 176, 185)))
    for r, (bg, fg) in enumerate(rows):
        y0 = r * panel_h
        draw.rectangle([0, y0, width - 1, y0 + panel_h - 1], fill=bg)
        x = pad_x
        for s in sizes:
            sheet.alpha_composite(images[s], (x, y0 + area_y + (area_h - s) // 2))
            label = f"{s} px"
            tw = draw.textlength(label, font=font)
            draw.text((x + (s - tw) / 2, y0 + label_y), label, fill=fg, font=font)
            x += s + gap
    sheet.convert("RGB").save(path, format="PNG", optimize=True)


def write_zoom_preview(images: dict[int, Image.Image], path: Path) -> None:
    cols = ((16, 10), (24, 8), (32, 6), (48, 4))
    tile_pad, gap, pad, label_h = 16, 18, 24, 30
    tile_h = max(s * z for s, z in cols) + tile_pad * 2
    col_widths = [s * z + tile_pad * 2 for s, z in cols]
    width = pad * 2 + sum(col_widths) + gap * (len(cols) - 1)
    height = pad + label_h + tile_h * 2 + 12 + pad
    sheet = Image.new("RGBA", (width, height), (255, 255, 255, 255))
    draw = ImageDraw.Draw(sheet)
    font = _font(13)
    bgs = ((244, 246, 247, 255), (27, 30, 34, 255))
    fgs = ((64, 78, 88), (165, 175, 184))
    x = pad
    for (s, z), cw in zip(cols, col_widths):
        label = f"{s} px  ({z}x zoom)"
        tw = draw.textlength(label, font=font)
        draw.text((x + (cw - tw) / 2, pad), label, fill=fgs[0], font=font)
        zoomed = images[s].resize((s * z, s * z), Image.Resampling.NEAREST)
        for r, bg in enumerate(bgs):
            top = pad + label_h + r * (tile_h + 12)
            draw.rounded_rectangle([x, top, x + cw - 1, top + tile_h - 1], radius=10, fill=bg)
            sheet.alpha_composite(zoomed, (x + tile_pad, top + tile_pad))
        x += cw + gap
    sheet.convert("RGB").save(path, format="PNG", optimize=True)


# ---------------------------------------------------------------------------
# Build + validation
# ---------------------------------------------------------------------------
def validate(outdir: Path, images: dict[int, Image.Image]) -> None:
    # 1. 1024 master.
    with Image.open(outdir / "icon.png") as icon:
        assert icon.size == (1024, 1024) and icon.mode == "RGBA", (icon.size, icon.mode)
        assert icon.getpixel((0, 0))[3] == 0, "icon.png corner must be transparent"
        assert icon.getpixel((512, 64))[:3] == BG_COLOR and icon.getpixel((512, 64))[3] == 255
        print(f"[PNG] icon.png 1024x1024 RGBA {(outdir / 'icon.png').stat().st_size} bytes")

    # 2. Linux icon set.
    pngs = {}
    print("[PNG] Linux icon set:")
    for px in LINUX_SIZES:
        fn = outdir / "icons" / f"{px}x{px}.png"
        data = fn.read_bytes()
        with Image.open(BytesIO(data)) as im:
            assert im.size == (px, px) and im.mode == "RGBA", (fn.name, im.size, im.mode)
            assert im.getpixel((0, 0))[3] == 0, (fn.name, "corner alpha")
            a = im.getchannel("A")
            hist = a.histogram()
            assert hist[0] > 0 and hist[255] > 0, (fn.name, "expected transparent + opaque pixels")
            print(f"  {fn.name:11s} {px}x{px} RGBA {len(data):6d} bytes  transparent/semi/opaque="
                  f"{hist[0]}/{sum(hist[1:255])}/{hist[255]}")
            pngs[px] = data
        assert im.tobytes() == images[px].tobytes()

    # 3. ICO + Pillow readback + raw byte equality.
    ico_blob = (outdir / "icon.ico").read_bytes()
    raw_ico = parse_ico(ico_blob)
    assert tuple(px for px, _ in raw_ico) == ICO_SIZES
    for px, data in raw_ico:
        assert data == pngs[px], f"ICO frame {px} differs from icons/{px}x{px}.png"
    with Image.open(outdir / "icon.ico") as im:
        assert im.format == "ICO"
        sizes = sorted(im.info["sizes"])
        assert sizes == sorted((px, px) for px in ICO_SIZES), sizes
        for px, _ in raw_ico:
            frame = im.ico.getimage((px, px)).convert("RGBA")
            with Image.open(BytesIO(pngs[px])) as exp:
                assert frame.tobytes() == exp.convert("RGBA").tobytes(), f"Icon frame {px} mismatch"
        print(f"[ICO] icon.ico {len(raw_ico)} frames {ico_blob.__len__()} bytes; Pillow sizes={sizes}")

    # 4. favicon.svg: well-formed XML, expected geometry, no scripts/text/external refs.
    svg_text = (outdir / "favicon.svg").read_text(encoding="utf-8")
    root = ET.fromstring(svg_text)
    ns = "{http://www.w3.org/2000/svg}"
    assert root.tag == ns + "svg", root.tag
    assert root.get("viewBox") == "0 0 64 64"
    assert root.get("width") == "64" and root.get("height") == "64"
    tags = [el.tag.replace(ns, "") for el in root.iter()]
    assert tags.count("path") == 1 and tags.count("polygon") == 1 and tags.count("circle") == 2
    assert tags.count("rect") == 1 and tags.count("linearGradient") == 1 and tags.count("stop") == 2
    assert "text" not in tags and "script" not in tags and "image" not in tags
    path_el = root.find(ns + "path")
    assert path_el is not None
    path_d = path_el.get("d", "")
    assert re.fullmatch(r"M [\d.]+ [\d.]+ H [\d.]+ C (?:[\d.]+ ){5}[\d.]+", path_d), path_d
    # Exact geometry parity with the 64px PNG frame (same 1024-frame MASTER * 64/1024).
    assert path_d == "M 11.625 15 H 26.75 C 54.25 15 5.125 48.125 32.625 48.125", path_d
    assert path_el.get("stroke-width") == "4.25" and path_el.get("stroke-linecap") == "round"
    rect = root.find(ns + "rect")
    assert dict(rect.attrib) == {"width": "64", "height": "64", "rx": "16", "fill": "#10141b"}
    poly = root.find(ns + "polygon")
    assert poly.get("points") == "41.5 48.125 32.625 53.75 32.625 42.5", poly.get("points")
    circles = root.findall(ns + "circle")
    assert dict(circles[0].attrib) == {"cx": "11.625", "cy": "15", "r": "6.25", "fill": "url(#graft-gradient)"}
    assert dict(circles[1].attrib) == {"cx": "51", "cy": "48.125", "r": "6.0625", "fill": "none",
                                      "stroke": "url(#graft-gradient)", "stroke-width": "3.625"}
    grad = root.find(ns + "defs/" + ns + "linearGradient")
    assert grad is not None and grad.get("id") == "graft-gradient" and grad.get("gradientUnits") == "userSpaceOnUse"
    assert dict(grad.attrib) == {"id": "graft-gradient", "gradientUnits": "userSpaceOnUse",
                                 "x1": "11.625", "y1": "15", "x2": "51", "y2": "48.125"}
    stops = grad.findall(ns + "stop")
    assert [s.get("stop-color") for s in stops] == ["#d9fb86", "#82dcb9"]
    for el in root.iter():
        for k, v in el.attrib.items():
            if k.endswith("href"):
                assert v.startswith("#"), (k, v)
    print("[SVG] favicon.svg well-formed XML; 64x64 viewBox; 1 path, 1 polygon, 2 circles, gradient #d9fb86 -> #82dcb9")
    print("[OK] all brand deliverables in", outdir)


def build(outdir: Path) -> None:
    outdir.mkdir(parents=True, exist_ok=True)
    icons_dir = outdir / "icons"
    icons_dir.mkdir(parents=True, exist_ok=True)
    images: dict[int, Image.Image] = {}
    for px in FRAME_SIZES:
        im = render(config_for(px))
        images[px] = im
        if px == 1024:
            im.save(outdir / "icon.png", format="PNG", optimize=True)
        if px in LINUX_SIZES:
            im.save(icons_dir / f"{px}x{px}.png", format="PNG", optimize=True)
    pngs = {px: (icons_dir / f"{px}x{px}.png").read_bytes() for px in ICO_SIZES}
    (outdir / "icon.ico").write_bytes(pack_ico(pngs))
    (outdir / "favicon.svg").write_text(build_favicon_svg(), encoding="utf-8", newline="\n")
    write_size_preview(images, outdir / "preview-app-sizes.png")
    write_zoom_preview(images, outdir / "preview-app-small-zoom.png")
    validate(outdir, images)


def main() -> int:
    ap = argparse.ArgumentParser(description="Generate GraphCraft application/brand icon assets")
    ap.add_argument("--out-dir", type=Path, default=HERE, help="asset output directory (default: script directory)")
    args = ap.parse_args()
    build(args.out_dir.resolve())
    return 0


if __name__ == "__main__":
    sys.exit(main())
