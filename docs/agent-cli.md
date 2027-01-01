# GraphCraft Agent CLI

`graft` 是一个**自包含、纯本地**的命令行工具：让任意工作区里的 AI 或脚本直接读写 GraphCraft 工程 JSON，并在桌面应用打开同一工程时与 GUI 用户协同编辑（同一权威会话 + 撤销历史）。不做 MCP，不开 TCP 端口，不联网。

## 安装

### 从安装包安装

安装包已自带自包含 CLI（`resources/cli/graphcraft.mjs`）与 `graft` 启动器：启动器用 GraphCraft 自身的 Electron 运行时以 `ELECTRON_RUN_AS_NODE=1` 执行 CLI，**不需要系统 Node.js**。

- **Windows**：安装向导中有「将 graft 命令添加到 PATH」复选框，**默认勾选**。勾选时安装程序把 `<安装目录>\resources\cli` 追加进 `Path`（当前用户安装写入用户 `Path`，所有用户安装写入系统 `Path`）；取消勾选时会移除安装器此前加入的该条目（不动其它条目）。静默安装与升级按此前选择保持（此前明确取消过则保持取消）。卸载时只移除这一项（升级时由新安装器接手，不先删旧条目）。若 `Path` 本身或追加后的最终长度达到 NSIS 变量上限，会跳过写回以免截断长 `Path`（此时需手动把该目录加入 `Path`）。
- **Linux（deb）**：安装时 debconf 询问是否把 `graft` 加入 PATH（默认 `Yes`），之后可用 `sudo dpkg-reconfigure 'graphcraft'` 更改。选是则创建 `/usr/bin/graft` 符号链接指向 `/opt/GraphCraft/resources/cli/graft`（即上面的启动器）；若 `/usr/bin/graft` 已存在且不是 GraphCraft 的链接（如其它包或手写文件），则跳过不覆盖并在安装输出中警告，需自行处理（移除它或改用 `resources/cli/graft` 的完整路径）；选否则删除之前可能创建的同类链接。非交互安装默认加入。卸载时只删除指向该启动器的 `/usr/bin/graft` 链接，`/usr/bin/graphcraft` 不受影响。
- **AppImage / macOS（dmg）**：没有安装步骤，不会自动注册，可手动把启动器放入 PATH（同样不需要系统 Node.js）。

  macOS：

  ```bash
  sudo tee /usr/local/bin/graft >/dev/null <<'EOF'
  #!/bin/sh
  ELECTRON_RUN_AS_NODE=1 exec "/Applications/GraphCraft.app/Contents/MacOS/GraphCraft" \
    "/Applications/GraphCraft.app/Contents/Resources/cli/graphcraft.mjs" "$@"
  EOF
  sudo chmod +x /usr/local/bin/graft
  ```

  AppImage：解包一次后，直接链接包内自带的 `resources/cli/graft`（启动器会按自身位置找到应用可执行文件与 `graphcraft.mjs`）：

  ```bash
  ~/Applications/GraphCraft-1.0.5-linux-x86_64.AppImage --appimage-extract
  mv squashfs-root ~/Applications/GraphCraft
  sudo ln -s ~/Applications/GraphCraft/resources/cli/graft /usr/local/bin/graft
  ```

### 从源码使用

需要 Node.js ≥ 22.12。

```bash
# 在 GraphCraft 仓库根目录
npm install
npm run build          # 含类型检查、Vite 构建与 dist-cli/graphcraft.mjs
npm link               # 把 package.json 的 bin.graft 链接到全局 PATH
# 或：npm install -g .
# 或：仅复制自包含产物即可分发
cp dist-cli/graphcraft.mjs /somewhere/on/PATH/graft
chmod +x /somewhere/on/PATH/graft
```

`dist-cli/graphcraft.mjs` 是单文件 ESM（带 `#!/usr/bin/env node`），运行时只依赖 Node 内置模块，不依赖 GraphCraft 仓库、`node_modules`、TypeScript 或 jiti；拷到任意有 Node 的机器 / 目录都能运行。

> Electron 打包分发：`electron-builder.yml` 通过 `extraResources` 把 `dist-cli/graphcraft.mjs` 与 `build/cli/` 下的启动器放进安装包的 `resources/cli/`；安装期 PATH 注册见上文「从安装包安装」。

## 让任意工作区的 AI 使用

在任意工作区的 `AGENTS.md` 加一句话即可：

```markdown
- 修改 GraphCraft 工程 JSON 时使用全局 graft CLI：先运行 graft guide；Agent / 脚本调用一律加 --format json 读取机器可读 JSON；修改前读取 rev，并用 --if-rev 防止覆盖并发改动。
```

