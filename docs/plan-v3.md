# GraphCraft v3 · 功能扩展实现契约

> 本文件是 v2 之后 8 项需求的实现基线。所有模块以 `src/loom/types.ts` 为唯一类型契约；
> 本文档补充「数据格式 / 函数接口 / 交互约定 / 文件所有权」。

## 0. 需求映射

| # | 需求 | 主要落点 |
| --- | --- | --- |
| 1 | 改名为 GraphCraft | 已完成；残留旧名逐步清理 |
| 2 | 多语言（UI + 字段值） | `types.ts`、`schema.ts`、`i18n/`、`Inspector`、语言设置弹窗 |
| 3 | Word 风格表格 | `TableCard`、`TableCardProps`、`geometry.ts`、`TableSettingsPopover` |
| 4 | 颜色字段 | `types.ts ColorSpec`、`color.ts`、`ColorField`、设置表单、表格 |
| 5 | 卡片样式 | `EnumType.cardStyle`、`geometry.cardSize`、`ElementCard`、设置弹窗 |
| 6 | 图标 | `IconRef`、`icons/lucide.ts`、`IconPicker`、类型/元素图标 |
| 7 | 新增字段同步已有元素 | `document.updateEnumType`（已有逻辑，补齐新字段默认值/多语言） |
| 8 | 资源库动态大类 | `EnumType.primary`、`resource.ts`、`Rail`、设置弹窗 |

## 1. 数据模型增量（types.ts）

```ts
LocalizationConfig { languages: string[]; displayLanguage: string }
LoomDoc { name; types; localization }
ColorSpec { type: 'color'; default: string; swatches: string[] }
FieldDefBase.localized?: boolean      // 文本恒为 true；其它类型可选
IconRef { source: 'library' | 'file'; value: string }
CardStyle { width?; height?; radius?; color? }
EnumType { primary: boolean; icon?; cardStyle?; ... }
LoomElement { values; icon?: IconRef }
TableState { columnWidths?: Record<string, number>; rowHeights?: Record<string, number>; firstColWidth?: number }
EnumTypeMeta { primary; icon?; cardStyle?; ... }
```

### 多语言值格式

- 文本（string）字段与 `localized === true` 的字段，值保存为
  `LocalizedValue = { [languageCode]: FieldValue }`，例如：
  ```json
  { "名称": { "zh-CN": "铁矿石", "en-US": "Iron Ore" } }
  ```
- 非多语言字段维持原格式（标量 / 数组 / 字典）。
- 旧工程中的纯文本值在读取时自动迁移为 `{ [displayLanguage]: 原值 }`。
- 显示时回退顺序：当前显示语言 → 第一个配置语言 → 任意已有语言 → 默认值。
- `language` 相关核心函数（schema.ts）：
  - `isLocalizedField(field): boolean`
  - `localizedValueFor(field, raw, doc, language?): FieldValue`
  - `withLocalizedValue(field, raw, doc, language, value): LocalizedValue`
  - `normalizeLocalization(raw): LocalizationConfig`；`DEFAULT_LOCALIZATION`
  - `formatFieldValue(field, value, doc, language?)`（第 4 个参数可选，缺省 display language）

### 颜色格式

- 规范字符串：不透明 `#rrggbb`，带透明度 `#rrggbbaa`。
- `src/loom/color.ts` 提供 parse / format / normalize / RGBA↔HSVA 转换。

### 图标格式

- `{ source: 'library', value: 'pickaxe' }`：内置 Lucide 精选库（360 个，ISC 许可）。
- `{ source: 'file', value: 'assets/icons/iron.png' }`：行为等同文件地址字段。
- 展示统一用 `src/loom/components/IconChoice.tsx` 的 `<IconDisplay>`，选择用 `<IconPicker>`。

### 资源库大类（primary）

- `EnumType.primary === true` 的类型出现在左栏一级菜单（`.library-rail`）。
- 内置 `物品 / 配方 / 建筑` 默认 primary；自定义类型可在设置里勾选「在一级菜单中显示」。
- 勾选自定义类型时，自动创建：
  - 枚举类型 `<类型名>类型`（非卡片、非 primary）；
  - 字段 `类型`（enum → `<类型名>类型`，autoExtend=true，allowCycle=true，direction='out'）。
- 小类 = 分类枚举的元素；大类的小类字段：
  - 内置：物品类型 / 配方类型 / 建筑类型（保持现状）；
  - 自定义 primary：字段 `类型`。
- `resource.ts` 的 `isResourceBigType(doc, typeName)` / `resourceClassifierFor(doc, typeName)`
  改为按 doc 动态判断（不再写死三类）。

## 2. 表格交互契约（TableCard）

- 列头 `[data-testid="table-col-header"]` 上：
  - hover 才显示 `.loom-table-icon-btn`（打开该列字段所在类型的设置面板，定位到该字段）、
    眼睛按钮、排序按钮（integer / decimal）。
  - 排序按钮：第一次正序，第二次倒序；重排 `rowOrder` 中可见行的槽位，隐藏行保持原位。
