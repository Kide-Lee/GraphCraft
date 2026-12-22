#!/usr/bin/env node
/**
 * 三维向量输入（Vector3Field）行为回归测试 —— 可执行行为断言，不只是源码字符串检查。
 *
 * 通过 jiti 直接加载 src/loom/components/fields/vector3-input.ts（组件与测试共用的纯逻辑），
 * 针对独立审查确认的 3 个缺陷做回归：
 *
 * 1. 草稿无损：0.1234567 不能被 6 位四舍五入成 0.123457（max=0.1234567 时会永久越界）；
 *    -0 归 0，有限数 String(v) 往返无损；
 * 2. 步进候选等于已提交值时必须同步草稿并清错：
 *    current=5、max=5、草稿=4 按 ↑ 后草稿应为 '5'，随后失焦不得把旧草稿 4 提交回去；
 * 3. 步进不额外舍入，且候选始终有限、不越过高精度 min/max；
 *    合法小步长（1e-12 等）保留；非有限候选 / 非法 step 不产生 Infinity/NaN。
 *
 * 用法：node tests/vector3-field.mjs   （失败退出码 1）
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJiti } from 'jiti';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url);
const {
  VECTOR3_AXES,
  draftsFromVector3,
  formatVectorAxisValue,
  parseVectorAxisInput,
  planVectorAxisCommit,
  planVectorAxisNudge,
  stepVectorAxisValue,
  vectorAxisStepSize,
} = await jiti.import('../src/loom/components/fields/vector3-input.ts');

const results = [];

function check(name, fn) {
  try {
    const detail = fn();
    results.push({ name, ok: true, detail });
  } catch (error) {
    results.push({ name, ok: false, detail: error?.stack || error?.message || String(error) });
  }
}

function assertFinite(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${label} 应为有限数字，实际为 ${String(value)}`);
  }
}

function assertBound(value, bounds, label) {
  assertFinite(value, label);
  if (bounds.min !== undefined && value < bounds.min) {
    throw new Error(`${label}=${value} 低于边界 min=${bounds.min}`);
  }
  if (bounds.max !== undefined && value > bounds.max) {
    throw new Error(`${label}=${value} 高于边界 max=${bounds.max}`);
  }
}

/* ── 缺陷 1：草稿无损（不再 roundTo 6 位）──────────────────── */

check('缺陷1：0.1234567 的草稿原样保留，不变成 0.123457', () => {
  const drafts = draftsFromVector3({ x: 0.1234567, y: 0, z: 0 });
  if (drafts.x !== '0.1234567') throw new Error(`drafts.x=${JSON.stringify(drafts.x)}`);
  const plan = planVectorAxisCommit(drafts.x, 0.1234567, { max: 0.1234567 });
  if (plan.kind !== 'same') throw new Error(`合法最大值失焦应无需提交，实际 kind=${plan.kind}${plan.error ? ` / ${plan.error}` : ''}`);
  if (plan.value !== 0.1234567 || plan.draft !== '0.1234567') throw new Error(`值被改写：${JSON.stringify(plan)}`);
  return `draft=${drafts.x} → kind=${plan.kind}`;
});

check('缺陷1：max=0.1234567 时输入 0.1234567 能精确提交（不越界）', () => {
  const plan = planVectorAxisCommit('0.1234567', 0.5, { max: 0.1234567 });
  if (plan.kind !== 'commit') throw new Error(`应可提交，实际 ${JSON.stringify(plan)}`);
  if (plan.value !== 0.1234567) throw new Error(`提交值错误 ${plan.value}`);
  if (plan.value > 0.1234567) throw new Error('提交值越过 max');
  return `提交 ${plan.value}`;
});

