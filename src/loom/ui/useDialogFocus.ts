import { useEffect, type RefObject } from 'react';

const FOCUSABLE =
  'a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])';

/**
 * 模态弹窗焦点管理：
 * - 打开时把焦点移入弹窗（第一个可聚焦元素；没有则聚焦弹窗本身）；
 * - Tab / Shift+Tab 在弹窗内循环，不会跑到被遮住的背景控件；
 * - 关闭时把焦点归还给打开它的元素。
 *
 * 配合 `role="dialog"` + `aria-modal="true"` 使用。
 */
export function useDialogFocus(dialogRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusables = () =>
      Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (element) => !element.hasAttribute('disabled') && element.getClientRects().length > 0,
      );

    const first = focusables()[0];
    if (first) first.focus();
    else {
      dialog.setAttribute('tabindex', '-1');
      dialog.focus();
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const list = focusables();
      if (list.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const active = document.activeElement;
      const firstElement = list[0];
      const lastElement = list[list.length - 1];
      if (!(active instanceof Node) || !dialog.contains(active)) {
        event.preventDefault();
        firstElement.focus();
        return;
      }
      if (event.shiftKey && active === firstElement) {
        event.preventDefault();
        lastElement.focus();
      } else if (!event.shiftKey && active === lastElement) {
        event.preventDefault();
        firstElement.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      if (previous && previous.isConnected) previous.focus();
    };
  }, [dialogRef]);
}
