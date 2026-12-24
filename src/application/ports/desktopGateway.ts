/** 应用所需的桌面能力，不包含仅为旧版本保留的 saveExport。 */
export type DesktopGateway = Pick<
  GraphCraftDesktopApi,
  | 'isDesktop'
  | 'files'
  | 'project'
  | 'windowControls'
  | 'openProject'
  | 'takeLaunchProject'
  | 'onLaunchProjectAvailable'
  | 'prepareExport'
  | 'writeExport'
  | 'toggleDevTools'
>;

export interface DesktopGatewayAccess {
  /** 可选能力：用于保留文件控件在非桌面环境中的降级行为。 */
  optional(): DesktopGateway | undefined;
  /** 必需能力：不可用时明确失败，由调用方展示错误。 */
  get(): DesktopGateway;
}

/** 延迟解析端口；测试可传入内存实现，不需要 window、React 或 Electron。 */
export function createDesktopGateway(
  resolve: () => DesktopGateway | undefined,
): DesktopGatewayAccess {
  return {
    optional: resolve,
    get() {
      const gateway = resolve();
      if (!gateway) throw new Error('桌面桥接不可用');
      return gateway;
    },
  };
}

// 只有这个适配器读取 preload 注入的全局桥接；导入模块时不访问 window。
const electronGateway = createDesktopGateway(() =>
  typeof window === 'undefined' ? undefined : window.graphCraft,
);
const providers: Array<{ gateway: DesktopGateway | undefined }> = [];

/**
 * 在应用启动或测试 setup 时注入宿主实现。返回幂等 disposer，支持嵌套注入及乱序清理；
 * 注入 undefined 可显式模拟无桌面环境。它不发布 React 状态，勿在渲染期间切换。
 */
export function provideDesktopGateway(gateway: DesktopGateway | undefined): () => void {
  const provider = { gateway };
  providers.push(provider);
  return () => {
    const index = providers.indexOf(provider);
    if (index >= 0) providers.splice(index, 1);
  };
}

const applicationGateway = createDesktopGateway(() =>
  providers.length ? providers[providers.length - 1].gateway : electronGateway.optional(),
);

export const desktopGateway = applicationGateway.get;
export const optionalDesktopGateway = applicationGateway.optional;
