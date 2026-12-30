# GraphCraft

一个以无边画布呈现生产配方网的**通用选择编辑器**，用 Electron 打包为本地桌面应用。

> 项目已更名为 GraphCraft。工程文件里的 `format` 标识仍沿用旧名 `recipe-loom`；数据模型中的内部类型标识 `enum` 也保持不变，界面上统一称为「选择」。当前工程格式版本为 **3**。

GraphCraft 把「配方、物品、建筑」三张硬编码表重构成**模式驱动**的选择编辑器：你可以新建选择类型、给类型添加自定义字段、把元素作为卡片放到画布上，并用引用箭头、右键拖拽和表格视图来编辑游戏配置数据。每个选择字段都可以是「引用资源」或「自定义选项」，并支持单选 / 多选；资源库大类的小类直接由分类字段的自定义选项承载。导出的 JSON 业务数据在前，标签页 / 卡片位置 / 显隐 / 表格视图 / 字段配置等编辑器信息集中在最后的 `editor` 字段里，对游戏程序更友好。

![GraphCraft Electron 桌面窗口](docs/screenshots/30-v2-canvas.png)

![左栏类型设置面板](docs/screenshots/31-v2-enum-settings.png)

## 快速开始

需要 **Node.js 22.12+**（推荐 Node 24；Electron 45 的安装脚本要求 Node ≥ 22.12）。在项目根目录执行：

```bash
npm install
npm run dev              # 类型检查 + Vite 构建 + 启动 Electron
npm run build            # 只做类型检查与生产构建（输出 dist/）
npm run typecheck        # 仅 TypeScript 类型检查
npm run build:cli        # 生成自包含 CLI 到 dist-cli/graphcraft.mjs
npm run test:unit        # 全部纯模型 / 应用层回归（无需构建 / Electron）
npm run test:cli         # CLI 自包含产物 / 文件模式 / 并发 / 锁 / help / 严格 validate 测试
npm run test:cli-sync    # 构建后运行真实 Electron ↔ CLI 同步测试
npm run test:cli-safety  # 构建后运行真实 Electron 保存安全（关闭/切工程 flush、CAS、外部冲突）
npm run test:choices     # 纯模型回归（无需构建 / Electron）
npm run test:e2e -- --list                       # 只列 E2E 套件 / 段落 / 种子（不构建、不启动 Electron）
npm run test:e2e -- --changed src/loom/theme.ts  # 构建后只跑改动相关的真实 Electron 套件
npm run test:e2e -- --all                        # 构建后全量回归（canonical 82；默认套件级并发）
npm run test:electron    # 兼容入口：构建后等价于 test:e2e -- --all --no-build
npm run electron:build   # 生成当前平台安装包到 release/（Linux 同时产出 AppImage 与 deb）
```

项目不保留开发服务器、端口或热更新；每次启动都先由 Vite 构建到 `dist/`，Electron 只加载这份本地构建产物。修改渲染层代码后重新运行 `npm run dev` / `npm start` 即可。

## Agent CLI（`graphcraft`）与并发协同编辑

仓库提供一个**自包含、纯本地**的全局 CLI：任意工作区里的 AI / 脚本都可以用 `graphcraft` 读写 GraphCraft 工程文件（`.graft` / `.json`）；桌面应用同时打开同一工程时，CLI 会自动进入应用内的同一个编辑器会话，与 GUI 用户协同编辑（不提供 MCP、HTTP 或任何 TCP 端口）。CLI 不限制扩展名，下面示例使用默认的 `.graft`。

```bash
npm run build            # 类型检查 + Vite 构建 + dist-cli/graphcraft.mjs
npm link                 # 把 bin.graphcraft 链接到全局 PATH（或 npm install -g .）
graphcraft --version
graphcraft guide         # Agent 标准流程（与 skills/graphcraft-cli/SKILL.md 同步）
graphcraft commands      # 机器可读命令目录（id / usage / mutates / params）
graphcraft init ./demo.graft
graphcraft summary --project ./demo.graft                       # 取当前 rev
graphcraft element add 物品 铁矿石 --project ./demo.graft --if-rev <rev>
graphcraft value set 物品 铁矿石 数量 3 --project ./demo.graft --if-rev <new-rev>
graphcraft validate --project ./demo.graft
```

