import { useEffect, useRef, useState } from 'react';
import type {
  ContainerPatch,
  ContainerState,
  DecorationRef,
  ShapePatch,
  ShapeState,
  SheetMeta,
  TextBoxPatch,
  TextBoxState,
} from '../types';
import {
  CONTAINER_TITLE_MAX_LENGTH,
  SHAPE_STROKE_WIDTH_LIMITS,
  isValidShapeColor,
} from '../geometry';
import { useT } from '../i18n';
import { Icon } from '../Icon';
import { buildShapeSvg } from '../shapeSvg';
import { SourceEditor } from './SourceEditor';
import './inspector.css';

export interface AnnotationInspectorProps {
  decoration: DecorationRef;
  sheet: SheetMeta;
  onClose(): void;
  onDelete(): void;
  onChangeTextBox(id: string, patch: TextBoxPatch): void;
  onChangeContainer(id: string, patch: ContainerPatch): void;
  onChangeShape(id: string, patch: ShapePatch): void;
}

/** 把合法的 #rgb/#rrggbb/#rrggbbaa 转成 <input type="color"> 需要的 #rrggbb。 */
function toPickerColor(value: string): string {
  const v = value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(v)) return v.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(v)) {
    return `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}`.toLowerCase();
  }
  if (/^#[0-9a-fA-F]{8}$/.test(v)) return v.slice(0, 7).toLowerCase();
  return '#000000';
}

interface ShapeFieldsProps {
  shape: ShapeState;
  onChangeShape(id: string, patch: ShapePatch): void;
}

/** 形状三属性：色板 + 十六进制文本框（仅合法 hex 才提交），边框粗细数字框。 */
function ShapeFields({ shape, onChangeShape }: ShapeFieldsProps) {
  const t = useT();
  const [fillDraft, setFillDraft] = useState(shape.fill);
  const [strokeDraft, setStrokeDraft] = useState(shape.stroke);
  const [widthDraft, setWidthDraft] = useState(String(shape.strokeWidth));

  useEffect(() => setFillDraft(shape.fill), [shape.fill]);
  useEffect(() => setStrokeDraft(shape.stroke), [shape.stroke]);
  useEffect(() => setWidthDraft(String(shape.strokeWidth)), [shape.strokeWidth]);

  const commitFill = (value: string): void => {
    setFillDraft(value);
    if (isValidShapeColor(value)) onChangeShape(shape.id, { fill: value.trim() });
  };
  const commitStroke = (value: string): void => {
    setStrokeDraft(value);
    if (isValidShapeColor(value)) onChangeShape(shape.id, { stroke: value.trim() });
  };
  const commitWidth = (value: string): void => {
    setWidthDraft(value);
    if (value.trim() === '') return;
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.min(
      SHAPE_STROKE_WIDTH_LIMITS.max,
      Math.max(SHAPE_STROKE_WIDTH_LIMITS.min, parsed),
    );
    onChangeShape(shape.id, { strokeWidth: clamped });
  };

  return (
    <>
      <label className="field loom-annotation-field">
        <span className="field-label loom-field-label">{t('填充颜色')}</span>
        <span className="loom-color-row">
          <input
            type="color"
            className="loom-color-swatch"
            value={toPickerColor(shape.fill)}
            data-testid="shape-fill"
            aria-label={t('填充颜色')}
            onChange={(event) => commitFill(event.target.value)}
          />
          <input
            type="text"
            className="input loom-color-text"
            value={fillDraft}
            data-testid="shape-fill-text"
            aria-label={t('填充颜色')}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => commitFill(event.target.value)}
            onBlur={() => setFillDraft(shape.fill)}
          />
        </span>
      </label>

      <label className="field loom-annotation-field">
        <span className="field-label loom-field-label">{t('边框颜色')}</span>
        <span className="loom-color-row">
          <input
            type="color"
            className="loom-color-swatch"
            value={toPickerColor(shape.stroke)}
            data-testid="shape-stroke"
            aria-label={t('边框颜色')}
            onChange={(event) => commitStroke(event.target.value)}
          />
          <input
            type="text"
            className="input loom-color-text"
            value={strokeDraft}
            data-testid="shape-stroke-text"
            aria-label={t('边框颜色')}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => commitStroke(event.target.value)}
            onBlur={() => setStrokeDraft(shape.stroke)}
          />
        </span>
      </label>

      <label className="field loom-annotation-field">
        <span className="field-label loom-field-label">{t('边框粗细')}</span>
        <input
          type="number"
          className="input loom-stroke-width-input"
          value={widthDraft}
          data-testid="shape-stroke-width"
          aria-label={t('边框粗细')}
          min={SHAPE_STROKE_WIDTH_LIMITS.min}
          max={SHAPE_STROKE_WIDTH_LIMITS.max}
          step={0.5}
          onChange={(event) => commitWidth(event.target.value)}
          onBlur={() => setWidthDraft(String(shape.strokeWidth))}
        />
      </label>
    </>
  );
}

