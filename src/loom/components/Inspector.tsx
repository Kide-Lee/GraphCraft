/**
 * 通用枚举检查器（右栏）。
 *
 * 按元素所属枚举类型的字段顺序渲染全部字段控件；头部显示类型色点 / 字段数，
 * 名称默认是文字标题 + 紧挨标题的笔形按钮（旧版 .panel-title-row 风格），点笔才
 * 变成输入框编辑（Enter / 失焦提交，Esc 取消）；失败显示行内错误并保留标题 /
 * 笔按钮，可再次点击重试。另提供显隐切换、删除与关闭。这里不直接改文档：所有
 * 写入都通过 props 回调交给 App，并依据 CommitResult.ok 决定是否回退草稿。
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type {
  CommitResult,
  ElementRef,
  FieldDef,
  FieldType,
  FieldValue,
  LoomDoc,
  ScalarValue,
} from '../types';
import { getElement, getType, normalizeFieldValue, typeColor } from '../schema';
import { Icon } from '../Icon';
import { ScalarValueControl } from './fields/ScalarValueControl';
import { ArrayField } from './fields/ArrayField';
import { DictField } from './fields/DictField';
import { rangeLabel, scalarTypeLabel } from './fields/shared';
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
}

const FIELD_TYPE_LABEL: Record<FieldType, string> = {
  integer: '整数',
  decimal: '小数',
  string: '文本',
  boolean: '布尔',
  enum: '枚举',
  file: '文件',
  array: '数组',
  dict: '字典',
};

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
    default:
      return 'field-value';
  }
}

function fieldHint(field: FieldDef): string {
  switch (field.type) {
    case 'integer':
      return `整数 · ${rangeLabel(field.min, field.max)}`;
    case 'decimal':
      return `小数 · 滑动条 ${field.sliderLeft} ~ ${field.sliderRight}${field.snapToTicks ? ' · 吸附刻度' : ''} · ${rangeLabel(field.min, field.max)}`;
    case 'string':
      return `${field.multiline ? '长文本' : '短文本'}${
        field.maxLength !== undefined ? ` · 最多 ${field.maxLength} 字` : ' · 不限字数'
      }`;
    case 'boolean':
      return `布尔开关 · 默认${field.default ? '开启' : '关闭'}`;
    case 'enum':
      return `枚举 → ${field.enumType}${field.autoExtend ? ' · 可自动扩展' : ' · 仅限已有元素'}`;
    case 'file':
      return `文件地址 · ${
        field.rootMode === 'custom' ? `自定义根目录 ${field.rootPath || '未设置'}` : '相对项目文件目录'
      }`;
    case 'array':
      return `数组 · 每项 ${scalarTypeLabel(field.element)}`;
    case 'dict':
      return `字典 · ${
        field.key.kind === 'string' ? '字符串键' : `枚举键 → ${field.key.enumType}`
      } · 值 ${scalarTypeLabel(field.value)}`;
    default:
      return '';
  }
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
}: InspectorProps) {
  const type = getType(doc, element.type);
  const elementData = getElement(doc, element);

  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(element.name);
  const [renameError, setRenameError] = useState<string | null>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  /** 与 editingName 同步的即时标记：避免提交成功 / 取消后残留的 blur 回调重复提交。 */
  const editingRef = useRef(false);

  useEffect(() => {
    editingRef.current = false;
    setEditingName(false);
    setNameDraft(element.name);
    setRenameError(null);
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
      fail('元素名称不能为空');
      return;
    }
    const result = onRename(element.type, element.name, next);
    if (!result.ok) {
      fail(result.error || '重命名失败');
    } else {
      setRenameError(null);
      setNameDraft(next);
      stopEditing();
    }
  };

  const renderControl = (field: FieldDef): ReactNode => {
    const raw = (elementData.values as Record<string, FieldValue>)[field.name];
    const commit = (value: FieldValue): CommitResult =>
      onChangeValue(element.type, element.name, field.name, value);

    if (field.type === 'array') {
      const list = normalizeFieldValue(field, raw, doc) as ScalarValue[];
      return (
        <ArrayField
          doc={doc}
          spec={field}
          value={list}
          projectDir={projectDir}
          projectSaved={projectSaved}
          anchorId="field-array"
          onCommit={commit}
          onRevealElement={onRevealElement}
        />
      );
    }
    if (field.type === 'dict') {
      const map = normalizeFieldValue(field, raw, doc) as Record<string, ScalarValue>;
      return (
        <DictField
          doc={doc}
          spec={field}
          value={map}
          projectDir={projectDir}
          projectSaved={projectSaved}
          anchorId="field-dict"
          onCommit={commit}
          onRevealElement={onRevealElement}
        />
      );
    }
    const scalar = normalizeFieldValue(field, raw, doc) as ScalarValue;
    return (
      <ScalarValueControl
        spec={field}
        doc={doc}
        value={scalar}
        projectDir={projectDir}
        projectSaved={projectSaved}
        anchorId={scalarAnchor(field.type)}
        revealTestId={field.type === 'enum' ? 'field-reveal' : undefined}
        ariaLabel={field.name}
        onCommit={commit}
        onRevealElement={onRevealElement}
      />
    );
  };

  return (
    <aside className="side-panel inspector-panel" data-testid="inspector" aria-label={`编辑「${element.name}」`}>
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
            <span>{type.fields.length} 个字段</span>
          </div>
          {editingName ? (
            <div className="panel-title-row loom-title-row">
              <input
                ref={nameInputRef}
                className="input input-name panel-title-input loom-name-input"
                type="text"
                value={nameDraft}
                maxLength={60}
                spellCheck={false}
                data-testid="element-name-input"
                aria-label="元素名称"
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
            </div>
          ) : (
            <div className="panel-title-row loom-title-row">
              <h2 className="panel-title" data-testid="element-name" title={element.name}>
                {element.name}
              </h2>
              <button
                type="button"
                className="icon-btn panel-title-edit loom-title-edit"
                data-testid="element-name-edit"
                onClick={startEditing}
                aria-label={`重命名「${element.name}」`}
                title="重命名"
              >
                <Icon name="edit" size={14} />
              </button>
            </div>
          )}
          {renameError && (
            <div className="field-error loom-name-error" data-testid="element-name-error" role="alert">
              {renameError}
            </div>
          )}
        </div>
        <button
          type="button"
          className="icon-btn panel-close loom-close"
          data-testid="inspector-close"
          onClick={onClose}
          aria-label="关闭检查器"
          title="关闭检查器"
        >
          <Icon name="close" size={17} />
        </button>
      </div>

      <div className="panel-body inspector-body loom-inspector-body">
        <div className="loom-inspector-toolbar">
          <span className={`loom-visibility ${visible ? 'is-visible' : ''}`}>
            <i className="loom-visibility-dot" aria-hidden="true" />
            {visible ? '当前页可见' : '当前页隐藏'}
          </span>
          <button
            type="button"
            className="btn btn-subtle loom-toolbar-btn"
            data-testid="inspector-toggle-visible"
            aria-pressed={visible}
            onClick={onToggleVisible}
            title={visible ? '在当前页隐藏这张卡片' : '在当前页显示这张卡片'}
          >
            <Icon name={visible ? 'eyeOff' : 'eye'} size={14} />
            {visible ? '隐藏' : '显示'}
          </button>
          <button
            type="button"
            className="btn btn-danger-ghost loom-toolbar-btn"
            data-testid="inspector-delete"
            onClick={onDelete}
            title="删除这个元素"
          >
            <Icon name="trash" size={14} />
            删除
          </button>
        </div>

        {type.fields.length === 0 ? (
          <div className="loom-empty-hint">这个枚举类型还没有字段，可在左栏齿轮里添加。</div>
        ) : (
          <div className="loom-field-list">
            {type.fields.map((field) => (
              <div
                key={`${element.type}\u0000${element.name}\u0000${field.name}`}
                className="field loom-inspector-field"
                data-testid="inspector-field"
                data-field-name={field.name}
                data-field-type={field.type}
              >
                <div className="loom-field-head">
                  <span className="field-label loom-field-label">{field.name}</span>
                  <span className="loom-field-type">{FIELD_TYPE_LABEL[field.type]}</span>
                </div>
                <div className="loom-field-hint">{fieldHint(field)}</div>
                {renderControl(field)}
              </div>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}
