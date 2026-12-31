/**
 * GraphCraft v2 · 通用枚举 JSON 编辑器的数据模型。
 *
 * 核心思想：
 * - 整个文档由若干「枚举类型」组成，每个枚举类型有一组「字段定义」和一组成员（元素）。
 * - 元素属于枚举类型；某个类型在当前标签页是否显示为卡片由 `SheetMeta.hiddenTypes`
 *   决定（属于每页独立的视图状态，不再是枚举类型的内禀属性）。
 * - 元素字段值里保存的是**被引用元素的名称**（同一枚举类型内名称唯一），因此导出的
 *   JSON 对游戏程序友好：`{ "原料": { "铁矿石": 2 } }` 而不是内部 id。
 * - 画布标签页、每张卡片的位置 / 显隐、表格视图等只属于编辑器元数据，导出时放在
 *   最后的 `editor` 字段里，和业务数据分离。
 *
 * 这个文件只放类型与极少数零依赖的键工具；所有业务逻辑在 schema / document /
 * serialize / geometry 等模块中。所有模块与组件都以此文件为唯一契约来源。
 */

/* ── 标量字段配置 ─────────────────────────────────────────── */

export type ScalarType = 'integer' | 'decimal' | 'string' | 'boolean' | 'enum' | 'file' | 'color' | 'vector3';
export type FieldType = ScalarType | 'array' | 'dict';

/**
 * 选择字段（`type: 'enum'`）的选项来源：
 * - `reference`：引用目标枚举类型的元素（参与引用图 / 改名 / 删除保护 / 复制重定向）；
 * - `inline`：字段级内联选项（`options`），不产生引用、不自动创建元素或选项。
 */
export type ChoiceSource = 'reference' | 'inline';

/**
 * 三维向量值：三个有限数字分量。
 * 允许为负 / 小数；各轴范围与步进取自 `Vector3Spec`。
 */
export interface Vector3Value {
  x: number;
  y: number;
  z: number;
}

/**
 * 标量字段值：整数 / 小数 / 文本 / 布尔 / 颜色文本等原始值、选择字段的已选名称数组
 * （多选，`string[]`），或三维向量对象。
 * 数组元素（`ScalarValue[]`）与字典值（`Record<string, ScalarValue>`）同样可以嵌套向量或
 * 多选名称数组。
 */
export type ScalarValue = number | string | boolean | string[] | Vector3Value;
/**
 * 多语言字段值：显示语言代码 → 该语言下的字段值。
 * 文本字段默认多语言；其它字段可通过 `localized` 可选启用。
 */
export interface LocalizedValue {
  [languageCode: string]: FieldValue;
}
/**
 * 顶层字段值：标量、标量数组（array 字段）、键值表（dict 字段）或多语言值。
 */
export type FieldValue = ScalarValue | ScalarValue[] | Record<string, ScalarValue> | LocalizedValue;

/* ── 多语言 ───────────────────────────────────────────────── */

/** 数据语言代码使用 BCP-47 风格字符串，例如 zh-CN / en-US / ja-JP。 */
export type LanguageCode = string;

/**
 * 内联选项的翻译文本：选项键 → 语言代码 → 译文。
 * 仅用于显示标签；存储值、默认值、字典键与分类值永远保持选项键本身。
 */
export type OptionLabelMap = Record<string, Record<LanguageCode, string>>;

export interface LocalizationConfig {
  /** 项目启用的数据语言（有序）；至少包含一种。 */
  languages: LanguageCode[];
  /**
   * 显示语言：软件 UI 与文本字段默认显示的语言。
   * UI 仅内置中 / 日 / 英 / 西班牙四种翻译，其它语言回退到英语。
   */
  displayLanguage: LanguageCode;
  /**
   * 主语言（源语言）：元素键、元素名与所有内部引用值都以该语言的名称存储；
   * 其它语言的元素名称作为显示译文存放在 EnumType.elementLabels 中。
   * 必须存在于 languages 中；与 displayLanguage 相互独立。
   */
  sourceLanguage: LanguageCode;
}

