import { Icon, type IconName } from '../Icon';
import {
  BUILDING_TYPE,
  ITEM_TYPE,
  RECIPE_TYPE,
  getType,
  orderedElementNames,
  typeColor,
} from '../schema';
import {
  RESOURCE_ALL_KEY,
  isResourceBigType,
  resourceSubcategories,
} from '../resource';
import type { LoomDoc } from '../types';
// nav.css 与 Sidebar 共用；Rail 常驻，由它负责把补充样式带进应用。
import './nav.css';

export type RailMode = 'resource' | 'enum';

/** 左侧常驻类型按钮列（收起 / 资源库大类展开 / 枚举列表展开）。 */
export interface RailProps {
  doc: LoomDoc;
  /** true = 左栏已打开；false = 显示物品 / 配方 / 建筑 / 枚举四个入口。 */
  expanded: boolean;
  /** resource = 当前在资源库大类下（显示该大类的小类）；enum = 在枚举列表下（只显示自定义枚举类型）。 */
  mode: RailMode;
  /** 当前选中的枚举类型；resource 模式下是 物品/配方/建筑，enum 模式下是自定义枚举类型。 */
  activeType: string | null;
  /** resource 模式下当前选中的小类 key（全部/某个小类/未分类）。 */
  activeSubcategory: string | null;
  /** 物品 / 配方 / 建筑：打开对应大类的全部元素。 */
  onOpenPrimary(typeName: string): void;
  /** 枚举按钮：打开枚举类型列表。 */
  onOpenEnums(): void;
  /** enum 模式点选自定义枚举类型。 */
  onSelectType(typeName: string): void;
  /** resource 模式点选小类（全部 / 小类 / 未分类）。 */
  onSelectSubcategory(key: string): void;
  /** resource 模式新建一个分类枚举元素（小类）。 */
  onCreateSubcategory(): void;
  /** enum 模式新建枚举类型。 */
  onNewType(): void;
  /** 收起左栏 / 返回常驻按钮。 */
  onCollapse(): void;
}

interface PrimaryEntry {
  typeName: string;
  icon: IconName;
}

const PRIMARY_ENTRIES: PrimaryEntry[] = [
  { typeName: ITEM_TYPE, icon: 'box' },
  { typeName: RECIPE_TYPE, icon: 'book' },
  { typeName: BUILDING_TYPE, icon: 'factory' },
];

function countElements(doc: LoomDoc, typeName: string): number {
  const type = getType(doc, typeName);
  return type ? orderedElementNames(type).length : 0;
}

/**
 * 左侧按钮列。
 * - 收起：物品 / 配方 / 建筑 / 枚举四个常驻按钮。
 * - 资源库大类展开：顶部返回 + 该大类的小类列表（全部、分类元素、未分类）+ 新建小类。
 * - 枚举展开：顶部返回 + 仅自定义枚举类型 + 新建类型。
 */
