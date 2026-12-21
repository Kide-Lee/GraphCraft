# GraphCraft v2 · 开发计划与实现契约

> 本文是这次「大规模重构」的唯一设计基线。所有智能体先读本文件，再读 `src/loom/types.ts`。
> 文件所有权见第 9 节；**不要修改别人负责的文件**。接口若需要变更，先在结果里说明，由 lead 统一改契约。

## 0. 一句话目标

把「配方、物品、建筑」三张硬编码表，重构成一个**模式驱动的通用枚举 JSON 编辑器**：
枚举类型 → 元素 → 自定义字段（8 种类型）→ 画布卡片 / 引用箭头 / 表格视图；
导出的 JSON 业务数据在前、编辑器元数据（标签页、位置、显隐、表格视图、字段配置）集中在最后的
`editor` 字段里，对游戏程序友好。

**不考虑向前兼容**：本地存储用新键 `recipe-loom:project:v2`，旧 `v1` 文件不读取（打开时给出友好错误）。

---

## 1. 术语

| 术语 | 说明 |
| --- | --- |
| 枚举类型 / 分类 | `EnumType`。一组元素的集合，有自己的字段 schema。如「物品」「配方」「建筑」「物品类型」。 |
| 元素 | `LoomElement`。枚举类型的一员，有全类型内唯一的 `name` 和字段值。可作为画布卡片（若类型 card=true）。 |
| 字段 | `FieldDef`。枚举类型上的自定义字段，8 种类型：整数 / 小数 / 字符串 / 布尔 / 枚举 / 文件地址 / 数组 / 字典。 |
| 卡片 | 画布上某个 card=true 类型元素的视图；位置、显隐属于编辑器元数据。 |
| 表格 | 画布上的视图对象：列为字段、行为元素；编辑单元格会写回元素数据。 |
| 引用 | 枚举字段值 / 字典枚举键 / 数组中的枚举值指向另一个元素。产生箭头与右键拖拽语义。 |

---

## 2. 内置枚举类型与默认字段（`schema.ts` 固化）

内置类型 `builtin=true`：**不能删除、不能改名**；内置字段 `required=true`：**不能改名 / 删除 / 改变类型种类**，
但类型配置（范围、滑动条、默认值、autoExtend、allowCycle、值类型等）可调。用户可在其后面追加自定义字段。

类型顺序（新建空白文档）：`物品`、`配方`、`建筑`、`物品类型`、`配方类型`、`建筑类型`。

| 类型 | card | 默认 cardFields | 字段 |
| --- | --- | --- | --- |
| 物品 | true | `['物品类型']` | `物品类型`: enum→`物品类型`, autoExtend=true, allowCycle=true, direction='out', default='' |
| 配方 | true | `['配方类型','生产建筑','每批耗时']` | 见下 |
| 建筑 | true | `['建筑类型']` | `建筑类型`: enum→`建筑类型`, autoExtend=true, allowCycle=true, direction='out', default='' |
| 物品类型 | false | `[]` | 无 |
| 配方类型 | false | `[]` | 无 |
| 建筑类型 | false | `[]` | 无 |

`配方` 字段（顺序即检查器/表格列顺序）：

1. `配方类型`：enum→`配方类型`，autoExtend=true，allowCycle=true，direction='out'，default=''
2. `生产建筑`：enum→`建筑`，autoExtend=true，allowCycle=true，direction='out'，default=''
3. `每批耗时`：decimal，min=0.1，max=100000，default=4，sliderLeft=0，sliderRight=120，
   ticks=`[1,2,5,10,15,30,60]`（必须严格在左右值之间），snapToTicks=true
4. `原料`：dict，key={kind:'enum', enumType:'物品', autoExtend:true, allowCycle:true, direction:'in'}，
   value=integer（min=0, max=999999, step=1, default=1），valueByKey={}，default={}
5. `产物`：dict，key={kind:'enum', enumType:'物品', autoExtend:true, allowCycle:true, direction:'out'}，
   value 同 `原料`，valueByKey={}，default={}

> `原料` 的 direction='in' → 箭头「物品 → 配方」；`产物` direction='out' → 「配方 → 物品」。
> 这样画布上的配方网络视觉方向和旧版一致。逻辑引用方向始终是「持有者 → 被引用者」。

`每批耗时` 用 decimal 而不是 integer，是为了演示滑动条 + 刻度 + 吸附；卡片上格式化为数字。

**新建用户枚举类型默认**：`builtin=false`，`card=false`，`cardFields=[]`，`fields=[]`，`elements={}`；名字默认
`新枚举 N`（N 递增到不重名），创建后立刻在设置弹窗里可改。

---

## 3. 数据模型（`src/loom/types.ts`，已冻结）

完整定义以 `types.ts` 为准，这里只重申关键点：

```ts
LoomDoc { name, types: EnumType[] }
EnumType { name, builtin, card, cardFields, fields: FieldDef[], elements: Record<name, {values}>, elementOrder: string[] }
FieldDef = { name, required? } & FieldSpec
FieldSpec = IntegerSpec | DecimalSpec | StringSpec | BooleanSpec | EnumSpec | FileSpec | ArraySpec | DictSpec
```

字段值：

- integer / decimal → number；string / file / enum → string（enum 存目标元素**名称**，'' = 未选择）
- boolean → boolean；array → ScalarValue[]；dict → `Record<string, ScalarValue>`
- 数组/字典内部**不能嵌套**数组/字典；字典值按 `key` 取有效 spec：`valueByKey[key] ?? value`（仅枚举键时）。
- `elementOrder` 显式保存该类型元素的稳定顺序（去重、只含现存元素）；不能用 `Object.keys(elements)`
  替代，因为纯数字元素名会被 JS 对象键枚举规则提前。读取统一走 `orderedElementNames(type)`。
  （v3 起枚举类型名、字段名、元素名、字典键名都必须是字符串；数字模样的字符串仍允许。）

编辑器状态：

```ts
EditorSnapshot { doc, layout: { sheets: SheetMeta[], ui: {sidebarOpen, activeType} } }  // 可撤销
ViewState { activeSheetId, views: Record<sheetId, Viewport> }                          // 不进入撤销
SheetMeta { id, name, visible: Record<type, string[]>, positions: Record<type, Record<name, {x,y}>>, tables: TableState[] }
TableState { id, enumType, columnOrder, hiddenColumns, rowOrder, hiddenRows, x, y }
```

**身分规则**：枚举类型名全文档唯一；字段名类型内唯一；元素名类型内唯一。引用全部用名称，不用内部 id。
因此重命名类型/字段/元素时，`document.ts` 必须同步迁移所有引用、表格行列、画布显隐/位置。

---

## 4. 导出 JSON 格式（`serialize.ts`）

键顺序**必须**是：`name` → `types` → `editor`（游戏需要的数据在前，编辑器元数据最后）。

```json
{
  "name": "精密装配 · 示例",
  "types": {
    "物品": {
      "铁矿石": { "物品类型": "矿物" },
      "铁板": { "物品类型": "金属" }
    },
    "配方": {
      "铁矿开采": {
        "配方类型": "采集",
        "生产建筑": "采矿机",
        "每批耗时": 4,
        "原料": {},
        "产物": { "铁矿石": 2 }
      }
    },
    "建筑": { "采矿机": { "建筑类型": "采集设施" } },
    "物品类型": { "矿物": {}, "金属": {} },
    "配方类型": { "采集": {} },
    "建筑类型": { "采集设施": {} },
    "科技": { "基础冶炼": { "等级": 1, "说明": "" } }
  },
  "editor": {
    "format": "recipe-loom",
    "version": 2,
    "schema": {
      "物品": {
        "builtin": true,
        "card": true,
        "cardFields": ["物品类型"],
        "fields": [
          { "name": "物品类型", "type": "enum", "enumType": "物品类型", "autoExtend": true,
            "allowCycle": true, "direction": "out", "default": "" }
        ]
      }
    },
    "order": {
      "types": ["物品", "配方", "建筑", "物品类型", "配方类型", "建筑类型", "科技"],
      "elements": [
        { "type": "物品", "names": ["铁矿石", "铁板"] },
        { "type": "科技", "names": ["基础冶炼"] }
      ]
    },
    "sheets": [
      {
        "id": "s_xxx",
        "name": "画布页 1",
        "viewport": { "x": 0, "y": 0, "zoom": 1 },
        "visible": { "配方": ["铁矿开采"], "物品": ["铁矿石"] },
        "positions": { "配方": { "铁矿开采": { "x": 0, "y": 0 } } },
        "tables": [
          { "id": "t_xxx", "enumType": "配方",
            "columnOrder": ["配方类型","生产建筑","每批耗时","原料","产物"],
            "hiddenColumns": [], "rowOrder": ["铁矿开采"], "hiddenRows": [],
            "x": 500, "y": 100 }
        ]
      }
    ],
    "activeSheetId": "s_xxx",
    "ui": { "sidebarOpen": true, "activeType": "配方" }
  }
}
```

