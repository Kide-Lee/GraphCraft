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
  CommitResult,
  DictSpec,
  EnumTypeMeta,
  FieldDef,
  FieldType,
  LoomDoc,
  LoomElement,
  ScalarSpec,
} from '../types';
import { LoomError } from '../types';
import {
  builtinFieldNames,
  copyFieldDef,
  getType,
  makeDefaultField,
  validateEnumTypeMeta,
} from '../schema';
import { Icon } from '../Icon';
import { FieldConfigForm } from './field-settings/FieldConfigForm';
import {
  dictRowsFromSpec,
  dictRowsToRecord,
  SettingsContext,
  type DraftField,
  type SettingsContextValue,
} from './field-settings/SettingsContext';
import { Switch } from './field-settings/inputs';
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

export interface EnumSettingsDialogProps {
  doc: LoomDoc;
  mode: 'create' | 'edit';
  typeName?: string;
  projectDir: string;
  onApply(meta: EnumTypeMeta): CommitResult;
  onDelete?: () => CommitResult;
  onClose(): void;
}

interface Draft {
  name: string;
  builtin: boolean;
  card: boolean;
  /**
   * 卡片显示字段用「字段草稿 key」记录顺序，而不是字段名：
   * 字段改名时自动跟随；编辑过程中两个字段暂时重名也不会把卡片字段顺序弄乱。
   */
  cardFieldKeys: string[];
  fields: DraftField[];
}

let draftKeySeed = 0;

function nextDraftKey(): string {
  draftKeySeed += 1;
  return `loom_field_${draftKeySeed}`;
}

/* ── 初始草稿 ─────────────────────────────────────────────── */

function suggestTypeName(doc: LoomDoc): string {
  const used = new Set(doc.types.map((type) => type.name));
  let index = 1;
  while (used.has(`新枚举 ${index}`)) index += 1;
  return `新枚举 ${index}`;
}

function suggestFieldName(fields: DraftField[]): string {
  const used = new Set(fields.map((field) => field.def.name.trim()));
  let index = 1;
  while (used.has(`新字段 ${index}`)) index += 1;
  return `新字段 ${index}`;
}

function makeDraftField(def: FieldDef, originalName?: string): DraftField {
  return {
    key: nextDraftKey(),
    def,
    dictRows: def.type === 'dict' ? dictRowsFromSpec(def) : undefined,
    ...(originalName !== undefined ? { originalName } : {}),
  };
}

function buildInitialDraft(doc: LoomDoc, editingTypeName: string | null): Draft {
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
      return {
        name: type.name,
        builtin: type.builtin,
        card: type.card,
        cardFieldKeys,
        fields,
      };
    }
  }
  return {
    name: suggestTypeName(doc),
    builtin: false,
    card: false,
    cardFieldKeys: [],
    fields: [],
  };
}

/* ── 字段摘要 ─────────────────────────────────────────────── */

function numberText(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return '不限';
  return String(value);
}

function scalarKindLabel(spec: ScalarSpec): string {
  switch (spec.type) {
    case 'integer':
      return '整数';
    case 'decimal':
      return '小数';
    case 'string':
      return spec.multiline ? '长文本' : '短文本';
    case 'boolean':
      return '布尔';
    case 'enum':
      return `枚举 → ${spec.enumType || '未选择'}`;
    case 'file':
      return '文件地址';
    default:
      return '';
  }
}