也可以把 [`skills/graphcraft-cli/SKILL.md`](../skills/graphcraft-cli/SKILL.md) 安装为 Agent skill（内容自包含，不引用 GraphCraft 仓库路径）。

CLI 默认输出人读文本；Agent / 脚本请显式加 `--format json`（或 `--json`）获得机器可读 JSON。CLI 自身可自描述：`graft --version`、`graft --help`、`graft guide`、`graft commands`（命令目录）、`graft help <command>` 默认都是文本；需要 JSON 形式（原 `__version__` / `__help__` / `__command_help__` / `__guide__` / `__commands__` 结构）时同样加 `--format json`。

## 基本用法

```bash
graft init ./my-project.json
graft summary --project ./my-project.json   # 人读文本，首行给出 rev: ...
graft type list --project ./my-project.json
graft element add 物品 铁矿石 --project ./my-project.json --if-rev <rev>
graft value set 物品 铁矿石 数量 3 --project ./my-project.json --if-rev <new-rev>
graft validate --project ./my-project.json

# Agent / 脚本：显式机器可读 JSON（与旧的默认输出契约一致）
graft summary --project ./my-project.json --format json
graft element add 物品 铁矿石 --project ./my-project.json --if-rev <rev> --json
```

- 工程路径：`--project <path>`（`-p`）或环境变量 `GRAPHCRAFT_PROJECT`（`init <path>` 用位置参数）。
- 公共参数：`--if-rev <rev>`（乐观并发，不匹配退出 4 且不写入）、`--format json|text`（默认 `text`；`--format json`、`--format=json`、`--json` 均进入机器模式）、`--pretty`（仅影响 JSON，文本模式忽略）、`--help` / `-h`、`--version` / `-V`。
- `init` 的 `--force` 可简写为 `-f`；`--` 之后的 token 一律视为位置参数（例如 `graft element add 物品 --format json -- --奇怪名`），全局选项在 `--` 之后不再被识别。
- 默认文本输出：成功时 stdout 为人读按行文本（写入命令以 `rev: <rev>` 结尾）；失败时 stderr 为 `graft: <消息>`，用法错误追加一行 `Try 'graft --help' for more information.`，stdout 为空。
- 机器模式（`--format json` / `--json`）：成功时 stdout 为单个 JSON 对象（`ok: true`、`rev`、`data`）；失败时 stderr 为单个 JSON（`ok:false,error:{code,message,details}`），stdout 为空。错误文本 / JSON 与退出码同样适用于解析早期失败（如未知 `--format` 值）。
- 帮助 / 版本 / 指南：默认都是人读文本（`graft --version` 输出 `graft <版本>`）；显式 `--format json` 时保留原 `__help__` / `__command_help__` / `__version__` / `__guide__` / `__commands__` JSON 结构。
- 退出码：`0` 成功；`2` 用法 / 参数错误；`3` 校验 / 业务错误；`4` 并发冲突；`5` 文件 / 锁 / IO 错误；`6` 应用忙 / 暂不可用（可重试）。`BUSY` 自动有限重试；`TIMEOUT` 不自动重试（避免重复提交）。桥请求上限 24 MB（覆盖 8 MB 工程 JSON 转义），CLI 超时 45 s > 主进程渲染响应 25 s。
- 批量原子提交：`graft apply [ops.json|-]`，或 `--if-rev` 配合 stdin；命令数组元素为 `{ "command": "element.add", "args": { ... } }`，全部成功才提交，任一失败全部不生效。
- 自描述：`graft commands` 同时列出 `init` / `apply`；`graft help init`、`graft help apply` 可用，`init --help` / `apply --help` 只显示帮助不执行（不执行命令、不读 stdin、不写文件）；`graft <分组> --help`（如 `graft type --help`、`graft element -h`）与 `graft help <分组>` 列出该分组下全部子命令；以上加 `--format json` 得到 JSON 结构。
- `validate` 对原始 JSON 做结构校验：字段配置（缺失 `source` / `multiple`、非法 `options` 等）、元素对象与字段值、`editor.sheets` / `order` / `localization` / `ui` 结构，并与模型规范化结果比对；发现会被容错修复的损坏内容返回退出码 3（附 `details.errors`），不改写文件。它面向 GraphCraft 导出格式，不承诺接受任意手写/非规范 JSON。

## 与桌面应用同时编辑

