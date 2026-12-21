/**
 * 枚举类型设置弹窗（新建 / 编辑共用）。
 *
 * 职责：
 * - 维护 EnumTypeMeta 的本地草稿（类型名 / 是否可作卡片 / 卡片字段 / 字段定义）；
 * - 提供 8 种字段类型的配置编辑器（标量配置复用 ScalarSpecForm）；
 * - 保存前做本地校验（名称、字段重名、字典默认值键、schema 的完整配置校验），
 *   失败时把错误显示在弹窗内，不关闭；
 * - 调用 onApply / onDelete，由 App 负责真正写入文档、关闭弹窗、toast。
 *
 * 这里不直接改 doc，也不处理字段改名 / 类型变更对元素数据的迁移，那些属于 core-data。
 */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type {
  ArraySpec,
  CardStyle,
  ColorSpec,
  CommitResult,
  DictSpec,
  EnumTypeMeta,
  FieldDef,
  FieldType,
  IconRef,
  LoomDoc,
  LoomElement,
  ScalarSpec,
} from '../types';
import { LoomError } from '../types';
import {
  builtinFieldNames,
  CARD_STYLE_LIMITS,
  copyFieldDef,
  getType,
  isNumericDisplayName,
  typeColor,
  validateEnumTypeMeta,
} from '../schema';
import { Icon } from '../Icon';
import { useT, type TranslateParams } from '../i18n';
import { IconDisplay, IconPicker } from './IconChoice';
import { FieldConfigForm } from './field-settings/FieldConfigForm';
import {
  dictRowsFromSpec,
  dictRowsToRecord,
  SettingsContext,
  type DraftField,
  type SettingsContextValue,
} from './field-settings/SettingsContext';
import { NumberField, SettingsField, Switch } from './field-settings/inputs';
import {
  ColorInput,
  isValidColorText,
  makeDefaultFieldSafe,
  normalizeColorText,
} from './field-settings/ColorControl';
import {
  FIELD_TYPE_LABELS,
  FIELD_TYPE_OPTIONS,
  normalizeExtension,
} from './field-settings/labels';
import './enum-settings.css';

/**
 * 新建类型时，「目标类型 = 自身」还没有稳定名字（用户可能继续改类型名）。
 * 草稿里用这个内部占位符保存自引用，buildMeta 时再解析成最终类型名。
 * NUL 不会出现在合法类型名中。
 */
const SELF_TYPE_TOKEN = '\u0000self';

/** 内置默认显示在资源库一级菜单的类型（旧数据缺省 primary 时的回退）。 */
const BUILTIN_PRIMARY_FALLBACK = ['物品', '配方', '建筑'];

export interface EnumSettingsDialogProps {
  doc: LoomDoc;
  mode: 'create' | 'edit';
  typeName?: string;
  projectDir: string;
  /**
   * 打开时自动展开并滚动到可见的字段名称（例如表格列头按钮跳转到字段设置）。
   * 找不到对应字段时忽略。
   */
  initialFieldName?: string;
  /**
   * 新建模式的初始「在一级菜单中显示」勾选状态（通常来自「新建大类」入口）。
   * 编辑模式不使用该值，以文档中已有类型的 primary 为准。
   */
  defaultPrimary?: boolean;
  onApply(meta: EnumTypeMeta): CommitResult;
  onDelete?: () => CommitResult;
  onClose(): void;
}

interface Draft {
  name: string;
  builtin: boolean;
  card: boolean;
  /** 是否显示在资源库一级菜单。 */
  primary: boolean;
  /** 类型 / 一级菜单图标。 */
  icon?: IconRef;
  /** 卡片样式；仅 card 为 true 时在界面展示，但保存时始终写回已有值。 */
  cardStyle?: CardStyle;
  /**
   * 卡片显示字段用「字段草稿 key」记录顺序，而不是字段名：
   * 字段改名时自动跟随；编辑过程中两个字段暂时重名也不会把卡片字段顺序弄乱。
   */
  cardFieldKeys: string[];
  fields: DraftField[];
}

type TFunc = (source: string, params?: TranslateParams) => string;

let draftKeySeed = 0;

function nextDraftKey(): string {
  draftKeySeed += 1;
  return `loom_field_${draftKeySeed}`;
}

/* ── 初始草稿 ─────────────────────────────────────────────── */

function suggestTypeName(doc: LoomDoc, t: TFunc): string {
  const used = new Set(doc.types.map((type) => type.name));
  let index = 1;
  while (used.has(t('新枚举 {index}', { index }))) index += 1;
  return t('新枚举 {index}', { index });
}

function suggestFieldName(fields: DraftField[], t: TFunc): string {
  const used = new Set(fields.map((field) => field.def.name.trim()));
  let index = 1;
  while (used.has(t('新字段 {index}', { index }))) index += 1;
  return t('新字段 {index}', { index });
}

function makeDraftField(def: FieldDef, originalName?: string): DraftField {
  return {
    key: nextDraftKey(),
    def,
    dictRows: def.type === 'dict' ? dictRowsFromSpec(def) : undefined,
    ...(originalName !== undefined ? { originalName } : {}),
  };
}

function buildInitialDraft(
  doc: LoomDoc,
  editingTypeName: string | null,
  defaultPrimary: boolean,
  t: TFunc,
): Draft {
  if (editingTypeName) {
    const type = getType(doc, editingTypeName);
    if (type) {
      const fields = type.fields.map((field) => makeDraftField(copyFieldDef(field), field.name));
      const keyByName = new Map<string, string>();
      for (const field of fields) {
        const name = field.def.name.trim();
        if (name && !keyByName.has(name)) keyByName.set(name, field.key);
      }
      const cardFieldKeys: string[] = [];
      for (const cardField of type.cardFields) {
        const fieldKey = keyByName.get(cardField.trim());
        if (fieldKey && !cardFieldKeys.includes(fieldKey)) cardFieldKeys.push(fieldKey);
      }
      const primary =
        typeof type.primary === 'boolean'
          ? type.primary
          : BUILTIN_PRIMARY_FALLBACK.includes(type.name);
      const icon =
        type.icon && typeof type.icon === 'object' && type.icon.value
          ? { source: type.icon.source, value: type.icon.value }
          : undefined;
      const cardStyle =
        type.cardStyle && typeof type.cardStyle === 'object' ? { ...type.cardStyle } : undefined;
      return {
        name: type.name,
        builtin: type.builtin,
        card: type.card,
        primary,
        ...(icon ? { icon } : {}),
        ...(cardStyle ? { cardStyle } : {}),
        cardFieldKeys,
        fields,
      };
    }
  }
  return {
    name: suggestTypeName(doc, t),
    builtin: false,
    card: false,
    primary: defaultPrimary === true,
    cardFieldKeys: [],
    fields: [],
  };
}

/* ── 字段摘要 ─────────────────────────────────────────────── */

function numberText(value: number | undefined, t: TFunc): string {
  if (value === undefined || !Number.isFinite(value)) return t('不限');
  return String(value);
}

function scalarKindLabel(spec: ScalarSpec, t: TFunc): string {
  switch (spec.type) {
    case 'integer':
      return t('整数');
    case 'decimal':
      return t('小数');
    case 'string':
      return spec.multiline ? t('长文本') : t('短文本');
    case 'boolean':
      return t('布尔');
    case 'enum':
      return t('枚举 → {type}', { type: spec.enumType || t('未选择') });
    case 'file':
      return t('文件地址');
    case 'color':
      return t('颜色');
    default:
      return '';
  }
}

