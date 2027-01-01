import { useEffect, useState } from 'react';
import { Icon } from '../Icon';
import type { Theme } from '../theme';
import { WindowControls } from '../WindowControls';
import { useI18n, type UiLocale } from '../i18n';

interface TopBarProps {
  /** 文件名干名（不含 .graft / .json 后缀）——在顶栏正中间只读显示。 */
  fileName: string;
  /** 文件名后缀（灰色显示）；空串表示非 .graft / .json 文件，不显示后缀。 */
  fileSuffix: string;
  saveStatus: 'saved' | 'saving' | 'error';
  savedAt: number | null;
  theme: Theme;
  onToggleTheme: () => void;
  onOpen: () => void;
  onExportJson: () => void;
  onExportPng?: () => void;
  onLayout: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onNewBlank: () => void;
  onLoadSample: () => void;
  onOpenHelp: () => void;
  onOpenLanguageSettings: () => void;
  onToggleDevTools: () => void;
  onOpenPlugins: () => void;
  onOpenAbout: () => void;
}

function formatTime(timestamp: number | null, locale: UiLocale): string {
  if (!timestamp) return '';
  try {
    return new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hour12: false }).format(
      new Date(timestamp),
    );
  } catch {
    return '';
  }
}

/**
 * 自绘标题栏。布局固定为三列：左侧文件操作与画布工具、中间文件名、右侧保存状态 / 主题 / 窗口按钮。
 * 顶栏本身是窗口拖动区域，所有交互控件都是 no-drag。
 */
