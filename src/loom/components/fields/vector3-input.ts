/**
 * 三维向量坐标输入的纯逻辑（无 React / DOM 依赖）。
 *
 * Vector3Field 与 tests/vector3-field.mjs 共用这一份实现，保证三件事：
 *
 * 1. 草稿文本无损：有限数字用 `String(value)` 原样显示（只把 `-0` 归为 `0`），
 *    不做 6 位小数四舍五入，所以合法的高精度值（如 0.1234567）不会在失焦时
 *    被悄悄改写或越界；非有限值显示为空串。
 * 2. 提交 / 步进规划是纯函数：输入草稿与已提交值，输出应执行的草稿和候选值；
 *    即使步进候选恰好等于已提交值（例如已在 max=5，草稿是 4，按 ↑ 落到 5），
 *    也要同步草稿并清错，避免随后失焦又把旧草稿 4 提交回去。
 * 3. 步进不额外舍入：只做「有限数 + 正步长 → 原生加法 → 边界钳制」；若加法
 *    上溢 / 下溢成非有限数，则贴到同方向的有限边界，没有边界就保持原值。
 *    既不会越过 min/max（高精度边界），也不会把合法的小步长（如 1e-12）
 *    四舍五入掉。
 */

import type { Vector3Spec, Vector3Value } from '../../types';

export type Vector3Axis = 'x' | 'y' | 'z';

export const VECTOR3_AXES: readonly Vector3Axis[] = ['x', 'y', 'z'] as const;

export type Vector3Drafts = Record<Vector3Axis, string>;

export type VectorAxisBounds = Pick<Vector3Spec, 'min' | 'max'>;

export type VectorAxisParseError = 'empty' | 'not-finite' | 'below-min' | 'above-max';

export type VectorAxisParseResult =
  | { ok: true; value: number }
  | { ok: false; error: VectorAxisParseError };

/** 单个坐标的草稿文本：有限数无损显示，`-0` 归 `0`，非有限数留空。 */
export function formatVectorAxisValue(value: number): string {
  if (!Number.isFinite(value)) return '';
  return Object.is(value, -0) ? '0' : String(value);
}

/** 由已提交的向量生成三轴草稿文本（无损、不取整）。 */
export function draftsFromVector3(value: Vector3Value): Vector3Drafts {
  return {
    x: formatVectorAxisValue(value.x),
    y: formatVectorAxisValue(value.y),
    z: formatVectorAxisValue(value.z),
  };
}

/**
 * 解析并校验一个坐标草稿。
 *
 * 错误原因用可判别的字符串返回，由组件翻译为本地化文案；纯逻辑不依赖 i18n。
 * 边界比较使用原生数值比较，不做任何舍入。
 */
export function parseVectorAxisInput(raw: string, bounds: VectorAxisBounds = {}): VectorAxisParseResult {
  const text = raw.trim();
  if (text === '') return { ok: false, error: 'empty' };
  const numeric = Number(text);
  if (!Number.isFinite(numeric)) return { ok: false, error: 'not-finite' };
  if (bounds.min !== undefined && numeric < bounds.min) {
    return { ok: false, error: 'below-min' };
  }
  if (bounds.max !== undefined && numeric > bounds.max) {
    return { ok: false, error: 'above-max' };
  }
  // `-0` 与 `0` 在文档里视为同一个数；统一成 +0，避免出现 "-0" 草稿。
  return { ok: true, value: Object.is(numeric, -0) ? 0 : numeric };
}

/** 仅有限正步长可用，其余（NaN / ±Infinity / ≤0）回退为 1。 */
export function vectorAxisStepSize(step: number): number {
  return Number.isFinite(step) && step > 0 ? step : 1;
}

function clampToBounds(value: number, bounds: VectorAxisBounds): number {
  let next = value;
  if (bounds.min !== undefined && Number.isFinite(bounds.min) && next < bounds.min) {
    next = bounds.min;
  }
  if (bounds.max !== undefined && Number.isFinite(bounds.max) && next > bounds.max) {
    next = bounds.max;
  }
  return Object.is(next, -0) ? 0 : next;
}

