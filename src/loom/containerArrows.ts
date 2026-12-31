/**
 * 容器收纳后的引用箭头投影 · 纯模型。
 *
 * 容器收起（collapsed === true）后，内部成员卡片不在画布上绘制，但内外卡片之间的
 * 引用关系仍要可见：把属于收起容器成员的箭头端点投影成「收起后的容器」矩形；
 * 同一外部节点指向同一容器内不同卡片的同向箭头合并成一条纯视觉代理箭头。
 *
 * 这里不改 sheetArrows / 真实引用的生命周期 / 带圈提示的语义：代理箭头是纯视觉连线，
 * 可点选查看合并详情并调整两端出入点，但不能经由它 Delete 删除合并引用。
 */

import type { ContainerState, ElementRef, LoomDoc, Rect, ReferenceArrow, SheetMeta } from './types';
import { elementRefKey } from './types';
import { collapsedContainerRect, containerMembers, elementRect, sheetArrows } from './geometry';
import { getType } from './schema';

/**
 * 收起容器代理箭头的合成 id 前缀。
 * 真实箭头 id 以元素类型名开头，类型名不允许控制字符；前缀以 NUL 开头即可保证
 * 真实箭头 id（例如类型名合法包含 "collapsed:" 时）永远不会被误判为代理箭头。
 */
export const COLLAPSED_PROXY_ID_PREFIX = '\u0000collapsed:';

/** 是否为收起容器代理箭头（或曾投影过的代理箭头）的合成 id。 */
export function isCollapsedProxyArrowId(id: unknown): id is string {
  return typeof id === 'string' && id.startsWith(COLLAPSED_PROXY_ID_PREFIX);
}

export type ProjectedEndpoint =
  | { kind: 'element'; ref: ElementRef }
  | { kind: 'container'; container: ContainerState };

export interface ProjectedArrow {
  /** 普通箭头 = 原 arrow.id；代理箭头 = `${COLLAPSED_PROXY_ID_PREFIX}${fromKey}>${toKey}`（稳定合成 id）。 */
  id: string;
  from: ProjectedEndpoint;
  to: ProjectedEndpoint;
  /** 视觉节点 key（元素 = elementRefKey；容器 = `container:${id}`），用于有序对分组 / 反向检测。 */
  fromKey: string;
  toKey: string;
  fromRect: Rect;
  toRect: Rect;
  /** 合并前的真实箭头（保留输入顺序）；代表箭头 = sources[0]。 */
  sources: ReferenceArrow[];
  arrow: ReferenceArrow;
  /** 至少一端是收起后的容器：纯视觉连线，不可交互。 */
  proxy: boolean;
}

/** 视觉节点 key：元素沿用 elementRefKey，容器用 `container:${id}`。 */
export function projectedNodeKey(endpoint: ProjectedEndpoint): string {
  return endpoint.kind === 'element'
    ? elementRefKey(endpoint.ref)
    : `container:${endpoint.container.id}`;
}

/**
 * 可见元素 → 所属收起容器。
 * - 只在 collapsed === true 的容器里选；
 * - 显式成员（members 为数组）：直接按 containerMembers 读出的成员建立映射——显式关系已排他，
 *   无需再比面积（若损坏数据里同一元素被多个收起容器声明，取 sheet.containers 中先出现者）；
 * - 旧文档（members 缺省）：containerMembers 回退几何判定，再按展开矩形面积 w*h 最小者、
 *   面积并列先出现者消解冲突（与迁移规则一致）。
 */
function memberContainerMap(doc: LoomDoc, sheet: SheetMeta): Map<string, ContainerState> {
  const containers = Array.isArray(sheet.containers) ? sheet.containers : [];
  const assigned = new Map<string, ContainerState>();
  // 第一遍：显式成员直接归属（已排他）。
  const explicitAssigned = new Set<string>();
  for (const container of containers) {
    if (!container || container.collapsed !== true || !Array.isArray(container.members)) continue;
    const members = containerMembers(doc, sheet, container.id);
    for (const ref of members.elements) {
      const key = elementRefKey(ref);
      if (explicitAssigned.has(key)) continue;
      explicitAssigned.add(key);
      assigned.set(key, container);
    }
  }
  // 第二遍：旧文档容器回退几何判定；已有显式归属的元素不被覆盖，冲突按面积最小、并列先出现。
  const bestArea = new Map<string, number>();
  for (const container of containers) {
    if (!container || container.collapsed !== true || Array.isArray(container.members)) continue;
    const area =
      (Number.isFinite(container.w) ? container.w : 0) * (Number.isFinite(container.h) ? container.h : 0);
    const members = containerMembers(doc, sheet, container.id);
    for (const ref of members.elements) {
      const key = elementRefKey(ref);
      if (explicitAssigned.has(key)) continue;
      const previous = bestArea.get(key);
      // 严格小于才替换：面积并列时保留先出现的容器。
      if (previous === undefined || area < previous) {
        bestArea.set(key, area);
        assigned.set(key, container);
      }
    }
  }
  return assigned;
}

