/**
 * 标量字段类型注册表（core-data）。
 * 仅登记稳定元数据，不依赖 React、Electron、schema 或可变文档状态。
 * 暂不开放运行时追加，保持 ScalarType 的编译期穷尽性与现有工程格式兼容。
 */
import type { ScalarType } from './types';

export type ScalarValueKind = 'number' | 'text' | 'boolean' | 'choice' | 'path' | 'color' | 'vector3';

export interface FieldTypeDescriptor<T extends ScalarType = ScalarType> {
  readonly type: T;
  /** 默认中文标签，不用作业务错误契约。 */
  readonly label: string;
  readonly valueKind: ScalarValueKind;
}

export type FieldTypeRegistry = {
  readonly [T in ScalarType]: FieldTypeDescriptor<T>;
};

/** 显式穷尽映射；新增类型漏登记或键与 descriptor.type 不符会触发类型错误。 */
export const FIELD_TYPE_REGISTRY = Object.freeze({
  integer: Object.freeze({ type: 'integer', label: '整数', valueKind: 'number' }),
  decimal: Object.freeze({ type: 'decimal', label: '小数', valueKind: 'number' }),
  string: Object.freeze({ type: 'string', label: '字符串', valueKind: 'text' }),
  boolean: Object.freeze({ type: 'boolean', label: '布尔', valueKind: 'boolean' }),
  enum: Object.freeze({ type: 'enum', label: '选择', valueKind: 'choice' }),
  file: Object.freeze({ type: 'file', label: '文件地址', valueKind: 'path' }),
  color: Object.freeze({ type: 'color', label: '颜色', valueKind: 'color' }),
  vector3: Object.freeze({ type: 'vector3', label: '三维向量', valueKind: 'vector3' }),
} satisfies FieldTypeRegistry);

/** 属性声明顺序即现有标量类型展示顺序。 */
export const SCALAR_TYPE_NAMES: readonly ScalarType[] = Object.freeze(
  Object.keys(FIELD_TYPE_REGISTRY) as ScalarType[],
);
const descriptors: readonly FieldTypeDescriptor[] = Object.freeze(Object.values(FIELD_TYPE_REGISTRY));

export function getFieldTypeDescriptor<T extends ScalarType>(type: T): FieldTypeRegistry[T] {
  return FIELD_TYPE_REGISTRY[type];
}

export function isRegisteredScalarType(type: string): type is ScalarType {
  return Object.prototype.hasOwnProperty.call(FIELD_TYPE_REGISTRY, type);
}

export function listFieldTypeDescriptors(): readonly FieldTypeDescriptor[] {
  return descriptors;
}
