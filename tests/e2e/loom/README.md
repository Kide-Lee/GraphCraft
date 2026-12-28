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
npm run test:e2e -- --all --show                 # 透传 --show（GRAPHCRAFT_HEADLESS=0，窗口可见且聚焦；默认是映射窗口但不抢焦点）
LOOM_HIDDEN=1 npm run test:e2e -- --all --no-build  # 旧隐藏窗口回退（慢，仅排障 / 对比用）
LOOM_PROFILE=1 npm run test:e2e -- refs-copy --jobs 1  # 逐 check 墙钟（仅输出，不改行为）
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
- 环境变量：`LOOM_UPDATE_FIXTURES=1`、`LOOM_ONLY=8,13`、`LOOM_NO_DOCS=1`、`LOOM_SHOW=1` 只在**直接套件入口**（`node tests/e2e/loom/suites/<suite>.mjs ...`）生效——runner 会清掉子进程环境里的这些变量、再按 CLI flags 重注入，所以 runner 层请用 `--update-fixtures` / `--only` / `--no-docs` / `--show`（例如 `LOOM_SHOW=1 npm run test:e2e -- ...` 在 runner 层不生效）。`LOOM_HIDDEN=1`、`LOOM_PROFILE=1` 不经 runner 清理，经 runner 透传有效（已实测）。
- 刷新后应至少重跑全部消费者并最终 `--all`；不要提交手改模板。`--self-check` 会提示尚未生成的 fixtures / meta。

## 窗口策略（重要）

- 默认 `windowMode=inactive`（mapped-inactive）：Electron 仍以 headless（`GRAPHCRAFT_HEADLESS=1`，不 `win.show()`）启动；harness 在页面渲染出 `.topbar` 后调用 `BrowserWindow.showInactive()` 把窗口映射到显示上，**不抢焦点**。原因：隐藏窗口的合成器不出帧，Chromium 把渲染器 rAF 节流到约 **1fps**；Playwright 的 `locator.click` 可操作性稳定检查要等两个真实 rAF，因此**每个 click 约 2.0s**。映射后 rAF 恢复持续出帧（本机实测约 120fps），click 降到约 **20ms**；这是最大的单项提速来源（单套 `boot-builder` 130.2s → 12.7s、`refs-copy` 39.7s → 7.1s，全量 213.3s → 19.2s）。窗口映射之后再完成固定等待的 A/B 条件等待替换，全量快峰进一步降到 **15.5–15.9s**（偶发 PNG 导出产品慢峰约 21s，见下节与「实测记录」）。
- 可见性：映射后测试窗口会**真实出现在桌面上但不抢焦点**；并发 N 套时会有 N 个窗口（可能重叠）。预期 Xvfb 等无真实桌面的虚拟显示下看不到窗口，但是否同样不影响行为与耗时**本轮未在 Xvfb 上实测**（本轮 `DISPLAY=:1` 是真实 X 输出 DP-0 2560×1440）；本机 Linux/X11 实测并发 8 个映射窗口仍保持高速（`boot-builder` 15.8s vs 单套 12.7s），未观察到遮挡回退。Windows / macOS 的原生遮挡检测未实测；Playwright 已带 `--disable-backgrounding-occluded-windows`。
- `--show` 行为不变：`GRAPHCRAFT_HEADLESS=0`，窗口可见且聚焦；人工观察建议配 `--jobs 1`（并发会同时出现多个聚焦窗口）。runner 层只认 `--show`：`run.mjs` 的 `envBase` 会 `delete LOOM_SHOW` 且只在 `--show` 时重注入，因此 `LOOM_SHOW=1 npm run test:e2e -- ...` 在 runner 层不生效；`LOOM_SHOW=1` 仅在直接套件入口（`node tests/e2e/loom/suites/<suite>.mjs`）生效。
- 冲突语义：`--show` 与 `LOOM_HIDDEN=1` 同时存在时 **`--show` 优先**（`parseWindowMode` 先判 show；实测见 `.tmp/optimization/review-env-conflict-show-hidden.log`）。
- 需要旧「窗口完全不显示」行为时用 `LOOM_HIDDEN=1`（或 `true`）：回退到旧隐藏路径，慢（`refs-copy --jobs 1` 实测约 39.9s；只在确需无窗口外观 / 排障对比时用）。环境变量非法 / 空值按未设置处理，仍走默认 inactive。
- `LOOM_PROFILE=1`（opt-in）：在每个 check 的 `result.json` → `results[].ms` 记录墙钟并打印逐 check 耗时表；`summary.options.profile` 与 `profile.checkMsTotal` 随之出现。默认关闭，不改变断言或等待。
- 这个策略**只改窗口映射时机**：不改断言、等待、超时、IPC、dialog stub、文件流程，也未改 `electron/main.cjs` 主进程代码；窗口策略的改动集中在 `tests/e2e/loom/harness.mjs`（固定等待的条件化是后续独立改动，见下节）。
- 虚拟时钟（`page.clock` pump）实验结论为负、代码已整体回退（见「实测记录」）；当前没有任何时钟 mock 开关。

