/**
 * 左栏设置面板内部的共享上下文。
 *
 * 字段配置表单可能嵌套三层（数组元素 / 字典值 / 按键覆盖值），
 * 每一层都需要「目标枚举类型列表」「目标枚举的元素」「枚举类型改名后的显示名」。
 * 把这些放在 context 里，避免每个 prop 逐层透传，也保证嵌套表单看到的是同一份草稿状态。
 */

import { createContext, useContext } from 'react';
import type { DictSpec, FieldDef, LoomDoc, LoomElement, ScalarValue } from '../../types';

export interface DictDefaultRow {
  /** 仅用于 React 列表 key，不进入文档。 */
  id: string;
  key: string;
  value: ScalarValue;
}

/** 设置面板里正在编辑的字段：FieldDef 加上字典默认值的行草稿。 */
export interface DraftField {
  /** 仅用于 React 列表 key / 展开状态，不进入文档。 */
  key: string;
  /**
   * 编辑既有类型时该字段的原始名称；新建字段为 undefined。
   * 用于在「改名 + 拖动/上下移动」同时发生时给 core 明确的重命名映射，
   * 避免仅靠位置推断导致元素字段值丢失。
   */
  originalName?: string;
  /**
   * 编辑既有字段时载入的原始定义（深拷贝）；用于生成内联选项改名提示，
   * 以及保存前判断「旧选项被删除 / 旧多选改单选」是否会影响已有元素值。
   * 新建字段为 undefined。
   */
  baselineDef?: FieldDef;
  def: FieldDef;
  /**
   * 仅 dict 字段使用。字典默认值在草稿里保留「行」的概念，
   * 才能表达用户正在输入的重复键 / 空键，并在保存前给出明确校验错误。
   */
  dictRows?: DictDefaultRow[];
}

export interface SettingsContextValue {
  doc: LoomDoc;
  /** 正在编辑的既有类型在文档中的原名；新建类型时为 null。 */
  editingTypeName: string | null;
  /** 类型名输入框里的当前文本（可能还没 trim）。 */
  draftName: string;
  /** 「自身」这个选项在下拉框里显示的名字。 */
  selfDisplayName: string;
  /** 所有可选的目标枚举类型（已把正在编辑的类型替换成草稿名）。 */
  targetOptions: string[];
  /** 按目标类型名取元素表；能处理「自身类型正在改名」的情况。 */
  resolveElements(targetName: string): Record<string, LoomElement>;
  /** 按目标类型名取有序元素名（与 resolveElements 同一套目标解析）。 */
  resolveElementNames(targetName: string): string[];
  /** 下拉框选中的显示值 → 存进 FieldDef 的目标类型名。 */
  toStoredTarget(displayValue: string): string;
  /** FieldDef 里存的目标类型名 → 下拉框显示值。 */
  toDisplayTarget(storedTarget: string): string;
}

export const SettingsContext = createContext<SettingsContextValue | null>(null);

export function useSettingsContext(): SettingsContextValue {
  const value = useContext(SettingsContext);
  if (!value) throw new Error('SettingsContext 未提供：字段配置表单必须放在 EnumSettingsPanel 内。');
  return value;
}

let rowIdSeed = 0;

/** 生成字典默认值行 id；只用于 React key。 */
export function nextRowId(): string {
  rowIdSeed += 1;
  return `loom_row_${rowIdSeed}`;
}

/** 从 DictSpec.default 生成草稿行。 */
export function dictRowsFromSpec(spec: DictSpec): DictDefaultRow[] {
  return Object.entries(spec.default).map(([key, value]) => ({
    id: nextRowId(),
    key,
    value,
  }));
}

/**
 * 草稿行 → 默认值对象。空键会被跳过（保存前会先报「键不能为空」），
 * 重复键后者覆盖前者（保存前会先报重复错误，不会走到这里）。
 */
export function dictRowsToRecord(rows: DictDefaultRow[] | undefined): Record<string, ScalarValue> {
  const record: Record<string, ScalarValue> = {};
  if (!rows) return record;
  for (const row of rows) {
    if (!row.key) continue;
    record[row.key] = row.value;
  }
  return record;
}
