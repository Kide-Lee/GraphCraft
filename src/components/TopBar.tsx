import { useEffect, useState } from 'react';
import { Icon, BrandMark } from './Icon';
import type { Theme } from '../lib/theme';
import type { Sheet } from '../types';
import { SheetTabs } from './SheetTabs';
import { WindowControls } from './WindowControls';

interface TopBarProps {
  projectName: string;
  onRenameProject: (name: string) => void;
  saveStatus: 'saved' | 'saving' | 'error';
  savedAt: number | null;
  theme: Theme;
  onToggleTheme: () => void;
  onImport: () => void;
  onExportJson: () => void;
  onExportPng: () => void;
  onLayout: () => void;
  onNewBlank: () => void;
  onLoadSample: () => void;
  onOpenHelp: () => void;
  onOpenGroups: () => void;
  groupCount: number;
  /** 多标签页 */
  sheets: Sheet[];
  activeSheetId: string;
  onSwitchSheet: (id: string) => void;
  onAddSheet: () => void;
  onRenameSheet: (id: string, name: string) => void;
  onRemoveSheet: (id: string) => void;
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

export function TopBar({
  projectName,
  onRenameProject,
  saveStatus,
  savedAt,
  theme,
  onToggleTheme,
  onImport,
  onExportJson,
  onExportPng,
  onLayout,
  onNewBlank,
  onLoadSample,
  onOpenHelp,
  onOpenGroups,
  groupCount,
  sheets,
  activeSheetId,
  onSwitchSheet,
  onAddSheet,
  onRenameSheet,
  onRemoveSheet,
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
    saveStatus === 'saving' ? '保存中…' : saveStatus === 'error' ? '本地保存失败' : savedAt ? `已保存 · ${formatTime(savedAt)}` : '本地已保存';

  return (
    <header className="topbar">
      <div className="topbar-left">
        <div className="brand" title="配方织机 · Recipe Loom">
          <BrandMark size={32} />
          <div className="brand-text">
            <span className="brand-name">配方织机</span>
            <span className="brand-sub">RECIPE LOOM</span>
          </div>
        </div>
        <span className="topbar-divider" aria-hidden="true" />
        <label className="project-name-wrap">
          <span className="sr-only">项目名称</span>
          <input
            className="project-name-input"
            value={projectName}
            onChange={(event) => onRenameProject(event.target.value)}
            onFocus={(event) => event.currentTarget.select()}
            maxLength={60}
            spellCheck={false}
            aria-label="项目名称"
          />
        </label>
      </div>

      <SheetTabs
        sheets={sheets}
        activeSheetId={activeSheetId}
        onSwitch={onSwitchSheet}
        onAdd={onAddSheet}
        onRename={onRenameSheet}
        onRemove={onRemoveSheet}
      />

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
          <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={18} />
        </button>
        <button type="button" className="btn btn-ghost" onClick={onImport} title="导入 JSON 备份">
          <Icon name="upload" size={16} />
          <span className="btn-label-wide">导入</span>
        </button>

        <div className="menu-anchor">
          <button
            type="button"
            className={`btn btn-outline ${menu === 'export' ? 'is-active' : ''}`}
            onClick={() => setMenu(menu === 'export' ? null : 'export')}
            aria-haspopup="menu"
            aria-expanded={menu === 'export'}
          >
            <Icon name="download" size={16} />
            <span>导出</span>
            <Icon name="chevronDown" size={13} className="chevron" />
          </button>
          {menu === 'export' && (
            <div className="menu menu-export" role="menu">
              <div className="menu-caption">保存或分享这张配方网</div>
              <button type="button" role="menuitem" className="menu-item" onClick={() => runMenuAction(onExportJson)}>
                <span className="menu-icon">
                  <Icon name="fileJson" size={17} />
                </span>
                <span className="menu-text">
                  <strong>JSON 备份</strong>
                  <small>可再次导入继续编辑</small>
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

        <div className="menu-anchor">
          <button
            type="button"
            className={`icon-btn topbar-more ${menu === 'more' ? 'is-active' : ''}`}
            onClick={() => setMenu(menu === 'more' ? null : 'more')}
            aria-label="更多操作"
            aria-haspopup="menu"
            aria-expanded={menu === 'more'}
            title="更多操作"
          >
            <Icon name="more" size={19} />
          </button>
          {menu === 'more' && (
            <div className="menu menu-more" role="menu">
              <button type="button" role="menuitem" className="menu-item" onClick={() => runMenuAction(onLayout)}>
                <span className="menu-icon">
                  <Icon name="layout" size={17} />
                </span>
                <span className="menu-text">
                  <strong>整理为自动布局</strong>
                  <small>配方排成列，物品卡片放在间隙里</small>
                </span>
              </button>
              <div className="menu-sep" />
              <button type="button" role="menuitem" className="menu-item" onClick={() => runMenuAction(onNewBlank)}>
                <span className="menu-icon">
                  <Icon name="plus" size={17} />
                </span>
                <span className="menu-text">
                  <strong>新建空白画布</strong>
                  <small>从第一道配方开始搭建</small>
                </span>
              </button>
              <button type="button" role="menuitem" className="menu-item" onClick={() => runMenuAction(onLoadSample)}>
                <span className="menu-icon">
                  <Icon name="factory" size={17} />
                </span>
                <span className="menu-text">
                  <strong>恢复示例配方网</strong>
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
                  <small>{groupCount > 0 ? `${groupCount} 个分组 · 整组拖动与显隐` : '把卡片绑定成一组'}</small>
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
      </div>
      <WindowControls />
    </header>
  );
}
