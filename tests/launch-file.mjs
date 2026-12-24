#!/usr/bin/env node
/**
 * 启动文件参数解析（electron/launchFile.cjs）纯逻辑回归：
 * - Windows / Linux argv（可执行、开发 app 路径、-- 开关、相对路径）与 mac open-file 单路径；
 * - 只接受存在的 .json 常规文件；不存在 / 非 json / 目录 / 开关 / URL 忽略；
 * - 多参数取首个；第二实例 additionalData 与 commandLine 复用的解析；
 * - 待打开队列按序（含重复路径），空队列返回 null。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { acceptLaunchFilePath, resolveLaunchFile, resolveLaunchFiles, createLaunchQueue } = require(
  '../electron/launchFile.cjs',
);

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'graphcraft-launch-file-'));
const results = [];
function check(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (error) {
    results.push({ name, ok: false });
    console.error(`  ✗ ${name}\n      ${error?.stack || error}`);
  }
}

try {
  const alpha = path.join(temp, 'alpha.json');
  const beta = path.join(temp, 'beta.json');
  const child = path.join(temp, 'sub', 'child.json');
  const notes = path.join(temp, 'notes.txt');
  const dirJson = path.join(temp, 'dir.json');
  const appRoot = path.join(temp, 'app-root');
  const appJson = path.join(temp, 'app.json');
  const execPath = path.join(temp, 'electron.exe');
  const execJson = path.join(temp, 'electron.json');
  fs.mkdirSync(path.join(temp, 'sub'), { recursive: true });
  fs.mkdirSync(dirJson); // 目录即使叫 .json 也不是工程文件
  fs.mkdirSync(appRoot, { recursive: true });
  fs.writeFileSync(alpha, '{"name":"alpha"}');
  fs.writeFileSync(beta, '{"name":"beta"}');
  fs.writeFileSync(child, '{"name":"child"}');
  fs.writeFileSync(notes, 'not a project');
  fs.writeFileSync(appJson, '{"name":"app"}');
  fs.writeFileSync(execPath, '');
  fs.writeFileSync(execJson, '');

  const baseOptions = { cwd: temp, appPath: appRoot, execPath };
  const appPathTarget = { cwd: temp, appPath: appJson, execPath: execJson };

  check('开发模式 argv（electron <appRoot> --switch alpha.json）：跳过 app 路径与开关，取首个 .json', () => {
    assert.equal(
      resolveLaunchFile([execPath, appRoot, '--no-sandbox', alpha], baseOptions),
      alpha,
    );
    assert.equal(
      resolveLaunchFile([execPath, appRoot, '--inspect=9229', '--remote-debugging-port=0', beta], baseOptions),
      beta,
    );
  });

  check('打包模式 Windows / Linux argv：可执行路径与单/双横线开关跳过；多个文件取首个', () => {
    assert.equal(resolveLaunchFile([execPath, '--no-sandbox', alpha, beta], baseOptions), alpha);
    assert.equal(resolveLaunchFile(['--user-data-dir=' + temp, '-', '--', beta, alpha], baseOptions), beta);
    assert.equal(resolveLaunchFile([execPath, '-v', '--enable-logging', alpha], baseOptions), alpha);
    assert.equal(resolveLaunchFile([execPath, '--no-sandbox'], baseOptions), null);
    assert.equal(resolveLaunchFile([], baseOptions), null);
    assert.equal(resolveLaunchFile(null, baseOptions), null);
  });

  check('appPath / execPath / skipPaths 即使以 .json 结尾也被跳过', () => {
    assert.equal(resolveLaunchFile([appJson, execJson, alpha], appPathTarget), alpha);
    assert.equal(resolveLaunchFile([appJson, execJson, beta], appPathTarget), beta);
    assert.equal(
      resolveLaunchFile([alpha, beta], { ...baseOptions, skipPaths: [alpha] }),
      beta,
    );
    assert.equal(resolveLaunchFile([alpha], { ...baseOptions, skipPaths: [alpha] }), null);
  });

  check('相对路径按传入 cwd resolve（启动 cwd / second-instance workingDirectory）', () => {
    assert.equal(resolveLaunchFile(['alpha.json'], baseOptions), alpha);
    assert.equal(resolveLaunchFile(['sub/child.json'], baseOptions), child);
    assert.equal(resolveLaunchFile([path.join('sub', 'child.json')], baseOptions), child);
    // 第二实例 additionalData / open-file：绝对路径不受 cwd 影响。
    assert.equal(acceptLaunchFilePath(alpha, { ...baseOptions, cwd: os.tmpdir() }), alpha);
    assert.equal(acceptLaunchFilePath(child, { ...baseOptions, cwd: os.tmpdir() }), child);
  });

  check('不存在 / 非 .json / 目录 .json / 开关 / URL / 非法 raw 均忽略', () => {
    assert.equal(
      resolveLaunchFile([path.join(temp, 'missing.json'), notes, dirJson, 'sub', beta], baseOptions),
      beta,
    );
    assert.equal(resolveLaunchFile([dirJson, notes, 'missing.json'], baseOptions), null);
    for (const raw of [null, undefined, 123, {}, '', '   ', '-', '--x', 'https://example.com/a.json']) {
      assert.equal(acceptLaunchFilePath(raw, baseOptions), null, `应忽略 ${String(raw)}`);
    }
  });

  check('resolveLaunchFiles 保持顺序并允许重复有效路径（second-instance commandLine 重新解析）', () => {
    assert.deepEqual(
      resolveLaunchFiles([execPath, appRoot, '--no-sandbox', alpha, '--flag', beta, alpha], baseOptions),
      [alpha, beta, alpha],
    );
    // second-instance：additionalData 优先；没有时回退解析 commandLine（可带 workingDirectory）。
    const additionalData = { launchFile: beta };
    assert.equal(acceptLaunchFilePath(additionalData.launchFile, baseOptions), beta);
    const commandLine = [execPath, appRoot, '--no-sandbox', 'sub/child.json'];
    assert.equal(resolveLaunchFile(commandLine, { ...baseOptions, cwd: temp }), child);
  });

  check('launch 队列：FIFO、重复路径逐项保留、空队列 null、非法入队被忽略', () => {
    const queue = createLaunchQueue();
    assert.equal(queue.length, 0);
    assert.equal(queue.take(), null);
    assert.equal(queue.enqueue(alpha), true);
    assert.equal(queue.enqueue(''), false);
    assert.equal(queue.enqueue(null), false);
    assert.equal(queue.enqueue(beta), true);
    assert.equal(queue.enqueue(alpha), true);
    assert.equal(queue.length, 3);
    assert.equal(queue.take(), alpha);
    assert.equal(queue.take(), beta);
    assert.equal(queue.take(), alpha);
    assert.equal(queue.take(), null);
    assert.equal(queue.length, 0);
  });
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}

const failed = results.filter((entry) => !entry.ok);
console.log(`\nlaunch-file: ${results.length - failed.length} 通过 / ${failed.length} 失败 / 共 ${results.length}`);
if (failed.length > 0) process.exit(1);
