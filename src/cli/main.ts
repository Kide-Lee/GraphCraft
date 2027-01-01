/**
 * GraphCraft 全局 CLI 入口（自包含 ESM 产物由 scripts/build-cli.mjs 生成）。
 *
 * 只依赖 Node >= 22.12 内置模块与仓库内共享命令层；不启动网络服务/端口。
 */
import fs from 'node:fs';
import process from 'node:process';
import { describeCommands, getCommandDef, listCommandDefs, type CommandDef, type ParamDef } from '../application/commands';
import { validateRawProjectText } from '../application/commands/rawValidate';
import type { CommandRequest } from '../application/commands/types';
import { GUIDE_TEXT, EXIT_CODES, CLI_VERSION } from './guide';
import { CliError, cliErrorFromUnknown } from './errors';
import { executeInFileMode, initProjectFile, resolveProjectPath } from './fileMode';
import { probeProjectOwner, runViaBridge } from './bridge';
import { renderBatchText, renderCommandText } from './text';

interface GlobalOptions {
  project?: string;
  ifRev?: string;
  format: 'json' | 'text';
  pretty: boolean;
  help: boolean;
  version: boolean;
  force: boolean;
  rest: string[];
}

const SHORTHAND: Record<string, string> = {
  summary: 'project.summary',
  validate: 'project.validate',
  normalize: 'project.normalize',
};

const NOUNS = new Set(['project', 'type', 'field', 'option', 'element', 'value', 'reference', 'sheet', 'table', 'layout']);

function valueOfFlag(argv: string[], index: number, name: string): { value: string; next: number } {
  const token = argv[index];
  const eq = token.indexOf('=');
  if (eq >= 0) {
    const value = token.slice(eq + 1);
    if (!value) throw new CliError('USAGE_ERROR', `参数 ${name} 缺少值`, 2);
    return { value, next: index + 1 };
  }
  const next = argv[index + 1];
  if (next === undefined || next.startsWith('--')) {
    throw new CliError('USAGE_ERROR', `参数 ${name} 缺少值`, 2);
  }
  return { value: next, next: index + 2 };
}

/**
 * 是否显式请求了机器可读 JSON 输出（用于解析早期失败时的错误格式判断）。
 * 与 parseGlobals 一致：`--` 之后的 token 不再当作选项。
 */
function detectJsonRequest(argv: string[]): boolean {
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--') break;
    if (token === '--json') return true;
    if (token === '--format' && argv[index + 1] === 'json') return true;
    if (token.startsWith('--format=') && token.slice('--format='.length) === 'json') return true;
  }
  return false;
}

/**
 * 先剥离全局参数与 --help/--version，其余交给具体命令解析。
 * `--` 终止选项解析：标记本身保留在 rest 中（后续 token 全部按位置参数处理）。
 */
function parseGlobals(argv: string[]): GlobalOptions {
  const options: GlobalOptions = { format: 'text', pretty: false, help: false, version: false, force: false, rest: [] };
  for (let index = 0; index < argv.length; ) {
    const token = argv[index];
    if (token === '--') {
      // 保留终止标记，供子命令参数解析把其后 token 全部当作位置参数。
      options.rest.push(...argv.slice(index));
      break;
    }
    if (token === '--project' || token.startsWith('--project=') || token === '-p') {
      const parsed = token === '-p' ? valueOfFlag(['-p', ...argv.slice(index + 1)], 0, '--project') : valueOfFlag(argv, index, '--project');
      options.project = parsed.value;
      index = token === '-p' ? index + parsed.next : parsed.next;
      continue;
    }
    if (token === '--if-rev' || token.startsWith('--if-rev=')) {
      const parsed = valueOfFlag(argv, index, '--if-rev');
      if (!parsed.value.trim()) throw new CliError('USAGE_ERROR', '参数 --if-rev 不能为空', 2);
      options.ifRev = parsed.value.trim();
      index = parsed.next;
      continue;
    }
    if (token === '--format' || token.startsWith('--format=')) {
      const parsed = valueOfFlag(argv, index, '--format');
      if (parsed.value !== 'json' && parsed.value !== 'text') {
        throw new CliError('USAGE_ERROR', '参数 --format 只能是 json 或 text', 2);
      }
      options.format = parsed.value;
      index = parsed.next;
      continue;
    }
    if (token === '--json') { options.format = 'json'; index += 1; continue; }
    if (token === '--pretty') { options.pretty = true; index += 1; continue; }
    if (token === '--help' || token === '-h') { options.help = true; index += 1; continue; }
    if (token === '--version' || token === '-V') { options.version = true; index += 1; continue; }
    if (token === '--force' || token === '-f') { options.force = true; index += 1; continue; }
    options.rest.push(token);
    index += 1;
  }
  return options;
}

