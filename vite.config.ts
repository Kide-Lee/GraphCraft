import { defineConfig, type HtmlTagDescriptor, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * 构建时注入 CSP（应用只加载 Electron 本地页面，不保留开发服务器）：
 * - 'self' 只允许加载本地打包资源，脚本不允许内联；
 * - style 仍允许 'unsafe-inline'，因为画布定位使用 React 的 style 属性。
 */
function contentSecurityPolicy(): Plugin {
  const policy = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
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

export default defineConfig({
  // 让打包后的 dist/index.html 能通过 Electron 的 file:// 加载相对资源。
  base: './',
  plugins: [react(), contentSecurityPolicy()],
});