细节：

- `types` 的键顺序 = `doc.types` 顺序；每个元素的字段按 schema 字段顺序写出（包括空字符串 / 0 / false / [] / {}）。
  元素值为 `values` 的规范化结果，不写未知字段。
- `editor.order.types` 与 `editor.order.elements` 显式保存类型与元素的稳定顺序。业务 `types` 对象仍保持
  `name → { 元素名 → {字段值} }` 的游戏友好结构；即使元素名是 `"1"`、`"2"`、`"100"` 这类纯数字字符串，
  重新打开时也按 `editor.order` 恢复原顺序，而不是按 JS 对象键枚举顺序被提前。
  **v3 修订**：枚举类型名与字段名禁止纯整数 / 小数字面量（`100`、`1.5`、`1e3` 等），编辑校验与导入都会拒绝。
- `editor.schema` 键顺序同 `types`；每个类型只写 `builtin/card/cardFields/fields`。
- `visible` / `positions` 只写非空的类型键也可以，但导出时建议保留已存在的键；解析时缺省为空。
- 解析：无 `editor` / `version !== 2` → 抛 `LoomError('不是 GraphCraft v2 工程文件…')`；`{}` 视为新建空白工程。
  必须容错清洗：未知类型引用、无效值、缺失行列、重复名字（跳过并清理）、内置类型必需字段补齐、
  表格引用不存在的字段/元素时从顺序里剔除、至少保留一个标签页、activeSheetId 无效回退第一页。
- 导入后类型/元素顺序：优先按 `editor.order.types` / `editor.order.elements` 恢复（纯数字元素名也能保持原顺序）；
  没有 `editor.order` 的旧 v2 文件回退到 `types` / 元素对象键顺序。`schema` 里存在但 `types` 里没有的类型追加到末尾（空元素）。
- `types` 里的键在 `schema` 里找不到 → `LoomError`（缺少字段定义，不能安全解析）。

### 文件路径字段

- 值统一存**正斜杠**；默认相对「配置文件所在目录」（`rootMode='project'`），或相对 `rootPath`（`rootMode='custom'`）。
- 选择文件时把系统绝对路径转为相对其根目录的相对路径；绝对路径也允许直接手填（解析时按绝对路径处理）。
- 项目首次导出成 JSON 时，App 会把 project 根的相对路径从旧的虚拟根（系统文档目录）重定位到新文件目录，
  保证指向同一个实际文件；之后导出到新位置同理。`document.rebaseProjectFilePaths(doc, oldBase, newBase)` 负责。
- 存在性检查 / 打开所在目录由 Electron 主进程完成（见第 8 节 IPC）。

---

## 5. 字段类型规格（设置项 + 检查器控件 + 校验）

### 整数 integer
- 设置：下限 / 上限（可留空 = 不限）、默认值；`step` 固定 1。校验 min ≤ max、default 在范围内。
- 检查器：数字输入 + 右侧步进器（− / +），沿用旧 `.input-suffix.stepper / .stepper-buttons / .stepper-btn` 样式；
  输入允许负数（无下限时），失焦/Enter 提交，超出上下限时拒绝并提示。

### 小数 decimal
- 设置：字段上下限 min/max（可空）、默认值；**滑动条左值 sliderLeft / 右值 sliderRight**（默认 0 / 1）；
  多个刻度 ticks；`snapToTicks` 自动吸附开关。
  校验 sliderLeft < sliderRight，min ≤ max，default 在 min/max 内。
  死区：`deadZone = (sliderRight - sliderLeft) * 0.1`；每个 tick 离左右值 ≥ deadZone（可相切），
  相邻 tick 间距 ≥ 2×deadZone（死区不可重叠）；浮点容差 1e-9。只校验排序副本，不重排 ticks。
- 检查器：滑动条 + 数字输入（精确 / 超范围输入）。
  - 滑块映射 `[sliderLeft, sliderRight]`；值超出该范围时滑块停在端点（饱和），数字输入仍可改值；
  - 刻度在轨道对应比例处显示短竖线；
  - 开启吸附时，只有拖动值落在某刻度 ±deadZone 内才吸附到该刻度，否则保留拖动值；数字输入不受吸附限制；
  - 显示当前值（最多 2 位小数，去掉末尾 0）。

### 字符串 string
- 设置：短文本 / 长文本（分段按钮）、最长字数（可留空 = 不限）、默认值。
- 检查器：短文本单行 `input.input`；长文本 `textarea`（约 4 行）；显示字数计数；超长截断。

### 布尔 boolean
- 设置：默认值开关（未设置时按 false）。
- 检查器：iOS 风格开关按钮 / 复选框；点击即提交。

### 枚举 enum
- 设置：目标枚举类型（下拉，包含自身，**内置必需字段锁定不可改**）、是否自动扩展、是否允许组成引用环、
  默认值（目标类型元素下拉 +「（空）」）。
- 检查器：可输入的 combobox：
  - 输入框可编辑，聚焦时展示目标类型元素建议列表（可搜索）；
  - 输入未知值并提交：autoExtend=true → 自动创建目标元素并写入；false → 拒绝并提示；
  - 值非空时显示「查看对应卡片」按钮 → App 定位/显示目标卡片（目标类型不可作卡片时 toast 说明）；
  - 空值显示「未分类」占位（不是枚举元素；内置枚举不预置「未分类」）。
- 自动扩展创建的元素：目标类型 card=true 且**发起编辑的卡片在当前页可见**时，自动放到画布上（就近空位、当前页可见）；
  否则默认隐藏。见第 6.3 节。

### 文件地址 file
- 设置：根目录模式（项目文件目录 / 自定义目录）、自定义根目录（目录选择器）、允许的文件类型（扩展名列表，
  留空 = 不限）、默认值。
- 检查器：路径输入框（正斜杠）+「选择文件」按钮（系统文件选择器，按 allowedExtensions 过滤）+
  「打开所在目录」按钮 + 存在性状态：
  - 存在：「文件存在」弱提示；不存在：黄色/红色提示「文件不存在」；
  - 解析绝对路径 = 绝对路径值本身，或 `root + '/' + 相对路径`；
  - 选择文件后存为相对于根的路径（可含 `../`）；根未知（项目未保存）时用系统文档目录并在组件里提示；
  - 统一转正斜杠；禁止反斜杠出现在最终值里。

### 数组 array
- 设置：元素类型（6 种标量）+ 该标量 spec 的全部配置（含「新项默认值」）；数组字段默认值（标量值列表编辑器）。
- 检查器：垂直列表；每行：拖拽把手（拖动排序）+ 标量控件 + 删除；底部「添加一项」。拖拽用指针事件
  （可复用 `src/loom/useLiftReorder.ts` 或等价实现），松手后整表提交一次。
- 提交值：`ScalarValue[]`。元素枚举值同样支持自动扩展 / 查看卡片。

### 字典 dict
- 设置：键类型（字符串 / 枚举）；枚举键时：目标枚举、自动扩展、允许成环；值类型（任意标量 spec）；
  枚举键时可为目标类型的每个元素分别覆盖值类型（UI：列表，每行「使用默认值类型」或选择类型并编辑该类型配置）；
  字典默认值编辑器（键值对列表，键按 key 类型校验）。