check('缺陷1：formatVectorAxisValue 无损显示有限数，-0 归 0，非有限留空', () => {
  if (formatVectorAxisValue(-0) !== '0') throw new Error('-0 应显示为 0');
  if (formatVectorAxisValue(Number.NaN) !== '' || formatVectorAxisValue(Infinity) !== '' || formatVectorAxisValue(-Infinity) !== '') {
    throw new Error('非有限数应显示为空串');
  }
  const samples = [
    0,
    0.1234567,
    -0.1234567,
    0.0000001234567,
    1.23456789e-7,
    123456789.12345679,
    1e-12,
    1e-300,
    5e-324,
    1e21,
    Number.MAX_VALUE,
    -Number.MAX_VALUE,
  ];
  for (const value of samples) {
    const text = formatVectorAxisValue(value);
    if (text !== String(value)) throw new Error(`${value} → ${text}，不等于 String(value)`);
    const parsed = Number(text);
    if (!Object.is(parsed, value)) throw new Error(`${value} → ${text} → ${parsed} 往返失真`);
    const result = parseVectorAxisInput(text);
    if (!result.ok || !Object.is(result.value, value)) throw new Error(`${value} 解析往返失败：${JSON.stringify(result)}`);
  }
  return `${samples.length} 个样本 String 往返全等`;
});

check('缺陷1：草稿文本生成 / 还原覆盖三轴，-0 归一为 "0"', () => {
  const drafts = draftsFromVector3({ x: -0, y: 0.0000001, z: -123456.7890123 });
  // String(0.0000001) 在 JS 里是科学计数法 '1e-7'；无损显示以 String(value) 为准。
  const expected = { x: '0', y: '1e-7', z: '-123456.7890123' };
  for (const axis of ['x', 'y', 'z']) {
    if (drafts[axis] !== expected[axis]) throw new Error(`${axis}: ${JSON.stringify(drafts[axis])} ≠ ${JSON.stringify(expected[axis])}`);
  }
  const negZero = parseVectorAxisInput('-0');
  if (!negZero.ok || !Object.is(negZero.value, 0)) throw new Error(`"-0" 应归一为 +0：${JSON.stringify(negZero)}`);
  return JSON.stringify(drafts);
});

/* ── 缺陷 2：候选等于已提交值时也同步草稿并清错 ───────────── */

check('缺陷2：current=5 max=5 草稿=4 按 ↑ → 候选 5，草稿同步为 "5" 并清错；失焦不再提交 4', () => {
  const plan = planVectorAxisNudge({ rawDraft: '4', committed: 5, direction: 1, step: 1, min: 0, max: 5 });
  if (plan.kind !== 'unchanged') throw new Error(`应识别为 unchanged，实际 ${JSON.stringify(plan)}`);
  if (plan.candidate !== 5) throw new Error(`候选应为 5，实际 ${plan.candidate}`);
  if (plan.draft !== '5') throw new Error(`草稿应同步为 "5"，实际 ${JSON.stringify(plan.draft)}`);
  if (plan.clearError !== true) throw new Error('unchanged 必须要求清错');
  // 模拟随后的 blur：用已同步的草稿再走提交规划，必须识别为 same，而不是把旧草稿 4 提交。
  const blur = planVectorAxisCommit(plan.draft, 5, { min: 0, max: 5 });
  if (blur.kind !== 'same') throw new Error(`失焦不应再提交：${JSON.stringify(blur)}`);
  return `draft ${JSON.stringify('4')} → ${JSON.stringify(plan.draft)}，blur=${blur.kind}`;
});

check('缺陷2：高精度边界 / 下边界同样同步草稿', () => {
  const upper = planVectorAxisNudge({
    rawDraft: '0.1234566',
    committed: 0.1234567,
    direction: 1,
    step: 0.0000001,
    max: 0.1234567,
  });
  if (upper.kind !== 'commit' && upper.kind !== 'unchanged') throw new Error(`上边界步进失败：${JSON.stringify(upper)}`);
  if (upper.candidate > 0.1234567) throw new Error(`上边界越界：${upper.candidate}`);
  if (upper.draft !== formatVectorAxisValue(upper.candidate)) throw new Error('上边界草稿未同步为候选');

  const lower = planVectorAxisNudge({
    rawDraft: '-4',
    committed: -5,
    direction: -1,
    step: 1,
    min: -5,
  });
  if (lower.kind !== 'unchanged' || lower.candidate !== -5 || lower.draft !== '-5' || lower.clearError !== true) {
    throw new Error(`下边界 no-op 未同步草稿：${JSON.stringify(lower)}`);
  }
  return `upper=${JSON.stringify({ kind: upper.kind, candidate: upper.candidate })} lower=${JSON.stringify(lower.draft)}`;
});

