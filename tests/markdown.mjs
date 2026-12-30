#!/usr/bin/env node
/**
 * Markdown + 内嵌 HTML 渲染与净化回归。
 *
 * 实现：src/loom/markdown.ts 是 marked + DOMPurify 的薄封装；本测试在 Node 里用 jsdom
 * 提供 DOM（先无 DOM 加载模块验证顶层安全，再配置 window/document 验证渲染）。
 *
 * 覆盖：
 *  - 常用 Markdown 语法：标题 / 段落换行 / 粗斜体 / 删除线 / 行内代码 / 围栏代码块 /
 *    引用 / 有序无序与嵌套列表 / 任务列表 / 链接 / 自动链接 / 图片 / 表格 / 水平线 / 反斜杠转义；
 *  - 内嵌 HTML 保留：span(style) / b / u / mark / br / font / div(align) / details / sub / sup 等；
 *    class / id / name / data-* 被剥离（class 可能借用应用全局 CSS 类伪造 UI）；
 *  - 代码块与行内代码里的 HTML 被转义为文本；
 *  - 净化：script / on* 事件 / javascript: / vbscript: / data:text/html / ftp 等危险协议 /
 *    嵌套绕过 / 表单与嵌入标签 / style 中的 url(javascript:) 与 expression / data:image/svg+xml 等；
 *  - 长文本（50k 混合输入）性能与纯函数一致性。
 *
 * 用法：node tests/markdown.mjs   （失败退出码 1）
 */

import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { createJiti } from 'jiti';
import { JSDOM } from 'jsdom';

const results = [];

function check(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, detail: error?.stack ?? String(error) });
    console.error(`  ✗ ${name}\n      ${error?.message ?? String(error)}`);
  }
}

/* ── 1) 无 DOM 环境：模块顶层不得崩溃；调用时明确抛错而不是返回未净化 HTML ── */

const jiti = createJiti(import.meta.url);
const markdownModule = await jiti.import('../src/loom/markdown.ts');
const renderMarkdown = markdownModule.renderMarkdown;

check('无 DOM 时加载模块不崩溃', () => {
  assert.equal(typeof renderMarkdown, 'function');
});

check('无 DOM 时调用 renderMarkdown 明确抛错（不返回未净化 HTML）', () => {
  assert.throws(() => renderMarkdown('<b>x</b>'), /DOM/);
});

/* ── 2) 配置 jsdom 全局后开始渲染测试 ── */

const dom = new JSDOM('<!doctype html><html><body></body></html>');
globalThis.window = dom.window;
globalThis.document = dom.window.document;
const doc = dom.window.document;

check('配置 jsdom 后 renderMarkdown 可用（冒烟 + 净化）', () => {
  const out = renderMarkdown('**粗** <script>alert(1)</script>');
  assert.ok(out.includes('<strong>粗</strong>'));
  assert.ok(!/<script/i.test(out));
});

check('空输入与非字符串输入返回空字符串', () => {
  assert.equal(renderMarkdown(''), '');
  assert.equal(renderMarkdown(null), '');
  assert.equal(renderMarkdown(undefined), '');
});

/* ── 3) Markdown 语法 ─────────────────────────────────────── */

check('ATX 标题 # 到 ######', () => {
  for (let level = 1; level <= 6; level += 1) {
    const out = renderMarkdown('#'.repeat(level) + ' 标题');
    assert.ok(out.includes(`<h${level}>标题</h${level}>`), `${level} 级标题应渲染为 h${level}`);
  }
  const seven = renderMarkdown('####### 不是标题');
  assert.ok(!/<h7>/i.test(seven));
  assert.ok(seven.includes('<p>####### 不是标题</p>'));
});

check('标题内联语法与收尾 #', () => {
  const out = renderMarkdown('## 含 **粗** 与 `code` ##');
  assert.ok(out.includes('<h2>'));
  assert.ok(out.includes('<strong>粗</strong>'));
  assert.ok(out.includes('<code>code</code>'));
  assert.ok(!out.includes('##</h2>'), '收尾的 ## 不应出现在标题文本里');
});

check('段落与段内单换行（<br>）', () => {
  const out = renderMarkdown('第一行\n第二行\n\n第二段');
  assert.ok(out.includes('<p>第一行<br>第二行</p>'));
  assert.ok(out.includes('<p>第二段</p>'));
  assert.equal((out.match(/<p>/g) || []).length, 2);
});

check('粗体 / 斜体 / 删除线', () => {
  assert.ok(renderMarkdown('**粗体**').includes('<strong>粗体</strong>'));
  assert.ok(renderMarkdown('__粗体__').includes('<strong>粗体</strong>'));
  assert.ok(renderMarkdown('*斜体*').includes('<em>斜体</em>'));
  assert.ok(renderMarkdown('_斜体_').includes('<em>斜体</em>'));
  assert.ok(renderMarkdown('~~删除线~~').includes('<del>删除线</del>'));
});