const GLOBAL_USAGE = 'graft <command> [args...] [--project <path>] [--if-rev <rev>] [--format json|text] [--json] [--pretty]';
const GLOBAL_OPTIONS_LINE = '全局参数: --project <path> (-p)  --if-rev <rev>  --format json|text  --json  --pretty';
const OUTPUT_NOTE = '输出: 默认人读文本；--format json 或 --json 输出机器可读 JSON（--pretty 仅影响 JSON 缩进）。';

function globalHelpText(): string {
  const items = allCommandCatalog();
  const lines = [
    GLOBAL_USAGE,
    '',
    `GraphCraft CLI ${CLI_VERSION} — 本地读写 GraphCraft 工程 JSON（共 ${items.length} 条命令）`,
    '',
    '命令：',
  ];
  for (const item of items) lines.push(`  ${String(item.usage)}`);
  lines.push(
    '',
    `命令分组：${[...NOUNS].join(' / ')}`,
    '  graft <分组> --help        查看该组所有子命令（等价：graft help <分组>）',
    '  graft <命令> --help        查看单条命令（等价：graft help <命令>）',
    '  graft guide                查看 Agent 标准流程（Agent / 脚本配合 --format json）',
    '  graft commands             命令目录（--format json 输出完整参数定义）',
    '',
    '输出：默认人读文本；加 --format json（或 --json）才输出机器可读 JSON。帮助、版本、指南默认也是文本。',
    '--project <path>（-p）或环境变量 GRAPHCRAFT_PROJECT；init 用位置参数 <path>',
    '--force（-f）仅用于 init：允许覆盖已有文件；-- 之后的 token 一律视为位置参数。',
    `退出码：${Object.entries(EXIT_CODES).map(([code, label]) => `${code} ${label}`).join('；')}`,
  );
  return lines.join('\n');
}

function globalHelpData(): Record<string, unknown> {
  return {
    name: 'graft',
    version: CLI_VERSION,
    usage: GLOBAL_USAGE,
    project: '--project <path> 或环境变量 GRAPHCRAFT_PROJECT；init 用位置参数 <path>',
    commands: allCommandCatalog().map((item) => ({ id: item.id, summary: item.summary, usage: item.usage, mutates: item.mutates })),
    exitCodes: EXIT_CODES,
    more: '运行 graft guide 查看 Agent 标准流程；graft commands 获取全部命令目录；graft help <command> 查看单条命令。默认输出人读文本，Agent / 脚本请显式加 --format json（或 --json）。',
    text: globalHelpText(),
  };
}

/** `graft <分组> --help` / `graft help <分组>`：列出该分组下全部子命令的帮助。 */
function commandGroupHelpData(noun: string): Record<string, unknown> | null {
  const defs = listCommandDefs().filter((def) => def.id.startsWith(`${noun}.`));
  if (defs.length === 0) return null;
  const aliases = Object.entries(SHORTHAND)
    .filter(([, id]) => id.startsWith(`${noun}.`))
    .map(([alias]) => alias);
  const usage = `graft ${noun} <command> [args...]`;
  const lines = [usage, '', `「${noun}」命令组（共 ${defs.length} 条子命令）：`, ''];
  for (const def of defs) lines.push(helpTextForCommand(def), '');
  if (aliases.length > 0) {
    lines.push(`等价简写：${aliases.map((alias) => `graft ${alias}`).join(' / ')}`);
  }
  lines.push(`用 graft ${noun} <command> --help 或 graft help ${noun} <command> 查看单条命令的参数。`);
  return {
    id: noun,
    noun,
    summary: `「${noun}」命令组（共 ${defs.length} 条子命令）`,
    usage,
    ...(aliases.length > 0 ? { aliases } : {}),
    commands: defs.map((def) => ({
      id: def.id,
      summary: def.summary,
      usage: def.usage,
      mutates: def.mutates,
      params: def.params,
    })),
    exitCodes: EXIT_CODES,
    text: lines.join('\n'),
  };
}

