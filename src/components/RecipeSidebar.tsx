import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import type { RecipeDoc } from '../types';
import {
  buildingColor,
  buildingKey,
  buildingOverride,
  formatNumber,
  isBuildingHidden,
  isItemCardVisible,
  isRecipeVisible,
  itemColor,
  itemHasVisibleUsage,
  itemOverride,
  normalizeItem,
  recipeUsesItem,
} from '../lib/model';
import {
  assignToGroup,
  createGroup,
  placeItem,
  removeGroup,
  renameGroup,
  type KindLayout,
  type LibraryKind,
} from '../lib/libraryLayout';
import { Icon, buildingIcon, type IconName } from './Icon';

const KIND_META: Record<
  LibraryKind,
  {
    addLabel: string;
    searchPlaceholder: string;
    searchLabel: string;
    emptyIcon: IconName;
    emptyTitle: string;
    emptyHint: string;
    footer: string;
  }
> = {
  items: {
    addLabel: '添加物品',
    searchPlaceholder: '搜索物品…',
    searchLabel: '搜索物品',
    emptyIcon: 'box',
    emptyTitle: '还没有物品',
    emptyHint: '点击下方「添加物品」，或先在配方里写一个原料 / 产物。',
    footer:
      '物品卡片按物品名自动对应。隐藏物品会收起卡片和与它相连的物料线，不会删除配方里的原料 / 产物。',
  },
  recipes: {
    addLabel: '添加配方',
    searchPlaceholder: '搜索配方、建筑或物料…',
    searchLabel: '搜索配方',
    emptyIcon: 'book',
    emptyTitle: '还没有配方',
    emptyHint: '点击下方「添加配方」，放下第一道配方。',
    footer: '眼睛按钮只控制画布上的显示与隐藏，不会删除配方；隐藏的配方会保留在列表里。',
  },
  buildings: {
    addLabel: '添加建筑',
    searchPlaceholder: '搜索建筑…',
    searchLabel: '搜索建筑',
    emptyIcon: 'factory',
    emptyTitle: '还没有建筑',
    emptyHint: '点击下方「添加建筑」，或在配方里填写生产建筑。',
    footer: '隐藏建筑会一起隐藏属于它的配方卡片；显示后，之前单独隐藏的配方仍然保持隐藏。',
  },
};

export interface RecipeSidebarProps {
  kind: LibraryKind;
  /** 当前分类：null = 未分类，否则是分组 id */
  categoryId: string | null;
  doc: RecipeDoc;
  layout: KindLayout;
  selectedId: string | null;
  selectedItemKey: string | null;
  selectedBuildingKey: string | null;
  onClose: () => void;
  onCategoryChange: (categoryId: string | null) => void;
  onChangeLayout: (next: KindLayout) => void;
  onAddRecipe: () => void;
  onAddItem: () => void;
  onAddBuilding: () => void;
  onSelectRecipe: (id: string) => void;
  onSelectItem: (key: string) => void;
  onSelectBuilding: (key: string) => void;
  onToggleRecipeHidden: (id: string) => void;
  onToggleItemHidden: (key: string) => void;
  onToggleBuildingHidden: (key: string) => void;
  onDeleteRecipe: (id: string) => void;
  onDeleteItem: (key: string) => void;
  onDeleteBuilding: (key: string) => void;
}

interface LibraryEntry {
  id: string;
  title: string;
  hiddenTag?: string;
  subtitle: string;
  flow?: ReactNode;
  accent: string;
  icon: IconName;
  selectLabel: string;
  onSelect: () => void;
  toggleLabel: string;
  toggleTitle: string;
  onToggle: () => void;
  toggleDisabled?: boolean;
  hidden: boolean;
  deleteLabel?: string;
  onDelete?: () => void;
  dataAttr: Record<string, string>;
}

interface PointerDragInfo {
  id: string;
  pointerId: number;
  startX: number;
  startY: number;
  active: boolean;
  element: HTMLElement;
}

type DropIntent = { type: 'item'; id: string; position: 'before' | 'after' };

/**
 * 左栏：只显示当前类型 + 当前分类下的卡片。
 * - 类型与分类由左侧按钮列切换，这里没有类型页签和标题；
 * - 卡片可以拖动排序，但拖动不改变分类；
 * - 分类的调整通过卡片的「移动到分类」菜单完成；
 * - 左上角是搜索，底部是添加入口。
 */
