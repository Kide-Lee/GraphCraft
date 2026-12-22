/**
 * 检查器字段控件共用的小工具、提交失败反馈与行拖拽排序 hook。
 *
 * 这里只放纯函数 / React hook，不依赖任何业务文档状态，方便标量控件、
 * 数组控件与字典控件共享同一套行为。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, RefObject } from 'react';
import type { CommitResult, ScalarSpec } from '../../types';
import { useT } from '../../i18n';

/** 翻译函数类型（与 useT 的返回值一致）。 */
export type Translate = ReturnType<typeof useT>;

/* ── 数值 / 文本工具 ───────────────────────────────────────── */

export function clampNumber(value: number, min?: number, max?: number): number {
  let next = value;
  if (min !== undefined && Number.isFinite(min)) next = Math.max(min, next);
  if (max !== undefined && Number.isFinite(max)) next = Math.min(max, next);
  return next;
}

export function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** 数字输入框的显示文本：去掉 -0 与浮点尾差。 */
export function formatNumberInput(value: number): string {
  if (!Number.isFinite(value)) return '';
  return String(roundTo(value, 6));
}

/** 小数当前值的展示：最多 2 位小数并去掉末尾 0。 */
export function formatDecimalDisplay(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return String(roundTo(value, 2));
}

/** 在刻度里找离 value 最近的一个；没有刻度返回 null。 */
export function nearestTick(value: number, ticks: number[]): number | null {
  if (!ticks.length) return null;
  let best = ticks[0];
  let distance = Math.abs(value - best);
  for (let index = 1; index < ticks.length; index += 1) {
    const candidate = ticks[index];
    const nextDistance = Math.abs(value - candidate);
    if (nextDistance < distance) {
      best = candidate;
      distance = nextDistance;
    }
  }
  return best;
}

/** 把 list[from] 移到 to 位置；越界时返回原数组。 */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || from >= list.length) return list;
  const next = [...list];
  const moved = next.splice(from, 1)[0];
  if (moved === undefined) return list;
  next.splice(Math.max(0, Math.min(to, next.length)), 0, moved);
  return next;
}

/** 「下限 ~ 上限」的可读范围文本。 */
export function rangeLabel(min: number | undefined, max: number | undefined, t: Translate): string {
  if (min === undefined && max === undefined) return t('不限范围');
  if (min === undefined) return `≤ ${max}`;
  if (max === undefined) return `≥ ${min}`;
  return `${min} ~ ${max}`;
}

/** 标量类型的中文短名（用于字段提示 / 数组字典摘要）。 */
export function scalarTypeLabel(spec: ScalarSpec, t: Translate): string {
  switch (spec.type) {
    case 'integer':
      return t('整数');
    case 'decimal':
      return t('小数');
    case 'string':
      return spec.multiline ? t('长文本') : t('短文本');
    case 'boolean':
      return t('开关');
    case 'enum':
      return spec.source === 'inline'
        ? t('自定义选项')
        : t('选择 → {type}', { type: spec.enumType });
    case 'file':
      return t('文件地址');
    case 'color':
      return t('颜色');
    case 'vector3':
      return t('三维向量');
    default:
      return '';
  }
}

/* ── 提交失败反馈 ─────────────────────────────────────────── */

export interface CommitFeedback {
  error: string | null;
  clearError(): void;
  /** 记录一次 onCommit 结果；成功返回 true 并清空错误。 */
  apply(result: CommitResult): boolean;
  /** 记录本地校验错误；返回 false。 */
  fail(message: string): false;
}

export function useCommitFeedback(): CommitFeedback {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const clearError = useCallback(() => setError(null), []);
  const apply = useCallback((result: CommitResult): boolean => {
    if (result.ok) {
      setError(null);
      return true;
    }
    setError(result.error || t('保存失败，请重试'));
    return false;
  }, [t]);
  const fail = useCallback((message: string): false => {
    setError(message);
    return false;
  }, []);
  return { error, clearError, apply, fail };
}

/* ── 行拖拽排序（数组 / 字典共用）──────────────────────────── */

export interface RowReorderState {
  from: number;
  over: number;
}

export interface RowReorderApi {
  listRef: RefObject<HTMLDivElement | null>;
  drag: RowReorderState | null;
  beginDrag(index: number, event: ReactPointerEvent<HTMLElement>): void;
}

/**
 * 指针拖拽排序：在抓手上按下、上下拖动，松手时把 `from -> to` 交给 `onReorder`。
 *
 * - 只在一行内部计算落点，不改变原来的顺序，松手后整表提交一次；
 * - 点到输入框 / 文本域 / 按钮 / 可编辑区域时不启动拖拽，保证行内编辑不受影响；
 * - 容器内的子元素可用 `data-reorder-index` 标注自己的序号，缺省时按 DOM 顺序编号。
 */
export function useRowReorder(count: number, onReorder: (from: number, to: number) => void): RowReorderApi {
  const listRef = useRef<HTMLDivElement | null>(null);
  const [drag, setDrag] = useState<RowReorderState | null>(null);
  const countRef = useRef(count);
  countRef.current = count;
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;
  const cleanupRef = useRef<(() => void) | null>(null);
  const sessionRef = useRef<{
    pointerId: number;
    from: number;
    over: number;
    startY: number;
    active: boolean;
  } | null>(null);

  useEffect(() => () => cleanupRef.current?.(), []);

  const indexAt = (clientY: number, draggingIndex: number): number => {
    const list = listRef.current;
    if (!list) return draggingIndex;
    const rows = Array.from(list.querySelectorAll<HTMLElement>('[data-reorder-index]'));
    let index = 0;
    for (const row of rows) {
      const parsed = Number(row.getAttribute('data-reorder-index'));
      const rowIndex = Number.isFinite(parsed) ? parsed : index;
      if (rowIndex === draggingIndex) continue;
      const rect = row.getBoundingClientRect();
      if (clientY > rect.top + rect.height / 2) index += 1;
    }
    return Math.max(0, Math.min(index, Math.max(0, countRef.current - 1)));
  };

  const beginDrag = (index: number, event: ReactPointerEvent<HTMLElement>): void => {
    if (event.button !== 0) return;
    const target = event.target as Element | null;
    if (target?.closest('input, textarea, select, button, a, [contenteditable="true"]')) return;
    event.preventDefault();
    event.stopPropagation();

    cleanupRef.current?.();
    sessionRef.current = {
      pointerId: event.pointerId,
      from: index,
      over: index,
      startY: event.clientY,
      active: false,
    };

    const onMove = (moveEvent: PointerEvent) => {
      const session = sessionRef.current;
      if (!session || moveEvent.pointerId !== session.pointerId) return;
      if (!session.active) {
        if (Math.abs(moveEvent.clientY - session.startY) < 4) return;
        session.active = true;
        setDrag({ from: session.from, over: session.over });
      }
      moveEvent.preventDefault();
      const over = indexAt(moveEvent.clientY, session.from);
      if (over !== session.over) {
        session.over = over;
        setDrag({ from: session.from, over });
      }
    };

    const detach = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      cleanupRef.current = null;
    };

    const finish = () => {
      const session = sessionRef.current;
      sessionRef.current = null;
      detach();
      if (session?.active && session.from !== session.over) {
        onReorderRef.current(session.from, session.over);
      }
      setDrag(null);
    };

    const onUp = (upEvent: PointerEvent) => {
      const session = sessionRef.current;
      if (!session || upEvent.pointerId !== session.pointerId) return;
      finish();
    };

    cleanupRef.current = detach;
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  return { listRef, drag, beginDrag };
}