## 固定等待与条件等待（A/B 替换）

- 评估：原 `tests/e2e/loom` 的 **79 处** `waitForTimeout` 按风险分三类：**A 36 处**（已有条件后的纯缓冲 / 可直接等 DOM 终态）、**B 35 处**（动画、布局、拖拽、截图稳定，需要合适条件）、**C 8 处**（必须保留真实时间的负向观察窗口）。逐处评估见 `.tmp/optimization/waits-eval-helper.md`（harness）与 `.tmp/optimization/waits-eval-suite.md`（suites），替换 diff 存档 `.tmp/optimization/ab-review-harness.diff` / `ab-review-suites.diff`。本轮已把 A / B 中可等价替换的基本全部改为**带超时的条件等待**；只改等待方式，没有改任何断言 / check / 期望值 / 超时上限，`canonical` 仍是 82，`src/` 与 `electron/` 未改。
- harness 新增内部 helper（测试工具，不在产品代码里）：
  - `waitForNextPaint(legacyFallbackMs)`：等两个真实 rAF（双帧）；隐藏窗口的 rAF 被节流到 ~1fps 时最多回退到旧固定等待时长，保证旧模式下不会更慢。
  - `waitForCanvasLayoutStable(description, timeoutMs, legacyFallbackMs)`：画布卡片 / 表格全部 bbox 的布局签名连续两次采样一致，且没有进行中的拖拽 / 连线（`is-card-dragging` / `is-connecting` / `.is-dragging`），再等双帧。
  - `waitForStableLocatorBox(locator, ...)`：目标元素 boundingBox 连续两次采样一致，再等双帧。
  - `waitForFiniteAnimationsFinished(locator, ...)`：目标子树内 CSS 动画 / 过渡全部 finished（`iterations === Infinity` 的无限循环动画忽略）；先过两帧确保刚触发的动画已开始。
- 替换类别（A/B 的代表）：
  - 纯缓冲 / 已有条件之后 → 双帧：`waitForNextPaint(旧时长)`（如 `waitForAppReady`、`waitForRailCollapsed`、`addFieldInSettings`、`fillSettingsNumber`、`moveDecimalSlider` 等）。
  - 具体 DOM 终态：字段行 / 控件可见、`create-menu` 或 `inspector` detached、`tick-input` 数量正确、标签激活 / 新页成为当前页、侧栏 `is-hidden`、`aria-pressed` 等，用 `locator.waitFor` / `waitFor`（带 2–8s 超时）。
  - CSS 动画：截图前等 `getAnimations()` 中有限时长动画 finished（`docs-css` / `rail-responsive` 的本地 `settleAnimations`；`rail-responsive` 原固定 250ms 短于 `panelIn` 260ms，这是**修正隐患**，不是放宽）。
  - 拖拽 / 排序 / 右键新建：等 DOM 顺序或画布 / 元素 bbox 连续两次一致（`waitForCanvasLayoutStable` / `waitForStableLocatorBox`）。
  - 窗口尺寸 / 截图：等 `innerWidth/innerHeight` 等于目标尺寸再等双帧；截图前等 toast detached / 动画完成。
  - `file-lifecycle` 的两处 700ms（段 11 拖动后取重做基准、段 12 关闭前）改为等 `.save-state` 包含 `save-saved`（TopBar `saveStatus`），即真实持久化终态。
  - `clickCanvasBlank` 特例：该 helper 旧实现只等 120ms、**并不保证清空选中**，且实测坐标 (720,780) 可能点到 toast / 卡片；改成「选中已清空」会新增旧 helper 没有的强语义、可能引入误报。因此**撤回强条件**，只保留 `waitForNextPaint(120)`（双帧；隐藏窗口回退 120ms），与原语义一致。
