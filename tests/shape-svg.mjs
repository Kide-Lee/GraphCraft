#!/usr/bin/env node
/**
 * 形状 SVG 源码 · 纯模块回归（生成 / 几何 / 根样式读写 / DOMPurify 净化）。
 *
 * 不启动 Electron：用 jiti 加载 src/loom/shapeSvg.ts。
 * 前半段不配置 DOM，验证模块顶层安全、生成与读写函数无需 DOM、净化在无 DOM 时明确抛错；
 * 后半段配置 jsdom 的 window / document 后验证净化白名单与攻击面。
 *
 * 用法：node tests/shape-svg.mjs   （失败退出码 1）
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { createJiti } from 'jiti';
import { JSDOM } from 'jsdom';

const results = [];

function check(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, detail: error?.stack || String(error) });
    console.error(`  ✗ ${name}\n      ${error?.message || String(error)}`);
  }
}

const jiti = createJiti(import.meta.url);
const shapeSvg = await jiti.import('../src/loom/shapeSvg.ts');
const geometry = await jiti.import('../src/loom/geometry.ts');

const {
  SHAPE_GEOMETRY,
  SHAPE_SVG_MAX_LENGTH,
  SHAPE_SVG_NAMESPACE,
  SHAPE_SVG_VIEWBOX,
  buildShapeSvg,
  restyleShapeSvg,
  readShapeSvgStyle,
  sanitizeShapeSvg,
} = shapeSvg;
const {
  SHAPE_KINDS,
  DEFAULT_SHAPE_FILL,
  DEFAULT_SHAPE_STROKE,
  DEFAULT_SHAPE_STROKE_WIDTH,
} = geometry;

const EXPECTED_GEOMETRY = {
  rectangle: { tag: 'rect', x: 2, y: 2, width: 96, height: 96 },
  'rounded-rectangle': { tag: 'rect', x: 2, y: 2, width: 96, height: 96, rx: 14, ry: 14 },
  ellipse: { tag: 'ellipse', cx: 50, cy: 50, rx: 48, ry: 48 },
  diamond: { tag: 'polygon', points: '50,2 98,50 50,98 2,50' },
  triangle: { tag: 'polygon', points: '50,3 96.5,96 3.5,96' },
  hexagon: { tag: 'polygon', points: '25,3 75,3 98,50 25,97 2,50' },
  star: {
    tag: 'polygon',
    points:
      '50,2.5 61.17,34.63 95.18,35.32 68.07,55.87 77.92,88.43 50,69 22.08,88.43 31.93,55.87 4.82,35.32 38.83,34.63',
  },
  arrow: { tag: 'polygon', points: '2,32 60,32 60,6 98,50 60,94 60,68 2,68' },
};

const ROOT_OPEN_DEFAULT =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" preserveAspectRatio="none" fill="#4a90d9" stroke="#1f2d3d" stroke-width="2">';

/** 取根标签与几何元素行（buildShapeSvg 固定输出结构：根行 / 缩进的图元行 / 结束标签行）。 */
function geometryLine(svg) {
  return svg.split('\n')[1].trim();
}

/* ── 1) 无 DOM 环境：模块顶层安全；生成 / 读写无需 DOM；净化必须抛错 ── */

check('无 DOM 时加载模块不崩溃，导出 API 齐全', () => {
  assert.equal(typeof buildShapeSvg, 'function');
  assert.equal(typeof restyleShapeSvg, 'function');
  assert.equal(typeof readShapeSvgStyle, 'function');
  assert.equal(typeof sanitizeShapeSvg, 'function');
  assert.equal(typeof SHAPE_SVG_MAX_LENGTH, 'number');
  assert.ok(SHAPE_SVG_MAX_LENGTH >= 4000, '上限应足够容纳合法的自定义 SVG 源码');
  assert.equal(SHAPE_SVG_VIEWBOX, '0 0 100 100');
  assert.equal(SHAPE_SVG_NAMESPACE, 'http://www.w3.org/2000/svg');
  assert.equal(SHAPE_KINDS.length, 8);
});