function scalarSummary(spec: ScalarSpec, t: TFunc): string {
  switch (spec.type) {
    case 'integer': {
      const range =
        spec.min === undefined && spec.max === undefined
          ? t('不限')
          : `${spec.min === undefined ? '−∞' : numberText(spec.min, t)} ~ ${spec.max === undefined ? '+∞' : numberText(spec.max, t)}`;
      return t('{range}，默认 {default}', { range, default: numberText(spec.default, t) });
    }
    case 'decimal': {
      const range =
        spec.min === undefined && spec.max === undefined
          ? t('不限')
          : `${spec.min === undefined ? '−∞' : numberText(spec.min, t)} ~ ${spec.max === undefined ? '+∞' : numberText(spec.max, t)}`;
      const ticks = spec.ticks.filter((tick) => Number.isFinite(tick)).map((tick) => String(tick)).join(' / ');
      const left = numberText(spec.sliderLeft, t);
      const right = numberText(spec.sliderRight, t);
      const def = numberText(spec.default, t);
      if (ticks && spec.snapToTicks) {
        return t('{range}，滑条 {left}–{right}，刻度 {ticks}，吸附，默认 {default}', { range, left, right, ticks, default: def });
      }
      if (ticks) {
        return t('{range}，滑条 {left}–{right}，刻度 {ticks}，默认 {default}', { range, left, right, ticks, default: def });
      }
      if (spec.snapToTicks) {
        return t('{range}，滑条 {left}–{right}，吸附，默认 {default}', { range, left, right, default: def });
      }
      return t('{range}，滑条 {left}–{right}，默认 {default}', { range, left, right, default: def });
    }
    case 'string': {
      const kind = spec.multiline ? t('长文本') : t('短文本');
      const hasMax = spec.maxLength !== undefined;
      if (hasMax) {
        const max = spec.maxLength as number;
        if (spec.default) {
          return spec.multiline
            ? t('长文本，最多 {max} 字，默认「{value}」', { max, value: spec.default })
            : t('短文本，最多 {max} 字，默认「{value}」', { max, value: spec.default });
        }
        return `${t(kind)}${t('，最多 {max} 字', { max })}${t('，默认 {default}', { default: t('（空）') })}`;
      }
      if (spec.default) {
        return spec.multiline
          ? t('长文本，不限字数，默认「{value}」', { value: spec.default })
          : t('短文本，不限字数，默认「{value}」', { value: spec.default });
      }
      return `${kind}${t('，不限字数')}${t('，默认 {default}', { default: t('（空）') })}`;
    }
    case 'boolean':
      return t('默认 {default}', { default: spec.default ? t('开启') : t('关闭') });
    case 'enum': {
      const type = spec.enumType || t('未选择');
      const value = spec.default || t('（空）');
      if (spec.autoExtend && spec.allowCycle) return t('→ {type}，自动扩展，允许成环，默认 {value}', { type, value });
      if (spec.autoExtend) return t('→ {type}，自动扩展，默认 {value}', { type, value });
      if (spec.allowCycle) return t('→ {type}，允许成环，默认 {value}', { type, value });
      return t('→ {type}，默认 {value}', { type, value });
    }
    case 'file': {
      const root =
        spec.rootMode === 'custom'
          ? t('自定义 {path}', { path: spec.rootPath || t('（未设置根目录）') })
          : t('项目目录');
      const extensions = spec.allowedExtensions.length ? spec.allowedExtensions.join(' ') : t('不限类型');
      return spec.default
        ? t('{root}，{extensions}，默认 {default}', { root, extensions, default: spec.default })
        : t('{root}，{extensions}', { root, extensions });
    }
    case 'color': {
      const swatchCount = spec.swatches.length;
      const def = spec.default || t('（未设置）');
      return swatchCount
        ? t('默认 {default}，{count} 个参考色', { default: def, count: swatchCount })
        : t('默认 {default}', { default: def });
    }
    default:
      return '';
  }
}

function isLocalizedDef(def: FieldDef): boolean {
  return def.type === 'string' || def.localized === true;
}

function summarizeField(def: FieldDef, t: TFunc): string {
  const localized = isLocalizedDef(def);
  const localizedSuffix = localized ? t('；支持多语言') : '';
  if (def.type === 'array') {
    const spec = def as FieldDef & ArraySpec;
    const kind = scalarKindLabel(spec.element, t);
    const summary = scalarSummary(spec.element, t);
    const count = spec.default.length;
    if (count && localized) return t('元素：{kind}（{summary}）；默认 {count} 项；支持多语言', { kind, summary, count });
    if (count) return t('元素：{kind}（{summary}）；默认 {count} 项', { kind, summary, count });
    if (localized) return t('元素：{kind}（{summary}）；支持多语言', { kind, summary });
    return t('元素：{kind}（{summary}）', { kind, summary });
  }
  if (def.type === 'dict') {
    const spec = def as FieldDef & DictSpec;
    const key =
      spec.key.kind === 'enum'
        ? t('枚举键 → {type}', { type: spec.key.enumType || t('未选择') })
        : t('字符串键');
    const overrideCount = Object.keys(spec.valueByKey).length;
    const defaultCount = Object.keys(spec.default).length;
    const kind = scalarKindLabel(spec.value, t);
    const summary = scalarSummary(spec.value, t);
    const params = {
      key,
      kind,
      summary,
      overrides: overrideCount,
      count: defaultCount,
    };
    if (overrideCount && defaultCount && localized) {
      return t('{key}；值：{kind}（{summary}）；{overrides} 个元素覆盖；默认 {count} 项；支持多语言', params);
    }
    if (overrideCount && defaultCount) {
      return t('{key}；值：{kind}（{summary}）；{overrides} 个元素覆盖；默认 {count} 项', params);
    }
    if (overrideCount && localized) {
      return t('{key}；值：{kind}（{summary}）；{overrides} 个元素覆盖；支持多语言', params);
    }
    if (overrideCount) {
      return t('{key}；值：{kind}（{summary}）；{overrides} 个元素覆盖', params);
    }
    if (defaultCount && localized) {
      return t('{key}；值：{kind}（{summary}）；默认 {count} 项；支持多语言', params);
    }
    if (defaultCount) {
      return t('{key}；值：{kind}（{summary}）；默认 {count} 项', params);
    }
    if (localized) {
      return t('{key}；值：{kind}（{summary}）；支持多语言', params);
    }
    return t('{key}；值：{kind}（{summary}）', params);
  }
  const scalar = def as FieldDef & ScalarSpec;
  return `${scalarKindLabel(scalar, t)}：${scalarSummary(scalar, t)}${localizedSuffix}`;
}

/* ── 颜色 / 卡片样式校验 ───────────────────────────────────── */

function colorSpecIssue(spec: ColorSpec, t: TFunc): string | null {
  const defaultColor = spec.default.trim();
  if (defaultColor && !isValidColorText(defaultColor)) {
    return t('默认颜色格式不正确，请填写 #rrggbb 或 #rrggbbaa');
  }
  for (const swatch of spec.swatches) {
    const trimmed = swatch.trim();
    if (!trimmed) return t('参考颜色不能为空');
    if (!isValidColorText(trimmed)) {
      return t('参考颜色「{swatch}」格式不正确，请填写 #rrggbb 或 #rrggbbaa', { swatch });
    }
  }
  return null;
}

