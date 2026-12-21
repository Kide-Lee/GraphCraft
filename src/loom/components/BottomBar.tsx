import type { SheetMeta } from '../types';
import { SheetTabs } from './SheetTabs';
import { Icon } from '../Icon';
import { useT } from '../i18n';

interface BottomBarProps {
  sheets: SheetMeta[];
  activeSheetId: string;
  onSwitchSheet: (id: string) => void;
  onAddSheet: () => void;
  onRenameSheet: (id: string, name: string) => void;
  onRemoveSheet: (id: string) => void;
  onReorderSheets: (orderedIds: string[]) => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
  onZoomIn: () => void;
  onFit: () => void;
  /** 当前页实际缩放比例（1 = 100%），用于底部缩放读数。 */
  zoom: number;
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
  onReorderSheets,
  onZoomOut,
  onResetZoom,
  onZoomIn,
  onFit,
  zoom,
}: BottomBarProps) {
  const t = useT();
  const zoomPercent = Math.round(zoom * 100);
  return (
    <footer className="bottom-bar" aria-label={t('画布底栏')}>
      <div className="bottom-bar-left">
        <SheetTabs
          sheets={sheets}
          activeSheetId={activeSheetId}
          onSwitch={onSwitchSheet}
          onAdd={onAddSheet}
          onRename={onRenameSheet}
          onRemove={onRemoveSheet}
          onReorder={onReorderSheets}
        />
      </div>

      <div className="bottom-bar-right">
        <div className="zoom-controls zoom-capsule" aria-label={t('页面缩放')}>
          <button
            type="button"
            className="dock-btn"
            onClick={onZoomOut}
            aria-label={t('缩小画布')}
            title={t('缩小')}
          >
            <Icon name="minus" size={15} />
          </button>
          <button
            type="button"
            className="zoom-readout"
            onClick={onResetZoom}
            aria-label={t('恢复到 100%')}
            title={t('恢复到 100%（点击）')}
          >
            {zoomPercent}%
          </button>
          <button
            type="button"
            className="dock-btn"
            onClick={onZoomIn}
            aria-label={t('放大画布')}
            title={t('放大')}
          >
            <Icon name="plus" size={15} />
          </button>
        </div>
        <div className="zoom-capsule zoom-fit-capsule">
          <button
            type="button"
            className="dock-fit"
            onClick={onFit}
            title={t('适应全部卡片（F）')}
            aria-label={t('适应全部卡片')}
          >
            <Icon name="fit" size={15} />
            <span>{t('适应全部卡片')}</span>
          </button>
        </div>
      </div>
    </footer>
  );
}