- **自包含产物**：`dist-cli/graphcraft.mjs` 是单个 ESM 文件（只 `import 'node:*'` 内置模块），不依赖仓库、`node_modules`、TypeScript；可拷到任意目录直接运行。全局安装写入 `AGENTS.md` 的一句话与安装方式见 [`docs/agent-cli.md`](docs/agent-cli.md)，可安装的 skill 见 [`skills/graphcraft-cli/SKILL.md`](skills/graphcraft-cli/SKILL.md)。
- **共享命令层**：`src/application/commands/` 是 CLI 文件模式、应用内桥与原子批量 `graphcraft apply` 共用的唯一命令实现，全部写入走 `src/loom` 的纯模型函数与校验（不重写规则）。命令覆盖工程（`init` / `summary` / `validate` / `normalize`）、类型、字段、内联选项、元素、字段值、引用写入、标签页、表格、布局显隐 / 位置与 `apply` 批量。
- **修订标识 rev**：`sha256(serializeProject(snapshot, view, false)).slice(0, 16)`，文件模式与应用会话完全一致；写入带 `--if-rev <rev>` 时若当前 rev 不匹配返回退出码 4 且不写入。
- **与桌面应用同时编辑**：应用打开工程文件后绑定该路径。CLI 通过 `userData/runtime/cli-endpoint.json` 找到本地 Unix domain socket（Windows 为 named pipe，均无 TCP 端口；目录 0700 / 文件 0600 + 随机 token），请求经主进程校验后进入渲染进程的同一个 `EditorController`：CLI 写入立即出现在 UI、可被用户 Ctrl+Z 撤销，用户尚未落盘的修改 CLI 也能立即读到；CLI 写入成功返回前会等待自动保存把绑定文件原子落盘，再返回新 rev。拖拽等 transient 手势期间 CLI 串行等待（有界），超时返回 `BUSY`（退出码 6）并有限重试。
- **应用未运行 / 打开的是别的文件**：CLI 回退文件模式 —— `<file>.graphcraft.lock` 旁路锁（`O_EXCL`，dead pid / 超时 / 损坏的过期锁自动清理）+ 读取最新内容 + 校验 `--if-rev` + 同目录临时文件 fsync + rename 原子写回；多 CLI 并发修改不丢更新，任何校验 / IO 失败都不改原文件。
- **绑定文件自动保存与外部同步**：工程绑定文件后，自动保存同时写绑定文件（主进程原子写，仅限经「打开 / 导出」对话框授权的路径与当前绑定路径）与 localStorage（键仍为 `recipe-loom:project:v3`）；启动时若有 `projectPath` 且文件可读合法，优先加载文件（应用关闭期间的 CLI 修改会生效），不可读 / 不合法则回退 localStorage 并提示且不覆盖原文件。应用运行中绑定文件被其他编辑器修改时，主进程 `fs.watch` + 防抖 + hash 去重（忽略自身写入）通知渲染进程：空闲且合法时同步（可撤销）并提示；非法内容忽略并提示、不覆盖；拖拽 / 有待落盘改动时延后到空闲处理。
- **输出与退出码**：成功 stdout 输出单个 JSON（`ok:true`、`rev`、`data`），失败 stderr 输出 `{"ok":false,"error":{"code","message","details"}}`；退出码 `0` 成功、`2` 用法错误、`3` 校验 / 业务错误、`4` 并发冲突、`5` 文件 / 锁 / IO 错误、`6` 应用忙 / 暂不可用（可重试）。`BUSY` 自动有限重试，`TIMEOUT` 不自动重试。`--format json|text`（默认 JSON）与 `--pretty` 可用。`graphcraft commands` 同时列出 `init` / `apply`（共 36 项），`help init` / `help apply` 与 `--help` 可用。
- **数据安全语义**：导出 / 另存即绑定该文件（后续编辑自动写回，独立副本需重新导出）；打开 / 导出 / 启动加载不会无意义改写文件；关闭窗口前主进程等待渲染进程把 debounce 编辑落盘（失败阻止关闭并提示）；新建 / 载入示例 / 打开其它工程前先强制保存旧工程（失败阻止切换）。有待落盘编辑时外部合法修改不静默覆盖：暂停自动保存、载入外部版本并提示 Ctrl+Z 可恢复用户修改。主进程保存与 CLI 文件模式共用 `<file>.graphcraft.lock` 旁路锁（续租心跳，dead pid / 超时 / 损坏过期锁清理），保存以渲染层已确认的 `acceptedHash` 做 CAS，并在 rename 前再次校验磁盘 hash；watcher 观察到的外部内容在渲染层 `acknowledgeChange` 确认前不会被旧基线保存覆盖。只读目录可无锁回退查看 / 导出，保存返回 `READ_ONLY` 明确失败。绑定必须带打开 / 导出的一次性令牌（两阶段绑定，解析失败不丢旧绑定）；启动恢复仅启动阶段一次且只允许上次绑定路径（升级迁移交互环境请求用户确认，无头返回 `NEEDS_AUTH`）。`validate` 对原始 JSON 做结构 / schema 字段配置 / 元素对象与值 / sheets/order/localization 校验并与模型规范化结果比对，不把容错修复后的损坏文件判为 valid（面向 GraphCraft 导出格式，不承诺接受任意手写非规范 JSON）。
- **Electron 打包分发**：`electron-builder.yml` 通过 `extraResources` 把 `dist-cli/graphcraft.mjs` 放入安装包资源目录 `cli/graphcraft.mjs`；需要全局命令时把该文件链到 PATH 或独立分发（详见 [`docs/agent-cli.md`](docs/agent-cli.md)）。

## 核心概念

| 概念 | 说明 |
| --- | --- |
| 选择类型 | 一组元素与字段定义的集合（内部类型 `enum`，界面称「选择」）。内置「物品 / 配方 / 建筑」，也可以新建自己的类型（例如「科技」）。 |
| 元素 | 选择类型里的一条记录，名称在类型内唯一。元素可以被画布卡片、表格行以及「引用资源」型选择字段引用。 |
| 字段 | 选择类型上的自定义字段，支持整数、小数、字符串、布尔、选择、文件地址、颜色、三维向量、数组、字典。 |
| 选择字段 | 内部类型标识为 `enum`。来源可以是「引用资源」或「自定义选项」，模式可以是单选或多选；字典的选择键只能单选。 |
| 卡片 | 允许「作为卡片显示」的选择类型元素在画布上的视图；新建元素默认隐藏在左栏，点眼睛才显示。 |
| 表格 | 画布上的视图对象：列是字段、行是该类型的元素；可以直接在表格中修改元素字段（含字典与单选 / 多选），并手动排序 / 隐藏行列。 |
| 引用 | 只有「引用资源」型选择字段（含字典的引用型选择键、数组里的引用型选择值）会产生引用；两端都可作卡片且没有歧义时画布会画方向箭头。「自定义选项」不参与引用图。 |

## 选择字段：单选 / 多选、引用资源与自定义选项

每个选择字段在 `editor.schema` 与导出 JSON 中都使用同一份契约：

- `source`：`'reference'`（引用资源）或 `'inline'`（自定义选项），必填。
- `multiple`：布尔值，`false` 单选、`true` 多选，必填。
- `options`：字符串数组，必填。`inline` 时是该字段自己的有序选项列表（非空、不重复）；`reference` 时规范化为 `[]`。
- `enumType`：`reference` 时为被引用的目标选择类型名；`inline` 时固定为 `''`。
- `default`：单选为字符串，多选为字符串数组；`''` / `[]` 表示未选。
- `autoExtend`（自动扩展）、`allowCycle`（允许组成引用环）、`direction`（箭头朝向：`out` 朝向目标 / `in` 朝向自身）只对 `reference` 生效。

| 来源 | 可选项来自 | 值的含义 | 引用关系 |
| --- | --- | --- | --- |
| 引用资源 `reference` | `enumType` 目标类型的当前元素，随目标元素的增删改名实时变化 | 目标元素名称；多选为名称数组，去重保序 | 参与引用箭头、改名同步、删除保护、复制重连 |
| 自定义选项 `inline` | 字段自己的 `options` 列表，与其他字段互不影响 | 选项文本；多选为文本数组，去重保序 | 不参与引用图，不创建目标元素，也不显示资源跳转 |

