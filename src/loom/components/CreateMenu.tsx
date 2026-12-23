import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { isTypeVisibleOnSheet, type LoomDoc, type Point, type SheetMeta } from '../types';
import { typeColor } from '../schema';
import { useT } from '../i18n';

export interface CreateMenuProps {
  doc: LoomDoc;
  /** 当前标签页：卡片创建选项只列出本页显示的类型；表格仍可新建全部类型。 */
  sheet: SheetMeta;
  /** 右键时的屏幕（client）坐标；菜单 position: fixed 定位在这里，自动夹在窗口内。 */
  screen: Point;
  onPickCard(typeName: string): void;
  onPickTable(typeName: string): void;
  onClose(): void;
}

const EDGE_MARGIN = 8;

/**
 * 右键画布空白处弹出的创建菜单：
 * - 上半部分只列出当前页显示的类型（新建卡片）；
 * - 下半部分列出全部枚举类型（新建表格，含当前页隐藏的类型）。
 */
export function CreateMenu({ doc, sheet, screen, onPickCard, onPickTable, onClose }: CreateMenuProps) {
  const t = useT();
  const rootRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [pos, setPos] = useState<Point>({ x: screen.x, y: screen.y });

  const clampInto = (x: number, y: number, width: number, height: number): Point => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const maxX = Math.max(EDGE_MARGIN, vw - width - EDGE_MARGIN);
    const maxY = Math.max(EDGE_MARGIN, vh - height - EDGE_MARGIN);
    return {
      x: Math.min(Math.max(EDGE_MARGIN, x), maxX),
      y: Math.min(Math.max(EDGE_MARGIN, y), maxY),
    };
  };

  // 量出真实尺寸后再夹进视口，保证靠近右下角打开时也完整可见。
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const next = clampInto(screen.x, screen.y, rect.width, rect.height);
    setPos((prev) => (prev.x === next.x && prev.y === next.y ? prev : next));
  }, [screen.x, screen.y, doc]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const el = rootRef.current;
      if (!el) return;
      if (event.target instanceof Node && el.contains(event.target)) return;
      onCloseRef.current();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      onCloseRef.current();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, []);

  const cardTypes = doc.types.filter((type) => isTypeVisibleOnSheet(sheet, type.name));

  return createPortal(
    <div
      ref={rootRef}
      className="loom-menu loom-create-menu"
      style={{ left: pos.x, top: pos.y }}
      data-testid="create-menu"
      data-loom-floating="create-menu"
      role="menu"
      aria-label={t('新建卡片或表格')}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <div className="loom-menu-section">
        <div className="loom-menu-caption">{t('新建卡片')}</div>
        {cardTypes.length === 0 ? (
          <div className="loom-menu-empty">{t('当前页没有显示的选择类型')}</div>
        ) : (
          cardTypes.map((type) => (
            <button
              key={type.name}
              type="button"
              className="loom-menu-item"
              data-testid="create-card-option"
              data-create-type={type.name}
              role="menuitem"
              title={t('新建「{type}」卡片', { type: type.name })}
              onClick={() => onPickCard(type.name)}
            >
              <span
                className="loom-menu-dot"
                style={{ background: typeColor(type.name, type.builtin) }}
                aria-hidden="true"
              />
              <span className="loom-menu-label">{type.name}</span>
            </button>
          ))
        )}
      </div>

      <div className="loom-menu-sep" aria-hidden="true" />

      <div className="loom-menu-section">
        <div className="loom-menu-caption">{t('新建表格')}</div>
        {doc.types.map((type) => {
          const visibleOnSheet = isTypeVisibleOnSheet(sheet, type.name);
          return (
            <button
              key={type.name}
              type="button"
              className="loom-menu-item"
              data-testid="create-table-option"
              data-create-type={type.name}
              role="menuitem"
              title={t('新建「{type}」表格', { type: type.name })}
              onClick={() => onPickTable(type.name)}
            >
              <span
                className="loom-menu-dot"
                style={{ background: typeColor(type.name, type.builtin) }}
                aria-hidden="true"
              />
              <span className="loom-menu-label">{type.name}</span>
              {!visibleOnSheet && <span className="loom-menu-hint">{t('当前页隐藏')}</span>}
            </button>
          );
        })}
      </div>
    </div>,
    document.body,
  );
}