- 行头 / 表头按钮默认 `opacity: 0`，仅在 hover / focus-within 时显示。
- 行高列宽拖拽：
  - 列线 hover：`col-resize` 光标；横向拖动>阈值后更新列宽；松手一次提交。
  - 行线 hover：`row-resize` 光标；纵向拖动更新行高；松手一次提交。
  - 尺寸保存在 `TableState.columnWidths / rowHeights / firstColWidth`；
    geometry 的 `tableSize`、`tableColumnWidths`、`tableRowHeights` 必须与 CSS/内联 style 一致。
- 带圈加号：
  - 竖线顶部显示 `+`；hover 显示浮层：隐藏的列列表 + 「新建字段」。
  - 横线左侧显示 `+`；hover 显示浮层：隐藏的行列表 + 「新增元素」。
  - 选择隐藏项 → 取消隐藏并插入到该线所在位置；新建 → 打开设置/新增元素流程。
- 新增回调 props：
  ```ts
  onOpenFieldSettings(typeName: string, fieldName?: string): void;
  onOpenTypeSettings(typeName: string): void;
  onCreateTableRow(insertIndex: number): void;
  ```

## 3. UI 国际化

- 显示语言 = `doc.localization.displayLanguage`；UI 语言由 `resolveUiLocale()` 决定：
  `zh* → 简中 / ja* → 日语 / en* → 英语 / es* → 西语 / 其它 → 英语`。
- 组件用 `const t = useT();`，以中文原文为 key：`t('打开')`、`t('已复制 {count} 张卡片', { count })`。
- 翻译表：`src/loom/i18n/locales/{en,ja,es}.ts`；漏译回退中文。
- 语言设置弹窗（App 渲染）：管理数据语言、显示语言。

## 4. 检查器多语言

- `InspectorProps` 增加：
  ```ts
  language?: string;                 // 当前编辑语言，缺省 displayLanguage
  reference?: boolean;               // true = 只读对照栏
  onLanguageChange?(language: string): void;
  onSetElementIcon?(icon: IconRef | null): void;
  onOpenIconPicker?(): void;         // 或内部用 IconPicker 直接回调
  ```
- 顶部语言选择器列出全部数据语言；选择非显示语言时，App 渲染两个并列
  `.inspector-panel`：左侧显示语言（只读 / 对照），右侧所选编辑语言。
- 字段控件只读写当前语言的值：用 `localizedValueFor` / `withLocalizedValue` 包裹。
  文本字段始终多语言；其它字段仅 `localized === true` 时多语言。
- 颜色字段控件：HSV 面板 + H/S/V/R/G/B/A 数字输入 + 16 进制输入 + 参考色。

## 5. 左栏设置面板（EnumSettingsPanel）

- 面板直接占用左栏，不再弹独立窗口；默认「字段」页签，类型名在标题行就地编辑。
- 「类型」页签集中放卡片开关、资源库大类、图标、卡片显示字段、卡片样式与删除入口；表格列头入口会直接打开并展开对应字段。
- 面板只保留必要文案，开关类控件不再重复解释其含义。
- 新增：
  - `primary` 开关（「在一级菜单中显示」），自定义类型勾选后自动出现 `类型` 字段；
  - 图标选择（类型图标，IconPicker）；
  - 卡片样式（宽 / 高 / 圆角 / 颜色，仅 card=true 时显示）；
  - 字段级「支持多语言」开关（文本字段强制开启并禁用开关）；
  - color 字段配置（默认颜色 + 参考颜色列表）；
  - 字段类型选项新增 color；
  - 打开时可定位并展开指定字段（`initialFieldName`）。
- `EnumTypeMeta` 在保存时带 `primary/icon/cardStyle`。

## 6. 文件所有权（本阶段）

| 归属 | 文件 |
| --- | --- |
| lead | `types.ts`、`color.ts`、`i18n/**`、`icons/**`、`IconChoice.tsx`/`icon-picker.css`、`App.tsx`、`TopBar.tsx`、`LanguageSettingsDialog.tsx`、`HelpDialog.tsx`、`BottomBar.tsx`、`EmptyState.tsx`、`README.md`、最终集成 |
| core-data | `schema.ts`、`document.ts`、`serialize.ts`、`sample.ts`、`storage.ts` |
| library | `resource.ts`、`Rail.tsx`、`Sidebar.tsx`、`nav.css` |
| settings-ui | `EnumSettingsPanel.tsx`、`field-settings/**`、`enum-settings.css` |
| inspector-ui | `components/Inspector.tsx`、`components/fields/**`、`inspector.css` |
| table-ui | `TableCard.tsx`、`TableScalarCell.tsx`、`TableDictCell.tsx`、`TableSettingsPopover.tsx`、`table.css`、`geometry.ts`、`png.ts` |

接口如需变更，先在本文件记录，再由 lead 协调。

## 7. 名称规则（v3 修订）

- **枚举类型名、字段名、元素名、字典键名必须是字符串**；禁止的是「数字值」（整数 / 小数类型），
  而不是数字模样的字符串。`"100"`、`"1.5"`、`"1e3"` 这类字符串名称完全允许并保持顺序。
- 字典键可以是普通字符串，也可以是枚举键（引用其他枚举元素）。
- `elementOrder` / `editor.order` 继续用于保持元素顺序（包括纯数字模样的元素名）。
- 导入解析层严格校验名称位置：`schema.fields[].name`、`cardFields`、`editor.order` 名称数组、
  标签页 `visible` / 表格行列顺序里的数字值会以明确错误拒绝；JSON 对象键天生为字符串。
