/**
 * 配方织机 v2 · 通用枚举 JSON 编辑器的数据模型。
 *
 * 核心思想：
 * - 整个文档由若干「枚举类型」组成，每个枚举类型有一组「字段定义」和一组成员（元素）。
 * - 元素属于枚举类型；只有 `card === true` 的枚举类型的元素才能作为卡片出现在画布上。
 * - 元素字段值里保存的是**被引用元素的名称**（同一枚举类型内名称唯一），因此导出的
 *   JSON 对游戏程序友好：`{ "原料": { "铁矿石": 2 } }` 而不是内部 id。
 * - 画布标签页、每张卡片的位置 / 显隐、表格视图等只属于编辑器元数据，导出时放在
 *   最后的 `editor` 字段里，和业务数据分离。
 *
 * 这个文件只放类型与极少数零依赖的键工具；所有业务逻辑在 schema / document /
 * serialize / geometry 等模块中。所有模块与组件都以此文件为唯一契约来源。
 */

/* ── 标量字段配置 ─────────────────────────────────────────── */

export type ScalarType = 'integer' | 'decimal' | 'string' | 'boolean' | 'enum' | 'file';
export type FieldType = ScalarType | 'array' | 'dict';

export type ScalarValue = number | string | boolean;
/** 顶层字段值：标量、标量数组（array 字段）或键值表（dict 字段）。 */
export type FieldValue = ScalarValue | ScalarValue[] | Record<string, ScalarValue>;

/**
 * 引用在画布上的箭头方向：
 * - `out`：持有字段的元素 → 被引用元素（例如配方「产物」→ 物品）；
 * - `in`：被引用元素 → 持有字段的元素（例如物品 → 配方「原料」）。
 * 它只影响箭头朝向；引用/环检测始终按「持有者 → 被引用者」的逻辑方向计算。
 */
export type ReferenceDirection = 'out' | 'in';

export interface IntegerSpec {
  type: 'integer';
  /** 不填表示不限制。 */
  min?: number;
  max?: number;
  /** 步进器每次加减的数量，默认 1。 */
  step: number;
  default: number;
}

export interface DecimalSpec {
  type: 'decimal';
  /** 字段允许的取值范围（不填表示不限制）。 */
  min?: number;
  max?: number;
  default: number;
  /** 滑动条左端值 / 右端值；默认 0 / 1。超出此范围时滑动条饱和，可用数字输入精确修改。 */
  sliderLeft: number;
  sliderRight: number;
  /** 刻度位置，必须严格位于 (sliderLeft, sliderRight) 之间。 */
  ticks: number[];
  /** 拖动时自动吸附到最近的刻度。 */
  snapToTicks: boolean;
}

export interface StringSpec {
  type: 'string';
  /** false = 短文本（单行输入框），true = 长文本（多行文本域）。 */
  multiline: boolean;
  /** 不填表示不限制字数。 */
  maxLength?: number;
  default: string;
}

export interface BooleanSpec {
  type: 'boolean';
  default: boolean;
}

export interface EnumSpec {
  type: 'enum';
  /** 目标枚举类型的名称。 */
  enumType: string;
  /** 允许在输入框中写入新值并自动创建目标元素。 */
  autoExtend: boolean;
  /** 允许通过该字段形成引用环。 */
  allowCycle: boolean;
  direction: ReferenceDirection;
  /** 默认值：目标元素名称，空字符串表示未选择。 */
  default: string;
}

export interface FileSpec {
  type: 'file';
  /** `project` = 相对于配置文件所在目录；`custom` = 相对于 rootPath。 */
  rootMode: 'project' | 'custom';
  /** 自定义根目录的绝对路径（正斜杠）；rootMode === 'custom' 时必填。 */
  rootPath: string;
  /** 允许的文件扩展名，如 ['.png', '.json']；空数组表示不限类型。 */
  allowedExtensions: string[];
  /** 默认值：相对路径（正斜杠分隔），或绝对路径。 */
  default: string;
}

export type ScalarSpec = IntegerSpec | DecimalSpec | StringSpec | BooleanSpec | EnumSpec | FileSpec;

export interface ArraySpec {
  type: 'array';
  /** 数组元素只能是标量，不能嵌套数组 / 字典。 */
  element: ScalarSpec;
  default: ScalarValue[];
}

export type DictKeySpec =
  | { kind: 'string' }
  | {
      kind: 'enum';
      enumType: string;
      autoExtend: boolean;
      allowCycle: boolean;
      direction: ReferenceDirection;
    };