- 保留的固定等待（当前源码仅剩 **11 处** `waitForTimeout` = C 类 8 + harness 3）：

| 位置 | 等待 | 为何保留 |
|---|---:|---|
| `boot-builder` 段 1 新增未分类元素后确认不自动打开设置 | 250ms | C 类负向观察窗口 |
| `rail-responsive` 段 16 删除当前小类后确认不自动打开设置 | 250ms | C 类负向观察窗口 |
| `creation-multiselect` 段 18 双击画布空白后确认不弹创建菜单 | 260ms | C 类负向观察窗口 |
| `creation-multiselect` 段 18 右键卡片后确认不弹创建菜单 | 280ms | C 类负向观察窗口 |
| `creation-multiselect` 段 18 右键表格后确认不弹创建菜单 | 280ms | C 类负向观察窗口 |
| `inspector-fields` 段 5 双击空白后确认不弹创建菜单 | 260ms | C 类负向观察窗口 |
| `refs-copy` 段 9 只读控件键入未知物品并回车后确认不创建 / 不写原料 | 500ms | C 类负向观察窗口 |
| `file-lifecycle` 段 10 打开旧 v1 失败后确认标题 / 卡片 / 文件未变 | 500ms | C 类负向观察窗口（并覆盖 autosave 420ms 防抖） |
| `harness.launchApp` 的 hidden / `--show` 分支启动缓冲 | 400ms | 默认 inactive 分支已用 `waitForNextPaint(400)`；hidden 的 rAF 被节流只能回退旧时长，`--show` 保留旧启动缓冲 |
| `harness.switchSheet` 标签激活后 | 180ms | 该 sheet 画布内容重渲染无可单点观测的终态（懒加载），保留原缓冲 |
| `harness.shiftClickCard` | 200ms | 当前 **0 调用**（未使用）；将来启用应改为选中态条件 |

- 产品计时未动：toast 3200 / 6000ms、autosave 420ms 防抖等属于应用行为，不是测试等待；依赖它们的断言 / 超时保持不变。
- 复测方法：
  - 默认全量：`node tests/e2e/loom/run.mjs --all --no-build --no-docs`（默认 8 + mapped-inactive；本机快峰 15.5–15.9s，偶发 PNG 慢峰约 21s，均 82/82）。
  - 逐 check 耗时：`LOOM_PROFILE=1 node tests/e2e/loom/run.mjs <suite|--all> --no-build --no-docs [--jobs 1]`，看 `result.json` → `results[].ms`。注意 `file-lifecycle` 的 PNG 导出产品步骤存在 ~0.4s 与 ~7s 双峰（慢峰时该 check 约 7s），是产品耗时不是等待回归。
  - 回退 / 显示 / 串行回归：`LOOM_HIDDEN=1 ... refs-copy --jobs 1`（约 40s）、`LOOM_HIDDEN=1 ... docs-css --jobs 1`（约 51s）、`--show ... refs-copy --jobs 1`（约 6s）、`--jobs 1 refs-copy table-width`（约 11s）；见「实测记录」。

