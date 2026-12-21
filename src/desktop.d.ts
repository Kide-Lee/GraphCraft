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

interface GraphCraftDesktopApi {
  readonly isDesktop: true;
  windowControls: GraphCraftWindowControls;
  files: GraphCraftFileApi;
  /** 通过系统选择器打开一个 .json 工程，返回正斜杠路径与 UTF-8 文本；取消返回 null。 */
  openProject(): Promise<{ path: string; text: string } | null>;
  /** 先选择导出位置，取得一次性 token；取消返回 null。 */
  prepareExport(options: {
    kind: 'json' | 'png';
    suggestedName: string;
  }): Promise<{ token: string; filePath: string } | null>;
  /** 用 prepareExport 的 token 写入导出字节。 */
  writeExport(token: string, data: Uint8Array): Promise<{ saved: boolean; filePath?: string }>;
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
