/**
 * 颜色工具：颜色字段 / 卡片主色的解析、规范化与颜色空间转换。
 *
 * 规范存储格式：
 * - 不透明颜色 → `#rrggbb`
 * - 带透明度 → `#rrggbbaa`
 * 所有函数对非法输入保持防御，返回安全默认值。
 */

export interface RGBA {
  /** 0–255 */
  r: number;
  /** 0–255 */
  g: number;
  /** 0–255 */
  b: number;
  /** 0–1 */
  a: number;
}

export interface HSVA {
  /** 0–360 */
  h: number;
  /** 0–100 */
  s: number;
  /** 0–100 */
  v: number;
  /** 0–1 */
  a: number;
}

const HEX_PATTERN = /^#?([0-9a-f]{3,8})$/i;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function round(value: number): number {
  return Math.round(value);
}

export function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

/** 把任意颜色文本解析成 RGBA；非法时返回 fallback（默认不透明白色）。 */
export function parseColor(raw: unknown, fallback = '#ffffff'): RGBA {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    const match = HEX_PATTERN.exec(trimmed);
    if (match) {
      let hex = match[1];
      if (hex.length === 3 || hex.length === 4) {
        hex = hex
          .split('')
          .map((char) => `${char}${char}`)
          .join('');
      }
      if (hex.length === 6 || hex.length === 8) {
        const r = parseInt(hex.slice(0, 2), 16);
        const g = parseInt(hex.slice(2, 4), 16);
        const b = parseInt(hex.slice(4, 6), 16);
        const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
        return { r, g, b, a: clamp01(a) };
      }
    }
    const rgbMatch = /^rgba?\(\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*[, ]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(
      trimmed,
    );
    if (rgbMatch) {
      const alphaRaw = rgbMatch[4];
      let alpha = 1;
      if (alphaRaw) {
        alpha = alphaRaw.endsWith('%') ? Number(alphaRaw.slice(0, -1)) / 100 : Number(alphaRaw);
      }
      return {
        r: clamp(round(Number(rgbMatch[1])), 0, 255),
        g: clamp(round(Number(rgbMatch[2])), 0, 255),
        b: clamp(round(Number(rgbMatch[3])), 0, 255),
        a: clamp01(alpha),
      };
    }
  }
  if (raw && raw !== fallback) return parseColor(fallback, '#ffffff');
  return { r: 255, g: 255, b: 255, a: 1 };
}

function hex2(value: number): string {
  return clamp(round(value), 0, 255).toString(16).padStart(2, '0');
}

/** RGBA → 规范化十六进制字符串（不透明时省略 alpha）。 */
export function formatColor(color: RGBA): string {
  const alpha = clamp01(color.a);
  const base = `#${hex2(color.r)}${hex2(color.g)}${hex2(color.b)}`;
  if (alpha >= 1) return base;
  return `${base}${hex2(alpha * 255)}`;
}

/** 把任意颜色文本规范化为 #rrggbb / #rrggbbaa。 */
export function normalizeColor(raw: unknown, fallback = '#ffffff'): string {
  return formatColor(parseColor(raw, fallback));
}

export function rgbaToHsva(color: RGBA): HSVA {
  const r = clamp01(color.r / 255);
  const g = clamp01(color.g / 255);
  const b = clamp01(color.b / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let h = 0;
  if (delta > 1e-9) {
    if (max === r) h = ((g - b) / delta) % 6;
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max <= 1e-9 ? 0 : delta / max;
  return { h: round(h) % 360, s: s * 100, v: max * 100, a: color.a };
}

export function hsvaToRgba(hsva: HSVA): RGBA {
  const h = ((hsva.h % 360) + 360) % 360;
  const s = clamp01(hsva.s / 100);
  const v = clamp01(hsva.v / 100);
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let rp = 0;
  let gp = 0;
  let bp = 0;
  if (h < 60) [rp, gp, bp] = [c, x, 0];
  else if (h < 120) [rp, gp, bp] = [x, c, 0];
  else if (h < 180) [rp, gp, bp] = [0, c, x];
  else if (h < 240) [rp, gp, bp] = [0, x, c];
  else if (h < 300) [rp, gp, bp] = [x, 0, c];
  else [rp, gp, bp] = [c, 0, x];
  return {
    r: round((rp + m) * 255),
    g: round((gp + m) * 255),
    b: round((bp + m) * 255),
    a: clamp01(hsva.a),
  };
}

/** 颜色是否为“几乎不透明”，用于表单展示。 */
export function isOpaque(color: RGBA): boolean {
  return color.a >= 0.999;
}

/** 计算适合放在指定颜色上的文字颜色（简单亮度判断）。 */
export function readableTextColor(raw: unknown): '#0b0d12' | '#ffffff' {
  const { r, g, b } = parseColor(raw);
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return luminance > 0.62 ? '#0b0d12' : '#ffffff';
}
