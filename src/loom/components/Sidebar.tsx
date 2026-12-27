import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Icon, type IconName } from '../Icon';
import {
  BUILDING_TYPE,
  ITEM_TYPE,
  RECIPE_TYPE,
  elementLabelFor,
  formatFieldValue,
  getType,
  orderedElementNames,
  typeColor,
} from '../schema';
import {
  RESOURCE_CONFIG_KEY,
  isResourceElementInSubcategory,
  resourceCategoryLabelFor,
} from '../resource';
import type { CommitResult, ElementRef, IconRef, LoomDoc } from '../types';
import { useT } from '../i18n';
import { IconDisplay, defaultLibraryIconForType } from './IconChoice';
import { Button } from '../ui';

export interface SidebarSubcategory {
  key: string;
  label: string;
  /** 仅真实小类可重命名和删除；「配置」入口固定只读。 */
  editable: boolean;
}

/** 左栏元素列表。契约见 plan-v2 第 8 节。 */
export interface SidebarProps {
  doc: LoomDoc;
  /** 当前编辑的选择类型名称。 */
  typeName: string;
  /** 当前页可见的元素名称集合。 */
  visible: Set<string>;
  /** 当前类型在当前页是否显示为卡片（每页独立，由头部眼睛按钮切换）。 */
  typeVisible: boolean;
  selected: ElementRef | null;
  onSelect(ref: ElementRef): void;
  onAdd(): void;
  onToggleVisible(ref: ElementRef): void;
  onDelete(ref: ElementRef): void;
  /** 打开当前类型的字段 / 卡片设置。 */
  onOpenSettings(): void;
  /** 切换当前类型在当前页的卡片显隐（不影响其它标签页与元素级显隐）。 */
  onToggleTypeVisible(): void;
  /** 资源库大类模式下的当前小类（真实小类或「配置」入口）；enum 模式或未启用资源库层级时为空。 */
  subcategory?: SidebarSubcategory | null;
  /** 重命名真实小类；返回 CommitResult 以显示行内错误。 */
  onRenameSubcategory?: (next: string) => CommitResult;
  /** 删除真实小类。 */
  onDeleteSubcategory?: () => void;
  /** 工程目录（用于解析 file 来源的类型图标 / 元素图标）；缺省 ''。 */
  projectDir?: string;
  /**
   * 外部定位 token（隐藏引用目标导航时由 App 递增）：变化时清空本地搜索，
  * 并在目标行渲染后把它滚入视口；普通选中 / 切换类型不递增。
   */
  focusVersion?: number;
  /** 本次定位 token 已被消费（滚动完成或确认目标行不存在）；App 据此清零 token。 */
  onFocusHandled?(): void;
  onClose(): void;
}

interface SidebarRow {
  name: string;
  /** 当前显示语言下的元素显示名（数据 / 引用 / 事件仍用 name）。 */
  displayName: string;
  /** 卡片字段摘要（最多 2 个字段），没有可读值时回退为字段计数。 */
  summary: string;
  /** 名称 + 全部卡片字段摘要，供搜索匹配。 */
  searchText: string;
  /** 元素自定义图标；缺省时沿用类型默认图标。 */
  icon?: IconRef;
}

const ADD_LABELS: Record<string, string> = {
  [ITEM_TYPE]: '添加物品',
  [RECIPE_TYPE]: '添加配方',
  [BUILDING_TYPE]: '添加建筑',
};

/** 底部添加按钮文字：主类型用固定文案，其它类型过长时退化为「添加元素」。 */
function addButtonLabel(
  typeName: string,
  t: (source: string, params?: Record<string, string | number>) => string,
): string {
  const preset = ADD_LABELS[typeName];
  if (preset) return t(preset);
  const label = `添加${typeName}`;
  return label.length > 8 ? t('添加元素') : t('添加{type}', { type: typeName });
}

function typeIcon(typeName: string): IconName {
  if (typeName === ITEM_TYPE) return 'box';
  if (typeName === RECIPE_TYPE) return 'book';
  if (typeName === BUILDING_TYPE) return 'factory';
  return 'box';
}

/**
 * 元素列表：
 * - 头部：类型色点 + 类型名 + 元素数量 + 靠右的当前页显隐眼睛与齿轮设置按钮；
 * - 搜索：按元素名与卡片字段摘要过滤；
 * - 列表：点主体选中，眼睛切换本页显隐，垃圾桶删除；
 * - 底部：添加元素。
 */
