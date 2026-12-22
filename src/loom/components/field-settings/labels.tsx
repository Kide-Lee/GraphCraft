/**
 * 设置面板共用的中文标签与扩展名工具。
 *
 * 单独放在一个文件里，避免「字段类型标签」在字段列表、配置表单、摘要里出现三份。
 */

import type { FieldType, ScalarType } from '../../types';

export const FIELD_TYPE_LABELS: Record<FieldType, string> = {
  integer: '整数',
  decimal: '小数',
  string: '字符串',
  boolean: '布尔',
  enum: '枚举',
  file: '文件地址',
  color: '颜色',
  vector3: '三维向量',
  array: '数组',
  dict: '字典',
};

export const SCALAR_TYPE_LABELS: Record<ScalarType, string> = {
  integer: '整数',
  decimal: '小数',
  string: '字符串',
  boolean: '布尔',
  enum: '枚举',
  file: '文件地址',
  color: '颜色',
  vector3: '三维向量',
};

/** 字段类型下拉顺序，和 schema.FIELD_TYPES 保持一致。 */
export const FIELD_TYPE_OPTIONS: FieldType[] = [
  'integer',
  'decimal',
  'string',
  'boolean',
  'enum',
  'file',
  'color',
  'vector3',
  'array',
  'dict',
];

/** 标量类型下拉顺序，和 schema.SCALAR_TYPES 保持一致。 */
export const SCALAR_TYPE_OPTIONS: ScalarType[] = [
  'integer',
  'decimal',
  'string',
  'boolean',
  'enum',
  'file',
  'color',
  'vector3',
];

/**
 * 把用户输入的扩展名规范成 `.ext` 小写形式。
 * `*` / `.*` 表示不限类型；空字符串返回空串（调用方负责过滤）。
 */
export function normalizeExtension(entry: string): string {
  const value = String(entry ?? '').trim().toLowerCase();
  if (!value) return '';
  if (value === '*' || value === '.*') return '*';
  return value.startsWith('.') ? value : `.${value}`;
}

/**
 * 解析一个可能由逗号 / 空格分隔的扩展名输入，例如 `.png, jpg  .json`。
 * 返回规范化、去重后的 `.ext` 数组；非法空项被丢弃（含路径分隔符的项保留，
 * 交给 schema 的保存校验给出中文错误）。
 */
export function parseExtensionTokens(raw: string): string[] {
  const parts = String(raw ?? '')
    .split(/[,，;；\s]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  const result: string[] = [];
  for (const part of parts) {
    const normalized = normalizeExtension(part);
    if (normalized && !result.includes(normalized)) result.push(normalized);
  }
  return result;
}
