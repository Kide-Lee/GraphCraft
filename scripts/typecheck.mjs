#!/usr/bin/env node
/**
 * 类型检查入口。
 *
 * 永远使用项目 node_modules 里的 TypeScript，而不是 PATH 上的全局 tsc：
 * - Windows 上全局 tsc 往往不存在，npm scripts 自然落到 node_modules/.bin/tsc；
 * - Linux（Debian/Ubuntu 的 node-typescript 包）等环境可能装了一个旧版
 *   /usr/bin/tsc（如 4.9），它不认识 tsconfig 里的 "moduleResolution": "bundler"
 *   等 TS 5.0+ 选项，会报 TS6046 / TS5023 / TS5070。
 *
 * 这样无论是 Windows 还是 Linux，都会用 package-lock.json 锁定的同版本编译器。
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let tscBin;
try {
  const typescriptPkg = require.resolve('typescript/package.json', { paths: [root] });
  tscBin = path.join(path.dirname(typescriptPkg), 'bin', 'tsc');
} catch {
  console.error('[类型检查] 未找到 TypeScript，请先在项目根目录运行 npm install。');
  process.exit(1);
}

const { spawnSync } = await import('node:child_process');
const result = spawnSync(process.execPath, [tscBin, '--noEmit', ...process.argv.slice(2)], {
  cwd: root,
  stdio: 'inherit',
});
if (result.error) {
  console.error(`[类型检查] 无法执行 TypeScript：${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