function resolveCommand(tokens: string[]): { def: CommandDef; consumed: number } | null {
  if (tokens.length === 0) return null;
  const first = tokens[0];
  if (SHORTHAND[first]) {
    return { def: getCommandDef(SHORTHAND[first])!, consumed: 1 };
  }
  if (first.includes('.')) {
    const def = getCommandDef(first);
    return def ? { def, consumed: 1 } : null;
  }
  if (NOUNS.has(first) && tokens[1] && !tokens[1].startsWith('-')) {
    const id = `${first}.${tokens[1]}`;
    const def = getCommandDef(id);
    return def ? { def, consumed: 2 } : null;
  }
  return null;
}

/** CLI 位置参数 / flag 文本 → JSON 类型：json / jsonArray / stringArray 在入口解析一次。 */
function parseCliParamValue(param: ParamDef, raw: string): unknown {
  if (param.type === 'json') {
    try {
      return JSON.parse(raw);
    } catch {
      throw new CliError('USAGE_ERROR', `参数「${param.name}」不是有效 JSON（字符串请加双引号）`, 2);
    }
  }
  if (param.type === 'jsonArray') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new CliError('USAGE_ERROR', `参数「${param.name}」不是有效 JSON 数组`, 2);
    }
    if (!Array.isArray(parsed)) throw new CliError('USAGE_ERROR', `参数「${param.name}」必须是 JSON 数组`, 2);
    return parsed;
  }
  if (param.type === 'stringArray') {
    const text = raw.trim();
    if (text.startsWith('[')) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new CliError('USAGE_ERROR', `参数「${param.name}」不是有效 JSON 数组`, 2);
      }
      if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== 'string')) {
        throw new CliError('USAGE_ERROR', `参数「${param.name}」必须是字符串数组`, 2);
      }
      return parsed;
    }
    return text ? text.split(',').map((item) => item.trim()).filter(Boolean) : [];
  }
  return raw;
}

/** 根据 ParamDef 把剩余 token 解析成 args（JSON 参数在入口解析，其余由命令层 normalizeArgs 校验）。 */
function parseCommandArgs(def: CommandDef, tokens: string[]): { args: Record<string, unknown>; extra: string[] } {
  const args: Record<string, unknown> = {};
  const positionalParams = def.params.filter((param) => param.positional === true);
  const flagParams = def.params.filter((param) => param.positional !== true);
  const flagMap = new Map<string, ParamDef>();
  for (const param of flagParams) flagMap.set(param.flag ?? param.name, param);
  const positionals: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === '--') {
      // 终止选项解析：其后 token 全部作为位置参数（即使以 -- 或 - 开头）。
      positionals.push(...tokens.slice(index + 1));
      break;
    }
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      const name = token.slice(2, eq >= 0 ? eq : undefined);
      const param = flagMap.get(name);
      if (!param) throw new CliError('USAGE_ERROR', `命令「${def.id}」不认识参数 --${name}`, 2);
      if (param.type === 'boolean') {
        if (eq >= 0) args[param.name] = token.slice(eq + 1);
        else args[param.name] = true;
        continue;
      }
      let value: string;
      if (eq >= 0) {
        value = token.slice(eq + 1);
      } else {
        const next = tokens[index + 1];
        if (next === undefined) throw new CliError('USAGE_ERROR', `参数 --${name} 缺少值`, 2);
        value = next;
        index += 1;
      }
      args[param.name] = parseCliParamValue(param, value);
      continue;
    }
    positionals.push(token);
  }
  if (positionals.length > positionalParams.length) {
    throw new CliError(
      'USAGE_ERROR',
      `命令「${def.id}」参数过多（用法：${def.usage}）`,
      2,
      { extra: positionals.slice(positionalParams.length) },
    );
  }
  positionals.forEach((value, index) => {
    const param = positionalParams[index];
    args[param.name] = parseCliParamValue(param, value);
  });
  for (const param of def.params) {
    if (param.required && args[param.name] === undefined) {
      throw new CliError('USAGE_ERROR', `命令「${def.id}」缺少参数 ${param.name}（用法：${def.usage}）`, 2);
    }
  }
  return { args, extra: [] };
}

