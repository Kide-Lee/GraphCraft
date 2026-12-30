import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  isTypeVisibleOnSheet,
  type LoomDoc,
  type Point,
  type ShapeKind,
  type SheetMeta,
} from '../types';
import { SHAPE_KINDS } from '../geometry';
import { typeColor } from '../schema';
import { useT } from '../i18n';
import { ShapeGlyph, SHAPE_KIND_NAMES } from './ShapeView';

export interface CreateMenuProps {
  doc: LoomDoc;
  /** 当前标签页：卡片创建选项只列出本页显示的类型；表格仍可新建全部类型。 */
  sheet: SheetMeta;
  /** 右键时的屏幕（client）坐标；菜单 position: fixed 定位在这里，自动夹在窗口内。 */
  screen: Point;
  onPickCard(typeName: string): void;
  onPickTable(typeName: string): void;
  onPickShape(kind: ShapeKind): void;
  onPickTextBox(): void;
  onPickContainer(): void;
  onClose(): void;
}

type SubKey = 'card' | 'table' | 'shape';
type OpenOrigin = 'hover' | 'click' | 'keyboard';

const EDGE_MARGIN = 8;
const SUBMENU_GAP = 4;
const HOVER_CLOSE_DELAY = 160;
const SUBMENU_ID = 'loom-create-submenu';

/**
 * 右键画布空白处弹出的创建菜单（二级结构）：
 * - 「插入卡片 / 插入表格 / 插入形状」一级项悬停、点击或键盘展开右侧二级；
 * - 「插入文本框 / 插入容器」直接点击插入；
 * - 一级菜单只按自身尺寸夹进视口，二级独立 fixed 定位，右侧放不下时翻到左侧。
 */
