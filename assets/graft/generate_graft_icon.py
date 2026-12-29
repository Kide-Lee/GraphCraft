#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""GraphCraft .graft 专属文档图标生成器（新品牌标志）。

依赖：Python 3.10+、Pillow、numpy（均为本机已有依赖，无需联网安装）。
用法（仓库根目录）：
    python assets/graft/generate_graft_icon.py

产物（默认写入本脚本所在目录）：
    graft-{16,24,32,48,64,128,256,512,1024}.png   各尺寸专用渲染的预览/中间帧
    graft.ico     Windows 多尺寸 ICO（16/24/32/48/64/128/256，每帧独立渲染）
    graft.icns    macOS ICNS（11 个 PNG 数据块，覆盖 16..1024 逻辑尺寸与 @2x）
    preview-sizes.png / preview-small-zoom.png    浅色、深色背景上的视觉预览

设计：保留近白纸页、右上折角、深松墨细描边与低位柔和投影；纸页内的品牌图形
换成与应用图标同源的新引用箭头标志——左上实心发出圆点、右下空心接收圆环、
中间一条柔和的大 S 形连线，线在箭头前保持水平并带三角箭头指向空心圆环。
出发端先走一段与箭头等长、且与箭头平行的水平直线，再以对称长手柄三次贝塞尔
缓缓转成大 S；大尺寸纸页内为粉彩渐变 + 深墨描边；中小尺寸改用更深的渐变、
实心节点加粗、箭头与环孔放大；16px 单独优化纸页余量与箭头/节点的像素占用。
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
# Reference frame: 1024 x 1024.
# ---------------------------------------------------------------------------
PIXEL_SIZES = (16, 24, 32, 48, 64, 128, 256, 512, 1024)
ICO_SIZES = (16, 24, 32, 48, 64, 128, 256)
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

# Paper + glyph gradient stops. Endpoints follow the app icon's pastel brand
# gradient (#d9fb86 -> #82dcb9); "deep"/"micro" are tuned for small rasters on
# white paper without a dark keyline.
DOC_PALETTES = {
    "pastel": [(0.0, (217, 251, 134)), (0.5, (178, 238, 155)), (1.0, (130, 220, 185))],
    "deep": [(0.0, (140, 207, 94)), (0.5, (88, 188, 132)), (1.0, (44, 176, 152))],
    "micro": [(0.0, (117, 189, 85)), (0.5, (70, 168, 116)), (1.0, (24, 146, 132))],
}

DOC_BASE = dict(
    target=256,
    # paper: light cool-white sheet with cut/folded top-right corner
    paper_l=144.0, paper_t=100.0, paper_r=880.0, paper_b=922.0, radius=62.0, fold=190.0,
    shadow_dy=16.0, shadow_blur=22.0, shadow_alpha=0.20,
    paper_top=(253, 254, 252), paper_bottom=(240, 244, 241),
    fold_a=(218, 228, 224), fold_b=(243, 247, 244),
    crease_color=(96, 118, 120), stroke_color=(30, 50, 56),
    paper_stroke=14.0, crease_stroke=10.0,
    # brand mark: solid sender -> smooth natural S with arrow -> hollow receiver
    palette="pastel", ink_width=8.0, ink_color=(25, 44, 50),
    a=(259.0, 255.0), ra=84.0,
    b=(755.0, 755.0), rb_outer=94.0, rb_inner=46.0,
    stroke=54.0, direction=(1.0, 0.0),
    tip=(611.0, 755.0), arrow_l=120.0, arrow_h=74.0,
    s0=(463.0, 255.0),                       # straight lead-out length == arrow_l
    p1=(823.0, 255.0), p2=(131.0, 755.0), p3=(491.0, 755.0),  # symmetric 360 handles
)