## 并行调度（套件级 worker pool）

- `--all` 和多套件默认并行：**每个套件仍是独立 node 子进程、独立 `.tmp/loom-smoke/<suiteId>/`（userData/assets/shots/seed/导出/结果）**；共享同一 Electron 实例内的 check 永不并行，套件内部按 manifest 顺序串行。
- 默认并发度按核数自适应并带内存保护：`min(min(8, max(2, 可用核数 - 2)), max(2, floor(总内存 GB / 2)))`（Linux 24 核 30GB → 8；低内存机器会被内存上限压低到至少 2）；`--jobs N` / `--concurrency N` 可调（N≥1 整数）。`--jobs 1` 完全串行，是资源受限 / 排障 / 并发下疑似时序抖动时的回退。
- LPT 启动顺序：`jobs > 1` 且非串行 / 非 `--update-fixtures` 时，worker pool 按各套件估算耗时（`manifest.mjs` 的 `SUITE_SECONDS` / `estimatedSec`）降序**稳定**启动，长套件先跑，同耗时保持选择顺序。当前权重取**上一轮（固定等待 A/B 替换前）** mapped-inactive 下单套 `--jobs 1` 实测（`file-lifecycle` 17.6s、`inspector-fields` 17.5s、`rail-responsive` 13.4s、`boot-builder` 13.1s、`docs-css` 10.8s、`creation-multiselect` 10.7s、`sample-drag` 9.6s、`inspector-inline-ticks` 8.6s、`refs-copy` 7.5s、`table-width` 6.6s）；它是随套件结构、等待与窗口策略变化的估算（**取一位小数，仅调度估算**），本轮条件等待替换后各套件实际耗时已下降、权值偏大，只保留相对顺序，套件结构或等待变化后应重测。该权重**仅用于调度排序**，不影响正确性、断言与等待语义。`--jobs 1` 与 `--update-fixtures` 生产者链保持原序。
- worker pool 最多同时运行 N 套；**LPT 只改变启动顺序**，各子进程 stdout/stderr 仍由 runner 缓冲，**按选择顺序（不是完成 / 启动顺序）在整套结束时成块输出**（不交错），`[i/n]` 编号、canonical 汇总与 `--json` 的套件顺序也都保持 manifest / 选择原序；`--json` 时 stdout 只有最终 JSON 汇总。同时每个子进程从 prepare 起就把自己的 stdout/stderr 增量写 `<suiteTemp>/run.log`，即使挂起 / 被杀也能看到已执行日志。
- 汇总顺序稳定：所选套件按 manifest 顺序；`--update-fixtures` 时生产者先按链顺序、其余在后。canonical 按 id 去重，缺失的期望 id 记为失败；任一子进程非零退出、缺少 result.json、失败 canonical 或失败套件都会使整体 exit 1。每套打印局部通过 / 失败 / 总数与耗时；runner 打印 per-suite、canonical 总计、失败套件、并发度与总耗时。
- 风险与注意：默认 mapped-inactive 会把测试窗口真实映射到桌面（不抢焦点；见「窗口策略」；Xvfb 等虚拟显示下是否不可见 / 行为是否一致本轮未实测）；`--show` 并发会同时出现多个聚焦窗口，人工观察建议配 `--jobs 1`。并发 Electron 仍会同时占多份内存 / GPU / 合成器；调高 `--jobs` 或机器繁忙时，鼠标拖拽、自动保存 420ms 防抖、toast 3200 / 6000ms 以及当前保留的 C 类负向观察窗口（`boot-builder` 2×250ms、`creation-multiselect` 260/280/280ms、`inspector-fields` 260ms、`refs-copy` 500ms、`file-lifecycle` 500ms）更容易受调度延迟影响。本轮 A/B 等待替换是等价条件替换（双 rAF / DOM 终态 / 动画完成 / bbox 稳定），这些负向窗口与产品时间未动；遇到并发下不稳定，首选降 `--jobs` 或 `--jobs 1` 复测并定位真实原因，严禁放宽断言 / 缩短等待。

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

