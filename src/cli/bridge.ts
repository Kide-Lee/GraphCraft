/**
 * CLI → 应用内本地桥客户端（Unix domain socket / Windows named pipe，无 TCP）。
 *
 * 路由：先 describe 查询应用是否打开同一工程；仅当 owner=true 时读写都进入
 * 渲染进程的权威 EditorController；否则回退文件模式。describe 与 exec 之间
 * 工程被切走时（NOT_OWNER）重查一次，再决定是否回退。
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { CommandRequest } from '../application/commands/types';
import { CliError, cliErrorFromBridge } from './errors';
import { canonicalProjectPath, readProjectFile } from './fileMode';

export interface EndpointInfo {
  version: number;
  pid: number;
  socketPath: string;
  token: string;
  appVersion?: string;
  platform?: string;
  createdAt?: number;
}

export interface BridgeResult {
  rev: string;
  data: unknown;
  results: unknown[];
  changed: boolean;
}

class BridgeTransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BridgeTransportError';
  }
}

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** 与 Electron 主进程 userData 位置保持一致的候选目录（含 productName / name 两种大小写）。 */
export function userDataCandidates(): string[] {
  const explicit = process.env.GRAPHCRAFT_USER_DATA_DIR;
  if (explicit) return [path.resolve(explicit)];
  const home = os.homedir();
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return [path.join(appData, 'GraphCraft'), path.join(appData, 'graphcraft')];
  }
  if (process.platform === 'darwin') {
    return [
      path.join(home, 'Library', 'Application Support', 'GraphCraft'),
      path.join(home, 'Library', 'Application Support', 'graphcraft'),
    ];
  }
  const configHome = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  return [path.join(configHome, 'GraphCraft'), path.join(configHome, 'graphcraft')];
}

function endpointCandidates(): string[] {
  const explicit = process.env.GRAPHCRAFT_ENDPOINT_FILE;
  if (explicit) return [path.resolve(explicit)];
  return userDataCandidates().map((dir) => path.join(dir, 'runtime', 'cli-endpoint.json'));
}

function parseEndpoint(raw: unknown): EndpointInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.socketPath !== 'string' || !record.socketPath) return null;
  if (typeof record.token !== 'string' || !record.token) return null;
  if (typeof record.pid !== 'number' || !Number.isInteger(record.pid)) return null;
  return {
    version: typeof record.version === 'number' ? record.version : 1,
    pid: record.pid,
    socketPath: record.socketPath,
    token: record.token,
    appVersion: typeof record.appVersion === 'string' ? record.appVersion : undefined,
    platform: typeof record.platform === 'string' ? record.platform : undefined,
    createdAt: typeof record.createdAt === 'number' ? record.createdAt : undefined,
  };
}

