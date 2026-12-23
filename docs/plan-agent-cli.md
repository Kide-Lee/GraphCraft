# Agent CLI 与并发协同编辑（需求 / 实施契约）

状态：待实施
目标：开放一个全局 `graphcraft` CLI，让任意工作区里的 AI 都能直接读写 GraphCraft 工程 JSON；当 GraphCraft 桌面应用同时打开同一个工程时，用户（GUI）与 AI（CLI）可以同时编辑、互不丢更新。**不做 MCP，不做网络服务/端口。**

## 1. 用户故事与硬性要求

1. **任意工作区的 AI 可用**
   - 用户的工作区里没有 GraphCraft 仓库、不装它的依赖，只要环境里装了全局 `graphcraft` 命令，AI 就能操作指定路径的工程 JSON。
   - 在任意工作区的 `AGENTS.md` 加一句话，或安装一套 skill，就能让 AI 知道如何发现并调用 CLI；CLI 本身可自描述（`graphcraft guide` / `graphcraft commands` / `graphcraft help <cmd>`）。
2. **用户与 AI 同时编辑同一工程**
   - GraphCraft 应用打开工程文件 X 时，用户在 GUI 的编辑与 AI 经 CLI 的编辑都进入同一个权威会话：AI 的改动实时出现在界面；用户的改动立刻被后续 CLI 读取看到；两边的改动都不丢。
   - AI 的改动应可被用户 Ctrl+Z 撤销（走 `EditorController` 历史）。
   - 应用没运行（或打开的是别的工程）时，CLI 直接安全改文件；应用之后再启动/打开该文件，看到的是最新内容。多个 CLI 进程并发改同一文件也不能丢更新。
3. **不做 MCP、不联网**
   - 不提供 MCP server；不引入任何网络端口或远程调用；现有离线/安全边界（`contextIsolation`、`sandbox`、CSP、无外部请求）保持不变。

## 2. 总体架构

### 2.1 共享命令层
- 新增 `src/application/commands/`（纯 TS，不依赖 DOM/Electron）：
  - 命令目录：每个命令有稳定 `id`、参数校验（可用手写校验器，避免新增重依赖）、执行函数。
  - 执行函数建立在 `src/loom/document.ts`、`schema.ts`、`serialize.ts` 的现有纯模型函数上，接收/产出 `EditorSnapshot` + `ViewState`，并复用现有校验与错误类型（`LoomError` 等）。
  - CLI 文件模式与渲染进程桥接使用**同一套命令实现**，确保语义一致。
- 修订标识（rev）：统一用工程规范化序列化内容（`serializeProject(snapshot, view, false)`）的 sha256 摘要（取前 16~32 hex）；应用会话与文件模式一致，可跨模式比较。

### 2.2 CLI（`src/cli/` → 自包含产物）
- 命令名 `graphcraft`；通过 `package.json` 的 `bin.graphcraft` 指向构建产物；支持 `npm link` / `npm install -g .`；打包 Electron 时说明如何随包分发 CLI。
- 构建：`scripts/build-cli.mjs`（可用 esbuild 或 Vite 的 node 构建）把 CLI + 共享命令层 + 纯模型打成**单文件 ESM** 到 `dist-cli/graphcraft.mjs`（带 shebang）。运行时只依赖 Node ≥ 22.12 内置模块，不依赖仓库、`node_modules`、jiti、TypeScript。
- CLI 参数用 `node:util` 的 `parseArgs` 或手写解析；公共参数：
  - `--project <path>`（或环境变量 `GRAPHCRAFT_PROJECT`），除 `init`/`help`/`guide`/`commands`/`schema` 等外必须有项目。
  - `--if-rev <rev>`：乐观并发，不匹配时退出 4，不写入。
  - `--format json|text`（默认 JSON；所有输出机器可读，人读信息放字段里）。
  - `--help` / `--version` / `--pretty`。
