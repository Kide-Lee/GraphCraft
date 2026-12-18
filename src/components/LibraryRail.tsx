import type { LibraryKind } from '../lib/libraryLayout';
import { Icon, type IconName } from './Icon';

/** 左侧常驻按钮：物品、配方、建筑。点击同一个按钮可以收起已展开的左栏。 */
export const LIBRARY_RAIL_ITEMS: { kind: LibraryKind; label: string; icon: IconName }[] = [
  { kind: 'items', label: '物品', icon: 'box' },
  { kind: 'recipes', label: '配方', icon: 'book' },
  { kind: 'buildings', label: '建筑', icon: 'factory' },
];

interface LibraryRailProps {
  activeKind: LibraryKind | null;
  counts: Record<LibraryKind, number>;
  onSelect: (kind: LibraryKind) => void;
}

export function LibraryRail({ activeKind, counts, onSelect }: LibraryRailProps) {
  return (
    <nav className="library-rail" aria-label="资源库分类" aria-orientation="vertical">
      {LIBRARY_RAIL_ITEMS.map((entry) => {
        const active = activeKind === entry.kind;
        return (
          <button
            key={entry.kind}
            type="button"
            className={`library-rail-btn ${active ? 'is-active' : ''}`}
            data-library-kind={entry.kind}
            aria-pressed={active}
            aria-label={`${entry.label}${active ? '（收起列表）' : '（打开列表）'}`}
            title={active ? `收起${entry.label}列表` : `打开${entry.label}列表`}
            onClick={() => onSelect(entry.kind)}
          >
            <span className="library-rail-icon">
              <Icon name={entry.icon} size={17} />
            </span>
            <span className="library-rail-label">{entry.label}</span>
            <span className="library-rail-count">{counts[entry.kind]}</span>
          </button>
        );
      })}
    </nav>
  );
}
