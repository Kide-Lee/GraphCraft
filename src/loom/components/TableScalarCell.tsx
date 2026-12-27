import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import type {
  BooleanSpec,
  ColorSpec,
  CommitResult,
  DecimalSpec,
  FileSpec,
  IntegerSpec,
  LoomDoc,
  ScalarSpec,
  ScalarValue,
  StringSpec,
  Vector3Spec,
  Vector3Value,
} from '../types';
import { isVector3Value } from '../schema';
import { normalizeColor } from '../color';
import { useT } from '../i18n';
import { Switch } from '../ui';
import { EnumCell, MultiEnumCell } from './fields/TableEnumCells';
// 布尔单元格用 ui/Switch，皮肤在 enum-settings.css（设置面板样式表）。表格可能在
// 设置面板首次打开前就渲染，这里显式引入，避免开关没有样式。
import './enum-settings.css';

/**
 * 表格 / 字典行内共用的「紧凑标量单元格」。
 *
 * 约定：
 * - 整数 / 小数：`table-scalar-input`，合法值在输入时即时提交（App 会合并撤销步骤），
 *   失焦 / Enter 再做一次校验提交；非法或越界值回退到原值。
 * - 字符串 / 文件：`table-scalar-input`，输入时即时提交；文件路径统一转为正斜杠。
 * - 布尔：与右栏同一枚 `ui/Switch`（`table-switch`），点击直接翻转。
 * - 选择（单选）：`table-enum-input` + `table-enum-option`；引用资源时可输入新值（是否允许由
 *   core 的 autoExtend 决定，失败时回退），自定义选项只能从列表中选择。建议列表用
 *   portal + fixed 定位，避免被表体 / 画布 transform 裁剪。
 * - 选择（多选）：`table-multi-enum-trigger` 显示已选摘要，点击打开 `table-multi-enum-menu`
 *   弹层；弹层里的 `table-enum-option` 点击即切换选中（添加 / 去掉），可连续操作、不重复。
 */
export interface TableScalarCellProps {
  doc: LoomDoc;
  spec: ScalarSpec;
  value: ScalarValue;
  onCommit(next: ScalarValue): CommitResult;
  /** 输入框占位文本；不传按类型给默认值（选择固定为「未选择」）。 */
  placeholder?: string;
  /** 可访问名称中的字段名（三维向量的三个坐标输入使用）。 */
  ariaLabel?: string;
  /** 显示用语言；缺省为文档显示语言。 */
  language?: string;
}

interface BaseCellProps {
  doc: LoomDoc;
  value: ScalarValue;
  onCommit(next: ScalarValue): CommitResult;
  placeholder?: string;
  ariaLabel?: string;
  language?: string;
}

const stopEvent = (event: { stopPropagation(): void }): void => {
  event.stopPropagation();
};

function numberText(value: ScalarValue): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
}

function textOf(value: ScalarValue): string {
  return typeof value === 'string' ? value : '';
}

/** 解析数字草稿件；空串、非数字、越界一律返回 null（调用方回退）。 */
function parseNumberDraft(raw: string, spec: IntegerSpec | DecimalSpec): number | null {
  const text = raw.trim().replace(',', '.');
  if (text === '') return null;
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(text)) return null;
  const numeric = Number(text);
  if (!Number.isFinite(numeric)) return null;
  const next = spec.type === 'integer' ? Math.round(numeric) : numeric;
  if (spec.min !== undefined && next < spec.min) return null;
  if (spec.max !== undefined && next > spec.max) return null;
  return Object.is(next, -0) ? 0 : next;
}

export function TableScalarCell(props: TableScalarCellProps) {
  const { spec } = props;
  if (spec.type === 'boolean') {
    return (
      <BooleanCell
        doc={props.doc}
        spec={spec}
        value={props.value}
        onCommit={props.onCommit}
        placeholder={props.placeholder}
      />
    );
  }
  if (spec.type === 'enum') {
    if (spec.multiple) {
      return (
        <MultiEnumCell
          doc={props.doc}
          spec={spec}
          value={props.value}
          onCommit={props.onCommit}
          placeholder={props.placeholder}
          ariaLabel={props.ariaLabel}
          language={props.language}
        />
      );
    }
    return (
      <EnumCell
        doc={props.doc}
        spec={spec}
        value={props.value}
        onCommit={props.onCommit}
        placeholder={props.placeholder}
        ariaLabel={props.ariaLabel}
        language={props.language}
      />
    );
  }
  if (spec.type === 'integer' || spec.type === 'decimal') {
    return (
      <NumericCell
        doc={props.doc}
        spec={spec}
        value={props.value}
        onCommit={props.onCommit}
        placeholder={props.placeholder}
      />
    );
  }
  if (spec.type === 'color') {
    return (
      <ColorCell
        doc={props.doc}
        spec={spec}
        value={props.value}
        onCommit={props.onCommit}
        placeholder={props.placeholder}
      />
    );
  }
  if (spec.type === 'vector3') {
    return (
      <Vector3Cell
        doc={props.doc}
        spec={spec}
        value={props.value}
        onCommit={props.onCommit}
        placeholder={props.placeholder}
        ariaLabel={props.ariaLabel}
      />
    );
  }
  return (
    <TextCell
      doc={props.doc}
      spec={spec}
      value={props.value}
      onCommit={props.onCommit}
      placeholder={props.placeholder}
    />
  );
}

