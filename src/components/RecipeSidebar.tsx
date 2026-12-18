import { useMemo, useState, type CSSProperties } from 'react';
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
import { Icon, buildingIcon, type IconName } from './Icon';

type SidebarTab = 'recipes' | 'items' | 'buildings';

const TABS: { id: SidebarTab; label: string; addLabel: string }[] = [
  { id: 'recipes', label: '配方', addLabel: '添加配方' },
  { id: 'items', label: '物品', addLabel: '添加物品' },
  { id: 'buildings', label: '建筑', addLabel: '添加建筑' },
];

export interface RecipeSidebarProps {
  doc: RecipeDoc;
  selectedId: string | null;
  selectedItemKey: string | null;
  selectedBuildingKey: string | null;
  onClose: () => void;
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

/**
 * 左侧资源库：在「配方」「物品」「建筑」三个页签之间切换。
 * 配方与物品都可以定位、隐藏/显示；物品和建筑可以手动添加；
 * 没有配方引用的手动物品 / 建筑可以删除。
 */
export function RecipeSidebar({
  doc,
  selectedId,
  selectedItemKey,
  selectedBuildingKey,
  onClose,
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
  const [tab, setTab] = useState<SidebarTab>('recipes');
  const recipes = doc.recipes;
  const items = doc.items;
  const buildings = doc.buildings ?? [];

  const filters = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    const matchRecipes = q
      ? doc.recipes.filter((recipe) =>
          [
            recipe.title,
            recipe.building,
            ...recipe.inputs.map((stack) => stack.item),
            ...recipe.outputs.map((stack) => stack.item),
          ]
            .join(' ')
            .toLocaleLowerCase()
            .includes(q),
        )
      : doc.recipes;
    const matchItems = q
      ? doc.items.filter((item) => item.name.toLocaleLowerCase().includes(q))
      : doc.items;
    const matchBuildings = q
      ? (doc.buildings ?? []).filter((building) => building.name.toLocaleLowerCase().includes(q))
      : doc.buildings ?? [];
    return { recipes: matchRecipes, items: matchItems, buildings: matchBuildings };
  }, [doc, query]);

  const visibleCounts = {
    recipes: recipes.filter((recipe) => isRecipeVisible(recipe, doc)).length,
    items: items.filter((item) => isItemCardVisible(doc, item)).length,
    buildings: buildings.filter((building) => building.hidden !== true).length,
  };
  const totalForTab = { recipes: recipes.length, items: items.length, buildings: buildings.length };
  const hiddenForTab = {
    recipes: totalForTab.recipes - visibleCounts.recipes,
    items: totalForTab.items - visibleCounts.items,
    buildings: totalForTab.buildings - visibleCounts.buildings,
  };
  const activeMeta = TABS.find((entry) => entry.id === tab) ?? TABS[0];
  const filteredCount = filters[tab].length;
  const total = totalForTab[tab];
  const hiddenCount = hiddenForTab[tab];
  const visibleCount = visibleCounts[tab];

  const addAction = tab === 'recipes' ? onAddRecipe : tab === 'items' ? onAddItem : onAddBuilding;
  const searchPlaceholder =
    tab === 'recipes' ? '搜索配方、建筑或物料…' : tab === 'items' ? '搜索物品…' : '搜索建筑…';
  const listLabel = tab === 'recipes' ? '全部配方' : tab === 'items' ? '全部物品' : '全部建筑';
  const searchLabel = tab === 'recipes' ? '搜索配方' : tab === 'items' ? '搜索物品' : '搜索建筑';
  const footerHint =
    tab === 'recipes'
      ? '眼睛按钮只控制画布上的显示与隐藏，不会删除配方；隐藏的配方会保留在列表里。'
      : tab === 'items'
        ? '物品卡片按物品名自动对应。隐藏物品会收起卡片和与它相连的物料线，不会删除配方里的原料 / 产物。'
        : '隐藏建筑会一起隐藏属于它的配方卡片；显示后，之前单独隐藏的配方仍然保持隐藏。';

  const switchTab = (next: SidebarTab) => {
    setTab(next);
    setQuery('');
  };

