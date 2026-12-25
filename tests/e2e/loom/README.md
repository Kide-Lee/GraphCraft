# loom E2E：按功能拆分的真实 Electron 套件与增量运行器

原 `tests/loom-smoke.mjs`（3265 行、23 个段落、82 个检查）已拆为 `suites/` 下 **10 个可独立运行的功能套件**。它们仍是原来的真实 Electron + Playwright 端到端测试：真实主进程 / preload / 窗口、真实 UI 点击、真实 IPC 与文件；没有 mock 应用逻辑，也没有删减 / 弱化断言、等待或超时。

canonical 总数 = **82**：81 个显式检查 + 1 个共享渲染守卫（原段 23）。守卫在每个套件末尾各跑一次；套件局部结果包含自己的守卫（例如 `boot-builder` 局部 11 项），runner 按 canonical id `guard:renderer` 去重，全量只算一次。

```
run.mjs + manifest.mjs            增量选择 / 并发调度 / 汇总 / 静态自检
  └─ suites/<id>.mjs              每套独立 node 子进程；套件内 check 严格串行
       └─ harness.mjs            显式 ctx、reporter、失败截图、Electron session、dialog stub、
                                 等待 / UI 动作 / persistence / fixture materialize
```

## 套件表

| 套件 id | 原段落（check 数） | 本套局部含守卫 | 真实流程前置 / 种子 | 产出 | docs |
|---|---|---:|---|---|---|
| `boot-builder` | 1,2,3（10） | 11 | (a) 全新空 userData，真实 UI 首启：空画布 → 铁矿石 / 铜矿石 / 木材 → 「测试枚举」8 字段 + cardFields | 写仓库 `after-03-schema.json`（仅 `--update-fixtures`） | 不写（31 写套件 temp） |
| `inspector-fields` | 4,5（13） | 14 | `after-03-schema.json` 复制到套件 temp → 真实「打开工程」UI 打开副本 | — | 不写 |
| `sample-drag` | 6,7（6） | 7 | (a) 真实菜单「打开示例文件」；段 6 自己载入，只选 7 时 setup 先载入 | 写仓库 `after-07-drag.json` + `seeds.meta.json` 的 `dragSheetName` | 不写（30 写套件 temp） |
| `table-width` | 8,13（10） | 11 | `after-07-drag.json` 复制 → 真实 UI 打开；段 8 后直接 13（13 依赖段 8 写出的列序） | 在段 8 后、段 13 前截取仓库 `after-08-table.json` | 不写（32/33 写套件 temp） |
| `refs-copy` | 9（5） | 6 | `after-08-table.json` 复制 → 真实 UI 打开 | 写仓库 `after-09-refs.json` | 不写 |
| `file-lifecycle` | 10,11,12（12） | 13 | `after-09-refs.json` 复制 → 真实 UI 打开；段 10 导出并绑定、写回、PNG；段 12 真实点关闭 + 同 userData 二次启动 | 仅套件 temp `export-v2.json/.png`；34 写套件 temp | 不写 |
| `rail-responsive` | 14,15,16（9） | 10 | (a) setup 真实载示例；14 量 900px 窄窗；15 自己恢复 1440×900 并重载干净示例；16 依赖 15 后的干净示例 | — | 不写 |
| `inspector-inline-ticks` | 17,20（6） | 7 | (a) setup 真实载干净示例；17 改科技元素名；20 切回配方图并新建科技字段 | — | 不写 |
| `creation-multiselect` | 18,19（6） | 7 | (a) setup 真实载干净示例；19 自建空页、卡片与两张表格 | — | 不写 |
| `docs-css` | 21,22（4） | 5 | 启动后固定主题初值 `dark` 再 reload；21 真实菜单载入示例；22 CSS 层叠 / 布局守卫 | **唯一写 docs**：终稿 30/32/33/34 | 默认写 `docs/screenshots`；`--no-docs` 写套件 temp 仍校验 |

段落与 check 名称的单一事实来源是 `manifest.mjs` 的 `SECTIONS` / `SUITES`；`--list --json` 可机读。套件内 `runSection(id, title, fn)` 必须与 manifest 完全一致，`--self-check` 会核对。

## 命令