/**
 * 引用箭头的朝向（字段设置里称「箭头朝向」）：
 * - `out`（目标）：持有字段的元素 → 被引用元素（例如配方「产物」→ 物品）；
 * - `in`（自身）：被引用元素 → 持有字段的元素（例如物品 → 配方「原料」）。
 * 它只影响画布上的视觉箭头；引用/环检测始终按「持有者 → 被引用者」的逻辑方向计算。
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
  /** 选项来源：引用目标枚举类型元素，或使用字段级内联选项。 */
  source: ChoiceSource;
  /** 目标枚举类型的名称；`source === 'reference'` 时必填，`inline` 时固定为空串。 */
  enumType: string;
  /** 是否多选：`default` 与字段值随之为 `string[]`；单选为 `string`。 */
  multiple: boolean;
  /** 内联选项（有序、去重、非空）；`source === 'reference'` 时规范化为 `[]`。 */
  options: string[];
  /**
   * 内联选项的翻译文本（仅 `source === 'inline'`）：选项键 → 语言代码 → 译文。
   * 空映射不写出；引用来源不持有该字段。
   */
  optionLabels?: OptionLabelMap;
  /** 允许在输入框中写入新值并自动创建目标元素（仅 reference 生效）。 */
  autoExtend: boolean;
  /** 允许通过该字段形成引用环（仅 reference 生效）。 */
  allowCycle: boolean;
  /** 箭头朝向（仅 reference 生效）：out = 朝向目标，in = 朝向持有者自身。 */
  direction: ReferenceDirection;
  /**
   * 默认值：单选为目标元素名称 / 内联选项，空字符串表示未选择；
   * 多选为有效名称数组（去重保序，可为空数组）。
   */
  default: string | string[];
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

export interface ColorSpec {
  type: 'color';
  /** 默认颜色，规范化为 #rrggbb 或 #rrggbbaa。 */
  default: string;
  /** 参考颜色（调色盘预设）。 */
  swatches: string[];
}

export interface Vector3Spec {
  type: 'vector3';
  /** 各轴允许的取值范围（不填表示不限制）；与 integer / decimal 的上下限同名。 */
  min?: number;
  max?: number;
  /** 坐标输入框每次加减的步进，默认 1；允许小数。 */
  step: number;
  /** 默认向量：三个分量都必须是有限数字；默认零向量。 */
  default: Vector3Value;
}

export type ScalarSpec =
  | IntegerSpec
  | DecimalSpec
  | StringSpec
  | BooleanSpec
  | EnumSpec
  | FileSpec
  | ColorSpec
  | Vector3Spec;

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
      /** 字典键的选项来源；字典键恒为单选，没有 `multiple` 字段。 */
      source: ChoiceSource;
      /** 目标枚举类型名称；inline 时固定为空串。 */
      enumType: string;
      /** 内联选项（有序、去重、非空）；reference 时规范化为 `[]`。 */
      options: string[];
      /** 内联选项的翻译文本（仅 inline）：选项键 → 语言代码 → 译文。 */
      optionLabels?: OptionLabelMap;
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
  /**
   * 是否支持多语言值。
   * - 文本（string）字段恒为 true；
   * - 其它字段类型可在设置里可选开启。
   * 启用后字段值存放为 `LocalizedValue`（语言代码 → 值）。
   */
  localized?: boolean;
}

export type FieldDef = FieldDefBase & FieldSpec;

/* ── 枚举类型与元素 ───────────────────────────────────────── */

export interface LoomElement {
  /** 字段名 → 字段值。只包含当前 schema 中存在的字段。 */
  values: Record<string, FieldValue>;
  /** 元素图标；来源可以是内置图标库或本地文件。 */
  icon?: IconRef;
}

