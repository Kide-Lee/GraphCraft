/**
 * 示例工程（core-data）。
 *
 * 一张完整的「精密装配」生产网：三种矿石 → 金属锭 / 铜线 → 零件 → 机械组件。
 * 同时演示自定义枚举类型（科技）与自定义字段（配方类型上的优先级 / 所需科技）。
 */

import type {
  EnumType,
  FieldDef,
  FieldValue,
  ImportedProject,
  LayoutState,
  LoomDoc,
  SheetMeta,
  ViewState,
} from './types';
import { createBlankDoc, fieldDefaultValue, getType } from './schema';
import { reconcileDoc, reconcileEditor, uid } from './document';

function cloneValue<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => cloneValue(item)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = cloneValue(item);
    return out as T;
  }
  return value;
}

function addElement(doc: LoomDoc, typeName: string, name: string, values: Record<string, FieldValue> = {}): void {
  const type = getType(doc, typeName);
  if (!type) throw new Error(`示例工程缺少枚举类型「${typeName}」`);
  const elementValues: Record<string, FieldValue> = {};
  for (const field of type.fields) {
    elementValues[field.name] = values[field.name] !== undefined
      ? cloneValue(values[field.name])
      : cloneValue(fieldDefaultValue(field, doc));
  }
  type.elements[name] = { values: elementValues };
  if (!type.elementOrder.includes(name)) type.elementOrder.push(name);
}

function appendFields(type: EnumType | undefined, fields: FieldDef[]): void {
  if (!type) throw new Error('示例工程缺少目标枚举类型');
  type.fields = [...type.fields, ...fields];
}

/** 构建示例业务文档（标签页 / 表格由 createSampleProject 组装）。 */
function createSampleDoc(): LoomDoc {
  const doc = createBlankDoc();
  doc.name = '精密装配 · 示例';

  // ── 自定义卡片类型：科技 ─────────────────────────────────
  const techType: EnumType = {
    name: '科技',
    builtin: false,
    card: true,
    primary: false,
    cardFields: ['等级'],
    fields: [
      { name: '等级', type: 'integer', min: 0, max: 10, step: 1, default: 1 },
      { name: '说明', type: 'string', multiline: true, maxLength: 120, default: '', localized: true },
    ],
    elements: {},
    elementOrder: [],
  };
  doc.types.push(techType);
  addElement(doc, '科技', '基础冶炼', { 等级: 1, 说明: { 'zh-CN': '', 'en-US': '' } });
  addElement(doc, '科技', '精密装配', {
    等级: 3,
    说明: {
      'zh-CN': '高精度装配与电路蚀刻技术。',
      'en-US': 'High-precision assembly and circuit etching technology.',
    },
  });

  // ── 自定义字段：配方类型上的优先级 / 所需科技 ────────────
  const recipeKindType = getType(doc, '配方类型');
  appendFields(recipeKindType, [
    { name: '优先级', type: 'integer', min: 0, max: 5, step: 1, default: 0 },
    {
      name: '所需科技',
      type: 'enum',
      enumType: '科技',
      autoExtend: false,
      allowCycle: true,
      direction: 'out',
      default: '',
    },
  ]);

  // ── 分类元素 ─────────────────────────────────────────────
  for (const name of ['矿物', '金属', '零件', '产品']) addElement(doc, '物品类型', name);
  addElement(doc, '配方类型', '采集', { 优先级: 0, 所需科技: '' });
  addElement(doc, '配方类型', '冶炼', { 优先级: 2, 所需科技: '基础冶炼' });
  addElement(doc, '配方类型', '加工', { 优先级: 1, 所需科技: '' });
  addElement(doc, '配方类型', '装配', { 优先级: 3, 所需科技: '精密装配' });
  for (const name of ['采集设施', '生产设施']) addElement(doc, '建筑类型', name);

  // ── 物品 ─────────────────────────────────────────────────
  const itemKinds: [string, string][] = [
    ['铁矿石', '矿物'],
    ['铜矿石', '矿物'],
    ['煤炭', '矿物'],
    ['铁板', '金属'],
    ['铜线', '金属'],
    ['钢锭', '金属'],
    ['齿轮', '零件'],
    ['电路板', '零件'],
    ['机械组件', '产品'],
  ];
  for (const [name, kind] of itemKinds) addElement(doc, '物品', name, { 物品类型: kind });

  // ── 建筑 ─────────────────────────────────────────────────
  const buildings: [string, string][] = [
    ['采矿机', '采集设施'],
    ['熔炼炉', '生产设施'],
    ['拉丝机', '生产设施'],
    ['高炉', '生产设施'],
    ['组装机', '生产设施'],
    ['蚀刻机', '生产设施'],
    ['装配中心', '生产设施'],
  ];
  for (const [name, kind] of buildings) addElement(doc, '建筑', name, { 建筑类型: kind });

  // ── 配方（沿用旧示例的 9 个配方） ─────────────────────────
  interface RecipeSeed {
    name: string;
    kind: string;
    building: string;
    duration: number;
    inputs: Record<string, number>;
    outputs: Record<string, number>;
  }
  const recipes: RecipeSeed[] = [
    { name: '铁矿开采', kind: '采集', building: '采矿机', duration: 4, inputs: {}, outputs: { 铁矿石: 2 } },
    { name: '铜矿开采', kind: '采集', building: '采矿机', duration: 3, inputs: {}, outputs: { 铜矿石: 2 } },
    { name: '煤炭开采', kind: '采集', building: '采矿机', duration: 6, inputs: {}, outputs: { 煤炭: 2 } },
    { name: '铁板熔炼', kind: '冶炼', building: '熔炼炉', duration: 4, inputs: { 铁矿石: 2 }, outputs: { 铁板: 1 } },
    { name: '铜线拉制', kind: '加工', building: '拉丝机', duration: 3, inputs: { 铜矿石: 1 }, outputs: { 铜线: 2 } },
    { name: '钢锭冶炼', kind: '冶炼', building: '高炉', duration: 6, inputs: { 铁板: 2, 煤炭: 1 }, outputs: { 钢锭: 1 } },
    { name: '齿轮加工', kind: '加工', building: '组装机', duration: 4, inputs: { 铁板: 2 }, outputs: { 齿轮: 1 } },
    { name: '电路板蚀刻', kind: '加工', building: '蚀刻机', duration: 5, inputs: { 铜线: 2, 铁板: 1 }, outputs: { 电路板: 1 } },
    {
      name: '机械组件装配',
      kind: '装配',
      building: '装配中心',
      duration: 8,
      inputs: { 钢锭: 2, 齿轮: 1, 电路板: 1 },
      outputs: { 机械组件: 1 },
    },
  ];
  for (const recipe of recipes) {
    addElement(doc, '配方', recipe.name, {
      配方类型: recipe.kind,
      生产建筑: recipe.building,
      每批耗时: recipe.duration,
      原料: { ...recipe.inputs },
      产物: { ...recipe.outputs },
    });
  }

  return doc;
}

