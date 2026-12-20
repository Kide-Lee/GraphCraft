import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type {
  CommitResult,
  ElementRef,
  FieldDef,
  FieldValue,
  LoomDoc,
  ScalarValue,
  TablePatch,
  TableState,
} from '../types';
import { formatFieldValue, getField, getType, scalarDefaultValue, scalarSpecOf, typeColor } from '../schema';
import {
  TABLE_FIRST_COL_W,
  TABLE_HEAD_H,
  TABLE_MAX_BODY_H,
  TABLE_ROW_H,
  tableColumnWidthForField,
  tableSize,
  visibleTableColumns,
  visibleTableColumnWidths,
  visibleTableRows,
} from '../geometry';
import { Icon } from '../Icon';
import { TableDictCell } from './TableDictCell';
import { TableScalarCell } from './TableScalarCell';
import { TableSettingsPopover } from './TableSettingsPopover';
import './table.css';

/**
 * 画布上的一张表格视图（不拥有数据，直接读写元素的字段值）。
 *
 * 尺寸严格等于 geometry.tableSize：宽 = 168 + 各可见列按字段类型分配的宽度之和，
 * 高 = 34 + min(可见行数 × 32, 448)。根节点不加 border（用 box-shadow 画描边），
 * 表头固定 34px、表体独立纵向滚动且隐藏原生滚动条（避免滚动条挤占列宽），
 * 另画一条 6px 的轻量滚动指示条。
 */
export interface TableCardProps {
  doc: LoomDoc;
  table: TableState;
  selected: boolean;
  onSelect(mode: 'replace' | 'toggle'): void;
  onBeginTransient(): void;
  onMoveTable(x: number, y: number): void;
  onEndTransient(): void;
  onChangeTable(patch: TablePatch): void;
  onDeleteTable(): void;
  onChangeValue(
    typeName: string,
    elementName: string,
    fieldName: string,
    value: FieldValue,
  ): CommitResult;
  onRevealElement(ref: ElementRef): void;
}

const stopEvent = (event: { stopPropagation(): void }): void => {
  event.stopPropagation();
};

