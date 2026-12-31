/**
 * 工程文件序列化 / 解析（core-data）。
 *
 * 导出格式（键顺序固定）：
 *   { name, types, editor }
 * 业务数据 `types` 在前，编辑器元数据（schema / 标签页 / 位置 / 表格）集中在最后的
 * `editor` 字段里，方便游戏程序直接读取。
 *
 * `editor.order` 额外记录类型顺序与每个类型的元素顺序：JS 对象里纯数字键会被引擎
 * 提前排序，仅靠对象键顺序无法在重新打开后恢复「b,2,a,1」这类原始顺序；它只属于
 * 编辑器元数据，不进入业务数据。
 */

import {
  LoomError,
  type ArrowAnchors,
  type EditorSnapshot,
  type EnumType,
  type FieldDef,
  type IconRef,
  type ImportedProject,
  type LayoutState,
  type LoomDoc,
  type OptionLabelMap,
  type Rect,
  type ScalarSpec,
  type ScalarType,
  type ScalarValue,
  type SheetMeta,
  type TableState,
  type UIState,
  type ViewState,
  type Viewport,
} from './types';
import {
  isBuiltinTypeName,
  normalizeFieldValue,
  normalizeIconRef,
  normalizeLocalization,
  orderedElementNames,
} from './schema';
import {
  createBlankEditorSnapshot,
  fillLegacyBuiltinCategoryFields,
  legacyCategoryFieldRenames,
  migrateLegacyCategoryFields,
  normalizeContainers,
  normalizeShapes,
  normalizeTextBoxes,
  reconcileDoc,
  reconcileEditor,
  uid,
} from './document';
import {
  collapsedProxyIdsForRetention,
  isCollapsedProxyArrowId,
  projectCollapsedArrows,
} from './containerArrows';
import {
  cardSize,
  clampAnchorToRect,
  docReferenceArrowEndpoints,
  migrateLegacyContainerMembers,
  normalizeArrowAnchors,
  validateArrowAnchorShape,
} from './geometry';

/** 工程文件标识与版本。 */
export const PROJECT_FORMAT = 'recipe-loom';
export const PROJECT_VERSION = 3;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function clonePlainValue<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => clonePlainValue(item)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (key === '__proto__') {
        // 用户可控的字典键可能是 __proto__：用自有属性写入，避免赋值触到原型而丢键。
        Object.defineProperty(out, key, {
          value: clonePlainValue(item),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else {
        out[key] = clonePlainValue(item);
      }
    }
    return out as T;
  }
  return value;
}

function serializeIcon(icon: unknown): Record<string, unknown> | null {
  const normalized = normalizeIconRef(icon);
  return normalized ? { source: normalized.source, value: normalized.value } : null;
}

