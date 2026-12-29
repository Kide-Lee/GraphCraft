#!/usr/bin/env node
/**
 * 顶栏 / 窗口标题文件名标签回归（src/loom/projectFileLabel.ts）。
 *
 * 已绑定文件时展示实际文件 basename（.graft / .json 均只去掉末尾一层，大小写不敏感并保留实际后缀写法）；
 * 其它扩展名文件不伪造工程后缀；未绑定时回退工程内部 doc.name 并带默认 .graft 后缀。
 */
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url);
const { resolveProjectFileLabel } = await jiti.import('../src/loom/projectFileLabel.ts');

const results = [];
function check(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (error) {
    results.push({ name, ok: false, detail: error?.stack || String(error) });
    console.error(`  ✗ ${name}\n      ${error?.stack || error}`);
  }
}

function label(path, fallback = '精密装配 · 示例') {
  return resolveProjectFileLabel(path, fallback);
}

/* ── 原有 .json 用例保留 ─────────────────────────────────────── */

check('多段扩展名 general.graph.json：只去掉末尾 .json，后缀单独显示', () => {
  assert.deepEqual(label('/home/demo/工程/general.graph.json'), {
    fileName: 'general.graph',
    suffix: '.json',
    titleName: 'general.graph',
  });
});

check('Windows 路径与普通 .json 文件名', () => {
  assert.deepEqual(label('C:\\Users\\demo\\project\\alpha.json'), {
    fileName: 'alpha',
    suffix: '.json',
    titleName: 'alpha',
  });
  assert.deepEqual(label('C:/Users/demo/project/general.graph.json'), {
    fileName: 'general.graph',
    suffix: '.json',
    titleName: 'general.graph',
  });
});

check('重复 .json 只去掉最后一层', () => {
  assert.deepEqual(label('/tmp/archive.json.json'), {
    fileName: 'archive.json',
    suffix: '.json',
    titleName: 'archive.json',
  });
});

check('非工程扩展名文件保留实际 basename 且不伪造工程后缀', () => {
  assert.deepEqual(label('/tmp/notes.txt'), {
    fileName: 'notes.txt',
    suffix: '',
    titleName: 'notes.txt',
  });
  assert.deepEqual(label('/tmp/project'), {
    fileName: 'project',
    suffix: '',
    titleName: 'project',
  });
});

check('大写 .JSON 仍按 json 处理并保留实际后缀写法', () => {
  assert.deepEqual(label('/tmp/General.Graph.JSON'), {
    fileName: 'General.Graph',
    suffix: '.JSON',
    titleName: 'General.Graph',
  });
});

check('.json 本身不产生空干名', () => {
  assert.deepEqual(label('/tmp/.json'), {
    fileName: '.json',
    suffix: '',
    titleName: '.json',
  });
});

/* ── 新增 .graft 用例 ───────────────────────────────────────── */

check('普通 .graft 与 Windows 路径：去掉末尾 .graft，后缀单独显示', () => {
  assert.deepEqual(label('/home/demo/工程/alpha.graft'), {
    fileName: 'alpha',
    suffix: '.graft',
    titleName: 'alpha',
  });
  assert.deepEqual(label('C:\\Users\\demo\\project\\alpha.graft'), {
    fileName: 'alpha',
    suffix: '.graft',
    titleName: 'alpha',
  });
});

check('多段扩展名 a.graph.graft：只去掉最后一层 .graft', () => {
  assert.deepEqual(label('/home/demo/工程/a.graph.graft'), {
    fileName: 'a.graph',
    suffix: '.graft',
    titleName: 'a.graph',
  });
  assert.deepEqual(label('C:/Users/demo/project/general.graph.graft'), {
    fileName: 'general.graph',
    suffix: '.graft',
    titleName: 'general.graph',
  });
});

check('重复 .graft 只去掉最后一层，混合双后缀只去掉最后一层', () => {
  assert.deepEqual(label('/tmp/archive.graft.graft'), {
    fileName: 'archive.graft',
    suffix: '.graft',
    titleName: 'archive.graft',
  });
  assert.deepEqual(label('/tmp/archive.graph.graft.json'), {
    fileName: 'archive.graph.graft',
    suffix: '.json',
    titleName: 'archive.graph.graft',
  });
  assert.deepEqual(label('/tmp/archive.graph.json.graft'), {
    fileName: 'archive.graph.json',
    suffix: '.graft',
    titleName: 'archive.graph.json',
  });
});

check('大写 .GRAFT / 混合大小写 .Graft 仍按 graft 处理并保留实际后缀写法', () => {
  assert.deepEqual(label('/tmp/General.Graph.GRAFT'), {
    fileName: 'General.Graph',
    suffix: '.GRAFT',
    titleName: 'General.Graph',
  });
  assert.deepEqual(label('/tmp/Alpha.Graft'), {
    fileName: 'Alpha',
    suffix: '.Graft',
    titleName: 'Alpha',
  });
});

check('.graft / .GRAFT 本身不产生空干名', () => {
  assert.deepEqual(label('/tmp/.graft'), {
    fileName: '.graft',
    suffix: '',
    titleName: '.graft',
  });
  assert.deepEqual(label('/tmp/.GRAFT'), {
    fileName: '.GRAFT',
    suffix: '',
    titleName: '.GRAFT',
  });
  assert.deepEqual(label('/tmp/.json'), {
    fileName: '.json',
    suffix: '',
    titleName: '.json',
  });
});

check('未绑定（null / 空路径 / undefined）回退 doc.name，顶栏默认带 .graft 后缀', () => {
  assert.deepEqual(label(null, 'Alpha 计划'), {
    fileName: 'Alpha 计划',
    suffix: '.graft',
    titleName: 'Alpha 计划',
  });
  assert.deepEqual(label('', 'Alpha 计划'), {
    fileName: 'Alpha 计划',
    suffix: '.graft',
    titleName: 'Alpha 计划',
  });
  assert.deepEqual(label(undefined, '未命名工程'), {
    fileName: '未命名工程',
    suffix: '.graft',
    titleName: '未命名工程',
  });
});

check('根目录等无文件名路径视为未绑定（默认 .graft）', () => {
  assert.deepEqual(label('/', 'Alpha 计划'), {
    fileName: 'Alpha 计划',
    suffix: '.graft',
    titleName: 'Alpha 计划',
  });
});

const failed = results.filter((entry) => !entry.ok);
console.log(`\nproject-file-label: ${results.length - failed.length} 通过 / ${failed.length} 失败 / 共 ${results.length}`);
if (failed.length > 0) process.exit(1);