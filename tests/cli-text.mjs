#!/usr/bin/env node
/**
 * CLI 默认文本输出 / 显式 JSON 机器模式 / GNU 选项习惯回归（不需要 Electron）。
 *
 * 覆盖：默认 --help、--version、错误、summary、写命令为文本；--format json / --format=json / --json
 * 等价且保留原 JSON 契约；-f 等价 --force；-- 终止选项解析（含以 -- 开头的名字）；解析早期失败的错误格式。
 *
 * 运行：node scripts/build-cli.mjs && node tests/cli-text.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const builtCli = path.join(root, 'dist-cli', 'graphcraft.mjs');
assert.ok(fs.existsSync(builtCli), `找不到构建产物 ${builtCli}，请先运行 npm run build:cli`);

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'graphcraft-cli-text-'));
const standaloneDir = path.join(tempRoot, 'standalone');
const dataDir = path.join(tempRoot, 'user-data');
fs.mkdirSync(standaloneDir, { recursive: true });
fs.mkdirSync(dataDir, { recursive: true });
const cli = path.join(standaloneDir, 'graphcraft.mjs');
fs.copyFileSync(builtCli, cli);

function baseEnv() {
  const env = { ...process.env };
  delete env.NODE_PATH;
  delete env.GRAPHCRAFT_PROJECT;
  delete env.GRAPHCRAFT_ENDPOINT_FILE;
  env.GRAPHCRAFT_USER_DATA_DIR = dataDir;
  env.NODE_OPTIONS = '';
  return env;
}

function run(args, { input, expectExit = 0 } = {}) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: standaloneDir,
    env: baseEnv(),
    encoding: 'utf8',
    input,
    timeout: 30000,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  assert.equal(
    result.status,
    expectExit,
    `命令 graft ${args.join(' ')} 退出码应为 ${expectExit}，实际 ${result.status}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`,
  );
  return result;
}

/** 整个 stdout 是否就是一个 JSON 对象（用于断言“默认不是 JSON 原样”）。 */
function isJsonObject(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed.startsWith('{')) return false;
  try {
    return typeof JSON.parse(trimmed) === 'object' && JSON.parse(trimmed) !== null;
  } catch {
    return false;
  }
}

function jsonParse(text, label) {
  const trimmed = String(text ?? '').trim();
  assert.ok(trimmed, `${label} 输出为空`);
  return JSON.parse(trimmed);
}

