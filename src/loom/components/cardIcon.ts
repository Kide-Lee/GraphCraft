import type { EnumType, IconRef, LoomElement } from '../types';

/** 类型默认图标名（未显式设置图标时使用）。 */
export function defaultLibraryIconForType(typeName: string): string {
  if (typeName === '物品') return 'box';
  if (typeName === '配方') return 'book';
  if (typeName === '建筑') return 'factory';
  return 'layers';
}

/** 类型级图标：分类（类型）图标 > 类型默认图标（卡片虚影只展示类型图标）。 */
export function typeIconFor(type: Pick<EnumType, 'name' | 'icon'>): IconRef {
  return type.icon ?? { source: 'library', value: defaultLibraryIconForType(type.name) };
}

/**
 * 画布卡片图标：元素自身图标 > 分类（类型）图标 > 类型默认图标。
 * 纯函数，不依赖组件样式，便于单独回归。
 */
export function cardIconFor(
  element: Pick<LoomElement, 'icon'>,
  type: Pick<EnumType, 'name' | 'icon'>,
): IconRef {
  return element.icon ?? typeIconFor(type);
}
