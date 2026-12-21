import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../Icon';
import { orderedElementNames, typeColor } from '../schema';
import {
  RESOURCE_ALL_KEY,
  isResourceBigType,
  resourceBigTypes,
  resourceSubcategories,
  type ResourceSubcategory,
} from '../resource';
import type { EnumType, IconRef, LoomDoc } from '../types';
import { useLiftReorder } from '../useLiftReorder';
import { useT } from '../i18n';
import { IconDisplay, defaultLibraryIconForType } from './IconChoice';
// nav.css 与 Sidebar 共用；Rail 常驻，由它负责把补充样式带进应用。
import './nav.css';

export type RailMode = 'resource' | 'enum';

/** 左侧常驻类型按钮列（收起 / 资源库大类展开 / 枚举列表展开）。 */
export interface RailProps {
  doc: LoomDoc;
  /** true = 左栏已打开；false = 显示资源库大类 / 枚举 / 新增大类入口。 */
  expanded: boolean;
  /** resource = 当前在资源库大类下（显示该大类的小类）；enum = 在枚举列表下（只显示自定义枚举类型）。 */
  mode: RailMode;
  /** 当前选中的枚举类型；resource 模式下是某个 primary 类型，enum 模式下是自定义枚举类型。 */
  activeType: string | null;
  /** resource 模式下当前选中的小类 key（全部/某个小类/未分类）。 */
  activeSubcategory: string | null;
  /** 工程目录（用于解析 file 来源的类型图标 / 元素图标）；缺省 ''。 */
  projectDir?: string;
  /** 打开某个资源库大类的全部元素。 */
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
  /** 新增大类按钮：创建一个勾选「在一级菜单中显示」的新类型。 */
  onNewPrimaryType(): void;
  /** 把已有（当前非 primary）类型重新加回一级菜单。 */
  onPromotePrimary(typeName: string): void;
  /** 大类拖拽排序（仅 primary 类型名，按新顺序）。 */
  onReorderPrimary(orderedNames: string[]): void;
  /** 从资源库移除大类（× 按钮）；内置也允许移除。 */
  onRemovePrimary(typeName: string): void;
  /** 小类拖拽排序（仅真实小类元素名，按新顺序；全部/未分类不参与）。 */
  onReorderSubcategories(orderedNames: string[]): void;
  /** 收起左栏 / 返回常驻按钮。 */
  onCollapse(): void;
}

function countElementsOf(type: EnumType | undefined): number {
  return type ? orderedElementNames(type).length : 0;
}

/** 类型图标：优先显式图标，否则按类型名取默认图标。 */
function typeIconRef(type: EnumType): IconRef {
  return type.icon ?? { source: 'library', value: defaultLibraryIconForType(type.name) };
}

/**
 * 左侧按钮列。
 * - 收起：资源库大类（doc.types 中 primary 的类型，可拖拽排序 / 移除）+ 枚举 + 新增大类。
 * - 资源库大类展开：顶部返回 + 该大类的小类列表（全部、分类元素、未分类；真实小类可拖拽排序）+ 新建小类。
 * - 枚举展开：顶部返回 + 仅非内置且非 primary 的自定义枚举类型 + 新建类型。
 */