function scalarSummary(spec: ScalarSpec): string {
  switch (spec.type) {
    case 'integer': {
      const range =
        spec.min === undefined && spec.max === undefined
          ? '不限'
          : `${spec.min === undefined ? '−∞' : numberText(spec.min)} ~ ${spec.max === undefined ? '+∞' : numberText(spec.max)}`;
      return `${range}，默认 ${numberText(spec.default)}`;
    }
    case 'decimal': {
      const range =
        spec.min === undefined && spec.max === undefined
          ? '不限'
          : `${spec.min === undefined ? '−∞' : numberText(spec.min)} ~ ${spec.max === undefined ? '+∞' : numberText(spec.max)}`;
      const ticks = spec.ticks.filter((tick) => Number.isFinite(tick)).map((tick) => String(tick)).join(' / ');
      return `${range}，滑条 ${numberText(spec.sliderLeft)}–${numberText(spec.sliderRight)}${ticks ? `，刻度 ${ticks}` : ''}${
        spec.snapToTicks ? '，吸附' : ''
      }，默认 ${numberText(spec.default)}`;
    }
    case 'string':
      return `${spec.multiline ? '长文本' : '短文本'}${spec.maxLength !== undefined ? `，最多 ${spec.maxLength} 字` : '，不限字数'}，默认 ${
        spec.default ? `「${spec.default}」` : '（空）'
      }`;
    case 'boolean':
      return `默认 ${spec.default ? '开启' : '关闭'}`;
    case 'enum':
      return `→ ${spec.enumType || '未选择'}${spec.autoExtend ? '，自动扩展' : ''}${spec.allowCycle ? '，允许成环' : ''}，默认 ${
        spec.default || '（空）'
      }`;
    case 'file': {
      const root = spec.rootMode === 'custom' ? `自定义 ${spec.rootPath || '（未设置根目录）'}` : '项目目录';
      const extensions = spec.allowedExtensions.length ? spec.allowedExtensions.join(' ') : '不限类型';
      return `${root}，${extensions}${spec.default ? `，默认 ${spec.default}` : ''}`;
    }
    default:
      return '';
  }
}

function summarizeField(def: FieldDef): string {
  if (def.type === 'array') {
    const spec = def as FieldDef & ArraySpec;
    return `元素：${scalarKindLabel(spec.element)}（${scalarSummary(spec.element)}）${
      spec.default.length ? `；默认 ${spec.default.length} 项` : ''
    }`;
  }
  if (def.type === 'dict') {
    const spec = def as FieldDef & DictSpec;
    const key = spec.key.kind === 'enum' ? `枚举键 → ${spec.key.enumType || '未选择'}` : '字符串键';
    const overrideCount = Object.keys(spec.valueByKey).length;
    const defaultCount = Object.keys(spec.default).length;
    return `${key}；值：${scalarKindLabel(spec.value)}（${scalarSummary(spec.value)}）${
      overrideCount ? `；${overrideCount} 个元素覆盖` : ''
    }${defaultCount ? `；默认 ${defaultCount} 项` : ''}`;
  }
  const scalar = def as FieldDef & ScalarSpec;
  return `${scalarKindLabel(scalar)}：${scalarSummary(scalar)}`;
}

/* ── 组件 ─────────────────────────────────────────────────── */

