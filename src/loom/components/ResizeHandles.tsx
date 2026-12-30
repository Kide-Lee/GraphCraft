import type { PointerEvent as ReactPointerEvent } from 'react';
import type { DecorationKind } from '../types';
import { useT } from '../i18n';

/** 八个缩放方向：四边中点（n/e/s/w）与四角（ne/nw/se/sw）。 */
export type ResizeDirection = 'n' | 'e' | 's' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

const DIRECTIONS: readonly ResizeDirection[] = ['n', 'e', 's', 'w', 'ne', 'nw', 'se', 'sw'];

export interface ResizeHandlesProps {
  kind: DecorationKind;
  id: string;
  onResizePointerDown(event: ReactPointerEvent<HTMLButtonElement>, direction: ResizeDirection): void;
}

/**
 * 选中装饰的八方向缩放手柄（drawio 式）：四角 + 四边中点。
 * 位置与光标全部由 CSS 类 `loom-decoration-handle--{dir}` 决定；Canvas 按方向保持对边不动。
 */
export function ResizeHandles({ kind, id, onResizePointerDown }: ResizeHandlesProps) {
  const t = useT();
  return (
    <>
      {DIRECTIONS.map((direction) => (
        <button
          key={direction}
          type="button"
          className={`loom-decoration-handle loom-decoration-handle--${direction}`}
          data-testid="decoration-resize-handle"
          data-direction={direction}
          data-decoration-kind={kind}
          data-decoration-id={id}
          aria-label={`${t('缩放')} ${direction}`}
          tabIndex={-1}
          onPointerDown={(event) => onResizePointerDown(event, direction)}
          onDoubleClick={(event) => event.stopPropagation()}
        />
      ))}
    </>
  );
}