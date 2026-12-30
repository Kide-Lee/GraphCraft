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
const { fileURLToPath } = require('node:url');

const PROJECT_LAUNCH_EXTENSIONS = new Set(['.graft', '.json']);

function pathKey(value) {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * 把本地 file:// URI 转成绝对路径；不是可接受的本地 file URI 时返回 null。
 * 只接受本机 host（空或 localhost）、不含账号 / query / hash（文件名中的字面 ? # 需百分号编码）、
 * 百分号编码合法且转换后不含 NUL / 超长的 URI；远端 host、非法编码与其它协议一律拒绝。
 * Linux 桌面以 %U 启动时可能把本地工程递送为 file:// URI。
 * @param {string} value
 * @returns {string | null}
 */
function localPathFromFileUri(value) {
  if (!/^file:\/\//i.test(value)) return null;
  // query / hash（含末尾裸 ? #）不是本地路径的一部分；字面量须先百分号编码。
  if (value.includes('?') || value.includes('#')) return null;
  // 非法百分号编码（% 后不足两位十六进制）无法还原为文件名。
  if (/%(?![0-9a-fA-F]{2})/.test(value)) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'file:') return null;
  const host = url.hostname.toLowerCase();
  if (host !== '' && host !== 'localhost') return null;
  if (url.username || url.password || url.search || url.hash) return null;
  let localPath;
  try {
    localPath = fileURLToPath(url);
  } catch {
    return null;
  }
  if (!localPath || localPath.length > 4096 || localPath.includes('\u0000')) return null;
  return localPath;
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
  // 命令行开关（- / --）不是本地工程路径。
  if (value.startsWith('-')) return null;
  // 本地 file:// URI 先还原为路径；其它协议 URL（http(s) 等）仍拒绝。
  let candidate = value;
  if (/^file:/i.test(value)) {
    const localPath = localPathFromFileUri(value);
    if (!localPath) return null;
    candidate = localPath;
  } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value)) {
    return null;
  }
  const cwd = typeof options.cwd === 'string' && options.cwd ? path.resolve(options.cwd) : process.cwd();
  const resolved = path.resolve(cwd, candidate);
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