/** 找到在线应用写下的端点文件：优先最新、且 pid 仍存活的端点。 */
export function findEndpoint(): EndpointInfo | null {
  let best: { endpoint: EndpointInfo; mtimeMs: number } | null = null;
  for (const file of endpointCandidates()) {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(file);
    } catch {
      continue;
    }
    let endpoint: EndpointInfo | null = null;
    try {
      endpoint = parseEndpoint(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch {
      endpoint = null;
    }
    if (!endpoint || !isPidAlive(endpoint.pid)) continue;
    if (!best || stat.mtimeMs > best.mtimeMs) best = { endpoint, mtimeMs: stat.mtimeMs };
  }
  return best?.endpoint ?? null;
}

function invokeEndpoint(endpoint: EndpointInfo, payload: Record<string, unknown>, timeoutMs: number): Promise<any> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let buffer = Buffer.alloc(0);
    const socket = net.createConnection({ path: endpoint.socketPath });
    const finish = (error: Error | null, value?: unknown): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    const parseResponse = (): any => {
      const text = buffer.toString('utf8').trim();
      if (!text) throw new BridgeTransportError('应用返回了空响应');
      try {
        return JSON.parse(text);
      } catch {
        throw new BridgeTransportError('应用返回了无法解析的响应');
      }
    };
    const timer = setTimeout(() => finish(new BridgeTransportError('等待应用响应超时')), timeoutMs);
    socket.setTimeout(timeoutMs, () => finish(new BridgeTransportError('等待应用响应超时')));
    socket.once('connect', () => {
      try {
        socket.write(JSON.stringify(payload) + '\n');
      } catch (error) {
        finish(new BridgeTransportError(error instanceof Error ? error.message : '写入本地控制通道失败'));
      }
    });
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > 64 * 1024 * 1024) {
        finish(new BridgeTransportError('应用响应过大'));
        return;
      }
      const newline = buffer.indexOf(0x0a);
      if (newline >= 0) {
        try {
          finish(null, parseResponse());
        } catch (error) {
          finish(error as Error);
        }
      }
    });
    socket.once('end', () => {
      try {
        finish(null, parseResponse());
      } catch (error) {
        finish(error as Error);
      }
    });
    socket.once('error', (error) => finish(new BridgeTransportError(error.message)));
    socket.once('close', () => {
      if (!settled) {
        try {
          finish(null, parseResponse());
        } catch (error) {
          finish(error as Error);
        }
      }
    });
  });
}

interface InvokeOptions {
  timeoutMs: number;
  busyRetries: number;
  busyDelayMs: number;
}

/**
 * 发送一次请求，处理：
 * - BUSY：有限重试后抛 BUSY（退出码 6，可重试）；
 * - UNAUTHORIZED：重读端点文件一次（应用重启会换 token），仍失败则拒绝；
 * - 传输失败：抛 BridgeTransportError，由上层决定回退 / BRIDGE_LOST。
 */
async function invokeWithPolicy(
  endpoint: EndpointInfo,
  buildPayload: (current: EndpointInfo) => Record<string, unknown>,
  options: InvokeOptions,
): Promise<any> {
  let current = endpoint;
  let unauthorizedRetried = false;
  let busyLeft = options.busyRetries;
  for (;;) {
    const response = await invokeEndpoint(current, buildPayload(current), options.timeoutMs);
    if (!response || typeof response !== 'object') {
      throw new BridgeTransportError('应用返回了无效响应');
    }
    const error = (response as { ok?: boolean; error?: unknown }).error;
    const code =
      response.ok === false && error && typeof error === 'object'
        ? String((error as { code?: unknown }).code ?? '')
        : '';
    if (code === 'BUSY' && busyLeft > 0) {
      busyLeft -= 1;
      await sleep(options.busyDelayMs);
      continue;
    }
    if (code === 'UNAUTHORIZED' && !unauthorizedRetried) {
      unauthorizedRetried = true;
      const next = findEndpoint();
      if (next) {
        current = next;
        continue;
      }
    }
    if (code === 'UNAUTHORIZED') {
      throw new CliError('UNAUTHORIZED', '本地控制通道 token 校验失败，已拒绝连接', 5);
    }
    return response;
  }
}

function policyFromEnv(): InvokeOptions {
  return {
    // 必须大于主进程渲染层响应超时（25s），避免一方超时后另一方仍在提交造成重试重复提交。
    timeoutMs: envNumber('GRAPHCRAFT_BRIDGE_TIMEOUT_MS', 45000),
    busyRetries: envNumber('GRAPHCRAFT_BUSY_RETRIES', 6),
    busyDelayMs: envNumber('GRAPHCRAFT_BUSY_DELAY_MS', 150),
  };
}

async function describe(
  endpoint: EndpointInfo,
  projectPath: string,
  options: InvokeOptions,
): Promise<{ owner: boolean; endpoint: EndpointInfo; payload: any } | { owner: false }> {
  const response = await invokeWithPolicy(
    endpoint,
    (ep) => ({ token: ep.token, action: 'describe', projectPath }),
    options,
  );
  if (response.ok === false) {
    const error = response.error ?? {};
    if (error.code === 'BUSY') {
      throw new CliError('BUSY', String(error.message || '应用正忙，请稍后重试'), 6, error.details);
    }
    throw cliErrorFromBridge(error);
  }
  const data = response.data ?? {};
  if (data.owner !== true) return { owner: false };
  return { owner: true, endpoint, payload: data };
}