function fieldColorIssue(def: FieldDef, t: TFunc): string | null {
  if (def.type === 'color') return colorSpecIssue(def, t);
  if (def.type === 'array') {
    return def.element.type === 'color' ? colorSpecIssue(def.element, t) : null;
  }
  if (def.type === 'dict') {
    if (def.value.type === 'color') {
      const issue = colorSpecIssue(def.value, t);
      if (issue) return t('字典值：{issue}', { issue });
    }
    for (const [key, spec] of Object.entries(def.valueByKey)) {
      if (spec.type !== 'color') continue;
      const issue = colorSpecIssue(spec, t);
      if (issue) return t('「{key}」的覆盖值：{issue}', { key, issue });
    }
  }
  return null;
}

/** 统一规范化 color 配置（默认色 / 参考色），保存前调用。 */
function normalizeColorSpec(spec: ColorSpec): ColorSpec {
  const nextDefault = spec.default.trim() ? normalizeColorText(spec.default) : '';
  const seen = new Set<string>();
  const swatches: string[] = [];
  for (const swatch of spec.swatches) {
    const trimmed = swatch.trim();
    if (!trimmed) continue;
    const normalized = normalizeColorText(trimmed);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    swatches.push(normalized);
  }
  return { ...spec, default: nextDefault, swatches };
}

/** 新建 / 切换字段类型时补上文本字段的多语言默认值。 */
function withLocalizedDefault(def: FieldDef): FieldDef {
  if (def.type === 'string') return { ...def, localized: true };
  return def;
}

/* ── 组件 ─────────────────────────────────────────────────── */