- 输出与错误契约：
  - 成功：stdout 输出单个 JSON 对象（含 `ok: true`、`rev`、`data`/`result` 等）。
  - 失败：stderr 输出 `{"ok":false,"error":{"code":"...","message":"...","details":...}}`。
  - 稳定退出码：`0` 成功；`2` 用法错误；`3` 校验/业务错误；`4` 并发冲突（rev 不匹配）；`5` 文件/锁/IO 错误；`6` 应用忙/暂不可用（可重试）。
  - 任何失败都不得写出部分/无效工程文件。

### 2.3 应用内本地桥（单写者仲裁）
- 应用运行时，Electron 主进程在 userData 的 runtime 目录创建本地控制通道：
  - Linux/macOS：Unix domain socket；Windows：named pipe（`\\.\pipe\...`）。**不开 TCP 端口。**
  - 端点发现文件（如 `runtime/cli-endpoint.json`）包含 pid、socket 路径、随机 token、app 版本；目录权限 0700、文件 0600；CLI 必须带 token。
- 请求从 CLI → 主进程 →（窄 preload 通道）→ 渲染进程；实际执行在渲染进程注册的命令桥处理器里：
  - 复用共享命令层；写操作通过 `EditorController.runMutation`，保留撤销/重做；写入前按 `--if-rev` 比对当前 rev。
  - 处理 UI 拖拽等 transient 手势：桥内请求串行化；若 `hasTransient` 为真则等待手势结束（有界），超时返回 `BUSY`；CLI 遇 `BUSY` 默认有限重试（可配置）。不得在 transient 快照上直接提交。
  - 每次 CLI 写成功后，先等待自动保存把文件刷盘（原子写），再返回新 rev，保证 CLI 紧接着读文件也能看到。
- 路由规则（CLI 侧）：
  1. CLI 先向本地桥 `describe` 查询应用是否可达及其打开的工程绝对路径；
  2. 仅当应用正打开与 `--project` 解析后相同的文件（realpath 比较）时，读写都走桥；
  3. 否则（应用未运行、管道不存在/过期、打开的是别的文件、桥返回 notOwner）回退直接文件模式；遇到竞态（describe 与 exec 之间切换）重查一次。
- 安全：桥只接受白名单命令与严格校验参数；不暴露任意代码执行、任意文件读写；主进程转发的文件写仅限当前绑定路径；限制单条请求大小与超时；token 校验失败拒绝对话。

### 2.4 文件模式、锁与原子写
- 无应用权威会话时：获取旁路锁文件（如 `<file>.graphcraft.lock`，`O_EXCL` 创建，写入 pid/时间/随机 id；识别并清理过期锁，带重试与明确 `LOCKED` 错误）→ 读取最新文件 → 解析校验 → 若给了 `--if-rev` 先比对 → 应用命令并校验 → 原子写回（同目录临时文件 + fsync + rename 覆盖）→ 释放锁。
- 多个 CLI 并发时靠锁 + 原子写 + `--if-rev` 保证不丢更新；未给 `--if-rev` 的单条命令在锁内基于最新内容执行，天然串行。
- 写失败（校验失败、IO 失败）不改原文件。

### 2.5 应用文件绑定与同步
- 工程一旦绑定文件路径（打开工程、导出/另存、以及之后的 CLI 直改回退场景）：该文件成为持久化真相。
  - 原有自动保存（debounce ~420ms）同时写工程文件（主进程原子写，仅限已授权路径）与 localStorage（恢复/备份）；UI 需能暴露保存错误（沿用/扩展现有状态/提示）。
  - 启动恢复：localStorage 有 `projectPath` 且文件可读且合法时，优先加载文件（因此应用关闭期间 CLI 的修改会被加载）；文件不可读/不合法时回退 localStorage 并提示。
  - 主进程监听绑定文件的外部变化（fs.watch + 防抖 + 内容 hash 对比，忽略自身写入）：渲染进程若空闲（无 transient），解析合法则应用外部改动并提示（不静默丢弃用户改动；尽可能保留可撤销性）；非法内容忽略并提示；若正处于拖拽/有待落盘改动则延后到手势结束再处理。
  - 未绑定文件的新建工程仍只存 localStorage，直到首次导出。