- 应用打开工程文件 X 时：CLI 通过 `userData/runtime/cli-endpoint.json` 找到本地 Unix domain socket（Windows 为 named pipe），带随机 token 进入应用内同一个 `EditorController`：
  - CLI 写入立即出现在界面，并进入应用的撤销 / 重做历史（用户 Ctrl+Z 可撤销）；
  - GUI 里尚未落盘的修改，CLI 读取立即能看到；
  - CLI 写入成功返回前先等待自动保存把绑定文件原子写盘，新 `rev` 可直接用于下一次 `--if-rev`；
  - 应用正在拖拽（transient 手势）时 CLI 请求串行等待（有界），超时返回 `BUSY`（退出码 6）并有限重试；
  - GUI 与 CLI 交错编辑互不丢失。
- **导出 / 另存即绑定**：导出工程文件后该文件成为当前绑定工程，之后界面里的编辑自动原子写回该导出文件；需要保留独立副本时请重新导出到新路径。打开工程、导出与启动加载不会立即无意义改写文件。
- **关闭 / 切换前保存**：关闭窗口前主进程先请求渲染进程把 debounce 中的编辑落盘（失败会阻止关闭并提示）；新建空白、载入示例或打开其它工程前先强制保存旧工程（失败阻止切换）。
- **外部修改与冲突**：有待落盘用户编辑时外部文件被合法修改，会自动暂停自动保存，不静默覆盖外部内容；应用载入外部版本并提示「Ctrl+Z 可恢复你的修改」。主进程保存使用旁路锁 + 磁盘 hash CAS，发现未观察到的外部内容时拒绝覆盖并进入冲突流程。
- 绑定路径需要打开 / 导出操作签发的一次性令牌（2 分钟有效、单次使用）；打开工程采用两阶段绑定（暂存读取 → 解析合法 → 提交；失败不破坏旧绑定）。启动恢复只允许上次绑定路径且仅在启动阶段调用一次；升级迁移 / 授权列表缺失时交互环境请求用户确认后重新授权，无头环境返回 `NEEDS_AUTH` 提示。
- 应用未运行 / 打开的是别的文件：CLI 回退文件模式 —— 获取 `<file>.graphcraft.lock` 旁路锁（`O_EXCL`，清理 dead pid / 超时 / 损坏的过期锁）→ 读取最新文件 → 校验 `--if-rev` → 应用共享命令层并校验 → 同目录临时文件 + fsync + rename 原子写回 → 释放锁。多个 CLI 进程并发修改同一文件不会丢更新；任何校验 / 写入失败都不修改原文件。
- 工程绑定文件后自动保存同时写绑定文件（主进程原子写，仅限已授权路径）与 localStorage（v3 存档键不变）；启动时若 localStorage 有 `projectPath` 且文件可读合法，优先加载文件；文件不可读 / 不合法时回退 localStorage 并提示（不会覆盖原文件）。
- 应用运行中绑定文件被外部修改（其他编辑器 / CLI 文件模式）：主进程 `fs.watch` + 防抖 + 内容 hash 去重（忽略自身写入）；合法且应用空闲时同步到 UI（可撤销）并提示；非法内容忽略并提示、不覆盖。拖拽 / 有待落盘改动时延后到空闲再读取最新内容处理。

## 安全边界

- 不打开任何 TCP 端口 / HTTP / WebSocket / MCP server；仅使用当前用户可访问的本地 Unix domain socket 或 Windows named pipe（runtime 目录 0700、端点文件 0600，带随机 token；token 错误或请求过大直接拒绝）。
- 主进程桥只校验 token、命令白名单、参数形态与「请求路径 == 当前绑定工程路径」后转发给渲染进程；不执行任意代码、不读写任意文件。
- 命令行层只允许 `commands` 列出的白名单命令；渲染进程使用与文件模式相同的共享命令层（`src/application/commands`）和纯模型校验函数。
- 工程文件写入仅限：打开工程 / 导出工程文件时通过原生对话框由用户授权的路径（持久化授权列表），以及当前绑定的那一个路径；`project.save(data, expectedProjectPath?)` 只写当前绑定文件——可选的 `expectedProjectPath` 仅用于校验必须等于当前绑定路径（不符返回 `PROJECT_MISMATCH`），不接受任意写入目标。
- Electron 的 `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`、CSP 均保持不变；preload 只新增窄接口 `project`（绑定 / 保存 / 读取绑定文件 / 外部变更订阅）与 `cliBridge`（注册本地请求处理器）；不暴露 `ipcRenderer`、文件系统或任意代码执行入口。
- 工程契约保持 `recipe-loom` v3、`localStorage` 键 `recipe-loom:project:v3`，旧 v1/v2 存档隔离规则不变。
