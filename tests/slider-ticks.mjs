#!/usr/bin/env node
/**
 * 小数滑动条刻度圆点的静态回归守卫（不启动 Electron / 不启动服务器 / 不需要浏览器）。
 *
 * 守住「竖线改圆点」的约定：
 * 1. 刻度位置仍由 DecimalField 按 tickPercent 的 left 百分比决定，不改成像素或 DOM 测量；
 * 2. .loom-slider-tick 是等宽等高、锚点居中的小圆点，不再是从轨道中心穿过的 2×12 竖线；
 * 3. 圆点带贴在滑动条下方，位于 input 的 22px 操作区之外：pointer-events:none、
 *    层级低于 input，既不拦截拖动/点击，也不压缩操作区尺寸；
 * 4. 颜色只用双主题主题 token（var(--gc-*)），不新增颜色字面量、浅色覆盖或 !important；
 * 5. inline / compact 复用同一套圆点尺寸与定位，不出现互相打架的覆盖规则；
 * 6. 吸附、滑动、数字提交的代码保持原样（关键调用与属性仍在）。
 *
 * 用法：node tests/slider-ticks.mjs   （失败退出码 1）
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const INSPECTOR_CSS = 'src/loom/components/inspector.css';
const DECIMAL = 'src/loom/components/fields/DecimalField.tsx';
const TOKENS_CSS = 'src/styles/tokens.css';

const results = [];

function read(rel) {
  return readFileSync(join(root, rel), 'utf8');
}

function check(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, detail: error?.message || String(error) });
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

assert.equal = (actual, expected, message) => {
  if (actual !== expected) throw new Error(`${message}（期望 ${expected}，实际 ${actual}）`);
};

assert.includes = (text, needle, message) => {
  if (!text.includes(needle)) throw new Error(`${message}（缺少 ${JSON.stringify(needle)}）`);
};

/* ── 轻量 CSS 解析：只处理本测试关心的顶层规则与声明块 ───────── */

function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '');
}

/** 取 CSS 里某个选择器后的声明块文本；找不到时返回 null。 */
function cssBlock(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const cleaned = stripComments(css);
  const match = new RegExp(`(^|\\n)\\s*${escaped}\\s*\\{`).exec(cleaned);
  if (!match) return null;
  const start = cleaned.indexOf('{', match.index);
  let depth = 0;
  for (let index = start; index < cleaned.length; index += 1) {
    if (cleaned[index] === '{') depth += 1;
    else if (cleaned[index] === '}') {
      depth -= 1;
      if (depth === 0) return cleaned.slice(start + 1, index);
    }
  }
  return null;
}

function requireBlock(css, selector, file) {
  const block = cssBlock(css, selector);
  assert(block !== null, `${file} 缺少 ${selector} 规则`);
  return block;
}

/** 把声明块拆成「属性 → 最后一个值」的映射。 */
function declarations(block) {
  const map = new Map();
  for (const part of stripComments(block).split(';')) {
    const index = part.indexOf(':');
    if (index < 0) continue;
    const prop = part.slice(0, index).trim().toLowerCase();
    const value = part.slice(index + 1).trim();
    if (prop && value) map.set(prop, value);
  }
  return map;
}

function pxValue(decls, prop, where) {
  const raw = decls.get(prop);
  assert(raw !== undefined, `${where} 缺少 ${prop} 声明`);
  const match = /^(-?\d+(?:\.\d+)?)(px)?$/.exec(raw);
  // CSS 里零位移可以省略单位（top: 0），其余长度必须带 px。
  assert(match && (match[2] === 'px' || Number(match[1]) === 0), `${where} 的 ${prop} 应为纯 px 值，实际为 ${raw}`);
  return Number(match[1]);
}

function numberValue(decls, prop, where) {
  const raw = decls.get(prop);
  assert(raw !== undefined, `${where} 缺少 ${prop} 声明`);
  const match = /^(-?\d+(?:\.\d+)?)$/.exec(raw);
  assert(match, `${where} 的 ${prop} 应为纯数字，实际为 ${raw}`);
  return Number(match[1]);
}