export function RecipeSidebar({
  kind,
  categoryId,
  doc,
  layout,
  selectedId,
  selectedItemKey,
  selectedBuildingKey,
  onClose,
  onCategoryChange,
  onChangeLayout,
  onAddRecipe,
  onAddItem,
  onAddBuilding,
  onSelectRecipe,
  onSelectItem,
  onSelectBuilding,
  onToggleRecipeHidden,
  onToggleItemHidden,
  onToggleBuildingHidden,
  onDeleteRecipe,
  onDeleteItem,
  onDeleteBuilding,
}: RecipeSidebarProps) {
  const [query, setQuery] = useState('');
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragPoint, setDragPoint] = useState({ x: 0, y: 0 });
  const [dropIntent, setDropIntent] = useState<DropIntent | null>(null);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [groupDraft, setGroupDraft] = useState('');
  const [moveMenuId, setMoveMenuId] = useState<string | null>(null);
  const dragRef = useRef<PointerDragInfo | null>(null);
  const suppressClickRef = useRef(false);

  // 切换类型 / 分类时清空搜索、拖拽与菜单状态。
  useEffect(() => {
    setQuery('');
    setDraggingId(null);
    setDropIntent(null);
    setMoveMenuId(null);
  }, [kind, categoryId]);

  // 点击卡片「移动分类」菜单外部时收起菜单。
  useEffect(() => {
    if (!moveMenuId) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest('.sidebar-category-menu-anchor')) setMoveMenuId(null);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [moveMenuId]);

  const entries = useMemo<LibraryEntry[]>(() => {
    if (kind === 'recipes') {
      return doc.recipes.map((recipe) => {
        const title = recipe.title.trim() || '未命名配方';
        const hidden = !isRecipeVisible(recipe, doc);
        const buildingIsHidden = isBuildingHidden(doc, recipe.building);
        const inputs = recipe.inputs.map((s) => s.item.trim()).filter(Boolean).join(' + ') || '起点';
        const outputs = recipe.outputs.map((s) => s.item.trim()).filter(Boolean).join(' + ') || '—';
        return {
          id: recipe.id,
          title,
          hiddenTag: hidden ? (buildingIsHidden ? '建筑已隐藏' : '已隐藏') : undefined,
          subtitle: `${recipe.building.trim() || '未指定建筑'} · ${formatNumber(recipe.duration)} 秒/批`,
          flow: (
            <>
              <span>{inputs}</span>
              <Icon name="arrowRight" size={11} />
              <span className="flow-out">{outputs}</span>
            </>
          ),
          accent: buildingColor(recipe.building, buildingOverride(doc, recipe.building).color),
          icon:
            (buildingOverride(doc, recipe.building).icon as IconName) ??
            buildingIcon(recipe.building),
          selectLabel: `${hidden ? '显示并编辑' : '定位并编辑'}配方「${title}」`,
          onSelect: () => onSelectRecipe(recipe.id),
          toggleLabel: buildingIsHidden
            ? `显示配方「${title}」（请先在建筑分类显示所属建筑）`
            : hidden
              ? `显示配方「${title}」`
              : `隐藏配方「${title}」`,
          toggleTitle: buildingIsHidden
            ? '所属建筑已隐藏；请到「建筑」列表显示它'
            : hidden
              ? '在画布上重新显示'
              : '在画布上隐藏（不会删除配方）',
          onToggle: () => onToggleRecipeHidden(recipe.id),
          toggleDisabled: buildingIsHidden,
          hidden: hidden || buildingIsHidden,
          deleteLabel: `删除配方「${title}」`,
          onDelete: () => onDeleteRecipe(recipe.id),
          dataAttr: { 'data-sidebar-recipe-id': recipe.id },
        };
      });
    }
    if (kind === 'items') {
      return doc.items.map((item) => {
        const name = item.name.trim() || '未命名物料';
        const explicitHidden = item.hidden === true;
        const hasVisibleUsage = itemHasVisibleUsage(doc, item.key);
        const autoHidden = !explicitHidden && item.manual !== true && !hasVisibleUsage;
        const shown = isItemCardVisible(doc, item);
        const users = doc.recipes.filter((recipe) => recipeUsesItem(recipe, item.key));
        const producerNames = users
          .filter((recipe) => recipe.outputs.some((stack) => normalizeItem(stack.item) === item.key))
          .map((recipe) => recipe.title.trim() || '未命名配方');
        const consumerNames = users
          .filter((recipe) => recipe.inputs.some((stack) => normalizeItem(stack.item) === item.key))
          .map((recipe) => recipe.title.trim() || '未命名配方');
        return {
          id: item.key,
          title: name,
          hiddenTag: autoHidden ? '随配方隐藏' : explicitHidden ? '已隐藏' : undefined,
          subtitle:
            (users.length > 0 ? `物品卡片 · 被 ${users.length} 个配方使用` : '独立物品卡片 · 未连接配方') +
            (item.manual === true ? ' · 手动添加' : ''),
          flow: (
            <>
              <span>产出 {producerNames.length > 0 ? producerNames.join('、') : '—'}</span>
              <Icon name="arrowRight" size={11} />
              <span className="flow-out">用于 {consumerNames.length > 0 ? consumerNames.join('、') : '—'}</span>
            </>
          ),
          accent: itemColor(item.name, itemOverride(doc, item.key).color),
          icon: 'box' as IconName,
          selectLabel: `${shown ? '定位并查看' : '显示并定位'}物品「${name}」`,
          onSelect: () => onSelectItem(item.key),
          toggleLabel: autoHidden
            ? `物品「${name}」随配方隐藏`
            : explicitHidden
              ? `显示物品「${name}」`
              : `隐藏物品「${name}」`,
          toggleTitle: autoHidden
            ? '随相关配方隐藏；请到「配方」或「建筑」列表显示它们'
            : explicitHidden
              ? '在画布上重新显示物品卡片'
              : '隐藏物品卡片和与它相连的物料线（不会删除配方里的原料 / 产物）',
          onToggle: () => onToggleItemHidden(item.key),
          toggleDisabled: autoHidden,
          hidden: !shown,
          deleteLabel: users.length === 0 ? `删除物品「${name}」` : undefined,
          onDelete: users.length === 0 ? () => onDeleteItem(item.key) : undefined,
          dataAttr: { 'data-sidebar-item-key': item.key },
        };
      });
    }
    return (doc.buildings ?? []).map((building) => {
      const name = building.name.trim() || '未指定建筑';
      const isHidden = building.hidden === true;
      const users = doc.recipes.filter((recipe) => buildingKey(recipe.building) === building.key);
      const hiddenRecipes = users.filter((recipe) => !isRecipeVisible(recipe, doc)).length;
      const titles = users.map((recipe) => recipe.title.trim() || '未命名配方');
      return {
        id: building.key,
        title: name,
        hiddenTag: isHidden ? '已隐藏' : undefined,
        subtitle:
          (users.length > 0
            ? `${users.length} 个配方 · 共用这一配色${hiddenRecipes > 0 ? ` · ${hiddenRecipes} 个已隐藏` : ''}`
            : '暂无配方 · 给配方填上这个建筑即可选用') +
          (building.manual === true ? ' · 手动添加' : ''),
        flow: (
          <span>{titles.length > 0 ? titles.join('、') : isHidden ? '隐藏建筑及其配方' : '等待配方使用'}</span>
        ),
        accent: buildingColor(building.name, building.color),
        icon: (building.icon as IconName) ?? buildingIcon(building.name),
        selectLabel: `${isHidden ? '显示并查看' : '查看'}建筑「${name}」`,
        onSelect: () => onSelectBuilding(building.key),
        toggleLabel: isHidden ? `显示建筑「${name}」` : `隐藏建筑「${name}」`,
        toggleTitle: isHidden ? '显示建筑及属于它的配方卡片' : '隐藏建筑及属于它的全部配方卡片',
        onToggle: () => onToggleBuildingHidden(building.key),
        hidden: isHidden,
        deleteLabel: users.length === 0 ? `删除建筑「${name}」` : undefined,
        onDelete: users.length === 0 ? () => onDeleteBuilding(building.key) : undefined,
        dataAttr: { 'data-sidebar-building-key': building.key },
      };
    });
  }, [
    kind,
    doc,
    onSelectRecipe,
    onSelectItem,
    onSelectBuilding,
    onToggleRecipeHidden,
    onToggleItemHidden,
    onToggleBuildingHidden,
    onDeleteRecipe,
    onDeleteItem,
    onDeleteBuilding,
  ]);

  const entriesById = useMemo(() => new Map(entries.map((entry) => [entry.id, entry])), [entries]);
  const meta = KIND_META[kind];
  const addAction = kind === 'recipes' ? onAddRecipe : kind === 'items' ? onAddItem : onAddBuilding;
  const currentCategory = categoryId ? layout.groups.find((group) => group.id === categoryId) ?? null : null;
  // 只显示当前分类下的条目；分类外的内容完全不进入列表。
  const categoryIds = layout.order.filter((id) =>
    categoryId === null ? (layout.membership[id] ?? null) === null : layout.membership[id] === categoryId,
  );
  const categoryEntries = categoryIds.map((id) => entriesById.get(id)).filter(Boolean) as LibraryEntry[];
  const q = query.trim().toLocaleLowerCase();
  const filteredEntries = q
    ? categoryEntries.filter((entry) =>
        [entry.title, entry.subtitle].join(' ').toLocaleLowerCase().includes(q),
      )
    : categoryEntries;

  const commit = (next: KindLayout) => {
    if (next !== layout) onChangeLayout(next);
  };
  const startRenaming = (groupId: string, name: string) => {
    setEditingGroupId(groupId);
    setGroupDraft(name);
  };
  const beginRename = (groupId: string) => {
    const group = layout.groups.find((entry) => entry.id === groupId);
    if (!group) return;
    startRenaming(groupId, group.name);
  };
  const commitRename = () => {
    if (!editingGroupId) return;
    commit(renameGroup(layout, editingGroupId, groupDraft));
    setEditingGroupId(null);
  };
  const handleCreateGroup = () => {
    const defaultName = `分组 ${layout.groups.length + 1}`;
    const { layout: next, groupId } = createGroup(layout, defaultName);
    commit(next);
    onCategoryChange(groupId);
    // 新建的布局还没回流到 props，直接用刚生成的名字进入重命名。
    startRenaming(groupId, defaultName);
  };
  const handleDeleteGroup = () => {
    if (!categoryId) return;
    commit(removeGroup(layout, categoryId));
    setEditingGroupId(null);
    onCategoryChange(null);
  };

  /* ── 拖动：只调整顺序，不改变分类 ───────────────────────── */
  const intentAt = (x: number, y: number): DropIntent | null => {
    const element = document.elementFromPoint(x, y) as HTMLElement | null;
    if (!element) return null;
    const item = element.closest('.sidebar-item');
    const targetId = item?.getAttribute('data-library-entry-id');
    if (item && targetId) {
      const rect = item.getBoundingClientRect();
      return {
        type: 'item',
        id: targetId,
        position: y < rect.top + rect.height / 2 ? 'before' : 'after',
      };
    }
    return null;
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>, entry: LibraryEntry) => {
    if (event.button !== 0 || q) return;
    const target = event.target as Element;
    // 眼睛 / 删除 / 分类菜单与搜索输入框不开始拖动；卡片正文与拖动把手可以。
    if (target.closest('.sidebar-action, .sidebar-category-select, input')) return;
    // 先不捕获指针：普通点击要能正常落到正文按钮上；越过拖动阈值后才捕获。
    setMoveMenuId(null);
    setDragPoint({ x: event.clientX, y: event.clientY });
    dragRef.current = {
      id: entry.id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      active: false,
      element: event.currentTarget,
    };
  };
  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const info = dragRef.current;
    if (!info || info.pointerId !== event.pointerId) return;
    if (!info.active) {
      if (Math.hypot(event.clientX - info.startX, event.clientY - info.startY) < 5) return;
      info.active = true;
      try {
        info.element.setPointerCapture(event.pointerId);
      } catch {
        // 指针捕获不可用时仍可通过冒泡收到移动事件。
      }
      setDraggingId(info.id);
    }
    setDragPoint({ x: event.clientX, y: event.clientY });
    const intent = intentAt(event.clientX, event.clientY);
    setDropIntent(intent && intent.id !== info.id ? intent : null);
  };
  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const info = dragRef.current;
    if (!info) return;
    dragRef.current = null;
    try {
      info.element.releasePointerCapture(event.pointerId);
    } catch {
      // 指针捕获可能已经由浏览器释放。
    }
    if (info.active) {
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 60);
      const intent = intentAt(event.clientX, event.clientY);
      // 排序只使用 placeItem：它不修改 membership，因此分类不会改变。
      if (intent && intent.id !== info.id) {
        commit(placeItem(layout, info.id, intent.id, intent.position));
      }
    }
    setDraggingId(null);
    setDropIntent(null);
  };
  const handlePointerCancel = () => {
    dragRef.current = null;
    setDraggingId(null);
    setDropIntent(null);
  };

  const moveToCategory = (entryId: string, targetGroupId: string | null) => {
    commit(assignToGroup(layout, entryId, targetGroupId));
    setMoveMenuId(null);
  };

  const renderEntry = (entry: LibraryEntry) => {
    const selected =
      (kind === 'recipes' && selectedId === entry.id) ||
      (kind === 'items' && selectedItemKey === entry.id) ||
      (kind === 'buildings' && selectedBuildingKey === entry.id);
    const dropPosition =
      dropIntent?.type === 'item' && dropIntent.id === entry.id ? dropIntent.position : null;
    return (
      <div
        key={entry.id}
        className={[
          'sidebar-item',
          `sidebar-item-${kind === 'recipes' ? 'recipe' : kind === 'items' ? 'item' : 'building'}`,
          selected ? 'is-selected' : '',
          entry.hidden ? 'is-hidden' : '',
          draggingId === entry.id ? 'is-dragging' : '',
          dropPosition ? `is-drop-${dropPosition}` : '',
        ]
          .filter(Boolean)
          .join(' ')}
        {...entry.dataAttr}
        data-library-entry-id={entry.id}
        onPointerDown={(event) => handlePointerDown(event, entry)}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        data-dragging={draggingId === entry.id ? 'true' : undefined}
        style={{ '--accent': entry.accent } as CSSProperties}
      >
        <span className="sidebar-drag-handle" aria-hidden="true" title="拖动排序">
          <Icon name="more" size={14} />
        </span>
        <button
          type="button"
          className="sidebar-item-main"
          onClick={() => {
            if (suppressClickRef.current) return;
            entry.onSelect();
          }}
          aria-label={entry.selectLabel}
          title={entry.selectLabel}
        >
          <span className="library-icon">
            <Icon name={entry.icon} size={15} />
          </span>
          <span className="sidebar-item-text">
            <span className="sidebar-item-title-row">
              <span className="sidebar-item-title">{entry.title}</span>
              {entry.hiddenTag && <span className="sidebar-hidden-tag">{entry.hiddenTag}</span>}
            </span>
            <span className="sidebar-item-sub">{entry.subtitle}</span>
            {entry.flow && <span className="sidebar-item-flow">{entry.flow}</span>}
          </span>
        </button>
        <div className="sidebar-item-actions">
          <span className="sidebar-category-menu-anchor sidebar-category-select">
            <button
              type="button"
              className="sidebar-action"
              onClick={() => setMoveMenuId((previous) => (previous === entry.id ? null : entry.id))}
              aria-label={`移动到分类：${entry.title}`}
              title="移动到分类"
            >
              <Icon name="folder" size={15} />
            </button>
            {moveMenuId === entry.id && (
              <div className="library-category-menu" role="menu" aria-label="移动到分类">
                <div className="library-category-menu-caption">移动到分类</div>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={currentCategory === null}
                  className={currentCategory === null ? 'is-current' : ''}
                  onClick={() => moveToCategory(entry.id, null)}
                >
                  未分类
                </button>
                {layout.groups.map((group) => (
                  <button
                    key={group.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={currentCategory?.id === group.id}
                    className={currentCategory?.id === group.id ? 'is-current' : ''}
                    onClick={() => moveToCategory(entry.id, group.id)}
                  >
                    {group.name}
                  </button>
                ))}
              </div>
            )}
          </span>
          <button
            type="button"
            className={`sidebar-action ${entry.hidden ? 'is-hidden-on' : ''}`}
            onClick={entry.onToggle}
            disabled={entry.toggleDisabled}
            aria-label={entry.toggleLabel}
            aria-pressed={entry.hidden}
            title={entry.toggleTitle}
          >
            <Icon name={entry.hidden ? 'eyeOff' : 'eye'} size={16} />
          </button>
          {entry.onDelete && entry.deleteLabel && (
            <button
              type="button"
              className="sidebar-action sidebar-action-delete"
              onClick={entry.onDelete}
              aria-label={entry.deleteLabel}
              title={entry.deleteLabel}
            >
              <Icon name="trash" size={15} />
            </button>
          )}
        </div>
      </div>
    );
  };

  const hasFilter = q.length > 0;
  const draggingEntry = draggingId ? entriesById.get(draggingId) : null;

  return (
    <>
      <div className="sidebar-scrim" aria-hidden="true" onPointerDown={onClose} />
      <aside
        className="recipe-sidebar"
        aria-label={`${kind === 'recipes' ? '配方' : kind === 'items' ? '物品' : '建筑'}列表`}
        data-library-kind={kind}
        data-library-category={categoryId ?? 'uncategorized'}
      >
        <div className="sidebar-tools">
          <div className="overview-search sidebar-search">
            <Icon name="search" size={15} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={meta.searchPlaceholder}
              aria-label={meta.searchLabel}
              spellCheck={false}
            />
            {query && (
              <button type="button" className="search-clear" onClick={() => setQuery('')} aria-label="清空搜索">
                <Icon name="close" size={13} />
              </button>
            )}
          </div>
        </div>

        <div className="sidebar-list-head">
          {editingGroupId && currentCategory && editingGroupId === currentCategory.id ? (
            <input
              className="library-group-name-input"
              value={groupDraft}
              autoFocus
              maxLength={40}
              aria-label="分类名称"
              onChange={(event) => setGroupDraft(event.target.value)}
              onBlur={commitRename}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  commitRename();
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  setEditingGroupId(null);
                }
              }}
              onFocus={(event) => event.currentTarget.select()}
            />
          ) : (
            <span className="sidebar-current-category">
              <span className="sidebar-current-category-name">
                {hasFilter ? '搜索结果' : currentCategory ? currentCategory.name : '未分类'}
              </span>
              {currentCategory && !hasFilter && (
                <span className="library-group-actions">
                  <button
                    type="button"
                    className="sidebar-action"
                    onClick={() => beginRename(currentCategory.id)}
                    aria-label={`重命名分类「${currentCategory.name}」`}
                    title="重命名分类"
                  >
                    <Icon name="edit" size={13} />
                  </button>
                  <button
                    type="button"
                    className="sidebar-action sidebar-action-delete"
                    onClick={handleDeleteGroup}
                    aria-label={`删除分类「${currentCategory.name}」`}
                    title="删除分类（卡片会回到未分类）"
                  >
                    <Icon name="trash" size={13} />
                  </button>
                </span>
              )}
            </span>
          )}
          {!hasFilter && (
            <button
              type="button"
              className="sidebar-new-group"
              onClick={handleCreateGroup}
              aria-label="新建分类"
              title="新建分类"
            >
              <Icon name="plus" size={12} />
              新建分类
            </button>
          )}
        </div>

        <div className="sidebar-list sidebar-groups">
          {hasFilter &&
            (filteredEntries.length > 0 ? (
              filteredEntries.map((entry) => renderEntry(entry))
            ) : (
              <div className="sidebar-empty">
                <Icon name="search" size={22} />
                <strong>没有找到匹配的{kind === 'recipes' ? '配方' : kind === 'items' ? '物品' : '建筑'}</strong>
                <span>换个关键词，或者直接添加一个新的。</span>
              </div>
            ))}

          {!hasFilter && (
            <>
              {categoryEntries.map((entry) => renderEntry(entry))}
              {categoryEntries.length === 0 && (
                <div className="sidebar-empty">
                  <Icon name={meta.emptyIcon} size={22} />
                  <strong>
                    {currentCategory ? `「${currentCategory.name}」还没有卡片` : '当前分类还没有卡片'}
                  </strong>
                  <span>
                    {kind === 'recipes'
                      ? '点击下方「添加配方」放下第一道配方，或用卡片上的文件夹按钮把已有卡片移到这里。'
                      : kind === 'items'
                        ? '点击下方「添加物品」，或用卡片上的文件夹按钮把已有卡片移到这里。'
                        : '点击下方「添加建筑」，或用卡片上的文件夹按钮把已有卡片移到这里。'}
                  </span>
                </div>
              )}
            </>
          )}
        </div>

        <div className="sidebar-bottom">
          <button type="button" className="btn btn-primary sidebar-add" data-add-kind={kind} onClick={addAction}>
            <Icon name="plus" size={16} strokeWidth={2.2} />
            <span>{meta.addLabel}</span>
            {kind === 'recipes' && <kbd>N</kbd>}
          </button>
        </div>

        <div className="sidebar-foot">
          <Icon name="info" size={14} />
          <span>{meta.footer}</span>
        </div>
      </aside>

      {draggingEntry &&
        createPortal(
          <div
            className="library-drag-ghost"
            style={{ left: dragPoint.x + 16, top: dragPoint.y + 12 } as CSSProperties}
            aria-hidden="true"
          >
            <span className="library-drag-ghost-icon" style={{ '--accent': draggingEntry.accent } as CSSProperties}>
              <Icon name={draggingEntry.icon} size={14} />
            </span>
            <span className="library-drag-ghost-title">{draggingEntry.title}</span>
            {dropIntent && <span className="library-drag-ghost-hint">松开以放置</span>}
          </div>,
          document.body,
        )}
    </>
  );
}
