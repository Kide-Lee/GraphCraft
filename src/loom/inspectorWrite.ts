/**
 * 检查器字段写入的纯数据适配层（不依赖 React / DOM，可被数据回归测试直接加载）。
 *
 * 为什么要在这里按语言合并，而不是由 Inspector 组装完整映射：
 * - 双栏的两套字段控件各自持有渲染时的 raw 副本；同一批事件里两边都从旧 raw 提交时，
 *   后提交的完整映射会把另一栏刚写入的语言值覆盖回旧值。
 * - 因此 Inspector 只提交「本栏语言 + 本次原始新值」；本函数必须运行在
 *   `runMutation` 回调内，基于传入的最新 state 读取当前 raw 再合并，再走 setFieldValue
 *   的完整校验 / 自动扩展 / 环检测链。
 * - 非 localized 字段是两侧共享的同一份值，直接 setFieldValue，不做任何语言包装。
 *   跨栏同步由两栏订阅同一个 doc 快照完成。
 */

import type { EditorSnapshot, ElementRef, FieldValue, MutationResult } from './types';
import { getElement, getField, getType, isLocalizedField, withLocalizedValue } from './schema';
import { setFieldValue } from './document';

/**
 * 把 Inspector 一侧的字段编辑写入最新 EditorSnapshot。
 *
 * @param state 最新快照（必须在 runMutation 回调内取得）。
 * @param ref 正在编辑的元素。
 * @param fieldName 字段名。
 * @param language 提交控件所在栏的语言（左栏 = 左栏语言，右栏 = 编辑语言）。
 * @param value 控件本次产生的原始值，只代表 `language` 这一种语言。
 */
export function commitInspectorFieldValue(
  state: EditorSnapshot,
  ref: ElementRef,
  fieldName: string,
  language: string,
  value: FieldValue,
): MutationResult {
  const type = getType(state.doc, ref.type);
  const field = type ? getField(type, fieldName) : undefined;
  if (!field || !isLocalizedField(field)) {
    return setFieldValue(state, ref, fieldName, value);
  }
  // 以最新 state 的当前映射为底，只替换本栏语言，保留另一栏刚写入的其它语言值。
  const currentRaw = getElement(state.doc, ref)?.values?.[fieldName];
  const merged = withLocalizedValue(field, currentRaw, state.doc, language, value);
  return setFieldValue(state, ref, fieldName, merged);
}