# Dedicated small-size geometries in target-pixel units. All keep:
#   visible straight lead-out (dot edge -> s0) == arrow length, parallel to arrow;
#   arrow tip stops gap px before the hollow ring; curve ends at the arrow base.
SMALL_PX = {
    16: dict(ax=4.025, ay=4.10, by=11.70, ra=1.50, ro=1.55, ri=.70, stroke=1.00,
             L=1.80, H=1.65, gap=1.10, adv=.15, h=4.9),
    24: dict(ax=6.40, ay=6.60, by=17.10, ra=2.02, ro=2.28, ri=.93, stroke=1.55,
             L=2.72, H=1.85, gap=.80, adv=.55, h=7.7),
    32: dict(ax=8.50, ay=8.75, by=23.10, ra=2.75, ro=3.05, ri=1.20, stroke=2.00,
             L=3.60, H=2.15, gap=1.00, adv=.70, h=10.0),
    48: dict(ax=12.525, ay=12.80, by=34.75, ra=4.15, ro=4.65, ri=2.05, stroke=3.00,
             L=5.55, H=3.25, gap=1.45, adv=1.10, h=17.5),
}


def icns_logical(nominal: str) -> tuple[int, int, int]:
    base, _, suffix = nominal.partition("@")
    w, h = (int(n) for n in base.split("x"))
    return (w, h, 2 if suffix == "2x" else 1)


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
    assert abs((s0x - (g["ax"] + g["ra"])) - g["L"]) < 1e-9, "lead-out straight != arrow length"
    assert abs((bx - g["ro"] - g["gap"]) - tipx) < 1e-9, "arrow/ring gap geometry"
    assert abs((tipx - g["L"]) - basex) < 1e-9, "arrow base vs curve end"
    return c


def config_for(px: int) -> dict:
    c = dict(DOC_BASE)
    c["target"] = px
    if px in (256, 512, 1024):
        pass
    elif px == 128:
        c.update(paper_stroke=12.0, crease_stroke=9.0)
    elif px == 64:
        # Keep the full soft-S shape; strengthen the paper-side keyline for 64px.
        c.update(paper_stroke=22.0, crease_stroke=20.0,
                 shadow_dy=20.0, shadow_blur=20.0, shadow_alpha=0.18,
                 ink_width=10.0, stroke=56.0)
    elif px == 48:
        c.update(paper_stroke=28.0, crease_stroke=22.0,
                 shadow_dy=22.0, shadow_blur=18.0, shadow_alpha=0.16,
                 palette="deep", ink_width=0.0)
        c.update(_px_geometry(px, SMALL_PX[px]))
    elif px == 32:
        c.update(paper_stroke=40.0, crease_stroke=32.0,
                 shadow_dy=26.0, shadow_blur=16.0, shadow_alpha=0.15,
                 palette="deep", ink_width=0.0)
        c.update(_px_geometry(px, SMALL_PX[px]))
    elif px == 24:
        c.update(paper_stroke=50.0, crease_stroke=40.0,
                 shadow_dy=30.0, shadow_blur=14.0, shadow_alpha=0.14,
                 palette="micro", ink_width=0.0)
        c.update(_px_geometry(px, SMALL_PX[px]))
    elif px == 16:
        # Optical small master: slightly fuller paper so the arrow, both nodes
        # and the hollow hole survive at 16px; deeper gradient replaces the keyline.
        c.update(paper_l=96.0, paper_t=60.0, paper_r=928.0, paper_b=964.0,
                 radius=44.0, fold=172.0, paper_stroke=52.0, crease_stroke=34.0,
                 shadow_dy=26.0, shadow_blur=12.0, shadow_alpha=0.12,
                 palette="micro", ink_width=0.0)
        c.update(_px_geometry(px, SMALL_PX[px]))
    else:
        raise ValueError(px)
    return c


# ---------------------------------------------------------------------------
# Drawing helpers
# ---------------------------------------------------------------------------
def paper_points(c):
    L, T, R, B = c["paper_l"], c["paper_t"], c["paper_r"], c["paper_b"]
    r, F = c["radius"], c["fold"]
    pts = [(L + r, T), (R - F, T), (R, T + F), (R, B - r)]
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