function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function sameOrder(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

/**
 * 把可见项的新顺序填回完整顺序中「原本可见项占用的槽位」，隐藏项的绝对位置保持不变。
 * 用于表头列 / 行标题拖拽排序，保证隐藏列（行）不丢失也不乱跑。
 */
function mergeVisibleOrder(fullOrder: string[], visibleOld: string[], visibleNew: string[]): string[] {
  const slots = new Set(visibleOld);
  let cursor = 0;
  return fullOrder.map((item) => {
    if (!slots.has(item)) return item;
    const replacement = visibleNew[cursor];
    cursor += 1;
    return replacement ?? item;
  });
}

/** 画布缩放会把 world 里的 CSS 尺寸一起缩放；把屏幕像素差换算回世界坐标。 */
function worldScaleOf(element: HTMLElement | null, worldSize: number): number {
  if (!element || worldSize <= 0) return 1;
  const size = element.getBoundingClientRect();
  const actual = Math.abs(size.width) > 1e-6 ? size.width : size.height;
  return Math.abs(actual) > 1e-6 ? actual / worldSize : 1;
}

export function TableCard(props: TableCardProps) {
  const { doc, table, selected, onSelect, onBeginTransient, onMoveTable, onEndTransient } = props;
  const { onChangeTable, onDeleteTable, onChangeValue, onRevealElement } = props;

  const type = getType(doc, table.enumType);

  const [colPreview, setColPreview] = useState<string[] | null>(null);
  const [rowPreview, setRowPreview] = useState<string[] | null>(null);
  const [dragColumn, setDragColumn] = useState<string | null>(null);
  const [dragRow, setDragRow] = useState<string | null>(null);
  const [settingsAnchor, setSettingsAnchor] = useState<HTMLButtonElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);

  const rootRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const cancelDragRef = useRef<(() => void) | null>(null);

  useEffect(
    () => () => {
      if (cancelDragRef.current) {
        cancelDragRef.current();
        cancelDragRef.current = null;
      }
    },
    [],
  );

  if (!type) return null;

  const visibleColumns = visibleTableColumns(table, type);
  const visibleRows = visibleTableRows(table, type);
  const columns = colPreview ?? visibleColumns;
  const rows = rowPreview ?? visibleRows;

  const size = tableSize(table, type);
  const bodyHeight = Math.max(0, size.h - TABLE_HEAD_H);
  // 可见列（含拖动时的预览顺序）按字段类型拿真实宽度；首列固定 168。
  const columnWidths = columns.map((colName) =>
    tableColumnWidthForField(getField(type, colName)),
  );
  const gridTemplateColumns = [TABLE_FIRST_COL_W, ...columnWidths]
    .map((width) => `${width}px`)
    .join(' ');

  const contentHeight = rows.length * TABLE_ROW_H;
  const scrollable = contentHeight > TABLE_MAX_BODY_H && bodyHeight > 0;
  const maxScroll = Math.max(0, contentHeight - bodyHeight);
  const effectiveScrollTop = clampNumber(scrollTop, 0, maxScroll);
  const thumbHeight = scrollable
    ? clampNumber((bodyHeight * bodyHeight) / Math.max(1, contentHeight), 26, bodyHeight)
    : 0;
  const thumbRange = Math.max(1, bodyHeight - thumbHeight);
  const thumbTop = scrollable && maxScroll > 0 ? (effectiveScrollTop / maxScroll) * thumbRange : 0;

  const rootStyle = {
    left: table.x,
    top: table.y,
    width: size.w,
    height: size.h,
    '--lt-type-color': typeColor(type.name, type.builtin),
  } as CSSProperties;

  /* ── 表头拖动：移动整张表格 ─────────────────────────────── */

  const handleHeaderPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    event.stopPropagation();
    if (cancelDragRef.current) {
      cancelDragRef.current();
      cancelDragRef.current = null;
    }
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    const originX = table.x;
    const originY = table.y;
    const scale = worldScaleOf(rootRef.current, size.w);
    let begun = false;

    const handleMove = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== pointerId) return;
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (!begun) {
        if (dx === 0 && dy === 0) return;
        begun = true;
        onBeginTransient();
      }
      onMoveTable(originX + dx / scale, originY + dy / scale);
    };

    const cleanup = (): void => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleCancel);
      if (cancelDragRef.current === cleanup) cancelDragRef.current = null;
    };

    const finish = (finishEvent: PointerEvent, cancelled: boolean): void => {
      if (finishEvent.pointerId !== pointerId) return;
      cleanup();
      void cancelled;
      if (begun) onEndTransient();
    };

    const handleUp = (upEvent: PointerEvent): void => finish(upEvent, false);
    const handleCancel = (cancelEvent: PointerEvent): void => finish(cancelEvent, true);

    cancelDragRef.current = cleanup;
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleCancel);
  };

  /* ── 列标题拖动：可见列左右排序（松手提交一次） ─────────── */

  const handleColumnPointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
    colName: string,
  ): void => {
    if (event.button !== 0) return;
    event.stopPropagation();
    if (cancelDragRef.current) {
      cancelDragRef.current();
      cancelDragRef.current = null;
    }
    const baseVisible = visibleColumns;
    const baseWidths = visibleTableColumnWidths(table, type);
    const baseTotalWidth = baseWidths.reduce(
      (sum, width) => sum + width,
      TABLE_FIRST_COL_W,
    );
    const baseOrder = table.columnOrder;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    let moved = false;
    let preview: string[] | null = null;

    const handleMove = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== pointerId) return;
      if (!moved) {
        if (Math.abs(moveEvent.clientX - startX) < 4) return;
        moved = true;
        setDragColumn(colName);
      }
      if (baseVisible.length <= 1) {
        preview = baseVisible;
        setColPreview(baseVisible);
        return;
      }
      const head = headerRef.current;
      if (!head) return;
      const rect = head.getBoundingClientRect();
      const scale = rect.width > 0 ? rect.width / Math.max(1, baseTotalWidth) : 1;
      // 用不随预览变化的基准列宽/偏移把屏幕指针换算成表格内 x，落在哪一列就插到哪一列。
      const tableX = (moveEvent.clientX - rect.left) / (scale > 0 ? scale : 1);
      let targetIndex = baseVisible.length - 1;
      let left = TABLE_FIRST_COL_W;
      for (let index = 0; index < baseVisible.length; index += 1) {
        const right = left + baseWidths[index];
        if (tableX < right) {
          targetIndex = index;
          break;
        }
        left = right;
      }
      targetIndex = clampNumber(targetIndex, 0, baseVisible.length - 1);
      const without = baseVisible.filter((item) => item !== colName);
      const insertAt = Math.min(targetIndex, without.length);
      const next = [...without.slice(0, insertAt), colName, ...without.slice(insertAt)];
      preview = next;
      setColPreview(next);
    };

    const cleanup = (): void => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleCancel);
      if (cancelDragRef.current === cleanup) cancelDragRef.current = null;
    };

    const finish = (finishEvent: PointerEvent, cancelled: boolean): void => {
      if (finishEvent.pointerId !== pointerId) return;
      cleanup();
      if (!cancelled && moved && preview && !sameOrder(preview, baseVisible)) {
        onChangeTable({ columnOrder: mergeVisibleOrder(baseOrder, baseVisible, preview) });
      }
      setColPreview(null);
      setDragColumn(null);
    };

    const handleUp = (upEvent: PointerEvent): void => finish(upEvent, false);
    const handleCancel = (cancelEvent: PointerEvent): void => finish(cancelEvent, true);

    cancelDragRef.current = cleanup;
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleCancel);
  };

  /* ── 行标题拖动：可见行上下排序；未拖动则点击定位卡片 ───── */

  const handleRowPointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
    rowName: string,
  ): void => {
    if (event.button !== 0) return;
    event.stopPropagation();
    if (cancelDragRef.current) {
      cancelDragRef.current();
      cancelDragRef.current = null;
    }
    const baseRows = visibleRows;
    const baseOrder = table.rowOrder;
    const pointerId = event.pointerId;
    const startY = event.clientY;
    let moved = false;
    let preview: string[] | null = null;

    const handleMove = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== pointerId) return;
      if (!moved) {
        if (Math.abs(moveEvent.clientY - startY) < 4) return;
        moved = true;
        setDragRow(rowName);
      }
      if (baseRows.length <= 1) {
        preview = baseRows;
        setRowPreview(baseRows);
        return;
      }
      const body = bodyRef.current;
      if (!body) return;
      const rect = body.getBoundingClientRect();
      // body 高度在行数多时会被 TABLE_MAX_BODY_H 截断；用 clientHeight 求真实缩放，
      // 不能拿「全部行数 × 行高」当分母，否则 >14 行时落点会被放大（排序跳格）。
      const zoomScale =
        body.clientHeight > 0 && rect.height > 0
          ? rect.height / body.clientHeight
          : 1;
      const contentY = (moveEvent.clientY - rect.top) / zoomScale + body.scrollTop;
      const targetIndex = clampNumber(
        Math.round((contentY - TABLE_ROW_H / 2) / TABLE_ROW_H),
        0,
        baseRows.length - 1,
      );
      const without = baseRows.filter((item) => item !== rowName);
      const insertAt = Math.min(targetIndex, without.length);
      const next = [...without.slice(0, insertAt), rowName, ...without.slice(insertAt)];
      preview = next;
      setRowPreview(next);
    };

    const cleanup = (): void => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleCancel);
      if (cancelDragRef.current === cleanup) cancelDragRef.current = null;
    };

    const finish = (finishEvent: PointerEvent, cancelled: boolean): void => {
      if (finishEvent.pointerId !== pointerId) return;
      cleanup();
      if (!cancelled) {
        if (!moved) {
          onRevealElement({ type: table.enumType, name: rowName });
        } else if (preview && !sameOrder(preview, baseRows)) {
          onChangeTable({ rowOrder: mergeVisibleOrder(baseOrder, baseRows, preview) });
        }
      }
      setRowPreview(null);
      setDragRow(null);
    };

    const handleUp = (upEvent: PointerEvent): void => finish(upEvent, false);
    const handleCancel = (cancelEvent: PointerEvent): void => finish(cancelEvent, true);

    cancelDragRef.current = cleanup;
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleCancel);
  };

  /* ── 显隐切换 ────────────────────────────────────────────── */

  const hideColumn = (colName: string): void => {
    if (table.hiddenColumns.includes(colName)) return;
    onChangeTable({ hiddenColumns: [...table.hiddenColumns, colName] });
  };

  const hideRow = (rowName: string): void => {
    if (table.hiddenRows.includes(rowName)) return;
    onChangeTable({ hiddenRows: [...table.hiddenRows, rowName] });
  };

  /* ── 表体滚动指示条拖动 / 轨道点击 ───────────────────────── */

  const handleThumbPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    const body = bodyRef.current;
    if (!body) return;
    const pointerId = event.pointerId;
    const startY = event.clientY;
    const startScroll = body.scrollTop;
    const scrollRange = Math.max(1, contentHeight - bodyHeight);
    const range = Math.max(1, thumbRange);
    const bodyRect = body.getBoundingClientRect();
    const scale = bodyRect.height > 0 ? bodyRect.height / Math.max(1, bodyHeight) : 1;

    const handleMove = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== pointerId) return;
      const next = clampNumber(
        startScroll + ((moveEvent.clientY - startY) / scale / range) * scrollRange,
        0,
        scrollRange,
      );
      body.scrollTop = next;
      setScrollTop(next);
    };
    const cleanup = (): void => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
      if (cancelDragRef.current === cleanup) cancelDragRef.current = null;
    };
    const handleUp = (upEvent: PointerEvent): void => {
      if (upEvent.pointerId !== pointerId) return;
      cleanup();
    };

    if (cancelDragRef.current) cancelDragRef.current();
    cancelDragRef.current = cleanup;
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
  };

  const handleScrollTrackPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    if (event.target !== event.currentTarget) return;
    event.stopPropagation();
    event.preventDefault();
    const body = bodyRef.current;
    if (!body) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const thumbScreen = rect.height * (thumbHeight / Math.max(1, bodyHeight));
    const rangeScreen = Math.max(1, rect.height - thumbScreen);
    const ratio = clampNumber((event.clientY - rect.top - thumbScreen / 2) / rangeScreen, 0, 1);
    const next = ratio * Math.max(1, contentHeight - bodyHeight);
    body.scrollTop = next;
    setScrollTop(next);
  };

  const handleScrollTrackWheel = (event: React.WheelEvent<HTMLDivElement>): void => {
    event.stopPropagation();
    const body = bodyRef.current;
    if (!body) return;
    body.scrollTop += event.deltaY;
    setScrollTop(body.scrollTop);
  };

  /* ── 单元格内容 ──────────────────────────────────────────── */

  const renderCell = (field: FieldDef, raw: FieldValue | undefined, rowName: string) => {
    if (field.type === 'dict') {
      const dictValue =
        raw && typeof raw === 'object' && !Array.isArray(raw)
          ? (raw as Record<string, ScalarValue>)
          : {};
      return {
        editable: true,
        content: (
          <TableDictCell
            doc={doc}
            field={field}
            value={dictValue}
            onChange={(next) => onChangeValue(table.enumType, rowName, field.name, next)}
          />
        ),
      };
    }
    if (field.type === 'array') {
      const summary = formatFieldValue(field, raw, doc);
      return {
        editable: false,
        content: (
          <span className="loom-table-summary" title={summary || `${field.name}（空列表）`}>
            {summary || '—'}
          </span>
        ),
      };
    }
    const spec = scalarSpecOf(field);
    if (!spec) return { editable: false, content: null };
    const scalar: ScalarValue =
      typeof raw === 'number' || typeof raw === 'string' || typeof raw === 'boolean'
        ? raw
        : scalarDefaultValue(spec, doc);
    return {
      editable: true,
      content: (
        <TableScalarCell
          doc={doc}
          spec={spec}
          value={scalar}
          onCommit={(next) => onChangeValue(table.enumType, rowName, field.name, next)}
        />
      ),
    };
  };

  return (
    <>
      <div
        ref={rootRef}
        className={`loom-table${selected ? ' is-selected' : ''}`}
        data-testid="loom-table"
        data-table-id={table.id}
        data-table-type={table.enumType}
        data-selected={selected ? 'true' : 'false'}
        data-table-columns={columns.length}
        data-table-rows={rows.length}
        style={rootStyle}
        onPointerDownCapture={(event) => {
          if (event.button !== 0) return;
          if (event.shiftKey) {
            onSelect('toggle');
          } else if (!selected) {
            // 已选表格保持当前多选：拖动其中一张时不把卡片/其它表格踢出选择。
            onSelect('replace');
          }
        }}
        onPointerDown={stopEvent}
        onClick={stopEvent}
        onDoubleClick={stopEvent}
        onContextMenu={stopEvent}
        onWheel={stopEvent}
      >
        <div ref={headerRef} className="loom-table-head" style={{ gridTemplateColumns }}>
          <div
            className="loom-table-head-cell loom-table-head-corner"
            data-testid="table-corner"
            title={`${type.name} · ${columns.length} 列 / ${rows.length} 行 · 拖动移动表格`}
            onPointerDown={handleHeaderPointerDown}
          >
            <span className="loom-table-type-bar" aria-hidden="true" />
            <span className="loom-table-type-name">{type.name}</span>
            <button
              type="button"
              className="loom-table-icon-btn"
              data-testid="table-settings-btn"
              aria-label="表格行列设置"
              title="显示 / 隐藏行列与排序"
              onPointerDown={stopEvent}
              onClick={(event) => {
                event.stopPropagation();
                if (settingsAnchor) setSettingsAnchor(null);
                else setSettingsAnchor(event.currentTarget);
              }}
            >
              <Icon name="sliders" size={13} />
            </button>
            <button
              type="button"
              className="loom-table-icon-btn is-danger"
              data-testid="table-delete-btn"
              aria-label="删除表格"
              title="删除表格（Delete）"
              onPointerDown={stopEvent}
              onClick={(event) => {
                event.stopPropagation();
                setSettingsAnchor(null);
                onDeleteTable();
              }}
            >
              <Icon name="trash" size={13} />
            </button>
          </div>

          {columns.map((colName) => (
            <div
              key={colName}
              className={`loom-table-head-cell${dragColumn === colName ? ' is-dragging' : ''}`}
              data-testid="table-col-header"
              data-col={colName}
              title={`${colName} · 拖动调整列顺序`}
              onPointerDown={(event) => handleColumnPointerDown(event, colName)}
            >
              <span className="loom-table-col-name">{colName}</span>
              <button
                type="button"
                className="loom-table-eye"
                data-testid="table-col-hide"
                data-col={colName}
                aria-label={`隐藏列 ${colName}`}
                title={`隐藏列 ${colName}`}
                onPointerDown={stopEvent}
                onClick={(event) => {
                  event.stopPropagation();
                  hideColumn(colName);
                }}
              >
                <Icon name="eye" size={12} />
              </button>
            </div>
          ))}
        </div>

        {bodyHeight > 0 ? (
          <div
            ref={bodyRef}
            className="loom-table-body"
            data-testid="table-body"
            style={{ height: bodyHeight }}
            onScroll={(event) => {
              setScrollTop(event.currentTarget.scrollTop);
              event.stopPropagation();
            }}
          >
            {rows.map((rowName) => {
              const element = type.elements[rowName];
              if (!element) return null;
              return (
                <div
                  key={rowName}
                  className={`loom-table-row${dragRow === rowName ? ' is-dragging' : ''}`}
                  data-testid="table-row"
                  data-row={rowName}
                  style={{ gridTemplateColumns }}
                >
                  <div
                    className="loom-table-row-head"
                    data-testid="table-row-head"
                    data-row={rowName}
                    role="button"
                    tabIndex={0}
                    title={`${rowName} · 点击定位卡片，拖动调整行顺序`}
                    onPointerDown={(event) => handleRowPointerDown(event, rowName)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        event.stopPropagation();
                        onRevealElement({ type: table.enumType, name: rowName });
                      }
                    }}
                  >
                    <span className="loom-table-row-dot" aria-hidden="true" />
                    <span className="loom-table-row-name">{rowName}</span>
                    <button
                      type="button"
                      className="loom-table-eye"
                      data-testid="table-row-hide"
                      data-row={rowName}
                      aria-label={`隐藏行 ${rowName}`}
                      title={`隐藏行 ${rowName}`}
                      onPointerDown={stopEvent}
                      onClick={(event) => {
                        event.stopPropagation();
                        hideRow(rowName);
                      }}
                    >
                      <Icon name="eye" size={12} />
                    </button>
                  </div>

                  {columns.map((colName) => {
                    const field = getField(type, colName);
                    if (!field) {
                      return <div key={colName} className="loom-table-cell" />;
                    }
                    const rendered = renderCell(field, element.values[field.name], rowName);
                    return (
                      <div
                        key={colName}
                        className={`loom-table-cell${rendered.editable ? ' is-editable' : ''}${
                          field.type === 'boolean' ? ' is-boolean' : ''
                        }`}
                        data-testid="table-cell"
                        data-row={rowName}
                        data-col={field.name}
                        data-field-type={field.type}
                      >
                        {rendered.content}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        ) : null}

        {scrollable ? (
          <div
            className="loom-table-scroll"
            data-testid="table-scroll-track"
            style={{ top: TABLE_HEAD_H, height: bodyHeight }}
            onPointerDown={handleScrollTrackPointerDown}
            onWheel={handleScrollTrackWheel}
          >
            <div
              className="loom-table-scroll-thumb"
              data-testid="table-scroll-thumb"
              style={{ height: thumbHeight, transform: `translateY(${thumbTop}px)` }}
              onPointerDown={handleThumbPointerDown}
            />
          </div>
        ) : null}
      </div>

      {settingsAnchor ? (
        <TableSettingsPopover
          type={type}
          table={table}
          anchorEl={settingsAnchor}
          onClose={() => setSettingsAnchor(null)}
          onChangeTable={onChangeTable}
        />
      ) : null}
    </>
  );
}