/* ── 三维向量（表格 / 字典行内） ───────────────────────────── */

type VectorAxis = 'x' | 'y' | 'z';
const VECTOR_AXES: VectorAxis[] = ['x', 'y', 'z'];

function vectorText(value: number): string {
  return Number.isFinite(value) ? String(value) : '';
}

function Vector3Cell({ spec, value, onCommit, ariaLabel }: BaseCellProps & { spec: Vector3Spec }) {
  const t = useT();
  const current: Vector3Value = isVector3Value(value) ? value : spec.default;
  const [drafts, setDrafts] = useState<Record<VectorAxis, string>>(() => ({
    x: vectorText(current.x),
    y: vectorText(current.y),
    z: vectorText(current.z),
  }));
  const [focusedAxis, setFocusedAxis] = useState<VectorAxis | null>(null);
  const inputsRef = useRef<Partial<Record<VectorAxis, HTMLInputElement | null>>>({});
  const suppressBlurRef = useRef<Partial<Record<VectorAxis, boolean>>>({});

  useEffect(() => {
    setDrafts((previous) => ({
      x: focusedAxis === 'x' ? previous.x : vectorText(current.x),
      y: focusedAxis === 'y' ? previous.y : vectorText(current.y),
      z: focusedAxis === 'z' ? previous.z : vectorText(current.z),
    }));
    // 外部值（撤销 / 重置）变化时同步非聚焦轴。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current.x, current.y, current.z, focusedAxis]);

  const parseAxis = (raw: string): number | null => {
    const text = raw.trim().replace(',', '.');
    if (text === '') return null;
    if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(text)) return null;
    const numeric = Number(text);
    if (!Number.isFinite(numeric)) return null;
    if (spec.min !== undefined && numeric < spec.min) return null;
    if (spec.max !== undefined && numeric > spec.max) return null;
    return Object.is(numeric, -0) ? 0 : numeric;
  };

  const commitAxis = (axis: VectorAxis, raw: string, live: boolean): boolean => {
    const parsed = parseAxis(raw);
    if (parsed === null) {
      if (!live) {
        setDrafts((previous) => ({ ...previous, [axis]: vectorText(current[axis]) }));
      }
      return false;
    }
    if (parsed === current[axis]) {
      if (!live) {
        setDrafts((previous) => ({ ...previous, [axis]: vectorText(current[axis]) }));
      }
      return true;
    }
    const result = onCommit({ ...current, [axis]: parsed });
    if (!result.ok) {
      setDrafts((previous) => ({ ...previous, [axis]: vectorText(current[axis]) }));
      return false;
    }
    return true;
  };

  const handleChange = (axis: VectorAxis, raw: string): void => {
    setDrafts((previous) => ({ ...previous, [axis]: raw }));
    commitAxis(axis, raw, true);
  };

  const handleBlur = (axis: VectorAxis): void => {
    if (suppressBlurRef.current[axis]) {
      suppressBlurRef.current[axis] = false;
      setFocusedAxis((previous) => (previous === axis ? null : previous));
      return;
    }
    commitAxis(axis, drafts[axis], false);
    setFocusedAxis((previous) => (previous === axis ? null : previous));
  };

  const handleKeyDown = (
    axis: VectorAxis,
    event: ReactKeyboardEvent<HTMLInputElement>,
  ): void => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (commitAxis(axis, drafts[axis], false)) {
        suppressBlurRef.current[axis] = true;
        inputsRef.current[axis]?.blur();
        setFocusedAxis(null);
      } else {
        setDrafts((previous) => ({ ...previous, [axis]: vectorText(current[axis]) }));
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setDrafts((previous) => ({ ...previous, [axis]: vectorText(current[axis]) }));
      suppressBlurRef.current[axis] = true;
      inputsRef.current[axis]?.blur();
      setFocusedAxis(null);
    }
  };

  const groupLabel = ariaLabel || t('三维向量');
  return (
    <div className="loom-vector loom-vector--table" role="group" aria-label={groupLabel}>
      {VECTOR_AXES.map((axis) => (
        <input
          key={axis}
          ref={(node) => {
            inputsRef.current[axis] = node;
          }}
          type="text"
          inputMode="decimal"
          className="loom-table-input"
          data-testid={`table-vector-${axis}`}
          data-axis={axis}
          value={drafts[axis]}
          placeholder="—"
          spellCheck={false}
          autoComplete="off"
          aria-label={`${groupLabel} ${axis.toUpperCase()}`}
          onFocus={() => setFocusedAxis(axis)}
          onBlur={() => handleBlur(axis)}
          onChange={(event) => handleChange(axis, event.target.value)}
          onKeyDown={(event) => handleKeyDown(axis, event)}
          onPointerDown={stopEvent}
        />
      ))}
    </div>
  );
}