def vramp(W, top, bottom):
    t = np.linspace(0, 1, W)[:, None]
    arr = np.round(np.array(top)[None, :] * (1 - t) + np.array(bottom)[None, :] * t).astype(np.uint8)
    col = Image.fromarray(arr[:, None, :].repeat(1, axis=1), "RGB")
    return col.resize((W, W), Image.Resampling.NEAREST)


def hramp(W, a, b):
    t = np.linspace(0, 1, W)[None, :, None]
    arr = np.round(np.array(a)[None, None, :] * (1 - t) + np.array(b)[None, None, :] * t).astype(np.uint8)
    row = Image.fromarray(np.repeat(arr, 2, axis=0), "RGB")
    return row.resize((W, W), Image.Resampling.BILINEAR)


def cubic_points(p0, p1, p2, p3, n=260):
    t = np.linspace(0.0, 1.0, n)[:, None]
    u = 1.0 - t
    return (u**3 * np.array(p0) + 3 * u * u * t * np.array(p1)
            + 3 * u * t * t * np.array(p2) + t**3 * np.array(p3)).tolist()


def glyph_curve(c):
    ax, ay = c["a"]
    if c.get("s0") is not None:
        sx, sy = c["s0"]
        lead = [(ax + (sx - ax) * t, ay + (sy - ay) * t) for t in np.linspace(0.0, 1.0, 48)]
        return lead + cubic_points(c["s0"], c["p1"], c["p2"], c["p3"])[1:]
    return cubic_points(c["a"], c["p1"], c["p2"], c["p3"])