/* ── 图标 / 卡片样式 ─────────────────────────────────────── */

/**
 * 图标引用。
 * - `library`：内置开源图标库（Lucide）中的图标名；
 * - `file`：本地图标文件地址，行为与文件地址字段一致（相对项目文件目录或绝对路径）。
 */
export interface IconRef {
  source: 'library' | 'file';
  /** 图标库图标名，或本地文件路径（统一正斜杠）。 */
  value: string;
}

/** 枚举类型作为卡片显示时的外观设置。 */
export interface CardStyle {
  /** 卡片宽度（px）；不填使用默认 216。 */
  width?: number;
  /** 卡片高度（px）；不填按卡片字段数量自动计算。 */
  height?: number;
  /** 圆角（px），默认 12。 */
  radius?: number;
  /** 卡片主色；不填（或空）为自动：按元素名称哈希调色板取色；填写合法颜色则整个类型统一使用。 */
  color?: string;
}

export interface EnumType {
  /** 枚举类型名称，全文档唯一；作为导出 JSON 的顶层分类键。 */
  name: string;
  /** 内置类型不能删除；内置类型名也不能修改。 */
  builtin: boolean;
  /** 画布卡片上显示的字段名称（有序）；名称本身总是显示。 */
  cardFields: string[];
  /** 字段定义（有序，决定检查器与表格列顺序）。 */
  fields: FieldDef[];
  /** 是否显示在资源库一级菜单（左栏常驻大类）。 */
  primary: boolean;
  /** 枚举类型 / 一级菜单图标。 */
  icon?: IconRef;
  /** 作为画布卡片时的样式。 */
  cardStyle?: CardStyle;
  /**
   * 元素名称的显示译文：元素键（主语言名称）→ 语言代码 → 名称译文。
   * 不含主语言；仅用于显示，不参与元素键 / 引用 / 查找等内部逻辑。
   */
  elementLabels?: OptionLabelMap;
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
  /** 是否在资源库一级菜单中显示；勾选后自动启用「类型」枚举字段。 */
  primary: boolean;
  icon?: IconRef;
  cardStyle?: CardStyle;
  cardFields: string[];
  fields: FieldDef[];
  /**
   * 可选的字段改名提示：设置面板知道每个字段草稿项的原名，
   * 当用户同时改名并调整字段顺序时，仅靠「同位置」推断会丢值，
   * 因此由 UI 把明确的旧名→新名映射交给 core。
   * 不进入导出文件，也不进入文档。
   */
  fieldRenames?: FieldRenameHint[];
  /**
   * 可选的「内联选项改名」提示：设置面板知道草稿里每个内联选项的原名，
   * 改名时由 UI 明确交给 core，core 据此迁移已有元素值（含多选数组 / 多语言 /
   * 字典键 / 覆盖值类型）。不进入导出文件，也不进入文档。
   * - `field`：旧字段名（若字段同时改名，核心按 fieldRenames 映射到新字段）；
   * - `path`：从该字段 FieldDef 起算的路径：`[]` 字段本身（enum 字段）、
   *   `['element']` 数组元素 spec、`['key']` 字典键 enum 分支、`['value']` 字典值 spec、
   *   `['valueByKey', 键名]` 字典按键覆盖值 spec（键名为新字典键名，或旧键名）；
   * - `from` / `to`：旧选项名 → 新选项名。
   */
  optionRenames?: OptionRenameHint[];
}

/** 内联选项改名的明确提示（仅设置面板 → core 的草稿元数据，不进入文档）。 */
export interface OptionRenameHint {
  field: string;
  path: string[];
  from: string;
  to: string;
}