const results = [];
function check(name, fn) {
  try {
    const detail = fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (error) {
    results.push({ name, ok: false, error });
    console.error(`  ✗ ${name}\n      ${error instanceof Error ? error.message : String(error)}`);
  }
}

const project = path.join(tempRoot, 'project.json');
const projectArg = path.relative(standaloneDir, project);
let rev = '';

console.log('▶ 默认文本（人机接口优先）');

check('默认 --help / -h / help / 分组帮助 / 单命令帮助 / 无参数均为文本（退出 0）', () => {
  for (const args of [['--help'], ['-h'], ['help'], []]) {
    const result = run(args);
    assert.equal(result.stderr, '', `${args.join(' ')} stderr 应为空`);
    assert.match(result.stdout, /^graft <command> /, `${args.join(' ')} 应输出全局帮助文本`);
    assert.ok(!isJsonObject(result.stdout), `${args.join(' ')} 不应输出 JSON`);
    assert.ok(result.stdout.includes('graft type list'), '全局帮助应列出子命令用法');
    assert.ok(result.stdout.includes('--format json'), '全局帮助应说明 --format json');
  }
  const helpCmd = run(['help', 'type', 'create']);
  assert.match(helpCmd.stdout, /^graft type create /);
  assert.ok(helpCmd.stdout.includes('参数:'));
  assert.ok(!isJsonObject(helpCmd.stdout));
  for (const args of [['type', '--help'], ['type', '-h'], ['help', 'type']]) {
    const group = run(args);
    assert.match(group.stdout, /^graft type <command>/, `${args.join(' ')} 应输出分组帮助文本`);
    assert.ok(group.stdout.includes('graft type list'));
    assert.ok(!isJsonObject(group.stdout));
  }
  const explicitText = run(['--format', 'text', '--help']);
  assert.match(explicitText.stdout, /^graft <command> /);
  const explicitTextEq = run(['--format=text', '--help']);
  assert.match(explicitTextEq.stdout, /^graft <command> /);
});

check('默认 --version / -V 输出 `graft <版本>` 文本；guide / commands 为文本', () => {
  const version = run(['--version']);
  assert.equal(version.stderr, '');
  assert.match(version.stdout, /^graft \d+\.\d+\.\d+\n$/);
  assert.equal(run(['-V']).stdout, version.stdout);
  const guide = run(['guide']);
  assert.ok(guide.stdout.startsWith('# GraphCraft CLI Agent'));
  assert.ok(guide.stdout.includes('--format json'), '指南应说明 Agent 调用须显式 --format json');
  assert.ok(!isJsonObject(guide.stdout));
  const commands = run(['commands']);
  assert.ok(commands.stdout.includes('graft element add'));
  assert.ok(commands.stdout.includes('graft init '));
  assert.ok(!isJsonObject(commands.stdout));
});

check('显式机器模式保留原 JSON 帮助 / 版本 / 命令目录 / 指南结构', () => {
  const version = jsonParse(run(['--version', '--json']).stdout, 'version');
  assert.equal(version.ok, true);
  assert.equal(version.command, '__version__');
  assert.equal(version.data.name, 'graft');
  assert.equal(typeof version.data.version, 'string');
  assert.deepEqual(jsonParse(run(['--format=json', '--version']).stdout, 'version='), version, '--format=json 应与 --json 等价');

  const help = jsonParse(run(['--help', '--format', 'json']).stdout, 'help');
  assert.equal(help.command, '__help__');
  assert.equal(help.data.name, 'graft');
  assert.ok(help.data.usage.startsWith('graft <command>'));
  assert.equal(typeof help.data.text, 'string');
  assert.ok(help.data.text.startsWith('graft <command> '));

  const group = jsonParse(run(['type', '--help', '--json']).stdout, 'group');
  assert.equal(group.command, '__command_help__');
  assert.equal(group.data.id, 'type');

  const command = jsonParse(run(['help', 'type', 'create', '--json']).stdout, 'command');
  assert.equal(command.data.id, 'type.create');

  const guide = jsonParse(run(['guide', '--json']).stdout, 'guide');
  assert.equal(guide.command, '__guide__');
  assert.match(guide.data.guide, /GraphCraft CLI Agent/);

  const commands = jsonParse(run(['commands', '--format', 'json']).stdout, 'commands');
  assert.equal(commands.command, '__commands__');
  assert.ok(commands.data.commands.some((item) => item.id === 'element.add'));

  for (const args of [['init', '--help', '--json'], ['apply', '--help', '--json']]) {
    const special = jsonParse(run(args, { input: '' }).stdout, args.join(' '));
    assert.equal(special.command, '__command_help__');
    assert.ok(['init', 'apply'].includes(special.data.id));
  }
});

check('--help 不执行命令、不读 stdin、不写文件（文本与 JSON 模式）', () => {
  const initHelp = run(['init', '--help'], { input: '' });
  assert.match(initHelp.stdout, /^graft init <path>/);
  assert.ok(initHelp.stdout.includes('--force'));
  assert.ok(!isJsonObject(initHelp.stdout));
  const applyHelp = run(['apply', '--help'], { input: '' });
  assert.match(applyHelp.stdout, /^graft apply \[ops\.json\|-\]/);
  assert.ok(!isJsonObject(applyHelp.stdout));
  const initHelpJson = jsonParse(run(['init', '--help', '--json'], { input: '' }).stdout, 'init --help --json');
  assert.equal(initHelpJson.data.id, 'init');
  const applyHelpJson = jsonParse(run(['apply', '--help', '--json'], { input: '' }).stdout, 'apply --help --json');
  assert.equal(applyHelpJson.data.id, 'apply');
  assert.ok(!fs.existsSync(path.join(standaloneDir, '--help')), '--help 不应被当作路径创建文件');
  for (const args of [['guide', '--help'], ['commands', '--help']]) {
    const result = run(args);
    assert.match(result.stdout, /^graft <command> /, `${args.join(' ')} 应输出全局帮助文本`);
  }
});

check('默认 init 输出文本（含 rev），工程文件已创建', () => {
  const result = run(['init', projectArg]);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /^initialized: /m);
  assert.ok(result.stdout.includes('name: 未命名工程'));
  assert.ok(result.stdout.includes('overwritten: false'));
  const match = result.stdout.match(/^rev: ([0-9a-f]{16})$/m);
  assert.ok(match, '写入命令文本应含 `rev: <16 位>`');
  rev = match[1];
  assert.ok(!isJsonObject(result.stdout));
  assert.ok(fs.existsSync(project));
  return `rev=${rev}`;
});