check('缺陷2：草稿非法时 nudge 返回错误原因并回退草稿到已提交值', () => {
  const plan = planVectorAxisNudge({ rawDraft: 'abc', committed: 5, direction: 1, step: 1, max: 5 });
  if (plan.kind !== 'invalid' || plan.error !== 'not-finite' || plan.draft !== '5') {
    throw new Error(`非法草稿规划错误：${JSON.stringify(plan)}`);
  }
  const range = planVectorAxisNudge({ rawDraft: '9', committed: 5, direction: 1, step: 1, max: 5 });
  if (range.kind !== 'invalid' || range.error !== 'above-max' || range.draft !== '5') {
    throw new Error(`越界草稿规划错误：${JSON.stringify(range)}`);
  }
  return 'invalid(not-finite / above-max) + 草稿回退';
});

/* ── 缺陷 3：步进算法（无 6 位舍入，有限 + 边界，保留合法小步长） ── */

check('缺陷3：高精度上边界 0.1234567 —— 步进夹到精确边界，绝不产生 0.123457', () => {
  const bounds = { max: 0.1234567 };
  const fromNear = stepVectorAxisValue(0.12345669, 1, 0.00000002, bounds);
  if (fromNear !== 0.1234567) throw new Error(`应夹到精确 max=0.1234567，实际 ${fromNear}`);
  const fromAt = stepVectorAxisValue(0.1234567, 1, 0.0000001, bounds);
  if (fromAt !== 0.1234567) throw new Error(`已在 max 时应保持 0.1234567，实际 ${fromAt}`);
  const fromBelow = stepVectorAxisValue(0.1234566, 1, 0.0000001, bounds);
  if (fromBelow > 0.1234567) throw new Error(`越过 max：${fromBelow}`);
  if (fromBelow !== 0.1234567) throw new Error(`恰好到 max 应等于 0.1234567，实际 ${fromBelow}`);
  return `near=${fromNear} at=${fromAt} below=${fromBelow}`;
});

check('缺陷3：高精度下边界 -0.1234567 —— 步进夹到精确边界，不低于 -0.123457', () => {
  const bounds = { min: -0.1234567 };
  const fromNear = stepVectorAxisValue(-0.12345669, -1, 0.00000002, bounds);
  if (fromNear !== -0.1234567) throw new Error(`应夹到精确 min=-0.1234567，实际 ${fromNear}`);
  const fromAt = stepVectorAxisValue(-0.1234567, -1, 0.0000001, bounds);
  if (fromAt !== -0.1234567) throw new Error(`已在 min 时应保持 -0.1234567，实际 ${fromAt}`);
  const fromBelow = stepVectorAxisValue(-0.1234566, -1, 0.0000001, bounds);
  if (fromBelow < -0.1234567) throw new Error(`越过 min：${fromBelow}`);
  if (fromBelow !== -0.1234567) throw new Error(`恰好到 min 应等于 -0.1234567，实际 ${fromBelow}`);
  return `near=${fromNear} at=${fromAt} below=${fromBelow}`;
});

check('缺陷3：合法小步长保留（1e-8 / 1e-12 等不再被 roundTo(…, 6) 吃掉）', () => {
  const a = stepVectorAxisValue(0.1234567, 1, 0.00000001, { max: 1 });
  if (a !== 0.1234567 + 1e-8) throw new Error(`1e-8 步长被改写：${a}`);
  if (a === 0.123457) throw new Error('仍发生了 6 位舍入');
  const b = stepVectorAxisValue(1e-9, 1, 1e-12);
  if (b !== 1e-9 + 1e-12) throw new Error(`1e-12 步长被改写：${b}`);
  if (!(b > 1e-9 && b < 1e-8)) throw new Error(`1e-12 步进结果不在预期范围：${b}`);
  const c = stepVectorAxisValue(1e-8, -1, 1e-12);
  if (c !== 1e-8 - 1e-12) throw new Error(`负向 1e-12 步长被改写：${c}`);
  const d = stepVectorAxisValue(0.30000000000000004, 1, Number.EPSILON);
  if (d <= 0.30000000000000004) throw new Error(`EPSILON 步长被吃掉：${d}`);
  return `a=${a} b=${b} c=${c}`;
});

