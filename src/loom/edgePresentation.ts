/**
 * 连线展示语义（纯函数）：把 v3 的通用引用箭头解析成旧版「连线」皮肤
 * 与只读连线详情共用的展示数据。
 *
 * 规则（按引用结构识别，不依赖内置类型名或字段名）：
 * - 颜色始终按被引用元素名的旧哈希调色板取色（itemColor）。
 * - 仅当箭头来自 dict-key（键即引用目标），holder 的对应字段值是普通字典、
 *   `raw[referenced.name]` 为有限正数时，才把它看成数值字典键引用（quantity），
 *   标签统一为 `×数量`；其余引用回退字段名 / 引用方式标签。
 * - 不读取任何配方专属字段，不做速率 / 节拍计算；箭头只标对应字段里
 *   对应被引用键的数值。
 */

import type {
  ElementRef,
  EnumType,
  FieldDef,
  LoomDoc,
  LoomElement,
  ReferenceArrow,
  ReferenceKind,
} from './types';
import {
  fieldLanguageCodes,
  getType,
  isLocalizedField,
  isLocalizedFieldValue,
  localizedValueFor,
} from './schema';

export const ITEM_COLORS = [
  '#7dd3fc',
  '#ffc66d',
  '#f5a3c7',
  '#b7a4ff',
  '#72e0bd',
  '#ffa184',
  '#e3e27c',
  '#8fb2ff',
  '#ff9bd2',
  '#75d6d0',
] as const;

const EMPTY_ITEM_COLOR = '#7b8496';

/** 与旧版一致的 FNV-1a 32 位哈希；空名回退中性灰蓝。 */
export function itemColor(name: string): string {
  const key = (name ?? '').trim();
  if (!key) return EMPTY_ITEM_COLOR;
  let hash = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return ITEM_COLORS[Math.abs(hash) % ITEM_COLORS.length];
}