- 检查器：键值对列表，每行：拖拽把手 + 键控件 + 值控件（按 `valueByKey[key] ?? value` 的有效 spec）+ 删除；
  底部「添加一项」。
  - 字符串键：输入框，键不能为空、不能重复；
  - 枚举键：combobox（可搜索、可输入新键触发自动扩展；不允许重复键）；键旁也提供「查看卡片」；
  - 修改键时若值类型发生变化，值重置为新 spec 默认值；空键行不提交（本地草稿）。
  - 拖拽排序修改对象键顺序（影响导出顺序与箭头）。
- 提交值：`Record<string, ScalarValue>`。
- **配方卡片里的原料 / 产物也是普通 dict 字段**，因此必须有上述拖拽排序。

---

## 6. 引用关系 / 箭头 / 自动扩展 / 复制

### 6.1 引用发生点（`document.referenceGraph`）

对每个 card=true 类型的元素，遍历字段：

- enum 字段值非空 → 一次引用（kind='enum'）
- array 字段（element 是 enum spec）的每个非空值 → 引用（kind='array-element'）
- dict 字段：
  - 键为 enum 键：每个键 → 引用（kind='dict-key'，值若是数字则 label = `×数值`）
  - 值为 enum spec（按 valueByKey 生效）：每个值 → 引用（kind='dict-value'）

**视觉方向**：`direction='out'` → holder → referenced；`in` → referenced → holder。
只画两端类型都 card=true、两端都在当前页可见（有位置）的箭头；自身引用不画箭头（环检测仍算）。

**歧义**：按视觉有序对 `(fromType,fromName)→(toType,toName)` 分组，同一对有多条引用（例如两个字段都指向同一目标）
则不画箭头，记录在 `ambiguous`。同一字段/同一目标的重复数组元素去重后再计数。

### 6.2 右键拖拽连线（Canvas）

- 从卡片 A 右键拖到卡片 B 松手。
- `document.listReferenceWrites(doc, A, B)` 生成候选写入（双向）：
  - A 的 enum 字段目标类型 === B.type；A 的 dict enum 键目标 === B.type；A 的 array enum 元素 === B.type；
  - B 侧同理（B 持有字段、写入 A）。
  - `preferred`：holder===A 且 direction='out'，或 holder===B 且 direction='in'（视觉箭头 A→B）。
- 选择规则：preferred 恰有 1 个 → 自动应用；preferred ≥2 → 弹候选菜单；preferred=0 时若总候选 1 个 → 自动，
  否则弹菜单。0 个候选 → toast「资源库没有可指向对方的枚举字段」。
- 菜单项显示：字段名 +（持有者：A/B）+ 箭头方向。
- 应用候选：`document.applyReferenceWrite(state, write)`，成功即一次撤销步骤。
- 旧配方网络效果必须保持：配方→物品 自动写「产物」；物品→配方 自动写「原料」。

### 6.3 自动扩展与“默认隐藏”

- 在左侧枚举面板点「添加元素」：元素加入 `doc`，当前页 visible 不加入 → **默认隐藏**。
- 右键画布空白处新建卡片：元素加入且加入当前页 visible（在右键位置）→ 可见；双击空白不再触发创建菜单。
- 字段输入新枚举值触发自动扩展：目标 card=true 且发起元素当前页可见 → 新元素加入当前页 visible 并就近放置；
  否则保持隐藏。自动扩展创建的元素用默认字段值。
- 自动扩展受目标 spec 的 `autoExtend` 控制；被拒绝时编辑不生效，App toast 原因。
- 自动扩展同样受 allowCycle 约束（见 6.4）。

### 6.4 引用环

- 逻辑引用方向恒为 holder → referenced（与视觉 direction 无关）。
- 编辑字段值 / 右键拖拽 / 自动扩展前检测：新引用是否让逻辑引用图出现环。
  若该次写入涉及的 spec（字段或数组元素/字典值 spec）`allowCycle=false` 且形成环 → 拒绝并提示；
  `allowCycle=true` 允许。
- 内置字段默认 allowCycle=true，保持旧版允许循环配方。

### 6.5 删除元素

- 元素被任何字段（key / value / array 元素）引用时**禁止删除**，错误信息带上引用数量：
  `「铁矿石」仍被 3 处引用，先移除引用再删除`。
- 未引用时可删除；同时清理所有页的 visible/positions 与表格的 rowOrder/hiddenRows。
- 内置类型元素与自定义元素规则相同。

### 6.6 复制 / 多选副本（Ctrl+C/V、Ctrl+D、按钮）

`document.duplicateElements(state, sheetId, refs, place?)` 通用规则（保持旧配方网络手感）：

1. **选中元素必复制**，名称 `${原名} 副本`，再冲突则 `${原名} 副本 2`、`3`…
2. **内部元素额外复制**：若某 card=true 类型的元素 T 被选中元素同时以「out 引用」和「in 引用」指向
   （例如一个选中配方的产物、另一个选中配方的原料），则 T 也复制（内部元素副本）。非 card 类型不复制。
3. 所有被复制的元素（选中 + 内部）的值深拷贝；其中指向「也被复制的元素」的引用改为指向副本，
   指向其它元素的引用保持原元素（边界共享）。
4. **边界元素副本挂到外部**：对未被选中的元素 H，如果它的 dict 枚举键 / 数组枚举元素里引用了被复制的目标 T，
   则在 H 的同一字段里追加一份 T 的副本（dict 键值相同、array 元素相邻），和旧版「外部配方同步接入副本」一致；
   只处理 dict-key / array-element（enum 标量字段和 dict-value 无法同时持有两个值，跳过）。
5. 副本加入当前页 visible，位置由 `place(ref, index)` 给出（App 用 geometry 找空位；默认原位置 + (36, 36)）。
6. 应用结果 selected = 所有副本；一次撤销步骤。Ctrl+C/V 只处理当前页可见选中元素。

---

## 7. 表格（TableCard）

- 右键画布空白 → 创建菜单里「新建表格」列出**所有**枚举类型（含不可作卡片的类型）。选择后在该点创建表格：
  `columnOrder = 类型全部字段`、`rowOrder = 类型全部元素`、隐藏列表为空。
- 表头行 = 字段名（按 columnOrder 过滤 hidden），第一列 = 元素名（按 rowOrder 过滤 hidden）。
- 单元格显示字段值（只读格式化），点击进入编辑：整数/小数/字符串/文件 = 输入框，布尔 = 开关，
  枚举 = 可输入 combobox（自动扩展规则同检查器），字典 = 弹出小编辑器（键值对、可加删、可拖拽排序、
  按 valueByKey 的值控件）；**编辑直接写回元素数据**（App 的 setFieldValue 一次撤销/防抖合并）。
- 交互：
  - 拖动表头空白处移动整张表格；点击选中（描边）；Delete 删除选中的表格；
  - 拖动列标题左右排序；拖动行标题上下排序；
  - 列标题 / 行标题上的小眼睛按钮隐藏该列 / 行；表格工具栏「行列」按钮打开 popover：
    列出全部列/行，带显隐切换和拖拽排序（隐藏项也可恢复顺序）；
  - 表格内滚动：表头 sticky，行区域最大高度 448px。
- 尺寸（geometry 与 CSS 必须一致）：首列宽 168；其它列宽按字段类型自适应：`boolean 84 / integer 96 /
  decimal 100 / string 144 / file 176 / enum 124 / array 148 / dict 176`，并保证字段名表头可读：
  `max(基础宽, min(220, 字段名字符数 × 13 + 44))`（缺失字段 fallback 136）。表头高 34、行高 32、
  最大行区域高 448 不变；根宽 = 168 + 可见列宽之和。
- 表格是视图，不拥有数据；`reconcileTable` 在字段/元素增删改后维护行列（新增项追加为可见，删除项剔除）。

---

## 8. UI 结构与组件契约