### 条件等待替换后实测（mapped-inactive + jobs 8，2026-12-26）

环境：Linux 24 核 / 30GB 内存（debian 6.12，Node v24.18.0，`DISPLAY=:1`），dist 已构建，命令 `node tests/e2e/loom/run.mjs --all --no-build --no-docs`（默认 8 + mapped-inactive + LPT）。4 次均 canonical **82/82 通过**、exit 0；日志 `.tmp/optimization/ab-review-full-run1.log` … `ab-review-full-run4.log`。timer fix 后的最终验证又跑两次默认全量 = **15.96s / 21.18s**，亦均 82/82。

| 套件 | 上一轮记录值（mapped，19.2s） | run1（21.6s） | run2（15.45s） | run3（15.75s） | run4（15.77s） |
|---|---:|---:|---:|---:|---:|
| `file-lifecycle` | 18.9s | 21.6s | 15.2s | 15.6s | 15.4s |
| `inspector-fields` | 17.7s | 15.5s | 15.4s | 15.7s | 15.7s |
| `rail-responsive` | 15.0s | 10.8s | 10.2s | 11.1s | 10.9s |
| `boot-builder` | 15.8s | 13.2s | 13.7s | 13.6s | 13.8s |
| `docs-css` | 11.7s | 9.8s | 9.9s | 10.0s | 9.5s |
| `creation-multiselect` | 12.1s | 8.9s | 9.3s | 9.3s | 9.1s |
| `sample-drag` | 10.7s | 9.3s | 9.3s | 9.5s | 9.3s |
| `inspector-inline-ticks` | 10.0s | 8.7s | 8.9s | 8.9s | 9.0s |
| `refs-copy` | 8.5s | 6.4s | 6.5s | 6.3s | 6.7s |
| `table-width` | 7.5s | 5.5s | 5.4s | 5.5s | 5.4s |

- 墙钟呈两档：**快峰 15.5–15.9s**（run2 / run3 / run4：15.45s / 15.75s / 15.77s；最终验证 15.96s），**偶发 PNG 慢峰约 21s**（run1 21.6s；最终验证 21.18s）。差值全部来自 `file-lifecycle` 的产品步骤「导出 PNG 高清图」：`LOOM_PROFILE=1 file-lifecycle --jobs 1` 连跑 3 次套件 13.0s / 19.6s / 13.1s，PNG 导出 check 分别为 **403ms / 7015ms / 402ms**，其余 check 稳定（导出即绑定 ~2.2–2.4s、撤销卡片 ~1.6s 等）。因此 21.6s **不是冷启专属**：PNG 导出本身存在 ~0.4s 与 ~7s 双峰，撞到 7s 峰时 `file-lifecycle`≈19.6–21.6s、全量≈21.2–21.6s；撞到快峰时 `file-lifecycle`≈13–15.6s、全量≈15.5–15.9s。不是等待回归。
- 各套件均比上一轮下降，关键套件：`rail-responsive` 15.0s → 10.2–11.1s、`creation-multiselect` 12.1s → 8.9–9.3s、`boot-builder` 15.8s → 13.2–13.8s、`file-lifecycle` 18.9s → 快峰 13–15.6s（PNG 慢峰 19.6–21.6s）、`inspector-fields` 17.7s → 15.4–15.7s；`refs-copy` / `table-width` 也各降约 1–2s。
- 总对比：最初隐藏窗口 `--jobs 4` 基线 **213.3s** → 本轮快峰 **15.5–15.9s**（约 13.4–13.8 倍），偶发 PNG 慢峰约 21s 时约 10 倍；上一轮 mapped 18.9–19.2s → 本轮快峰 15.5–15.9s，再快约 **3.4s / ~18%**（19.2s → 15.5s 约 1.24 倍）。
- 回归验证（均 exit 0）：`LOOM_HIDDEN=1 ... refs-copy --jobs 1` → 6/6、40.1s（`ab-review-hidden-refs-copy.log`）；`LOOM_HIDDEN=1 ... docs-css --jobs 1` → 5/5、51.4s（`ab-review-hidden-docs-css.log`）；`--show ... refs-copy --jobs 1` → 6/6、6.0s（`ab-review-show-refs-copy.log`）；`--jobs 1 refs-copy table-width` → 16/16、10.9s（`ab-review-jobs1-refs-table.log`）；`table-width --only 13` → 11/11、5.0s（`ab-review-only13.log`）。
- 条件等待替换范围、保留的 C 类 8 处与 harness 3 处、`clickCanvasBlank` 特例见上节「固定等待与条件等待」；本轮没有改断言 / 超时上限，`SUITE_SECONDS` 仍为上一轮单套估算（未重算）。

