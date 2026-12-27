import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import type { EnumType, FieldType, LoomDoc, TablePatch, TableState } from '../types';
import { Icon } from '../Icon';
import { elementLabelFor, orderedElementNames } from '../schema';
import { useT } from '../i18n';

/**
 * 表格表头「行列」设置弹层：列出全部列与行，可切换显隐、上下移动排序。
 * 用 portal + fixed 定位，避免被画布 `.world` 的 transform / 表格滚动容器裁剪。
 */
export interface TableSettingsPopoverProps {
  doc: LoomDoc;
  type: EnumType;
  table: TableState;
  /** 打开弹层的表头按钮；用于定位和「点击触发按钮不算外部点击」。 */
  anchorEl: HTMLElement;
  onClose(): void;
  onChangeTable(patch: TablePatch): void;
}

interface PopoverLayout {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
}

const POPOVER_WIDTH = 312;
const POPOVER_MAX_HEIGHT = 440;
const VIEWPORT_MARGIN = 8;

const FIELD_TYPE_LABEL: Record<FieldType, string> = {
  integer: '整数',
  decimal: '小数',
  string: '文本',
  boolean: '布尔',
  enum: '选择',
  file: '文件',
  array: '列表',
  dict: '字典',
  color: '颜色',
  vector3: '三维向量',
};

const stopEvent = (event: { stopPropagation(): void }): void => {
  event.stopPropagation();
};

function computeLayout(anchor: HTMLElement): PopoverLayout {
  const rect = anchor.getBoundingClientRect();
  const width = Math.min(POPOVER_WIDTH, Math.max(200, window.innerWidth - VIEWPORT_MARGIN * 2));
  const left = Math.min(
    Math.max(VIEWPORT_MARGIN, rect.right - width),
    Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN),
  );
  let top = rect.bottom + 6;
  let maxHeight = POPOVER_MAX_HEIGHT;
  if (top + maxHeight > window.innerHeight - VIEWPORT_MARGIN) {
    const aboveTop = rect.top - 6 - maxHeight;
    if (aboveTop >= VIEWPORT_MARGIN) {
      top = aboveTop;
    } else {
      const available = window.innerHeight - top - VIEWPORT_MARGIN;
      maxHeight = Math.max(120, Math.min(maxHeight, available));
    }
  } else {
    maxHeight = Math.min(maxHeight, window.innerHeight - top - VIEWPORT_MARGIN);
  }
  return { left, top, width, maxHeight };
}

