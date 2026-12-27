import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import type {
  CommitResult,
  ElementRef,
  EnumType,
  FieldDef,
  FieldValue,
  LoomDoc,
  ScalarValue,
  TablePatch,
  TableState,
} from '../types';
import {
  elementLabelFor,
  formatFieldValue,
  getField,
  getType,
  localizedValueFor,
  normalizeScalarValue,
  orderedElementNames,
  scalarDefaultValue,
  scalarSpecOf,
  typeColor,
  withLocalizedValue,
} from '../schema';
import { normalizeColor } from '../color';
import {
  TABLE_COL_MAX_W,
  TABLE_COL_MIN_W,
  TABLE_FIRST_COL_MAX_W,
  TABLE_FIRST_COL_MIN_W,
  TABLE_HEAD_H,
  TABLE_MAX_BODY_H,
  TABLE_ROW_H,
  TABLE_ROW_MAX_H,
  TABLE_ROW_MIN_H,
  tableColumnWidthForField,
  tableColumnWidths,
  tableFirstColWidth,
  tableRowHeights,
  visibleTableColumns,
  visibleTableRows,
} from '../geometry';
import { Icon } from '../Icon';
import { useT } from '../i18n';
import { ColorField } from './fields/ColorField';
import { TableDictCell } from './TableDictCell';
import { TableScalarCell } from './TableScalarCell';
import { TableSettingsPopover } from './TableSettingsPopover';
import './table.css';

/**
 * 画布上的一张表格视图（不拥有数据，直接读写元素的字段值）。
 *
 * 尺寸严格等于 geometry.tableSize（拖拽预览时使用本地预览值，松手提交后一致）：
 * 宽 = 首列宽 + 各可见列宽之和，高 = 34 + min(可见行高之和, 448)。
 * 根节点不加 border（用 box-shadow 画描边），表头固定 34px、表体独立纵向滚动，
 * 横向不滚动（列变宽时根宽 = sum），另画一条 6px 的轻量滚动指示条。
 *
 * v3 增补：
 * - 列头 / 行头按钮 hover 才显示（opacity）；
 * - 每列字段设置按钮、integer/decimal 列排序；
 * - 拖拽列宽 / 行高（本地预览，松手一次提交到 TableState）；
 * - 表格线 hover 显示带圈加号，列出隐藏列 / 行并支持新建；
 * - color 字段用 ColorField，多语言字段用 localizedValueFor / withLocalizedValue 包装。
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
  /** 打开字段所在类型的设置面板（带字段名时定位到该字段）。 */
  onOpenFieldSettings?(typeName: string, fieldName?: string): void;
  /** 打开该枚举类型的设置面板（点击类型名 / 类型色条）。 */
  onOpenTypeSettings?(typeName: string): void;
  /** 在表格第 insertIndex 个可见行位置新增元素（App 负责创建并写入 rowOrder）。 */
  onCreateTableRow?(insertIndex: number): void;
}

type SortDirection = 'asc' | 'desc';

interface SortState {
  column: string;
  direction: SortDirection;
}

interface ColWidthPreview {
  /** true = 首列（元素名列）。 */
  first: boolean;
  /** 数据列字段名；first=true 时为 null。 */
  col: string | null;
  width: number;
}

interface RowHeightPreview {
  row: string;
  height: number;
}

