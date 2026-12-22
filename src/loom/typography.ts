/**
 * 全局四字号定义（供 CSS 与 Canvas 引用）。
 *
 * 整个应用只允许出现四种字号，语义固定为：
 *   title（标题）/ subtitle（小标题）/ body（正文）/ hint（提示）
 *
 * 这里的 FONT_SIZES 是 TS/Canvas 侧的数值定义；CSS 侧在
 * src/styles/tokens.css 镜像成四个 `--gc-font-*` 变量。两边是两份需要
 * 同步的字面量，并非生成链；`scripts/check-fonts.mjs` 会逐值校验它们
 * 与 EXPECTED_SIZES 一致，任何一边漂移都会让测试失败。
 * - Canvas 导出（src/loom/png.ts）直接引用 `FONT_SIZES`，不得另写字号字面量。
 * - TS/TSX 内联样式只允许 `var(--gc-font-*)`、`FONT_SIZE_TOKENS.*`、
 *   `FONT_SIZES.*` 或 `cssFontSize(...)`，不得写 px / rem / em / % / calc / clamp。
 *
 * 修改字号时：改这里的 FONT_SIZES，同步 tokens.css 镜像、本文件的
 * FONT_SIZE_TOKENS 与脚本中的期望值，然后运行 `npm run test:fonts`。
 */

export const FONT_ROLES = ['title', 'subtitle', 'body', 'hint'] as const;

export type FontRole = (typeof FONT_ROLES)[number];

/** 四个字号（单位 px）：TS/Canvas 侧使用的定义值。 */
export const FONT_SIZES: Readonly<Record<FontRole, number>> = Object.freeze({
  title: 20,
  subtitle: 16,
  body: 13,
  hint: 11,
});

/** 四个 CSS 变量引用，供内联样式或 CSS-in-JS 直接使用。 */
export const FONT_SIZE_TOKENS: Readonly<Record<FontRole, string>> = Object.freeze({
  title: 'var(--gc-font-title)',
  subtitle: 'var(--gc-font-subtitle)',
  body: 'var(--gc-font-body)',
  hint: 'var(--gc-font-hint)',
});

/** 以 CSS 变量引用某个语义字号（内联样式推荐写法）。 */
export function cssFontSize(role: FontRole): string {
  return FONT_SIZE_TOKENS[role];
}
