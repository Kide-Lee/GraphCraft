import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { SheetMeta } from '../types';
import { useLiftReorder } from '../useLiftReorder';
import { Icon } from '../Icon';
import { useT } from '../i18n';

interface SheetTabsProps {
  sheets: SheetMeta[];
  activeSheetId: string;
  onSwitch: (id: string) => void;
  onAdd: () => void;
  onRename: (id: string, name: string) => void;
  onRemove: (id: string) => void;
  onReorder: (orderedIds: string[]) => void;
}

/**
 * 多标签页（类似 Excel 的 Sheet）：所有页共用同一份文档，
 * 每页保存自己的卡片位置、显隐关系、表格与视野。
 */
export function SheetTabs({
  sheets,
  activeSheetId,
  onSwitch,
  onAdd,
  onRename,
  onRemove,
  onReorder,
}: SheetTabsProps) {
  const t = useT();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [overflowing, setOverflowing] = useState(false);
  const cancelBlurRef = useRef(false);
  const shellRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);

  const sheetIds = sheets.map((sheet) => sheet.id);
  const {
    drag,
    displayIds: orderedSheetIds,
    startDrag,
    shouldSuppressClick,
  } = useLiftReorder({
    ids: sheetIds,
    axis: 'x',
    containerRef: scrollerRef,
    itemSelector: '.sheet-tab',
    dataAttribute: 'data-sheet-id',
    ignoreSelector: '.sheet-tab-close, .sheet-tab-input',
    onCommit: onReorder,
  });
  const sheetsById = new Map(sheets.map((sheet) => [sheet.id, sheet]));
  const orderedSheets = orderedSheetIds
    .map((id) => sheetsById.get(id))
    .filter((sheet): sheet is SheetMeta => Boolean(sheet));

  const beginRename = (sheet: SheetMeta): void => {
    cancelBlurRef.current = false;
    setDraftName(sheet.name);
    setEditingId(sheet.id);
  };

  const finishRename = (sheet: SheetMeta): void => {
    if (cancelBlurRef.current) {
      cancelBlurRef.current = false;
      return;
    }
    const next = draftName.trim().slice(0, 40);
    setEditingId(null);
    if (next && next !== sheet.name) onRename(sheet.id, next);
  };

  // 标签组排满时才把新建按钮移到容器外；排得下时它跟在最后一个标签后面。
  useLayoutEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    let frame = 0;
    const measure = () => {
      const scroller = scrollerRef.current;
      if (!scroller) return;
      const tabs = Array.from(scroller.querySelectorAll<HTMLElement>('.sheet-tab'));
      const gap = Number.parseFloat(window.getComputedStyle(scroller).columnGap) || 0;
      const tabsWidth = tabs.reduce(
        (sum, tab) => sum + tab.getBoundingClientRect().width,
        0,
      );
      const add = shell.querySelector<HTMLElement>('.sheet-tab-add');
      const addWidth = add?.getBoundingClientRect().width ?? 34;
      const required =
        tabsWidth +
        gap * Math.max(0, tabs.length - 1) +
        addWidth +
        (tabs.length > 0 ? gap : 0);
      const next = required > shell.clientWidth + 0.5;
      setOverflowing((current) => (current === next ? current : next));
    };
    const schedule = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    measure();
    const observer = new ResizeObserver(schedule);
    observer.observe(shell);
    if (scrollerRef.current) observer.observe(scrollerRef.current);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [sheets, activeSheetId]);

  // 标签排满后，滚轮在任意标签上都能横向移动列表；未溢出时不拦截滚轮。
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const onWheel = (event: WheelEvent) => {
      const maxScroll = scroller.scrollWidth - scroller.clientWidth;
      if (maxScroll <= 1) return;
      const raw = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (raw === 0) return;
      const unit =
        event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scroller.clientWidth : 1;
      const before = scroller.scrollLeft;
      scroller.scrollLeft = Math.max(0, Math.min(maxScroll, before + raw * unit));
      if (scroller.scrollLeft !== before) event.preventDefault();
    };
    scroller.addEventListener('wheel', onWheel, { passive: false });
    return () => scroller.removeEventListener('wheel', onWheel);
  }, []);

  // 新建 / 切换标签或窗口尺寸变化后，把当前标签滚入可视区域（只移动标签组，不影响画布）。
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const scrollActiveIntoView = () => {
      const active = scroller.querySelector<HTMLElement>('.sheet-tab.is-active');
      if (!active) return;
      const viewport = scroller.getBoundingClientRect();
      const tab = active.getBoundingClientRect();
      if (tab.left < viewport.left) {
        scroller.scrollLeft -= viewport.left - tab.left + 6;
      } else if (tab.right > viewport.right) {
        scroller.scrollLeft += tab.right - viewport.right + 6;
      }
    };
    scrollActiveIntoView();
    const observer = new ResizeObserver(scrollActiveIntoView);
    observer.observe(scroller);
    window.addEventListener('resize', scrollActiveIntoView);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', scrollActiveIntoView);
    };
  }, [activeSheetId, sheets.length, overflowing]);

  const addButton = (
    <button
      type="button"
      className="sheet-tab-add"
      onClick={onAdd}
      aria-label={t('新建标签页')}
      title={t('新建标签页')}
    >
      <Icon name="plus" size={14} />
    </button>
  );

  return (
    <div
      className={`sheet-tabs-shell ${overflowing ? 'is-overflowing' : ''}`}
      data-sheet-tabs-overflow={overflowing ? 'true' : 'false'}
      ref={shellRef}
    >
      <div className="sheet-tabs" role="tablist" aria-label={t('画布页')} ref={scrollerRef}>
        {orderedSheets.map((sheet) => {
          const active = sheet.id === activeSheetId;
          const lifted = drag?.id === sheet.id;
          return (
            <div
              key={sheet.id}
              className={`sheet-tab ${active ? 'is-active' : ''} ${lifted ? 'is-dragging' : ''}`}
              data-sheet-id={sheet.id}
              data-dragging={lifted ? 'true' : undefined}
              onPointerDown={(event) => {
                if (editingId === sheet.id || drag?.id === sheet.id) return;
                startDrag(sheet.id, event);
              }}
            >
              {editingId === sheet.id ? (
                <input
                  className="sheet-tab-input"
                  value={draftName}
                  autoFocus
                  onChange={(event) => setDraftName(event.target.value)}
                  onBlur={() => finishRename(sheet)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      event.currentTarget.blur();
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      cancelBlurRef.current = true;
                      setEditingId(null);
                    }
                  }}
                  onFocus={(event) => event.currentTarget.select()}
                  aria-label={t('标签页名称')}
                  maxLength={40}
                />
              ) : (
                <button
                  type="button"
                  role="tab"
                  className="sheet-tab-main"
                  aria-selected={active}
                  onClick={() => {
                    if (shouldSuppressClick()) return;
                    onSwitch(sheet.id);
                  }}
                  onDoubleClick={() => beginRename(sheet)}
                  title={t('{name} · 双击重命名', { name: sheet.name })}
                >
                  {sheet.name}
                </button>
              )}
              {sheets.length > 1 && (
                <button
                  type="button"
                  className="sheet-tab-close"
                  onClick={() => onRemove(sheet.id)}
                  aria-label={t('关闭标签页「{name}」', { name: sheet.name })}
                  title={t('关闭这一页')}
                >
                  <Icon name="close" size={11} />
                </button>
              )}
            </div>
          );
        })}
        {!overflowing && addButton}
      </div>
      {overflowing && addButton}
      {drag &&
        (() => {
          const sheet = sheetsById.get(drag.id);
          if (!sheet) return null;
          return createPortal(
            <div
              className="sheet-tab-ghost"
              style={{
                left: drag.point.x - drag.grab.x,
                top: drag.point.y - drag.grab.y,
                width: drag.size.width,
                height: drag.size.height,
              }}
              aria-hidden="true"
            >
              <Icon name="book" size={13} />
              <span>{sheet.name}</span>
            </div>,
            document.body,
          );
        })()}
    </div>
  );
}
