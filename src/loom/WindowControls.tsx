import { useEffect, useState } from 'react';
import { useT } from './i18n';
import { desktopGateway } from '../application/ports/desktopGateway';

type WindowGlyphName = 'minimize' | 'maximize' | 'restore' | 'close';

function WindowGlyph({ name }: { name: WindowGlyphName }) {
  return (
    <svg
      className="window-control-icon"
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {name === 'minimize' && <path d="M1.5 6.5h9" />}
      {name === 'maximize' && <rect x="1.5" y="1.5" width="9" height="9" rx="1" />}
      {name === 'restore' && (
        <>
          <path d="M3.5 3.5V2.6a1.1 1.1 0 0 1 1.1-1.1h4.8a1.1 1.1 0 0 1 1.1 1.1v4.8a1.1 1.1 0 0 1-1.1 1.1h-.9" />
          <rect x="1.5" y="3.5" width="7" height="7" rx="1" />
        </>
      )}
      {name === 'close' && <path d="M2 2l8 8M10 2l-8 8" strokeLinecap="round" />}
    </svg>
  );
}

/** 自绘标题栏右侧的窗口按钮：最小化、最大化 / 还原、关闭。 */
export function WindowControls() {
  const t = useT();
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const controls = desktopGateway().windowControls;
    let active = true;
    const unsubscribe = controls.onMaximizedChange((value) => {
      if (active) setMaximized(value);
    });
    void controls
      .isMaximized()
      .then((value) => {
        if (active) setMaximized(value);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const controls = desktopGateway().windowControls;

  return (
    <div
      className="window-controls"
      role="group"
      aria-label={t('窗口控制')}
      data-maximized={maximized ? 'true' : 'false'}
    >
      <button
        type="button"
        className="window-control"
        aria-label={t('最小化')}
        title={t('最小化')}
        onClick={() => controls.minimize()}
      >
        <WindowGlyph name="minimize" />
      </button>
      <button
        type="button"
        className="window-control"
        aria-label={maximized ? t('还原') : t('最大化')}
        title={maximized ? t('还原') : t('最大化')}
        aria-pressed={maximized}
        onClick={() => controls.toggleMaximize()}
      >
        <WindowGlyph name={maximized ? 'restore' : 'maximize'} />
      </button>
      <button
        type="button"
        className="window-control window-control-close"
        aria-label={t('关闭')}
        title={t('关闭')}
        onClick={() => controls.close()}
      >
        <WindowGlyph name="close" />
      </button>
    </div>
  );
}
