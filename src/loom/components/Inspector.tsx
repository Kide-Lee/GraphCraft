/**
 * 通用枚举检查器（右栏 / 双栏模式下的左栏）。
 *
 * 按元素所属枚举类型的字段顺序渲染全部字段控件。两栏共用同一个头部结构
 * （`loom-inspector-head`）与同一套可写字段控件：左侧是 48px 大图标位 + 类型附注 /
 * 名称主体两行（不等高，名称字号更大）+ 紧邻名称的编辑按钮；右侧是按钮组，语言按钮
 * 在双栏对照时右侧显示当前语言代码（如 zh-CN），单栏时只显示图标，点击后展开语言
 * 菜单（所有数据语言可选、当前语言带勾选标记；Esc / 选择后关闭并把焦点还给触发按钮）。
 * - 右栏（`reference !== true`）按钮组：[语言][显隐][删除][关闭]；名称点笔才变成
 *   输入框编辑（Enter / 失焦提交，Esc 取消）；失败显示行内错误并保留标题 / 笔按钮，
 *   可再次点击重试。
 * - 左栏（`reference === true`）只表示左位置：按钮组 [语言][关闭]，不渲染隐藏 / 删除
 *   按钮也不为它们留占位。图标选择、重命名、字段编辑与右栏一样可用（名称 / 图标
 *   是共享数据）。
 * 这里不直接改文档：所有写入都通过 props 回调交给 App，并依据 CommitResult.ok
 * 决定是否回退草稿。
 *
 * 多语言：
 * - 本栏语言由 `language` prop 指定，缺省 `doc.localization.displayLanguage`；
 * - 字段是否多语言由 `isLocalizedField` 判断（文本恒为 true，其它字段看 `localized`）；
 * - 读取用 `localizedValueFor`；提交时只把「本栏语言 + 控件原始新值」交给
 *   `onCommitFieldValue`，由 App 在最新快照上合并完整语言映射（避免双栏同批提交时
 *   用各自渲染时的旧 raw 整映射互相覆盖）；非 localized 字段直接写入共享值。
 * - 双栏时两侧关闭按钮都只退出双栏（由 App 的 onClose 处理）；单栏关闭正常关闭检查器。
 */

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import type {
  CommitResult,
  ElementRef,
  FieldDef,
  FieldType,
  FieldValue,
  IconRef,
  LoomDoc,
  ScalarValue,
} from '../types';
import {
  elementLabelFor,
  getElement,
  getType,
  isLocalizedField,
  localizedValueFor,
  normalizeFieldValue,
  typeColor,
} from '../schema';
import { languageDisplayName, useT } from '../i18n';
import { Icon } from '../Icon';
import { IconDisplay, IconPicker } from './IconChoice';
import { ScalarValueControl } from './fields/ScalarValueControl';
import { ArrayField } from './fields/ArrayField';
import { DictField } from './fields/DictField';
import { FieldRow } from '../ui';
// Vite 负责处理 CSS 副作用导入；`*.css` 的全局类型声明由 lead 的 shell / vite-env 统一提供。
// @ts-ignore -- CSS side-effect import
import './inspector.css';

