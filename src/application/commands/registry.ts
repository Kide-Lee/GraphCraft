/**
 * GraphCraft 共享命令层：CLI 文件模式、应用内 CLI 桥与批量 apply 共用同一套实现。
 *
 * 规则：
 * - 所有写入都调用 src/loom 的纯模型函数（document / schema / serialize），不重写校验。
 * - 参数错误抛 CommandInputError（用法错误，退出码 2）；
 * - 业务校验错误沿用 LoomError（退出码 3）；
 * - 批量 apply 先在同一份局部快照上依次执行，全部成功后才由调用方提交 / 落盘。
 */
import {
  FIELD_TYPES,
  copyFieldDef,
  ensureFieldLocalized,
  getType,
  getElement,
  makeDefaultField,
  makeInlineEnumSpec,
  normalizeChoiceOptions,
  orderedElementNames,
  validateElementName,
  validateEnumTypeMeta,
  validateFieldName,
} from '../../loom/schema';
import {
  addElement,
  addEnumOption,
  addSheet,
  applyReferenceWrite,
  createEnumType,
  createTable,
  deleteElement,
  deleteEnumType,
  deleteTable,
  duplicateElements,
  listReferenceWrites,
  moveElements,
  removeEnumOption,
  removeSheet,
  renameElement,
  renameEnumOption,
  renameSheet,
  reorderEnumOptions,
  reorderSheets,
  setElementVisible,
  setFieldValue,
  setTypeVisible,
  updateEnumType,
  updateTable,
} from '../../loom/document';
import { PROJECT_FORMAT, PROJECT_VERSION } from '../../loom/serialize';
import {
  LoomError,
  type EditorSnapshot,
  type ElementRef,
  type EnumSpec,
  type EnumType,
  type EnumTypeMeta,
  type FieldDef,
  type FieldType,
  type TablePatch,
  type ViewState,
} from '../../loom/types';
import { projectRev } from './rev';
import { settleMembershipOnSheet } from './containerMembership';
import {
  CommandInputError,
  isRecord,
  type BatchOutcome,
  type CommandDef,
  type CommandRequest,
  type CommandRunResult,
  type ParamDef,
} from './types';

/* ── 通用工具 ─────────────────────────────────────────────── */

function clonePlain<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => clonePlain(item)) as unknown as T;
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      Object.defineProperty(out, key, {
        value: clonePlain(item),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out as T;
  }
  return value;
}

function parseJsonText(raw: unknown, label: string): unknown {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    throw new CommandInputError(`${label}不是有效 JSON`);
  }
}

function toBooleanArg(raw: unknown, label: string): boolean {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number' && (raw === 0 || raw === 1)) return raw === 1;
  if (typeof raw === 'string') {
    const text = raw.trim().toLowerCase();
    if (['true', '1', 'on', 'yes', 'show', 'visible'].includes(text)) return true;
    if (['false', '0', 'off', 'no', 'hide', 'hidden'].includes(text)) return false;
  }
  throw new CommandInputError(`${label}必须是布尔值（true / false）`);
}

function toNumberArg(raw: unknown, label: string): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const numeric = Number(raw);
    if (Number.isFinite(numeric)) return numeric;
  }
  throw new CommandInputError(`${label}必须是有效数字`);
}

function toStringArg(raw: unknown, label: string): string {
  if (typeof raw !== 'string') throw new CommandInputError(`${label}必须是字符串`);
  return raw;
}

function toStringArrayArg(raw: unknown, label: string): string[] {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (text.startsWith('[')) value = parseJsonText(text, label);
    else value = text ? text.split(',').map((item) => item.trim()).filter(Boolean) : [];
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new CommandInputError(`${label}必须是字符串数组`);
  }
  return value as string[];
}

function normalizeArgs(def: CommandDef, rawArgs: unknown): Record<string, unknown> {
  if (rawArgs !== undefined && !isRecord(rawArgs)) {
    throw new CommandInputError(`命令「${def.id}」的 args 必须是对象`);
  }
  const input = (rawArgs ?? {}) as Record<string, unknown>;
  const known = new Set(def.params.map((param) => param.name));
  for (const key of Object.keys(input)) {
    if (!known.has(key) && input[key] !== undefined) {
      // 兼容命令层内部的 fieldRenames 之类扩展参数时也走显式字段，未知参数直接拒绝。
      throw new CommandInputError(`命令「${def.id}」不认识参数「${key}」`);
    }
  }
  const out: Record<string, unknown> = {};
  for (const param of def.params) {
    const raw = input[param.name];
    if (raw === undefined || (raw === null && param.type !== 'json')) {
      if (param.required) throw new CommandInputError(`命令「${def.id}」缺少参数「${param.name}」`);
      continue;
    }
    const label = `参数「${param.name}」`;
    switch (param.type) {
      case 'string':
        out[param.name] = toStringArg(raw, label);
        break;
      case 'number':
        out[param.name] = toNumberArg(raw, label);
        break;
      case 'boolean':
        out[param.name] = toBooleanArg(raw, label);
        break;
      case 'json':
        // JSON 值在这里已经是解析后的值（CLI 位置参数由入口 parseCliValue 解析；apply / 桥直接传 JSON 值）。
        out[param.name] = raw;
        break;
      case 'jsonArray':
        if (!Array.isArray(raw)) throw new CommandInputError(`${label}必须是 JSON 数组`);
        out[param.name] = raw;
        break;
      case 'stringArray':
        out[param.name] = toStringArrayArg(raw, label);
        break;
      default:
        throw new CommandInputError(`${label}类型不受支持`);
    }
  }
  return out;
}

/* ── 类型 / 字段辅助 ──────────────────────────────────────── */

function typeMeta(type: EnumType): EnumTypeMeta {
  return {
    name: type.name,
    primary: type.primary,
    ...(type.icon ? { icon: clonePlain(type.icon) } : {}),
    ...(type.cardStyle ? { cardStyle: clonePlain(type.cardStyle) } : {}),
    cardFields: type.cardFields.slice(),
    fields: type.fields.map((field) => copyFieldDef(field)),
  };
}