check('嵌套强调与下划线词内不解析', () => {
  const nested = renderMarkdown('**粗 *斜* 体**');
  assert.ok(nested.includes('<strong>粗 <em>斜</em> 体</strong>'));
  const snake = renderMarkdown('snake_case_name 与 2 * 3 = 6');
  assert.ok(snake.includes('snake_case_name'));
  assert.ok(!snake.includes('<em>'), '下划线在词内不应被当作强调');
});

check('行内代码：不解析强调，内容转义', () => {
  const emphasis = renderMarkdown('行内 `**不是粗体**` 结束');
  assert.ok(emphasis.includes('<code>**不是粗体**</code>'));
  assert.ok(!emphasis.includes('<strong>'));
  const html = renderMarkdown('行内 `<b>粗</b>` 结束');
  assert.ok(html.includes('<code>&lt;b&gt;粗&lt;/b&gt;</code>'));
  assert.ok(!html.includes('<b>粗</b>'), '行内代码里的 <b> 不应变成真实标签');
});

check('链接：标题 / 相对路径 / 查询串转义', () => {
  const out = renderMarkdown('[文本](https://example.com "标题")');
  assert.ok(out.includes('<a href="https://example.com" title="标题">文本</a>'));
  const relative = renderMarkdown('[相对](/docs/a?x=1&y=2)');
  assert.ok(relative.includes('href="/docs/a?x=1&amp;y=2"'));
  assert.ok(relative.includes('>相对</a>'));
});

check('自动链接：URL 与邮箱', () => {
  const url = renderMarkdown('<https://example.com/a>');
  assert.ok(url.includes('href="https://example.com/a"'));
  assert.ok(url.includes('>https://example.com/a</a>'));
  const mail = renderMarkdown('<a@b.example>');
  assert.ok(mail.includes('href="mailto:a@b.example"'));
  assert.ok(mail.includes('>a@b.example</a>'));
});

check('图片：外链 / 相对路径 / title', () => {
  const out = renderMarkdown('![图](https://example.com/a.png "标题")');
  assert.ok(out.includes('<img src="https://example.com/a.png" alt="图" title="标题">'));
  const relative = renderMarkdown('![图](assets/a.png)');
  assert.ok(relative.includes('src="assets/a.png"'));
  assert.ok(relative.includes('alt="图"'));
});

check('Markdown 语法里的危险链接与图片被净化', () => {
  const link = renderMarkdown('[点](javascript:alert(1))');
  assert.ok(!/javascript:/i.test(link));
  assert.ok(link.includes('点'));
  assert.ok(!link.includes('href='), '危险 href 应被移除，而不是保留在 <a> 上');
  const img = renderMarkdown('![x](javascript:alert(1))');
  assert.ok(!/javascript:/i.test(img));
  assert.ok(img.includes('alt="x"'));
  assert.ok(!img.includes('src='), '危险 src 应被移除');
});

check('无序列表（-、*、+）', () => {
  const dash = renderMarkdown('- 甲\n- 乙\n- 丙');
  assert.ok(dash.includes('<ul>'));
  assert.ok(dash.includes('<li>甲</li>'));
  assert.ok(dash.includes('<li>乙</li>'));
  assert.ok(dash.includes('<li>丙</li>'));
  assert.ok(!dash.includes('<p>'), '紧凑列表项不应被 <p> 包裹');
  assert.ok(renderMarkdown('* 星').includes('<li>星</li>'));
  assert.ok(renderMarkdown('+ 加').includes('<li>加</li>'));
});

check('有序列表与起始序号', () => {
  const out = renderMarkdown('1. 一\n2. 二');
  assert.ok(out.includes('<ol>'));
  assert.ok(out.includes('<li>一</li>'));
  assert.ok(out.includes('<li>二</li>'));
  const start = renderMarkdown('3. 三\n4. 四');
  assert.ok(start.includes('<ol start="3">'));
  assert.ok(start.includes('<li>三</li>'));
  assert.ok(start.includes('<li>四</li>'));
});

check('嵌套列表（无序与有序）', () => {
  const unordered = renderMarkdown('- 甲\n  - 乙\n    - 丙');
  assert.equal((unordered.match(/<ul>/g) || []).length, 3);
  const compact = unordered.replace(/\n/g, '');
  assert.ok(compact.includes('<li>乙<ul><li>丙</li></ul></li>'), '应形成 甲 > 乙 > 丙 的嵌套列表');
  const ordered = renderMarkdown('1. 甲\n    1. 乙');
  assert.equal((ordered.match(/<ol>/g) || []).length, 2);
  assert.ok(ordered.replace(/\n/g, '').includes('<li>甲<ol><li>乙</li></ol></li>'));
});