/**
 * 从有限基准值朝 direction 步进，始终返回有限且（在有限边界存在时）落在
 * [min, max] 内的结果。
 *
 * - 不做小数位舍入：合法小步长原样保留；
 * - 只有候选超出边界才贴到精确的边界值；
 * - 候选溢出为 ±Infinity 时，贴到同方向的有限边界；没有边界就保持基准值；
 * - 基准值本身非有限时按 0 处理（正常调用前已由 parseVectorAxisInput 拦截）。
 */
export function stepVectorAxisValue(
  base: number,
  direction: 1 | -1,
  step: number,
  bounds: VectorAxisBounds = {},
): number {
  const safeBase = Number.isFinite(base) ? (Object.is(base, -0) ? 0 : base) : 0;
  const safeStep = vectorAxisStepSize(step);
  let candidate = safeBase + direction * safeStep;

  if (!Number.isFinite(candidate)) {
    // 上溢 / 下溢：不要返回 ±Infinity，也不要让 NaN 渗进文档。
    if (direction > 0) {
      candidate =
        bounds.max !== undefined && Number.isFinite(bounds.max) ? bounds.max : safeBase;
    } else {
      candidate =
        bounds.min !== undefined && Number.isFinite(bounds.min) ? bounds.min : safeBase;
    }
  }

  return clampToBounds(candidate, bounds);
}

/** 单轴提交规划：草稿 → 校验错误 / 无需提交 / 需要提交。 */
export type VectorAxisCommitPlan =
  | { kind: 'invalid'; error: VectorAxisParseError; draft: string }
  | { kind: 'same'; value: number; draft: string }
  | { kind: 'commit'; value: number; draft: string };

export function planVectorAxisCommit(
  rawDraft: string,
  committed: number,
  bounds: VectorAxisBounds = {},
): VectorAxisCommitPlan {
  const parsed = parseVectorAxisInput(rawDraft, bounds);
  if (!parsed.ok) {
    return { kind: 'invalid', error: parsed.error, draft: formatVectorAxisValue(committed) };
  }
  const draft = formatVectorAxisValue(parsed.value);
  if (parsed.value === committed) {
    return { kind: 'same', value: parsed.value, draft };
  }
  return { kind: 'commit', value: parsed.value, draft };
}

/** 单轴步进规划：草稿 → 错误 / 已等于已提交值（只同步草稿并清错）/ 提交新值。 */
export type VectorAxisNudgePlan =
  | { kind: 'invalid'; error: VectorAxisParseError; draft: string }
  | { kind: 'unchanged'; candidate: number; draft: string; clearError: true }
  | { kind: 'commit'; candidate: number; draft: string };

export interface VectorAxisNudgeInput {
  rawDraft: string;
  committed: number;
  direction: 1 | -1;
  step: number;
  min?: number;
  max?: number;
}

export function planVectorAxisNudge(input: VectorAxisNudgeInput): VectorAxisNudgePlan {
  const bounds: VectorAxisBounds = { min: input.min, max: input.max };
  const parsed = parseVectorAxisInput(input.rawDraft, bounds);
  if (!parsed.ok) {
    return { kind: 'invalid', error: parsed.error, draft: formatVectorAxisValue(input.committed) };
  }
  const candidate = stepVectorAxisValue(parsed.value, input.direction, input.step, bounds);
  const draft = formatVectorAxisValue(candidate);
  if (candidate === input.committed) {
    // 关键：候选与已提交值相同也必须把草稿同步为候选并清错，
    // 否则之后失焦会把升级前的旧草稿（例如 max 边界处的 4）提交回去。
    return { kind: 'unchanged', candidate, draft, clearError: true };
  }
  return { kind: 'commit', candidate, draft };
}
