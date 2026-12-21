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
    name: 'graphcraft:csp',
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
  build: {
    rolldownOptions: {
      output: {
        // 主入口原本把 React、四语翻译表和整本图标字典都并进一个约 740 kB 的 chunk，
        // 触发 >500 kB 的体积警告。这三块内容互不相干、体积稳定，单独成 chunk 后
        // 主 chunk 只含应用代码，体积降到阈值以下，且每个文件都可被 V8 独立解析。
        codeSplitting: {
          groups: [
            {
              name: 'react',
              test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 30,
            },
            {
              name: 'i18n',
              test: /[\\/]src[\\/]loom[\\/]i18n[\\/]/,
              priority: 20,
            },
            {
              name: 'icons',
              test: /[\\/]src[\\/]loom[\\/]icons[\\/]/,
              priority: 10,
            },
          ],
        },
      },
    },
  },
});