export function Sidebar({
  doc,
  typeName,
  visible,
  typeVisible,
  selected,
  onSelect,
  onAdd,
  onToggleVisible,
  onDelete,
  onOpenSettings,
  onToggleTypeVisible,
  subcategory = null,
  onRenameSubcategory,
  onDeleteSubcategory,
  projectDir = '',
  focusVersion = 0,
  onFocusHandled,
  onClose,
}: SidebarProps) {
  const t = useT();
  const noFieldsLabel = t('无字段');
  const [query, setQuery] = useState('');
  const [pendingFocus, setPendingFocus] = useState(0);
  const selectedRowRef = useRef<HTMLDivElement | null>(null);
  const [editingSub, setEditingSub] = useState(false);
  const [subDraft, setSubDraft] = useState('');
  const [subError, setSubError] = useState<string | null>(null);

  // 切换选择类型时清空搜索，避免把上一个类型的过滤条件带过来。
  useEffect(() => {
    setQuery('');
  }, [typeName]);

  // 切换小类/类型时退出小类重命名，避免把草稿带到另一个分类。
  useEffect(() => {
    setEditingSub(false);
    setSubError(null);
  }, [typeName, subcategory?.key]);

  const type = getType(doc, typeName);
  const color = type ? typeColor(type.name, type.builtin) : 'var(--accent)';
  const icon = typeIcon(typeName);
  const headerIcon: IconRef =
    type?.icon ?? { source: 'library', value: defaultLibraryIconForType(typeName) };
  const addLabel = addButtonLabel(typeName, t);

  const rows = useMemo<SidebarRow[]>(() => {
    if (!type) return [];
    const fieldByName = new Map(type.fields.map((field) => [field.name, field]));
    return orderedElementNames(type)
      .filter((name) =>
        subcategory ? isResourceElementInSubcategory(doc, typeName, name, subcategory.key) : true,
      )
      .map((name) => {
      const element = type.elements[name];
      const summaries: string[] = [];
      for (const fieldName of type.cardFields) {
        const field = fieldByName.get(fieldName);
        if (!field) continue;
        const text = formatFieldValue(field, element.values[fieldName], doc).trim();
        if (text) summaries.push(`${field.name} ${text}`);
      }
      const summary = summaries.length
        ? summaries.slice(0, 2).join(' · ')
        : type.fields.length
          ? t('{count} 个字段', { count: type.fields.length })
          : noFieldsLabel;
      return {
        name,
        displayName: elementLabelFor(doc, type, name),
        summary,
        searchText: `${name} ${elementLabelFor(doc, type, name)} ${summaries.join(' ')}`.toLocaleLowerCase(),
        icon: element.icon,
      };
      });
  }, [doc, type, typeName, subcategory, t, noFieldsLabel]);

  const normalizedQuery = query.trim().toLocaleLowerCase();
  const filteredRows = normalizedQuery
    ? rows.filter((row) => row.searchText.includes(normalizedQuery))
    : rows;
  const total = rows.length;
  // 「配置」只列未分类元素：为空不代表该类型没有元素（可能全部已归类），无搜索时保留图标即可，
  // 不再显示会误导的「还没有元素」（头部「配置 N 个」已说明数量）。搜索无匹配仍给出原提示。
  const configEmptyQuiet = subcategory?.key === RESOURCE_CONFIG_KEY && !normalizedQuery;
  const subcategoryDisplayLabel = subcategory
    ? subcategory.editable
      ? resourceCategoryLabelFor(doc, typeName, subcategory.label)
      : subcategory.label
    : '';

  // 隐藏引用目标导航：清空本地搜索，等目标行真正出现在列表里再滚入视口。
  useEffect(() => {
    if (focusVersion <= 0) return;
    setQuery('');
    setPendingFocus(focusVersion);
  }, [focusVersion]);

  useEffect(() => {
    if (pendingFocus <= 0 || pendingFocus !== focusVersion) return;
    if (query !== '') return;
    const row = selectedRowRef.current;
    if (row) {
      row.scrollIntoView({ block: 'nearest' });
      setPendingFocus(0);
      onFocusHandled?.();
      return;
    }
    // 目标行确实不存在（元素已删除 / 选中项不属于当前类型）也消费 token，
    // 避免以后 Sidebar 重挂时再次清搜索或滚动。
    const targetExists =
      selected !== null && selected.type === typeName && Boolean(type?.elements[selected.name]);
    if (targetExists) return;
    setPendingFocus(0);
    onFocusHandled?.();
  }, [
    pendingFocus,
    focusVersion,
    query,
    selected,
    typeName,
    type,
    filteredRows,
    onFocusHandled,
  ]);

  function beginSubRename(): void {
    if (!subcategory?.editable || !onRenameSubcategory) return;
    setSubDraft(subcategory.label);
    setSubError(null);
    setEditingSub(true);
  }

  function cancelSubRename(): void {
    setEditingSub(false);
    setSubError(null);
  }

  function commitSubRename(): void {
    if (!subcategory?.editable || !onRenameSubcategory) return;
    const next = subDraft.trim();
    if (next === subcategory.label) {
      cancelSubRename();
      return;
    }
    if (!next) {
      setSubError(t('小类名称不能为空'));
      return;
    }
    const result = onRenameSubcategory(next);
    if (result.ok) {
      cancelSubRename();
    } else {
      setSubError(result.error || t('重命名小类失败'));
    }
  }

  return (
    <>
      <div className="sidebar-scrim" aria-hidden="true" onClick={onClose} />
      <aside
        className="recipe-sidebar nav-sidebar"
        aria-label={t('{type}列表', { type: typeName })}
        data-testid="sidebar"
        data-current-type={typeName}
      >
        <div className="sidebar-list-head">
          <span className="sidebar-head-type">
            <span
              className="sidebar-head-type-icon"
              style={{ color }}
              aria-hidden="true"
            >
              <IconDisplay icon={headerIcon} size={16} projectDir={projectDir} />
            </span>
            {subcategory ? (
              <>
                {editingSub ? (
                  <input
                    className="input sidebar-subcategory-input"
                    type="text"
                    value={subDraft}
                    maxLength={40}
                    spellCheck={false}
                    data-testid="sidebar-subcategory-input"
                    aria-label={t('小类名称')}
                    aria-invalid={subError ? true : undefined}
                    autoFocus
                    onChange={(event) => {
                      setSubDraft(event.target.value);
                      if (subError) setSubError(null);
                    }}
                    onBlur={commitSubRename}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        commitSubRename();
                      } else if (event.key === 'Escape') {
                        event.preventDefault();
                        event.stopPropagation();
                        cancelSubRename();
                      }
                    }}
                  />
                ) : (
                  <span
                    className="sidebar-head-name"
                    data-testid="sidebar-subcategory"
                    title={subcategoryDisplayLabel}
                  >
                    {subcategoryDisplayLabel}
                  </span>
                )}
                {subcategory.editable && !editingSub && (
                  <>
                    <button
                      type="button"
                      className="sidebar-action sidebar-subcategory-edit"
                      data-testid="sidebar-subcategory-edit"
                      aria-label={t('重命名小类')}
                      title={t('重命名小类')}
                      onClick={beginSubRename}
                    >
                      <Icon name="edit" size={13} />
                    </button>
                    <button
                      type="button"
                      className="sidebar-action sidebar-action-delete sidebar-subcategory-delete"
                      data-testid="sidebar-subcategory-delete"
                      aria-label={t('删除小类')}
                      title={t('删除小类（被元素引用时不能删除）')}
                      onClick={onDeleteSubcategory}
                    >
                      <Icon name="trash" size={13} />
                    </button>
                  </>
                )}
              </>
            ) : (
              <span className="sidebar-head-name" title={typeName}>
                {typeName}
              </span>
            )}
            <span className="sidebar-list-count">{t('{count} 个', { count: total })}</span>
          </span>
          <button
            type="button"
            className={`sidebar-action sidebar-type-visibility${typeVisible ? '' : ' is-hidden-on'}`}
            data-testid="sidebar-toggle-type-visible"
            aria-label={
              typeVisible
                ? t('在当前页隐藏「{type}」', { type: typeName })
                : t('在当前页显示「{type}」', { type: typeName })
            }
            aria-pressed={typeVisible}
            title={typeVisible ? t('在当前页隐藏该选择类型') : t('在当前页显示该选择类型')}
            onClick={onToggleTypeVisible}
          >
            <Icon name={typeVisible ? 'eye' : 'eyeOff'} size={16} />
          </button>
          <button
            type="button"
            className="sidebar-action sidebar-settings"
            data-testid="sidebar-settings"
            aria-label={t('当前分类设置')}
            title={t('当前分类设置（字段与卡片）')}
            onClick={onOpenSettings}
          >
            <Icon name="gear" size={16} />
          </button>
        </div>

        {subError && (
          <div className="field-error sidebar-sub-error" role="alert">
            {subError}
          </div>
        )}

        <div className="sidebar-tools">
          <div className="overview-search sidebar-search">
            <Icon name="search" size={15} />
            <input
              data-testid="sidebar-search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('搜索元素…')}
              aria-label={t('搜索元素')}
              spellCheck={false}
            />
            {query && (
              <button
                type="button"
                className="search-clear"
                aria-label={t('清空搜索')}
                title={t('清空搜索')}
                onClick={() => setQuery('')}
              >
                <Icon name="close" size={13} />
              </button>
            )}
          </div>
        </div>

        <div className="sidebar-list" data-type-visible={typeVisible ? 'true' : 'false'}>
          {filteredRows.map((row) => {
            // 行眼睛只反映元素自身是否出现在本页；类型隐藏由头部眼睛单独表达。
            const hidden = !visible.has(row.name);
            const ref: ElementRef = { type: typeName, name: row.name };
            const isSelected =
              selected !== null && selected.type === typeName && selected.name === row.name;
            return (
              <div
                key={row.name}
                ref={isSelected ? selectedRowRef : undefined}
                className={`sidebar-item${isSelected ? ' is-selected' : ''}${
                  hidden ? ' is-hidden' : ''
                }`}
                data-testid="sidebar-item"
                data-element-type={typeName}
                data-element-name={row.name}
                style={{ '--accent': color } as CSSProperties}
              >
                <button
                  type="button"
                  className="sidebar-item-main"
                  aria-label={t('选择「{name}」', { name: row.displayName })}
                  onClick={() => onSelect(ref)}
                >
                  <span className="library-icon">
                    {row.icon ? (
                      <IconDisplay
                        icon={row.icon}
                        size={16}
                        projectDir={projectDir}
                        className="sidebar-element-icon"
                      />
                    ) : (
                      <Icon name={icon} size={15} />
                    )}
                  </span>
                  <span className="sidebar-item-text">
                    <span className="sidebar-item-title-row">
                      <span className="sidebar-item-title" title={row.displayName}>
                        {row.displayName}
                      </span>
                      {hidden && <span className="sidebar-hidden-tag">{t('未显示')}</span>}
                    </span>
                    <span className="sidebar-item-sub">{row.summary}</span>
                  </span>
                </button>

                <div className="sidebar-item-actions">
                  <button
                    type="button"
                    className={`sidebar-action${hidden ? ' is-hidden-on' : ''}`}
                    data-testid="sidebar-toggle-visible"
                    aria-label={
                      !typeVisible
                        ? hidden
                          ? t('类型已隐藏，标记为显示「{name}」', { name: row.displayName })
                          : t('类型已隐藏，标记为隐藏「{name}」', { name: row.displayName })
                        : hidden
                          ? t('显示「{name}」', { name: row.displayName })
                          : t('隐藏「{name}」', { name: row.displayName })
                    }
                    aria-pressed={!hidden}
                    title={
                      !typeVisible
                        ? t('类型已隐藏：点击仅切换元素标记，显示类型后生效')
                        : hidden
                          ? t('在本页显示该元素')
                          : t('在本页隐藏该元素')
                    }
                    onClick={(event) => {
                      event.stopPropagation();
                      onToggleVisible(ref);
                    }}
                  >
                    <Icon name={hidden ? 'eyeOff' : 'eye'} size={15} />
                  </button>
                  <button
                    type="button"
                    className="sidebar-action sidebar-action-delete"
                    data-testid="sidebar-delete"
                    aria-label={t('删除「{name}」', { name: row.displayName })}
                    title={t('删除「{name}」', { name: row.displayName })}
                    onClick={(event) => {
                      event.stopPropagation();
                      onDelete(ref);
                    }}
                  >
                    <Icon name="trash" size={14} />
                  </button>
                </div>
              </div>
            );
          })}

          {filteredRows.length === 0 && (
            <div className="sidebar-empty">
              <Icon name={normalizedQuery ? 'search' : icon} size={22} />
              {(!configEmptyQuiet || !type) && (
                <strong>
                  {!type
                    ? t('选择类型不存在')
                    : normalizedQuery
                      ? t('没有找到匹配的元素')
                      : t('还没有元素')}
                </strong>
              )}
              {!type && <span>{t('请从左侧重新选择选择类型。')}</span>}
            </div>
          )}
        </div>

        <div className="sidebar-bottom">
          <Button
            variant="primary"
            className="sidebar-add"
            data-testid="sidebar-add"
            disabled={!type}
            aria-label={addLabel}
            onClick={onAdd}
          >
            <Icon name="plus" size={16} strokeWidth={2.2} />
            <span>{addLabel}</span>
          </Button>
        </div>
      </aside>
    </>
  );
}
