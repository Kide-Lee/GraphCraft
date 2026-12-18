import type { Sheet } from '../types';
import { SheetTabs } from './SheetTabs';
import { Icon } from './Icon';

interface BottomBarProps {
  sheets: Sheet[];
  activeSheetId: string;
  onSwitchSheet: (id: string) => void;
  onAddSheet: () => void;
  onRenameSheet: (id: string, name: string) => void;
  onRemoveSheet: (id: string) => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
  onZoomIn: () => void;
  onFit: () => void;
}

/**
 * 画布底栏：左侧是标签页与自适应位置的新建按钮，右侧是「- 100% +」和
 * 「适应全部卡片」两个胶囊。工具类操作（撤销 / 重做 / 自动布局）已经移到顶栏。
 */
export function BottomBar({
  sheets,
  activeSheetId,
  onSwitchSheet,
  onAddSheet,
  onRenameSheet,
  onRemoveSheet,
  onZoomOut,
  onResetZoom,
  onZoomIn,
  onFit,
}: BottomBarProps) {
  return (
    <footer className="bottom-bar" aria-label="画布底栏">
      <div className="bottom-bar-left">
        <SheetTabs
          sheets={sheets}
          activeSheetId={activeSheetId}
          onSwitch={onSwitchSheet}
          onAdd={onAddSheet}
          onRename={onRenameSheet}
          onRemove={onRemoveSheet}
        />
      </div>

      <div className="bottom-bar-right">
        <div className="zoom-controls zoom-capsule" aria-label="页面缩放">
          <button
            type="button"
            className="dock-btn"
            onClick={onZoomOut}
            aria-label="缩小画布"
            title="缩小"
          >
            <Icon name="minus" size={15} />
          </button>
          <button
            type="button"
            className="zoom-readout"
            onClick={onResetZoom}
            aria-label="恢复到 100%"
            title="恢复到 100%"
          >
            100%
          </button>
          <button
            type="button"
            className="dock-btn"
            onClick={onZoomIn}
            aria-label="放大画布"
            title="放大"
          >
            <Icon name="plus" size={15} />
          </button>
        </div>
        <div className="zoom-capsule zoom-fit-capsule">
          <button type="button" className="dock-fit" onClick={onFit} title="适应全部卡片（F）" aria-label="适应全部卡片">
            <Icon name="fit" size={15} />
            <span>适应全部卡片</span>
          </button>
        </div>
      </div>
    </footer>
  );
}
