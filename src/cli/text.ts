/**
 * CLI 人读文本输出（默认格式）。
 *
 * 约定：
 * - 纯文本、按行、稳定、无 ANSI 颜色；
 * - 对象 / 数组值用紧凑 JSON 内联，但整条输出不是 JSON 对象；
 * - 写入命令（mutates）在末尾给出 `rev: <rev>`；
 * - 只负责把命令返回的 data 渲染成人读文本，不改变任何 JSON 契约。
 */

export interface TextOptions {
  readonly rev?: string;
}

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): UnknownRecord {
  return isRecord(value) ? value : {};
}

/** 标量原样输出；对象 / 数组用紧凑 JSON 内联（单行）。 */
function textValue(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

function stringField(record: UnknownRecord, key: string, fallback = ''): string {
  const value = record[key];
  return typeof value === 'string' ? value : fallback;
}

function pickLines(record: UnknownRecord, keys: readonly string[]): string[] {
  const lines: string[] = [];
  for (const key of keys) {
    if (record[key] === undefined) continue;
    lines.push(`${key}: ${textValue(record[key])}`);
  }
  return lines;
}

function elementRefName(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const type = stringField(value, 'type');
  const name = stringField(value, 'name');
  if (type && name) return `${type}/${name}`;
  return type || name || null;
}

function listValue(value: unknown): string {
  if (Array.isArray(value)) return value.map((item) => textValue(item)).join(', ');
  return textValue(value);
}

/** 统一回退：对象渲染为 key: value 行，数组渲染为编号列表，绝不输出 JSON 原文。 */
export function renderGenericText(value: unknown): string {
  if (isRecord(value)) {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined);
    if (entries.length === 0) return '(空)';
    return entries.map(([key, item]) => `${key}: ${textValue(item)}`).join('\n');
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return '(空)';
    return value.map((item, index) => `${index + 1}. ${textValue(item)}`).join('\n');
  }
  return textValue(value);
}

function summaryLines(data: UnknownRecord): string[] {
  return pickLines(data, ['name', 'rev', 'format', 'version', 'types', 'elements', 'fields', 'sheets', 'tables']);
}

function fieldLine(field: UnknownRecord): string {
  const name = stringField(field, 'name', '?');
  const parts: string[] = [];
  if (field.type !== undefined) parts.push(`type=${textValue(field.type)}`);
  for (const [key, value] of Object.entries(field)) {
    if (key === 'name' || key === 'type' || value === undefined) continue;
    parts.push(`${key}=${textValue(value)}`);
  }
  return `  - ${name}: ${parts.join(' ')}`;
}

function typeListLines(data: UnknownRecord): string[] {
  const types = Array.isArray(data.types) ? data.types : [];
  const lines = [`types: ${types.length}`];
  for (const raw of types) {
    const type = asRecord(raw);
    lines.push(
      `${stringField(type, 'name', '?')}  fields=${textValue(type.fields)} elements=${textValue(type.elements)} builtin=${textValue(type.builtin)} primary=${textValue(type.primary)}`,
    );
  }
  return lines;
}

function typeGetLines(data: UnknownRecord): string[] {
  const lines = pickLines(data, ['name', 'builtin', 'primary']);
  if (data.icon !== undefined) lines.push(`icon: ${textValue(data.icon)}`);
  if (data.cardStyle !== undefined) lines.push(`cardStyle: ${textValue(data.cardStyle)}`);
  lines.push(`cardFields: ${textValue(data.cardFields)}`);
  const fields = Array.isArray(data.fields) ? data.fields : [];
  lines.push(`fields: ${fields.length}`);
  for (const raw of fields) lines.push(fieldLine(asRecord(raw)));
  const elements = Array.isArray(data.elements) ? data.elements : [];
  lines.push(`elements: ${elements.length}`);
  for (const name of elements) lines.push(`  - ${textValue(name)}`);
  return lines;
}

function elementListLines(data: UnknownRecord): string[] {
  const elements = Array.isArray(data.elements) ? data.elements : [];
  const lines = [`type: ${textValue(data.type)}`, `elements: ${elements.length}`];
  for (const raw of elements) {
    const element = asRecord(raw);
    lines.push(stringField(element, 'name', '?'));
    if (element.icon !== undefined) lines.push(`  icon: ${textValue(element.icon)}`);
    const values = asRecord(element.values);
    const entries = Object.entries(values).filter(([, value]) => value !== undefined);
    if (entries.length === 0) {
      lines.push('  (无字段值)');
      continue;
    }
    for (const [key, value] of entries) lines.push(`  ${key}: ${textValue(value)}`);
  }
  return lines;
}

