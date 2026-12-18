/**
 * Electron 的 preload.cjs 注入的桌面桥接接口（应用只运行在 Electron 中）。
 */
interface RecipeLoomDesktopApi {
  readonly isDesktop: true;
  saveExport(options: {
    kind: 'json' | 'png';
    suggestedName: string;
    data: Uint8Array;
  }): Promise<{ saved: boolean }>;
}

interface Window {
  recipeLoom: RecipeLoomDesktopApi;
}