function normalizeEnumFieldSpec(field: FieldDef): FieldDef {
  if (field.type !== 'enum') return field;
  const raw = field as FieldDef & Partial<EnumSpec>;
  if (raw.source !== undefined && raw.source !== 'inline' && raw.source !== 'reference') {
    throw new LoomError('选择字段的选项来源不合法');
  }
  if (raw.multiple !== undefined && typeof raw.multiple !== 'boolean') {
    throw new LoomError('选择字段的多选开关必须是布尔值');
  }
  if (raw.options !== undefined && !Array.isArray(raw.options)) {
    throw new LoomError('选择字段的选项列表不合法');
  }
  if (raw.enumType !== undefined && typeof raw.enumType !== 'string') {
    throw new LoomError('选择字段的目标选择类型必须是字符串');
  }
  if (raw.autoExtend !== undefined && typeof raw.autoExtend !== 'boolean') {
    throw new LoomError('选择字段的自动扩展开关必须是布尔值');
  }
  if (raw.allowCycle !== undefined && typeof raw.allowCycle !== 'boolean') {
    throw new LoomError('选择字段的允许成环开关必须是布尔值');
  }
  if (raw.direction !== undefined && raw.direction !== 'in' && raw.direction !== 'out') {
    throw new LoomError('选择字段的箭头朝向不合法');
  }
  const source = raw.source === 'inline' ? 'inline' : 'reference';
  const multiple = raw.multiple === true;
  let defaultVal: string | string[];
  if (multiple) {
    defaultVal = Array.isArray(raw.default)
      ? raw.default.filter((item): item is string => typeof item === 'string')
      : [];
  } else {
    defaultVal = typeof raw.default === 'string' ? raw.default : '';
  }
  const inline = source === 'inline';
  return {
    ...field,
    type: 'enum',
    source,
    enumType: inline ? '' : String(raw.enumType ?? '').trim(),
    multiple,
    options: inline ? normalizeChoiceOptions(raw.options) : [],
    autoExtend: inline ? false : raw.autoExtend !== false,
    allowCycle: inline ? true : raw.allowCycle !== false,
    direction: inline ? 'out' : raw.direction === 'in' ? 'in' : 'out',
    default: defaultVal,
  } as FieldDef;
}

function requireObjectArg(raw: unknown, label: string): Record<string, unknown> {
  if (!isRecord(raw)) throw new LoomError(`${label}必须是 JSON 对象`);
  return raw;
}

/** 由 CLI / apply 的字段定义 JSON 构造一个新字段（缺省配置来自 makeDefaultField）。 */
function buildNewField(raw: unknown, doc: EditorSnapshot['doc'], ownerTypeName: string): FieldDef {
  const input = requireObjectArg(raw, '字段定义');
  const rawName = input.name;
  if (typeof rawName !== 'string') throw new LoomError('字段定义缺少字符串 name');
  const nameError = validateFieldName([], rawName);
  if (nameError) throw new LoomError(nameError);
  const name = rawName.trim();
  const rawType = input.type;
  if (typeof rawType !== 'string' || !FIELD_TYPES.includes(rawType as FieldType)) {
    throw new LoomError(`字段「${name}」的类型不合法`);
  }
  const base = makeDefaultField(name, rawType as FieldType, doc, ownerTypeName);
  const patch: Record<string, unknown> = { ...input };
  delete patch.name;
  delete patch.type;
  let field = { ...base, ...patch, name, type: rawType } as FieldDef;
  if (field.type === 'enum') field = normalizeEnumFieldSpec(field);
  return ensureFieldLocalized(field);
}

function updateFieldDef(
  current: FieldDef,
  patch: unknown,
  doc: EditorSnapshot['doc'],
  ownerTypeName: string,
  fields: FieldDef[],
): FieldDef {
  const input = requireObjectArg(patch, '字段修改 patch');
  const rawName = input.name !== undefined ? input.name : current.name;
  if (typeof rawName !== 'string') throw new LoomError('字段名称必须是字符串');
  const nameError = validateFieldName(fields, rawName, current.name);
  if (nameError) throw new LoomError(nameError);
  const name = rawName.trim();
  const rawType = input.type !== undefined ? input.type : current.type;
  if (typeof rawType !== 'string' || !FIELD_TYPES.includes(rawType as FieldType)) {
    throw new LoomError(`字段「${name}」的类型不合法`);
  }
  const rest: Record<string, unknown> = { ...input };
  delete rest.name;
  delete rest.type;
  delete rest.optionRenames;
  let next: FieldDef;
  if (rawType !== current.type) {
    next = { ...makeDefaultField(name, rawType as FieldType, doc, ownerTypeName), ...rest, name, type: rawType } as FieldDef;
  } else {
    next = { ...copyFieldDef(current), ...rest, name, type: rawType } as FieldDef;
  }
  if (next.type === 'enum') next = normalizeEnumFieldSpec(next);
  return ensureFieldLocalized(next);
}

function typeMetaForUpdate(
  state: EditorSnapshot,
  type: EnumType,
  nextName: string,
  fields: FieldDef[],
  cardFields: string[],
  overrides: Record<string, unknown>,
): EnumTypeMeta {
  const meta: EnumTypeMeta = {
    name: nextName,
    primary: overrides.primary === undefined ? type.primary : overrides.primary === true,
    cardFields,
    fields,
  };
  if ('icon' in overrides) {
    if (overrides.icon !== null && overrides.icon !== undefined) meta.icon = overrides.icon as EnumTypeMeta['icon'];
  } else if (type.icon) {
    meta.icon = clonePlain(type.icon);
  }
  if ('cardStyle' in overrides) {
    if (overrides.cardStyle !== null && overrides.cardStyle !== undefined) {
      meta.cardStyle = overrides.cardStyle as EnumTypeMeta['cardStyle'];
    }
  } else if (type.cardStyle) {
    meta.cardStyle = clonePlain(type.cardStyle);
  }
  if (Array.isArray(overrides.fieldRenames)) {
    meta.fieldRenames = overrides.fieldRenames as EnumTypeMeta['fieldRenames'];
  }
  if (Array.isArray(overrides.optionRenames)) {
    meta.optionRenames = overrides.optionRenames as EnumTypeMeta['optionRenames'];
  }
  return meta;
}

function resolveSheet(snapshot: EditorSnapshot, identifier: string) {
  const byId = snapshot.layout.sheets.find((sheet) => sheet.id === identifier);
  if (byId) return byId;
  const byName = snapshot.layout.sheets.find((sheet) => sheet.name === identifier);
  if (byName) return byName;
  throw new LoomError(`标签页「${identifier}」不存在`);
}

function resolveTable(snapshot: EditorSnapshot, tableId: string, sheetId?: string) {
  const sheets = sheetId ? [resolveSheet(snapshot, sheetId)] : snapshot.layout.sheets;
  for (const sheet of sheets) {
    const table = sheet.tables.find((item) => item.id === tableId);
    if (table) return { sheet, table };
  }
  throw new LoomError(`表格「${tableId}」不存在`);
}

function selectedSheetId(view: ViewState, snapshot: EditorSnapshot): string {
  const id = view.activeSheetId;
  if (snapshot.layout.sheets.some((sheet) => sheet.id === id)) return id;
  return snapshot.layout.sheets[0]?.id ?? '';
}