check('任务列表：禁用复选框与勾选状态', () => {
  const out = renderMarkdown('- [x] 完成\n- [ ] 待办\n- [X] 大写');
  const inputs = out.match(/<input\b[^>]*>/g) || [];
  assert.equal(inputs.length, 3, '三个任务项都应生成复选框');
  for (const input of inputs) {
    assert.ok(input.includes('type="checkbox"'), `复选框应有 type=checkbox：${input}`);
    assert.ok(input.includes('disabled'), `复选框应禁用：${input}`);
    assert.ok(!/on[a-z]+\s*=/i.test(input), `复选框不应带事件属性：${input}`);
  }
  assert.equal(inputs.filter((input) => input.includes('checked')).length, 2, '[x] 与 [X] 应被勾选');
  assert.ok(out.includes('完成') && out.includes('待办') && out.includes('大写'));
  const host = doc.createElement('div');
  host.innerHTML = out;
  const boxes = host.querySelectorAll('input[type="checkbox"]');
  assert.equal(boxes.length, 3);
  assert.ok(boxes[0].disabled && boxes[0].checked);
  assert.ok(boxes[1].disabled && !boxes[1].checked);
  assert.ok(boxes[2].disabled && boxes[2].checked);
});

check('引用与嵌套引用', () => {
  const out = renderMarkdown('> 引用 **粗**');
  assert.ok(out.includes('<blockquote>'));
  assert.ok(out.includes('<p>引用 <strong>粗</strong></p>'));
  const nested = renderMarkdown('> 一层\n> > 二层');
  assert.equal((nested.match(/<blockquote>/g) || []).length, 2);
  assert.ok(nested.includes('一层') && nested.includes('二层'));
});

check('围栏代码块：HTML 转义（class 已剥离，language-* 不再保留）', () => {
  const js = renderMarkdown(['```js', 'const a = 1 < 2;', '```'].join('\n'));
  assert.ok(js.includes('<pre><code>'), '代码块仍渲染为 pre > code');
  assert.ok(!/class=/.test(js), 'code 的 language-js class 应被剥离');
  assert.ok(js.includes('const a = 1 &lt; 2;'));
  assert.ok(!js.includes('1 < 2;'), '代码内容应转义 <');
  const html = renderMarkdown(['```html', '<b>粗</b>', '```'].join('\n'));
  assert.ok(html.includes('&lt;b&gt;粗&lt;/b&gt;'));
  assert.ok(!html.includes('<b>粗</b>'), '围栏代码块里的 <b> 不应变成真实标签');
});

check('未闭合围栏代码块安全', () => {
  const out = renderMarkdown(['```', '<b>x</b>', '未闭合'].join('\n'));
  assert.ok(out.includes('<pre><code>'));
  assert.ok(out.includes('&lt;b&gt;x&lt;/b&gt;'));
  assert.ok(out.includes('未闭合'));
  assert.ok(!out.includes('<b>x</b>'));
});

check('GFM 表格：对齐、行内语法、单元格 HTML', () => {
  const out = renderMarkdown([
    '| 左 | 中 | 右 |',
    '| :--- | :---: | ---: |',
    '| a | **b** | `c` |',
    '| <span style="color:red">红</span> | <b>粗</b> | 普通 |',
  ].join('\n'));
  assert.ok(out.includes('<table>'));
  assert.ok(out.includes('<thead>'));
  assert.ok(out.includes('<tbody>'));
  assert.ok(out.includes('<th align="left">左</th>'));
  assert.ok(out.includes('<th align="center">中</th>'));
  assert.ok(out.includes('<th align="right">右</th>'));
  assert.ok(out.includes('<td align="left">a</td>'));
  assert.ok(out.includes('<td align="center"><strong>b</strong></td>'));
  assert.ok(out.includes('<td align="right"><code>c</code></td>'));
  assert.ok(out.includes('<span style="color: red">红</span>'));
  assert.ok(out.includes('<td align="center"><b>粗</b></td>'));
  assert.ok(out.includes('<td align="right">普通</td>'));
  assert.equal((out.match(/<td\b/g) || []).length, 6);
  const plain = renderMarkdown('| A | B |\n| --- | --- |\n| 1 | 2 |');
  assert.ok(plain.includes('<th>A</th>'));
  assert.ok(plain.includes('<th>B</th>'));
  assert.ok(!/<th[^>]*align=/.test(plain), '没有冒号对齐时不输出 align');
});

check('水平线 --- / *** / ___', () => {
  const out = renderMarkdown('---\n\n***\n\n___');
  assert.equal((out.match(/<hr>/g) || []).length, 3);
});

check('反斜杠转义常见字符', () => {
  const out = renderMarkdown('\\*不是斜体\\* 和 \\# 井号 和 \\[方括号\\]');
  assert.ok(out.includes('*不是斜体*'));
  assert.ok(out.includes('# 井号'));
  assert.ok(out.includes('[方括号]'));
  assert.ok(!out.includes('<em>'));
  assert.ok(!out.includes('<h1>'));
});

check('文本节点实体转义（< > &）', () => {
  const out = renderMarkdown('a < b 且 5 > 3 且 a & b');
  assert.ok(out.includes('a &lt; b'));
  assert.ok(out.includes('5 &gt; 3'));
  assert.ok(out.includes('a &amp; b'));
  assert.ok(!out.includes('a < b'));
});

