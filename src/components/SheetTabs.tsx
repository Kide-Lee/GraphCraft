import { useState } from 'react';
import type { Sheet } from '../types';
import { Icon } from './Icon';

interface SheetTabsProps {
  sheets: Sheet[];
  activeSheetId: string;
  onSwitch: (id: string) => void;
  onAdd: () => void;
  onRename: (id: string, name: string) => void;
  onRemove: (id: string) => void;
}

/**
 * 多标签页（类似 Excel 的 Sheet）：每页保存一份配方网与视野，
 * 切换页时卡片位置、显隐关系和分组都按页隔离。
 */
export function SheetTabs({ sheets, activeSheetId, onSwitch, onAdd, onRename, onRemove }: SheetTabsProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  return (
    <div className="sheet-tabs" role="tablist" aria-label="配方页">
      {sheets.map((sheet) => {
        const active = sheet.id === activeSheetId;
        return (
          <div
            key={sheet.id}
            className={`sheet-tab ${active ? 'is-active' : ''}`}
            data-sheet-id={sheet.id}
          >
            {editingId === sheet.id ? (
              <input
                className="sheet-tab-input"
                value={sheet.name}
                autoFocus
                onChange={(event) => onRename(sheet.id, event.target.value)}
                onBlur={() => setEditingId(null)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === 'Escape') setEditingId(null);
                }}
                aria-label="标签页名称"
                maxLength={40}
              />
            ) : (
              <button
                type="button"
                role="tab"
                className="sheet-tab-main"
                aria-selected={active}
                onClick={() => onSwitch(sheet.id)}
                onDoubleClick={() => setEditingId(sheet.id)}
                title={`${sheet.name} · 双击重命名`}
              >
                {sheet.name}
              </button>
            )}
            {sheets.length > 1 && (
              <button
                type="button"
                className="sheet-tab-close"
                onClick={() => onRemove(sheet.id)}
                aria-label={`关闭标签页「${sheet.name}」`}
                title="关闭这一页"
              >
                <Icon name="close" size={11} />
              </button>
            )}
          </div>
        );
      })}
      <button type="button" className="sheet-tab-add" onClick={onAdd} aria-label="新建标签页" title="新建标签页">
        <Icon name="plus" size={14} />
      </button>
    </div>
  );
}
