# GraphCraft

Graph Craft 是一款**配置文件编辑器**，用于在图形界面中配置一些含有复杂数据类型的配置文件，包括树、堆、图，特别适合配置像配方网、科技树这样的数据。

编辑器提供一张无边画布，用户可在左栏定义好类和类里面的字段后，在画布中单击`鼠标右键`插入相应类的元素卡片。当卡片间需要存在引用关系时，可以通过`鼠标右键`拖拽出箭头来连接卡片，从而实现配置。

应用产出的文件以`.graft`为后缀。graft文件本质是一种遵循了特定格式的**JSON文件**，所以能很方便地被其他程序所取用，也能被文本编辑器所查看和修改。

## 快速开始

需要 **Node.js 22.12+**（推荐 Node 24）。在项目根目录：

```bash
npm install
npm run dev            # 类型检查 + Vite 构建 + 启动 Electron
npm run build          # 类型检查 + 生产构建（输出 dist/ 与 CLI）
npm run typecheck      # 仅 TypeScript 类型检查
npm run test           # 纯模型 / 应用层回归 + CLI 回归
npm run test:e2e       # 真实 Electron 端到端套件
npm run electron:build # 打包当前平台安装包到 release/
```

## graft CLI 与并发协同编辑

仓库提供自包含、纯本地的全局CLI。

```bash
npm run build
npm link                 # 链接全局 graft（或 npm install -g .）
graft init ./demo.graft
graft summary --project ./demo.graft         # 默认输出人读文本（含 rev: ...）
graft element add 物品 铁矿石 --project ./demo.graft --if-rev <rev>
graft validate --project ./demo.graft

# Agent / 脚本：显式机器可读 JSON
graft summary --project ./demo.graft --format json
```