export interface DictSpec {
  type: 'dict';
  /** 字典的键只能是字符串或枚举（像配方的原料字典 / 产物字典）。 */
  key: DictKeySpec;
  /** 默认的值类型（标量，不能嵌套数组 / 字典）。 */
  value: ScalarSpec;
  /**
   * 键为枚举时，可给目标枚举的每个元素单独覆盖值类型。
   * 对象键是目标枚举的元素名称；没出现的键使用 `value`。
   */
  valueByKey: Record<string, ScalarSpec>;
  default: Record<string, ScalarValue>;
}

/** 字段的“类型配置”，不含字段名；设置界面用它做草稿。 */
export type FieldSpec = ScalarSpec | ArraySpec | DictSpec;

export interface FieldDefBase {
  /** 字段显示名，同一枚举类型内唯一。 */
  name: string;
  /**
   * true = 内置必需字段：不能改名 / 删除 / 改变类型种类；
   * 其类型配置（范围、默认值、自动扩展等）仍可调整。
   */
  required?: boolean;
}

export type FieldDef = FieldDefBase & FieldSpec;

/* ── 枚举类型与元素 ───────────────────────────────────────── */

export interface LoomElement {
  /** 字段名 → 字段值。只包含当前 schema 中存在的字段。 */
  values: Record<string, FieldValue>;
}

export interface EnumType {
  /** 枚举类型名称，全文档唯一；作为导出 JSON 的顶层分类键。 */
  name: string;
  /** 内置类型不能删除；内置类型名也不能修改。 */
  builtin: boolean;
  /** 是否允许该枚举类型的元素作为卡片显示在画布上。 */
  card: boolean;
  /** 画布卡片上显示的字段名称（有序）；名称本身总是显示。 */
  cardFields: string[];
  /** 字段定义（有序，决定检查器与表格列顺序）。 */
  fields: FieldDef[];
  /**
   * 元素名称 → 元素。
   * 注意：对象键的枚举顺序不可靠（纯数字名称会被提前），遍历元素一律用 `elementOrder`。
   */
  elements: Record<string, LoomElement>;
  /**
   * 元素名称的稳定顺序：有序、唯一、只包含 `elements` 中实际存在的名字。
   * 左栏 / 表格行 / 导出 JSON 的 types 与 editor.order 都以此为准，
   * 避免「1 / 2 / 100」这类纯数字名称被 JS 对象键枚举顺序重排。
   */
  elementOrder: string[];
}

/** 设置界面编辑枚举类型时使用的结构（不包含元素数据）。 */
export interface FieldRenameHint {
  /** 编辑前的字段名。 */
  from: string;
  /** 编辑后的字段名。 */
  to: string;
}

export interface EnumTypeMeta {
  name: string;
  card: boolean;
  cardFields: string[];
  fields: FieldDef[];
  /**
   * 可选的字段改名提示：设置弹窗知道每个字段草稿项的原名，
   * 当用户同时改名并调整字段顺序时，仅靠「同位置」推断会丢值，
   * 因此由 UI 把明确的旧名→新名映射交给 core。
   * 不进入导出文件，也不进入文档。
   */
  fieldRenames?: FieldRenameHint[];
}

export interface LoomDoc {
  name: string;
  /** 有序；顺序决定导出 JSON 的 types 键顺序和左栏类型顺序。 */
  types: EnumType[];
}

/* ── 画布 / 标签页 / 编辑器元数据 ─────────────────────────── */

export interface Point {
  x: number;
  y: number;
}

export interface Rect extends Point {
  w: number;
  h: number;
}

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

/** 指向某个枚举类型下某个元素的引用。 */
export interface ElementRef {
  type: string;
  name: string;
}

/**
 * 画布上的一张表格：是一个**视图**，不复制元素数据。
 * 单元格编辑直接修改对应元素字段；行列顺序 / 显隐属于编辑器元数据。
 */
export interface TableState {
  id: string;
  /** 表格展示的枚举类型名称。 */
  enumType: string;
  /** 全部字段名称的顺序（包含已隐藏的列）。 */
  columnOrder: string[];
  hiddenColumns: string[];
  /** 全部元素名称的顺序（包含已隐藏的行）。 */
  rowOrder: string[];
  hiddenRows: string[];
  x: number;
  y: number;
}

export type TablePatch = Partial<
  Pick<TableState, 'x' | 'y' | 'columnOrder' | 'hiddenColumns' | 'rowOrder' | 'hiddenRows'>
>;