/** 列出顶层选择器（仅用于按关键字筛选 .loom-slider* 规则）。 */
function topLevelSelectors(css) {
  const cleaned = stripComments(css);
  const out = [];
  const re = /(?:^|\n)\s*([^{}@\n][^{}\n]*?)\s*\{/g;
  let match;
  while ((match = re.exec(cleaned))) {
    out.push(match[1].trim().replace(/\s+/g, ' '));
  }
  return out;
}

/* ── 读取被测文件 ─────────────────────────────────────────── */

const inspectorCss = read(INSPECTOR_CSS);
const decimal = read(DECIMAL);
const tokensCss = read(TOKENS_CSS);

const slider = declarations(requireBlock(inspectorCss, '.loom-slider', INSPECTOR_CSS));
const rail = declarations(requireBlock(inspectorCss, '.loom-slider-rail', INSPECTOR_CSS));
const fill = declarations(requireBlock(inspectorCss, '.loom-slider-fill', INSPECTOR_CSS));
const ticks = declarations(requireBlock(inspectorCss, '.loom-slider-ticks', INSPECTOR_CSS));
const tick = declarations(requireBlock(inspectorCss, '.loom-slider-tick', INSPECTOR_CSS));
const input = declarations(requireBlock(inspectorCss, '.loom-slider-input', INSPECTOR_CSS));

const COLOR_LITERAL = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g;

/* ── 1. 刻度位置：仍按定义 ticks 的百分比 ───────────────────── */

check('刻度仍以 tickPercent 的 left 百分比定位（不是像素、不是原生 datalist）', () => {
  assert.includes(decimal, 'className="loom-slider-ticks"', 'DecimalField 缺少圆点容器 .loom-slider-ticks');
  assert.includes(decimal, 'className="loom-slider-tick"', 'DecimalField 缺少圆点 .loom-slider-tick');
  assert.includes(
    decimal,
    'style={{ left: `${Math.max(0, Math.min(100, tickPercent))}%` }}',
    '刻度 left 应继续按 tickPercent 的百分比内联定位',
  );
  assert.includes(
    decimal,
    'const tickPercent = span > 0 ? ((tick - left) / span) * 100 : 0;',
    '刻度百分比应继续按 (tick - left) / (right - left) 计算',
  );
  assert.includes(
    decimal,
    'const ticks = spec.ticks.filter((tick) => Number.isFinite(tick) && tick > left && tick < right);',
    '有效刻度应继续只保留有限且严格位于滑动条区间内的定义 ticks',
  );
  assert.includes(
    decimal,
    'renderTicks.map((tick, index) => {',
    '圆点应遍历 renderTicks 渲染（不改变过滤后的顺序）',
  );
  assert(!/<datalist\b/i.test(decimal), '不应改用原生 datalist 画刻度');
  assert(!/getBoundingClientRect/.test(decimal), '刻度定位不应改成 DOM 测量后的像素定位');
});

/* ── 2. 圆点形状：等宽等高的圆，不再是竖线 ─────────────────── */

check('刻度形状是圆点：等宽等高 + 圆形 + 居中锚点，旧的 2×12 竖线属性已移除', () => {
  assert.equal(tick.get('position'), 'absolute', '.loom-slider-tick 应绝对定位在圆点带内');
  assert.equal(tick.get('top'), '0', '.loom-slider-tick 应贴在圆点带顶部（垂直位置由下方容器决定）');

  const width = pxValue(tick, 'width', '.loom-slider-tick');
  const height = pxValue(tick, 'height', '.loom-slider-tick');
  assert(width === height, `圆点应等宽等高，实际 width=${width}px / height=${height}px（等宽等高才不会是竖线/横条）`);
  assert(width >= 3 && width <= 6, `圆点应是可见的小圆点（3–6px），实际 ${width}px`);

  const radius = tick.get('border-radius');
  assert(radius !== undefined, '.loom-slider-tick 缺少 border-radius（必须为圆形）');
  const isRound =
    radius === '50%' ||
    (radius.endsWith('%') && Number.parseFloat(radius) >= 50) ||
    (radius.endsWith('px') && Number.parseFloat(radius) >= width / 2);
  assert(isRound, `圆点 border-radius 应形成圆形，实际为 ${radius}`);

  const marginLeft = pxValue(tick, 'margin-left', '.loom-slider-tick');
  assert.equal(marginLeft, -width / 2, '圆点应以 margin-left:-半径 让中心对准 left 百分比坐标');

  assert(!tick.has('height') || tick.get('height') !== '12px', '圆点高度不应残留旧的 12px 竖线高度');
  assert(!tick.has('width') || tick.get('width') !== '2px', '圆点宽度不应残留旧的 2px 竖线宽度');
  assert(!tick.has('border-left') && !tick.has('border-right'), '圆点不应通过边框画成竖线');
  assert(!tick.has('background-image'), '圆点不应改用渐变/条纹背景画成竖线');
});

/* ── 3. 下方定位 + 不挤压滑条操作区 ─────────────────────────── */

check('圆点带贴在滑动条下方，且输入区仍是完整的 22px 操作高度', () => {
  assert.equal(slider.get('position'), 'relative', '.loom-slider 应是定位上下文');
  assert.equal(slider.get('align-items'), 'center', '.loom-slider 应保持输入区垂直居中');
  assert.equal(input.get('width'), '100%', '.loom-slider-input 应继续占满整条滑动条宽度');
  assert.equal(input.get('height'), '22px', '滑条操作区高度应保持 22px，不被圆点挤压');

  assert.equal(ticks.get('position'), 'absolute', '.loom-slider-ticks 应绝对定位');
  assert.equal(ticks.get('left'), '0', '圆点带左缘应与轨道左缘对齐（百分比基准）');
  assert.equal(ticks.get('right'), '0', '圆点带右缘应与轨道右缘对齐（百分比基准）');
  assert.equal(ticks.get('bottom'), '0', '圆点带应贴在滑动条容器底部（在轨道/输入区下方）');
  assert(!ticks.has('top'), '.loom-slider-ticks 不应再使用 top 定位到轨道中心');
  assert(!ticks.has('margin-top'), '.loom-slider-ticks 不应再有负 margin-top 把圆点拉回轨道');
  assert.equal(ticks.get('pointer-events'), 'none', '圆点带不接收指针事件，不能挡住滑条拖动');
  assert.equal(numberValue(ticks, 'z-index', '.loom-slider-ticks'), 1, '圆点带层级应低于滑条输入区');
  assert.equal(input.get('position'), 'relative', '输入区应处于同一层叠上下文中');
  assert.equal(numberValue(input, 'z-index', '.loom-slider-input'), 2, '滑条输入区层级应高于圆点带（z-index:2 > 1）');
});

check('几何验证：圆点完全落在 input 操作区下方，与 22px 操作区零重叠', () => {
  const sliderHeight = pxValue(slider, 'height', '.loom-slider');
  const inputHeight = pxValue(input, 'height', '.loom-slider-input');
  const ticksHeight = pxValue(ticks, 'height', '.loom-slider-ticks');
  const dotHeight = pxValue(tick, 'height', '.loom-slider-tick');
  const dotTopInBand = pxValue(tick, 'top', '.loom-slider-tick');

  // .loom-slider 用 align-items:center 且 input 高 22px → input 在容器内居中。
  const inputTop = (sliderHeight - inputHeight) / 2;
  const inputBottom = inputTop + inputHeight;
  // ticks 贴底（bottom:0），圆点在 ticks 内 top:0。
  const ticksTop = sliderHeight - ticksHeight;
  const dotTop = ticksTop + dotTopInBand;
  const dotBottom = dotTop + dotHeight;

  assert(ticksTop >= inputBottom, `圆点带顶边 ${ticksTop}px 不应侵入 input 操作区（其底边 ${inputBottom}px）`);
  assert(dotTop >= inputBottom, `圆点顶边 ${dotTop}px 应在 input 操作区底边 ${inputBottom}px 之下或相切，不能被 input 覆盖`);
  assert(dotBottom <= sliderHeight, `圆点底边 ${dotBottom}px 应在滑动条容器 ${sliderHeight}px 之内，不向下溢出到下一字段`);
  assert(dotBottom <= sliderHeight && ticksTop + ticksHeight <= sliderHeight, '圆点带不应溢出滑动条容器');

  // 轨道/填充/输入区三者中线一致：圆点才是在「滑动条下面」而非飘到另一侧。
  const railTop = rail.get('top');
  const fillTop = fill.get('top');
  assert.equal(railTop, '50%', '轨道应以容器中线定位');
  assert.equal(fillTop, '50%', '填充条应以容器中线定位');
  const railMarginTop = pxValue(rail, 'margin-top', '.loom-slider-rail');
  const railHeight = pxValue(rail, 'height', '.loom-slider-rail');
  const railBottom = sliderHeight * 0.5 + railMarginTop + railHeight;
  const inputCenter = inputTop + inputHeight / 2;
  assert.equal(inputCenter, sliderHeight * 0.5, 'input 中心应与容器中线重合（align-items:center 的几何结果）');
  assert(railBottom <= dotTop, `圆点顶边 ${dotTop}px 应位于轨道底边 ${railBottom}px 之下（两者不相交）`);

  // 滑块 thumb（14px）在轨道中心，圆点也不应被 thumb 的命中/绘制范围遮住。
  const thumbBlock = requireBlock(inspectorCss, '.loom-slider-input::-webkit-slider-thumb', INSPECTOR_CSS);
  const thumb = declarations(thumbBlock);
  const thumbHeight = pxValue(thumb, 'height', '.loom-slider-input::-webkit-slider-thumb');
  const thumbBottom = sliderHeight * 0.5 + thumbHeight / 2;
  assert(dotTop >= thumbBottom, `圆点顶边 ${dotTop}px 应不低于滑块 thumb 底边 ${thumbBottom}px，避免圆点被滑块遮挡`);

  // 尺寸关系：22px 操作区 + 上方 4px + 下方 4px 圆点带 = 30px。
  assert.equal(sliderHeight, inputHeight + (inputTop + (sliderHeight - inputBottom)), '容器高度应恰由操作区高度与上下留白构成');
  assert(sliderHeight - inputBottom >= 4, '圆点带应给操作区下方留出实际空间，而不是贴进 input 内');
});

check('圆点可见：容器不裁剪、不隐藏，层级与指针设置不阻挡交互', () => {
  const hiddenValues = new Set(['none', 'hidden', 'collapse']);
  for (const [selector, decls] of [
    ['.loom-slider', slider],
    ['.loom-slider-ticks', ticks],
    ['.loom-slider-tick', tick],
  ]) {
    assert(!hiddenValues.has(decls.get('display')), `${selector} 不应 display:none`);
    assert(!hiddenValues.has(decls.get('visibility')), `${selector} 不应 visibility:hidden`);
    assert(decls.get('opacity') !== '0', `${selector} 不应对圆点完全透明`);
  }
  assert(!slider.has('overflow'), '.loom-slider 不应设置 overflow:hidden（否则靠近两端的圆点会被裁掉一半）');
  assert(!ticks.has('overflow'), '.loom-slider-ticks 不应裁剪圆点');
  assert(!highlightOpacity(tick), '圆点自身不应以很低透明度渲染导致不可见');
});

function highlightOpacity(decls) {
  const raw = decls.get('opacity');
  return raw !== undefined && Number.parseFloat(raw) <= 0.1;
}

/* ── 4. 主题 token / 颜色字面量 / 字号 ───────────────────────── */

check('主题：圆点颜色走双主题 var(--gc-*) token，无颜色字面量、浅色覆盖或 !important', () => {
  const background = tick.get('background') ?? tick.get('background-color');
  assert(background !== undefined, '.loom-slider-tick 缺少背景声明');
  const tokenMatch = /^var\((--gc-[a-z0-9-]+)\)$/.exec(background);
  assert(tokenMatch, `.loom-slider-tick 的背景必须直接引用主题 token，实际为 ${background}`);
  const tokenName = tokenMatch[1];

  const tokensRoot = requireBlock(tokensCss, ':root', TOKENS_CSS);
  const tokensLight = requireBlock(tokensCss, ":root[data-theme='light']", TOKENS_CSS);
  const darkDef = new RegExp(`${tokenName}\\s*:\\s*([^;]+);`).exec(stripComments(tokensRoot));
  const lightDef = new RegExp(`${tokenName}\\s*:\\s*([^;]+);`).exec(stripComments(tokensLight));
  assert(darkDef, `tokens.css 的 :root 未定义 ${tokenName}`);
  assert(lightDef, `tokens.css 的浅色主题未定义 ${tokenName}（需要双主题 token）`);
  assert(
    darkDef[1].trim() !== lightDef[1].trim(),
    `${tokenName} 应在深浅主题下取不同值，圆点才能自动适配主题`,
  );

  for (const [selector, block] of [
    ['.loom-slider', requireBlock(inspectorCss, '.loom-slider', INSPECTOR_CSS)],
    ['.loom-slider-ticks', requireBlock(inspectorCss, '.loom-slider-ticks', INSPECTOR_CSS)],
    ['.loom-slider-tick', requireBlock(inspectorCss, '.loom-slider-tick', INSPECTOR_CSS)],
  ]) {
    const colorHits = stripComments(block).match(COLOR_LITERAL) ?? [];
    assert.equal(colorHits.length, 0, `${selector} 不应引入颜色字面量，实际出现：${colorHits.join(', ')}`);
    assert(!/!important/.test(block), `${selector} 不应使用 !important`);
  }

  assert.equal(
    cssBlock(inspectorCss, "html[data-theme='light'] .loom-slider-tick"),
    null,
    '圆点已用双主题 token，不应再单独保留浅色主题的 .loom-slider-tick 覆盖规则',
  );
});

check('四字号约束：滑动条相关规则不声明任何字号，也不使用 font 简写', () => {
  const sliderSelectors = topLevelSelectors(inspectorCss).filter((selector) => selector.includes('loom-slider'));
  assert(sliderSelectors.length >= 8, `只找到 ${sliderSelectors.length} 条 .loom-slider* 规则，CSS 可能未扫描完整`);
  for (const selector of sliderSelectors) {
    const block = requireBlock(inspectorCss, selector, INSPECTOR_CSS);
    assert(!/(^|;)\s*font(\s*:|-size\s*:|-family\s*:|-weight\s*:)/i.test(stripComments(block)), `${selector} 不应新增字号/字体声明`);
    assert(!/\bfont-size\s*:/i.test(stripComments(block)), `${selector} 不应出现 font-size`);
  }
  assert(!/\bfont-size\s*:/i.test(decimal), 'DecimalField.tsx 不应出现内联 font-size');
});

/* ── 5. inline / compact 兼容 ──────────────────────────────── */

check('inline：滑条与 30px 数字输入同行等高，滑条仍可收缩且不覆盖圆点规则', () => {
  const inlineSlider = declarations(
    requireBlock(inspectorCss, '.loom-decimal.is-inline .loom-slider', INSPECTOR_CSS),
  );
  assert.equal(inlineSlider.get('flex'), '1 1 auto', 'inline 滑条应以 flex:1 1 auto 占据剩余宽度');
  assert.equal(inlineSlider.get('min-width'), '0', 'inline 滑条应允许在窄控件列中收缩');
  for (const prop of ['height', 'min-height', 'max-height', 'width', 'min-width', 'position', 'display', 'overflow', 'padding', 'margin']) {
    if (prop === 'min-width') continue;
    assert(!inlineSlider.has(prop), `inline 滑条不应覆盖 .loom-slider 的 ${prop}（圆点定位与高度必须沿用同一套规则）`);
  }

  const inlineRow = declarations(
    requireBlock(inspectorCss, '.loom-decimal.is-inline .loom-decimal-row', INSPECTOR_CSS),
  );
  assert.equal(inlineRow.get('display'), 'flex', 'inline 行应保持 flex 排布');
  assert.equal(inlineRow.get('align-items'), 'center', 'inline 行应垂直居中滑条与数字输入');

  const inlineNumber = declarations(
    requireBlock(inspectorCss, '.loom-decimal.is-inline .loom-decimal-number', INSPECTOR_CSS),
  );
  const numberHeight = pxValue(inlineNumber, 'height', '.loom-decimal.is-inline .loom-decimal-number');
  const sliderHeight = pxValue(slider, 'height', '.loom-slider');
  assert.equal(numberHeight, sliderHeight, 'inline 数字输入与滑条容器应同高，同行中心线才对得上');
  assert.equal(numberHeight, 30, 'inline 数字输入应保持 30px 高');
});

check('compact：不出现把圆点改窄/隐藏/改走位的覆盖规则，inline 与 compact 复用同一 sliderNode', () => {
  const sliderSelectors = topLevelSelectors(inspectorCss).filter((selector) => selector.includes('loom-slider'));
  const tickSelectors = sliderSelectors.filter((selector) => /\.loom-slider-tick\b/.test(selector));
  const ticksSelectors = sliderSelectors.filter((selector) => /\.loom-slider-ticks\b/.test(selector));

  assert.equal(
    tickSelectors.join(' | '),
    '.loom-slider-tick',
    `圆点样式应只由基础 .loom-slider-tick 规则控制（双主题 token 自适应）；实际选择器：${tickSelectors.join(' / ')}`,
  );
  assert.equal(
    ticksSelectors.join(' | '),
    '.loom-slider-ticks',
    `圆点带定位应只由基础 .loom-slider-ticks 规则控制；实际选择器：${ticksSelectors.join(' / ')}`,
  );
  for (const selector of sliderSelectors) {
    // 唯一允许的 inline 覆盖是 .loom-decimal.is-inline .loom-slider 的 flex 布局；
    // 其它 inline / compact 规则都会改变圆点或操作区的共用几何，一律拦截。
    if (selector === '.loom-decimal.is-inline .loom-slider') continue;
    assert(
      !/is-compact/.test(selector) && !/is-inline/.test(selector),
      `inline / compact 不应单独覆盖滑条基础几何：发现 ${selector}`,
    );
  }

  // 滑条宽度必须随容器自适应（inline 的剩余宽度 / compact 的窄行宽），不能锁死圆点百分比基准。
  assert(!slider.has('width'), '.loom-slider 不应写死宽度，圆点百分比必须随 inline/compact 容器自适应');
  assert(!ticks.has('width'), '.loom-slider-ticks 不应写死宽度，应通过 left/right:0 跟随滑条宽度');
  assert.equal(ticks.get('left'), '0', '圆点百分比基准左缘应贴齐滑条');
  assert.equal(ticks.get('right'), '0', '圆点百分比基准右缘应贴齐滑条');

  // TSX：inline 与纵向（含 compact 数组行）都走同一个 sliderNode，并且 compact 类在两个分支都正确拼接。
  const sliderNodeUses = decimal.match(/\{sliderNode\}/g) ?? [];
  assert.equal(sliderNodeUses.length, 2, `sliderNode 应在 inline 与纵向两个分支各复用一次，实际 ${sliderNodeUses.length} 次`);
  assert.equal(
    (decimal.match(/const sliderNode = \(/g) ?? []).length,
    1,
    'sliderNode 只应定义一次，两种布局共用同一套圆点 DOM',
  );
  assert.includes(decimal, "if (inline) {", '应保留 inline 分支');
  assert.includes(decimal, "className={`loom-decimal is-inline ${compact ? 'is-compact' : ''}`}", 'inline + compact 组合类应保留');
  assert.includes(decimal, "className={`loom-decimal ${compact ? 'is-compact' : ''}`}", '纵向 + compact 组合类应保留');
  assert.equal((decimal.match(/compact \? 'is-compact' : ''/g) ?? []).length, 2, 'inline 与纵向分支都应输出 is-compact');
});

/* ── 6. 交互逻辑未改变 ─────────────────────────────────────── */

check('吸附 / 滑动 / 数字提交逻辑保持原样（关键调用仍在且未加旁的提交路径）', () => {
  assert.includes(decimal, 'if (disabled) return;', '禁用态应继续阻止滑动提交');
  assert.includes(decimal, 'let next = roundTo(raw, 3);', '滑动值应继续先 roundTo(raw, 3)');
  assert.equal((decimal.match(/if \(spec\.snapToTicks\) \{/g) ?? []).length, 1, '应只在 commitSlider 中依据 snapToTicks 吸附');
  assert.equal(
    (decimal.match(/snapDecimalValueToTicks\(raw, ticks, \{ sliderLeft: left, sliderRight: right \}\)/g) ?? []).length,
    1,
    '吸附应仍调用原 snapDecimalValueToTicks，并传入与圆点同一组 ticks / sliderLeft / sliderRight',
  );
  assert.includes(decimal, 'if (snapped !== null) next = snapped;', '死区内吸附结果应继续覆盖 next');
  assert.includes(decimal, 'next = clampNumber(next, spec.min, spec.max);', '吸附后应继续按 min/max 夹取');
  assert.includes(decimal, 'if (next === value) return;', '相同值应继续不提交');
  assert.includes(decimal, 'const result = onCommit(next);', '滑动结果应继续通过 onCommit 提交');
  assert.includes(decimal, 'if (feedback.apply(result)) {', '提交失败反馈路径应保留');

  // 原生 range 输入属性与绑定保持不变。
  assert.includes(decimal, 'className="loom-slider-input"', '滑条输入区类名应保留');
  assert.includes(decimal, 'type="range"', '滑条应仍是原生 range input');
  assert.includes(decimal, 'min={left}', '滑条下界应仍为 sliderLeft');
  assert.includes(decimal, 'max={right}', '滑条上界应仍为 sliderRight');
  assert.includes(decimal, 'step="any"', '滑条步进应仍为 any');
  assert.includes(decimal, 'value={sliderValue}', '滑条值应仍为 clamp 后的 sliderValue');
  assert.includes(decimal, 'onChange={(event) => commitSlider(Number(event.target.value))}', '滑条 onChange 应仍只调用 commitSlider');
  assert.equal((decimal.match(/onChange=/g) ?? []).length, 2, '仅滑条与数字框各有一个 onChange，未新增其它提交入口');

  // 数字输入提交路径不经过 ticks / snap。
  const commitNumberStart = decimal.indexOf('const commitNumber = (raw: string): boolean => {');
  const commitNumberEnd = decimal.indexOf('\n  };', commitNumberStart);
  const commitNumberBody = decimal.slice(commitNumberStart, commitNumberEnd);
  assert(commitNumberStart >= 0 && commitNumberEnd > commitNumberStart, 'DecimalField 缺少 commitNumber 函数');
  assert(!/snap|ticks|commitSlider/.test(commitNumberBody), 'commitNumber 不应受刻度吸附或滑条影响');
  assert.includes(commitNumberBody, 'onCommit(numeric)', '数字应在 commitNumber 内直接提交');
  assert.includes(decimal, 'onBlur={() => commitNumber(draft)}', '数字框失焦应继续提交');
  assert.includes(decimal, 'commitNumber(draft);', 'Enter 应继续提交数字输入');
  assert.includes(decimal, "if (event.key === 'Escape') {", 'Escape 撤销路径应保留');
});

/* ── 7. 纯 tick 位置 / 圆点几何测试 ─────────────────────────── */

/** 与 DecimalField 同式的百分比计算（用于验证位置规则本身）。 */
function tickPercent(tickValue, left, right) {
  const span = right - left;
  return span > 0 ? ((tickValue - left) / span) * 100 : 0;
}

/** 与 DecimalField 的 renderTicks 过滤同式，返回最终圆点的百分比列表。 */
function renderedTickPercents(values, left, right) {
  const kept = [];
  for (const tickValue of [...values].sort((a, b) => a - b)) {
    const percent = tickPercent(tickValue, left, right);
    const previous = kept[kept.length - 1];
    if (previous !== undefined) {
      const previousPercent = tickPercent(previous, left, right);
      if (percent - previousPercent < 1.8) continue;
    }
    kept.push(tickValue);
  }
  return kept.map((tickValue) => tickPercent(tickValue, left, right));
}

check('纯 tick 位置：百分比按区间换算，过近刻度仍按 < 1.8% 过滤（不改配置与吸附）', () => {
  assert.includes(
    decimal,
    'if (tickPercent - previousPercent < 1.8) continue;',
    '源码应仍以 1.8% 百分比间距过滤圆点',
  );
  assert.includes(decimal, 'renderTicks.push(tick);', '源码应仍把通过过滤的刻度推入 renderTicks');

  const cases = [
    // [定义 ticks, sliderLeft, sliderRight, 期望保留的百分比]
    [[5, 10, 15], 0, 20, [25, 50, 75]],
    [[15, 5, 10], 0, 20, [25, 50, 75]], // 未排序输入必须按值排序后映射
    [[15, 45, 75, 105], 0, 120, [12.5, 37.5, 62.5, 87.5]],
    [[-5, 0, 5], -10, 10, [25, 50, 75]],
    [[20, 0, -10, 1, 10, Number.NaN], 0, 20, [5, 50]], // 区间外 / 非有限值被过滤，区间内的 1 与 10 相距足够仍保留
  ];
  // 接近的刻度（<1.8%）只保留先到的那个，不改吸附用的原 ticks。
  cases.push([[10, 10.2, 15], 0, 20, [50, 75]]);
  cases.push([[10, 10, 15], 0, 20, [50, 75]]);
  cases.push([[0, 20], 0, 20, []]); // 开区间：端点上的定义不算刻度

  for (const [values, left, right, expected] of cases) {
    const actual = renderedTickPercents(
      values.filter((v) => Number.isFinite(v) && v > left && v < right),
      left,
      right,
    );
    assert.equal(JSON.stringify(actual), JSON.stringify(expected), `ticks=${JSON.stringify(values)} 区间 [${left}, ${right}] 的圆点百分比不对`);
  }
});

check('纯几何：圆点在任意滑条宽度下中心对齐百分比点，且始终位于操作区下方', () => {
  const dotWidth = pxValue(tick, 'width', '.loom-slider-tick');
  const marginLeft = pxValue(tick, 'margin-left', '.loom-slider-tick');
  const dotTopInBand = pxValue(tick, 'top', '.loom-slider-tick');
  const sliderHeight = pxValue(slider, 'height', '.loom-slider');
  const inputHeight = pxValue(input, 'height', '.loom-slider-input');
  const ticksHeight = pxValue(ticks, 'height', '.loom-slider-ticks');

  const inputBottom = (sliderHeight - inputHeight) / 2 + inputHeight;
  const dotTop = sliderHeight - ticksHeight + dotTopInBand;

  // 206px ≈ inline 控件列；134px ≈ inline 最窄；316px ≈ 纵向满宽；80px ≈ compact 窄行。
  const widths = [80, 134, 206, 316];
  const percents = [12.5, 25, 37.5, 50, 62.5, 75, 87.5];
  for (const sliderWidth of widths) {
    for (const percent of percents) {
      const centerX = (percent / 100) * sliderWidth;
      const dotLeft = centerX + marginLeft;
      const computedCenter = dotLeft + dotWidth / 2;
      assert(
        Math.abs(computedCenter - centerX) < 1e-9,
        `宽度 ${sliderWidth}px 的 ${percent}% 处圆点中心应落在 ${centerX}px，实际 ${computedCenter}px`,
      );
      assert(
        dotLeft >= 0 && dotLeft + dotWidth <= sliderWidth,
        `宽度 ${sliderWidth}px 的 ${percent}% 处圆点应完全留在滑条宽度内`,
      );
      assert(dotTop >= inputBottom, `宽度 ${sliderWidth}px 下圆点顶边 ${dotTop}px 应在操作区底边 ${inputBottom}px 之下`);
    }
  }

  // 同一条垂直位置与容器宽度无关：百分比只影响水平位置，圆点不会浮到轨道中心。
  assert(dotTop > sliderHeight / 2, `圆点顶边 ${dotTop}px 应低于滑动条中线 ${sliderHeight / 2}px`);
});

/* ── 汇总 ─────────────────────────────────────────────────── */

console.log('\n小数滑动条刻度圆点静态守卫：\n');
for (const result of results) {
  console.log(`  ${result.ok ? '✓' : '✗'} ${result.name}`);
  if (!result.ok) console.log(`    ${result.detail}`);
}
const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length} 通过 / ${failed.length} 失败 / 共 ${results.length}\n`);
if (failed.length > 0) process.exitCode = 1;