- **单选**字段值是一个字符串，未选为 `''`；**多选**字段值是字符串数组，未选为 `[]`。保存与显示时都会去重并保持顺序。
- 选择字段可以出现在检查器、卡片、表格、数组元素和字典值里；字典中的**选择键**只能单选，但同样支持「引用资源」与「自定义选项」两种来源，并拥有自己的 `source` / `options` / `enumType`。
- **默认值**与字段值同型：单选默认值是字符串，多选默认值是字符串数组；默认值必须是有效选项（或目标元素）。
- **选项改名**会同步迁移该字段在元素值、默认值、字典键、字典覆盖值类型里的旧名称（含多选数组与多语言映射）；「引用资源」由目标元素改名驱动迁移，「自定义选项」由字段自己的选项改名驱动迁移。
- **切换来源 / 模式**：字段设置中可以切换「引用资源 / 自定义选项」以及「单选 / 多选」。切换来源时会清空不再适用的配置（`inline` 的 `enumType` 固定为 `''`，`reference` 的 `options` 固定为 `[]`）；已有元素值、默认值、字典键必须在新来源下仍然有效，否则保存会被拒绝并给出提示，不会静默丢值。已有元素选了多个值时不能直接改为单选，需先在元素中把值减少到一个。
- **自动扩展**（`autoExtend`）：仅引用资源字段生效，在输入框写入新名称时可自动在目标类型创建元素（多选时逐个创建缺失的目标元素）；「自定义选项」不会自动创建选项，也不会创建元素。
- 「自定义选项」模式下的选项与「引用资源」的目标元素是两套独立数据：内联选项命名空间按字段隔离，文本必须非空、不能重复、不能包含控制字符，长度最多 60 个字符。
- 资源库大类的分类字段是固定的「自定义选项 + 单选」选择字段，详见下一节。

## 资源库大类与内联分类

- 资源库一级菜单（`.library-rail`）列出所有 `primary: true` 的选择类型：内置 **物品 / 配方 / 建筑** 默认在列，可在末项「新增」中新建大类，或把已移除的类型加回。大类的显隐在设置面板的「在一级菜单中显示（资源库大类）」开关中切换；大类与小类均可拖拽排序。
- **小类就是大类分类字段的自定义选项**，不再有独立的分类选择类型与分类元素：
  - 内置大类的分类字段分别是 `物品.物品类型`、`配方.配方类型`、`建筑.建筑类型`，初始 `options` 为空，类型为自定义选项单选；
  - 自定义类型开启「在一级菜单中显示（资源库大类）」时，会确保存在字段 `类型` 并固定为自定义选项单选，不会自动创建 `<类型名>类型` 独立选择类型；
  - 分类字段在设置中锁定来源为「自定义选项」、模式为「单选」，名称、类型与删除受保护，选项列表与默认值仍可编辑；若类型数据中该分类字段缺失或不是这种配置，这个大类就没有真实小类，左栏不显示任何小类入口（列表直接列出全部元素）。
- 打开「物品 / 配方 / 建筑」或自定义大类时，左栏列表只显示该大类的真实小类（分类字段的 `options`），没有「全部」伪小类；仅当存在未分类元素时额外显示「未分类」入口。元素的分类值为空、或已不在 `options` 中时归入「未分类」。点小类可筛选右侧元素列表；底部「新增」用于新建小类（默认名「新小类」「新小类 2」…，可在侧栏头部重命名或删除）。
- 小类的增删改排序只修改分类字段的 `options`，不会创建或删除元素，也不影响元素的其他字段：
  - **改名**：同步迁移该大类所有元素上分类字段的值与该字段默认值（含多语言值），已有分类不丢失。
  - **删除**：仍被元素值或字段默认值使用时拒绝并提示引用数量，需要先移除这些使用处。
  - **排序**：只重排 `options`，不改变任何元素值；提交的顺序必须是当前全部小类的完整排列。
  - 小类名称非空、不重复、不含控制字符，最长 40 个字符。
- 打开「选择」时只列出**自定义选择类型**（非内置且非 `primary`，包括自定义卡片类型）；内置三个类型与资源库大类不会重复出现在「选择」列表中。
- 给已有选择类型添加字段时，已有元素会立即按字段默认值补齐（含多语言映射与颜色默认值）。

## v3 新增功能

### 多语言

- 顶栏左上角 **⋯ → 语言设置**：管理项目支持的数据语言（可添加自定义语言代码）与显示语言。
- **显示语言**同时驱动软件 UI 与文本字段默认显示值。UI 内置简体中文 / 日本語 / English / Español；选择其它语言时 UI 回退到英语，字段仍显示该语言值。
- 文本（string）字段恒为多语言，值保存为 `{ "zh-CN": "...", "en-US": "..." }`；其它字段类型（包括选择字段的多选值）可在字段设置中勾选「支持多语言」，值同样按语言映射保存。早期工程中的纯文本值在读取时自动迁移为显示语言映射。
- 检查器顶部有「编辑语言」选择器。选择与显示语言不同的语言时，右侧出现两个并列检查器：左侧为只读的显示语言对照栏，右侧编辑所选语言译文。
- 已知限制：数据层校验错误会先把名称 / 数字直接拼进中文消息（不经 `t()` 占位符插值）；三语词典已覆盖界面文案与静态错误字面量，含动态名称或数字的数据层错误在非中文界面下会回退为中文原文，本轮不扩展错误插值引擎。

### 颜色字段

- 新增 `color` 字段类型，值规范化为 `#rrggbb` / `#rrggbbaa`。
- 检查器提供调色盘：SV 色块、Hue / 不透明度滑块、R/G/B、H/S/V、不透明度与 16 进制精确输入，以及字段设置里配置的多个参考色和默认色。
- 左栏「字段」页签中可编辑默认颜色与参考颜色列表。

### 三维向量字段

- 新增 `vector3` 字段类型，值为 `{ "x": number, "y": number, "z": number }`，三个分量共用上下限与步长，可配置默认值。
- 右栏中字段标题与 X / Y / Z 输入框排在同一行；数组元素与字典值同样可以使用三维向量。

### 表格交互