### 布局（沿用旧样式表，App 根节点 `.app`）

- `TopBar`（顶栏，固定）：更多菜单（新建空白 / 打开示例 / 帮助 / 开发者）、打开、导出（JSON / PNG）、
  撤销、重做、自动布局；中间文件名 `.json`；右侧保存状态、主题、窗口按钮。
- `Canvas` 全屏打底（`.canvas-root` + `.canvas-dots` + `.world` transform）。
- `Rail` 左侧常驻按钮列（`.library-rail`）：
  - 收起时 4 个按钮 物品 / 配方 / 建筑 / **枚举**；
  - 打开物品/配方/建筑：显示该大类的小类（对应分类枚举的元素）：「全部」→ 各小类 →「未分类」，
    底部「新建小类」；当前小类高亮；
  - 打开枚举：只显示**自定义枚举类型**（内置六个类型及分类枚举全部排除），底部「新建枚举类型」；
  - 展开态顶部返回按钮回到四个常驻按钮。
- `Sidebar`（`.recipe-sidebar`）：顶部 `.sidebar-list-head`：当前大类名 + `/` + 当前小类（或「全部」）+
  小类重命名/删除按钮（仅真实小类）+ 数量 + **最右侧齿轮按钮**
  （`data-testid="sidebar-settings"`，打开当前大类的字段/卡片设置）；下面搜索框；元素列表
  （名称、卡片字段摘要、可见性眼睛、删除）；底部「添加…」按钮。点击元素：选中 + 打开检查器，
  可见时定位到卡片，隐藏则只开检查器。
- `Inspector` 右侧 `.side-panel.inspector-panel`：标题（类型名 eyebrow + 元素名文字 + 笔形重命名按钮；
  点笔后才显示输入框）、关闭、
  可见性/删除快捷操作、所有字段控件。
- `BottomBar` 底栏：标签页（SheetTabs）+ 缩放 / 适应全部。
- 空状态、多选操作条、Toast、帮助弹窗、设置弹窗、创建菜单等浮层。

### 组件 Props 契约（实现时按原样导出）

```ts
// Rail
interface RailProps {
  doc: LoomDoc;
  expanded: boolean;                 // true = 左栏已打开，显示类型列表
  activeType: string | null;
  onOpenPrimary(typeName: string): void;  // 物品/配方/建筑
  onOpenEnums(): void;               // 枚举按钮
  onSelectType(typeName: string): void;
  onNewType(): void;
  onCollapse(): void;
}

// Sidebar
interface SidebarProps {
  doc: LoomDoc;
  typeName: string;
  visible: Set<string>;              // 当前页可见元素名
  selected: ElementRef | null;
  onSelect(ref: ElementRef): void;
  onAdd(): void;
  onToggleVisible(ref: ElementRef): void;
  onDelete(ref: ElementRef): void;
  onOpenSettings(): void;
  onClose(): void;
}

// Inspector
interface InspectorProps {
  doc: LoomDoc;
  element: ElementRef;
  visible: boolean;
  projectDir: string;                // 文件字段解析根目录（绝对、正斜杠）
  projectSaved: boolean;             // 项目是否已有 JSON 路径（用于文件字段提示）
  onChangeValue(typeName: string, elementName: string, fieldName: string, value: FieldValue): CommitResult;
  onRename(typeName: string, from: string, to: string): CommitResult;
  onToggleVisible(): void;
  onDelete(): void;
  onRevealElement(ref: ElementRef): void;  // 查看枚举值对应卡片
  onClose(): void;
}

// EnumSettingsDialog（新建 / 编辑共用）
interface EnumSettingsDialogProps {
  doc: LoomDoc;
  mode: 'create' | 'edit';
  typeName?: string;
  projectDir: string;
  onApply(meta: EnumTypeMeta): CommitResult; // create 时 App 负责 addEnumType(meta)
  onDelete?: () => CommitResult;             // 编辑自定义类型时提供
  onClose(): void;
}

// Canvas
interface CanvasProps {
  doc: LoomDoc;
  sheet: SheetMeta;
  viewport: Viewport;
  selection: ElementRef[];
  selectedTableId: string | null;
  onViewportChange(next: Viewport): void;
  onSelectElements(refs: ElementRef[], mode: 'replace' | 'add' | 'toggle'): void;
  onMarqueeSelect(refs: ElementRef[], tableIds: string[]): void;
  onSelectTable(tableId: string | null, mode?: 'replace' | 'toggle'): void;
  onClearSelection(): void;
  onBeginTransient(): void;          // 拖动开始：App 记录撤销快照
  onMoveElements(updates: ElementPositionUpdate[]): void;
  onMoveTable(tableId: string, x: number, y: number): void;
  onEndTransient(): void;            // 拖动结束：App 决定是否入撤销栈
  onApplyReferenceWrite(write: ReferenceWrite): CommitResult;
  onRequestCreateElement(typeName: string, world: Point): void; // 右键空白菜单：新建卡片
  onRequestCreateTable(typeName: string, world: Point): void;   // 右键空白菜单：新建表格
  onChangeTable(tableId: string, patch: TablePatch): void;
  onDeleteTable(tableId: string): void;
  onChangeValue(typeName: string, elementName: string, fieldName: string, value: FieldValue): CommitResult;
  onRevealElement(ref: ElementRef): void;  // 表格行标题点击定位元素卡片
}

// TableCard（由 Canvas 渲染；table-ui 负责）
interface TableCardProps {
  doc: LoomDoc;
  table: TableState;
  selected: boolean;
  onSelect(): void;
  onBeginTransient(): void;
  onMoveTable(x: number, y: number): void;
  onEndTransient(): void;
  onChangeTable(patch: TablePatch): void;
  onDeleteTable(): void;
  onChangeValue(typeName: string, elementName: string, fieldName: string, value: FieldValue): CommitResult;
  onRevealElement(ref: ElementRef): void;
}
```

`CommitResult.ok=false` 时，控件保持原值，App 已 toast 原因，组件不要再弹错误。
`onChangeValue` App 内部会合并连续输入（同一字段 900ms 内合并为一步撤销），组件直接调用即可。

### 设置弹窗（gear）

- 顶部：类型名输入（内置只读）、内置标记、`允许作为卡片显示在画布上` 开关。
- card=true 时：`卡片显示字段` 可勾选 + 拖动排序（只允许现有字段）。
- 字段列表：每行 字段名 / 类型标签 / 配置摘要 / 上移下移（或拖拽）/ 编辑（展开配置面板）/ 删除
  （内置必需字段删除按钮禁用，名字与类型选择禁用，配置可改）。「添加字段」→ 选类型 + 名字 → 加进来并展开配置。
- 每种字段类型的配置表单见第 5 节；数组/字典需要嵌套标量 spec 编辑器与默认值编辑器。
- 底部：删除该类型（仅自定义类型且无引用时；App/core 返回错误则展示）、取消、保存。
  保存 = 一次撤销步骤；错误（重名、非法刻度、min>max、非法默认值等）在弹窗内显示。
- Esc / 点遮罩关闭（有未保存修改时可直接关闭，不做二次确认）。

### Electron / 文件 API（`electron/main.cjs` + `electron/preload.cjs` + `src/loom/desktop.d.ts`）

在保留现有 `windowControls / saveExport / toggleDevTools` 的基础上新增窄接口：

```ts
window.graphCraft.files = {
  pickFile(opts: { title?: string; extensions?: string[]; defaultPath?: string }): Promise<string | null>;
  pickDirectory(opts: { title?: string; defaultPath?: string }): Promise<string | null>;
  statPath(path: string): Promise<{ exists: boolean; isDirectory: boolean; path: string }>;
  revealPath(path: string): Promise<{ ok: boolean; error?: string }>;  // 文件存在→showItemInFolder；否则打开父目录
  defaultProjectDir(): Promise<string>;                               // app.getPath('documents')
};
```

