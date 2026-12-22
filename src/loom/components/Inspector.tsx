/**
 * 通用枚举检查器（右栏）。
 *
 * 按元素所属枚举类型的字段顺序渲染全部字段控件；头部显示类型色点 / 字段数、
 * 元素图标（点击打开 IconPicker）与语言选择器，名称默认是文字标题 + 紧挨标题的
 * 笔形按钮（旧版 .panel-title-row 风格），点笔才变成输入框编辑（Enter / 失焦提交，
 * Esc 取消）；失败显示行内错误并保留标题 / 笔按钮，可再次点击重试。另提供显隐切换、
 * 删除与关闭。这里不直接改文档：所有写入都通过 props 回调交给 App，并依据
 * CommitResult.ok 决定是否回退草稿。
 *
 * 多语言：
 * - 当前编辑语言由 `language` prop 指定，缺省 `doc.localization.displayLanguage`；
 * - 字段是否多语言由 `isLocalizedField` 判断（文本恒为 true，其它字段看 `localized`）；
 * - 读取用 `localizedValueFor`，提交用 `withLocalizedValue` 包回完整语言映射；
 * - `reference === true` 时渲染只读对照栏：只显示标题 / 字段名 / 格式化值，不渲染
 *   任何编辑控件（显隐、删除、重命名、语言选择、选图标等）。
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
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
  formatFieldValue,
  getElement,
  getType,
  isLocalizedField,
  localizedValueFor,
  normalizeFieldValue,
  typeColor,
  withLocalizedValue,
} from '../schema';
import { normalizeColor } from '../color';
import { languageDisplayName, useT } from '../i18n';
import { Icon } from '../Icon';
import { IconDisplay, IconPicker } from './IconChoice';
import { ScalarValueControl } from './fields/ScalarValueControl';
import { ArrayField } from './fields/ArrayField';
import { DictField } from './fields/DictField';
import { Button, FieldRow } from '../ui';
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
  onChangeValue(typeName: string, elementName: string, fieldName: string, value: FieldValue): CommitResult;
  onRename(typeName: string, from: string, to: string): CommitResult;
  onToggleVisible(): void;
  onDelete(): void;
  onRevealElement(ref: ElementRef): void;
  onClose(): void;
  /** 当前编辑语言；缺省 doc.localization?.displayLanguage ?? 'zh-CN'。 */
  language?: string;
  /** true = 只读「显示语言对照」栏（不渲染编辑控件）。 */
  reference?: boolean;
  onLanguageChange?(language: string): void;
  onSetElementIcon?(typeName: string, elementName: string, icon: IconRef | null): CommitResult;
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

/** 语言下拉菜单的可读标签：`zh-CN · 简体中文`。 */
function languageLabel(code: string): string {
  const name = languageDisplayName(code);
  return name && name !== code ? `${code} · ${name}` : code;
}