check('缺陷3：非有限候选不写出 Infinity / NaN，贴向同方向有限边界或保持原值', () => {
  const MAX = Number.MAX_VALUE;
  const up = stepVectorAxisValue(MAX, 1, MAX);
  assertFinite(up, '无边界上溢');
  if (up !== MAX) throw new Error(`无边界上溢应保持 MAX_VALUE，实际 ${up}`);
  const upBounded = stepVectorAxisValue(MAX, 1, MAX, { max: MAX });
  assertFinite(upBounded, 'MAX 边界上溢');
  if (upBounded !== MAX) throw new Error(`上溢应贴 max=MAX_VALUE，实际 ${upBounded}`);
  const upSmallMax = stepVectorAxisValue(MAX, 1, MAX, { max: 10 });
  if (upSmallMax !== 10) throw new Error(`上溢应贴 max=10，实际 ${upSmallMax}`);
  const down = stepVectorAxisValue(-MAX, -1, MAX);
  assertFinite(down, '无边界下溢');
  if (down !== -MAX) throw new Error(`无边界下溢应保持 -MAX_VALUE，实际 ${down}`);
  const downBounded = stepVectorAxisValue(-MAX, -1, MAX, { min: -MAX });
  if (downBounded !== -MAX) throw new Error(`下溢应贴 min=-MAX_VALUE，实际 ${downBounded}`);
  const downSmallMin = stepVectorAxisValue(-MAX, -1, MAX, { min: -10 });
  if (downSmallMin !== -10) throw new Error(`下溢应贴 min=-10，实际 ${downSmallMin}`);
  return `up=${up}/${upSmallMax} down=${down}/${downSmallMin}`;
});

check('缺陷3：非法 step（NaN / ±Infinity / 0 / 负）回退为 1，不产生非有限值', () => {
  for (const bad of [Number.NaN, Infinity, -Infinity, 0, -1, -0.5]) {
    if (vectorAxisStepSize(bad) !== 1) throw new Error(`step=${String(bad)} 应回退为 1`);
    const next = stepVectorAxisValue(2, 1, bad, { min: 0, max: 10 });
    if (next !== 3) throw new Error(`step=${String(bad)} 时应步进到 3，实际 ${next}`);
  }
  for (const good of [0.5, 1e-12, 5e-324, 3]) {
    if (vectorAxisStepSize(good) !== good) throw new Error(`合法 step=${good} 被改写`);
  }
  return '非法 step → 1，合法 step 原样保留';
});

check('缺陷3：有限 / 边界 / 单调性属性（有边界与无边界的大量组合）', () => {
  const bounds = { min: -0.1234567, max: 0.1234567 };
  const bases = [0, 0.1234567, -0.1234567, 0.12345669, -0.12345669, 0.1234566, -0.1234566, 1e-9, -1e-9, 0.1, -0.1, 0.12345665, -0.12345665];
  const steps = [1, 0.5, 0.00000002, 1e-8, 1e-12, 1e-300, Number.MIN_VALUE, 0.1234567];
  let checks = 0;
  for (const base of bases) {
    for (const step of steps) {
      for (const direction of [1, -1]) {
        const next = stepVectorAxisValue(base, direction, step, bounds);
        assertBound(next, bounds, `base=${base} dir=${direction} step=${step}`);
        if (direction > 0 && next < base) throw new Error(`上升步进回退：${base} → ${next}（step=${step}）`);
        if (direction < 0 && next > base) throw new Error(`下降步进前进：${base} → ${next}（step=${step}）`);
        checks += 1;
      }
    }
  }
  const huge = [1e300, -1e300, Number.MAX_VALUE, -Number.MAX_VALUE, 1e-300, -1e-300, 0, 0.1, -0.1];
  const hugeSteps = [1e-12, 1, 1e308, Number.MAX_VALUE, Infinity, Number.NaN, 0, -1];
  for (const base of huge) {
    for (const step of hugeSteps) {
      for (const direction of [1, -1]) {
        const next = stepVectorAxisValue(base, direction, step);
        assertFinite(next, `无边界 base=${base} dir=${direction} step=${step}`);
        if (direction > 0 && next < base) throw new Error(`无边界上升回退：${base} → ${next}（step=${step}）`);
        if (direction < 0 && next > base) throw new Error(`无边界下降前进：${base} → ${next}（step=${step}）`);
        checks += 1;
      }
    }
  }
  return `${checks} 组组合全部有限、在界内且方向正确`;
});