/**
 * 把当前页可见箭头投影到「收起容器」视觉节点，并按视觉节点有序对合并。
 *
 * - 端点元素属于收起容器 → 端点替换为该容器，矩形用 collapsedContainerRect；
 * - 两端落在同一个收起容器 → 丢弃（容器内部引用不显示）；
 * - 不同收起容器之间的箭头 → 保留为容器 ↔ 容器；
 * - 同向（fromKey>toKey）的代理箭头合并为一条，方向相反（X→C 与 C→X）各为一条；
 * - 无收起容器 / 普通可见箭头与 sheetArrows 等价：id、顺序、两端元素与矩形不变。
 */
export function projectCollapsedArrows(
  doc: LoomDoc,
  sheet: SheetMeta,
  arrows: ReferenceArrow[] = sheetArrows(doc, sheet),
): ProjectedArrow[] {
  const containers = Array.isArray(sheet.containers) ? sheet.containers : [];
  // 快速路径：当前页没有收起容器时不做成员扫描，直接按原箭头生成等价投影。
  if (!containers.some((container) => container && container.collapsed === true)) {
    const groups = new Map<string, ProjectedArrow>();
    for (const arrow of Array.isArray(arrows) ? arrows : []) {
      if (!arrow || !arrow.from || !arrow.to) continue;
      const fromType = getType(doc, arrow.from.type);
      const toType = getType(doc, arrow.to.type);
      if (!fromType || !toType) continue;
      const fromRect = elementRect(sheet, fromType, arrow.from.name);
      const toRect = elementRect(sheet, toType, arrow.to.name);
      if (!fromRect || !toRect) continue;
      const fromKey = elementRefKey(arrow.from);
      const toKey = elementRefKey(arrow.to);
      const groupKey = `${fromKey}>${toKey}`;
      const existing = groups.get(groupKey);
      if (existing) {
        existing.sources.push(arrow);
        continue;
      }
      groups.set(groupKey, {
        id: arrow.id,
        from: { kind: 'element', ref: arrow.from },
        to: { kind: 'element', ref: arrow.to },
        fromKey,
        toKey,
        fromRect,
        toRect,
        sources: [arrow],
        arrow,
        proxy: false,
      });
    }
    return [...groups.values()];
  }
  const members = memberContainerMap(doc, sheet);
  const groups = new Map<string, ProjectedArrow>();

  const resolveEndpoint = (
    ref: ElementRef,
  ): { endpoint: ProjectedEndpoint; rect: Rect } | null => {
    const container = members.get(elementRefKey(ref));
    if (container) {
      return { endpoint: { kind: 'container', container }, rect: collapsedContainerRect(container) };
    }
    const type = getType(doc, ref.type);
    if (!type) return null;
    const rect = elementRect(sheet, type, ref.name);
    if (!rect) return null;
    return { endpoint: { kind: 'element', ref }, rect };
  };

  for (const arrow of Array.isArray(arrows) ? arrows : []) {
    if (!arrow || !arrow.from || !arrow.to) continue;
    const fromResolved = resolveEndpoint(arrow.from);
    const toResolved = resolveEndpoint(arrow.to);
    if (!fromResolved || !toResolved) continue;
    const { endpoint: from, rect: fromRect } = fromResolved;
    const { endpoint: to, rect: toRect } = toResolved;
    // 两端属于同一个收起容器：内部引用在画布上不显示。
    if (from.kind === 'container' && to.kind === 'container' && from.container.id === to.container.id) {
      continue;
    }
    const fromKey = projectedNodeKey(from);
    const toKey = projectedNodeKey(to);
    const groupKey = `${fromKey}>${toKey}`;
    const existing = groups.get(groupKey);
    if (existing) {
      existing.sources.push(arrow);
      continue;
    }
    const proxy = from.kind === 'container' || to.kind === 'container';
    groups.set(groupKey, {
      id: proxy ? `${COLLAPSED_PROXY_ID_PREFIX}${groupKey}` : arrow.id,
      from,
      to,
      fromKey,
      toKey,
      fromRect,
      toRect,
      sources: [arrow],
      arrow,
      proxy,
    });
  }
  return [...groups.values()];
}