export function Inspector({
  doc,
  element,
  visible,
  projectDir,
  projectSaved,
  onChangeValue,
  onRename,
  onToggleVisible,
  onDelete,
  onRevealElement,
  onClose,
  language,
  reference = false,
  onLanguageChange,
  onSetElementIcon,
}: InspectorProps) {
  const t = useT();
  const type = getType(doc, element.type);
  const elementData = getElement(doc, element);

  const displayLanguage = doc.localization?.displayLanguage ?? 'zh-CN';
  const activeLanguage = language ?? displayLanguage;
  const languageOptions = useMemo(() => {
    const configured =
      Array.isArray(doc.localization?.languages) && doc.localization.languages.length > 0
        ? [...doc.localization.languages]
        : [displayLanguage];
    if (!configured.includes(displayLanguage)) configured.unshift(displayLanguage);
    if (!configured.includes(activeLanguage)) configured.push(activeLanguage);
    return configured;
  }, [doc.localization, displayLanguage, activeLanguage]);
  const languageMismatch = activeLanguage !== displayLanguage;

  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(element.name);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [iconPickerOpen, setIconPickerOpen] = useState(false);
  const [iconError, setIconError] = useState<string | null>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  /** 与 editingName 同步的即时标记：避免提交成功 / 取消后残留的 blur 回调重复提交。 */
  const editingRef = useRef(false);

  useEffect(() => {
    editingRef.current = false;
    setEditingName(false);
    setNameDraft(element.name);
    setRenameError(null);
    setIconError(null);
  }, [element.type, element.name]);

  useEffect(() => {
    setIconPickerOpen(false);
  }, [element.type, element.name]);

  // 进入编辑后聚焦并全选，方便直接覆盖旧名称。
  useEffect(() => {
    if (!editingName) return;
    const input = nameInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [editingName]);

  if (!type || !elementData) return null;

  const startEditing = () => {
    editingRef.current = true;
    setNameDraft(element.name);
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
    if (next === element.name) {
      setNameDraft(element.name);
      setRenameError(null);
      stopEditing();
      return;
    }

    const fail = (message: string) => {
      setRenameError(message);
      if (source === 'blur') {
        setNameDraft(element.name);
        stopEditing();
      }
    };

    if (!next) {
      fail(t('元素名称不能为空'));
      return;
    }
    const result = onRename(element.type, element.name, next);
    if (!result.ok) {
      fail(result.error || t('重命名失败'));
    } else {
      setRenameError(null);
      setNameDraft(next);
      stopEditing();
    }
  };

  const setElementIcon = (next: IconRef | null) => {
    if (!onSetElementIcon) return;
    const result = onSetElementIcon(element.type, element.name, next);
    if (result.ok) {
      setIconError(null);
    } else {
      setIconError(result.error || t('设置图标失败'));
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
    const commit = (value: FieldValue): CommitResult =>
      onChangeValue(
        element.type,
        element.name,
        field.name,
        localized ? withLocalizedValue(field, raw, doc, activeLanguage, value) : value,
      );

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
        compact={inline}
        inline={inline}
        onCommit={commit}
        onRevealElement={onRevealElement}
      />
    );
  };

  const elementIcon = (
    <IconDisplay
      icon={elementData.icon}
      size={20}
      projectDir={projectDir}
      className="loom-element-icon-glyph"
    />
  );

  /* ── 只读对照栏 ─────────────────────────────────────────── */
  if (reference) {
    const referenceLanguage = displayLanguage;
    return (
      <aside
        className="side-panel inspector-panel inspector-panel--reference loom-inspector-reference"
        data-testid="inspector-reference"
        aria-label={t('显示语言对照：{name}', { name: element.name })}
      >
        <div className="panel-head">
          <div className="panel-head-main">
            <div className="panel-eyebrow loom-inspector-eyebrow">
              <span
                className="loom-type-dot"
                style={{ background: typeColor(type.name, type.builtin) }}
                aria-hidden="true"
              />
              <span className="loom-eyebrow-type">{type.name}</span>
              <span className="loom-eyebrow-sep">·</span>
              <span>{t('{count} 个字段', { count: type.fields.length })}</span>
            </div>
            <div className="panel-title-row loom-title-row">
              <span className="loom-element-icon loom-element-icon--static" aria-hidden="true">
                {elementIcon}
              </span>
              <h2
                className="panel-title"
                data-testid="reference-element-name"
                title={element.name}
              >
                {element.name}
              </h2>
              <span className="loom-reference-tag">{t('显示语言对照')}</span>
            </div>
            <div className="loom-reference-language">
              <Icon name="languages" size={12} />
              {languageLabel(referenceLanguage)}
            </div>
          </div>
          <button
            type="button"
            className="icon-btn panel-close loom-close"
            data-testid="inspector-reference-close"
            onClick={onClose}
            aria-label={t('关闭检查器')}
            title={t('关闭检查器')}
          >
            <Icon name="close" size={17} />
          </button>
        </div>

        <div className="panel-body inspector-body loom-inspector-body">
          {type.fields.length === 0 ? (
            <div className="loom-empty-hint">{t('这个枚举类型还没有字段，可在左栏齿轮里添加。')}</div>
          ) : (
            <div className="loom-field-list">
              {type.fields.map((field) => {
                const raw = (elementData.values as Record<string, FieldValue>)[field.name];
                const localized = isLocalizedField(field);
                const displayRaw = localized
                  ? localizedValueFor(field, raw, doc, referenceLanguage)
                  : raw;
                const normalized = localized
                  ? displayRaw
                  : normalizeFieldValue(field, raw, doc);
                const text = formatFieldValue(field, raw, doc, referenceLanguage).trim();
                const isColor = field.type === 'color';
                const colorText =
                  isColor && typeof displayRaw === 'string'
                    ? normalizeColor(displayRaw, normalizeColor(field.default, '#ffffff'))
                    : '';
                const count = collectionCount(field, normalized);
                return (
                  <div
                    key={`${element.type}\u0000${element.name}\u0000${field.name}`}
                    className="field loom-inspector-field loom-reference-field"
                    data-testid="reference-field"
                    data-field-name={field.name}
                    data-field-type={field.type}
                    data-localized={localized ? 'true' : undefined}
                  >
                    <div className="loom-field-head">
                      <span className="field-label loom-field-label">{field.name}</span>
                      {count !== null && (
                        <span className="loom-field-count" data-testid="reference-field-count">
                          {t('{count} 项', { count })}
                        </span>
                      )}
                    </div>
                    <div
                      className={`loom-reference-value ${isColor ? 'is-color' : ''}`}
                      data-testid="reference-field-value"
                      data-field-name={field.name}
                    >
                      {isColor && (
                        <span className="loom-reference-color-chip" aria-hidden="true">
                          <i style={{ backgroundColor: colorText }} />
                        </span>
                      )}
                      <span className="loom-reference-value-text">{text || colorText || '—'}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </aside>
    );
  }

  /* ── 编辑栏 ─────────────────────────────────────────────── */
  return (
    <aside
      className="side-panel inspector-panel"
      data-testid="inspector"
      aria-label={t('编辑「{name}」', { name: element.name })}
      onPointerDownCapture={(event) => {
        if (!renameError) return;
        const target = event.target as HTMLElement | null;
        if (
          target?.closest('[data-testid="element-name-input"]') ||
          target?.closest('[data-testid="element-name-edit"]')
        ) {
          return;
        }
        // 改名失败的红字在用户继续操作其它地方后应消失，避免长期残留。
        setRenameError(null);
      }}
    >
      <div className="panel-head">
        <div className="panel-head-main">
          <div className="panel-eyebrow loom-inspector-eyebrow">
            <span
              className="loom-type-dot"
              style={{ background: typeColor(type.name, type.builtin) }}
              aria-hidden="true"
            />
            <span className="loom-eyebrow-type">{type.name}</span>
            <span className="loom-eyebrow-sep">·</span>
            <span>{t('{count} 个字段', { count: type.fields.length })}</span>
          </div>
          <div className="panel-title-row loom-title-row">
            <span
              className="loom-element-icon loom-element-icon--static"
              data-testid="element-icon"
              aria-hidden="true"
            >
              {elementIcon}
            </span>
            {editingName ? (
              <input
                ref={nameInputRef}
                className="input input-name panel-title-input loom-name-input"
                type="text"
                value={nameDraft}
                maxLength={60}
                spellCheck={false}
                data-testid="element-name-input"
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
                    setNameDraft(element.name);
                    setRenameError(null);
                    stopEditing();
                  }
                }}
              />
            ) : (
              <h2 className="panel-title" data-testid="element-name" title={element.name}>
                {element.name}
              </h2>
            )}
            {!editingName && (
              <button
                type="button"
                className="icon-btn panel-title-edit loom-title-edit"
                data-testid="element-name-edit"
                onClick={startEditing}
                aria-label={t('重命名「{name}」', { name: element.name })}
                title={t('重命名')}
              >
                <Icon name="edit" size={14} />
              </button>
            )}
            <button
              type="button"
              className="loom-icon-pick-btn"
              data-testid="element-icon-picker"
              onClick={() => setIconPickerOpen(true)}
            >
              <Icon name="image" size={12} />
              <span>{t('选择图标')}</span>
            </button>
          </div>
          {renameError && (
            <div className="field-error loom-name-error" data-testid="element-name-error" role="alert">
              {renameError}
            </div>
          )}
          {iconError && (
            <div className="field-error loom-name-error" data-testid="element-icon-error" role="alert">
              {iconError}
            </div>
          )}
        </div>
        <button
          type="button"
          className="icon-btn panel-close loom-close"
          data-testid="inspector-close"
          onClick={onClose}
          aria-label={t('关闭检查器')}
          title={t('关闭检查器')}
        >
          <Icon name="close" size={17} />
        </button>
      </div>

      <div className="panel-body inspector-body loom-inspector-body">
        <div className="loom-inspector-language">
          <label className="loom-inspector-language-label" htmlFor="loom-inspector-language-select">
            <Icon name="languages" size={13} />
            {t('编辑语言')}
          </label>
          <select
            id="loom-inspector-language-select"
            className="input loom-language-select"
            data-testid="inspector-language"
            value={activeLanguage}
            disabled={!onLanguageChange}
            aria-label={t('编辑语言')}
            title={onLanguageChange ? t('选择要编辑的数据语言') : t('语言切换不可用')}
            onChange={(event) => onLanguageChange?.(event.target.value)}
          >
            {languageOptions.map((code) => (
              <option key={code} value={code}>
                {languageLabel(code)}
              </option>
            ))}
          </select>
        </div>
        {languageMismatch && (
          <div className="loom-inspector-language-hint" data-testid="inspector-language-hint">
            {t('对照翻译：左栏显示语言，右栏 {language}', {
              language: languageLabel(activeLanguage),
            })}
          </div>
        )}

        <div className="loom-inspector-toolbar">
          <span className={`loom-visibility ${visible ? 'is-visible' : ''}`}>
            <i className="loom-visibility-dot" aria-hidden="true" />
            {visible ? t('当前页可见') : t('当前页隐藏')}
          </span>
          <Button
            variant="subtle"
            className="loom-toolbar-btn"
            data-testid="inspector-toggle-visible"
            aria-pressed={visible}
            onClick={onToggleVisible}
            title={visible ? t('在当前页隐藏这张卡片') : t('在当前页显示这张卡片')}
          >
            <Icon name={visible ? 'eyeOff' : 'eye'} size={14} />
            {visible ? t('隐藏') : t('显示')}
          </Button>
          <Button
            variant="danger"
            className="loom-toolbar-btn"
            data-testid="inspector-delete"
            onClick={onDelete}
            title={t('删除这个元素')}
          >
            <Icon name="trash" size={14} />
            {t('删除')}
          </Button>
        </div>

        {type.fields.length === 0 ? (
          <div className="loom-empty-hint">{t('这个枚举类型还没有字段，可在左栏齿轮里添加。')}</div>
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
                      <span className="loom-field-count" data-testid="field-count">
                        {t('{count} 项', { count })}
                      </span>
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