/** 一个标签页（工作表）里与业务数据无关的视图状态。 */
export interface SheetMeta {
  id: string;
  name: string;
  /** 类型名 → 该页显示的元素名称列表（含式；不存在即隐藏）。 */
  visible: Record<string, string[]>;
  /** 类型名 → 元素名称 → 该页位置。隐藏元素也保留位置。 */
  positions: Record<string, Record<string, Point>>;
  /** 该页上的表格视图。 */
  tables: TableState[];
}

export interface UIState {
  sidebarOpen: boolean;
  /** 左栏当前打开的枚举类型名称；null 表示左栏收起。 */
  activeType: string | null;
}

export interface LayoutState {
  sheets: SheetMeta[];
  ui: UIState;
}

/** 所有可撤销内容：业务文档 + 编辑器布局 / 标签页 / 表格。 */
export interface EditorSnapshot {
  doc: LoomDoc;
  layout: LayoutState;
}

/** 不可撤销的视图状态：当前标签页与各页视野。 */
export interface ViewState {
  activeSheetId: string;
  views: Record<string, Viewport>;
}

/** 导入 / 新建得到的完整工程。 */
export interface ImportedProject {
  snapshot: EditorSnapshot;
  view: ViewState;
}

/* ── 引用关系 ─────────────────────────────────────────────── */

export type ReferenceKind = 'enum' | 'dict-key' | 'dict-value' | 'array-element';

/**
 * 画布上真正要画的箭头。
 * `from` / `to` 已经按 direction 换算成视觉方向（from 是箭头起点，to 是箭头终点）。
 */
export interface ReferenceArrow {
  id: string;
  from: ElementRef;
  to: ElementRef;
  /** 产生这条引用的字段名。 */
  field: string;
  kind: ReferenceKind;
  direction: ReferenceDirection;
  /** 箭头附近可选的小标签，例如字典键为数值时的「×2」。 */
  label: string;
}

/** 同一对元素之间存在多条引用时，箭头有歧义，不绘制，只记录数量。 */
export interface AmbiguousPair {
  from: ElementRef;
  to: ElementRef;
  count: number;
}

export interface ReferenceGraph {
  arrows: ReferenceArrow[];
  ambiguous: AmbiguousPair[];
}

/**
 * 右键拖拽可以落笔的一次「引用写入」。
 * `holder` 是持有字段的元素，`referenced` 是被引用的元素；
 * 应用后 holder 的 `field` 里会写入 referenced 的名称。
 */
export interface ReferenceWrite {
  id: string;
  holder: ElementRef;
  referenced: ElementRef;
  field: string;
  kind: 'enum' | 'dict-key' | 'array-element';
  /** dict-key 时，写入的字典键即 referenced.name。 */
  key?: string;
  direction: ReferenceDirection;
  /**
   * 视觉箭头是否和拖拽方向一致（从拖拽起点指向拖拽终点）。
   * 有 preferred 候选时优先自动应用。
   */
  preferred: boolean;
}

/* ── 编辑操作返回值 ───────────────────────────────────────── */

/** 一次结构变更的结果；state 总是返回新的不可变快照。 */
export interface MutationResult {
  state: EditorSnapshot;
  /** 由自动扩展顺带创建的元素（App 负责决定是否放到当前画布上）。 */
  created?: ElementRef[];
}

/** UI 回调统一返回这个：ok=false 时 error 是给用户看的中文原因。 */
export interface CommitResult {
  ok: boolean;
  error?: string;
}

export interface ElementPositionUpdate {
  type: string;
  name: string;
  x: number;
  y: number;
}

/* ── 键工具 ───────────────────────────────────────────────── */

/** ElementRef 在 Set / Record 中的键；用 NUL 避免和名字里的冒号冲突。 */
export const ELEMENT_KEY_SEPARATOR = '\u0000';

export function elementRefKey(ref: ElementRef): string {
  return `${ref.type}${ELEMENT_KEY_SEPARATOR}${ref.name}`;
}

export function elementRefFromKey(key: string): ElementRef | null {
  const at = key.indexOf(ELEMENT_KEY_SEPARATOR);
  if (at < 0) return null;
  return { type: key.slice(0, at), name: key.slice(at + 1) };
}

export function sameElementRef(a: ElementRef | null | undefined, b: ElementRef | null | undefined): boolean {
  return Boolean(a && b && a.type === b.type && a.name === b.name);
}

/** 业务 / 用户数据错误；UI 捕获后直接展示 message。 */
export class LoomError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LoomError';
  }
}