/** 用户可控键（如选项名 "__proto__"）作为普通自有属性写入，避免原型 setter 丢键。 */
function setOwnKey<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/** 输出内联选项译文；空映射 / 无有效译文时不写出（保持旧字段键顺序）。 */
function serializeOptionLabels(labels: OptionLabelMap | undefined): Record<string, Record<string, string>> | undefined {
  if (!labels || typeof labels !== 'object') return undefined;
  const out: Record<string, Record<string, string>> = {};
  for (const [option, entries] of Object.entries(labels)) {
    if (!isPlainObject(entries)) continue;
    const map: Record<string, string> = {};
    for (const [language, text] of Object.entries(entries)) {
      if (typeof text !== 'string' || !text.trim()) continue;
      setOwnKey(map, language, text);
    }
    if (Object.keys(map).length > 0) setOwnKey(out, option, map);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/* ── 导出 ─────────────────────────────────────────────────── */

function serializeScalarSpec(spec: ScalarSpec): Record<string, unknown> {
  switch (spec.type) {
    case 'integer': {
      const out: Record<string, unknown> = { type: 'integer' };
      if (spec.min !== undefined) out.min = spec.min;
      if (spec.max !== undefined) out.max = spec.max;
      out.step = spec.step;
      out.default = spec.default;
      return out;
    }
    case 'decimal':
      return {
        type: 'decimal',
        ...(spec.min !== undefined ? { min: spec.min } : {}),
        ...(spec.max !== undefined ? { max: spec.max } : {}),
        default: spec.default,
        sliderLeft: spec.sliderLeft,
        sliderRight: spec.sliderRight,
        ticks: [...spec.ticks],
        snapToTicks: spec.snapToTicks,
      };
    case 'string':
      return {
        type: 'string',
        multiline: spec.multiline,
        ...(spec.maxLength !== undefined ? { maxLength: spec.maxLength } : {}),
        default: spec.default,
      };
    case 'boolean':
      return { type: 'boolean', default: spec.default };
    case 'enum': {
      const optionLabels =
        spec.source === 'inline' ? serializeOptionLabels(spec.optionLabels) : undefined;
      return {
        type: 'enum',
        source: spec.source,
        enumType: spec.enumType,
        multiple: spec.multiple,
        options: [...spec.options],
        ...(optionLabels ? { optionLabels } : {}),
        autoExtend: spec.autoExtend,
        allowCycle: spec.allowCycle,
        direction: spec.direction,
        default: Array.isArray(spec.default) ? [...spec.default] : spec.default,
      };
    }
    case 'file':
      return {
        type: 'file',
        rootMode: spec.rootMode,
        rootPath: spec.rootPath,
        allowedExtensions: [...spec.allowedExtensions],
        default: spec.default,
      };
    case 'color':
      return {
        type: 'color',
        default: spec.default,
        swatches: [...spec.swatches],
      };
    case 'vector3':
      return {
        type: 'vector3',
        ...(spec.min !== undefined ? { min: spec.min } : {}),
        ...(spec.max !== undefined ? { max: spec.max } : {}),
        step: spec.step,
        default: { x: spec.default.x, y: spec.default.y, z: spec.default.z },
      };
    default:
      return { type: 'string', multiline: false, default: '' };
  }
}

function serializeField(field: FieldDef): Record<string, unknown> {
  const base: Record<string, unknown> = { name: field.name };
  if (field.type === 'array') {
    const spec = field as FieldDef & { type: 'array'; element: ScalarSpec; default: ScalarValue[] };
    base.type = 'array';
    base.element = serializeScalarSpec(spec.element);
    base.default = clonePlainValue(spec.default);
    if (field.localized === true) base.localized = true;
    return base;
  }
  if (field.type === 'dict') {
    const spec = field as FieldDef & {
      type: 'dict';
      key:
        | { kind: 'string' }
        | {
            kind: 'enum';
            source: 'reference' | 'inline';
            enumType: string;
            options: string[];
            optionLabels?: OptionLabelMap;
            autoExtend: boolean;
            allowCycle: boolean;
            direction: 'in' | 'out';
          };
      value: ScalarSpec;
      valueByKey: Record<string, ScalarSpec>;
      default: Record<string, ScalarValue>;
    };
    base.type = 'dict';
    base.key =
      spec.key.kind === 'enum'
        ? (() => {
            const optionLabels =
              spec.key.source === 'inline' ? serializeOptionLabels(spec.key.optionLabels) : undefined;
            return {
              kind: 'enum',
              source: spec.key.source,
              enumType: spec.key.enumType,
              options: [...spec.key.options],
              ...(optionLabels ? { optionLabels } : {}),
              autoExtend: spec.key.autoExtend,
              allowCycle: spec.key.allowCycle,
              direction: spec.key.direction,
            };
          })()
        : { kind: 'string' };
    base.value = serializeScalarSpec(spec.value);
    const valueByKey: Record<string, unknown> = {};
    for (const [key, valueSpec] of Object.entries(spec.valueByKey)) {
      valueByKey[key] = serializeScalarSpec(valueSpec);
    }
    base.valueByKey = valueByKey;
    base.default = clonePlainValue(spec.default);
    if (field.localized === true) base.localized = true;
    return base;
  }
  const scalar = serializeScalarSpec(field as ScalarSpec);
  // name 必须在最前；type 紧随其后，其余配置按各类型顺序。
  const ordered: Record<string, unknown> = { name: field.name };
  for (const [key, value] of Object.entries(scalar)) ordered[key] = value;
  if (field.type === 'string' || field.localized === true) ordered.localized = true;
  return ordered;
}

function serializeViewport(viewport: Viewport | undefined): Record<string, number> {
  const x = finiteNumber(viewport?.x);
  const y = finiteNumber(viewport?.y);
  const zoom = finiteNumber(viewport?.zoom);
  return { x: x ?? 0, y: y ?? 0, zoom: zoom !== undefined && zoom > 0 ? zoom : 1 };
}

function serializeSheet(sheet: SheetMeta, view: ViewState, doc: LoomDoc): Record<string, unknown> {
  // 混合 / 旧文档：在代理箭头投影与保留集计算之前先迁移 members（显式 [] 原样不动），
  // 保证导出的成员数组与代理投影 / 代理锚点保留使用同一份成员归属。
  const effectiveSheet = migrateLegacyContainerMembers(doc, sheet);
  const visible: Record<string, string[]> = {};
  if (isPlainObject(sheet.visible)) {
    for (const [typeName, names] of Object.entries(sheet.visible)) {
      if (Array.isArray(names)) visible[typeName] = names.filter((name): name is string => typeof name === 'string');
    }
  }
  const positions: Record<string, Record<string, { x: number; y: number }>> = {};
  if (isPlainObject(sheet.positions)) {
    for (const [typeName, map] of Object.entries(sheet.positions)) {
      if (!isPlainObject(map)) continue;
      const typePositions: Record<string, { x: number; y: number }> = {};
      for (const [name, point] of Object.entries(map)) {
        if (!isPlainObject(point)) continue;
        const x = finiteNumber(point.x);
        const y = finiteNumber(point.y);
        if (x === undefined || y === undefined) continue;
        typePositions[name] = { x, y };
      }
      positions[typeName] = typePositions;
    }
  }
  const tables = (Array.isArray(sheet.tables) ? sheet.tables : []).map((table) => {
    const out: Record<string, unknown> = {
      id: table.id,
      enumType: table.enumType,
      columnOrder: Array.isArray(table.columnOrder) ? table.columnOrder.slice() : [],
      hiddenColumns: Array.isArray(table.hiddenColumns) ? table.hiddenColumns.slice() : [],
      rowOrder: Array.isArray(table.rowOrder) ? table.rowOrder.slice() : [],
      hiddenRows: Array.isArray(table.hiddenRows) ? table.hiddenRows.slice() : [],
      x: finiteNumber(table.x) ?? 0,
      y: finiteNumber(table.y) ?? 0,
    };
    if (table.columnWidths && Object.keys(table.columnWidths).length > 0) {
      out.columnWidths = { ...table.columnWidths };
    }
    if (table.rowHeights && Object.keys(table.rowHeights).length > 0) {
      out.rowHeights = { ...table.rowHeights };
    }
    if (finiteNumber(table.firstColWidth) !== undefined) {
      out.firstColWidth = finiteNumber(table.firstColWidth);
    }
    return out;
  });
  const sheetOut: Record<string, unknown> = {
    id: sheet.id,
    name: sheet.name,
    hiddenTypes: Array.isArray(sheet.hiddenTypes) ? sheet.hiddenTypes.slice() : [],
    viewport: serializeViewport(view.views?.[sheet.id]),
    visible,
    positions,
    tables,
  };
  const arrowEndpoints = docReferenceArrowEndpoints(doc);
  const validArrowIds = new Set(arrowEndpoints.keys());
  const typeByName = new Map(doc.types.map((type) => [type.name, type]));
  const rawArrowAnchors = (sheet as { arrowAnchors?: unknown }).arrowAnchors;
  // 收起代理箭头锚点：与 reconcileEditor 相同策略——保留「当前投影 ∪ 全部容器临时收起」
  // 的代理 id（容器展开期间不丢）；陈旧代理锚点被剪掉；当前有投影时按收起盒 / 元素矩形夹紧。
  const rawProxyIds: string[] = [];
  if (isPlainObject(rawArrowAnchors)) {
    for (const key of Object.keys(rawArrowAnchors)) {
      if (isCollapsedProxyArrowId(key)) rawProxyIds.push(key);
    }
  }
  if (rawProxyIds.length > 0) {
    const retention = collapsedProxyIdsForRetention(doc, effectiveSheet);
    for (const id of rawProxyIds) {
      if (retention.has(id)) validArrowIds.add(id);
    }
  }
  const proxyRects = new Map<string, { source: Rect; target: Rect }>();
  if (rawProxyIds.length > 0) {
    for (const entry of projectCollapsedArrows(doc, effectiveSheet)) {
      if (!entry.proxy || !validArrowIds.has(entry.id)) continue;
      proxyRects.set(entry.id, { source: entry.fromRect, target: entry.toRect });
    }
  }
  const arrowAnchors = normalizeArrowAnchors(
    rawArrowAnchors,
    validArrowIds,
    (arrowId, end, anchor) => {
      if (isCollapsedProxyArrowId(arrowId)) {
        const rects = proxyRects.get(arrowId);
        if (!rects) return anchor;
        return clampAnchorToRect(anchor, end === 'source' ? rects.source : rects.target);
      }
      const endpoints = arrowEndpoints.get(arrowId);
      if (!endpoints) return undefined;
      const ref = end === 'source' ? endpoints.from : endpoints.to;
      const type = typeByName.get(ref.type);
      if (!type) return undefined;
      const point = sheet.positions[ref.type]?.[ref.name];
      if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return anchor;
      const size = cardSize(type);
      return clampAnchorToRect(anchor, { x: point.x, y: point.y, w: size.w, h: size.h });
    },
  );
  if (arrowAnchors) sheetOut.arrowAnchors = arrowAnchors;
  // 装饰对象（注释文本框 / 容器 / 形状）：仅在非空时写出；
  // 空数组 / 缺省不写，旧工程导出的字段形态保持逐字节一致。
  const textBoxes = normalizeTextBoxes((sheet as { textBoxes?: unknown }).textBoxes);
  if (textBoxes.length > 0) {
    sheetOut.textBoxes = textBoxes.map((textBox) => ({
      id: textBox.id,
      x: textBox.x,
      y: textBox.y,
      w: textBox.w,
      h: textBox.h,
      markdown: textBox.markdown,
      ...(textBox.lockAspect === true ? { lockAspect: true } : {}),
    }));
  }
  // 旧文档容器（members 缺省）按当前几何一次性迁移后再写出，避免导出 / 往返丢失成员归属；
  // 显式数组（含 []）原样归一化，空数组写出 [] 且读回后不会被迁移。
  const containers = normalizeContainers(effectiveSheet.containers);
  if (containers.length > 0) {
    sheetOut.containers = containers.map((container) => ({
      id: container.id,
      title: container.title,
      x: container.x,
      y: container.y,
      w: container.w,
      h: container.h,
      // 显式成员总是写出数组（可为空）：[] 表示显式空，读回后不会再被旧文档迁移。
      // 未经 reconcile 的旧容器已在上面按旧几何迁移，因此这里总是写出明确数组。
      members: (Array.isArray(container.members) ? container.members : []).map((member) =>
        member.kind === 'element'
          ? { kind: 'element', type: member.type, name: member.name }
          : { kind: member.kind, id: member.id },
      ),
      ...(container.collapsed === true ? { collapsed: true } : {}),
      ...(container.lockAspect === true ? { lockAspect: true } : {}),
    }));
  }
  const shapes = normalizeShapes((sheet as { shapes?: unknown }).shapes);
  if (shapes.length > 0) {
    sheetOut.shapes = shapes.map((shape) => ({
      id: shape.id,
      shape: shape.shape,
      x: shape.x,
      y: shape.y,
      w: shape.w,
      h: shape.h,
      fill: shape.fill,
      stroke: shape.stroke,
      strokeWidth: shape.strokeWidth,
      ...(typeof shape.svg === 'string' && shape.svg !== '' ? { svg: shape.svg } : {}),
      ...(shape.lockAspect === true ? { lockAspect: true } : {}),
    }));
  }
  return sheetOut;
}

/**
 * 把当前快照与视图状态转成导出 JSON 对象（不含时间戳等易变字段）。
 * 键顺序严格为 name → types → editor。
 */
export function exportProject(snapshot: EditorSnapshot, view: ViewState): Record<string, unknown> {
  const doc = snapshot.doc;
  const typesOut: Record<string, Record<string, Record<string, unknown>>> = {};
  const elementIcons: { type: string; name: string; icon: IconRef }[] = [];
  for (const type of doc.types) {
    const elementsOut: Record<string, Record<string, unknown>> = {};
    for (const elementName of orderedElementNames(type)) {
      const element = type.elements[elementName];
      if (!element) continue;
      const valuesOut: Record<string, unknown> = {};
      for (const field of type.fields) {
        const raw = element.values?.[field.name];
        const normalized = normalizeFieldValue(field, raw, doc);
        valuesOut[field.name] = clonePlainValue(normalized);
      }
      elementsOut[elementName] = valuesOut;
      const icon = normalizeIconRef(element.icon);
      if (icon) elementIcons.push({ type: type.name, name: elementName, icon });
    }
    typesOut[type.name] = elementsOut;
  }

  const schemaOut: Record<string, Record<string, unknown>> = {};
  for (const type of doc.types) {
    const icon = normalizeIconRef(type.icon);
    const elementLabels = serializeOptionLabels(type.elementLabels);
    const schemaType: Record<string, unknown> = {
      builtin: Boolean(type.builtin),
      primary: Boolean(type.primary),
      cardFields: Array.isArray(type.cardFields) ? type.cardFields.slice() : [],
      fields: type.fields.map((field) => serializeField(field)),
      ...(elementLabels ? { elementLabels } : {}),
    };
    // 图标：有图标输出对象；内置类型被显式清除图标时输出 null（与旧文件「缺省补默认图标」区分）。
    if (icon) schemaType.icon = { source: icon.source, value: icon.value };
    else if (type.builtin) schemaType.icon = null;
    if (type.cardStyle && Object.keys(type.cardStyle).length > 0) {
      schemaType.cardStyle = clonePlainValue(type.cardStyle);
    }
    schemaOut[type.name] = schemaType;
  }

  const sheets = snapshot.layout.sheets;
  const sheetsOut = sheets.map((sheet) => serializeSheet(sheet, view, doc));
  // 显式的类型 / 元素顺序元数据：JSON 对象中纯数字键会被引擎提前排序，
  // 因此顺序必须单独记录在 editor 里，解析时据此恢复业务数据的顺序。
  const orderOut = {
    types: doc.types.map((type) => type.name),
    elements: doc.types.map((type) => ({ type: type.name, names: orderedElementNames(type) })),
  };
  const activeSheetId =
    typeof view.activeSheetId === 'string' && sheets.some((sheet) => sheet.id === view.activeSheetId)
      ? view.activeSheetId
      : sheets[0]?.id ?? '';
  const activeType =
    typeof snapshot.layout.ui?.activeType === 'string' && doc.types.some((type) => type.name === snapshot.layout.ui.activeType)
      ? snapshot.layout.ui.activeType
      : null;
  const sidebarOpen = typeof snapshot.layout.ui?.sidebarOpen === 'boolean' ? snapshot.layout.ui.sidebarOpen : true;
  const railOpen =
    typeof snapshot.layout.ui?.railOpen === 'boolean'
      ? snapshot.layout.ui.railOpen || sidebarOpen
      : sidebarOpen;

  const editorOut = {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    schema: schemaOut,
    order: orderOut,
    localization: normalizeLocalization(doc.localization),
    ...(elementIcons.length > 0 ? { elementIcons } : {}),
    sheets: sheetsOut,
    activeSheetId,
    ui: {
      sidebarOpen,
      railOpen,
      activeType,
    },
  };

  return { name: doc.name, types: typesOut, editor: editorOut };
}

/** 序列化为字符串；`pretty` 默认 true（2 空格缩进）。 */
export function serializeProject(snapshot: EditorSnapshot, view: ViewState, pretty = true): string {
  const payload = exportProject(snapshot, view);
  return JSON.stringify(payload, null, pretty ? 2 : 0);
}

/* ── 解析 ─────────────────────────────────────────────────── */

function sanitizeViewport(raw: unknown): Viewport {
  if (!isPlainObject(raw)) return { x: 0, y: 0, zoom: 1 };
  const x = finiteNumber(raw.x);
  const y = finiteNumber(raw.y);
  const zoom = finiteNumber(raw.zoom);
  return { x: x ?? 0, y: y ?? 0, zoom: zoom !== undefined && zoom > 0 ? zoom : 1 };
}

function badProject(detail: string): never {
  throw new LoomError(`不是 GraphCraft 工程文件：${detail}`);
}

/** 原始文件里的连线自由出入点：结构必须合法，非法结构直接报 badProject。 */
function validateArrowAnchorsShape(raw: unknown, label: string): void {
  if (raw === undefined) return;
  if (!isPlainObject(raw)) badProject(`${label}的 arrowAnchors 必须是对象`);
  for (const [arrowId, rawPair] of Object.entries(raw)) {
    if (!arrowId) badProject(`${label}的 arrowAnchors 不能包含空箭头 id`);
    if (!isPlainObject(rawPair)) badProject(`${label}的 arrowAnchors「${arrowId}」必须是对象`);
    const pairKeys = Object.keys(rawPair);
    if (pairKeys.length === 0) {
      badProject(`${label}的 arrowAnchors「${arrowId}」至少需要包含 source 或 target`);
    }
    for (const key of pairKeys) {
      if (key !== 'source' && key !== 'target') {
        badProject(`${label}的 arrowAnchors「${arrowId}」包含未知键「${key}」`);
      }
    }
    for (const end of ['source', 'target'] as const) {
      if (!Object.prototype.hasOwnProperty.call(rawPair, end)) continue;
      const result = validateArrowAnchorShape(rawPair[end]);
      if (!result.ok) {
        badProject(`${label}的 arrowAnchors「${arrowId}.${end}」${result.reason}`);
      }
    }
  }
}

/** 名称 / 键必须是字符串；JSON 里的数字值（整数、小数）不允许充当名称。 */
function assertNameString(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    badProject(`${label}必须是字符串，不能使用数字值（整数或小数）`);
  }
  return value;
}

function assertNameStringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) badProject(`${label}必须是名称数组`);
  return value.map((item, index) => assertNameString(item, `${label}第 ${index + 1} 项`));
}