```bash
npm run test:e2e -- --list                       # 只列 manifest + 段落 + 种子 + docs 目标；不构建、不启动 Electron
npm run test:e2e -- --list --json                # 机读 manifest（含 sourceRules）
npm run test:e2e -- --self-check [--json]        # 静态自检：82 canonical / id 唯一 / 1–23 段落恰属一处 / 套件文件与 check 对齐 / 映射不遗漏

npm run test:e2e -- --all                        # 构建一次 → 全量 10 套件（默认套件级并发）
npm run test:e2e -- --all --no-build             # dist 已最新时跳过构建
npm run test:e2e -- table-width refs-copy        # 构建一次后只跑指定套件（默认并发）
npm run test:e2e -- table-width --only 13        # 段 13 自动闭包到 requires 的段 8（+ 始终附守卫）
npm run test:e2e -- table-width --only 8         # 只选段 8
npm run test:e2e -- file-lifecycle --only 12     # 自动带 10、11
npm run test:e2e -- inspector-fields --only 5    # 自动带 4
npm run test:e2e -- boot-builder --only 3        # 自动带 2
npm run test:e2e -- --changed src/loom/theme.ts  # 只跑映射到的套件（见下）
npm run test:e2e -- --changed                    # 自动取 git status / diff（含 untracked）
npm run test:e2e -- --all --jobs 4               # 显式并发度；--concurrency 4 是别名
npm run test:e2e -- --all --jobs 1               # 完全串行回退（资源受限 / 排障 / 时序不稳定）
npm run test:e2e -- --all --show                 # 透传 --show（GRAPHCRAFT_HEADLESS=0，显示窗口）
npm run test:e2e -- --all --no-docs              # docs-css 截图写 temp、不写 docs，仍执行校验
npm run test:e2e -- --all --json                 # stdout 只有 JSON（套件日志被收进 JSON/不污染 stdout）
npm run test:e2e -- --update-fixtures [--no-build]   # 仅生产者链，串行重生成四份仓库 fixtures
npm run test:electron                            # build && node tests/loom-smoke.mjs（兼容旧命令）
node tests/loom-smoke.mjs [--show ...]           # 薄兼容入口：假定 dist 已构建，转发 --all --no-build
```

- **不带参数**只打印用法并 **exit 2**，避免误跑全量；未知套件 / 未知段落 / 非法 `--jobs` / 非法组合也 exit 2；测试或构建失败 exit 1；通过或 `--changed` 明确无 E2E 关联 exit 0。
- `--all` 会先**构建一次**（`npm run build`），再启动套件；`--no-build` 自行确保 dist 最新。显式套件 / `--changed` / `--only` 同样默认构建一次。
- `--only` 是**段落级**（不是 check 级）。它只能在所属套件内工作并自动带 `requires`：13→8、5→4、11→10、12→10,11、16→15、3→2。`--only` 带 `--all` 时自动缩到闭包所属套件；不带任何套件选择时按段落归属推断并打印推荐显式写法。段 23 是共享守卫，始终自动尾附：单独 `--only 23` 报 usage 并 exit 2，与其他段同列会被忽略（守卫不会重复）。若相邻前置跨套件则报错（当前 manifest 的 requires 全部同套）。
- `--update-fixtures` 不能与 `--only` 同用；它会强制串行（覆盖 `--jobs`），且仅写仓库 fixtures，不触碰 `docs/`。

## 源码 / fixture → 套件映射（`--changed`）

`manifest.mjs` 的 `SOURCE_RULES` 按优先级匹配，每个路径命中**第一条**规则的套件列表（规则可含多个套件，取并集）。`--changed` 会逐路径打印规则 id 与命中原因。核心原则是**宁可多跑**；映射只是启发式，不是行为安全证明。