/** 把当前顺序规范化为「表中已有的合法项 + 新增但尚未进入顺序的合法项」。 */
function normalizeOrder(order: string[], valid: string[]): string[] {
  const validSet = new Set(valid);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of order) {
    if (!validSet.has(item) || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  for (const item of valid) {
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || to < 0 || to >= list.length) return list;
  const next = list.slice();
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

export function TableSettingsPopover({
  doc,
  type,
  table,
  anchorEl,
  onClose,
  onChangeTable,
}: TableSettingsPopoverProps) {
  const t = useT();
  const popoverRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const anchorRef = useRef(anchorEl);
  anchorRef.current = anchorEl;

  const [layout, setLayout] = useState<PopoverLayout>(() => computeLayout(anchorEl));

  useEffect(() => {
    popoverRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const updateLayout = (): void => setLayout(computeLayout(anchorRef.current));
    updateLayout();
    window.addEventListener('resize', updateLayout);
    return () => {
      window.removeEventListener('resize', updateLayout);
    };
  }, []);

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent): void => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (anchorRef.current.contains(target)) return;
      onCloseRef.current();
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, []);

  const fieldNames = type.fields.map((field) => field.name);
  const elementDisplayName = (name: string): string =>
    elementLabelFor(doc, type, name, doc.localization?.displayLanguage);
  const elementNames = orderedElementNames(type);
  const columnOrder = normalizeOrder(table.columnOrder, fieldNames);
  const rowOrder = normalizeOrder(table.rowOrder, elementNames);
  const hiddenColumns = new Set(table.hiddenColumns);
  const hiddenRows = new Set(table.hiddenRows);
  const visibleColumnCount = columnOrder.length - columnOrder.filter((name) => hiddenColumns.has(name)).length;
  const visibleRowCount = rowOrder.length - rowOrder.filter((name) => hiddenRows.has(name)).length;

  const toggleColumn = (name: string): void => {
    const hidden = new Set(table.hiddenColumns);
    if (hidden.has(name)) hidden.delete(name);
    else hidden.add(name);
    onChangeTable({
      columnOrder,
      hiddenColumns: columnOrder.filter((item) => hidden.has(item)),
    });
  };

  const toggleRow = (name: string): void => {
    const hidden = new Set(table.hiddenRows);
    if (hidden.has(name)) hidden.delete(name);
    else hidden.add(name);
    onChangeTable({
      rowOrder,
      hiddenRows: rowOrder.filter((item) => hidden.has(item)),
    });
  };

  const moveColumn = (index: number, delta: number): void => {
    const target = index + delta;
    if (target < 0 || target >= columnOrder.length) return;
    onChangeTable({ columnOrder: moveItem(columnOrder, index, target) });
  };

  const moveRowItem = (index: number, delta: number): void => {
    const target = index + delta;
    if (target < 0 || target >= rowOrder.length) return;
    onChangeTable({ rowOrder: moveItem(rowOrder, index, target) });
  };

  const fieldTypeOf = (name: string): FieldType | null => {
    const field = type.fields.find((item) => item.name === name);
    return field ? field.type : null;
  };

  const style: CSSProperties = {
    left: layout.left,
    top: layout.top,
    width: layout.width,
    maxHeight: layout.maxHeight,
  };

  return createPortal(
    <div
      ref={popoverRef}
      className="loom-table-popover loom-table-settings-popover"
      data-testid="table-settings-popover"
      tabIndex={-1}
      style={style}
      onPointerDown={stopEvent}
      onMouseDown={stopEvent}
      onClick={stopEvent}
      onDoubleClick={stopEvent}
      onContextMenu={stopEvent}
      onWheel={stopEvent}
    >
      <div className="loom-table-dict-head">
        <span className="loom-table-pop-title" title={type.name}>
          {type.name} {t('· 行列')}
        </span>
        <span className="loom-table-pop-sub">
          {visibleColumnCount}/{columnOrder.length} {t('列')} · {visibleRowCount}/{rowOrder.length} {t('行')}
        </span>
        <button
          type="button"
          className="loom-table-pop-close"
          data-testid="table-settings-close"
          aria-label={t('关闭行列设置')}
          title={t('关闭（Esc）')}
          onClick={(event) => {
            event.stopPropagation();
            onClose();
          }}
        >
          <Icon name="close" size={12} />
        </button>
      </div>

      <div className="loom-table-settings-body">
        <section className="loom-table-settings-section" aria-label={t('列显示与排序')}>
          <div className="loom-table-settings-section-head">
            <span>{t('列')}</span>
            <em>{t('点眼睛显示 / 隐藏 · 上下箭头排序')}</em>
          </div>
          {columnOrder.length === 0 ? (
            <div className="loom-table-settings-empty">{t('该选择类型还没有字段')}</div>
          ) : (
            <div className="loom-table-settings-list">
              {columnOrder.map((name, index) => {
                const hidden = hiddenColumns.has(name);
                const fieldType = fieldTypeOf(name);
                return (
                  <div
                    key={name}
                    className={`loom-table-settings-item${hidden ? ' is-hidden' : ''}`}
                    data-testid="table-settings-col"
                    data-col={name}
                  >
                    <button
                      type="button"
                      className="loom-table-eye"
                      style={{ opacity: 1 }}
                      data-testid="table-settings-col-toggle"
                      data-col={name}
                      aria-pressed={!hidden}
                      aria-label={hidden ? t('显示列 {name}', { name }) : t('隐藏列 {name}', { name })}
                      title={hidden ? t('显示该列') : t('隐藏该列')}
                      onClick={(event) => {
                        event.stopPropagation();
                        toggleColumn(name);
                      }}
                    >
                      <Icon name={hidden ? 'eyeOff' : 'eye'} size={13} />
                    </button>
                    <span className="loom-table-settings-name" title={name}>
                      {name}
                    </span>
                    {fieldType ? <span className="loom-table-settings-tag">{t(FIELD_TYPE_LABEL[fieldType])}</span> : null}
                    <button
                      type="button"
                      className="loom-table-mini-btn"
                      data-testid="table-settings-col-up"
                      data-col={name}
                      aria-label={t('上移列 {name}', { name })}
                      title={t('上移')}
                      disabled={index === 0}
                      onClick={(event) => {
                        event.stopPropagation();
                        moveColumn(index, -1);
                      }}
                    >
                      <Icon name="arrowUp" size={11} />
                    </button>
                    <button
                      type="button"
                      className="loom-table-mini-btn"
                      data-testid="table-settings-col-down"
                      data-col={name}
                      aria-label={t('下移列 {name}', { name })}
                      title={t('下移')}
                      disabled={index === columnOrder.length - 1}
                      onClick={(event) => {
                        event.stopPropagation();
                        moveColumn(index, 1);
                      }}
                    >
                      <Icon name="arrowDown" size={11} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="loom-table-settings-section" aria-label={t('行显示与排序')}>
          <div className="loom-table-settings-section-head">
            <span>{t('行')}</span>
            <em>{t('点眼睛显示 / 隐藏 · 上下箭头排序')}</em>
          </div>
          {rowOrder.length === 0 ? (
            <div className="loom-table-settings-empty">{t('该选择类型还没有元素')}</div>
          ) : (
            <div className="loom-table-settings-list">
              {rowOrder.map((name, index) => {
                const hidden = hiddenRows.has(name);
                return (
                  <div
                    key={name}
                    className={`loom-table-settings-item${hidden ? ' is-hidden' : ''}`}
                    data-testid="table-settings-row"
                    data-row={name}
                  >
                    <button
                      type="button"
                      className="loom-table-eye"
                      style={{ opacity: 1 }}
                      data-testid="table-settings-row-toggle"
                      data-row={name}
                      aria-pressed={!hidden}
                      aria-label={
                        hidden
                          ? t('显示行 {name}', { name: elementDisplayName(name) })
                          : t('隐藏行 {name}', { name: elementDisplayName(name) })
                      }
                      title={hidden ? t('显示该行') : t('隐藏该行')}
                      onClick={(event) => {
                        event.stopPropagation();
                        toggleRow(name);
                      }}
                    >
                      <Icon name={hidden ? 'eyeOff' : 'eye'} size={13} />
                    </button>
                    <span className="loom-table-settings-name" title={elementDisplayName(name)}>
                      {elementDisplayName(name)}
                    </span>
                    <span className="loom-table-settings-tag">{hidden ? t('隐藏') : t('显示')}</span>
                    <button
                      type="button"
                      className="loom-table-mini-btn"
                      data-testid="table-settings-row-up"
                      data-row={name}
                      aria-label={t('上移行 {name}', { name: elementDisplayName(name) })}
                      title={t('上移')}
                      disabled={index === 0}
                      onClick={(event) => {
                        event.stopPropagation();
                        moveRowItem(index, -1);
                      }}
                    >
                      <Icon name="arrowUp" size={11} />
                    </button>
                    <button
                      type="button"
                      className="loom-table-mini-btn"
                      data-testid="table-settings-row-down"
                      data-row={name}
                      aria-label={t('下移行 {name}', { name: elementDisplayName(name) })}
                      title={t('下移')}
                      disabled={index === rowOrder.length - 1}
                      onClick={(event) => {
                        event.stopPropagation();
                        moveRowItem(index, 1);
                      }}
                    >
                      <Icon name="arrowDown" size={11} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>,
    document.body,
  );
}
