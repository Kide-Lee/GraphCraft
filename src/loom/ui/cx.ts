/**
 * 合并 className 的小工具。
 *
 * 用法：cx(styles.button, active && styles.active, className)
 * 所有假值（false / null / undefined / ''）会被丢弃，避免出现多余空格
 * 或 `undefined` 落进 class 属性。
 */
export function cx(...parts: Array<string | false | null | undefined>): string {
  let result = '';
  for (const part of parts) {
    if (!part) continue;
    result = result ? `${result} ${part}` : part;
  }
  return result;
}