| 改动类别（真实路径以 manifest globs 为准） | 套件 |
|---|---|
| 应用外壳 / 模型 / IPC：`src/loom/App.tsx`、`src/main.tsx`、`document.ts`、`schema.ts`、`serialize.ts`、`types.ts`、`fieldTypes.ts`、`geometry.ts`、`storage.ts`、`src/application/**`、`electron/**`、全局 `src/styles/tokens.css`、`src/styles.css`、`src/workspace.css`、`package.json` / lock、`vite.config.*`、`src/**` / `scripts/**` 中未特定映射文件、`dist/**` | **全量** |
| 检查器字段控件：`src/loom/components/fields/**` | `inspector-fields`、`inspector-inline-ticks` |
| 检查器外壳 / 布局：`Inspector.tsx`、`inspector.css` | `inspector-fields`、`inspector-inline-ticks`、`rail-responsive`、`docs-css` |
| 左栏 / 枚举设置 / 字段设置 / 分类：`Rail.tsx`、`Sidebar.tsx`、`EnumSettingsPanel.tsx`、`components/field-settings/**`、`resource.ts` | `boot-builder`、`inspector-fields`、`sample-drag`、`inspector-inline-ticks`、`rail-responsive` |
| 左栏 / 枚举设置 CSS：`nav.css`、`enum-settings.css` | 同上 + `docs-css` |
| 表格：`TableCard.tsx`、`TableDictCell.tsx`、`TableScalarCell.tsx`、`TableSettingsPopover.tsx`、`useLiftReorder.ts`、`table.css` | `table-width`、`creation-multiselect`、`rail-responsive`、`docs-css`（表格多选、窄窗布局与 docs 截图兼容性；比最小集更保守） |
| 画布交互：`Canvas.tsx`、`ElementCard.tsx`、`CreateMenu.tsx`、`ReferenceChooser.tsx`、`SheetTabs.tsx`、`BottomBar.tsx`、`edgePresentation.ts`、`edge.css`、`canvas.css` | `sample-drag`、`refs-copy`、`creation-multiselect`、`rail-responsive`、`docs-css` |
| `TopBar.tsx` | `boot-builder`、`sample-drag`、`file-lifecycle`、`docs-css` |
| `sample.ts` | 除 `boot-builder`、`inspector-fields` 外的全部 8 套（它们不读示例） |
| `theme.ts` | `file-lifecycle`、`docs-css` |
| `png.ts` | `file-lifecycle` |
| `tests/fixtures/loom/after-03-schema.json` | `inspector-fields` |
| `tests/fixtures/loom/after-07-drag.json` | `table-width` |
| `tests/fixtures/loom/after-08-table.json` | `refs-copy` |
| `tests/fixtures/loom/after-09-refs.json` | `file-lifecycle` |
| `tests/fixtures/loom/seeds.meta.json` | `file-lifecycle`、`table-width`、`refs-copy`（后两者重生成时保留 meta） |
| 明确无 E2E 关联：`docs/**`、任意 `*.md`、`skills/**`、`tests/**`（fixture 规则优先）、`.tmp/**`、`.cache/**`、`.npm-cache/**`、release/build 本地产物 | 无（exit 0，不构建、不启动 Electron） |
| 任何其他未知路径（未命中以上规则） | **全量**（打印「未知保守全量」） |

`--changed` 无路径参数时自动读 `git status --porcelain` + `git diff --name-only`（含 staged / untracked；重命名取新路径）；取不到 git 信息时打印原因并保守全量。注意它会包含工作树里所有未提交改动（包括别人的），提交前仍必须 `--all`。

**现有映射不覆盖的 E2E 基建自身改动**（`tests/e2e/loom/**`、`tests/loom-smoke.mjs`、runner/manifest/harness）被 `tests/**` 明确归为「无 E2E 关联」，不会自动触发套件；改它们之后必须 `--self-check` 并手工跑全量。改 `package.json` 的 build 或依赖路径则映射全量。

## Fixtures：真实流程种子（`tests/fixtures/loom/`）

四份受版本控制的模板均由真实通过的 Electron 流程截取 `storedRecord().file`（localStorage 中的文件快照，不是外层 `savedAt` / `projectPath`，不手编、不取旧 `.tmp` 终态）：

| 模板 | 生产者 / 截取时机 | 内容（真实流程结果） |
|---|---|---|
| `after-03-schema.json` | `boot-builder` 段 3 后 | 空页 + 物品 铁矿石 / 铜矿石 / 木材 + 「测试枚举」完整 schema / 默认值 / cardFields；无测试枚举枚举项之外的元素 |
| `after-07-drag.json` | `sample-drag` 段 7 后 | 干净示例 + 动态第三页（`dragSheetName`）+ 实验矿 / 实验矿2 / 实验配方 + 双向引用 |
| `after-08-table.json` | `table-width` **段 8 后、段 13 前** | after-07 + 列序（`类型` 第 2）/ 行序 / `铁板熔炼.配方原料.铁矿石=5` / hidden 复位 |
| `after-09-refs.json` | `refs-copy` 段 9 后 | after-08 + 自动扩展矿、`autoExtend=false`、各副本与引用 |
| `seeds.meta.json` | `sample-drag` 同次更新 | 动态 `dragSheetName`（第三页名）；后续生产者保留，`file-lifecycle` 用它校验第三页 |

