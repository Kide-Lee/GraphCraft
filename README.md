# 配方织机 · Recipe Loom

一张无边画布，把**配方、建筑与物品**织成清晰的生产网。

配方织机是一个用 **Electron** 打包的本地桌面应用：每个配方是一张精简的建筑卡片，每种原料 / 产物是一张独立的物品卡片；物料线自动连接两者，出入口可以沿卡片四边自由拖动。界面、图标与示例数据均为原创。

![配方织机 Electron 桌面窗口](docs/screenshots/24-electron.png)

> 产品思路参考了 [jadevo1ce/onicanvas](https://github.com/jadevo1ce/onicanvas)（无限画布 + 生产链 + 速率参考 + JSON / PNG 导出），没有复制其源码、游戏数据或美术素材。

- [x] 真实桌面窗口（Electron 45），不依赖浏览器或本地 Web 服务
- [x] 自绘无边框标题栏与最小化 / 最大化还原 / 关闭按钮
- [x] 原生保存对话框、单实例运行
- [x] JSON 备份与 2× PNG 导出、导入继续编辑
- [x] 自动保存到本机；关闭窗口前同步落盘最后改动
- [x] MIT License

---

## 快速开始

需要 **Node.js 22.12+**（推荐 Node 24；Electron 45 的安装脚本要求 Node ≥ 22.12）。在项目根目录执行：

```bash
npm install              # 安装依赖（含 Electron 二进制）
npm run dev              # Vite 构建后启动 Electron 窗口（不监听端口）
npm run electron:start   # 类型检查并构建渲染层，然后启动桌面版
npm start                # 等价于 npm run electron:start
npm run electron:build   # 构建当前平台的安装包到 release/
npm run electron:pack    # 仅生成未封装的可运行目录 release/win-unpacked/
npm run test:electron    # 构建后启动真实 Electron 窗口运行冒烟测试
```

项目不保留 Vite 开发服务器、端口或热更新；每次启动都先由 Vite 构建到 `dist/`，Electron 只加载这份本地构建产物。修改渲染层代码后重新运行 `npm run dev` 或 `npm start` 即可。

常用脚本：

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 等价于 `npm start`：Vite 构建后启动 Electron，不监听端口、没有热更新 |
| `npm run build` | `tsc --noEmit` + Vite 生产构建，输出到 `dist/` |
| `npm run typecheck` | 仅执行 TypeScript 类型检查 |
| `npm start` / `npm run electron:start` | 构建后用 `scripts/start-electron.mjs` 启动 Electron，只加载本地 `dist/index.html` |
| `npm run electron:build` | 使用 electron-builder 生成当前平台的安装包；Windows 下为 x64 NSIS 安装包 |
| `npm run electron:pack` | 只生成免安装目录版，方便调试打包产物 |
| `npm run test:electron` | 运行 `tests/electron-smoke.mjs` 的 29 项真实窗口冒烟检查 |

Windows 上已经生成过安装包：`release/Recipe-Loom-1.0.0-win-x64.exe`（约 116 MB，产物目录不纳入 Git）。安装包默认采用**当前用户安装**，允许更改安装目录，并在桌面与开始菜单创建「配方织机」快捷方式。安装包**未做代码签名**，Windows SmartScreen 可能提示未知发布者。

`electron-builder.yml` 同时配置了 Windows NSIS、macOS DMG 与 Linux AppImage；macOS / Linux 包应在对应系统上构建。Windows 上只对 `Recipe Loom.exe`（`release/win-unpacked/`）与 NSIS 安装包做过实际验证。

> 某些受限终端 / CI 的嵌套沙箱里，Chromium 进程沙箱可能无法初始化，Electron 会在窗口创建前以退出码 `-2147483645` 退出。`npm run dev` / `npm start` 使用的启动器检测到这种立即失败后，会在终端给出警告，并用 `--no-sandbox` 自动重试一次，让窗口仍能打开；正常桌面环境仍使用默认沙箱。也可以在启动前显式设置 `RECIPE_LOOM_DISABLE_SANDBOX=1` 直接跳过重试；这会降低进程隔离，非必要不要设置。
>
> **Windows 完整性标签提示**：如果禁用沙箱后仍以 `4294930435`（`0xFFFF7003`）退出，通常是外部沙箱工具给项目目录及其中的 `electron.exe` 写入了 **Low 完整性级别**。在普通 PowerShell（Medium 完整性，而不是被降级的沙箱终端）中执行 `icacls "<项目目录>" /setintegritylevel "(OI)(CI)M" /T /C`，把目录和文件的完整性标签恢复为 Medium，再运行 `npm run dev`。该命令只调整完整性标签，不改文件内容或所有者；修复后可运行 `icacls "<项目目录>\node_modules\electron\dist\electron.exe"`，确认显示 `Medium Mandatory Level`。

---

## Electron 桌面集成

- **自绘标题栏与窗口按钮**：主窗口使用 `frame: false` 无边框窗口，现有 64px 顶栏即标题栏；顶栏空白区域与品牌区可拖动窗口，输入框、标签页、按钮和下拉菜单通过 `-webkit-app-region: no-drag` 保持可交互。右上角自绘最小化 / 最大化（还原）/ 关闭按钮，通过 preload 暴露的 `window.recipeLoom.windowControls` 调用主进程；`maximize` / `unmaximize` 事件会回传状态，按钮在「最大化」与「还原」之间切换图标和可访问名称。窄窗口下按钮组等比例收窄，顶栏布局不会溢出。
- **窗口与生命周期**：单个应用实例；关闭最后一个窗口时退出（macOS 保留 Dock 激活行为）；启动窗口使用内容区约 1440×900，并随主屏可用区域缩小，最小 800×560。
- **菜单**：主进程仍注册「文件 / 编辑 / 视图 / 帮助」应用菜单，供 macOS 全局菜单栏与系统快捷键角色使用；Windows / Linux 的无边框窗口不显示系统菜单栏，常用操作都在应用顶栏按钮、下拉菜单与 `?` 帮助弹窗中。编辑角色只包含剪切、复制、粘贴、全选，**不注册**菜单级撤销 / 重做，避免抢占画布自己的 100 步文档历史。
- **文件导出**：渲染层把 JSON / PNG 字节通过 preload 桥接交给主进程；主进程校验类型和大小后弹出系统原生保存对话框，再写入用户选择的位置。取消保存不会提示“已导出”；保存失败会在界面显示错误。
- **文件导入**：仍使用 Chromium 原生文件选择器读取 JSON 备份，校验通过后载入，不破坏当前画布。
- **保存位置**：配方、标签页、主题等保存在 Electron 用户数据目录的本地存储中，不再依赖普通浏览器资料。Windows 下用户数据目录为 `%APPDATA%\Recipe Loom`；可通过环境变量 `RECIPE_LOOM_USER_DATA_DIR` 在启动前覆盖（冒烟测试用它隔离数据）。卸载默认保留应用数据；清理或重装前请先导出 JSON。
- **安全边界**：`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`；渲染层没有 `require` / `process`。preload 只暴露两个受限接口：`window.recipeLoom.saveExport(...)` 与 `window.recipeLoom.windowControls`（最小化 / 切换最大化 / 关闭 / 查询与订阅最大化状态）。主进程验证窗口控制 IPC 来自主窗口；导出 IPC 校验来源、类型（仅 `json` / `png`）、字节数组与 256 MB 大小上限；拒绝所有权限请求（摄像头、麦克风、定位、通知等）；页面不能导航到外部地址，外部 http(s) 链接交给系统浏览器，禁止新窗口与 `<webview>`。在 Chromium 沙箱无法初始化的受限环境中，启动器会自动用 `--no-sandbox` 重试一次，并在终端发出警告。
- **CSP**：Vite 构建时注入 `script-src 'self'`（禁止内联脚本）与 `connect-src 'self'`，不保留开发服务器、React Refresh 或 HMR 连接；画布定位所需的内联 `style` 属性保留 `'unsafe-inline'`。
- **打包资源**：入口 `electron/main.cjs`，预加载 `electron/preload.cjs`；应用图标来自 `build/icon.png` / `build/icon.ico` / `build/icons/`，由 `public/favicon.svg` 渲染而来。`dist/`、`release/`、`.cache/`、`.tmp/` 等生成物均已被 Git 忽略。

---

## 主要功能

### 两类卡片与自动连线

- **配方卡片**只保留必要信息：建筑图标与名称、配方名称、每批耗时、每分钟批数。原料 / 产物由独立物品卡片和连线表示。
- **物品卡片**按配方中的每一种原料与产物自动生成；也可以从左栏的「物品」页签手动添加独立物品卡片。同名物料只有一张卡片。
- 示例「精密装配」包含 9 个配方、9 张物品卡片和 19 条物料连线。每个产物生成「配方 → 物品」连线，每个原料生成「物品 → 配方」连线；修改、重命名或删除配方里的物料条目时同步更新。
- 满速参考：每批耗时 `d` 秒 → 每分钟 `60 ÷ d` 批；满速速率 `= 每批数量 × 60 ÷ d`。产出连线标签为「速率/分」，消耗连线标签为「×数量/批」，完整信息在连线详情里查看。
- 同一建筑的所有配方共用配色；物品卡片按物品名称独立配色。

### 自由出入点与自然曲线

- 每条连线两端各有一个小圆点（实心 = 起点，空心 = 终点）。拖动圆点会吸附到卡片四边最近的位置，坐标保存在连线里，随卡片移动并支持撤销 / 重做。
- 连线使用从出入点切线自然延伸的三次贝塞尔曲线，带箭头与流动小点；缩放较小时自动隐藏手柄、标签与流动点，尊重系统的「减少动态效果」偏好。

### 左侧资源库：配方 / 物品 / 建筑

左栏顶部的三个页签均支持搜索、定位与添加，默认显示全部配方（含隐藏项）：

- **配方**：定位、编辑、隐藏 / 显示、删除、撤销；`N` 新建配方。隐藏配方时，只被它使用的自动物品会一起隐藏。
- **物品**：查看被哪些配方产出 / 使用；添加独立物品、隐藏 / 显示、删除未被配方引用的物品；配方里的物料变化会自动同步。
- **建筑**：查看建筑的全部配方；添加、隐藏整栋建筑（属于它的配方一起隐藏）、删除未被使用的建筑。

左栏可以收起为一个小胶囊，也可以手动添加独立物品与建筑。弹窗含空名 / 重名校验，`Esc` 可关闭。

### 画布、多标签页与外观

- 空白处拖拽、`空格 + 拖拽`、中键 / 右键拖拽、按住 `W` `A` `S` `D` 均可平移画布；滚轮以指针为中心缩放（20%–240%）；`F` 适应全部卡片。
- 空白处 `Shift + 拖拽` 框选，`Shift + 点选` 加选 / 减选；选中卡片可整体移动、批量删除，或创建分组后整组移动 / 隐藏 / 恢复。`Esc` 取消选择 / 关闭弹窗。
- 顶栏内嵌多标签页，每页保存自己的卡片位置、页面显示范围与视野，共用同一套配方、物品与建筑。
- 顶栏最左侧的「配方」开关可收起 / 展开侧栏；太阳 / 月亮按钮切换深色 / 浅色主题，首次打开时跟随系统主题并记住选择。
- 自动布局按物料依赖分层；撤销 / 重做保留 100 步；`Ctrl + D` 复制选中的配方；`Ctrl + S` 立即保存。

### 本地保存与导入导出

- 所有改动自动保存到 Electron 用户数据目录；关闭窗口 / 页面卸载时同步写入一次，避免 320ms 防抖窗口里的最后改动丢失。
- **导出 → JSON 备份**：包含 `recipes`、`items`、`buildings`、`edges`、`groups` 等数据，可重新导入继续编辑。
- **导出 → PNG 高清图**：2× 渲染的完整配方网，只包含当前可见的配方与物品卡片，并跟随当前深浅主题。
- **导入**：选择 JSON 备份后校验并载入；数据损坏时会报错，不会破坏当前画布。兼容旧版没有 `buildings` / `items` 的备份并在首次读取时迁移。
- 应用完全本地运行，不登录、不上传、不发起外部网络请求。

---

## 快捷键

| 操作 | 快捷键 |
| --- | --- |
| 添加配方 | `N` |
| 平移画布 | 拖拽空白处；`空格 + 拖拽`；中键 / 右键拖拽；按住 `W` `A` `S` `D` |
| 框选卡片 | `Shift + 拖拽` 空白处 |
| 加选 / 减选 | `Shift + 点选` 卡片 |
| 缩放 | 滚轮（以指针为中心） |
| 适应全部卡片 | `F` |
| 撤销 / 重做 | `Ctrl + Z` / `Ctrl + Shift + Z`（或 `Ctrl + Y`） |
| 复制选中的配方 | `Ctrl + D` |
| 删除选中的卡片 | `Delete` / `Backspace` |
| 取消选择 / 关闭弹窗 | `Esc` |
| 立即保存 | `Ctrl + S` |
| 快捷键与帮助 | `?` 或右上角「⋯」菜单 |

连线与自动生成的物品卡片由配方自动生成，因此 `Delete` 不用于删除单条连线；删除配方里的物料条目即可移除对应连线。

---

## 行为与数据说明

- **统一文档**：`RecipeDoc` 中的 `recipes`、`items`、`buildings`、`edges`、`groups` 共用一套撤销历史与自动保存；`src/lib/model.ts` 的 `syncGraph` 根据配方里的原料 / 产物 / 生产建筑同步自动条目与连线。手动添加的物品 / 建筑不会被自动清理，直到用户删除。
- **可见性**：`recipe.hidden` 隐藏单张配方；`building.hidden` 隐藏整栋建筑的配方；`item.hidden` 隐藏物品及与其相连的线。隐藏信息与位置保留，恢复后原样出现。隐藏配方或建筑带走的自动物品仍留在列表里并显示「随配方隐藏」。
- **存储键**：项目内容保存在 Electron 窗口本地存储的 `recipe-loom:project:v1`（`src/lib/storage.ts`），主题偏好保存在 `recipe-loom:theme`。数据格式与导出 JSON 均为版本 1。
- **导出校验**：JSON 导入只支持版本 1，最多 300 个配方、2000 条连线、400 张物品卡片、400 个建筑；无效数据会被忽略并重新同步。PNG 由 `src/lib/exportImage.ts` 在离屏 Canvas 上绘制，不依赖远程图片或字体。
- **窗口状态**：不保存窗口大小，每次使用适配主屏的初始尺寸；文档视野随标签页保存。
- **依赖边界**：运行时只加载本地打包文件，没有 CDN、在线字体、遥测或后端服务。主进程只使用 Electron 和 Node.js 内置模块；渲染层由 Vite 打包 React。

---

## 项目结构

```text
.
├─ electron/
│  ├─ main.cjs                 # 窗口、菜单、权限、导航守卫、保存 IPC、安全配置
│  └─ preload.cjs              # contextBridge：只暴露 window.recipeLoom.saveExport
├─ scripts/
│  └─ start-electron.mjs       # 构建后的 Electron 启动器（清理外层 ELECTRON_RUN_AS_NODE）
├─ src/
│  ├─ App.tsx                  # 渲染层状态、历史、导入导出、快捷键、自动保存
│  ├─ main.tsx
│  ├─ desktop.d.ts             # window.recipeLoom 类型
│  ├─ types.ts
│  ├─ styles.css               # 深色 + 浅色两套主题
│  ├─ data/sample.ts           # 9 个配方 / 9 种物品的示例
│  ├─ lib/
│  │  ├─ model.ts              # 卡片几何、同步、可见性、连线、布局、备份校验
│  │  ├─ exportImage.ts        # PNG 2× 离屏渲染
│  │  ├─ storage.ts            # 本地存储读写
│  │  └─ theme.ts
│  └─ components/              # 画布、侧栏、检查器、弹窗、菜单、小地图等
├─ tests/electron-smoke.mjs    # 真实 Electron 窗口冒烟测试（29 项）
├─ build/                      # 应用图标：PNG / ICO / 各种尺寸
├─ public/favicon.svg          # 页面图标源文件
├─ docs/screenshots/           # 真实 Electron 窗口截图
├─ electron-builder.yml        # NSIS / DMG / AppImage 打包配置
├─ vite.config.ts              # Vite 构建配置 + 注入 CSP
├─ LICENSE                     # MIT License
└─ package.json
```

`dist/`（渲染层构建）、`release/`（electron-builder 产物）、`node_modules/`、`.cache/`、`.tmp/`、`.npm-cache/` 为生成物，不提交 Git。

---

## 测试

```bash
npm run typecheck
npm run test:electron       # npm run build 之后运行 tests/electron-smoke.mjs
```

`test:electron` 用 Playwright 的 Electron 驱动启动**真实主进程与窗口**，当前 29 项检查覆盖：

- 窗口从 `dist/index.html` 加载、标题与示例画布（9 配方 / 9 物品 / 19 连线）；
- preload 桥接可用、渲染层没有 `require` / `process`、生产 CSP 不含内联脚本；
- 自绘无边框标题栏：内容区与窗口边界一致、顶栏为拖动区且输入框 / 标签页 / 窗口按钮为 `no-drag`、三个窗口按钮的可访问名称正确；
- 点击自绘按钮真实最小化并恢复、最大化后按钮切换为还原状态、还原后切回最大化状态、点击自绘关闭按钮退出应用；
- 应用菜单数据（macOS 全局菜单与快捷键角色使用）仍注册，编辑菜单不抢占画布的撤销；
- JSON 与 PNG 通过原生保存 IPC 写入文件（验证内容、文件头、2× PNG 尺寸与默认文件名）；
- 取消保存返回 `{ saved: false }`，主进程拒绝非法导出类型；
- 主题切换、`pagehide` 同步保存、重启后项目名称 / 主题 / 画布保持。

设置 `RECIPE_LOOM_SMOKE_EXECUTABLE=release/win-unpacked/Recipe Loom.exe` 可把同一套检查指向打包后的可执行文件，已验证 asar 打包产物同样通过 29 项检查。

---

## 许可证

[MIT License](LICENSE) · Copyright © 2026 Kide-Lee

仓库：<https://github.com/Kide-Lee/recipe-loom>
