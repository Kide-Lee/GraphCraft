/** CLI 错误与退出码契约。 */
import { LoomError } from '../loom/types';
import { CommandInputError } from '../application/commands/types';

export class CliError extends Error {
  readonly code: string;
  readonly exitCode: number;
  readonly details?: unknown;

  constructor(code: string, message: string, exitCode: number, details?: unknown) {
    super(message);
    this.name = 'CliError';
    this.code = code;
    this.exitCode = exitCode;
    this.details = details;
  }
}

const EXIT_BY_CODE: Record<string, number> = {
  USAGE_ERROR: 2,
  BAD_REQUEST: 2,
  VALIDATION_ERROR: 3,
  LOOM_ERROR: 3,
  CONFLICT: 4,
  IO_ERROR: 5,
  FILE_EXISTS: 5,
  NOT_FOUND: 5,
  LOCKED: 5,
  UNAUTHORIZED: 5,
  BRIDGE_LOST: 6,
  BUSY: 6,
  TIMEOUT: 6,
  APP_BUSY: 6,
  NOT_READY: 6,
  SAVE_UNSTABLE: 5,
  NOT_OWNER: 5,
  FILE_IN_USE: 5,
  BIND_TOKEN: 5,
  INTERNAL: 5,
};

export function exitCodeForCode(code: string): number {
  return EXIT_BY_CODE[code] ?? 5;
}

/** 把桥返回的错误对象映射为 CliError。 */
export function cliErrorFromBridge(error: unknown): CliError {
  if (error instanceof CliError) return error;
  const record = error && typeof error === 'object' ? (error as Record<string, unknown>) : {};
  const code = typeof record.code === 'string' && record.code ? record.code : 'INTERNAL';
  const message = typeof record.message === 'string' && record.message ? record.message : '应用内命令执行失败';
  return new CliError(code, message, exitCodeForCode(code), record.details);
}

export function cliErrorFromUnknown(error: unknown): CliError {
  if (error instanceof CliError) return error;
  if (error instanceof CommandInputError) return new CliError('USAGE_ERROR', error.message, 2);
  if (error instanceof LoomError) return new CliError('VALIDATION_ERROR', error.message, 3);
  const record = error && typeof error === 'object' ? (error as Record<string, unknown>) : {};
  const sysCode = typeof record.code === 'string' ? record.code : '';
  if (sysCode) {
    // Node 文件系统错误：ENOENT / EACCES / EPERM / EEXIST / EBUSY 等统一按文件/IO 错误。
    if (sysCode === 'ENOENT') {
      return new CliError('NOT_FOUND', `文件或目录不存在：${typeof record.path === 'string' ? record.path : ''}`.trim(), 5, { syscall: record.syscall, path: record.path });
    }
    return new CliError('IO_ERROR', `文件系统错误（${sysCode}）：${typeof record.message === 'string' ? record.message : ''}`, 5, { syscall: record.syscall, path: record.path });
  }
  if (error instanceof Error) return new CliError('INTERNAL', error.message || '内部错误', 5);
  return new CliError('INTERNAL', String(error ?? '内部错误'), 5);
}
