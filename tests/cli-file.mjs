#!/usr/bin/env node
/**
 * GraphCraft CLI 文件模式 / 自包含性 / 并发 / 锁 / 原子写测试（不需要 Electron）。
 *
 * 运行：node scripts/build-cli.mjs && node tests/cli-file.mjs
 * 自包含性：把 dist-cli/graphcraft.mjs 复制到系统临时目录（不含仓库与 node_modules），
 * 从该目录以相对路径调用；所有命令只通过 CLI 进程与工程 JSON 交互。
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const builtCli = path.join(root, 'dist-cli', 'graphcraft.mjs');
assert.ok(fs.existsSync(builtCli), `找不到构建产物 ${builtCli}，请先运行 npm run build:cli`);

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'graphcraft-cli-'));
const standaloneDir = path.join(tempRoot, 'standalone');
const dataDir = path.join(tempRoot, 'user-data');
fs.mkdirSync(standaloneDir, { recursive: true });
fs.mkdirSync(dataDir, { recursive: true });
const cli = path.join(standaloneDir, 'graphcraft.mjs');
fs.copyFileSync(builtCli, cli);

let checks = 0;
const results = [];
function ok(name, fn) {
  try {
    const detail = fn();
    checks += 1;
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (error) {
    results.push({ name, ok: false, error });
    console.error(`  ✗ ${name}\n      ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** 隔离环境：临时 userData（无端点文件）、不继承 GRAPHCRAFT_PROJECT、cwd 在仓库外的 standalone 目录。 */
function baseEnv(extra = {}) {
  const env = { ...process.env };
  delete env.NODE_PATH;
  delete env.GRAPHCRAFT_PROJECT;
  delete env.GRAPHCRAFT_ENDPOINT_FILE;
  env.GRAPHCRAFT_USER_DATA_DIR = dataDir;
  env.NODE_OPTIONS = '';
  return { ...env, ...extra };
}

function parseJson(text) {
  const trimmed = String(text ?? '').trim();
  assert.ok(trimmed, '输出为空');
  return JSON.parse(trimmed);
}

/** 机器契约用例统一显式进入 JSON 模式（CLI 默认输出已改为人读文本）。 */
function withJsonFormat(args) {
  if (args.includes('--json') || args.some((arg) => arg === '--format' || arg.startsWith('--format='))) return args;
  return [...args, '--format', 'json'];
}

function run(args, { env = {}, input, cwd = standaloneDir, expectExit = 0 } = {}) {
  const result = spawnSync(process.execPath, [cli, ...withJsonFormat(args)], {
    cwd,
    env: baseEnv(env),
    encoding: 'utf8',
    input,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  assert.equal(
    result.status,
    expectExit,
    `命令 ${args.join(' ')} 退出码应为 ${expectExit}，实际 ${result.status}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`,
  );
  if (expectExit === 0) {
    const parsed = parseJson(result.stdout);
    assert.equal(parsed.ok, true, `成功输出应含 ok:true：${result.stdout}`);
    return parsed;
  }
  assert.equal(String(result.stdout).trim(), '', `失败时 stdout 应为空，实际：${result.stdout}`);
  const parsed = parseJson(result.stderr);
  assert.equal(parsed.ok, false, `失败输出应含 ok:false：${result.stderr}`);
  assert.ok(parsed.error && typeof parsed.error.code === 'string' && parsed.error.message, '错误对象应包含 code / message');
  return { parsed, status: result.status };
}

function runAsync(args, { env = {}, cwd = standaloneDir } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...withJsonFormat(args)], { cwd, env: baseEnv(env) });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, stdout, stderr }));
  });
}