function makeResult(
  state: EditorSnapshot,
  view: ViewState,
  data: unknown,
  previous: EditorSnapshot,
): CommandRunResult {
  return { snapshot: state, view, data, changed: state !== previous };
}

function validateSnapshotInternal(snapshot: EditorSnapshot, _view?: ViewState): void {
  const doc = snapshot.doc;
  if (!Array.isArray(doc.types)) throw new LoomError('工程 types 必须是数组');
  if (!Array.isArray(snapshot.layout.sheets) || snapshot.layout.sheets.length === 0) {
    throw new LoomError('工程至少需要一个标签页');
  }
  const typeNames = new Set<string>();
  for (const type of doc.types) {
    if (typeNames.has(type.name)) throw new LoomError(`选择类型「${type.name}」重名`);
    typeNames.add(type.name);
    validateEnumTypeMeta(doc, typeMeta(type), type.name);
    for (const name of Object.keys(type.elements)) {
      const error = validateElementName(doc, type.name, name, name);
      if (error) throw new LoomError(error);
      const element = type.elements[name];
      if (!element || !isRecord(element.values)) {
        throw new LoomError(`元素「${name}」的字段值格式不正确`);
      }
    }
  }
}

/* ── 命令定义辅助 ─────────────────────────────────────────── */

// 默认 required=true；少数可选参数显式传 { required: false }。
const P = {
  str: (name: string, description: string, opts: Partial<ParamDef> = {}): ParamDef => ({
    name, type: 'string', description, required: opts.required !== false, ...opts,
  }),
  num: (name: string, description: string, opts: Partial<ParamDef> = {}): ParamDef => ({
    name, type: 'number', description, required: opts.required !== false, ...opts,
  }),
  bool: (name: string, description: string, opts: Partial<ParamDef> = {}): ParamDef => ({
    name, type: 'boolean', description, required: opts.required !== false, ...opts,
  }),
  json: (name: string, description: string, opts: Partial<ParamDef> = {}): ParamDef => ({
    name, type: 'json', description, required: opts.required !== false, ...opts,
  }),
  jsonArray: (name: string, description: string, opts: Partial<ParamDef> = {}): ParamDef => ({
    name, type: 'jsonArray', description, required: opts.required !== false, ...opts,
  }),
  pos: { positional: true } as const,
};

