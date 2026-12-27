/**
 * 选择配置表单（值字段 / 字典键共用）。
 *
 * 负责：
 * - 来源切换：引用资源（目标类型元素） / 自定义选项（字段内 options）；
 * - 单选 / 多选（仅值字段；字典键恒单选）；
 * - 引用来源：目标选择类型、自动扩展、允许组成引用环、箭头朝向；
 * - 自定义选项：有序列表，可添加 / 重命名 / 删除 / 上下移动；
 * - 默认值：单选下拉或多选复选组，随来源 / 选项 / 单选多选自动收拢；
 * - 资源分类字段（categoryLocked）：固定为自定义选项 + 单选，来源与选择方式禁用，
 *   选项与默认值仍可编辑；同时隐藏引用类配置。
 *
 * 不直接改文档：所有修改通过 onChange 回到草稿；删除正在被元素值使用的选项、
 * 多选改单选但已有多个选中值时，在这里阻止并给出明确提示（core 还有双保险）。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChoiceSource, OptionLabelMap } from '../../types';
import { countElementsWithMultipleSelections, countOptionUsageInElements } from './choiceUsage';
import { dataLanguageLabel, useI18n } from '../../i18n';
import { Icon } from '../../Icon';
import { Button, Segmented, SettingsField, Switch } from '../../ui';
import {
  choiceOptionDisplayFor,
  normalizeChoiceOptions,
  removeOptionLabelsKey,
  renameOptionLabelsKey,
  setOptionLabel,
} from '../../schema';
import {
  coerceChoiceDefault,
  removeChoiceDefault,
  renameChoiceDefault,
  type ChoiceConfigData,
} from './choice';
import { EnumChoiceInput } from './EnumValueControl';
import { useSettingsContext } from './SettingsContext';

export interface ChoiceConfigFieldsProps {
  config: ChoiceConfigData;
  onChange(next: ChoiceConfigData): void;
  /** data-testid 前缀，例如 config-enum- / config-dict-key- / array-element-config-enum-。 */
  prefix: string;
  /** value = 选择字段值（支持多选与默认值）；dictKey = 字典键（恒单选、无默认值配置）。 */
  mode: 'value' | 'dictKey';
  defaultLabel?: string;
  /** 是否为资源分类字段：锁定为自定义选项 + 单选，选项与默认值可编辑。 */
  categoryLocked?: boolean;
  /** 引用来源下目标选择类型是否锁定（内置必需的非分类引用字段，core 同样禁止改目标）。 */
  lockTarget?: boolean;
  /** 字段显示名（用于提示文案）。 */
  fieldName?: string;
  /** 在字段内部定位本配置的路径（用于已有值统计），默认 []。 */
  choicePath?: string[];
  /** 旧文档里定位字段的候选名（原名、新名），用于已有值统计。 */
  usageFieldNames?: string[];
  /** 引用来源下目标类型下拉的 data-testid；缺省 `${prefix}target`。 */
  targetTestId?: string;
  /** 内联选项改名（已 trim）时通知面板记录改名映射。 */
  onOptionRename?(from: string, to: string): void;
  /** 内联选项被删除时通知面板清理该选项对应的改名映射。 */
  onOptionRemoved?(option: string): void;
  /**
   * 本配置块当前的校验错误（选项重复/超长/正在被使用、多选改单选被阻止等）。
   * 面板据此在保存前阻断；即使这里阻止了更新、草稿仍保留旧合法配置，也不能静默丢弃改动。
   */
  onValidationError?(error: string | null): void;
}