console.log('▶ 普通命令默认文本');

check('默认 summary / validate / type list / type get 为可读文本', () => {
  const summary = run(['summary', '--project', projectArg]);
  assert.equal(summary.stderr, '');
  const lines = summary.stdout.split('\n');
  for (const expected of ['name: 未命名工程', `rev: ${rev}`, 'format: recipe-loom', 'version: 3', 'types: 3', 'elements: 0', 'sheets: 1', 'tables: 0']) {
    assert.ok(lines.includes(expected), `summary 文本缺少 ${expected}`);
  }
  assert.ok(!isJsonObject(summary.stdout));

  const validate = run(['validate', '--project', projectArg]);
  assert.ok(validate.stdout.split('\n').includes('valid: true'));
  assert.ok(validate.stdout.split('\n').includes(`rev: ${rev}`));
  assert.ok(!isJsonObject(validate.stdout));

  const list = run(['type', 'list', '--project', projectArg]);
  const typeLines = list.stdout.trim().split('\n');
  assert.equal(typeLines[0], 'types: 3');
  for (const name of ['物品', '配方', '建筑']) {
    assert.ok(
      typeLines.some((line) => line.startsWith(`${name}  fields=`) && line.includes('elements=') && line.includes('builtin=true')),
      `type list 应每个类型一行：${name}`,
    );
  }
  assert.ok(!isJsonObject(list.stdout));

  const typeGet = run(['type', 'get', '物品', '--project', projectArg]);
  assert.ok(typeGet.stdout.includes('name: 物品'));
  assert.ok(typeGet.stdout.includes('fields: 1'));
  assert.ok(typeGet.stdout.includes('elements: 0'));
  assert.ok(typeGet.stdout.includes('  - 类型: type=enum'));
  assert.ok(!isJsonObject(typeGet.stdout));
});

