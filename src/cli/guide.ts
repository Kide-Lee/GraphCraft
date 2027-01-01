/** Agent 指南与版本信息（`graft guide` 与 skills/graphcraft-cli/SKILL.md 保持同步）。 */
export const CLI_VERSION = '1.0.5';

export const EXIT_CODES: Record<string, string> = {
  '0': '成功',
  '2': '用法 / 参数错误',
  '3': '校验或业务规则错误',
  '4': '并发冲突（--if-rev 与当前 rev 不匹配，未写入）',
  '5': '文件 / 锁 / IO 错误',
  '6': '应用忙或暂不可用（可重试）',
};

export const GUIDE_TEXT = `# GraphCraft CLI Agent 指南

GraphCraft 工程是一个 JSON 文件（format: "recipe-loom", version: 3）。用全局命令 \`graft\` 读写它；不要直接编辑 JSON 绕过校验，也不要依赖 MCP 或网络服务（CLI 完全本地运行）。

默认输出是供人阅读的文本；Agent / 脚本调用时必须显式加 \`--format json\`（或 \`--json\`）才会得到机器可读的 JSON。下面的 Agent 示例均带 \`--format json\`。\`graft --help\`、\`graft --version\`、\`graft guide\`、\`graft commands\` 默认输出人读文本，需要 JSON 时同样加 \`--format json\`。

## 1. 先确认版本与命令面

- \`graft --version --format json\`：版本信息（JSON）。
- \`graft guide\`：本指南（人读文本）。
- \`graft commands --format json\`：机器可读命令目录（id、usage、mutates、params）。
- \`graft help <command> --format json\`：某条命令的用法与参数。
- \`graft <分组> --help --format json\`（或 \`graft help <分组> --format json\`）：查看该分组下全部子命令；例如 \`graft type --help --format json\`。

## 2. 定位工程文件

- 向用户确认工程 JSON 的路径，不要猜路径。之后用 \`--project <path>\`（或环境变量 \`GRAPHCRAFT_PROJECT\`）传给每条命令；可写相对路径或绝对路径。
- \`graft init <path> --format json\` 新建空白工程（默认不覆盖已有文件；\`--force\` 或 \`-f\` 才允许覆盖）。
- 位置参数以 \`-\` 开头时放在 \`--\` 之后（例如 \`graft element add 物品 --format json -- --奇怪名\`）；\`--\` 之后的 token 一律视为位置参数，不再解析为全局选项。

## 3. 标准流程（带并发保护）

1. 读取当前修订：\`graft summary --project <path> --format json\` → 取 \`rev\`。
2. 读取要改的目标：\`graft type get <type> --project <path> --format json\`、\`graft element get <type> <name> --project <path> --format json\`；\`field add\` 前先看现有字段定义。
3. 写入时带上刚才的 rev：
   \`graft value set 物品 铁矿石 数量 5 --project <path> --if-rev <rev> --format json\`
   多条修改用一次原子批量提交：
   \`\`\`bash
   graft apply --project <path> --if-rev <rev> --format json <<'JSON'
   [
     { "command": "type.create", "args": { "name": "科技", "meta": { "fields": [ { "name": "等级", "type": "integer", "default": 1, "min": 0, "max": 10, "step": 1 } ] } } },
     { "command": "element.add", "args": { "type": "科技", "name": "基础科技" } },
     { "command": "value.set", "args": { "type": "科技", "element": "基础科技", "field": "等级", "value": 1 } }
   ]
   JSON
   \`\`\`
   批量内所有命令共用同一份状态，任一条失败则全部不生效。
4. 校验失败（退出码 3）：按 stderr 错误信息修正命令后重试，文件不会被写坏。
5. 冲突（退出码 4）：说明有其他编辑先发生；重新 \`summary\` 取新 rev，重新读取目标后再改，不要盲目重放旧修改。
6. 命令成功后 stdout 返回新 \`rev\`；把它作为下一次写入的 \`--if-rev\`。

## 4. 输出与退出码

- 默认输出人读文本：成功时 stdout 为按行文本（写入命令以 \`rev: <rev>\` 结尾）；失败时 stderr 为 \`graft: <消息>\`，用法错误追加一行 \`Try 'graft --help' for more information.\`，stdout 为空。
- 显式机器模式（\`--format json\`、\`--format=json\` 或 \`--json\`，三者等价）：成功时 stdout 输出单个 JSON 对象，含 \`ok: true\`、\`rev\`、\`data\`；失败时 stderr 输出 \`{"ok":false,"error":{"code":"...","message":"...","details":...}}\`，stdout 为空。\`--pretty\` 仅影响 JSON 输出（两空格缩进），文本模式忽略。
- \`--help\` / \`--version\` / \`guide\` / \`commands\` 默认也是人读文本；需要 JSON 时加 \`--format json\`，得到原来的 \`__help__\` / \`__command_help__\` / \`__version__\` / \`__guide__\` / \`__commands__\` 结构。
- 退出码：0 成功；2 用法错误；3 校验 / 业务错误；4 并发冲突（rev 不匹配）；5 文件 / 锁 / IO 错误；6 应用忙 / 暂不可用（可重试）。
- 常见错误码：\`USAGE_ERROR\`、\`VALIDATION_ERROR\`、\`CONFLICT\`、\`LOCKED\`、\`NOT_FOUND\`、\`BUSY\`、\`TIMEOUT\`、\`FILE_IN_USE\`、\`IO_ERROR\`。\`BUSY\` 会自动有限重试；\`TIMEOUT\` 不会自动重试（避免已提交写操作被重复提交）。

## 5. 命令分组（完整参数以 \`graft commands --format json\` 为准）

- 工程：\`summary\`、\`validate\`、\`normalize\`、\`init <path>\`
- 类型：\`type list|get|create|update|delete\`
- 字段：\`field add|update|remove\`
- 内联选项：\`option add|rename|remove|reorder\`
- 元素：\`element list|get|add|rename|delete|duplicate\`
- 字段值：\`value set <type> <element> <field> <json-value>\`（字符串 / 数组 / 对象必须是合法 JSON，例如 \`'"文本"'\`）
- 引用写入：\`reference apply <holder-type> <holder-name> <ref-type> <ref-name> [field]\`
- 页面：\`sheet list|create|rename|delete|reorder\`
- 表格：\`table list|create|update|delete\`
- 布局：\`layout visibility <type> <true|false> [--element <name>] [--sheet <id>]\`、\`layout position <type> <element> <x> <y>\`
- 原子批量：\`graft apply ...\`（从 stdin 或位置参数读 JSON 数组）\n- 自描述：\`graft help init\` / \`graft help apply\`；\`init --help\` / \`apply --help\` 只输出帮助，不执行命令、不读 stdin。\n- \`validate\` 面向原始 JSON 严格校验（缺 source / multiple、非法 options 等损坏内容返回退出码 3，不会修复后谎称 valid）。

## 6. 与桌面应用同时编辑

- 应用打开着同一工程文件时，CLI 会自动通过本机用户私有的 Unix socket / Windows named pipe 进入应用内同一个编辑器会话：
  - CLI 写入立即出现在界面，并进入应用的撤销历史（用户 Ctrl+Z 可撤销）；
  - 界面里刚做的修改马上能被后续 CLI 读取；
  - CLI 成功返回前会循环等待自动保存，直到落盘快照就是当前快照，再返回与之匹配的新 rev；若保存期间工程被切换或持续变化，会明确报错而不返回错配的 rev；
  - 应用正在拖拽等手势时，CLI 会自动等待或返回 \`BUSY\`（退出码 6），有限重试即可。
- 应用没有运行、或打开的是别的文件时，CLI 回退到文件模式：旁路锁（\`<file>.graphcraft.lock\`，带续租心跳，dead pid / 超时 / 损坏的过期锁自动清理）+ 读取最新内容 + 校验 \`--if-rev\` + 原子写回；写入前还会校验磁盘内容仍是读取时的版本，被非协作外部替换时返回 \`CONFLICT\`（退出码 4）不覆盖；并发写入不会丢更新。
- **导出 / 另存即绑定**：应用导出工程文件后会把该文件绑定为当前工程，之后在界面中的编辑会自动原子写回该文件；如需保留独立副本，请重新导出到新路径。打开工程、导出与启动加载本身不会无意义改写绑定文件（只更新本机存档）。
- **关闭 / 切换前保存**：关闭窗口前主进程会先请求渲染进程把 debounce 中的编辑落盘（保存失败会阻止关闭并提示）；切换工程、新建空白或载入示例前也会先强制保存旧工程（失败则阻止切换并提示）。
- **外部修改与冲突**：应用运行中绑定文件被其他编辑器修改时，若当前没有待落盘编辑，会同步到界面并提示（可撤销）；若存在未落盘或正在保存的用户编辑，会暂停自动保存，不静默覆盖外部内容，而是载入外部版本并明确提示「Ctrl+Z 可恢复你的修改」（用户此前的修改保留在撤销历史中）。主进程保存带旁路锁 + 磁盘内容 hash CAS，发现未观察到的外部内容时拒绝覆盖并转为上述冲突流程。
- 绑定路径必须来自打开 / 导出操作签发的一次性令牌；启动恢复只允许上次绑定路径（升级迁移 / 授权缺失时会先请求用户确认再重新授权）。CLI 只操作你指定的工程文件；没有 TCP 端口、没有联网、没有任意代码执行入口。
`;