- UI 只做最小必要改动（外部同步/保存失败提示等），不新增设置项。

## 3. CLI 命令面（最低覆盖）

命令按 `graphcraft <noun> <verb>` 组织；实际命令名与参数以实现时生成的 `graphcraft commands` 为准，但必须覆盖以下编辑能力（全部基于现有纯模型函数，保持 schema/引用/校验不变量）：

- 工程级：`init <path>`（新建空白工程，默认不覆盖已有文件）、`validate`、`summary`（名称、rev、类型/元素/页数量）、`normalize`（规范化写回，可选）。
- 读取：
  - `type list` / `type get <type>`（含字段定义、元素列表）
  - `element list <type>` / `element get <type> <name>`
  - `sheet list`、`table list`（可选按页）
- 写入（业务与 schema）：
  - `type create <name> [meta-json]`、`type update <name> <patch>`、`type delete <name>`（遵守内置/引用/保护规则）
  - `field add|update|remove <type> ...`（映射 `updateEnumType` 等；含选择字段的 source/multiple/options/default/autoExtend/allowCycle/direction）
  - `option add|rename|remove|reorder <type> <field> ...`（内联选项，映射对应 document 函数）
  - `element add <type> [name]`、`element rename <type> <from> <to>`、`element delete <type> <name>`、`element duplicate`（可选）
  - `value set <type> <element> <field> <json-value>`（覆盖所有字段类型；多选数组、字典、多语言、颜色、三维向量等按既有校验）
  - 引用：`reference apply`（可选，映射 `applyReferenceWrite`）或通过 value/field 命令覆盖
  - 编辑器元数据：`sheet create|rename|delete|reorder`、`table create|update|delete`、`layout visibility|position`（最低覆盖：让 AI 能改显隐/位置；若实现成本高，可先只做 sheet/table 与 visibility，并在文档说明）
- 批量：`graphcraft apply` 接受一组命令（JSON 数组）在**一次原子提交**中执行；任一失败则全部不生效；支持 `--if-rev`。批量内命令共用同一快照，用于 AI 多步修改与并发保护。
- 自描述：`graphcraft commands` 输出机器可读命令目录（id、参数结构、说明、所需权限级别）；`graphcraft guide` 输出简短 Agent 指南文本；`graphcraft help <command>`。
- 命令输出统一包含新 `rev`；只读命令也返回 `rev`。

## 4. Agent 接入材料

- `skills/graphcraft-cli/SKILL.md`：自包含 skill（不引用 GraphCraft 仓库路径）：
  - 何时用；先 `graphcraft --version` / `graphcraft --help`；不依赖 MCP。
  - 如何定位工程文件（向用户确认路径；`--project`；不要猜）。
  - 标准流程：`graphcraft summary` 取 rev → 读目标 → 单条命令或 `graphcraft apply` 带 `--if-rev` → 校验失败处理 → 冲突（退出 4）时重新读取后再改。
  - 输出/退出码/错误码表；并发与撤销说明（应用打开时改动立即生效且可被用户撤销）；禁止直接手改工程 JSON 绕过校验的提示。
- `docs/agent-cli.md`：全局安装说明 + 可复制到任意工作区 `AGENTS.md` 的**一句话**（示例）：
  `- 修改 GraphCraft 工程 JSON 时使用全局 graphcraft CLI：先运行 graphcraft guide；修改前读取 rev，并用 --if-rev 防止覆盖并发改动。`
- CLI `guide` 内容与 skill 同步；README 增加 CLI 章节、全局安装方式、并发/文件绑定行为与安全边界更新。

## 5. 安全与兼容性约束