/* ── 4) 内嵌 HTML 保留与属性约束 ───────────────────────────── */

check('内嵌行内 HTML：span(style) / b / u / mark / sub / sup / br 保留', () => {
  const out = renderMarkdown('<span style="color:red">红</span> 与 <b>粗</b> 与 <u>下划线</u> 与 <mark>高亮</mark> 与 <sub>下</sub><sup>上</sup>');
  assert.ok(out.includes('<span style="color: red">红</span>'));
  assert.ok(out.includes('<b>粗</b>'));
  assert.ok(out.includes('<u>下划线</u>'));
  assert.ok(out.includes('<mark>高亮</mark>'));
  assert.ok(out.includes('<sub>下</sub>'));
  assert.ok(out.includes('<sup>上</sup>'));
  const br = renderMarkdown('第一行<br>第二行');
  assert.ok(br.includes('<br>'));
  assert.ok(br.includes('第一行') && br.includes('第二行'));
});

check('内嵌 HTML：font / div(align) / details(open) / summary 保留', () => {
  const font = renderMarkdown('<font color="blue" size="4" face="Arial">字</font>');
  assert.ok(font.includes('<font color="blue" size="4" face="Arial">字</font>'));
  const div = renderMarkdown('<div align="center">居中</div>');
  assert.ok(div.includes('<div align="center">居中</div>'));
  const details = renderMarkdown('<details open><summary>标题</summary>内容</details>');
  assert.ok(/<details\b[^>]*open/.test(details));
  assert.ok(details.includes('<summary>标题</summary>'));
  assert.ok(details.includes('内容'));
});

check('内嵌 <a target="_blank"> 保留并补 rel="noopener noreferrer"', () => {
  const out = renderMarkdown('<a href="https://example.com" target="_blank" rel="noopener">外链</a>');
  assert.ok(/<a\b[^>]*target="_blank"/.test(out));
  assert.ok(/<a\b[^>]*rel="noopener noreferrer"/.test(out));
  assert.ok(out.includes('href="https://example.com"'));
  assert.ok(out.includes('>外链</a>'));
});