### 上一轮：窗口映射后、条件等待替换前（mapped-inactive + jobs 8，2026-12-26）

环境：Linux 24 核 / 30GB 内存（debian 6.12，Node v24.18.0，`DISPLAY=:1`），dist 已构建，全部命令带 `--no-build --no-docs`；测量开始 / 结束时无其他 Electron / loom 进程。默认窗口策略 mapped-inactive（见「窗口策略」），并发度默认 8，LPT 启动顺序。权重来源是下表单套 `--jobs 1` 实测（取一位小数，仅调度估算；`node tests/e2e/loom/run.mjs <suite> --jobs 1 --no-build --no-docs`，日志 `.tmp/optimization/mapped-single-*.log`，汇总 `mapped-single-summary.log`）。

两次全量（`--all --no-build --no-docs`，clock-spike 实测，日志 `.tmp/optimization/window-inactive-all-jobs8.log` / `window-inactive-all-jobs8-run2.log`）：均 canonical **82/82 通过**、exit 0，墙钟 **19.7s / 19.2s**。权重更新后的回归复验（`mapped-all-jobs8-default.log`）：canonical **82/82 通过**、exit 0，墙钟 **18.9s**。

| 套件 | 单套 `--jobs 1`（权值来源） | 全量 run1（19.7s） | 全量 run2（19.2s） | 本次复验（18.9s） |
|---|---:|---:|---:|---:|
| `file-lifecycle` | 17.6s | 19.0s | 18.9s | 18.9s |
| `inspector-fields` | 17.5s | 18.1s | 17.7s | 18.3s |
| `rail-responsive` | 13.4s | 15.0s | 15.0s | 15.1s |
| `boot-builder` | 13.1s | 15.8s | 15.8s | 16.5s |
| `docs-css` | 10.8s | 11.6s | 11.7s | 11.6s |
| `creation-multiselect` | 10.7s | 12.1s | 12.1s | 12.5s |
| `sample-drag` | 9.6s | 10.5s | 10.7s | 10.9s |
| `inspector-inline-ticks` | 8.6s | 10.4s | 10.0s | 10.5s |
| `refs-copy` | 7.5s | 7.8s | 8.5s | 7.9s |
| `table-width` | 6.6s | 8.0s | 7.5s | 7.1s |