/**
 * 解析任意 JSON 值为工程。
 * - `{}` 等价于新建空白工程；
 * - 缺少 editor 或版本不为 2 → 抛 LoomError；
 * - 其余结构尽量容错清洗（未知类型引用、非法值、重复名字、表格残行残列等）。
 */
export function parseProject(raw: unknown): ImportedProject {
  if (!isPlainObject(raw)) badProject('文件内容不是 JSON 对象');
  const record = raw;
  const keys = Object.keys(record);
  if (keys.length === 0) return createBlankProject();

  if (!Object.prototype.hasOwnProperty.call(record, 'editor')) {
    badProject('缺少 editor 字段，可能来自旧版本或其它工具');
  }
  const editorRaw = record.editor;
  if (!isPlainObject(editorRaw)) badProject('editor 字段格式不正确');
  if (editorRaw.version !== PROJECT_VERSION) {
    badProject(`版本为 ${String(editorRaw.version)}，需要 ${PROJECT_VERSION}`);
  }

  const typesRawOk = record.types === undefined || isPlainObject(record.types);
  if (!typesRawOk) badProject('types 字段格式不正确');
  const typesRaw = isPlainObject(record.types) ? record.types : {};

  const schemaOk = editorRaw.schema === undefined || isPlainObject(editorRaw.schema);
  if (!schemaOk) badProject('editor.schema 字段格式不正确');
  const schemaRaw = isPlainObject(editorRaw.schema) ? editorRaw.schema : {};

  // 名称键必须是字符串：数字值（整数 / 小数）不能充当类型名、字段名、元素名或键。
  // JSON 对象键天生是字符串，因此这里主要拦住 schema.fields[].name / cardFields / order /
  // 表格行列顺序等「名称数组」里出现的数字。
  for (const [typeName, meta] of Object.entries(schemaRaw)) {
    if (!isPlainObject(meta)) continue;
    if (meta.fields !== undefined && !Array.isArray(meta.fields)) {
      badProject(`选择类型「${typeName}」的 fields 必须是数组`);
    }
    if (Array.isArray(meta.fields)) {
      meta.fields.forEach((field, index) => {
        if (!isPlainObject(field)) {
          badProject(`选择类型「${typeName}」第 ${index + 1} 个字段配置必须是对象`);
        }
        if (Object.prototype.hasOwnProperty.call(field, 'name')) {
          assertNameString(field.name, `选择类型「${typeName}」第 ${index + 1} 个字段名`);
        }
      });
    }
    if (meta.cardFields !== undefined) {
      assertNameStringArray(meta.cardFields, `选择类型「${typeName}」的卡片显示字段名`);
    }
  }

  // editor.order 是编辑器元数据：记录类型顺序与每个类型的元素顺序（不含进业务数据）。
  // 旧 v2 文件没有该字段时保持兼容，回退到 types / editor.order 的对象键顺序。
  const orderRaw = isPlainObject(editorRaw.order) ? editorRaw.order : null;
  const orderedTypeHints: string[] = [];
  if (orderRaw && Array.isArray(orderRaw.types)) {
    for (let index = 0; index < orderRaw.types.length; index += 1) {
      const item = assertNameString(orderRaw.types[index], `editor.order.types 第 ${index + 1} 项`);
      if (item) orderedTypeHints.push(item);
    }
  }
  const elementOrderByType = new Map<string, string[]>();
  if (orderRaw && Array.isArray(orderRaw.elements)) {
    for (let entryIndex = 0; entryIndex < orderRaw.elements.length; entryIndex += 1) {
      const entry = orderRaw.elements[entryIndex];
      if (!isPlainObject(entry)) {
        badProject(`editor.order.elements 第 ${entryIndex + 1} 项必须是对象`);
      }
      const typeName = assertNameString(
        entry.type,
        `editor.order.elements 第 ${entryIndex + 1} 项的选择类型名`,
      );
      if (!typeName) badProject(`editor.order.elements 第 ${entryIndex + 1} 项缺少选择类型名`);
      const checkedNames = assertNameStringArray(
        entry.names,
        `editor.order.elements 第 ${entryIndex + 1} 项的元素名`,
      );
      let list = elementOrderByType.get(typeName);
      if (!list) {
        list = [];
        elementOrderByType.set(typeName, list);
      }
      for (const item of checkedNames) list.push(item);
    }
  }

  // types 里的键必须在 schema 里有字段定义，否则无法安全解析（与顺序无关）。
  for (const typeName of Object.keys(typesRaw)) {
    if (!Object.prototype.hasOwnProperty.call(schemaRaw, typeName)) {
      badProject(`类型「${typeName}」缺少字段定义，无法安全解析`);
    }
  }
  const orderedTypeNames: string[] = [];
  const seenTypeNames = new Set<string>();
  const pushTypeName = (typeName: string): void => {
    if (seenTypeNames.has(typeName)) return;
    if (
      !Object.prototype.hasOwnProperty.call(typesRaw, typeName) &&
      !Object.prototype.hasOwnProperty.call(schemaRaw, typeName)
    ) {
      return;
    }
    seenTypeNames.add(typeName);
    orderedTypeNames.push(typeName);
  };
  // 先按 editor.order 恢复类型顺序，再补齐旧文件 / 残缺 order 中遗漏的类型。
  for (const typeName of orderedTypeHints) pushTypeName(typeName);
  for (const typeName of Object.keys(typesRaw)) pushTypeName(typeName);
  for (const typeName of Object.keys(schemaRaw)) {
    pushTypeName(typeName);
  }

  const rawTypes: EnumType[] = [];
  // 元素图标保存在 editor.elementIcons（业务数据与编辑器元数据分离）。
  const elementIconByKey = new Map<string, IconRef>();
  if (Array.isArray(editorRaw.elementIcons)) {
    for (const entry of editorRaw.elementIcons) {
      if (!isPlainObject(entry)) badProject('editor.elementIcons 的项必须是对象');
      assertNameString(entry.type, 'editor.elementIcons 的选择类型名');
      assertNameString(entry.name, 'editor.elementIcons 的元素名');
      const icon = normalizeIconRef(entry.icon);
      if (!icon) continue;
      elementIconByKey.set(`${entry.type}\u0000${entry.name}`, icon);
    }
  }
  for (const typeName of orderedTypeNames) {
    const meta = schemaRaw[typeName];
    if (!isPlainObject(meta)) badProject(`类型「${typeName}」的字段定义格式不正确`);
    const rawElementsValue = typesRaw[typeName];
    const rawElements = isPlainObject(rawElementsValue) ? rawElementsValue : {};
    // 导出格式里元素的字段值是直接的对象（没有外层 values）；reconcileDoc 接受内部结构，
    // 因此这里先包一层。
    const wrappedElements: Record<string, { values: Record<string, unknown>; icon?: IconRef }> = {};
    for (const [elementName, rawValues] of Object.entries(rawElements)) {
      const icon = elementIconByKey.get(`${typeName}\u0000${elementName}`);
      wrappedElements[elementName] = {
        values: isPlainObject(rawValues) ? rawValues : {},
        ...(icon ? { icon } : {}),
      };
    }
    const rawType: Record<string, unknown> = {
      name: typeName,
      builtin: meta.builtin === true,
      cardFields: Array.isArray(meta.cardFields)
        ? meta.cardFields.filter((item): item is string => typeof item === 'string')
        : [],
      fields: Array.isArray(meta.fields) ? (meta.fields as unknown as FieldDef[]) : [],
      elements: wrappedElements as unknown as EnumType['elements'],
      elementOrder: (elementOrderByType.get(typeName) ?? []).slice(),
    };
    if (typeof meta.primary === 'boolean') rawType.primary = meta.primary;
    if (isPlainObject(meta.elementLabels)) rawType.elementLabels = meta.elementLabels;
    if (Object.prototype.hasOwnProperty.call(meta, 'icon')) rawType.icon = meta.icon;
    if (isPlainObject(meta.cardStyle)) rawType.cardStyle = meta.cardStyle;
    rawTypes.push(rawType as unknown as EnumType);
  }

  const rawDoc = {
    name: typeof record.name === 'string' ? record.name : '未命名工程',
    types: rawTypes,
    localization: normalizeLocalization(editorRaw.localization),
  } as LoomDoc;
  const rawSheetsValue = editorRaw.sheets;
  const rawSheets = Array.isArray(rawSheetsValue) ? rawSheetsValue : [];
  // 旧格式识别：旧版 export 总会写 schema.card；或整份文件所有页都没有 hiddenTypes。
  // 字段/表格的旧名迁移只在读取旧格式时执行一次，之后新增同名普通字段不受影响。
  const legacyCardFormat = Object.values(schemaRaw).some(
    (meta) => isPlainObject(meta) && Object.prototype.hasOwnProperty.call(meta, 'card'),
  );
  const legacyFormat =
    legacyCardFormat ||
    (rawSheets.length > 0 &&
      rawSheets.every(
        (entry) => isPlainObject(entry) && !Object.prototype.hasOwnProperty.call(entry, 'hiddenTypes'),
      ));
  // 旧格式的字段改名映射必须在迁移 / reconcileDoc 之前从原始 schema 计算：
  // 表格列仍保存旧字段名，需要在 reconcileEditor 前按同一映射迁移。
  const legacyCategoryMaps = legacyFormat ? legacyCategoryFieldRenames(rawDoc) : new Map<string, Map<string, string>>();
  const migratedRawDoc = legacyFormat
    ? fillLegacyBuiltinCategoryFields(migrateLegacyCategoryFields(rawDoc))
    : rawDoc;
  const doc = reconcileDoc(migratedRawDoc);
  // 旧文件没有每页 hiddenTypes：按旧 schema.card 回填（card=false 的类型在该页隐藏）。
  const legacyHiddenTypes = legacyCardFormat
    ? orderedTypeNames.filter((typeName) => {
        const meta = schemaRaw[typeName];
        const card =
          isPlainObject(meta) && typeof meta.card === 'boolean'
            ? meta.card
            : isBuiltinTypeName(typeName);
        return card !== true;
      })
    : [];
  const migrateTableColumns = (rawTable: unknown): unknown => {
    if (!isPlainObject(rawTable) || typeof rawTable.enumType !== 'string') return rawTable;
    const map = legacyCategoryMaps.get(rawTable.enumType);
    if (!map) return rawTable;
    const mapName = (name: unknown): unknown =>
      typeof name === 'string' ? map.get(name) ?? name : name;
    const out: Record<string, unknown> = { ...rawTable };
    if (Array.isArray(rawTable.columnOrder)) out.columnOrder = rawTable.columnOrder.map(mapName);
    if (Array.isArray(rawTable.hiddenColumns)) {
      out.hiddenColumns = rawTable.hiddenColumns.map(mapName);
    }
    if (isPlainObject(rawTable.columnWidths)) {
      const widths: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(rawTable.columnWidths)) {
        widths[map.get(key) ?? key] = value;
      }
      out.columnWidths = widths;
    }
    return out;
  };

  // 标签页：先给每页补一个稳定 id，便于把 viewport 与最终页面对应。
  rawSheets.forEach((entry, sheetIndex) => {
    if (!isPlainObject(entry)) badProject(`editor.sheets 第 ${sheetIndex + 1} 项必须是对象`);
    if (entry.visible !== undefined) {
      if (!isPlainObject(entry.visible)) badProject(`第 ${sheetIndex + 1} 个标签页的 visible 必须是对象`);
      for (const [typeName, names] of Object.entries(entry.visible)) {
        assertNameString(typeName, `第 ${sheetIndex + 1} 个标签页 visible 的选择类型名`);
        assertNameStringArray(names, `第 ${sheetIndex + 1} 个标签页 visible 中「${typeName}」的元素名`);
      }
    }
    if (entry.positions !== undefined && !isPlainObject(entry.positions)) {
      badProject(`第 ${sheetIndex + 1} 个标签页的 positions 必须是对象`);
    }
    if (entry.hiddenTypes !== undefined) {
      if (!Array.isArray(entry.hiddenTypes)) {
        badProject(`第 ${sheetIndex + 1} 个标签页的 hiddenTypes 必须是名称数组`);
      }
      assertNameStringArray(entry.hiddenTypes, `第 ${sheetIndex + 1} 个标签页 hiddenTypes`);
    }
    if (entry.arrowAnchors !== undefined) {
      validateArrowAnchorsShape(entry.arrowAnchors, `第 ${sheetIndex + 1} 个标签页`);
    }
    if (!Array.isArray(entry.tables)) return;
    entry.tables.forEach((table, tableIndex) => {
      if (!isPlainObject(table)) badProject(`第 ${sheetIndex + 1} 个标签页第 ${tableIndex + 1} 张表格必须是对象`);
      if (table.enumType !== undefined) {
        assertNameString(table.enumType, `第 ${sheetIndex + 1} 个标签页第 ${tableIndex + 1} 张表格的选择类型名`);
      }
      for (const key of ['columnOrder', 'hiddenColumns', 'rowOrder', 'hiddenRows']) {
        if (table[key] !== undefined) {
          assertNameStringArray(
            table[key],
            `第 ${sheetIndex + 1} 个标签页第 ${tableIndex + 1} 张表格的 ${key}`,
          );
        }
      }
    });
  });
  const usedSheetIds = new Set<string>();
  const viewportBySheetId = new Map<string, unknown>();
  const preSheets: SheetMeta[] = rawSheets.map((entry, index) => {
    const source = isPlainObject(entry) ? entry : {};
    let id = typeof source.id === 'string' && source.id ? source.id : '';
    if (!id || usedSheetIds.has(id)) {
      do {
        id = uid('s');
      } while (usedSheetIds.has(id));
    }
    usedSheetIds.add(id);
    viewportBySheetId.set(id, source.viewport);
    const name = source.name;
    return {
      id,
      name: typeof name === 'string' ? name : `画布页 ${index + 1}`,
      hiddenTypes: Array.isArray(source.hiddenTypes)
        ? (source.hiddenTypes as string[]).slice()
        : legacyFormat
          ? legacyHiddenTypes.slice()
          : [],
      visible: source.visible as SheetMeta['visible'],
      positions: source.positions as SheetMeta['positions'],
      tables: (Array.isArray(source.tables)
        ? source.tables.map(migrateTableColumns)
        : source.tables) as TableState[],
      // 装饰对象：缺省 / 非数组 → []；结构非法项统一交给 reconcileEditor 清洗
      // （id 去重、w/h clamp、颜色 / 标题 / 形状种类回退）。旧工程没有这些字段。
      textBoxes: (Array.isArray(source.textBoxes) ? source.textBoxes : []) as SheetMeta['textBoxes'],
      containers: (Array.isArray(source.containers) ? source.containers : []) as SheetMeta['containers'],
      shapes: (Array.isArray(source.shapes) ? source.shapes : []) as SheetMeta['shapes'],
      ...(source.arrowAnchors !== undefined
        ? { arrowAnchors: source.arrowAnchors as ArrowAnchors }
        : {}),
    } as SheetMeta;
  });

  const rawUi = isPlainObject(editorRaw.ui) ? editorRaw.ui : {};
  const preliminary: EditorSnapshot = {
    doc,
    layout: {
      sheets: preSheets,
      ui: rawUi as unknown as UIState,
    },
  };
  const snapshot = reconcileEditor(preliminary);
  const sheets = snapshot.layout.sheets;

  const requestedActive =
    typeof editorRaw.activeSheetId === 'string' &&
    sheets.some((sheet) => sheet.id === editorRaw.activeSheetId)
      ? editorRaw.activeSheetId
      : sheets[0]?.id ?? '';
  const views: Record<string, Viewport> = {};
  for (const sheet of sheets) {
    views[sheet.id] = sanitizeViewport(viewportBySheetId.get(sheet.id));
  }
  return {
    snapshot,
    view: { activeSheetId: requestedActive, views },
  };
}

/** 解析工程文件文本；空文本按空白工程处理。 */
export function parseProjectText(text: string): ImportedProject {
  const source = String(text ?? '');
  if (!source.trim()) return createBlankProject();
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    throw new LoomError('文件不是有效的 JSON');
  }
  return parseProject(raw);
}

/* ── 新建 / 初始视图 ──────────────────────────────────────── */

/** 给每个标签页一个默认视野（原点 + 100% 缩放）。 */
export function buildInitialView(layout: LayoutState): ViewState {
  const sheets = Array.isArray(layout?.sheets) ? layout.sheets : [];
  const views: Record<string, Viewport> = {};
  for (const sheet of sheets) views[sheet.id] = { x: 0, y: 0, zoom: 1 };
  return {
    activeSheetId: sheets[0]?.id ?? '',
    views,
  };
}

/** 新建空白工程：六个内置选择类型、一个空白标签页。 */
export function createBlankProject(): ImportedProject {
  const snapshot = createBlankEditorSnapshot();
  return { snapshot, view: buildInitialView(snapshot.layout) };
}
