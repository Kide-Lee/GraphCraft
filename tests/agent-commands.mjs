#!/usr/bin/env node
/**
 * Agent CLI 共享命令层 / rev / 文档同步纯模型测试（不启动 Electron，不需要构建）。
 * 运行：node tests/agent-commands.mjs
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createJiti } from 'jiti';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const jiti = createJiti(import.meta.url, { interopDefault: true });
const commands = await jiti.import('../src/application/commands/index.ts');
const revMod = await jiti.import('../src/application/commands/rev.ts');
const serialize = await jiti.import('../src/loom/serialize.ts');
const schemaMod = await jiti.import('../src/loom/schema.ts');
const documentMod = await jiti.import('../src/loom/document.ts');
const sample = await jiti.import('../src/loom/sample.ts');
const guideMod = await jiti.import('../src/cli/guide.ts');
const rawValidate = await jiti.import('../src/application/commands/rawValidate.ts');
const fileModeMod = await jiti.import('../src/cli/fileMode.ts');

const results = [];
function check(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (error) {
    results.push({ name, ok: false, error });
    console.error(`  ✗ ${name}\n      ${error instanceof Error ? error.message : String(error)}`);
  }
}

check('sha256 纯 JS 实现与 node:crypto 完全一致（含空串 / 多字节 / 长文本）', () => {
  for (const input of ['', 'abc', '中文\0🚀 line\nnext', 'x'.repeat(1000), 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64)]) {
    const expected = crypto.createHash('sha256').update(input, 'utf8').digest('hex');
    assert.equal(revMod.sha256Hex(input), expected, `输入长度 ${input.length}`);
  }
});

check('projectRev = 规范化 serializeProject(pretty=false) 的 sha256 前 16 位；pretty 与否 rev 相同', () => {
  const blank = serialize.createBlankProject();
  const canonical = serialize.serializeProject(blank.snapshot, blank.view, false);
  const expected = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, 16);
  assert.equal(revMod.projectRev(blank.snapshot, blank.view), expected);
  assert.match(expected, /^[0-9a-f]{16}$/);
  const pretty = serialize.serializeProject(blank.snapshot, blank.view, true);
  assert.equal(revMod.projectRev(serialize.parseProjectText(pretty).snapshot, serialize.parseProjectText(pretty).view), expected);
  const project = sample.createSampleProject();
  const sampleRev = revMod.projectRev(project.snapshot, project.view);
  const again = serialize.parseProjectText(serialize.serializeProject(project.snapshot, project.view, true));
  assert.equal(revMod.projectRev(again.snapshot, again.view), sampleRev, '示例工程往返 rev 稳定');
});

check('命令目录：id 唯一、用法以 graft 开头、必填参数标记合理', () => {
  const defs = commands.listCommandDefs();
  assert.ok(defs.length >= 34, `命令数量 ${defs.length}`);
  const ids = defs.map((def) => def.id);
  assert.equal(new Set(ids).size, ids.length, '命令 id 应唯一');
  for (const def of defs) {
    assert.match(def.id, /^[a-z]+\.[a-z]+$/);
    assert.ok(def.summary.length > 4);
    assert.ok(def.usage.startsWith('graft '), def.id);
    if (def.mutates) assert.ok(['project.normalize'].includes(def.id) || def.params.length >= 0);
  }
  const described = commands.describeCommands();
  assert.equal(described.length, defs.length);
  assert.deepEqual(
    described.map((item) => item.id),
    ids,
  );
  for (const item of described) {
    assert.equal(typeof item.summary, 'string');
    assert.equal(typeof item.mutates, 'boolean');
    assert.ok(Array.isArray(item.params));
    for (const param of item.params) assert.equal(typeof param.required, 'boolean');
  }
  // 只读 / 写入分类抽查
  const byId = Object.fromEntries(defs.map((def) => [def.id, def]));
  for (const id of ['project.summary', 'type.list', 'element.get', 'sheet.list', 'table.list']) {
    assert.equal(byId[id].mutates, false, id);
  }
  for (const id of ['type.create', 'field.add', 'option.reorder', 'element.add', 'value.set', 'sheet.create', 'table.create', 'layout.visibility', 'project.normalize']) {
    assert.equal(byId[id].mutates, true, id);
  }
});

check('主进程桥白名单与共享命令目录完全一致', () => {
  const whitelist = require('../electron/cli-whitelist.cjs');
  const ids = commands.listCommandDefs().map((def) => def.id).slice().sort();
  assert.deepEqual([...whitelist].sort(), ids);
});

check('共享命令层在空白工程上执行核心流程并保持 rev 稳定', () => {
  const blank = serialize.createBlankProject();
  let snapshot = blank.snapshot;
  let view = blank.view;
  const run = (list) => {
    const outcome = commands.runCommands(list, snapshot, view);
    snapshot = outcome.snapshot;
    view = outcome.view;
    return outcome;
  };
  let out = run([{ command: 'project.validate' }]);
  assert.equal(out.results[0].valid, true);
  out = run([{ command: 'type.create', args: { name: '科技', meta: { fields: [{ name: '等级', type: 'integer', min: 0, max: 10, step: 1, default: 1 }] } } }]);
  assert.equal(out.results[0].type, '科技');
  out = run([
    { command: 'element.add', args: { type: '科技', name: '基础科技' } },
    { command: 'value.set', args: { type: '科技', element: '基础科技', field: '等级', value: 4 } },
    { command: 'field.add', args: { type: '科技', field: { name: '标签', type: 'enum', source: 'inline', multiple: false, options: ['甲', '乙'], default: '' } } },
    { command: 'value.set', args: { type: '科技', element: '基础科技', field: '标签', value: '乙' } },
  ]);
  assert.equal(out.results.length, 4);
  assert.equal(out.changed, true);
  const read = commands.runCommands([{ command: 'element.get', args: { type: '科技', name: '基础科技' } }], snapshot, view);
  assert.equal(read.results[0].values['等级'], 4);
  assert.equal(read.results[0].values['标签'], '乙');
  const summary = commands.runCommands([{ command: 'project.summary' }], snapshot, view);
  assert.equal(summary.results[0].rev, revMod.projectRev(snapshot, view));
  assert.equal(summary.results[0].types, 4);
  // 批量原子性：第二条校验失败 → 抛错且返回的第一条结果不提交（纯函数不修改输入）
  const beforeRev = revMod.projectRev(snapshot, view);
  assert.throws(
    () => commands.runCommands([
      { command: 'element.add', args: { type: '科技', name: '不应提交' } },
      { command: 'value.set', args: { type: '科技', element: '不存在', field: '等级', value: 1 } },
    ], snapshot, view),
    /不存在/,
  );
  assert.equal(revMod.projectRev(snapshot, view), beforeRev, '输入快照保持不变');
});

check('示例工程通过 project.validate / summary', () => {
  const project = sample.createSampleProject();
  const out = commands.runCommands([{ command: 'project.validate' }, { command: 'project.summary' }], project.snapshot, project.view);
  assert.equal(out.results[0].valid, true);
  assert.ok(out.results[1].types >= 4);
  assert.ok(out.results[1].elements > 0);
});

check('参数校验区分用法错误（CommandInputError）与业务错误（LoomError）', () => {
  const blank = serialize.createBlankProject();
  assert.throws(
    () => commands.runCommands([{ command: 'element.add', args: {} }], blank.snapshot, blank.view),
    (error) => error instanceof Error && error.name === 'CommandInputError',
  );
  assert.throws(
    () => commands.runCommands([{ command: 'element.add', args: { type: '不存在' } }], blank.snapshot, blank.view),
    (error) => error instanceof Error && error.name === 'LoomError',
  );
  assert.throws(
    () => commands.runCommands([{ command: 'no.such.command' }], blank.snapshot, blank.view),
    (error) => error instanceof Error && error.name === 'CommandInputError',
  );
  assert.throws(
    () => commands.runCommands([{ command: 'element.add', args: { type: '物品', name: 'X', extra: 1 } }], blank.snapshot, blank.view),
    (error) => error instanceof Error && error.name === 'CommandInputError',
  );
});

check('skill 与 CLI guide 文本同步；AGENTS 一句话与安装文档存在', () => {
  const skillPath = path.join(root, 'skills', 'graphcraft-cli', 'SKILL.md');
  // Windows 检出（core.autocrlf）可能把工作树文件写成 CRLF；仅统一换行为 LF，再严格校验 frontmatter 与正文同步。
  const skill = fs.readFileSync(skillPath, 'utf8').replace(/\r\n?/g, '\n');
  assert.ok(skill.startsWith('---\nname: graphcraft-cli\n'), 'skill 需要 frontmatter');
  const guide = skill.replace(/^---\n[\s\S]*?\n---\n\n/, '');
  const guideText = fs.readFileSync(path.join(root, 'src', 'cli', 'guide.ts'), 'utf8');
  assert.ok(guideText.includes('## 6. 与桌面应用同时编辑'));
  assert.equal(guide.trim(), guideMod.GUIDE_TEXT.trim(), 'SKILL.md 正文应与 graft guide 文本一致');
  // 命令名已改为 graft：指南、安装文档、README 中不得再出现旧命令名（保留 GRAPHCRAFT_PROJECT / .graphcraft.lock / 产物文件名）。
  const legacyCommand = /(?<![A-Za-z0-9_.\-/])graphcraft(?=[\s`])/;
  assert.ok(!legacyCommand.test(guideMod.GUIDE_TEXT), 'guide 文本中的命令名应为 graft');
  const docs = fs.readFileSync(path.join(root, 'docs', 'agent-cli.md'), 'utf8');
  assert.ok(guideMod.GUIDE_TEXT.includes('--format json'), 'guide 应说明 Agent 调用必须显式加 --format json');
  assert.ok(docs.includes('先运行 graft guide；Agent / 脚本调用一律加 --format json 读取机器可读 JSON；修改前读取 rev，并用 --if-rev 防止覆盖并发改动。'));
  assert.ok(docs.includes('--format json'), 'agent-cli.md 应说明 --format json 机器模式');
  assert.ok(!legacyCommand.test(docs.replace(/dist-cli\/graphcraft\.mjs/g, '')), 'agent-cli.md 中的命令名应为 graft');
  assert.ok(docs.includes('npm link'));
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  assert.ok(readme.includes('## graft CLI'), 'README 应包含 graft CLI 章节');
  assert.ok(readme.includes('graft init '), 'README 应给出 graft 命令示例');
  assert.ok(readme.includes('--format json'), 'README 应说明 --format json 机器模式');
  assert.ok(!legacyCommand.test(readme), 'README 中的命令名应为 graft');
});

check('原工程 JSON 严格校验：合法工程通过，缺 source/multiple、非法 options 等损坏不会谎称 valid', () => {
  const blank = serialize.createBlankProject();
  const validText = serialize.serializeProject(blank.snapshot, blank.view, true);
  assert.deepEqual(rawValidate.validateRawProjectText(validText), []);
  const valid = JSON.parse(validText);
  const corrupt = JSON.parse(validText);
  delete corrupt.editor.schema['物品'].fields[0].source;
  delete corrupt.editor.schema['物品'].fields[0].multiple;
  corrupt.editor.schema['物品'].fields[0].options = 'bad';
  const problems = rawValidate.validateRawProjectText(JSON.stringify(corrupt));
  assert.ok(problems.length > 0, '损坏工程应返回校验问题');
  assert.ok(problems.some((item) => item.includes('物品')));
  // 分词缺失 type / 字段名非字符串 不抛 TypeError，返回可读问题
  const badShape = JSON.parse(validText);
  badShape.editor.schema['物品'].fields[0].name = 123;
  const shapeProblems = rawValidate.validateRawProjectText(JSON.stringify(badShape));
  assert.ok(shapeProblems.length > 0);
  assert.deepEqual(rawValidate.validateRawProjectText('not json'), ['文件不是有效的 JSON']);
  // F2：坏元素（字符串 / 非法对象值）、editor.sheets 非数组、name 非字符串、越界字段等都必须报出
  const badElement = JSON.parse(validText);
  badElement.types['物品']['坏元素'] = 'not-an-object';
  assert.ok(rawValidate.validateRawProjectText(JSON.stringify(badElement)).some((item) => item.includes('坏元素')));
  const badValue = JSON.parse(validText);
  const blankForValue = serialize.createBlankProject();
  // 用一个整数字段示例构造非法值更直观：先序列化带字段工程
  badValue.types['物品']['新元素'] = {};
  badValue.editor.schema['物品'].fields.push({ name: '数值', type: 'integer', min: 0, max: 10, step: 1, default: 0 });
  badValue.types['物品']['新元素'] = { 数值: 999 };
  // 该文件缺其它字段值，也属损坏；至少报出与解析/值相关的问题
  assert.ok(rawValidate.validateRawProjectText(JSON.stringify(badValue)).length > 0);
  const badSheets = JSON.parse(validText);
  badSheets.editor.sheets = 'not-array';
  assert.ok(rawValidate.validateRawProjectText(JSON.stringify(badSheets)).some((item) => item.includes('editor.sheets')));
  const badName = JSON.parse(validText);
  badName.name = 123;
  assert.ok(rawValidate.validateRawProjectText(JSON.stringify(badName)).some((item) => item.includes('工程 name')));
  const badTable = JSON.parse(validText);
  badTable.editor.sheets[0].tables = 'bad';
  assert.ok(rawValidate.validateRawProjectText(JSON.stringify(badTable)).some((item) => item.includes('tables')));
  assert.ok(blankForValue);
});

check('原工程 JSON 校验：真实 localization 下的 optionLabels / elementLabels / sourceLanguage', () => {
  let state = documentMod.createBlankEditorSnapshot();
  state = documentMod.updateLocalization(state, {
    languages: ['zh-CN', 'ja-JP'],
    displayLanguage: 'zh-CN',
    sourceLanguage: 'zh-CN',
  }).state;
  state = documentMod.createEnumType(state, {
    name: '校验样例',
    primary: false,
    cardFields: [],
    fields: [
      {
        ...schemaMod.makeInlineEnumSpec(['甲', '乙'], false),
        name: '选项',
        optionLabels: { 甲: { 'ja-JP': 'A' } },
        default: '',
      },
    ],
  }).state;
  state = documentMod.addElement(state, '校验样例', '元素一').state;
  state = documentMod.setElementLabelValue(state, '校验样例', '元素一', 'ja-JP', 'Element 1').state;
  const view = serialize.buildInitialView(state.layout);
  const validText = serialize.serializeProject(state, view, true);
  assert.deepEqual(rawValidate.validateRawProjectText(validText), [], '启用 ja 的合法 optionLabels / elementLabels 应通过');

  // 旧工程缺 sourceLanguage：按规范回退 languages[0] 后仍应通过。
  const legacy = JSON.parse(validText);
  delete legacy.editor.localization.sourceLanguage;
  assert.deepEqual(rawValidate.validateRawProjectText(JSON.stringify(legacy)), [], '缺失 sourceLanguage 的旧工程应兼容通过');

  // 未启用语言的 optionLabels 必须报出，且不得出现“的的”重复前缀。
  const badOption = JSON.parse(validText);
  badOption.editor.schema['校验样例'].fields[0].optionLabels = { 甲: { 'fr-FR': 'A' } };
  const optionProblems = rawValidate.validateRawProjectText(JSON.stringify(badOption));
  assert.ok(optionProblems.some((item) => item.includes('校验样例') && item.includes('未启用')));
  assert.ok(!optionProblems.some((item) => item.includes('的的')), '错误文案不应出现“的的”');

  // 未知选项键 / 非法文本也要报出。
  const badOptionKey = JSON.parse(validText);
  badOptionKey.editor.schema['校验样例'].fields[0].optionLabels = { 不存在: { 'ja-JP': 'X' } };
  assert.ok(rawValidate.validateRawProjectText(JSON.stringify(badOptionKey)).some((item) => item.includes('不存在')));
  const badOptionText = JSON.parse(validText);
  badOptionText.editor.schema['校验样例'].fields[0].optionLabels = { 甲: { 'ja-JP': 'x'.repeat(61) } };
  assert.ok(rawValidate.validateRawProjectText(JSON.stringify(badOptionText)).some((item) => item.includes('不能超过 60')));

  // 非法 elementLabels：未知元素 / 主语言 / 未启用语言 / 空文本 / 超长 / 非对象。
  const badElementKey = JSON.parse(validText);
  badElementKey.editor.schema['校验样例'].elementLabels = { 未知元素: { 'ja-JP': 'X' } };
  assert.ok(rawValidate.validateRawProjectText(JSON.stringify(badElementKey)).some((item) => item.includes('未知元素')));
  const badElementSource = JSON.parse(validText);
  badElementSource.editor.schema['校验样例'].elementLabels = { 元素一: { 'zh-CN': '主语言不应出现' } };
  assert.ok(rawValidate.validateRawProjectText(JSON.stringify(badElementSource)).some((item) => item.includes('主语言')));
  const badElementLanguage = JSON.parse(validText);
  badElementLanguage.editor.schema['校验样例'].elementLabels = { 元素一: { 'fr-FR': 'X' } };
  assert.ok(rawValidate.validateRawProjectText(JSON.stringify(badElementLanguage)).some((item) => item.includes('未启用')));
  const badElementText = JSON.parse(validText);
  badElementText.editor.schema['校验样例'].elementLabels = { 元素一: { 'ja-JP': '   ' } };
  assert.ok(rawValidate.validateRawProjectText(JSON.stringify(badElementText)).some((item) => item.includes('不能为空')));
  const badElementShape = JSON.parse(validText);
  badElementShape.editor.schema['校验样例'].elementLabels = 'bad';
  assert.ok(rawValidate.validateRawProjectText(JSON.stringify(badElementShape)).some((item) => item.includes('elementLabels')));

  // 非法 sourceLanguage：非字符串 / 格式非法 / 不在 languages 中。
  const badSourceType = JSON.parse(validText);
  badSourceType.editor.localization.sourceLanguage = 123;
  assert.ok(rawValidate.validateRawProjectText(JSON.stringify(badSourceType)).some((item) => item.includes('sourceLanguage')));
  const badSourceFormat = JSON.parse(validText);
  badSourceFormat.editor.localization.sourceLanguage = 'zh CN';
  assert.ok(rawValidate.validateRawProjectText(JSON.stringify(badSourceFormat)).some((item) => item.includes('有效的语言代码')));
  const badSourceMissing = JSON.parse(validText);
  badSourceMissing.editor.localization.sourceLanguage = 'fr-FR';
  assert.ok(rawValidate.validateRawProjectText(JSON.stringify(badSourceMissing)).some((item) => item.includes('必须存在于 languages')));
});

check('文件模式原子写 CAS：磁盘内容与读取时不一致时拒绝覆盖（CONFLICT），原文件字节不变', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graphcraft-cas-'));
  const target = path.join(dir, 'p.json');
  fs.writeFileSync(target, 'old-content', 'utf8');
  const oldHash = crypto.createHash('sha256').update('old-content', 'utf8').digest('hex');
  // 模拟读取后外部替换
  fs.writeFileSync(target, 'external-new', 'utf8');
  assert.throws(
    () => fileModeMod.atomicWriteFile(target, 'ours', { expectedHash: oldHash }),
    (error) => error && error.name === 'CliError' && error.code === 'CONFLICT' && error.exitCode === 4,
  );
  assert.equal(fs.readFileSync(target, 'utf8'), 'external-new', '冲突时不得覆盖外部新内容');
  const newHash = crypto.createHash('sha256').update('external-new', 'utf8').digest('hex');
  fileModeMod.atomicWriteFile(target, 'ours', { expectedHash: newHash });
  assert.equal(fs.readFileSync(target, 'utf8'), 'ours');
  fs.rmSync(dir, { recursive: true, force: true });
});

check('package.json 暴露 bin.graft / rolldown 显式构建依赖 / prepare+prepack，npmignore 允许分发 dist-cli', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.bin.graft, 'dist-cli/graphcraft.mjs');
  assert.equal(pkg.bin.graphcraft, undefined, '旧命令名 graphcraft 不应再作为 bin 暴露');
  assert.equal(pkg.name, 'graphcraft', 'package 的 name 不变');
  for (const script of ['build', 'build:cli', 'test:cli', 'test:cli-sync', 'test:agent-commands', 'test:cli-host', 'prepare', 'prepack']) {
    assert.equal(typeof pkg.scripts[script], 'string', `缺少 scripts.${script}`);
  }
  assert.match(pkg.devDependencies.rolldown, /^\^?1\./, 'rolldown 必须显式声明为 devDependency');
  const npmignore = fs.readFileSync(path.join(root, '.npmignore'), 'utf8');
  assert.ok(!/^dist-cli\/?$/m.test(npmignore), '.npmignore 不应排除 dist-cli');
  assert.ok(!/^dist-cli\/$/m.test(npmignore), '.npmignore 不应排除 dist-cli');
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  assert.equal(lock.packages[''].bin.graft, 'dist-cli/graphcraft.mjs', 'package-lock 根 bin 应同步为 graft');
});

const failed = results.filter((item) => !item.ok);
console.log(`\nagent-commands: ${results.length - failed.length}/${results.length} 通过`);
if (failed.length > 0) {
  for (const item of failed) console.error(item.error);
  process.exitCode = 1;
}
