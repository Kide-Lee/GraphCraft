/**
 * 共享命令层的类型契约。
 *
 * CLI（文件模式 / 应用桥）与渲染进程使用同一份 CommandDef：
 * 参数校验、执行函数、错误类型都在这里统一，避免两套语义漂移。
 */
import type { EditorSnapshot, ViewState } from '../../loom/types';

export type ParamType = 'string' | 'number' | 'boolean' | 'json' | 'jsonArray' | 'stringArray';

export interface ParamDef {
  /** 参数名；JSON 调用（apply / 桥）使用该键。 */
  readonly name: string;
  readonly type: ParamType;
  readonly required?: boolean;
  /** 命令行位置参数；false/省略时用 `--<flag>`（默认以 name 为 flag）。 */
  readonly positional?: boolean;
  /** 命令行 flag 名（不含 `--`），省略时使用 `name`；仅 non-positional 生效。 */
  readonly flag?: string;
  readonly description: string;
}

export interface CommandRunContext {
  readonly snapshot: EditorSnapshot;
  readonly view: ViewState;
  readonly args: Record<string, unknown>;
}

export interface CommandRunResult {
  readonly snapshot: EditorSnapshot;
  readonly view: ViewState;
  readonly data: unknown;
  /** 快照 / 视图是否发生变化（需要提交并落盘）。 */
  readonly changed: boolean;
  /** 即使没有内容变化也要求把规范化内容写回（normalize）。 */
  readonly forceSave?: boolean;
}

export interface CommandDef {
  /** 稳定命令 id：`type.create`、`element.add` 等。 */
  readonly id: string;
  /** 人类可读的简介（中文）。 */
  readonly summary: string;
  /** 命令行用法（不含全局参数）。 */
  readonly usage: string;
  /** 是否会修改工程（用于文档 / 权限说明）。 */
  readonly mutates: boolean;
  readonly params: readonly ParamDef[];
  readonly run: (context: CommandRunContext) => CommandRunResult;
}

export interface CommandRequest {
  readonly command: string;
  readonly args?: Record<string, unknown>;
}

export interface BatchOutcome {
  readonly snapshot: EditorSnapshot;
  readonly view: ViewState;
  readonly results: unknown[];
  /** 单条时是唯一结果，多条时是结果数组。 */
  readonly data: unknown;
  readonly changed: boolean;
  readonly forceSave: boolean;
}

/** 用法 / 参数错误（退出码 2）；与业务校验错误（LoomError，退出码 3）区分。 */
export class CommandInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CommandInputError';
  }
}

/** 判断参数对象。 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