- 模板中所有套件 / 临时 / 仓库根绝对路径会分别编码成 `__LOOM_ASSETS_DIR__`、`__LOOM_SUITE_TEMP__`、`__LOOM_REPO_ROOT__`（至少 `文件.rootPath` 是 `__LOOM_ASSETS_DIR__`）。反序列化只改这些占位符。
- **materialize**：消费者套件启动时把模板读成 JSON → 替换占位符为**自己**的路径（含 `loom-smoke`）→ 写 `.tmp/loom-smoke/<suiteId>/seed/<name>.json` → 必要时创建 `assets/art/icon.png`、`assets/chosen.png`（沿用 8 字节 PNG 签名）→ 通过真实 UI「打开」（`[aria-label="打开"]` + stub `openProjectPath` + 等 `storedRecord().projectPath` 绑定）打开**套件 temp 副本**。**绝不把仓库模板交给应用打开**，因此 autosave 不会写回仓库。`file-lifecycle` 的导出 JSON / PNG 也只在 `.tmp/loom-smoke/file-lifecycle/`。
- 默认任何套件都不写仓库 fixtures。缺模板时消费者报错并提示先跑生产链。

### 刷新 fixtures（显式）

```bash
# 推荐：先构建一次，再按输入→输出拓扑串行跑生产者链
npm run test:e2e -- --update-fixtures
# dist 已最新时
npm run test:e2e -- --update-fixtures --no-build
# 单独生产一个（消费者仍需已有上游模板；boot-builder 不依赖上游）
npm run test:e2e -- boot-builder --update-fixtures
# 直跑套件文件同样支持（假定 dist 已构建）
node tests/e2e/loom/suites/sample-drag.mjs --update-fixtures
```

- 无套件参数的 `--update-fixtures` 只选生产者链，顺序固定 `boot-builder → sample-drag → table-width → refs-copy`，并且 **强制 `--jobs 1`**（覆盖 `--jobs`），避免下游读到半写 / 旧模板。`--all --update-fixtures` 也会先串行刷新生产者链再串行跑其余套件。
- 截取在流程内完成（例如 table-width 在段 8 后立即 `captureFixture`，随后才跑段 13），但落盘延后到该套件**包含共享守卫在内的所有检查通过**之后；任何失败都不会写仓库，旧模板保持。guard 通过前 `result.json` / `run.log` 先落套件 temp。
- 等价环境变量：`LOOM_UPDATE_FIXTURES=1`（直接套件入口也支持）、`LOOM_ONLY=8,13`、`LOOM_SHOW=1`、`LOOM_NO_DOCS=1`。
- 刷新后应至少重跑全部消费者并最终 `--all`；不要提交手改模板。`--self-check` 会提示尚未生成的 fixtures / meta。

## 并行调度（套件级 worker pool）

- `--all` 和多套件默认并行：**每个套件仍是独立 node 子进程、独立 `.tmp/loom-smoke/<suiteId>/`（userData/assets/shots/seed/导出/结果）**；共享同一 Electron 实例内的 check 永不并行，套件内部按 manifest 顺序串行。
- 默认并发度 `min(4, max(2, 可用核数 - 1))`（本机 12 核 → 4）；`--jobs N` / `--concurrency N` 可调（N≥1 整数）。`--jobs 1` 完全串行，是资源受限 / 排障 / 并发下疑似时序抖动时的回退。
- worker pool 最多同时运行 N 套；各子进程 stdout/stderr 由 runner 缓冲，**按选择顺序在整套结束时成块输出**（不交错）；`--json` 时 stdout 只有最终 JSON 汇总。同时每个子进程从 prepare 起就把自己的 stdout/stderr 增量写 `<suiteTemp>/run.log`，即使挂起 / 被杀也能看到已执行日志。
- 汇总顺序稳定：所选套件按 manifest 顺序；`--update-fixtures` 时生产者先按链顺序、其余在后。canonical 按 id 去重，缺失的期望 id 记为失败；任一子进程非零退出、缺少 result.json、失败 canonical 或失败套件都会使整体 exit 1。每套打印局部通过 / 失败 / 总数与耗时；runner 打印 per-suite、canonical 总计、失败套件、并发度与总耗时。
- 风险与注意：并发 Electron 会同时占多份内存 / GPU / 合成器；调高 `--jobs` 或机器繁忙时，鼠标拖拽、自动保存 420ms 防抖、toast 3200ms 及负向观察窗口（927/942/1419/500ms 等）更容易受调度延迟影响。遇到并发下不稳定，首选降 `--jobs` 或 `--jobs 1` 复测并定位真实原因；严禁放宽断言 / 缩短等待。`--show` 并发会同时出现多个窗口，人工观察建议配 `--jobs 1`。