- 列头设置按钮（`.loom-table-icon-btn`）直接打开该列字段所在类型的设置面板，并自动展开对应字段。
- 悬停表格框线显示 `col-resize` / `row-resize` 指针，拖拽调整列宽 / 行高；尺寸保存到 `editor.sheets[].tables[]`。
- 悬停在框线上时，竖线顶部 / 横线左端出现带圈加号：竖线处可选择恢复隐藏字段或新建字段，横线处可选择恢复隐藏元素或新增元素。
- 整数 / 小数列头有排序按钮，点击在正序 / 倒序之间切换；只重排当前显示的元素行，隐藏行保持原位。
- 表头与第一行的按钮默认隐藏，仅在指针悬停或键盘聚焦时显示。

### 卡片样式与图标

- 允许作为卡片的选择类型可在左栏设置面板的「类型」页签配置卡片宽度、高度、圆角与主色；画布卡片与 PNG 导出统一使用 `geometry.cardSize` 计算尺寸。
- 选择类型与元素均可选择图标：内置开源 **Lucide** 图标库（360 个精选图标，支持中文 / 英文 / 名称搜索）或本地图标文件。本地图标按文件地址保存（相对项目 JSON 目录或绝对路径），渲染与校验方式与文件地址字段一致。

## 内置选择类型

- **物品 / 配方 / 建筑**：默认允许作为卡片，也是默认的资源库大类；空白工程中各带以下内置字段：
  - 物品：`物品类型`（自定义选项 → 单选，资源分类字段）
  - 配方：`配方类型`（自定义选项 → 单选，资源分类字段）、`生产建筑`（引用资源 → 单选 → 建筑，必填）、`每批耗时`（小数，必填）、`原料`（字典，选择键为引用资源 → 物品、自动扩展、允许成环、方向 `in`；值为整数）、`产物`（同原料，方向 `out`）
  - 建筑：`建筑类型`（自定义选项 → 单选，资源分类字段）
- 内置类型与内置字段不能删除 / 改名 / 改变类型种类，分类字段锁定为自定义选项单选；但可以调整配置（范围、默认值、选项、卡片显示字段等），也可以给任何类型追加自定义字段。
- 示例工程（`sample.ts`）保留 9 个配方 / 9 个物品 / 7 个建筑 / 2 个科技共 27 张卡片，并演示：
  - 内联单选（资源分类）：`物品.物品类型`（矿物 / 金属 / 零件 / 产品）、`配方.配方类型`（采集 / 冶炼 / 加工 / 装配）、`建筑.建筑类型`（采集设施 / 生产设施）；
  - 内联多选：`物品.特性`（可堆叠 / 可熔炼 / 可导电 / 基础材料）；
  - 引用单选：`配方.生产建筑`、`配方.所需科技`，以及 `原料` / `产物` 的引用型字典键；
  - 引用多选：`科技.解锁建筑`。
  - 原先挂在独立「配方类型」分类元素上的 `优先级` 与 `所需科技` 已改挂到「配方」本身保留：采集 / 加工 / 冶炼 / 装配的优先级依次为 0 / 1 / 2 / 3，`所需科技` 指向对应科技或留空。

## 字段类型

- **整数**：右栏数字输入 + 步进器；可配置下限、上限、默认值。
- **小数**：右栏滑动条 + 精确数字输入；可配置左右值、多个刻度、自动吸附、上下限、默认值。吸附死区为滑动条跨度的 10%：只有拖动值落到刻度 ± 死区半径内才吸附；刻度之间距离需 ≥ 2×死区半径，且刻度与左右值之间也要留出死区，否则保存时会被拒绝。超出滑动条范围时滑块饱和，数字输入仍可改，且数字输入不吸附。
- **字符串**：短文本 / 长文本、最长字数、默认值。
- **布尔**：开关，默认 false。
- **选择**（内部类型 `enum`）：见上文「选择字段」。可选「引用资源」或「自定义选项」、单选或多选；引用资源时可选择目标选择类型、设置自动扩展、箭头朝向（自身 / 目标）与是否允许组成引用环，输入框可直接写入新值（开启自动扩展时会创建目标元素）；「查看卡片」按钮只对引用资源字段提供；自定义选项则在字段设置中维护有序选项列表，编辑器只允许从这些选项中选择。
- **文件地址**：系统文件选择器填写；默认相对于工程文件所在目录，也可另设根目录；可限制文件类型；统一正斜杠；显示文件是否存在，可一键打开所在目录。
- **颜色**：完整调色盘（RGB / HSV / 不透明度 / 16 进制），可配置默认色与多个参考色。
- **三维向量**：X / Y / Z 三个有限数字共用一个范围与步长，可配置下限、上限、步长（正数）与默认值。
- **数组**：标量元素列表，右栏可拖拽排序；元素不能是数组 / 字典；可配置元素类型与字段默认值；元素为选择字段时支持单选 / 多选、引用资源 / 自定义选项。
- **字典**：键只能是字符串或选择；值默认是某一种标量类型，键为选择时还可以为每个键单独设置值类型；可配置字段默认值；右栏与表格里都可拖拽排序。字典的选择键固定单选，支持「引用资源」与「自定义选项」两种来源；配方的 `原料` / `产物` 就是引用资源型选择键的普通字典字段。

## 引用与复制

- 箭头方向：`产物` 是配方 → 物品，`原料` 是物品 → 配方；其它引用资源字段默认「持有者 → 被引用者」，可在字段设置里改为 `in` / `out`。自定义选项不产生引用边与箭头。
- 右键从一张卡片拖到另一张卡片：会自动填写能对上的引用资源字段（含多选字段与字典的选择键）；有多个歧义候选时弹出选择菜单；没有可填写字段时给出提示。
- 同一对卡片之间存在多条引用时不画箭头（避免歧义），但数据、删除保护与复制仍按全部引用处理。
- 选中卡片后 `Ctrl+D` / `Ctrl+C` / `Ctrl+V` 创建副本：同时选中形成上下游关系的多个元素时，内部引用会重连到副本，边界引用会像配方网络一样接回副本外的上下游；多选值中的引用会逐个重定向并去重保序，自定义选项值保持原样。
- 被其它字段引用（引用资源型选择字段、数组元素为选择字段、字典选择键、字典值）的元素不能直接删除，会提示引用数量；自动扩展创建的元素不会因为引用移除而自动消失。
- 重命名被引用的元素会同步迁移所有引用资源字段的值与默认值（含多选数组、多语言值、字典键与按键覆盖）；自定义选项不受其他类型元素改名影响。

