/**
 * 颜色字段控件与完整调色盘。
 *
 * - `ColorPickerPanel`：SV 色块拖拽 + Hue / Alpha 滑块 + R/G/B、H/S/V、不透明度
 *   数字输入 + 16 进制输入 + 当前色 / 新色预览 + 参考色 swatches。所有改动都通过
 *   `onChange` 输出 `color.ts` 规范化字符串（不透明 `#rrggbb`、带透明 `#rrggbbaa`）。
 *   内部维护本地 HSVA 草稿，外部 value 变化时同步；拖拽 / 滑块实时 onChange，
 *   数字输入与 16 进制输入在失焦 / Enter 时提交。
 * - `ColorSwatchButton`：色块按钮 + 浮层色板（定位 / Esc / 焦点归还 / 外点关闭）。
 *   右栏紧凑字段与设置面板 `field-settings/ColorControl` 共用，只有这一套调色盘。
 * - `ColorField`：顶层标量控件。compact 模式（数组 / 字典 / 表格）渲染色块按钮 +
 *   hex 文本，点击弹出浮层色板；完整模式内联渲染色板。提交失败用 useCommitFeedback
 *   回滚草稿并显示错误。
 *
 * 样式在 `./color.css`（跟着本组件走，供检查器与设置面板两个 chunk 共用）。
 */

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import type { ColorSpec, CommitResult, LoomDoc } from '../../types';
import { formatColor, hsvaToRgba, normalizeColor, parseColor, rgbaToHsva, type HSVA } from '../../color';
import { useT } from '../../i18n';
import { useCommitFeedback } from './shared';
import { Button } from '../../ui';
// 调色盘样式跟着组件走：检查器与设置面板是两个 chunk，谁先打开都不该缺样式。
import './color.css';

const DEFAULT_COLOR = '#ffffff';
const HEX_PATTERN = /^#?(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** 调色浮层的打开序号：给 body 上的「有浮层打开」标记生成唯一令牌。 */
let colorPopoverOpenSeq = 0;

function clampValue(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function safeHex(value: string | null | undefined, fallback = DEFAULT_COLOR): string {
  return normalizeColor(value, fallback);
}

function rgbaText(hsva: HSVA): string {
  const rgba = hsvaToRgba(hsva);
  return `rgba(${Math.round(rgba.r)}, ${Math.round(rgba.g)}, ${Math.round(rgba.b)}, ${rgba.a})`;
}

/* ── 数字输入：输入框失焦 / Enter 提交，失败回退 ───────────── */

interface ColorNumberInputProps {
  value: number;
  min: number;
  max: number;
  label: string;
  testId: string;
  ariaLabel: string;
  disabled?: boolean;
  onCommit(value: number): void;
}

function ColorNumberInput({
  value,
  min,
  max,
  label,
  testId,
  ariaLabel,
  disabled = false,
  onCommit,
}: ColorNumberInputProps) {
  const rounded = Math.round(value);
  const [draft, setDraft] = useState(String(rounded));
  const [focused, setFocused] = useState(false);
  const suppressBlurRef = useRef(false);

  useEffect(() => {
    if (!focused) setDraft(String(rounded));
  }, [rounded, focused]);

  const commit = (): void => {
    const text = draft.trim();
    const numeric = Number(text);
    if (text === '' || !Number.isFinite(numeric)) {
      setDraft(String(rounded));
      return;
    }
    const next = Math.round(clampValue(numeric, min, max));
    setDraft(String(next));
    if (next !== rounded) onCommit(next);
  };

  return (
    <label className="loom-color-input-cell">
      <span className="loom-color-input-label">{label}</span>
      <input
        className="input loom-color-number"
        type="number"
        inputMode="numeric"
        step={1}
        min={min}
        max={max}
        value={draft}
        disabled={disabled}
        data-testid={testId}
        aria-label={ariaLabel}
        onChange={(event) => setDraft(event.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          if (suppressBlurRef.current) {
            suppressBlurRef.current = false;
            setFocused(false);
            return;
          }
          commit();
          setFocused(false);
        }}
        onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
            suppressBlurRef.current = true;
            event.currentTarget.blur();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setDraft(String(rounded));
            suppressBlurRef.current = true;
            event.currentTarget.blur();
          }
        }}
      />
    </label>
  );
}