function readStdinText(): string {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch (error) {
    throw cliErrorFromUnknown(error);
  }
}

function parseApplyOps(tokens: string[]): CommandRequest[] {
  if (tokens.length > 1) throw new CliError('USAGE_ERROR', 'apply 只接受一个 JSON 参数（省略或 - 时从 stdin 读取）', 2);
  const source = tokens[0];
  let text: string;
  if (source === undefined || source === '-') {
    text = readStdinText();
  } else if (source.trim().startsWith('[')) {
    text = source;
  } else {
    try {
      text = fs.readFileSync(source, 'utf8');
    } catch (error) {
      throw cliErrorFromUnknown(error);
    }
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new CliError('USAGE_ERROR', 'apply 的输入不是有效 JSON', 2);
  }
  if (!Array.isArray(raw)) throw new CliError('USAGE_ERROR', 'apply 的输入必须是命令数组', 2);
  if (raw.length === 0) throw new CliError('USAGE_ERROR', 'apply 的命令数组不能为空', 2);
  return raw.map((item, index) => {
    if (typeof item === 'string') {
      if (!getCommandDef(item)) throw new CliError('USAGE_ERROR', `第 ${index + 1} 条命令「${item}」不存在`, 2);
      return { command: item, args: {} };
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new CliError('USAGE_ERROR', `第 ${index + 1} 条命令必须是对象或命令 id`, 2);
    }
    const record = item as Record<string, unknown>;
    const command = typeof record.command === 'string' ? record.command : typeof record.id === 'string' ? record.id : '';
    if (!command || !getCommandDef(command)) {
      throw new CliError('USAGE_ERROR', `第 ${index + 1} 条命令「${command || '?'}」不存在`, 2);
    }
    const args = record.args;
    if (args !== undefined && (typeof args !== 'object' || args === null || Array.isArray(args))) {
      throw new CliError('USAGE_ERROR', `第 ${index + 1} 条命令的 args 必须是对象`, 2);
    }
    return { command, args: (args as Record<string, unknown> | undefined) ?? {} };
  });
}

interface SuccessContext {
  /** 普通命令 / init / apply 的命令 id（文本渲染用）。 */
  command?: string;
  /** apply 批量内各条命令的 id（与 data 数组一一对应）。 */
  batchCommands?: string[];
}

function formatSuccess(payload: Record<string, unknown>, options: GlobalOptions, context: SuccessContext = {}): string {
  if (options.format === 'json') return JSON.stringify(payload, null, options.pretty ? 2 : 0);
  const data = payload.data;
  const command = context.command ?? (typeof payload.command === 'string' ? payload.command : '');
  if (command === '__guide__' && typeof data === 'object' && data && 'guide' in data) {
    return String((data as { guide: unknown }).guide);
  }
  if (command === '__version__' && typeof data === 'object' && data && 'version' in data) {
    const record = data as { name?: unknown; version?: unknown };
    const name = typeof record.name === 'string' && record.name ? record.name : 'graft';
    return `${name} ${String(record.version)}`.trim();
  }
  if (command === '__help__' || command === '__commands__' || command === '__command_help__') {
    return typeof (data as { text?: unknown })?.text === 'string' ? String((data as { text: string }).text) : '';
  }
  const rev = typeof payload.rev === 'string' ? payload.rev : undefined;
  if (command === 'apply') return renderBatchText(context.batchCommands ?? [], data, { rev });
  return renderCommandText(command, data, { rev });
}

