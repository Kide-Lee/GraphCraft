'use strict';

/**
 * 启动 / 第二实例文件参数解析（纯工具，可在 Node 中单测）。
 *
 * 只接受「存在的 .graft / .json 常规文件」（扩展名大小写不敏感，只看最后一段）；
 * 命令行开关、可执行文件、开发模式 app 路径、不存在的路径、其它扩展名与目录一律忽略。
 * 主进程只在这里 stat 候选路径，
 * 真正读取仍必须经 projectFiles.authorizePath + issueBindToken + stageBind 的授权路径。
 */

const fs = require('node:fs');
const path = require('node:path');

const PROJECT_LAUNCH_EXTENSIONS = new Set(['.graft', '.json']);

function pathKey(value) {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * 校验单个候选参数；合法时返回按 cwd 解析后的绝对路径，否则返回 null。
 * @param {unknown} raw
 * @param {{ cwd?: string, appPath?: string, execPath?: string, skipPaths?: string[] }} [options]
 * @returns {string | null}
 */
function acceptLaunchFilePath(raw, options = {}) {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value || value.length > 4096 || value.includes('\u0000')) return null;
  // 命令行开关（- / --）与协议 URL 不是本地工程路径。
  if (value.startsWith('-')) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value)) return null;
  const cwd = typeof options.cwd === 'string' && options.cwd ? path.resolve(options.cwd) : process.cwd();
  const resolved = path.resolve(cwd, value);
  if (!PROJECT_LAUNCH_EXTENSIONS.has(path.extname(resolved).toLowerCase())) return null;

  const skipKeys = new Set();
  const addSkip = (candidate) => {
    if (typeof candidate !== 'string' || !candidate) return;
    skipKeys.add(pathKey(path.resolve(cwd, candidate)));
  };
  addSkip(options.appPath);
  addSkip(options.execPath);
  if (Array.isArray(options.skipPaths)) {
    for (const candidate of options.skipPaths) addSkip(candidate);
  }
  if (skipKeys.has(pathKey(resolved))) return null;

  try {
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) return null;
  } catch {
    return null;
  }
  return resolved;
}

/**
 * 从 argv 收集全部合法的启动工程路径（保持参数顺序）。
 * @param {unknown} argv
 * @param {{ cwd?: string, appPath?: string, execPath?: string, skipPaths?: string[] }} [options]
 * @returns {string[]}
 */
function resolveLaunchFiles(argv, options = {}) {
  if (!Array.isArray(argv)) return [];
  const result = [];
  for (const arg of argv) {
    const resolved = acceptLaunchFilePath(arg, options);
    if (resolved) result.push(resolved);
  }
  return result;
}

/**
 * 从 argv 取第一个合法启动工程路径（多参数时首个生效）。
 * @param {unknown} argv
 * @param {{ cwd?: string, appPath?: string, execPath?: string, skipPaths?: string[] }} [options]
 * @returns {string | null}
 */
function resolveLaunchFile(argv, options = {}) {
  return resolveLaunchFiles(argv, options)[0] ?? null;
}

/**
 * 待打开启动文件队列：重复路径也按入队顺序逐项取出；空队列返回 null。
 */
function createLaunchQueue() {
  /** @type {string[]} */
  const items = [];
  return {
    enqueue(filePath) {
      if (typeof filePath !== 'string' || !filePath) return false;
      items.push(filePath);
      return true;
    },
    take() {
      if (items.length === 0) return null;
      return items.shift() ?? null;
    },
    get length() {
      return items.length;
    },
  };
}

module.exports = {
  acceptLaunchFilePath,
  resolveLaunchFiles,
  resolveLaunchFile,
  createLaunchQueue,
};
