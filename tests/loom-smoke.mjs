#!/usr/bin/env node
/**
 * 兼容入口：原 loom-smoke 已按功能拆成 tests/e2e/loom/suites/*。
 *
 * 本入口等价于 `run.mjs --all --no-build`（假定 dist 已构建；保留原语义，外层
 * `npm run test:electron` 先构建）。其余参数（--show、--no-docs、--jobs N、
 * --update-fixtures 等）原样透传给增量运行器；未带参数时默认跑全量。
 * 新增用法请直接 `npm run test:e2e -- ...`。
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const runner = fileURLToPath(new URL('./e2e/loom/run.mjs', import.meta.url));
const result = spawnSync(process.execPath, [runner, '--all', '--no-build', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: process.env,
});
if (result.error) {
  console.error('兼容入口启动 run.mjs 失败：', result.error);
  process.exit(1);
}
process.exit(result.status ?? 1);