## 截图与失败诊断

- **只有 `docs-css`（段 21/22）** 默认把终稿 `30-v2-canvas.png`、`32-v2-table.png`、`33-v2-table-dict.png`、`34-v2-theme.png` 写入 `docs/screenshots/`。`--no-docs` 时它们写 `.tmp/loom-smoke/docs-css/shots/` 并仍做 PNG 字节头 / 尺寸 / 内容相关检查（不是跳过）。
- 其他套件的中间截图一律写自己的套件 temp（`.tmp/loom-smoke/<suiteId>/shots/`；`boot-builder` 的 `31-v2-enum-settings.png` 沿用原参数写套件 temp 根，仍然只在 `.tmp/loom-smoke/boot-builder/`）：`sample-drag` 的 30、`table-width` 的 32/33、`file-lifecycle` 的 34（主题）不会覆盖 docs 终稿。
- `docs-css` 单独启动时先固定 `localStorage['recipe-loom:theme']='dark'` 并 reload，使 30/32/33 保持深色基线，再由段 21 末尾的 `.theme-toggle` 切到浅色 34；不依赖系统主题，也不依赖前面套件的 localStorage。
- 失败截图 / 日志：`<suiteTemp>/fail-NN-<slug>.png`（check 失败，slug 为原规则截 48 字符）、`fail-section-N.png`（段落中断）、`fatal.png`（套件致命错误）、`result.json`（结构化结果，runner 读取）、`run.log`（本次子进程完整 stdout/stderr）。失败清单与原汇总逻辑保留；任何失败 exit 1。
- 每套 `.tmp/loom-smoke/<suiteId>/` 下的 `user-data`、`assets`、`seed`、`shots`、`export-v2.*` 在开跑时由 harness 清空重建，不会复用别的套件的状态。

## AI 增量选测推荐流程

1. 不确定影响面：`npm run test:e2e -- --list`（不构建不启动），看套件表 / 段落闭包 / 路由。
2. 改完代码：先 `npm run test:e2e -- --changed <改的文件...>`；或按功能直接选套件，如 `npm run test:e2e -- table-width --only 13`。刚构建过加 `--no-build`。runner 会构建一次再只跑所选。
3. 失败：读终端缓冲输出、套件 temp 的 `run.log`、`result.json` 和失败截图；定位真正原因后再修。不要用删断言 / 缩小等待 / 跳过套件来变绿。
4. 改动落在公共文件（App / document / schema / serialize / types / fieldTypes / geometry / storage / application / electron / tokens / 全局 CSS / sample 多数 / 构建依赖）或命中多个域：直接 `npm run test:e2e -- --all`。
5. 改的是 runner / harness / manifest / 套件自身 / fixtures 生产链：`npm run test:e2e -- --self-check`，并跑 `--all`（fixtures 先 `--update-fixtures`）。
6. 提交前、发布前、合并前、跨领域或不确定时：必须 `npm run test:e2e -- --all`（或 `--no-build` 仅当 dist 确认最新）；全量通过且 output 显示 canonical 82 才算完成。只跑部分套件不能声称全量通过。
7. 监控并发：全量默认并行，如果出现拖拽 / 时序不稳定，先 `--jobs 1` 对比并读对应 `run.log` / 失败截图，确认原因；不要默认把偶发失败当通过。

## 实测记录

### 逐套独立运行（早期逐套验证）

以下为 2026-12-25 在主会话 Windows 上、dist 由 `npm run build` 构建后，各套件用真实 Electron 逐套独立运行的实测（`--no-build`）：