const commands: CommandDef[] = [
  /* ── 工程级 ─────────────────────────────────────────────── */
  {
    id: 'project.summary',
    summary: '读取工程摘要：名称、rev、类型 / 元素 / 字段 / 页面 / 表格数量',
    usage: 'graphcraft summary',
    mutates: false,
    params: [],
    run: ({ snapshot, view }) => {
      const doc = snapshot.doc;
      const elementCount = doc.types.reduce((sum, type) => sum + orderedElementNames(type).length, 0);
      const fieldCount = doc.types.reduce((sum, type) => sum + type.fields.length, 0);
      const tableCount = snapshot.layout.sheets.reduce((sum, sheet) => sum + sheet.tables.length, 0);
      return makeResult(snapshot, view, {
        name: doc.name,
        rev: projectRev(snapshot, view),
        format: PROJECT_FORMAT,
        version: PROJECT_VERSION,
        types: doc.types.length,
        elements: elementCount,
        fields: fieldCount,
        sheets: snapshot.layout.sheets.length,
        tables: tableCount,
      }, snapshot);
    },
  },
  {
    id: 'project.validate',
    summary: '校验当前工程（类型 / 字段配置 / 元素名称与引用不变量）',
    usage: 'graphcraft validate',
    mutates: false,
    params: [],
    run: ({ snapshot, view }) => {
      validateSnapshotInternal(snapshot);
      return makeResult(snapshot, view, {
        valid: true,
        rev: projectRev(snapshot, view),
        types: snapshot.doc.types.length,
        sheets: snapshot.layout.sheets.length,
      }, snapshot);
    },
  },
  {
    id: 'project.normalize',
    summary: '把当前工程按规范化格式写回文件（内容不变时也刷盘）',
    usage: 'graphcraft normalize',
    mutates: true,
    params: [],
    run: ({ snapshot, view }) => {
      validateSnapshotInternal(snapshot);
      return { snapshot, view, data: { normalized: true, rev: projectRev(snapshot, view) }, changed: false, forceSave: true };
    },
  },

  /* ── 类型读取 / 写入 ────────────────────────────────────── */
  {
    id: 'type.list',
    summary: '列出所有选择类型（名称、标记、字段数、元素数）',
    usage: 'graphcraft type list',
    mutates: false,
    params: [],
    run: ({ snapshot, view }) => makeResult(snapshot, view, {
      types: snapshot.doc.types.map((type) => ({
        name: type.name,
        builtin: type.builtin,
        primary: type.primary,
        cardFields: type.cardFields.slice(),
        fields: type.fields.length,
        elements: orderedElementNames(type).length,
      })),
    }, snapshot),
  },
  {
    id: 'type.get',
    summary: '读取一个选择类型的完整字段定义与元素名称列表',
    usage: 'graphcraft type get <type>',
    mutates: false,
    params: [P.str('type', '选择类型名', P.pos)],
    run: ({ snapshot, view, args }) => {
      const type = getType(snapshot.doc, String(args.type));
      if (!type) throw new LoomError(`选择类型「${String(args.type)}」不存在`);
      return makeResult(snapshot, view, {
        name: type.name,
        builtin: type.builtin,
        primary: type.primary,
        ...(type.icon ? { icon: clonePlain(type.icon) } : {}),
        ...(type.cardStyle ? { cardStyle: clonePlain(type.cardStyle) } : {}),
        cardFields: type.cardFields.slice(),
        fields: type.fields.map((field) => copyFieldDef(field)),
        elements: orderedElementNames(type),
      }, snapshot);
    },
  },
  {
    id: 'type.create',
    summary: '新建选择类型（可带 meta-json：primary / fields / cardFields / icon / cardStyle）',
    usage: 'graphcraft type create <name> [meta-json]',
    mutates: true,
    params: [
      P.str('name', '新选择类型名', P.pos),
      P.json('meta', '类型配置 JSON（可选；fields 中每项至少含 name / type）', { ...P.pos, required: false }),
    ],
    run: ({ snapshot, view, args }) => {
      const name = String(args.name);
      const rawMeta = args.meta === undefined ? {} : requireObjectArg(args.meta, '类型配置');
      const doc = snapshot.doc;
      let primary = rawMeta.primary === true;
      let fields: FieldDef[];
      if (Array.isArray(rawMeta.fields)) {
        fields = rawMeta.fields.map((raw) => buildNewField(raw, doc, name));
      } else {
        fields = [];
      }
      if (primary && !fields.some((field) => field.name === '类型')) {
        fields = [...fields, { ...makeInlineEnumSpec([], false), name: '类型' } as FieldDef];
      } else if (rawMeta.primary === undefined) {
        primary = false;
      }
      const meta: EnumTypeMeta = {
        name,
        primary,
        fields,
        cardFields: Array.isArray(rawMeta.cardFields) ? (rawMeta.cardFields as string[]) : [],
        ...(rawMeta.icon !== undefined && rawMeta.icon !== null ? { icon: rawMeta.icon as EnumTypeMeta['icon'] } : {}),
        ...(rawMeta.cardStyle !== undefined && rawMeta.cardStyle !== null ? { cardStyle: rawMeta.cardStyle as EnumTypeMeta['cardStyle'] } : {}),
      };
      const result = createEnumType(snapshot, meta);
      return { snapshot: result.state, view, data: { type: name }, changed: result.state !== snapshot };
    },
  },
  {
    id: 'type.update',
    summary: '修改选择类型（patch-json 可含 name / primary / cardFields / fields / icon / cardStyle / fieldRenames / optionRenames）',
    usage: 'graphcraft type update <type> <patch-json>',
    mutates: true,
    params: [
      P.str('type', '要修改的选择类型名', P.pos),
      P.json('patch', '修改内容 JSON', P.pos),
    ],
    run: ({ snapshot, view, args }) => {
      const typeName = String(args.type);
      const type = getType(snapshot.doc, typeName);
      if (!type) throw new LoomError(`选择类型「${typeName}」不存在`);
      const patch = requireObjectArg(args.patch, '类型修改 patch');
      const nextName = typeof patch.name === 'string' ? patch.name.trim() : type.name;
      if (typeof patch.name === 'string' && !nextName) throw new LoomError('选择类型名称不能为空');
      let fields = Array.isArray(patch.fields)
        ? patch.fields.map((raw) => buildNewField(raw, snapshot.doc, nextName))
        : type.fields.map((field) => copyFieldDef(field));
      const nextPrimary = patch.primary === undefined ? type.primary : patch.primary === true;
      if (nextPrimary && !fields.some((field) => field.name === '类型')) {
        // 资源库大类：启用 primary 时确保存在内联单选分类字段（与创建类型一致）。
        fields = [...fields, { ...makeInlineEnumSpec([], false), name: '类型' } as FieldDef];
      }
      let cardFields = Array.isArray(patch.cardFields) ? (patch.cardFields as string[]) : type.cardFields.slice();
      if (nextName !== type.name) {
        // 类型改名时，字段保持名称；cardFields 原样随新类型。
      }
      const meta = typeMetaForUpdate(snapshot, type, nextName, fields, cardFields, patch);
      const result = updateEnumType(snapshot, typeName, meta);
      return { snapshot: result.state, view, data: { from: typeName, type: nextName }, changed: result.state !== snapshot };
    },
  },
  {
    id: 'type.delete',
    summary: '删除一个未被字段引用的选择类型',
    usage: 'graphcraft type delete <type>',
    mutates: true,
    params: [P.str('type', '选择类型名', P.pos)],
    run: ({ snapshot, view, args }) => {
      const typeName = String(args.type);
      const result = deleteEnumType(snapshot, typeName);
      return { snapshot: result.state, view, data: { type: typeName }, changed: result.state !== snapshot };
    },
  },

  /* ── 字段 ───────────────────────────────────────────────── */
  {
    id: 'field.add',
    summary: '给选择类型新增字段（field-json 至少含 name / type，其余配置可覆盖默认值）',
    usage: 'graphcraft field add <type> <field-json>',
    mutates: true,
    params: [
      P.str('type', '选择类型名', P.pos),
      P.json('field', '字段定义 JSON', P.pos),
    ],
    run: ({ snapshot, view, args }) => {
      const typeName = String(args.type);
      const type = getType(snapshot.doc, typeName);
      if (!type) throw new LoomError(`选择类型「${typeName}」不存在`);
      const field = buildNewField(args.field, snapshot.doc, typeName);
      const nameError = validateFieldName(type.fields, field.name);
      if (nameError) throw new LoomError(nameError);
      const meta = typeMeta(type);
      meta.fields = [...meta.fields, field];
      const result = updateEnumType(snapshot, typeName, meta);
      return { snapshot: result.state, view, data: { type: typeName, field: field.name, type_definition: field }, changed: result.state !== snapshot };
    },
  },
  {
    id: 'field.update',
    summary: '修改字段配置（patch-json 可用 name 改名，用 type 换类型；其余键覆盖字段配置）',
    usage: 'graphcraft field update <type> <field> <patch-json>',
    mutates: true,
    params: [
      P.str('type', '选择类型名', P.pos),
      P.str('field', '字段名', P.pos),
      P.json('patch', '字段修改 JSON', P.pos),
    ],
    run: ({ snapshot, view, args }) => {
      const typeName = String(args.type);
      const fieldName = String(args.field);
      const type = getType(snapshot.doc, typeName);
      if (!type) throw new LoomError(`选择类型「${typeName}」不存在`);
      const index = type.fields.findIndex((item) => item.name === fieldName);
      if (index < 0) throw new LoomError(`字段「${fieldName}」不存在`);
      const current = type.fields[index];
      const patchObj = requireObjectArg(args.patch, '字段修改 patch');
      const nextField = updateFieldDef(current, patchObj, snapshot.doc, typeName, type.fields);
      const fields = type.fields.map((item, i) => (i === index ? nextField : copyFieldDef(item)));
      const renamed = nextField.name !== fieldName;
      const cardFields = renamed
        ? type.cardFields.map((name) => (name === fieldName ? nextField.name : name))
        : type.cardFields.slice();
      const meta = typeMetaForUpdate(snapshot, type, type.name, fields, cardFields, {
        ...(renamed ? { fieldRenames: [{ from: fieldName, to: nextField.name }] } : {}),
        ...(Array.isArray(patchObj.optionRenames) ? { optionRenames: patchObj.optionRenames } : {}),
      });
      const result = updateEnumType(snapshot, typeName, meta);
      return { snapshot: result.state, view, data: { type: typeName, field: nextField.name, from: fieldName }, changed: result.state !== snapshot };
    },
  },
  {
    id: 'field.remove',
    summary: '从选择类型移除字段（元素上的该字段值一并移除）',
    usage: 'graphcraft field remove <type> <field>',
    mutates: true,
    params: [
      P.str('type', '选择类型名', P.pos),
      P.str('field', '字段名', P.pos),
    ],
    run: ({ snapshot, view, args }) => {
      const typeName = String(args.type);
      const fieldName = String(args.field);
      const type = getType(snapshot.doc, typeName);
      if (!type) throw new LoomError(`选择类型「${typeName}」不存在`);
      if (!type.fields.some((field) => field.name === fieldName)) {
        throw new LoomError(`字段「${fieldName}」不存在`);
      }
      const meta = typeMeta(type);
      meta.fields = meta.fields.filter((field) => field.name !== fieldName);
      meta.cardFields = meta.cardFields.filter((name) => name !== fieldName);
      const result = updateEnumType(snapshot, typeName, meta);
      return { snapshot: result.state, view, data: { type: typeName, field: fieldName }, changed: result.state !== snapshot };
    },
  },

  /* ── 内联选项 ───────────────────────────────────────────── */
  {
    id: 'option.add',
    summary: '给顶层内联选择字段新增选项（index 省略则追加）',
    usage: 'graphcraft option add <type> <field> <option> [--index N]',
    mutates: true,
    params: [
      P.str('type', '选择类型名', P.pos),
      P.str('field', '内联选择字段名', P.pos),
      P.str('option', '新选项文本', P.pos),
      { name: 'index', type: 'number', description: '插入位置（0 起；省略追加）', flag: 'index', required: false },
    ],
    run: ({ snapshot, view, args }) => {
      const index = args.index === undefined ? undefined : (args.index as number);
      const result = addEnumOption(snapshot, String(args.type), String(args.field), String(args.option), index);
      return { snapshot: result.state, view, data: { type: args.type, field: args.field, option: args.option, index: index ?? null }, changed: result.state !== snapshot };
    },
  },
  {
    id: 'option.rename',
    summary: '重命名顶层内联选择字段的选项（迁移该字段已有元素值 / 默认值）',
    usage: 'graphcraft option rename <type> <field> <from> <to>',
    mutates: true,
    params: [
      P.str('type', '选择类型名', P.pos),
      P.str('field', '内联选择字段名', P.pos),
      P.str('from', '旧选项文本', P.pos),
      P.str('to', '新选项文本', P.pos),
    ],
    run: ({ snapshot, view, args }) => {
      const result = renameEnumOption(snapshot, String(args.type), String(args.field), String(args.from), String(args.to));
      return { snapshot: result.state, view, data: { type: args.type, field: args.field, from: args.from, to: args.to }, changed: result.state !== snapshot };
    },
  },
  {
    id: 'option.remove',
    summary: '删除顶层内联选择字段的未使用选项（仍被使用时拒绝）',
    usage: 'graphcraft option remove <type> <field> <option>',
    mutates: true,
    params: [
      P.str('type', '选择类型名', P.pos),
      P.str('field', '内联选择字段名', P.pos),
      P.str('option', '要删除的选项文本', P.pos),
    ],
    run: ({ snapshot, view, args }) => {
      const result = removeEnumOption(snapshot, String(args.type), String(args.field), String(args.option));
      return { snapshot: result.state, view, data: { type: args.type, field: args.field, option: args.option }, changed: result.state !== snapshot };
    },
  },
  {
    id: 'option.reorder',
    summary: '重排内联选择字段选项（options-json 必须是当前全部选项的完整排列）',
    usage: 'graphcraft option reorder <type> <field> <options-json>',
    mutates: true,
    params: [
      P.str('type', '选择类型名', P.pos),
      P.str('field', '内联选择字段名', P.pos),
      P.jsonArray('options', '完整的选项顺序 JSON 数组', P.pos),
    ],
    run: ({ snapshot, view, args }) => {
      const order = toStringArrayArg(args.options, '参数「options」');
      const result = reorderEnumOptions(snapshot, String(args.type), String(args.field), order);
      return { snapshot: result.state, view, data: { type: args.type, field: args.field, options: order }, changed: result.state !== snapshot };
    },
  },

  /* ── 元素 ───────────────────────────────────────────────── */
  {
    id: 'element.list',
    summary: '列出某选择类型的所有元素及其字段值',
    usage: 'graphcraft element list <type>',
    mutates: false,
    params: [P.str('type', '选择类型名', P.pos)],
    run: ({ snapshot, view, args }) => {
      const typeName = String(args.type);
      const type = getType(snapshot.doc, typeName);
      if (!type) throw new LoomError(`选择类型「${typeName}」不存在`);
      return makeResult(snapshot, view, {
        type: typeName,
        elements: orderedElementNames(type).map((name) => {
          const element = type.elements[name];
          return {
            name,
            values: clonePlain(element.values),
            ...(element.icon ? { icon: clonePlain(element.icon) } : {}),
          };
        }),
      }, snapshot);
    },
  },
  {
    id: 'element.get',
    summary: '读取指定元素的全部字段值',
    usage: 'graphcraft element get <type> <name>',
    mutates: false,
    params: [
      P.str('type', '选择类型名', P.pos),
      P.str('name', '元素名', P.pos),
    ],
    run: ({ snapshot, view, args }) => {
      const ref: ElementRef = { type: String(args.type), name: String(args.name) };
      const element = getElement(snapshot.doc, ref);
      if (!element) {
        if (!getType(snapshot.doc, ref.type)) throw new LoomError(`选择类型「${ref.type}」不存在`);
        throw new LoomError(`元素「${ref.name}」不存在`);
      }
      return makeResult(snapshot, view, {
        type: ref.type,
        name: ref.name,
        values: clonePlain(element.values),
        ...(element.icon ? { icon: clonePlain(element.icon) } : {}),
      }, snapshot);
    },
  },
  {
    id: 'element.add',
    summary: '新增元素（name 省略时自动生成不重名的默认名称）',
    usage: 'graphcraft element add <type> [name]',
    mutates: true,
    params: [
      P.str('type', '选择类型名', P.pos),
      P.str('name', '新元素名（可选）', { ...P.pos, required: false }),
    ],
    run: ({ snapshot, view, args }) => {
      const typeName = String(args.type);
      const result = addElement(snapshot, typeName, args.name === undefined ? undefined : String(args.name));
      const created = result.created?.[0]?.name ?? String(args.name ?? '');
      return { snapshot: result.state, view, data: { type: typeName, name: created, created: result.created ?? [] }, changed: result.state !== snapshot };
    },
  },
  {
    id: 'element.rename',
    summary: '重命名元素并迁移所有引用（字段值 / 默认值 / 布局 / 表格）',
    usage: 'graphcraft element rename <type> <from> <to>',
    mutates: true,
    params: [
      P.str('type', '选择类型名', P.pos),
      P.str('from', '旧元素名', P.pos),
      P.str('to', '新元素名', P.pos),
    ],
    run: ({ snapshot, view, args }) => {
      const result = renameElement(snapshot, String(args.type), String(args.from), String(args.to));
      return { snapshot: result.state, view, data: { type: args.type, from: args.from, to: args.to }, changed: result.state !== snapshot };
    },
  },
  {
    id: 'element.delete',
    summary: '删除元素（仍被引用时拒绝）',
    usage: 'graphcraft element delete <type> <name>',
    mutates: true,
    params: [
      P.str('type', '选择类型名', P.pos),
      P.str('name', '元素名', P.pos),
    ],
    run: ({ snapshot, view, args }) => {
      const result = deleteElement(snapshot, String(args.type), String(args.name));
      return { snapshot: result.state, view, data: { type: args.type, name: args.name }, changed: result.state !== snapshot };
    },
  },
  {
    id: 'element.duplicate',
    summary: '复制元素（含有引用重连与副本重命名；可选指定页面）',
    usage: 'graphcraft element duplicate <type> <name> [--sheet <id>]',
    mutates: true,
    params: [
      P.str('type', '选择类型名', P.pos),
      P.str('name', '源元素名', P.pos),
      P.str('sheetId', '目标标签页 id（省略使用当前页）', { flag: 'sheet', required: false }),
    ],
    run: ({ snapshot, view, args }) => {
      const sheetId = args.sheetId === undefined ? selectedSheetId(view, snapshot) : resolveSheet(snapshot, String(args.sheetId)).id;
      const ref: ElementRef = { type: String(args.type), name: String(args.name) };
      const result = duplicateElements(snapshot, sheetId, [ref], (_ref, index) => ({ x: 64 + index * 36, y: 64 + index * 36 }));
      const created = result.created ?? [];
      // 复制的卡片落在新位置：按落定位置应用 R3（隐藏卡片不参与，见共享辅助）。
      const state = created.length
        ? settleMembershipOnSheet(result.state, sheetId, { elements: created })
        : result.state;
      return { snapshot: state, view, data: { sheetId, created }, changed: state !== snapshot };
    },
  },

  /* ── 字段值 / 引用 ──────────────────────────────────────── */
  {
    id: 'value.set',
    summary: '设置元素字段值（value-json 按字段类型：数字 / 文本 / 布尔 / 选项数组 / 多语言映射 / 向量 / 字典等）',
    usage: 'graphcraft value set <type> <element> <field> <value-json>',
    mutates: true,
    params: [
      P.str('type', '选择类型名', P.pos),
      P.str('element', '元素名', P.pos),
      P.str('field', '字段名', P.pos),
      P.json('value', '字段值 JSON', P.pos),
    ],
    run: ({ snapshot, view, args }) => {
      const ref: ElementRef = { type: String(args.type), name: String(args.element) };
      const fieldName = String(args.field);
      const result = setFieldValue(snapshot, ref, fieldName, args.value);
      const stored = getElement(result.state.doc, ref)?.values?.[fieldName];
      return {
        snapshot: result.state,
        view,
        data: {
          type: ref.type,
          element: ref.name,
          field: fieldName,
          value: clonePlain(stored),
          ...(result.created && result.created.length > 0 ? { created: result.created } : {}),
        },
        changed: result.state !== snapshot,
      };
    },
  },
  {
    id: 'reference.apply',
    summary: '应用一次引用写入（holder 的字段指向 referenced；field 省略且只有一个候选时自动选择）',
    usage: 'graphcraft reference apply <holder-type> <holder-name> <referenced-type> <referenced-name> [field]',
    mutates: true,
    params: [
      P.str('holderType', '持有者选择类型名', P.pos),
      P.str('holderName', '持有者元素名', P.pos),
      P.str('referencedType', '被引用选择类型名', P.pos),
      P.str('referencedName', '被引用元素名', P.pos),
      P.str('field', '目标字段名（可选）', { ...P.pos, required: false }),
    ],
    run: ({ snapshot, view, args }) => {
      const holder: ElementRef = { type: String(args.holderType), name: String(args.holderName) };
      const referenced: ElementRef = { type: String(args.referencedType), name: String(args.referencedName) };
      const candidates = listReferenceWrites(snapshot.doc, holder, referenced);
      let chosen = candidates.find((item) => args.field === undefined || item.field === String(args.field));
      if (!chosen) {
        throw new LoomError(
          args.field === undefined
            ? `元素「${referenced.name}」没有可写入「${holder.name}」的引用字段`
            : `字段「${String(args.field)}」不能写入 ${holder.type}/${holder.name} → ${referenced.type}/${referenced.name} 的引用`,
        );
      }
      if (args.field === undefined && candidates.length > 1) {
        const preferred = candidates.filter((item) => item.preferred);
        if (preferred.length !== 1) {
          throw new LoomError(`存在多个可写入的引用字段：${candidates.map((item) => item.field).join(' / ')}，请用 field 指定`);
        }
        chosen = preferred[0];
      }
      const result = applyReferenceWrite(snapshot, chosen);
      return {
        snapshot: result.state,
        view,
        data: {
          holder,
          referenced,
          field: chosen.field,
          kind: chosen.kind,
          ...(chosen.key !== undefined ? { key: chosen.key } : {}),
        },
        changed: result.state !== snapshot,
      };
    },
  },

  /* ── 标签页 / 表格 ──────────────────────────────────────── */
  {
    id: 'sheet.list',
    summary: '列出所有标签页（含可见性、位置、表格与当前激活页）',
    usage: 'graphcraft sheet list',
    mutates: false,
    params: [],
    run: ({ snapshot, view }) => makeResult(snapshot, view, {
      activeSheetId: view.activeSheetId,
      sheets: snapshot.layout.sheets.map((sheet) => clonePlain(sheet)),
    }, snapshot),
  },
  {
    id: 'sheet.create',
    summary: '新建标签页（可指定名称）',
    usage: 'graphcraft sheet create [name]',
    mutates: true,
    params: [P.str('name', '新标签页名称（可选）', { ...P.pos, required: false })],
    run: ({ snapshot, view, args }) => {
      const result = addSheet(snapshot);
      let state = result.state;
      if (args.name !== undefined) state = renameSheet(state, result.sheetId, String(args.name));
      const sheet = state.layout.sheets.find((item) => item.id === result.sheetId);
      return { snapshot: state, view, data: { sheetId: result.sheetId, name: sheet?.name ?? '' }, changed: state !== snapshot };
    },
  },
  {
    id: 'sheet.rename',
    summary: '重命名标签页（sheet 可为 id 或当前名称）',
    usage: 'graphcraft sheet rename <sheet> <name>',
    mutates: true,
    params: [
      P.str('sheet', '标签页 id 或名称', P.pos),
      P.str('name', '新名称', P.pos),
    ],
    run: ({ snapshot, view, args }) => {
      const sheet = resolveSheet(snapshot, String(args.sheet));
      const state = renameSheet(snapshot, sheet.id, String(args.name));
      return { snapshot: state, view, data: { sheetId: sheet.id, name: state.layout.sheets.find((item) => item.id === sheet.id)?.name ?? '' }, changed: state !== snapshot };
    },
  },
  {
    id: 'sheet.delete',
    summary: '删除标签页（至少保留一个）',
    usage: 'graphcraft sheet delete <sheet>',
    mutates: true,
    params: [P.str('sheet', '标签页 id 或名称', P.pos)],
    run: ({ snapshot, view, args }) => {
      const sheet = resolveSheet(snapshot, String(args.sheet));
      const result = removeSheet(snapshot, sheet.id);
      return { snapshot: result.state, view, data: { sheetId: sheet.id }, changed: result.state !== snapshot };
    },
  },
  {
    id: 'sheet.reorder',
    summary: '重排标签页（ids-json 为完整 id 顺序数组）',
    usage: 'graphcraft sheet reorder <ids-json>',
    mutates: true,
    params: [P.jsonArray('ids', '标签页 id 顺序 JSON 数组', P.pos)],
    run: ({ snapshot, view, args }) => {
      const ids = toStringArrayArg(args.ids, '参数「ids」');
      const state = reorderSheets(snapshot, ids);
      return { snapshot: state, view, data: { order: state.layout.sheets.map((sheet) => sheet.id) }, changed: state !== snapshot };
    },
  },
  {
    id: 'table.list',
    summary: '列出表格视图（可按标签页过滤）',
    usage: 'graphcraft table list [sheet]',
    mutates: false,
    params: [P.str('sheetId', '标签页 id 或名称（可选）', { ...P.pos, required: false })],
    run: ({ snapshot, view, args }) => {
      const sheets = args.sheetId === undefined
        ? snapshot.layout.sheets
        : [resolveSheet(snapshot, String(args.sheetId))];
      const tables = sheets.flatMap((sheet) => sheet.tables.map((table) => ({ sheetId: sheet.id, ...clonePlain(table) })));
      return makeResult(snapshot, view, { activeSheetId: view.activeSheetId, tables }, snapshot);
    },
  },
  {
    id: 'table.create',
    summary: '在标签页上创建某选择类型的表格视图',
    usage: 'graphcraft table create <type> [--sheet <id>] [--x N] [--y N]',
    mutates: true,
    params: [
      P.str('type', '选择类型名', P.pos),
      P.str('sheetId', '标签页 id 或名称（省略用当前页）', { flag: 'sheet', required: false }),
      P.num('x', '表格 x 坐标（默认 64）', { flag: 'x', required: false }),
      P.num('y', '表格 y 坐标（默认 64）', { flag: 'y', required: false }),
    ],
    run: ({ snapshot, view, args }) => {
      const sheetId = args.sheetId === undefined ? selectedSheetId(view, snapshot) : resolveSheet(snapshot, String(args.sheetId)).id;
      const result = createTable(snapshot, sheetId, String(args.type), args.x === undefined ? 64 : (args.x as number), args.y === undefined ? 64 : (args.y as number));
      // 新表格落在指定位置：应用 R3。
      const state = settleMembershipOnSheet(result.state, sheetId, { tableIds: [result.tableId] });
      const table = state.layout.sheets.find((sheet) => sheet.id === sheetId)?.tables.find((item) => item.id === result.tableId);
      return { snapshot: state, view, data: { sheetId, tableId: result.tableId, enumType: String(args.type), table: table ? clonePlain(table) : null }, changed: state !== snapshot };
    },
  },
  {
    id: 'table.update',
    summary: '修改表格（patch-json 可含 x / y / columnOrder / hiddenColumns / rowOrder / hiddenRows / columnWidths / rowHeights / firstColWidth）',
    usage: 'graphcraft table update <tableId> <patch-json> [--sheet <id>]',
    mutates: true,
    params: [
      P.str('table', '表格 id', P.pos),
      P.json('patch', '表格修改 JSON', P.pos),
      P.str('sheetId', '所属标签页 id 或名称（可选）', { flag: 'sheet', required: false }),
    ],
    run: ({ snapshot, view, args }) => {
      const patch = requireObjectArg(args.patch, '表格修改 patch');
      const found = resolveTable(snapshot, String(args.table), args.sheetId === undefined ? undefined : String(args.sheetId));
      const next = updateTable(snapshot, found.sheet.id, found.table.id, patch as TablePatch);
      // 只有表格实际位置发生变化才应用 R3（同值 / NaN patch 不落定）。
      const after = next.layout.sheets
        .find((sheet) => sheet.id === found.sheet.id)
        ?.tables.find((item) => item.id === found.table.id);
      const moved = Boolean(after && (after.x !== found.table.x || after.y !== found.table.y));
      const state = moved
        ? settleMembershipOnSheet(next, found.sheet.id, { tableIds: [found.table.id] })
        : next;
      const table = state.layout.sheets.find((sheet) => sheet.id === found.sheet.id)?.tables.find((item) => item.id === found.table.id);
      return { snapshot: state, view, data: { sheetId: found.sheet.id, tableId: found.table.id, table: table ? clonePlain(table) : null }, changed: state !== snapshot };
    },
  },
  {
    id: 'table.delete',
    summary: '删除某张表格视图',
    usage: 'graphcraft table delete <tableId> [--sheet <id>]',
    mutates: true,
    params: [
      P.str('table', '表格 id', P.pos),
      P.str('sheetId', '所属标签页 id 或名称（可选）', { flag: 'sheet', required: false }),
    ],
    run: ({ snapshot, view, args }) => {
      const found = resolveTable(snapshot, String(args.table), args.sheetId === undefined ? undefined : String(args.sheetId));
      const state = deleteTable(snapshot, found.sheet.id, found.table.id);
      return { snapshot: state, view, data: { sheetId: found.sheet.id, tableId: found.table.id }, changed: state !== snapshot };
    },
  },

  /* ── 布局显隐 / 位置 ────────────────────────────────────── */
  {
    id: 'layout.visibility',
    summary: '设置元素或类型在当前页的显隐（element 省略时为类型级显隐）',
    usage: 'graphcraft layout visibility <type> <visible> [--element <name>] [--sheet <id>]',
    mutates: true,
    params: [
      P.str('type', '选择类型名', P.pos),
      P.bool('visible', '是否显示：true / false', P.pos),
      P.str('element', '元素名；省略则切换类型级卡片显隐', { flag: 'element', required: false }),
      P.str('sheetId', '标签页 id 或名称（省略用当前页）', { flag: 'sheet', required: false }),
    ],
    run: ({ snapshot, view, args }) => {
      const typeName = String(args.type);
      const visible = args.visible === true;
      const sheetId = args.sheetId === undefined ? selectedSheetId(view, snapshot) : resolveSheet(snapshot, String(args.sheetId)).id;
      if (args.element !== undefined) {
        const ref: ElementRef = { type: typeName, name: String(args.element) };
        const result = setElementVisible(snapshot, sheetId, ref, visible);
        // 显示并确定位置属于位置落定（R3）；隐藏或显示无实际变化不改变成员（共享辅助也会剔除不可见 / 隐藏类型卡片）。
        const state = visible && result.state !== snapshot
          ? settleMembershipOnSheet(result.state, sheetId, { elements: [ref] })
          : result.state;
        return { snapshot: state, view, data: { sheetId, type: typeName, element: String(args.element), visible }, changed: state !== snapshot };
      }
      const result = setTypeVisible(snapshot, sheetId, typeName, visible);
      return { snapshot: result.state, view, data: { sheetId, type: typeName, element: null, visible }, changed: result.state !== snapshot };
    },
  },
  {
    id: 'layout.position',
    summary: '设置元素在某标签页上的卡片位置',
    usage: 'graphcraft layout position <type> <element> <x> <y> [--sheet <id>]',
    mutates: true,
    params: [
      P.str('type', '选择类型名', P.pos),
      P.str('element', '元素名', P.pos),
      P.num('x', 'x 坐标', P.pos),
      P.num('y', 'y 坐标', P.pos),
      P.str('sheetId', '标签页 id 或名称（省略用当前页）', { flag: 'sheet', required: false }),
    ],
    run: ({ snapshot, view, args }) => {
      const typeName = String(args.type);
      const elementName = String(args.element);
      const sheetId = args.sheetId === undefined ? selectedSheetId(view, snapshot) : resolveSheet(snapshot, String(args.sheetId)).id;
      const moved = moveElements(snapshot, sheetId, [{ type: typeName, name: elementName, x: args.x as number, y: args.y as number }]);
      // 只有位置实际变化才应用 R3（同值坐标不落定，避免把位于矩形外的合法显式成员移出）。
      const beforePos = snapshot.layout.sheets.find((sheet) => sheet.id === sheetId)?.positions?.[typeName]?.[elementName];
      const afterPos = moved.layout.sheets.find((sheet) => sheet.id === sheetId)?.positions?.[typeName]?.[elementName];
      const movedPosition = Boolean(
        afterPos && (!beforePos || afterPos.x !== beforePos.x || afterPos.y !== beforePos.y),
      );
      const state = movedPosition
        ? settleMembershipOnSheet(moved, sheetId, { elements: [{ type: typeName, name: elementName }] })
        : moved;
      return { snapshot: state, view, data: { sheetId, type: typeName, element: elementName, x: args.x, y: args.y }, changed: state !== snapshot };
    },
  },
];

