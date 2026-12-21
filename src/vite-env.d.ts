/**
 * Vite 的 CSS Modules 类型声明。
 *
 * 项目没有引入整套 `vite/client` 类型（那份声明会顺带打开 import.meta.env
 * 等本项目并不使用的入口），这里只补 CSS Modules 需要的那一条：
 * `import styles from './X.module.css'` 得到一个类名映射。
 */
declare module '*.module.css' {
  const classes: { readonly [key: string]: string };
  export default classes;
}