function elementGetLines(data: UnknownRecord): string[] {
  const lines = pickLines(data, ['type', 'name']);
  if (data.icon !== undefined) lines.push(`icon: ${textValue(data.icon)}`);
  const values = asRecord(data.values);
  const entries = Object.entries(values).filter(([, value]) => value !== undefined);
  if (entries.length === 0) {
    lines.push('values: {}');
  } else {
    lines.push('values:');
    for (const [key, value] of entries) lines.push(`  ${key}: ${textValue(value)}`);
  }
  return lines;
}

function sheetListLines(data: UnknownRecord): string[] {
  const sheets = Array.isArray(data.sheets) ? data.sheets : [];
  const active = stringField(data, 'activeSheetId');
  const lines = [`active: ${active}`, `sheets: ${sheets.length}`];
  for (const raw of sheets) {
    const sheet = asRecord(raw);
    const id = stringField(sheet, 'id');
    const name = stringField(sheet, 'name');
    const tables = Array.isArray(sheet.tables) ? sheet.tables.length : 0;
    lines.push(`${id === active ? '*' : '-'} ${id}  ${name}  tables: ${tables}`);
  }
  return lines;
}

function tableListLines(data: UnknownRecord): string[] {
  const tables = Array.isArray(data.tables) ? data.tables : [];
  const lines = [`active: ${stringField(data, 'activeSheetId')}`, `tables: ${tables.length}`];
  for (const raw of tables) {
    const table = asRecord(raw);
    const columns = Array.isArray(table.columnOrder) ? table.columnOrder.length : 0;
    lines.push(
      `- ${stringField(table, 'id')}  sheet=${stringField(table, 'sheetId')}  type=${stringField(table, 'enumType')}  x=${textValue(table.x)} y=${textValue(table.y)}  columns=${columns}`,
    );
  }
  return lines;
}

function referenceApplyLines(data: UnknownRecord): string[] {
  const holder = elementRefName(data.holder) ?? '';
  const referenced = elementRefName(data.referenced) ?? '';
  const lines = [`reference: ${holder}.${textValue(data.field)} → ${referenced}`];
  if (data.kind !== undefined) lines.push(`kind: ${textValue(data.kind)}`);
  if (data.key !== undefined) lines.push(`key: ${textValue(data.key)}`);
  return lines;
}