export interface LoomDoc {
  name: string;
  /** 有序；顺序决定导出 JSON 的 types 键顺序和左栏类型顺序。 */
  types: EnumType[];
  /** 多语言设置；旧工程缺省时由 reconcileDoc 补齐。 */
  localization: LocalizationConfig;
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

/** 自由出入点所在卡片的边。 */
export type ArrowSide = 'top' | 'right' | 'bottom' | 'left';

/** 连线一端的自由出入点：卡片局部坐标 + 所在边。 */
export interface AnchorPoint {
  x: number;
  y: number;
  side: ArrowSide;
}

/** 一条引用箭头两端的可选自由出入点。 */
export interface ArrowAnchorPair {
  source?: AnchorPoint;
  target?: AnchorPoint;
}

/** 当前页的连线自由出入点：箭头 id → 两端锚点。 */
export type ArrowAnchors = Record<string, ArrowAnchorPair>;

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
  /** 每个数据列的宽度覆盖（字段名 → px）；不填按字段类型自适应。 */
  columnWidths?: Record<string, number>;
  /** 每个可见行的高度覆盖（元素名 → px）；不填使用默认 32。 */
  rowHeights?: Record<string, number>;
  /** 第一列（元素名）宽度覆盖；不填使用默认 168。 */
  firstColWidth?: number;
  x: number;
  y: number;
}

/** 注释文本框（Markdown 源码，可含内嵌 HTML）。 */
export interface TextBoxState {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Markdown 源码；允许空串（画布占位提示由 UI 决定）。 */
  markdown: string;
  /**
   * 是否锁定宽高比：true = 锁定（调整宽 / 高时按当前比例联动）；缺省 / false = 不锁定。
   * 仅影响 UI 的尺寸调整行为，不改变 w / h 的存储语义。
   */
  lockAspect?: boolean;
}

/** 容器显式成员引用。element 用 type+name；其余用 id。 */
export type ContainerMemberRef =
  | { kind: 'element'; type: string; name: string }
  | { kind: 'table'; id: string }
  | { kind: 'text-box'; id: string }
  | { kind: 'shape'; id: string };

/** 是否为结构合法的容器成员引用（类型合法、标识字符串非空、无多余字段由清洗负责）。 */
export function isContainerMemberRef(value: unknown): value is ContainerMemberRef {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const ref = value as Record<string, unknown>;
  if (ref.kind === 'element') {
    return typeof ref.type === 'string' && ref.type.length > 0 && typeof ref.name === 'string' && ref.name.length > 0;
  }
  if (ref.kind === 'table' || ref.kind === 'text-box' || ref.kind === 'shape') {
    return typeof ref.id === 'string' && ref.id.length > 0;
  }
  return false;
}

/** 成员引用在容器内的唯一 key（去重 / 查找用）。 */
export function containerMemberKey(ref: ContainerMemberRef): string {
  if (ref.kind === 'element') return `element\u0000${ref.type}\u0000${ref.name}`;
  return `${ref.kind}\u0000${ref.id}`;
}

/** 带标题容器；成员关系显式保存在 members 中，由事件驱动更新。 */
export interface ContainerState {
  id: string;
  /** 容器标题；允许空串（空标题不渲染标题栏）。 */
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /**
   * 视图折叠状态：true = 收起（显示标题（过长由 UI 截断）与内容缩略图）；缺省 / false = 展开。
   * 仅影响绘制，不改变 x/y/w/h（数据矩形始终保持展开尺寸，供成员几何判定使用）。
   */
  collapsed?: boolean;
  /**
   * 是否锁定宽高比：true = 锁定（调整宽 / 高时按当前比例联动）；缺省 / false = 不锁定。
   * 仅影响 UI 的尺寸调整行为，不改变 w / h 的存储语义。
   */
  lockAspect?: boolean;
  /**
   * 显式成员。
   * - undefined（字段缺失）：旧文档，加载时按几何迁移为显式成员；
   * - []：显式空成员，不再迁移；
   * - 数组：唯一的成员关系来源。
   */
  members?: ContainerMemberRef[];
}

