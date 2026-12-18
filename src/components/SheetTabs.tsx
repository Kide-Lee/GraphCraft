import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Sheet } from '../types';
import { Icon } from './Icon';

interface SheetTabsProps {
  sheets: Sheet[];
  activeSheetId: string;
  onSwitch: (id: string) => void;
  onAdd: () => void;
  onRename: (id: string, name: string) => void;
  onRemove: (id: string) => void;
}

/**
 * 多标签页（类似 Excel 的 Sheet）：每页保存一份配方网与视野，
 * 切换页时卡片位置、显隐关系和分组都按页隔离。
 */
export function SheetTabs({ sheets, activeSheetId, onSwitch, onAdd, onRename, onRemove }: SheetTabsProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [overflowing, setOverflowing] = useState(false);
  const shellRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);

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

  // 新建或切换标签后，把它滚入可视区域（只移动标签组，不影响画布）。
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const active = scroller.querySelector<HTMLElement>('.sheet-tab.is-active');
    if (!active) return;
    const viewport = scroller.getBoundingClientRect();
    const tab = active.getBoundingClientRect();
    if (tab.left < viewport.left) {
      scroller.scrollLeft -= viewport.left - tab.left + 6;
    } else if (tab.right > viewport.right) {
      scroller.scrollLeft += tab.right - viewport.right + 6;
    }
  }, [activeSheetId, sheets.length, overflowing]);

  const addButton = (
    <button type="button" className="sheet-tab-add" onClick={onAdd} aria-label="新建标签页" title="新建标签页">
      <Icon name="plus" size={14} />
    </button>
  );

  return (
    <div
      className={`sheet-tabs-shell ${overflowing ? 'is-overflowing' : ''}`}
      data-sheet-tabs-overflow={overflowing ? 'true' : 'false'}
      ref={shellRef}
    >
      <div className="sheet-tabs" role="tablist" aria-label="配方页" ref={scrollerRef}>
        {sheets.map((sheet) => {
          const active = sheet.id === activeSheetId;
          return (
            <div
              key={sheet.id}
              className={`sheet-tab ${active ? 'is-active' : ''}`}
              data-sheet-id={sheet.id}
            >
              {editingId === sheet.id ? (
                <input
                  className="sheet-tab-input"
                  value={sheet.name}
                  autoFocus
                  onChange={(event) => onRename(sheet.id, event.target.value)}
                  onBlur={() => setEditingId(null)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === 'Escape') setEditingId(null);
                  }}
                  aria-label="标签页名称"
                  maxLength={40}
                />
              ) : (
                <button
                  type="button"
                  role="tab"
                  className="sheet-tab-main"
                  aria-selected={active}
                  onClick={() => onSwitch(sheet.id)}
                  onDoubleClick={() => setEditingId(sheet.id)}
                  title={`${sheet.name} · 双击重命名`}
                >
                  {sheet.name}
                </button>
              )}
              {sheets.length > 1 && (
                <button
                  type="button"
                  className="sheet-tab-close"
                  onClick={() => onRemove(sheet.id)}
                  aria-label={`关闭标签页「${sheet.name}」`}
                  title="关闭这一页"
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
    </div>
  );
}