  return (
    <>
      <div className="sidebar-scrim" aria-hidden="true" onPointerDown={onClose} />
      <aside className="recipe-sidebar" aria-label="配方、物品与建筑资源库">
        <div className="sidebar-head">
          <div>
            <div className="panel-eyebrow">PRODUCTION LIBRARY</div>
            <h2 className="sidebar-title">
              {activeMeta.label}
              <span className="sidebar-count" title={`共 ${total} 个${activeMeta.label}`}>
                {total}
              </span>
            </h2>
          </div>
          <button
            type="button"
            className="icon-btn sidebar-collapse"
            onClick={onClose}
            aria-label="收起配方栏"
            title="收起配方栏"
          >
            <Icon name="chevronLeft" size={18} />
          </button>
        </div>

        <div className="sidebar-tabs" role="tablist" aria-label="资源库分类">
          {TABS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={tab === entry.id}
              className={`sidebar-tab ${tab === entry.id ? 'is-active' : ''}`}
              data-sidebar-tab={entry.id}
              onClick={() => switchTab(entry.id)}
            >
              <span>{entry.label}</span>
              <span className="sidebar-tab-count">{totalForTab[entry.id]}</span>
            </button>
          ))}
        </div>

        <div className="sidebar-tools">
          <button
            type="button"
            className="btn btn-primary sidebar-add"
            data-add-kind={tab}
            onClick={addAction}
          >
            <Icon name="plus" size={16} strokeWidth={2.2} />
            <span>{activeMeta.addLabel}</span>
            {tab === 'recipes' && <kbd>N</kbd>}
          </button>
          <div className="overview-search sidebar-search">
            <Icon name="search" size={15} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={searchPlaceholder}
              aria-label={searchLabel}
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
          <span>{query.trim() ? '搜索结果' : listLabel}</span>
          <span className="sidebar-list-count">
            {query.trim()
              ? `${filteredCount} / ${total}`
              : `${visibleCount} 个显示中${hiddenCount > 0 ? ` · ${hiddenCount} 个已隐藏` : ''}`}
          </span>
        </div>

        <div className="sidebar-list">
          {tab === 'recipes' &&
            filters.recipes.map((recipe) => {
              const title = recipe.title.trim() || '未命名配方';
              const isHidden = !isRecipeVisible(recipe, doc);
              const buildingIsHidden = isBuildingHidden(doc, recipe.building);
              const inputs = recipe.inputs.map((s) => s.item.trim()).filter(Boolean).join(' + ') || '起点';
              const outputs = recipe.outputs.map((s) => s.item.trim()).filter(Boolean).join(' + ') || '—';
              return (
                <div
                  key={recipe.id}
                  className={[
                    'sidebar-item',
                    selectedId === recipe.id ? 'is-selected' : '',
                    isHidden ? 'is-hidden' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  data-sidebar-recipe-id={recipe.id}
                  style={
                    {
                      '--accent': buildingColor(recipe.building, buildingOverride(doc, recipe.building).color),
                    } as CSSProperties
                  }
                >
                  <button
                    type="button"
                    className="sidebar-item-main"
                    onClick={() => onSelectRecipe(recipe.id)}
                    aria-label={`${isHidden ? '显示并编辑' : '定位并编辑'}配方「${title}」`}
                    title={isHidden ? '点击恢复显示，并在画布中定位' : '点击在画布中定位并编辑'}
                  >
                    <span className="library-icon">
                      <Icon
                        name={
                          (buildingOverride(doc, recipe.building).icon as IconName) ??
                          buildingIcon(recipe.building)
                        }
                        size={15}
                      />
                    </span>
                    <span className="sidebar-item-text">
                      <span className="sidebar-item-title-row">
                        <span className="sidebar-item-title">{title}</span>
                        {isHidden && (
                          <span className="sidebar-hidden-tag">
                            {buildingIsHidden ? '建筑已隐藏' : '已隐藏'}
                          </span>
                        )}
                      </span>
                      <span className="sidebar-item-sub">
                        {recipe.building.trim() || '未指定建筑'} · {formatNumber(recipe.duration)} 秒/批
                      </span>
                      <span className="sidebar-item-flow">
                        <span>{inputs}</span>
                        <Icon name="arrowRight" size={11} />
                        <span className="flow-out">{outputs}</span>
                      </span>
                    </span>
                  </button>
                  <div className="sidebar-item-actions">
                    <button
                      type="button"
                      className={`sidebar-action ${isHidden ? 'is-hidden-on' : ''}`}
                      onClick={() => onToggleRecipeHidden(recipe.id)}
                      disabled={buildingIsHidden}
                      aria-label={
                        buildingIsHidden
                          ? `显示配方「${title}」（请先在建筑页签显示所属建筑）`
                          : isHidden
                            ? `显示配方「${title}」`
                            : `隐藏配方「${title}」`
                      }
                      aria-pressed={isHidden}
                      title={
                        buildingIsHidden
                          ? '所属建筑已隐藏；请到「建筑」页签显示它'
                          : isHidden
                            ? '在画布上重新显示'
                            : '在画布上隐藏（不会删除配方）'
                      }
                    >
                      <Icon name={isHidden ? 'eyeOff' : 'eye'} size={16} />
                    </button>
                    <button
                      type="button"
                      className="sidebar-action sidebar-action-delete"
                      onClick={() => onDeleteRecipe(recipe.id)}
                      aria-label={`删除配方「${title}」`}
                      title="删除配方"
                    >
                      <Icon name="trash" size={15} />
                    </button>
                  </div>
                </div>
              );
            })}

          {tab === 'items' &&
            filters.items.map((item) => {
              const name = item.name.trim() || '未命名物料';
              const explicitHidden = item.hidden === true;
              const hasVisibleUsage = itemHasVisibleUsage(doc, item.key);
              const autoHidden = !explicitHidden && item.manual !== true && !hasVisibleUsage;
              const shown = isItemCardVisible(doc, item);
              const isHidden = !shown;
              const users = doc.recipes.filter((recipe) => recipeUsesItem(recipe, item.key));
              const producerNames = users
                .filter((recipe) =>
                  recipe.outputs.some((stack) => normalizeItem(stack.item) === item.key),
                )
                .map((recipe) => recipe.title.trim() || '未命名配方');
              const consumerNames = users
                .filter((recipe) =>
                  recipe.inputs.some((stack) => normalizeItem(stack.item) === item.key),
                )
                .map((recipe) => recipe.title.trim() || '未命名配方');
              const canDelete = users.length === 0;
              return (
                <div
                  key={item.key}
                  className={[
                    'sidebar-item',
                    'sidebar-item-item',
                    selectedItemKey === item.key ? 'is-selected' : '',
                    isHidden ? 'is-hidden' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  data-sidebar-item-key={item.key}
                  style={
                    { '--accent': itemColor(item.name, itemOverride(doc, item.key).color) } as CSSProperties
                  }
                >
                  <button
                    type="button"
                    className="sidebar-item-main"
                    onClick={() => onSelectItem(item.key)}
                    aria-label={`${isHidden ? '显示并定位' : '定位并查看'}物品「${name}」`}
                    title={isHidden ? '点击恢复显示，并在画布中定位物品卡片' : '点击在画布中定位并查看物品卡片'}
                  >
                    <span className="library-icon">
                      <Icon name="box" size={15} />
                    </span>
                    <span className="sidebar-item-text">
                      <span className="sidebar-item-title-row">
                        <span className="sidebar-item-title">{name}</span>
                        {autoHidden ? (
                          <span className="sidebar-hidden-tag">随配方隐藏</span>
                        ) : explicitHidden ? (
                          <span className="sidebar-hidden-tag">已隐藏</span>
                        ) : null}
                      </span>
                      <span className="sidebar-item-sub">
                        {users.length > 0
                          ? `物品卡片 · 被 ${users.length} 个配方使用`
                          : '独立物品卡片 · 未连接配方'}
                        {item.manual === true ? ' · 手动添加' : ''}
                      </span>
                      <span className="sidebar-item-flow">
                        <span>产出 {producerNames.length > 0 ? producerNames.join('、') : '—'}</span>
                        <Icon name="arrowRight" size={11} />
                        <span className="flow-out">用于 {consumerNames.length > 0 ? consumerNames.join('、') : '—'}</span>
                      </span>
                    </span>
                  </button>
                  <div className="sidebar-item-actions">
                    <button
                      type="button"
                      className={`sidebar-action ${isHidden ? 'is-hidden-on' : ''}`}
                      onClick={() => onToggleItemHidden(item.key)}
                      disabled={autoHidden}
                      aria-label={
                        autoHidden
                          ? `物品「${name}」随配方隐藏`
                          : explicitHidden
                            ? `显示物品「${name}」`
                            : `隐藏物品「${name}」`
                      }
                      aria-pressed={isHidden}
                      title={
                        autoHidden
                          ? '随相关配方隐藏；请到「配方」或「建筑」页签显示它们'
                          : explicitHidden
                            ? '在画布上重新显示物品卡片'
                            : '隐藏物品卡片和与它相连的物料线（不会删除配方里的原料 / 产物）'
                      }
                    >
                      <Icon name={isHidden ? 'eyeOff' : 'eye'} size={16} />
                    </button>
                    {canDelete && (
                      <button
                        type="button"
                        className="sidebar-action sidebar-action-delete"
                        onClick={() => onDeleteItem(item.key)}
                        aria-label={`删除物品「${name}」`}
                        title="删除没有被任何配方引用的独立物品"
                      >
                        <Icon name="trash" size={15} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}

          {tab === 'buildings' &&
            filters.buildings.map((building) => {
              const name = building.name.trim() || '未指定建筑';
              const isHidden = building.hidden === true;
              const users = doc.recipes.filter((recipe) => buildingKey(recipe.building) === building.key);
              const hiddenRecipes = users.filter((recipe) => !isRecipeVisible(recipe, doc)).length;
              const canDelete = users.length === 0;
              const titles = users.map((recipe) => recipe.title.trim() || '未命名配方');
              return (
                <div
                  key={building.key}
                  className={[
                    'sidebar-item',
                    'sidebar-item-building',
                    selectedBuildingKey === building.key ? 'is-selected' : '',
                    isHidden ? 'is-hidden' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  data-sidebar-building-key={building.key}
                  style={
                    { '--accent': buildingColor(building.name, building.color) } as CSSProperties
                  }
                >
                  <button
                    type="button"
                    className="sidebar-item-main"
                    onClick={() => onSelectBuilding(building.key)}
                    aria-label={`${isHidden ? '显示并查看' : '查看'}建筑「${name}」`}
                    title={isHidden ? '点击恢复显示，并查看这个建筑' : '点击查看这个建筑及其配方'}
                  >
                    <span className="library-icon">
                      <Icon
                        name={(building.icon as IconName) ?? buildingIcon(building.name)}
                        size={15}
                      />
                    </span>
                    <span className="sidebar-item-text">
                      <span className="sidebar-item-title-row">
                        <span className="sidebar-item-title">{name}</span>
                        {isHidden && <span className="sidebar-hidden-tag">已隐藏</span>}
                      </span>
                      <span className="sidebar-item-sub">
                        {users.length > 0
                          ? `${users.length} 个配方 · 共用这一配色${hiddenRecipes > 0 ? ` · ${hiddenRecipes} 个已隐藏` : ''}`
                          : '暂无配方 · 给配方填上这个建筑即可选用'}
                        {building.manual === true ? ' · 手动添加' : ''}
                      </span>
                      <span className="sidebar-item-flow">
                        <span>{titles.length > 0 ? titles.join('、') : isHidden ? '隐藏建筑及其配方' : '等待配方使用'}</span>
                      </span>
                    </span>
                  </button>
                  <div className="sidebar-item-actions">
                    <button
                      type="button"
                      className={`sidebar-action ${isHidden ? 'is-hidden-on' : ''}`}
                      onClick={() => onToggleBuildingHidden(building.key)}
                      aria-label={isHidden ? `显示建筑「${name}」` : `隐藏建筑「${name}」`}
                      aria-pressed={isHidden}
                      title={isHidden ? '显示建筑及属于它的配方卡片' : '隐藏建筑及属于它的全部配方卡片'}
                    >
                      <Icon name={isHidden ? 'eyeOff' : 'eye'} size={16} />
                    </button>
                    {canDelete && (
                      <button
                        type="button"
                        className="sidebar-action sidebar-action-delete"
                        onClick={() => onDeleteBuilding(building.key)}
                        aria-label={`删除建筑「${name}」`}
                        title="删除暂无配方使用的建筑"
                      >
                        <Icon name="trash" size={15} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}

          {filteredCount === 0 && (
            <div className="sidebar-empty">
              <Icon
                name={
                  total === 0
                    ? tab === 'recipes'
                      ? 'book'
                      : tab === 'items'
                        ? 'box'
                        : 'factory'
                    : 'search'
                }
                size={22}
              />
              <strong>
                {total === 0
                  ? tab === 'recipes'
                    ? '还没有配方'
                    : tab === 'items'
                      ? '还没有物品'
                      : '还没有建筑'
                  : tab === 'recipes'
                    ? '没有找到匹配的配方'
                    : tab === 'items'
                      ? '没有找到匹配的物品'
                      : '没有找到匹配的建筑'}
              </strong>
              <span>
                {total === 0
                  ? tab === 'recipes'
                    ? '点击上方「添加配方」，放下第一道配方。'
                    : tab === 'items'
                      ? '点击上方「添加物品」，或先在配方里写一个原料 / 产物。'
                      : '点击上方「添加建筑」，或在配方里填写生产建筑。'
                  : '换个关键词，或者直接添加一个新的。'}
              </span>
            </div>
          )}
        </div>

        <div className="sidebar-foot">
          <Icon name="info" size={14} />
          <span>{footerHint}</span>
        </div>
      </aside>
    </>
  );
}
