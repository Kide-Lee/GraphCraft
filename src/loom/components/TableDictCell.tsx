import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import type {
  CommitResult,
  DictSpec,
  EnumSpec,
  FieldDef,
  LoomDoc,
  ScalarSpec,
  ScalarValue,
} from '../types';
import { choiceOptionDisplayFor, dictValueSpec, formatFieldValue, scalarDefaultValue } from '../schema';
import { Icon } from '../Icon';
import { useT } from '../i18n';
import { TableScalarCell } from './TableScalarCell';

/**
 * 表格里的字典单元格：显示紧凑摘要，点击打开 fixed 定位的键值对编辑器。
 *
 * - 字符串键：输入框；新增行自动取唯一「新键」；空键 / 重复键在失焦时回退。
 * - 选择键：复用单选 combobox；引用资源时新值交给 core 自动扩展，自定义选项只能从
 *   key.options 里选；新行先留空键让用户选择。
 * - 值控件按 `dictValueSpec(field, 实际键)` 的有效 spec 渲染；键变化且 spec 类型配置
 *   改变时，值重置为新 spec 的默认值。
 * - 支持拖拽把手排序（松手整表提交一次）与上下移动按钮。
 */
export interface TableDictCellProps {
  doc: LoomDoc;
  field: FieldDef & DictSpec;
  value: Record<string, ScalarValue>;
  onChange(next: Record<string, ScalarValue>): CommitResult;
  /** 显示用语言；缺省为文档显示语言。 */
  language?: string;
}

interface DictDraftRow {
  uid: string;
  /** 输入框里的草稿键（字符串键编辑时可能暂时与 committedKey 不同）。 */
  key: string;
  /** 已提交 / 参与数据对象的键；空串表示尚未选定键的草稿行。 */
  committedKey: string;
  value: ScalarValue;
}

interface PopoverPosition {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
}

const DICT_ROW_HEIGHT = 32;
const POPOVER_WIDTH = 300;
const POPOVER_MAX_HEIGHT = 320;
const VIEWPORT_MARGIN = 8;

const stopEvent = (event: { stopPropagation(): void }): void => {
  event.stopPropagation();
};