function renderCommandLines(command: string, data: unknown): { lines: string[]; mutates: boolean } {
  const record = asRecord(data);
  switch (command) {
    case 'init':
      return {
        lines: [
          `initialized: ${textValue(record.path)}`,
          `name: ${textValue(record.name)}`,
          `overwritten: ${textValue(record.overwritten)}`,
        ],
        mutates: true,
      };
    case 'project.summary':
      return { lines: summaryLines(record), mutates: false };
    case 'project.validate':
      return { lines: pickLines(record, ['valid', 'rev', 'types', 'sheets']), mutates: false };
    case 'project.normalize':
      return { lines: pickLines(record, ['normalized']), mutates: true };
    case 'type.list':
      return { lines: typeListLines(record), mutates: false };
    case 'type.get':
      return { lines: typeGetLines(record), mutates: false };
    case 'type.create':
      return { lines: [`created: type ${textValue(record.type)}`], mutates: true };
    case 'type.update':
      return { lines: [`updated: type ${textValue(record.from)} → ${textValue(record.type)}`], mutates: true };
    case 'type.delete':
      return { lines: [`deleted: type ${textValue(record.type)}`], mutates: true };
    case 'field.add':
      return { lines: [`added: field ${textValue(record.type)}.${textValue(record.field)}`], mutates: true };
    case 'field.update': {
      const from = textValue(record.from);
      const to = textValue(record.field);
      const rename = from && to && from !== to ? ` → ${to}` : '';
      return { lines: [`updated: field ${textValue(record.type)}.${from}${rename}`], mutates: true };
    }
    case 'field.remove':
      return { lines: [`removed: field ${textValue(record.type)}.${textValue(record.field)}`], mutates: true };
    case 'option.add': {
      const suffix = record.index === null || record.index === undefined ? '' : ` (index: ${textValue(record.index)})`;
      return {
        lines: [`added: option ${textValue(record.type)}.${textValue(record.field)}.${textValue(record.option)}${suffix}`],
        mutates: true,
      };
    }
    case 'option.rename':
      return {
        lines: [`renamed: option ${textValue(record.type)}.${textValue(record.field)}: ${textValue(record.from)} → ${textValue(record.to)}`],
        mutates: true,
      };
    case 'option.remove':
      return { lines: [`removed: option ${textValue(record.type)}.${textValue(record.field)}.${textValue(record.option)}`], mutates: true };
    case 'option.reorder':
      return {
        lines: [`reordered: options ${textValue(record.type)}.${textValue(record.field)} = ${listValue(record.options)}`],
        mutates: true,
      };
    case 'element.list':
      return { lines: elementListLines(record), mutates: false };
    case 'element.get':
      return { lines: elementGetLines(record), mutates: false };
    case 'element.add': {
      const created = Array.isArray(record.created) ? record.created : [];
      if (created.length === 0) {
        return { lines: [`created: element ${textValue(record.type)}/${textValue(record.name)}`], mutates: true };
      }
      return { lines: created.map((ref) => `created: element ${elementRefName(ref) ?? ''}`), mutates: true };
    }
    case 'element.rename':
      return {
        lines: [`renamed: element ${textValue(record.type)}/${textValue(record.from)} → ${textValue(record.to)}`],
        mutates: true,
      };
    case 'element.delete':
      return { lines: [`deleted: element ${textValue(record.type)}/${textValue(record.name)}`], mutates: true };
    case 'element.duplicate': {
      const lines = [`sheet: ${textValue(record.sheetId)}`];
      const created = Array.isArray(record.created) ? record.created : [];
      if (created.length === 0) lines.push('created: (无)');
      for (const ref of created) lines.push(`created: element ${elementRefName(ref) ?? ''}`);
      return { lines, mutates: true };
    }
    case 'value.set': {
      const lines = [
        `set: ${textValue(record.type)}/${textValue(record.element)}.${textValue(record.field)} = ${textValue(record.value)}`,
      ];
      const createdRaw = record.created;
      const created = Array.isArray(createdRaw) ? createdRaw : createdRaw === undefined ? [] : [createdRaw];
      for (const ref of created) lines.push(`created: element ${elementRefName(ref) ?? ''}`);
      return { lines, mutates: true };
    }
    case 'reference.apply':
      return { lines: referenceApplyLines(record), mutates: true };
    case 'sheet.list':
      return { lines: sheetListLines(record), mutates: false };
    case 'sheet.create':
      return {
        lines: [`created: sheet ${textValue(record.name)} (${textValue(record.sheetId)})`],
        mutates: true,
      };
    case 'sheet.rename':
      return {
        lines: [`renamed: sheet ${textValue(record.sheetId)} → ${textValue(record.name)}`],
        mutates: true,
      };
    case 'sheet.delete':
      return { lines: [`deleted: sheet ${textValue(record.sheetId)}`], mutates: true };
    case 'sheet.reorder':
      return { lines: [`reordered: sheets ${listValue(record.order)}`], mutates: true };
    case 'table.list':
      return { lines: tableListLines(record), mutates: false };
    case 'table.create':
      return {
        lines: [
          `created: table ${textValue(record.tableId)} (type ${textValue(record.enumType)}, sheet ${textValue(record.sheetId)})`,
        ],
        mutates: true,
      };
    case 'table.update':
      return {
        lines: [`updated: table ${textValue(record.tableId)} (sheet ${textValue(record.sheetId)})`],
        mutates: true,
      };
    case 'table.delete':
      return {
        lines: [`deleted: table ${textValue(record.tableId)} (sheet ${textValue(record.sheetId)})`],
        mutates: true,
      };
    case 'layout.visibility': {
      const target =
        record.element === null || record.element === undefined
          ? textValue(record.type)
          : `${textValue(record.type)}/${textValue(record.element)}`;
      return {
        lines: [`visibility: ${target} = ${textValue(record.visible)} (sheet ${textValue(record.sheetId)})`],
        mutates: true,
      };
    }
    case 'layout.position':
      return {
        lines: [
          `position: ${textValue(record.type)}/${textValue(record.element)} = (${textValue(record.x)}, ${textValue(record.y)}) (sheet ${textValue(record.sheetId)})`,
        ],
        mutates: true,
      };
    default:
      return { lines: renderGenericText(data).split('\n'), mutates: false };
  }
}

/** 单条命令的文本渲染；写入命令在末尾追加 `rev: <rev>`。 */
export function renderCommandText(command: string, data: unknown, options: TextOptions = {}): string {
  const rendered = renderCommandLines(command, data);
  const lines = [...rendered.lines];
  if (rendered.mutates) {
    const dataRev = isRecord(data) && typeof data.rev === 'string' ? data.rev : undefined;
    const rev = options.rev ?? dataRev;
    if (rev) lines.push(`rev: ${rev}`);
  }
  return lines.join('\n');
}

/** `graft apply` 的文本渲染：逐条命令给出结果，最后给整体 rev。 */
export function renderBatchText(commands: readonly string[], data: unknown, options: TextOptions = {}): string {
  const results = Array.isArray(data) ? data : [data];
  const lines = [`applied: ${results.length}`];
  results.forEach((result, index) => {
    const command = commands[index] ?? '';
    const label = command || 'result';
    const rendered = renderCommandText(command, result, {}).split('\n');
    if (rendered.length === 1) {
      lines.push(`${label}: ${rendered[0]}`);
      return;
    }
    lines.push(`${label}:`);
    for (const line of rendered) lines.push(`  ${line}`);
  });
  if (options.rev) lines.push(`rev: ${options.rev}`);
  return lines.join('\n');
}