/* ── 颜色（字典值等内联场景） ───────────────────────────────── */

const COLOR_DRAFT_PATTERN =
  /^#?([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

function ColorCell({ spec, value, onCommit, placeholder }: BaseCellProps & { spec: ColorSpec }) {
  const t = useT();
  const committed = normalizeColor(
    typeof value === 'string' && value ? value : spec.default,
    spec.default,
  );
  const [draft, setDraft] = useState(committed);
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const suppressBlurRef = useRef(false);

  useEffect(() => {
    if (!focused) setDraft(committed);
  }, [committed, focused]);

  const commitDraft = (raw: string): boolean => {
    const trimmed = raw.trim();
    if (!COLOR_DRAFT_PATTERN.test(trimmed)) {
      setDraft(committed);
      return false;
    }
    const next = normalizeColor(trimmed, committed);
    if (next === committed) {
      setDraft(committed);
      return true;
    }
    const result = onCommit(next);
    if (!result.ok) {
      setDraft(committed);
      return false;
    }
    setDraft(next);
    return true;
  };

  const handleChange = (raw: string): void => {
    setDraft(raw);
    const trimmed = raw.trim();
    if (!COLOR_DRAFT_PATTERN.test(trimmed)) return;
    const next = normalizeColor(trimmed, committed);
    if (next === committed) return;
    const result = onCommit(next);
    if (!result.ok) setDraft(committed);
  };

  const handleBlur = (): void => {
    if (suppressBlurRef.current) {
      suppressBlurRef.current = false;
      setFocused(false);
      return;
    }
    commitDraft(draft);
    setFocused(false);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (commitDraft(draft)) {
        suppressBlurRef.current = true;
        inputRef.current?.blur();
        setFocused(false);
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setDraft(committed);
      suppressBlurRef.current = true;
      inputRef.current?.blur();
      setFocused(false);
    }
  };

  return (
    <span className="loom-table-color-cell">
      <span
        className="loom-table-color-swatch"
        aria-hidden="true"
        style={{ background: committed }}
      />
      <input
        ref={inputRef}
        type="text"
        className="loom-table-input"
        data-testid="table-scalar-input"
        value={draft}
        placeholder={placeholder ?? '#ffffff'}
        spellCheck={false}
        autoComplete="off"
        aria-label={t('颜色')}
        onFocus={() => setFocused(true)}
        onBlur={handleBlur}
        onChange={(event) => handleChange(event.target.value)}
        onKeyDown={handleKeyDown}
        onPointerDown={stopEvent}
      />
    </span>
  );
}

/* ── 整数 / 小数 ─────────────────────────────────────────────── */