function clampIndex(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function reorderRows<T>(rows: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= rows.length || to >= rows.length) return rows;
  const next = rows.slice();
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

function buildDict(rows: DictDraftRow[]): Record<string, ScalarValue> {
  const out: Record<string, ScalarValue> = {};
  for (const row of rows) {
    const key = row.committedKey;
    if (!key) continue;
    if (Object.prototype.hasOwnProperty.call(out, key)) continue;
    out[key] = row.value;
  }
  return out;
}

function sameSpec(a: ScalarSpec, b: ScalarSpec): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function TableDictCell({ doc, field, value, onChange, language }: TableDictCellProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [popoverPos, setPopoverPos] = useState<PopoverPosition | null>(null);
  const [rows, setRows] = useState<DictDraftRow[]>([]);
  const [draggingUid, setDraggingUid] = useState<string | null>(null);
  // 值类型（或按键覆盖）含三维向量时，三轴输入需要更宽的弹层。
  const popoverWidth =
    field.value.type === 'vector3' ||
    Object.values(field.valueByKey).some((spec) => spec.type === 'vector3')
      ? 380
      : POPOVER_WIDTH;

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<DictDraftRow[]>([]);
  const uidRef = useRef(0);
  const lastSubmittedRef = useRef('');
  const dragCleanupRef = useRef<(() => void) | null>(null);

  const nextUid = (): string => {
    uidRef.current += 1;
    return `d${uidRef.current}`;
  };

  const applyRows = (next: DictDraftRow[]): void => {
    rowsRef.current = next;
    setRows(next);
  };

  const rowsFromValue = (source: Record<string, ScalarValue>): DictDraftRow[] =>
    Object.entries(source).map(([key, itemValue]) => ({
      uid: nextUid(),
      key,
      committedKey: key,
      value: itemValue,
    }));

  const valueKey = JSON.stringify(value);
  /* 始终指向最新 value，供打开弹层时初始化草稿行（避免闭包取到旧值）。 */
  const valueRef = useRef(value);
  valueRef.current = value;

  /* 打开 popover：初始化草稿行与 fixed 坐标 */
  const openPopover = (): void => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const width = Math.min(popoverWidth, Math.max(200, window.innerWidth - VIEWPORT_MARGIN * 2));
    const left = Math.min(
      Math.max(VIEWPORT_MARGIN, rect.left),
      Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN),
    );
    let top = rect.bottom + 4;
    let maxHeight = POPOVER_MAX_HEIGHT;
    if (top + maxHeight > window.innerHeight - VIEWPORT_MARGIN) {
      const aboveTop = rect.top - 4 - maxHeight;
      if (aboveTop >= VIEWPORT_MARGIN) {
        top = aboveTop;
      } else {
        top = Math.max(VIEWPORT_MARGIN, Math.min(top, window.innerHeight - VIEWPORT_MARGIN - maxHeight));
        maxHeight = Math.max(120, Math.min(POPOVER_MAX_HEIGHT, window.innerHeight - top - VIEWPORT_MARGIN));
      }
    }
    const initial = rowsFromValue(valueRef.current);
    lastSubmittedRef.current = JSON.stringify(valueRef.current);
    applyRows(initial);
    setPopoverPos({ left, top, width, maxHeight });
    setOpen(true);
  };

  const closePopover = (commitPending: boolean): void => {
    if (commitPending && popoverRef.current) {
      const active = document.activeElement;
      if (active instanceof HTMLElement && popoverRef.current.contains(active) && typeof active.blur === 'function') {
        active.blur();
      }
    }
    if (dragCleanupRef.current) {
      dragCleanupRef.current();
      dragCleanupRef.current = null;
    }
    setDraggingUid(null);
    setOpen(false);
  };

  /**
   * 打开后按真实内容高度重新贴紧触发单元格：
   * 初始化时只知道 maxHeight，若直接按 maxHeight 向上避开视口底部，
   * 空字典等矮内容会在单元格上方悬空两百多像素。
   */
  useLayoutEffect(() => {
    if (!open || !popoverPos) return;
    const trigger = triggerRef.current;
    const pop = popoverRef.current;
    if (!trigger || !pop) return;
    const triggerRect = trigger.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    const width = Math.min(popoverWidth, Math.max(200, window.innerWidth - VIEWPORT_MARGIN * 2));
    const left = Math.min(
      Math.max(VIEWPORT_MARGIN, triggerRect.left),
      Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN),
    );
    const maxHeight = Math.min(
      POPOVER_MAX_HEIGHT,
      Math.max(120, window.innerHeight - VIEWPORT_MARGIN * 2),
    );
    const height = Math.min(popRect.height || maxHeight, maxHeight);
    const below = triggerRect.bottom + 6;
    const above = triggerRect.top - 6 - height;
    let top: number;
    if (below + height <= window.innerHeight - VIEWPORT_MARGIN) {
      top = below;
    } else if (above >= VIEWPORT_MARGIN) {
      top = above;
    } else {
      top = Math.max(VIEWPORT_MARGIN, Math.min(below, window.innerHeight - VIEWPORT_MARGIN - height));
    }
    if (
      Math.abs(top - popoverPos.top) < 0.5 &&
      Math.abs(left - popoverPos.left) < 0.5 &&
      Math.abs(maxHeight - popoverPos.maxHeight) < 0.5
    ) {
      return;
    }
    setPopoverPos({ left, top, width, maxHeight });
  }, [open, popoverPos, rows.length, popoverWidth]);

  /* 外部数据变化（撤销 / 自动扩展等）时重建草稿行；自己刚提交的变化不重建，保留空键草稿 */
  useEffect(() => {
    if (!open) return;
    if (valueKey === lastSubmittedRef.current) return;
    lastSubmittedRef.current = valueKey;
    applyRows(rowsFromValue(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [valueKey, open]);

  /* 焦点放到 popover 容器，方便 Esc / Tab 操作 */
  useEffect(() => {
    if (!open) return;
    popoverRef.current?.focus({ preventScroll: true });
  }, [open]);

  /* 点击外部 / Esc 关闭 */
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent): void => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest('.loom-table-enum-menu')) return;
      closePopover(true);
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      // 选择建议列表自己会先处理 Esc
      if (document.querySelector('.loom-table-enum-menu')) return;
      event.preventDefault();
      event.stopPropagation();
      closePopover(false);
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => () => {
    if (dragCleanupRef.current) dragCleanupRef.current();
  }, []);

  /* ── 提交辅助 ─────────────────────────────────────────────── */

  const submitRows = (next: DictDraftRow[], rollback?: DictDraftRow[]): boolean => {
    const dict = buildDict(next);
    const text = JSON.stringify(dict);
    const result = onChange(dict);
    if (!result.ok) {
      if (rollback) applyRows(rollback);
      return false;
    }
    lastSubmittedRef.current = text;
    applyRows(next);
    return true;
  };

  const commitStringKey = (uid: string): boolean => {
    const current = rowsRef.current;
    const row = current.find((item) => item.uid === uid);
    if (!row) return false;
    const proposed = row.key.trim();
    const restore = (): boolean => {
      applyRows(current.map((item) => (item.uid === uid ? { ...item, key: item.committedKey } : item)));
      return false;
    };
    if (proposed === '') return restore();
    if (proposed === row.committedKey) {
      applyRows(current.map((item) => (item.uid === uid ? { ...item, key: proposed } : item)));
      return true;
    }
    if (current.some((item) => item.uid !== uid && item.committedKey === proposed)) return restore();
    const oldSpec = dictValueSpec(field, row.committedKey);
    const newSpec = dictValueSpec(field, proposed);
    const nextValue = sameSpec(oldSpec, newSpec) ? row.value : scalarDefaultValue(newSpec, doc);
    const next = current.map((item) =>
      item.uid === uid ? { ...item, key: proposed, committedKey: proposed, value: nextValue } : item,
    );
    return submitRows(
      next,
      current.map((item) => (item.uid === uid ? { ...item, key: item.committedKey } : item)),
    );
  };

  const commitEnumKey = (uid: string, rawKey: string): CommitResult => {
    const current = rowsRef.current;
    const row = current.find((item) => item.uid === uid);
    if (!row) return { ok: false, error: t('该键值行已不存在') };
    const proposed = rawKey.trim();
    if (proposed === '') return { ok: false, error: t('字典键不能为空') };
    if (proposed === row.committedKey) {
      applyRows(current.map((item) => (item.uid === uid ? { ...item, key: proposed } : item)));
      return { ok: true };
    }
    if (current.some((item) => item.uid !== uid && item.committedKey === proposed)) {
      return { ok: false, error: t('字典键「{key}」已存在', { key: proposed }) };
    }
    const oldSpec = row.committedKey ? dictValueSpec(field, row.committedKey) : field.value;
    const newSpec = dictValueSpec(field, proposed);
    const nextValue = row.committedKey && sameSpec(oldSpec, newSpec) ? row.value : scalarDefaultValue(newSpec, doc);
    const next = current.map((item) =>
      item.uid === uid ? { ...item, key: proposed, committedKey: proposed, value: nextValue } : item,
    );
    const dict = buildDict(next);
    const result = onChange(dict);
    if (!result.ok) return result;
    lastSubmittedRef.current = JSON.stringify(dict);
    applyRows(next);
    return result;
  };

  const commitRowValue = (uid: string, nextValue: ScalarValue): CommitResult => {
    const current = rowsRef.current;
    const next = current.map((item) => (item.uid === uid ? { ...item, value: nextValue } : item));
    const dict = buildDict(next);
    const result = onChange(dict);
    if (!result.ok) return result;
    lastSubmittedRef.current = JSON.stringify(dict);
    applyRows(next);
    return result;
  };

  const removeRow = (uid: string): void => {
    const current = rowsRef.current;
    const next = current.filter((item) => item.uid !== uid);
    const before = JSON.stringify(buildDict(current));
    const after = JSON.stringify(buildDict(next));
    if (before === after) {
      applyRows(next);
      return;
    }
    submitRows(next, current);
  };

  const addRow = (): void => {
    const current = rowsRef.current;
    if (field.key.kind === 'string') {
      const used = new Set(current.map((item) => item.committedKey));
      let name = t('新键');
      let suffix = 2;
      while (used.has(name)) {
        name = t('新键 {suffix}', { suffix });
        suffix += 1;
      }
      const row: DictDraftRow = {
        uid: nextUid(),
        key: name,
        committedKey: name,
        value: scalarDefaultValue(field.value, doc),
      };
      submitRows([...current, row], current);
      return;
    }
    const row: DictDraftRow = {
      uid: nextUid(),
      key: '',
      committedKey: '',
      value: scalarDefaultValue(field.value, doc),
    };
    applyRows([...current, row]);
  };

  const moveRow = (uid: string, delta: number): void => {
    const current = rowsRef.current;
    const from = current.findIndex((item) => item.uid === uid);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= current.length) return;
    const next = reorderRows(current, from, to);
    const before = JSON.stringify(buildDict(current));
    const after = JSON.stringify(buildDict(next));
    if (before === after) {
      applyRows(next);
      return;
    }
    submitRows(next, current);
  };

  /* 拖拽把手排序：拖动过程只改本地顺序，松手后对数据提交一次 */
  const startRowDrag = (event: ReactPointerEvent<HTMLButtonElement>, uid: string): void => {
    if (event.button !== 0) return;
    event.stopPropagation();
    if (dragCleanupRef.current) {
      dragCleanupRef.current();
      dragCleanupRef.current = null;
    }
    const current = rowsRef.current;
    if (current.length <= 1) return;
    const pointerId = event.pointerId;
    const startRows = current;
    setDraggingUid(uid);

    const handleMove = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== pointerId) return;
      const list = listRef.current;
      if (!list) return;
      const active = rowsRef.current;
      const from = active.findIndex((item) => item.uid === uid);
      if (from < 0) return;
      const firstRow = list.querySelector<HTMLElement>('[data-dict-row]');
      const baseTop = firstRow ? firstRow.getBoundingClientRect().top : list.getBoundingClientRect().top;
      const to = clampIndex(
        Math.floor((moveEvent.clientY - baseTop) / DICT_ROW_HEIGHT),
        0,
        active.length - 1,
      );
      if (to === from) return;
      applyRows(reorderRows(active, from, to));
    };

    const cleanup = (): void => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleCancel);
      dragCleanupRef.current = null;
    };

    const finish = (finishEvent: PointerEvent, cancelled: boolean): void => {
      if (finishEvent.pointerId !== pointerId) return;
      cleanup();
      setDraggingUid(null);
      if (cancelled) {
        applyRows(startRows);
        return;
      }
      const finalRows = rowsRef.current;
      const before = JSON.stringify(buildDict(startRows));
      const after = JSON.stringify(buildDict(finalRows));
      if (before === after) return;
      submitRows(finalRows, startRows);
    };

    const handleUp = (upEvent: PointerEvent): void => finish(upEvent, false);
    const handleCancel = (cancelEvent: PointerEvent): void => finish(cancelEvent, true);

    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleCancel);
  };

  /* ── 渲染 ─────────────────────────────────────────────────── */

  const summary = formatFieldValue(field, value, doc, language);
  const keyDisplay = (key: string): string =>
    field.key.kind === 'enum' ? choiceOptionDisplayFor(field.key, key, doc, language) : key;
  const keySpec = field.key;
  const keyEnumSpec: EnumSpec | null =
    keySpec.kind === 'enum'
      ? {
          type: 'enum',
          source: keySpec.source,
          enumType: keySpec.enumType,
          // 字典键恒为单选。
          multiple: false,
          options: keySpec.options,
          optionLabels: keySpec.optionLabels,
          autoExtend: keySpec.autoExtend,
          allowCycle: keySpec.allowCycle,
          direction: keySpec.direction,
          default: '',
        }
      : null;
  const keyIsEnum = keyEnumSpec !== null;

  const effectiveValueSpec = (row: DictDraftRow): ScalarSpec =>
    row.committedKey ? dictValueSpec(field, row.committedKey) : field.value;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`loom-table-dict-cell${open ? ' is-open' : ''}`}
        data-testid="table-dict-cell"
        title={t('{field}：点击编辑键值对', { field: field.name })}
        onPointerDown={stopEvent}
        onClick={(event) => {
          event.stopPropagation();
          if (open) closePopover(true);
          else openPopover();
        }}
      >
        <span className={`loom-table-dict-summary${summary ? '' : ' is-empty'}`}>{summary || '—'}</span>
        <Icon name="chevronDown" size={11} className="loom-table-dict-chevron" />
      </button>

      {open && popoverPos
        ? createPortal(
            <div
              ref={popoverRef}
              className="loom-table-popover loom-table-dict-popover"
              data-testid="table-dict-popover"
              tabIndex={-1}
              style={{
                left: popoverPos.left,
                top: popoverPos.top,
                width: popoverPos.width,
                maxHeight: popoverPos.maxHeight,
              }}
              onPointerDown={stopEvent}
              onMouseDown={stopEvent}
              onClick={stopEvent}
              onDoubleClick={stopEvent}
              onContextMenu={stopEvent}
              onWheel={stopEvent}
            >
              <div className="loom-table-dict-head">
                <span className="loom-table-pop-title" title={field.name}>
                  {field.name}
                </span>
                <span className="loom-table-pop-sub">
                  {t('{count} 项', { count: rows.length })} {keyIsEnum ? t('· 选择键') : t('· 文本键')}
                </span>
                <button
                  type="button"
                  className="loom-table-pop-close"
                  aria-label={t('关闭字典编辑')}
                  title={t('关闭（Esc）')}
                  onClick={(event) => {
                    event.stopPropagation();
                    closePopover(false);
                  }}
                >
                  <Icon name="close" size={12} />
                </button>
              </div>

              <div ref={listRef} className="loom-table-dict-list">
                {rows.length === 0 ? (
                  <div className="loom-table-settings-empty">{t('还没有键值对，点击下方「添加一项」。')}</div>
                ) : (
                  rows.map((row, index) => {
                    const valueSpec = effectiveValueSpec(row);
                    const isDragging = draggingUid === row.uid;
                    return (
                      <div
                        key={row.uid}
                        className={`loom-table-dict-row${isDragging ? ' is-dragging' : ''}`}
                        data-dict-row
                        data-dict-key={row.committedKey}
                      >
                        <button
                          type="button"
                          className="loom-table-dict-grip"
                          aria-label={t('拖动排序')}
                          title={t('拖动排序')}
                          onPointerDown={(event) => startRowDrag(event, row.uid)}
                        />
                        <div className="loom-table-dict-key">
                          {keyEnumSpec ? (
                            <TableScalarCell
                              doc={doc}
                              spec={keyEnumSpec}
                              value={row.committedKey}
                              language={language}
                              placeholder={t('选择键…')}
                              onCommit={(nextKey) =>
                                commitEnumKey(row.uid, typeof nextKey === 'string' ? nextKey : '')
                              }
                            />
                          ) : (
                            <input
                              type="text"
                              className="loom-table-input"
                              data-testid="table-dict-key-input"
                              value={row.key}
                              placeholder={t('键')}
                              spellCheck={false}
                              autoComplete="off"
                              onPointerDown={stopEvent}
                              onChange={(event) => {
                                const nextKey = event.target.value;
                                applyRows(
                                  rowsRef.current.map((item) =>
                                    item.uid === row.uid ? { ...item, key: nextKey } : item,
                                  ),
                                );
                              }}
                              onBlur={() => {
                                commitStringKey(row.uid);
                              }}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter') {
                                  event.preventDefault();
                                  if (commitStringKey(row.uid)) event.currentTarget.blur();
                                }
                              }}
                            />
                          )}
                        </div>
                        <div className="loom-table-dict-val">
                          {row.committedKey ? (
                            <TableScalarCell
                              doc={doc}
                              spec={valueSpec}
                              value={row.value}
                              ariaLabel={t('键「{key}」的值', {
                                key: keyDisplay(row.committedKey || row.key),
                              })}
                              language={language}
                              onCommit={(nextValue) => commitRowValue(row.uid, nextValue)}
                            />
                          ) : (
                            <span className="loom-table-dict-need-key">{t('先选择键…')}</span>
                          )}
                        </div>
                        <div className="loom-table-dict-order">
                          <button
                            type="button"
                            className="loom-table-mini-btn"
                            data-testid="table-dict-up"
                            aria-label={t('上移')}
                            title={t('上移')}
                            disabled={index === 0}
                            onClick={(event) => {
                              event.stopPropagation();
                              moveRow(row.uid, -1);
                            }}
                          >
                            <Icon name="arrowUp" size={10} />
                          </button>
                          <button
                            type="button"
                            className="loom-table-mini-btn"
                            data-testid="table-dict-down"
                            aria-label={t('下移')}
                            title={t('下移')}
                            disabled={index === rows.length - 1}
                            onClick={(event) => {
                              event.stopPropagation();
                              moveRow(row.uid, 1);
                            }}
                          >
                            <Icon name="arrowDown" size={10} />
                          </button>
                        </div>
                        <button
                          type="button"
                          className="loom-table-mini-btn is-danger"
                          data-testid="table-dict-remove"
                          aria-label={t('删除这项')}
                          title={t('删除这项')}
                          onClick={(event) => {
                            event.stopPropagation();
                            removeRow(row.uid);
                          }}
                        >
                          <Icon name="close" size={12} />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="loom-table-dict-foot">
                <button
                  type="button"
                  className="loom-table-pop-add"
                  data-testid="table-dict-add"
                  onClick={(event) => {
                    event.stopPropagation();
                    addRow();
                  }}
                >
                  <Icon name="plus" size={12} />
                  {t('添加一项')}
                </button>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