## 表格

右键画布空白处 → 「插入表格」→ 选择类型（卡片与形状分别由同一菜单的「插入卡片」「插入形状」二级菜单创建）。表格第一列是元素名称、其余列是字段：

- 拖动列标题 / 行标题调整顺序；眼睛按钮隐藏列 / 行；表头「行列」按钮可以恢复隐藏的行列并排序。
- 列宽按字段类型自适应（布尔、整数、小数、字符串、文件、选择、数组、字典、颜色、三维向量各有基础宽度），比统一列宽更紧凑易读。
- 单元格可以直接编辑（数值、文本、开关、选择、文件路径、颜色、三维向量等）；选择单元格支持单选与多选、引用资源与自定义选项；字典单元格打开浮层编辑器修改键值对。
- 表格拖动表头移动；选中后按 Delete 删除。表格也可以和卡片一起多选：Shift + 点表格、Shift + 框选都会把表格纳入选择，底部多选条同时统计卡片与表格，删除所选会一起删除；混选拖动时卡片与表格按相同位移移动。表格只是视图，不复制元素数据，也不会写入业务数据——它保存在 `editor.sheets[].tables` 里。

## 右栏标题

右侧检查器标题默认显示元素名称文字，旁边有一个笔形按钮；点笔后才进入名称输入框，Enter / 失焦提交、Esc 取消。重名或空名会显示行内错误，不会丢失当前标题。

## 导入 / 导出工程文件

工程的默认文件扩展名是 `.graft`：新建工程导出 / 另存时默认保存为 `.graft`；要把工程保存为 `.json`，请在保存对话框把“保存类型”选为“JSON 文件”（或按系统对话框的提示输入 `.json`）。应用内打开、启动参数、第二实例、macOS `open-file` 与 CLI 都同时接受 `.graft` 和 `.json`；启动参数为本地 `file://` URI（如桌面环境按 `%U` 递送、含百分号编码的空格或中文）时也能解析为对应工程，其它协议 URL 被忽略。工程文件的内容仍是 JSON 文本，内部 `format` 保持 `recipe-loom`、版本保持 `3`。

系统文件关联只把 `.graft` 注册为 GraphCraft 工程，不注册 `.json`（仍由系统默认程序打开）：Windows 使用 NSIS 安装包时由 electron-builder 自动注册 `.graft`（每用户安装写入 HKCU，选择所有用户安装写入 HKLM）；macOS 在应用的 `Info.plist` 中声明 `.graft` 文档类型；Linux 的 deb 安装包会通过 MIME / desktop 数据库自动注册 `.graft` 关联（AppImage 不自动注册；本机无 FUSE 无法直接运行 AppImage 时请使用 deb）：

```bash
sudo apt install ./release/GraphCraft-<version>-linux-amd64.deb
```

导出文件（`.graft` 或 `.json`）的顶层顺序固定为 `name` → `types` → `editor`。下面是示例工程（节选）：

```json
{
  "name": "精密装配 · 示例",
  "types": {
    "物品": {
      "铁矿石": { "物品类型": "矿物", "特性": ["基础材料", "可堆叠", "可熔炼"] },
      "铁板": { "物品类型": "金属", "特性": ["可堆叠", "可熔炼"] }
    },
    "配方": {
      "铁矿开采": {
        "配方类型": "采集",
        "生产建筑": "采矿机",
        "每批耗时": 4,
        "原料": {},
        "产物": { "铁矿石": 2 },
        "优先级": 0,
        "所需科技": ""
      }
    },
    "建筑": { "采矿机": { "建筑类型": "采集设施" } },
    "科技": {
      "基础冶炼": {
        "等级": 1,
        "说明": { "zh-CN": "", "en-US": "" },
        "解锁建筑": ["采矿机", "熔炼炉", "拉丝机", "高炉"]
      }
    }
  },
  "editor": {
    "format": "recipe-loom",
    "version": 3,
    "schema": {
      "物品": {
        "builtin": true,
        "card": true,
        "primary": true,
        "cardFields": ["物品类型"],
        "fields": [
          {
            "name": "物品类型",
            "type": "enum",
            "source": "inline",
            "enumType": "",
            "multiple": false,
            "options": ["矿物", "金属", "零件", "产品"],
            "autoExtend": false,
            "allowCycle": true,
            "direction": "out",
            "default": ""
          },
          {
            "name": "特性",
            "type": "enum",
            "source": "inline",
            "enumType": "",
            "multiple": true,
            "options": ["可堆叠", "可熔炼", "可导电", "基础材料"],
            "autoExtend": false,
            "allowCycle": true,
            "direction": "out",
            "default": []
          }
        ]
      }
    },
    "order": {
      "types": ["物品", "配方", "建筑", "科技"],
      "elements": [{ "type": "物品", "names": ["铁矿石", "铁板"] }]
    },
    "sheets": [
      {
        "id": "s_xxx",
        "name": "配方图",
        "viewport": { "x": 0, "y": 0, "zoom": 1 },
        "visible": { "配方": ["铁矿开采"], "物品": ["铁矿石"] },
        "positions": { "配方": { "铁矿开采": { "x": 0, "y": 0 } } },
        "tables": []
      }
    ],
    "activeSheetId": "s_xxx",
    "ui": { "sidebarOpen": true, "activeType": "配方" }
  }
}
```