def gradient_img(W, stops, a, b):
    res = 384
    xs = (np.arange(res) + 0.5) / res * 1024.0
    X, Y = np.meshgrid(xs, xs)
    ax, ay = a
    bx, by = b
    t = np.clip(((X - ax) * (bx - ax) + (Y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2), 0, 1)
    arr = np.empty((res, res, 3), dtype=np.float32)
    for ch in range(3):
        arr[:, :, ch] = np.interp(t, [s[0] for s in stops], [s[1][ch] for s in stops])
    return Image.fromarray(np.round(arr).astype(np.uint8), "RGB").resize((W, W), Image.Resampling.BICUBIC)


def ell(draw, center, radius, fill):
    x, y = center
    draw.ellipse([x - radius, y - radius, x + radius, y + radius], fill=fill)


def arrow_triangle(c):
    tx, ty = c["tip"]
    ux, uy = c["direction"]
    L, H = c["arrow_l"], c["arrow_h"]
    bx, by = tx - ux * L, ty - uy * L
    px, py = -uy, ux
    return [(tx, ty), (bx + px * H, by + py * H), (bx - px * H, by - py * H)]


def glyph_layer(W, k, c):
    """RGBA glyph layer: optional deep-ink keyline under the brand gradient fill."""
    a = (c["a"][0] * k, c["a"][1] * k)
    b = (c["b"][0] * k, c["b"][1] * k)
    pts = [(x * k, y * k) for x, y in glyph_curve(c)]
    sw = max(1, round(c["stroke"] * k))
    t = c["ink_width"] * k
    tri = [(x * k, y * k) for x, y in arrow_triangle(c)]

    def draw_shape(draw, grow=0.0):
        width = max(1, sw + 2 * round(grow))
        draw.line(pts, fill=255, width=width, joint="curve")
        for x, y in pts:
            ell(draw, (x, y), width / 2, 255)
        if grow > 0:
            # Rounded-join outline expands the triangle by `grow` on every side.
            draw.polygon(tri, fill=255)
            draw.line(tri + [tri[0]], fill=255, width=2 * round(grow), joint="curve")
            for x, y in tri:
                ell(draw, (x, y), grow, 255)
        else:
            draw.polygon(tri, fill=255)
        ell(draw, a, c["ra"] * k + grow, 255)
        ell(draw, b, c["rb_outer"] * k + grow, 255)
        # Hollow receiver: clear interior so paper (or ink rim) shows through.
        inner = c["rb_inner"] * k - grow
        if inner > 0:
            ell(draw, b, inner, 0)

    inner = Image.new("L", (W, W), 0)
    draw_shape(ImageDraw.Draw(inner), 0.0)
    grad = gradient_img(W, DOC_PALETTES[c["palette"]], c["a"], c["b"])
    grad.putalpha(inner)
    if t <= 0.01:
        return grad
    outer = Image.new("L", (W, W), 0)
    draw_shape(ImageDraw.Draw(outer), t)
    ink = Image.new("RGBA", (W, W), c["ink_color"] + (255,))
    ink.putalpha(outer)
    return Image.alpha_composite(ink, grad)


def render(px: int, outdir: Path | None = None) -> Image.Image:
    c = config_for(px)
    S = SUPERSAMPLE[px]
    W = px * S
    k = W / 1024.0
    pts = [(x * k, y * k) for x, y in paper_points(c)]
    sil = Image.new("L", (W, W), 0)
    ImageDraw.Draw(sil).polygon(pts, fill=255)
    canvas = Image.new("RGBA", (W, W), (0, 0, 0, 0))

    if c["shadow_alpha"] > 0:
        shifted = Image.new("L", (W, W), 0)
        shifted.paste(sil, (0, max(1, round(c["shadow_dy"] * k))))
        blurred = shifted.filter(ImageFilter.GaussianBlur(max(0.5, c["shadow_blur"] * k)))
        alpha = blurred.point(lambda v: round(v * c["shadow_alpha"]))
        shadow = Image.new("RGBA", (W, W), (15, 30, 35, 255))
        shadow.putalpha(alpha)
        canvas = Image.alpha_composite(canvas, shadow)

    paper = vramp(W, c["paper_top"], c["paper_bottom"])
    paper.putalpha(sil)
    canvas = Image.alpha_composite(canvas, paper)

    L, T, R, B = c["paper_l"], c["paper_t"], c["paper_r"], c["paper_b"]
    F = c["fold"]
    fold_mask = Image.new("L", (W, W), 0)
    ImageDraw.Draw(fold_mask).polygon([((R - F) * k, T * k), (R * k, (T + F) * k), ((R - F) * k, (T + F) * k)], fill=255)
    fold_mask = ImageChops.multiply(fold_mask, sil)
    fold = hramp(W, c["fold_a"], c["fold_b"])
    fold.putalpha(fold_mask)
    canvas = Image.alpha_composite(canvas, fold)

    d = ImageDraw.Draw(canvas)
    ow = max(1, round(c["paper_stroke"] * k))
    ink = c["stroke_color"] + (255,)
    d.line(pts + [pts[0]], fill=ink, width=ow, joint="curve")
    for x, y in (pts[0], pts[-1]):
        ell(d, (x, y), ow / 2, ink)
    cw = max(1, round(c["crease_stroke"] * k))
    crease = c["crease_color"] + (255,)
    cpts = [((R - F) * k, T * k), ((R - F) * k, (T + F) * k), (R * k, (T + F) * k)]
    d.line(cpts, fill=crease, width=cw, joint="round")
    for x, y in cpts:
        ell(d, (x, y), cw / 2, crease)

    canvas = Image.alpha_composite(canvas, glyph_layer(W, k, c))
    out = canvas.convert("RGBa").resize((px, px), Image.Resampling.LANCZOS).convert("RGBA")
    out.putalpha(out.getchannel("A").point(lambda v: 0 if v < 2 else v))
    if outdir is not None:
        out.save(outdir / f"graft-{px}.png", format="PNG", optimize=True)
    return out


# ---------------------------------------------------------------------------
# Binary containers: ICO (PNG frames) and ICNS (PNG-bearing blocks)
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


def pack_icns(pngs: dict[int, bytes]) -> bytes:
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
# Previews
# ---------------------------------------------------------------------------
def _font(size=13):
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def write_size_preview(images, path: Path) -> None:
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
            sheet.alpha_composite(images[s], (x, y0 + area_y + (area_h - s) // 2))
            label = f"{s} px"
            tw = draw.textlength(label, font=font)
            draw.text((x + (s - tw) / 2, y0 + label_y), label, fill=fg, font=font)
            x += s + gap
    sheet.convert("RGB").save(path, format="PNG", optimize=True)


def write_small_zoom_preview(images, path: Path) -> None:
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
def validate(outdir: Path) -> None:
    pngs = {px: (outdir / f"graft-{px}.png").read_bytes() for px in PIXEL_SIZES}
    print("[PNG]")
    for px in PIXEL_SIZES:
        with Image.open(BytesIO(pngs[px])) as im:
            assert im.size == (px, px) and im.mode == "RGBA", (px, im.size, im.mode)
            assert im.getpixel((0, 0))[3] == 0, (px, "top-left corner not transparent")
            assert im.getpixel((px // 2, px // 2))[3] == 255, (px, "centre not opaque")
            a = im.getchannel("A")
            assert a.getextrema() == (0, 255), (px, a.getextrema())
            hist = a.histogram()
            print(f"  graft-{px}.png  {px}x{px} RGBA  {len(pngs[px])} bytes  "
                  f"transparent/semi/opaque px = {hist[0]}/{sum(hist[1:255])}/{hist[255]}")

    ico_blob = (outdir / "graft.ico").read_bytes()
    raw_ico = parse_ico(ico_blob)
    assert tuple(px for px, _ in raw_ico) == ICO_SIZES
    for px, data in raw_ico:
        assert data == pngs[px], f"ICO frame {px} differs from graft-{px}.png"
    with Image.open(outdir / "graft.ico") as im:
        assert im.format == "ICO"
        sizes = sorted(im.info["sizes"])
        assert sizes == sorted((s, s) for s in ICO_SIZES), sizes
        for px, _ in raw_ico:
            frame = im.ico.getimage((px, px)).convert("RGBA")
            with Image.open(BytesIO(pngs[px])) as exp:
                assert frame.tobytes() == exp.convert("RGBA").tobytes(), f"ICO frame {px} mismatch"
        print(f"[ICO] graft.ico {len(raw_ico)} frames {len(ico_blob)} bytes  Pillow info.sizes={sizes}")

    icns_blob = (outdir / "graft.icns").read_bytes()
    raw_icns = parse_icns(icns_blob)
    assert len(raw_icns) == len(ICNS_SLOTS)
    for (kind, data), (ekind, px, _nominal) in zip(raw_icns, ICNS_SLOTS):
        assert kind == ekind and data == pngs[px], (kind, ekind, px)
        with Image.open(BytesIO(data)) as im:
            assert im.size == (px, px)
    with Image.open(outdir / "graft.icns") as im:
        assert im.format == "ICNS" and im.size == (1024, 1024), (im.format, im.size)
        logical = sorted(set(im.info["sizes"]))
        assert logical == sorted(icns_logical(n) for _k, _p, n in ICNS_SLOTS), logical
        for kind, px, nominal in ICNS_SLOTS:
            frame = im.icns.getimage(icns_logical(nominal)).convert("RGBA")
            with Image.open(BytesIO(pngs[px])) as exp:
                assert frame.tobytes() == exp.convert("RGBA").tobytes(), f"ICNS chunk {kind} mismatch"
            assert frame.size == (px, px)
        print(f"[ICNS] graft.icns {len(raw_icns)} chunks {len(icns_blob)} bytes  Pillow format=ICNS largest={im.size}")
        print("       info.sizes=" + str(logical))
        print("       chunks=" + ", ".join(f"{k}:{n}->{p}px" for k, p, n in ICNS_SLOTS))
    print("[OK] all deliverables in", outdir)


def build(outdir: Path) -> None:
    outdir.mkdir(parents=True, exist_ok=True)
    images, pngs = {}, {}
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
    ap.add_argument("--out-dir", type=Path, default=HERE, help="asset output directory (default: script directory)")
    args = ap.parse_args()
    build(args.out_dir.resolve())
    return 0


if __name__ == "__main__":
    sys.exit(main())