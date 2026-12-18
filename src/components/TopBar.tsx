import { useEffect, useState } from 'react';
import { Icon } from './Icon';
import type { Theme } from '../lib/theme';
import { WindowControls } from './WindowControls';

interface TopBarProps {
  /** 文件名（不含扩展名）——在顶栏正中间显示与编辑。 */
  fileName: string;
  onRenameFileName: (name: string) => void;
  saveStatus: 'saved' | 'saving' | 'error';
  savedAt: number | null;
  theme: Theme;
  onToggleTheme: () => void;
  onOpen: () => void;
  onExportJson: () => void;
  onExportPng: () => void;
  onLayout: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onNewBlank: () => void;
  onLoadSample: () => void;
  onOpenHelp: () => void;
  onOpenGroups: () => void;
  groupCount: number;
}

function formatTime(timestamp: number | null): string {
  if (!timestamp) return '';
  try {
    return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(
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
  onRenameFileName,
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
  onOpenGroups,
  groupCount,
}: TopBarProps) {
  const [menu, setMenu] = useState<'export' | 'more' | null>(null);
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
      }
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
      ? '保存中…'
      : saveStatus === 'error'
        ? '本地保存失败'
        : savedAt
          ? `已保存 · ${formatTime(savedAt)}`
          : '本地已保存';

  return (
    <header className="topbar">
      <div className="topbar-left">
        <div className="menu-anchor topbar-anchor-more">
          <button
            type="button"
            className={`tb-icon ${menu === 'more' ? 'is-active' : ''}`}
            onClick={() => setMenu(menu === 'more' ? null : 'more')}
            aria-label="更多操作"
            aria-haspopup="menu"
            aria-expanded={menu === 'more'}
            title="更多操作"
          >
            <Icon name="more" size={19} />
          </button>
          {menu === 'more' && (
            <div className="menu topbar-menu-from-left" role="menu">
              <button type="button" role="menuitem" className="menu-item" onClick={() => runMenuAction(onNewBlank)}>
                <span className="menu-icon">
                  <Icon name="plus" size={17} />
                </span>
                <span className="menu-text">
                  <strong>新建空白文件</strong>
                  <small>从第一道配方开始搭建</small>
                </span>
              </button>
              <button type="button" role="menuitem" className="menu-item" onClick={() => runMenuAction(onLoadSample)}>
                <span className="menu-icon">
                  <Icon name="factory" size={17} />
                </span>
                <span className="menu-text">
                  <strong>打开示例文件</strong>
                  <small>精密装配 · 9 个配方</small>
                </span>
              </button>
              <div className="menu-sep" />
              <button type="button" role="menuitem" className="menu-item" onClick={() => runMenuAction(onOpenGroups)}>
                <span className="menu-icon">
                  <Icon name="sparkles" size={17} />
                </span>
                <span className="menu-text">
                  <strong>分组管理</strong>
                  <small>{groupCount > 0 ? `${groupCount} 个分组 · 整组拖动与显隐` : '把画布上的卡片绑定成一组'}</small>
                </span>
              </button>
              <button type="button" role="menuitem" className="menu-item" onClick={() => runMenuAction(onOpenHelp)}>
                <span className="menu-icon">
                  <Icon name="keyboard" size={17} />
                </span>
                <span className="menu-text">
                  <strong>快捷键与帮助</strong>
                  <small>看看怎样更快地上手</small>
                </span>
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          className="tb-btn"
          onClick={onOpen}
          aria-label="打开"
          title="打开 JSON 文件"
        >
          <Icon name="upload" size={15} />
          <span className="tb-label">打开</span>
        </button>

        <div className="menu-anchor">
          <button
            type="button"
            className={`tb-btn ${menu === 'export' ? 'is-active' : ''}`}
            onClick={() => setMenu(menu === 'export' ? null : 'export')}
            aria-haspopup="menu"
            aria-expanded={menu === 'export'}
            aria-label="导出"
            title="导出"
          >
            <Icon name="download" size={15} />
            <span className="tb-label">导出</span>
            <Icon name="chevronDown" size={12} className="tb-chevron" />
          </button>
          {menu === 'export' && (
            <div className="menu topbar-menu-from-left topbar-export-menu" role="menu">
              <div className="menu-caption">把当前 JSON 保存或分享</div>
              <button type="button" role="menuitem" className="menu-item" onClick={() => runMenuAction(onExportJson)}>
                <span className="menu-icon">
                  <Icon name="fileJson" size={17} />
                </span>
                <span className="menu-text">
                  <strong>JSON 文件</strong>
                  <small>另存为 .recipe-loom.json</small>
                </span>
              </button>
              <button type="button" role="menuitem" className="menu-item" onClick={() => runMenuAction(onExportPng)}>
                <span className="menu-icon">
                  <Icon name="image" size={17} />
                </span>
                <span className="menu-text">
                  <strong>PNG 高清图</strong>
                  <small>2× 清晰导出，适合分享</small>
                </span>
              </button>
            </div>
          )}
        </div>

        <span className="tb-sep" aria-hidden="true" />
        <button
          type="button"
          className="tb-btn"
          onClick={onUndo}
          disabled={!canUndo}
          aria-label="撤销"
          title="撤销（Ctrl + Z）"
        >
          <Icon name="undo" size={15} />
          <span className="tb-label">撤销</span>
        </button>
        <button
          type="button"
          className="tb-btn"
          onClick={onRedo}
          disabled={!canRedo}
          aria-label="重做"
          title="重做（Ctrl + Shift + Z）"
        >
          <Icon name="redo" size={15} />
          <span className="tb-label">重做</span>
        </button>
        <span className="tb-sep" aria-hidden="true" />
        <button
          type="button"
          className="tb-btn tb-layout-btn"
          onClick={onLayout}
          aria-label="整理为自动布局"
          title="整理为自动布局（按物料流向排列）"
        >
          <Icon name="layout" size={15} />
          <span className="tb-label">整理为自动布局</span>
        </button>
      </div>

      <div className="topbar-center">
        <label className="filename-edit" title="文件名（点击可重命名）">
          <span className="sr-only">文件名</span>
          <input
            className="project-name-input"
            value={fileName}
            onChange={(event) => onRenameFileName(event.target.value)}
            onFocus={(event) => event.currentTarget.select()}
            maxLength={60}
            spellCheck={false}
            aria-label="项目名称"
          />
          <span className="filename-suffix">.recipe-loom.json</span>
        </label>
      </div>

      <div className="topbar-right">
        <div className={`save-state save-${saveStatus}`} role="status" aria-live="polite" title="所有改动都会自动保存到本机">
          <span className="save-dot" />
          <span>{saveLabel}</span>
        </div>
        <button
          type="button"
          className="icon-btn theme-toggle"
          onClick={onToggleTheme}
          aria-label={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
          title={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
        >
          <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={17} />
        </button>
        <WindowControls />
      </div>
    </header>
  );
}
