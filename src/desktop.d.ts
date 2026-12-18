/**
 * Electron 的 preload.cjs 注入的桌面桥接接口（应用只运行在 Electron 中）。
 */
interface RecipeLoomWindowControls {
  minimize(): void;
  toggleMaximize(): void;
  close(): void;
  isMaximized(): Promise<boolean>;
  onMaximizedChange(listener: (maximized: boolean) => void): () => void;
}

interface RecipeLoomDesktopApi {
  readonly isDesktop: true;
  windowControls: RecipeLoomWindowControls;
  saveExport(options: {
    kind: 'json' | 'png';
    suggestedName: string;
    data: Uint8Array;
  }): Promise<{ saved: boolean }>;
  toggleDevTools(): void;
}

interface Window {
  recipeLoom: RecipeLoomDesktopApi;
}