check('引号属性逃逸被约束：title 里的引号不会变成新属性', () => {
  const out = renderMarkdown('<a title="&quot; onmouseover=&quot;x" href="https://example.com">链接</a>');
  assert.ok(!/"\s+onmouseover\s*=/i.test(out), '不应出现裸引号引出的 onmouseover 属性');
  const host = doc.createElement('div');
  host.innerHTML = out;
  const a = host.querySelector('a');
  assert.ok(a, 'a 标签应保留');
  assert.equal(a.hasAttribute('onmouseover'), false);
  assert.equal(a.getAttribute('title'), '" onmouseover="x');
  assert.equal(a.getAttribute('href'), 'https://example.com');
  assert.ok(out.includes('>链接</a>'));
});

check('class / id / name / data-* 等白名单外属性被移除', () => {
  const out = renderMarkdown('<span id="x" class="ok" data-x="1" style="color: red" title="t">正文</span>');
  assert.ok(!/class=/.test(out), 'class 不应被保留（避免借用应用全局 CSS 类伪造 UI）');
  assert.ok(out.includes('style="color: red"'));
  assert.ok(out.includes('title="t"'));
  assert.ok(out.includes('正文'));
  assert.ok(!/\bid="x"/.test(out), 'id 不应被保留');
  assert.ok(!/data-x/.test(out), 'data-* 不应被保留');
  const named = renderMarkdown('<div name="x" id="y">内容</div>');
  assert.ok(!/\bname="/.test(named));
  assert.ok(!/\bid="/.test(named));
  assert.ok(named.includes('内容'));
  // 典型 L4 场景：内嵌 HTML 试图借用应用全局 CSS 类伪装成菜单 / 遮挡层。
  const spoof = renderMarkdown('<div class="loom-menu" style="position: fixed; color: red">伪装菜单</div>');
  assert.ok(!/class=/.test(spoof), '伪造菜单使用的 class 应被剥离');
  assert.ok(!/position/.test(spoof), 'position 声明仍应被剥离');
  assert.ok(spoof.includes('<div') && spoof.includes('style="color: red"') && spoof.includes('伪装菜单'));
});

check('代码块与行内代码里的 <b> 被转义为文本', () => {
  const out = renderMarkdown('正文 `<b>行内</b>`\n\n```html\n<b>代码块</b>\n```');
  assert.ok(out.includes('&lt;b&gt;行内&lt;/b&gt;'));
  assert.ok(out.includes('&lt;b&gt;代码块&lt;/b&gt;'));
  assert.ok(!/<b>(行内|代码块)<\/b>/.test(out));
});

/* ── 5) 净化（XSS） ───────────────────────────────────────── */

check('script 标签（含内容、大小写）被移除', () => {
  const out = renderMarkdown('hello <script>alert(1)</script> world');
  assert.ok(!/<script/i.test(out));
  assert.ok(!out.includes('alert(1)'));
  assert.ok(out.includes('hello') && out.includes('world'));
  const upper = renderMarkdown('<SCRIPT SRC="x.js">alert(1)</SCRIPT>');
  assert.ok(!/script/i.test(upper));
  assert.ok(!upper.includes('alert(1)'));
  const inline = renderMarkdown('<b>前</b><ScRiPt>alert(1)</sCrIpT><i>后</i>');
  assert.ok(!/script/i.test(inline));
  assert.ok(!inline.includes('alert(1)'));
  assert.ok(inline.includes('<b>前</b>') && inline.includes('<i>后</i>'), '脚本前后的正常标签应保留');
});

check('img onerror（含大小写混写）被移除', () => {
  const out = renderMarkdown('<img src=x onerror=alert(1)>');
  assert.ok(!/onerror/i.test(out));
  assert.ok(!out.includes('alert(1)'));
  assert.ok(out.includes('<img src="x">'));
  const upper = renderMarkdown('<IMG SRC=x OnErRoR=alert(1)>');
  assert.ok(!/onerror/i.test(upper));
  assert.ok(upper.includes('src="x"'));
});

check('onclick 等 on* 事件属性被移除', () => {
  const cases = [
    '<b onclick="alert(1)">x</b>',
    '<span onmouseover="alert(1)">x</span>',
    '<div onfocus="alert(1)" tabindex="0">x</div>',
    '<details open ontoggle="alert(1)"><summary>s</summary></details>',
  ];
  for (const source of cases) {
    const out = renderMarkdown(source);
    assert.ok(!/\son[a-z]+\s*=/i.test(out), `不应保留事件属性：${out}`);
    assert.ok(!out.includes('alert(1)'), `不应保留事件脚本：${out}`);
  }
  const b = renderMarkdown('<b onclick="alert(1)">x</b>');
  assert.ok(b.includes('<b>x</b>'));
  assert.ok(!b.includes('tabindex'));
});

check('javascript: / vbscript: / data:text/html 链接被移除（含大小写、实体、制表符）', () => {
  const payloads = [
    '<a href="javascript:alert(1)">点</a>',
    '<a href="JaVaScRiPt:alert(1)">点</a>',
    '<a href="&#106;avascript:alert(1)">点</a>',
    '<a href="java&#x09;script:alert(1)">点</a>',
    '<a href="vbscript:msgbox(1)">点</a>',
    '<a href="data:text/html,<script>alert(1)</script>">点</a>',
  ];
  for (const source of payloads) {
    const out = renderMarkdown(source);
    assert.ok(!/javascript:/i.test(out), `不应保留 javascript: 协议：${out}`);
    assert.ok(!/vbscript:/i.test(out), `不应保留 vbscript: 协议：${out}`);
    assert.ok(!/data:text\/html/i.test(out), `不应保留 data:text/html：${out}`);
    assert.ok(!/<script/i.test(out));
    assert.ok(out.includes('点'), '链接文本应保留');
    assert.ok(!out.includes('href='), `危险 href 应整体移除：${out}`);
  }
});

check('白名单外协议（ftp / callto / sms）被移除，tel / mailto 保留', () => {
  for (const source of [
    '<a href="ftp://example.com/x">点</a>',
    '<a href="callto:12345">点</a>',
    '<a href="sms:123">点</a>',
  ]) {
    const out = renderMarkdown(source);
    assert.ok(!out.includes('href='), `协议应被移除：${out}`);
    assert.ok(out.includes('点'));
  }
  const tel = renderMarkdown('<a href="tel:+123456">电话</a>');
  assert.ok(tel.includes('href="tel:+123456"'));
  const mail = renderMarkdown('<a href="mailto:a@b.example">邮件</a>');
  assert.ok(mail.includes('href="mailto:a@b.example"'));
});

check('style 危险声明被清理（url(javascript:) / expression / background-image / @import / position）', () => {
  const urlJs = renderMarkdown('<span style="background:url(javascript:alert(1)); color: blue">x</span>');
  assert.ok(!/javascript:/i.test(urlJs));
  assert.ok(!/url\(/i.test(urlJs));
  assert.ok(urlJs.includes('style="color: blue"'), `只应保留安全声明：${urlJs}`);

  const expr = renderMarkdown('<span style="color: expression(alert(1))">x</span>');
  assert.ok(!/expression/i.test(expr));
  assert.ok(!expr.includes('style='));
  assert.ok(expr.includes('x'));

  const bg = renderMarkdown('<span style="background-image: url(https://evil.example/x.png); font-weight: bold">x</span>');
  assert.ok(!bg.includes('background-image'));
  assert.ok(!bg.includes('evil.example'));
  assert.ok(bg.includes('font-weight: bold'));

  const importAndPosition = renderMarkdown('<span style="color: red; @import: url(https://evil.example/x.css); position: fixed">x</span>');
  assert.ok(importAndPosition.includes('style="color: red"'));
  assert.ok(!importAndPosition.includes('@import'));
  assert.ok(!importAndPosition.includes('position'));
  assert.ok(!importAndPosition.includes('evil.example'));

  const backslash = renderMarkdown('<span style="background: u\\72l(javascript:alert(1)); color: red">x</span>');
  assert.ok(!backslash.includes('javascript'));
  assert.ok(!/\\/.test(backslash));
  assert.ok(backslash.includes('style="color: red"'));
});

check('style 安全声明保留（颜色 / 字体 / 间距 / 边框 / 圆角 / 渐变，!important 规则）', () => {
  const out = renderMarkdown('<span style="color: red; background-color: rgb(255, 0, 0); font-size: 18px; font-weight: bold; font-style: italic; font-family: Arial, sans-serif; text-decoration: underline; text-align: center; line-height: 1.5; letter-spacing: 1px; margin: 4px 8px; padding: 2px 6px; border: 1px solid #f00; border-radius: 4px">x</span>');
  const expected = [
    'color: red', 'background-color: rgb(255, 0, 0)', 'font-size: 18px', 'font-weight: bold',
    'font-style: italic', 'font-family: Arial, sans-serif', 'text-decoration: underline',
    'text-align: center', 'line-height: 1.5', 'letter-spacing: 1px', 'margin: 4px 8px',
    'padding: 2px 6px', 'border: 1px solid #f00', 'border-radius: 4px',
  ];
  for (const declaration of expected) {
    assert.ok(out.includes(declaration), `style 应保留 ${declaration}：${out}`);
  }
  const gradient = renderMarkdown('<span style="background: linear-gradient(90deg, #f00, #00f); font-weight: bold !important">x</span>');
  assert.ok(gradient.includes('linear-gradient(90deg, #f00, #00f)'));
  assert.ok(gradient.includes('font-weight: bold'));
  assert.ok(!/important/i.test(gradient), '!important 应被去掉');
  const font = renderMarkdown('<span style="font-family: \'Segoe UI\', Arial; color: red">x</span>');
  assert.ok(font.includes("font-family: 'Segoe UI', Arial"));
  assert.ok(font.includes('color: red'));
});

check('img data URI：仅允许位图 base64，拒绝 svg / html / 非 base64', () => {
  const png = renderMarkdown('<img src="data:image/png;base64,iVBORw0KGgo=">');
  assert.ok(png.includes('src="data:image/png;base64,iVBORw0KGgo="'));
  const jpeg = renderMarkdown('<img src="data:image/jpeg;base64,/9j/4AAQ=">');
  assert.ok(jpeg.includes('src="data:image/jpeg;base64,/9j/4AAQ="'));
  const gif = renderMarkdown('<img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7">');
  assert.ok(gif.includes('src="data:image/gif;base64,R0lGODlh'));
  const webp = renderMarkdown('<img src="data:image/webp;base64,UklGRg==">');
  assert.ok(webp.includes('src="data:image/webp;base64,UklGRg=="'));
  const svg = renderMarkdown('<img src="data:image/svg+xml;base64,PHN2Zz4=">');
  assert.ok(!/data:/i.test(svg), 'data:image/svg+xml 不应保留');
  assert.ok(!/svg/i.test(svg));
  const html = renderMarkdown('<img src="data:text/html;base64,PHNjcmlwdD4=">');
  assert.ok(!/data:text/i.test(html));
  const invalid = renderMarkdown('<img src="data:image/png;base64,PHN2 zz4=">');
  assert.ok(!/data:/i.test(invalid), '含空白的非法 base64 载荷不应保留');
  const http = renderMarkdown('<img src="https://example.com/a.png">');
  assert.ok(http.includes('src="https://example.com/a.png"'));
  const relative = renderMarkdown('<img src="assets/a.png">');
  assert.ok(relative.includes('src="assets/a.png"'));
});

check('svg / math / iframe / object / embed 整体移除', () => {
  const svg = renderMarkdown('<svg onload=alert(1)><circle r="10"/></svg>');
  assert.ok(!/<svg/i.test(svg));
  assert.ok(!/onload/i.test(svg));
  assert.ok(!/alert\(1\)/.test(svg));
  assert.ok(!svg.includes('circle'), 'svg 子内容应一并移除');
  const math = renderMarkdown('<math><mtext><img src=x onerror=alert(1)></mtext></math>');
  assert.ok(!/<math/i.test(math));
  assert.ok(!/onerror/i.test(math));
  assert.ok(!/alert\(1\)/.test(math));
  const iframe = renderMarkdown('<iframe src="https://evil.example">fallback</iframe>');
  assert.ok(!/<iframe/i.test(iframe));
  assert.ok(!iframe.includes('evil.example'));
  assert.ok(!iframe.includes('fallback'));
  const object = renderMarkdown('<object data="https://evil.example/x"></object>');
  assert.ok(!/<object/i.test(object));
  assert.ok(!object.includes('evil.example'));
  const embed = renderMarkdown('<embed src="https://evil.example/x">');
  assert.ok(!/<embed/i.test(embed));
  assert.ok(!embed.includes('evil.example'));
});

check('form / button / textarea / select 标签及内容移除', () => {
  const form = renderMarkdown('<form action="https://evil.example"><input type="text" name="a"><button>go</button></form>');
  assert.ok(!/<(form|input|button|select|textarea)\b/i.test(form));
  assert.ok(!form.includes('evil.example'));
  assert.ok(!form.includes('go'));
  const button = renderMarkdown('<button onclick="alert(1)">点我</button>');
  assert.ok(!/<button/i.test(button));
  assert.ok(!button.includes('alert(1)'));
  assert.ok(!button.includes('点我'));
  const textarea = renderMarkdown('<textarea>hello</textarea>');
  assert.ok(!/<textarea/i.test(textarea));
  assert.ok(!textarea.includes('hello'));
  const select = renderMarkdown('<select><option>选项</option></select>');
  assert.ok(!/<(select|option)/i.test(select));
  assert.ok(!select.includes('选项'));
});

check('非任务 input 被移除；任务复选框保留且事件属性移除', () => {
  const text = renderMarkdown('<input type="text" onclick="alert(1)">');
  assert.ok(!/<input/i.test(text));
  assert.ok(!text.includes('alert(1)'));
  const noDisabled = renderMarkdown('<input type="checkbox" checked>');
  assert.ok(!/<input/i.test(noDisabled), '未禁用的 input 不应保留');
  const password = renderMarkdown('<input type="password" value="secret">');
  assert.ok(!/<input/i.test(password));
  assert.ok(!password.includes('secret'));
  const allowed = renderMarkdown('<input type="checkbox" disabled onclick="alert(1)" checked>');
  assert.ok(/<input\b[^>]*type="checkbox"/.test(allowed));
  assert.ok(/<input\b[^>]*disabled/.test(allowed));
  assert.ok(/<input\b[^>]*checked/.test(allowed));
  assert.ok(!/onclick/i.test(allowed));
  assert.ok(!allowed.includes('alert(1)'));
});

check('link / meta / base 被移除', () => {
  const out = renderMarkdown('<link rel="stylesheet" href="https://evil.example/x.css">\n<meta http-equiv="refresh" content="0;url=https://evil.example/">\n<base href="https://evil.example/">');
  assert.ok(!/<(link|meta|base)\b/i.test(out));
  assert.ok(!out.includes('evil.example'));
  assert.ok(!out.includes('<link'));
});

check('嵌套绕过与畸形标签不产生脚本', () => {
  const nested = renderMarkdown('<scr<script>ipt>alert(1)</scr</script>ipt>');
  assert.ok(!/<script/i.test(nested), `不应出现 script 标签：${nested}`);
  assert.ok(!nested.includes('alert(1)'));
  assert.ok(nested.includes('&lt;script&gt;'), '畸形标签应转义为可见文本');
  const double = renderMarkdown('<<script>script>alert(1)</script>');
  assert.ok(!/<script/i.test(double));
  assert.ok(!double.includes('alert(1)'));
});

check('HTML 注释（含其中的脚本）被移除', () => {
  const out = renderMarkdown('前<!-- comment -->中<!-- <script>alert(1)</script> -->后');
  assert.ok(!out.includes('comment'));
  assert.ok(!/script/i.test(out));
  assert.ok(!out.includes('alert(1)'));
  assert.ok(out.includes('前') && out.includes('中') && out.includes('后'));
});

check('mXSS 常见载荷不残留危险内容', () => {
  const payloads = [
    '<math><mtext><table><mglyph><style><!--</style><img title="--><img src=1 onerror=alert(1)>">',
    '<noscript><p title="</noscript><img src=x onerror=alert(1)>">',
    '<form><math><mtext></form><form><mglyph><style></math><img src onerror=alert(1)>',
    '<svg><p><style><a id="</style><img src=1 onerror=alert(1)>">',
  ];
  for (const source of payloads) {
    const out = renderMarkdown(source);
    assert.ok(!/\son[a-z]+\s*=/i.test(out), `不应保留事件属性：${out}`);
    assert.ok(!/alert\(1\)/.test(out), `不应保留事件脚本：${out}`);
    assert.ok(!/<(script|iframe|svg|math|style|form)\b/i.test(out), `不应保留危险标签：${out}`);
  }
});

check('净化后 DOM 整体审核：无危险元素 / 无 on* 属性 / 无危险协议', () => {
  const payloads = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '<a href="javascript:alert(1)">a</a>',
    '<a href="data:text/html;base64,PHNjcmlwdD4=">b</a>',
    '<svg onload=alert(1)><circle/></svg>',
    '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
    '<form action="https://evil.example"><input name="x" value="y"><button>btn</button></form>',
    '<div onmouseover="alert(1)" style="background:url(javascript:alert(1)); position: fixed">d</div>',
    '<details open ontoggle="alert(1)"><summary>s</summary></details>',
    '<a href="https://example.com" target="_blank">link</a>',
    '<img src="data:image/svg+xml;base64,PHN2Zz4=">',
    '<span style="color: red">keep</span>',
  ];
  const out = renderMarkdown(payloads.join('\n\n'));
  assert.ok(!/javascript:|vbscript:|onerror|onload|ontoggle|onmouseover|srcdoc|formaction/i.test(out));
  const host = doc.createElement('div');
  host.innerHTML = out;
  const forbidden = host.querySelector('script,iframe,object,embed,form,button,textarea,select,svg,math,link,meta,base');
  assert.equal(forbidden, null, `输出中不应存在危险元素：${forbidden?.outerHTML ?? ''}`);
  for (const el of Array.from(host.querySelectorAll('*'))) {
    for (const attr of Array.from(el.attributes)) {
      assert.ok(!/^on/i.test(attr.name), `不应存在事件属性 ${attr.name}`);
      assert.ok(!/^(srcdoc|formaction|id|name)$/i.test(attr.name), `不应存在属性 ${attr.name}`);
    }
    const tag = el.tagName.toUpperCase();
    if (tag === 'INPUT') {
      assert.equal(el.getAttribute('type'), 'checkbox');
      assert.ok(el.hasAttribute('disabled'));
    }
    if (tag === 'A' && el.hasAttribute('href')) {
      const href = el.getAttribute('href');
      assert.ok(!/^(javascript|data|vbscript):/i.test(href), `危险 href：${href}`);
    }
    if (tag === 'IMG' && el.hasAttribute('src')) {
      const src = el.getAttribute('src');
      assert.ok(!/^(javascript|vbscript):/i.test(src), `危险 src：${src}`);
      if (/^data:/i.test(src)) {
        assert.ok(/^data:image\/(png|jpeg|gif|webp);base64,/i.test(src), `只允许位图 data URI：${src}`);
      }
    }
    if (el.hasAttribute('style')) {
      const style = el.getAttribute('style') || '';
      assert.ok(!/url\(|javascript|expression|position/i.test(style), `style 中不应残留危险声明：${style}`);
    }
  }
  const keep = host.querySelector('span');
  assert.ok(keep && keep.textContent === 'keep');
  assert.equal(keep.getAttribute('style'), 'color: red');
  const link = host.querySelector('a[target="_blank"]');
  assert.ok(link, '普通外链应保留');
  assert.equal(link.getAttribute('rel'), 'noopener noreferrer');
});

/* ── 6) 性能与纯函数一致性 ─────────────────────────────────── */

check('长文本（约 50k 混合输入）在合理时间内完成并被净化', () => {
  const unit = [
    '## 长文本性能标题',
    '',
    '这是一段 **粗体**、*斜体*、~~删除~~、`行内 <b>code</b>` 与 [链接](https://example.com/a?b=1&c=2 "标题")，还有 <span style="color:red">红色</span>。',
    '',
    '- 列表项一',
    '- 列表项二',
    '  - 嵌套项',
    '',
    '| 列一 | 列二 |',
    '| :--- | ---: |',
    '| 甲 | 乙 |',
    '',
    '> 引用内容',
    '',
    '```js',
    'const x = 1 < 2; // <b>not html</b>',
    '```',
    '',
    '<img src=x onerror=alert(1)> <script>alert(1)</script>',
    '',
    '<div align="center">居中内容</div>',
    '',
  ].join('\n');
  let long = '';
  while (long.length < 50_000) long += unit;
  assert.ok(long.length >= 50_000);
  const started = performance.now();
  const out = renderMarkdown(long);
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 5000, `50k 长文本渲染耗时过长：${elapsed.toFixed(1)}ms`);
  assert.ok(out.length > 30000, `长文本输出过短：${out.length}`);
  assert.ok(out.includes('<h2>长文本性能标题</h2>'));
  assert.ok(out.includes('<table>'));
  assert.ok(out.includes('&lt;b&gt;code&lt;/b&gt;'));
  assert.ok(!/<script/i.test(out));
  assert.ok(!/onerror/i.test(out));
  assert.ok(!out.includes('alert(1)'));
  const again = renderMarkdown(long);
  assert.equal(again, out, 'renderMarkdown 应为纯函数（同输入得到同输出）');
});

/* ── 汇总 ─────────────────────────────────────────────────── */

console.log('\nMarkdown + 内嵌 HTML 渲染与净化回归：\n');
for (const result of results) {
  console.log(`  ${result.ok ? '✓' : '✗'} ${result.name}`);
  if (!result.ok) console.log(`    ${result.detail}`);
}
const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length} 通过 / ${failed.length} 失败 / 共 ${results.length}\n`);
if (failed.length > 0) process.exitCode = 1;