约束：IPC 校验发送方为本窗口；路径参数必须是字符串；所有返回路径统一为正斜杠；
`pickFile` 的扩展名过滤格式转换为主进程 filters；拒绝目录/超长路径；不暴露任意读写。
`saveExport` 返回值扩展为 `{ saved: boolean; filePath?: string }`（用户取消时无 filePath），供 App 更新项目根目录。

---

## 9. 文件所有权（严格）

| 归属 | 文件 |
| --- | --- |
| **lead** | `docs/plan-v2.md`、`src/loom/types.ts`、`src/loom/App.tsx`、`src/loom/Icon.tsx`/`WindowControls.tsx`/`Toast.tsx`/`theme.ts`/`useLiftReorder.ts`、`src/loom/components/TopBar.tsx`/`BottomBar.tsx`/`SheetTabs.tsx`/`EmptyState.tsx`/`HelpDialog.tsx`、`src/loom/shell.css`、`src/main.tsx`、`electron/*`、`src/loom/desktop.d.ts`、`package.json`/`README.md`、最终清理 |
| **core-data** | `src/loom/schema.ts`、`document.ts`、`serialize.ts`、`storage.ts`、`paths.ts`、`sample.ts` |
| **core-geom** | `src/loom/geometry.ts`、`src/loom/png.ts` |
| **ui-settings** | `src/loom/components/EnumSettingsDialog.tsx`、`src/loom/components/field-settings/**`、`src/loom/components/enum-settings.css` |
| **ui-inspector** | `src/loom/components/Inspector.tsx`、`src/loom/components/fields/**`、`src/loom/components/inspector.css` |
| **ui-sidebar** | `src/loom/components/Rail.tsx`、`src/loom/components/Sidebar.tsx`、`src/loom/components/nav.css` |
| **ui-canvas** | `src/loom/components/Canvas.tsx`、`ElementCard.tsx`、`CreateMenu.tsx`、`ReferenceChooser.tsx`、`src/loom/components/canvas.css` |
| **ui-table** | `src/loom/components/TableCard.tsx`、`TableScalarCell.tsx`、`TableDictCell.tsx`、`TableSettingsPopover.tsx`、`src/loom/components/table.css` |
| **qa-electron** | `tests/loom-smoke.mjs`、`tests/fixtures/**`、`docs/screenshots/**`（新截图） |

所有新组件只从 `src/loom/types.ts` 与上述 core 模块导入；不要改旧 `src/App.tsx` 等旧文件（最终由 lead 删除）。
样式：优先复用旧 `styles.css` / `workspace.css` 的类（`.library-rail*`、`.recipe-sidebar`、`.sidebar-*`、`.side-panel`、
`.panel-*`、`.field*`、`.input*`、`.btn*`、`.menu*`、`.canvas-root`、`.canvas-dots`、`.world` 等）；
新控件在自己的 CSS 文件里用带前缀的类名，不要修改旧 CSS 文件（lead 统一维护 `shell.css` 的新增壳样式）。

---

## 10. 核心模块 API 契约（以函数签名为准）

### 10.1 `schema.ts`（core-data）

```ts
export const BUILTIN_ITEM_TYPE: string[] 等常量（物品/配方/建筑/物品类型/配方类型/建筑类型）
export const TYPE_COLORS: string[]
export function typeColor(typeName: string, builtin?: boolean): string
export function createBlankDoc(): LoomDoc
export function getType(doc: LoomDoc, typeName: string): EnumType | undefined
export function getElement(doc: LoomDoc, ref: ElementRef): LoomElement | undefined
export function getField(type: EnumType, fieldName: string): FieldDef | undefined
export function isScalarField(field: FieldDef): field is FieldDef & ScalarSpec
export function scalarSpecOf(field: FieldDef): ScalarSpec | null
export function dictValueSpec(field: DictSpec, key: string): ScalarSpec
export function scalarDefaultValue(spec: ScalarSpec, doc: LoomDoc): ScalarValue
export function fieldDefaultValue(field: FieldDef, doc: LoomDoc): FieldValue
export function normalizeScalarValue(spec: ScalarSpec, raw: unknown, doc: LoomDoc): ScalarValue
export function normalizeFieldValue(field: FieldDef, raw: unknown, doc: LoomDoc): FieldValue
export function formatScalarValue(spec: ScalarSpec, value: ScalarValue, doc: LoomDoc): string
export function formatFieldValue(field: FieldDef, value: FieldValue, doc: LoomDoc): string  // 卡片/表格摘要
export function makeDefaultField(name: string, type: FieldType, doc: LoomDoc, ownerTypeName: string): FieldDef
export function validateElementName(...): string | null（返回错误文案或 null）
export function validateFieldName(...)
export function validateEnumTypeMeta(doc: LoomDoc, meta: EnumTypeMeta, editingTypeName: string | null): void // 抛 LoomError
export function inferCardFieldsAfterChange(oldType: EnumType, nextMeta: EnumTypeMeta): string[]
```

`makeDefaultField` 的默认配置：integer(min 0,max 999,step 1,default 0)、decimal(min 0,max 1,default 0,
sliderLeft 0,sliderRight 1,ticks [],snap false)、string(multiline false,maxLength 60,default '')、
boolean(default false)、enum(第一个不等于 ownerTypeName 的类型或自身，autoExtend true,allowCycle true,
direction 'out',default '')、file(rootMode 'project',rootPath '',allowedExtensions [],default '')、
array(integer 默认 spec,default [])、dict(key 字符串,value integer,valueByKey {},default {})。

### 10.2 `document.ts`（core-data）

所有函数：输入不可变 state，返回新 state；非法操作抛 `LoomError`（中文）。`MutationResult.created`
用于自动扩展 / 新建元素（App 决定是否放上画布；core 不负责放置）。

```ts
export function createBlankEditorSnapshot(): EditorSnapshot
export function getActiveSheet(state: EditorSnapshot): SheetMeta           // fallback 第一页
export function isVisibleOnSheet(sheet: SheetMeta, ref: ElementRef): boolean
export function setElementVisible(state, sheetId, ref, visible, position?: Point): MutationResult
export function moveElements(state, sheetId, updates: ElementPositionUpdate[]): EditorSnapshot
export function moveTable(state, sheetId, tableId, x, y): EditorSnapshot
export function suggestElementName(doc, typeName, base?: string): string
export function addElement(state, typeName, name?: string): MutationResult
export function renameElement(state, typeName, from, to): MutationResult
export function deleteElement(state, typeName, name): MutationResult
export function countReferences(doc, typeName, elementName): number
export function setFieldValue(state, ref, fieldName, value, options?: { allowCreatedHidden?: boolean }): MutationResult
export function createEnumType(state, meta: EnumTypeMeta): MutationResult
export function updateEnumType(state, typeName, meta: EnumTypeMeta): MutationResult
export function deleteEnumType(state, typeName): MutationResult
export function addSheet(state): { state: EditorSnapshot; sheetId: string }
export function removeSheet(state, sheetId): MutationResult
export function renameSheet(state, sheetId, name): EditorSnapshot
export function reorderSheets(state, orderedIds: string[]): EditorSnapshot
export function createTable(state, sheetId, typeName, x, y): { state: EditorSnapshot; tableId: string }
export function updateTable(state, sheetId, tableId, patch: TablePatch): EditorSnapshot
export function deleteTable(state, sheetId, tableId): EditorSnapshot
export function referenceGraph(doc: LoomDoc): ReferenceGraph
export function listReferenceWrites(doc, source: ElementRef, target: ElementRef): ReferenceWrite[]
export function applyReferenceWrite(state, write: ReferenceWrite): MutationResult
export function duplicateElements(state, sheetId, refs: ElementRef[], place?: (ref: ElementRef, index: number) => Point): MutationResult
export function rebaseProjectFilePaths(doc: LoomDoc, oldBase: string | null, newBase: string | null): LoomDoc
export function reconcileDoc(doc: LoomDoc): LoomDoc      // 内置类型/字段补齐、值规范化
export function reconcileEditor(state: EditorSnapshot): EditorSnapshot // 表格行列、visible/positions 清理
```