export interface InspectorProps {
  doc: LoomDoc;
  element: ElementRef;
  visible: boolean;
  /** 文件字段解析根目录（绝对路径、正斜杠）。 */
  projectDir: string;
  /** 项目是否已有 JSON 路径（用于文件字段提示）。 */
  projectSaved: boolean;
  /**
   * 字段写入：`language` 是本栏语言，`value` 是控件产生的本栏原始新值。
   * localized 字段由 App 在最新快照上按语言合并，不能传渲染时组装好的整映射。
   */
  onCommitFieldValue(
    typeName: string,
    elementName: string,
    fieldName: string,
    language: string,
    value: FieldValue,
  ): CommitResult;
  /**
   * 名称提交（带本栏语言，共享数据，两栏都可用）：
   * 主语言时重命名元素键；非主语言时写入 / 清除该语言的名称译文。
   */
  onCommitElementName(typeName: string, elementKey: string, language: string, nextName: string): CommitResult;
  /** 显隐切换；仅右栏渲染该按钮（左栏可不传）。 */
  onToggleVisible?(): void;
  /** 删除；仅右栏渲染该按钮（左栏可不传）。 */
  onDelete?(): void;
  onRevealElement(ref: ElementRef): void;
  onClose(): void;
  /** 本栏语言：右栏是编辑语言，左栏是左栏语言；缺省 displayLanguage。 */
  language?: string;
  /** true = 左栏位置（不渲染隐藏 / 删除按钮与占位；字段 / 名称 / 图标都可写）。 */
  reference?: boolean;
  onLanguageChange?(language: string): void;
  /** 双栏模式下语言按钮显示语言代码，关闭按钮的语义是退出对照（保留右栏卡片与当前编辑语言）。 */
  exitComparison?: boolean;
  /** 选图标（共享数据，两栏都可用）。 */
  onSetElementIcon(typeName: string, elementName: string, icon: IconRef | null): CommitResult;
}

/** 顶层标量控件的 data-testid 前缀（决定 decimal/file/enum 等控件的具体 testid）。 */
function scalarAnchor(type: FieldType): string {
  switch (type) {
    case 'integer':
      return 'field-integer';
    case 'decimal':
      return 'field-decimal';
    case 'string':
      return 'field-string';
    case 'boolean':
      return 'field-switch';
    case 'enum':
      return 'field-enum';
    case 'file':
      return 'field-file';
    case 'color':
      return 'field-color';
    case 'vector3':
      return 'field-vector3';
    default:
      return 'field-value';
  }
}

/**
 * 一行式字段：标题与控件同行，省掉一行的纵向空间。
 *
 * 覆盖：整数 / 小数 / 短文本 / 布尔 / 枚举 / 文件（路径 + 选择器）/
 * 颜色（色块按钮，调色盘点击后展开）/ 三维向量（X/Y/Z 三个输入）。
 * 长文本 textarea、数组与字典的可拖拽列表需要整行宽度，保持纵向的
 * 「标题在上、控件在下」。
 */
function isInlineField(field: FieldDef): boolean {
  switch (field.type) {
    case 'integer':
    case 'decimal':
    case 'boolean':
    case 'enum':
    case 'file':
    case 'color':
    case 'vector3':
      return true;
    case 'string':
      return !field.multiline;
    default:
      return false;
  }
}

/** 数组 / 字典的条目数量；其它字段返回 null。数量显示在字段标题右侧。 */
function collectionCount(field: FieldDef, value: unknown): number | null {
  if (field.type === 'array') return Array.isArray(value) ? value.length : 0;
  if (field.type === 'dict') {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? Object.keys(value as Record<string, unknown>).length
      : 0;
  }
  return null;
}