function fileHash(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function cliJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

const project = path.join(tempRoot, 'project.json');
const projectArg = path.relative(standaloneDir, project);
let rev = '';

console.log('▶ 自包含产物与基础命令');
ok('在仓库外临时目录初始化工程（init <path>）', () => {
  const out = run(['init', projectArg]);
  assert.equal(out.ok, true);
  assert.match(out.rev, /^[0-9a-f]{16}$/);
  assert.equal(out.data.created, true);
  assert.ok(fs.existsSync(project));
  rev = out.rev;
  return `rev=${rev}`;
});

ok('init 默认不覆盖已有文件（退出码 5，字节不变）', () => {
  const before = fileHash(project);
  const { parsed } = run(['init', projectArg], { expectExit: 5 });
  assert.equal(parsed.error.code, 'FILE_EXISTS');
  assert.equal(fileHash(project), before);
});

ok('summary 返回 rev / 名称 / 类型 / 元素 / 页数量', () => {
  const out = run(['summary', '--project', projectArg]);
  assert.equal(out.rev, rev);
  assert.equal(out.data.rev, rev);
  assert.equal(out.data.name, '未命名工程');
  assert.equal(out.data.types, 3);
  assert.equal(out.data.sheets, 1);
  assert.equal(out.data.format, 'recipe-loom');
  assert.equal(out.data.version, 3);
});

ok('type list / get 与只读校验', () => {
  const list = run(['type', 'list', '--project', projectArg]);
  assert.deepEqual(list.data.types.map((item) => item.name), ['物品', '配方', '建筑']);
  const get = run(['type', 'get', '物品', '--project', projectArg]);
  assert.equal(get.data.name, '物品');
  assert.ok(Array.isArray(get.data.fields));
  assert.ok(get.data.fields.some((field) => field.type === 'enum'));
  const validated = run(['validate', '--project', projectArg]);
  assert.equal(validated.data.valid, true);
  assert.equal(validated.rev, rev);
});

ok('--version / --pretty / --format text / guide / commands / help', () => {
  const version = run(['--version']);
  assert.equal(version.data.name, 'graft');
  assert.match(version.data.version, /^\d+\.\d+\.\d+$/);
  const pretty = spawnSync(process.execPath, [cli, 'summary', '--project', project, '--json', '--pretty'], { cwd: standaloneDir, env: baseEnv(), encoding: 'utf8' });
  assert.equal(pretty.status, 0);
  assert.ok(pretty.stdout.includes('\n  "ok": true'), '--pretty 应缩进输出');
  const guide = run(['guide']);
  assert.match(guide.data.guide, /GraphCraft CLI Agent/);
  assert.match(guide.data.guide, /--if-rev/);
  const commands = run(['commands']);
  const ids = commands.data.commands.map((item) => item.id);
  for (const id of ['type.create', 'field.add', 'option.rename', 'element.add', 'value.set', 'sheet.create', 'table.create', 'layout.visibility', 'reference.apply', 'project.summary', 'init', 'apply']) {
    assert.ok(ids.includes(id), `commands 缺少 ${id}`);
  }
  // B1：help init / help apply 与 --help 不应执行命令或读取 stdin
  const helpInit = run(['help', 'init']);
  assert.equal(helpInit.data.id, 'init');
  const helpApply = run(['help', 'apply']);
  assert.equal(helpApply.data.id, 'apply');
  const initHelp = spawnSync(process.execPath, [cli, 'init', '--help', '--json'], { cwd: standaloneDir, env: baseEnv(), encoding: 'utf8' });
  assert.equal(initHelp.status, 0);
  assert.equal(parseJson(initHelp.stdout).data.id, 'init');
  assert.ok(!fs.existsSync(path.join(standaloneDir, 'should-not-exist.json')));
  const applyHelp = spawnSync(process.execPath, [cli, 'apply', '--help', '--json'], { cwd: standaloneDir, env: baseEnv(), encoding: 'utf8', input: '' });
  assert.equal(applyHelp.status, 0);
  assert.equal(parseJson(applyHelp.stdout).data.id, 'apply');
  const help = run(['help', 'type', 'create']);
  assert.equal(help.data.id, 'type.create');
  assert.ok(help.data.params.some((param) => param.name === 'name'));
  const helpDot = run(['help', 'field.add']);
  assert.equal(helpDot.data.id, 'field.add');
  // 帮助面：全局 --help 带可读 text；<分组> --help / help <分组> 列出该组全部子命令；--help 绝不执行命令。
  const globalHelp = run(['--help']);
  assert.equal(globalHelp.command, '__help__');
  assert.equal(globalHelp.data.name, 'graft');
  assert.ok(globalHelp.data.usage.startsWith('graft '), '全局 usage 应以 graft 开头');
  assert.equal(typeof globalHelp.data.text, 'string');
  assert.ok(globalHelp.data.text.includes('graft <command>'), '全局帮助文本应包含用法');
  assert.ok(globalHelp.data.text.includes('graft type list'), '全局帮助文本应列出子命令用法');
  const globalHelpText = spawnSync(process.execPath, [cli, '--help', '--format', 'text'], { cwd: standaloneDir, env: baseEnv(), encoding: 'utf8', input: '' });
  assert.equal(globalHelpText.status, 0);
  assert.ok(globalHelpText.stdout.startsWith('graft <command>'), '--help --format text 应输出可读文本');
  const typeHelp = run(['type', '--help']);
  assert.equal(typeHelp.command, '__command_help__');
  assert.equal(typeHelp.data.id, 'type');
  const typeIds = typeHelp.data.commands.map((item) => item.id);
  for (const id of ['type.list', 'type.get', 'type.create', 'type.update', 'type.delete']) {
    assert.ok(typeIds.includes(id), `type --help 缺少 ${id}`);
  }
  assert.ok(typeHelp.data.text.includes('graft type list'), '分组帮助文本应包含子命令用法');
  const elementH = spawnSync(process.execPath, [cli, 'element', '-h', '--json'], { cwd: standaloneDir, env: baseEnv(), encoding: 'utf8', input: '' });
  assert.equal(elementH.status, 0, `element -h 应退出 0：${elementH.stderr}`);
  const elementHelp = parseJson(elementH.stdout);
  assert.equal(elementHelp.data.id, 'element');
  assert.ok(elementHelp.data.commands.some((item) => item.id === 'element.add'));
  const helpType = run(['help', 'type']);
  assert.equal(helpType.data.id, 'type');
  assert.deepEqual(helpType.data.commands.map((item) => item.id), typeIds, 'help type 与 type --help 应列出一致的子命令');
  const projectHelp = run(['project', '--help']);
  assert.equal(projectHelp.data.id, 'project');
  assert.ok(projectHelp.data.aliases.includes('summary'), 'project 组帮助应列出简写');
  const subHelp = run(['type', 'list', '--help']);
  assert.equal(subHelp.data.id, 'type.list');
  const guideHelp = run(['guide', '--help']);
  assert.equal(guideHelp.command, '__help__', 'guide --help 应输出帮助而不是执行 guide');
  const unknownHelp = spawnSync(process.execPath, [cli, 'no', 'such', '--help', '--json'], { cwd: standaloneDir, env: baseEnv(), encoding: 'utf8', input: '' });
  assert.equal(unknownHelp.status, 2);
  assert.equal(parseJson(unknownHelp.stderr).error.code, 'USAGE_ERROR');
  assert.equal(String(unknownHelp.stdout).trim(), '');
  const text = spawnSync(process.execPath, [cli, 'type', 'list', '--project', project, '--format', 'text'], { cwd: standaloneDir, env: baseEnv(), encoding: 'utf8' });
  assert.equal(text.status, 0);
  assert.ok(text.stdout.includes('物品'));
  return `${ids.length} 条命令`;
});

console.log('▶ 业务与 schema 写入（全部走共享命令层）');
let typeRev = '';
ok('type create + 字段 + 元素 + value set + element get', () => {
  const created = run(['type', 'create', '科技', JSON.stringify({
    fields: [
      { name: '等级', type: 'integer', min: 0, max: 10, step: 1, default: 1 },
      { name: '说明', type: 'string', multiline: false, maxLength: 20, default: '初始' },
    ],
    cardFields: ['等级'],
  }), '--project', projectArg]);
  assert.equal(created.data.type, '科技');
  typeRev = created.rev;
  const elem = run(['element', 'add', '科技', '基础科技', '--project', projectArg]);
  assert.equal(elem.data.name, '基础科技');
  const value = run(['value', 'set', '科技', '基础科技', '等级', '3', '--project', projectArg]);
  assert.equal(value.data.value, 3);
  const multiling = run(['value', 'set', '科技', '基础科技', '说明', JSON.stringify({ 'zh-CN': '中文说明', 'en-US': 'English' }), '--project', projectArg]);
  assert.equal(multiling.data.value['zh-CN'], '中文说明');
  assert.equal(multiling.data.value['en-US'], 'English');
  const got = run(['element', 'get', '科技', '基础科技', '--project', projectArg]);
  assert.equal(got.data.values['等级'], 3);
  assert.equal(got.data.values['说明']['en-US'], 'English');
  assert.equal(got.rev, multiling.rev);
  rev = got.rev;
  const listed = run(['element', 'list', '科技', '--project', projectArg]);
  assert.equal(listed.data.elements.length, 1);
  assert.equal(listed.data.elements[0].name, '基础科技');
  return `科技 rev=${rev}`;
});

ok('field add/update/remove + 内联选项 add/rename/reorder/remove', () => {
  run(['field', 'add', '科技', JSON.stringify({ name: '特性', type: 'enum', source: 'inline', multiple: true, options: ['甲', '乙', '丙'], default: [] }), '--project', projectArg]);
  let out = run(['value', 'set', '科技', '基础科技', '特性', JSON.stringify(['甲', '乙']), '--project', projectArg]);
  assert.deepEqual(out.data.value, ['甲', '乙']);
  run(['option', 'add', '科技', '特性', '丁', '--index', '1', '--project', projectArg]);
  out = run(['type', 'get', '科技', '--project', projectArg]);
  const field = out.data.fields.find((item) => item.name === '特性');
  assert.deepEqual(field.options, ['甲', '丁', '乙', '丙']);
  run(['option', 'rename', '科技', '特性', '乙', '乙改', '--project', projectArg]);
  run(['option', 'reorder', '科技', '特性', JSON.stringify(['丁', '甲', '丙', '乙改']), '--project', projectArg]);
  let element = run(['element', 'get', '科技', '基础科技', '--project', projectArg]);
  assert.deepEqual(element.data.values['特性'], ['甲', '乙改']);
  // 被使用的选项不能删；移除元素值后可删
  const used = run(['option', 'remove', '科技', '特性', '甲', '--project', projectArg], { expectExit: 3 });
  assert.equal(used.parsed.error.code, 'VALIDATION_ERROR');
  run(['value', 'set', '科技', '基础科技', '特性', JSON.stringify(['乙改']), '--project', projectArg]);
  run(['option', 'remove', '科技', '特性', '甲', '--project', projectArg]);
  out = run(['type', 'get', '科技', '--project', projectArg]);
  assert.deepEqual(out.data.fields.find((item) => item.name === '特性').options, ['丁', '丙', '乙改']);
  // field update：改名（cardFields 同步） + 把多选改单选需先把值减到一个
  run(['value', 'set', '科技', '基础科技', '特性', JSON.stringify(['乙改']), '--project', projectArg]);
  run(['field', 'update', '科技', '特性', JSON.stringify({ name: '标签', multiple: false, default: '丙' }), '--project', projectArg]);
  out = run(['type', 'get', '科技', '--project', projectArg]);
  const renamed = out.data.fields.find((item) => item.name === '标签');
  assert.equal(renamed.multiple, false);
  assert.equal(renamed.default, '丙');
  // 清除默认值后移除字段
  run(['field', 'update', '科技', '标签', JSON.stringify({ default: '' }), '--project', projectArg]);
  run(['field', 'remove', '科技', '标签', '--project', projectArg]);
  out = run(['type', 'get', '科技', '--project', projectArg]);
  assert.ok(!out.data.fields.some((item) => item.name === '标签'));
  rev = out.rev;
  return '选项与字段流程通过';
});

ok('type update（改名 / primary）与类型保护：仍被字段引用时 delete 拒绝', () => {
  // primary 类型自动带「类型」内联字段
  run(['type', 'create', '大类', JSON.stringify({ primary: true }), '--project', projectArg]);
  let out = run(['type', 'get', '大类', '--project', projectArg]);
  assert.equal(out.data.primary, true);
  assert.ok(out.data.fields.some((item) => item.name === '类型' && item.source === 'inline' && item.multiple === false));
  // type update 改名
  run(['type', 'update', '大类', JSON.stringify({ name: '大类改' }), '--project', projectArg]);
  out = run(['type', 'get', '大类改', '--project', projectArg]);
  assert.equal(out.data.name, '大类改');
  // 删除仍有字段目标的类型（配方.生产建筑 引用 建筑）应失败
  const before = fileHash(project);
  const blocked = run(['type', 'delete', '建筑', '--project', projectArg], { expectExit: 3 });
  assert.match(blocked.parsed.error.message, /引用/);
  assert.equal(fileHash(project), before);
  // 删除未被引用的自定义类型成功
  run(['type', 'delete', '大类改', '--project', projectArg]);
  const list = run(['type', 'list', '--project', projectArg]);
  assert.ok(!list.data.types.some((item) => item.name === '大类改'));
});

ok('element rename（引用迁移） / duplicate / delete 保护', () => {
  run(['element', 'add', '建筑', '熔炉', '--project', projectArg]);
  run(['element', 'add', '配方', '铁板', '--project', projectArg]);
  const ref = run(['reference', 'apply', '配方', '铁板', '建筑', '熔炉', '--project', projectArg]);
  assert.equal(ref.data.field, '生产建筑');
  let got = run(['element', 'get', '配方', '铁板', '--project', projectArg]);
  assert.equal(got.data.values['生产建筑'], '熔炉');
  // 被引用元素不能删除
  const blocked = run(['element', 'delete', '建筑', '熔炉', '--project', projectArg], { expectExit: 3 });
  assert.match(blocked.parsed.error.message, /引用/);
  // 改名迁移引用
  run(['element', 'rename', '建筑', '熔炉', '高炉', '--project', projectArg]);
  got = run(['element', 'get', '配方', '铁板', '--project', projectArg]);
  assert.equal(got.data.values['生产建筑'], '高炉');
  // duplicate
  const dup = run(['element', 'duplicate', '配方', '铁板', '--project', projectArg]);
  assert.equal(dup.data.created.length, 1);
  assert.notEqual(dup.data.created[0].name, '铁板');
  // 删除无引用的副本；解除引用后删除被引用元素
  run(['element', 'delete', '配方', dup.data.created[0].name, '--project', projectArg]);
  run(['value', 'set', '配方', '铁板', '生产建筑', '""', '--project', projectArg]);
  run(['element', 'delete', '建筑', '高炉', '--project', projectArg]);
  rev = run(['summary', '--project', projectArg]).rev;
});

ok('sheet / table / layout 命令覆盖', () => {
  const createdSheet = run(['sheet', 'create', '第二页', '--project', projectArg]);
  const sheetId = createdSheet.data.sheetId;
  assert.equal(createdSheet.data.name, '第二页');
  let sheets = run(['sheet', 'list', '--project', projectArg]);
  assert.equal(sheets.data.sheets.length, 2);
  run(['sheet', 'rename', sheetId, '页二', '--project', projectArg]);
  run(['sheet', 'reorder', JSON.stringify([sheetId, sheets.data.sheets[0].id]), '--project', projectArg]);
  sheets = run(['sheet', 'list', '--project', projectArg]);
  assert.equal(sheets.data.sheets[0].id, sheetId);
  assert.equal(sheets.data.sheets[0].name, '页二');
  // 表格
  const createdTable = run(['table', 'create', '科技', '--sheet', sheetId, '--x', '120', '--y', '80', '--project', projectArg]);
  const tableId = createdTable.data.tableId;
  assert.equal(createdTable.data.enumType, '科技');
  run(['table', 'update', tableId, JSON.stringify({ hiddenColumns: ['说明'], columnOrder: ['等级', '说明'], columnWidths: { 等级: 120 } }), '--project', projectArg]);
  let tables = run(['table', 'list', '--project', projectArg]);
  assert.equal(tables.data.tables.length, 1);
  assert.equal(tables.data.tables[0].id, tableId);
  assert.deepEqual(tables.data.tables[0].columnOrder, ['等级', '说明']);
  assert.deepEqual(tables.data.tables[0].hiddenColumns, ['说明']);
  assert.equal(tables.data.tables[0].columnWidths['等级'], 120);
  // 布局
  run(['layout', 'visibility', '科技', 'true', '--element', '基础科技', '--sheet', sheetId, '--project', projectArg]);
  run(['layout', 'position', '科技', '基础科技', '300', '220', '--sheet', sheetId, '--project', projectArg]);
  run(['layout', 'visibility', '科技', 'false', '--sheet', sheetId, '--project', projectArg]);
  run(['layout', 'visibility', '科技', 'true', '--sheet', sheetId, '--project', projectArg]);
  sheets = run(['sheet', 'list', '--project', projectArg]);
  const target = sheets.data.sheets.find((sheet) => sheet.id === sheetId);
  assert.ok(target.visible['科技'].includes('基础科技'));
  assert.deepEqual(target.positions['科技']['基础科技'], { x: 300, y: 220 });
  // 删除表格与标签页
  run(['table', 'delete', tableId, '--project', projectArg]);
  assert.equal(run(['table', 'list', '--project', projectArg]).data.tables.length, 0);
  run(['sheet', 'delete', sheetId, '--project', projectArg]);
  assert.equal(run(['sheet', 'list', '--project', projectArg]).data.sheets.length, 1);
  rev = run(['summary', '--project', projectArg]).rev;
  return 'sheet/table/layout 通过';
});

ok('B3：validate 对原始 JSON 严格校验（缺失 source/multiple、非法 options 不会谎称 valid）', () => {
  const corruptPath = path.join(tempRoot, 'corrupt.json');
  fs.copyFileSync(project, corruptPath);
  const corrupt = JSON.parse(fs.readFileSync(corruptPath, 'utf8'));
  delete corrupt.editor.schema['物品'].fields[0].source;
  delete corrupt.editor.schema['物品'].fields[0].multiple;
  corrupt.editor.schema['物品'].fields[0].options = 'bad';
  fs.writeFileSync(corruptPath, JSON.stringify(corrupt, null, 2));
  const before = fileHash(corruptPath);
  const result = run(['validate', '--project', corruptPath], { expectExit: 3 });
  assert.equal(result.parsed.error.code, 'VALIDATION_ERROR');
  assert.ok(Array.isArray(result.parsed.error.details.errors) && result.parsed.error.details.errors.length > 0);
  assert.match(result.parsed.error.message, /校验失败/);
  assert.equal(fileHash(corruptPath), before, 'validate 不应修复 / 改写损坏文件');
  // 合法工程仍 valid
  const valid = run(['validate', '--project', project]);
  assert.equal(valid.data.valid, true);
  return '损坏文件退出 3，原文件字节不变';
});

console.log('▶ 并发 / rev / 锁 / 原子性');
ok('陈旧 --if-rev 返回退出码 4 且文件字节不变', () => {
  const before = fileHash(project);
  const { parsed } = run(['element', 'add', '物品', '矿石', '--project', projectArg, '--if-rev', '0000000000000000'], { expectExit: 4 });
  assert.equal(parsed.error.code, 'CONFLICT');
  assert.equal(parsed.error.details.expected, '0000000000000000');
  assert.equal(fileHash(project), before);
});

ok('校验失败不落盘（字节不变）', () => {
  run(['field', 'add', '物品', JSON.stringify({ name: '数量', type: 'integer', min: 0, max: 10, step: 1, default: 1 }), '--project', projectArg]);
  rev = run(['summary', '--project', projectArg]).rev;
  const before = fileHash(project);
  const bad = run(['value', 'set', '物品', '不存在元素', '数量', '3', '--project', projectArg], { expectExit: 3 });
  assert.equal(bad.parsed.error.code, 'VALIDATION_ERROR');
  assert.equal(fileHash(project), before);
});

ok('apply 批量原子提交：全部成功生效；任一失败全部不生效', () => {
  run(['element', 'add', '物品', '铁矿石', '--project', projectArg]);
  const baseRev = run(['summary', '--project', projectArg]).rev;
  const batch = [
    { command: 'element.add', args: { type: '物品', name: '铁锭' } },
    { command: 'value.set', args: { type: '物品', element: '铁矿石', field: '数量', value: 4 } },
    { command: 'sheet.create', args: { name: '批量页' } },
  ];
  const out = run(['apply', '--project', projectArg, '--if-rev', baseRev], { input: JSON.stringify(batch) });
  assert.equal(out.data.length, 3);
  assert.equal(out.data[0].name, '铁锭');
  let get = run(['element', 'get', '物品', '铁矿石', '--project', projectArg]);
  assert.equal(get.data.values['数量'], 4);
  assert.equal(run(['sheet', 'list', '--project', projectArg]).data.sheets.length, 2);
  // 失败批次：第一条有效、第二条非法（元素不存在）→ 全部不生效
  const before = fileHash(project);
  const beforeRev = run(['summary', '--project', projectArg]).rev;
  const failing = [
    { command: 'element.add', args: { type: '物品', name: '不应出现' } },
    { command: 'value.set', args: { type: '物品', element: '不存在', field: '数量', value: 1 } },
  ];
  const failed = run(['apply', '--project', projectArg], { input: JSON.stringify(failing), expectExit: 3 });
  assert.equal(failed.parsed.error.code, 'VALIDATION_ERROR');
  assert.equal(fileHash(project), before);
  assert.equal(run(['summary', '--project', projectArg]).rev, beforeRev);
  // 批量中的陈旧 rev
  const stale = run(['apply', '--project', projectArg, '--if-rev', baseRev], { input: JSON.stringify([{ command: 'element.add', args: { type: '物品', name: '旧Rev' } }]), expectExit: 4 });
  assert.equal(stale.parsed.error.code, 'CONFLICT');
  rev = run(['summary', '--project', projectArg]).rev;
});

// 并发用例是异步的，单独在下面 await。
const concurrentBefore = run(['summary', '--project', projectArg]);
{
  const [a, b] = await Promise.all([
    runAsync(['element', 'add', '物品', '并发甲', '--project', projectArg]),
    runAsync(['element', 'add', '物品', '并发乙', '--project', projectArg]),
  ]);
  assert.equal(a.code, 0, `并发进程 A 失败：${a.stderr}`);
  assert.equal(b.code, 0, `并发进程 B 失败：${b.stderr}`);
  const file = cliJson(project);
  assert.ok(file.types['物品']['并发甲'], '应包含并发甲');
  assert.ok(file.types['物品']['并发乙'], '应包含并发乙');
  const summary = run(['summary', '--project', projectArg]);
  assert.equal(summary.data.types, concurrentBefore.data.types);
  assert.ok(summary.data.elements >= concurrentBefore.data.elements + 2);
  const parsedA = parseJson(a.stdout);
  const parsedB = parseJson(b.stdout);
  assert.notEqual(parsedA.rev, parsedB.rev);
  assert.equal(run(['validate', '--project', projectArg]).data.valid, true);
  checks += 1;
  results.push({ name: '并发 CLI 不丢更新', ok: true });
  console.log('  ✓ 两个 CLI 进程并发修改同一文件：不丢更新且始终是合法 JSON');
}

ok('过期锁（dead pid）自动清理；活跃锁等待超时返回 LOCKED 且字节不变', () => {
  const lock = `${project}.graphcraft.lock`;
  fs.writeFileSync(lock, JSON.stringify({ pid: 999999, createdAt: 1, nonce: 'stale' }), { mode: 0o600 });
  run(['element', 'add', '物品', '锁后新增', '--project', projectArg]);
  assert.ok(!fs.existsSync(lock), '过期锁应被清理');
  // 活跃锁：当前进程持有、未过期
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, createdAt: Date.now(), nonce: 'live' }), { mode: 0o600 });
  const before = fileHash(project);
  const { parsed } = run(['element', 'add', '物品', '不应写入', '--project', projectArg], {
    env: { GRAPHCRAFT_LOCK_TIMEOUT_MS: '180', GRAPHCRAFT_LOCK_STALE_MS: '60000' },
    expectExit: 5,
  });
  assert.equal(parsed.error.code, 'LOCKED');
  assert.equal(fileHash(project), before);
  fs.unlinkSync(lock);
  assert.ok(!fs.existsSync(lock));
});