check('属性：parseVectorAxisInput 校验与 -0 归一', () => {
  const cases = [
    ['', 'empty'],
    ['   ', 'empty'],
    ['abc', 'not-finite'],
    ['NaN', 'not-finite'],
    ['Infinity', 'not-finite'],
    ['-Infinity', 'not-finite'],
    ['1e999', 'not-finite'],
  ];
  for (const [raw, error] of cases) {
    const result = parseVectorAxisInput(raw);
    if (result.ok || result.error !== error) throw new Error(`${JSON.stringify(raw)} 应返回 ${error}，实际 ${JSON.stringify(result)}`);
  }
  const bounds = { min: -0.1234567, max: 0.1234567 };
  const inRange = parseVectorAxisInput('0.1234567', bounds);
  if (!inRange.ok || inRange.value !== 0.1234567) throw new Error(`高精度上边界应合法：${JSON.stringify(inRange)}`);
  const lowRange = parseVectorAxisInput('-0.1234567', bounds);
  if (!lowRange.ok || lowRange.value !== -0.1234567) throw new Error(`高精度下边界应合法：${JSON.stringify(lowRange)}`);
  const above = parseVectorAxisInput('0.1234568', bounds);
  if (above.ok || above.error !== 'above-max') throw new Error(`越上界应报 above-max：${JSON.stringify(above)}`);
  const below = parseVectorAxisInput('-0.1234568', bounds);
  if (below.ok || below.error !== 'below-min') throw new Error(`越下界应报 below-min：${JSON.stringify(below)}`);
  const negZero = parseVectorAxisInput('-0', bounds);
  if (!negZero.ok || !Object.is(negZero.value, 0)) throw new Error(`-0 应归一为 +0：${JSON.stringify(negZero)}`);
  return 'empty/not-finite/below-min/above-max + 边界精确';
});

/* ── 组件接线（补充）：Vector3Field 必须真的走这套 pure helper ── */

check('接线：Vector3Field 使用共享纯逻辑，无遗留 formatNumberInput / roundTo', () => {
  const source = readFileSync(join(root, 'src/loom/components/fields/Vector3Field.tsx'), 'utf8');
  for (const name of ['draftsFromVector3', 'formatVectorAxisValue', 'planVectorAxisCommit', 'planVectorAxisNudge']) {
    if (!source.includes(name)) throw new Error(`Vector3Field 未使用 ${name}`);
  }
  for (const banned of ['formatNumberInput', 'roundTo']) {
    if (source.includes(banned)) throw new Error(`Vector3Field 仍引用 ${banned}`);
  }
  if (!source.includes('feedback.clearError()')) throw new Error('Vector3Field 缺少步进 no-op 清错');
  if (VECTOR3_AXES.join(',') !== 'x,y,z') throw new Error(`VECTOR3_AXES 错误：${String(VECTOR3_AXES)}`);
  return 'draftsFromVector3 / planVectorAxisCommit / planVectorAxisNudge 全部接入';
});

/* ── 汇总 ─────────────────────────────────────────────────── */

console.log('\n三维向量输入行为回归（Vector3Field / vector3-input）：\n');
for (const result of results) {
  console.log(`  ${result.ok ? '✓' : '✗'} ${result.name}${result.ok && result.detail ? ` — ${result.detail}` : ''}`);
  if (!result.ok) console.log(`    ${result.detail ?? ''}`);
}
const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length} 通过 / ${failed.length} 失败 / 共 ${results.length}\n`);
if (failed.length > 0) process.exitCode = 1;