- 维持全部现有安全边界；不新增网络访问/端口；socket/管道仅当前用户可访问。
- 主进程暴露给渲染层的新接口保持窄、可校验；不暴露通用 `ipcRenderer`/文件系统。
- 不破坏既有模型契约（v3、`recipe-loom`、严格解析、归档键 `recipe-loom:project:v3`）；旧存档隔离规则不变。
- 不引入新的运行时依赖到渲染包（CLI 构建产物自包含；如需构建期依赖如 esbuild，加入 devDependencies）。

## 6. 验收标准（必须实测）

1. `npm run typecheck`、`npm run build`、`npm run test:unit` 通过；新增测试也通过。
2. 自包含性：把 `dist-cli/graphcraft.mjs` 拷到无 GraphCraft 仓库/无 node_modules 的临时目录，从任意 cwd 运行 `init`、写元素/字段、`validate`、`--if-rev` 冲突，均正常。
3. 并发/原子性：
   - 两个 CLI 进程并发对同一文件做不同修改，最终文件包含两项修改且始终是合法 JSON；
   - 过期 `--if-rev` 返回退出码 4 且文件字节不变；
   - 校验失败不落盘；锁异常/中断后可恢复（过期锁清理）。
4. 应用 + CLI 同时编辑（真实 Electron 测试）：
   - 应用中打开文件；CLI 写元素/字段 → UI 相应内容出现，文件被刷盘；用户在 UI 改动 → CLI 读取立即看到；交错多次操作两边改动都在；
   - CLI 写入进入撤销历史（Ctrl+Z 可回退 CLI 改动）；
   - 拖拽/transient 与 CLI 请求并发时不丢数据（等待或 BUSY 重试）；
   - 应用关闭后 CLI 改文件 → 再次启动应用加载到最新内容；
   - 应用打开时外部直接改文件（模拟其他编辑器）：合法 → 同步并提示；非法 → 忽略并提示、不覆盖用户内容。
5. 安全：除本地 socket/管道外不监听任何 TCP 端口；无 token/错误路径拒绝；桥不执行任意代码、不写绑定路径以外的文件；现有安全设置不变。
6. Skill/AGENTS 一句话存在且描述与实际 CLI 一致；`graphcraft guide`/`commands`/`help` 可独立在仓库外使用。
7. README/文档与实现一致（命令、退出码、文件自动保存语义、安装方式）。
8. 既有 Electron 回归测试（`test:electron`、`test:v3`、`test:choices-ui` 等）保持通过，或对必要的行为变化同步更新测试与 README 说明（不得静默删测试）。

## 7. 给实现者的建议文件清单

新增：`src/application/commands/*`、`src/cli/*`、`scripts/build-cli.mjs`、`electron/cliBridge.cjs`（或并入 main）、`tests/cli-file.mjs`、`tests/cli-sync.mjs`（真实 Electron）、`skills/graphcraft-cli/SKILL.md`、`docs/agent-cli.md`。
修改：`electron/main.cjs`、`electron/preload.cjs`、`src/desktop.d.ts`、`src/application/runtime/graphCraftRuntime.ts`、`src/application/ports/*`、`src/loom/storage.ts`、`src/loom/App.tsx`（文件绑定/外部同步/提示的最小改动）、`package.json`、`tsconfig.json`、`README.md`、相关现有测试。

## 8. 非目标

- 不做 MCP server、不做 HTTP/WebSocket/远程接口。
- 不做应用内 AI 聊天助手、不接入模型供应商。
- 不做任意代码插件安装（沿用现有受信任内置插件策略）。
- 不手写/替换模型层现有校验规则；所有写入走现有纯函数与校验。

## 9. 对抗审查修复补充（已实现）

实现完成后经独立审查补充以下一致性/安全修复（与第 1–6 节同等约束）：

