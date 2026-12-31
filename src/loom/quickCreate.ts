/**
 * 卡片虚影（右键拖拽连线时的快速创建目标）· 纯模型。
 *
 * 虚影只表达「类型」：从一张卡片右键拖出引用箭头时，原卡片下方列出与它
 * 有引用关系的可写类型；把箭头连到虚影上即创建该类型卡片并写入引用。
 *
 * 这里不依赖 DOM / React，方便单独回归。
 */

import type { EnumType, LoomDoc, Rect, ReferenceWrite, SheetMeta } from './types';
import { isTypeVisibleOnSheet } from './types';

/** 虚影尺寸：恒小于实体卡片（实体卡片最小 120×38）。 */
export const GHOST_W = 88;
export const GHOST_H = 26;
/** 虚影之间的水平间距（世界坐标 px）。 */
export const GHOST_GAP_X = 8;
/**
 * 源卡片与虚影行的垂直间距（世界坐标 px）。
 * 与 App 里 findFreePosition 的 MARGIN=12 一致，避免源卡片自身把新卡片挤走。
 */
export const GHOST_GAP_Y = 12;

export interface GhostCardView {
  type: EnumType;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * 一个类型里「右键引用写入可处理」的目标类型（去重、保持字段顺序）。
 *
 * 只认 listReferenceWrites / applyReferenceWrite 支持的三类引用字段：
 * - 单选 / 多选引用字段（enum + reference）；
 * - 数组的引用元素（array + enum + reference）；
 * - 字典的引用键（dict + enum key + reference）。
 * 字典值的引用不参与：现有右键拖拽无法为它落笔，虚影不能承诺「连上就填引用」。
 */
function referencedTypesOf(type: EnumType): string[] {
  const names: string[] = [];
  const push = (name: unknown): void => {
    if (typeof name !== 'string' || !name) return;
    if (!names.includes(name)) names.push(name);
  };
  const fields = Array.isArray(type.fields) ? type.fields : [];
  for (const field of fields) {
    if (!field || typeof field !== 'object') continue;
    if (field.type === 'enum') {
      if (field.source === 'reference') push(field.enumType);
      continue;
    }
    if (field.type === 'array') {
      const element = field.element;
      if (element?.type === 'enum' && element.source === 'reference') push(element.enumType);
      continue;
    }
    if (field.type === 'dict') {
      const key = field.key;
      if (key?.kind === 'enum' && key.source === 'reference') push(key.enumType);
    }
  }
  return names;
}

/**
 * 右键拖拽某张卡片时，原卡片下方应出现的虚影类型（按 doc.types 顺序、去重）。
 *
 * 候选规则（双向）：
 * 1. 原卡片类型引用的类型（原卡片类型的可写引用字段指向它）；
 * 2. 引用原卡片类型的类型（它的可写引用字段指向原卡片类型；自引用也算）。
 * 当前页隐藏的类型（sheet.hiddenTypes）不出现。
 */
export function ghostTypesForCard(doc: LoomDoc, sheet: SheetMeta, sourceTypeName: string): EnumType[] {
  const sourceType = doc.types.find((type) => type && type.name === sourceTypeName);
  if (!sourceType) return [];
  const forward = new Set(referencedTypesOf(sourceType));
  const result: EnumType[] = [];
  for (const type of doc.types) {
    if (!type || typeof type.name !== 'string') continue;
    const backward = referencedTypesOf(type).includes(sourceTypeName);
    if (!forward.has(type.name) && !backward) continue;
    if (!isTypeVisibleOnSheet(sheet, type.name)) continue;
    if (result.some((item) => item.name === type.name)) continue;
    result.push(type);
  }
  return result;
}

/**
 * 虚影行 / 新卡片落位的 y：源卡片底边向下 GHOST_GAP_Y。
 *
 * 源卡片位置以 0.1 精度保存；`Math.round` 在底边小数部分为 (0, 0.5) 时会把间距缩到
 * 12 以下，正好触发 findFreePosition 的碰撞判定（MARGIN=12）把新卡挤到别处，
 * 因此统一向上取整，保证间距恒 ≥ GHOST_GAP_Y，且虚影与落位使用同一个 y。
 */
export function ghostRowY(sourceRect: Rect): number {
  return Math.ceil(sourceRect.y + sourceRect.h + GHOST_GAP_Y);
}

/**
 * 虚影布局：在源卡片正下方居中、单行水平排列；
 * 空候选返回空数组。
 */
export function ghostCardLayout(sourceRect: Rect, types: EnumType[]): GhostCardView[] {
  const count = types.length;
  if (!count) return [];
  const totalWidth = count * GHOST_W + (count - 1) * GHOST_GAP_X;
  const startX = Math.round(sourceRect.x + sourceRect.w / 2 - totalWidth / 2);
  const y = ghostRowY(sourceRect);
  return types.map((type, index) => ({
    type,
    x: startX + index * (GHOST_W + GHOST_GAP_X),
    y,
    w: GHOST_W,
    h: GHOST_H,
  }));
}

export interface ReferenceWriteChoice {
  /** 唯一候选（或唯一首选候选）：直接落笔。 */
  auto: ReferenceWrite | null;
  /** 多个同级候选：交给引用选择菜单。 */
  options: ReferenceWrite[];
}

/**
 * 从候选引用写入里选落笔方式（右键拖拽与虚影落点共用，保持行为一致）：
 * - 有 preferred 候选时只在 preferred 里选，否则用全部；
 * - 池里只有 1 项 → 自动落笔；
 * - 多项 → 交给选择菜单。
 */
export function pickReferenceWrites(writes: ReferenceWrite[]): ReferenceWriteChoice {
  const list = Array.isArray(writes) ? writes : [];
  if (!list.length) return { auto: null, options: [] };
  const preferred = list.filter((write) => write.preferred);
  const pool = preferred.length ? preferred : list;
  if (pool.length === 1) return { auto: pool[0], options: [] };
  return { auto: null, options: pool };
}