/** 画布预设形状的种类（左上角坐标 + 宽高 + 填充 / 边框）。 */
export type ShapeKind =
  | 'rectangle'
  | 'rounded-rectangle'
  | 'ellipse'
  | 'diamond'
  | 'triangle'
  | 'hexagon'
  | 'star'
  | 'arrow';

/** 画布上的装饰形状（纯编辑器元数据，不进入业务数据）。 */
export interface ShapeState {
  id: string;
  shape: ShapeKind;
  x: number;
  y: number;
  w: number;
  h: number;
  /** 填充色，合法 CSS 颜色文本（仅 #rgb / #rrggbb / #rrggbbaa）。 */
  fill: string;
  /** 边框色，合法 CSS 颜色文本（仅 #rgb / #rrggbb / #rrggbbaa）。 */
  stroke: string;
  /** 边框粗细（px）；0 = 无边框。 */
  strokeWidth: number;
  /**
   * 自定义 SVG 源码：
   * - `undefined` = 未自定义：画布使用预设模板渲染，右栏显示按 fill/stroke/strokeWidth 生成的预设模板；
   * - 任意 string（含空串 ''）= 自定义源码。'' 表示用户清空了源码：画布回退预设渲染，但右栏
   *   保留空串以便继续编辑（不退回 undefined，避免编辑器被预设模板重置、光标跳到开头）；
   * - 任意非空 string = 用户编辑过的源码文本（渲染前经 sanitizeShapeSvg 净化）。
   * 颜色与粗细以 fill/stroke/strokeWidth 字段为准，并同步到源码根 `<svg>` 的属性上。
   * 数据层只做长度 / 类型清洗，渲染前必须经 sanitizeShapeSvg 净化。
   */
  svg?: string;
  /**
   * 是否锁定宽高比：true = 锁定（调整宽 / 高时按当前比例联动）；缺省 / false = 不锁定。
   * 仅影响 UI 的尺寸调整行为，不改变 w / h 的存储语义。
   */
  lockAspect?: boolean;
}

/** 画布装饰对象的种类：注释文本框 / 容器 / 形状。 */
export type DecorationKind = 'text-box' | 'container' | 'shape';

/** 指向某个注释文本框 / 容器 / 形状的引用（仅用于编辑器内部选中 / 拖拽）。 */
export interface DecorationRef {
  kind: DecorationKind;
  id: string;
}

export type TablePatch = Partial<
  Pick<
    TableState,
    | 'x'
    | 'y'
    | 'columnOrder'
    | 'hiddenColumns'
    | 'rowOrder'
    | 'hiddenRows'
    | 'columnWidths'
    | 'rowHeights'
    | 'firstColWidth'
  >
>;

/** 注释文本框的可更新字段（x/y 有限数字；w/h 会被 clamp；markdown 原样字符串；lockAspect 仅接受 boolean）。 */
export type TextBoxPatch = Partial<
  Pick<TextBoxState, 'x' | 'y' | 'w' | 'h' | 'markdown' | 'lockAspect'>
>;
/** 容器的可更新字段（title 会被规整并截断；w/h 会被 clamp；collapsed / lockAspect 仅接受 boolean）。 */
export type ContainerPatch = Partial<
  Pick<ContainerState, 'x' | 'y' | 'w' | 'h' | 'title' | 'collapsed' | 'lockAspect'>
>;
/**
 * 预设形状的可更新字段（形状种类创建后不变）。
 * svg 为自定义 SVG 源码：任意 string（含 ''）都会被保存为自定义状态，'' 表示用户清空（右栏保留空串继续编辑）。
 * lockAspect 仅接受 boolean（true = 锁定宽高比，false = 解除锁定）。
 */
export type ShapePatch = Partial<
  Pick<ShapeState, 'x' | 'y' | 'w' | 'h' | 'fill' | 'stroke' | 'strokeWidth' | 'svg' | 'lockAspect'>
>;