| 套件 | 本套结果（显式 + 本套共享守卫） | 耗时 |
|---|---:|---:|
| `boot-builder`（生产者，`--update-fixtures`） | 11/11 | 143.4s |
| `inspector-fields` | 14/14 | 67.7s |
| `sample-drag`（生产者，`--update-fixtures`） | 7/7 | 86.4s |
| `table-width`（生产者，`--update-fixtures`） | 11/11 | 101.5s |
| `refs-copy`（生产者，`--update-fixtures`） | 6/6 | 41.5s |
| `file-lifecycle`（含真实关闭 + 二次启动） | 13/13 | 102.6s |
| `rail-responsive` | 10/10 | 96.7s |
| `inspector-inline-ticks` | 7/7 | 56.4s |
| `creation-multiselect` | 7/7 | 74.7s |
| `docs-css` | 5/5 | 51.9s |

上表是逐套独立运行的实测值（部分生产者带 `--update-fixtures`），不是下面全量运行里的单套耗时。每套局部合计含各自守卫；canonical 去重后的全量总数是 82（81 显式 + 1 守卫）。

### 全量运行：并行与串行对照

测量环境同上（2026-12-25，主会话 Windows，`--no-build`，dist 已由 `npm run build` 构建）。两次全量运行各套件的实测耗时：

| 套件 | 并行全量 `--jobs 4` 单套耗时 | 串行全量 `--jobs 1` 单套耗时 |
|---|---:|---:|
| `boot-builder` | 143.8s | 143.7s |
| `inspector-fields` | 69.0s | 68.4s |
| `sample-drag` | 86.8s | 86.1s |
| `table-width` | 102.2s | 101.6s |
| `refs-copy` | 41.6s | 41.5s |
| `file-lifecycle` | 102.7s | 102.8s |
| `rail-responsive` | 96.7s | 96.8s |
| `inspector-inline-ticks` | 56.5s | 56.5s |
| `creation-multiselect` | 74.7s | 74.6s |
| `docs-css` | 51.0s | 50.9s |

- **并行全量**：`node tests/e2e/loom/run.mjs --all --jobs 4 --no-build` → canonical **82/82 通过**（0 失败），exit 0，墙钟 **218.5s**（约 3 分 39 秒）。
- **串行全量**：`node tests/e2e/loom/run.mjs --all --jobs 1 --no-build` → canonical **82/82 通过**（0 失败），exit 0，墙钟 **823.4s**（约 13 分 43 秒）。
- **对照**：并行 218.5s vs 串行 823.4s，提速约 **3.77 倍**，节省 604.9s（约 **10 分 5 秒**，**73.5%**）。

每套局部合计含各自守卫；canonical 去重后的全量总数是 82（81 显式 + 1 守卫）。并行墙钟由最慢套件（`boot-builder`）决定，不是单套耗时之和。

### 截图 SHA-256（改前快照）

`docs-css` 每次全量都会重写 `docs/screenshots/30-v2-canvas.png`、`32-v2-table.png`、`33-v2-table-dict.png`、`34-v2-theme.png` 这 4 张图。重拍后 hash 每次可能不同（Chromium 重渲染非字节确定），主会话实测多次重拍后各不相同，因此不记录任何一次重拍结果、也不把某次快照称为“最终”；重拍后以工作树中的实际文件为准。`31-v2-enum-settings.png` 不由 `docs-css` 写入（由 `boot-builder` 写自己的套件 temp），全量重拍不写它，实测也没有变化。下表只保留**改前（git HEAD）SHA-256** 作为历史快照：

| 文件 | 改前（git HEAD）SHA-256 |
|---|---|
| 30-v2-canvas.png | `398A8E624CCF853E6174AF3477E51A6FE238F1620DF0BD67BAC63716B4E48267` |
| 31-v2-enum-settings.png | `ABBCC6B735C4060225DFA5C0BE3C2E0A85B1DA05F99E072A8A18D85390DB4D54` |
| 32-v2-table.png | `0D551266CACA280DFE48F2C45BD484177DB6E23BFC9825678B2DF03EC323070C` |
| 33-v2-table-dict.png | `3D26608D9A405A44D638F654FD4F8B9B0F29C74C8E77AAFDEF29F76D28D2446B` |
| 34-v2-theme.png | `27FDE749FAA1DA9173F9DE0B524E6962A1107BA84CE60A994A2D6CEFA59AF777` |