- 本机默认 `defaultJobs()` = **8**，默认 LPT 顺序：`file-lifecycle → inspector-fields → rail-responsive → boot-builder → docs-css → creation-multiselect → sample-drag → inspector-inline-ticks → refs-copy → table-width`；输出 / 汇总仍是 manifest 顺序（`[1/10] boot-builder` …）。全量墙钟约等于最慢套件（`file-lifecycle` 18.9–19.0s）+ 调度开销：8 个最长套件同时起跑后，`refs-copy` / `table-width` 在短套件结束后替入，都在最慢套件结束前完成。
- 上一轮总对比（截至窗口映射；条件等待替换后的最新对比见上节）：隐藏窗口 `--jobs 4` 基线 **213.3s** → mapped-inactive + jobs 8 的 **19.2s**，约 **11.1 倍**（缩短约 194.1s，约 91%）；其中「并发 + LPT」在旧窗口下先把 213.3s 降到 130.6s（约 1.63 倍），窗口映射又把 jobs 8 的 130.6s 降到 19.2s（约 **6.8 倍**）。
- 单套对照（clock-spike 实测）：`boot-builder` 130.2s → 12.7s（约 10.3 倍），`refs-copy` 39.7s → 7.1s（约 5.6 倍）；本次单套实测为 13.1s / 7.5s（用于权重）。
- 回退路径：`LOOM_HIDDEN=1 node tests/e2e/loom/run.mjs refs-copy --no-build --no-docs --jobs 1` → 6/6、exit 0，墙钟 39.9s（`mapped-hidden-fallback-refs-copy-jobs1.log`），与旧隐藏默认的 `refs-copy` 39.9s 一致，确认回退仍可用。
- 并发映射风险：本机 Linux/X11 下 8 窗口同时映射未观察到节流（`boot-builder` 15.8s vs 单套 12.7s）；Windows / macOS 原生遮挡检测未测，见「窗口策略」。

### 虚拟时钟（page.clock pump）实验：结论为负，已回退

- 做法：`electron.launch` 后、`firstWindow` 前在 context 上 install 假时钟，窗口就绪后 `pauseAt(Date.now())`；Node 侧 waitFor 改为 `runFor` 推进虚拟时间，固定等待同时推进虚拟时间与真实时间。无需 reload 即接管成功：`waitForFile` 从 418ms 降到 53ms（自动保存 420ms 防抖按虚拟时间触发）。
- 但 Playwright 的 click 依赖真实 rAF：隐藏 + pump 下每个 click 仍约 1.8–2.0s（36 个 await 的同一段操作 total 27416ms vs 27401ms，基本不变）；pump 的收益被 mapped-inactive 完全盖过。
- 暂停假钟后，应用由 rAF 驱动的 UI 更新（点卡片出现 inspector、打开设置面板）在 Playwright 自己的 `locator.waitFor` 期间不会推进（harness 只在自身 waitFor 中 runFor），导致超时级联，refs-copy 仅 2/6。要修需侵入所有 Playwright 等待，复杂且无必要。
- 结论：不作默认。`LOOM_CLOCK` / pump 与套件内 wait 替换已整体回退；只保留 `LOOM_PROFILE=1` 逐 check 计时。

### 逐套独立运行（早期逐套验证，mapped 前隐藏窗口）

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

### 全量运行：并行与串行对照（mapped 前，隐藏窗口）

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

### mapped 前（隐藏窗口）的并发 / LPT 中间对照（Linux 24 核，jobs 4 / 6 / 8，2026-12-25）

这是窗口映射改动前的历史对照（旧默认隐藏窗口；权重当时取 jobs 4 单套实测）。新默认（mapped-inactive）的当前数据见上节；这里保留以说明并发 / LPT 单独贡献了多少。环境：Linux 24 核 / 30GB 内存（debian 6.12，Node v24.18.0，`DISPLAY=:1`），dist 已构建，全部命令带 `--no-build --no-docs`；串行测量、测量开始与结束时均无其他 Electron / loom 进程。日志在 `.tmp/optimization/`（`baseline-jobs4.log`、`jobs6-lpt.log`、`jobs8-lpt.log`，墙钟见对应 `*-result.log`）。改动前基线是 FIFO 启动的 `--jobs 4`；`--jobs 6` / `--jobs 8` 为 LPT 启动顺序（`manifest.mjs` 的 `SUITE_SECONDS` 权重，取下面的 jobs 4 单套实测值）。整个测量未改断言、等待或任何 check 语义。

