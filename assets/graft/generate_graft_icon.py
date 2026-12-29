#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""GraphCraft .graft 专属文档图标——可复现生成器。

依赖：Python 3.10+、Pillow、numpy（均为本机已有依赖，无需联网安装）。
用法（仓库根目录）：
    python assets/graft/generate_graft_icon.py

产物（默认写入本脚本所在目录）：
    graft-{16,24,32,48,64,128,256,512,1024}.png   各尺寸专用渲染的预览/中间帧
    graft.ico     Windows 多尺寸图标（16/24/32/48/64/128/256，每帧独立渲染）
    graft.icns    macOS ICNS（11 个 PNG 数据块，覆盖 16..1024 逻辑尺寸与 @2x）
    preview-sizes.png / preview-small-zoom.png    浅色、深色背景上的视觉预览

设计：浅色纸页（右上折角 + 深墨描边 + 轻阴影），内部为项目应用图标中的三节点
连线标志（左上节点 → 中间环 → 右下节点的圆角弯桥）。大尺寸保留完整环形节点、
使用原始品牌粉彩渐变 (#C4F392 → #D9FB86 → #95E3AE)；中小尺寸在更细的物理像素下
改用逐级加粗的描边、略提饱和的 "boost" 渐变，并放大节点、收细连线以保持三节点
可读性；16px 取消标志描边与环形镂空，改用更深的 "micro" 渐变与简化实心节点。
"""
from __future__ import annotations

import argparse
import struct
import sys
from io import BytesIO
from pathlib import Path

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

HERE = Path(__file__).resolve().parent

# ---------------------------------------------------------------------------
# Geometry, expressed in a 1024 x 1024 reference frame.
# The glyph coordinates below were measured from build/icon.png so the mark
# keeps the exact proportions and routing of the GraphCraft app icon.
# ---------------------------------------------------------------------------
PAPER_L, PAPER_T, PAPER_R, PAPER_B = 144.0, 100.0, 880.0, 922.0
PAPER_RADIUS = 62.0
FOLD = 190.0

NODE_A = (283.0, 320.0)
NODE_B = (559.0, 400.0)
NODE_C = (772.0, 704.0)
BRIDGE_X = 576.0
GLYPH_CX, GLYPH_CY = 527.5, 512.0
GRAD_A = NODE_A
GRAD_C = NODE_C

# Gradient stops: (position on the A -> C axis, sRGB colour).
# "pastel" is sampled from the app icon; the other two are tuned for small
# raster sizes on white paper (same hues, progressively deeper/stronger).
PALETTES = {
    "pastel": [(0.0, (196, 243, 146)), (0.43, (217, 251, 134)), (1.0, (149, 227, 174))],
    "boost": [(0.0, (174, 232, 119)), (0.43, (201, 241, 116)), (1.0, (104, 209, 156))],
    "micro": [(0.0, (117, 189, 85)), (0.43, (166, 212, 95)), (1.0, (34, 156, 136))],
}

BASE = dict(
    scale=0.84,          # glyph scale inside the 1024 frame
    cx=496.0, cy=516.0,  # glyph box centre on the paper
    glyph_stroke=64.0,   # bridge thickness (design units, before scale)
    hole=32.0,           # ring hole radius; 0 = solid middle node
    ra=96.0, rb=82.0, rc=96.0,   # node radii, in the app icon's design units
    keyline=12.0,        # dark ink keyline around the brand glyph
    palette="pastel",
    key_color=(25, 44, 50),
    paper_stroke=14.0,
    crease_stroke=10.0,
    fold=FOLD,
    paper_l=PAPER_L, paper_t=PAPER_T, paper_r=PAPER_R, paper_b=PAPER_B,
    radius=PAPER_RADIUS,
    shadow_dy=16.0, shadow_blur=22.0, shadow_alpha=0.20,
    paper_top=(253, 254, 252),      # soft white face, barely cool mint
    paper_bottom=(235, 241, 237),
    fold_a=(214, 222, 220),         # folded-corner fill, light cool grey
    fold_b=(240, 246, 242),
    crease_color=(83, 108, 110),
    stroke_color=(28, 49, 56),      # deep pine ink, readable on light and dark
)
PIXEL_SIZES = (16, 24, 32, 48, 64, 128, 256, 512, 1024)
ICO_SIZES = (16, 24, 32, 48, 64, 128, 256)
# Apple ICNS PNG block types: (type, physical pixel size, nominal size / scale).
ICNS_SLOTS = (
    ("icp4", 16, "16x16"),
    ("icp5", 32, "32x32"),
    ("icp6", 64, "64x64"),
    ("ic07", 128, "128x128"),
    ("ic08", 256, "256x256"),
    ("ic09", 512, "512x512"),
    ("ic10", 1024, "512x512@2x"),
    ("ic11", 32, "16x16@2x"),
    ("ic12", 64, "32x32@2x"),
    ("ic13", 256, "128x128@2x"),
    ("ic14", 512, "256x256@2x"),
)
SUPERSAMPLE = {16: 16, 24: 12, 32: 8, 48: 8, 64: 8, 128: 6, 256: 4, 512: 3, 1024: 2}


def icns_logical(nominal: str) -> tuple[int, int, int]:
    """'16x16@2x' -> (16, 16, 2); used to check Pillow's logical size list."""
    base, _, suffix = nominal.partition("@")
    w, h = (int(n) for n in base.split("x"))
    return (w, h, 2 if suffix == "2x" else 1)


def config_for(px: int) -> dict:
    """Per-size optical tuning: never a blind resize of the 1024 master."""
    c = dict(BASE)
    c["target"] = px
    if px in (512, 1024):
        c.update(scale=0.84)
    elif px == 256:
        c.update(scale=0.84)
    elif px == 128:
        c.update(scale=0.84, keyline=12.0, palette="pastel", paper_stroke=12.0, crease_stroke=9.0)
    elif px == 64:
        # Keep the signature ring, with a slightly more generous hole.
        c.update(palette="boost", keyline=16.0, glyph_stroke=62.0, hole=38.0,
                 paper_stroke=22.0, crease_stroke=20.0,
                 shadow_dy=20.0, shadow_blur=20.0, shadow_alpha=0.18)
    elif px == 48:
        # Simplify to solid nodes; enlarge nodes relative to the connector.
        c.update(palette="boost", keyline=20.0, glyph_stroke=70.0, hole=0.0,
                 scale=0.86, ra=100.0, rb=94.0, rc=100.0,
                 paper_stroke=28.0, crease_stroke=22.0,
                 shadow_dy=22.0, shadow_blur=18.0, shadow_alpha=0.16)
    elif px == 32:
        c.update(palette="boost", keyline=28.0, glyph_stroke=80.0, hole=0.0,
                 scale=0.86, ra=112.0, rb=106.0, rc=112.0, cy=518.0,
                 paper_stroke=40.0, crease_stroke=32.0,
                 shadow_dy=26.0, shadow_blur=16.0, shadow_alpha=0.15)
    elif px == 24:
        c.update(palette="boost", keyline=32.0, glyph_stroke=80.0, hole=0.0,
                 scale=0.84, ra=116.0, rb=104.0, rc=116.0, cy=518.0,
                 paper_stroke=50.0, crease_stroke=40.0,
                 shadow_dy=30.0, shadow_blur=14.0, shadow_alpha=0.14)
    elif px == 16:
        # No keyline, no ring hole; bolder stroke and deeper gradient on white.
        c.update(palette="micro", keyline=0.0, glyph_stroke=114.0, hole=0.0,
                 scale=0.80, cx=500.0, cy=520.0, ra=140.0, rb=122.0, rc=140.0,
                 paper_stroke=76.0, crease_stroke=46.0,
                 shadow_dy=30.0, shadow_blur=16.0, shadow_alpha=0.14)
    else:
        raise ValueError(f"unsupported size: {px}")
    return c


def paper_points(c: dict) -> list[tuple[float, float]]:
    L, T, R, B = c["paper_l"], c["paper_t"], c["paper_r"], c["paper_b"]
    r, F = c["radius"], c["fold"]
    pts: list[tuple[float, float]] = [(L + r, T), (R - F, T), (R, T + F), (R, B - r)]
    for deg in np.linspace(0, 90, 20)[1:]:
        a = np.radians(deg)
        pts.append((R - r + r * np.cos(a), B - r + r * np.sin(a)))
    pts.append((L + r, B))
    for deg in np.linspace(90, 180, 20)[1:]:
        a = np.radians(deg)
        pts.append((L + r + r * np.cos(a), B - r + r * np.sin(a)))
    pts.append((L, T + r))
    for deg in np.linspace(180, 270, 20)[1:]:
        a = np.radians(deg)
        pts.append((L + r + r * np.cos(a), T + r + r * np.sin(a)))
    return pts


def vertical_ramp(W: int, top: tuple[int, int, int], bottom: tuple[int, int, int]) -> Image.Image:
    t = np.linspace(0, 1, W)[:, None]
    arr = np.round(np.array(top)[None, :] * (1 - t) + np.array(bottom)[None, :] * t).astype(np.uint8)
    col = Image.fromarray(arr[:, None, :].repeat(1, axis=1), "RGB")
    return col.resize((W, W), Image.Resampling.NEAREST)


def horizontal_ramp(W: int, a: tuple[int, int, int], b: tuple[int, int, int]) -> Image.Image:
    t = np.linspace(0, 1, W)[None, :, None]
    arr = np.round(np.array(a)[None, None, :] * (1 - t) + np.array(b)[None, None, :] * t).astype(np.uint8)
    row = Image.fromarray(np.repeat(arr, 2, axis=0), "RGB")
    return row.resize((W, W), Image.Resampling.BILINEAR)


def glyph_gradient(W: int, stops) -> Image.Image:
    """Linear brand gradient along the axis from the left to the bottom-right node."""
    res = 384
    xs = (np.arange(res) + 0.5) / res * 1024.0
    X, Y = np.meshgrid(xs, xs)
    ax, ay = GRAD_A
    cx, cy = GRAD_C
    t = np.clip(((X - ax) * (cx - ax) + (Y - ay) * (cy - ay)) / ((cx - ax) ** 2 + (cy - ay) ** 2), 0, 1)
    arr = np.empty((res, res, 3), dtype=np.float32)
    ts = [s[0] for s in stops]
    for ch in range(3):
        arr[:, :, ch] = np.interp(t, ts, [s[1][ch] for s in stops])
    ramp = Image.fromarray(np.round(arr).astype(np.uint8), "RGB")
    return ramp.resize((W, W), Image.Resampling.BICUBIC)


def bridge_points(c: dict, k: float) -> list[tuple[float, float]]:
    """Centre-line of the rounded elbow bridge, design coordinates -> canvas."""
    def tp(px: float, py: float) -> tuple[float, float]:
        return ((c["cx"] + (px - GLYPH_CX) * c["scale"]) * k,
                (c["cy"] + (py - GLYPH_CY) * c["scale"]) * k)

    R = 72.0
    pts = [tp(NODE_A[0], NODE_A[1]), tp(BRIDGE_X, NODE_A[1]), tp(BRIDGE_X, NODE_C[1] - R)]
    for deg in np.linspace(180, 90, 24):
        a = np.radians(deg)
        pts.append(tp(BRIDGE_X + R + R * np.cos(a), NODE_C[1] - R + R * np.sin(a)))
    pts.append(tp(BRIDGE_X + R, NODE_C[1]))
    pts.append(tp(NODE_C[0], NODE_C[1]))
    return pts


def tp_pt(c: dict, k: float, p: tuple[float, float]) -> tuple[float, float]:
    return ((c["cx"] + (p[0] - GLYPH_CX) * c["scale"]) * k,
            (c["cy"] + (p[1] - GLYPH_CY) * c["scale"]) * k)


def circle(draw: ImageDraw.ImageDraw, center: tuple[float, float], radius: float, fill) -> None:
    x, y = center
    draw.ellipse([x - radius, y - radius, x + radius, y + radius], fill=fill)


def glyph_layer(W: int, k: float, c: dict) -> Image.Image:
    """RGBA layer of the three-node mark, optionally with a deep-ink keyline."""
    scale = c["scale"]
    stroke = max(1, round(c["glyph_stroke"] * scale * k))
    width = c["keyline"]
    pal = PALETTES[c["palette"]]
    points = bridge_points(c, k)

    outer = Image.new("L", (W, W), 0)
    if width > 0:
        do = ImageDraw.Draw(outer)
        outer_w = stroke + 2 * round(width * scale * k)
        do.line(points, fill=255, width=outer_w, joint="curve")
        for p in points:
            circle(do, p, outer_w / 2, 255)
        circle(do, tp_pt(c, k, NODE_A), (c["ra"] + width) * scale * k, 255)
        circle(do, tp_pt(c, k, NODE_B), (c["rb"] + width) * scale * k, 255)
        circle(do, tp_pt(c, k, NODE_C), (c["rc"] + width) * scale * k, 255)

    inner = Image.new("L", (W, W), 0)
    di = ImageDraw.Draw(inner)
    di.line(points, fill=255, width=stroke, joint="curve")
    for p in points:
        circle(di, p, stroke / 2, 255)
    circle(di, tp_pt(c, k, NODE_A), c["ra"] * scale * k, 255)
    circle(di, tp_pt(c, k, NODE_B), c["rb"] * scale * k, 255)
    circle(di, tp_pt(c, k, NODE_C), c["rc"] * scale * k, 255)
    if c["hole"] > 0:
        circle(di, tp_pt(c, k, NODE_B), c["hole"] * scale * k, 0)

    grad = glyph_gradient(W, pal)
    grad.putalpha(inner)
    if width <= 0:
        return grad

    key = Image.new("RGBA", (W, W), c["key_color"] + (255,))
    key.putalpha(outer)
    if c["hole"] > 0:
        # The keyline also rings the inside of the hole; the remaining disc
        # stays fully open so the paper face shows through.
        hole_open = c["hole"] - width
        if hole_open > 0:
            mask = Image.new("L", (W, W), 0)
            circle(ImageDraw.Draw(mask), tp_pt(c, k, NODE_B), hole_open * scale * k, 255)
            key.putalpha(ImageChops.subtract(outer, mask))
    return Image.alpha_composite(key, grad)


def render(px: int, outdir: Path | None = None) -> Image.Image:
    """Render one dedicated icon frame at exactly px x px (RGBA, transparent bg)."""
    c = config_for(px)
    S = SUPERSAMPLE[px]
    W = px * S
    k = W / 1024.0

    # 1. Paper silhouette mask (polygon with rounded lower corners and cut corner).
    pts = [(x * k, y * k) for x, y in paper_points(c)]
    sil = Image.new("L", (W, W), 0)
    ImageDraw.Draw(sil).polygon(pts, fill=255)

    canvas = Image.new("RGBA", (W, W), (0, 0, 0, 0))

    # 2. Restrained cool-grey drop shadow (never a hard second border).
    if c["shadow_alpha"] > 0:
        dy = max(1, round(c["shadow_dy"] * k))
        shifted = Image.new("L", (W, W), 0)
        shifted.paste(sil, (0, dy))
        blurred = shifted.filter(ImageFilter.GaussianBlur(max(0.5, c["shadow_blur"] * k)))
        alpha = blurred.point(lambda a: round(a * c["shadow_alpha"]))
        shadow = Image.new("RGBA", (W, W), (15, 30, 35, 255))
        shadow.putalpha(alpha)
        canvas = Image.alpha_composite(canvas, shadow)

    # 3. Very light paper, almost white at the top, cool grey tint at the bottom.
    paper = vertical_ramp(W, c["paper_top"], c["paper_bottom"])
    paper.putalpha(sil)
    canvas = Image.alpha_composite(canvas, paper)

    # 4. Folded flap: light cool-grey triangle with its own soft gradient.
    L, T, R, B = c["paper_l"], c["paper_t"], c["paper_r"], c["paper_b"]
    F = c["fold"]
    fold = Image.new("L", (W, W), 0)
    ImageDraw.Draw(fold).polygon(
        [((R - F) * k, T * k), (R * k, (T + F) * k), ((R - F) * k, (T + F) * k)], fill=255)
    fold = ImageChops.multiply(fold, sil)
    fold_rgb = horizontal_ramp(W, c["fold_a"], c["fold_b"])
    fold_rgb.putalpha(fold)
    canvas = Image.alpha_composite(canvas, fold_rgb)

    # 5. Paper outline and fold crease, drawn in deep ink.
    d = ImageDraw.Draw(canvas)
    ow = max(1, round(c["paper_stroke"] * k))
    ink = c["stroke_color"] + (255,)
    d.line(pts + [pts[0]], fill=ink, width=ow, joint="curve")
    for x, y in [pts[0], pts[-1]]:
        circle(d, (x, y), ow / 2, ink)
    cw = max(1, round(c["crease_stroke"] * k))
    crease = c["crease_color"] + (255,)
    crease_pts = [((R - F) * k, T * k), ((R - F) * k, (T + F) * k), (R * k, (T + F) * k)]
    d.line(crease_pts, fill=crease, width=cw, joint="curve")
    for x, y in crease_pts:
        circle(d, (x, y), cw / 2, crease)

    # 6. Brand glyph.
    canvas = Image.alpha_composite(canvas, glyph_layer(W, k, c))

    # 7. Premultiplied-alpha downsampling avoids dark fringes at transparent edges.
    out = canvas.convert("RGBa").resize((px, px), Image.Resampling.LANCZOS).convert("RGBA")
    # Drop 1/255 alpha rims from resampling so the transparent corners stay clean.
    out.putalpha(out.getchannel("A").point(lambda v: 0 if v < 2 else v))
    if outdir is not None:
        out.save(outdir / f"graft-{px}.png", format="PNG", optimize=True)
    return out


# ---------------------------------------------------------------------------
# Binary containers
# ---------------------------------------------------------------------------
def pack_ico(pngs: dict[int, bytes]) -> bytes:
    """ICONDIR + ICONDIRENTRY[] + PNG payloads (Vista+ PNG-compressed frames)."""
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
        data = blob[off:off + size]
        assert data[:8] == b"\x89PNG\r\n\x1a\n"
        with Image.open(BytesIO(data)) as im:
            px = ICO_SIZES[i]
            assert im.size == (actual_w, actual_h) == (px, px), (im.size, actual_w, actual_h)
        assert planes == 1 and colors == 0 and res == 0
        frames.append((actual_w, data))
    return frames


def pack_icns(pngs: dict[int, bytes]) -> bytes:
    """ICNS header + PNG-bearing blocks (icp4..icp6, ic07..ic14)."""
    chunks = b""
    for kind, px, _nominal in ICNS_SLOTS:
        data = pngs[px]
        chunks += kind.encode("ascii") + struct.pack(">I", 8 + len(data)) + data
    return b"icns" + struct.pack(">I", 8 + len(chunks)) + chunks


def parse_icns(blob: bytes) -> list[tuple[str, bytes]]:
    magic, total = struct.unpack_from(">4sI", blob, 0)
    assert magic == b"icns" and total == len(blob), (magic, total, len(blob))
    pos, chunks = 8, []
    while pos < len(blob):
        kind = blob[pos:pos + 4].decode("ascii")
        length = struct.unpack_from(">I", blob, pos + 4)[0]
        data = blob[pos + 8:pos + length]
        assert data[:8] == b"\x89PNG\r\n\x1a\n", kind
        chunks.append((kind, data))
        pos += length
    assert pos == len(blob)
    return chunks


# ---------------------------------------------------------------------------
# Previews (only for human inspection; the icon frames themselves are above)
# ---------------------------------------------------------------------------
def _font(size: int = 14):
    try:
        return ImageFont.load_default(size=size)
    except TypeError:  # older Pillow
        return ImageFont.load_default()


def write_size_preview(images: dict[int, Image.Image], path: Path) -> None:
    """Actual-pixel lineup on light and dark Explorer-like backgrounds."""
    sizes = [256, 128, 64, 48, 32, 24, 16]
    gap, pad_x, label_y, area_y, area_h = 26, 32, 18, 42, 256
    width = pad_x * 2 + sum(sizes) + gap * (len(sizes) - 1)
    panel_h = area_y + area_h + 24
    sheet = Image.new("RGBA", (width, panel_h * 2), (255, 255, 255, 255))
    draw = ImageDraw.Draw(sheet)
    font = _font(13)
    rows = (((243, 245, 246), (79, 91, 101)), ((27, 30, 34), (166, 176, 185)))
    for r, (bg, fg) in enumerate(rows):
        y0 = r * panel_h
        draw.rectangle([0, y0, width - 1, y0 + panel_h - 1], fill=bg)
        x = pad_x
        for s in sizes:
            icon = images[s]
            sheet.alpha_composite(icon, (x, y0 + area_y + (area_h - s) // 2))
            label = f"{s} px"
            tw = draw.textlength(label, font=font)
            draw.text((x + (s - tw) / 2, y0 + label_y), label, fill=fg, font=font)
            x += s + gap
    sheet.convert("RGB").save(path, format="PNG", optimize=True)


def write_small_zoom_preview(images: dict[int, Image.Image], path: Path) -> None:
    """Nearest-neighbour zoom of critical small frames: inspect every raster pixel."""
    cols = ((16, 10), (24, 6), (32, 5), (48, 4))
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
        for r, (bg, fg) in enumerate(zip(bgs, fgs)):
            top = pad + label_h + r * (tile_h + 12)
            draw.rounded_rectangle([x, top, x + cw - 1, top + tile_h - 1], radius=10, fill=bg)
            sheet.alpha_composite(zoomed, (x + tile_pad, top + tile_pad))
            # small footer in the light tile for contrast documentation is not
            # needed; labels sit above on white. Keep geometry pure.
        x += cw + gap
    sheet.convert("RGB").save(path, format="PNG", optimize=True)


# ---------------------------------------------------------------------------
# Build + self-check
# ---------------------------------------------------------------------------
def validate(outdir: Path) -> None:
    """Read every deliverable back and assert structure/content/size."""
    pngs = {px: (outdir / f"graft-{px}.png").read_bytes() for px in PIXEL_SIZES}
    print("[PNG]")
    for px in PIXEL_SIZES:
        with Image.open(BytesIO(pngs[px])) as im:
            assert im.size == (px, px) and im.mode == "RGBA", (px, im.size, im.mode)
            a = im.getchannel("A")
            assert im.getpixel((0, 0))[3] == 0, (px, "top-left corner not transparent")
            assert im.getpixel((px // 2, px // 2))[3] == 255, (px, "centre not opaque")
            assert a.getextrema()[0] == 0 and a.getextrema()[1] == 255, (px, a.getextrema())
            hist = a.histogram()
            fully_transparent, opaque = hist[0], hist[255]
            semi = sum(hist[1:255])
            print(f"  graft-{px}.png  {px}x{px} RGBA  {len(pngs[px])} bytes  "
                  f"transparent/semi/opaque px = {fully_transparent}/{semi}/{opaque}")

    ico_blob = (outdir / "graft.ico").read_bytes()
    raw_ico = parse_ico(ico_blob)
    assert tuple(w for w, _ in raw_ico) == ICO_SIZES
    for w, data in raw_ico:
        assert data == pngs[w], f"ICO frame {w} differs from graft-{w}.png"
    with Image.open(outdir / "graft.ico") as im:
        assert im.format == "ICO"
        ico_sizes = sorted(im.info["sizes"])
        assert ico_sizes == sorted((s, s) for s in ICO_SIZES), ico_sizes
        print(f"[ICO]  graft.ico  {len(raw_ico)} frames  sizes={[w for w, _ in raw_ico]}  "
              f"{len(ico_blob)} bytes  Pillow info.sizes={ico_sizes}")
        for w, _ in raw_ico:
            frame = im.ico.getimage((w, w)).convert("RGBA")
            with Image.open(BytesIO(pngs[w])) as expected:
                assert frame.tobytes() == expected.convert("RGBA").tobytes(), f"Pillow decoded ICO frame {w} mismatch"

    icns_blob = (outdir / "graft.icns").read_bytes()
    raw_icns = parse_icns(icns_blob)
    assert len(raw_icns) == len(ICNS_SLOTS)
    for (kind, data), (expected_kind, px, _nominal) in zip(raw_icns, ICNS_SLOTS):
        assert kind == expected_kind and data == pngs[px], (kind, expected_kind, px)
        with Image.open(BytesIO(data)) as im:
            assert im.size == (px, px)
    with Image.open(outdir / "graft.icns") as im:
        assert im.format == "ICNS", im.format
        logical_sizes = sorted(set(im.info["sizes"]))
        expected_logical = sorted(icns_logical(nominal) for _kind, _px, nominal in ICNS_SLOTS)
        assert logical_sizes == expected_logical, logical_sizes
        assert im.size == (1024, 1024), im.size
        print(f"[ICNS] ICNS  {len(raw_icns)} chunks  {len(icns_blob)} bytes  Pillow format={im.format}  "
              f"largest={im.size}")
        print("       Pillow info.sizes (logical w,h,scale)=" + str(logical_sizes))
        print("       chunks=" + ", ".join(f"{kind}:{nominal}->{px}px" for kind, px, nominal in ICNS_SLOTS))
        for kind, px, nominal in ICNS_SLOTS:
            frame = im.icns.getimage(icns_logical(nominal)).convert("RGBA")
            with Image.open(BytesIO(pngs[px])) as expected:
                assert frame.tobytes() == expected.convert("RGBA").tobytes(), f"Pillow decoded ICNS chunk {kind} mismatch"
                assert frame.size == (px, px), (kind, frame.size, px)

    expected_png = {f"graft-{px}.png" for px in PIXEL_SIZES}
    for name in sorted(expected_png):
        assert (outdir / name).exists()
    print(f"[OK] all deliverables in {outdir}")


def build(outdir: Path) -> None:
    outdir.mkdir(parents=True, exist_ok=True)
    images: dict[int, Image.Image] = {}
    pngs: dict[int, bytes] = {}
    for px in PIXEL_SIZES:
        im = render(px, outdir)
        images[px] = im
        pngs[px] = (outdir / f"graft-{px}.png").read_bytes()
    (outdir / "graft.ico").write_bytes(pack_ico(pngs))
    (outdir / "graft.icns").write_bytes(pack_icns(pngs))
    write_size_preview(images, outdir / "preview-sizes.png")
    write_small_zoom_preview(images, outdir / "preview-small-zoom.png")
    validate(outdir)


def main() -> int:
    ap = argparse.ArgumentParser(description="Generate GraphCraft .graft document icon assets")
    ap.add_argument("--out-dir", type=Path, default=HERE,
                    help="asset output directory (default: directory containing this script)")
    args = ap.parse_args()
    build(args.out_dir.resolve())
    return 0


if __name__ == "__main__":
    sys.exit(main())