check('依赖图：shapeSvgCore.ts 不引入 dompurify / barrel；document.ts 纯函数经 shapeSvgCore 引入', () => {
  const corePath = fileURLToPath(new URL('../src/loom/shapeSvgCore.ts', import.meta.url));
  const documentPath = fileURLToPath(new URL('../src/loom/document.ts', import.meta.url));
  // 去掉注释与字符串之外的噪声后再检查 import：core 的文档注释会提到 dompurify，不能误判。
  const stripComments = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const coreCode = stripComments(readFileSync(corePath, 'utf8'));
  assert.ok(!/from\s+['"]dompurify['"]/.test(coreCode), 'core 不得 import dompurify（会把 DOM 净化库拖进 CLI 产物）');
  assert.ok(!/\brequire\(\s*['"]dompurify['"]\s*\)/.test(coreCode), 'core 不得 require dompurify');
  assert.ok(!/from\s+['"]\.\/shapeSvg['"]/.test(coreCode), 'core 不得反向依赖门面 barrel（避免循环与 DOM 依赖回流）');
  assert.ok(!/from\s+['"][^'"]*\/shapeSvg['"]/.test(coreCode), 'core 不得依赖任何 shapeSvg barrel');
  assert.match(coreCode, /from\s+['"]\.\/geometry['"]/, 'core 只应依赖 geometry / types 等纯模块');

  const documentCode = stripComments(readFileSync(documentPath, 'utf8'));
  assert.match(documentCode, /from\s+['"]\.\/shapeSvgCore['"]/, 'document.ts 应从纯核心 shapeSvgCore 导入');
  assert.ok(!/from\s+['"]\.\/shapeSvg['"]/.test(documentCode), 'document.ts 不得经由 shapeSvg 门面引入 dompurify');
});

check('无 DOM 时 buildShapeSvg / restyle / read 正常，不需 DOM', () => {
  const svg = buildShapeSvg('diamond', '#4a90d9', '#1f2d3d', 2);
  assert.ok(svg.startsWith(ROOT_OPEN_DEFAULT));
  assert.deepEqual(readShapeSvgStyle(svg), { fill: '#4a90d9', stroke: '#1f2d3d', strokeWidth: 2 });
  const restyled = restyleShapeSvg(svg, { fill: '#ff0000', strokeWidth: 5 });
  assert.deepEqual(readShapeSvgStyle(restyled), { fill: '#ff0000', stroke: '#1f2d3d', strokeWidth: 5 });
});

check('无 DOM 时 sanitizeShapeSvg 对有内容的输入明确抛错（不返回未净化内容）', () => {
  assert.throws(() => sanitizeShapeSvg('<svg viewBox="0 0 10 10"><rect/></svg>'), /DOM/);
  assert.throws(() => sanitizeShapeSvg('<svg><script>alert(1)</script></svg>'), /DOM/);
  // 空串 / 非字符串不需要净化，安全返回 ''
  assert.equal(sanitizeShapeSvg(''), '');
  assert.equal(sanitizeShapeSvg('   '), '');
  assert.equal(sanitizeShapeSvg(null), '');
});

check('SHAPE_GEOMETRY：8 种预设几何与旧 ShapeGlyph 逐项一致', () => {
  assert.deepEqual(Object.keys(SHAPE_GEOMETRY).sort(), [...SHAPE_KINDS].sort());
  for (const kind of SHAPE_KINDS) {
    assert.deepEqual(SHAPE_GEOMETRY[kind], EXPECTED_GEOMETRY[kind], `几何 ${kind} 不一致`);
  }
});

/* ── 2) buildShapeSvg：根属性 / 几何元素 / 颜色位置 / 确定性 ── */

check('buildShapeSvg：8 种形状输出合法根标签、viewBox、preserveAspectRatio 与结束标签', () => {
  for (const kind of SHAPE_KINDS) {
    const svg = buildShapeSvg(kind, DEFAULT_SHAPE_FILL, DEFAULT_SHAPE_STROKE, DEFAULT_SHAPE_STROKE_WIDTH);
    assert.ok(svg.startsWith(ROOT_OPEN_DEFAULT), `${kind} 根标签默认属性不符：${svg.slice(0, 180)}`);
    assert.ok(svg.endsWith('</svg>'), `${kind} 应以 </svg> 结尾`);
    assert.ok(svg.includes('xmlns="http://www.w3.org/2000/svg"'), `${kind} 缺 xmlns`);
    assert.ok(svg.includes('preserveAspectRatio="none"'), `${kind} 缺 preserveAspectRatio`);
    assert.equal(svg.split('<svg').length - 1, 1, `${kind} 应只有一个 svg 根`);
    assert.equal(svg.split('</svg>').length - 1, 1);
    assert.ok(!svg.includes('undefined'), `${kind} 不应出现 undefined`);
    assert.ok(!svg.includes('NaN'), `${kind} 不应出现 NaN`);
  }
});

check('buildShapeSvg：几何元素与共享几何一致，带 non-scaling-stroke 与 stroke-linejoin', () => {
  for (const kind of SHAPE_KINDS) {
    const svg = buildShapeSvg(kind, '#4a90d9', '#1f2d3d', 2);
    const line = geometryLine(svg);
    const geometry = SHAPE_GEOMETRY[kind];
    assert.ok(line.startsWith(`<${geometry.tag} `), `${kind} 图元标签应为 ${geometry.tag}：${line}`);
    assert.ok(line.endsWith(' />'), `${kind} 图元应自闭合`);
    if (geometry.tag === 'rect') {
      assert.ok(line.includes(`x="${geometry.x}"`));
      assert.ok(line.includes(`y="${geometry.y}"`));
      assert.ok(line.includes(`width="${geometry.width}"`));
      assert.ok(line.includes(`height="${geometry.height}"`));
      if (geometry.rx !== undefined) assert.ok(line.includes(`rx="${geometry.rx}"`));
      if (geometry.ry !== undefined) assert.ok(line.includes(`ry="${geometry.ry}"`));
      if (geometry.rx === undefined) assert.ok(!line.includes(' rx='), '直角矩形不应写 rx');
    } else if (geometry.tag === 'ellipse') {
      assert.ok(line.includes(`cx="${geometry.cx}"`));
      assert.ok(line.includes(`cy="${geometry.cy}"`));
      assert.ok(line.includes(`rx="${geometry.rx}"`));
      assert.ok(line.includes(`ry="${geometry.ry}"`));
    } else {
      assert.ok(line.includes(`points="${geometry.points}"`), `${kind} points 不符：${line}`);
    }
    assert.ok(line.includes('vector-effect="non-scaling-stroke"'), `${kind} 缺 non-scaling-stroke`);
    assert.ok(line.includes('stroke-linejoin="round"'), `${kind} 缺 stroke-linejoin`);
  }
});

check('buildShapeSvg：颜色只在根 svg 上，几何元素不写死颜色', () => {
  for (const kind of SHAPE_KINDS) {
    for (const [fill, stroke] of [
      ['#4a90d9', '#1f2d3d'],
      ['#abc', '#11223344'],
      ['#FFEE00', '#102030'],
    ]) {
      const svg = buildShapeSvg(kind, fill, stroke, 3);
      const line = geometryLine(svg);
      assert.ok(!/\s(fill|stroke|stroke-width)=/.test(line), `${kind} 图元不应带 fill/stroke/stroke-width：${line}`);
      assert.ok(!line.includes('#'), `${kind} 图元不应出现颜色值：${line}`);
      assert.ok(!/rgb\(|hsl\(|currentColor/i.test(line));
      // 子元素以外只有根标签出现颜色值
      const withoutRoot = svg.replace(/^<svg[^>]*>/, '');
      assert.ok(!withoutRoot.includes(fill), '填充色只应出现在根上');
      assert.ok(!withoutRoot.includes(stroke), '边框色只应出现在根上');
      assert.ok(svg.startsWith(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" preserveAspectRatio="none" fill="${fill}" stroke="${stroke}" stroke-width="3">`));
    }
  }
});

check('buildShapeSvg：调用结果确定性（同参数两次输出完全相同）', () => {
  for (const kind of SHAPE_KINDS) {
    const a = buildShapeSvg(kind, '#abc', '#123456', 4.5);
    const b = buildShapeSvg(kind, '#abc', '#123456', 4.5);
    assert.equal(a, b);
    assert.ok(!a.includes('NaN'));
  }
});

check('buildShapeSvg：颜色校验、去空白与默认值回退；大小写保留', () => {
  assert.ok(buildShapeSvg('rectangle', 'red', '#1f2d3d', 2).includes(`fill="${DEFAULT_SHAPE_FILL}"`));
  assert.ok(buildShapeSvg('rectangle', '#12', '#1f2d3d', 2).includes(`fill="${DEFAULT_SHAPE_FILL}"`));
  assert.ok(buildShapeSvg('rectangle', 'rgb(1,2,3)', '#1f2d3d', 2).includes(`fill="${DEFAULT_SHAPE_FILL}"`));
  assert.ok(buildShapeSvg('rectangle', 123, '#1f2d3d', 2).includes(`fill="${DEFAULT_SHAPE_FILL}"`));
  assert.ok(buildShapeSvg('rectangle', '#4a90d9', 'transparent', 2).includes(`stroke="${DEFAULT_SHAPE_STROKE}"`));
  assert.ok(buildShapeSvg('rectangle', '#4a90d9', '#GGGGGG', 2).includes(`stroke="${DEFAULT_SHAPE_STROKE}"`));
  const trimmed = buildShapeSvg('rectangle', '  #aBc  ', ' #AABBCCDD ', 2);
  assert.ok(trimmed.includes('fill="#aBc"'));
  assert.ok(trimmed.includes('stroke="#AABBCCDD"'));
});

check('buildShapeSvg：strokeWidth 0 / 负数 / 越界 / 非有限数的处理', () => {
  const zero = buildShapeSvg('rectangle', '#abc', '#112233', 0);
  assert.ok(zero.includes(`fill="#abc" stroke="none" stroke-width="0">`), '0 粗细应写 stroke="none" 与 stroke-width="0"');
  assert.equal(geometryLine(zero).includes('stroke'), true, '图元仍有 stroke-linejoin 等通用属性');

  const negative = buildShapeSvg('rectangle', '#abc', '#112233', -5);
  assert.ok(negative.includes('stroke="none" stroke-width="0">'));
  assert.deepEqual(readShapeSvgStyle(negative), { fill: '#abc', strokeWidth: 0 }, '颜色字段不在源码里体现');

  assert.ok(buildShapeSvg('rectangle', '#abc', '#112233', 999).includes('stroke-width="40">'));
  assert.ok(buildShapeSvg('rectangle', '#abc', '#112233', 2.5).includes('stroke-width="2.5">'));
  assert.ok(buildShapeSvg('rectangle', '#abc', '#112233', Number.NaN).includes(`stroke-width="${DEFAULT_SHAPE_STROKE_WIDTH}">`));
  assert.ok(buildShapeSvg('rectangle', '#abc', '#112233', Number.POSITIVE_INFINITY).includes(`stroke-width="${DEFAULT_SHAPE_STROKE_WIDTH}">`));

  const invalidFill = buildShapeSvg('rectangle', 'red', '#112233', 3);
  assert.ok(invalidFill.includes(`fill="${DEFAULT_SHAPE_FILL}" stroke="#112233" stroke-width="3">`));
});

check('buildShapeSvg：运行时未知形状种类回退 rectangle', () => {
  const svg = buildShapeSvg('blob', '#abc', '#112233', 2);
  assert.ok(svg.includes('<rect x="2" y="2" width="96" height="96"'));
});

/* ── 3) readShapeSvgStyle ─────────────────────────────────── */

check('readShapeSvgStyle：build 输出往返（含小数粗细、大小写与零粗细）', () => {
  const svg = buildShapeSvg('hexagon', ' #AbC ', '#11223344 ', 7.5);
  assert.deepEqual(readShapeSvgStyle(svg), { fill: '#AbC', stroke: '#11223344', strokeWidth: 7.5 });
  const zero = buildShapeSvg('hexagon', '#AbC', '#11223344', 0);
  assert.deepEqual(readShapeSvgStyle(zero), { fill: '#AbC', strokeWidth: 0 });
  const maxed = buildShapeSvg('hexagon', '#AbC', '#11223344', 40);
  assert.deepEqual(readShapeSvgStyle(maxed), { fill: '#AbC', stroke: '#11223344', strokeWidth: 40 });
});

check('readShapeSvgStyle：单引号 / 无引号 / 等号空白 / 大小写属性名健壮解析', () => {
  const single = `<svg fill='#abc' stroke='#112233' stroke-width='12'><rect x="1" y="1" /></svg>`;
  assert.deepEqual(readShapeSvgStyle(single), { fill: '#abc', stroke: '#112233', strokeWidth: 12 });
  const unquoted = `<svg fill=#abc stroke=#112233 stroke-width=4.5><path d="M0 0" /></svg>`;
  assert.deepEqual(readShapeSvgStyle(unquoted), { fill: '#abc', stroke: '#112233', strokeWidth: 4.5 });
  const spaced = `<svg fill = "#aabbcc" stroke = '#AABBCC' stroke-width = "  8  " viewBox="0 0 10 10"><g /></svg>`;
  assert.deepEqual(readShapeSvgStyle(spaced), { fill: '#aabbcc', stroke: '#AABBCC', strokeWidth: 8 });
  const upperAttrs = `<svg FILL="#abc" Stroke="#112233" STROKE-WIDTH="5"><rect /></svg>`;
  assert.deepEqual(readShapeSvgStyle(upperAttrs), { fill: '#abc', stroke: '#112233', strokeWidth: 5 });
  // 只读取根标签，不读取子元素上的同名属性
  const nested = `<svg><g fill="#ff0000" stroke="#00ff00" stroke-width="9"><rect fill="#000" /></g></svg>`;
  assert.deepEqual(readShapeSvgStyle(nested), {});
});

check('readShapeSvgStyle：拒绝非法颜色 / 非有限粗细，粗细 clamp，缺失字段不返回', () => {
  assert.deepEqual(readShapeSvgStyle('<svg fill="red" stroke="none" stroke-width="abc"><rect /></svg>'), {});
  assert.deepEqual(readShapeSvgStyle('<svg fill="url(#g)" stroke="#12" stroke-width=""><rect /></svg>'), {});
  assert.deepEqual(readShapeSvgStyle('<svg fill="#1234567" stroke="#12345"><rect /></svg>'), {});
  assert.deepEqual(readShapeSvgStyle('<svg stroke-width="NaN"><rect /></svg>'), {});
  assert.deepEqual(readShapeSvgStyle('<svg stroke-width="Infinity"><rect /></svg>'), {});
  assert.deepEqual(readShapeSvgStyle('<svg stroke-width="999"><rect /></svg>'), { strokeWidth: 40 });
  assert.deepEqual(readShapeSvgStyle('<svg stroke-width="-8"><rect /></svg>'), { strokeWidth: 0 });
  assert.deepEqual(readShapeSvgStyle('<svg fill="# abc"><rect /></svg>'), {}, '颜色中间不允许空白');
  assert.deepEqual(readShapeSvgStyle('<svg fill="#abc"><rect /></svg>'), { fill: '#abc' });
  // 重复属性：第一个生效（与 HTML 解析一致）
  assert.deepEqual(readShapeSvgStyle('<svg fill="#111111" fill="#222222"><rect /></svg>'), { fill: '#111111' });
});

check('readShapeSvgStyle：带 XML 声明 / 注释前导也能找到根标签；无根标签 / 非字符串安全', () => {
  const withProlog = `<?xml version="1.0" encoding="UTF-8"?>\n<!-- 注释 -->\n<svg fill="#abc" stroke-width="3"><rect /></svg>`;
  assert.deepEqual(readShapeSvgStyle(withProlog), { fill: '#abc', strokeWidth: 3 });
  assert.deepEqual(readShapeSvgStyle('<g fill="#abc"><rect /></g>'), {});
  assert.deepEqual(readShapeSvgStyle('<svgfoo fill="#abc">'), {});
  assert.deepEqual(readShapeSvgStyle(''), {});
  assert.deepEqual(readShapeSvgStyle(null), {});
  assert.deepEqual(readShapeSvgStyle(undefined), {});
  assert.deepEqual(readShapeSvgStyle(12345), {});
  assert.deepEqual(readShapeSvgStyle('<svg fill="#abc"'), {}, '未闭合的起始标签找不到');
});

/* ── 4) restyleShapeSvg ───────────────────────────────────── */

check('restyleShapeSvg：已有属性就地替换，保留其余属性与内部几何文本原样', () => {
  const svg = buildShapeSvg('star', '#4a90d9', '#1f2d3d', 2);
  const out = restyleShapeSvg(svg, { fill: '#ff0000', stroke: '#00ff00', strokeWidth: 6 });
  assert.equal(
    out,
    svg
      .replace('fill="#4a90d9"', 'fill="#ff0000"')
      .replace('stroke="#1f2d3d"', 'stroke="#00ff00"')
      .replace('stroke-width="2"', 'stroke-width="6"'),
  );
  assert.equal(geometryLine(out), geometryLine(svg), '内部几何文本必须逐字不变');
  assert.deepEqual(readShapeSvgStyle(out), { fill: '#ff0000', stroke: '#00ff00', strokeWidth: 6 });

  // 只改部分字段：其余根属性不动
  const onlyFill = restyleShapeSvg(svg, { fill: '#abc' });
  assert.ok(onlyFill.includes('fill="#abc" stroke="#1f2d3d" stroke-width="2">'));
  assert.equal(onlyFill.replace('fill="#abc"', 'fill="#4a90d9"'), svg);
  // 非法字段忽略：返回与输入完全相同的内容
  assert.equal(restyleShapeSvg(svg, { fill: 'red', stroke: '#12', strokeWidth: Number.NaN }), svg);
  assert.equal(restyleShapeSvg(svg, {}), svg);
});

check('restyleShapeSvg：缺失属性追加到根起始标签结束前（含自闭合根 / 多行根）', () => {
  const bare = '<svg viewBox="0 0 100 100"><path d="M0 0 L10 10" /></svg>';
  const out = restyleShapeSvg(bare, { fill: '#ff0000', stroke: '#00ff00', strokeWidth: 3 });
  assert.equal(
    out,
    '<svg viewBox="0 0 100 100" fill="#ff0000" stroke="#00ff00" stroke-width="3"><path d="M0 0 L10 10" /></svg>',
  );
  assert.ok(out.includes('<path d="M0 0 L10 10" /></svg>'), '正文几何应逐字不变');
  assert.deepEqual(readShapeSvgStyle(out), { fill: '#ff0000', stroke: '#00ff00', strokeWidth: 3 });

  const selfClosing = '<svg viewBox="0 0 10 10" fill="#000" />';
  const selfOut = restyleShapeSvg(selfClosing, { fill: '#abc', strokeWidth: 4 });
  assert.equal(selfOut, '<svg viewBox="0 0 10 10" fill="#abc" stroke-width="4" />');

  const multiline = '<svg\n  viewBox="0 0 10 10"\n  fill="#000000"\n  data-x="1"\n>\n  <rect />\n</svg>';
  const multiOut = restyleShapeSvg(multiline, { stroke: '#123456', strokeWidth: 2 });
  assert.ok(multiOut.includes('fill="#000000"'), '未指定的 fill 保持原位');
  assert.ok(multiOut.includes('data-x="1"'), '未知属性原样保留');
  assert.ok(multiOut.includes('stroke="#123456" stroke-width="2"'), '缺失属性追加在结束前');
  assert.ok(multiOut.includes('\n  <rect />\n</svg>'), '正文字节不变');
});

check('restyleShapeSvg：单引号 / 无引号 / 等号空白属性替换，重复属性只保留第一个', () => {
  const single = `<svg fill='#abc' stroke = '#112233' stroke-width=9><rect /></svg>`;
  const out = restyleShapeSvg(single, { fill: '#111111', stroke: '#222222', strokeWidth: 2 });
  assert.equal(out, '<svg fill="#111111" stroke="#222222" stroke-width="2"><rect /></svg>');
  const duplicate = '<svg fill="#111111" fill="#222222" stroke-width="2"><rect /></svg>';
  const dedup = restyleShapeSvg(duplicate, { fill: '#333333' });
  assert.equal((dedup.match(/fill=/g) || []).length, 1, '重复的 fill 只保留替换后的第一个');
  assert.ok(dedup.includes('fill="#333333"'));
  assert.deepEqual(readShapeSvgStyle(dedup), { fill: '#333333', strokeWidth: 2 });
});

check('restyleShapeSvg：strokeWidth <= 0 根 stroke 写 none；只改 stroke 且当前零粗细时仍保持 none', () => {
  const svg = buildShapeSvg('rectangle', '#4a90d9', '#1f2d3d', 2);
  const zero = restyleShapeSvg(svg, { strokeWidth: 0 });
  assert.ok(zero.includes(`fill="#4a90d9" stroke="none" stroke-width="0">`));
  assert.deepEqual(readShapeSvgStyle(zero), { fill: '#4a90d9', strokeWidth: 0 });

  const zeroWithStroke = restyleShapeSvg(svg, { stroke: '#ff0000', strokeWidth: 0 });
  assert.ok(zeroWithStroke.includes('stroke="none" stroke-width="0">'), '零粗细时传入的颜色不写入源码');
  assert.deepEqual(readShapeSvgStyle(zeroWithStroke), { fill: '#4a90d9', strokeWidth: 0 });

  const zeroStrokeOnly = restyleShapeSvg(zero, { stroke: '#ff0000' });
  assert.ok(zeroStrokeOnly.includes('stroke="none" stroke-width="0">'), '当前粗细为 0 时改 stroke 仍保持 none');
  const zeroNegative = restyleShapeSvg(zero, { strokeWidth: -10 });
  assert.ok(zeroNegative.includes('stroke="none" stroke-width="0">'), '负粗细 clamp 到 0');

  // 恢复粗细时必须同时给颜色（updateShape 总是三个字段一起给）
  const restored = restyleShapeSvg(zero, { stroke: '#00ff00', strokeWidth: 5 });
  assert.ok(restored.includes('fill="#4a90d9" stroke="#00ff00" stroke-width="5">'));
  assert.deepEqual(readShapeSvgStyle(restored), { fill: '#4a90d9', stroke: '#00ff00', strokeWidth: 5 });
  const restoredPartial = restyleShapeSvg(zero, { strokeWidth: 5 });
  assert.ok(restoredPartial.includes('stroke="none" stroke-width="5">'), '只给粗细时无法恢复颜色，保持 none（文档已说明）');

  // 粗细越界 clamp
  assert.ok(restyleShapeSvg(svg, { strokeWidth: 999 }).includes('stroke-width="40">'));
  assert.ok(restyleShapeSvg(svg, { strokeWidth: 2.5 }).includes('stroke-width="2.5">'));
});

check('restyleShapeSvg：找不到根 svg / 空串 / 非字符串时原样返回，不抛错', () => {
  assert.equal(restyleShapeSvg('<g fill="#abc"><rect /></g>', { fill: '#ff0000' }), '<g fill="#abc"><rect /></g>');
  assert.equal(restyleShapeSvg('not svg', { fill: '#ff0000' }), 'not svg');
  assert.equal(restyleShapeSvg('', { fill: '#ff0000' }), '');
  assert.equal(restyleShapeSvg('<svgfoo fill="#abc">', { fill: '#ff0000' }), '<svgfoo fill="#abc">');
  assert.equal(restyleShapeSvg(null, { fill: '#ff0000' }), null);
  assert.equal(restyleShapeSvg(undefined, { fill: '#ff0000' }), undefined);
  assert.equal(restyleShapeSvg(123, { fill: '#ff0000' }), 123);
  assert.equal(restyleShapeSvg('<svg fill="#abc"><rect /></svg>', null), '<svg fill="#abc"><rect /></svg>');
});

check('restyleShapeSvg：带 XML 声明 / 注释前导的源码只改根标签，前导与正文原样', () => {
  const source = `<?xml version="1.0"?>\n<!-- 注释 -->\n<svg fill="#abc" stroke-width="3"><rect x="1" /></svg>`;
  const out = restyleShapeSvg(source, { stroke: '#123456' });
  assert.equal(out, `<?xml version="1.0"?>\n<!-- 注释 -->\n<svg fill="#abc" stroke-width="3" stroke="#123456"><rect x="1" /></svg>`);
  assert.deepEqual(readShapeSvgStyle(out), { fill: '#abc', stroke: '#123456', strokeWidth: 3 });
});

/* ── 5) sanitizeShapeSvg（jsdom 环境） ────────────────────── */

const dom = new JSDOM('<!doctype html><html><body></body></html>');
globalThis.window = dom.window;
globalThis.document = dom.window.document;
const jsdomDocument = dom.window.document;

/** 把净化结果放进临时容器解析，便于按 DOM 结构断言。 */
function parseHtml(html) {
  const container = jsdomDocument.createElement('div');
  container.innerHTML = html;
  return container;
}

check('sanitize：预设形状源码完整保留安全结构（根属性、图元、points、non-scaling-stroke）', () => {
  for (const kind of SHAPE_KINDS) {
    const source = buildShapeSvg(kind, '#4a90d9', '#1f2d3d', 2);
    const out = sanitizeShapeSvg(source);
    assert.ok(out.startsWith('<svg'), `${kind} 净化结果应以 <svg 开头`);
    assert.ok(out.endsWith('</svg>'), `${kind} 净化结果应以 </svg> 结尾`);
    const container = parseHtml(out);
    const root = container.querySelector('svg');
    assert.ok(root, `${kind} 应有 svg 根`);
    assert.equal(root.getAttribute('viewBox'), '0 0 100 100');
    assert.equal(root.getAttribute('preserveAspectRatio'), 'none');
    assert.equal(root.getAttribute('fill'), '#4a90d9');
    assert.equal(root.getAttribute('stroke'), '#1f2d3d');
    assert.equal(root.getAttribute('stroke-width'), '2');
    const geometry = SHAPE_GEOMETRY[kind];
    const child = root.firstElementChild;
    assert.ok(child, `${kind} 应有图元`);
    assert.equal(child.tagName.toLowerCase(), geometry.tag);
    assert.equal(child.getAttribute('vector-effect'), 'non-scaling-stroke');
    assert.equal(child.getAttribute('stroke-linejoin'), 'round');
    if (geometry.tag === 'polygon') assert.equal(child.getAttribute('points'), geometry.points);
    if (geometry.tag === 'ellipse') assert.equal(child.getAttribute('rx'), '48');
    if (geometry.tag === 'rect') assert.equal(child.getAttribute('width'), '96');
    assert.equal(out, sanitizeShapeSvg(out), '净化应幂等');
  }
  // 零粗细：stroke="none" 保留
  const zero = sanitizeShapeSvg(buildShapeSvg('rectangle', '#4a90d9', '#1f2d3d', 0));
  assert.ok(zero.includes('stroke="none"'));
  assert.ok(zero.includes('stroke-width="0"'));
});

check('sanitize：保留安全自定义 SVG（path/g/rect/ellipse/circle/line/polyline/渐变/clipPath/mask/use/symbol/文本）', () => {
  const safe = [
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 100 100" preserveAspectRatio="none" fill="#4a90d9" stroke="#1f2d3d" stroke-width="2">',
    '  <defs>',
    '    <linearGradient id="grad1" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#ff0000" stop-opacity="0.8"/><stop offset="1" stop-color="#0000ff"/></linearGradient>',
    '    <radialGradient id="rg1" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#fff"/></radialGradient>',
    '    <clipPath id="clip1"><rect x="10" y="10" width="80" height="80"/></clipPath>',
    '    <mask id="mask1"><rect x="0" y="0" width="100" height="100" fill="#ffffff"/></mask>',
    '    <pattern id="pat1" width="10" height="10" patternUnits="userSpaceOnUse"><circle cx="5" cy="5" r="2" fill="#abc"/></pattern>',
    '    <symbol id="sym1" viewBox="0 0 10 10"><path d="M0 0 L10 10"/></symbol>',
    '  </defs>',
    '  <g transform="translate(5 5) rotate(10)" clip-path="url(#clip1)" mask="url(#mask1)" opacity="0.9">',
    '    <path d="M 10 10 C 20 20, 40 20, 50 10 Z" fill="url(#grad1)" stroke="url(#rg1)" stroke-width="3" stroke-linecap="round"/>',
    '    <polygon points="0,0 10,0 5,10" fill="#abc"/>',
    '    <polyline points="1,1 2,2 3,1" fill="none" stroke="#112233"/>',
    '    <rect x="1" y="2" width="30" height="40" rx="4" fill="url(#pat1)"/>',
    '    <circle cx="20" cy="20" r="8"/>',
    '    <ellipse cx="50" cy="50" rx="20" ry="10"/>',
    '    <line x1="0" y1="0" x2="10" y2="10" stroke="#000"/>',
    '  </g>',
    '  <use href="#sym1" x="60" y="10" width="20" height="20"/>',
    '  <use xlink:href="#grad1"/>',
    '  <text x="10" y="90" font-size="12" text-anchor="middle">标签<tspan font-weight="bold">粗体</tspan></text>',
    '  <title>标题</title>',
    '  <desc>描述</desc>',
    '</svg>',
  ].join('\n');
  const out = sanitizeShapeSvg(safe);
  assert.ok(out.startsWith('<svg'), '应以 <svg 开头');
  const container = parseHtml(out);
  assert.equal(container.querySelectorAll('svg').length, 1);
  for (const selector of [
    'defs', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask', 'pattern', 'symbol',
    'g', 'path', 'polygon', 'polyline', 'rect', 'circle', 'ellipse', 'line', 'use', 'text', 'tspan', 'title', 'desc',
  ]) {
    assert.ok(container.querySelector(selector), `应保留 <${selector}>`);
  }
  assert.equal(container.querySelector('linearGradient').getAttribute('id'), 'grad1');
  assert.equal(container.querySelector('linearGradient').getAttribute('gradientUnits'), null);
  const groupPath = container.querySelector('g path');
  assert.ok(groupPath, 'g 内的 path 应保留');
  assert.equal(groupPath.getAttribute('fill'), 'url(#grad1)');
  assert.equal(groupPath.getAttribute('stroke'), 'url(#rg1)');
  assert.equal(groupPath.getAttribute('d'), 'M 10 10 C 20 20, 40 20, 50 10 Z');
  assert.equal(container.querySelector('g').getAttribute('clip-path'), 'url(#clip1)');
  assert.equal(container.querySelector('g').getAttribute('mask'), 'url(#mask1)');
  assert.equal(container.querySelector('g').getAttribute('transform'), 'translate(5 5) rotate(10)');
  assert.equal(container.querySelector('g').getAttribute('opacity'), '0.9');
  assert.equal(container.querySelector('g rect').getAttribute('fill'), 'url(#pat1)');
  assert.equal(container.querySelector('g rect').getAttribute('rx'), '4');
  assert.equal(container.querySelector('polygon').getAttribute('fill'), '#abc');
  assert.equal(container.querySelector('polyline').getAttribute('fill'), 'none');
  assert.equal(container.querySelector('use').getAttribute('x'), '60');
  assert.equal(container.querySelector('use').getAttribute('href'), '#sym1');
  assert.equal(container.querySelector('text').getAttribute('font-size'), '12');
  assert.equal(container.querySelector('text').textContent, '标签粗体');
  assert.equal(container.querySelector('title').textContent, '标题');
  assert.equal(container.querySelector('desc').textContent, '描述');
  const xlinkUse = container.querySelectorAll('use')[1];
  assert.equal(xlinkUse.getAttributeNS('http://www.w3.org/1999/xlink', 'href'), '#grad1');
  // 重新净化结果稳定
  assert.equal(sanitizeShapeSvg(out), out);
});

check('sanitize：移除 script / style / foreignObject / iframe / object / embed 及其内容', () => {
  const evil = [
    '<svg viewBox="0 0 10 10">',
    '<script>alert("script-text")</script>',
    '<style>rect { fill: url("https://tracker.example/x") } .x { background: red }</style>',
    '<foreignObject width="10" height="10"><div>foreign-text</div><iframe src="https://evil.example">iframe-text</iframe></foreignObject>',
    '<iframe src="https://evil.example">iframe-text</iframe>',
    '<object data="https://evil.example/x.swf">object-text</object>',
    '<noscript>noscript-text</noscript>',
    '<template><script>alert("tpl")</script></template>',
    '<rect id="ok" x="1" y="1" width="8" height="8" fill="#abc"/>',
    // embed 在 HTML 解析中会让 svg 外来内容提前退出，放到最后不影响前面合法内容的断言。
    '<embed src="https://evil.example/x.swf"/>',
    '</svg>',
  ].join('');
  const out = sanitizeShapeSvg(evil);
  assert.ok(out.startsWith('<svg'));
  for (const banned of [
    'script', 'onload', 'alert', 'style', 'foreignObject', 'foreignobject', 'iframe', 'object', 'embed',
    'noscript', 'template', 'iframe-text', 'foreign-text', 'object-text', 'noscript-text', 'tracker', 'evil.example',
  ]) {
    assert.ok(!out.includes(banned), `净化结果不应包含 ${banned}：${out}`);
  }
  const container = parseHtml(out);
  assert.equal(container.querySelectorAll('script, style, foreignObject, iframe, object, embed, noscript, template').length, 0);
  assert.equal(container.querySelector('rect').getAttribute('id'), 'ok');
  assert.equal(container.querySelector('rect').getAttribute('fill'), '#abc');
});

check('sanitize：移除所有 on* 事件属性、style / class / data-* 属性', () => {
  const evil = [
    '<svg viewBox="0 0 10 10" onload="alert(1)" onclick="alert(2)">',
    '<rect x="1" y="1" width="8" height="8" onclick="alert(3)" onmouseover="alert(4)" onfocus="alert(5)" fill="#abc" style="fill:red;background:url(https://evil.example/x)" class="hijack" data-evil="1"/>',
    '<path d="M0 0" ONLOAD="alert(6)" onanimationstart="alert(7)"/>',
    '<g onpointerdown=alert(8) data-x="y"><circle cx="5" cy="5" r="2" fill="#000"/></g>',
    '</svg>',
  ].join('');
  const out = sanitizeShapeSvg(evil);
  assert.ok(out.startsWith('<svg'));
  assert.ok(!/\son[a-z]+\s*=/i.test(out), `不应保留事件属性：${out}`);
  assert.ok(!out.includes('style='), '不应保留 style 属性');
  assert.ok(!out.includes('class='), '不应保留 class 属性');
  assert.ok(!out.includes('data-'), '不应保留 data-* 属性');
  assert.ok(!out.includes('alert'), '不应保留脚本内容');
  assert.ok(!out.includes('evil.example') && !out.includes('hijack'));
  const container = parseHtml(out);
  const rect = container.querySelector('rect');
  assert.ok(rect);
  assert.equal(rect.getAttribute('fill'), '#abc');
  assert.equal(rect.getAttribute('onclick'), null);
  assert.equal(rect.getAttribute('style'), null);
  assert.equal(container.querySelector('svg').getAttribute('onload'), null);
  assert.equal(container.querySelector('g').getAttribute('onpointerdown'), null);
  assert.ok(container.querySelector('circle'));
});

check('sanitize：javascript: / vbscript: / data:text/html 与外部 http(s) 引用一律移除', () => {
  const evil = [
    '<svg viewBox="0 0 10 10">',
    '<use href="javascript:alert(1)"/>',
    '<use xlink:href="javascript:alert(2)"/>',
    '<use href="vbscript:msgbox(1)"/>',
    '<use href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=="/>',
    '<use href="https://evil.example/sprite.svg#icon"/>',
    '<use xlink:href="http://evil.example/sprite.svg#icon"/>',
    '<use href="//evil.example/sprite.svg#icon"/>',
    '<use href="sprite.svg#icon"/>',
    '<use href="data:image/png;base64,iVBORw0KGgo="/>',
    '<path d="M0 0" fill="url(https://evil.example/x)" clip-path="url(http://evil.example/y)"/>',
    '<rect x="1" y="1" width="8" height="8" fill="url(javascript:alert(3))" stroke="url(vbscript:x)"/>',
    '<rect x="2" y="2" width="4" height="4" fill="javascript:alert(4)"/>',
    '<rect x="3" y="3" width="4" height="4" fill="URL( &#x68;ttps://evil.example/x )"/>',
    '<path d="M0 0" marker-start="url(//evil.example/m)"/>',
    '<a href="javascript:alert(5)"><rect x="0" y="0" width="2" height="2"/></a>',
    '<image href="https://evil.example/pixel.png" width="1" height="1"/>',
    '<image xlink:href="data:image/svg+xml;base64,PHN2Zy8+"/>',
    '<rect id="safe" x="4" y="4" width="2" height="2" fill="#abc"/>',
    '<use href="#safe"/>',
    '<path d="M0 0" fill="url(#safe)"/>',
    '</svg>',
  ].join('');
  const out = sanitizeShapeSvg(evil);
  assert.ok(out.startsWith('<svg'), `仍应保留合法根：${out}`);
  for (const banned of [
    'javascript', 'vbscript', 'data:text/html', 'evil.example', 'sprite.svg', 'data:image',
    '<image', '<a ', '</a>', 'marker-start', 'url(http', 'url(//', 'url( &#x68;', '& #x68;',
  ]) {
    assert.ok(!out.toLowerCase().includes(banned.toLowerCase()), `净化结果不应包含 ${banned}：${out}`);
  }
  const container = parseHtml(out);
  assert.equal(container.querySelectorAll('image, a').length, 0);
  const uses = [...container.querySelectorAll('use')];
  const keptHrefs = uses
    .map((use) => use.getAttribute('href') ?? use.getAttributeNS('http://www.w3.org/1999/xlink', 'href'))
    .filter((value) => value !== null);
  assert.deepEqual(keptHrefs, ['#safe'], '所有危险 / 外部引用都应移除，只保留内部 #safe 引用');
  const rects = [...container.querySelectorAll('rect')];
  const safe = rects.find((rect) => rect.getAttribute('id') === 'safe');
  assert.ok(safe, '安全 rect 应保留');
  assert.equal(safe.getAttribute('fill'), '#abc');
  for (const rect of rects) {
    if (rect === safe) continue;
    assert.equal(rect.getAttribute('fill'), null, '危险 fill 应移除');
    assert.equal(rect.getAttribute('stroke'), null, '危险 stroke 应移除');
  }
  const paths = [...container.querySelectorAll('path')];
  assert.equal(paths[0].getAttribute('fill'), null);
  assert.equal(paths[0].getAttribute('clip-path'), null);
  assert.equal(paths[0].getAttribute('marker-start'), null);
  assert.equal(paths[0].getAttribute('d'), 'M0 0');
  const internalUrlPath = paths.find((path) => path.getAttribute('fill') === 'url(#safe)');
  assert.ok(internalUrlPath, '内部 url(#id) 引用应保留');
  // 内部引用的另一种合法写法：url('#id') / url("#id")
  const quoted = sanitizeShapeSvg('<svg><path d="M0 0" fill="url(\'#g\')" stroke="url(&quot;#g&quot;)"/><linearGradient id="g"/></svg>');
  const quotedContainer = parseHtml(quoted);
  assert.equal(quotedContainer.querySelector('path').getAttribute('fill'), "url('#g')");
  assert.equal(quotedContainer.querySelector('path').getAttribute('stroke'), 'url("#g")');
});

check('sanitize：id 与内部引用字符集受限（拒绝空白 / 引号 / 非 # 引用），合法 id 保留', () => {
  const out = sanitizeShapeSvg([
    '<svg viewBox="0 0 10 10">',
    '<defs><linearGradient id="ok-id_1.x:y"><stop offset="0" stop-color="#f00"/></linearGradient>',
    '<linearGradient id="bad id"><stop offset="0" stop-color="#0f0"/></linearGradient>',
    '<linearGradient id="bad&quot;id"><stop offset="0" stop-color="#00f"/></linearGradient>',
    '<linearGradient id="1abc"><stop offset="0" stop-color="#ff0"/></linearGradient></defs>',
    '<rect fill="url(#ok-id_1.x:y)" width="5" height="5"/>',
    '<use href="#ok-id_1.x:y"/>',
    '<use href="#bad id"/>',
    '<use href="ok-id_1.x:y"/>',
    '<use href="#not-existing"/>',
    '<rect id="__proto__" width="1" height="1"/>',
    '</svg>',
  ].join(''));
  const container = parseHtml(out);
  const gradients = [...container.querySelectorAll('linearGradient')];
  assert.deepEqual(gradients.map((g) => g.getAttribute('id')), ['ok-id_1.x:y', null, null, null]);
  const uses = [...container.querySelectorAll('use')];
  const hrefs = uses.map((u) => u.getAttribute('href')).filter((v) => v !== null);
  assert.deepEqual(hrefs.sort(), ['#not-existing', '#ok-id_1.x:y'], '仅 # 开头的合法片段引用保留');
  assert.ok(out.includes('url(#ok-id_1.x:y)'));
  assert.ok(!out.includes('bad id') && !out.includes('1abc') && !out.includes('url(#bad'));
});

check('sanitize：非 SVG 根 / 纯文本 / 只有片段 / 空输入返回空字符串', () => {
  assert.equal(sanitizeShapeSvg(''), '');
  assert.equal(sanitizeShapeSvg('   \n\t '), '');
  assert.equal(sanitizeShapeSvg(null), '');
  assert.equal(sanitizeShapeSvg(undefined), '');
  assert.equal(sanitizeShapeSvg(123), '');
  assert.equal(sanitizeShapeSvg({}), '');
  assert.equal(sanitizeShapeSvg('<div>hello</div>'), '');
  assert.equal(sanitizeShapeSvg('<g><rect width="1" height="1"/></g>'), '', '根不是 svg');
  assert.equal(sanitizeShapeSvg('<path d="M0 0"/>'), '');
  assert.equal(sanitizeShapeSvg('hello'), '');
  assert.equal(sanitizeShapeSvg('hello<svg viewBox="0 0 1 1"><rect/></svg>'), '', 'svg 前有多余文本');
  assert.equal(sanitizeShapeSvg('<div><svg viewBox="0 0 1 1"><rect/></svg></div>'), '', '被不允许的外层包裹');
  assert.equal(sanitizeShapeSvg('<svg viewBox="0 0 10 10"><foreignObject><div>x</div></foreignObject></svg>'), '<svg viewBox="0 0 10 10"></svg>', '内容全被清除但根合法时保留空 svg 根');
  assert.equal(sanitizeShapeSvg('<svg'), '', '截断的标签不返回半截内容');
  assert.equal(sanitizeShapeSvg('</svg>'), '');
});

check('sanitize：超过 SHAPE_SVG_MAX_LENGTH 的输入返回空串；长合法 SVG 在限额内保留', () => {
  const head = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">';
  const tail = '</svg>';
  const unit = '<path d="M0 0 L10 10" fill="#abc" />';
  let body = '';
  while (head.length + body.length + unit.length + tail.length <= SHAPE_SVG_MAX_LENGTH - 50) body += unit;
  const large = head + body + tail;
  assert.ok(large.length <= SHAPE_SVG_MAX_LENGTH);
  const started = performance.now();
  const out = sanitizeShapeSvg(large);
  const elapsed = performance.now() - started;
  assert.ok(out.startsWith('<svg') && out.endsWith('</svg>'));
  assert.equal(out.split('<path').length - 1, body.split('<path').length - 1, '应保留全部 path');
  assert.ok(elapsed < 3000, `净化耗时应合理（实际 ${elapsed.toFixed(1)}ms）`);

  const oversized = head + unit.repeat(Math.ceil((SHAPE_SVG_MAX_LENGTH + 100) / unit.length)) + tail;
  assert.ok(oversized.length > SHAPE_SVG_MAX_LENGTH);
  assert.equal(sanitizeShapeSvg(oversized), '', '超长输入整体拒绝，不返回截断的半截 SVG');
  assert.equal(sanitizeShapeSvg('<svg>' + 'x'.repeat(SHAPE_SVG_MAX_LENGTH) + '</svg>'), '');
});

check('sanitize：多次调用 / 与 markdown 共用 DOM 环境互不干扰，重复净化幂等', () => {
  const sample = '<svg viewBox="0 0 10 10"><defs><linearGradient id="g"><stop offset="0" stop-color="#f00"/></linearGradient></defs><rect width="10" height="10" fill="url(#g)"/><use href="#g"/><text x="1" y="1">hello</text></svg>';
  const first = sanitizeShapeSvg(sample);
  const second = sanitizeShapeSvg(sample);
  assert.equal(first, second, '同一输入结果确定性');
  assert.equal(sanitizeShapeSvg(first), first, '净化幂等');
  assert.ok(first.includes('id="g"') && first.includes('url(#g)') && first.includes('href="#g"') && first.includes('hello'));
});

/* ── 汇总 ─────────────────────────────────────────────────── */

console.log('\n形状 SVG 源码 · 纯模块回归：\n');
for (const result of results) {
  console.log(`  ${result.ok ? '✓' : '✗'} ${result.name}`);
  if (!result.ok) console.log(`    ${result.detail}`);
}
const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length} 通过 / ${failed.length} 失败 / 共 ${results.length}\n`);
if (failed.length > 0) process.exitCode = 1;