| 套件 | `--jobs 4` 基线（FIFO，墙钟 213.3s） | `--jobs 6`（LPT，墙钟 140.1s） | `--jobs 8`（LPT，墙钟 130.6s） |
|---|---:|---:|---:|
| `boot-builder` | 130.4s | 136.5s | 130.6s |
| `inspector-fields` | 65.4s | 65.1s | 65.3s |
| `sample-drag` | 78.0s | 78.0s | 82.2s |
| `table-width` | 106.2s | 106.3s | 106.3s |
| `refs-copy` | 39.9s | 39.8s | 39.9s |
| `file-lifecycle` | 100.1s | 100.2s | 100.3s |
| `rail-responsive` | 83.8s | 83.8s | 83.8s |
| `inspector-inline-ticks` | 54.7s | 55.0s | 54.9s |
| `creation-multiselect` | 72.9s | 73.0s | 73.1s |
| `docs-css` | 52.4s | 52.4s | 52.4s |

- 三次全量均 canonical **82/82 通过**、exit 0，没有失败套件、超时或 flaky 记录（各套局部 11/11、14/14、7/7、11/11、6/6、13/13、10/10、7/7、7/7、5/5）。
- 本机默认并发度（`defaultJobs()`）为 **8**；mapped 前默认（不带 `--jobs`）的墙钟与 `--jobs 8` 一致，约 **130–131s**。相比 jobs 4 基线 213.3s 缩短约 **82.7s（约 38.8%，约 1.63 倍）**（仅并发 + LPT 的收益；窗口映射后的总收益见上节）。
- jobs 6 时 LPT 末位由 `refs-copy`（39.8s）在 `file-lifecycle`（100.2s）结束后收尾，墙钟 140.1s；jobs 8 时 8 个最长套件同时起跑，`inspector-fields` / `inspector-inline-ticks` 结束后替入 `refs-copy` / `docs-css`，关键路径回到最长的 `boot-builder`（130.6s），继续加并发无法低于单个 `boot-builder` 的耗时。
- LPT 只影响启动顺序：轻量验证 `node tests/e2e/loom/run.mjs refs-copy docs-css --no-build --no-docs` 默认并发下 LPT 先启动 `docs-css`，但输出仍为 `[1/2] refs-copy` → `[2/2] docs-css`（6/6、5/5）。`--jobs 1` 与 `--update-fixtures` 生产者链保持串行原序。
- 结论：mapped 前 jobs 8 实测稳定，默认上限保持 **8**（未降到 6）；并发下若出现拖拽 / 时序抖动，仍按上文原则先降 `--jobs` 或 `--jobs 1` 定位真实原因，不放宽断言。

### 截图 SHA-256（改前快照）

`docs-css` 每次全量都会重写 `docs/screenshots/30-v2-canvas.png`、`32-v2-table.png`、`33-v2-table-dict.png`、`34-v2-theme.png` 这 4 张图。重拍后 hash 每次可能不同（Chromium 重渲染非字节确定），主会话实测多次重拍后各不相同，因此不记录任何一次重拍结果、也不把某次快照称为“最终”；重拍后以工作树中的实际文件为准。`31-v2-enum-settings.png` 不由 `docs-css` 写入（由 `boot-builder` 写自己的套件 temp），全量重拍不写它，实测也没有变化。下表只保留**改前（git HEAD）SHA-256** 作为历史快照：

| 文件 | 改前（git HEAD）SHA-256 |
|---|---|
| 30-v2-canvas.png | `398A8E624CCF853E6174AF3477E51A6FE238F1620DF0BD67BAC63716B4E48267` |
| 31-v2-enum-settings.png | `ABBCC6B735C4060225DFA5C0BE3C2E0A85B1DA05F99E072A8A18D85390DB4D54` |
| 32-v2-table.png | `0D551266CACA280DFE48F2C45BD484177DB6E23BFC9825678B2DF03EC323070C` |
| 33-v2-table-dict.png | `3D26608D9A405A44D638F654FD4F8B9B0F29C74C8E77AAFDEF29F76D28D2446B` |
| 34-v2-theme.png | `27FDE749FAA1DA9173F9DE0B524E6962A1107BA84CE60A994A2D6CEFA59AF777` |