export function ChoiceConfigFields({
  config,
  onChange,
  prefix,
  mode,
  defaultLabel = '默认值',
  categoryLocked = false,
  lockTarget = false,
  fieldName,
  choicePath = [],
  usageFieldNames = [],
  targetTestId,
  onOptionRename,
  onOptionRemoved,
  onValidationError,
}: ChoiceConfigFieldsProps) {
  const { t, locale } = useI18n();
  const ctx = useSettingsContext();
  const [optionError, setOptionError] = useState<string | null>(null);
  const [multipleError, setMultipleError] = useState<string | null>(null);
  const [translationError, setTranslationError] = useState<string | null>(null);
  /** 当前正在编辑译文的语言；空串表示未选择（保持单输入外观）。 */
  const [translationLanguage, setTranslationLanguage] = useState('');
  const onValidationErrorRef = useRef(onValidationError);
  onValidationErrorRef.current = onValidationError;

  // 把当前可见校验错误上抛给面板保存前阻断；错误清空时同步撤回。
  useEffect(() => {
    onValidationErrorRef.current?.(optionError ?? multipleError ?? translationError ?? null);
  }, [optionError, multipleError, translationError]);
  // 收起字段 / 切换键类型 / 关闭面板时清掉本槽位的错误，避免残留阻断保存。
  useEffect(
    () => () => {
      onValidationErrorRef.current?.(null);
    },
    [],
  );

  const effectiveSource: ChoiceSource = categoryLocked
    ? 'inline'
    : config.source === 'inline'
      ? 'inline'
      : 'reference';
  const effectiveMultiple = mode === 'value' && !categoryLocked && config.multiple === true;
  const rawOptions = Array.isArray(config.options) ? config.options : [];
  const cleanOptions = useMemo(() => normalizeChoiceOptions(rawOptions), [rawOptions]);

  const displayLanguage = ctx.doc?.localization?.displayLanguage ?? '';
  const docLanguages = useMemo(() => {
    const raw = ctx.doc?.localization?.languages;
    if (!Array.isArray(raw)) return [] as string[];
    const seen = new Set<string>();
    const list: string[] = [];
    for (const item of raw) {
      if (typeof item !== 'string' || !item || seen.has(item)) continue;
      seen.add(item);
      list.push(item);
    }
    return list;
  }, [ctx.doc?.localization]);
  const languagesKey = docLanguages.join('\u0000');
  // 主语言（源语言）就是选项键本身；翻译语言下拉排除它，而不是排除显示语言。
  const sourceLanguage =
    ctx.doc?.localization?.sourceLanguage ||
    docLanguages[0] ||
    displayLanguage;
  const translationLanguages = useMemo(
    () => docLanguages.filter((code) => code !== sourceLanguage),
    [docLanguages, sourceLanguage],
  );
  // 切换主语言 / 语言列表变更导致当前选择的翻译语言失效时，回退为未选择。
  useEffect(() => {
    if (!translationLanguage) return;
    if (translationLanguage === sourceLanguage || !docLanguages.includes(translationLanguage)) {
      setTranslationLanguage('');
      setTranslationError(null);
    }
  }, [translationLanguage, sourceLanguage, languagesKey]);

  const targetDisplay = effectiveSource === 'reference' && config.enumType ? ctx.toDisplayTarget(config.enumType) : '';
  const targetOptions =
    targetDisplay && !ctx.targetOptions.includes(targetDisplay)
      ? [targetDisplay, ...ctx.targetOptions]
      : ctx.targetOptions;
  const targetNames = useMemo(
    () =>
      effectiveSource === 'reference' && config.enumType ? ctx.resolveElementNames(config.enumType) : [],
    [effectiveSource, config.enumType, ctx],
  );
  const names = effectiveSource === 'inline' ? cleanOptions : targetNames;
  /** 默认值选择器的显示名：内联取 optionLabels，引用取目标元素名称译文。 */
  const choiceDisplayLabel = (name: string): string =>
    choiceOptionDisplayFor(
      effectiveSource === 'inline'
        ? { source: 'inline', enumType: '', options: cleanOptions, optionLabels: config.optionLabels }
        : { source: 'reference', enumType: config.enumType, options: [] },
      name,
      ctx.doc,
      displayLanguage,
    );

  const emit = (patch: Partial<ChoiceConfigData>) => {
    const next: ChoiceConfigData = { ...config, ...patch };
    if (mode !== 'value') {
      delete next.default;
      delete next.multiple;
    } else if (categoryLocked) {
      next.source = 'inline';
      next.multiple = false;
    }
    const nextSource = categoryLocked ? 'inline' : next.source === 'inline' ? 'inline' : 'reference';
    if (nextSource !== 'inline' || !next.optionLabels || Object.keys(next.optionLabels).length === 0) {
      delete next.optionLabels;
    }
    onChange(next);
  };

  const emitOptions = (
    nextOptions: string[],
    nextDefault?: string | string[],
    labelsPatch?: { optionLabels: OptionLabelMap | undefined },
  ) => {
    const patch: Partial<ChoiceConfigData> = { options: nextOptions };
    if (labelsPatch) patch.optionLabels = labelsPatch.optionLabels;
    if (mode === 'value') {
      patch.default =
        nextDefault !== undefined
          ? nextDefault
          : coerceChoiceDefault(config.default, normalizeChoiceOptions(nextOptions), effectiveMultiple);
    }
    emit(patch);
  };

  /* ── 来源 / 目标 / 单选多选 ─────────────────────────────── */

  const changeSource = (nextSource: ChoiceSource) => {
    if (categoryLocked || nextSource === effectiveSource) return;
    setOptionError(null);
    setMultipleError(null);
    setTranslationError(null);
    setTranslationLanguage('');
    const nextConfig: ChoiceConfigData = { ...config, source: nextSource };
    if (nextSource !== 'inline') delete nextConfig.optionLabels;
    if (mode === 'value') {
      const rawNames =
        nextSource === 'inline'
          ? normalizeChoiceOptions(config.options)
          : config.enumType
            ? ctx.resolveElementNames(config.enumType)
            : [];
      nextConfig.default = coerceChoiceDefault(config.default, rawNames, effectiveMultiple);
    }
    onChange(nextConfig);
  };

  const changeTarget = (displayValue: string) => {
    if (categoryLocked) return;
    const stored = ctx.toStoredTarget(displayValue);
    const nextNames = ctx.resolveElementNames(stored);
    const nextConfig: ChoiceConfigData = { ...config, enumType: stored };
    if (mode === 'value') {
      nextConfig.default = coerceChoiceDefault(config.default, nextNames, effectiveMultiple);
    }
    emit(nextConfig);
  };

  const changeMultiple = (nextMultiple: boolean) => {
    if (mode !== 'value' || categoryLocked || nextMultiple === effectiveMultiple) return;
    if (!nextMultiple) {
      const count = countElementsWithMultipleSelections({
        doc: ctx.doc,
        typeName: ctx.editingTypeName,
        fieldNames: usageFieldNames,
        path: choicePath,
      });
      if (count > 0) {
        setMultipleError(
          t('字段「{name}」已有 {count} 个元素选择了多个选项，不能改为单选；请先在元素中只保留一个选项', {
            name: fieldName || t('未命名'),
            count,
          }),
        );
        return;
      }
    }
    setMultipleError(null);
    setOptionError(null);
    emit({
      multiple: nextMultiple,
      default: coerceChoiceDefault(config.default, names, nextMultiple),
    });
  };

  /* ── 内联选项编辑 ───────────────────────────────────────── */

  const commitOption = (index: number, raw: string): boolean => {
    const options = rawOptions;
    const oldRaw = options[index] ?? '';
    const oldTrim = oldRaw.trim();
    const nextTrim = raw.trim();
    if (nextTrim === '') {
      // 输入提交永远不隐式删除选项：清空后失焦只恢复原值；删除只通过垃圾桶按钮
      // （避免清空 B 后点 B 行垃圾桶时，blur 先删 B、click 又按复用下标删到 C）。
      return true;
    }
    if (nextTrim.length > 60) {
      setOptionError(t('选项「{option}」不能超过 60 个字符', { option: nextTrim }));
      return false;
    }
    if (nextTrim === oldTrim) return true;
    if (options.some((option, itemIndex) => itemIndex !== index && (option ?? '').trim() === nextTrim)) {
      setOptionError(t('选项「{option}」已存在', { option: nextTrim }));
      return false;
    }
    setOptionError(null);
    const nextOptions = options.map((option, itemIndex) => (itemIndex === index ? nextTrim : option));
    const nextLabels = renameOptionLabelsKey(config.optionLabels, oldTrim, nextTrim);
    const labelsPatch =
      nextLabels !== config.optionLabels ? { optionLabels: nextLabels } : undefined;
    if (oldTrim && mode === 'value') {
      onOptionRename?.(oldTrim, nextTrim);
      emitOptions(
        nextOptions,
        renameChoiceDefault(config.default, oldTrim, nextTrim, effectiveMultiple),
        labelsPatch,
      );
    } else {
      if (oldTrim) onOptionRename?.(oldTrim, nextTrim);
      emitOptions(nextOptions, undefined, labelsPatch);
    }
    return true;
  };

  const deleteOption = (index: number): boolean => {
    const options = rawOptions;
    const oldTrim = (options[index] ?? '').trim();
    if (!oldTrim) {
      setOptionError(null);
      emitOptions(options.filter((_, itemIndex) => itemIndex !== index));
      return true;
    }
    const used = countOptionUsageInElements({
      doc: ctx.doc,
      typeName: ctx.editingTypeName,
      fieldNames: usageFieldNames,
      path: choicePath,
      option: oldTrim,
    });
    if (used > 0) {
      setOptionError(
        t('选项「{option}」仍被 {count} 个元素使用，不能删除', { option: oldTrim, count: used }),
      );
      return false;
    }
    setOptionError(null);
    setTranslationError(null);
    onOptionRemoved?.(oldTrim);
    const nextOptions = options.filter((_, itemIndex) => itemIndex !== index);
    const nextLabels = removeOptionLabelsKey(config.optionLabels, oldTrim);
    const labelsPatch =
      nextLabels !== config.optionLabels ? { optionLabels: nextLabels } : undefined;
    if (mode === 'value') {
      emitOptions(
        nextOptions,
        removeChoiceDefault(config.default, oldTrim, effectiveMultiple),
        labelsPatch,
      );
    } else {
      emitOptions(nextOptions, undefined, labelsPatch);
    }
    return true;
  };

  /** 当前选项键在当前翻译语言下的已存译文。 */
  const translationFor = (index: number, language: string): string => {
    if (!language) return '';
    const labels = config.optionLabels;
    if (!labels) return '';
    const optionKey = (rawOptions[index] ?? '').trim();
    if (!optionKey || !Object.prototype.hasOwnProperty.call(labels, optionKey)) return '';
    const entries = labels[optionKey];
    if (!entries || typeof entries !== 'object') return '';
    const text = entries[language];
    return typeof text === 'string' ? text : '';
  };

  /** 设置 / 清空某选项在指定语言下的译文（空串删除译文并回退到选项键）。 */
  const commitTranslation = (index: number, language: string, raw: string): boolean => {
    const optionKey = (rawOptions[index] ?? '').trim();
    if (!optionKey) {
      setTranslationError(t('选项名称不能为空'));
      return false;
    }
    const nextText = raw.trim();
    const existing = translationFor(index, language);
    if (nextText === '') {
      if (existing === '') {
        setTranslationError(null);
        return true;
      }
      setTranslationError(null);
      emit({
        optionLabels: setOptionLabel(config.optionLabels, optionKey, language, ''),
      });
      return true;
    }
    if (nextText.length > 60) {
      setTranslationError(t('译文不能超过 60 个字符'));
      return false;
    }
    if (/[\u0000-\u001f\u007f]/.test(nextText)) {
      setTranslationError(t('译文不能包含控制字符'));
      return false;
    }
    if (nextText === existing) {
      setTranslationError(null);
      return true;
    }
    setTranslationError(null);
    emit({
      optionLabels: setOptionLabel(config.optionLabels, optionKey, language, nextText),
    });
    return true;
  };

  const changeTranslationLanguage = (code: string) => {
    setTranslationLanguage(code);
    setTranslationError(null);
  };

  const moveOption = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= rawOptions.length) return;
    setOptionError(null);
    const nextOptions = [...rawOptions];
    const [item] = nextOptions.splice(index, 1);
    nextOptions.splice(target, 0, item);
    emitOptions(nextOptions);
  };

  const addOption = () => {
    setOptionError(null);
    emitOptions([...rawOptions, '']);
  };

  /* ── 渲染 ───────────────────────────────────────────────── */

  const rootTestId = `${prefix}config`;
  const targetId = targetTestId ?? `${prefix}target`;
  const sourceLockHint = categoryLocked ? t('资源分类字段固定为内联单选') : undefined;

  return (
    <div
      className="loom-settings-choice-config"
      data-testid={rootTestId}
      data-source={effectiveSource}
      data-multiple={effectiveMultiple ? 'true' : 'false'}
      data-category-locked={categoryLocked ? 'true' : 'false'}
    >
      <div className="loom-settings-grid">
        <SettingsField label={t('选项来源')}>
          <Segmented<ChoiceSource>
            value={effectiveSource}
            onChange={changeSource}
            disabled={categoryLocked}
            ariaLabel={t('选项来源')}
            testId={`${prefix}source`}
            options={[
              {
                value: 'reference',
                label: t('引用资源'),
                testId: `${prefix}source-reference`,
                title: sourceLockHint,
              },
              {
                value: 'inline',
                label: t('自定义选项'),
                testId: `${prefix}source-inline`,
                title: sourceLockHint,
              },
            ]}
          />
        </SettingsField>
        {effectiveSource === 'reference' ? (
          <SettingsField label={t('目标选择类型')}>
            <select
              className="input"
              data-testid={targetId}
              value={targetDisplay}
              onChange={(event) => changeTarget(event.target.value)}
              aria-label={t('目标选择类型')}
              disabled={lockTarget}
              title={lockTarget ? t('内置字段的目标选择类型不可修改') : undefined}
            >
              {targetDisplay === '' ? <option value="">{t('（请选择目标选择类型）')}</option> : null}
              {targetOptions.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </SettingsField>
        ) : null}
      </div>

      {effectiveSource === 'inline' ? (
        <div className="loom-settings-grid" data-testid={`${prefix}translation-language-row`}>
          <SettingsField label={t('翻译语言')}>
            <select
              className="input"
              data-testid={`${prefix}translation-language`}
              value={translationLanguage}
              onChange={(event) => changeTranslationLanguage(event.target.value)}
              aria-label={t('翻译语言')}
            >
              <option value="">{t('不翻译')}</option>
              {translationLanguages.map((code) => (
                <option key={code} value={code}>
                  {dataLanguageLabel(code, locale) || code}
                </option>
              ))}
            </select>
          </SettingsField>
        </div>
      ) : null}

      {mode === 'value' ? (
        <>
          <div className="loom-settings-inline-row">
            <Switch
              checked={effectiveMultiple}
              onChange={changeMultiple}
              disabled={categoryLocked}
              testId={`${prefix}multiple`}
              label={t('允许选择多个选项')}
            />
            <span className="loom-settings-hint" data-testid={`${prefix}mode-hint`}>
              {categoryLocked
                ? t('资源分类字段固定为内联单选')
                : effectiveMultiple
                  ? t('多选：可选择多个选项')
                  : t('单选：只能选择一个选项')}
            </span>
          </div>
          {multipleError ? (
            <span className="loom-settings-field-error" data-testid={`${prefix}multiple-error`} role="alert">
              {multipleError}
            </span>
          ) : null}
        </>
      ) : (
        <div className="loom-settings-inline-row">
          <span className="loom-settings-hint" data-testid={`${prefix}single-only-hint`}>
            {t('字典键只能单选')}
          </span>
        </div>
      )}

      {effectiveSource === 'reference' ? (
        <>
          <div className="loom-settings-inline-row">
            <Switch
              checked={config.autoExtend === true}
              onChange={(autoExtend) => emit({ autoExtend })}
              testId={`${prefix}auto-extend`}
              label={t('自动扩展')}
            />
            <span className="loom-settings-hint">{t('输入未知值时自动创建目标元素')}</span>
          </div>
          <div className="loom-settings-inline-row">
            <Switch
              checked={config.allowCycle === true}
              onChange={(allowCycle) => emit({ allowCycle })}
              testId={`${prefix}allow-cycle`}
              label={t('允许组成引用环')}
            />
          </div>
          <div className="loom-settings-grid" data-testid={`${prefix}direction-row`}>
            <SettingsField label={t('箭头朝向')}>
              <select
                className="input"
                data-testid={`${prefix}direction`}
                value={config.direction === 'in' ? 'in' : 'out'}
                onChange={(event) =>
                  emit({ direction: event.target.value === 'in' ? 'in' : 'out' })
                }
                aria-label={t('箭头朝向')}
              >
                <option value="in" data-testid={`${prefix}direction-in`}>
                  {t('自身')}
                </option>
                <option value="out" data-testid={`${prefix}direction-out`}>
                  {t('目标')}
                </option>
              </select>
            </SettingsField>
          </div>
          {targetNames.length === 0 ? (
            <p className="loom-settings-help">
              {t('目标选择类型「{target}」还没有元素；默认值只能先留空，之后在左侧列表添加元素。', {
                target: targetDisplay || t('未选择'),
              })}
            </p>
          ) : null}
        </>
      ) : (
        <div className="loom-settings-options" data-testid={`${prefix}options`}>
          <div className="loom-settings-subtitle">{t('自定义选项')}</div>
          <p className="loom-settings-help">
            {t('选项顺序会保留；直接修改文字即重命名，保存时会把已有元素值同步迁移到新选项。')}
          </p>
          <div className="loom-settings-value-list">
            {rawOptions.length === 0 ? (
              <div className="loom-settings-empty">{t('还没有自定义选项。')}</div>
            ) : null}
            {rawOptions.map((option, index) => (
              <div
                className="loom-settings-value-row"
                key={index}
                data-testid={`${prefix}option-row`}
                data-option-index={index}
              >
                <div className="loom-settings-value-control">
                  <OptionRowInput
                    value={option}
                    onCommit={(raw) => commitOption(index, raw)}
                    testId={`${prefix}option-input`}
                    ariaLabel={t('选项 {index}', { index: index + 1 })}
                  />
                  {translationLanguage ? (
                    <TranslationRowInput
                      key={`${translationLanguage}-${index}`}
                      value={translationFor(index, translationLanguage)}
                      language={translationLanguage}
                      disabled={!(rawOptions[index] ?? '').trim()}
                      onCommit={(raw) => commitTranslation(index, translationLanguage, raw)}
                      testId={`${prefix}option-translation-input`}
                      ariaLabel={t('选项 {index} 的 {language} 译文', {
                        index: index + 1,
                        language: dataLanguageLabel(translationLanguage, locale) || translationLanguage,
                      })}
                    />
                  ) : null}
                </div>
                <button
                  type="button"
                  className="loom-settings-icon-btn"
                  data-testid={`${prefix}option-move-up`}
                  data-index={index}
                  disabled={index === 0}
                  onClick={() => moveOption(index, -1)}
                  title={t('上移选项')}
                  aria-label={t('上移选项 {index}', { index: index + 1 })}
                >
                  <Icon name="arrowUp" size={14} />
                </button>
                <button
                  type="button"
                  className="loom-settings-icon-btn"
                  data-testid={`${prefix}option-move-down`}
                  data-index={index}
                  disabled={index >= rawOptions.length - 1}
                  onClick={() => moveOption(index, 1)}
                  title={t('下移选项')}
                  aria-label={t('下移选项 {index}', { index: index + 1 })}
                >
                  <Icon name="arrowDown" size={14} />
                </button>
                <button
                  type="button"
                  className="loom-settings-icon-btn"
                  data-testid={`${prefix}option-remove`}
                  data-index={index}
                  onClick={() => deleteOption(index)}
                  title={t('删除选项')}
                  aria-label={t('删除选项 {index}', { index: index + 1 })}
                >
                  <Icon name="trash" size={14} />
                </button>
              </div>
            ))}
          </div>
          <Button
            variant="subtle"
            className="loom-settings-mini-btn"
            data-testid={`${prefix}option-add`}
            onClick={addOption}
          >
            <Icon name="plus" size={13} />
            {t('添加选项')}
          </Button>
          {optionError ? (
            <span className="loom-settings-field-error" data-testid={`${prefix}option-error`} role="alert">
              {optionError}
            </span>
          ) : null}
          {translationError ? (
            <span
              className="loom-settings-field-error"
              data-testid={`${prefix}translation-error`}
              role="alert"
            >
              {translationError}
            </span>
          ) : null}
        </div>
      )}

      {mode === 'value' ? (
        effectiveMultiple ? (
          <SettingsField label={t(defaultLabel)} inline={false}>
            <EnumChoiceInput
              names={names}
              multiple
              value={config.default}
              onChange={(next) => emit({ default: next })}
              testId={`${prefix}default`}
              ariaLabel={t(defaultLabel)}
              labelFor={choiceDisplayLabel}
            />
          </SettingsField>
        ) : (
          <div className="loom-settings-grid">
            <SettingsField label={t(defaultLabel)}>
              <EnumChoiceInput
                names={names}
                multiple={false}
                value={config.default}
                onChange={(next) => emit({ default: next })}
                testId={`${prefix}default`}
                ariaLabel={t(defaultLabel)}
                labelFor={choiceDisplayLabel}
              />
            </SettingsField>
          </div>
        )
      ) : null}
    </div>
  );
}

