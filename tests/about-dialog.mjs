#!/usr/bin/env node
/**
 * 「关于」菜单项与对话框的静态守卫（零依赖，不启动 Electron / 不构建）。
 *
 * 覆盖：
 *  A. TopBar 的「...」菜单底部有「关于」菜单项（data-testid="menu-about"），
 *     走 runMenuAction(onOpenAbout)，且 onOpenAbout 为必填 prop。
 *  B. App lazy 载入 AboutDialog，用 aboutOpen 状态接线 onOpenAbout，并在全局键盘
 *     保护里包含 aboutOpen（弹窗打开时不透传 Delete / Ctrl+Z，Escape 不抢焦）。
 *  C. AboutDialog 的结构：模态语义、useDialogFocus、Escape / 背景点击关闭、
 *     标题为 logo + GraphCraft，正文只有版本 / 作者 / 版权声明，无「确认」按钮。
 *  D. 版本号只来自根目录 package.json 的 version（导入路径解析回同一个文件，
 *     源码里不出现当前版本字面量）。
 *  E. 新增 i18n key（关于 / 版本 / 作者 / 版权声明）在 en / ja / es 三语各恰一条，
 *     译文非空，三份词表均无重复键；按钮移除后不再残留 '确认'；
 *     '关闭' 复用已有词条（仅用于右上角关闭按钮）。
 *  F. styles.css 有 .about-dialog / .about-* 最小样式（标题内 logo、无底部操作区），
 *     且新增块只用设计变量；产品 logo 呈现为 favicon.svg 图片，
 *     字段区无外框/背景，旧 .about-mark / .about-product / .about-foot 已清理。
 *  G. package.json 有 test:about-dialog 脚本，且纳入 test:unit。
 *
 * 用法：node tests/about-dialog.mjs   （失败退出码 1）
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');

const pkg = JSON.parse(read('package.json'));
const topBar = read('src/loom/components/TopBar.tsx');
const about = read('src/loom/components/AboutDialog.tsx');
const app = read('src/loom/App.tsx');
const styles = read('src/styles.css');
const locales = Object.fromEntries(
  ['en', 'ja', 'es'].map((lang) => [lang, read(`src/loom/i18n/locales/${lang}.ts`)]),
);

const results = [];
function check(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, detail: error?.message ?? String(error) });
    console.error(`  ✗ ${name}\n      ${error?.message ?? String(error)}`);
  }
}

check('A1 TopBar 有必填 onOpenAbout prop，并绑定到「关于」菜单项', () => {
  assert.match(topBar, /onOpenAbout:\s*\(\)\s*=>\s*void;/, 'TopBarProps 缺少 onOpenAbout');
  assert.match(topBar, /^\s*onOpenAbout,$/m, 'TopBar 解构缺少 onOpenAbout');
  assert.match(topBar, /data-testid="menu-about"/, '菜单项缺少 data-testid="menu-about"');
  assert.match(
    topBar,
    /data-testid="menu-about"[\s\S]{0,220}onClick=\{\(\) => runMenuAction\(onOpenAbout\)\}/,
    '「关于」应通过 runMenuAction(onOpenAbout) 执行',
  );
  assert.match(
    topBar,
    /data-testid="menu-about"[\s\S]{0,260}<Icon name="info"[\s\S]{0,120}\{t\('关于'\)\}/,
    '「关于」菜单项应带 info 图标与「关于」文案',
  );
  const aboutIndex = topBar.indexOf('data-testid="menu-about"');
  const devIndex = topBar.indexOf("{t('开发者模式')}");
  assert.ok(aboutIndex > devIndex, '「关于」应位于「开发者模式」之后');
});

check('B1 App lazy 载入 AboutDialog，状态与 TopBar 接线完整', () => {
  assert.match(
    app,
    /const AboutDialog = lazy\(\(\) =>\s*\n\s*import\('\.\/components\/AboutDialog'\)\.then\(\(module\) => \(\{ default: module\.AboutDialog \}\)\),?\s*\n\);/,
    'App 缺少 AboutDialog 的 lazy 载入',
  );
  assert.match(app, /const \[aboutOpen, setAboutOpen\] = useState\(false\);/, 'App 缺少 aboutOpen 状态');
  assert.match(app, /onOpenAbout=\{\(\) => setAboutOpen\(true\)\}/, 'TopBar 未接 onOpenAbout');
  assert.match(app, /\{aboutOpen && \(\s*<Suspense fallback=\{null\}>\s*<AboutDialog onClose=\{\(\) => setAboutOpen\(false\)\} \/>\s*<\/Suspense>\s*\)\}/, 'App 未渲染 AboutDialog');
});

check('B2 App 全局键盘保护包含 aboutOpen（与 helpOpen 同口径）', () => {
  assert.match(app, /if \(helpOpen \|\| aboutOpen\) return;/, 'Escape 分支未保护 aboutOpen');
  assert.match(app, /if \(settingsRef\.current \|\| helpOpen \|\| aboutOpen\) return;/, '全局快捷键分支未保护 aboutOpen');
});

check('C1 AboutDialog 采用与 HelpDialog 一致的模态/焦点/关闭行为', () => {
  assert.match(about, /className="modal-backdrop"/, '缺少 modal-backdrop');
  assert.match(about, /role="dialog"/, '缺少 role="dialog"');
  assert.match(about, /aria-modal="true"/, '缺少 aria-modal="true"');
  assert.match(about, /aria-labelledby="about-title"/, '缺少 aria-labelledby');
  assert.match(about, /id="about-title"/, '缺少标题 id="about-title"');
  assert.match(about, /useDialogFocus\(dialogRef\)/, '缺少 useDialogFocus');
  assert.match(about, /event\.key === 'Escape'/, '缺少 Escape 关闭');
  assert.match(about, /stopImmediatePropagation\(\)/, 'Escape 应阻止全局监听抢跑');
  assert.match(about, /event\.target === event\.currentTarget/, '缺少背景点击关闭');
  assert.match(about, /aria-label=\{t\('关闭'\)\}/, '关闭按钮缺少 aria-label');
  assert.match(about, /<Icon name="close"/, '关闭按钮缺少 close 图标');
});

check('C2 AboutDialog 标题为 logo + GraphCraft，正文只有版本 / 作者 / 版权声明', () => {
  const title = /<h2 id="about-title" className="dialog-title about-title">([\s\S]*?)<\/h2>/.exec(about);
  assert.ok(title, '缺少 id="about-title" 的对话框标题');
  assert.match(
    title[1],
    /<img[\s\S]{0,160}className="about-logo"[\s\S]{0,160}src="\.\/favicon\.svg"[\s\S]{0,160}aria-hidden="true"[\s\S]{0,160}width=\{32\}[\s\S]{0,160}height=\{32\}/,
    '标题应内嵌 aria-hidden 的 favicon.svg logo（32px）',
  );
  assert.match(
    title[1],
    /<span>GraphCraft<\/span>/,
    '标题应包含产品名 GraphCraft（标题的可访问名称为 GraphCraft）',
  );
  assert.ok(!about.includes("{t('关于')}"), '对话框不应再显示「关于」标题');
  assert.ok(!about.includes('about-product'), '正文不应再保留原产品行 .about-product');
  assert.ok(!about.includes('about-foot'), '不应再保留底部操作区 .about-foot');
  assert.ok(!/\bButton\b/.test(about), '取消确认按钮后不应再引入或使用 Button');
  assert.ok(!about.includes("t('确认')"), '不应再引用「确认」词条');
  assert.match(about, /\{t\('版本'\)\}/, '缺少「版本」标签');
  assert.match(about, /\{t\('作者'\)\}/, '缺少「作者」标签');
  assert.match(about, /\{t\('版权声明'\)\}/, '缺少「版权声明」标签');
  assert.match(about, /aria-label=\{t\('关闭'\)\}/, '右上角关闭按钮缺少「关闭」aria-label');
  assert.match(about, /<Icon name="close"/, '右上角关闭按钮缺少 close 图标');
  assert.match(about, /APP_AUTHOR = 'Kide-Lee'/, '作者应为 Kide-Lee');
  assert.match(
    about,
    /COPYRIGHT = 'Copyright © 2026 Kide-Lee · MIT License'/,
    '版权声明应与原生关于对话框口径一致：Copyright © 2026 Kide-Lee · MIT License',
  );
  const productNameCount = (about.match(/<span>GraphCraft<\/span>/g) ?? []).length;
  assert.equal(productNameCount, 1, '产品名 GraphCraft 应只出现一次（在标题内）');
  const logoCount = (about.match(/className="about-logo"/g) ?? []).length;
  assert.equal(logoCount, 1, 'logo 应只出现一次（在标题内）');
});

check('D1 版本号来自根目录 package.json，且无硬编码版本字面量', () => {
  const match = /import packageJson from '([^']+)';/.exec(about);
  assert.ok(match, 'AboutDialog 应从 package.json 导入版本数据');
  const resolved = path.resolve(root, 'src/loom/components', match[1]);
  assert.equal(resolved, path.join(root, 'package.json'), `导入路径应解析到根 package.json，实际 ${resolved}`);
  assert.match(about, /const APP_VERSION: string = packageJson\.version;/, '版本应取自 packageJson.version');
  assert.ok(!about.includes(`'${pkg.version}'`) && !about.includes(`"${pkg.version}"`), '源码不应硬编码当前版本号');
  assert.ok(!/\d+\.\d+\.\d+/.test(about.replace(/Copyright © 2026/g, '')), '源码不应出现其它版本号字面量');
});

check('E1 新增 i18n key 在 en / ja / es 三语各恰一条且译文非空', () => {
  const keys = ['关于', '版本', '作者', '版权声明'];
  for (const [lang, text] of Object.entries(locales)) {
    for (const key of keys) {
      const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const matches = [...text.matchAll(new RegExp(`^  '${escaped}': '([^']+)',$`, 'gm'))];
      assert.equal(matches.length, 1, `${lang}.ts 应恰有一条「${key}」文案，实际 ${matches.length}`);
      assert.ok(matches[0][1].trim().length > 0, `${lang}.ts 的「${key}」译文为空`);
      assert.ok(matches[0][1] !== key || lang === 'ja', `${lang}.ts 的「${key}」不应是未翻译的中文原文`);
    }
    const closeCount = (text.match(/^  '关闭': '[^']+',$/gm) ?? []).length;
    assert.equal(closeCount, 1, `${lang}.ts 的「关闭」词条应恰有一条`);
    const confirmCount = (text.match(/^  '确认':/gm) ?? []).length;
    assert.equal(confirmCount, 0, `${lang}.ts 不应残留已取消按钮的「确认」词条`);
  }
  assert.ok(!locales.en.includes("'关于': '关于'") && !locales.es.includes("'关于': '关于'"), 'en / es 的「关于」应翻译');
});

check('E2 三份词表均无重复 key', () => {
  for (const [lang, text] of Object.entries(locales)) {
    const seen = new Set();
    const duplicates = [];
    for (const match of text.matchAll(/^  '((?:[^'\\]|\\.)*)':/gm)) {
      const key = match[1];
      if (seen.has(key)) duplicates.push(key);
      seen.add(key);
    }
    assert.deepEqual(duplicates, [], `${lang}.ts 存在重复词条：${duplicates.join('、')}`);
  }
});

check('F1 styles.css 有 .about-dialog / .about-* 样式，且新增块只用设计变量', () => {
  const start = styles.indexOf('.about-dialog {');
  const end = styles.indexOf('.plugins-dialog {');
  assert.ok(start >= 0, 'styles.css 缺少 .about-dialog');
  assert.ok(end > start, '.about-dialog 应位于 .plugins-dialog 之前');
  const block = styles.slice(start, end);
  for (const selector of [
    '.about-body',
    '.about-title',
    '.about-logo',
    '.about-rows',
    '.about-row',
    '.about-version',
  ]) {
    assert.ok(block.includes(selector), `styles.css 缺少 ${selector}`);
  }
  assert.ok(!block.includes('.about-product'), 'styles.css 不应残留未使用的 .about-product');
  assert.ok(!block.includes('.about-foot'), 'styles.css 不应残留已移除按钮的 .about-foot');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(block), '新增 .about-* 样式不应包含颜色字面量');
  assert.ok(!/rgba?\(/.test(block), '新增 .about-* 样式不应包含 rgb/rgba 字面量');
  assert.ok(!/!important/.test(block), '新增 .about-* 样式不应使用 !important');
  const fontSizeValues = [...block.matchAll(/font-size:\s*([^;]+);/g)].map((match) => match[1].trim());
  assert.ok(fontSizeValues.length > 0, '新增 .about-* 样式应包含字号声明');
  for (const value of fontSizeValues) {
    assert.match(value, /^var\(--gc-font-(title|subtitle|body|hint)\)$/, `字号必须使用四个字号 token，实际 ${value}`);
  }
  const fontFamilyValues = [...block.matchAll(/font-family:\s*([^;]+);/g)].map((match) => match[1].trim());
  for (const value of fontFamilyValues) {
    assert.match(value, /^var\(--gc-font-(ui|mono)\)$/, `字体必须使用 --gc-font-* token，实际 ${value}`);
  }
  assert.ok(
    /className="about-logo"[\s\S]{0,80}src="\.\/favicon\.svg"/.test(about),
    '产品名左侧应呈现 public/favicon.svg 的图片 logo',
  );
  assert.ok(
    /<img[\s\S]{0,120}className="about-logo"/.test(about),
    'logo 应以 <img className="about-logo"> 呈现',
  );
  const logoRule = /\.about-logo\s*\{([^}]*)\}/.exec(block);
  assert.ok(logoRule, 'styles.css 缺少 .about-logo 规则');
  assert.ok(
    !/\bborder(?:-|\b)|\bbackground(?:-|\b)/.test(logoRule[1]),
    '.about-logo 不应额外添加边框或背景',
  );
  const logoSizes = [...logoRule[1].matchAll(/(?:^|\n)\s*(width|height):\s*(\d+)px;/g)];
  assert.equal(logoSizes.length, 2, '.about-logo 应显式声明 width/height（px）');
  for (const [, prop, size] of logoSizes) {
    assert.ok(Number(size) >= 32 && Number(size) <= 36, `.about-logo ${prop} 应在 32–36px，实际 ${size}px`);
  }
  const titleRule = /\.about-title\s*\{([^}]*)\}/.exec(block);
  assert.ok(titleRule, 'styles.css 缺少 .about-title 规则');
  assert.match(titleRule[1], /display:\s*(?:inline-)?flex;/, '.about-title 应以 flex 排布 logo 与产品名');
  assert.match(titleRule[1], /align-items:\s*center;/, '.about-title 应让 logo 与产品名垂直居中对齐');
  assert.ok(
    !/\bborder(?:-|\b)|\bbackground(?:-|\b)/.test(titleRule[1]),
    '.about-title 不应额外添加边框或背景',
  );
  const rowsRule = /\.about-rows\s*\{([^}]*)\}/.exec(block);
  assert.ok(rowsRule, 'styles.css 缺少 .about-rows 规则');
  assert.ok(
    !/\bborder(?:-|\b)|\bbackground(?:-|\b)/.test(rowsRule[1]),
    '.about-rows 不应有外框或背景色',
  );
  assert.match(rowsRule[1], /padding:\s*0;/, '.about-rows 应去掉内边距以与正文左右对齐');
  assert.ok(!block.includes('.about-mark'), 'styles.css 不应残留未使用的 .about-mark');
  assert.ok(!about.includes('about-mark'), 'AboutDialog 不应再引用 .about-mark');
  assert.ok(
    !/<Icon name="info"/.test(about),
    'AboutDialog 的产品名左侧应使用 logo，而不是 info 图标',
  );
});

check('G1 package.json 注册 test:about-dialog 并纳入 test:unit', () => {
  assert.equal(pkg.scripts['test:about-dialog'], 'node tests/about-dialog.mjs');
  assert.ok(pkg.scripts['test:unit'].split(' && ').includes('npm run test:about-dialog'), 'test:unit 未包含 test:about-dialog');
});

const failed = results.filter((item) => !item.ok);
console.log(`\nabout-dialog: ${results.length - failed.length}/${results.length} checks passed`);
if (failed.length > 0) {
  console.error(`about-dialog: ${failed.length} check(s) failed: ${failed.map((item) => item.name).join(', ')}`);
  process.exit(1);
}
console.log('about-dialog: all assertions passed');