check('默认写命令输出结果摘要与 rev，紧随其后的读取命令可看到修改', () => {
  const add = run(['element', 'add', '物品', '铁矿石', '--project', projectArg]);
  assert.match(add.stdout, /^created: element 物品\/铁矿石$/m);
  const addRev = add.stdout.match(/^rev: ([0-9a-f]{16})$/m);
  assert.ok(addRev, 'element add 文本应含 rev');
  assert.ok(!isJsonObject(add.stdout));
  const elem = run(['element', 'get', '物品', '铁矿石', '--project', projectArg]);
  assert.ok(elem.stdout.split('\n').includes('type: 物品'));
  assert.ok(elem.stdout.split('\n').includes('name: 铁矿石'));
  assert.ok(elem.stdout.split('\n').includes('values:'));
  assert.ok(elem.stdout.includes('  类型:'), '默认字段值应逐行展示');
  assert.ok(!isJsonObject(elem.stdout));

  const field = run([
    'field', 'add', '物品', JSON.stringify({ name: '数量', type: 'integer', min: 0, max: 99, step: 1, default: 0 }),
    '--project', projectArg,
  ]);
  assert.match(field.stdout, /^added: field 物品\.数量$/m);
  assert.match(field.stdout, /^rev: [0-9a-f]{16}$/m);
  const set = run(['value', 'set', '物品', '铁矿石', '数量', '5', '--project', projectArg]);
  assert.match(set.stdout, /^set: 物品\/铁矿石\.数量 = 5$/m);
  const setRev = set.stdout.match(/^rev: ([0-9a-f]{16})$/m);
  assert.ok(setRev);
  assert.ok(!isJsonObject(set.stdout));

  const list = run(['element', 'list', '物品', '--project', projectArg]);
  assert.ok(list.stdout.includes('type: 物品'));
  assert.ok(list.stdout.includes('elements: 1'));
  assert.ok(list.stdout.split('\n').includes('铁矿石'));
  assert.ok(list.stdout.split('\n').includes('  数量: 5'));
  assert.ok(!isJsonObject(list.stdout));

  // 用文本输出的 rev 作为 --if-rev 继续写入
  const renamed = run(['element', 'rename', '物品', '铁矿石', '铁矿石改', '--project', projectArg, '--if-rev', setRev[1]]);
  assert.match(renamed.stdout, /^renamed: element 物品\/铁矿石 → 铁矿石改$/m);
  assert.match(renamed.stdout, /^rev: [0-9a-f]{16}$/m);

  const sheet = run(['sheet', 'create', '第二页', '--project', projectArg]);
  assert.match(sheet.stdout, /^created: sheet 第二页 \(/m);
  const sheets = run(['sheet', 'list', '--project', projectArg]);
  assert.ok(sheets.stdout.includes('sheets: 2'));
  assert.ok(sheets.stdout.includes('第二页'));
  assert.ok(!isJsonObject(sheets.stdout));
});

check('apply 批量文本逐条给出结果并以总 rev 结尾', () => {
  const batch = [
    { command: 'element.add', args: { type: '物品', name: '批量元素' } },
    { command: 'value.set', args: { type: '物品', element: '批量元素', field: '数量', value: 2 } },
  ];
  const result = run(['apply', '--project', projectArg], { input: JSON.stringify(batch) });
  assert.ok(result.stdout.includes('applied: 2'));
  assert.ok(result.stdout.includes('element.add: created: element 物品/批量元素'));
  assert.ok(result.stdout.includes('value.set: set: 物品/批量元素.数量 = 2'));
  assert.match(result.stdout, /^rev: [0-9a-f]{16}$/m);
  assert.ok(!isJsonObject(result.stdout));
});

console.log('▶ 机器模式等价与选项习惯');

check('--format json / --format=json / --json 输出完全一致且保留原 JSON 契约', () => {
  const spaced = run(['summary', '--project', projectArg, '--format', 'json']);
  const equals = run(['summary', '--project', projectArg, '--format=json']);
  const flag = run(['summary', '--project', projectArg, '--json']);
  assert.equal(spaced.stdout, equals.stdout);
  assert.equal(spaced.stdout, flag.stdout);
  const parsed = JSON.parse(spaced.stdout);
  assert.equal(parsed.ok, true);
  assert.match(parsed.rev, /^[0-9a-f]{16}$/);
  assert.equal(parsed.data.name, '未命名工程');
  assert.equal(parsed.data.types, 3);

  const write = JSON.parse(run(['element', 'add', '物品', 'JSON模式元素', '--project', projectArg, '--json']).stdout);
  assert.equal(write.ok, true);
  assert.match(write.rev, /^[0-9a-f]{16}$/);
  assert.equal(write.data.name, 'JSON模式元素');
  assert.equal(write.data.created[0].name, 'JSON模式元素');
});

check('--pretty 只影响 JSON 输出，文本模式忽略', () => {
  const pretty = run(['summary', '--project', projectArg, '--pretty']);
  assert.ok(pretty.stdout.startsWith('name: '));
  assert.ok(!pretty.stdout.includes('"ok": true'));
  assert.ok(!isJsonObject(pretty.stdout));
  const prettyJson = run(['summary', '--project', projectArg, '--pretty', '--json']);
  assert.ok(prettyJson.stdout.includes('\n  "ok": true'), '--pretty 应缩进 JSON');
});

check('-f 等价 --force；init 默认不覆盖时输出文本错误（退出 5）', () => {
  const forcedPath = path.join(tempRoot, 'force.graft');
  const forcedArg = path.relative(standaloneDir, forcedPath);
  const first = run(['init', forcedArg]);
  assert.equal(first.status, 0);
  const before = fs.readFileSync(forcedPath, 'utf8');
  const exists = run(['init', forcedArg], { expectExit: 5 });
  assert.equal(exists.stdout, '');
  assert.match(exists.stderr, /^graft: /);
  assert.ok(!exists.stderr.includes("Try 'graft --help' for more information."), '非用法错误不附用法提示');
  assert.equal(fs.readFileSync(forcedPath, 'utf8'), before, '默认 init 不覆盖已有文件');
  const short = run(['init', '-f', forcedArg]);
  assert.ok(short.stdout.split('\n').includes('overwritten: true'));
  assert.match(short.stdout, /^rev: [0-9a-f]{16}$/m);
  const long = run(['init', forcedArg, '--force']);
  assert.ok(long.stdout.split('\n').includes('overwritten: true'));
  const longJson = JSON.parse(run(['init', forcedArg, '--force', '--json']).stdout);
  assert.equal(longJson.data.overwritten, true);
});

check('-- 之后的 token 一律视为位置参数（含以 -- / - 开头的名字），全局选项不再被识别', () => {
  const weird = run(['element', 'add', '物品', '--json', '--project', projectArg, '--', '--奇怪名']);
  const weirdJson = jsonParse(weird.stdout, 'element add -- --奇怪名');
  assert.equal(weirdJson.ok, true);
  assert.equal(weirdJson.data.name, '--奇怪名');
  const getWeird = run(['element', 'get', '物品', '--format=json', '--project', projectArg, '--', '--奇怪名']);
  assert.equal(jsonParse(getWeird.stdout, 'element get -- --奇怪名').data.name, '--奇怪名');
  // -- 之后的 --help 是位置参数，不触发帮助，也不执行帮助
  const flagName = run(['element', 'add', '物品', '--json', '--project', projectArg, '--', '--help']);
  const flagJson = jsonParse(flagName.stdout, 'element add -- --help');
  assert.equal(flagJson.data.name, '--help');
  // -- 之后的 --project / --format 不再被识别为全局选项
  const ignored = run(['summary', '--project', projectArg, '--json', '--', '--project', projectArg], { expectExit: 2 });
  assert.equal(ignored.stdout, '');
  assert.equal(jsonParse(ignored.stderr, 'summary -- --project').error.code, 'USAGE_ERROR');
  const ignoredFormat = run(['summary', '--project', projectArg, '--', '--format', 'json'], { expectExit: 2 });
  assert.equal(ignoredFormat.stdout, '');
  assert.match(ignoredFormat.stderr, /^graft: /);
  assert.ok(!isJsonObject(ignoredFormat.stderr));
  // init -- <path>
  const dashInit = path.join(tempRoot, 'dash-init.graft');
  const r = run(['init', '--', path.relative(standaloneDir, dashInit)]);
  assert.equal(r.status, 0);
  assert.ok(fs.existsSync(dashInit), 'init -- <path> 应创建工程');
  const dashInitJson = path.join(tempRoot, 'dash-init-json.graft');
  const rJson = run(['init', '--json', '--', path.relative(standaloneDir, dashInitJson)]);
  assert.equal(jsonParse(rJson.stdout, 'init --json -- <path>').ok, true);
  assert.ok(fs.existsSync(dashInitJson));
});

console.log('▶ 错误文本与 JSON 错误');

check('未知命令 / 未知选项为文本错误（退出 2，附用法提示），stdout 为空', () => {
  const unknown = run(['no', 'such', '--project', projectArg], { expectExit: 2 });
  assert.equal(unknown.stdout, '');
  assert.match(unknown.stderr, /^graft: 未知命令：no such/);
  assert.ok(unknown.stderr.includes("Try 'graft --help' for more information."));
  assert.ok(!isJsonObject(unknown.stderr));
  const unknownOpt = run(['summary', '--bogus', '--project', projectArg], { expectExit: 2 });
  assert.equal(unknownOpt.stdout, '');
  assert.match(unknownOpt.stderr, /^graft: /);
  assert.ok(unknownOpt.stderr.includes('--bogus'));
  assert.ok(unknownOpt.stderr.includes("Try 'graft --help' for more information."));
  const missing = run(['element', 'add', '--project', projectArg], { expectExit: 2 });
  assert.equal(missing.stdout, '');
  assert.match(missing.stderr, /^graft: 命令「element\.add」缺少参数/);
  assert.ok(missing.stderr.includes("Try 'graft --help' for more information."));
  // 显式 --format text 同样
  const explicit = run(['no', 'such', '--format', 'text'], { expectExit: 2 });
  assert.match(explicit.stderr, /^graft: /);
});

check('显式机器模式下错误为 stderr 单个 JSON（含解析早期失败）', () => {
  const unknown = run(['no', 'such', '--project', projectArg, '--json'], { expectExit: 2 });
  assert.equal(unknown.stdout, '');
  const parsed = JSON.parse(unknown.stderr);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.error.code, 'USAGE_ERROR');
  assert.ok(typeof parsed.error.message === 'string' && parsed.error.message.length > 0);
  const stale = run(['element', 'add', '物品', '冲突', '--project', projectArg, '--if-rev', '0000000000000000', '--format=json'], { expectExit: 4 });
  assert.equal(stale.stdout, '');
  assert.equal(JSON.parse(stale.stderr).error.code, 'CONFLICT');
  const validate = run(['validate', '--project', path.join(tempRoot, 'missing.json'), '--json'], { expectExit: 5 });
  assert.equal(validate.stdout, '');
  assert.equal(JSON.parse(validate.stderr).error.code, 'NOT_FOUND');

  // 解析早期失败（--format 非法值）：默认按是否显式请求 json 决定错误格式
  const earlyText = run(['--format', 'yaml', 'summary'], { expectExit: 2 });
  assert.equal(earlyText.stdout, '');
  assert.equal(
    earlyText.stderr,
    "graft: 参数 --format 只能是 json 或 text\nTry 'graft --help' for more information.\n",
    '非法 --format 默认应为文本错误',
  );
  const earlyJson = run(['--format', 'yaml', 'summary', '--json'], { expectExit: 2 });
  assert.equal(earlyJson.stdout, '');
  assert.equal(JSON.parse(earlyJson.stderr).error.code, 'USAGE_ERROR');
  const earlyJsonFlag = run(['--format=json', '--format', 'yaml'], { expectExit: 2 });
  assert.equal(JSON.parse(earlyJsonFlag.stderr).error.code, 'USAGE_ERROR');
  const earlyJsonSpaced = run(['--format', 'json', '--format', 'yaml'], { expectExit: 2 });
  assert.equal(JSON.parse(earlyJsonSpaced.stderr).error.code, 'USAGE_ERROR');
  // JSON 错误也受 --pretty 影响
  const prettyError = run(['no', 'such', '--json', '--pretty'], { expectExit: 2 });
  assert.ok(prettyError.stderr.includes('\n  "ok": false'), '--pretty 应缩进 JSON 错误');
});

check('校验失败文本错误列出 details.errors 且不附用法提示', () => {
  const corrupt = path.join(tempRoot, 'corrupt.json');
  const raw = JSON.parse(fs.readFileSync(project, 'utf8'));
  delete raw.editor.schema['物品'].fields[0].source;
  fs.writeFileSync(corrupt, JSON.stringify(raw, null, 2));
  const before = fs.readFileSync(corrupt, 'utf8');
  const result = run(['validate', '--project', corrupt], { expectExit: 3 });
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^graft: 工程校验失败：/);
  assert.ok(result.stderr.split('\n').some((line) => line.startsWith('  - ')), '应逐行列出校验问题');
  assert.ok(!result.stderr.includes("Try 'graft --help' for more information."));
  assert.equal(fs.readFileSync(corrupt, 'utf8'), before, 'validate 不写回损坏文件');
});

const failed = results.filter((item) => !item.ok);
console.log(`\nCLI 文本模式测试：${results.length - failed.length}/${results.length} 通过（临时目录 ${tempRoot}）`);
if (failed.length > 0) {
  for (const item of failed) console.error(`失败：${item.name}\n${item.error?.stack || item.error}`);
  process.exitCode = 1;
} else {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