export function CreateMenu({
  doc,
  sheet,
  screen,
  onPickCard,
  onPickTable,
  onPickShape,
  onPickTextBox,
  onPickContainer,
  onClose,
}: CreateMenuProps) {
  const t = useT();
  const rootRef = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Record<SubKey, HTMLButtonElement | null>>({
    card: null,
    table: null,
    shape: null,
  });
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [pos, setPos] = useState<Point>({ x: screen.x, y: screen.y });
  const [openSub, setOpenSub] = useState<SubKey | null>(null);
  const [subPos, setSubPos] = useState<Point | null>(null);
  const openOriginRef = useRef<OpenOrigin>('hover');
  const hoverTimerRef = useRef<number | null>(null);
  const pendingFocusRef = useRef<SubKey | null>(null);

  const cardTypes = doc.types.filter((type) => isTypeVisibleOnSheet(sheet, type.name));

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

  // 量出一级菜单真实尺寸后再夹进视口（只量 root，二级是独立 fixed 浮层，不会把一级算歪）。
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const next = clampInto(screen.x, screen.y, rect.width, rect.height);
    setPos((prev) => (prev.x === next.x && prev.y === next.y ? prev : next));
  }, [screen.x, screen.y, doc]);

  // 二级菜单定位：优先贴一级项右侧垂直对齐，放不下翻到左侧，再夹进视口。
  useLayoutEffect(() => {
    if (!openSub) {
      setSubPos(null);
      return;
    }
    const item = itemRefs.current[openSub];
    const sub = subRef.current;
    if (!item || !sub) return;
    const itemRect = item.getBoundingClientRect();
    const subRect = sub.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let x = itemRect.right + SUBMENU_GAP;
    if (x + subRect.width > vw - EDGE_MARGIN) x = itemRect.left - SUBMENU_GAP - subRect.width;
    const maxX = Math.max(EDGE_MARGIN, vw - subRect.width - EDGE_MARGIN);
    const maxY = Math.max(EDGE_MARGIN, vh - subRect.height - EDGE_MARGIN);
    const next: Point = {
      x: Math.min(Math.max(EDGE_MARGIN, x), maxX),
      y: Math.min(Math.max(EDGE_MARGIN, itemRect.top), maxY),
    };
    setSubPos((prev) => (prev && prev.x === next.x && prev.y === next.y ? prev : next));
    if (pendingFocusRef.current === openSub) {
      pendingFocusRef.current = null;
      sub.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    }
  }, [openSub, pos.x, pos.y, cardTypes.length, doc.types.length]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const inside =
        event.target instanceof Node &&
        ((rootRef.current?.contains(event.target) ?? false) ||
          (subRef.current?.contains(event.target) ?? false));
      if (inside) return;
      onCloseRef.current();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        onCloseRef.current();
        return;
      }
      // Tab：关闭菜单但不拦截默认行为，让焦点自然移到下一个可聚焦元素。
      if (event.key === 'Tab') onCloseRef.current();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, []);

  // 打开时把焦点放到第一个一级项，键盘用户可以直接操作。
  useEffect(() => {
    rootRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, []);

  useEffect(
    () => () => {
      if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
    },
    [],
  );

  const cancelHoverClose = () => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  };

  const scheduleHoverClose = () => {
    cancelHoverClose();
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null;
      setOpenSub(null);
    }, HOVER_CLOSE_DELAY);
  };

  const handleRootPointerLeave = (event: ReactPointerEvent<HTMLDivElement>) => {
    const related = event.relatedTarget;
    if (related instanceof Node && subRef.current?.contains(related)) return;
    scheduleHoverClose();
  };

  const handleSubPointerLeave = (event: ReactPointerEvent<HTMLDivElement>) => {
    const related = event.relatedTarget;
    if (related instanceof Node && rootRef.current?.contains(related)) return;
    scheduleHoverClose();
  };

  const openSubmenu = (key: SubKey, origin: OpenOrigin) => {
    cancelHoverClose();
    openOriginRef.current = origin;
    setOpenSub(key);
  };

  const handleHoverItem = (key: SubKey) => {
    cancelHoverClose();
    if (openSub === key) return;
    openSubmenu(key, 'hover');
  };

  const handleClickItem = (key: SubKey) => {
    // 悬停已经展开时，第一次点击保持展开；再次点击才收起，避免鼠标用户误关。
    if (openSub === key && openOriginRef.current === 'click') {
      setOpenSub(null);
      return;
    }
    openSubmenu(key, 'click');
  };

  const focusFirstSubItem = (key: SubKey) => {
    pendingFocusRef.current = key;
    const sub = subRef.current;
    if (sub && openSub === key) {
      const first = sub.querySelector<HTMLElement>('[role="menuitem"]');
      if (first) {
        pendingFocusRef.current = null;
        first.focus();
      }
    }
  };

  const moveFocus = (container: HTMLElement, current: HTMLElement, direction: 1 | -1) => {
    const items = Array.from(container.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    if (!items.length) return;
    const index = items.indexOf(current);
    const next = items[(index + direction + items.length) % items.length];
    next?.focus();
  };

  const handleRootKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    const item = target?.closest<HTMLElement>('[role="menuitem"]') ?? null;
    const root = rootRef.current;
    if (!item || !root || !root.contains(item)) return;
    const key = item.dataset.submenu as SubKey | undefined;
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveFocus(root, item, -1);
      return;
    }
    if (!key) return; // 直接项：Enter/Space 交给按钮原生 click
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      event.preventDefault();
      cancelHoverClose();
      openOriginRef.current = 'keyboard';
      setOpenSub(key);
      focusFirstSubItem(key);
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      cancelHoverClose();
      openOriginRef.current = 'keyboard';
      setOpenSub(key);
      focusFirstSubItem(key);
      return;
    }
    if (event.key === 'ArrowLeft' && openSub) {
      event.preventDefault();
      setOpenSub(null);
    }
  };

  const handleSubKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    const item = target?.closest<HTMLElement>('[role="menuitem"]') ?? null;
    const sub = subRef.current;
    if (!item || !sub || !sub.contains(item)) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      moveFocus(sub, item, event.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      event.stopPropagation();
      const parent = openSub ? itemRefs.current[openSub] : null;
      setOpenSub(null);
      parent?.focus();
    }
  };

  const renderCardOptions = () =>
    cardTypes.length === 0 ? (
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
    );

  const renderTableOptions = () =>
    doc.types.map((type) => {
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
    });

  const renderShapeOptions = () =>
    SHAPE_KINDS.map((kind) => (
      <button
        key={kind}
        type="button"
        className="loom-menu-item"
        data-testid="create-shape-option"
        data-shape-kind={kind}
        role="menuitem"
        onClick={() => onPickShape(kind)}
      >
        <svg
          className="loom-menu-shape-preview"
          viewBox="0 0 100 100"
          aria-hidden="true"
          focusable="false"
        >
          <ShapeGlyph kind={kind} />
        </svg>
        <span className="loom-menu-label">{t(SHAPE_KIND_NAMES[kind])}</span>
      </button>
    ));

  const subLabel =
    openSub === 'card' ? t('插入卡片') : openSub === 'table' ? t('插入表格') : t('插入形状');

  return (
    <>
      {createPortal(
        <div
          ref={rootRef}
          className="loom-menu loom-create-menu"
          style={{ left: pos.x, top: pos.y }}
          data-testid="create-menu"
          data-loom-floating="create-menu"
          role="menu"
          aria-label={t('插入')}
          onPointerDown={(event) => event.stopPropagation()}
          onPointerEnter={cancelHoverClose}
          onPointerLeave={handleRootPointerLeave}
          onDoubleClick={(event) => event.stopPropagation()}
          onKeyDown={handleRootKeyDown}
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          <button
            ref={(node) => {
              itemRefs.current.card = node;
            }}
            type="button"
            className="loom-menu-item loom-menu-item--sub"
            data-testid="create-menu-card"
            data-submenu="card"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={openSub === 'card'}
            aria-controls={openSub === 'card' ? SUBMENU_ID : undefined}
            onPointerEnter={() => handleHoverItem('card')}
            onClick={() => handleClickItem('card')}
          >
            <span className="loom-menu-label">{t('插入卡片')}</span>
            <span className="loom-menu-chevron" aria-hidden="true">
              ▸
            </span>
          </button>

          <button
            ref={(node) => {
              itemRefs.current.table = node;
            }}
            type="button"
            className="loom-menu-item loom-menu-item--sub"
            data-testid="create-menu-table"
            data-submenu="table"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={openSub === 'table'}
            aria-controls={openSub === 'table' ? SUBMENU_ID : undefined}
            onPointerEnter={() => handleHoverItem('table')}
            onClick={() => handleClickItem('table')}
          >
            <span className="loom-menu-label">{t('插入表格')}</span>
            <span className="loom-menu-chevron" aria-hidden="true">
              ▸
            </span>
          </button>

          <button
            ref={(node) => {
              itemRefs.current.shape = node;
            }}
            type="button"
            className="loom-menu-item loom-menu-item--sub"
            data-testid="create-menu-shape"
            data-submenu="shape"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={openSub === 'shape'}
            aria-controls={openSub === 'shape' ? SUBMENU_ID : undefined}
            onPointerEnter={() => handleHoverItem('shape')}
            onClick={() => handleClickItem('shape')}
          >
            <span className="loom-menu-label">{t('插入形状')}</span>
            <span className="loom-menu-chevron" aria-hidden="true">
              ▸
            </span>
          </button>

          <div className="loom-menu-sep" aria-hidden="true" />

          <button
            type="button"
            className="loom-menu-item"
            data-testid="create-menu-textbox"
            role="menuitem"
            onClick={onPickTextBox}
          >
            <span className="loom-menu-label">{t('插入文本框')}</span>
          </button>

          <button
            type="button"
            className="loom-menu-item"
            data-testid="create-menu-container"
            role="menuitem"
            onClick={onPickContainer}
          >
            <span className="loom-menu-label">{t('插入容器')}</span>
          </button>
        </div>,
        document.body,
      )}

      {openSub &&
        createPortal(
          <div
            ref={subRef}
            id={SUBMENU_ID}
            className="loom-menu loom-submenu"
            style={{
              left: subPos?.x ?? -9999,
              top: subPos?.y ?? -9999,
              opacity: subPos ? 1 : 0,
            }}
            data-testid="create-submenu"
            data-submenu-kind={openSub}
            data-loom-floating="create-menu"
            role="menu"
            aria-label={subLabel}
            onPointerDown={(event) => event.stopPropagation()}
            onPointerEnter={cancelHoverClose}
            onPointerLeave={handleSubPointerLeave}
            onDoubleClick={(event) => event.stopPropagation()}
            onKeyDown={handleSubKeyDown}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
          >
            <div className="loom-menu-section">
              {openSub === 'card' && renderCardOptions()}
              {openSub === 'table' && renderTableOptions()}
              {openSub === 'shape' && renderShapeOptions()}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
