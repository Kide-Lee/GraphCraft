/**
 * 6 种标量字段配置的共用表单。
 *
 * 顶层字段、数组元素、字典值、按键覆盖值都复用这一个组件，避免 6 份重复实现。
 * `base` 决定 data-testid 前缀：顶层传空字符串时得到 `config-integer-min` 这类 QA 友好 id，
 * 嵌套时得到 `array-element-config-integer-min` 等。
 */

import { useState } from 'react';
import type {
  BooleanSpec,
  ColorSpec,
  DecimalSpec,
  EnumSpec,
  FileSpec,
  IntegerSpec,
  ScalarSpec,
  StringSpec,
  Vector3Spec,
} from '../../types';
import { toForwardSlashes } from '../../paths';
import { Icon } from '../../Icon';
import { decimalTickDeadZone } from '../../schema';
import { useT } from '../../i18n';
import { useSettingsContext } from './SettingsContext';
import { Button, NumberField, Segmented, SettingsField, Switch } from '../../ui';
import { normalizeExtension, parseExtensionTokens } from './labels';
import {
  ColorInput,
  isValidColorText,
  normalizeColorText,
  QUICK_COLOR_SWATCHES,
} from './ColorControl';

export interface ScalarSpecFormProps {
  spec: ScalarSpec;
  onChange(next: ScalarSpec): void;
  /** data-testid 前缀，例如 '' / 'array-element-' / 'dict-value-'。 */
  base?: string;
  defaultLabel?: string;
  /** 内置必需枚举字段的目标类型锁定。 */
  lockEnumTarget?: boolean;
}

export function ScalarSpecForm({ spec, onChange, base = '', defaultLabel = '默认值', lockEnumTarget = false }: ScalarSpecFormProps) {
  const prefix = `${base}config-${spec.type}-`;
  switch (spec.type) {
    case 'integer':
      return <IntegerSpecFields spec={spec} onChange={onChange} prefix={prefix} defaultLabel={defaultLabel} />;
    case 'decimal':
      return <DecimalSpecFields spec={spec} onChange={onChange} prefix={prefix} base={base} defaultLabel={defaultLabel} />;
    case 'string':
      return <StringSpecFields spec={spec} onChange={onChange} prefix={prefix} defaultLabel={defaultLabel} />;
    case 'boolean':
      return <BooleanSpecFields spec={spec} onChange={onChange} prefix={prefix} defaultLabel={defaultLabel} />;
    case 'enum':
      return (
        <EnumSpecFields
          spec={spec}
          onChange={onChange}
          prefix={prefix}
          defaultLabel={defaultLabel}
          lockEnumTarget={lockEnumTarget}
        />
      );
    case 'file':
      return <FileSpecFields spec={spec} onChange={onChange} prefix={prefix} defaultLabel={defaultLabel} />;
    case 'color':
      return <ColorSpecFields spec={spec} onChange={onChange} prefix={prefix} defaultLabel={defaultLabel} />;
    case 'vector3':
      return <Vector3SpecFields spec={spec} onChange={onChange} prefix={prefix} defaultLabel={defaultLabel} />;
    default:
      return null;
  }
}

/* ── 整数 ─────────────────────────────────────────────────── */

interface SpecFieldsProps<T extends ScalarSpec> {
  spec: T;
  onChange(next: ScalarSpec): void;
  prefix: string;
  defaultLabel: string;
}