/* ── 选项行输入：本地缓冲，失焦时提交完整值 ─────────────────── */

function OptionRowInput({
  value,
  onCommit,
  testId,
  ariaLabel,
}: {
  value: string;
  onCommit(raw: string): boolean;
  testId?: string;
  ariaLabel: string;
}) {
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);
  /** 被拒绝的输入（重名/超长等）在失焦后仍保留在行内，供用户修正；不静默回退。 */
  const [keepInvalidDraft, setKeepInvalidDraft] = useState(false);
  const lastValueRef = useRef(value);

  useEffect(() => {
    if (lastValueRef.current !== value) {
      // 外部值变化（本行成功提交 / 排序移动 / 删除相邻行）：放弃旧的非法草稿并同步。
      lastValueRef.current = value;
      setKeepInvalidDraft(false);
      if (!focused) setDraft(value);
      return;
    }
    if (!focused && !keepInvalidDraft) setDraft(value);
  }, [value, focused, keepInvalidDraft]);

  return (
    <input
      className="input"
      data-testid={testId}
      value={draft}
      aria-label={ariaLabel}
      spellCheck={false}
      onFocus={() => setFocused(true)}
      onChange={(event) => {
        const raw = event.target.value;
        setDraft(raw);
        if (raw.trim() === '') {
          // 清空只保留在输入缓冲；失焦恢复原值，删除只通过垃圾桶按钮。
          setKeepInvalidDraft(false);
          return;
        }
        setKeepInvalidDraft(!onCommit(raw));
      }}
      onBlur={() => {
        setFocused(false);
        if (draft.trim() === '') {
          // 空值失焦只恢复原值，绝不隐式删除选项（避免行下标复用后误删下一行）。
          setKeepInvalidDraft(false);
          return;
        }
        const accepted = onCommit(draft);
        setKeepInvalidDraft(!accepted);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          if (draft.trim() === '') return;
          // Enter 直接提交并保留焦点，便于键盘连续编辑；重复/超长错误保留输入待修正。
          const accepted = onCommit(draft);
          setKeepInvalidDraft(!accepted);
          if (accepted) setDraft(draft.trim());
        }
      }}
    />
  );
}