实现要点：
- `renameElement` 迁移：所有 enum 值、dict 枚举键、array 枚举值、表格 rowOrder/hiddenRows、每页 visible/positions；
- `rename` 枚举类型：所有字段目标类型（enumType / key.enumType）、值默认值？类型名不是值时不需要改值；
  更新每页 visible/positions 键、表格 enumType、ui.activeType；内置类型禁止改名；
- `updateEnumType`：字段改名要迁移元素 values 键、cardFields、表格 columnOrder/hiddenColumns；字段删除要删 values/表格列；
  字段类型变更对已有值执行 `normalizeFieldValue`（不合法则回退其默认值）；新增字段给所有元素填默认值；
  校验 required 字段不可删/改名/改类型种类；类型名冲突检查；
- `updateEnumType` / `deleteEnumType` 后调用 `reconcileEditor` 清理表格与 visible；
- `setFieldValue`：规范化——若未知枚举值且 spec.autoExtend → 创建目标元素（用 schema 默认值）并 `created`；
  否则抛错；变更前后的引用环检测（用 allowCycle）；dict 键 autoExtend 同理；数组元素枚举同理；
- `deleteElement` 被引用时抛错；删除后清理表格/画布；
- `referenceGraph` 去重/歧义规则按 6.1；
- 复制算法按 6.6；
- 所有新增/重命名的表格行/列与 visible/positions 必须保持一致；
- 空元素 values 生成时只包含当前 schema 字段。

### 10.3 `serialize.ts`（core-data）

```ts
export function exportProject(snapshot: EditorSnapshot, view: ViewState): Record<string, unknown>
export function serializeProject(snapshot, view, pretty?: boolean): string
export function parseProject(raw: unknown): ImportedProject       // 抛 LoomError
export function parseProjectText(text: string): ImportedProject   // 抛 LoomError
export function createBlankProject(): ImportedProject
export function buildInitialView(layout: LayoutState): ViewState  // 给每页一个默认视野
```

### 10.4 `paths.ts`（core-data）

```ts
export function toForwardSlashes(p: string): string
export function isAbsolutePath(p: string): boolean
export function normalizePath(p: string): string
export function joinPath(base: string, rel: string): string
export function relativePath(targetAbs: string, baseDir: string): string
export function dirnamePath(p: string): string
export function basenamePath(p: string): string
export function resolveFileValue(value: string, root: string): string  // 绝对化
export function extensionAllowed(path: string, allowed: string[]): boolean
```
支持 Windows 盘符（`C:/`）和 POSIX；实现纯字符串/`path.posix` 风格，不引入 Node 模块。

### 10.5 `storage.ts`（core-data）

```ts
export const STORAGE_KEY = 'recipe-loom:project:v2'
export interface StoredProjectRecord { savedAt: number; projectPath: string | null; file: unknown /* exportProject 结果 */ }
export function loadStoredProject(): (ImportedProject & { savedAt: number; projectPath: string | null }) | null
export function saveStoredProject(snapshot, view, projectPath: string | null): void
export function clearStoredProject(): void
export function loadTheme/saveTheme 由 lead 的 theme.ts 负责，不要重复。
```

### 10.6 `sample.ts`（core-data）

```ts
export function createSampleProject(): ImportedProject
```
内容：
- 名称「精密装配 · 示例」；
- 物品类型：`矿物/金属/零件/产品`；配方类型：`采集/冶炼/加工/装配`；建筑类型：`采集设施/生产设施`；
- 物品元素 9 个：铁矿石、铜矿石、煤炭、铁板、铜线、钢锭、齿轮、电路板、机械组件，带物品类型；
- 建筑元素 7 个：采矿机、熔炼炉、拉丝机、高炉、组装机、蚀刻机、装配中心，带建筑类型；
- 配方元素 9 个（沿用旧示例的 9 个配方：铁矿开采、铜矿开采、煤炭开采、铁板熔炼、铜线拉制、钢锭冶炼、
  齿轮加工、电路板蚀刻、机械组件装配），带配方类型、生产建筑、每批耗时、原料、产物；
- 展示自定义字段与自定义卡片类型：自定义枚举类型 `科技`（card=true，cardFields=['等级']，
  fields: 等级 integer min0 max10 default1；说明 string multiline maxLength 120 default ''），
  元素 `基础冶炼`(等级1)、`精密装配`(等级3)；
  配方类型追加自定义字段 `优先级`（integer min0 max5 default0）、`所需科技`（enum→科技，
  autoExtend=false，allowCycle=true，direction='out'，default=''），部分配方赋值；
- 第一页「配方图」：配方/物品/建筑/科技卡片可见，位置用简单网格（配方列 x=0/360/720/1080，
  y 分布；物品靠近对应配方）保证不重叠；
- 第二页「配方矩阵」：不显示卡片，放一张 `配方` 表格（x=100,y=100，全部行列可见）。
- 所有值必须能通过 `serialize.parseProject(exportProject(...))` 往返。

### 10.7 `geometry.ts`（core-geom）

```ts
export const CARD_W = 216, CARD_HEAD_H = 38, CARD_ROW_H = 22
export const TABLE_HEAD_H = 34, TABLE_ROW_H = 32, TABLE_FIRST_COL_W = 168, TABLE_COL_W = 136, TABLE_MAX_BODY_H = 448
export const ZOOM_MIN = 0.2, ZOOM_MAX = 2.4
export function cardSize(type: EnumType): { w: number; h: number }
export function tableColumnWidthForField(field: FieldDef | undefined): number
export function visibleTableColumnWidths(table: TableState, type: EnumType | undefined): number[]
export function tableColumnLefts(table: TableState, type: EnumType | undefined): number[]
export function tableSize(table: TableState, type: EnumType | undefined): { w: number; h: number }
export function elementRect(sheet: SheetMeta, type: EnumType, name: string): Rect | null
export function tableRect(table: TableState, type: EnumType | undefined): Rect
export function visibleElementRefs(doc: LoomDoc, sheet: SheetMeta): ElementRef[]
export function sheetBounds(doc: LoomDoc, sheet: SheetMeta): Rect | null      // 卡片 + 表格
export function findFreePosition(occupied: Rect[], desired: Point, w: number, h: number): Point
export function clampZoom(zoom: number): number
export function fitViewport(bounds: Rect, area: { x: number; y: number; w: number; h: number }): Viewport
export function viewportCenterWorld(vp: Viewport, width: number, height: number): Point
export interface ArrowGeometry { path: string; start: Point; end: Point; mid: Point; endAngle: number; label: Point }
export function computeArrowGeometry(from: Rect, to: Rect, routingOffset?: number): ArrowGeometry
export function autoLayoutSheet(doc: LoomDoc, sheet: SheetMeta): Record<string, Record<string, Point>>
```

`cardSize`：宽 216；高 38 + `cardFields.filter(存在).length * 22`。
**视口约定（Canvas / geometry 必须一致）**：屏幕坐标 = 世界坐标 × zoom + viewport.x / viewport.y。
即 world 元素使用 CSS `transform: translate(vx px, vy px) scale(zoom)`，transform-origin 为 0 0。
`tableSize`：`w = 168 + 可见列宽之和`（见第 7 节）；`h = 34 + min(可见行数 × 32, 448)`。
`TABLE_COL_W=136` 仅保留作缺失字段 fallback；TableCard 的网格、列拖拽命中、png 表格绘制都必须用上述真实列宽。
`autoLayoutSheet`：只排当前页可见卡片（按引用箭头视觉方向做 DAG 分层；环用 SCC 缩点；重心法减少交叉；
列间距 120，行间距 36），返回 positions（不直接改 state；App 提交）。
`png.ts`：
```ts
export function exportSheetToPng(doc: LoomDoc, sheet: SheetMeta, theme: 'light'|'dark'): Promise<Blob>
```
2× 离屏绘制可视卡片、箭头、表格（含表头/单元格文本），跟随主题；不需要背景点阵。若时间不足，
先保证 geometry/document 正确，PNG 作为最后加分项（在结果中报告是否完成）。

---

## 11. 开发阶段与任务依赖

