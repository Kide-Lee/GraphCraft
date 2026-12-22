/**
 * 选择字段值编辑的共用小工具（纯函数 / 类型）。
 *
 * 值编辑只用到 EnumSpec 的 source / enumType / options / multiple / default；
 * 候选选项一律走 core 的 `enumOptionNames` / `dictKeyOptionNames`，
 * 避免 UI 自己再判断一次 inline / reference。
 */

import type { DictKeySpec, EnumSpec, LoomDoc } from '../../types';
import { dictKeyOptionNames, enumOptionNames, getType } from '../../schema';

export type ChoiceSource = 'reference' | 'inline';
export type ChoiceSpec = Pick<EnumSpec, 'source' | 'enumType' | 'options'>;
export type DictKeyChoiceSpec = Extract<DictKeySpec, { kind: 'enum' }>;

export interface ChoiceOptionSet {
  /** 可选项（有序）；reference = 目标类型的有序元素名，inline = 字段选项。 */
  options: string[];
  /** 仅 reference：目标类型不存在（用于空态提示）。 */
  targetMissing: boolean;
}

/** 去空、去重并保留首次出现的顺序；类型不合法 / 空串忽略。 */
export function uniqueStrings(values: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    if (typeof raw !== 'string' || raw === '') continue;
    if (seen.has(raw)) continue;
    seen.add(raw);
    out.push(raw);
  }
  return out;
}

export function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

/** 解析字段的可选项；UI 端再兜底去重一次，防止不规范的草稿数据带出重复项。 */
export function choiceOptionsFor(spec: ChoiceSpec, doc: LoomDoc): ChoiceOptionSet {
  if (spec.source === 'inline') {
    return { options: uniqueStrings(enumOptionNames(spec, doc)), targetMissing: false };
  }
  return {
    options: uniqueStrings(enumOptionNames(spec, doc)),
    targetMissing: !getType(doc, spec.enumType),
  };
}

/** 解析字典枚举键的可选项（键恒单选）。 */
export function dictKeyChoiceOptions(key: DictKeyChoiceSpec, doc: LoomDoc): ChoiceOptionSet {
  if (key.source === 'inline') {
    return { options: uniqueStrings(dictKeyOptionNames(key, doc)), targetMissing: false };
  }
  return {
    options: uniqueStrings(dictKeyOptionNames(key, doc)),
    targetMissing: !getType(doc, key.enumType),
  };
}

/** 单选当前值：合法字符串原样返回；数组（类型切换过渡）取首个非空字符串。 */
export function singleChoiceValue(spec: Pick<EnumSpec, 'default'>, value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const first = value.find((item): item is string => typeof item === 'string' && item !== '');
    if (first !== undefined) return first;
  }
  return typeof spec.default === 'string' ? spec.default : '';
}

/** 多选当前值：数组去重保序；过渡期单个字符串包成数组；其它回退到默认值。 */
export function multiChoiceValue(spec: Pick<EnumSpec, 'default'>, value: unknown): string[] {
  if (Array.isArray(value)) return uniqueStrings(value);
  if (typeof value === 'string' && value !== '') return [value];
  if (Array.isArray(spec.default)) return uniqueStrings(spec.default);
  return [];
}
