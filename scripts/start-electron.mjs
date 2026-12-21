#!/usr/bin/env node
/**
 * 构建后启动桌面版的启动器。
 *
 * 相比直接调用 electron CLI，它会：
 * - 剔除外层 Electron 进程可能遗留的 ELECTRON_RUN_AS_NODE，确保以真正的桌面进程启动；
 * - 只加载已构建的 dist/index.html，不启动任何开发服务器；
 * - 在受限终端（嵌套 Electron / CI 沙箱）里 Chromium 沙箱无法初始化时，
 *   自动以 --no-sandbox 重试一次，并明确警告。正常桌面环境仍使用默认沙箱。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/**
 * STATUS_BREAKPOINT (0x80000003)：Electron 沙箱初始化失败时会以此码在窗口创建前退出。
 * Node 在不同 Windows 环境下可能给出有符号值 -2147483645 或无符号值 2147483651，两者都要识别。
 */
const SANDBOX_FAILURE_CODES = new Set([-2147483645, 2147483651]);
const SANDBOX_FALLBACK_WINDOW_MS = 15000;
/** Crashpad 自身的 0xFFFF7003：进程处于低完整性或用户数据目录不可用时会出现。 */
const CRASHPAD_FAILURE_CODES = new Set([-36861, 4294930435]);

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
const explicitNoSandbox = env.GRAPHCRAFT_DISABLE_SANDBOX === '1';

function launchElectron(extraArgs) {
  console.log('[桌面版] 正在打开「GraphCraft」窗口…（关闭窗口后命令才会结束）');
  return new Promise((resolve) => {
    const child = spawn(electronBinary, ['.', ...extraArgs], {
      cwd: root,
      stdio: 'inherit',
      env,
    });
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    child.once('error', (error) => {
      console.error(`[桌面版] 无法启动 Electron：${error.message}`);
      finish({ code: 1, failedToSpawn: true });
    });
    child.once('exit', (code, signal) => finish({ code, signal }));
  });
}

async function main() {
  const startedAt = Date.now();
  let result = await launchElectron(explicitNoSandbox ? ['--no-sandbox'] : []);

  if (
    !explicitNoSandbox &&
    !result.failedToSpawn &&
    SANDBOX_FAILURE_CODES.has(result.code) &&
    Date.now() - startedAt < SANDBOX_FALLBACK_WINDOW_MS
  ) {
    console.warn(
      '[桌面版] 当前终端环境中 Chromium 沙箱无法初始化（退出码 -2147483645）。\n' +
        '[桌面版] 正在使用 --no-sandbox 重试一次；这只影响本次启动的进程隔离。',
    );
    result = await launchElectron(['--no-sandbox']);
  }

  if (result.failedToSpawn) {
    process.exitCode = 1;
    return;
  }
  if (result.signal) {
    console.error(`[桌面版] Electron 被信号 ${result.signal} 终止。`);
    process.exitCode = 1;
    return;
  }
  if (result.code !== 0) {
    console.error(`[桌面版] Electron 异常退出，退出码 ${result.code}。`);
    if (CRASHPAD_FAILURE_CODES.has(result.code)) {
      console.error(
        '[桌面版] 禁用沙箱后仍然无法初始化 Crashpad。常见原因是工作区目录或 electron.exe 被外部沙箱工具标成了 Low 完整性级别（文件本身和代码没有问题）。\n' +
          '[桌面版] 请在普通 PowerShell（Medium 完整性）中执行以下命令恢复工作区的完整性标签，然后重新运行 npm run dev：\n' +
          `  icacls "${root}" /setintegritylevel "(OI)(CI)M" /T /C`,
      );
    }
    process.exitCode = 1;
    return;
  }
  process.exitCode = 0;
}

main().catch((error) => {
  console.error(`[桌面版] 启动失败：${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