/** 旧 Canvas 用于流光时长 / 相位偏移的字符串哈希。 */
export function edgeStringHash(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = (Math.imul(31, hash) + value.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

/**
 * 数值显示：
 * - 非有限值回退 `—`，零（含 -0）统一为 `0`；
 * - 整数直接输出（1e21 等按 JS String 的可读指数形式 `1e+21`，不展开成长串）；
 * - 小数用十进制移位舍入到最多两位（避免 `*100` 溢出与二进制误差），
 *   若舍入后为 0 则保留原值的有效数字（0.004 → `0.004`，绝不输出 `×0`）；
 * - 绝对值超出 JS 常规小数区间（< 1e-6 或 >= 1e21）直接沿用 `String(value)` 的指数形式。
 */
export function formatEdgeNumber(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (value === 0) return '0';
  if (Number.isInteger(value)) return String(value);
  const abs = Math.abs(value);
  if (abs < 1e-6 || abs >= 1e21) return String(value);
  // 十进制移位舍入：Number("2.675e2") = 267.5，避免二进制乘法放大误差；
  // 2.675 → 2.68、10/3 → 3.33、1.005 → 1.01。
  const shifted = Number(`${value}e2`);
  const rounded = Number.isFinite(shifted) ? Number(`${Math.round(shifted)}e-2`) : NaN;
  if (!Number.isFinite(rounded)) return String(value);
  if (rounded === 0) return String(value);
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

/** 引用方式的中文标签（在组件内经 t() 本地化）。 */
export function referenceKindLabel(kind: ReferenceKind): string {
  switch (kind) {
    case 'dict-key':
      return '字典键引用';
    case 'dict-value':
      return '字典值引用';
    case 'array-element':
      return '数组元素引用';
    case 'enum':
    default:
      return '字段引用';
  }
}

export interface EdgePresentation {
  arrow: ReferenceArrow;
  /** 逻辑持有字段的元素（direction=out 时是 from，否则是 to）。 */
  holder: ElementRef;
  /** 被引用元素（箭头的另一端）。 */
  referenced: ElementRef;
  holderType: EnumType | undefined;
  referencedType: EnumType | undefined;
  holderElement: LoomElement | undefined;
  referencedElement: LoomElement | undefined;
  field: string;
  fieldDef: FieldDef | undefined;
  kindLabel: string;
  direction: ReferenceArrow['direction'];
  /** 按被引用元素名哈希取色，旧版连线调色板。 */
  color: string;
  /** 是否为数值字典键引用（dict-key + 普通字典 + 有限正数，或正数量标签回退）。 */
  quantity: boolean;
  amount: number | undefined;
  /** 画布箭头标签：数值字典键引用为 `×N`，其余为字段名 / 引用方式。 */
  labelText: string;
  /** 连线详情中间连接器文案：与 labelText 同源（数值同样为 `×N`，无加号）。 */
  connectorText: string;
  /** 标签 title 的 i18n key 与插值参数（中文源）。 */
  labelTitleKey: string;
  labelTitleParams: Record<string, string>;
  labelAriaKey: string;
  labelAriaParams: Record<string, string>;
}

function hasOwn(target: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(target, key);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function findElement(
  type: EnumType | undefined,
  name: string,
): LoomElement | undefined {
  if (!type || !hasOwn(type.elements, name)) return undefined;
  return type.elements[name];
}

/** 用字段定义 + 文档显示语言解析可能的本地化值；字段定义缺失时回退原始值。 */
function resolveLocalizedFieldValue(
  field: FieldDef | undefined,
  raw: unknown,
  doc: LoomDoc,
): unknown {
  if (!field) return raw;
  // 纯值保持原样（不经过默认值回填，避免把 0 / 空值改写成默认值）；
  // 只有真正的多语言映射才按显示语言解析。
  if (
    isLocalizedField(field) &&
    raw !== null &&
    typeof raw === 'object' &&
    Object.keys(raw as Record<string, unknown>).length > 0 &&
    isLocalizedFieldValue(field, raw, doc)
  ) {
    const languages = fieldLanguageCodes(doc);
    const displayLanguage = doc.localization?.displayLanguage ?? 'zh-CN';
    const language = displayLanguage || languages[0] || 'zh-CN';
    return localizedValueFor(field, raw, doc, language);
  }
  return raw;
}

function resolveHolderValue(
  type: EnumType | undefined,
  element: LoomElement | undefined,
  fieldName: string,
  doc: LoomDoc,
): unknown {
  const values = element?.values;
  if (!values || !hasOwn(values, fieldName)) return undefined;
  const field = type?.fields.find((entry) => entry.name === fieldName);
  return resolveLocalizedFieldValue(field, values[fieldName], doc);
}

/** raw 无法解析时从 `arrow.label`（×N）回退正数用量；0 / 负数 / 非有限值不算数值引用。 */
function parseLabelQuantity(label: string): number | undefined {
  const match = /^[×xX]\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)/.exec((label ?? '').trim());
  if (!match) return undefined;
  const value = Number(match[1]);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

export function describeEdge(doc: LoomDoc, arrow: ReferenceArrow): EdgePresentation {
  const holder: ElementRef = arrow.direction === 'out' ? arrow.from : arrow.to;
  const referenced: ElementRef = arrow.direction === 'out' ? arrow.to : arrow.from;
  const holderType = getType(doc, holder.type);
  const referencedType = getType(doc, referenced.type);
  const holderElement = findElement(holderType, holder.name);
  const referencedElement = findElement(referencedType, referenced.name);
  const fieldDef = holderType?.fields.find((field) => field.name === arrow.field);
  const kindLabel = referenceKindLabel(arrow.kind);
  const color = itemColor(referenced.name);
  let amount: number | undefined;
  if (arrow.kind === 'dict-key') {
    const rawField = resolveHolderValue(holderType, holderElement, arrow.field, doc);
    if (isPlainRecord(rawField) && hasOwn(rawField, referenced.name)) {
      const rawAmount = rawField[referenced.name];
      if (typeof rawAmount === 'number' && Number.isFinite(rawAmount) && rawAmount > 0) {
        amount = rawAmount;
      } else if (typeof rawAmount !== 'number' || Number.isNaN(rawAmount)) {
        // 非数字 / NaN（raw 不可解析）时才尝试 arrow.label 的 ×N 回退；
        // 0、负值与 ±Infinity 明确按通用引用处理。
        const fallback = parseLabelQuantity(arrow.label);
        if (fallback !== undefined) amount = fallback;
      }
    } else {
      const fallback = parseLabelQuantity(arrow.label);
      if (fallback !== undefined) amount = fallback;
    }
  }

  const quantity = amount !== undefined;
  const amountText = amount !== undefined ? formatEdgeNumber(amount) : '';
  const labelText = quantity ? `×${amountText}` : arrow.field || kindLabel;
  const connectorText = labelText;

  let labelTitleKey: string;
  let labelTitleParams: Record<string, string>;
  if (quantity) {
    labelTitleKey = '{name} · ×{amount}。点击查看连线。';
    labelTitleParams = { name: referenced.name, amount: amountText };
  } else {
    labelTitleKey = '{name} · 字段「{field}」引用。点击查看连线。';
    labelTitleParams = { name: referenced.name, field: arrow.field };
  }

  return {
    arrow,
    holder,
    referenced,
    holderType,
    referencedType,
    holderElement,
    referencedElement,
    field: arrow.field,
    fieldDef,
    kindLabel,
    direction: arrow.direction,
    color,
    quantity,
    amount,
    labelText,
    connectorText,
    labelTitleKey,
    labelTitleParams,
    labelAriaKey: '{name}：{label}',
    labelAriaParams: { name: referenced.name, label: labelText },
  };
}