- **关闭 / 切换前保存**：主进程拦截窗口 `close`，请求渲染进程通过 CLI 桥串行队列执行 `flush` 并等待稳定落盘；保存失败则不关闭窗口并弹出错误提示。新建空白 / 载入示例 / 打开其它工程前先 `await autosave.saveNow()`，失败则阻止切换并提示。`AutosaveService` 在工程切换时也会把上一个工程的未落盘修改写回原路径。
- **稳定 rev**：CLI 提交后循环 `flush` 直到「实际保存快照 === 当前快照」且工程未被切换，再返回匹配的新 rev；保存期间持续变化/无法稳定返回 `SAVE_UNSTABLE`，不返回错配 rev。
- **回滚安全**：保存失败后先确认当前快照仍是本次 CLI 提交；若用户已并发编辑，绝不 `undoLast()`（避免撤销用户改动），尝试恢复保存，失败则返回 `IO_ERROR`（`details.applied=true, rollbackSkipped=true`）并保留修改；只有无并发编辑时才安全回滚并报告 `rolledBack=true`。
- **工程切换与 epoch**：主进程 `bind` / `unbind` 递增 `bindingEpoch`；CLI exec 请求携带主进程绑定的 `expectedProjectPath` / `expectedEpoch`。主进程转发前后与渲染进程等待手势后、提交前、保存后均校验路径 / epoch 不匹配返回 `NOT_OWNER` 并不写当前工程；App 切换工程时 `await unbind()` 与 `await bind()`。
- **外部改动冲突策略**：主进程保存与 CLI 文件模式共用 `<file>.graphcraft.lock` 旁路锁（带续租心跳），保存前做磁盘内容 hash CAS，发现未观察到的外部内容返回 `EXTERNAL_CONFLICT` 且不覆盖；渲染进程检测到未落盘用户编辑/正在保存时先 `autosave.pause()` 暂停自动保存，空闲后读取最新磁盘内容、载入外部版本（通过 `runMutation` 进入撤销历史）并提示「Ctrl+Z 可恢复你的修改」。
- **文件绑定授权与恢复**：`bind` 必须携带打开 / 导出操作签发的一次性绑定令牌（2 分钟有效、单次使用），历史 64 条授权路径不能任意重绑；启动恢复只允许上次绑定路径（`lastBoundPath` 持久化）；授权列表缺失的升级迁移在交互环境弹原生确认框、确认后重新授权该路径（无头环境返回 `NEEDS_AUTH` 提示，不阻塞、不静默覆盖）；窗口关闭只解除会话绑定并保留 `lastBoundPath`。保存 IPC 额外校验 `expectedProjectPath` 必须等于当前绑定路径。
- **不无意义改写**：打开 / 导出 / 外部同步 / 启动载入后调用 `autosave.markClean({ persistLocal: true })`：只写 localStorage 备份、不触发绑定文件重写；无改动关闭窗口不写文件。
- **`validate` 语义**：新增 `validateRawProjectText` 直接对原始 JSON 结构 / 字段配置调用 `validateEnumTypeMeta`；缺 `source` / `multiple`、非法 `options` 等损坏内容返回退出码 3（含 `details.errors` 列表），不改写文件；应用绑定状态下经桥校验当前会话快照。
- **CLI 自描述**：`commands` 同时列出 `init` / `apply`（共 36 项）；`help init` / `help apply` 可用；`init --help` / `apply --help` 只输出帮助不执行、不读 stdin。
- **桥限制与超时**：桥单请求上限 24 MB（覆盖 8 MB 工程 JSON 转义），连接超时 60 s；CLI 默认响应超时 45 s > 主进程渲染响应 25 s；主进程超时返回独立 `TIMEOUT`（不自动重试，避免已提交写被重复提交），`BUSY` 才做有限重试。`init --force` 前探测桥是否正打开该文件（owner/busy → `FILE_IN_USE`）。
- **构建与分发**：`rolldown` 显式加入 devDependencies；`prepare` / `prepack` 构建 `dist-cli/graphcraft.mjs`；`.npmignore` 不排除 `dist-cli`；`bin.graphcraft` 指向自包含产物。
- **新增回归测试**：`tests/cli-host.mjs`（A3/A4/A5 纯模型）、`tests/cli-safety.mjs`（A1/A2/A6/A7 真实 Electron）、`tests/cli-file.mjs`（B1/B3、锁/CAS/并发/自包含）、`tests/cli-sync.mjs`（B4/B7 + 全部同步场景）、`tests/agent-commands.mjs`（严格校验、CAS 原子写、打包配置、文档同步）。