function IntegerSpecFields({ spec, onChange, prefix, defaultLabel }: SpecFieldsProps<IntegerSpec>) {
  const t = useT();
  return (
    <>
      <div className="loom-settings-grid">
        <SettingsField label={t('最小值')}>
          <NumberField
            value={spec.min}
            onChange={(min) => onChange({ ...spec, min })}
            allowEmpty
            integer
            testId={`${prefix}min`}
            ariaLabel={t('整数最小值')}
            placeholder={t('不限')}
          />
        </SettingsField>
        <SettingsField label={t('最大值')}>
          <NumberField
            value={spec.max}
            onChange={(max) => onChange({ ...spec, max })}
            allowEmpty
            integer
            testId={`${prefix}max`}
            ariaLabel={t('整数最大值')}
            placeholder={t('不限')}
          />
        </SettingsField>
        <SettingsField label={t(defaultLabel)}>
          <NumberField
            value={spec.default}
            onChange={(next) => onChange({ ...spec, default: next ?? Number.NaN })}
            integer
            testId={`${prefix}default`}
            ariaLabel={t(`整数${defaultLabel}`)}
          />
        </SettingsField>
      </div>
    </>
  );
}

/* ── 小数 ─────────────────────────────────────────────────── */

interface DecimalFieldsProps extends SpecFieldsProps<DecimalSpec> {
  base: string;
}