function helpTextForCommand(def: CommandDef): string {
  const lines = [`${def.usage}`, '', def.summary, '', `命令 id: ${def.id}`, `类型: ${def.mutates ? '写入（进入撤销历史 / 原子提交）' : '只读'}`];
  if (def.params.length > 0) {
    lines.push('', '参数:');
    for (const param of def.params) {
      const kind = param.positional ? '位置参数' : `--${param.flag ?? param.name}`;
      lines.push(`  ${param.name} (${param.type}${param.required ? ', 必填' : ', 可选'}) ${kind}：${param.description}`);
    }
  }
  lines.push('', GLOBAL_OPTIONS_LINE, OUTPUT_NOTE);
  return lines.join('\n');
}

const INIT_HELP = {
  id: 'init',
  summary: '新建空白 GraphCraft 工程文件（默认不覆盖已有文件；--force / -f 原子覆盖，应用正在打开该文件时会拒绝）',
  description: '新建空白 GraphCraft 工程文件（默认不覆盖已有文件；--force / -f 原子覆盖，应用正在打开该文件时会拒绝）',
  usage: 'graft init <path> [--force|-f]',
  mutates: true,
  access: 'write',
  params: [
    { name: 'path', type: 'string', required: true, positional: true, description: '新建工程 JSON 的路径（可相对当前目录）' },
    { name: 'force', type: 'boolean', required: false, positional: false, flag: 'force', description: '允许覆盖已有文件（-f 等价；应用正在打开该文件时拒绝）' },
  ],
};

const APPLY_HELP = {
  id: 'apply',
  summary: '原子执行一组命令 JSON 数组（全部成功才提交；任一失败全部不生效），省略输入或传 - 时从 stdin 读取',
  description: '原子执行一组命令 JSON 数组（全部成功才提交；任一失败全部不生效），省略输入或传 - 时从 stdin 读取',
  usage: 'graft apply [ops.json|-] [--if-rev <rev>] [--project <path>]',
  mutates: true,
  access: 'write',
  params: [
    { name: 'ops', type: 'jsonArray', required: false, positional: true, description: '命令数组 JSON 文本 / 文件路径 / -（stdin）' },
    { name: 'ifRev', type: 'string', required: false, positional: false, flag: 'if-rev', description: '乐观并发：当前 rev 不匹配则退出 4 不写入' },
  ],
};

function specialHelpData(id: 'init' | 'apply'): Record<string, unknown> {
  const base = id === 'init' ? INIT_HELP : APPLY_HELP;
  return { ...base, exitCodes: EXIT_CODES, text: `${base.usage}\n\n${base.summary}\n\n${GLOBAL_OPTIONS_LINE}\n${OUTPUT_NOTE}` };
}

function allCommandCatalog(): Array<Record<string, unknown>> {
  return [...describeCommands(), INIT_HELP, APPLY_HELP];
}

function commandHelpData(def: CommandDef): Record<string, unknown> {
  return {
    id: def.id,
    summary: def.summary,
    usage: def.usage,
    mutates: def.mutates,
    params: def.params,
    exitCodes: EXIT_CODES,
    text: helpTextForCommand(def),
  };
}

function emitError(error: unknown, options: { pretty: boolean; json: boolean }): never {
  const cliError = error instanceof CliError ? error : cliErrorFromUnknown(error);
  if (options.json) {
    const body = {
      ok: false,
      error: {
        code: cliError.code,
        message: cliError.message,
        ...(cliError.details !== undefined ? { details: cliError.details } : {}),
      },
    };
    process.stderr.write(JSON.stringify(body, null, options.pretty ? 2 : 0) + '\n');
  } else {
    const lines = [`graft: ${cliError.message}`];
    const details = cliError.details;
    if (details && typeof details === 'object' && Array.isArray((details as { errors?: unknown }).errors)) {
      for (const item of (details as { errors: unknown[] }).errors) lines.push(`  - ${String(item)}`);
    }
    if (cliError.code === 'USAGE_ERROR' || cliError.exitCode === 2) {
      lines.push("Try 'graft --help' for more information.");
    }
    process.stderr.write(lines.join('\n') + '\n');
  }
  process.exit(cliError.exitCode);
}