export function EnumSettingsDialog({
  doc,
  mode,
  typeName,
  onApply,
  onDelete,
  onClose,
}: EnumSettingsDialogProps) {
  const editingTypeName = mode === 'edit' ? typeName ?? null : null;

  const [draft, setDraft] = useState<Draft>(() => buildInitialDraft(doc, editingTypeName));
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const [addFieldOpen, setAddFieldOpen] = useState(false);
  const [addFieldName, setAddFieldName] = useState('');
  const [addFieldType, setAddFieldType] = useState<FieldType>('integer');
  const [addFieldError, setAddFieldError] = useState<string | null>(null);
  const [deleteArmed, setDeleteArmed] = useState(false);

  const dialogRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const addFieldNameRef = useRef<HTMLInputElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  /* ── 打开 / 关闭时的键盘与滚动处理 ─────────────────────── */

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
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

  /* ── 目标类型 / 元素解析 ───────────────────────────────── */

  const draftName = draft.name;
  const draftNameTrimmed = draft.name.trim();
  const selfDisplayName = editingTypeName
    ? draftNameTrimmed || editingTypeName
    : draftNameTrimmed || '新枚举类型';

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
    const nextDef = makeDefaultField(current.def.name, type, doc, ownerName);
    if (current.def.required) nextDef.required = true;
    updateField(key, (field) => ({
      ...field,
      def: nextDef,
      dictRows: nextDef.type === 'dict' ? [] : undefined,
    }));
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
    setAddFieldName(suggestFieldName(draft.fields));
    setAddFieldType('integer');
    setAddFieldError(null);
  };

  const confirmAddField = () => {
    const name = addFieldName.trim();
    if (!name) {
      setAddFieldError('字段名称不能为空');
      return;
    }
    if (name.length > 60) {
      setAddFieldError('字段名称不能超过 60 个字符');
      return;
    }
    if (draft.fields.some((field) => field.def.name.trim() === name)) {
      setAddFieldError(`同一枚举类型下已有字段「${name}」`);
      return;
    }
    const ownerName = draftNameTrimmed || editingTypeName || '';
    const def = makeDefaultField(name, addFieldType, doc, ownerName);
    const field = makeDraftField(def);
    updateDraft((prev) => ({ ...prev, fields: [...prev.fields, field] }));
    setExpanded((prev) => new Set(prev).add(field.key));
    setAddFieldOpen(false);
  };

  /* ── 校验 / 保存 ──────────────────────────────────────────── */

  const nameError = useMemo(() => {
    const name = draft.name.trim();
    if (!name) return '枚举类型名称不能为空';
    if (draft.builtin && editingTypeName && name !== editingTypeName) return '内置枚举类型不能改名';
    if (doc.types.some((type) => type.name === name && type.name !== editingTypeName)) {
      return `已有同名枚举类型「${name}」`;
    }
    return null;
  }, [draft.name, draft.builtin, doc.types, editingTypeName]);

  const lockedFieldNames = useMemo(() => {
    if (!draft.builtin || !editingTypeName) return new Set<string>();
    return new Set(builtinFieldNames(editingTypeName));
  }, [draft.builtin, editingTypeName]);

  const isLockedField = (field: DraftField): boolean =>
    field.def.required === true || lockedFieldNames.has(field.def.name.trim());

  const buildMeta = (): EnumTypeMeta => {
    const finalTypeName = draft.name.trim();
    const resolveEnumTarget = (target: string): string =>
      target === SELF_TYPE_TOKEN ? finalTypeName : target;
    const resolveSpec = (spec: ScalarSpec): ScalarSpec => {
      if (spec.type === 'enum' && spec.enumType === SELF_TYPE_TOKEN) {
        return { ...spec, enumType: finalTypeName };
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
    return {
      name: draft.name.trim(),
      card: draft.card,
      cardFields,
      fields,
      ...(fieldRenames.length > 0 ? { fieldRenames } : {}),
    };
  };

  const localIssue = (): string | null => {
    if (nameError) return nameError;
    const seen = new Set<string>();
    for (let index = 0; index < draft.fields.length; index += 1) {
      const field = draft.fields[index];
      const name = field.def.name.trim();
      if (!name) return `第 ${index + 1} 个字段名称不能为空`;
      if (seen.has(name)) return `同一枚举类型下已有字段「${name}」`;
      seen.add(name);
    }
    for (const field of draft.fields) {
      if (field.def.type !== 'dict') continue;
      const rows = field.dictRows ?? [];
      const keys = new Set<string>();
      for (const row of rows) {
        if (!row.key.trim()) return `字段「${field.def.name.trim() || '未命名'}」的默认值键不能为空`;
        if (keys.has(row.key)) return `字段「${field.def.name.trim() || '未命名'}」的默认值存在重复键「${row.key}」`;
        keys.add(row.key);
      }
    }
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
      setError(validationError instanceof LoomError ? validationError.message : '枚举类型配置不合法');
      return;
    }
    setError(null);
    const result = onApply(meta);
    if (!result.ok) setError(result.error ?? '保存失败');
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
      setError(result.error ?? '删除失败');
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
  const headerTitle = mode === 'create' ? '新建枚举类型' : `枚举类型设置 · ${editingTypeName || draft.name || '未命名'}`;

  const fieldTypeOptions = FIELD_TYPE_OPTIONS;
  const checkedCardKeySet = new Set(draft.cardFieldKeys);
  const checkedCardFields = draft.cardFieldKeys
    .map((fieldKey) => draft.fields.find((field) => field.key === fieldKey))
    .filter((field): field is DraftField => Boolean(field));
  const uncheckedCardFields = draft.fields.filter((field) => !checkedCardKeySet.has(field.key));
  const orderedCardFields = [...checkedCardFields, ...uncheckedCardFields];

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
                {draft.builtin ? <span className="loom-settings-badge">内置</span> : null}
                <span className={`loom-settings-pill${draft.card ? ' is-on' : ''}`}>{draft.card ? '可作卡片' : '仅数据分类'}</span>
              </div>
              <p className="dialog-subtitle">字段决定元素能保存什么；卡片显示字段决定画布上显示哪些值。</p>
            </div>
            <button
              type="button"
              className="icon-btn"
              onClick={onClose}
              aria-label="关闭枚举类型设置"
              title="关闭"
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
                <h3 className="loom-settings-section-title">类型</h3>
                <span className="loom-settings-section-hint">枚举类型是卡片与表格的分类依据。</span>
              </div>

              <div className="loom-settings-grid">
                <div className="loom-settings-cell">
                  <span className="loom-settings-label">枚举类型名称</span>
                  <input
                    ref={nameRef}
                    className={`input${nameError ? ' has-error' : ''}`}
                    data-testid="settings-name"
                    value={draft.name}
                    onChange={(event) => updateDraft((prev) => ({ ...prev, name: event.target.value }))}
                    onBlur={() => updateDraft((prev) => ({ ...prev, name: prev.name.trim() }))}
                    maxLength={24}
                    placeholder="例如：科技"
                    spellCheck={false}
                    disabled={draft.builtin}
                    aria-invalid={Boolean(nameError) || undefined}
                    aria-label="枚举类型名称"
                  />
                  {nameError ? (
                    <span className="loom-settings-field-error" data-testid="settings-name-error">
                      {nameError}
                    </span>
                  ) : null}
                  {draft.builtin && !nameError ? <span className="loom-settings-hint">内置类型名称不可修改</span> : null}
                </div>

                <div className="loom-settings-cell">
                  <span className="loom-settings-label">卡片显示</span>
                  <div className="loom-settings-inline-row">
                    <Switch
                      checked={draft.card}
                      onChange={setCard}
                      testId="settings-card-toggle"
                      label="允许作为卡片显示在画布上"
                    />
                    <span className="loom-settings-hint">
                      {draft.card ? '该类型的元素可以作为卡片放在画布上' : '该类型只作为数据分类，不显示卡片'}
                    </span>
                  </div>
                </div>
              </div>

              {draft.card ? (
                <div className="loom-settings-card-fields">
                  <div className="loom-settings-subtitle">卡片显示字段</div>
                  <p className="loom-settings-help">勾选要显示在卡片上的字段；已勾选字段的上下按钮决定显示顺序。</p>
                  {draft.fields.length === 0 ? (
                    <div className="loom-settings-empty">还没有字段。先在下方添加字段，再回来勾选卡片显示。</div>
                  ) : (
                    <div className="loom-settings-card-field-list">
                      {orderedCardFields.map((field) => {
                        const name = field.def.name.trim() || field.def.name || '（未命名）';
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
                                  title="上移"
                                  aria-label={`上移卡片字段 ${name}`}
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
                                  title="下移"
                                  aria-label={`下移卡片字段 ${name}`}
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
              ) : (
                <p className="loom-settings-help">
                  关闭后不会显示卡片；再次打开时会保留现有勾选（仅保留仍然存在的字段）。
                </p>
              )}
            </section>

            <section className="loom-settings-section">
              <div className="loom-settings-section-head">
                <h3 className="loom-settings-section-title">
                  字段
                  <span className="loom-settings-count">{draft.fields.length}</span>
                </h3>
                <button
                  type="button"
                  className="btn btn-subtle loom-settings-mini-btn"
                  data-testid="settings-add-field"
                  onClick={openAddField}
                >
                  <Icon name="plus" size={14} />
                  添加字段
                </button>
              </div>

              {addFieldOpen ? (
                <div className="loom-settings-add-field">
                  <div className="loom-settings-cell loom-settings-add-name">
                    <span className="loom-settings-label">字段名称</span>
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
                      placeholder="例如：等级"
                      spellCheck={false}
                      aria-label="新字段名称"
                      aria-invalid={addFieldError ? true : undefined}
                    />
                  </div>
                  <div className="loom-settings-cell">
                    <span className="loom-settings-label">字段类型</span>
                    <select
                      className="input"
                      data-testid="new-field-type"
                      value={addFieldType}
                      onChange={(event) => setAddFieldType(event.target.value as FieldType)}
                      aria-label="新字段类型"
                    >
                      {fieldTypeOptions.map((type) => (
                        <option key={type} value={type}>
                          {FIELD_TYPE_LABELS[type]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="loom-settings-add-actions">
                    <button type="button" className="btn btn-primary" data-testid="new-field-confirm" onClick={confirmAddField}>
                      添加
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
                      取消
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
                    这个枚举类型还没有字段。字段会出现在卡片、检查器和表格列里，可以先添加一个试试。
                  </div>
                ) : null}

                {draft.fields.map((field, index) => {
                  const locked = isLockedField(field);
                  const isExpanded = expanded.has(field.key);
                  return (
                    <div
                      key={field.key}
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
                          title={isExpanded ? '收起配置' : '展开配置'}
                        >
                          <span className="loom-settings-field-title">
                            <span className="loom-settings-field-name">{field.def.name.trim() || '（未命名字段）'}</span>
                            <span className="loom-settings-type-badge">{FIELD_TYPE_LABELS[field.def.type]}</span>
                            {locked ? <span className="loom-settings-badge">内置字段</span> : null}
                          </span>
                          <span className="loom-settings-field-summary">{summarizeField(field.def)}</span>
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
                            title="上移字段"
                            aria-label={`上移字段 ${field.def.name}`}
                          >
                            <Icon name="arrowUp" size={14} />
                          </button>
                          <button
                            type="button"
                            className="loom-settings-icon-btn"
                            data-testid="field-move-down"
                            disabled={index === draft.fields.length - 1}
                            onClick={() => moveField(field.key, 1)}
                            title="下移字段"
                            aria-label={`下移字段 ${field.def.name}`}
                          >
                            <Icon name="arrowDown" size={14} />
                          </button>
                          <button
                            type="button"
                            className="loom-settings-icon-btn loom-settings-danger-btn"
                            data-testid="field-delete"
                            disabled={locked}
                            onClick={() => deleteField(field.key)}
                            title={locked ? '内置字段不可删除' : '删除字段'}
                            aria-label={locked ? `内置字段 ${field.def.name} 不可删除` : `删除字段 ${field.def.name}`}
                          >
                            <Icon name="trash" size={14} />
                          </button>
                        </div>
                      </div>

                      {isExpanded ? (
                        <div className="loom-settings-field-body">
                          <div className="loom-settings-grid">
                            <div className="loom-settings-cell">
                              <span className="loom-settings-label">字段名称</span>
                              <input
                                className="input"
                                data-testid="field-name-input"
                                value={field.def.name}
                                onChange={(event) => renameField(field.key, event.target.value)}
                                onBlur={() => trimFieldName(field.key)}
                                maxLength={60}
                                spellCheck={false}
                                disabled={locked}
                                aria-label={`字段 ${index + 1} 名称`}
                              />
                            </div>
                            <div className="loom-settings-cell">
                              <span className="loom-settings-label">字段类型</span>
                              <select
                                className="input"
                                data-testid="field-type-select"
                                value={field.def.type}
                                onChange={(event) => changeFieldType(field.key, event.target.value as FieldType)}
                                disabled={locked}
                                aria-label={`字段 ${index + 1} 类型`}
                              >
                                {fieldTypeOptions.map((type) => (
                                  <option key={type} value={type}>
                                    {FIELD_TYPE_LABELS[type]}
                                  </option>
                                ))}
                              </select>
                              {locked ? (
                                <span className="loom-settings-hint">内置字段：名称与类型不可修改，类型配置仍可调整</span>
                              ) : (
                                <span className="loom-settings-hint">改变类型会重置该字段配置，并可能重置元素中已有的值</span>
                              )}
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
                  {deleteArmed ? '再次点击确认删除' : '删除该枚举类型'}
                </button>
              ) : null}
              {deleteArmed ? (
                <span className="loom-settings-foot-hint">会删除该类型及其全部元素，且无法撤销</span>
              ) : (
                <span className="loom-settings-foot-hint">保存后立即生效，可撤销</span>
              )}
            </div>
            <div className="dialog-actions">
              <button type="button" className="btn btn-subtle" data-testid="settings-cancel" onClick={onClose}>
                取消
              </button>
              <button type="button" className="btn btn-primary" data-testid="settings-save" onClick={handleSave}>
                保存
              </button>
            </div>
          </div>
        </div>
      </SettingsContext.Provider>
    </div>
  );
}