interface ContainerTitleFieldProps {
  container: ContainerState;
  onChangeContainer(id: string, patch: ContainerPatch): void;
}

/** 容器标题：本地草稿实时写回（数据层会规整/截断，不反向覆盖正在输入的草稿）。 */
function ContainerTitleField({ container, onChangeContainer }: ContainerTitleFieldProps) {
  const t = useT();
  const [draft, setDraft] = useState(container.title);
  const editingRef = useRef(false);
  useEffect(() => {
    if (!editingRef.current) setDraft(container.title);
  }, [container.title]);

  return (
    <label className="field loom-annotation-field">
      <span className="field-label loom-field-label">{t('容器标题')}</span>
      <input
        type="text"
        className="input"
        value={draft}
        data-testid="container-title-input"
        aria-label={t('容器标题')}
        spellCheck={false}
        onFocus={() => {
          editingRef.current = true;
        }}
        onChange={(event) => {
          // 按 Unicode 码点截断（与数据层一致；HTML maxLength 按 UTF-16 计会截错 emoji）。
          const next = Array.from(event.target.value)
            .slice(0, CONTAINER_TITLE_MAX_LENGTH)
            .join('');
          setDraft(next);
          onChangeContainer(container.id, { title: next });
        }}
        onBlur={() => {
          editingRef.current = false;
          setDraft(container.title);
        }}
      />
    </label>
  );
}

/**
 * 右栏的装饰面板：文本框（Markdown 源码）/ 容器（标题）/ 形状（填充、边框、粗细）。
 * 与卡片检查器二选一；对象不存在时由 App 清掉选择，这里返回空。
 */
export function AnnotationInspector({
  decoration,
  sheet,
  onClose,
  onDelete,
  onChangeTextBox,
  onChangeContainer,
  onChangeShape,
}: AnnotationInspectorProps) {
  const t = useT();
  const textBox =
    decoration.kind === 'text-box'
      ? sheet.textBoxes.find((item) => item.id === decoration.id) ?? null
      : null;
  const container =
    decoration.kind === 'container'
      ? sheet.containers.find((item) => item.id === decoration.id) ?? null
      : null;
  const shape =
    decoration.kind === 'shape'
      ? sheet.shapes.find((item) => item.id === decoration.id) ?? null
      : null;
  if (!textBox && !container && !shape) return null;

  const title =
    decoration.kind === 'text-box' ? t('文本框') : decoration.kind === 'container' ? t('容器') : t('形状');

  return (
    <aside
      className="side-panel inspector-panel loom-annotation-panel"
      data-testid="annotation-inspector"
      data-decoration-kind={decoration.kind}
      aria-label={title}
    >
      <div className="panel-head loom-inspector-head">
        <div className="loom-inspector-identity">
          <div className="loom-inspector-head-main">
            {decoration.kind === 'text-box' && (
              <div className="loom-inspector-type-row">
                <span className="loom-eyebrow-type loom-inspector-type">{t('注释')}</span>
              </div>
            )}
            <div className="loom-inspector-title-row">
              <h2 className="panel-title loom-inspector-name">{title}</h2>
            </div>
          </div>
        </div>
        <div className="loom-inspector-actions">
          <button
            type="button"
            className="icon-btn loom-head-btn loom-head-btn--danger"
            data-testid="decoration-delete"
            aria-label={t('删除')}
            title={t('删除')}
            onClick={onDelete}
          >
            <Icon name="trash" size={16} />
          </button>
          <button
            type="button"
            className="icon-btn panel-close loom-close loom-head-btn"
            data-testid="annotation-close"
            aria-label={t('关闭')}
            title={t('关闭')}
            onClick={onClose}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
      </div>

      <div className="panel-body inspector-body loom-inspector-body loom-annotation-body">
        {textBox && (
          <div className="field loom-annotation-field loom-annotation-field-fill">
            <span className="field-label loom-field-label">{t('源码')}</span>
            <SourceEditor
              key={textBox.id}
              language="markdown"
              value={textBox.markdown}
              onChange={(value) => onChangeTextBox(textBox.id, { markdown: value })}
              ariaLabel={t('源码')}
              testId="textbox-source"
            />
          </div>
        )}
        {container && <ContainerTitleField container={container} onChangeContainer={onChangeContainer} />}
        {shape && (
          <>
            <ShapeFields shape={shape} onChangeShape={onChangeShape} />
            <div className="field loom-annotation-field loom-annotation-shape-source">
              <span className="field-label loom-field-label">{t('源码')}</span>
              <SourceEditor
                key={shape.id}
                language="svg"
                value={
                  shape.svg !== undefined
                    ? shape.svg
                    : buildShapeSvg(shape.shape, shape.fill, shape.stroke, shape.strokeWidth)
                }
                onChange={(value) => onChangeShape(shape.id, { svg: value })}
                ariaLabel={t('源码')}
                testId="shape-source"
              />
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