/* ── 调色盘 ───────────────────────────────────────────────── */

export interface ColorPickerPanelProps {
  value: string;
  onChange(next: string): void;
  swatches?: string[];
  compact?: boolean;
  /** data-testid 前缀；缺省 'color'。ColorField 传入 anchorId。 */
  testIdPrefix?: string;
  ariaLabel?: string;
  disabled?: boolean;
}

export function ColorPickerPanel({
  value,
  onChange,
  swatches,
  compact = false,
  testIdPrefix,
  ariaLabel,
  disabled = false,
}: ColorPickerPanelProps) {
  const t = useT();
  const prefix = testIdPrefix ?? 'color';
  const externalHex = safeHex(value);
  const [hsva, setHsva] = useState<HSVA>(() => rgbaToHsva(parseColor(externalHex)));
  const hsvaRef = useRef(hsva);
  hsvaRef.current = hsva;
  /** 最近一次自己输出的规范化色值；外部 value 回灌时用它避免打断拖拽。 */
  const lastEmittedRef = useRef(externalHex);
  const [hexDraft, setHexDraft] = useState(externalHex);
  const [hexFocused, setHexFocused] = useState(false);
  const [hexError, setHexError] = useState<string | null>(null);
  const [svDragging, setSvDragging] = useState(false);
  const svRef = useRef<HTMLDivElement>(null);

  // 外部 value（撤消 / 重置 / 其它控件）变化时同步本地草稿。
  useEffect(() => {
    const nextHex = safeHex(value);
    if (nextHex === lastEmittedRef.current) return;
    lastEmittedRef.current = nextHex;
    const next = rgbaToHsva(parseColor(nextHex));
    hsvaRef.current = next;
    setHsva(next);
  }, [value]);

  const currentHex = formatColor(hsvaToRgba(hsva));
  const rgba = hsvaToRgba(hsva);
  const r = Math.round(rgba.r);
  const g = Math.round(rgba.g);
  const b = Math.round(rgba.b);
  const hue = Math.round(hsva.h) % 360;
  const saturation = Math.round(hsva.s);
  const brightness = Math.round(hsva.v);
  const alphaPercent = Math.round(hsva.a * 100);
  const swatchList = Array.isArray(swatches) ? swatches : [];

  // 十六进制草稿：未聚焦时跟随当前颜色（拖拽 / 滑块实时更新）。
  useEffect(() => {
    if (!hexFocused) setHexDraft(currentHex);
  }, [currentHex, hexFocused]);

  const emit = (next: HSVA): void => {
    const hex = formatColor(hsvaToRgba(next));
    hsvaRef.current = next;
    lastEmittedRef.current = hex;
    setHsva(next);
    onChange(hex);
  };

  const emitHex = (raw: string): void => {
    const normalized = normalizeColor(raw, currentHex);
    lastEmittedRef.current = normalized;
    const next = rgbaToHsva(parseColor(normalized));
    hsvaRef.current = next;
    setHsva(next);
    onChange(normalized);
  };

  const updateFromSv = (clientX: number, clientY: number): void => {
    const el = svRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const s = clampValue(((clientX - rect.left) / Math.max(1, rect.width)) * 100, 0, 100);
    const v = clampValue((1 - (clientY - rect.top) / Math.max(1, rect.height)) * 100, 0, 100);
    emit({ ...hsvaRef.current, s, v });
  };

  const onSvPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (disabled) return;
    event.preventDefault();
    event.stopPropagation();
    setSvDragging(true);
    updateFromSv(event.clientX, event.clientY);
    const handleMove = (moveEvent: PointerEvent) => {
      updateFromSv(moveEvent.clientX, moveEvent.clientY);
    };
    const handleUp = () => {
      setSvDragging(false);
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
  };

  const commitHex = (): void => {
    const raw = hexDraft.trim();
    if (!HEX_PATTERN.test(raw)) {
      setHexError(t('十六进制颜色格式不正确，例如 #rrggbb 或 #rrggbbaa'));
      setHexDraft(currentHex);
      return;
    }
    setHexError(null);
    const candidate = raw.startsWith('#') ? raw : `#${raw}`;
    const normalized = normalizeColor(candidate, currentHex);
    if (normalized !== currentHex) {
      emitHex(normalized);
    } else {
      setHexDraft(normalized);
    }
  };

  const applyChannel = (channel: 'r' | 'g' | 'b', next: number): void => {
    const base = hsvaToRgba(hsvaRef.current);
    emit(rgbaToHsva({ ...base, [channel]: next }));
  };

  return (
    <div
      className={`loom-color-panel ${compact ? 'is-compact' : ''}`}
      role="group"
      aria-label={ariaLabel || t('颜色选择器')}
      data-testid={`${prefix}-panel`}
    >
      <div className="loom-color-main">
        <div
          ref={svRef}
          className={`loom-color-sv ${svDragging ? 'is-dragging' : ''} ${disabled ? 'is-disabled' : ''}`}
          data-testid={`${prefix}-sv`}
          style={{ backgroundColor: `hsl(${hue}, 100%, 50%)` }}
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-label={t('饱和度与明度')}
          aria-valuenow={saturation}
          aria-valuemin={0}
          aria-valuemax={100}
          onPointerDown={onSvPointerDown}
          onKeyDown={(event) => {
            if (disabled) return;
            const step = event.shiftKey ? 10 : 1;
            const base = hsvaRef.current;
            if (event.key === 'ArrowLeft') emit({ ...base, s: clampValue(base.s - step, 0, 100) });
            else if (event.key === 'ArrowRight') emit({ ...base, s: clampValue(base.s + step, 0, 100) });
            else if (event.key === 'ArrowUp') emit({ ...base, v: clampValue(base.v + step, 0, 100) });
            else if (event.key === 'ArrowDown') emit({ ...base, v: clampValue(base.v - step, 0, 100) });
            else return;
            event.preventDefault();
          }}
        >
          <span className="loom-color-sv-white" aria-hidden="true" />
          <span className="loom-color-sv-black" aria-hidden="true" />
          <span
            className="loom-color-sv-thumb"
            aria-hidden="true"
            style={{
              left: `${saturation}%`,
              top: `${100 - brightness}%`,
              backgroundColor: currentHex,
            }}
          />
        </div>

        <div className="loom-color-preview-col">
          <div className="loom-color-preview-row">
            <span className="loom-color-preview-label">{t('当前色')}</span>
            <span className="loom-color-chip" data-testid={`${prefix}-current`} title={externalHex}>
              <i style={{ backgroundColor: externalHex }} />
            </span>
          </div>
          <div className="loom-color-preview-row">
            <span className="loom-color-preview-label">{t('新色')}</span>
            <span
              className="loom-color-chip loom-color-chip-new"
              data-testid={`${prefix}-next`}
              title={currentHex}
            >
              <i style={{ backgroundColor: currentHex }} />
            </span>
          </div>
          <div className="loom-color-preview-hex">{currentHex}</div>
        </div>
      </div>

      <div className="loom-color-slider-row">
        <span className="loom-color-slider-label">{t('色相')}</span>
        <div className="loom-color-slider">
          <span className="loom-color-slider-track loom-color-hue-track" aria-hidden="true" />
          <input
            className="loom-color-range"
            type="range"
            min={0}
            max={360}
            step={1}
            value={hue}
            disabled={disabled}
            data-testid={`${prefix}-hue`}
            aria-label={t('色相 0-360')}
            onChange={(event) => emit({ ...hsvaRef.current, h: clampValue(Number(event.target.value), 0, 360) })}
          />
        </div>
        <span className="loom-color-slider-value">{hue}°</span>
      </div>

      <div className="loom-color-slider-row">
        <span className="loom-color-slider-label">{t('不透明度')}</span>
        <div className="loom-color-slider">
          <span
            className="loom-color-slider-track loom-color-alpha-track"
            aria-hidden="true"
            style={{
              background: `linear-gradient(to right, rgba(${r}, ${g}, ${b}, 0), rgba(${r}, ${g}, ${b}, 1)), repeating-conic-gradient(#b8bfc9 0% 25%, #ffffff 0% 50%) 0 0 / 8px 8px`,
            }}
          />
          <input
            className="loom-color-range"
            type="range"
            min={0}
            max={100}
            step={1}
            value={alphaPercent}
            disabled={disabled}
            data-testid={`${prefix}-alpha-slider`}
            aria-label={t('不透明度 0-100')}
            onChange={(event) =>
              emit({ ...hsvaRef.current, a: clampValue(Number(event.target.value) / 100, 0, 1) })
            }
          />
        </div>
        <span className="loom-color-slider-value">{alphaPercent}%</span>
      </div>

      <div className="loom-color-inputs">
        <ColorNumberInput
          value={r}
          min={0}
          max={255}
          label="R"
          testId={`${prefix}-r`}
          ariaLabel={t('红色 0-255')}
          disabled={disabled}
          onCommit={(next) => applyChannel('r', next)}
        />
        <ColorNumberInput
          value={g}
          min={0}
          max={255}
          label="G"
          testId={`${prefix}-g`}
          ariaLabel={t('绿色 0-255')}
          disabled={disabled}
          onCommit={(next) => applyChannel('g', next)}
        />
        <ColorNumberInput
          value={b}
          min={0}
          max={255}
          label="B"
          testId={`${prefix}-b`}
          ariaLabel={t('蓝色 0-255')}
          disabled={disabled}
          onCommit={(next) => applyChannel('b', next)}
        />
        <ColorNumberInput
          value={hue}
          min={0}
          max={360}
          label="H"
          testId={`${prefix}-h`}
          ariaLabel={t('色相 0-360')}
          disabled={disabled}
          onCommit={(next) => emit({ ...hsvaRef.current, h: next })}
        />
        <ColorNumberInput
          value={saturation}
          min={0}
          max={100}
          label="S"
          testId={`${prefix}-s`}
          ariaLabel={t('饱和度 0-100')}
          disabled={disabled}
          onCommit={(next) => emit({ ...hsvaRef.current, s: next })}
        />
        <ColorNumberInput
          value={brightness}
          min={0}
          max={100}
          label="V"
          testId={`${prefix}-v`}
          ariaLabel={t('明度 0-100')}
          disabled={disabled}
          onCommit={(next) => emit({ ...hsvaRef.current, v: next })}
        />
        <ColorNumberInput
          value={alphaPercent}
          min={0}
          max={100}
          label={t('透明度')}
          testId={`${prefix}-alpha`}
          ariaLabel={t('不透明度 0-100')}
          disabled={disabled}
          onCommit={(next) => emit({ ...hsvaRef.current, a: clampValue(next / 100, 0, 1) })}
        />
      </div>

      <div className="loom-color-hex-row">
        <span className="loom-color-input-label">HEX</span>
        <input
          className="input loom-color-hex"
          type="text"
          value={hexDraft}
          disabled={disabled}
          spellCheck={false}
          autoComplete="off"
          data-testid={`${prefix}hex`}
          aria-label={t('十六进制颜色')}
          placeholder="#rrggbb 或 #rrggbbaa"
          onFocus={() => setHexFocused(true)}
          onChange={(event) => {
            setHexDraft(event.target.value);
            if (hexError) setHexError(null);
          }}
          onBlur={() => {
            commitHex();
            setHexFocused(false);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              commitHex();
              event.currentTarget.blur();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              setHexDraft(currentHex);
              setHexFocused(false);
              event.currentTarget.blur();
            }
          }}
        />
        <span className="loom-color-alpha-text" title={t('当前不透明度')}>
          {rgbaText(hsva)}
        </span>
      </div>
      {hexError && (
        <div className="field-error" role="alert" data-testid={`${prefix}-hex-error`}>
          {hexError}
        </div>
      )}

      {swatchList.length > 0 && (
        <div className="loom-color-swatches" role="group" aria-label={t('参考颜色')}>
          {swatchList.map((swatch, index) => {
            const normalized = normalizeColor(swatch, currentHex);
            // 参考色板没写 alpha 时沿用当前透明度（与拖动 SV / 色相一致），
            // 否则点一下色板就把透明度悄悄清成 100%。
            const target =
              normalized.length === 7
                ? formatColor({ ...parseColor(normalized, currentHex), a: hsva.a })
                : normalized;
            return (
              <button
                key={`${swatch}-${index}`}
                type="button"
                className={`loom-color-swatch ${target === currentHex ? 'is-active' : ''}`}
                data-testid={`${prefix}-swatch-${index}`}
                title={target}
                aria-label={`${t('使用参考颜色')} ${target}`}
                disabled={disabled}
                onClick={() => emitHex(target)}
              >
                <i style={{ backgroundColor: target }} />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ── 颜色字段控件 ─────────────────────────────────────────── */

export interface ColorFieldProps {
  spec: ColorSpec;
  doc: LoomDoc;
  value: string;
  /** 控件 data-testid 前缀；缺省 'field-color'。 */
  anchorId?: string;
  ariaLabel?: string;
  compact?: boolean;
  disabled?: boolean;
  onCommit(next: string): CommitResult;
}

interface PopoverPosition {
  left: number;
  top: number;
}

/**
 * 色块触发按钮 + 调色盘浮层。
 *
 * 右栏紧凑颜色字段与设置面板的颜色输入共用这一套：色块按钮、浮层定位、Esc 关闭、
 * 焦点归还、Tab 圈定都在这里，调用方只决定「用什么触发」和「怎么提交」。
 * `showHex` 为 false 时按钮只显示色块（设置面板另有 hex 文本输入框）。
 */
export interface ColorSwatchButtonProps {
  /** 当前颜色；空 / 非法文本按白色兜底。 */
  value: string;
  /** 调色盘输出规范化 hex；返回 false 表示未接受（色板回到已保存值）。 */
  onChange(next: string): boolean | void;
  /** data-testid 前缀：按钮即此前缀，浮层 / 色板为 `${anchorId}-popover` / `-panel`。 */
  anchorId: string;
  swatches?: string[];
  ariaLabel?: string;
  disabled?: boolean;
  /** 色板按紧凑形态渲染。 */
  compact?: boolean;
  /** 按钮内是否显示 hex 文本；外部另有 hex 输入框时传 false。 */
  showHex?: boolean;
}

export function ColorSwatchButton({
  value,
  onChange,
  swatches,
  anchorId,
  ariaLabel = '',
  disabled = false,
  compact = false,
  showHex = true,
}: ColorSwatchButtonProps) {
  const t = useT();
  const current = safeHex(value);
  const [open, setOpen] = useState(false);
  /** 改动被拒时自增，强制重建色板让本地草稿回到已保存值。 */
  const [panelKey, setPanelKey] = useState(0);
  const [popoverPos, setPopoverPos] = useState<PopoverPosition | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const commit = (next: string): boolean => {
    const normalized = normalizeColor(next, current);
    if (normalized === current) return true;
    if (onChange(normalized) === false) {
      setPanelKey((key) => key + 1);
      return false;
    }
    return true;
  };

  useLayoutEffect(() => {
    if (!open) {
      setPopoverPos(null);
      return;
    }
    const update = (): void => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const popover = popoverRef.current;
      const width = popover?.offsetWidth || 276;
      const height = popover?.offsetHeight || 400;
      let left = rect.left;
      let top = rect.bottom + 6;
      if (left + width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - width - 8);
      if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 6);
      setPopoverPos({ left, top });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, panelKey]);

  // 打开后把焦点移入浮层（role="dialog"），键盘用户可以直接操作调色盘。
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      popoverRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
        // Esc 关闭后把焦点还给色块按钮，键盘用户可以继续 Tab 浏览。
        triggerRef.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  // 打开态显式标记在 body 上：更外层的 Esc 处理（设置面板）据此让路。
  // 标记值是本次打开者的令牌，只有它自己关（Esc / 外点 / 卸载）时才清除。
  useEffect(() => {
    if (!open) return;
    const token = `color-popover-${(colorPopoverOpenSeq += 1)}`;
    document.body.dataset.colorPopoverOpen = token;
    return () => {
      if (document.body.dataset.colorPopoverOpen === token) delete document.body.dataset.colorPopoverOpen;
    };
  }, [open]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="loom-color-compact"
        data-testid={anchorId}
        data-value={current}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={ariaLabel || t('选择颜色')}
        title={`${current} · ${t('点击选色')}`}
        onClick={() => {
          if (disabled) return;
          setOpen((previous) => !previous);
        }}
      >
        <span className="loom-color-chip" aria-hidden="true">
          <i style={{ backgroundColor: current }} />
        </span>
        {showHex ? <span className="loom-color-compact-hex">{current}</span> : null}
      </button>

      {open && popoverPos
        ? createPortal(
            <div
              ref={popoverRef}
              className="loom-color-popover"
              data-testid={`${anchorId}-popover`}
              role="dialog"
              aria-label={ariaLabel || t('选择颜色')}
              tabIndex={-1}
              style={{ left: popoverPos.left, top: popoverPos.top }}
              onPointerDown={(event) => event.stopPropagation()}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => {
                if (event.key !== 'Tab') return;
                const popover = popoverRef.current;
                if (!popover) return;
                const focusable = Array.from(
                  popover.querySelectorAll<HTMLElement>(
                    'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
                  ),
                );
                if (focusable.length === 0) return;
                const first = focusable[0];
                const last = focusable[focusable.length - 1];
                const active = document.activeElement;
                if (!event.shiftKey && (active === last || active === popover)) {
                  event.preventDefault();
                  first.focus();
                } else if (event.shiftKey && (active === first || active === popover)) {
                  event.preventDefault();
                  last.focus();
                }
              }}
            >
              <ColorPickerPanel
                key={panelKey}
                value={current}
                onChange={commit}
                swatches={swatches}
                compact={compact}
                disabled={disabled}
                testIdPrefix={anchorId}
                ariaLabel={ariaLabel || t('颜色')}
              />
              <div className="loom-color-popover-foot">
                <Button
                  variant="subtle"
                  onClick={() => {
                    setOpen(false);
                    triggerRef.current?.focus({ preventScroll: true });
                  }}
                >
                  {t('完成')}
                </Button>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

export function ColorField({
  spec,
  value,
  anchorId = 'field-color',
  ariaLabel = '',
  compact = false,
  disabled = false,
  onCommit,
}: ColorFieldProps) {
  const t = useT();
  const feedback = useCommitFeedback();
  const fallback = safeHex(spec?.default, DEFAULT_COLOR);
  const current = safeHex(value, fallback);
  const swatches = Array.isArray(spec?.swatches) ? spec.swatches : [];
  const [panelKey, setPanelKey] = useState(0);

  const commit = (next: string): boolean => {
    const normalized = normalizeColor(next, current);
    if (normalized === current) {
      feedback.clearError();
      return true;
    }
    if (disabled) return false;
    const result = onCommit(normalized);
    if (!feedback.apply(result)) {
      setPanelKey((key) => key + 1);
      return false;
    }
    return true;
  };

  if (!compact) {
    return (
      <div className="loom-color-field" data-testid={anchorId}>
        <ColorPickerPanel
          key={panelKey}
          value={current}
          onChange={commit}
          swatches={swatches}
          disabled={disabled}
          testIdPrefix={anchorId}
          ariaLabel={ariaLabel || t('颜色')}
        />
        {feedback.error && (
          <div className="field-error" role="alert">
            {feedback.error}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="loom-color-field is-compact">
      <ColorSwatchButton
        value={current}
        onChange={commit}
        swatches={swatches}
        anchorId={anchorId}
        ariaLabel={ariaLabel}
        disabled={disabled}
        compact
      />
      {feedback.error && (
        <div className="field-error" role="alert">
          {feedback.error}
        </div>
      )}
    </div>
  );
}