export function Inspector({
  doc,
  element,
  visible,
  projectDir,
  projectSaved,
  onCommitFieldValue,
  onCommitElementName,
  onToggleVisible,
  onDelete,
  onRevealElement,
  onClose,
  language,
  reference = false,
  onLanguageChange,
  exitComparison = false,
  onSetElementIcon,
}: InspectorProps) {
  const t = useT();
  const type = getType(doc, element.type);
  const elementData = getElement(doc, element);

  const displayLanguage = doc.localization?.displayLanguage ?? 'zh-CN';
  const activeLanguage = language ?? displayLanguage;
  const sourceLanguage =
    doc.localization?.sourceLanguage || doc.localization?.languages?.[0] || displayLanguage;
  // 元素键是主语言名称；本栏显示名按 activeLanguage 解析（缺失回退 displayLanguage / 元素键）。
  const displayName = elementLabelFor(doc, type, element.name, activeLanguage);
  const activeLanguageLabel = languageDisplayName(activeLanguage) || activeLanguage;
  const languageOptions = useMemo(() => {
    const configured =
      Array.isArray(doc.localization?.languages) && doc.localization.languages.length > 0
        ? [...doc.localization.languages]
        : [displayLanguage];
    if (!configured.includes(displayLanguage)) configured.unshift(displayLanguage);
    if (!configured.includes(activeLanguage)) configured.push(activeLanguage);
    return configured;
  }, [doc.localization, displayLanguage, activeLanguage]);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(displayName);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [iconPickerOpen, setIconPickerOpen] = useState(false);
  const [languageMenuOpen, setLanguageMenuOpen] = useState(false);
  const [iconError, setIconError] = useState<string | null>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const languageAnchorRef = useRef<HTMLDivElement>(null);
  const languageButtonRef = useRef<HTMLButtonElement>(null);
  const languageMenuRef = useRef<HTMLDivElement>(null);
  const languageMenuId = useId();
  /** 与 editingName 同步的即时标记：避免提交成功 / 取消后残留的 blur 回调重复提交。 */
  const editingRef = useRef(false);

  useEffect(() => {
    editingRef.current = false;
    setEditingName(false);
    setNameDraft(displayName);
    setRenameError(null);
    setIconError(null);
  }, [element.type, element.name, activeLanguage, sourceLanguage]);

  // 另一栏改了当前语言的名称时，非编辑态同步草稿；编辑中保留用户输入不重置。
  useEffect(() => {
    if (!editingRef.current) setNameDraft(displayName);
  }, [displayName]);

  useEffect(() => {
    setIconPickerOpen(false);
    setLanguageMenuOpen(false);
  }, [element.type, element.name]);

  // 语言切换回调被移除（按钮变为不可用）时，收起已经展开的菜单。
  useEffect(() => {
    if (!onLanguageChange) setLanguageMenuOpen(false);
  }, [onLanguageChange]);

  // 进入编辑后聚焦并全选，方便直接覆盖旧名称。
  useEffect(() => {
    if (!editingName) return;
    const input = nameInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [editingName]);

  // 展开语言菜单后把焦点放到当前语言项（没有匹配时落到第一项），键盘可直接上下选择；
  // 选项列表可滚动，聚焦当前项时浏览器会把当前语言滚到可见区域，保证当前值可辨认。
  useEffect(() => {
    if (!languageMenuOpen) return;
    const menu = languageMenuRef.current;
    if (!menu) return;
    const options = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'));
    const target = options.find((option) => option.getAttribute('aria-checked') === 'true') ?? options[0];
    target?.focus();
  }, [languageMenuOpen]);

  // 点击菜单与触发按钮之外的任何位置时收起语言菜单（对应原生下拉的失焦收起）。
  useEffect(() => {
    if (!languageMenuOpen) return;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node | null;
      if (!target) return;
      if (languageAnchorRef.current?.contains(target)) return;
      setLanguageMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [languageMenuOpen]);

  if (!type || !elementData) return null;

  const startEditing = () => {
    editingRef.current = true;
    setNameDraft(displayName);
    setRenameError(null);
    setEditingName(true);
  };

  const stopEditing = () => {
    editingRef.current = false;
    setEditingName(false);
  };

  /**
   * 提交草稿名称。
   *
   * - `enter`：校验 / 重命名失败时保持编辑态（草稿不丢），用户可以直接改；
   * - `blur`：失败时退出编辑、回退标题并保留行内错误（标题 + 笔按钮仍在，可再点笔重试）。
   */
  const commitName = (source: 'enter' | 'blur') => {
    if (!editingRef.current) return;
    const next = nameDraft.trim();
    if (next === displayName) {
      setNameDraft(displayName);
      setRenameError(null);
      stopEditing();
      return;
    }

    const fail = (message: string) => {
      setRenameError(message);
      if (source === 'blur') {
        setNameDraft(displayName);
        stopEditing();
      }
    };

    // 主语言名称不能为空；非主语言留空表示清除该语言译文并回退主语言名称。
    if (!next && activeLanguage === sourceLanguage) {
      fail(t('元素名称不能为空'));
      return;
    }
    const result = onCommitElementName(element.type, element.name, activeLanguage, next);
    if (!result.ok) {
      fail(result.error || t('重命名失败'));
    } else {
      setRenameError(null);
      setNameDraft(next);
      stopEditing();
    }
  };

  const setElementIcon = (next: IconRef | null) => {
    const result = onSetElementIcon(element.type, element.name, next);
    if (result.ok) {
      setIconError(null);
    } else {
      setIconError(result.error || t('设置图标失败'));
    }
  };

  /** 关闭语言菜单；`returnFocus` 为 true 时把焦点还给触发按钮（Esc / Tab / 选择后）。 */
  const closeLanguageMenu = (returnFocus: boolean) => {
    setLanguageMenuOpen(false);
    if (returnFocus) languageButtonRef.current?.focus({ preventScroll: true });
  };

  /**
   * 选中一种语言：先收起菜单，再提交选择（即使选的是当前语言也提交——上层据此
   * 重新进入已退出的双栏对照），最后把焦点还给触发按钮。
   */
  const chooseLanguage = (code: string) => {
    setLanguageMenuOpen(false);
    onLanguageChange?.(code);
    languageButtonRef.current?.focus({ preventScroll: true });
  };

  /** 语言菜单的键盘操作：↑/↓/Home/End 移动选项，Esc 关闭，Tab 关闭后按正常顺序离开。 */
  const handleLanguageKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!languageMenuOpen) return;
    const menu = languageMenuRef.current;
    if (!menu) return;
    const options = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'));
    if (options.length === 0) return;
    const activeIndex = options.indexOf(document.activeElement as HTMLButtonElement);
    switch (event.key) {
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        closeLanguageMenu(true);
        break;
      case 'Tab':
        // 不拦截 Tab：焦点先回到触发按钮，浏览器默认行为再从它继续前进 / 后退。
        closeLanguageMenu(true);
        break;
      case 'ArrowDown':
        event.preventDefault();
        options[(activeIndex + 1 + options.length) % options.length]?.focus();
        break;
      case 'ArrowUp':
        event.preventDefault();
        options[(activeIndex <= 0 ? options.length : activeIndex) - 1]?.focus();
        break;
      case 'Home':
        event.preventDefault();
        options[0]?.focus();
        break;
      case 'End':
        event.preventDefault();
        options[options.length - 1]?.focus();
        break;
      default:
        break;
    }
  };

  const renderControl = (field: FieldDef): ReactNode => {
    const raw = (elementData.values as Record<string, FieldValue>)[field.name];
    const localized = isLocalizedField(field);
    // 一行式字段的控件落在标题右侧的窄列里，用 compact 让「查看卡片」这类按钮只留图标。
    const inline = isInlineField(field);
    // localized 字段先取出当前语言的值（schema 已按字段规则规范化）；非多语言字段照旧整值规范化。
    const fieldRaw = localized ? localizedValueFor(field, raw, doc, activeLanguage) : raw;
    const normalized = localized ? fieldRaw : normalizeFieldValue(field, raw, doc);
    // 多语言字段的语言徽标已移除，把当前编辑语言保留在控件的可访问名称里。
    const controlLabel = localized ? `${field.name}（${activeLanguage}）` : field.name;
    // 只提交「本栏语言 + 控件原始新值」，绝不在组件里用渲染时 raw 组装整映射；
    // App 在 runMutation 的最新快照上合并，两栏同批提交不会互相覆盖其它语言。
    const commit = (value: FieldValue): CommitResult =>
      onCommitFieldValue(element.type, element.name, field.name, activeLanguage, value);

    if (field.type === 'array') {
      const list = (Array.isArray(normalized) ? normalized : []) as ScalarValue[];
      return (
        <ArrayField
          doc={doc}
          spec={field}
          value={list}
          projectDir={projectDir}
          projectSaved={projectSaved}
          anchorId="field-array"
          ariaLabel={controlLabel}
          language={activeLanguage}
          onCommit={commit}
          onRevealElement={onRevealElement}
        />
      );
    }
    if (field.type === 'dict') {
      const map =
        normalized && typeof normalized === 'object' && !Array.isArray(normalized)
          ? (normalized as Record<string, ScalarValue>)
          : {};
      return (
        <DictField
          doc={doc}
          spec={field}
          value={map}
          projectDir={projectDir}
          projectSaved={projectSaved}
          anchorId="field-dict"
          ariaLabel={controlLabel}
          language={activeLanguage}
          onCommit={commit}
          onRevealElement={onRevealElement}
        />
      );
    }
    const scalar = normalized as ScalarValue;
    return (
      <ScalarValueControl
        spec={field}
        doc={doc}
        value={scalar}
        projectDir={projectDir}
        projectSaved={projectSaved}
        anchorId={scalarAnchor(field.type)}
        revealTestId={field.type === 'enum' ? 'field-reveal' : undefined}
        ariaLabel={controlLabel}
        language={activeLanguage}
        compact={inline}
        inline={inline}
        onCommit={commit}
        onRevealElement={onRevealElement}
      />
    );
  };

  const editorIcon = (
    <IconDisplay
      icon={elementData.icon}
      size={24}
      projectDir={projectDir}
      className="loom-element-icon-glyph"
    />
  );

  // 左栏（reference）只代表左位置：testid 带 reference- 前缀以便双栏 DOM 区分；
  // 字段 / 名称 / 图标的可写能力与右栏相同，不再有只读分支。
  const languageButtonTestId = reference ? 'inspector-reference-language' : 'inspector-language';
  const languageMenuTestId = reference ? 'inspector-reference-language-menu' : 'inspector-language-menu';
  const languageOptionTestId = reference
    ? 'inspector-reference-language-option'
    : 'inspector-language-option';
  const languageCodeTestId = reference ? 'inspector-reference-language-code' : 'inspector-language-code';
  const closeButtonTestId = reference ? 'inspector-reference-close' : 'inspector-close';
  const iconPickerTestId = reference ? 'reference-element-icon-picker' : 'element-icon-picker';
  const iconGlyphTestId = reference ? 'reference-element-icon' : 'element-icon';
  const nameTextTestId = reference ? 'reference-element-name' : 'element-name';
  const nameInputTestId = reference ? 'reference-element-name-input' : 'element-name-input';
  const nameEditTestId = reference ? 'reference-element-name-edit' : 'element-name-edit';
  const nameErrorTestId = reference ? 'reference-element-name-error' : 'element-name-error';
  const iconErrorTestId = reference ? 'reference-element-icon-error' : 'element-icon-error';
  const paneClassName = reference
    ? 'side-panel inspector-panel inspector-panel--reference loom-inspector-reference loom-inspector-panel'
    : 'side-panel inspector-panel loom-inspector-editor loom-inspector-panel';
  const paneTestId = reference ? 'inspector-reference' : 'inspector';
  const paneMode = reference ? 'reference' : 'edit';
  const paneAriaLabel = reference
    ? t('左栏「{name}」', { name: displayName })
    : t('编辑「{name}」', { name: displayName });
  const closeText = exitComparison ? t('退出对照模式') : t('关闭检查器');
  const languageAriaLabel = onLanguageChange
    ? reference
      ? t('对照语言：{language}', { language: activeLanguageLabel })
      : t('编辑语言：{language}', { language: activeLanguageLabel })
    : t('当前语言：{language}（切换不可用）', { language: activeLanguageLabel });
  const languageTitle = onLanguageChange
    ? t('当前语言：{language}，点击切换', { language: activeLanguageLabel })
    : t('当前语言：{language}（切换不可用）', { language: activeLanguageLabel });

  /* ── 共享头部：两栏使用同一 DOM 结构 / 同一 CSS 宽度，仅左栏不渲染隐藏 / 删除 ── */
  const inspectorHead = (
    <div className="panel-head loom-inspector-head">
      <div className="loom-inspector-identity">
        <button
          type="button"
          className="loom-element-icon-btn"
          data-testid={iconPickerTestId}
          onClick={() => setIconPickerOpen(true)}
          aria-label={t('选择元素图标')}
          title={t('选择元素图标')}
          aria-haspopup="dialog"
        >
          <span className="loom-element-icon-glyph" data-testid={iconGlyphTestId} aria-hidden="true">
            {editorIcon}
          </span>
        </button>
        <div className="loom-inspector-head-main">
          <div className="loom-inspector-type-row">
            <span
              className="loom-type-dot"
              style={{ background: typeColor(type.name, type.builtin) }}
              aria-hidden="true"
            />
            <span className="loom-eyebrow-type loom-inspector-type" title={type.name}>
              {type.name}
            </span>
          </div>
          <div className="loom-inspector-title-row">
            <div className="loom-inspector-name-group">
              {editingName ? (
                <input
                  ref={nameInputRef}
                  className="input input-name panel-title-input loom-name-input"
                  type="text"
                  value={nameDraft}
                  maxLength={60}
                  spellCheck={false}
                  data-testid={nameInputTestId}
                  aria-label={t('元素名称')}
                  aria-invalid={renameError ? true : undefined}
                  onChange={(event) => {
                    setNameDraft(event.target.value);
                    if (renameError) setRenameError(null);
                  }}
                  onBlur={() => commitName('blur')}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      commitName('enter');
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      event.stopPropagation();
                      setNameDraft(displayName);
                      setRenameError(null);
                      stopEditing();
                    }
                  }}
                />
              ) : (
                <h2
                  className="panel-title loom-inspector-name"
                  data-testid={nameTextTestId}
                  title={displayName}
                >
                  {displayName}
                </h2>
              )}
              {!editingName && (
                <button
                  type="button"
                  className="icon-btn panel-title-edit loom-title-edit"
                  data-testid={nameEditTestId}
                  onClick={startEditing}
                  aria-label={t('重命名「{name}」', { name: displayName })}
                  title={t('重命名')}
                >
                  <Icon name="edit" size={14} />
                </button>
              )}
            </div>
          </div>
          {renameError && (
            <div className="field-error loom-name-error" data-testid={nameErrorTestId} role="alert">
              {renameError}
            </div>
          )}
          {iconError && (
            <div className="field-error loom-name-error" data-testid={iconErrorTestId} role="alert">
              {iconError}
            </div>
          )}
        </div>
      </div>

      <div className="loom-inspector-actions">
        <div
          ref={languageAnchorRef}
          className="loom-language-anchor"
          onKeyDown={handleLanguageKeyDown}
        >
          <button
            ref={languageButtonRef}
            type="button"
            className={`icon-btn loom-head-btn loom-language-btn${exitComparison ? ' loom-language-btn--with-code' : ''}`}
            data-testid={languageButtonTestId}
            disabled={!onLanguageChange}
            aria-haspopup="menu"
            aria-expanded={languageMenuOpen}
            aria-controls={languageMenuOpen ? languageMenuId : undefined}
            aria-label={languageAriaLabel}
            title={languageTitle}
            onClick={() => {
              if (!onLanguageChange) return;
              setLanguageMenuOpen((open) => !open);
            }}
          >
            <Icon name="languages" size={16} />
            {exitComparison && (
              <span className="loom-language-code" data-testid={languageCodeTestId}>
                {activeLanguage}
              </span>
            )}
          </button>
          {languageMenuOpen && (
            <div
              ref={languageMenuRef}
              id={languageMenuId}
              className="loom-language-menu"
              role="menu"
              aria-label={t('语言')}
              data-testid={languageMenuTestId}
            >
              {languageOptions.map((code) => {
                const active = code === activeLanguage;
                return (
                  <button
                    key={code}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    tabIndex={-1}
                    className={`loom-language-option${active ? ' is-active' : ''}`}
                    data-testid={languageOptionTestId}
                    data-language={code}
                    onClick={() => chooseLanguage(code)}
                  >
                    <span className="loom-language-option-mark" aria-hidden="true">
                      {active && <Icon name="check" size={13} />}
                    </span>
                    <span className="loom-language-option-label">
                      {languageDisplayName(code) || code}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
        {!reference && onToggleVisible && onDelete && (
          <>
            <button
              type="button"
              className="icon-btn loom-head-btn loom-visibility-toggle"
              data-testid="inspector-toggle-visible"
              aria-pressed={visible}
              aria-label={visible ? t('在当前页隐藏这张卡片') : t('在当前页显示这张卡片')}
              title={visible ? t('在当前页隐藏这张卡片') : t('在当前页显示这张卡片')}
              onClick={onToggleVisible}
            >
              <Icon name={visible ? 'eyeOff' : 'eye'} size={16} />
            </button>
            <button
              type="button"
              className="icon-btn loom-head-btn loom-head-btn--danger"
              data-testid="inspector-delete"
              aria-label={t('删除这个元素')}
              title={t('删除这个元素')}
              onClick={onDelete}
            >
              <Icon name="trash" size={16} />
            </button>
          </>
        )}
        <button
          type="button"
          className="icon-btn panel-close loom-close loom-head-btn"
          data-testid={closeButtonTestId}
          aria-label={closeText}
          title={closeText}
          onClick={onClose}
        >
          <Icon name="close" size={16} />
        </button>
      </div>
    </div>
  );

  /* ── 两栏共用的可写面板：reference 只决定左位置 / testid / 无隐藏删除 ── */
  return (
    <aside
      className={paneClassName}
      data-testid={paneTestId}
      data-mode={paneMode}
      aria-label={paneAriaLabel}
      onPointerDownCapture={(event) => {
        if (!renameError) return;
        const target = event.target as HTMLElement | null;
        if (
          target?.closest(`[data-testid="${nameInputTestId}"]`) ||
          target?.closest(`[data-testid="${nameEditTestId}"]`)
        ) {
          return;
        }
        // 改名失败的红字在用户继续操作其它地方后应消失，避免长期残留。
        setRenameError(null);
      }}
    >
      {inspectorHead}

      <div className="panel-body inspector-body loom-inspector-body">
        {type.fields.length === 0 ? (
          <div className="loom-empty-hint">{t('这个选择类型还没有字段，可在左栏齿轮里添加。')}</div>
        ) : (
          <div className="loom-field-list">
            {type.fields.map((field) => {
              const localized = isLocalizedField(field);
              const inline = isInlineField(field);
              const raw = (elementData.values as Record<string, FieldValue>)[field.name];
              const fieldRaw = localized
                ? localizedValueFor(field, raw, doc, activeLanguage)
                : raw;
              const normalized = localized
                ? fieldRaw
                : normalizeFieldValue(field, raw, doc);
              const count = collectionCount(field, normalized);
              // 数组 / 字典的数量放在原类型徽标位置（标题右侧），控件里不再重复。
              return (
                <FieldRow
                  key={`${element.type}\u0000${element.name}\u0000${field.name}`}
                  className="loom-inspector-field"
                  stacked={!inline}
                  label={field.name}
                  labelClassName="loom-field-label"
                  trailing={
                    count !== null ? (
                      reference ? (
                        <span className="loom-field-count" data-testid="reference-field-count">
                          {t('{count} 项', { count })}
                        </span>
                      ) : (
                        <span className="loom-field-count" data-testid="field-count">
                          {t('{count} 项', { count })}
                        </span>
                      )
                    ) : undefined
                  }
                  data-testid="inspector-field"
                  data-field-name={field.name}
                  data-field-type={field.type}
                  data-localized={localized ? 'true' : undefined}
                >
                  {renderControl(field)}
                </FieldRow>
              );
            })}
          </div>
        )}
      </div>

      {iconPickerOpen && (
        <IconPicker
          value={elementData.icon ?? null}
          projectDir={projectDir}
          projectSaved={projectSaved}
          title={t('选择元素图标')}
          onChange={(next) => setElementIcon(next)}
          onClose={() => setIconPickerOpen(false)}
        />
      )}
    </aside>
  );
}