## 10. 第二轮复核收尾（F1–F8）

- **F1 保存 CAS 基线**：主进程区分 `observedHash`（watcher 去重）与 `acceptedHash`（渲染层已确认的保存基线）。watcher 读到外部内容只更新 `observedHash` 并通知渲染层；渲染层应用/明确忽略外部内容后调用 `project.acknowledgeChange(hash)` 才更新 `acceptedHash`。`save` 只对 `acceptedHash` 做 CAS，并在原子写 rename 前再次校验磁盘 hash（临时写入期间的外部写入也不会被覆盖，返回 `EXTERNAL_CONFLICT`）。
- **F2 rawValidate 补强**：增加 `name`、`types`、元素对象与字段值（与 `parseProjectText` 规范化结果对比，非法值/缺字段/多余字段均报错）、`editor.sheets`/`visible`/`positions`/`tables`、`editor.order`/`localization`/`ui` 结构校验；文档收窄为「面向 GraphCraft 导出格式的结构 + 值校验，不承诺任意手写非规范 JSON」。
- **F3 只读目录**：打开 / 绑定 / 恢复等只读操作在无法创建旁路锁（EACCES/EPERM/EROFS）时回退无锁只读（`lockSkipped`）；写操作仍必须拿锁，锁不可写返回 `READ_ONLY` 且不改文件；只读文件可查看 / 导出，保存给出明确失败。
- **F4 打开失败保持旧绑定**：新增两阶段绑定 `stageBind`（校验令牌、锁内读取暂存，不改变绑定）→ 渲染层解析校验 → `commitStagedBind`（锁内确认磁盘 hash 未变才切换，否则 `STAGE_STALE`）→ 失败时 `cancelStagedBind` 保留旧绑定与当前 UI 状态。
- **F5 超时取消**：主进程 `forwardCliToRenderer` 超时时先向渲染进程发送 `graphcraft:cli-cancel`（带请求 id）再返回 `TIMEOUT`；preload 维护取消集合，`cliHost` 在入口、transient 等待后、命令执行后与提交/强制保存前检查 `isCancelled` 与 `deadline`，取消/过期返回 `CANCELLED` 不提交。
- **F6 pause 与外部事件归属**：`AutosaveService.saveNow` 在 `paused`（外部冲突等待）时直接返回 `{ok:false, reason:'paused-external-conflict'}`，不解除 pause、不写盘；`processPendingExternal` 记录读取前的工程路径与绑定 epoch，resolve 后不一致则丢弃旧工程内容；外部事件按 `change.path` 与当前绑定路径过滤；渲染层确认外部 hash 后再 `markClean`（解除 pause）。
- **F7 文档**：README / `docs/agent-cli.md` 修正 `project.save(data, expectedProjectPath?)` 校验语义、validate 能力边界、令牌绑定与启动恢复（仅启动阶段一次；交互环境确认框，无头 `NEEDS_AUTH`）、test:v3 结果（5 项稳定失败 + 1 项时序敏感）。
- **F8 测试**：`tests/project-file.mjs` 增补 F1 watcher/未确认、F1 in-flight rename 前 CAS、F3 只读目录、F4 两阶段绑定；`tests/cli-host.mjs` 增补 F5 取消/过期、F6 pause 拒绝写盘、A1 flush 失败返回；`tests/cli-safety.mjs` A6 Ctrl+Z 恢复后等待落盘 42。