`graft` 默认输出人读文本（`--help`、`--version`、`guide`、`commands` 也是）；加 `--format json`（或 `--json`）才输出机器可读 JSON，`--pretty` 仅美化 JSON。用法、错误格式与 Agent 标准流程见 [docs/agent-cli.md](docs/agent-cli.md#基本用法)。

桌面安装包自带 `graft` 启动器（由应用自带的 Electron 运行时执行，不需要系统 Node.js）：Windows 安装向导有默认勾选的「将 graft 命令添加到 PATH」；Linux deb 安装时 debconf 询问（默认加入）；AppImage 与 macOS 可在解包/安装后手动链接启动器。详见 [docs/agent-cli.md](docs/agent-cli.md#安装)。


## 画布

- 平移：拖拽空白处、空格 + 拖拽、中键拖拽，或按住 `W` / `A` / `S` / `D`；滚轮以指针为中心缩放；`F` 查看整页；`Shift` + 拖拽框选、`Shift` + 点选加减选。
- 右键画布空白处打开创建菜单：插入卡片、表格、形状、文本框与容器。
- **引用连线**：方向箭头从持有者指向被引用者；选中连线可在右栏查看连线详情（上游 / 下游、引用字段与值）。
- **复制与重连**：`Ctrl + D` / `Ctrl + C` / `Ctrl + V` 创建副本；同时选中上下游关系的多个元素时，副本内部引用重连、边界引用接回外部。
- **注释对象**：文本框、容器与形状。这些仅作为 `editor.sheets[]` 的装饰数据，不进入业务数据。

## 字段与选择

- **整数**：数字输入 + 步进器，可配下限 / 上限 / 默认值。
- **小数**：滑动条 + 精确输入，可配左右值、刻度与吸附、上下限。
- **字符串**：短 / 长文本、最长字数、默认值。
- **布尔**：开关，默认 false。
- **选择**（内部类型 `enum`）：见下。
- **文件地址**：系统文件选择器，默认相对工程文件目录，可限制文件类型，可显示是否存在。
- **颜色**：完整调色盘（RGB / HSV / 不透明度 / 16 进制），可配默认色与参考色。
- **三维向量**：X / Y / Z 三个分量共用范围与步长。
- **数组**：标量元素列表，可拖拽排序。
- **字典**：键为字符串或选择，值可按键覆盖类型，可拖拽排序。

每个选择字段使用同一份规范：`source`（`reference` 引用资源 / `inline` 自定义选项）、`multiple`（单选 / 多选）、`options`（`inline` 的选项列表）、`enumType`（`reference` 的目标类型名）、`default`，以及仅对 `reference` 生效的 `autoExtend`（自动扩展）、`allowCycle`（允许成环）、`direction`（箭头朝向）。

- 「引用资源」的可选项来自目标类型的当前元素，参与引用箭头、改名同步、删除保护与复制重连；「自定义选项」的选项按字段隔离，不参与引用图。
- 单选值是字符串（未选 `''`），多选值是字符串数组（未选 `[]`），保存与显示时去重保序。
- 选项 / 目标元素改名会同步迁移元素值、默认值、字典键与多语言映射；切换来源或模式、把多选改单选时会先校验既有数据，不合法则拒绝保存并提示。
- 自动扩展仅引用资源字段生效：输入新名称时自动在目标类型创建元素。

## 多语言

Graph Craft支持多语言设置，包括：
- 显示语言：应用本身支持 简体中文 / English / 日本語 / Español 四种语言。
- 本地化配置：应用支持为配置文件添加本地化配置，也就是让元素的某个字段根据语言配置不同的值。这其中「字符串」类型的字段默认开启了多语言功能，其他类型字段支持按需开启。
- 主语言：用户可设置任一语言作为配置文件的主语言。如此，对于某个元素，在配置文件中会取该元素的主语言名称作为该元素的键。

## 表格

右键画布空白处 → 插入表格 → 选择类型。表格第一列是元素名称、其余列是字段：

- 拖拽列 / 行标题调整顺序，眼睛按钮隐藏列 / 行，表头「行列」按钮恢复隐藏并排序。
- 列宽按字段类型自适应；悬停框线拖拽调整列宽 / 行高，带圈加号可恢复隐藏字段 / 元素或新建。
- 单元格可直接编辑（数值、文本、开关、选择、文件、颜色、三维向量等），字典单元格用浮层编辑键值对。
- 整数 / 小数列头可正序 / 倒序排序，只重排当前显示的行。
- 表格可与卡片一起框选、加选、拖动、删除；它只是视图，保存在 `editor.sheets[].tables`，不复制业务数据。

## 导入 / 导出

- 工程默认扩展名 `.graft`，也可另存为 `.json`；应用内打开、启动参数、第二实例与 CLI 均同时接受两者，工程内容仍是 JSON 文本（内部 `format: recipe-loom`、版本 `3`）。
- 系统文件关联只注册 `.graft`：Windows NSIS 自动注册，macOS 由 `Info.plist` 声明，Linux deb 通过 MIME / desktop 自动关联。
- 导出文件顶层顺序固定为 `name → types → editor`：业务数据在 `types`（引用用元素名称），`editor.schema` 保存类型与字段定义，`editor` 还保存顺序、卡片显示字段、标签页、显隐 / 位置 / 表格与界面状态。游戏程序可只读取 `name` 与 `types`。
- 当前页可导出为最高 2× 的高清 PNG。

## 测试

```bash
npm run typecheck
npm run test              # 纯模型 / 应用层回归 + CLI 回归
npm run test:e2e          # 真实 Electron 端到端套件（--list / --changed / --only / --jobs）
npm run test:choices-ui   # 隔离 Electron UI 回归（需先构建）
```

端到端套件按功能域拆分、支持增量并行运行，完整说明见 [tests/e2e/loom/README.md](tests/e2e/loom/README.md)。

## 许可证

[MIT License](LICENSE) · Copyright © 2026 Kide-Lee

仓库：<https://github.com/Kide-Lee/GraphCraft>
