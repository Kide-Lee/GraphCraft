#!/usr/bin/env node
/**
 * 启动文件参数解析（electron/launchFile.cjs）纯逻辑回归：
 * - Windows / Linux argv（可执行、开发 app 路径、-- 开关、相对路径）与 mac open-file 单路径；
 * - 接受存在的 .graft / .json 常规文件（大小写不敏感、只看最后一段扩展名）；不存在 / 其它扩展名 / 目录 / 开关 / 其它协议 URL 忽略；
 * - 本地 file:// URI（含 file://localhost 与百分号编码的空格 / 中文）转换为路径后仍走同一套校验；
 *   远端 host、非法百分号编码、query / hash 与其它协议忽略；
 * - 多参数取首个；第二实例 additionalData 与 commandLine 复用的解析；
 * - 待打开队列按序（含重复路径），空队列返回 null。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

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
  const gammaGraft = path.join(temp, 'gamma.graft');
  const childGraft = path.join(temp, 'sub', 'child.graft');
  const multiGraft = path.join(temp, 'x.graph.graft');
  const upperGraft = path.join(temp, 'UPPER.GRAFT');
  const upperJson = path.join(temp, 'UPPER.JSON');
  const notes = path.join(temp, 'notes.txt');
  const graftTxt = path.join(temp, 'foo.graft.txt');
  const txtGraft = path.join(temp, 'foo.txt.graft');
  const spacedGraft = path.join(temp, '启动 文件 示例.graft');
  const dirJson = path.join(temp, 'dir.json');
  const dirGraft = path.join(temp, 'dir.graft');
  const appRoot = path.join(temp, 'app-root');
  const appJson = path.join(temp, 'app.json');
  const appGraft = path.join(temp, 'app.graft');
  const execPath = path.join(temp, 'electron.exe');
  const execJson = path.join(temp, 'electron.json');
  const execGraft = path.join(temp, 'electron.graft');
  fs.mkdirSync(path.join(temp, 'sub'), { recursive: true });
  fs.mkdirSync(dirJson); // 目录即使叫 .json 也不是工程文件
  fs.mkdirSync(dirGraft); // 目录即使叫 .graft 也不是工程文件
  fs.mkdirSync(appRoot, { recursive: true });
  fs.writeFileSync(alpha, '{"name":"alpha"}');
  fs.writeFileSync(beta, '{"name":"beta"}');
  fs.writeFileSync(child, '{"name":"child"}');
  fs.writeFileSync(gammaGraft, '{"name":"gamma"}');
  fs.writeFileSync(childGraft, '{"name":"child-graft"}');
  fs.writeFileSync(multiGraft, '{"name":"multi"}');
  fs.writeFileSync(upperGraft, '{"name":"upper-graft"}');
  fs.writeFileSync(upperJson, '{"name":"upper-json"}');
  fs.writeFileSync(notes, 'not a project');
  fs.writeFileSync(graftTxt, 'not a project');
  fs.writeFileSync(txtGraft, 'not a project');
  fs.writeFileSync(spacedGraft, '{"name":"spaced-graft"}');
  fs.writeFileSync(appJson, '{"name":"app"}');
  fs.writeFileSync(appGraft, '{"name":"app-graft"}');
  fs.writeFileSync(execPath, '');
  fs.writeFileSync(execJson, '');
  fs.writeFileSync(execGraft, '');

  const baseOptions = { cwd: temp, appPath: appRoot, execPath };
  const appPathTarget = { cwd: temp, appPath: appJson, execPath: execJson };
  const graftPathTarget = { cwd: temp, appPath: appGraft, execPath: execGraft };

  check('开发模式 argv（electron <appRoot> --switch alpha.json / gamma.graft）：跳过 app 路径与开关，取首个工程', () => {
    assert.equal(
      resolveLaunchFile([execPath, appRoot, '--no-sandbox', alpha], baseOptions),
      alpha,
    );
    assert.equal(
      resolveLaunchFile([execPath, appRoot, '--no-sandbox', gammaGraft], baseOptions),
      gammaGraft,
    );
    assert.equal(
      resolveLaunchFile([execPath, appRoot, '--inspect=9229', '--remote-debugging-port=0', beta], baseOptions),
      beta,
    );
  });

  check('打包模式 Windows / Linux argv：可执行路径与单/双横线开关跳过；多个文件（含 .graft）取首个', () => {
    assert.equal(resolveLaunchFile([execPath, '--no-sandbox', alpha, beta], baseOptions), alpha);
    assert.equal(resolveLaunchFile([execPath, '--no-sandbox', gammaGraft, beta], baseOptions), gammaGraft);
    assert.equal(resolveLaunchFile(['--user-data-dir=' + temp, '-', '--', beta, alpha], baseOptions), beta);
    assert.equal(resolveLaunchFile([execPath, '-v', '--enable-logging', alpha], baseOptions), alpha);
    assert.equal(resolveLaunchFile([execPath, '--no-sandbox'], baseOptions), null);
    assert.equal(resolveLaunchFile([], baseOptions), null);
    assert.equal(resolveLaunchFile(null, baseOptions), null);
  });

  check('appPath / execPath / skipPaths 即使以 .graft 或 .json 结尾也被跳过', () => {
    assert.equal(resolveLaunchFile([appJson, execJson, alpha], appPathTarget), alpha);
    assert.equal(resolveLaunchFile([appJson, execJson, beta], appPathTarget), beta);
    assert.equal(resolveLaunchFile([appGraft, execGraft, gammaGraft], graftPathTarget), gammaGraft);
    assert.equal(resolveLaunchFile([appGraft, execGraft, beta], graftPathTarget), beta);
    assert.equal(
      resolveLaunchFile([alpha, beta], { ...baseOptions, skipPaths: [alpha] }),
      beta,
    );
    assert.equal(
      resolveLaunchFile([gammaGraft, beta], { ...baseOptions, skipPaths: [gammaGraft] }),
      beta,
    );
    assert.equal(resolveLaunchFile([gammaGraft], { ...baseOptions, skipPaths: [gammaGraft] }), null);
    assert.equal(resolveLaunchFile([alpha], { ...baseOptions, skipPaths: [alpha] }), null);
  });

  check('相对路径按传入 cwd resolve（启动 cwd / second-instance workingDirectory），.graft 与 .json 一致', () => {
    assert.equal(resolveLaunchFile(['alpha.json'], baseOptions), alpha);
    assert.equal(resolveLaunchFile(['gamma.graft'], baseOptions), gammaGraft);
    assert.equal(resolveLaunchFile(['sub/child.json'], baseOptions), child);
    assert.equal(resolveLaunchFile(['sub/child.graft'], baseOptions), childGraft);
    assert.equal(resolveLaunchFile([path.join('sub', 'child.json')], baseOptions), child);
    assert.equal(resolveLaunchFile([path.join('sub', 'child.graft')], baseOptions), childGraft);
    // 第二实例 additionalData / open-file：绝对路径不受 cwd 影响。
    assert.equal(acceptLaunchFilePath(alpha, { ...baseOptions, cwd: os.tmpdir() }), alpha);
    assert.equal(acceptLaunchFilePath(child, { ...baseOptions, cwd: os.tmpdir() }), child);
    assert.equal(acceptLaunchFilePath(gammaGraft, { ...baseOptions, cwd: os.tmpdir() }), gammaGraft);
    assert.equal(acceptLaunchFilePath(childGraft, { ...baseOptions, cwd: os.tmpdir() }), childGraft);
  });

  check('同时接受 .graft 与 .json；大小写不敏感；多段扩展名只看最后一段', () => {
    assert.equal(acceptLaunchFilePath(gammaGraft, baseOptions), gammaGraft);
    assert.equal(acceptLaunchFilePath(alpha, baseOptions), alpha);
    assert.equal(acceptLaunchFilePath(upperGraft, baseOptions), upperGraft);
    assert.equal(acceptLaunchFilePath(upperJson, baseOptions), upperJson);
    assert.equal(acceptLaunchFilePath(multiGraft, baseOptions), multiGraft);
    assert.equal(acceptLaunchFilePath(txtGraft, baseOptions), txtGraft);
  });

  check('不存在 / 其它扩展名（含 .graft.txt 伪装）/ 目录 .graft / 目录 .json / 开关 / URL / 非法 raw 均忽略', () => {
    assert.equal(
      resolveLaunchFile([path.join(temp, 'missing.json'), notes, dirJson, 'sub', beta], baseOptions),
      beta,
    );
    assert.equal(
      resolveLaunchFile([path.join(temp, 'missing.graft'), notes, graftTxt, dirGraft, beta], baseOptions),
      beta,
    );
    assert.equal(resolveLaunchFile([dirJson, dirGraft, notes, graftTxt, 'missing.json', 'missing.graft'], baseOptions), null);
    assert.equal(acceptLaunchFilePath(graftTxt, baseOptions), null);
    assert.equal(acceptLaunchFilePath(dirGraft, baseOptions), null);
    for (const raw of [null, undefined, 123, {}, '', '   ', '-', '--x', 'https://example.com/a.json', 'https://example.com/a.graft']) {
      assert.equal(acceptLaunchFilePath(raw, baseOptions), null, `应忽略 ${raw === null ? 'null' : String(raw)}`);
    }
  });

  check('本地 file:// URI（百分号编码的空格与中文）与 file://localhost 解析为真实 .graft', () => {
    const fileUrl = pathToFileURL(spacedGraft).href;
    assert.match(fileUrl, /^file:\/\//i);
    assert.ok(!fileUrl.includes(' '), 'URI 中的空格应被百分号编码');
    assert.ok(!/[\u4e00-\u9fff]/.test(fileUrl), 'URI 中的中文应被百分号编码');
    assert.equal(acceptLaunchFilePath(fileUrl, baseOptions), spacedGraft);
    assert.equal(resolveLaunchFile([execPath, '--no-sandbox', fileUrl], baseOptions), spacedGraft);
    const localhostUrl = fileUrl.replace(/^file:\/\/\//i, 'file://localhost/');
    assert.match(localhostUrl, /^file:\/\/localhost\//i);
    assert.equal(acceptLaunchFilePath(localhostUrl, baseOptions), spacedGraft);
    assert.equal(resolveLaunchFile([execPath, localhostUrl], baseOptions), spacedGraft);
    // 转换后仍走扩展名白名单、skipPaths 与 stat 常规文件校验。
    assert.equal(acceptLaunchFilePath(fileUrl, { ...baseOptions, skipPaths: [spacedGraft] }), null);
    assert.equal(acceptLaunchFilePath(pathToFileURL(notes).href, baseOptions), null);
    assert.equal(acceptLaunchFilePath(pathToFileURL(dirGraft).href, baseOptions), null);
    assert.equal(acceptLaunchFilePath(pathToFileURL(path.join(temp, 'missing.graft')).href, baseOptions), null);
  });

  check('file:// 远端 host、非法百分号编码、query / hash 与其它协议 URL 均被拒绝', () => {
    const fileUrl = pathToFileURL(spacedGraft).href;
    const remoteUrl = fileUrl.replace(/^file:\/\/\//i, 'file://fileserver.example/');
    assert.match(remoteUrl, /^file:\/\/fileserver\.example\//i);
    assert.equal(acceptLaunchFilePath(remoteUrl, baseOptions), null);
    assert.equal(acceptLaunchFilePath(fileUrl + '?raw=1', baseOptions), null);
    assert.equal(acceptLaunchFilePath(fileUrl + '#section', baseOptions), null);
    assert.equal(acceptLaunchFilePath(fileUrl.replace(/\.graft$/i, '%ZZ.graft'), baseOptions), null);
    assert.equal(acceptLaunchFilePath(fileUrl.replace(/\.graft$/i, '%E4%B8.graft'), baseOptions), null);
    for (const raw of [
      'https://example.com/a.graft',
      'http://example.com/a.json',
      'ftp://example.com/a.graft',
      'file:/tmp/a.graft',
      'file:///',
      '-',
    ]) {
      assert.equal(acceptLaunchFilePath(raw, baseOptions), null, `应忽略 ${raw}`);
    }
  });

  check('resolveLaunchFiles 保持顺序并允许重复有效路径（second-instance commandLine 重新解析）', () => {
    assert.deepEqual(
      resolveLaunchFiles([execPath, appRoot, '--no-sandbox', gammaGraft, '--flag', alpha, beta, gammaGraft], baseOptions),
      [gammaGraft, alpha, beta, gammaGraft],
    );
    // second-instance：additionalData 优先；没有时回退解析 commandLine（可带 workingDirectory）。
    const additionalData = { launchFile: beta };
    assert.equal(acceptLaunchFilePath(additionalData.launchFile, baseOptions), beta);
    const additionalGraft = { launchFile: gammaGraft };
    assert.equal(acceptLaunchFilePath(additionalGraft.launchFile, baseOptions), gammaGraft);
    const commandLine = [execPath, appRoot, '--no-sandbox', 'sub/child.json'];
    assert.equal(resolveLaunchFile(commandLine, { ...baseOptions, cwd: temp }), child);
    const graftCommandLine = [execPath, appRoot, '--no-sandbox', 'sub/child.graft'];
    assert.equal(resolveLaunchFile(graftCommandLine, { ...baseOptions, cwd: temp }), childGraft);
  });

  check('launch 队列：FIFO、重复路径逐项保留、空队列 null、非法入队被忽略', () => {
    const queue = createLaunchQueue();
    assert.equal(queue.length, 0);
    assert.equal(queue.take(), null);
    assert.equal(queue.enqueue(alpha), true);
    assert.equal(queue.enqueue(''), false);
    assert.equal(queue.enqueue(null), false);
    assert.equal(queue.enqueue(gammaGraft), true);
    assert.equal(queue.enqueue(beta), true);
    assert.equal(queue.enqueue(alpha), true);
    assert.equal(queue.enqueue(gammaGraft), true);
    assert.equal(queue.length, 5);
    assert.equal(queue.take(), alpha);
    assert.equal(queue.take(), gammaGraft);
    assert.equal(queue.take(), beta);
    assert.equal(queue.take(), alpha);
    assert.equal(queue.take(), gammaGraft);
    assert.equal(queue.take(), null);
    assert.equal(queue.length, 0);
  });
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}

const failed = results.filter((entry) => !entry.ok);
console.log(`\nlaunch-file: ${results.length - failed.length} 通过 / ${failed.length} 失败 / 共 ${results.length}`);
if (failed.length > 0) process.exit(1);