/** 死区半径的展示文本：最多 2 位小数并去掉末尾 0；无有效死区时返回空串。 */
function formatDeadZone(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '';
  const rounded = Math.round(value * 100) / 100;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function DecimalSpecFields({ spec, onChange, prefix, base, defaultLabel }: DecimalFieldsProps) {
  const t = useT();
  const tickId = base === '' ? 'tick' : `${prefix}tick`;
  const deadZoneText = formatDeadZone(decimalTickDeadZone(spec));
  const updateTick = (index: number, raw: number | undefined) => {
    const ticks = [...spec.ticks];
    ticks[index] = raw ?? Number.NaN;
    onChange({ ...spec, ticks });
  };
  const removeTick = (index: number) => {
    onChange({ ...spec, ticks: spec.ticks.filter((_, itemIndex) => itemIndex !== index) });
  };
  const addTick = () => {
    const left = spec.sliderLeft;
    const right = spec.sliderRight;
    const midpoint =
      Number.isFinite(left) && Number.isFinite(right) && right > left
        ? Number(((left + right) / 2).toFixed(2))
        : 0;
    onChange({ ...spec, ticks: [...spec.ticks, midpoint] });
  };

  return (
    <>
      <div className="loom-settings-grid">
        <SettingsField label={t('最小值')}>
          <NumberField
            value={spec.min}
            onChange={(min) => onChange({ ...spec, min })}
            allowEmpty
            testId={`${prefix}min`}
            ariaLabel={t('小数最小值')}
            placeholder={t('不限')}
          />
        </SettingsField>
        <SettingsField label={t('最大值')}>
          <NumberField
            value={spec.max}
            onChange={(max) => onChange({ ...spec, max })}
            allowEmpty
            testId={`${prefix}max`}
            ariaLabel={t('小数最大值')}
            placeholder={t('不限')}
          />
        </SettingsField>
        <SettingsField label={t('滑动条左值')}>
          <NumberField
            value={spec.sliderLeft}
            onChange={(next) => onChange({ ...spec, sliderLeft: next ?? Number.NaN })}
            testId={`${prefix}slider-left`}
            ariaLabel={t('滑动条左值')}
          />
        </SettingsField>
        <SettingsField label={t('滑动条右值')}>
          <NumberField
            value={spec.sliderRight}
            onChange={(next) => onChange({ ...spec, sliderRight: next ?? Number.NaN })}
            testId={`${prefix}slider-right`}
            ariaLabel={t('滑动条右值')}
          />
        </SettingsField>
        <SettingsField label={t(defaultLabel)}>
          <NumberField
            value={spec.default}
            onChange={(next) => onChange({ ...spec, default: next ?? Number.NaN })}
            testId={`${prefix}default`}
            ariaLabel={t(`小数${defaultLabel}`)}
          />
        </SettingsField>
      </div>

      <div className="loom-settings-ticks">
        <span className="loom-settings-label">{t('刻度')}</span>
        {spec.ticks.length === 0 ? <span className="loom-settings-hint">{t('还没有刻度；留空也可以。')}</span> : null}
        {spec.ticks.map((tick, index) => (
          <div className="loom-settings-tick-row" key={`${index}-${spec.ticks.length}`}>
            <NumberField
              value={tick}
              onChange={(next) => updateTick(index, next)}
              testId={`${tickId}-input`}
              ariaLabel={t('第 {index} 个刻度', { index: index + 1 })}
              className="loom-settings-tick-input"
            />
            <button
              type="button"
              className="loom-settings-icon-btn"
              data-testid={`${tickId}-remove`}
              data-index={index}
              onClick={() => removeTick(index)}
              title={t('删除刻度')}
              aria-label={t('删除第 {index} 个刻度', { index: index + 1 })}
            >
              <Icon name="close" size={13} />
            </button>
          </div>
        ))}
        <Button variant="subtle" className="loom-settings-mini-btn" data-testid={`${tickId}-add`} onClick={addTick}>
          <Icon name="plus" size={13} />
          {t('添加刻度')}
        </Button>
      </div>

      <div className="loom-settings-inline-row">
        <Switch
          checked={spec.snapToTicks}
          onChange={(snapToTicks) => onChange({ ...spec, snapToTicks })}
          testId={`${prefix}snap`}
          label={t('拖动时靠近刻度自动吸附')}
        />
        <span className="loom-settings-hint">
          {deadZoneText
            ? t('拖动滑块时只有落在刻度附近（±{deadZone}）才吸附；数字输入不受吸附限制。', { deadZone: deadZoneText })
            : t('拖动滑块时只有靠近刻度才吸附；数字输入不受吸附限制。')}
        </span>
      </div>
      <p className="loom-settings-help">
        {deadZoneText
          ? t('每个刻度必须严格位于滑动条左右值之间；刻度间距需 ≥ 2×死区半径（当前 {deadZone}），刻度与左右值之间也要留出死区；滑动条左值必须小于右值。', {
              deadZone: deadZoneText,
            })
          : t('每个刻度必须严格位于滑动条左右值之间；刻度间距需 ≥ 2×死区半径，刻度与左右值之间也要留出死区；滑动条左值必须小于右值。')}
      </p>
    </>
  );
}

/* ── 字符串 ───────────────────────────────────────────────── */

function StringSpecFields({ spec, onChange, prefix, defaultLabel }: SpecFieldsProps<StringSpec>) {
  const t = useT();
  const maxLength = spec.maxLength !== undefined && Number.isFinite(spec.maxLength) && spec.maxLength >= 0 ? spec.maxLength : undefined;
  return (
    <>
      <div className="loom-settings-grid">
        <SettingsField label={t('显示方式')}>
          <Segmented<'short' | 'long'>
            value={spec.multiline ? 'long' : 'short'}
            onChange={(next) => onChange({ ...spec, multiline: next === 'long' })}
            ariaLabel={t('字符串显示方式')}
            options={[
              { value: 'short', label: t('短文本'), testId: `${prefix}short` },
              { value: 'long', label: t('长文本'), testId: `${prefix}long` },
            ]}
          />
        </SettingsField>
        <SettingsField label={t('最长字数')}>
          <NumberField
            value={spec.maxLength}
            onChange={(maxLengthValue) => onChange({ ...spec, maxLength: maxLengthValue })}
            allowEmpty
            integer
            testId={`${prefix}maxlength`}
            ariaLabel={t('最长字数')}
            placeholder={t('不限')}
          />
        </SettingsField>
      </div>
      {/* 长文本默认值是文本域，需要整行宽度：保持标签在上、控件在下的纵向布局。 */}
      <SettingsField label={t(defaultLabel)} inline={!spec.multiline}>
        {spec.multiline ? (
          <textarea
            className="input loom-settings-textarea"
            data-testid={`${prefix}default`}
            value={spec.default}
            onChange={(event) => onChange({ ...spec, default: event.target.value })}
            aria-label={t(`字符串${defaultLabel}`)}
            maxLength={maxLength}
            rows={3}
            spellCheck={false}
          />
        ) : (
          <input
            className="input"
            data-testid={`${prefix}default`}
            value={spec.default}
            onChange={(event) => onChange({ ...spec, default: event.target.value })}
            aria-label={t(`字符串${defaultLabel}`)}
            maxLength={maxLength}
            spellCheck={false}
          />
        )}
      </SettingsField>
    </>
  );
}

/* ── 布尔 ─────────────────────────────────────────────────── */

function BooleanSpecFields({ spec, onChange, prefix, defaultLabel }: SpecFieldsProps<BooleanSpec>) {
  const t = useT();
  // 布尔默认值也是「标签 + 控件同行」：与整数字段的最小值/最大值保持同一列宽。
  return (
    <SettingsField label={t(defaultLabel)}>
      <Switch
        checked={spec.default}
        onChange={(next) => onChange({ ...spec, default: next })}
        testId={`${prefix}default`}
        label={t(defaultLabel)}
      />
    </SettingsField>
  );
}

/* ── 枚举 ─────────────────────────────────────────────────── */

function EnumSpecFields({
  spec,
  onChange,
  prefix,
  defaultLabel,
  lockEnumTarget,
}: SpecFieldsProps<EnumSpec> & { lockEnumTarget: boolean }) {
  const t = useT();
  const ctx = useSettingsContext();
  const displayTarget = ctx.toDisplayTarget(spec.enumType);
  const options =
    displayTarget && !ctx.targetOptions.includes(displayTarget)
      ? [displayTarget, ...ctx.targetOptions]
      : ctx.targetOptions;
  const elements = ctx.resolveElements(spec.enumType);
  const elementNames = Object.keys(elements);
  const defaultDisplay = spec.default && elements[spec.default] ? spec.default : '';

  const changeTarget = (displayValue: string) => {
    const stored = ctx.toStoredTarget(displayValue);
    const nextElements = ctx.resolveElements(stored);
    const keepDefault = spec.default === '' || Boolean(nextElements[spec.default]);
    onChange({ ...spec, enumType: stored, default: keepDefault ? spec.default : '' });
  };

  return (
    <>
      <div className="loom-settings-grid">
        <SettingsField label={t('目标枚举类型')}>
          <select
            className="input"
            data-testid={`${prefix}target`}
            value={displayTarget}
            onChange={(event) => changeTarget(event.target.value)}
            aria-label={t('目标枚举类型')}
            title={lockEnumTarget ? t('内置字段的目标类型不可修改') : undefined}
            disabled={lockEnumTarget}
          >
            {displayTarget === '' ? <option value="">{t('（请选择目标类型）')}</option> : null}
            {options.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </SettingsField>
        <SettingsField label={t(defaultLabel)}>
          <select
            className="input"
            data-testid={`${prefix}default`}
            value={defaultDisplay}
            onChange={(event) => onChange({ ...spec, default: event.target.value })}
            aria-label={t(`枚举${defaultLabel}`)}
          >
            <option value="">{t('（空）')}</option>
            {elementNames.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </SettingsField>
      </div>

      <div className="loom-settings-inline-row">
        <Switch
          checked={spec.autoExtend}
          onChange={(autoExtend) => onChange({ ...spec, autoExtend })}
          testId={`${prefix}auto-extend`}
          label={t('自动扩展')}
        />
        <span className="loom-settings-hint">{t('输入未知值时自动创建目标元素')}</span>
      </div>
      <div className="loom-settings-inline-row">
        <Switch
          checked={spec.allowCycle}
          onChange={(allowCycle) => onChange({ ...spec, allowCycle })}
          testId={`${prefix}allow-cycle`}
          label={t('允许组成引用环')}
        />
      </div>

      {elementNames.length === 0 ? (
        <p className="loom-settings-help">
          {t('目标枚举「{target}」还没有元素；默认值只能先留空，之后在左侧列表添加元素。', {
            target: displayTarget || t('未选择'),
          })}
        </p>
      ) : null}
    </>
  );
}

/* ── 文件地址 ─────────────────────────────────────────────── */

function FileSpecFields({ spec, onChange, prefix, defaultLabel }: SpecFieldsProps<FileSpec>) {
  const t = useT();
  const [extensionDraft, setExtensionDraft] = useState('');
  const modeTestId = `${prefix}root-mode`;

  const commitExtensions = (raw: string) => {
    const tokens = parseExtensionTokens(raw);
    if (tokens.length === 0) {
      setExtensionDraft('');
      return;
    }
    const merged = [...spec.allowedExtensions];
    for (const token of tokens) {
      if (!merged.some((existing) => normalizeExtension(existing) === token)) merged.push(token);
    }
    onChange({ ...spec, allowedExtensions: merged });
    setExtensionDraft('');
  };

  const removeExtension = (extension: string) => {
    onChange({ ...spec, allowedExtensions: spec.allowedExtensions.filter((item) => item !== extension) });
  };

  const pickDirectory = async () => {
    const files = window.graphCraft?.files;
    if (!files) return;
    try {
      const picked = await files.pickDirectory({ title: t('选择根目录') });
      if (picked) onChange({ ...spec, rootMode: 'custom', rootPath: toForwardSlashes(picked) });
    } catch {
      // 用户取消或系统选择器失败时保持原值。
    }
  };

  return (
    <>
      <div className="loom-settings-grid">
        <SettingsField label={t('根目录模式')}>
          <Segmented<'project' | 'custom'>
            value={spec.rootMode}
            onChange={(rootMode) => onChange({ ...spec, rootMode })}
            ariaLabel={t('文件根目录模式')}
            testId={modeTestId}
            options={[
              { value: 'project', label: t('项目文件目录'), testId: `${prefix}root-project` },
              { value: 'custom', label: t('自定义目录'), testId: `${prefix}root-custom` },
            ]}
          />
        </SettingsField>
        {/* 目录输入与「选择目录」按钮要并排，纵向布局才放得下。 */}
        {spec.rootMode === 'custom' ? (
          <SettingsField label={t('自定义根目录')} inline={false}>
            <div className="loom-settings-inline-control">
              <input
                className="input"
                data-testid={`${prefix}root-path`}
                value={spec.rootPath}
                onChange={(event) => onChange({ ...spec, rootPath: toForwardSlashes(event.target.value) })}
                aria-label={t('自定义根目录')}
                title={t('必须是绝对路径')}
                placeholder={t('例如：D:/game/assets')}
                spellCheck={false}
              />
              <Button
                variant="subtle"
                className="loom-settings-mini-btn"
                data-testid={`${prefix}pick-dir`}
                onClick={pickDirectory}
                title={t('选择根目录')}
              >
                <Icon name="folderOpen" size={14} />
                {t('选择目录')}
              </Button>
            </div>
          </SettingsField>
        ) : null}
      </div>

      <div className="loom-settings-extensions">
        <span className="loom-settings-label">{t('允许的文件类型')}</span>
        <div className="loom-settings-tags">
          {spec.allowedExtensions.map((extension) => (
            <span className="loom-settings-tag" key={extension}>
              {extension}
              <button
                type="button"
                data-testid={`${prefix}ext-remove`}
                data-ext={extension}
                onClick={() => removeExtension(extension)}
                aria-label={t('移除文件类型 {ext}', { ext: extension })}
                title={t('移除')}
              >
                <Icon name="close" size={11} />
              </button>
            </span>
          ))}
          <input
            className="input loom-settings-tag-input"
            data-testid={`${prefix}ext-input`}
            value={extensionDraft}
            onChange={(event) => setExtensionDraft(event.target.value)}
            onBlur={() => commitExtensions(extensionDraft)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ',' || event.key === '，') {
                event.preventDefault();
                commitExtensions(extensionDraft);
              }
            }}
            aria-label={t('添加允许的文件类型')}
            placeholder={spec.allowedExtensions.length === 0 ? t('例如 .png, .json（留空不限）') : t('添加 .ext')}
            spellCheck={false}
          />
          <Button
            variant="subtle"
            className="loom-settings-mini-btn"
            data-testid={`${prefix}ext-add`}
            onClick={() => commitExtensions(extensionDraft)}
          >
            <Icon name="plus" size={13} />
            {t('添加')}
          </Button>
        </div>
        <p className="loom-settings-help">{t('留空表示不限文件类型；扩展名会规范成小写 `.ext`。')}</p>
      </div>

      <SettingsField label={t(defaultLabel)}>
        <input
          className="input"
          data-testid={`${prefix}default`}
          value={spec.default}
          onChange={(event) => onChange({ ...spec, default: toForwardSlashes(event.target.value) })}
          aria-label={t(`文件地址${defaultLabel}`)}
          title={t('相对路径用正斜杠；也可以直接填绝对路径')}
          placeholder={t('例如：textures/iron.png')}
          spellCheck={false}
        />
      </SettingsField>
    </>
  );
}

/* ── 三维向量 ─────────────────────────────────────────────── */

const VECTOR_AXES = ['x', 'y', 'z'] as const;

function Vector3SpecFields({ spec, onChange, prefix, defaultLabel }: SpecFieldsProps<Vector3Spec>) {
  const t = useT();
  const defaultAria = t(`三维向量${defaultLabel}`);
  const setDefaultAxis = (axis: (typeof VECTOR_AXES)[number], next: number | undefined) => {
    onChange({ ...spec, default: { ...spec.default, [axis]: next ?? Number.NaN } });
  };
  return (
    <>
      <div className="loom-settings-grid">
        <SettingsField label={t('最小值')}>
          <NumberField
            value={spec.min}
            onChange={(min) => onChange({ ...spec, min })}
            allowEmpty
            testId={`${prefix}min`}
            ariaLabel={t('三维向量最小值')}
            placeholder={t('不限')}
          />
        </SettingsField>
        <SettingsField label={t('最大值')}>
          <NumberField
            value={spec.max}
            onChange={(max) => onChange({ ...spec, max })}
            allowEmpty
            testId={`${prefix}max`}
            ariaLabel={t('三维向量最大值')}
            placeholder={t('不限')}
          />
        </SettingsField>
        <SettingsField label={t('步长')}>
          <NumberField
            value={spec.step}
            onChange={(next) => onChange({ ...spec, step: next ?? Number.NaN })}
            testId={`${prefix}step`}
            ariaLabel={t('三维向量步长')}
            placeholder="1"
          />
        </SettingsField>
        <SettingsField label={t(defaultLabel)}>
          <div className="loom-vector loom-vector--settings" role="group" aria-label={defaultAria}>
            {VECTOR_AXES.map((axis) => (
              <NumberField
                key={axis}
                value={spec.default[axis]}
                onChange={(next) => setDefaultAxis(axis, next)}
                testId={`${prefix}default-${axis}`}
                ariaLabel={`${defaultAria} ${axis.toUpperCase()}`}
              />
            ))}
          </div>
        </SettingsField>
      </div>
      <p className="loom-settings-help">
        {t('三维向量的 X、Y、Z 三个坐标共用这里的取值范围和步长；默认值必须三个坐标都是有效数字。')}
      </p>
    </>
  );
}

/* ── 颜色 ─────────────────────────────────────────────────── */

function ColorSpecFields({ spec, onChange, prefix, defaultLabel }: SpecFieldsProps<ColorSpec>) {
  const t = useT();
  const [swatchDraft, setSwatchDraft] = useState('');
  const [swatchError, setSwatchError] = useState<string | null>(null);

  const addSwatch = (raw?: string) => {
    const candidate = (raw ?? swatchDraft).trim();
    if (!candidate) {
      setSwatchError(t('颜色不能为空'));
      return;
    }
    if (!isValidColorText(candidate)) {
      setSwatchError(t('颜色格式不正确，请填写 #rrggbb 或 #rrggbbaa'));
      return;
    }
    const normalized = normalizeColorText(candidate);
    const nextSwatches = spec.swatches.includes(normalized)
      ? spec.swatches
      : [...spec.swatches, normalized];
    onChange({ ...spec, swatches: nextSwatches });
    setSwatchDraft('');
    setSwatchError(null);
  };

  const removeSwatch = (index: number) => {
    onChange({ ...spec, swatches: spec.swatches.filter((_, itemIndex) => itemIndex !== index) });
  };

  return (
    <>
      <SettingsField label={t(defaultLabel)}>
        <ColorInput
          value={spec.default}
          onChange={(next) => onChange({ ...spec, default: next })}
          testId={`${prefix}default`}
          pickerTestId={`${prefix}default-picker`}
          errorTestId={`${prefix}default-error`}
          ariaLabel={t(`颜色${defaultLabel}`)}
          placeholder={t('#rrggbb 或 #rrggbbaa')}
          fallbackColor={spec.default}
        />
      </SettingsField>

      <div className="loom-settings-color-swatches">
        <span className="loom-settings-label">{t('参考颜色')}</span>
        <div className="loom-settings-color-swatch-list">
          {spec.swatches.length === 0 ? (
            <span className="loom-settings-hint">{t('还没有参考颜色。')}</span>
          ) : null}
          {spec.swatches.map((swatch, index) => (
            <span
              className="loom-settings-color-swatch"
              key={`${swatch}-${index}`}
              data-testid={`${prefix}swatch`}
              data-color={swatch}
              title={swatch}
            >
              <span className="loom-settings-color-chip" style={{ background: swatch }} aria-hidden="true" />
              <span className="loom-settings-color-swatch-text">{swatch}</span>
              <button
                type="button"
                data-testid={`${prefix}swatch-remove`}
                data-index={index}
                data-color={swatch}
                onClick={() => removeSwatch(index)}
                title={t('移除参考颜色')}
                aria-label={t('移除参考颜色 {swatch}', { swatch })}
              >
                <Icon name="close" size={11} />
              </button>
            </span>
          ))}
        </div>

        <div
          className="loom-settings-color-add-row"
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              addSwatch();
            }
          }}
        >
          <ColorInput
            value={swatchDraft}
            onChange={(next) => {
              setSwatchDraft(next);
              setSwatchError(null);
            }}
            testId={`${prefix}swatch-input`}
            pickerTestId={`${prefix}swatch-picker`}
            errorTestId={`${prefix}swatch-input-error`}
            silentInvalid
            ariaLabel={t('添加参考颜色')}
            placeholder={t('例如 #ff6b6b')}
            normalizeOnBlur={false}
          />
          <Button
            variant="subtle"
            className="loom-settings-mini-btn"
            data-testid={`${prefix}swatch-add`}
            onClick={() => addSwatch()}
          >
            <Icon name="plus" size={13} />
            {t('添加')}
          </Button>
        </div>
        {swatchError ? (
          <span className="loom-settings-field-error" data-testid={`${prefix}swatch-error`} role="alert">
            {swatchError}
          </span>
        ) : null}

        {spec.swatches.length === 0 ? (
          <div className="loom-settings-color-quick">
            <span className="loom-settings-hint">{t('常用色：')}</span>
            {QUICK_COLOR_SWATCHES.map((color) => (
              <button
                key={color}
                type="button"
                className="loom-settings-color-quick-btn"
                data-testid={`${prefix}swatch-quick`}
                data-color={color}
                title={t('添加 {color}', { color })}
                aria-label={t('添加常用色 {color}', { color })}
                onClick={() => addSwatch(color)}
              >
                <span className="loom-settings-color-chip" style={{ background: color }} aria-hidden="true" />
                {color}
              </button>
            ))}
          </div>
        ) : null}
      </div>

    </>
  );
}