/** 一个标签页（工作表）里与业务数据无关的视图状态。 */
export interface SheetMeta {
  id: string;
  name: string;
  /**
   * 本页隐藏的枚举类型名（有序、去重）。不在列表中的类型在本页显示为卡片；
   * 只隐藏卡片，不删除元素级 `visible` / `positions` / 表格，切换回显示即可恢复。
   */
  hiddenTypes: string[];
  /** 类型名 → 该页显示的元素名称列表（含式；不存在即隐藏）。 */
  visible: Record<string, string[]>;
  /** 类型名 → 元素名称 → 该页位置。隐藏元素也保留位置。 */
  positions: Record<string, Record<string, Point>>;
  /** 该页上的表格视图。 */
  tables: TableState[];
  /**
   * 该页上的注释文本框（有序）。属于编辑器元数据，不进入业务数据；
   * 旧工程 / 旧存档缺省时由 reconcileEditor 补齐为 []。
   */
  textBoxes: TextBoxState[];
  /**
   * 该页上的容器（有序）。容器成员关系显式保存在各容器的 members 中（事件驱动更新）；
   * 旧工程 / 旧存档缺省时由 reconcileEditor 补齐为 []。
   */
  containers: ContainerState[];
  /**
   * 该页上的装饰形状（有序）。属于编辑器元数据，不进入业务数据；
   * 旧工程 / 旧存档缺省时由 reconcileEditor 补齐为 []。
   */
  shapes: ShapeState[];
  /** 连线自由出入点：箭头 id → 两端锚点；缺省 / 空对象不写入导出文件。 */
  arrowAnchors?: ArrowAnchors;
}

/** 该枚举类型在当前标签页是否显示为卡片（每页独立，缺省显示）。 */
export function isTypeVisibleOnSheet(sheet: SheetMeta, typeName: string): boolean {
  const hidden = sheet.hiddenTypes;
  return !Array.isArray(hidden) || !hidden.includes(typeName);
}

/** 元素自身在当前标签页的显隐（不含类型级显隐）。 */
export function isElementVisibleOnSheet(sheet: SheetMeta, ref: ElementRef): boolean {
  const names = sheet.visible[ref.type];
  return Array.isArray(names) && names.includes(ref.name);
}

/** 元素当前是否实际显示在本页：类型在本页显示，且元素自身可见。 */
export function isVisibleOnSheet(sheet: SheetMeta, ref: ElementRef): boolean {
  return isTypeVisibleOnSheet(sheet, ref.type) && isElementVisibleOnSheet(sheet, ref);
}

export interface UIState {
  /** 右侧元素列表（Sidebar）是否打开。 */
  sidebarOpen: boolean;
  /**
   * 左侧分类栏（Rail）是否展开为当前类型的分类列表。
   * 可与 sidebarOpen 解耦：点已选中的小类收起 Sidebar 时 railOpen 保持 true，
   * 只露出窄分类栏而不退回常驻大类按钮；打开 Sidebar 时两者均为 true。
   */
  railOpen: boolean;
  /** 当前左栏关联的类型（资源库大类或选择类型）；null 表示尚未选中类型。 */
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

/**
 * 右键拖拽落到卡片虚影后的快速创建结果。
 * `created` 是新卡片的引用；有多个同级引用写入时通过 `pendingWrites`
 * 交给画布弹出引用选择菜单，尚未落笔。
 */
export interface GhostCreateResult {
  ok: boolean;
  error?: string;
  created?: ElementRef;
  pendingWrites?: ReferenceWrite[];
}

/* ── 编辑操作返回值 ───────────────────────────────────────── */

/** 一次结构变更的结果；state 总是返回新的不可变快照。 */
export interface MutationResult {
  state: EditorSnapshot;
  /** 由自动扩展顺带创建的元素（App 负责决定是否放到当前画布上）。 */
  created?: ElementRef[];
  /** 本次操作实际改名的元素（用于 App 同步不可撤销的选择状态）。 */
  renamed?: Array<{ type: string; from: string; to: string }>;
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