1. **P0 契约**（lead）：本文件 + `src/loom/types.ts` + 复制必要共享文件。✔
2. **P1 核心**：`core-data`、`core-geom` 并行；lead 同时写 App 壳、Electron 文件 IPC、shell 样式。
3. **P2 UI**：`ui-sidebar`、`ui-inspector`、`ui-settings`、`ui-canvas`、`ui-table` 并行（依赖 P1 的类型/API）。
4. **P3 集成**（lead）：App 组装、切换 `src/main.tsx` 到新 App、修跨模块类型/行为、删旧文件。
5. **P4 验证**（qa-electron + lead）：新 Electron 冒烟测试、截图、修复回归；必要时给对应 owner 发消息返工。
6. **P5 收尾**（lead）：README、package 脚本（测试入口）、最终 build/typecheck/测试、截图归档。

**验收标准**

- `npm run typecheck` 与 `npm run build` 通过。
- Electron 真实窗口可启动，无控制台错误；新应用不依赖网络。
- 以下 E2E 全部通过（qa-electron 实现）：
  1. 左栏 4 个常驻按钮（物品 / 配方 / 建筑 / 枚举）；点枚举 → 类型列表 + 新建枚举类型；
  2. `.sidebar-list-head` 内有右对齐齿轮按钮，能打开设置；新建自定义字段 8 种类型都能保存并出现在检查器；
  3. 自定义枚举类型可设为卡片、配置 cardFields；添加元素默认隐藏，点眼睛显示；双击空白出现创建菜单，
     新建该类型卡片 / 表格后可在检查器/表格中编辑字段；
  4. 引用箭头：配方/物品自动箭头方向正确；右键拖拽自动填「产物」「原料」；歧义时弹候选；Ctrl+D 复制
     配方/物品并迁移引用；被引用元素删除被拒绝；
  5. 枚举自动扩展：配方原料输入新物品会自动创建物品元素；关闭 autoExtend 后拒绝；
  6. 表格：行=元素、列=字段；拖拽行列排序；隐藏/恢复行列；编辑配方原料字典单元格后数据写回；
  7. 导出 JSON：键顺序 name→types→editor；业务数据只有元素/字段值；标签页/位置/显隐/表格在 editor 中；
     重新打开可继续编辑；旧 v1 文件打开给出明确错误；
  8. 标签页新增/切换/删除、每页独立的可见性与位置、自动布局、缩放适应、撤销/重做；
  9. 文件地址字段：路径可用选择器填写、正斜杠、存在性提示、打开所在目录按钮存在；设置中可配置根目录/文件类型；
  10. 深色/浅色主题、窗口控制、保存状态、项目自动保存/重启恢复。

---

## 12. 歧义决策记录（已决定，不再询问）

1. 「分类」= 枚举类型；旧的左栏自定义分组（LibraryLayout）与 `GroupPanel` 功能**移除**，
   由「枚举类型 + 每页显隐 + 表格视图」取代。
2. 内置 `物品类型/配方类型/建筑类型` 初始为空枚举，不预置「未分类」元素；空值显示为「未分类 / 未选择」占位。
3. 内置类型不可删除 / 改名；内置字段不可删除 / 改名 / 改类型种类，但可调其配置。
4. 枚举字段默认 autoExtend=true、allowCycle=true（方便像旧版一样写新物品）；可在设置中关闭。
5. 箭头方向由字段 spec 的 direction 决定：`产物` out、`原料` in、其它自定义字段默认 out；
   设置界面不暴露 direction（内置字段固定，自定义字段固定 out），后续需要再加。
6. 同一对卡片多个引用 → 不画箭头（歧义）；复制/删除/环检测仍按全部引用处理。
7. 元素删除：被引用时禁止；不做级联清理（避免误删数据）。
8. 不保留：旧分组、每卡片自定义图标/颜色、自由拖拽出入点、Minimap、旧版分类 / 示例数据格式。
   PNG 导出尽量保留（2× 当前页），若 core-geom 时间不足则顶栏隐藏该项并在结果中说明。
9. 新建元素默认隐藏；双击画布新建与自动扩展的可见性规则见 6.3。
10. 自动扩展创建的元素不会因为引用被移除而自动删除（元素是持久数据）。
11. 标签页内容：所有页共享文档；每页只存 visible/positions/tables；新页默认没有可见卡片。
12. 表格是编辑器视图，放在 `editor` 元数据里，不进入业务数据。

---

## 13. 最终交付与验收结果

- **实现**：`src/loom/` 下完成通用枚举数据模型、文档操作、游戏友好序列化、几何/PNG、左栏枚举导航、分类齿轮设置（8 种字段）、右栏检查器与全部字段控件、画布卡片/引用箭头/右键连线/创建菜单、表格视图与字典单元格编辑。Electron 主进程与 preload 增加窄文件接口（选择文件/目录、存在性、打开所在目录、工程打开与两次写入的导出准备）。
- **清理**：旧 `src/App.tsx`、`src/components/*`、`src/lib/*`、`src/types.ts`、`src/data/*` 与旧 `tests/electron-smoke.mjs` 已移除；`styles.css` / `workspace.css` 保留为深/浅主题与壳层基础样式。
- **类型与构建**：`node scripts/typecheck.mjs` exit 0；`npm run build` 成功。
- **端到端验收**：`npm run test:electron`（`tests/loom-smoke.mjs`，真实 Electron 窗口）**53 项全部通过 / 0 失败**（第三轮补至 63 项），渲染层无 pageerror / console.error；覆盖空画布与四个常驻入口、8 种字段设置与控件、自定义卡片与 cardFields、元素默认隐藏、双击创建卡片/表格、表格行列排序/显隐/字典编辑、箭头方向、右键拖拽写字段、复制边界重连、删除保护、自动扩展开关、JSON 键顺序与重开、旧 v1 拒绝、PNG 导出、标签页独立状态、撤销重做、主题与重启恢复。
- **独立需求审计**：另由独立审计智能体按用户原始需求完成 **68 项断言**；发现的唯一可复现缺口为“新建枚举类型时先选自身作为枚举字段目标、再改类型名导致保存校验失败”（P2），已用内部自身占位符 + 保存时解析修复并复测通过。
- **截图**：`docs/screenshots/30-v2-canvas.png`、`31-v2-enum-settings.png`、`32-v2-table.png`、`33-v2-table-dict.png`、`34-v2-theme.png`（均为真实 Electron 1440×900 窗口）。
- **已知未覆盖风险**：真实操作系统文件管理器/权限错误未在无头环境逐项验证；表格超过 14 行的内部滚动与极端缩放下的拖拽排序未逐一长时间压测。

---

## 14. 第二轮：独立代码 / 样式审查与修复记录

在初版通过 53 项 E2E 与 68 项需求审计后，又组织了 4 个只读审查智能体（core / ui / req / style）做对抗性审查，并根据复现结果修复：

**数据正确性（P1）**
- 字段「改名 + 上下移动」同时发生时元素字段值丢失：`EnumTypeMeta` 增加可选 `fieldRenames` 旧名→新名提示，设置弹窗提交草稿时携带，`updateEnumType` 优先消费提示；另加同类型唯一未匹配字段兜底。
- 枚举类型改名时自身引用字段（enum / array / dict key/value）值被清空：重建元素值前先把设置草稿中的自引用目标迁移到新类型名，再规范化。
- 复制元素时枚举键 dict 的 `valueByKey` 覆盖没有同步到副本键，导出时值被静默改写成默认值：复制时为副本键复制覆盖 spec。
- 导出到新目录后撤销导致文件地址按旧根解析：导出时把撤销 / 重做历史中所有快照一起 `rebaseProjectFilePaths`，再切换 projectPath，导出本身不新增撤销步骤。