export function Rail({
  doc,
  expanded,
  mode,
  activeType,
  activeSubcategory,
  projectDir = '',
  onOpenPrimary,
  onOpenEnums,
  onSelectType,
  onSelectSubcategory,
  onCreateSubcategory,
  onNewType,
  onNewPrimaryType,
  onPromotePrimary,
  onReorderPrimary,
  onRemovePrimary,
  onReorderSubcategories,
  onCollapse,
}: RailProps) {
  const t = useT();
  const navRef = useRef<HTMLElement | null>(null);
  const newPrimaryRef = useRef<HTMLButtonElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  /** 弹层用 portal 挂到 body：左栏是滚动/裁剪容器，菜单在里面会被裁掉。 */
  const [menuStyle, setMenuStyle] = useState<CSSProperties | null>(null);

  const primaryTypes = resourceBigTypes(doc);
  const primaryIds = primaryTypes.map((type) => type.name);
  const primaryByName = new Map(primaryTypes.map((type) => [type.name, type]));
  const primaryNameSet = new Set(primaryIds);
  const enumTypes = doc.types.filter(
    (type) => !type.builtin && !primaryNameSet.has(type.name),
  );
  // 可重新加回一级菜单的类型：所有显式 primary=false 的类型（含被移除的内置大类）。
  const promotableTypes = doc.types.filter((type) => type.primary === false);

  const resourceMode = mode === 'resource' && isResourceBigType(doc, activeType);
  const subcategories = resourceMode && activeType ? resourceSubcategories(doc, activeType) : [];
  const realSubNames = subcategories
    .filter((category) => category.kind === 'sub')
    .map((category) => category.key);

  // 「新增大类」菜单：展开左栏或点外部时关闭。
  useEffect(() => {
    if (expanded) setMenuOpen(false);
  }, [expanded]);

  // 打开时按按钮 rect 计算固定定位坐标：菜单向右弹出、底边与按钮对齐，
  // 并保证不越出视口。portal 到 body 后不受 .library-rail 的 overflow 裁剪。
  useLayoutEffect(() => {
    if (!menuOpen) {
      setMenuStyle(null);
      return;
    }
    const button = newPrimaryRef.current;
    if (!button) return;
    const update = () => {
      const rect = button.getBoundingClientRect();
      const width = 220;
      const gap = 10;
      const margin = 8;
      let left = rect.right + gap;
      if (left + width > window.innerWidth - margin) {
        left = Math.max(margin, rect.left - width - gap);
      }
      const spaceAbove = rect.bottom - margin;
      const spaceBelow = window.innerHeight - rect.top - margin;
      // 默认向上展开并把底边对齐按钮；上方空间不足时向下展开。
      if (spaceAbove >= 160 || spaceAbove >= spaceBelow) {
        const maxHeight = Math.max(120, Math.min(420, spaceAbove));
        setMenuStyle({
          position: 'fixed',
          left,
          bottom: window.innerHeight - rect.bottom,
          top: 'auto',
          right: 'auto',
          width,
          maxHeight,
          overflowY: 'auto',
          zIndex: 70,
        });
      } else {
        setMenuStyle({
          position: 'fixed',
          left,
          top: rect.top,
          bottom: 'auto',
          right: 'auto',
          width,
          maxHeight: Math.max(120, Math.min(420, spaceBelow)),
          overflowY: 'auto',
          zIndex: 70,
        });
      }
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest('.rail-new-primary-anchor') && !target?.closest('.rail-primary-menu')) {
        setMenuOpen(false);
      }
    };
    // 左栏滚动后按钮位置会变，直接关闭菜单，避免菜单飘在错误位置。
    const onScroll = (event: Event) => {
      const target = event.target as Element | null;
      if (!target?.closest('.rail-primary-menu')) setMenuOpen(false);
    };
    window.addEventListener('scroll', onScroll, true);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [menuOpen]);

  // 大类拖拽排序（收起态）：ids 仅包含 primary 类型名。
  const {
    drag: primaryDrag,
    displayIds: primaryDisplayIds,
    startDrag: startPrimaryDrag,
    shouldSuppressClick: shouldSuppressPrimaryClick,
  } = useLiftReorder({
    ids: primaryIds,
    axis: 'y',
    containerRef: navRef,
    itemSelector: '.rail-primary',
    dataAttribute: 'data-library-entry-id',
    threshold: 5,
    onCommit: onReorderPrimary,
  });

  // 小类拖拽排序（展开态 resource）：ids 仅包含真实小类名。
  const {
    drag: subDrag,
    displayIds: subDisplayIds,
    startDrag: startSubDrag,
    shouldSuppressClick: shouldSuppressSubClick,
  } = useLiftReorder({
    ids: realSubNames,
    axis: 'y',
    containerRef: navRef,
    itemSelector: '[data-rail-subcategory-id]',
    dataAttribute: 'data-rail-subcategory-id',
    threshold: 5,
    onCommit: onReorderSubcategories,
  });

  if (!expanded) {
    const orderedPrimary = primaryDisplayIds
      .map((name) => primaryByName.get(name))
      .filter((type): type is EnumType => Boolean(type));
    return (
      <nav
        ref={navRef}
        className="library-rail"
        aria-label={t('资源库分类')}
        aria-orientation="vertical"
      >
        {orderedPrimary.map((type) => {
          const lifted = primaryDrag?.id === type.name;
          return (
            <div
              key={type.name}
              className={`rail-primary${lifted ? ' is-dragging' : ''}`}
              data-library-entry-id={type.name}
              data-dragging={lifted ? 'true' : undefined}
            >
              <button
                type="button"
                className="library-rail-btn rail-primary-main"
                data-testid="rail-kind"
                data-rail-kind={type.name}
                data-library-entry-id={type.name}
                aria-label={t('打开{type}列表', { type: type.name })}
                title={t('打开{type}列表', { type: type.name })}
                onPointerDown={(event) => startPrimaryDrag(type.name, event)}
                onClick={() => {
                  if (shouldSuppressPrimaryClick()) return;
                  onOpenPrimary(type.name);
                }}
              >
                <span className="library-rail-icon">
                  <IconDisplay icon={typeIconRef(type)} size={17} projectDir={projectDir} />
                </span>
                <span className="library-rail-label">{type.name}</span>
                <span className="library-rail-count">{countElementsOf(type)}</span>
              </button>
              <button
                type="button"
                className="rail-remove-primary"
                data-testid="rail-remove-primary"
                data-rail-kind={type.name}
                aria-label={t('从资源库移除{type}', { type: type.name })}
                title={t('从资源库移除{type}', { type: type.name })}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  onRemovePrimary(type.name);
                }}
              >
                <Icon name="close" size={10} strokeWidth={2.4} />
              </button>
            </div>
          );
        })}
        <button
          type="button"
          className="library-rail-btn"
          data-testid="rail-kind"
          data-rail-kind="枚举"
          aria-label={t('打开枚举类型列表')}
          title={t('打开枚举类型列表')}
          onClick={onOpenEnums}
        >
          {/* 图标内再挂一个 rail-enum，测试点它也能冒泡触发按钮。 */}
          <span className="library-rail-icon" data-testid="rail-enum">
            <Icon name="list" size={17} />
          </span>
          <span className="library-rail-label">{t('枚举')}</span>
          <span className="library-rail-count">{enumTypes.length}</span>
        </button>
        <div className="menu-anchor rail-new-primary-anchor">
          <button
            ref={newPrimaryRef}
            type="button"
            className={`library-rail-btn rail-new-primary${menuOpen ? ' is-active' : ''}`}
            data-testid="rail-new-primary"
            aria-label={t('新增大类')}
            title={t('新增大类')}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
          >
            <span className="library-rail-icon">
              <Icon name="plus" size={16} />
            </span>
            <span className="library-rail-label">{t('新增大类')}</span>
          </button>
          {menuOpen && menuStyle
            ? createPortal(
                <div
                  className="menu rail-primary-menu"
                  role="menu"
                  aria-label={t('新增大类')}
                  data-testid="rail-primary-menu"
                  style={menuStyle}
                >
              <div className="menu-caption">{t('新增大类')}</div>
              <button
                type="button"
                role="menuitem"
                className="menu-item"
                data-testid="rail-new-primary-item"
                onClick={() => {
                  setMenuOpen(false);
                  onNewPrimaryType();
                }}
              >
                <span className="menu-icon">
                  <Icon name="plus" size={15} />
                </span>
                <span className="menu-text">{t('新建大类')}</span>
              </button>
              {promotableTypes.length > 0 && <div className="menu-sep" />}
              {promotableTypes.length > 0 && (
                <div className="menu-caption">{t('加回已有类型')}</div>
              )}
              {promotableTypes.map((type) => (
                <button
                  key={type.name}
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  data-testid="rail-promote-primary"
                  data-rail-kind={type.name}
                  data-promote-type={type.name}
                  aria-label={t('把{type}加回一级菜单', { type: type.name })}
                  title={t('把{type}加回一级菜单', { type: type.name })}
                  onClick={() => {
                    setMenuOpen(false);
                    onPromotePrimary(type.name);
                  }}
                >
                  <span className="menu-icon">
                    <IconDisplay icon={typeIconRef(type)} size={15} projectDir={projectDir} />
                  </span>
                  <span className="menu-text">{type.name}</span>
                </button>
              ))}
                  {promotableTypes.length === 0 && (
                    <div className="rail-menu-empty">{t('没有可加回的已有类型')}</div>
                  )}
                </div>,
                document.body,
              )
            : null}
        </div>
      </nav>
    );
  }

  const backLabel = resourceMode ? (activeType as string) : t('枚举');

  // 小类显示顺序：全部固定在最前、未分类固定在最后，真实小类按拖拽预览顺序。
  const allCategory = subcategories.find((category) => category.kind === 'all');
  const noneCategory = subcategories.find((category) => category.kind === 'none');
  const subByKey = new Map(
    subcategories
      .filter((category) => category.kind === 'sub')
      .map((category) => [category.key, category]),
  );
  const orderedRealSubs = subDisplayIds
    .map((key) => subByKey.get(key))
    .filter((category): category is ResourceSubcategory => Boolean(category));
  const orderedCategories: ResourceSubcategory[] = [
    ...(allCategory ? [allCategory] : []),
    ...orderedRealSubs,
    ...(noneCategory ? [noneCategory] : []),
  ];

  return (
    <nav
      ref={navRef}
      className="library-rail library-rail-categories"
      aria-label={resourceMode ? t('{type}小类', { type: activeType as string }) : t('枚举类型')}
      aria-orientation="vertical"
      data-rail-mode={resourceMode ? 'resource' : 'enum'}
    >
      <button
        type="button"
        className="library-rail-back"
        data-testid="rail-back"
        aria-label={t('收起左栏')}
        title={t('收起左栏')}
        onClick={onCollapse}
      >
        <Icon name="chevronLeft" size={16} />
        <span className="library-rail-back-label">{backLabel}</span>
      </button>

      {resourceMode ? (
        <>
          <div className="library-rail-category-list">
            {orderedCategories.map((category) => {
              const active = (activeSubcategory ?? RESOURCE_ALL_KEY) === category.key;
              const isReal = category.kind === 'sub';
              const lifted = isReal && subDrag?.id === category.key;
              return (
                <button
                  key={category.key}
                  type="button"
                  className={`library-rail-btn library-rail-category${active ? ' is-active' : ''}${
                    category.kind === 'none' ? ' is-uncategorized' : ''
                  }${lifted ? ' is-dragging' : ''}`}
                  data-testid="rail-subcategory"
                  data-subcategory-key={category.key}
                  data-subcategory-kind={category.kind}
                  data-rail-subcategory-id={isReal ? category.key : undefined}
                  data-dragging={lifted ? 'true' : undefined}
                  aria-pressed={active}
                  aria-label={t('{label}（{count} 个）', {
                    label: category.label,
                    count: category.count,
                  })}
                  title={category.label}
                  onPointerDown={
                    isReal ? (event) => startSubDrag(category.key, event) : undefined
                  }
                  onClick={() => {
                    if (isReal && shouldSuppressSubClick()) return;
                    onSelectSubcategory(category.key);
                  }}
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
            aria-label={t('新建小类')}
            title={t('新建小类')}
            onClick={onCreateSubcategory}
          >
            <span className="library-rail-icon">
              <Icon name="plus" size={16} />
            </span>
            <span className="library-rail-label library-rail-category-name">{t('新建小类')}</span>
          </button>
        </>
      ) : (
        <>
          <div className="library-rail-category-list">
            {enumTypes.map((type) => {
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
                  aria-label={t('{name}（{count} 个元素）', {
                    name: type.name,
                    count,
                  })}
                  title={type.name}
                  onClick={() => onSelectType(type.name)}
                >
                  <span className="library-rail-icon">
                    <IconDisplay icon={typeIconRef(type)} size={16} projectDir={projectDir} />
                  </span>
                  <span className="library-rail-label library-rail-category-name">
                    {type.name}
                  </span>
                  <span className="library-rail-count">{count}</span>
                </button>
              );
            })}
            {enumTypes.length === 0 && (
              <div className="rail-empty-hint" data-testid="rail-enum-empty">
                {t('还没有自定义枚举类型')}
              </div>
            )}
          </div>
          <button
            type="button"
            className="library-rail-btn rail-new-type"
            data-testid="rail-new-type"
            aria-label={t('新建枚举类型')}
            title={t('新建枚举类型')}
            onClick={onNewType}
          >
            <span className="library-rail-icon">
              <Icon name="plus" size={16} />
            </span>
            <span className="library-rail-label library-rail-category-name">{t('新建类型')}</span>
          </button>
        </>
      )}
    </nav>
  );
}