/**
 * 某页「应保留的代理锚点 id」：当前投影的代理 id ∪ 把所有现存容器临时视为收起时的代理 id。
 * - 当前投影：部分容器收起 / 嵌套收起时仍能匹配；
 * - 全部临时收起：容器展开期间（或尚未再次收起时）不丢自定义出入点。
 * 不在保留集且非真实箭头 id 的 `\0collapsed:` 锚点会在 reconcileEditor / serialize 时被剪掉。
 */
export function collapsedProxyIdsForRetention(doc: LoomDoc, sheet: SheetMeta): Set<string> {
  const ids = new Set<string>();
  for (const entry of projectCollapsedArrows(doc, sheet)) {
    if (entry.proxy) ids.add(entry.id);
  }
  const containers = Array.isArray(sheet.containers) ? sheet.containers : [];
  if (containers.some((container) => container && container.collapsed !== true)) {
    const allCollapsedSheet: SheetMeta = {
      ...sheet,
      containers: containers.map((container) =>
        container ? { ...container, collapsed: true } : container,
      ),
    };
    for (const entry of projectCollapsedArrows(doc, allCollapsedSheet)) {
      if (entry.proxy) ids.add(entry.id);
    }
  }
  return ids;
}

/** 按元素改名映射端点：容器端点保持原容器（id 不变），元素端点交给 mapRef。 */
export function remapProjectedEndpoint(
  endpoint: ProjectedEndpoint,
  mapRef: (ref: ElementRef) => ElementRef,
): ProjectedEndpoint {
  if (endpoint.kind === 'container') return endpoint;
  return { kind: 'element', ref: mapRef(endpoint.ref) };
}

/**
 * 元素 / 类型改名时计算代理锚点 id 的迁移映射（oldId → newId）。
 *
 * 旧 / 新两侧都取「当前投影 ∪ 全部容器临时视为收起时的投影」，因此容器展开期间
 * 的代理锚点也能随元素 / 类型改名迁移；按映射后的视觉端点对匹配新 id（不做字符串替换，
 * 名称里含 `>` 也安全）。容器端点 id 不变，不参与改名映射。
 */
export function collapsedProxyAnchorIdMap(
  oldDoc: LoomDoc,
  oldSheet: SheetMeta,
  newDoc: LoomDoc,
  newSheet: SheetMeta,
  mapRef: (ref: ElementRef) => ElementRef,
): Map<string, string> {
  const collect = (doc: LoomDoc, sheet: SheetMeta): Map<string, ProjectedArrow> => {
    const map = new Map<string, ProjectedArrow>();
    for (const entry of projectCollapsedArrows(doc, sheet)) {
      if (entry.proxy) map.set(entry.id, entry);
    }
    const containers = Array.isArray(sheet.containers) ? sheet.containers : [];
    if (containers.some((container) => container && container.collapsed !== true)) {
      const allCollapsedSheet: SheetMeta = {
        ...sheet,
        containers: containers.map((container) =>
          container ? { ...container, collapsed: true } : container,
        ),
      };
      for (const entry of projectCollapsedArrows(doc, allCollapsedSheet)) {
        if (entry.proxy && !map.has(entry.id)) map.set(entry.id, entry);
      }
    }
    return map;
  };
  const pairKey = (from: ProjectedEndpoint, to: ProjectedEndpoint): string =>
    `${projectedNodeKey(from)}>${projectedNodeKey(to)}`;
  const newByPair = new Map<string, string>();
  for (const [id, entry] of collect(newDoc, newSheet)) {
    newByPair.set(pairKey(entry.from, entry.to), id);
  }
  const result = new Map<string, string>();
  for (const [oldId, entry] of collect(oldDoc, oldSheet)) {
    const mappedFrom = remapProjectedEndpoint(entry.from, mapRef);
    const mappedTo = remapProjectedEndpoint(entry.to, mapRef);
    const newId = newByPair.get(pairKey(mappedFrom, mappedTo));
    if (newId && newId !== oldId) result.set(oldId, newId);
  }
  return result;
}
