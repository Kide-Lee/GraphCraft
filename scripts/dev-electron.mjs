#!/usr/bin/env node
/**
 * 配方织机 · Electron 开发启动器
 *
 * 1. 复用已在运行的 Vite 开发服务，否则启动一个；
 * 2. 等服务可访问后启动 Electron，并把服务地址传给主进程；
 * 3. Electron 退出时一并关闭由本脚本启动的 Vite。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const host = '127.0.0.1';
const port = 5173;
const devUrl = `http://${host}:${port}/`;
const viteEntry = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');

let viteProcess = null;
let ownsVite = false;
let electronProcess = null;
let shuttingDown = false;

/** 确认端口上运行的是本项目的 Vite 页面，而不是别的服务。 */
function isDevServerReady() {
  return new Promise((resolve) => {
    const request = http.get(devUrl, (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        resolve(false);
        return;
      }
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        if (body.length < 65536) body += chunk;
      });
      response.on('end', () => resolve(body.includes('/src/main.tsx') && body.includes('id="root"')));
      response.on('error', () => resolve(false));
    });
    request.setTimeout(700, () => request.destroy());
    request.on('error', () => resolve(false));
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForDevServer(child, timeoutMs = 30000) {
  let exited = false;
  let exitCode = null;
  child.once('exit', (code) => {
    exited = true;
    exitCode = code;
  });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (exited) throw new Error(`Vite 提前退出（退出码 ${exitCode ?? '未知'}）`);
    if (await isDevServerReady()) return;
    await sleep(200);
  }
  throw new Error(`等待 Vite 开发服务超时：${devUrl}`);
}

async function main() {
  let electronBinary;
  try {
    electronBinary = require('electron');
  } catch {
    throw new Error('未找到 Electron，请先在项目根目录运行 npm install。');
  }
  if (typeof electronBinary !== 'string' || !fs.existsSync(electronBinary)) {
    throw new Error('Electron 可执行文件不存在，请重新运行 npm install。');
  }

  if (await isDevServerReady()) {
    console.log(`[桌面开发] 检测到已运行的 Vite 开发服务，直接复用：${devUrl}`);
  } else {
    if (!fs.existsSync(viteEntry)) {
      throw new Error('未找到 Vite，请先在项目根目录运行 npm install。');
    }
    viteProcess = spawn(
      process.execPath,
      [viteEntry, '--host', host, '--port', String(port), '--strictPort'],
      { cwd: root, stdio: 'inherit', env: process.env },
    );
    ownsVite = true;
    viteProcess.once('exit', (code) => {
      if (!shuttingDown && ownsVite) {
        console.error(`[桌面开发] Vite 已退出（退出码 ${code ?? '未知'}），正在关闭 Electron。`);
        if (electronProcess && electronProcess.exitCode === null) electronProcess.kill();
        process.exitCode = code || 1;
      }
    });
    await waitForDevServer(viteProcess);
  }

  console.log(`[桌面开发] 正在启动 Electron 窗口：${devUrl}`);
  const env = { ...process.env, VITE_DEV_SERVER_URL: devUrl };
  // 某些终端 / 桌面环境会从外层 Electron 进程继承这个变量；
  // 它会让 electron.exe 以纯 Node 模式运行，主进程就 require 不到 electron。
  delete env.ELECTRON_RUN_AS_NODE;
  const electronArgs = ['.'];
  if (process.env.RECIPE_LOOM_DISABLE_SANDBOX === '1') electronArgs.push('--no-sandbox');
  electronProcess = spawn(electronBinary, electronArgs, {
    cwd: root,
    stdio: 'inherit',
    env,
  });
  electronProcess.once('exit', (code) => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (ownsVite && viteProcess && viteProcess.exitCode === null) viteProcess.kill();
    process.exitCode = code ?? 0;
  });
}

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (electronProcess && electronProcess.exitCode === null) electronProcess.kill();
  if (ownsVite && viteProcess && viteProcess.exitCode === null) viteProcess.kill();
  // 留一点时间给子进程结束；无论如何脚本本身不挂住终端。
  setTimeout(() => process.exit(signal === 'SIGTERM' ? 143 : 130), 1200).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

main().catch((error) => {
  console.error(`[桌面开发] ${error instanceof Error ? error.message : String(error)}`);
  shuttingDown = true;
  if (ownsVite && viteProcess && viteProcess.exitCode === null) viteProcess.kill();
  process.exitCode = 1;
});
