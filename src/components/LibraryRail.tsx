import type { LibraryKind, LibraryLayout } from '../lib/libraryLayout';
import { Icon, type IconName } from './Icon';

/** 未展开左栏时的常驻按钮：物品、配方、建筑。 */
export const LIBRARY_RAIL_ITEMS: { kind: LibraryKind; label: string; icon: IconName }[] = [
  { kind: 'items', label: '物品', icon: 'box' },
  { kind: 'recipes', label: '配方', icon: 'book' },
  { kind: 'buildings', label: '建筑', icon: 'factory' },
];

const KIND_LABELS: Record<LibraryKind, string> = {
  items: '物品',
  recipes: '配方',
  buildings: '建筑',
};

interface LibraryRailProps {
  activeKind: LibraryKind | null;
  counts: Record<LibraryKind, number>;
  layout: LibraryLayout;
  activeCategory: string | null;
  onSelect: (kind: LibraryKind) => void;
  onSelectCategory: (categoryId: string | null) => void;
  onCreateCategory: () => void;
  onBack: () => void;
}

/**
 * 左侧按钮列。
 * - 未展开左栏：显示物品 / 配方 / 建筑三个类型按钮。
 * - 展开左栏后：隐藏类型按钮，改为当前类型的分类（默认「未分类」+ 自定义分组）。
 */
export function LibraryRail({
  activeKind,
  counts,
  layout,
  activeCategory,
  onSelect,
  onSelectCategory,
  onCreateCategory,
  onBack,
}: LibraryRailProps) {
  if (!activeKind) {
    return (
      <nav className="library-rail" aria-label="资源库分类" aria-orientation="vertical">
        {LIBRARY_RAIL_ITEMS.map((entry) => {
          return (
            <button
              key={entry.kind}
              type="button"
              className="library-rail-btn"
              data-library-kind={entry.kind}
              aria-label={`${entry.label}（打开列表）`}
              title={`打开${entry.label}列表`}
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

  const kindLayout = layout[activeKind];
  const kindEntries = kindLayout.order;
  const countFor = (groupId: string | null) =>
    kindEntries.filter((id) => (kindLayout.membership[id] ?? null) === groupId).length;
  const categories: { id: string | null; name: string }[] = [
    { id: null, name: '未分类' },
    ...kindLayout.groups.map((group) => ({ id: group.id, name: group.name })),
  ];

  return (
    <nav className="library-rail library-rail-categories" aria-label={`${KIND_LABELS[activeKind]}分类`} aria-orientation="vertical">
      <button
        type="button"
        className="library-rail-back"
        aria-label="返回类型选择"
        title="返回类型选择（收起左栏）"
        onClick={onBack}
      >
        <Icon name="chevronLeft" size={16} />
        <span className="library-rail-back-label">{KIND_LABELS[activeKind]}</span>
      </button>
      <div className="library-rail-category-list">
        {categories.map((category) => {
          const active = activeCategory === category.id;
          return (
            <button
              key={category.id ?? 'uncategorized'}
              type="button"
              className={`library-rail-btn library-rail-category ${active ? 'is-active' : ''}`}
              data-library-category-id={category.id ?? 'uncategorized'}
              aria-pressed={active}
              aria-label={`${category.name}（${countFor(category.id)} 个）`}
              title={category.name}
              onClick={() => onSelectCategory(category.id)}
            >
              <span className="library-rail-icon">
                <Icon name={category.id ? 'folder' : 'layers'} size={16} />
              </span>
              <span className="library-rail-label library-rail-category-name">{category.name}</span>
              <span className="library-rail-count">{countFor(category.id)}</span>
            </button>
          );
        })}
        <button
          type="button"
          className="library-rail-btn library-rail-category library-rail-new-category"
          data-library-action="new-category"
          aria-label="新建分类"
          title="新建分类"
          onClick={onCreateCategory}
        >
          <span className="library-rail-icon">
            <Icon name="plus" size={16} />
          </span>
          <span className="library-rail-label library-rail-category-name">新建分类</span>
        </button>
      </div>
    </nav>
  );
}