/**
 * 尝试通过应用本地桥执行命令。返回 null 表示应用未运行 / 打开的是别的文件 / 桥已失效，
 * 调用方应回退文件模式；其余错误以 CliError 抛出（不写入文件）。
 */
export async function runViaBridge(
  projectPath: string,
  ops: CommandRequest[],
  options: { ifRev?: string; mode: 'single' | 'batch' },
): Promise<BridgeResult | null> {
  const endpoint = findEndpoint();
  if (!endpoint) return null;
  const canonical = canonicalProjectPath(projectPath);
  const policy = policyFromEnv();

  let described: { owner: boolean; endpoint: EndpointInfo; payload: any } | { owner: false };
  try {
    described = await describe(endpoint, canonical, policy);
  } catch (error) {
    if (error instanceof BridgeTransportError) return null;
    throw error;
  }
  if (!described.owner) return null;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    let response: any;
    try {
      response = await invokeWithPolicy(
        described.endpoint,
        (ep) => ({
          token: ep.token,
          action: 'exec',
          projectPath: canonical,
          ops,
          ...(options.ifRev !== undefined ? { ifRev: options.ifRev } : {}),
          mode: options.mode,
        }),
        policy,
      );
    } catch (error) {
      if (error instanceof BridgeTransportError) {
        throw new CliError('BRIDGE_LOST', `与应用的本地连接中断，请重试：${error.message}`, 6);
      }
      throw error;
    }
    if (response.ok === true) {
      const results = Array.isArray(response.results) ? response.results : [response.data];
      return {
        rev: typeof response.rev === 'string' ? response.rev : '',
        data: response.data,
        results,
        changed: response.changed === true,
      };
    }
    const error = response.error ?? {};
    const code = String(error.code ?? 'INTERNAL');
    if (code === 'NOT_OWNER') {
      if (attempt === 1) return null;
      // describe 与 exec 之间应用切走了工程：重查一次。
      try {
        const again = await describe(described.endpoint, canonical, policy);
        if (!again.owner) return null;
        described = again;
      } catch (describeError) {
        if (describeError instanceof BridgeTransportError) return null;
        throw describeError;
      }
      continue;
    }
    if (code === 'BUSY') {
      throw new CliError('BUSY', String(error.message || '应用正忙，请稍后重试'), 6, error.details);
    }
    throw cliErrorFromBridge(error);
  }
  return null;
}

/** 供测试/诊断：读取当前工程文件并以文本形式返回（不使用桥）。 */
export function readProjectTextForCli(projectPath: string): string {
  return readProjectFile(projectPath);
}

/**
 * 探测应用是否正打开指定工程（init --force 等需要避免与自动保存互相覆盖的场景）。
 * 返回 owner / not-owner / busy / unavailable；网络无关，只用本地通道。
 */
export async function probeProjectOwner(projectPath: string): Promise<'owner' | 'not-owner' | 'busy' | 'unavailable'> {
  const endpoint = findEndpoint();
  if (!endpoint) return 'unavailable';
  try {
    const response = await invokeEndpoint(
      endpoint,
      { token: endpoint.token, action: 'describe', projectPath: canonicalProjectPath(projectPath) },
      5000,
    );
    if (response && response.ok === true) {
      return response.data && response.data.owner === true ? 'owner' : 'not-owner';
    }
    if (response && response.ok === false && response.error && response.error.code === 'BUSY') return 'busy';
    if (response && response.ok === false && response.error && response.error.code === 'UNAUTHORIZED') return 'unavailable';
    return 'unavailable';
  } catch {
    return 'unavailable';
  }
}