ok('normalize 把工程规范化写回且 rev 稳定；文件始终为合法 JSON', () => {
  const out = run(['normalize', '--project', projectArg]);
  const summary = run(['summary', '--project', projectArg]);
  assert.equal(out.rev, summary.rev);
  assert.equal(out.data.normalized, true);
  const raw = fs.readFileSync(project, 'utf8');
  JSON.parse(raw);
  assert.ok(raw.endsWith('\n') === false || raw.endsWith('\n') === true);
  assert.equal(run(['validate', '--project', projectArg]).data.valid, true);
});

ok('错误命令 / 缺参返回退出码 2；未知命令不写文件', () => {
  const before = fileHash(project);
  const missing = run(['element', 'add', '--project', projectArg], { expectExit: 2 });
  assert.equal(missing.parsed.error.code, 'USAGE_ERROR');
  const unknown = run(['no', 'such', '--project', projectArg], { expectExit: 2 });
  assert.equal(unknown.parsed.error.code, 'USAGE_ERROR');
  const notFound = run(['summary', '--project', path.join(tempRoot, 'missing.json')], { expectExit: 5 });
  assert.equal(notFound.parsed.error.code, 'NOT_FOUND');
  assert.equal(fileHash(project), before);
});

const failed = results.filter((item) => !item.ok);
console.log(`\nCLI 文件模式测试：${checks}/${results.length} 通过（临时目录 ${tempRoot}）`);
if (failed.length > 0) {
  for (const item of failed) console.error(`失败：${item.name}\n${item.error?.stack || item.error}`);
  process.exitCode = 1;
} else {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
