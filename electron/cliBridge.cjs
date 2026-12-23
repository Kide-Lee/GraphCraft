'use strict';

/**
 * 应用内本地 CLI 控制通道：
 * - Linux/macOS 使用 Unix domain socket；Windows 使用 named pipe；不监听任何 TCP 端口；
 * - 端点信息（pid / socketPath / 随机 token / 版本）写在 userData/runtime/cli-endpoint.json，
 *   目录 0700、文件 0600；每个请求都必须携带 token；
 * - 主进程只做 token 校验、白名单命令校验与项目文件归属校验，然后转发给渲染进程的
 *   EditorController 会话；不执行任意代码，也不直接写工程文件。
 */
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

// 请求需能容纳最大 8 MB 工程内容（JSON 转义后更大）；与 CLI 端 64 MB 缓冲上限一致。
const MAX_REQUEST_BYTES = 24 * 1024 * 1024;
const CONNECTION_TIMEOUT_MS = 60000;

function forwardSlashes(value) {
  return String(value).replace(/\\/g, '/');
}

function pathKey(value) {
  const resolved = path.resolve(String(value));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function realkey(value) {
  let resolved = value;
  try { resolved = fs.realpathSync.native(value); } catch { resolved = path.resolve(value); }
  return pathKey(resolved);
}

function samePath(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  return realkey(a) === realkey(b);
}

function failure(code, message) {
  return { ok: false, error: { code, message } };
}

function createCliBridge(options) {
  const userDataDir = options.userDataDir;
  const runtimeDir = path.join(userDataDir, 'runtime');
  const endpointFile = path.join(runtimeDir, 'cli-endpoint.json');
  const getWindow = options.getWindow;
  const isRendererReady = options.isRendererReady;
  const getBoundProjectPath = options.getBoundProjectPath;
  const forwardToRenderer = options.forwardToRenderer;
  const allowedCommands = new Set(options.allowedCommands || []);
  const appVersion = options.appVersion || '1.0.0';

  let server = null;
  let socketPath = '';
  let token = '';
  let started = false;
  let starting = null;

  function ensureRuntimeDir() {
    fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(runtimeDir, 0o700); } catch { /* 忽略 */ }
  }

  function chooseSocketPath() {
    if (process.platform === 'win32') {
      const user = process.env.USERNAME || process.env.USER || (() => {
        try { return os.userInfo().username; } catch { return 'user'; }
      })();
      const hash = crypto.createHash('sha256').update(`${userDataDir}\u0000${user}`).digest('hex').slice(0, 12);
      return `\\\\.\\pipe\\graphcraft-cli-${hash}`;
    }
    const candidate = path.join(runtimeDir, 'cli.sock');
    if (Buffer.byteLength(candidate) < 100) return candidate;
    const hash = crypto.createHash('sha256').update(userDataDir).digest('hex').slice(0, 12);
    return path.join(os.tmpdir(), `graphcraft-${hash}.sock`);
  }

  function writeEndpointFile() {
    ensureRuntimeDir();
    const payload = {
      version: 1,
      pid: process.pid,
      socketPath,
      token,
      appVersion,
      platform: process.platform,
      createdAt: Date.now(),
    };
    const tmp = `${endpointFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, endpointFile);
    try { fs.chmodSync(endpointFile, 0o600); } catch { /* 忽略 */ }
  }

  function removeEndpointFile() {
    try {
      const raw = JSON.parse(fs.readFileSync(endpointFile, 'utf8'));
      if (raw && raw.pid === process.pid) fs.unlinkSync(endpointFile);
    } catch {
      // 端点文件不存在或已属于新实例，忽略。
    }
  }

  function tokenMatches(rawToken) {
    if (typeof rawToken !== 'string') return false;
    const expected = Buffer.from(token, 'utf8');
    const actual = Buffer.from(rawToken, 'utf8');
    if (expected.length !== actual.length) return false;
    return crypto.timingSafeEqual(expected, actual);
  }

  function validateExec(raw) {
    const ops = raw.ops;
    if (!Array.isArray(ops) || ops.length === 0 || ops.length > 500) {
      return failure('BAD_REQUEST', 'ops 必须是 1..500 条命令');
    }
    const commands = [];
    for (const op of ops) {
      if (!op || typeof op !== 'object' || Array.isArray(op)) return failure('BAD_REQUEST', '命令格式不正确');
      const keys = Object.keys(op);
      if (keys.some((key) => key !== 'command' && key !== 'args')) {
        return failure('BAD_REQUEST', '命令包含未知字段');
      }
      if (typeof op.command !== 'string' || !allowedCommands.has(op.command)) {
        return failure('BAD_REQUEST', '命令不在白名单中');
      }
      if (op.args !== undefined && (typeof op.args !== 'object' || op.args === null || Array.isArray(op.args))) {
        return failure('BAD_REQUEST', '命令参数必须是对象');
      }
      commands.push({ command: op.command, args: op.args || {} });
    }
    if (raw.ifRev !== undefined && (typeof raw.ifRev !== 'string' || raw.ifRev.length > 128)) {
      return failure('BAD_REQUEST', 'ifRev 不合法');
    }
    const mode = raw.mode === 'batch' ? 'batch' : 'single';
    return {
      ok: true,
      ops: commands,
      ...(raw.ifRev !== undefined ? { ifRev: raw.ifRev } : {}),
      mode,
    };
  }

  async function handleRequest(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return failure('BAD_REQUEST', '请求格式不正确');
    if (!tokenMatches(raw.token)) return failure('UNAUTHORIZED', 'token 校验失败');
    const action = raw.action;
    if (action !== 'describe' && action !== 'exec') return failure('BAD_REQUEST', '未知操作');
    if (typeof raw.projectPath !== 'string' || !path.isAbsolute(raw.projectPath)) {
      return failure('BAD_REQUEST', 'projectPath 必须是绝对路径');
    }
    if (!isRendererReady()) return failure('BUSY', '应用尚未就绪，请稍后重试');
    const bound = getBoundProjectPath();
    const owner = Boolean(bound) && samePath(raw.projectPath, bound);
    if (action === 'describe') {
      if (!owner) {
        return {
          ok: true,
          data: {
            owner: false,
            app: 'graphcraft',
            version: appVersion,
            projectPath: bound ? forwardSlashes(bound) : null,
          },
        };
      }
      const response = await forwardToRenderer('describe', {});
      if (!response) return failure('BUSY', '应用无响应，请稍后重试');
      if (response.ok !== true) return response;
      return {
        ok: true,
        rev: response.rev,
        data: {
          owner: true,
          app: 'graphcraft',
          version: appVersion,
          projectPath: forwardSlashes(bound),
          ...(response.data && typeof response.data === 'object' ? response.data : {}),
        },
      };
    }
    if (!owner) return failure('NOT_OWNER', '应用未打开该工程');
    const validated = validateExec(raw);
    if (validated.ok !== true) return validated;
    const response = await forwardToRenderer('exec', {
      ops: validated.ops,
      ...(validated.ifRev !== undefined ? { ifRev: validated.ifRev } : {}),
      mode: validated.mode,
    });
    if (!response) return failure('BUSY', '应用无响应，请稍后重试');
    return response;
  }

  function handleConnection(socket) {
    let buffer = Buffer.alloc(0);
    let handled = false;
    let closed = false;
    const timer = setTimeout(() => {
      try { socket.destroy(); } catch { /* 忽略 */ }
    }, CONNECTION_TIMEOUT_MS);

    const finish = (response) => {
      if (handled || closed) return;
      handled = true;
      clearTimeout(timer);
      try {
        socket.end(JSON.stringify(response) + '\n');
      } catch {
        try { socket.destroy(); } catch { /* 忽略 */ }
      }
    };

    const processBuffer = (text) => {
      if (handled) return;
      let raw;
      try {
        raw = JSON.parse(text);
      } catch {
        finish(failure('BAD_REQUEST', '请求不是有效 JSON'));
        return;
      }
      handleRequest(raw)
        .then(finish)
        .catch((error) => {
          console.error('[graphcraft] CLI 桥处理请求失败:', error);
          finish(failure('INTERNAL', '应用内部错误'));
        });
    };

    socket.on('data', (chunk) => {
      if (handled) return;
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > MAX_REQUEST_BYTES) {
        finish(failure('BAD_REQUEST', '请求过大'));
        return;
      }
      const newline = buffer.indexOf(0x0a);
      if (newline >= 0) {
        const text = buffer.subarray(0, newline).toString('utf8').trim();
        buffer = buffer.subarray(newline + 1);
        if (!text) {
          finish(failure('BAD_REQUEST', '请求为空'));
          return;
        }
        processBuffer(text);
      }
    });
    socket.on('end', () => {
      if (handled || buffer.length === 0) return;
      const text = buffer.toString('utf8').trim();
      if (text) processBuffer(text);
    });
    socket.on('close', () => { closed = true; clearTimeout(timer); });
    socket.on('error', () => { closed = true; clearTimeout(timer); });
  }

  async function start() {
    if (started) return;
    if (starting) return starting;
    starting = (async () => {
      ensureRuntimeDir();
      socketPath = chooseSocketPath();
      token = crypto.randomBytes(32).toString('hex');
      if (process.platform !== 'win32') {
        try { fs.unlinkSync(socketPath); } catch { /* 不存在则忽略 */ }
      }
      const nextServer = net.createServer(handleConnection);
      await new Promise((resolve, reject) => {
        const onError = (error) => {
          nextServer.removeListener('listening', onListening);
          reject(error);
        };
        const onListening = () => {
          nextServer.removeListener('error', onError);
          resolve();
        };
        nextServer.once('error', onError);
        nextServer.once('listening', onListening);
        nextServer.listen(socketPath);
      });
      nextServer.on('error', (error) => {
        console.error('[graphcraft] CLI 本地通道错误:', error);
      });
      if (process.platform !== 'win32') {
        try { fs.chmodSync(socketPath, 0o600); } catch { /* 忽略 */ }
      }
      server = nextServer;
      started = true;
      writeEndpointFile();
    })();
    try {
      await starting;
    } finally {
      starting = null;
    }
  }

  function stop() {
    const current = server;
    server = null;
    started = false;
    if (current) {
      try { current.close(); } catch { /* 忽略 */ }
    }
    if (process.platform !== 'win32' && socketPath) {
      try { fs.unlinkSync(socketPath); } catch { /* 忽略 */ }
    }
    removeEndpointFile();
  }

  return { start, stop, get endpointFile() { return endpointFile; }, get socketPath() { return socketPath; } };
}

module.exports = { createCliBridge };
