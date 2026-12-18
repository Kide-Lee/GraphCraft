import { defineConfig, type HtmlTagDescriptor, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const DEV_ORIGIN = 'http://127.0.0.1:5173';
const DEV_SOCKET_ORIGIN = 'ws://127.0.0.1:5173';

/**
 * 同时服务网页版与 Electron：
 * - 'self' 在生产构建中只允许加载本地资源；开发模式额外允许 Vite 的 HMR 连接与内联刷新脚本；
 * - 内联样式仍用 'unsafe-inline'，因为画布定位使用 React 的 style 属性。
 */
function contentSecurityPolicy(dev: boolean): Plugin {
  const policy = [
    "default-src 'self'",
    dev ? "script-src 'self' 'unsafe-inline'" : "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    dev ? `connect-src 'self' ${DEV_ORIGIN} ${DEV_SOCKET_ORIGIN}` : "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
  ].join('; ');

  return {
    name: 'recipe-loom:csp',
    transformIndexHtml: {
      order: 'pre',
      handler(): HtmlTagDescriptor[] {
        return [
          {
            tag: 'meta',
            attrs: { 'http-equiv': 'Content-Security-Policy', content: policy },
            injectTo: 'head-prepend',
          },
        ];
      },
    },
  };
}

export default defineConfig(({ command }) => ({
  // 让打包后的 dist/index.html 能通过 Electron 的 file:// 加载相对资源。
  base: './',
  plugins: [react(), contentSecurityPolicy(command === 'serve')],
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
}));
