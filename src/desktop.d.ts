/**
 * Electron 的 preload.cjs 注入的桌面桥接接口（应用只运行在 Electron 中）。
 */
interface GraphCraftWindowControls {
  minimize(): void;
  toggleMaximize(): void;
  close(): void;
  isMaximized(): Promise<boolean>;
  onMaximizedChange(listener: (maximized: boolean) => void): () => void;
}

interface GraphCraftFileApi {
  /** 弹出系统文件选择器；返回正斜杠路径，取消返回 null。 */
  pickFile(options?: {
    title?: string;
    /** 不带点的扩展名列表，例如 ['png', 'json']。 */
    extensions?: string[];
    defaultPath?: string;
  }): Promise<string | null>;
  /** 弹出系统目录选择器；返回正斜杠路径，取消返回 null。 */
  pickDirectory(options?: { title?: string; defaultPath?: string }): Promise<string | null>;
  /** 查询路径存在性（只读）。 */
  statPath(path: string): Promise<{ exists: boolean; isDirectory: boolean; path: string }>;
  /** 在系统文件管理器中显示文件；文件不存在时尝试打开其所在目录。 */
  revealPath(path: string): Promise<{ ok: boolean; error?: string }>;
  /** 默认工程目录：系统“文档”目录（正斜杠）。 */
  defaultProjectDir(): Promise<string>;
}

interface GraphCraftExternalChange {
  path: string;
  text?: string;
  hash?: string;
  mtimeMs?: number;
  /** 主进程读取失败（例如文件过大）。 */
  error?: string;
  message?: string;
}

/** 绑定工程文件窄接口：只作用于主进程当前绑定的文件。 */
interface GraphCraftProjectFileBindResult {
  ok: boolean;
  path?: string;
  epoch?: number;
  hash?: string | null;
  text?: string | null;
  mtimeMs?: number | null;
  code?: string;
  error?: string;
}

interface GraphCraftProjectFileApi {
  /** 绑定路径必须携带打开 / 导出操作签发的一次性令牌（导出/已确认内容等场景直接提交）。 */
  bind(filePath: string, bindToken: string): Promise<GraphCraftProjectFileBindResult>;
  /** 两阶段绑定第一步：暂存读取候选内容，不改变当前绑定。 */
  stageBind(filePath: string, bindToken: string): Promise<GraphCraftProjectFileBindResult & { stageId?: string; lockSkipped?: boolean }>;
  /** 两阶段绑定第二步：内容未变才提交绑定（旧绑定保留到这一步）。 */
  commitBind(stageId: string): Promise<GraphCraftProjectFileBindResult>;
  cancelBind(stageId: string): Promise<{ ok: boolean }>;
  /** 渲染层确认已处理某外部 hash（应用或明确忽略）；确认前旧基线保存会被 CAS 拒绝。 */
  acknowledgeChange(hash: string): Promise<{ ok: boolean; hash?: string; error?: string; currentHash?: string }>;
  /** 启动恢复上次绑定文件（仅启动阶段一次；升级迁移时主进程弹确认后重新授权）。 */
  restore(filePath: string): Promise<GraphCraftProjectFileBindResult>;
  unbind(): Promise<{ ok: boolean; epoch?: number; error?: string }>;
  save(data: Uint8Array, expectedProjectPath?: string): Promise<{ ok: boolean; path?: string; hash?: string; error?: string; code?: string; message?: string; conflict?: boolean; diskHash?: string }>;
  read(): Promise<{ path: string; text?: string; hash?: string; mtimeMs?: number; epoch?: number; error?: string } | null>;
  /** 当前绑定 epoch（每次 bind/unbind 递增；CLI 执行期间切换工程会被拒绝）。 */
  epoch(): number;
  onExternalChange(listener: (change: GraphCraftExternalChange) => void): () => void;
}

/** 应用内本地 CLI 桥（Unix socket / Windows named pipe，无 TCP）。 */
interface GraphCraftCliBridgeApi {
  onRequest(
    handler: (request: {
      action: string;
      payload: Record<string, unknown>;
      requestId?: number;
      deadline?: number;
    }) => unknown,
  ): () => void;
  /** 主进程请求超时后发送取消；渲染层在提交前检查以避免超时后仍写入。 */
  isCancelled(requestId: number): boolean;
}

interface GraphCraftDesktopApi {
  readonly isDesktop: true;
  windowControls: GraphCraftWindowControls;
  files: GraphCraftFileApi;
  project: GraphCraftProjectFileApi;
  cliBridge: GraphCraftCliBridgeApi;
  /** 通过系统选择器打开一个 .graft / .json 工程，返回正斜杠路径与 UTF-8 文本；取消返回 null。 */
  openProject(): Promise<{ path: string; text: string; hash?: string; bindToken: string | null } | null>;
  /**
   * 取出主进程排队的启动参数 / 第二实例 / macOS open-file 待打开工程：
   * 返回主进程已授权的正斜杠路径与一次性绑定令牌；队列空返回 null。
   * 仅主窗口可调用，渲染层无法借此指定任意路径。
   */
  takeLaunchProject?(): Promise<{ path: string; bindToken: string | null } | null>;
  /** 订阅主进程「有新的启动文件待取」通知（无路径负载）；返回退订函数。 */
  onLaunchProjectAvailable?(listener: () => void): () => void;
  /**
   * 先选择导出位置，取得一次性 token；取消返回 null。
   * kind:'json' 为兼容保留的工程文件导出类型：默认文件名为 .graft，同时提供 .json 选项。
   */
  prepareExport(options: {
    kind: 'json' | 'png';
    suggestedName: string;
  }): Promise<{ token: string; filePath: string } | null>;
  /** 用 prepareExport 的 token 写入导出字节。 */
  writeExport(token: string, data: Uint8Array): Promise<{ saved: boolean; filePath?: string; bindToken?: string | null }>;
  saveExport(options: {
    kind: 'json' | 'png';
    suggestedName: string;
    data: Uint8Array;
  }): Promise<{ saved: boolean; filePath?: string }>;
  toggleDevTools(): void;
}

interface Window {
  graphCraft: GraphCraftDesktopApi;
}