export function EnumSettingsDialog({
  doc,
  mode,
  typeName,
  projectDir,
  initialFieldName,
  defaultPrimary = false,
  onApply,
  onDelete,
  onClose,
}: EnumSettingsDialogProps) {
  const t = useT();
  const editingTypeName = mode === 'edit' ? typeName ?? null : null;

  const [draft, setDraft] = useState<Draft>(() =>
    buildInitialDraft(doc, editingTypeName, defaultPrimary, t),
  );
  const initialFieldKeyRef = useRef<string | null>(
    initialFieldName
      ? draft.fields.find((field) => field.def.name.trim() === initialFieldName.trim())?.key ?? null
      : null,
  );
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    const key = initialFieldKeyRef.current;
    return key ? new Set([key]) : new Set();
  });
  const [error, setError] = useState<string | null>(null);
  const [addFieldOpen, setAddFieldOpen] = useState(false);
  const [addFieldName, setAddFieldName] = useState('');
  const [addFieldType, setAddFieldType] = useState<FieldType>('integer');
  const [addFieldError, setAddFieldError] = useState<string | null>(null);
  const [deleteArmed, setDeleteArmed] = useState(false);
  const [iconPickerOpen, setIconPickerOpen] = useState(false);

  const dialogRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const addFieldNameRef = useRef<HTMLInputElement>(null);
  const fieldRowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const iconPickerOpenRef = useRef(false);
  iconPickerOpenRef.current = iconPickerOpen;

  /* ── 打开 / 关闭时的键盘与滚动处理 ─────────────────────── */

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // 图标选择器是更内层的浮层：让 IconPicker 自己的 Esc 处理关闭它。
      if (iconPickerOpenRef.current) return;
      // 设置弹窗是最内层浮层：截获后不再让 App 的全局快捷键处理。
      event.stopImmediatePropagation();
      event.preventDefault();
      onCloseRef.current();
    };
    window.addEventListener('keydown', handleEscape, true);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleEscape, true);
    };
  }, []);

  useEffect(() => {
    if (mode === 'create') {
      nameRef.current?.focus();
      nameRef.current?.select();
    } else {
      // 编辑模式不让焦点留在背后的触发按钮上，Tab 循环才能在弹窗内进行。
      dialogRef.current?.focus();
    }
  }, [mode]);

  useEffect(() => {
    if (!addFieldOpen) return;
    addFieldNameRef.current?.focus();
    addFieldNameRef.current?.select();
  }, [addFieldOpen]);

  // initialFieldName：等布局完成后把目标字段行滚动到可见区域。
  useEffect(() => {
    const key = initialFieldKeyRef.current;
    if (!key) return;
    let secondFrame = 0;
    const firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => {
        const row = fieldRowRefs.current.get(key);
        if (row) row.scrollIntoView({ block: 'center', inline: 'nearest' });
      });
    });
    return () => {
      cancelAnimationFrame(firstFrame);
      if (secondFrame) cancelAnimationFrame(secondFrame);
    };
  }, []);

  /* ── 目标类型 / 元素解析 ───────────────────────────────── */

  const draftName = draft.name;
  const draftNameTrimmed = draft.name.trim();
  const selfDisplayName = editingTypeName
    ? draftNameTrimmed || editingTypeName
    : draftNameTrimmed || t('新枚举类型');

  const targetOptions = useMemo(() => {
    const values: string[] = [];
    for (const type of doc.types) {
      const value = editingTypeName && type.name === editingTypeName ? selfDisplayName : type.name;
      if (!values.includes(value)) values.push(value);
    }
    if (!values.includes(selfDisplayName)) values.push(selfDisplayName);
    return values;
  }, [doc.types, editingTypeName, selfDisplayName]);

  const settingsContext = useMemo<SettingsContextValue>(() => {
    const resolveElements = (target: string): Record<string, LoomElement> => {
      const isSelf =
        target === SELF_TYPE_TOKEN ||
        target === selfDisplayName ||
        (editingTypeName !== null && target === editingTypeName);
      if (isSelf) {
        if (!editingTypeName) return {};
        // 编辑既有类型：自身元素表来自文档。新建类型还没有元素。
        return getType(doc, editingTypeName)?.elements ?? {};
      }
      if (!editingTypeName && target === draftNameTrimmed) {
        // 新建类型时草稿名（改名前）也可能出现在旧值里，视为自身。
        return {};
      }
      return getType(doc, target)?.elements ?? {};
    };
    const toStoredTarget = (displayValue: string): string => {
      if (displayValue === selfDisplayName) return editingTypeName ?? SELF_TYPE_TOKEN;
      return displayValue;
    };
    const toDisplayTarget = (storedTarget: string): string => {
      if (storedTarget === SELF_TYPE_TOKEN) return selfDisplayName;
      if (editingTypeName && storedTarget === editingTypeName) return selfDisplayName;
      if (!editingTypeName && storedTarget && storedTarget === draftNameTrimmed) return selfDisplayName;
      return storedTarget;
    };
    return {
      doc,
      draftName,
      selfDisplayName,
      targetOptions,
      resolveElements,
      toStoredTarget,
      toDisplayTarget,
    };
  }, [doc, draftName, draftNameTrimmed, editingTypeName, selfDisplayName, targetOptions]);

  /* ── 草稿操作 ─────────────────────────────────────────────── */

  const updateDraft = (updater: (prev: Draft) => Draft) => {
    setDraft(updater);
    setError(null);
  };

  const updateField = (key: string, updater: (field: DraftField) => DraftField) => {
    updateDraft((prev) => ({
      ...prev,
      fields: prev.fields.map((field) => (field.key === key ? updater(field) : field)),
    }));
  };

  const toggleExpanded = (key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const moveField = (key: string, delta: number) => {
    updateDraft((prev) => {
      const index = prev.fields.findIndex((field) => field.key === key);
      const target = index + delta;
      if (index < 0 || target < 0 || target >= prev.fields.length) return prev;
      const fields = [...prev.fields];
      const [item] = fields.splice(index, 1);
      fields.splice(target, 0, item);
      return { ...prev, fields };
    });
  };

  const deleteField = (key: string) => {
    updateDraft((prev) => ({
      ...prev,
      fields: prev.fields.filter((field) => field.key !== key),
      cardFieldKeys: prev.cardFieldKeys.filter((item) => item !== key),
    }));
    setExpanded((prev) => {
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  };

  const renameField = (key: string, rawName: string) => {
    updateDraft((prev) => {
      return {
        ...prev,
        fields: prev.fields.map((field) =>
          field.key === key ? { ...field, def: { ...field.def, name: rawName } as FieldDef } : field,
        ),
      };
    });
  };

  const trimFieldName = (key: string) => {
    updateDraft((prev) => ({
      ...prev,
      fields: prev.fields.map((field) =>
        field.key === key ? { ...field, def: { ...field.def, name: field.def.name.trim() } as FieldDef } : field,
      ),
    }));
  };

  const changeFieldType = (key: string, type: FieldType) => {
    const current = draft.fields.find((field) => field.key === key);
    if (!current || current.def.type === type) return;
    const ownerName = draftNameTrimmed || editingTypeName || '';
    const nextDef = withLocalizedDefault(
      makeDefaultFieldSafe(current.def.name, type, doc, ownerName),
    );
    if (current.def.required) nextDef.required = true;
    // 非文本字段之间切换时保留用户已勾选的多语言设置。
    if (
      type !== 'string' &&
      current.def.type !== 'string' &&
      current.def.localized === true
    ) {
      nextDef.localized = true;
    }
    updateField(key, (field) => ({
      ...field,
      def: nextDef,
      dictRows: nextDef.type === 'dict' ? [] : undefined,
    }));
  };

  const setFieldLocalized = (key: string, localized: boolean) => {
    updateField(key, (field) => {
      const def = { ...field.def } as FieldDef;
      if (def.type === 'string') {
        def.localized = true;
      } else if (localized) {
        def.localized = true;
      } else {
        delete def.localized;
      }
      return { ...field, def };
    });
  };

  const updateCardStyle = (patch: Partial<CardStyle>) => {
    updateDraft((prev) => {
      const next: CardStyle = { ...(prev.cardStyle ?? {}), ...patch };
      return { ...prev, cardStyle: next };
    });
  };

  const toggleCardField = (key: string, checked: boolean) => {
    updateDraft((prev) => ({
      ...prev,
      cardFieldKeys: checked
        ? [...prev.cardFieldKeys.filter((item) => item !== key), key]
        : prev.cardFieldKeys.filter((item) => item !== key),
    }));
  };

  const moveCardField = (key: string, delta: number) => {
    updateDraft((prev) => {
      const index = prev.cardFieldKeys.indexOf(key);
      const target = index + delta;
      if (index < 0 || target < 0 || target >= prev.cardFieldKeys.length) return prev;
      const cardFieldKeys = [...prev.cardFieldKeys];
      const [item] = cardFieldKeys.splice(index, 1);
      cardFieldKeys.splice(target, 0, item);
      return { ...prev, cardFieldKeys };
    });
  };

  const setCard = (next: boolean) => {
    updateDraft((prev) => {
      if (!next) return { ...prev, card: false };
      const valid = new Set(prev.fields.map((field) => field.key));
      return {
        ...prev,
        card: true,
        cardFieldKeys: prev.cardFieldKeys.filter((key, index, array) => valid.has(key) && array.indexOf(key) === index),
      };
    });
  };

  const openAddField = () => {
    setAddFieldOpen(true);
    setAddFieldName(suggestFieldName(draft.fields, t));
    setAddFieldType('integer');
    setAddFieldError(null);
  };

  const confirmAddField = () => {
    const name = addFieldName.trim();
    if (!name) {
      setAddFieldError(t('字段名称不能为空'));
      return;
    }
    if (isNumericDisplayName(name)) {
      setAddFieldError(t('字段名称不能是纯数字（整数或小数）'));
      return;
    }
    if (name.length > 60) {
      setAddFieldError(t('字段名称不能超过 60 个字符'));
      return;
    }
    if (draft.fields.some((field) => field.def.name.trim() === name)) {
      setAddFieldError(t('同一枚举类型下已有字段「{name}」', { name }));
      return;
    }
    const ownerName = draftNameTrimmed || editingTypeName || '';
    const def = withLocalizedDefault(makeDefaultFieldSafe(name, addFieldType, doc, ownerName));
    const field = makeDraftField(def);
    updateDraft((prev) => ({ ...prev, fields: [...prev.fields, field] }));
    setExpanded((prev) => new Set(prev).add(field.key));
    setAddFieldOpen(false);
  };

  /* ── 校验 / 保存 ──────────────────────────────────────────── */

  const nameError = useMemo(() => {
    const name = draft.name.trim();
    if (!name) return t('枚举类型名称不能为空');
    if (isNumericDisplayName(name)) return t('枚举类型名称不能是纯数字（整数或小数）');
    if (draft.builtin && editingTypeName && name !== editingTypeName) return t('内置枚举类型不能改名');
    if (doc.types.some((type) => type.name === name && type.name !== editingTypeName)) {
      return t('已有同名枚举类型「{name}」', { name });
    }
    return null;
  }, [draft.name, draft.builtin, doc.types, editingTypeName, t]);

  const lockedFieldNames = useMemo(() => {
    if (!draft.builtin || !editingTypeName) return new Set<string>();
    return new Set(builtinFieldNames(editingTypeName));
  }, [draft.builtin, editingTypeName]);

  const isLockedField = (field: DraftField): boolean =>
    field.def.required === true || lockedFieldNames.has(field.def.name.trim());

  const cardStyleIssues = useMemo(() => {
    const issues: { width?: string; height?: string; radius?: string; color?: string } = {};
    const style = draft.cardStyle;
    if (!style) return issues;
    if (
      style.width !== undefined &&
      (!Number.isFinite(style.width) ||
        style.width < CARD_STYLE_LIMITS.width.min ||
        style.width > CARD_STYLE_LIMITS.width.max)
    ) {
      issues.width = t('宽度需在 {min}–{max} 之间', {
        min: CARD_STYLE_LIMITS.width.min,
        max: CARD_STYLE_LIMITS.width.max,
      });
    }
    if (
      style.height !== undefined &&
      (!Number.isFinite(style.height) ||
        style.height < CARD_STYLE_LIMITS.height.min ||
        style.height > CARD_STYLE_LIMITS.height.max)
    ) {
      issues.height = t('高度需在 {min}–{max} 之间', {
        min: CARD_STYLE_LIMITS.height.min,
        max: CARD_STYLE_LIMITS.height.max,
      });
    }
    if (
      style.radius !== undefined &&
      (!Number.isFinite(style.radius) ||
        style.radius < CARD_STYLE_LIMITS.radius.min ||
        style.radius > CARD_STYLE_LIMITS.radius.max)
    ) {
      issues.radius = t('圆角需在 {min}–{max} 之间', {
        min: CARD_STYLE_LIMITS.radius.min,
        max: CARD_STYLE_LIMITS.radius.max,
      });
    }
    if (style.color && style.color.trim() && !isValidColorText(style.color)) {
      issues.color = t('主色格式不正确，请填写 #rrggbb 或 #rrggbbaa');
    }
    return issues;
  }, [draft.cardStyle, t]);

  const buildMeta = (): EnumTypeMeta => {
    const finalTypeName = draft.name.trim();
    const resolveEnumTarget = (target: string): string =>
      target === SELF_TYPE_TOKEN ? finalTypeName : target;
    const resolveSpec = (spec: ScalarSpec): ScalarSpec => {
      if (spec.type === 'enum' && spec.enumType === SELF_TYPE_TOKEN) {
        return { ...spec, enumType: finalTypeName };
      }
      if (spec.type === 'color') {
        return normalizeColorSpec(spec);
      }
      return spec;
    };
    const fields: FieldDef[] = draft.fields.map((field) => {
      const def = copyFieldDef(field.def);
      def.name = def.name.trim();
      if (def.type === 'enum') {
        def.enumType = resolveEnumTarget(def.enumType);
      } else if (def.type === 'array') {
        def.element = resolveSpec(def.element);
      } else if (def.type === 'dict') {
        if (def.key.kind === 'enum') {
          def.key = { ...def.key, enumType: resolveEnumTarget(def.key.enumType) };
        }
        def.value = resolveSpec(def.value);
        const nextValueByKey: Record<string, ScalarSpec> = {};
        for (const [key, spec] of Object.entries(def.valueByKey)) {
          nextValueByKey[key] = resolveSpec(spec);
        }
        def.valueByKey = nextValueByKey;
      } else if (def.type === 'color') {
        const normalized = normalizeColorSpec(def);
        def.default = normalized.default;
        def.swatches = normalized.swatches;
      }
      if (def.type === 'string') {
        // 文本字段恒为多语言（isLocalizedField 也会这样判断，这里显式写回便于阅读）。
        def.localized = true;
      } else if (def.localized !== true) {
        delete def.localized;
      }
      if (def.type === 'dict') {
        if (field.dictRows) def.default = dictRowsToRecord(field.dictRows);
        if (def.key.kind !== 'enum') def.valueByKey = {};
      }
      if (def.type === 'file') {
        const seen = new Set<string>();
        def.allowedExtensions = def.allowedExtensions
          .map((extension) => normalizeExtension(extension))
          .filter((extension) => {
            if (!extension || seen.has(extension)) return false;
            seen.add(extension);
            return true;
          });
      }
      return def;
    });
    const validNames = new Set(fields.map((field) => field.name));
    const cardFields: string[] = [];
    const keyToName = new Map<string, string>();
    for (const field of draft.fields) {
      keyToName.set(field.key, field.def.name.trim());
    }
    for (const fieldKey of draft.cardFieldKeys) {
      const name = keyToName.get(fieldKey) ?? '';
      if (validNames.has(name) && !cardFields.includes(name)) cardFields.push(name);
    }
    // 编辑既有类型时，草稿字段保留 originalName；把明确的旧名→新名交给 core，
    // 这样「改名 + 上下移动」同时发生时不会因位置推断错配而丢元素字段值。
    const fieldRenames: { from: string; to: string }[] = [];
    for (const field of draft.fields) {
      const from = field.originalName?.trim() ?? '';
      const to = field.def.name.trim();
      if (from && to && from !== to) fieldRenames.push({ from, to });
    }
    const icon =
      draft.icon && draft.icon.value.trim()
        ? { source: draft.icon.source, value: draft.icon.value.trim() }
        : undefined;
    let cardStyle: CardStyle | undefined;
    if (draft.cardStyle) {
      const style: CardStyle = {};
      if (draft.cardStyle.width !== undefined && Number.isFinite(draft.cardStyle.width)) {
        style.width = Math.round(draft.cardStyle.width);
      }
      if (draft.cardStyle.height !== undefined && Number.isFinite(draft.cardStyle.height)) {
        style.height = Math.round(draft.cardStyle.height);
      }
      if (draft.cardStyle.radius !== undefined && Number.isFinite(draft.cardStyle.radius)) {
        style.radius = Math.round(draft.cardStyle.radius);
      }
      if (draft.cardStyle.color && draft.cardStyle.color.trim()) {
        style.color = normalizeColorText(draft.cardStyle.color);
      }
      if (Object.keys(style).length > 0) cardStyle = style;
    }
    return {
      name: draft.name.trim(),
      card: draft.card,
      primary: draft.primary,
      cardFields,
      fields,
      ...(icon ? { icon } : {}),
      ...(cardStyle ? { cardStyle } : {}),
      ...(fieldRenames.length > 0 ? { fieldRenames } : {}),
    };
  };

  const localIssue = (): string | null => {
    if (nameError) return nameError;
    const seen = new Set<string>();
    for (let index = 0; index < draft.fields.length; index += 1) {
      const field = draft.fields[index];
      const name = field.def.name.trim();
      if (!name) return t('第 {index} 个字段名称不能为空', { index: index + 1 });
      if (seen.has(name)) return t('同一枚举类型下已有字段「{name}」', { name });
      seen.add(name);
    }
    for (const field of draft.fields) {
      if (field.def.type !== 'dict') continue;
      const rows = field.dictRows ?? [];
      const keys = new Set<string>();
      for (const row of rows) {
        if (!row.key.trim()) {
          return t('字段「{name}」的默认值键不能为空', {
            name: field.def.name.trim() || t('未命名'),
          });
        }
        if (keys.has(row.key)) {
          return t('字段「{name}」的默认值存在重复键「{key}」', {
            name: field.def.name.trim() || t('未命名'),
            key: row.key,
          });
        }
        keys.add(row.key);
      }
    }
    for (const field of draft.fields) {
      const issue = fieldColorIssue(field.def, t);
      if (issue) {
        return t('字段「{name}」的{issue}', {
          name: field.def.name.trim() || t('未命名'),
          issue,
        });
      }
    }
    if (cardStyleIssues.width) return t('卡片样式：{issue}', { issue: cardStyleIssues.width });
    if (cardStyleIssues.height) return t('卡片样式：{issue}', { issue: cardStyleIssues.height });
    if (cardStyleIssues.radius) return t('卡片样式：{issue}', { issue: cardStyleIssues.radius });
    if (cardStyleIssues.color) return t('卡片样式：{issue}', { issue: cardStyleIssues.color });
    return null;
  };

  const handleSave = () => {
    const issue = localIssue();
    if (issue) {
      setError(issue);
      return;
    }
    const meta = buildMeta();
    try {
      validateEnumTypeMeta(doc, meta, editingTypeName);
    } catch (validationError) {
      setError(validationError instanceof LoomError ? validationError.message : t('枚举类型配置不合法'));
      return;
    }
    setError(null);
    const result = onApply(meta);
    if (!result.ok) setError(result.error ?? t('保存失败'));
  };

  const handleDelete = () => {
    if (!onDelete) return;
    if (!deleteArmed) {
      setDeleteArmed(true);
      setError(null);
      return;
    }
    const result = onDelete();
    if (!result.ok) {
      setDeleteArmed(false);
      setError(result.error ?? t('删除失败'));
    }
  };

  /* ── Tab 焦点循环 ────────────────────────────────────────── */

  const handleDialogKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return;
    const container = dialogRef.current;
    if (!container) return;
    const focusable = Array.from(
      container.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((element) => element.offsetParent !== null);
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  /* ── 渲染 ─────────────────────────────────────────────────── */

  const canDelete = mode === 'edit' && Boolean(onDelete) && !draft.builtin;
  const headerTitle =
    mode === 'create'
      ? t('新建枚举类型')
      : t('枚举类型设置 · {name}', { name: editingTypeName || draft.name || t('未命名') });

  const fieldTypeOptions = FIELD_TYPE_OPTIONS;
  const checkedCardKeySet = new Set(draft.cardFieldKeys);
  const checkedCardFields = draft.cardFieldKeys
    .map((fieldKey) => draft.fields.find((field) => field.key === fieldKey))
    .filter((field): field is DraftField => Boolean(field));
  const uncheckedCardFields = draft.fields.filter((field) => !checkedCardKeySet.has(field.key));
  const orderedCardFields = [...checkedCardFields, ...uncheckedCardFields];
  const defaultCardColor = typeColor(draft.name.trim(), draft.builtin);

  return (
    <div
      className="modal-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <SettingsContext.Provider value={settingsContext}>
        <div
          ref={dialogRef}
          className="dialog loom-settings-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="enum-settings-title"
          tabIndex={-1}
          data-testid="enum-settings-dialog"
          onKeyDown={handleDialogKeyDown}
        >
          <div className="dialog-head loom-settings-head">
            <div className="loom-settings-head-main">
              <div className="panel-eyebrow">{mode === 'create' ? 'NEW ENUM TYPE' : 'ENUM TYPE'}</div>
              <div className="loom-settings-head-title-row">
                <h2 id="enum-settings-title" className="dialog-title">
                  {headerTitle}
                </h2>
                {draft.builtin ? <span className="loom-settings-badge">{t('内置')}</span> : null}
                <span className={`loom-settings-pill${draft.card ? ' is-on' : ''}`}>
                  {draft.card ? t('可作卡片') : t('仅数据分类')}
                </span>
                <span className={`loom-settings-pill${draft.primary ? ' is-on' : ''}`}>
                  {draft.primary ? t('一级菜单') : t('不在资源库')}
                </span>
              </div>
              <p className="dialog-subtitle">{t('字段决定元素能保存什么；卡片显示字段决定画布上显示哪些值。')}</p>
            </div>
            <button
              type="button"
              className="icon-btn"
              onClick={onClose}
              aria-label={t('关闭枚举类型设置')}
              title={t('关闭')}
              data-testid="settings-close"
            >
              <Icon name="close" size={18} />
            </button>
          </div>

          {error ? (
            <div className="loom-settings-error" data-testid="settings-error" role="alert">
              {error}
            </div>
          ) : null}

          <div className="loom-settings-body">
            <section className="loom-settings-section">
              <div className="loom-settings-section-head">
                <h3 className="loom-settings-section-title">{t('类型')}</h3>
                <span className="loom-settings-section-hint">{t('枚举类型是卡片与表格的分类依据。')}</span>
              </div>

              <div className="loom-settings-grid">
                <div className="loom-settings-cell">
                  <span className="loom-settings-label">{t('枚举类型名称')}</span>
                  <input
                    ref={nameRef}
                    className={`input${nameError ? ' has-error' : ''}`}
                    data-testid="settings-name"
                    value={draft.name}
                    onChange={(event) => updateDraft((prev) => ({ ...prev, name: event.target.value }))}
                    onBlur={() => updateDraft((prev) => ({ ...prev, name: prev.name.trim() }))}
                    maxLength={24}
                    placeholder={t('例如：科技')}
                    spellCheck={false}
                    disabled={draft.builtin}
                    aria-invalid={Boolean(nameError) || undefined}
                    aria-label={t('枚举类型名称')}
                  />
                  {nameError ? (
                    <span className="loom-settings-field-error" data-testid="settings-name-error">
                      {nameError}
                    </span>
                  ) : null}
                  {draft.builtin && !nameError ? (
                    <span className="loom-settings-hint">{t('内置类型名称不可修改')}</span>
                  ) : null}
                </div>

                <div className="loom-settings-cell">
                  <span className="loom-settings-label">{t('卡片显示')}</span>
                  <div className="loom-settings-inline-row">
                    <Switch
                      checked={draft.card}
                      onChange={setCard}
                      testId="settings-card-toggle"
                      label={t('允许作为卡片显示在画布上')}
                    />
                    <span className="loom-settings-hint">
                      {draft.card
                        ? t('该类型的元素可以作为卡片放在画布上')
                        : t('该类型只作为数据分类，不显示卡片')}
                    </span>
                  </div>
                </div>

                <div className="loom-settings-cell">
                  <span className="loom-settings-label">{t('在一级菜单中显示（资源库大类）')}</span>
                  <div className="loom-settings-inline-row">
                    <Switch
                      checked={draft.primary}
                      onChange={(next) => updateDraft((prev) => ({ ...prev, primary: next }))}
                      testId="config-primary"
                      label={t('在一级菜单中显示（资源库大类）')}
                    />
                    <span className="loom-settings-hint">
                      {draft.primary ? t('显示在资源库左栏一级菜单') : t('不显示在资源库一级菜单')}
                    </span>
                  </div>
                  <span className="loom-settings-hint" data-testid="config-primary-hint">
                    {draft.builtin
                      ? t('内置物品 / 配方 / 建筑默认开启；内置类型也允许关闭（从资源库移除）。')
                      : `${t('自定义类型开启后会自动创建「类型」枚举字段指向「{name}类型」，并显示在资源库一级菜单。', {
                          name: selfDisplayName,
                        })}${draft.primary ? '' : t('内置物品 / 配方 / 建筑默认开启。')}`}
                  </span>
                </div>

                <div className="loom-settings-cell">
                  <span className="loom-settings-label">{t('类型图标')}</span>
                  <div className="loom-settings-icon-row">
                    <button
                      type="button"
                      className="loom-settings-icon-preview"
                      data-testid="config-type-icon"
                      data-icon-source={draft.icon?.source ?? ''}
                      data-icon-value={draft.icon?.value ?? ''}
                      onClick={() => setIconPickerOpen(true)}
                      aria-label={t('当前类型图标，点击更换')}
                      title={t('点击选择图标')}
                    >
                      <IconDisplay icon={draft.icon} size={20} projectDir={projectDir} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-subtle loom-settings-mini-btn"
                      data-testid="config-type-icon-pick"
                      onClick={() => setIconPickerOpen(true)}
                    >
                      {t('选择图标')}
                    </button>
                    {draft.icon ? (
                      <button
                        type="button"
                        className="btn btn-subtle loom-settings-mini-btn"
                        data-testid="config-type-icon-clear"
                        onClick={() => updateDraft((prev) => ({ ...prev, icon: undefined }))}
                      >
                        {t('清除图标')}
                      </button>
                    ) : null}
                  </div>
                  <span className="loom-settings-hint">
                    {draft.icon
                      ? draft.icon.source === 'file'
                        ? t('本地图标：{path}', { path: draft.icon.value })
                        : t('图标库：{name}', { name: draft.icon.value })
                      : t('未设置图标；留空时使用默认图标')}
                  </span>
                </div>
              </div>

              {draft.card ? (
                <>
                <div className="loom-settings-card-fields">
                  <div className="loom-settings-subtitle">{t('卡片显示字段')}</div>
                  <p className="loom-settings-help">{t('勾选要显示在卡片上的字段；已勾选字段的上下按钮决定显示顺序。')}</p>
                  {draft.fields.length === 0 ? (
                    <div className="loom-settings-empty">{t('还没有字段。先在下方添加字段，再回来勾选卡片显示。')}</div>
                  ) : (
                    <div className="loom-settings-card-field-list">
                      {orderedCardFields.map((field) => {
                        const name = field.def.name.trim() || field.def.name || t('（未命名）');
                        const checked = checkedCardKeySet.has(field.key);
                        const cardIndex = draft.cardFieldKeys.indexOf(field.key);
                        return (
                          <div className="loom-settings-card-field-row" key={field.key}>
                            <label className="loom-settings-card-field">
                              <input
                                type="checkbox"
                                data-testid="settings-card-field"
                                data-field-name={name}
                                checked={checked}
                                onChange={(event) => toggleCardField(field.key, event.target.checked)}
                              />
                              <span>{name}</span>
                            </label>
                            {checked ? (
                              <>
                                <button
                                  type="button"
                                  className="loom-settings-icon-btn"
                                  data-testid="card-field-move-up"
                                  data-field-name={name}
                                  disabled={cardIndex <= 0}
                                  onClick={() => moveCardField(field.key, -1)}
                                  title={t('上移')}
                                  aria-label={t('上移卡片字段 {name}', { name })}
                                >
                                  <Icon name="arrowUp" size={13} />
                                </button>
                                <button
                                  type="button"
                                  className="loom-settings-icon-btn"
                                  data-testid="card-field-move-down"
                                  data-field-name={name}
                                  disabled={cardIndex < 0 || cardIndex >= draft.cardFieldKeys.length - 1}
                                  onClick={() => moveCardField(field.key, 1)}
                                  title={t('下移')}
                                  aria-label={t('下移卡片字段 {name}', { name })}
                                >
                                  <Icon name="arrowDown" size={13} />
                                </button>
                              </>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="loom-settings-card-style" data-testid="config-card-style">
                  <div className="loom-settings-subtitle">{t('卡片样式')}</div>
                  <p className="loom-settings-help">
                    {t('宽度 / 高度 / 圆角留空使用默认值（宽 216、高自适应、圆角 12）；主色留空使用类型颜色。')}
                  </p>
                  <div className="loom-settings-grid">
                    <SettingsField label={t('卡片宽度（px）')} hint={t('留空 = 默认 216；范围 120–800')}>
                      <NumberField
                        value={draft.cardStyle?.width}
                        onChange={(next) => updateCardStyle({ width: next })}
                        allowEmpty
                        integer
                        testId="config-card-width"
                        ariaLabel={t('卡片宽度')}
                        placeholder="216"
                      />
                      {cardStyleIssues.width ? (
                        <span className="loom-settings-field-error" data-testid="config-card-width-error">
                          {cardStyleIssues.width}
                        </span>
                      ) : null}
                    </SettingsField>
                    <SettingsField label={t('卡片高度（px）')} hint={t('留空 = 自动；范围 40–800')}>
                      <NumberField
                        value={draft.cardStyle?.height}
                        onChange={(next) => updateCardStyle({ height: next })}
                        allowEmpty
                        integer
                        testId="config-card-height"
                        ariaLabel={t('卡片高度')}
                        placeholder={t('自动')}
                      />
                      {cardStyleIssues.height ? (
                        <span className="loom-settings-field-error" data-testid="config-card-height-error">
                          {cardStyleIssues.height}
                        </span>
                      ) : null}
                    </SettingsField>
                    <SettingsField label={t('圆角（px）')} hint={t('留空 = 默认 12；范围 0–64')}>
                      <NumberField
                        value={draft.cardStyle?.radius}
                        onChange={(next) => updateCardStyle({ radius: next })}
                        allowEmpty
                        integer
                        testId="config-card-radius"
                        ariaLabel={t('卡片圆角')}
                        placeholder="12"
                      />
                      {cardStyleIssues.radius ? (
                        <span className="loom-settings-field-error" data-testid="config-card-radius-error">
                          {cardStyleIssues.radius}
                        </span>
                      ) : null}
                    </SettingsField>
                    <SettingsField label={t('主色')} hint={t('留空使用类型颜色')}>
                      <ColorInput
                        value={draft.cardStyle?.color ?? ''}
                        onChange={(next) => updateCardStyle({ color: next })}
                        testId="config-card-color"
                        pickerTestId="config-card-color-picker"
                        clearTestId="config-card-color-clear"
                        onClear={
                          draft.cardStyle?.color
                            ? () => updateCardStyle({ color: undefined })
                            : undefined
                        }
                        clearLabel={t('清除卡片主色')}
                        ariaLabel={t('卡片主色')}
                        placeholder={t('默认 {default}', { default: defaultCardColor })}
                        fallbackColor={defaultCardColor}
                        errorTestId="config-card-color-error"
                      />
                      <span className="loom-settings-color-default-hint">
                        <span
                          className="loom-settings-color-chip"
                          style={{ background: defaultCardColor }}
                          aria-hidden="true"
                        />
                        <span className="loom-settings-hint">
                          {t('类型颜色：')}
                          {defaultCardColor}
                        </span>
                      </span>
                    </SettingsField>
                  </div>
                </div>
                </>
              ) : (
                <p className="loom-settings-help">
                  {t('关闭后不会显示卡片；再次打开时会保留现有勾选（仅保留仍然存在的字段）。')}
                </p>
              )}
            </section>

            <section className="loom-settings-section">
              <div className="loom-settings-section-head">
                <h3 className="loom-settings-section-title">
                  {t('字段')}
                  <span className="loom-settings-count">{draft.fields.length}</span>
                </h3>
                <button
                  type="button"
                  className="btn btn-subtle loom-settings-mini-btn"
                  data-testid="settings-add-field"
                  onClick={openAddField}
                >
                  <Icon name="plus" size={14} />
                  {t('添加字段')}
                </button>
              </div>

              {addFieldOpen ? (
                <div className="loom-settings-add-field">
                  <div className="loom-settings-cell loom-settings-add-name">
                    <span className="loom-settings-label">{t('字段名称')}</span>
                    <input
                      ref={addFieldNameRef}
                      className="input"
                      data-testid="new-field-name"
                      value={addFieldName}
                      onChange={(event) => {
                        setAddFieldName(event.target.value);
                        setAddFieldError(null);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          confirmAddField();
                        }
                      }}
                      maxLength={60}
                      placeholder={t('例如：等级')}
                      spellCheck={false}
                      aria-label={t('新字段名称')}
                      aria-invalid={addFieldError ? true : undefined}
                    />
                  </div>
                  <div className="loom-settings-cell">
                    <span className="loom-settings-label">{t('字段类型')}</span>
                    <select
                      className="input"
                      data-testid="new-field-type"
                      value={addFieldType}
                      onChange={(event) => setAddFieldType(event.target.value as FieldType)}
                      aria-label={t('新字段类型')}
                    >
                      {fieldTypeOptions.map((type) => (
                        <option key={type} value={type}>
                          {t(FIELD_TYPE_LABELS[type])}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="loom-settings-add-actions">
                    <button type="button" className="btn btn-primary" data-testid="new-field-confirm" onClick={confirmAddField}>
                      {t('添加')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-subtle"
                      data-testid="new-field-cancel"
                      onClick={() => {
                        setAddFieldOpen(false);
                        setAddFieldError(null);
                      }}
                    >
                      {t('取消')}
                    </button>
                  </div>
                  {addFieldError ? (
                    <span className="loom-settings-field-error" data-testid="new-field-error" role="alert">
                      {addFieldError}
                    </span>
                  ) : null}
                </div>
              ) : null}

              <div className="loom-settings-fields">
                {draft.fields.length === 0 ? (
                  <div className="loom-settings-empty">
                    {t('这个枚举类型还没有字段。字段会出现在卡片、检查器和表格列里，可以先添加一个试试。')}
                  </div>
                ) : null}

                {draft.fields.map((field, index) => {
                  const locked = isLockedField(field);
                  const isExpanded = expanded.has(field.key);
                  return (
                    <div
                      key={field.key}
                      ref={(node) => {
                        if (node) fieldRowRefs.current.set(field.key, node);
                        else fieldRowRefs.current.delete(field.key);
                      }}
                      className={`loom-settings-field${isExpanded ? ' is-expanded' : ''}`}
                      data-testid="settings-field-row"
                      data-field-name={field.def.name}
                      data-field-type={field.def.type}
                    >
                      <div className="loom-settings-field-head">
                        <button
                          type="button"
                          className="loom-settings-field-main"
                          data-testid="field-expand"
                          aria-expanded={isExpanded}
                          onClick={() => toggleExpanded(field.key)}
                          title={isExpanded ? t('收起配置') : t('展开配置')}
                        >
                          <span className="loom-settings-field-title">
                            <span className="loom-settings-field-name">
                              {field.def.name.trim() || t('（未命名字段）')}
                            </span>
                            <span className="loom-settings-type-badge">{t(FIELD_TYPE_LABELS[field.def.type])}</span>
                            {locked ? <span className="loom-settings-badge">{t('内置字段')}</span> : null}
                            {field.def.type !== 'string' && field.def.localized === true ? (
                              <span className="loom-settings-badge" data-testid="field-localized-badge">
                                {t('多语言')}
                              </span>
                            ) : null}
                          </span>
                          <span className="loom-settings-field-summary">{summarizeField(field.def, t)}</span>
                          <span className="loom-settings-field-chevron" aria-hidden="true">
                            <Icon name="chevronRight" size={14} />
                          </span>
                        </button>

                        <div className="loom-settings-field-actions">
                          <button
                            type="button"
                            className="loom-settings-icon-btn"
                            data-testid="field-move-up"
                            disabled={index === 0}
                            onClick={() => moveField(field.key, -1)}
                            title={t('上移字段')}
                            aria-label={t('上移字段 {name}', { name: field.def.name })}
                          >
                            <Icon name="arrowUp" size={14} />
                          </button>
                          <button
                            type="button"
                            className="loom-settings-icon-btn"
                            data-testid="field-move-down"
                            disabled={index === draft.fields.length - 1}
                            onClick={() => moveField(field.key, 1)}
                            title={t('下移字段')}
                            aria-label={t('下移字段 {name}', { name: field.def.name })}
                          >
                            <Icon name="arrowDown" size={14} />
                          </button>
                          <button
                            type="button"
                            className="loom-settings-icon-btn loom-settings-danger-btn"
                            data-testid="field-delete"
                            disabled={locked}
                            onClick={() => deleteField(field.key)}
                            title={locked ? t('内置字段不可删除') : t('删除字段')}
                            aria-label={
                              locked
                                ? t('内置字段 {name} 不可删除', { name: field.def.name })
                                : t('删除字段 {name}', { name: field.def.name })
                            }
                          >
                            <Icon name="trash" size={14} />
                          </button>
                        </div>
                      </div>

                      {isExpanded ? (
                        <div className="loom-settings-field-body">
                          <div className="loom-settings-grid">
                            <div className="loom-settings-cell">
                              <span className="loom-settings-label">{t('字段名称')}</span>
                              <input
                                className="input"
                                data-testid="field-name-input"
                                value={field.def.name}
                                onChange={(event) => renameField(field.key, event.target.value)}
                                onBlur={() => trimFieldName(field.key)}
                                maxLength={60}
                                spellCheck={false}
                                disabled={locked}
                                aria-label={t('字段 {index} 名称', { index: index + 1 })}
                              />
                            </div>
                            <div className="loom-settings-cell">
                              <span className="loom-settings-label">{t('字段类型')}</span>
                              <select
                                className="input"
                                data-testid="field-type-select"
                                value={field.def.type}
                                onChange={(event) => changeFieldType(field.key, event.target.value as FieldType)}
                                disabled={locked}
                                aria-label={t('字段 {index} 类型', { index: index + 1 })}
                              >
                                {fieldTypeOptions.map((type) => (
                                  <option key={type} value={type}>
                                    {t(FIELD_TYPE_LABELS[type])}
                                  </option>
                                ))}
                              </select>
                              {locked ? (
                                <span className="loom-settings-hint">
                                  {t('内置字段：名称与类型不可修改，类型配置仍可调整')}
                                </span>
                              ) : (
                                <span className="loom-settings-hint">
                                  {t('改变类型会重置该字段配置，并可能重置元素中已有的值')}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="loom-settings-localized">
                            <div className="loom-settings-cell">
                              <span className="loom-settings-label">{t('支持多语言')}</span>
                              <div className="loom-settings-inline-row">
                                <Switch
                                  checked={field.def.type === 'string' || field.def.localized === true}
                                  onChange={(next) => setFieldLocalized(field.key, next)}
                                  disabled={field.def.type === 'string'}
                                  testId="config-localized"
                                  label={t('支持多语言')}
                                />
                                <span className="loom-settings-hint">
                                  {field.def.type === 'string'
                                    ? t('文本字段默认支持多语言')
                                    : t('开启后该字段的值按语言分别保存，可在检查器中切换语言编辑')}
                                </span>
                              </div>
                            </div>
                          </div>

                          <div className="loom-settings-config">
                            <FieldConfigForm
                              field={field}
                              locked={locked}
                              onChange={(next) => updateField(field.key, () => next)}
                            />
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </section>
          </div>

          <div className="dialog-foot loom-settings-foot">
            <div className="loom-settings-foot-left">
              {canDelete ? (
                <button
                  type="button"
                  className={`btn ${deleteArmed ? 'btn-danger-ghost' : 'btn-subtle'} loom-settings-mini-btn`}
                  data-testid="settings-delete"
                  onClick={handleDelete}
                >
                  <Icon name="trash" size={14} />
                  {deleteArmed ? t('再次点击确认删除') : t('删除该枚举类型')}
                </button>
              ) : null}
              {deleteArmed ? (
                <span className="loom-settings-foot-hint">{t('会删除该类型及其全部元素，且无法撤销')}</span>
              ) : (
                <span className="loom-settings-foot-hint">{t('保存后立即生效，可撤销')}</span>
              )}
            </div>
            <div className="dialog-actions">
              <button type="button" className="btn btn-subtle" data-testid="settings-cancel" onClick={onClose}>
                {t('取消')}
              </button>
              <button type="button" className="btn btn-primary" data-testid="settings-save" onClick={handleSave}>
                {t('保存')}
              </button>
            </div>
          </div>
        </div>
        {iconPickerOpen ? (
          <IconPicker
            value={draft.icon}
            projectDir={projectDir}
            onChange={(next) => updateDraft((prev) => ({ ...prev, icon: next ?? undefined }))}
            onClose={() => setIconPickerOpen(false)}
            title={t('选择类型图标')}
          />
        ) : null}
      </SettingsContext.Provider>
    </div>
  );
}