/* ── 选项译文输入：本地缓冲，失焦 / Enter 提交；清空即删除译文 ── */

function TranslationRowInput({
  value,
  language,
  onCommit,
  testId,
  ariaLabel,
  disabled = false,
}: {
  value: string;
  language: string;
  onCommit(raw: string): boolean;
  testId?: string;
  ariaLabel: string;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);
  /** 被拒绝的输入（超长 / 控制字符）在失焦后仍保留在行内，供用户修正。 */
  const [keepInvalidDraft, setKeepInvalidDraft] = useState(false);
  const lastValueRef = useRef(value);

  useEffect(() => {
    if (lastValueRef.current !== value) {
      lastValueRef.current = value;
      setKeepInvalidDraft(false);
      if (!focused) setDraft(value);
      return;
    }
    if (!focused && !keepInvalidDraft) setDraft(value);
  }, [value, focused, keepInvalidDraft]);

  return (
    <input
      className="input loom-settings-translation-input"
      data-testid={testId}
      data-language={language}
      value={draft}
      aria-label={ariaLabel}
      spellCheck={false}
      disabled={disabled}
      onFocus={() => setFocused(true)}
      onChange={(event) => {
        // 仅本地缓冲；提示与删除都在失焦 / Enter 时提交，避免逐字写入翻译表。
        setDraft(event.target.value);
        setKeepInvalidDraft(false);
      }}
      onBlur={() => {
        setFocused(false);
        const accepted = onCommit(draft);
        setKeepInvalidDraft(!accepted);
        if (accepted) setDraft(draft.trim());
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          const accepted = onCommit(draft);
          setKeepInvalidDraft(!accepted);
          if (accepted) setDraft(draft.trim());
        }
      }}
    />
  );
}
