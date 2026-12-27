import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ElementRef, LoomDoc, Point, ReferenceWrite } from '../types';
import { sameElementRef } from '../types';
import { useT, type TranslateParams } from '../i18n';
import { elementLabelFor } from '../schema';

export interface ReferenceChooserProps {
  doc: LoomDoc;
  writes: ReferenceWrite[];
  source: ElementRef;
  target: ElementRef;
  /** 松手时的屏幕（client）坐标；菜单 position: fixed 定位在这里，自动夹在窗口内。 */
  screen: Point;
  onPick(write: ReferenceWrite): void;
  onClose(): void;
}

const EDGE_MARGIN = 8;

function kindLabel(
  kind: ReferenceWrite['kind'],
  t: (source: string, params?: TranslateParams) => string,
): string {
  if (kind === 'enum') return t('选择字段');
  if (kind === 'dict-key') return t('字典键');
  return t('数组项');
}

/**
 * 右键拖拽连线存在多个候选写入时的选择菜单。
 * 只展示传入的候选（通常是 preferred 候选；没有 preferred 时是全部候选），
 * 点击某项即通过 onApplyReferenceWrite 落笔。
 */
export function ReferenceChooser({
  doc,
  writes,
  source,
  target,
  screen,
  onPick,
  onClose,
}: ReferenceChooserProps) {
  const t = useT();
  const rootRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [pos, setPos] = useState<Point>({ x: screen.x, y: screen.y });

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const maxX = Math.max(EDGE_MARGIN, vw - rect.width - EDGE_MARGIN);
    const maxY = Math.max(EDGE_MARGIN, vh - rect.height - EDGE_MARGIN);
    const nx = Math.min(Math.max(EDGE_MARGIN, screen.x), maxX);
    const ny = Math.min(Math.max(EDGE_MARGIN, screen.y), maxY);
    setPos((prev) => (prev.x === nx && prev.y === ny ? prev : { x: nx, y: ny }));
  }, [screen.x, screen.y, writes, source, target]);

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

  return createPortal(
    <div
      ref={rootRef}
      className="loom-menu loom-ref-menu"
      style={{ left: pos.x, top: pos.y }}
      data-testid="reference-chooser"
      data-loom-floating="reference-chooser"
      role="menu"
      aria-label={t('选择引用写入')}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <div className="loom-menu-caption">{t('选择要写入的引用')}</div>
      {writes.map((write) => {
        const holderAtSource = sameElementRef(write.holder, source);
        const from = write.direction === 'out' ? write.holder : write.referenced;
        const to = write.direction === 'out' ? write.referenced : write.holder;
        const holderName = elementLabelFor(doc, write.holder.type, write.holder.name);
        const referencedName = elementLabelFor(doc, write.referenced.type, write.referenced.name);
        return (
          <button
            key={write.id}
            type="button"
            className="loom-ref-item"
            data-testid="reference-option"
            data-field-name={write.field}
            data-holder-type={write.holder.type}
            data-holder-name={write.holder.name}
            data-kind={write.kind}
            role="menuitem"
            title={t(
              '在 {holderType}「{holderName}」的字段「{field}」写入 {referencedType}「{referencedName}」',
              {
                holderType: write.holder.type,
                holderName,
                field: write.field,
                referencedType: write.referenced.type,
                referencedName,
              },
            )}
            onClick={() => onPick(write)}
          >
            <span className="loom-ref-top">
              <span className="loom-ref-field">{write.field}</span>
              <span className="loom-ref-kind">{kindLabel(write.kind, t)}</span>
            </span>
            <span className="loom-ref-meta">
              {t(holderAtSource ? '起点持有' : '终点持有')} {t('· 箭头')} {from.type}「
              {elementLabelFor(doc, from.type, from.name)}」→ {to.type}「
              {elementLabelFor(doc, to.type, to.name)}」
            </span>
          </button>
        );
      })}
    </div>,
    document.body,
  );
}