const commandMap = new Map(commands.map((command) => [command.id, command]));

export function listCommandDefs(): readonly CommandDef[] {
  return commands;
}

export function getCommandDef(id: string): CommandDef | undefined {
  return commandMap.get(id);
}

/** 机器可读命令目录（`graphcraft commands` 使用）。 */
export function describeCommands(): Array<Record<string, unknown>> {
  return commands.map((command) => ({
    id: command.id,
    summary: command.summary,
    description: command.summary,
    usage: command.usage,
    mutates: command.mutates,
    access: command.mutates ? 'write' : 'read',
    params: command.params.map((param) => ({
      name: param.name,
      type: param.type,
      required: param.required === true,
      positional: param.positional === true,
      ...(param.flag ? { flag: param.flag } : {}),
      description: param.description,
    })),
  }));
}

export interface NormalizedRequest {
  readonly command: string;
  readonly args: Record<string, unknown>;
}

export function normalizeRequest(raw: unknown, label = '命令'): NormalizedRequest {
  if (typeof raw === 'string') {
    // 允许简写：apply / bridge 中直接传命令 id（无参数）。
    const trimmed = raw.trim();
    if (!commandMap.has(trimmed)) throw new CommandInputError(`${label}「${trimmed}」不存在`);
    return { command: trimmed, args: {} };
  }
  const input = requireObjectArg(raw, label);
  const commandId = input.command ?? input.id;
  if (typeof commandId !== 'string' || !commandId) throw new CommandInputError(`${label}缺少 command`);
  if (!commandMap.has(commandId)) throw new CommandInputError(`${label}「${commandId}」不存在`);
  const def = commandMap.get(commandId)!;
  const args = normalizeArgs(def, input.args);
  return { command: commandId, args };
}