- 业务数据只在 `types` 里，引用使用元素名称；字段值按 schema 顺序完整写出；选择字段的多选值是字符串数组。
- `editor.schema` 保存每个选择类型与字段的完整定义；每个选择字段都写出 `source` / `enumType` / `multiple` / `options` / `autoExtend` / `allowCycle` / `direction` / `default`。`inline` 字段的 `options` 是它自己的选项列表，`enumType` 恒为 `''`，并固定写出 `autoExtend: false`、`allowCycle: true`、`direction: "out"`；`reference` 字段的 `options` 恒为 `[]`。字典的选择键写出 `{ kind: "enum", source, enumType, options, autoExtend, allowCycle, direction }`，没有 `multiple`（恒为单选）。
- `editor` 还保存类型 / 元素显式顺序、卡片显示字段、标签页、每页显隐 / 位置 / 表格、本地化配置与界面状态；游戏程序可以只读取 `name` 与 `types`。
- **选择类型名与字段名不能是纯整数 / 小数**（如 `"100"`、`"1.5"`、`"1e3"`），保存时会给出友好错误；元素名称不受此限制。
- `editor.order` 让元素顺序（包括纯数字元素名）在重新打开后仍保持原顺序，而不会被 JavaScript 对象键顺序提前。
- **不兼容旧工程**：`editor.version` 必须为 `3`。旧版导出的 JSON（version 2，带有独立分类选择类型或缺少 `source` / `multiple` / `options`）不会迁移，打开时会报错 `不是 GraphCraft 工程文件：版本为 2，需要 3` 并拒绝载入；升级前请保留旧工程备份，升级后请重建分类选项或直接使用新版示例工程。
- 本地自动存档使用新的存储键 `recipe-loom:project:v3`，与旧版存档隔离；旧版（v1 / v2）本地存档不会被读取、迁移、覆盖或主动删除，旧存档原样保留在原 key 下；新版本只读写 v3 存档。
- 文件地址字段的值是相对路径（正斜杠），默认相对工程文件所在目录；首次把未保存工程保存为工程文件时，路径会按新目录重定位，保证仍指向同一文件。

## 快捷键

| 操作 | 快捷键 |
| --- | --- |
| 新建卡片 / 表格 / 形状 / 文本框 / 容器 | 右键画布空白处（插入卡片 / 插入表格 / 插入形状为二级菜单） |
| 平移画布 | 拖拽空白处；空格 + 拖拽；中键拖拽；按住 W / A / S / D |
| 框选卡片 / 表格 | Shift + 拖拽空白处 |
| 加选 / 减选卡片 / 表格 | Shift + 点选 |
| 缩放 | 滚轮（以指针为中心） |
| 适应当前页全部内容 | F |
| 撤销 / 重做 | Ctrl + Z / Ctrl + Shift + Z（或 Ctrl + Y） |
| 创建选中卡片副本 | Ctrl + D |
| 复制 / 粘贴选中卡片 | Ctrl + C / Ctrl + V |
| 删除选中卡片 / 表格 | Delete / Backspace |
| 取消选择 / 关闭弹窗 | Esc |
| 立即保存到本机 | Ctrl + S |
| 快捷键与帮助 | 顶栏「⋯」→ 快捷键与帮助，或 `?` |

## 项目结构

```text
src/
├─ main.tsx                  # 渲染入口：加载主题样式、恢复绑定文件/存档、注入自动保存文件端口并挂载 App
├─ styles.css                # 深/浅主题、卡片、面板、输入控件等基础样式
├─ workspace.css             # 顶栏 / 底栏 / 左侧按钮列与列表布局
├─ desktop.d.ts              # window.graphCraft 桌面桥接类型
├─ application/
│  ├─ cliHost.ts             # 应用内 CLI 桥宿主（同一 EditorController：transient 等待/rev/撤销/落盘）
│  ├─ commands/              # 共享命令层（registry / 参数校验 / 纯 JS sha256 rev / projectRev）
│  ├─ editorController.ts    # 唯一可写快照、事务与撤销历史
│  ├─ runtime/               # Cordis 最小装配、Autosave（localStorage + 绑定文件落盘）
│  └─ ports/                 # 桌面桥与工程存储端口
├─ cli/                      # CLI 入口、参数解析、文件模式（锁/原子写）、本地桥客户端、guide
└─ loom/
   ├─ types.ts               # 数据模型：选择类型 / 字段 / EnumSpec 来源与模式 / 编辑器元数据
   ├─ schema.ts              # 内置类型与字段、选择字段与字段值规范化 / 校验 / 格式化
   ├─ document.ts            # 文档增删改、引用图、复制、选项改名 / 增删排序、表格、多语言
   ├─ serialize.ts           # 游戏友好导出 / 严格解析
   ├─ resource.ts            # 资源库大类与小类：分类字段判定、内联选项增删改排序、筛选
   ├─ storage.ts             # 本地自动保存
   ├─ geometry.ts            # 卡片 / 表格几何、箭头、自动布局
   ├─ png.ts                 # 当前页 2× PNG 导出
   ├─ sample.ts              # 示例工程（9 配方 / 9 物品 / 7 建筑 / 2 科技 / 表格）
   ├─ App.tsx                # 状态、撤销、标签页、快捷键、文件导入导出
   ├─ i18n/                  # 界面多语言（简体中文源文 + en / ja / es 词典）
   └─ components/            # TopBar / Canvas / Sidebar / Inspector / 设置 / 表格等
electron/
├─ main.cjs                  # 窗口、菜单、安全边界、文件选择 / 打开 / 导出 IPC、工程绑定与 CLI 桥接线
├─ projectFile.cjs           # 绑定文件授权、原子写、fs.watch 外部变化通知
├─ cliBridge.cjs             # 本地 socket / named pipe 控制通道（token / 白名单 / 归属校验）
├─ cli-whitelist.cjs         # CLI 桥命令白名单（与共享命令目录同步）
└─ preload.cjs               # contextBridge：窗口控制、导出、文件选择、project / cliBridge 窄接口
scripts/
├─ build-cli.mjs             # rolldown 打包自包含 CLI 到 dist-cli/graphcraft.mjs
tests/
├─ agent-commands.mjs        # 共享命令层 / rev / 严格校验 / CAS / 打包 / 文档同步纯模型测试
├─ cli-host.mjs              # CLI 宿主一致性（切工程拒绝 / 稳定落盘 / 回滚安全）
├─ project-file.mjs          # 主进程绑定令牌 / 恢复 / 保存锁 CAS / epoch 单元测试
├─ cli-file.mjs              # CLI 自包含 / 文件模式 / 并发 / 锁 / 原子写 / help / validate 测试
├─ cli-sync.mjs              # 真实 Electron ↔ CLI 同步端到端测试
├─ cli-safety.mjs            # 真实 Electron 保存安全（关闭/切工程前 flush、CAS、外部冲突恢复）
├─ loom-smoke.mjs            # 薄兼容入口：转发到 e2e/loom runner（--all --no-build）
├─ e2e/loom/                 # 按功能拆分的 10 个真实 Electron 套件、harness、runner、manifest、README
├─ fixtures/loom/            # 四份真实流程种子 fixture（占位符）与 seeds.meta.json（dragSheetName）
├─ loom-v3.mjs               # v3 功能端到端测试
├─ choices-model.mjs         # 选择字段 / 内联分类纯模型回归测试
├─ choices-ui.mjs            # 选择字段 / 内联分类隔离 Electron UI 回归测试
└─ …                         # 其它 UI / 布局 / 字段回归测试
docs/
├─ agent-cli.md              # 全局安装、AGENTS.md 一句话、命令与并发 / 安全语义
├─ plan-agent-cli.md         # Agent CLI 与并发协同编辑需求 / 实施契约
├─ plan-v2.md                # v2 设计与实现契约
├─ plan-v3.md                # v3 设计与实现契约
├─ plan-ui-system.md         # UI 系统与选择字段改造需求
└─ screenshots/              # 真实窗口截图
```