interface AddLineAnchor {
  kind: 'col' | 'row';
  index: number;
  anchorEl: HTMLElement;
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
 * 用于表头列 / 行标题拖拽排序与数值排序，保证隐藏列（行）不丢失也不乱跑。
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

/** 把当前顺序规范化为「表中已有的合法项 + 新增但尚未进入顺序的合法项」。 */
function normalizeOrder(order: string[], valid: string[]): string[] {
  const validSet = new Set(valid);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of Array.isArray(order) ? order : []) {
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

/** 画布缩放会把 world 里的 CSS 尺寸一起缩放；把屏幕像素差换算回世界坐标。 */
function worldScaleOf(element: HTMLElement | null, worldSize: number): number {
  if (!element || worldSize <= 0) return 1;
  const size = element.getBoundingClientRect();
  const actual = Math.abs(size.width) > 1e-6 ? size.width : size.height;
  return Math.abs(actual) > 1e-6 ? actual / worldSize : 1;
}

/** 多语言判定：文本字段恒为多语言，其它字段看 localized。 */
function isLocalizedField(field: FieldDef): boolean {
  return field.type === 'string' || field.localized === true;
}

/** 显示语言下的字段值（非多语言字段原样返回）。 */
function displayFieldValue(
  field: FieldDef,
  raw: FieldValue | undefined,
  doc: LoomDoc,
  language: string,
): FieldValue | undefined {
  if (raw === undefined) return raw;
  try {
    return localizedValueFor(field, raw, doc, language || undefined) as FieldValue;
  } catch {
    return raw;
  }
}

/** 把编辑后的值按字段的多语言设置写回。 */
function wrapFieldValue(
  field: FieldDef,
  raw: FieldValue | undefined,
  doc: LoomDoc,
  language: string,
  next: FieldValue,
): FieldValue {
  if (!isLocalizedField(field)) return next;
  try {
    return withLocalizedValue(field, raw, doc, language, next) as FieldValue;
  } catch {
    return next;
  }
}

export function TableCard(props: TableCardProps) {
  const t = useT();
  const { doc, table, selected, onSelect, onBeginTransient, onMoveTable, onEndTransient } = props;
  const {
    onChangeTable,
    onDeleteTable,
    onChangeValue,
    onRevealElement,
    onOpenFieldSettings,
    onOpenTypeSettings,
    onCreateTableRow,
  } = props;

  const [colPreview, setColPreview] = useState<string[] | null>(null);
  const [rowPreview, setRowPreview] = useState<string[] | null>(null);
  const [dragColumn, setDragColumn] = useState<string | null>(null);
  const [dragRow, setDragRow] = useState<string | null>(null);
  const [settingsAnchor, setSettingsAnchor] = useState<HTMLButtonElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [sortState, setSortState] = useState<SortState | null>(null);
  const [colWidthPreview, setColWidthPreview] = useState<ColWidthPreview | null>(null);
  const [rowHeightPreview, setRowHeightPreview] = useState<RowHeightPreview | null>(null);
  const [addLine, setAddLine] = useState<AddLineAnchor | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const cancelDragRef = useRef<(() => void) | null>(null);
  /** 拖动表格标题时置 true，避免松手后的 click 误触发「打开类型设置」。 */
  const suppressHeaderClickRef = useRef(false);

  useEffect(
    () => () => {
      if (cancelDragRef.current) {
        cancelDragRef.current();
        cancelDragRef.current = null;
      }
    },
    [],
  );

  // 排序的列被隐藏 / 删除 / 改成非数值类型后，清除排序状态。
  useEffect(() => {
    setSortState((previous) => {
      if (!previous) return previous;
      const currentType = getType(doc, table.enumType);
      if (!currentType) return null;
      const visible = visibleTableColumns(table, currentType);
      const field = getField(currentType, previous.column);
      if (
        !visible.includes(previous.column) ||
        !field ||
        (field.type !== 'integer' && field.type !== 'decimal')
      ) {
        return null;
      }
      return previous;
    });
  }, [doc, table]);

  const type = getType(doc, table.enumType);
  if (!type) return null;

  const visibleColumns = visibleTableColumns(table, type);
  const visibleRows = visibleTableRows(table, type);
  const columns = colPreview ?? visibleColumns;
  const rows = rowPreview ?? visibleRows;

  /* ── 尺寸：预览值覆盖 geometry 提交值 ─────────────────────── */

  const baseFirstColWidth = tableFirstColWidth(table);
  const firstColWidth =
    colWidthPreview && colWidthPreview.first ? colWidthPreview.width : baseFirstColWidth;

  const baseColumnWidths = tableColumnWidths(table, type);
  const widthByName = new Map(visibleColumns.map((name, index) => [name, baseColumnWidths[index]]));
  const columnWidths = columns.map((colName) => {
    if (colWidthPreview && !colWidthPreview.first && colWidthPreview.col === colName) {
      return colWidthPreview.width;
    }
    const known = widthByName.get(colName);
    if (known !== undefined) return known;
    return tableColumnWidthForField(getField(type, colName));
  });

  const baseRowHeights = tableRowHeights(table, type);
  const heightByName = new Map(visibleRows.map((name, index) => [name, baseRowHeights[index]]));
  const rowHeightOf = (rowName: string): number => {
    if (rowHeightPreview && rowHeightPreview.row === rowName) return rowHeightPreview.height;
    return heightByName.get(rowName) ?? TABLE_ROW_H;
  };
  const rowHeights = rows.map((rowName) => rowHeightOf(rowName));

  const contentHeight = rowHeights.reduce((sum, height) => sum + height, 0);
  const bodyHeight = Math.min(TABLE_MAX_BODY_H, contentHeight);
  const size = {
    w: Math.max(1, firstColWidth + columnWidths.reduce((sum, width) => sum + width, 0)),
    h: TABLE_HEAD_H + bodyHeight,
  };

  const gridTemplateColumns = [firstColWidth, ...columnWidths]
    .map((width) => `${width}px`)
    .join(' ');

  const scrollable = contentHeight > TABLE_MAX_BODY_H && bodyHeight > 0;
  const maxScroll = Math.max(0, contentHeight - bodyHeight);
  const effectiveScrollTop = clampNumber(scrollTop, 0, maxScroll);
  const thumbHeight = scrollable
    ? clampNumber((bodyHeight * bodyHeight) / Math.max(1, contentHeight), 26, bodyHeight)
    : 0;
  const thumbRange = Math.max(1, bodyHeight - thumbHeight);
  const thumbTop = scrollable && maxScroll > 0 ? (effectiveScrollTop / maxScroll) * thumbRange : 0;

  // 列边界（含首列右边线）：第 i 条在可见列 i-1 之后；最后一条在末尾。
  const columnBoundaries: number[] = [];
  {
    let cursor = firstColWidth;
    columnBoundaries.push(cursor);
    for (const width of columnWidths) {
      cursor += width;
      columnBoundaries.push(cursor);
    }
  }

  const displayLanguage =
    doc.localization?.displayLanguage ??
    doc.localization?.languages?.[0] ??
    '';
  const elementDisplayName = (name: string): string =>
    elementLabelFor(doc, type, name, displayLanguage || undefined);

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
    suppressHeaderClickRef.current = false;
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
        suppressHeaderClickRef.current = true;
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
    const baseWidths = tableColumnWidths(table, type);
    const baseTotalWidth = baseWidths.reduce(
      (sum, width) => sum + width,
      tableFirstColWidth(table),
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
      let left = tableFirstColWidth(table);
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

  /* ── 列宽拖拽：本地预览宽度，松手提交一次 ───────────────── */

  const handleColumnResizePointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
    first: boolean,
    colName: string | null,
    startWidth: number,
  ): void => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    if (cancelDragRef.current) {
      cancelDragRef.current();
      cancelDragRef.current = null;
    }
    const minWidth = first ? TABLE_FIRST_COL_MIN_W : TABLE_COL_MIN_W;
    const maxWidth = first ? TABLE_FIRST_COL_MAX_W : TABLE_COL_MAX_W;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const scale = worldScaleOf(rootRef.current, size.w) || 1;
    let latest = Math.round(startWidth);

    const handleMove = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== pointerId) return;
      const dx = (moveEvent.clientX - startX) / (Math.abs(scale) > 1e-6 ? scale : 1);
      const next = Math.round(clampNumber(startWidth + dx, minWidth, maxWidth));
      latest = next;
      setColWidthPreview({ first, col: colName, width: next });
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
      if (!cancelled && latest !== Math.round(startWidth)) {
        if (first) {
          onChangeTable({ firstColWidth: latest });
        } else if (colName) {
          const next: Record<string, number> = { ...(table.columnWidths ?? {}) };
          next[colName] = latest;
          onChangeTable({ columnWidths: next });
        }
      }
      setColWidthPreview(null);
    };

