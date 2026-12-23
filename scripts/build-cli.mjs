#!/usr/bin/env node
/**
 * 构建自包含 CLI：src/cli/main.ts + 共享命令层 + 纯模型 → dist-cli/graphcraft.mjs。
 *
 * 产物只 import Node 内置模块（node:*），不依赖仓库、node_modules、TypeScript 运行时；
 * 可直接拷到任意目录 / 任意工作区运行（package.json bin.graphcraft 指向该文件）。
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'dist-cli');
const outFile = path.join(outDir, 'graphcraft.mjs');
const entry = path.join(root, 'src', 'cli', 'main.ts');

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const bundle = await rolldown({
  cwd: root,
  input: entry,
  platform: 'node',
  external: [/^node:/],
});
try {
  await bundle.write({
    file: outFile,
    format: 'esm',
    banner: '#!/usr/bin/env node',
    sourcemap: false,
    minify: false,
  });
} finally {
  await bundle.close();
}
if (!fs.existsSync(outFile)) {
  console.error('[build-cli] 未生成产物：', outFile);
  process.exit(1);
}
fs.chmodSync(outFile, 0o755);
const text = fs.readFileSync(outFile, 'utf8');
// 自包含守卫：除 Node 内置模块外不得有任何外部 import / require。
const imports = [...text.matchAll(/(?:^|\n)\s*(?:import[^'"]*['"]([^'"]+)['"]|require\(['"]([^'"]+)['"]\))/g)]
  .map((match) => match[1] ?? match[2]);
const externalImports = imports.filter((spec) => !spec.startsWith('node:'));
if (externalImports.length > 0) {
  console.error('[build-cli] 产物包含非内置依赖：', [...new Set(externalImports)].join(', '));
  process.exit(1);
}
const sizeKb = (fs.statSync(outFile).size / 1024).toFixed(1);
console.log(`[build-cli] 已生成 ${path.relative(root, outFile)}（${sizeKb} kB，自包含 ESM）`);