**交互正确性**
- 长表格（>14 行）拖拽行排序落点被放大：按表体 `clientHeight` 计算真实缩放，并给表体 `overflow-anchor: none` 防止行预览重排改变滚动位置。
- 窄窗口 F / 定位使用宽屏常量导致内容落入底部检查器：`canvasArea` 改为读取实际 overlay 矩形并按窄窗底栏 / sheet / 侧栏分支估算。
- 窄窗口检查器被侧栏遮罩压暗、底栏消失、检查器盖住 Rail：调整 z-index（Rail 39 > Inspector 38 > 遮罩 37），641–920px 保留 44px 紧凑底栏并给 sheet 让位。
- 标签页重命名改为本地草稿：Enter/失焦提交、Esc 取消、空名回退，不再逐键写入文档。
- 文件 IPC 只接受绝对路径；根目录未知时「打开所在目录」禁用；空页 PNG 先渲染再弹保存框；多选删除失败时按最终引用计数生成提示。

**样式（review-style 报告 Top 项）**
- 小数检查器数字框被全局 `.input{width:100%}` 覆盖成 304px：提高选择器特异性为 92px，值显示改为「当前 x」；
- 字典行的「查看卡片」在行内收成图标按钮，键输入恢复可用宽度；
- ≤920px Rail 展开宽 64px、类型名 10px、计数 9px、新建类型不换行；宽屏类型名也上调一档；
- 设置弹窗「添加字段」错误独占一行并给输入框错误态；文件扩展名输入与「添加」同一行；
- 表格字号 / 眼睛点击区上调，行列设置弹层出现可见滚动条；表格字典 popover 按单元格实时矩形贴紧；
- 卡片 eyebrow/标题/字段字号上调；示例建筑排成 4+3 两行，默认适应当前约 84%（而非 74%）；
- 箭头标签增加碰撞避让、标签 20px/11px、箭头头部与线条加强；枚举建议弹层不透明度提高；检查器标签 / 提示字号上调；侧栏删除按钮改为悬停显示。

**保留的已知限制（P2）**
- 表格设置 popover 的行列顺序用上下按钮（同时支持拖拽标题排序）；卡片显示字段顺序用上下按钮。
- 设置弹窗内部的部分枚举候选仍通过 `Record` 的 `Object.keys` 渲染；核心数据、导出、左栏、检查器主枚举、表格行顺序已稳定，纯数字名称在这些设置下拉里的显示顺序可能仍受对象键顺序影响。
- 不含 `editor.order` 的旧 v2 工程若含纯数字类型名/元素名，解析时只能回退对象键顺序；新导出文件均带 `order`。

---

## 15. 第三轮：数字名称顺序与自适应表格列宽

根据第 14 节保留的已知限制，第三轮完成：

1. **纯数字名称的稳定顺序**
   > v3 修订：枚举类型名与字段名不再接受纯整数 / 小数（见 `docs/plan-v3.md` 第 7 节）；
   > 数字模样的字符串名称仍允许（禁止的是数字值），`elementOrder` / `editor.order` 继续用于顺序。
   - `EnumType` 新增必填 `elementOrder: string[]`；`schema.orderedElementNames(type)` 统一读取（去重、过滤缺失、补齐）。
   - `addElement / renameElement / deleteElement / duplicateElements / setFieldValue 自动扩展 / createEnumType / updateEnumType / createTable / reconcile*` 全部维护该顺序；表格 `rowOrder` 新建时使用稳定顺序。
   - 导出 `editor.order`（`types` + `elements: [{type,names}]`）保存显式顺序；解析先恢复顺序再 reconcile，旧 v2 文件回退对象键顺序。
   - 左栏元素、枚举候选、表格行列设置/枚举候选改走 `orderedElementNames`。验证：类型 `"100"`/`"7"`、元素 `b,2,a,1` 导出→重开顺序稳定，业务 `types` 不混入 `order`。
2. **表格自适应列宽**
   - `geometry.tableColumnWidthForField / visibleTableColumnWidths / tableColumnLefts`；宽度策略见第 7 节；`tableSize.w = 168 + 可见列宽之和`。
   - TableCard 网格、列拖拽命中、表头/行/单元格/png 全部使用真实列宽；示例「配方」表宽 868px（124/124/100/176/176），隐藏列后更新；不等宽列拖拽排序正确。
3. **补充回归测试**：`tests/loom-smoke.mjs` 增至 **63 项**（新增 10 项：自适应列宽 3 项、纯数字顺序/导出/重开 6 项、窄窗口 Rail/sheet/底栏 1 项），最终 **63 通过 / 0 失败**，渲染层无 pageerror / console.error。截图同步更新为干净示例状态。
4. **首包懒加载拆分**：检查器、枚举设置弹窗、帮助弹窗经 `React.lazy` / 动态 `import()` 拆分；表格卡片在 Canvas 内按需加载；PNG 渲染器与示例工程在对应操作时动态导入。初始 JS 由约 505 kB 降到 **380.68 kB（gzip 117.07 kB）**，Vite chunk 体积警告消失；其余 lazy chunk（设置 46 kB、检查器 30 kB、表格 32 kB、PNG 11 kB、示例 4.8 kB、帮助 4.6 kB）均在阈值内。真实 Electron 63 项 E2E 复测通过，动态 chunk 在 Electron `file://` + CSP 下正常加载。

---

## 16. 第四轮：左栏层级、多选表格、右键新建、标题与小数死区

1. **左栏大类 / 小类层级**
   - 新增 `src/loom/resource.ts`：`物品/配方/建筑` 三个大类分别映射到 `物品类型/配方类型/建筑类型` 分类枚举；
     `resourceSubcategories()` 生成「全部 → 各小类（含 0 个）→ 未分类（仅有未分类元素时）」及其计数；
     `resourceElementCategory()` / `isResourceElementInSubcategory()` 统一筛选口径；稳定顺序依赖 `orderedElementNames`。
   - Rail：资源库模式显示小类 + 新建小类；枚举模式只显示 `!builtin` 的自定义类型 + 新建类型；内置六个类型全部从枚举列表移除。
   - Sidebar：按小类过滤元素、头部显示「大类 / 小类」、真实小类支持重命名/删除；添加元素时自动把分类字段预设为当前小类。
   - 修复小类重命名/删除后的 activeSubcategory 同步；删除被引用的小类由 core 拒绝并 toast。
2. **多选表格**
   - App 选择模型从 `selectedTableId` 扩展为 `selectedTableIds: string[]`；Shift 单击表格 toggle，Shift 框选同时命中卡片与表格；
   - 多选条统计「N 张卡片、M 张表格」，仅表格时隐藏「创建副本」，`multi-delete` 统一删除所选表格与卡片（受引用保护）；
   - 混选拖动：拖卡片时表格跟着位移，拖表格时卡片同步位移；点击已选表格不再清空多选。
3. **右键新建**
   - Canvas 空白处 `pointerdown(button=2)` 打开创建菜单；双击空白不再触发；右键卡片/表格不打开菜单。
   - HelpDialog / EmptyState / CreateMenu / 画布提示 / README 文案同步改为右键。
4. **检查器标题**
   - `.panel-head` 默认 h2 标题 + 笔形按钮；点笔进入输入框，Enter/失焦提交、Esc 取消；
     重名/空名行内错误；失焦失败保留标题 + 笔按钮与错误；`element-name` 改为 h2 文本、新增 `element-name-input` / `element-name-edit` / `element-name-error`。
5. **小数刻度死区**
   - `DECIMAL_TICK_DEAD_ZONE_RATIO = 0.1`；`deadZone=(right-left)*0.1`；校验刻度离两端 ≥ deadZone、相邻刻度间距 ≥ 2×deadZone（可相切、容差 1e-9）；错误文案中文；
   - 吸附只在拖动值落入某刻度 ±deadZone 内发生；数字输入不吸附；内置 `每批耗时` ticks 改为 `[15,45,75,105]`。
6. **测试**：`tests/loom-smoke.mjs` 从 63 项扩至 **84 项**，全部通过（连续两次完整运行 84 通过 / 0 失败，无 pageerror / console.error）；新增覆盖小类层级与管理、检查器标题与笔按钮、右键创建与双击不触发、表格多选/混选拖动/多选删除、小数死区与吸附近界；截图 `docs/screenshots/30..34` 重拍为干净示例状态。