    const handleUp = (upEvent: PointerEvent): void => finish(upEvent, false);
    const handleCancel = (cancelEvent: PointerEvent): void => finish(cancelEvent, true);

    cancelDragRef.current = cleanup;
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleCancel);
  };

  /* ── 行高拖拽：本地预览高度，松手提交一次 ───────────────── */

  const handleRowResizePointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
    rowName: string,
    startHeight: number,
  ): void => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    if (cancelDragRef.current) {
      cancelDragRef.current();
      cancelDragRef.current = null;
    }
    const pointerId = event.pointerId;
    const startY = event.clientY;
    const scale = worldScaleOf(rootRef.current, size.w) || 1;
    let latest = Math.round(startHeight);

    const handleMove = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== pointerId) return;
      const dy = (moveEvent.clientY - startY) / (Math.abs(scale) > 1e-6 ? scale : 1);
      const next = Math.round(clampNumber(startHeight + dy, TABLE_ROW_MIN_H, TABLE_ROW_MAX_H));
      latest = next;
      setRowHeightPreview({ row: rowName, height: next });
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
      if (!cancelled && latest !== Math.round(startHeight)) {
        const next: Record<string, number> = { ...(table.rowHeights ?? {}) };
        next[rowName] = latest;
        onChangeTable({ rowHeights: next });
      }
      setRowHeightPreview(null);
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
    const baseHeights = baseRows.map((name) => rowHeightOf(name));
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
      // 行高可变：按累计高度找到落点所在的行。
      let targetIndex = baseRows.length - 1;
      let top = 0;
      for (let index = 0; index < baseRows.length; index += 1) {
        const height = baseHeights[index] || TABLE_ROW_H;
        // 用行的完整高度划界（与固定行高时 floor 取整的行为一致）。
        if (contentY < top + height) {
          targetIndex = index;
          break;
        }
        top += height;
      }
      targetIndex = clampNumber(targetIndex, 0, baseRows.length - 1);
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

  /* ── 排序：按显示值排序可见行，隐藏行保持原位 ───────────── */

  const sortField = (colName: string): FieldDef | undefined => {
    const field = getField(type, colName);
    if (!field || (field.type !== 'integer' && field.type !== 'decimal')) return undefined;
    return field;
  };

  const sortVisibleRows = (
    names: string[],
    field: FieldDef,
    direction: SortDirection,
  ): string[] => {
    const decorated = names.map((name, index) => {
      const element = type.elements[name];
      const raw = element ? element.values[field.name] : undefined;
      const displayValue = displayFieldValue(field, raw, doc, displayLanguage);
      const numeric =
        typeof displayValue === 'number' && Number.isFinite(displayValue) ? displayValue : null;
      return { name, index, numeric };
    });
    decorated.sort((left, right) => {
      // 空值始终排在最后；相等值保持原顺序（稳定）。
      if (left.numeric === null && right.numeric === null) return left.index - right.index;
      if (left.numeric === null) return 1;
      if (right.numeric === null) return -1;
      const diff = left.numeric - right.numeric;
      if (diff !== 0) return direction === 'asc' ? diff : -diff;
      return left.index - right.index;
    });
    return decorated.map((entry) => entry.name);
  };

  const handleSortClick = (colName: string): void => {
    const field = sortField(colName);
    if (!field) return;
    const direction: SortDirection =
      sortState && sortState.column === colName && sortState.direction === 'asc' ? 'desc' : 'asc';
    setSortState({ column: colName, direction });
    const sorted = sortVisibleRows(rows, field, direction);
    if (!sameOrder(sorted, rows)) {
      onChangeTable({ rowOrder: mergeVisibleOrder(table.rowOrder, visibleRows, sorted) });
    }
  };

  /* ── 带圈加号浮层 ────────────────────────────────────────── */

  const openTypeSettings = (): void => {
    if (suppressHeaderClickRef.current) {
      suppressHeaderClickRef.current = false;
      return;
    }
    onOpenTypeSettings?.(table.enumType);
  };

  const openAddLine = (kind: 'col' | 'row', index: number, anchorEl: HTMLElement): void => {
    setAddLine((previous) =>
      previous && previous.kind === kind && previous.index === index && previous.anchorEl === anchorEl
        ? null
        : { kind, index, anchorEl },
    );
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

  const commitCellValue = (
    field: FieldDef,
    raw: FieldValue | undefined,
    rowName: string,
    next: FieldValue,
  ): CommitResult =>
    onChangeValue(
      table.enumType,
      rowName,
      field.name,
      wrapFieldValue(field, raw, doc, displayLanguage, next),
    );

  const renderCell = (field: FieldDef, raw: FieldValue | undefined, rowName: string) => {
    const value = displayFieldValue(field, raw, doc, displayLanguage);

    if (field.type === 'color') {
      const spec = scalarSpecOf(field);
      if (!spec || spec.type !== 'color') return { editable: false, content: null };
      const rawHex = typeof value === 'string' && value ? value : spec.default;
      const hex = normalizeColor(rawHex, spec.default);
      return {
        editable: true,
        content: (
          <ColorField
            spec={spec}
            doc={doc}
            value={hex}
            anchorId="table-color-cell"
            ariaLabel={t('{field} 颜色', { field: field.name })}
            compact
            onCommit={(next) => commitCellValue(field, raw, rowName, next)}
          />
        ),
      };
    }

    if (field.type === 'dict') {
      const dictValue =
        value && typeof value === 'object' && !Array.isArray(value)
          ? (value as Record<string, ScalarValue>)
          : {};
      return {
        editable: true,
        content: (
          <TableDictCell
            doc={doc}
            field={field}
            value={dictValue}
            language={displayLanguage || undefined}
            onChange={(next) => commitCellValue(field, raw, rowName, next)}
          />
        ),
      };
    }
    if (field.type === 'array') {
      const summary = formatFieldValue(field, value, doc, displayLanguage || undefined);
      return {
        editable: false,
        content: (
          <span className="loom-table-summary" title={summary || t('{field}（空列表）', { field: field.name })}>
            {summary || '—'}
          </span>
        ),
      };
    }
    const spec = scalarSpecOf(field);
    if (!spec) return { editable: false, content: null };
    // 三维向量是对象、多选选择是 string[]：都先按 spec 规范化再交给 TableScalarCell，
    // 不能按原始类型过滤（否则多选会被当成非法值，静默回退成默认值 / 未选择）。
    const scalar: ScalarValue =
      spec.type === 'vector3' || spec.type === 'enum'
        ? normalizeScalarValue(spec, value, doc)
        : typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean'
          ? value
          : scalarDefaultValue(spec, doc);
    return {
      editable: true,
      content: (
        <TableScalarCell
          doc={doc}
          spec={spec}
          value={scalar}
          ariaLabel={field.name}
          language={displayLanguage || undefined}
          onCommit={(next) => commitCellValue(field, raw, rowName, next)}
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
            title={t('{type} · {cols} 列 / {rows} 行 · 拖动移动表格', {
              type: type.name,
              cols: columns.length,
              rows: rows.length,
            })}
            onPointerDown={handleHeaderPointerDown}
          >
            <span
              className="loom-table-type-bar"
              aria-hidden="true"
              data-testid="table-type-settings"
              title={t('打开「{type}」类型设置', { type: type.name })}
              onClick={(event) => {
                // Shift+点击是表格多选手势，不应抢去打开类型设置。
                if (event.shiftKey) return;
                event.stopPropagation();
                openTypeSettings();
              }}
            />
            <span
              className="loom-table-type-name"
              title={t('打开「{type}」类型设置', { type: type.name })}
            >
              {/* 只有文字本身（而不是整条标题角）响应点击：标题角其余区域保持拖动 / 选中 */}
              <span
                className="loom-table-type-name-text"
                data-testid="table-type-name"
                role="button"
                tabIndex={0}
                onClick={(event) => {
                  if (event.shiftKey) return;
                  event.stopPropagation();
                  openTypeSettings();
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    event.stopPropagation();
                    onOpenTypeSettings?.(table.enumType);
                  }
                }}
              >
                {type.name}
              </span>
            </span>
            <button
              type="button"
              className="loom-table-action-btn"
              data-testid="table-settings-btn"
              aria-label={t('表格行列设置')}
              title={t('显示 / 隐藏行列与排序')}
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
              className="loom-table-action-btn is-danger"
              data-testid="table-delete-btn"
              aria-label={t('删除表格')}
              title={t('删除表格（Delete）')}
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

          {columns.map((colName) => {
            const field = getField(type, colName);
            const numeric = field?.type === 'integer' || field?.type === 'decimal';
            const activeSort = sortState && sortState.column === colName ? sortState.direction : null;
            return (
              <div
                key={colName}
                className={`loom-table-head-cell${dragColumn === colName ? ' is-dragging' : ''}`}
                data-testid="table-col-header"
                data-col={colName}
                title={t('{name} · 拖动调整列顺序 · 拖动右边界调整列宽', { name: colName })}
                onPointerDown={(event) => handleColumnPointerDown(event, colName)}
              >
                <span className="loom-table-col-name">{colName}</span>
                <div className="loom-table-head-actions">
                  {numeric ? (
                    <button
                      type="button"
                      className={`loom-table-icon-btn loom-table-sort-btn${
                        activeSort ? ' is-active' : ''
                      }`}
                      data-testid="table-sort-btn"
                      data-col={colName}
                      data-sort-direction={activeSort ?? 'none'}
                      aria-label={t('按 {name} 排序', { name: colName })}
                      title={
                        activeSort === 'asc'
                          ? t('正序 · 再次点击切换倒序')
                          : activeSort === 'desc'
                            ? t('倒序 · 再次点击切换正序')
                            : t('按数值正序排序')
                      }
                      onPointerDown={stopEvent}
                      onClick={(event) => {
                        event.stopPropagation();
                        handleSortClick(colName);
                      }}
                    >
                      <Icon name={activeSort === 'desc' ? 'sortDesc' : 'sortAsc'} size={12} />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="loom-table-icon-btn"
                    data-testid="table-col-settings"
                    data-col={colName}
                    aria-label={t('打开字段 {name} 的设置', { name: colName })}
                    title={t('字段设置：{name}', { name: colName })}
                    onPointerDown={stopEvent}
                    onClick={(event) => {
                      event.stopPropagation();
                      onOpenFieldSettings?.(table.enumType, colName);
                    }}
                  >
                    <Icon name="sliders" size={12} />
                  </button>
                  <button
                    type="button"
                    className="loom-table-eye"
                    data-testid="table-col-hide"
                    data-col={colName}
                    aria-label={t('隐藏列 {name}', { name: colName })}
                    title={t('隐藏列 {name}', { name: colName })}
                    onPointerDown={stopEvent}
                    onClick={(event) => {
                      event.stopPropagation();
                      hideColumn(colName);
                    }}
                  >
                    <Icon name="eye" size={12} />
                  </button>
                </div>
              </div>
            );
          })}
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
            {rows.map((rowName, rowIndex) => {
              const element = type.elements[rowName];
              if (!element) return null;
              const rowHeight = rowHeights[rowIndex] ?? TABLE_ROW_H;
              return (
                <div
                  key={rowName}
                  className={`loom-table-row${dragRow === rowName ? ' is-dragging' : ''}`}
                  data-testid="table-row"
                  data-row={rowName}
                  style={{ gridTemplateColumns, height: rowHeight }}
                >
                  <div
                    className="loom-table-row-head"
                    data-testid="table-row-head"
                    data-row={rowName}
                    role="button"
                    tabIndex={0}
                    title={t('{name} · 点击定位卡片，拖动调整行顺序', {
                      name: elementDisplayName(rowName),
                    })}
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
                    <span className="loom-table-row-name">{elementDisplayName(rowName)}</span>
                    <button
                      type="button"
                      className="loom-table-eye"
                      data-testid="table-row-hide"
                      data-row={rowName}
                      aria-label={t('隐藏行 {name}', { name: elementDisplayName(rowName) })}
                      title={t('隐藏行 {name}', { name: elementDisplayName(rowName) })}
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
                        }${field.type === 'color' ? ' is-color' : ''}`}
                        data-testid="table-cell"
                        data-row={rowName}
                        data-col={field.name}
                        data-field-type={field.type}
                      >
                        {rendered.content}
                      </div>
                    );
                  })}

                  {/* 行边界：hover 显示 cursor: row-resize，底部左端显示带圈加号 */}
                  <div
                    className={`loom-table-row-resize${
                      rowIndex === rows.length - 1 ? ' is-last' : ''
                    }`}
                    data-testid="table-row-resize"
                    data-row={rowName}
                    data-index={rowIndex + 1}
                    onPointerDown={(event) =>
                      handleRowResizePointerDown(event, rowName, rowHeight)
                    }
                  >
                    <button
                      type="button"
                      className="loom-table-add-btn"
                      data-testid="table-add-row"
                      data-index={rowIndex + 1}
                      aria-label={t('在此处添加行')}
                      title={t('添加行 / 显示隐藏元素')}
                      onPointerDown={stopEvent}
                      onClick={(event) => {
                        event.stopPropagation();
                        openAddLine('row', rowIndex + 1, event.currentTarget);
                      }}
                    >
                      <Icon name="plus" size={10} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}

        {/* 表头下边界（第 0 条横线）：添加行 / 显示隐藏元素 */}
        <div
          className="loom-table-row-add-line"
          style={{ top: rows.length === 0 ? TABLE_HEAD_H - 8 : TABLE_HEAD_H - 4 }}
          data-testid="table-row-add-line"
        >
          <button
            type="button"
            className="loom-table-add-btn"
            data-testid="table-add-row"
            data-index={0}
            aria-label={t('在顶部添加行')}
            title={t('添加行 / 显示隐藏元素')}
            onPointerDown={stopEvent}
            onClick={(event) => {
              event.stopPropagation();
              openAddLine('row', 0, event.currentTarget);
            }}
          >
            <Icon name="plus" size={10} />
          </button>
        </div>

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

        {/* 列边界覆盖层：6px 命中区 + 顶部带圈加号（hover 显示） */}
        <div className="loom-table-col-lines" aria-hidden="false">
          {columnBoundaries.map((boundaryLeft, boundaryIndex) => {
            const targetFirst = boundaryIndex === 0;
            const targetCol = targetFirst ? null : columns[boundaryIndex - 1];
            const targetWidth = targetFirst
              ? firstColWidth
              : columnWidths[boundaryIndex - 1] ?? TABLE_COL_MIN_W;
            return (
              <div
                key={`boundary-${boundaryIndex}`}
                className={`loom-table-col-line${
                  boundaryIndex === columnBoundaries.length - 1 ? ' is-last' : ''
                }`}
                data-testid="table-col-resize"
                data-index={boundaryIndex}
                data-col={targetCol ?? ''}
                style={{ left: boundaryLeft }}
                title={targetCol ? t('拖动调整「{col}」列宽', { col: targetCol }) : t('拖动调整首列宽度')}
                onPointerDown={(event) =>
                  handleColumnResizePointerDown(event, targetFirst, targetCol, targetWidth)
                }
              >
                <button
                  type="button"
                  className="loom-table-add-btn"
                  data-testid="table-add-col"
                  data-index={boundaryIndex}
                  aria-label={t('在此处添加列')}
                  title={t('添加列 / 显示隐藏字段')}
                  onPointerDown={stopEvent}
                  onClick={(event) => {
                    event.stopPropagation();
                    openAddLine('col', boundaryIndex, event.currentTarget);
                  }}
                >
                  <Icon name="plus" size={10} />
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {settingsAnchor ? (
        <TableSettingsPopover
          doc={doc}
          type={type}
          table={table}
          anchorEl={settingsAnchor}
          onClose={() => setSettingsAnchor(null)}
          onChangeTable={onChangeTable}
        />
      ) : null}

      {addLine ? (
        <TableAddPopover
          doc={doc}
          type={type}
          table={table}
          kind={addLine.kind}
          index={addLine.index}
          columns={visibleColumns}
          rows={visibleRows}
          anchorEl={addLine.anchorEl}
          onClose={() => setAddLine(null)}
          onChangeTable={onChangeTable}
          onOpenFieldSettings={onOpenFieldSettings}
          onCreateTableRow={onCreateTableRow}
        />
      ) : null}
    </>
  );
}

/* ── 表格线「+」浮层 ───────────────────────────────────────── */

interface TableAddPopoverProps {
  doc: LoomDoc;
  type: EnumType;
  table: TableState;
  kind: 'col' | 'row';
  index: number;
  columns: string[];
  rows: string[];
  anchorEl: HTMLElement;
  onClose(): void;
  onChangeTable(patch: TablePatch): void;
  onOpenFieldSettings?(typeName: string, fieldName?: string): void;
  onCreateTableRow?(insertIndex: number): void;
}

interface AddPopoverLayout {
  left: number;
  top: number;
  width: number;
}

const ADD_POPOVER_WIDTH = 224;
const VIEWPORT_MARGIN = 8;

function computeAddLayout(anchor: HTMLElement): AddPopoverLayout {
  const rect = anchor.getBoundingClientRect();
  const width = Math.min(ADD_POPOVER_WIDTH, Math.max(160, window.innerWidth - VIEWPORT_MARGIN * 2));
  const left = Math.min(
    Math.max(VIEWPORT_MARGIN, rect.left),
    Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN),
  );
  const estimated = 280;
  let top = rect.bottom + 6;
  if (top + estimated > window.innerHeight - VIEWPORT_MARGIN) {
    const above = rect.top - 6 - estimated;
    top = above >= VIEWPORT_MARGIN ? above : Math.max(VIEWPORT_MARGIN, window.innerHeight - estimated - VIEWPORT_MARGIN);
  }
  return { left, top, width };
}

function TableAddPopover({
  doc,
  type,
  table,
  kind,
  index,
  columns,
  rows,
  anchorEl,
  onClose,
  onChangeTable,
  onOpenFieldSettings,
  onCreateTableRow,
}: TableAddPopoverProps) {
  const t = useT();
  const popoverRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef(anchorEl);
  anchorRef.current = anchorEl;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [layout, setLayout] = useState<AddPopoverLayout>(() => computeAddLayout(anchorEl));

  useEffect(() => {
    popoverRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const updateLayout = (): void => setLayout(computeAddLayout(anchorRef.current));
    updateLayout();
    window.addEventListener('resize', updateLayout);
    return () => window.removeEventListener('resize', updateLayout);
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

  const visibleSet = new Set(kind === 'col' ? columns : rows);
  const candidates =
    kind === 'col'
      ? type.fields.map((field) => field.name).filter((name) => !visibleSet.has(name))
      : orderedElementNames(type).filter((name) => !visibleSet.has(name));
  const hiddenSet = new Set<string>();
  for (const name of candidates) {
    if (!hiddenSet.has(name)) hiddenSet.add(name);
  }
  const hiddenNames = [...hiddenSet];

  const unhideColumn = (name: string): void => {
    const fieldNames = type.fields.map((field) => field.name);
    const fullOrder = normalizeOrder(table.columnOrder, fieldNames);
    const without = fullOrder.filter((item) => item !== name);
    const target = columns[index];
    let insertAt = without.length;
    if (target) {
      const at = without.indexOf(target);
      if (at >= 0) insertAt = at;
    }
    const nextOrder = [...without.slice(0, insertAt), name, ...without.slice(insertAt)];
    onClose();
    onChangeTable({
      columnOrder: nextOrder,
      hiddenColumns: table.hiddenColumns.filter((item) => item !== name),
    });
  };

  const unhideRow = (name: string): void => {
    const elementNames = orderedElementNames(type);
    const fullOrder = normalizeOrder(table.rowOrder, elementNames);
    const without = fullOrder.filter((item) => item !== name);
    const target = rows[index];
    let insertAt = without.length;
    if (target) {
      const at = without.indexOf(target);
      if (at >= 0) insertAt = at;
    }
    const nextOrder = [...without.slice(0, insertAt), name, ...without.slice(insertAt)];
    onClose();
    onChangeTable({
      rowOrder: nextOrder,
      hiddenRows: table.hiddenRows.filter((item) => item !== name),
    });
  };

  const isCol = kind === 'col';

  return createPortal(
    <div
      ref={popoverRef}
      className="loom-table-popover loom-table-add-popover"
      data-testid="table-add-popover"
      data-kind={kind}
      data-index={index}
      tabIndex={-1}
      style={{ left: layout.left, top: layout.top, width: layout.width }}
      onPointerDown={stopEvent}
      onMouseDown={stopEvent}
      onClick={stopEvent}
      onDoubleClick={stopEvent}
      onContextMenu={stopEvent}
      onWheel={stopEvent}
    >
      <div className="loom-table-add-head">
        <span className="loom-table-pop-title">{isCol ? t('隐藏的列') : t('隐藏的元素')}</span>
        <span className="loom-table-pop-sub">
          {isCol
            ? t('{count} 个字段', { count: hiddenNames.length })
            : t('{count} 个元素', { count: hiddenNames.length })}
        </span>
      </div>
      <div className="loom-table-add-list">
        {hiddenNames.length === 0 ? (
          <div className="loom-table-settings-empty">{isCol ? t('没有隐藏的列') : t('没有隐藏的元素')}</div>
        ) : (
          hiddenNames.map((name) => (
            <button
              key={name}
              type="button"
              className="loom-table-add-item"
              data-testid={isCol ? 'table-add-col-item' : 'table-add-row-item'}
              data-value={name}
              title={
                isCol
                  ? t('显示列「{name}」', { name })
                  : t('显示元素「{name}」', {
                      name: elementLabelFor(doc, type, name, doc.localization?.displayLanguage),
                    })
              }
              onClick={() => {
                if (isCol) unhideColumn(name);
                else unhideRow(name);
              }}
            >
              <Icon name={isCol ? 'table' : 'box'} size={12} />
              <span className="loom-table-add-item-text">
                {isCol
                  ? name
                  : elementLabelFor(doc, type, name, doc.localization?.displayLanguage)}
              </span>
            </button>
          ))
        )}
      </div>
      <div className="loom-table-add-foot">
        <button
          type="button"
          className="loom-table-pop-add"
          data-testid={isCol ? 'table-add-new-field' : 'table-add-new-row'}
          onClick={() => {
            onClose();
            if (isCol) onOpenFieldSettings?.(table.enumType);
            else onCreateTableRow?.(Math.min(index, rows.length));
          }}
        >
          <Icon name="plus" size={12} />
          {isCol ? t('新建字段') : t('新增元素')}
        </button>
      </div>
    </div>,
    document.body,
  );
}