function NumericCell({ spec, value, onCommit, placeholder }: BaseCellProps & { spec: IntegerSpec | DecimalSpec }) {
  const t = useT();
  const [draft, setDraft] = useState(() => numberText(value));
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const suppressBlurRef = useRef(false);

  useEffect(() => {
    if (!focused) setDraft(numberText(value));
  }, [value, focused, spec]);

  const commitDraft = (raw: string, live: boolean): boolean => {
    const parsed = parseNumberDraft(raw, spec);
    if (parsed === null) {
      if (!live) setDraft(numberText(value));
      return false;
    }
    if (typeof value === 'number' && parsed === value) {
      if (!live) setDraft(numberText(value));
      return true;
    }
    const result = onCommit(parsed);
    if (!result.ok) {
      setDraft(numberText(value));
      return false;
    }
    return true;
  };

  const handleChange = (raw: string): void => {
    setDraft(raw);
    const parsed = parseNumberDraft(raw, spec);
    if (parsed === null || (typeof value === 'number' && parsed === value)) return;
    const result = onCommit(parsed);
    if (!result.ok) setDraft(numberText(value));
  };

  const handleBlur = (): void => {
    if (suppressBlurRef.current) {
      suppressBlurRef.current = false;
      setFocused(false);
      return;
    }
    commitDraft(draft, false);
    setFocused(false);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') {
      event.preventDefault();
      const ok = commitDraft(draft, false);
      if (ok) {
        suppressBlurRef.current = true;
        inputRef.current?.blur();
        setFocused(false);
      } else {
        setDraft(numberText(value));
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setDraft(numberText(value));
      suppressBlurRef.current = true;
      inputRef.current?.blur();
      setFocused(false);
    }
  };

  return (
    <input
      ref={inputRef}
      type="text"
      inputMode={spec.type === 'integer' ? 'numeric' : 'decimal'}
      className="loom-table-input"
      data-testid="table-scalar-input"
      value={draft}
      placeholder={placeholder ?? '—'}
      spellCheck={false}
      autoComplete="off"
      aria-label={t('数值')}
      onFocus={() => setFocused(true)}
      onBlur={handleBlur}
      onChange={(event) => handleChange(event.target.value)}
      onKeyDown={handleKeyDown}
      onPointerDown={stopEvent}
    />
  );
}

/* ── 字符串 / 文件路径 ─────────────────────────────────────── */

function TextCell({ spec, value, onCommit, placeholder }: BaseCellProps & { spec: StringSpec | FileSpec }) {
  const t = useT();
  const [draft, setDraft] = useState(() => textOf(value));
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const suppressBlurRef = useRef(false);

  useEffect(() => {
    if (!focused) setDraft(textOf(value));
  }, [value, focused, spec]);

  const normalize = (raw: string): string => {
    let next = raw;
    if (spec.type === 'file') next = next.replace(/\\/g, '/');
    if (spec.type === 'string' && spec.maxLength !== undefined && spec.maxLength >= 0) {
      next = next.slice(0, spec.maxLength);
    }
    return next;
  };

  const commitDraft = (raw: string): boolean => {
    const next = normalize(raw);
    if (next === textOf(value)) {
      setDraft(textOf(value));
      return true;
    }
    const result = onCommit(next);
    if (!result.ok) {
      setDraft(textOf(value));
      return false;
    }
    return true;
  };

  const handleChange = (raw: string): void => {
    const next = normalize(raw);
    setDraft(next);
    if (next === textOf(value)) return;
    const result = onCommit(next);
    if (!result.ok) setDraft(textOf(value));
  };

  const handleBlur = (): void => {
    if (suppressBlurRef.current) {
      suppressBlurRef.current = false;
      setFocused(false);
      return;
    }
    commitDraft(draft);
    setFocused(false);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') {
      event.preventDefault();
      const ok = commitDraft(draft);
      if (ok) {
        suppressBlurRef.current = true;
        inputRef.current?.blur();
        setFocused(false);
      } else {
        setDraft(textOf(value));
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setDraft(textOf(value));
      suppressBlurRef.current = true;
      inputRef.current?.blur();
      setFocused(false);
    }
  };

  return (
    <input
      ref={inputRef}
      type="text"
      className="loom-table-input"
      data-testid="table-scalar-input"
      value={draft}
      placeholder={placeholder ?? '—'}
      spellCheck={false}
      autoComplete="off"
      maxLength={spec.type === 'string' ? spec.maxLength : undefined}
      aria-label={spec.type === 'file' ? t('文件路径') : t('文本')}
      onFocus={() => setFocused(true)}
      onBlur={handleBlur}
      onChange={(event) => handleChange(event.target.value)}
      onKeyDown={handleKeyDown}
      onPointerDown={stopEvent}
    />
  );
}

/* ── 布尔 ───────────────────────────────────────────────────── */

function BooleanCell({ spec, value, onCommit }: BaseCellProps & { spec: BooleanSpec }) {
  const t = useT();
  const checked = value === true;
  return (
    <Switch
      checked={checked}
      onChange={(next) => {
        onCommit(next);
      }}
      testId="table-switch"
      label={checked ? t('是，点击切换为否') : t('否，点击切换为是')}
      title={checked ? t('是') : t('否')}
      data-spec={spec.type}
      onPointerDown={stopEvent}
      onClick={stopEvent}
    />
  );
}