export function Rail({
  doc,
  expanded,
  mode,
  activeType,
  activeSubcategory,
  onOpenPrimary,
  onOpenEnums,
  onSelectType,
  onSelectSubcategory,
  onCreateSubcategory,
  onNewType,
  onCollapse,
}: RailProps) {
  if (!expanded) {
    return (
      <nav className="library-rail" aria-label="资源库分类" aria-orientation="vertical">
        {PRIMARY_ENTRIES.map((entry) => (
          <button
            key={entry.typeName}
            type="button"
            className="library-rail-btn"
            data-testid="rail-kind"
            data-rail-kind={entry.typeName}
            aria-label={`打开${entry.typeName}列表`}
            title={`打开${entry.typeName}列表`}
            onClick={() => onOpenPrimary(entry.typeName)}
          >
            <span className="library-rail-icon">
              <Icon name={entry.icon} size={17} />
            </span>
            <span className="library-rail-label">{entry.typeName}</span>
            <span className="library-rail-count">{countElements(doc, entry.typeName)}</span>
          </button>
        ))}
        <button
          type="button"
          className="library-rail-btn"
          data-testid="rail-kind"
          data-rail-kind="枚举"
          aria-label="打开枚举类型列表"
          title="打开枚举类型列表"
          onClick={onOpenEnums}
        >
          {/* 图标内再挂一个 rail-enum，测试点它也能冒泡触发按钮。 */}
          <span className="library-rail-icon" data-testid="rail-enum">
            <Icon name="list" size={17} />
          </span>
          <span className="library-rail-label">枚举</span>
          <span className="library-rail-count">
            {doc.types.filter((type) => !type.builtin).length}
          </span>
        </button>
      </nav>
    );
  }

  const resourceMode = mode === 'resource' && isResourceBigType(activeType);
  const backLabel = resourceMode ? (activeType as string) : '枚举';

  return (
    <nav
      className="library-rail library-rail-categories"
      aria-label={resourceMode ? `${activeType}小类` : '枚举类型'}
      aria-orientation="vertical"
      data-rail-mode={resourceMode ? 'resource' : 'enum'}
    >
      <button
        type="button"
        className="library-rail-back"
        data-testid="rail-back"
        aria-label="收起左栏"
        title="收起左栏"
        onClick={onCollapse}
      >
        <Icon name="chevronLeft" size={16} />
        <span className="library-rail-back-label">{backLabel}</span>
      </button>

      {resourceMode ? (
        <>
          <div className="library-rail-category-list">
            {resourceSubcategories(doc, activeType as string).map((category) => {
              const active = (activeSubcategory ?? RESOURCE_ALL_KEY) === category.key;
              return (
                <button
                  key={category.key}
                  type="button"
                  className={`library-rail-btn library-rail-category${active ? ' is-active' : ''}${
                    category.kind === 'none' ? ' is-uncategorized' : ''
                  }`}
                  data-testid="rail-subcategory"
                  data-subcategory-key={category.key}
                  data-subcategory-kind={category.kind}
                  aria-pressed={active}
                  aria-label={`${category.label}（${category.count} 个）`}
                  title={category.label}
                  onClick={() => onSelectSubcategory(category.key)}
                >
                  <span className="library-rail-icon">
                    {category.kind === 'all' ? (
                      <span
                        className="nav-type-dot"
                        style={{ background: typeColor(activeType as string, true) }}
                      />
                    ) : (
                      <Icon
                        name={category.kind === 'none' ? 'layers' : 'folder'}
                        size={15}
                      />
                    )}
                  </span>
                  <span className="library-rail-label library-rail-category-name">
                    {category.label}
                  </span>
                  <span className="library-rail-count">{category.count}</span>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            className="library-rail-btn rail-new-type"
            data-testid="rail-new-subcategory"
            aria-label="新建小类"
            title="新建小类"
            onClick={onCreateSubcategory}
          >
            <span className="library-rail-icon">
              <Icon name="plus" size={16} />
            </span>
            <span className="library-rail-label library-rail-category-name">新建小类</span>
          </button>
        </>
      ) : (
        <>
          <div className="library-rail-category-list">
            {doc.types
              .filter((type) => !type.builtin)
              .map((type) => {
                const active = activeType === type.name;
                const count = orderedElementNames(type).length;
                return (
                  <button
                    key={type.name}
                    type="button"
                    className={`library-rail-btn library-rail-category${active ? ' is-active' : ''}`}
                    data-testid="rail-type"
                    data-enum-type={type.name}
                    aria-pressed={active}
                    aria-label={`${type.name}（${count} 个元素）`}
                    title={type.name}
                    onClick={() => onSelectType(type.name)}
                  >
                    <span className="library-rail-icon">
                      <span
                        className="nav-type-dot"
                        style={{ background: typeColor(type.name, false) }}
                      />
                    </span>
                    <span className="library-rail-label library-rail-category-name">
                      {type.name}
                    </span>
                    <span className="library-rail-count">{count}</span>
                  </button>
                );
              })}
            {doc.types.every((type) => type.builtin) && (
              <div className="rail-empty-hint" data-testid="rail-enum-empty">
                还没有自定义枚举类型
              </div>
            )}
          </div>
          <button
            type="button"
            className="library-rail-btn rail-new-type"
            data-testid="rail-new-type"
            aria-label="新建枚举类型"
            title="新建枚举类型"
            onClick={onNewType}
          >
            <span className="library-rail-icon">
              <Icon name="plus" size={16} />
            </span>
            <span className="library-rail-label library-rail-category-name">新建类型</span>
          </button>
        </>
      )}
    </nav>
  );
}
