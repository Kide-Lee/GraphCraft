import { useEffect, useRef } from 'react';
import packageJson from '../../../package.json';
import { Icon } from '../Icon';
import { useT } from '../i18n';
import { useDialogFocus } from '../ui';

/** 版本号的唯一来源是根目录 package.json，不在界面或测试里另存一份。 */
const APP_VERSION: string = packageJson.version;
const APP_AUTHOR = 'Kide-Lee';
const COPYRIGHT = 'Copyright © 2026 Kide-Lee · MIT License';

export function AboutDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useDialogFocus(dialogRef);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopImmediatePropagation();
        event.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', handleEscape, true);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleEscape, true);
    };
  }, []);

  return (
    <div
      className="modal-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="dialog about-dialog"
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="about-title"
      >
        <div className="dialog-head">
          <h2 id="about-title" className="dialog-title about-title">
            {/* public/favicon.svg 构建时原样复制到 dist 根，./ 在 file:// 页面解析到该文件。 */}
            <img
              className="about-logo"
              src="./favicon.svg"
              alt=""
              aria-hidden="true"
              width={32}
              height={32}
            />
            <span>GraphCraft</span>
          </h2>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label={t('关闭')}
            title={t('关闭')}
          >
            <Icon name="close" size={18} />
          </button>
        </div>

        <div className="about-body">
          <dl className="about-rows">
            <div className="about-row">
              <dt>{t('版本')}</dt>
              <dd>
                <span className="about-version" data-testid="about-version">
                  {APP_VERSION}
                </span>
              </dd>
            </div>
            <div className="about-row">
              <dt>{t('作者')}</dt>
              <dd>{APP_AUTHOR}</dd>
            </div>
            <div className="about-row">
              <dt>{t('版权声明')}</dt>
              <dd>{COPYRIGHT}</dd>
            </div>
          </dl>
        </div>
      </div>
    </div>
  );
}