## 桌面与安全边界

- 无边框窗口、自绘标题栏与窗口控制按钮；单实例运行。
- 渲染层 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`；没有 `require` / `process`。
- preload 只暴露窗口控制、受校验的导出写入、打开工程、文件地址字段所需的窄接口（选文件 / 选目录 / 查询存在性 / 在文件管理器中显示 / 默认工程目录），以及工程绑定 / CLI 桥窄接口（`project`：绑定 / 保存当前绑定文件 / 读取绑定文件 / 订阅外部变更；`cliBridge`：注册本地请求处理器）；不暴露 `ipcRenderer`、任意路径读写或任意代码执行能力。
- 应用完全本地运行，不登录、不上传、不发起外部网络请求；CSP 禁止内联脚本与远程资源。
- CLI 控制通道只使用本地 Unix domain socket / Windows named pipe，不监听任何 TCP 端口；端点目录 0700、文件 0600、随机 token，错误 token / 过大请求 / 非白名单命令 / 非当前绑定工程路径均被拒绝。文件写入只允许当前绑定路径与经「打开 / 导出」原生对话框授权的路径。
- 非首屏模块按需加载：检查器、左栏选择类型设置面板、帮助弹窗、表格卡片、PNG 渲染器与示例工程通过 `React.lazy` / 动态 `import()` 拆成独立 chunk；初始 JS 约 390 kB（gzip 120 kB），设置 / 表格 / 导出等操作时再异步读取对应本地 chunk。
- 保存位置：本地自动存档在 Electron 用户数据目录的 `recipe-loom:project:v3`（旧版 v1 / v2 存档保持原样，不读取、不迁移、不删除）；Windows 下为 `%APPDATA%\GraphCraft`。可通过 `GRAPHCRAFT_USER_DATA_DIR` 在启动前覆盖（测试用它隔离数据）。卸载默认保留应用数据，清理或重装前请先导出工程文件。

## 测试

```bash
npm run typecheck
npm run test:choices         # 选择字段 / 内联分类纯模型回归（jiti 直接加载 TS 模型，无需构建 / Electron）
npm run test:choices-ui      # 选择字段 / 内联分类隔离 Electron UI 回归（需先构建并可启动 Electron）
npm run test:electron
npm run test:v3
```

- `test:choices`（`tests/choices-model.mjs`）不启动 Electron，覆盖：保留内部 `type: 'enum'` 与 `EnumSpec` 的 `source` / `multiple` / `options` / `default` 契约；单选 / 多选 × 引用资源 / 自定义选项的规范化、默认值、格式化、写入、自动扩展与环检测；引用保护、引用图、改名、删除、复制（含多语言、数组、字典与按键覆盖）；内联选项与资源分类字段的新增 / 改名 / 删除保护 / 排序，不再生成独立分类类型；设置保存（`updateEnumType`）的选项改名迁移、多选 → 单选保护与来源互转；序列化往返与旧版本（version 2）拒绝；示例工程数据与引用图；geometry 引用边及 PNG 文本格式化。实测 **54/54 通过**。
- `test:choices-ui`（`tests/choices-ui.mjs`，27 项检查）通过隔离的 `GRAPHCRAFT_USER_DATA_DIR`（`.tmp/choices-ui/user-data`）启动真实 Electron 窗口，覆盖：旧 localStorage v1 / v2 存档不被读取、覆盖或删除，只写 `recipe-loom:project:v3`；设置面板新建引用单选 / 引用多选 / 内联单选 / 内联多选 / 内联字典键并核对 v3 存档；检查器与表格中的单选 / 多选编辑、查看卡片按钮仅引用资源显示、未知内联选项不提交；连续选项改名与字段改名同步迁移元素值；多选 → 单选保护与被使用选项删除保护；示例工程与 Rail 小类新增 / 改名同步 / 删除保护 / 排序写回 `options`。实测 **27/27 通过**。
- `test:e2e`（入口 `tests/e2e/loom/run.mjs`，真实 Electron + Playwright）把原先 3265 行的 v2 端到端冒烟按功能域拆成 **10 个可独立运行的套件**，canonical **82 = 81 个显式检查 + 1 个共享渲染守卫**（每套末尾都跑一次守卫，汇总按 canonical 去重）。旧 `test:electron` / `tests/loom-smoke.mjs` 保留为薄兼容入口（假定 dist 已构建，等价于 `--all --no-build`；外层 `test:electron` 先 `npm run build`）。不带参数只打印用法并退出 2；`--all` / 多套件默认启用套件级并发 worker pool（每套独立子进程、独立 userData/temp，默认并发 `min(4, max(2, 核数-1))`，`--jobs N` 可调，`--jobs 1` 完全串行回退；`--update-fixtures` 生产者链强制串行）；`--changed <paths...>` 按 manifest 源码/fixture 映射自动选套件（未知或公共源码保守全量），`--only <sectionId...>` 做段落级 + requires 闭包，`--list [--json]` 只读 manifest 不构建不启动 Electron，`--no-docs` 让 docs-css 把终稿写套件 temp 仍校验截图。**提交前与发布必须全量**：`npm run test:e2e -- --all`（若刚构建过可 `--all --no-build`）。完整套件表、命令、源码→套件映射、fixtures 刷新、AI 增量选测流程、何时必须 `--all`、并行风险与截图规则见 [tests/e2e/loom/README.md](tests/e2e/loom/README.md)。
- `test:v3`（`tests/loom-v3.mjs`，29 项）覆盖 v3 新功能：语言设置与 UI 语言回退、多语言字段与双栏翻译检查器、颜色字段、三维向量、新字段同步已有元素、元素图标、卡片样式、表格字段设置入口 / 数值排序 / 列宽拖拽 / 加号恢复隐藏列、数字模样字符串名称（类型 / 字段 / 元素）以及导入时拒绝数字值充当名称；原资源库自定义大类 / 字典选择键相关用例已按「资源分类为字段内联单选、不再生成独立分类类型、示例表格为 7 列」的新行为更新。测试通过 `dialog.showSaveDialog` / `showOpenDialog` 的 stub 验证真实本地文件流程与导出文件内容。本轮复测 **23/29 通过**；其中 5 项为稳定存在的既有测试期望漂移（数值列排序、列头设置、隐藏列恢复、大类设置开关、小类拖拽排序），另有 1 项时序敏感（「选择编辑语言后两栏等宽」偶发通过）；复现：`npm run test:v3`。

- `test:agent-commands`（`tests/agent-commands.mjs`）覆盖共享命令层的纯 JS sha256 / rev 稳定性、命令目录与主进程白名单一致性、批量原子性、参数错误类型、示例工程校验、原工程 JSON 严格校验、文件模式 CAS 原子写、打包配置（rolldown / prepare / prepack / .npmignore），以及 skill / `graphcraft guide` / `docs/agent-cli.md` 同步。实测 **11/11 通过**。
- `test:cli-host`（`tests/cli-host.mjs`）覆盖渲染进程 CLI 宿主：transient 期间切换工程拒绝、epoch 不匹配拒绝、保存期间 UI 并发提交的稳定落盘循环、保存失败不误撤销用户并发编辑（含恢复成功与明确失败两条路径）、无并发时安全回滚、超时取消/截止时间过期不提交（F5）、外部冲突 pause 期间 `saveNow` 拒绝写盘（F6）、关闭前 flush 失败返回 IO_ERROR（A1/F8）。实测 **9/9 通过**。
- `test:project-file`（`tests/project-file.mjs`）覆盖主进程工程文件管理：一次性绑定令牌（B4）、启动恢复只允许 lastBoundPath 与升级 allowRestore（B2）、保存锁 + 磁盘 hash CAS（A7/B6）、watcher 观察未确认前旧基线保存仍拒绝（F1）、in-flight 外部写入在 rename 前拒绝（F1）、只读目录无锁打开/保存 READ_ONLY（F3）、两阶段绑定取消/STAGE_STALE 保持旧绑定（F4）、PROJECT_MISMATCH、bind/unbind epoch 递增。实测 **8/8 通过**。
- `test:cli-safety`（`tests/cli-safety.mjs`，真实 Electron）覆盖：打开无编辑不重写绑定文件（B9）、关闭窗口前 flush（A1）、切工程前 flush（A2）、主进程保存 CAS 拒绝覆盖外部新内容（A7）、有待落盘编辑时外部改动不静默覆盖并可 Ctrl+Z 恢复（A6）。实测 **5/5 通过**。
- `test:cli`（`tests/cli-file.mjs`）把 `dist-cli/graphcraft.mjs` 复制到仓库外的临时目录运行：自包含初始化与读写、type / field / option / element / value / reference / sheet / table / layout / apply 全命令覆盖、`commands` 包含 init/apply 与 `help init|apply` / `--help` 不执行命令或读 stdin、`validate` 严格原始 JSON 校验（损坏文件退出 3 且不改字节）、陈旧 `--if-rev` 返回 4 且字节不变、校验失败不落盘、两个 CLI 进程并发修改不丢更新、过期锁清理与活跃锁 `LOCKED`、`normalize` rev 稳定、缺参 / 未知命令用法错误。实测 **18/18 通过**。
- `test:cli-sync`（`tests/cli-sync.mjs`，真实 Electron + Playwright）覆盖：端点目录 0700 / 文件 0600、无 TCP 监听、token / 过大请求 / 非白名单命令 / 未授权路径拒绝、CLI 写元素 / 字段 / 值实时出现在 UI 且返回前已落盘、UI 改动与未落盘修改 CLI 立即读到、CLI 写入进入 Ctrl+Z 撤销历史、拖拽 transient 与 CLI 写入并发不丢数据、交错操作不丢改动、应用打开别的文件时 CLI 回退文件模式、外部合法修改同步并提示、外部非法修改忽略且不覆盖并可恢复、关闭后 CLI 文件模式修改 → 重启加载最新内容、启动时绑定文件不合法 → 回退 localStorage 并提示且不覆盖原文件、历史授权路径无令牌不可重绑（BIND_TOKEN）、应用绑定文件时 `init --force` 拒绝（FILE_IN_USE）。实测 **16/16 通过**。

`npm run build` 已实测成功。模型 / 静态回归 9 组共 **254 项全部实测通过**：`test:choices`（54/54）、`vector3-model`（39/39）、`vector3-field`（15/15）、`inspector-write`（17/17）、`field-ui`（22/22）、`field-layout`（12/12）、`slider-ticks`（12/12）、`font-sizes`（58/58）、`inspector-header`（25/25）；新增 `test:agent-commands` **11/11**、`test:cli-host` **9/9**、`test:project-file` **8/8**、`test:cli` **18/18**、`test:cli-sync` **16/16**、`test:cli-safety` **5/5** 全部实测通过，`npm run test:unit` 全链通过。既有真实 Electron UI 回归中 `test:choices-ui`（27/27）通过、`test:v3`（23/29：5 项稳定漂移 + 1 项时序敏感）按上述基线如实记录；复现命令：`npm run test:v3`。拆分后的 `test:e2e` 用法、与旧 `test:electron` 的兼容关系及实测状态见上文和 [tests/e2e/loom/README.md](tests/e2e/loom/README.md)。设计契约见 `docs/plan-v2.md`、`docs/plan-v3.md`、`docs/plan-agent-cli.md` 与 `docs/plan-ui-system.md`。

## 许可证

[MIT License](LICENSE) · Copyright © 2026 Kide-Lee

仓库：<https://github.com/Kide-Lee/GraphCraft>
