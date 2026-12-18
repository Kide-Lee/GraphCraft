#!/usr/bin/env node
/**
 * 构建后启动桌面版的轻量启动器（相当于 electron .）。
 *
 * 相比直接调用 electron CLI，它会剔除外层 Electron 进程可能遗留的
 * ELECTRON_RUN_AS_NODE，确保本应用总是以真正的桌面进程启动。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let electronBinary;
try {
  electronBinary = require('electron');
} catch {
  console.error('[桌面版] 未找到 Electron，请先在项目根目录运行 npm install。');
  process.exit(1);
}
if (typeof electronBinary !== 'string' || !fs.existsSync(electronBinary)) {
  console.error('[桌面版] Electron 可执行文件不存在，请重新运行 npm install。');
  process.exit(1);
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const args = ['.'];
if (env.RECIPE_LOOM_DISABLE_SANDBOX === '1') args.push('--no-sandbox');

const child = spawn(electronBinary, args, { cwd: root, stdio: 'inherit', env });
child.on('error', (error) => {
  console.error(`[桌面版] 无法启动 Electron：${error.message}`);
  process.exitCode = 1;
});
child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