/** 解析失败时的输出格式判断：显式请求了 JSON（--json / --format json / --format=json）才用 JSON 错误。 */
function errorOptions(argv: string[]): { pretty: boolean; json: boolean } {
  try {
    const parsed = parseGlobals(argv);
    return { pretty: parsed.pretty, json: parsed.format === 'json' };
  } catch {
    return { pretty: false, json: detectJsonRequest(argv) };
  }
}

/** 按第一个 `--`（parseGlobals 保留的终止标记）切分保留 token。 */
function splitTerminator(tokens: string[]): { head: string[]; tail: string[] } {
  const marker = tokens.indexOf('--');
  if (marker < 0) return { head: tokens, tail: [] };
  return { head: tokens.slice(0, marker), tail: tokens.slice(marker + 1) };
}

async function run(argv: string[]): Promise<void> {
  const options = parseGlobals(argv);
  const { head, tail } = splitTerminator(options.rest);
  // tail 是 `--` 之后的位置参数；head 是 `--` 之前的命令与参数 token。

  const emit = (payload: Record<string, unknown>, context: SuccessContext = {}): void => {
    process.stdout.write(formatSuccess(payload, options, context) + '\n');
  };

  if (options.version) {
    emit({ ok: true, command: '__version__', data: { name: 'graft', version: CLI_VERSION, node: process.version } });
    return;
  }

  // help / guide / commands（不需要工程）
  if (head[0] === 'guide') {
    if (options.help) {
      emit({ ok: true, command: '__help__', data: globalHelpData() });
      return;
    }
    if (head.length > 1 || tail.length > 0) throw new CliError('USAGE_ERROR', 'guide 不接受额外参数', 2);
    emit({ ok: true, command: '__guide__', data: { guide: GUIDE_TEXT, version: CLI_VERSION } });
    return;
  }
  if (head[0] === 'commands') {
    if (options.help) {
      emit({ ok: true, command: '__help__', data: globalHelpData() });
      return;
    }
    if (head.length > 1 || tail.length > 0) throw new CliError('USAGE_ERROR', 'commands 不接受额外参数', 2);
    const data = {
      name: 'graft',
      version: CLI_VERSION,
      usage: GLOBAL_USAGE,
      commands: allCommandCatalog(),
      exitCodes: EXIT_CODES,
      text: allCommandCatalog().map((item) => `${String(item.usage)}`).join('\n'),
    };
    emit({ ok: true, command: '__commands__', data });
    return;
  }
  if (head[0] === 'help') {
    const rest = [...head.slice(1), ...tail];
    if (rest.length === 0) {
      emit({ ok: true, command: '__help__', data: globalHelpData() });
      return;
    }
    const joined = rest.join(' ');
    if (rest.length === 1 && (rest[0] === 'init' || rest[0] === 'apply')) {
      emit({ ok: true, command: '__command_help__', data: specialHelpData(rest[0]) });
      return;
    }
    if (rest.length === 1 && NOUNS.has(rest[0])) {
      const group = commandGroupHelpData(rest[0]);
      if (group) {
        emit({ ok: true, command: '__command_help__', data: group });
        return;
      }
    }
    let def: CommandDef | undefined;
    if (rest.length === 1) {
      const candidate = rest[0];
      def = getCommandDef(SHORTHAND[candidate] ?? candidate);
    } else if (rest.length === 2 && NOUNS.has(rest[0])) {
      def = getCommandDef(`${rest[0]}.${rest[1]}`);
    }
    if (!def) throw new CliError('USAGE_ERROR', `未知命令：help ${joined}`, 2);
    emit({ ok: true, command: '__command_help__', data: commandHelpData(def) });
    return;
  }

  // --help 绝不能执行命令（尤其 apply 不能读 stdin / init 不能写文件）。
  if (options.help) {
    if (head[0] === 'init' || head[0] === 'apply') {
      emit({ ok: true, command: '__command_help__', data: specialHelpData(head[0]) });
      return;
    }
    if (head.length === 1 && NOUNS.has(head[0])) {
      const group = commandGroupHelpData(head[0]);
      if (group) {
        emit({ ok: true, command: '__command_help__', data: group });
        return;
      }
    }
  }

  // init（不要求 --project，位置参数 path 优先）
  if (head[0] === 'init') {
    const positionals = [...head.slice(1), ...tail];
    if (positionals.length > 1) throw new CliError('USAGE_ERROR', 'init 只接受一个路径参数', 2);
    const rawPath = positionals[0] ?? options.project ?? process.env.GRAPHCRAFT_PROJECT;
    if (!rawPath) throw new CliError('USAGE_ERROR', '用法：graft init <path>', 2);
    const projectPath = resolveProjectPath(rawPath);
    if (options.force && fs.existsSync(projectPath)) {
      const ownerState = await probeProjectOwner(projectPath);
      if (ownerState === 'owner' || ownerState === 'busy') {
        throw new CliError(
          'FILE_IN_USE',
          '应用正在打开该工程文件；请先关闭或切换到其它工程后再使用 --force 重新初始化',
          5,
          { ownerState },
        );
      }
    }
    const result = initProjectFile(projectPath, { force: options.force });
    emit({
      ok: true,
      rev: result.rev,
      data: { path: projectPath, name: result.name, created: true, overwritten: options.force === true },
    }, { command: 'init' });
    return;
  }

  // apply（批量原子）
  if (head[0] === 'apply') {
    const rawOps = parseApplyOps([...head.slice(1), ...tail]);
    const batchCommands = rawOps.map((op) => op.command);
    const projectPath = resolveProjectPath(options.project ?? process.env.GRAPHCRAFT_PROJECT ?? '');
    const mutates = rawOps.some((op) => getCommandDef(op.command)?.mutates === true);
    // 先在临时空白快照上校验命令参数（不触碰工程），让用法错误尽早返回。
    // 参数语义校验仍交给正式执行（读取工程后）；这里仅通过 normalizeRequest 校验结构。
    const bridged = await runViaBridge(projectPath, rawOps, { ifRev: options.ifRev, mode: 'batch' });
    if (bridged) {
      emit({ ok: true, rev: bridged.rev, data: bridged.data }, { command: 'apply', batchCommands });
      return;
    }
    const result = executeInFileMode(projectPath, rawOps, { ifRev: options.ifRev, mode: 'batch', mutates });
    emit({ ok: true, rev: result.rev, data: result.data }, { command: 'apply', batchCommands });
    return;
  }

  const resolved = resolveCommand(head);
  if (!resolved) {
    if (head.length === 0 && tail.length === 0) {
      emit({ ok: true, command: '__help__', data: globalHelpData() });
      return;
    }
    const shown = (head.length > 0 ? head : tail).slice(0, 2).join(' ');
    throw new CliError('USAGE_ERROR', `未知命令：${shown}；运行 graft guide 或 graft commands 查看可用命令`, 2);
  }
  const { def, consumed } = resolved;
  const after = head.slice(consumed);
  const remaining = tail.length > 0 ? [...after, '--', ...tail] : after;
  if (options.help) {
    emit({ ok: true, command: '__command_help__', data: commandHelpData(def) });
    return;
  }
  const { args } = parseCommandArgs(def, remaining);
  const projectPath = resolveProjectPath(options.project ?? process.env.GRAPHCRAFT_PROJECT ?? '');
  const op: CommandRequest = { command: def.id, args };
  if (def.id === 'project.validate' && fs.existsSync(projectPath)) {
    // validate 永远面向原始磁盘 JSON 严格校验（即使应用打开着该工程走桥，也不放行被容错修复的损坏内容）。
    const problems = validateRawProjectText(fs.readFileSync(projectPath, 'utf8'));
    if (problems.length > 0) {
      throw new CliError('VALIDATION_ERROR', `工程校验失败：${problems[0]}`, 3, { errors: problems });
    }
  }
  const bridged = await runViaBridge(projectPath, [op], { ifRev: options.ifRev, mode: 'single' });
  if (bridged) {
    emit({ ok: true, rev: bridged.rev, data: bridged.data }, { command: def.id });
    return;
  }
  const result = executeInFileMode(projectPath, [op], { ifRev: options.ifRev, mode: 'single', mutates: def.mutates });
  emit({ ok: true, rev: result.rev, data: result.data }, { command: def.id });
}

run(process.argv.slice(2)).catch((error) => emitError(error, errorOptions(process.argv.slice(2))));