export function TopBar({
  fileName,
  fileSuffix,
  saveStatus,
  savedAt,
  theme,
  onToggleTheme,
  onOpen,
  onExportJson,
  onExportPng,
  onLayout,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onNewBlank,
  onLoadSample,
  onOpenHelp,
  onOpenLanguageSettings,
  onToggleDevTools,
  onOpenPlugins,
  onOpenAbout,
}: TopBarProps) {
  const [menu, setMenu] = useState<'export' | 'more' | null>(null);
  const { t, locale } = useI18n();
  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest('.menu-anchor')) setMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setMenu(null);
        return;
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      const menuElement = document.querySelector<HTMLElement>('.menu[role="menu"]');
      if (!menuElement) return;
      const items = Array.from(
        menuElement.querySelectorAll<HTMLElement>('.menu-item:not([disabled])'),
      ).filter((item) => item.getClientRects().length > 0);
      if (items.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      const current = items.indexOf(document.activeElement as HTMLElement);
      let next: number;
      if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = items.length - 1;
      else if (current < 0) next = event.key === 'ArrowDown' ? 0 : items.length - 1;
      else next = (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[next].focus();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [menu]);

  const runMenuAction = (action: () => void) => {
    setMenu(null);
    action();
  };

  const saveLabel =
    saveStatus === 'saving'
      ? t('保存中…')
      : saveStatus === 'error'
        ? t('本地保存失败')
        : savedAt
          ? t('已保存 · {time}', { time: formatTime(savedAt, locale) })
          : t('本地已保存');

  return (
    <header className="topbar">
      <div className="topbar-left">
        <div className="menu-anchor topbar-anchor-more">
          <button
            type="button"
            className={`tb-icon ${menu === 'more' ? 'is-active' : ''}`}
            onClick={() => setMenu(menu === 'more' ? null : 'more')}
            aria-label={t('更多操作')}
            aria-haspopup="menu"
            aria-expanded={menu === 'more'}
            title={t('更多操作')}
          >
            <Icon name="more" size={19} />
          </button>
          {menu === 'more' && (
            <div className="menu topbar-menu-from-left" role="menu">
              <button
                type="button"
                role="menuitem"
                className="menu-item"
                data-testid="menu-open-project"
                onClick={() => runMenuAction(onOpen)}
              >
                <span className="menu-icon">
                  <Icon name="folder" size={17} />
                </span>
                <span className="menu-text">{t('打开工程文件…')}</span>
              </button>
              <button type="button" role="menuitem" className="menu-item" onClick={() => runMenuAction(onNewBlank)}>
                <span className="menu-icon">
                  <Icon name="plus" size={17} />
                </span>
                <span className="menu-text">{t('新建空白文件')}</span>
              </button>
              <button type="button" role="menuitem" className="menu-item" onClick={() => runMenuAction(onLoadSample)}>
                <span className="menu-icon">
                  <Icon name="factory" size={17} />
                </span>
                <span className="menu-text">{t('打开示例文件')}</span>
              </button>
              <button type="button" role="menuitem" className="menu-item" onClick={() => runMenuAction(onOpenHelp)}>
                <span className="menu-icon">
                  <Icon name="keyboard" size={17} />
                </span>
                <span className="menu-text">{t('快捷键与帮助')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="menu-item"
                data-testid="menu-language-settings"
                onClick={() => runMenuAction(onOpenLanguageSettings)}
              >
                <span className="menu-icon">
                  <Icon name="languages" size={17} />
                </span>
                <span className="menu-text">{t('语言设置')}</span>
              </button>
              <div className="menu-sep" />
              <button type="button" role="menuitem" className="menu-item" data-testid="menu-plugins" onClick={() => runMenuAction(onOpenPlugins)}>
                <span className="menu-icon"><Icon name="gear" size={17} /></span>
                <span className="menu-text">{t('插件')}</span>
              </button>
              <button type="button" role="menuitem" className="menu-item" onClick={() => runMenuAction(onToggleDevTools)}>
                <span className="menu-icon">
                  <Icon name="gear" size={17} />
                </span>
                <span className="menu-text">{t('开发者模式')}</span>
              </button>
              <div className="menu-sep" />
              <button
                type="button"
                role="menuitem"
                className="menu-item"
                data-testid="menu-about"
                onClick={() => runMenuAction(onOpenAbout)}
              >
                <span className="menu-icon">
                  <Icon name="info" size={17} />
                </span>
                <span className="menu-text">{t('关于')}</span>
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          className="tb-btn"
          onClick={onOpen}
          aria-label={t('打开')}
          title={t('打开工程文件…')}
        >
          <Icon name="folder" size={15} />
        </button>

        <div className="menu-anchor">
          <button
            type="button"
            className={`tb-btn ${menu === 'export' ? 'is-active' : ''}`}
            onClick={() => setMenu(menu === 'export' ? null : 'export')}
            aria-haspopup="menu"
            aria-expanded={menu === 'export'}
            aria-label={t('导出')}
            title={t('导出')}
          >
            <Icon name="fileExport" size={15} />
            <Icon name="chevronDown" size={12} className="tb-chevron" />
          </button>
          {menu === 'export' && (
            <div className="menu topbar-menu-from-left topbar-export-menu" role="menu">
              <button type="button" role="menuitem" className="menu-item" onClick={() => runMenuAction(onExportJson)}>
                <span className="menu-icon">
                  <Icon name="fileJson" size={17} />
                </span>
                <span className="menu-text">{t('工程文件')}</span>
              </button>
              {onExportPng && (
                <button type="button" role="menuitem" className="menu-item" onClick={() => runMenuAction(onExportPng)}>
                  <span className="menu-icon">
                    <Icon name="image" size={17} />
                  </span>
                  <span className="menu-text">{t('PNG 高清图')}</span>
                </button>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          className="tb-btn"
          onClick={onUndo}
          disabled={!canUndo}
          aria-label={t('撤销')}
          title={t('撤销（Ctrl + Z）')}
        >
          <Icon name="undo" size={15} />
        </button>
        <button
          type="button"
          className="tb-btn"
          onClick={onRedo}
          disabled={!canRedo}
          aria-label={t('重做')}
          title={t('重做（Ctrl + Shift + Z）')}
        >
          <Icon name="redo" size={15} />
        </button>
        <button
          type="button"
          className="tb-btn tb-layout-btn"
          onClick={onLayout}
          aria-label={t('整理为自动布局')}
          title={t('整理为自动布局（按物料流向排列）')}
        >
          <Icon name="layout" size={15} />
        </button>
      </div>

      <div className="topbar-center">
        <div className="filename-edit" title={t('文件名')}>
          <span className="sr-only">{t('文件名')}</span>
          <span className="project-name-text">{fileName}</span>
          {fileSuffix && <span className="filename-suffix">{fileSuffix}</span>}
        </div>
      </div>

      <div className="topbar-right">
        <div
          className={`save-state save-${saveStatus}`}
          role="status"
          aria-live={saveStatus === 'error' ? 'assertive' : 'polite'}
          aria-atomic="true"
          title={t('所有改动都会自动保存到本机')}
        >
          <span className="save-dot" />
          <span>{saveLabel}</span>
        </div>
        <button
          type="button"
          className="icon-btn theme-toggle"
          onClick={onToggleTheme}
          aria-label={theme === 'dark' ? t('切换到浅色主题') : t('切换到深色主题')}
          title={theme === 'dark' ? t('切换到浅色主题') : t('切换到深色主题')}
        >
          <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={17} />
        </button>
        <WindowControls />
      </div>
    </header>
  );
}