/**
 * 执行一条或多条命令：全部在局部快照上依次执行；任一条抛错时调用方不提交、不写盘。
 */
export function runCommands(requests: unknown, snapshot: EditorSnapshot, view: ViewState): BatchOutcome {
  if (!Array.isArray(requests) || requests.length === 0) {
    throw new CommandInputError('至少需要一条命令');
  }
  if (requests.length > 500) throw new CommandInputError('单次最多执行 500 条命令');
  let currentSnapshot = snapshot;
  let currentView = view;
  let changed = false;
  let forceSave = false;
  const results: unknown[] = [];
  for (let index = 0; index < requests.length; index += 1) {
    const normalized = normalizeRequest(requests[index], `第 ${index + 1} 条命令`);
    const def = commandMap.get(normalized.command)!;
    const result = def.run({ snapshot: currentSnapshot, view: currentView, args: normalized.args });
    if (result.snapshot !== currentSnapshot || result.view !== currentView) changed = true;
    if (result.forceSave) forceSave = true;
    currentSnapshot = result.snapshot;
    currentView = result.view;
    results.push(result.data);
  }
  return {
    snapshot: currentSnapshot,
    view: currentView,
    results,
    data: results.length === 1 ? results[0] : results,
    changed,
    forceSave,
  };
}

/** 单条命令入口（内部仍走同一套批量执行，保证行为一致）。 */
export function runCommand(request: CommandRequest | unknown, snapshot: EditorSnapshot, view: ViewState): CommandRunResult & { data: unknown } {
  const outcome = runCommands([request], snapshot, view);
  return {
    snapshot: outcome.snapshot,
    view: outcome.view,
    data: outcome.data,
    changed: outcome.changed,
    forceSave: outcome.forceSave,
  };
}

export { validateSnapshotInternal as validateSnapshot };