function buildPositionMap(entries: [string, number, number][]): Record<string, { x: number; y: number }> {
  const positions: Record<string, { x: number; y: number }> = {};
  for (const [name, x, y] of entries) positions[name] = { x, y };
  return positions;
}

/** 创建完整示例工程（可直接交给 App 作为「打开示例」）。 */
export function createSampleProject(): ImportedProject {
  const doc = reconcileDoc(createSampleDoc());

  const sheet1Id = uid('s');
  const sheet2Id = uid('s');

  const recipes = ['铁矿开采', '铜矿开采', '煤炭开采', '铁板熔炼', '铜线拉制', '钢锭冶炼', '齿轮加工', '电路板蚀刻', '机械组件装配'];
  const items = ['铁矿石', '铜矿石', '煤炭', '铁板', '铜线', '钢锭', '齿轮', '电路板', '机械组件'];
  const buildings = ['采矿机', '熔炼炉', '拉丝机', '高炉', '组装机', '蚀刻机', '装配中心'];

  const sheet1Positions = {
    配方: buildPositionMap([
      ['铁矿开采', 0, 0],
      ['铜矿开采', 0, 180],
      ['煤炭开采', 0, 360],
      ['铁板熔炼', 360, 0],
      ['铜线拉制', 360, 180],
      ['钢锭冶炼', 720, 0],
      ['齿轮加工', 720, 180],
      ['电路板蚀刻', 720, 360],
      ['机械组件装配', 1080, 180],
    ]),
    物品: buildPositionMap([
      ['铁矿石', 0, 115],
      ['铜矿石', 0, 295],
      ['煤炭', 0, 475],
      ['铁板', 360, 115],
      ['铜线', 360, 295],
      ['钢锭', 720, 115],
      ['齿轮', 720, 295],
      ['电路板', 720, 475],
      ['机械组件', 1080, 295],
    ]),
    // 建筑卡片排成 4 + 3 两行：横向不再拉长整张示例网，
    // 默认「适应全部卡片」可以落在更可读的缩放比例（约 84%）而不是 74%。
    建筑: buildPositionMap(
      buildings.map(
        (name, index) =>
          [name, (index % 4) * 240, 620 + Math.floor(index / 4) * 230] as [string, number, number],
      ),
    ),
    科技: buildPositionMap([
      ['基础冶炼', 360, 480],
      ['精密装配', 1080, 480],
    ]),
  };

  const sheet1: SheetMeta = {
    id: sheet1Id,
    name: '配方图',
    visible: {
      配方: recipes,
      物品: items,
      建筑: buildings,
      科技: ['基础冶炼', '精密装配'],
    },
    positions: sheet1Positions,
    tables: [],
  };

  const recipeType = getType(doc, '配方');
  const sheet2: SheetMeta = {
    id: sheet2Id,
    name: '配方矩阵',
    visible: {},
    positions: {},
    tables: [
      {
        id: uid('t'),
        enumType: '配方',
        columnOrder: recipeType ? recipeType.fields.map((field) => field.name) : [],
        hiddenColumns: [],
        rowOrder: recipes.slice(),
        hiddenRows: [],
        x: 100,
        y: 100,
      },
    ],
  };

  const layout: LayoutState = {
    sheets: [sheet1, sheet2],
    ui: { sidebarOpen: true, activeType: '配方' },
  };
  const snapshot = reconcileEditor({ doc, layout });
  const view: ViewState = {
    activeSheetId: sheet1Id,
    views: {
      [sheet1Id]: { x: 0, y: 0, zoom: 1 },
      [sheet2Id]: { x: 0, y: 0, zoom: 1 },
    },
  };
  return { snapshot, view };
}
